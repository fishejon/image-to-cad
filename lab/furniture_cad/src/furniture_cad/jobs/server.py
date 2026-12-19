"""Minimal job HTTP API for local worker / Vercel relay.

POST /jobs                 {prompt, photo?, photo_b64?, photos?:[{role,data_url}], model?, mode?, domain?, run?, async?}
GET  /jobs
GET  /jobs/:id
GET  /jobs/:id/artifacts
GET  /jobs/:id/artifacts/:name
POST /jobs/:id/run         {mode?, async?}  — default async for browser polling
POST /jobs/:id/resume      {answer}

Vercel should only create jobs + poll; this process (or Docker worker) runs them.
"""

from __future__ import annotations

import argparse
import base64
from io import BytesIO
import json
import mimetypes
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

from furniture_cad.jobs.resume import pending_question, resume_job
from furniture_cad.jobs.store import JobStore
from furniture_cad.tools.oracle_set import ORACLE_PIECES, oracle_tool_calls

FREEZE_PIECES = ORACLE_PIECES  # alias
freeze_tool_calls = oracle_tool_calls  # alias
from furniture_cad.tools.handlers import ToolContext
from furniture_cad.tools.loop import resolve_limits, run_messages_loop, run_tool_script

DEFAULT_ROOT = Path("out/jobs")
# Allow spaces (URL-decoded) but block path traversal
_ARTIFACT_SAFE = re.compile(r"^[A-Za-z0-9._\- ]+$")
_RUN_LOCKS: dict[str, threading.Lock] = {}
_RUN_LOCKS_GUARD = threading.Lock()
_RATE: dict[str, list[float]] = {}
_RATE_GUARD = threading.Lock()
_DAILY_SPEND: dict[str, float] = {}  # YYYY-MM-DD → approx USD


def _expected_token() -> str:
    return (os.environ.get("WORKER_JOBS_TOKEN") or os.environ.get("JOBS_TOKEN") or "").strip()


def _require_auth() -> bool:
    return (os.environ.get("FURNITURE_CAD_REQUIRE_AUTH") or os.environ.get("JOBS_REQUIRE_AUTH") or "").strip() in (
        "1",
        "true",
        "yes",
    )


def _cors_origin(handler: BaseHTTPRequestHandler) -> str:
    """Restrict CORS to JOBS_CORS_ORIGINS (comma list); default localhost + empty deny *."""
    allowed = [
        o.strip()
        for o in (os.environ.get("JOBS_CORS_ORIGINS") or "http://127.0.0.1:8787,http://localhost:8787").split(",")
        if o.strip()
    ]
    origin = (handler.headers.get("origin") or "").strip()
    if origin and origin in allowed:
        return origin
    if not origin and allowed:
        return allowed[0]
    return allowed[0] if allowed else "null"


def _authorized(handler: BaseHTTPRequestHandler) -> bool:
    """Require Bearer token when WORKER_JOBS_TOKEN is set, or when REQUIRE_AUTH is on."""
    expected = _expected_token()
    if not expected:
        if _require_auth():
            return False
        return True  # local dx without token
    auth = (handler.headers.get("authorization") or "").strip()
    if auth.lower().startswith("bearer ") and auth[7:].strip() == expected:
        return True
    if (handler.headers.get("x-jobs-token") or "").strip() == expected:
        return True
    return False


def _rate_limit_ok(handler: BaseHTTPRequestHandler, *, limit: int = 30, window_s: float = 60.0) -> bool:
    """Simple per-client POST rate limit (R6)."""
    ip = (handler.client_address[0] if handler.client_address else "unknown") or "unknown"
    now = time.time()
    with _RATE_GUARD:
        bucket = _RATE.setdefault(ip, [])
        bucket[:] = [t for t in bucket if now - t < window_s]
        if len(bucket) >= limit:
            return False
        bucket.append(now)
        return True


def _daily_spend_ok(add_usd: float = 0.0) -> bool:
    day = time.strftime("%Y-%m-%d", time.gmtime())
    cap = float(os.environ.get("FURNITURE_CAD_MAX_SPEND_USD_PER_DAY") or resolve_limits()["max_spend_usd_per_day"])
    with _RATE_GUARD:
        used = _DAILY_SPEND.get(day, 0.0) + add_usd
        if used > cap:
            return False
        _DAILY_SPEND[day] = used
        return True


def _cors_headers(handler: BaseHTTPRequestHandler) -> None:
    handler.send_header("access-control-allow-origin", _cors_origin(handler))
    handler.send_header("access-control-allow-methods", "GET,POST,OPTIONS")
    handler.send_header("access-control-allow-headers", "content-type, authorization, x-jobs-token")
    handler.send_header("vary", "origin")


def _json(handler: BaseHTTPRequestHandler, status: int, body: dict[str, Any]) -> None:
    data = json.dumps(body).encode("utf-8")
    handler.send_response(status)
    handler.send_header("content-type", "application/json")
    handler.send_header("content-length", str(len(data)))
    _cors_headers(handler)
    handler.end_headers()
    handler.wfile.write(data)


def _bytes(handler: BaseHTTPRequestHandler, status: int, data: bytes, content_type: str, *, filename: str | None = None) -> None:
    handler.send_response(status)
    handler.send_header("content-type", content_type)
    handler.send_header("content-length", str(len(data)))
    _cors_headers(handler)
    if filename:
        handler.send_header("content-disposition", f'attachment; filename="{filename}"')
    handler.end_headers()
    handler.wfile.write(data)


def _job_public(job) -> dict[str, Any]:
    d = job.to_dict()
    pq = pending_question(job)
    if pq:
        inp = pq.get("input") if isinstance(pq.get("input"), dict) else {}
        d["pending_question"] = {
            "question": inp.get("question") or pq.get("question") or "Answer required",
            "choices": list(inp.get("choices") or []),
        }
    work = Path(job.work_dir)
    arts = []
    if work.is_dir():
        for p in sorted(work.rglob("*")):
            if p.is_file() and p.suffix.lower() in {".stl", ".step", ".stp", ".json", ".py", ".jpg", ".jpeg", ".png", ".ply", ".obj", ".mtl", ".glb"}:
                rel = str(p.relative_to(work)).replace("\\", "/")
                if "/" not in rel:  # top-level only for listing
                    arts.append({"name": rel, "bytes": p.stat().st_size})
    d["artifacts"] = arts
    return d


def _decode_photo_b64(raw: str) -> bytes:
    s = (raw or "").strip()
    if "," in s and s.lower().startswith("data:"):
        s = s.split(",", 1)[1]
    return base64.b64decode(s)


def _save_scan_frames(work: Path, body: dict[str, Any]) -> int:
    """Save one small batch of camera JPEGs into an existing scan job."""
    frames = body.get("frames")
    if not isinstance(frames, list) or not frames or len(frames) > 4:
        raise ValueError("upload between one and four frames per request")
    image_dir = work / "scan" / "images"
    image_dir.mkdir(parents=True, exist_ok=True)
    try:
        from PIL import Image
    except ImportError as exc:
        raise RuntimeError("Pillow is required to validate scan frames") from exc
    for item in frames:
        if not isinstance(item, dict):
            raise ValueError("each frame needs an index and image data")
        index = int(item.get("index") or 0)
        if index < 1 or index > 48:
            raise ValueError("frame index must be between 1 and 48")
        raw = str(item.get("data_url") or item.get("image") or "")
        data = _decode_photo_b64(raw)
        if not data or len(data) > 900_000:
            raise ValueError("each scan frame must be under 900 KB")
        target = image_dir / f"frame_{index:04d}.jpg"
        if target.exists():
            continue  # idempotent retry after a lost client response
        try:
            with Image.open(BytesIO(data)) as image:
                if image.width < 480 or image.height < 360:
                    raise ValueError("scan frames must be at least 480 × 360 pixels")
                image.convert("RGB").save(target, format="JPEG", quality=90, optimize=True)
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError("scan frame is not a valid image") from exc
    return len(list(image_dir.glob("frame_*.jpg")))


def _save_photo(work: Path, body: dict[str, Any]) -> str | None:
    work.mkdir(parents=True, exist_ok=True)
    supplied = body.get("photos")
    if isinstance(supplied, list) and supplied:
        if len(supplied) > 4:
            raise ValueError("at most four reference images are allowed")
        roles = {"front", "side", "rear", "detail"}
        saved: list[dict[str, str]] = []
        total = 0
        for i, item in enumerate(supplied):
            if isinstance(item, str):
                raw, role = item, ("front" if i == 0 else "detail")
            elif isinstance(item, dict):
                raw = item.get("data_url") or item.get("photo_b64") or item.get("image") or ""
                role = str(item.get("role") or ("front" if i == 0 else "detail")).lower()
            else:
                raise ValueError("each reference image must include image data")
            if role not in roles:
                raise ValueError(f"invalid reference image role: {role}")
            if not raw:
                raise ValueError("each reference image must include image data")
            data = _decode_photo_b64(str(raw))
            if not data or len(data) > 8_000_000:
                raise ValueError("each reference image must be under 8 MB")
            total += len(data)
            if total > 16_000_000:
                raise ValueError("reference images exceed the 16 MB total limit")
            path = work / f"reference_{i + 1:02d}_{role}.jpg"
            path.write_bytes(data)
            saved.append({"path": str(path), "role": role})
        primary = saved[0]["path"]
        (work / "reference_photos.json").write_text(json.dumps(saved, indent=2) + "\n", encoding="utf-8")
        return primary
    b64 = body.get("photo_b64") or body.get("photo_data_url")
    if b64:
        data = _decode_photo_b64(str(b64))
        # Cap ~8 MB decoded
        if len(data) > 8_000_000:
            raise ValueError("photo too large (max ~8MB)")
        path = work / "reference.jpg"
        path.write_bytes(data)
        (work / "reference_photos.json").write_text(
            json.dumps([{"path": str(path), "role": "front"}], indent=2) + "\n", encoding="utf-8"
        )
        return str(path)
    photo = body.get("photo")
    return str(photo) if photo else None


def _lock_for(job_id: str) -> threading.Lock:
    with _RUN_LOCKS_GUARD:
        if job_id not in _RUN_LOCKS:
            _RUN_LOCKS[job_id] = threading.Lock()
        return _RUN_LOCKS[job_id]


def run_job(store: JobStore, job_id: str, *, mode: str | None = None) -> dict[str, Any]:
    lock = _lock_for(job_id)
    if not lock.acquire(blocking=False):
        job = store.get(job_id)
        return {"ok": True, "async": True, "job": _job_public(job) if job else None, "note": "already running"}
    try:
        job = store.get(job_id)
        if not job:
            return {"ok": False, "error": "not found"}
        if job.status in ("succeeded", "failed"):
            return {"ok": True, "job": _job_public(job)}
        job.status = "running"
        store.save(job)
        work = Path(job.work_dir)
        work.mkdir(parents=True, exist_ok=True)
        ctx = ToolContext(work_dir=work)
        if job.photo:
            ctx.reference_photo = Path(job.photo)
        photos_meta = work / "reference_photos.json"
        if photos_meta.is_file():
            try:
                raw_photos = json.loads(photos_meta.read_text(encoding="utf-8"))
                ctx.reference_photos = [
                    (Path(p["path"]), str(p.get("role") or "detail"))
                    for p in raw_photos if isinstance(p, dict) and Path(p.get("path", "")).is_file()
                ][:4]
            except Exception:
                ctx.reference_photos = []
        if not ctx.reference_photos and ctx.reference_photo:
            ctx.reference_photos = [(ctx.reference_photo, "front")]
        targets_path = work / "targets_mm.json"
        if targets_path.is_file():
            try:
                raw_t = json.loads(targets_path.read_text(encoding="utf-8"))
                if isinstance(raw_t, dict):
                    ctx.targets_mm = {k: float(raw_t[k]) for k in ("w", "d", "h") if k in raw_t}
            except Exception:
                pass

        try:
            piece = None
            for pid in FREEZE_PIECES:
                if pid in (job.prompt or "") or (mode == "freeze" and job.prompt.strip() == pid):
                    piece = pid
                    break
            if job.task == "scan":
                from furniture_cad.scan import reconstruct_scan

                def update_scan_progress(value: float, status: str) -> None:
                    job.progress = value
                    job.status_text = status
                    store.save(job)

                summary = reconstruct_scan(
                    work,
                    scale_mm=float(job.meta.get("scale_mm") or 0),
                    scale_span=str(job.meta.get("scale_span") or "longest"),
                    scale_dimension=str(job.meta.get("scale_dimension") or "w"),
                    progress=update_scan_progress,
                )
            else:
                if mode in ("freeze", "oracle") or (job.prompt.strip() in FREEZE_PIECES):
                    piece = job.prompt.strip() if job.prompt.strip() in FREEZE_PIECES else piece
                if mode in ("pipeline", "pipeline_vision", "ir"):
                    from furniture_cad.pipeline import run_pipeline

                    known = dict(ctx.targets_mm or {})
                    summary = run_pipeline(
                        work_dir=work,
                        photo=ctx.reference_photo,
                        known_mm=known or None,
                        class_hint="casegood.console",
                        use_vision=True if mode == "pipeline_vision" else None,
                    )
                elif piece:
                    results = run_tool_script(ctx, freeze_tool_calls(piece))
                    summary = {
                        "mode": "oracle",
                        "piece": piece,
                        "results": results,
                        "parts_count": len(ctx.parts),
                        "last_build": ctx.last_build,
                        "last_plan_totals": (ctx.last_plan or {}).get("totals"),
                        "ok": all(r["result"].get("ok") for r in results)
                        and bool(ctx.last_build and ctx.last_build.get("exported")),
                    }
                else:
                    lim = resolve_limits()
                    from furniture_cad.tools.loop import DEFAULT_MODEL

                    # Prefer cheaper model for repair-ish prompts when configured
                    model = job.model
                    if not model:
                        repair = __import__("os").environ.get("FURNITURE_CAD_REPAIR_MODEL")
                        model = repair or DEFAULT_MODEL
                    summary = run_messages_loop(ctx, prompt=job.prompt, limits=lim, model=model)

            job.log = list(ctx.log)
            job.rounds = int(summary.get("rounds") or len(ctx.log))
            job.spend_usd_approx = float(summary.get("spent_usd_approx") or 0)
            job.result = summary
            if summary.get("stop_reason") == "needs_user" or summary.get("needs_user"):
                job.status = "needs_user"
            elif summary.get("ok"):
                job.status = "succeeded"
            else:
                job.status = "failed"
                job.error = str(summary.get("stop_reason") or summary.get("error") or "failed")
            store.save(job)
            return {"ok": True, "job": _job_public(job)}
        except Exception as e:
            job.status = "failed"
            job.error = f"{type(e).__name__}: {e}"
            store.save(job)
            return {"ok": False, "error": job.error, "job": _job_public(job)}
    finally:
        lock.release()


def start_job_async(store: JobStore, job_id: str, *, mode: str | None = None) -> dict[str, Any]:
    job = store.get(job_id)
    if not job:
        return {"ok": False, "error": "not found"}
    if job.status == "queued":
        job.status = "running"
        store.save(job)

    def _target() -> None:
        run_job(store, job_id, mode=mode)

    threading.Thread(target=_target, daemon=True, name=f"job-{job_id}").start()
    # Give the worker a tick to flip status
    time.sleep(0.05)
    job2 = store.get(job_id)
    return {"ok": True, "async": True, "job": _job_public(job2) if job2 else None}


def make_handler(store: JobStore):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            sys.stderr.write("jobs: " + (fmt % args) + "\n")

        def do_OPTIONS(self) -> None:  # noqa: N802
            self.send_response(204)
            _cors_headers(self)
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802
            path = urlparse(self.path).path.rstrip("/") or "/"
            if path == "/health":
                return _json(self, 200, {"ok": True, "service": "furniture_cad.jobs", "auth": bool(_expected_token())})
            if not _authorized(self):
                return _json(self, 401, {"error": "unauthorized"})
            if path == "/jobs":
                return _json(self, 200, {"jobs": [_job_public(j) for j in store.list()]})

            # /jobs/:id/artifacts/:name
            m_file = re.match(r"^/jobs/([^/]+)/artifacts/(.+)$", path)
            if m_file:
                job = store.get(m_file.group(1))
                if not job:
                    return _json(self, 404, {"error": "not found"})
                name = unquote(m_file.group(2))
                if "/" in name or ".." in name or not _ARTIFACT_SAFE.match(name):
                    return _json(self, 400, {"error": "invalid artifact name"})
                fpath = Path(job.work_dir) / name
                if not fpath.is_file():
                    return _json(self, 404, {"error": "artifact not found"})
                ctype = mimetypes.guess_type(name)[0] or "application/octet-stream"
                return _bytes(self, 200, fpath.read_bytes(), ctype, filename=name)

            # /jobs/:id/artifacts
            m_list = re.match(r"^/jobs/([^/]+)/artifacts$", path)
            if m_list:
                job = store.get(m_list.group(1))
                if not job:
                    return _json(self, 404, {"error": "not found"})
                return _json(self, 200, {"job_id": job.id, "artifacts": _job_public(job).get("artifacts") or []})

            if path.startswith("/jobs/"):
                job = store.get(path.split("/")[2])
                if not job:
                    return _json(self, 404, {"error": "not found"})
                return _json(self, 200, _job_public(job))
            return _json(self, 404, {"error": "not found"})

        def do_POST(self) -> None:  # noqa: N802
            if not _authorized(self):
                return _json(self, 401, {"error": "unauthorized"})
            path = urlparse(self.path).path.rstrip("/") or "/"
            length = int(self.headers.get("content-length") or 0)
            if path.endswith("/frames") and length > 4_000_000:
                return _json(self, 413, {"error": "scan frame batch exceeds 4 MB"})
            raw = self.rfile.read(length) if length else b"{}"
            try:
                body = json.loads(raw.decode("utf-8") or "{}")
            except json.JSONDecodeError:
                return _json(self, 400, {"error": "invalid JSON"})

            if path == "/jobs":
                if not _rate_limit_ok(self):
                    return _json(self, 429, {"error": "rate limit — try again shortly"})
                if not _daily_spend_ok(0.0):
                    return _json(self, 402, {"error": "daily spend cap reached"})
                task = str(body.get("task") or "design").strip().lower()
                if task not in {"design", "scan"}:
                    return _json(self, 400, {"error": "task must be design or scan"})
                scan_meta = body.get("scan") if task == "scan" and isinstance(body.get("scan"), dict) else {}
                if task == "scan":
                    try:
                        scale_mm = float(scan_meta.get("scale_mm") or 0)
                    except (TypeError, ValueError):
                        scale_mm = 0
                    if not 25 <= scale_mm <= 12000:
                        return _json(self, 400, {"error": "scan.scale_mm must be between 25 and 12,000"})
                    if scan_meta.get("scale_span") not in {"longest", "middle", "shortest"}:
                        return _json(self, 400, {"error": "scan.scale_span must be longest, middle, or shortest"})
                    if scan_meta.get("scale_dimension") not in {"w", "d", "h"}:
                        return _json(self, 400, {"error": "scan.scale_dimension must be w, d, or h"})
                prompt = str(body.get("prompt") or ("Reconstruct the captured phone scan" if task == "scan" else "")).strip()
                if not prompt:
                    return _json(self, 400, {"error": "prompt required"})
                design_brief = body.get("design_brief")
                brief_text = None
                if isinstance(design_brief, dict):
                    brief_text = json.dumps(design_brief, ensure_ascii=False, indent=2)
                    if len(brief_text.encode("utf-8")) > 128_000:
                        return _json(self, 413, {"error": "design brief is too large"})
                    prompt += (
                        "\n\nSTRUCTURED BUILD BRIEF (versioned user inputs; honor explicit values, "
                        "treat null values as unspecified, and treat visual boxes as pointers rather than dimensions):\n"
                        + brief_text
                    )
                work = Path(
                    body.get("work_dir")
                    or (store.root / "work" / ("w_" + str(int(time.time() * 1000))))
                )
                try:
                    photo = _save_photo(work, body)
                except Exception as e:
                    return _json(self, 400, {"error": f"photo: {e}"})
                domain = body.get("domain")
                if domain:
                    (work / "domain.txt").write_text(str(domain), encoding="utf-8")
                if brief_text is not None:
                    (work / "design_brief.json").write_text(brief_text + "\n", encoding="utf-8")
                known = body.get("known_mm") or body.get("targets_mm")
                if isinstance(known, dict) and known:
                    targets = {
                        k: float(known[k])
                        for k in ("w", "d", "h")
                        if k in known and known[k] is not None
                    }
                    if targets:
                        (work / "targets_mm.json").write_text(
                            json.dumps(targets, indent=2) + "\n", encoding="utf-8"
                        )
                job = store.create(
                    prompt=prompt,
                    work_dir=work,
                    photo=photo,
                    model=body.get("model"),
                    task=task,
                    meta=scan_meta,
                )
                want_run = bool(body.get("run"))
                async_run = body.get("async", True)
                if want_run:
                    if async_run:
                        return _json(self, 201, start_job_async(store, job.id, mode=body.get("mode")))
                    return _json(self, 200, run_job(store, job.id, mode=body.get("mode")))
                return _json(self, 201, _job_public(job))

            # /jobs/:id/frames — small batches avoid serverless request-size limits.
            m_frames = re.match(r"^/jobs/([^/]+)/frames$", path)
            if m_frames:
                job = store.get(m_frames.group(1))
                if not job:
                    return _json(self, 404, {"error": "not found"})
                if job.task != "scan":
                    return _json(self, 409, {"error": "frames can only be added to scan jobs"})
                if job.status != "queued":
                    return _json(self, 409, {"error": "scan frame upload is closed"})
                try:
                    count = _save_scan_frames(Path(job.work_dir), body)
                except Exception as e:
                    return _json(self, 400, {"error": f"scan frame: {e}"})
                job.meta["frames_uploaded"] = count
                store.save(job)
                return _json(self, 200, {"ok": True, "job_id": job.id, "frames_uploaded": count})

            if path.startswith("/jobs/") and path.endswith("/run"):
                job_id = path.split("/")[2]
                async_run = body.get("async", True)
                if async_run:
                    return _json(self, 200, start_job_async(store, job_id, mode=body.get("mode")))
                return _json(self, 200, run_job(store, job_id, mode=body.get("mode")))

            if path.startswith("/jobs/") and path.endswith("/resume"):
                job_id = path.split("/")[2]
                answer = str(body.get("answer") or "").strip()
                if not answer:
                    return _json(self, 400, {"error": "answer required"})
                # Resume runs sync by default (may take a while); allow async
                if body.get("async"):
                    def _res() -> None:
                        resume_job(store, job_id, answer)

                    job = store.get(job_id)
                    if job and job.status == "needs_user":
                        job.status = "running"
                        store.save(job)
                    threading.Thread(target=_res, daemon=True).start()
                    time.sleep(0.05)
                    job2 = store.get(job_id)
                    return _json(self, 200, {"ok": True, "async": True, "job": _job_public(job2) if job2 else None})
                return _json(self, 200, resume_job(store, job_id, answer))

            return _json(self, 404, {"error": "not found"})

    return Handler


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="furniture_cad job service")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8787)
    p.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    args = p.parse_args(argv)
    store = JobStore(args.root)
    httpd = ThreadingHTTPServer((args.host, args.port), make_handler(store))
    print(json.dumps({"listening": f"http://{args.host}:{args.port}", "root": str(args.root)}))
    httpd.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

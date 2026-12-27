#!/usr/bin/env python3
"""Run the local worker and its authenticated Cloudflare quick tunnel.

Run with the scan virtual environment's Python. Configure Vercel only after
the relay changes in this repository have been deployed.
"""

import argparse
import html
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import signal
import subprocess
import time
import urllib.request
import urllib.parse

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / ".scan-worker"
PYTHON = ROOT / "lab/furniture_cad/.scan-venv/bin/python"
SITE = "https://image-to-cad-gray.vercel.app"
VERCEL = ["npx", "--yes", "vercel@69.10.0"]


def private_file(path, contents):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as out:
        out.write(contents)


def credential(name):
    path = RUNTIME / name
    if not path.exists():
        private_file(path, secrets.token_hex(32))
    return path.read_text().strip()


def local_api_key():
    path = ROOT / ".env"
    if not path.exists():
        return ""
    for line in path.read_text().splitlines():
        if line.startswith("ANTHROPIC_API_KEY="):
            value = line.split("=", 1)[1].strip()
            return shlex.split(value)[0] if value else ""
    return ""


def vercel_configure(worker_url, worker_token, access_key):
    project = RUNTIME / "vercel"
    if not (project / ".vercel/project.json").exists():
        raise RuntimeError("Link .scan-worker/vercel to the existing Vercel project first.")
    for name, value, sensitive in [
        ("WORKER_ACCESS_KEY", access_key, True),
        ("WORKER_JOBS_TOKEN", worker_token, True),
        ("WORKER_JOBS_URL", worker_url, False),
    ]:
        command = VERCEL + ["env", "add", name, "--environment", "production", "--force", "--yes",
                            "--sensitive" if sensitive else "--no-sensitive"]
        result = subprocess.run(command, cwd=project, input=value + "\n", text=True, capture_output=True)
        if result.returncode:
            raise RuntimeError(f"Vercel could not update {name}. Check CLI sign-in and project access.")
        print(f"Updated production {name}.", flush=True)


def phone_code(access_key):
    import qrcode
    import qrcode.image.svg

    url = SITE + "/#worker-key=" + access_key
    image = qrcode.make(url, image_factory=qrcode.image.svg.SvgPathImage, box_size=8, border=4)
    svg = image.to_string().decode()
    page = f"""<!doctype html><meta name="viewport" content="width=device-width">
    <title>Connect your phone</title><body style="font:18px system-ui;max-width:500px;margin:40px auto;padding:20px">
    <h1>Connect your phone</h1><p>Scan this code with the phone camera, then open the link.
    Keep this code private. It grants access to your workshop worker.</p>
    <div style="width:300px;max-width:100%">{svg}</div>
    <p><a href="{html.escape(url, quote=True)}">Connect this browser</a></p></body>"""
    private_file(RUNTIME / "connect-phone.html", page)


def tunnel_healthy(url):
    try:
        with urllib.request.urlopen(url + "/health", timeout=8) as response:
            return bool(json.load(response).get("auth"))
    except OSError:
        # Newly allocated quick tunnels may be negatively cached by local DNS.
        host = urllib.parse.urlparse(url).hostname
        try:
            lookup = subprocess.run(
                ["curl", "-fsS", "--max-time", "10", "-H", "accept: application/dns-json",
                 "https://cloudflare-dns.com/dns-query?name=" + host + "&type=A"],
                capture_output=True, text=True, check=True,
            )
            address = next(a["data"] for a in json.loads(lookup.stdout)["Answer"] if a["type"] == 1)
            response = subprocess.run(
                ["curl", "-fsS", "--max-time", "10", "--resolve", f"{host}:443:{address}", url + "/health"],
                capture_output=True, text=True, check=True,
            )
            return bool(json.loads(response.stdout).get("auth"))
        except (OSError, ValueError, KeyError, StopIteration, subprocess.SubprocessError):
            return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--configure-vercel", action="store_true", help="Update the production worker settings")
    parser.add_argument("--redeploy", action="store_true", help="Redeploy production after updating settings")
    args = parser.parse_args()
    if args.redeploy and not args.configure_vercel:
        parser.error("--redeploy requires --configure-vercel")
    RUNTIME.mkdir(mode=0o700, exist_ok=True)
    os.chmod(RUNTIME, 0o700)
    tunnel = RUNTIME / "cloudflared"
    if not tunnel.exists() or not PYTHON.exists():
        raise RuntimeError("Install the scan environment and cloudflared first. See docs/mac-scan-worker.md.")
    worker_token = credential("worker-token")
    access_key = credential("access-key")
    phone_code(access_key)
    env = os.environ.copy()
    env.update(WORKER_JOBS_TOKEN=worker_token, FURNITURE_CAD_REQUIRE_AUTH="1")
    env["PYTHONPATH"] = str(ROOT / "lab/furniture_cad/src") + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    key = local_api_key()
    if key:
        env["ANTHROPIC_API_KEY"] = key
    children = []
    logs = []
    try:
        worker_log = open(RUNTIME / "worker.log", "a")
        logs.append(worker_log)
        worker = subprocess.Popen(
            [str(PYTHON), "-m", "furniture_cad", "jobs", "--host", "127.0.0.1", "--port", "8787",
             "--root", str(RUNTIME / "jobs")],
            cwd=ROOT, env=env, stdout=worker_log, stderr=subprocess.STDOUT,
        )
        children.append(worker)
        for _ in range(90):
            if worker.poll() is not None:
                raise RuntimeError("Worker stopped. See .scan-worker/worker.log.")
            try:
                with urllib.request.urlopen("http://127.0.0.1:8787/health", timeout=1) as response:
                    if json.load(response).get("auth"):
                        break
            except OSError:
                pass
            time.sleep(1)
        else:
            raise RuntimeError("Worker did not become ready. Check whether port 8787 is in use.")
        tunnel_log_path = RUNTIME / "tunnel.log"
        tunnel_log = open(tunnel_log_path, "w")
        logs.append(tunnel_log)
        proxy = subprocess.Popen(
            [str(tunnel), "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", "http://127.0.0.1:8787"],
            stdout=tunnel_log, stderr=subprocess.STDOUT,
        )
        children.append(proxy)
        worker_url = None
        for _ in range(90):
            if proxy.poll() is not None:
                raise RuntimeError("Tunnel stopped. See .scan-worker/tunnel.log.")
            match = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", tunnel_log_path.read_text())
            if match:
                worker_url = match.group()
                break
            time.sleep(1)
        if not worker_url:
            raise RuntimeError("Tunnel did not start. See .scan-worker/tunnel.log.")
        for _ in range(15):
            if tunnel_healthy(worker_url):
                break
            time.sleep(2)
        else:
            raise RuntimeError("Public tunnel health check failed. See .scan-worker/tunnel.log.")
        print("Local worker and authenticated tunnel are ready.", flush=True)
        if args.configure_vercel:
            vercel_configure(worker_url, worker_token, access_key)
        if args.redeploy:
            result = subprocess.run(VERCEL + ["redeploy", SITE, "--environment", "production", "--no-wait"],
                                    cwd=RUNTIME / "vercel", capture_output=True, text=True)
            if result.returncode:
                raise RuntimeError("Vercel redeployment failed. Redeploy the production project in Vercel.")
            print("Production redeployment requested.", flush=True)
        print("Phone QR code: .scan-worker/connect-phone.html", flush=True)
        print("Keep this process running while using scans. Press Ctrl+C to stop.", flush=True)
        while all(child.poll() is None for child in children):
            time.sleep(3)
        raise RuntimeError("Worker or tunnel stopped. Check the logs and restart with --configure-vercel --redeploy.")
    finally:
        for child in reversed(children):
            if child.poll() is None:
                child.terminate()
        for child in reversed(children):
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()
        for log in logs:
            log.close()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    try:
        main()
    except KeyboardInterrupt:
        print("Worker stopped.")
    except RuntimeError as error:
        raise SystemExit(str(error))

# Image → CAD

Start with an inspiration image and choose the size you want to build. Get an editable **parametric 3D woodworking design** built from real parts and joints, a **build guide**, a **cut list**, and material estimates. The browser viewer helps you review the design; export tools support downstream fabrication.

Product roadmap: [`docs/plans/reference-to-build.md`](docs/plans/reference-to-build.md).

* **Spec-driven CAD workspace**: assembly tree, explode, assembly-sequence animation, section plane, measure (vertex snapping), sliders for dimensions and moving parts, inspector with joinery.
* **Exact boolean engine** for rectilinear parts: mortises, dados, grooves, rabbets and box joints are real geometry; parts are watertight by construction.
* **Design checks**: part-to-part interference, *joint fill* (is every mortise/dado actually filled by its tenon/tongue?), watertightness, bed fit, STL round trip.
* **3D-printing export**: any scale (1:1 … 1:20), parts oriented flat, oversize parts **auto-split with alignment keys** (0.2 mm clearance), parts **nested onto bed plates**, one STL per plate or per part, cut-list CSV, spec JSON.
* **Build guide**: step-by-step pages with parts-needed callouts, exploded arrows, joinery highlighted (material to remove in orange, tenons in green) with dimensions; save as HTML or print to PDF.
* **Picture → design with a built-in critic loop** (Claude): the model writes the spec, the geometry checker audits it, findings go back to the model until it passes.

## Quick start
```bash
npm install            # only needed for tests/build (three.js)
npm run build          # → dist/image-to-cad.html (single file, examples embedded)
open dist/image-to-cad.html          # works from file://
# or serve the source tree (examples are fetched):
npm run serve          # http://localhost:8787
```

## Deploy on Vercel
The site is a static `dist/` build plus a serverless `POST /api/messages` proxy (same path as `npm run serve`).

```bash
npx vercel             # preview
npx vercel --prod      # production
```

In the Vercel project, set `ANTHROPIC_API_KEY` (and optionally `RATE_PER_MIN`). Optional: `POSTHOG_KEY`, `LANGFUSE_PUBLIC_KEY` + `LANGFUSE_SECRET_KEY`, `DATABASE_URL` (Neon HITL store; run `npm run migrate`), and R2 keys for consented image uploads. Secrets never reach the browser on **Server proxy**. Requires **Node ≥ 22**. Weekly inventory regression: `npm run score:golden`.

### Shop-grade Create (worker)
Classic Create uses the Vercel Anthropic proxy. **Shop-grade** needs a long-running worker (build123d + tool loop). Deploy it to Fly and set on Vercel:

- `WORKER_JOBS_URL` — e.g. `https://image-to-cad-worker.fly.dev`
- `WORKER_JOBS_TOKEN` — same secret as on the worker

Full steps: [`docs/deploy-worker.md`](docs/deploy-worker.md) · helper: `scripts/deploy-worker.sh`.

Hobby plans cap serverless request bodies at about 4.5 MB. Pictures are downscaled in the browser first; if a run still fails on size, use the browser API-key provider for that image.

## Designing from a picture
In **Shop-grade**, upload up to four reference images and label them front, side, rear, or detail. Enter the size you want to build and paste any useful product listing details or design changes. Without a target size, the model is a concept and its material quantities remain provisional. The app uses the uploaded images and text you provide; it does not fetch a product page from a URL. **Classic Create** remains available for a faster single-image model.

| Provider | Use when |
|---|---|
| **Server proxy** | Recommended for sharing (Vercel, or `ANTHROPIC_API_KEY=… npm run serve`). The key stays in server env and never reaches the browser. |
| **Claude API key (browser)** | Quick personal use. Your key stays in the page (optionally in localStorage) and calls `api.anthropic.com` directly. Anyone with access to your browser can read it. |
| **Claude (inside claude.ai)** | When the built page is opened as a Claude artifact, it uses the viewer's own Claude account. |

Each round the critic reports spec errors, overlapping parts, unfilled joints and non-watertight parts back to the model. Tick **visual critic** to also send a render next to your picture. The result opens in the viewer and in the **Spec** tab, where you can edit it by hand.
The picture is sent to the provider you choose and nowhere else. A multi-round run with a large model costs real money on your account.

## The spec language
A design is a small JSON file: parametric expressions, parts made of boxes you add and cut (with `fill`-checked joints) or of mesh primitives (cylinders, revolves, extrusions), instances, steps and kinematics. Full reference: [docs/SPEC.md](docs/SPEC.md). Examples in `examples/`:

| Example | Shows |
|---|---|
| `sideboard.json` | 26 part types, pegged mortise-and-tenon, housed dados, box joints, sliding doors, 4 moving parts, a hand-written 35-page guide (auto-exported from `tools/legacy`). |
| `bookshelf.json` | Fully parametric (width, height, depth, shelf count), stopped dados, floating back, rabbeted drawers, drawer sliders. |
| `stool.json` | Mesh primitives with arbitrary rotations (splayed legs). |
| `lamp.json` | Revolves, spheres, custom materials. |

## Tests
```bash
npm test                      # 28 core tests + proxy tests, zero dependencies beyond three
npm run test:browser          # optional UI tests in headless Chromium (see package.json)
```
Core tests cover: the expression parser (including injection attempts), spec validation messages, every example (watertight / 0 interference / every joint filled), fidelity of the sideboard spec against the original generator, **parameter sweeps** (every slider at min, max and mid, all-min and all-max), export at 8 scale/bed combinations (watertight pieces, nothing oversize, volume conserved, everything nests), ZIP/STL round trip with CRC, and the AI loop with a mock model (feedback delivery, parse-failure retry, visual round, best-spec fallback). Browser tests drive the real UI against a fake Anthropic endpoint and attack it with a hostile spec.

## Honest limits
* Solid parts are **axis-aligned boxes** (rotate by 90° steps): no dovetails, mitres, fillets or chamfers. Round or sloped parts use mesh primitives, which render and export fine but are **not** covered by the interference/joint-fill checks and are never split for printing.
* The critic guarantees the model is *geometrically consistent* (no clashes, joints filled), not that it *looks like* your picture. Dimensions come from proportions in the picture unless you give hints; the optional visual critic is the model's own judgement.
* The AI loop is covered by mock-provider and fake-endpoint tests; results with the live API depend on the model you choose.
* Three.js is pinned to r128 (the last build with an official non-module bundle). Porting to ES modules is straightforward.
* Weight estimates multiply volume by density; mesh parts and overlapping boxes can over-count slightly.

## License
MIT. See `LICENSE`.

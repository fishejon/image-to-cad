# Plan: Internet reference to buildable woodworking design

## TLDR

- Turn one or more inspiration images into an editable, parameterized design the user can adapt and build.
- Treat user-entered dimensions as the target size of the new build, not measurements of an available object.
- Show visible design interpretation, hidden-structure assumptions, and confidence before producing shop outputs.
- Derive drawings, cut lists, and stock estimates from the accepted model; keep unconfirmed plans clearly provisional.
- Start with rectilinear furniture and grow coverage from real user projects and reviewed examples.

## Critical decisions

1. **Design from references, not object metrology.** Internet images may be staged, cropped, or perspective distorted. Preserve visible design intent and proportions; do not claim exact recovery of the original object. Physical capture and scale-marker support can remain a separate workflow.
2. **Target dimensions belong to the new design.** User-entered W/D/H constrain the model directly. If no size is chosen, a concept model may be explored, but material quantities are estimates and the plan cannot be presented as shop-ready.
3. **Visible facts and hidden construction stay distinct.** Ask about consequential hidden choices or show them as assumptions with provenance; never invent certainty about joinery, thickness, or unseen parts.
4. **The model is the source of shop outputs.** Cut sizes, quantities, stock use, and drawings must derive from the accepted solids and explicit stock rules, not be separately generated prose.
5. **Prove one focused furniture family first.** Casegoods and simple tables/bookshelves/cabinets lead; curved chairs and sculptural pieces wait for reliable profile and blank workflows.
6. **A user-supplied image is the input contract.** The app accepts uploaded/pasted images. A product URL may be recorded as context, but the app must not imply it fetched or inspected the page unless page import is implemented.
7. **Phone capture is a mobile web workflow, not a native app.** Keep internet-image intake intact and add an optional camera route for objects the user can access. Host over HTTPS and support Add to Home Screen; do not require App Store or Play Store publication. Guided photos are reference evidence, not photogrammetry or measured geometry.

## Product flow

1. Import up to four labeled reference views and optionally paste listing details or dimensions.
2. State the desired build size, materials, stock constraints, and any design changes.
3. Review an image-grounded read-back: visible parts, proportions, material guesses, and hidden assumptions.
4. Generate an editable parametric model with controls for major dimensions and layout.
5. Compare matching views and inspect generated front/side/iso renders; revise with direct controls or natural language.
6. Confirm construction choices, then produce dimensioned drawings, a cut list, and a stock/buying plan.
7. Save the design and export its spec, geometry, drawings, and lists.

### Phone-first scan and build flow

The phone is the primary capture and review surface, not a desktop CAD editor compressed to a narrow screen. Keep the full CAD workspace for desktop and provide a deliberately simpler mobile project flow:

1. **Mobile home:** prominent “Scan an object” start action, “Design from an internet image,” recent projects, and saved scans. Keep the two input paths distinct.
2. **Guided scan:** use the phone’s own rear camera to capture a video or a sequence of overlapping frames while the user walks around a stationary object. Coach distance, movement, lighting, and top/bottom coverage; show capture progress and let the user pause/resume. Ask for a scale target or one known measurement. The site must run on HTTPS and request camera permission.
3. **Scan processing:** preserve source frames; mask the foreground, reject blurred or redundant frames, estimate camera poses, and run dense multi-view reconstruction on a background worker. Return a textured mesh, point cloud, scale, and a report of weak/missing coverage. Do not require an external scanner or native app. Browser LiDAR/depth APIs are not dependable across target phones, so photogrammetry is the baseline capture method.
4. **Scan review:** full-screen touch 3D viewer with clear controls to rotate, zoom, orient upright, crop floor/background, remove stray islands, and mark missing/uncertain regions. Display scan quality and known-scale source beside the model.
5. **CAD interpretation:** propose furniture components from the mesh (boards, panels, legs, rails, drawers, hardware), fit clean parametric solids and surfaces, and identify inferred hidden construction. Let the user edit part counts, labels, and important dimensions in a touch-friendly review.
6. **Build review:** show the reviewed assembly, dimensions, assumptions, and build confidence. Derive the cut list and buy list only from the accepted CAD parts, milling dimensions, stock choices, and allowances. Never turn raw mesh triangles directly into board cuts.
7. **Mobile shop views:** use a simple bottom navigation for Home, Scans, Designs, and Shop. Make lists readable outdoors, with large dimension and quantity text, material totals, and print/export actions. Keep advanced model controls in a separate editor screen.
8. **Saved projects:** retain scan frames, masks, mesh, scale source, quality report, accepted CAD model, and shop outputs in one project; allow re-open, duplicate, rename, and delete.

The first scan MVP is self-contained phone-camera photogrammetry plus background processing. It avoids an App Store release and any outside scanner, but reconstruction requires compute/storage and may have operating costs. It cannot promise reliable dimensions without a known scale and benchmark validation.

## Tasks

### Phase 1 — Correct the input contract and close the current UI gap

- [x] Reword Shop intake and prompt for inspiration images and target build dimensions — `src/ui/shop.js`, `src/ui/app.js`, `README.md`. Implemented; manual verification remains.
- [x] Collect target width, depth, and height and pass entered dimensions as worker targets — `src/ui/shop.js`, `src/ui/app.js`. Implemented; manual verification remains.
- [x] Support up to four uploaded/pasted reference images with user-selectable roles (front, side, rear, detail) and send all selected images to the worker — `src/ui/app.js`, `src/ui/shop.js`, `lab/furniture_cad/src/furniture_cad/jobs/server.py`, `lab/furniture_cad/src/furniture_cad/tools/loop.py`. Code path implemented; manual verification remains.
- [x] Make “no target size yet” an explicit concept-only state; block “ready to build” language and flag cut/material quantities as provisional — `src/ui/shop.js`, `src/ui/app.js`, worker prompt. Code path implemented; manual verification remains.
- [x] Add optional listing details and intended changes; label their contents as user-provided and unverified — `src/ui/shop.js`, `src/ui/app.js`. Code path implemented; manual verification remains. Direct URL import is not implemented and is not implied.

### Phase 2 — Reviewable design interpretation

- [x] Run a separate vision-only pass before generation; show editable part roles/names/counts, aspect proportions, and inferred assumptions — `src/ai/vision.js`, `src/ui/shop.js`, `src/ui/app.js`. Code path implemented; manual verification remains.
- [x] Show approximate per-part bounding regions over the primary reference image — `src/ai/vision.js`, `src/ui/shop.js`, `src/ui/style.css`. Model-proposed overlays are labeled approximate; manual verification remains.
- [x] Make overlay regions selectable and link each selection to its editable inventory row — `src/ui/shop.js`, `src/ui/app.js`, `src/ui/style.css`. Code path implemented; browser verification remains.
- [x] Collect board thickness, top overhang, drawer/shelf/bay counts, leg stance, and edge treatment; validate them and pass them as explicit generation constraints — `src/ui/shop.js`, `src/ui/app.js`. Constraints also inform the initial image read and appear in the review brief; browser verification remains.
- [ ] Wire accepted construction choices and overall dimensions to editable parametric model parameters — `src/core/spec.js`, worker IR/construct path.
- [x] Define a versioned structured build brief shared between intake, worker, and saved browser design — `src/ui/shop.js`, worker jobs API, `docs/SPEC.md`. The brief preserves the user inputs beside worker artifacts; solids are not yet rebuilt from browser parameter edits.
- [x] Record and edit source/confidence for image-read parts; preserve the reviewed inventory with the exported browser design — `src/ai/vision.js`, `src/ui/shop.js`, `src/ui/app.js`. Confidence describes certainty in the visual interpretation, not measurement accuracy; browser verification remains.
- [ ] Carry provenance and confidence onto actual worker geometry, assumptions, and shop lists (user target, image-visible, inferred, defaulted) — worker schemas and artifact pipeline.
- [ ] Ask only about consequential unknowns (e.g. back construction, drawer slides, joinery); let the user accept a labeled default — worker `ask_user`, review UI.

### Phase 3 — Better visual fidelity and usable CAD geometry

- [ ] Improve camera-matched renders and reference comparison for the selected primary image; show front/side/iso and overlay controls without treating perspective-photo IoU as dimensional proof — `src/ui/app.js`, worker render/compare.
- [ ] Expand reusable parametric furniture blocks for the initial scope: panels, shelves, carcasses, drawers, tapered/splayed legs, rails, tops, and common visible profiles — `lab/furniture_cad/src/furniture_cad/blocks/` and constructors.
- [ ] Represent joinery and stock as buildable geometry with clear limits; keep unsupported carved/organic parts as flagged templates or blanks — IR, compiler, derive path.
- [ ] Ensure every major edit updates geometry, drawings, and lists from the same model state — app/store and worker artifact contract.

### Phase 4 — Shop-ready plans and buying

- [ ] Derive finished part sizes, quantities, material, grain direction, and shaping allowances from solids — `lab/furniture_cad/src/furniture_cad/derive.py` and parts pipeline.
- [ ] Add stock selection and nesting for common lumber and sheet goods, respecting grain, kerf, usable length, glue-ups, and waste — stock planner and Lists UI.
- [ ] Generate dimensioned part sheets and assembly drawings; ensure dimensions match compiled geometry — shop exports.
- [ ] Separate confirmed quantities from allowances and unresolved assumptions; optionally add supplier pricing only after a reliable data source exists — Lists UI.

### Phase 5 — Evaluation, reliability, and release

- [ ] Build a licensed/consented evaluation pack from internet-reference images paired with an independently authored, reviewed target design and cut plan — `evals/photos/`.
- [ ] Score visual resemblance separately from target-dimension accuracy, part completeness, cut-list agreement, stock yield, and woodworker buildability — eval scorer and scorecards.
- [ ] Run blind reviews with woodworkers, fix the highest-impact failures, and require no regressions before widening furniture scope.
- [ ] Make the browser app and worker use one clearly named product path; retain Classic as a labeled fallback only if its output contract is explicit — README, UI, deployment docs.
- [ ] Verify worker limits, image-size handling, privacy messaging, saved/resumed jobs, and export behavior before a private beta.
- [x] Add a first-visit “What’s new” guide for the reference-to-build workflow and a toolbar button to reopen it — `src/ui/app.js`, `index.html`.

## MVP acceptance gate

- The user can start from an uploaded internet reference without owning the pictured object.
- At least one target dimension constrains the design; all supplied target dimensions are honored in the model.
- The user can review visible parts and consequential assumptions before treating the output as a plan.
- The reviewed model is editable and produces geometry-derived part quantities and dimensions.
- Unchosen dimensions, hidden construction, and buying allowances are visibly labeled provisional or assumed.
- A small blind set of reviewed casegoods passes target-dimension checks and receives “buildable with minor fixes” or better from a majority of woodworker reviewers.

## Risks and rollback

- Images underdetermine depth and hidden structure; keep assumptions editable and use multiple views when available before claiming high fidelity.
- Large image sets can exceed server request limits; cap count and downscale in the browser, then validate payload limits before release.
- Incorrect lists can waste material. Keep purchase outputs provisional until dimensions, material, stock rules, and model geometry are confirmed.
- Changes in this plan are reversible UI and worker-contract changes. Preserve compatibility with existing single-photo jobs while adding multi-image fields.

## Execution status — 2026-12-14

Implemented in the working tree: inspiration-image framing, target W/D/H intake, up to four labeled reference images delivered to the worker, optional unverified listing/design notes, a pre-build vision-only inventory with editable part roles/names/counts, source, confidence, and assumptions, selectable approximate boxes over detected regions in the primary reference, and a review gate that returns to size selection before opening build lists. Reviewed source inventory is kept with the browser design export. The intake also collects and validates board thickness, overhang, layout counts, leg stance, and edge treatment, then passes them into the image read and generation prompt. README and older physical-photo plans now point to this roadmap.

Automated and browser verification have not been run. The browser preview still uses stock-blank boxes and does not parametrize the worker's STEP solids. A versioned design brief now travels with jobs and is retained in the saved design; the next step is to extend that contract with declared worker parameters and a safe rebuild path, then verify the complete intake → inspect → correction → worker → review → lists path.

## Phone capture implementation — 2026-12-19

- [x] Add an optional phone-camera file input to the existing reference intake, retaining internet-image uploads and the four-image limit — `src/ui/shop.js`, `src/ui/app.js`.
- [x] Let each capture be labeled front, side, rear, or detail before it is added to the image read — `src/ui/shop.js`, `src/ui/app.js`.
- [x] Add mobile-friendly install metadata and a first-use explanation for the hosted web app — `index.html`, `manifest.webmanifest`, `app-icon.svg`, `src/ui/app.js`.
- [x] State that the camera choice can vary by browser and that photos inform interpretation but do not create measured 3D geometry — `src/ui/shop.js`, `src/ui/app.js`.
- [x] Rework phone information architecture around Home, Scan, Review, Designs, and Shop screens; keep the existing full CAD editor as a separate advanced surface — `index.html`, `src/ui/style.css`, `src/ui/app.js`.
- [x] Add local named scan sessions with captured-view thumbnails, reopen, and delete actions — `src/core/store.js`, `src/ui/scan.js`.
- [x] Replace one-shot camera uploads with guided in-browser live-camera capture: low/middle/high passes, overlap coaching, a minimum view count, and user-known scale — `src/ui/scan.js`, `src/ui/style.css`.
- [x] Add an asynchronous scan job contract with batched frame uploads, progress polling, CPU structure-from-motion, sparse point cleanup, and a Poisson surface preview — `lab/furniture_cad/src/furniture_cad/jobs/server.py`, `lab/furniture_cad/src/furniture_cad/scan.py`.
- [x] Apply optional foreground masks before feature extraction and report when masking is unavailable — scan worker.
- [ ] Add dense multi-view stereo reconstruction, camera/coverage confidence, blur rejection, and richer texture; current surface is experimental and may soften details or close openings.
- [ ] Add touch mesh cleanup tools (crop plane, manual background trim, orient to gravity, inspect holes) while retaining source frames for reprocessing.
- [ ] Build mesh-to-CAD reconstruction for the initial furniture scope: propose panel/board parts and simple profiles, fit parametric solids, and require review of inventory and critical dimensions.
- [ ] Produce cut and buying lists only from reviewed CAD solids; track known, scan-derived, inferred, and user-confirmed dimensions separately.
- [ ] Benchmark scans against real furniture with independently measured dimensions and set an explicit acceptable tolerance before presenting lists as build-ready.
- [ ] Verify guided capture and Home Screen launch on current iPhone Safari and Android Chrome over the deployed HTTPS site.

This is an installable mobile web experience, not a native iOS/Android application. A paid mobile developer account and app-store release are not part of the web-first approach. Basic live camera access is available through browser APIs over HTTPS, but depth sensing has limited availability and must not be assumed to work on iPhone Safari. The implemented scan preview is CPU structure-from-motion over background-masked features plus a Poisson surface estimate from sparse points; it is an experimental reference mesh, not dense photogrammetry or metrology. The first CAD draft uses selected camera frames and the user-entered scale, while mesh-to-part extraction is still outstanding. No scan or cut list should be described as dimensionally reliable until the CAD parts have been reviewed and passed the furniture measurement benchmark. External scanner upload is not a prerequisite or dependency.

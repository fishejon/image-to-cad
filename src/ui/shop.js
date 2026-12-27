/* Shop-grade UI: intake → progress → review compare → worker jobs (ui-ux-shop-grade.md). */
(function (g) {
  const CAD = g.CAD || (g.CAD = {});
  const Shop = CAD.shop = CAD.shop || {};

  Shop.STEPS = [
    { id: 'read', label: 'Reading the reference image' },
    { id: 'build', label: 'Building the model' },
    { id: 'check', label: 'Checking against the photo' },
    { id: 'adjust', label: 'Adjusting' },
    { id: 'lists', label: 'Making your lists' }
  ];

  Shop.state = Shop.state || {
    mode: 'shop', /* shop | classic */
    jobId: null,
    jobStatus: null,
    workerOnline: null,
    workerDetail: '',
    round: 0,
    maxRounds: 4,
    stepId: 'read',
    statusLine: '',
    startedAt: 0,
    spendUsd: 0,
    spendCap: 2,
    previews: [],
    bestSpec: null,
    assumptions: [],
    questions: [],
    knownSize: null, /* { dim:'h'|'w'|'d', valueMm, label } */
    noSize: false,
    materialsBrief: '',
    referenceNotes: '',
    designOptions: {
      caseThicknessLabel: '', overhangLabel: '', drawers: '', shelves: '', bays: '',
      legStance: 'reference', edgeProfile: 'reference'
    },
    inspectionStatus: '',
    reviewInventory: null,
    photos: [], /* { url, role } */
    compare: 'side', /* side | overlay | silhouette */
    overlayT: 0.5,
    scopeTier: null, /* full | blank | ask */
    checklist: {},
    domain: 'woodworking',
    lists: null, /* worker lists.json */
    parts: null, /* worker parts.json */
    artifacts: [],
    pollTimer: null,
    pendingQuestion: null,
    cancelRequested: false
  };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  Shop.domainProfiles = {
    woodworking: { label: 'Woodworking', listHint: 'Boards, plywood, and blanks' },
    cabinetry: { label: 'Cabinetry', listHint: 'Sheet goods + edge banding' },
    metal: { label: 'Metal fab', listHint: 'Stock lengths — nesting differs' }
  };

  Shop.workerBase = function () {
    try { return (localStorage.getItem('image-to-cad.worker') || '').replace(/\/$/, ''); } catch (e) { return ''; }
  };

  Shop.setWorkerBase = function (url) {
    try { localStorage.setItem('image-to-cad.worker', url || ''); } catch (e) { /* ignore */ }
  };

  // A phone can import a workshop access key from the Mac's private QR code.
  try {
    const fragment = new URLSearchParams(location.hash.slice(1)), key = fragment.get('worker-key');
    if (key && /^[a-f0-9]{64}$/.test(key)) {
      localStorage.setItem('image-to-cad.worker-access', key);
      history.replaceState(null, '', location.pathname + location.search);
    }
  } catch (_) { /* storage may be unavailable */ }

  Shop.workerFetch = async function (url, init = {}, promptAccess = true) {
    if (!/^\/api\/jobs(?:\/|\?|$)/.test(url)) return fetch(url, init);
    const send = () => {
      const headers = new Headers(init.headers || {});
      try {
        const key = localStorage.getItem('image-to-cad.worker-access');
        if (key) headers.set('x-worker-access', key);
      } catch (_) { /* storage may be unavailable */ }
      return fetch(url, Object.assign({}, init, { headers }));
    };
    let response = await send();
    if (response.status === 401 && promptAccess) {
      const body = await response.clone().json().catch(() => null);
      if (body && body.error && body.error.worker_access_required) {
        const key = (prompt('Enter the workshop access code from your Mac, or scan the QR code shown there.') || '').trim();
        if (/^[a-f0-9]{64}$/.test(key)) {
          try { localStorage.setItem('image-to-cad.worker-access', key); } catch (_) { /* ignore */ }
          response = await send();
        }
      }
    }
    return response;
  };

  Shop.pingWorker = async function () {
    const base = Shop.workerBase();
    try {
      if (base) {
        const r = await fetch(base + '/health');
        Shop.state.workerOnline = r.ok;
        Shop.state.workerDetail = r.ok ? 'direct Worker URL' : ('health HTTP ' + r.status);
        return r.ok;
      }
      const r = await Shop.workerFetch('/api/jobs', { cache: 'no-store' }, false);
      if (r.status === 503) {
        Shop.state.workerOnline = false;
        Shop.state.workerDetail = 'WORKER_JOBS_URL unset on server';
        return false;
      }
      if (r.status === 401 || r.status === 403) {
        Shop.state.workerOnline = false;
        Shop.state.workerDetail = 'unauthorized — set WORKER_JOBS_TOKEN on Vercel (same as Fly) and redeploy';
        return false;
      }
      Shop.state.workerOnline = r.ok;
      Shop.state.workerDetail = r.ok ? 'via /api/jobs' : ('HTTP ' + r.status);
      return Shop.state.workerOnline;
    } catch (e) {
      Shop.state.workerOnline = false;
      Shop.state.workerDetail = e.message || 'unreachable';
      return false;
    }
  };

  Shop.persistJob = function (doc) {
    if (!doc) return;
    doc.shopJobId = Shop.state.jobId;
    doc.shopMode = Shop.state.mode;
    try {
      const raw = localStorage.getItem('image-to-cad.shopRun');
      const o = raw ? JSON.parse(raw) : {};
      o.jobId = Shop.state.jobId;
      o.docId = doc.id;
      o.at = Date.now();
      localStorage.setItem('image-to-cad.shopRun', JSON.stringify(o));
    } catch (e) { /* ignore */ }
  };

  Shop.restoreJobHint = function () {
    try {
      const o = JSON.parse(localStorage.getItem('image-to-cad.shopRun') || 'null');
      if (o && o.jobId) return o;
    } catch (e) { /* ignore */ }
    return null;
  };

  Shop.progressHtml = function () {
    const st = Shop.state;
    const elapsed = st.startedAt ? Math.round((Date.now() - st.startedAt) / 1000) : 0;
    const steps = Shop.STEPS.map(s => {
      const on = s.id === st.stepId;
      const done = Shop.STEPS.findIndex(x => x.id === st.stepId) > Shop.STEPS.findIndex(x => x.id === s.id);
      return `<li class="${done ? 'done' : ''}${on ? ' on' : ''}">${esc(s.label)}</li>`;
    }).join('');
    const prev = st.previews.length
      ? `<div class="shopPrev"><img src="${st.previews[st.previews.length - 1]}" alt="Round preview"><button type="button" class="btn sm" id="shopPrevPrev" ${st.previews.length < 2 ? 'disabled' : ''}>Previous round</button></div>`
      : '<div class="card" style="font-size:12px;color:var(--dim)">Preview appears after each round.</div>';
    const worker = st.workerOnline === true ? 'Worker online' : st.workerOnline === false ? 'Worker offline' : 'Checking worker…';
    const nearCap = st.spendUsd >= st.spendCap * 0.85;
    const capWarn = nearCap
      ? `<div class="card warn" role="status"><b>Near spend cap</b> ~$${Number(st.spendUsd).toFixed(2)} of $${st.spendCap} — stop and keep best, or continue.</div>`
      : '';
    return `<div class="shopProgress" role="status" aria-live="polite">
      ${capWarn}
      <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
        <span class="statusBadge" data-st="${st.workerOnline ? 'good' : 'check'}">${esc(worker)}</span>
        <span style="font-size:12px;color:var(--dim)">Round ${st.round || '—'} of ${st.maxRounds}</span>
        <span style="font-size:12px;color:var(--dim)">${elapsed}s elapsed · typical 2–8 min</span>
        <span style="font-size:12px;color:var(--dim)">Spend ~$${Number(st.spendUsd || 0).toFixed(2)} / $${st.spendCap}</span>
      </div>
      <ol class="shopSteps">${steps}</ol>
      <div class="card" id="shopStatusLine"><b>Now:</b> ${esc(st.statusLine || 'Starting…')}</div>
      ${st.pendingQuestion ? `<div class="card warn" id="shopAskCard"><b>Question</b><div style="margin-top:6px">${esc(st.pendingQuestion.question || '')}</div>
        ${(st.pendingQuestion.choices || []).map(c => `<button type="button" class="btn sm" data-shop-ans="${esc(c)}" style="margin:4px 4px 0 0">${esc(c)}</button>`).join('')}
        <textarea id="shopAskAns" rows="2" placeholder="Your answer" style="width:100%;margin-top:8px;background:var(--panel2);border:1px solid var(--line);border-radius:6px;padding:6px"></textarea>
        <button class="btn pri sm" id="shopAskSend" style="width:100%;margin-top:6px">Send answer</button>
      </div>` : ''}
      ${prev}
      <div class="grid2" style="margin-top:8px">
        <button class="btn pri sm" id="shopStopKeep">Stop and keep best</button>
        <button class="btn sm" id="shopBg">Run in background</button>
      </div>
      <button class="btn sm" id="shopCancel" style="width:100%;margin-top:6px">Cancel with no result</button>
    </div>`;
  };

  Shop.compareHtml = function (photoUrl) {
    const st = Shop.state;
    if (!photoUrl) return '<div class="card">No reference photo yet.</div>';
    return `<div class="shopCompare">
      <div class="mtabs">
        <button type="button" class="btn sm${st.compare === 'side' ? ' on' : ''}" data-cmp="side">Side by side</button>
        <button type="button" class="btn sm${st.compare === 'overlay' ? ' on' : ''}" data-cmp="overlay">Overlay</button>
        <button type="button" class="btn sm${st.compare === 'silhouette' ? ' on' : ''}" data-cmp="silhouette">Silhouette</button>
      </div>
      <div class="shopCmpBody" data-mode="${esc(st.compare)}">
        <div class="shopCmpPhoto"><img src="${photoUrl}" alt="Reference"></div>
        <div class="shopCmpModel" id="shopCmpModelSlot"><div class="card" style="font-size:12px;color:var(--dim)">Model view stays in the main viewport — use this photo for comparison.</div></div>
      </div>
      ${st.compare === 'overlay' ? `<input type="range" id="shopOverlay" min="0" max="100" value="${Math.round(st.overlayT * 100)}" style="width:100%">` : ''}
    </div>`;
  };

  Shop.timelineHtml = function (log) {
    const lines = (log || []).slice(-40);
    if (!lines.length) return '<div class="card">No run log yet.</div>';
    return `<div class="shopTimeline"><h3>Run timeline</h3>
      <ol>${lines.map((m, i) => `<li><span class="n">${i + 1}</span> ${esc(typeof m === 'string' ? m : JSON.stringify(m))}</li>`).join('')}</ol>
      <button class="btn sm" id="shopCopyLog">Copy log</button></div>`;
  };

  Shop.intakeHtml = function () {
    const st = Shop.state;
    const photos = st.photos.map((p, i) => `<div class="shopPhotoChip"><img src="${p.url}" alt=""><select aria-label="Reference view ${i + 1} type" data-role="${i}" class="btn sm">${['front', 'side', 'rear', 'detail'].map(role => `<option value="${role}"${(p.role || 'front') === role ? ' selected' : ''}>${role}</option>`).join('')}</select><button type="button" data-rm="${i}" class="btn sm">×</button></div>`).join('');
    const size = st.knownSize || {};
    const opts = st.designOptions || {};
    return `<div class="shopIntake">
      <h3>New design · Shop-grade</h3>
      <p class="card" style="font-size:12px;color:var(--dim)">Start from an inspiration image, then choose the size you want to build. The pictured piece does not need to be available to measure.</p>
      <div id="shopDrop" class="shopDrop"><div><b>Choose reference photos</b></div>
        <div style="font-size:12px;color:var(--dim);margin-top:4px">Upload internet images or capture a piece you can access. Add up to four views.</div>
        <input type="file" id="shopFile" accept="image/*" multiple hidden></div>
      <div class="shopCaptureTools">
        <label for="shopCaptureRole">Next camera view</label>
        <select id="shopCaptureRole" class="btn sm"><option value="front">Front</option><option value="side">Side</option><option value="rear">Rear</option><option value="detail">Detail</option></select>
        <button type="button" id="shopCapture" class="btn pri"${st.photos.length >= 4 ? ' disabled' : ''}>Capture with phone camera</button>
        <input type="file" id="shopCamera" accept="image/*" capture="environment" hidden>
      </div>
      <p class="card shopCaptureNote">For an object you can walk around, capture front, side, rear, and detail views. If your browser opens the photo library, choose its camera option. These photos help interpret the design; they don’t create a measured 3D scan.</p>
      <div class="shopPhotoRow">${photos || ''}</div>
      <div id="shopPhotoWarn" class="card warn" style="display:none;margin-top:8px"></div>
      <h3>Reference details or changes <span style="font-size:11px;color:var(--dim)">(optional)</span></h3>
      <textarea id="shopReferenceNotes" rows="3" placeholder="Paste listing details or dimensions, and describe any changes you want to make" style="width:100%;box-sizing:border-box;background:var(--panel2);border:1px solid var(--line);border-radius:6px;padding:6px">${esc(st.referenceNotes)}</textarea>
      <h3>Target build size <span style="font-size:11px;color:var(--dim)">(optional)</span></h3>
      <div class="shopTargetSize">
        <label style="font-size:12px">Width<input id="shopWidth" type="text" value="${esc(size.wLabel || '')}" placeholder="e.g. 48 in" style="display:block;width:100%;box-sizing:border-box;background:var(--panel2);border:1px solid var(--line);border-radius:6px;padding:6px"></label>
        <label style="font-size:12px">Depth<input id="shopDepth" type="text" value="${esc(size.dLabel || '')}" placeholder="e.g. 18 in" style="display:block;width:100%;box-sizing:border-box;background:var(--panel2);border:1px solid var(--line);border-radius:6px;padding:6px"></label>
        <label style="font-size:12px">Height<input id="shopHeight" type="text" value="${esc(size.hLabel || '')}" placeholder="e.g. 32 in" style="display:block;width:100%;box-sizing:border-box;background:var(--panel2);border:1px solid var(--line);border-radius:6px;padding:6px"></label>
      </div>
      <div class="chk" style="margin-top:6px"><input type="checkbox" id="shopNoSize"${st.noSize ? ' checked' : ''}><label for="shopNoSize">I haven’t chosen a size yet — keep scale and buying quantities provisional</label></div>
      <h3>Materials (optional)</h3>
      <textarea id="shopMats" rows="2" placeholder="e.g. oak, ¾″ plywood back" style="width:100%;background:var(--panel2);border:1px solid var(--line);border-radius:6px;padding:6px">${esc(st.materialsBrief)}</textarea>
      <details class="shopDesignOptions"><summary>Construction choices <span>(optional)</span></summary>
        <div class="shopDesignGrid">
          <label>Board thickness<input id="shopCaseThickness" type="text" value="${esc(opts.caseThicknessLabel || '')}" placeholder="e.g. 3/4 in" /></label>
          <label>Top overhang<input id="shopOverhang" type="text" value="${esc(opts.overhangLabel || '')}" placeholder="e.g. 1 in" /></label>
          <label>Drawer count<input id="shopDrawers" type="number" min="0" max="40" step="1" value="${esc(opts.drawers || '')}" placeholder="Use image count" /></label>
          <label>Shelf count<input id="shopShelves" type="number" min="0" max="40" step="1" value="${esc(opts.shelves || '')}" placeholder="Use image count" /></label>
          <label>Open bay count<input id="shopBays" type="number" min="0" max="20" step="1" value="${esc(opts.bays || '')}" placeholder="Use image layout" /></label>
          <label>Leg stance<select id="shopLegStance"><option value="reference"${(opts.legStance || 'reference') === 'reference' ? ' selected' : ''}>Follow reference</option><option value="vertical"${opts.legStance === 'vertical' ? ' selected' : ''}>Vertical</option><option value="splayed"${opts.legStance === 'splayed' ? ' selected' : ''}>Splayed</option><option value="tapered"${opts.legStance === 'tapered' ? ' selected' : ''}>Tapered</option></select></label>
          <label>Edge treatment<select id="shopEdgeProfile"><option value="reference"${(opts.edgeProfile || 'reference') === 'reference' ? ' selected' : ''}>Follow reference</option><option value="square"${opts.edgeProfile === 'square' ? ' selected' : ''}>Square</option><option value="eased"${opts.edgeProfile === 'eased' ? ' selected' : ''}>Lightly eased</option><option value="roundover"${opts.edgeProfile === 'roundover' ? ' selected' : ''}>Roundover</option><option value="chamfer"${opts.edgeProfile === 'chamfer' ? ' selected' : ''}>Chamfer</option></select></label>
        </div>
      </details>
      <h3>Domain</h3>
      <select id="shopDomain" class="btn" style="width:100%">${Object.keys(Shop.domainProfiles).map(k =>
        `<option value="${esc(k)}"${(st.domain || 'woodworking') === k ? ' selected' : ''}>${esc(Shop.domainProfiles[k].label)}</option>`).join('')}</select>
      <h3>Run mode</h3>
      <div class="shopModes">
        <label class="shopMode${st.mode === 'shop' ? ' on' : ''}"><input type="radio" name="shopMode" value="shop"${st.mode === 'shop' ? ' checked' : ''}> <b>Shop-grade</b><span>Real geometry + lists · several minutes · worker</span></label>
        <label class="shopMode${st.mode === 'classic' ? ' on' : ''}"><input type="radio" name="shopMode" value="classic"${st.mode === 'classic' ? ' checked' : ''}> <b>Classic</b><span>Faster simple shapes · Vercel proxy</span></label>
      </div>
      <p style="font-size:11px;color:var(--dim)">Reference images are sent to your selected model provider for analysis and to the Shop-grade worker for model generation. This screen does not add them to a training dataset. Model calls may incur provider costs.</p>
      <button class="btn pri" id="shopContinue" style="width:100%;margin-top:10px" disabled>${st.mode === 'classic' ? 'Continue to Classic Create' : 'Continue to read-back'}</button>
    </div>`;
  };

  Shop.readbackHtml = function (inventory) {
    const st = Shop.state;
    const inv = st.reviewInventory || inventory || {};
    let parts = Array.isArray(inv.parts) ? inv.parts.slice(0, 16) : [];
    if (!Array.isArray(inv.parts) && inv.counts) {
      parts = Object.entries(inv.counts).filter(([, count]) => Number(count) > 0)
        .map(([role, count]) => ({ role, count, shape: 'unknown' }));
    }
    const roleOptions = ['leg', 'top', 'side', 'drawer', 'door', 'shelf', 'rail', 'panel', 'stretcher', 'arm', 'seat', 'back', 'frame', 'cushion', 'other'];
    const partRows = parts.length ? parts.map((p, i) => {
      const role = roleOptions.includes(String(p.role || 'other')) ? String(p.role || 'other') : 'other';
      const name = String(p.name || role);
      const count = p.count == null ? 1 : Math.min(100, Math.max(0, Math.round(Number(p.count) || 0)));
      const provenanceOptions = ['image-visible', 'inferred', 'user-specified', 'defaulted', 'unknown'];
      const provenance = provenanceOptions.includes(p.provenance) ? p.provenance : 'unknown';
      const confidence = Math.round(Math.max(0, Math.min(1, Number.isFinite(Number(p.confidence)) ? Number(p.confidence) : 0.5)) * 100);
      return `<tr id="shopInvRow-${i}" data-inv-row="${i}"><td><select data-inv-role="${i}" class="btn sm">${roleOptions.map(r => `<option value="${r}"${r === role ? ' selected' : ''}>${r}</option>`).join('')}</select></td><td><input data-inv-name="${i}" value="${esc(name)}" aria-label="Part label" style="width:100%;background:var(--panel2);border:1px solid var(--line);border-radius:4px;padding:3px"></td><td><input data-inv-count="${i}" type="number" min="0" max="100" step="1" value="${count}" aria-label="Part count" style="width:4.5em;background:var(--panel2);border:1px solid var(--line);border-radius:4px;padding:3px"></td><td><select data-inv-provenance="${i}" aria-label="Part evidence source" class="btn sm">${provenanceOptions.map(x => `<option value="${x}"${x === provenance ? ' selected' : ''}>${x.replace('-', ' ')}</option>`).join('')}</select></td><td><input data-inv-confidence="${i}" type="range" min="0" max="100" step="5" value="${confidence}" aria-label="Confidence in part interpretation"><span id="shopConfidence-${i}">${confidence}%</span></td><td><button type="button" data-inv-remove="${i}" class="btn sm" aria-label="Remove part">×</button></td></tr>`;
    }).join('') : `<tr><td colspan="6" style="color:var(--dim)">${st.inspectionStatus === 'analyzing' ? 'Reading visible parts from your reference images…' : st.inspectionStatus === 'failed' ? 'Could not analyze the images. You can still add visible parts manually.' : 'No parts detected yet. Add the parts you want the design to include.'}</td></tr>`;
    const primaryPhoto = st.photos[0];
    const boxes = parts.map((p, i) => {
      const b = p.bbox_primary_1000;
      if (!Array.isArray(b) || b.length < 4 || !b.slice(0, 4).every(v => Number.isFinite(Number(v)))) return '';
      const x0 = Math.max(0, Math.min(999, Number(b[0]))), y0 = Math.max(0, Math.min(999, Number(b[1])));
      const x1 = Math.max(x0 + 1, Math.min(1000, Number(b[2]))), y1 = Math.max(y0 + 1, Math.min(1000, Number(b[3])));
      const label = esc(p.name || p.role || 'Part');
      return `<g class="shopBox" data-shop-box="${i}" style="--box-color:hsl(${(i * 67 + 205) % 360} 80% 55%)"><rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" rx="8"></rect><text x="${x0 + 6}" y="${Math.min(990, y0 + 26)}">${i + 1}. ${label}</text></g>`;
    }).join('');
    const overlay = primaryPhoto && boxes ? `<div class="shopImageOverlay"><img src="${primaryPhoto.url}" alt="Primary reference with detected part regions"><svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">${boxes}</svg></div><p class="card" style="font-size:11px;color:var(--dim)">Approximate image regions, not measurements. Select a box to jump to its part row.</p>` : '';
    const aspect = inv.aspect ? `Estimated proportions W:D:H ${[inv.aspect.w, inv.aspect.d, inv.aspect.h].map(x => (+x || 0).toFixed(2)).join(' : ')} (review against your target size).` : '';
    const inventoryNotes = inv.notes ? `<p class="card" style="font-size:12px">Image read: ${esc(inv.notes)}</p>` : '';
    const target = st.knownSize && !st.noSize ? [
      st.knownSize.wLabel && 'W ' + st.knownSize.wLabel,
      st.knownSize.dLabel && 'D ' + st.knownSize.dLabel,
      st.knownSize.hLabel && 'H ' + st.knownSize.hLabel
    ].filter(Boolean).join(' × ') : 'Not chosen — model and quantities stay provisional';
    const refs = st.photos.map((p, i) => `${i + 1}. ${esc(p.role || 'detail')}${i === 0 ? ' (primary view)' : ''}`).join('<br>') || 'No reference image selected';
    const briefRows = [
      ['Reference views', refs],
      ['Target build size', esc(target)],
      ['Materials', esc(st.materialsBrief || 'Not specified; defaults will be labeled')],
      ['Listing details / changes', esc(st.referenceNotes || 'None provided')],
      ['Construction choices', esc(Shop.designOptionLines().join('; ') || 'Use image interpretation and labeled defaults')]
    ].map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('');
    const inferredAssumptions = [];
    if (Array.isArray(inv.joineryGuess) && inv.joineryGuess.length) inferredAssumptions.push('Inferred joinery (confirm before cutting): ' + inv.joineryGuess.join(', '));
    if (Array.isArray(inv.materialsGuess) && inv.materialsGuess.length) inferredAssumptions.push('Image-based material guess: ' + inv.materialsGuess.join(', '));
    const assumptions = Shop.state.assumptions.length
      ? Shop.state.assumptions
      : [
        Shop.state.noSize ? 'Target build size not chosen: dimensions and buying quantities are provisional' : 'Part dimensions follow your target build size',
        Shop.state.designOptions && Shop.state.designOptions.caseThicknessMm > 0
          ? 'Board thickness is user specified; confirm its fit with the final joinery and stock choices'
          : 'Board thickness and hidden construction need confirmation',
        ...inferredAssumptions,
        Shop.state.materialsBrief ? 'Chosen material: ' + Shop.state.materialsBrief : 'Material choice not confirmed'
      ];
    if (!Shop.state.assumptions.length && Shop.state.inspectionStatus !== 'analyzing') Shop.state.assumptions = assumptions;
    const assumptionMarkup = Shop.state.inspectionStatus === 'analyzing'
      ? '<p class="card" style="font-size:12px;color:var(--dim)">Assumptions will appear when the image read is complete.</p>'
      : `<ul id="shopAssume">${assumptions.map((a, i) => `<li><input data-as="${i}" value="${esc(a)}" style="width:100%;background:var(--panel2);border:1px solid var(--line);border-radius:4px;padding:2px 4px"></li>`).join('')}</ul>`;
    return `<div class="shopReadback">
      <h3>Review the design brief</h3>
      <p class="card" style="font-size:12px;color:var(--dim)">Check the initial image read and correct visible part types or counts. Hidden joinery and construction remain assumptions until you confirm them.</p>
      <table class="shopBrief">${briefRows}</table>
      <h3>Visible parts to include</h3>
      <p class="card" style="font-size:11px;color:var(--dim)">Evidence tells you whether a part is visible, inferred, or user specified. Adjust confidence before generation; it records certainty in the image read, not dimensional accuracy.</p>
      ${inventoryNotes}
      ${overlay}
      ${aspect ? `<p class="card" style="font-size:12px;color:var(--dim)">${esc(aspect)}</p>` : ''}
      <table class="shopInventory"><thead><tr><th>Role</th><th>Part label</th><th>Count</th><th>Evidence</th><th>Confidence</th><th></th></tr></thead><tbody>${partRows}</tbody></table>
      <button type="button" id="shopAddPart" class="btn sm" style="margin-top:6px">Add visible part</button>
      <h3>Starting assumptions</h3>
      ${assumptionMarkup}
      <h3>Questions</h3>
      <div class="card" style="font-size:12px;color:var(--dim)">At most two questions when something is ambiguous. Skip = use best guess.</div>
      <div id="shopQs"></div>
      <button class="btn pri" id="shopStartBuild" style="width:100%;margin-top:10px"${st.inspectionStatus === 'analyzing' ? ' disabled' : ''}>${st.inspectionStatus === 'analyzing' ? 'Reading reference images…' : 'Generate draft model'}</button>
      <button class="btn sm" id="shopBackIntake" style="width:100%;margin-top:6px">Back</button>
    </div>`;
  };

  Shop.reviewSummaryHtml = function (opts) {
    opts = opts || {};
    const match = opts.matchLabel || 'Close';
    const badge = (CAD.uiTerms && CAD.uiTerms.statusBadge) ? CAD.uiTerms.statusBadge : function (k) { return k; };
    return `<div class="shopReview">
      <div class="card"><b>Review</b>
        <div style="margin-top:6px">${badge(match === 'Match' || match === 'Good' ? 'good' : match === 'Close' || match === 'Close+' ? 'close' : 'check')} photo match ·
          ${esc(opts.knownSize ? 'target size set' : 'size estimated')} ·
          ${esc(String(opts.partCount || '—'))} part types</div>
        <div style="font-size:12px;color:var(--dim);margin-top:6px">${esc(opts.sizeNote || (opts.knownSize ? 'Model dimensions follow your chosen build size' : 'Choose a build size before treating the lists as ready to use'))}</div>
      </div>
      <div class="grid2" style="margin-top:8px">
        <button class="btn pri sm" id="shopAccept">${opts.knownSize ? 'Accept and plan the build' : 'Choose a size to plan the build'}</button>
        <button class="btn sm" id="shopFix">Fix something</button>
      </div>
      <button class="btn sm" id="shopRetry" style="width:100%;margin-top:6px">Try again</button>
    </div>`;
  };

  Shop.scopeBannerHtml = function () {
    const t = Shop.state.scopeTier;
    if (!t || t === 'full') return '';
    if (t === 'blank') return `<div class="card warn"><b>Shaped blank estimate</b> This piece is organic or sculpted. Lists show blank stock sizes, not CNC toolpaths.</div>`;
    if (t === 'ask') return `<div class="card warn"><b>Need more detail</b> The photo isn’t enough for a full model. Answer the question or try another photo.</div>`;
    return '';
  };

  Shop.apiRoot = function () {
    const base = Shop.workerBase();
    return base || '';
  };

  Shop.jobsUrl = function (path) {
    path = path || '';
    const root = Shop.apiRoot();
    if (root) return root + (path.startsWith('/jobs') ? path : '/jobs' + path);
    const suffix = path.replace(/^\/jobs\/?/, '').replace(/^\//, '');
    return '/api/jobs' + (suffix ? '?workerPath=' + encodeURIComponent(suffix.split('/').map(decodeURIComponent).join('/')) : '');
  };

  Shop.fetchJson = async function (path, init) {
    const r = await Shop.workerFetch(Shop.jobsUrl(path), Object.assign({ cache: 'no-store' }, init || {}));
    const text = await r.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch (e) { body = { raw: text }; }
    if (!r.ok) {
      const msg = (body && body.error && (body.error.message || body.error)) || body.error || ('HTTP ' + r.status);
      const err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
      err.status = r.status;
      err.body = body;
      throw err;
    }
    return body;
  };

  Shop.buildPrompt = function () {
    const st = Shop.state;
    const bits = [
      'Create a buildable woodworking design inspired by the reference image. The user may be adapting an online inspiration image; do not assume they own or can measure the pictured object.',
      'Produce an assembly (STL/STEP) and cut/material lists via tools.',
      'Domain profile: ' + (st.domain || 'woodworking') + '.'
    ];
    if (st.knownSize && !st.noSize) {
      const names = { wMm: 'width', dMm: 'depth', hMm: 'height' };
      const targets = Object.keys(names).filter(k => Number(st.knownSize[k]) > 0)
        .map(k => names[k] + ' ' + Math.round(Number(st.knownSize[k])) + ' mm');
      if (targets.length) bits.push('AUTHORITATIVE TARGET BUILD SIZE (adapt the reference design to these overall dimensions): ' + targets.join(', ') + '.');
    } else {
      bits.push('The user has not chosen a target build size. Preserve proportions and label all dimensions and buying quantities as provisional estimates; ask the user to choose a target size before presenting the plan as ready to build.');
    }
    if (st.materialsBrief) bits.push('Materials: ' + st.materialsBrief);
    if (st.referenceNotes) bits.push('User-provided reference/listing details and design changes (not independently verified): ' + st.referenceNotes);
    Shop.designOptionLines().forEach(line => bits.push('USER BUILD CONSTRAINT: ' + line));
    if (st.reviewInventory) bits.push('USER-REVIEWED VISIBLE PART INVENTORY (use these roles and counts; count zero means omit the part. provenance and confidence describe how certain the image interpretation is; image boxes are pointers, never dimensions): ' + JSON.stringify(st.reviewInventory));
    (st.assumptions || []).forEach(a => bits.push('Assumption: ' + a));
    if (st.photos.length > 1) bits.push('User provided labeled reference views: ' + st.photos.map((p, i) => (i + 1) + '=' + (p.role || 'detail')).join(', ') + '. The first image is the primary appearance reference.');
    return bits.join(' ');
  };

  Shop.designOptionLines = function () {
    const o = Shop.state.designOptions || {};
    const lines = [];
    if (o.caseThicknessMm > 0) lines.push('use nominal board thickness ' + Math.round(o.caseThicknessMm) + ' mm for the main case/frame stock');
    if (o.overhangMm >= 0 && o.overhangLabel) lines.push('set the tabletop overhang beyond the supporting case/frame edges to ' + Math.round(o.overhangMm) + ' mm; apply evenly unless the reference or user notes specify otherwise');
    if (o.drawers !== '' && o.drawers != null) lines.push('drawer count = ' + Number(o.drawers) + ' (overrides image inference)');
    if (o.shelves !== '' && o.shelves != null) lines.push('shelf count = ' + Number(o.shelves) + ' (overrides image inference)');
    if (o.bays !== '' && o.bays != null) lines.push('open bay count = ' + Number(o.bays) + ' (overrides image inference)');
    if (o.legStance && o.legStance !== 'reference') lines.push('leg stance = ' + o.legStance);
    if (o.edgeProfile && o.edgeProfile !== 'reference') lines.push('visible edge treatment = ' + o.edgeProfile);
    return lines;
  };

  Shop.buildDesignBrief = function () {
    const st = Shop.state, o = st.designOptions || {};
    const target = st.knownSize && !st.noSize ? {
      w: Number(st.knownSize.wMm) || null,
      d: Number(st.knownSize.dMm) || null,
      h: Number(st.knownSize.hMm) || null
    } : null;
    return {
      schema_version: 1,
      source_images: (st.photos || []).slice(0, 4).map((p, i) => ({ index: i + 1, role: p.role || (i ? 'detail' : 'front') })),
      target_build_mm: target,
      material_request: st.materialsBrief || '',
      reference_notes: st.referenceNotes || '',
      construction: {
        board_thickness_mm: Number(o.caseThicknessMm) || null,
        top_overhang_mm: o.overhangLabel ? Number(o.overhangMm) : null,
        drawers: o.drawers === '' || o.drawers == null ? null : Number(o.drawers),
        shelves: o.shelves === '' || o.shelves == null ? null : Number(o.shelves),
        open_bays: o.bays === '' || o.bays == null ? null : Number(o.bays),
        leg_stance: o.legStance || 'reference',
        edge_treatment: o.edgeProfile || 'reference'
      },
      reviewed_inventory: st.reviewInventory ? JSON.parse(JSON.stringify(st.reviewInventory)) : null,
      assumptions: (st.assumptions || []).slice()
    };
  };

  Shop.createAndRunJob = async function () {
    const st = Shop.state;
    const photo = (st.photos[0] && st.photos[0].url) || null;
    const body = {
      prompt: Shop.buildPrompt(),
      photo_b64: photo,
      photos: st.photos.slice(0, 4).map(p => ({ role: p.role || 'detail', data_url: p.url })),
      design_brief: Shop.buildDesignBrief(),
      domain: st.domain || 'woodworking',
      run: true,
      async: true
    };
    /* User-selected target build size → worker targets_mm (authoritative). */
    if (st.knownSize && !st.noSize && (st.knownSize.valueMm || st.knownSize.wMm || st.knownSize.dMm || st.knownSize.hMm)) {
      const known = {};
      if (st.knownSize.valueMm) {
        const axis = st.knownSize.dim === 'w' ? 'w' : st.knownSize.dim === 'd' ? 'd' : 'h';
        known[axis] = Math.round(Number(st.knownSize.valueMm));
      }
      if (st.knownSize.wMm) known.w = Math.round(Number(st.knownSize.wMm));
      if (st.knownSize.dMm) known.d = Math.round(Number(st.knownSize.dMm));
      if (st.knownSize.hMm) known.h = Math.round(Number(st.knownSize.hMm));
      body.known_mm = known;
      body.targets_mm = known;
    }
    const created = await Shop.fetchJson('/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const job = created.job || created;
    st.jobId = job.id;
    st.jobStatus = job.status;
    st.spendUsd = job.spend_usd_approx || 0;
    st.round = job.rounds || 0;
    st.artifacts = job.artifacts || [];
    st.statusLine = 'Worker job ' + job.id + ' · ' + (job.status || 'queued');
    st.stepId = 'build';
    return job;
  };

  Shop.pollJob = async function (jobId) {
    return Shop.fetchJson('/jobs/' + encodeURIComponent(jobId));
  };

  Shop.resumeJob = async function (jobId, answer) {
    return Shop.fetchJson('/jobs/' + encodeURIComponent(jobId) + '/resume', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answer: answer, async: true })
    });
  };

  Shop.artifactUrl = function (jobId, name) {
    return Shop.jobsUrl('/jobs/' + encodeURIComponent(jobId) + '/artifacts/' + encodeURIComponent(name));
  };

  Shop.fetchArtifactJson = async function (jobId, name) {
    const r = await Shop.workerFetch(Shop.artifactUrl(jobId, name), { cache: 'no-store' });
    if (!r.ok) throw new Error('artifact ' + name + ' HTTP ' + r.status);
    return r.json();
  };

  Shop.applyJobSnapshot = function (job) {
    if (!job) return;
    const st = Shop.state;
    st.jobId = job.id || st.jobId;
    st.jobStatus = job.status;
    st.spendUsd = Number(job.spend_usd_approx || 0);
    st.round = Number(job.rounds || 0);
    st.artifacts = job.artifacts || [];
    st.pendingQuestion = job.pending_question || null;
    if (job.status === 'needs_user') {
      st.stepId = 'adjust';
      st.statusLine = (st.pendingQuestion && st.pendingQuestion.question) || 'Waiting for your answer…';
      st.scopeTier = 'ask';
    } else if (job.status === 'running' || job.status === 'queued') {
      st.stepId = st.round > 1 ? 'check' : 'build';
      st.statusLine = 'Worker ' + job.status + (st.round ? ' · round ' + st.round : '');
    } else if (job.status === 'succeeded') {
      st.stepId = 'lists';
      st.statusLine = 'Build finished — loading lists…';
    } else if (job.status === 'failed') {
      st.statusLine = 'Failed: ' + (job.error || 'unknown');
    }
    /* Mirror tool log into AI log strings for Check timeline */
    if (Array.isArray(job.log) && job.log.length) {
      const lines = job.log.slice(-30).map(e => {
        if (typeof e === 'string') return e;
        const tool = e.tool || e.name || 'step';
        const ok = e.result && e.result.ok === false ? '✗' : '·';
        return ok + ' ' + tool + (e.result && e.result.error ? ': ' + e.result.error : '');
      });
      return lines;
    }
    return null;
  };

  Shop.loadJobProducts = async function (jobId) {
    const arts = Shop.state.artifacts || [];
    const names = arts.map(a => a.name || a);
    let lists = null, parts = null, designBrief = null;
    if (names.indexOf('lists.json') >= 0) {
      try { lists = await Shop.fetchArtifactJson(jobId, 'lists.json'); } catch (e) { /* optional */ }
    }
    const partsName = names.find(n => /\.parts\.json$/i.test(n));
    if (partsName) {
      try { parts = await Shop.fetchArtifactJson(jobId, partsName); } catch (e) { /* optional */ }
    }
    if (names.indexOf('design_brief.json') >= 0) {
      try { designBrief = await Shop.fetchArtifactJson(jobId, 'design_brief.json'); } catch (e) { /* optional */ }
    }
    Shop.state.lists = lists;
    Shop.state.parts = parts;
    return { lists, parts, designBrief, artifacts: arts };
  };

  /** Convert worker PartRecords into a simple solid-box SPEC for the browser viewer. */
  Shop.partsToSpec = function (partsDoc, meta) {
    meta = meta || {};
    const rows = (partsDoc && partsDoc.parts) || (Array.isArray(partsDoc) ? partsDoc : []);
    const parts = [];
    let x = 0;
    rows.forEach((p, i) => {
      const T = Math.max(1, +p.thickness_mm || 20);
      const W = Math.max(1, +p.width_mm || 50);
      const L = Math.max(1, +p.length_mm || 100);
      const id = String(p.id || ('p' + i)).replace(/[^a-zA-Z0-9_]/g, '_');
      const qty = Math.max(1, +p.qty || 1);
      const mat = /oak|walnut|maple|cherry|ash|birch|pine|poplar/i.test(p.material || '')
        ? String(p.material).toLowerCase().split(/[^a-z]/)[0]
        : 'oak';
      parts.push({
        id: id,
        name: p.name || id,
        group: 'case',
        material: mat,
        kind: 'solid',
        grain: p.grain === 'x' || p.grain === 'y' || p.grain === 'z' ? p.grain : 'z',
        qty: qty,
        ops: [{ add: [0, 0, 0, L, W, T] }],
        instances: Array.from({ length: qty }, (_, n) => ({ at: [x, n * (W + 10), 0] })),
        notes: p.curved ? ['Shaped from blank — listed size is stock'] : (p.notes ? [String(p.notes)] : [])
      });
      x += L + 20;
    });
    return {
      name: meta.name || (partsDoc && partsDoc.meta && partsDoc.meta.name) || 'Shop build',
      units: 'mm',
      description: meta.description || 'Built by shop-grade worker from photo. Box preview of blanks — download STEP/STL from Ship for exact solids.',
      assumptions: Shop.state.assumptions || [],
      reviewedSourceInventory: Shop.state.reviewInventory ? JSON.parse(JSON.stringify(Shop.state.reviewInventory)) : null,
      designBrief: meta.designBrief || null,
      params: {},
      groups: [{ id: 'case', name: 'Parts' }],
      steps: [{ title: 'Worker assembly', parts: parts.map(p => p.id) }],
      parts: parts,
      __shopJobId: Shop.state.jobId,
      __ai: true,
      __trusted: true
    };
  };

  Shop.multiPhotoReviewHtml = function () {
    const photos = Shop.state.photos || [];
    if (photos.length < 2) return '';
    return `<div class="shopMultiPhoto"><h3>Photos</h3><div class="shopPhotoRow">${photos.map((p, i) =>
      `<button type="button" class="shopPhotoChip" data-photo="${i}"><img src="${p.url}" alt=""><span>${esc(p.role || 'photo')}</span></button>`
    ).join('')}</div></div>`;
  };

  CAD.shop = Shop;
})(typeof window !== 'undefined' ? window : globalThis);

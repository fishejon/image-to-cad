/* Guided phone capture and local scan-session library. */
(function (g) {
  'use strict';
  const CAD = g.CAD || (g.CAD = {});
  const Scan = CAD.mobileScan = {};
  const $ = (s, r = document) => r.querySelector(s);
  const safe = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const phases = [
    { id: 'low', label: 'Low pass', tip: 'Hold the camera around the lower half. Walk around the still object in small steps.' },
    { id: 'middle', label: 'Middle pass', tip: 'Move up to the middle. Keep the object the same size in frame and overlap the last view.' },
    { id: 'high', label: 'High pass', tip: 'Move above the object and angle down to capture the top and upper edges.' }
  ];
  const perPass = 12, minimum = 18, maximum = perPass * phases.length, autoCaptureMs = 1800;
  let session = null, stream = null, phase = 0, routeCallbacks = {}, setupDraft = {}, autoCaptureTimer = null, autoCaptureBusy = false;
  const host = () => $('#scanFlow');

  function stopAutoCapture() {
    if (autoCaptureTimer) clearInterval(autoCaptureTimer);
    autoCaptureTimer = null;
  }
  function stopCamera() {
    stopAutoCapture();
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null;
  }
  function close() {
    stopCamera();
    document.body.classList.remove('scan-open');
    if (host()) host().innerHTML = '';
  }
  function setRoute(route) {
    document.body.classList.remove('mobile-home-open', 'mobile-scans-open', 'mobile-designs-open');
    if (routeCallbacks.route) routeCallbacks.route(route);
  }

  Scan.open = function () {
    stopCamera(); session = null; phase = 0;
    setRoute('editor');
    document.body.classList.add('scan-open');
    renderSetup();
  };

  function renderSetup(error = '') {
    host().innerHTML = `<section class="scanScreen scanSetup">
      <header class="scanHead"><button type="button" class="scanBack" data-scan-action="close" aria-label="Close capture">×</button><span>PHONE SCAN · STEP 1 OF 2</span><span></span></header>
      <div class="scanSetupBody"><p class="scanKicker">CAPTURE A REAL OBJECT</p><h1>Walk around it.<br><em>We’ll build the scan.</em></h1>
        <p class="scanLead">Keep the object still. Capture overlapping views from low, middle, and high angles. More surface detail and even light help the scan lock together.</p>
        <div class="scanRequirements"><b>Before you begin</b><ul><li>Move around the object; don’t only turn in place.</li><li>Keep the camera about the same distance away.</li><li>Avoid glare, motion blur, and plain featureless surfaces.</li><li>Enter one real measurement so the scan has a scale.</li></ul></div>
        <label class="scanFieldLabel" for="scanName">Scan name</label><input class="scanField" id="scanName" maxlength="60" placeholder="e.g. Hallway console" value="${safe(session && session.name || setupDraft.name || '')}">
        <label class="scanFieldLabel" for="scanScale">Known overall measurement</label><div class="scanScaleRow"><input class="scanField" id="scanScale" type="number" min="1" step="any" inputmode="decimal" placeholder="e.g. 48" value="${safe(setupDraft.scale || '')}"><select class="scanField" id="scanUnit" aria-label="Measurement units"><option value="in"${setupDraft.unit !== 'mm' ? ' selected' : ''}>inches</option><option value="mm"${setupDraft.unit === 'mm' ? ' selected' : ''}>mm</option></select></div>
        <label class="scanFieldLabel" for="scanDimension">That measurement is the object’s</label><select class="scanField" id="scanDimension"><option value="w"${setupDraft.dimension !== 'd' && setupDraft.dimension !== 'h' ? ' selected' : ''}>Width</option><option value="d"${setupDraft.dimension === 'd' ? ' selected' : ''}>Depth</option><option value="h"${setupDraft.dimension === 'h' ? ' selected' : ''}>Height</option></select>
        <label class="scanFieldLabel" for="scanSpan">Which span does that measurement describe in the scan?</label><select class="scanField" id="scanSpan"><option value="longest"${setupDraft.span !== 'middle' && setupDraft.span !== 'shortest' ? ' selected' : ''}>Longest span</option><option value="middle"${setupDraft.span === 'middle' ? ' selected' : ''}>Middle span</option><option value="shortest"${setupDraft.span === 'shortest' ? ' selected' : ''}>Shortest span</option></select>
        ${error ? `<p class="scanError" role="alert">${safe(error)}</p>` : ''}
        <button type="button" class="scanPrimary" data-scan-action="camera">Open camera</button><p class="scanPrivacy">Photos are sent to your Image → CAD scan worker only after you choose Process scan.</p>
      </div></section>`;
  }

  async function startCamera() {
    const value = Number($('#scanScale').value), unit = $('#scanUnit').value;
    setupDraft = { name: $('#scanName').value, scale: $('#scanScale').value, unit, dimension: $('#scanDimension').value, span: $('#scanSpan').value };
    const mm = value * (unit === 'in' ? 25.4 : 1);
    if (!Number.isFinite(mm) || mm < 25 || mm > 12000) return renderSetup('Enter a known measurement between 1 inch and about 39 feet.');
    if (location.protocol === 'file:') return renderSetup('Open the hosted HTTPS site or run the app on localhost. A file preview cannot reach the scan-processing worker.');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return renderSetup('This browser does not provide live camera capture. Open the hosted HTTPS site in Safari or Chrome.');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      session = {
        id: 'scan_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        name: ($('#scanName').value || '').trim() || 'Untitled scan',
        created: Date.now(), updated: Date.now(), status: 'capturing',
        scaleMm: mm, scaleUnit: unit, scaleValue: value, scaleSpan: $('#scanSpan').value, scaleDimension: $('#scanDimension').value,
        frames: [], phaseCounts: [0, 0, 0], jobId: null, result: null
      };
      phase = 0;
      await CAD.store.scanSave(session);
      renderCapture();
      const video = $('#scanVideo');
      video.srcObject = stream;
      await video.play();
      startAutoCapture();
    } catch (e) {
      stopCamera();
      renderSetup(e && e.name === 'NotAllowedError' ? 'Camera permission was blocked. Allow camera access for this site, then try again.' : 'Could not open the camera. Check that another app is not using it, then try again.');
    }
  }

  function captureMarkup() {
    return `<section class="scanScreen scanCaptureScreen">
      <header class="scanHead"><button type="button" class="scanBack" data-scan-action="confirm-close" aria-label="Close capture">×</button><span>STEP 2 OF 2 · <b id="scanViewCount">0/${maximum}</b> VIEWS</span><span class="scanLiveDot">● CAMERA</span></header>
      <div class="scanCameraWrap"><video id="scanVideo" autoplay muted playsinline></video><div class="scanAim"><i></i></div><div class="scanCameraLabel" id="scanCameraLabel"></div></div>
      <div class="scanCaptureControls"><div class="scanProgressTrack"><i id="scanProgressFill"></i></div><div class="scanInstruction"><b id="scanInstructionTitle"></b><span id="scanInstructionTip"></span></div>
        <div class="scanAutoStatus" id="scanAutoStatus" role="status" aria-live="polite"></div>
        <p class="scanError scanCaptureError" id="scanCaptureError" role="alert" hidden></p>
        <div class="scanPhaseDots" id="scanPhaseDots"></div>
        <button type="button" class="scanPassButton" id="scanPassButton" data-scan-action="next-pass"></button>
        <div class="scanCaptureActions"><button type="button" class="scanSecondary" id="scanUndoButton" data-scan-action="undo">Undo</button><button type="button" class="scanAutoButton" id="scanAutoButton" data-scan-action="auto-toggle">Pause</button><button type="button" class="scanSecondary" id="scanFinishButton" data-scan-action="finish"></button></div>
        <p class="scanAutoHint">Automatically captures about every 2 seconds. Move slowly around the object; pause while repositioning.</p>
      </div></section>`;
  }

  function updateCaptureUI() {
    if (!session || !host()) return;
    const done = session.frames.length, passDone = session.phaseCounts[phase], current = phases[phase];
    const canFinish = done >= minimum && session.phaseCounts.every(count => count >= 4);
    const fill = $('#scanProgressFill'), count = $('#scanViewCount'), cameraLabel = $('#scanCameraLabel');
    const title = $('#scanInstructionTitle'), tip = $('#scanInstructionTip'), dots = $('#scanPhaseDots');
    const passButton = $('#scanPassButton'), undo = $('#scanUndoButton'), finish = $('#scanFinishButton');
    if (!fill || !count || !cameraLabel || !title || !tip || !dots || !passButton || !undo || !finish) return;
    fill.style.width = Math.round(done / maximum * 100) + '%';
    count.textContent = `${done}/${maximum}`;
    cameraLabel.textContent = `${current.label} · ${passDone}/${perPass}`;
    title.textContent = current.label;
    tip.textContent = current.tip;
    dots.innerHTML = phases.map((p, i) => `<span class="${session.phaseCounts[i] >= 4 ? 'done' : i === phase ? 'active' : ''}">${i + 1} ${safe(p.label)} · ${session.phaseCounts[i]}</span>`).join('');
    passButton.hidden = phase >= phases.length - 1;
    passButton.disabled = passDone < 6;
    passButton.textContent = phase < phases.length - 1 ? `Move to ${phases[phase + 1].label} →` : '';
    undo.disabled = done === 0 || autoCaptureBusy;
    finish.disabled = !canFinish || autoCaptureBusy;
    finish.textContent = canFinish ? 'Review scan' : `Review · ${Math.max(minimum - done, 4 - Math.min(...session.phaseCounts))} more`;
    const running = !!autoCaptureTimer;
    $('#scanAutoStatus').textContent = running ? 'AUTO-CAPTURING · next photo in about 2 seconds' : 'AUTO-CAPTURE PAUSED';
    $('#scanAutoButton').textContent = running ? 'Pause' : 'Resume';
    const error = $('#scanCaptureError');
    if (error) { error.hidden = !session.captureError; error.textContent = session.captureError || ''; }
  }

  function renderCapture() {
    host().innerHTML = captureMarkup();
    updateCaptureUI();
  }

  function startAutoCapture() {
    if (!stream || !session || autoCaptureTimer) return;
    autoCaptureTimer = setInterval(() => {
      if (document.visibilityState === 'visible') captureFrame();
    }, autoCaptureMs);
    updateCaptureUI();
  }

  async function captureFrame() {
    if (!session || autoCaptureBusy || session.frames.length >= maximum) return;
    const video = $('#scanVideo');
    if (!video || !video.videoWidth) return;
    autoCaptureBusy = true;
    updateCaptureUI();
    try {
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext('2d', { alpha: false }).drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
      const frame = { index: session.frames.length + 1, phase: phases[phase].id, dataUrl, captured: Date.now() };
      session.frames.push(frame); session.phaseCounts[phase]++; session.updated = Date.now(); session.captureError = '';
      if (session.phaseCounts[phase] >= perPass && phase < phases.length - 1) phase++;
      await CAD.store.scanSave(session);
      if (session.frames.length >= maximum) {
        stopCamera();
        return renderReview();
      }
    } catch (e) {
      stopAutoCapture();
      session.captureError = e && e.message || 'Could not save this camera view.';
    } finally {
      autoCaptureBusy = false;
      updateCaptureUI();
    }
  }

  async function undoFrame() {
    if (!session.frames.length) return;
    const frame = session.frames.pop();
    const phaseIndex = phases.findIndex(p => p.id === frame.phase);
    if (phaseIndex >= 0) { session.phaseCounts[phaseIndex] = Math.max(0, session.phaseCounts[phaseIndex] - 1); phase = phaseIndex; }
    session.updated = Date.now(); await CAD.store.scanSave(session); updateCaptureUI();
  }

  function renderReview(error = '') {
    stopCamera(); session.status = 'ready'; session.updated = Date.now(); CAD.store.scanSave(session).catch(() => {});
    const thumbs = session.frames.map((f, i) => `<div class="scanThumb"><img src="${f.dataUrl}" alt="Captured view ${i + 1}"><span>${i + 1} · ${safe(f.phase)}</span></div>`).join('');
    host().innerHTML = `<section class="scanScreen scanReviewScreen"><header class="scanHead"><button type="button" class="scanBack" data-scan-action="back-capture" aria-label="Back to camera">←</button><span>REVIEW YOUR CAPTURE</span><span></span></header><div class="scanReviewBody"><p class="scanKicker">${session.frames.length} CAMERA VIEWS</p><h1>Ready to make<br><em>a 3D scan?</em></h1><p class="scanLead">The worker will align the views, mask much of the background, and create an experimental surface mesh. Review its scale and geometry before using it to plan a build.</p><div class="scanFrameGrid">${thumbs}</div><div class="scanScaleSummary"><b>Scale reference</b><span>${safe(session.scaleValue)} ${safe(session.scaleUnit)} · ${safe(session.scaleSpan)} span</span></div>${error ? `<p class="scanError" role="alert">${safe(error)}</p>` : ''}<button type="button" class="scanPrimary" data-scan-action="process">Process scan · ${session.frames.length} views</button><button type="button" class="scanSecondary full" data-scan-action="back-capture">Capture more views</button><p class="scanPrivacy">Approximate photogrammetry output. The mesh is a reference for CAD review, not a verified cut plan.</p></div></section>`;
  }

  function renderProcessing(text = 'Preparing scan job…', progress = 0) {
    host().innerHTML = `<section class="scanScreen scanProcessing"><header class="scanHead"><span></span><span>BUILDING YOUR SCAN</span><span></span></header><div class="scanProcessingBody"><div class="scanSpinner"></div><p class="scanKicker">${session.frames.length} VIEWS UPLOADED</p><h1>${safe(text)}</h1><p class="scanLead">This runs on the scan worker. You can leave this view open while the camera frames are aligned and cleaned up.</p><div class="scanProgressTrack large"><i style="width:${Math.round(progress * 100)}%"></i></div><span class="scanProgressText">${Math.round(progress * 100)}%</span><button type="button" class="scanSecondary full" data-scan-action="background">Keep scan and return home</button></div></section>`;
  }

  function workerBase() {
    try { return (CAD.shop && CAD.shop.workerBase ? CAD.shop.workerBase() : '').replace(/\/$/, ''); } catch (_) { return ''; }
  }
  function jobUrl(jobId, suffix = '') {
    const base = workerBase();
    return (base ? base + '/jobs' : '/api/jobs') + '/' + encodeURIComponent(jobId) + suffix;
  }
  async function request(url, body) {
    const response = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
    const data = (response.headers.get('content-type') || '').includes('json') ? await response.json() : null;
    if (!response.ok) throw new Error((data && (data.error && (data.error.message || data.error) || data.message)) || `Worker request failed (${response.status})`);
    return data;
  }

  async function processScan() {
    if (session.frames.length < minimum) return renderReview('Capture at least 18 overlapping views before processing.');
    try {
      const resumeExistingJob = session.status === 'processing' && !!session.jobId;
      if (session.status === 'failed') { session.jobId = null; session.uploadedFrames = 0; }
      if (!session.jobId) {
        session.status = 'uploading'; session.updated = Date.now(); await CAD.store.scanSave(session);
        renderProcessing('Preparing scan job…', 0.03);
        const started = await request(workerBase() ? workerBase() + '/jobs' : '/api/jobs', {
          task: 'scan', prompt: 'Build a reviewable surface scan from the uploaded phone frames.',
          scan: { name: session.name, scale_mm: session.scaleMm, scale_span: session.scaleSpan, scale_dimension: session.scaleDimension, frames_total: session.frames.length }
        });
        session.jobId = started && started.job && started.job.id;
        session.uploadedFrames = 0;
        if (!session.jobId) throw new Error('The scan worker did not return a job id');
        await CAD.store.scanSave(session);
      }
      if (!resumeExistingJob) {
        renderProcessing('Uploading camera views…', 0.08);
        for (let i = Number(session.uploadedFrames) || 0; i < session.frames.length; i += 2) {
          const chunk = session.frames.slice(i, i + 2).map((f, j) => ({ index: i + j + 1, data_url: f.dataUrl }));
          await request(jobUrl(session.jobId, '/frames'), { frames: chunk });
          session.uploadedFrames = Math.min(i + 2, session.frames.length); session.updated = Date.now(); await CAD.store.scanSave(session);
          if (document.body.classList.contains('scan-open')) renderProcessing(`Uploading camera views · ${session.uploadedFrames} of ${session.frames.length}`, 0.08 + 0.25 * Math.min(1, session.uploadedFrames / session.frames.length));
        }
        await request(jobUrl(session.jobId, '/run'), { async: true, mode: 'scan' });
        session.status = 'processing'; await CAD.store.scanSave(session);
      }
      renderProcessing('Checking scan job…', 0.35);
      let lastStatus = '';
      for (let elapsed = 0; elapsed < 15 * 60; elapsed += 3) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        const data = await request(jobUrl(session.jobId));
        const job = data && data.job ? data.job : data;
        if (job && job.status_text && job.status_text !== lastStatus) {
          lastStatus = job.status_text;
          if (document.body.classList.contains('scan-open')) renderProcessing(lastStatus, Math.max(0.35, Number(job.progress) || 0.4));
        }
        if (job && job.status === 'succeeded') {
          session.status = 'ready'; session.result = job.result || null; session.updated = Date.now();
          await CAD.store.scanSave(session); if (document.body.classList.contains('scan-open')) return renderResult(); return;
        }
        if (job && job.status === 'failed') throw new Error(job.error || 'The scan worker could not reconstruct these views.');
      }
      throw new Error('The scan is still running. Reopen Scans to check its status.');
    } catch (e) {
      session.status = session.jobId ? 'failed' : 'ready'; session.error = e.message; session.updated = Date.now(); await CAD.store.scanSave(session);
      if (document.body.classList.contains('scan-open')) renderReview(e.message);
    }
  }

  async function loadMesh(canvas) {
    if (!session.jobId || !g.THREE || !THREE.PLYLoader || !THREE.OrbitControls) return;
    const url = jobUrl(session.jobId, '/artifacts/scan_mesh.ply');
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error('Scan mesh download failed');
    const buffer = await response.arrayBuffer();
    const loader = new THREE.PLYLoader();
    const geometry = loader.parse(buffer); geometry.computeVertexNormals(); geometry.computeBoundingSphere();
    const scene = new THREE.Scene(); scene.background = new THREE.Color('#edece7');
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100000); camera.position.set(0, -800, 700);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: !!geometry.getAttribute('color'), roughness: 0.86, metalness: 0 });
    const mesh = new THREE.Mesh(geometry, material); scene.add(mesh);
    const sphere = geometry.boundingSphere; camera.position.set(sphere.radius * 2.8, -sphere.radius * 3.2, sphere.radius * 2.4); camera.lookAt(sphere.center);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 2));
    const key = new THREE.DirectionalLight(0xffffff, 2); key.position.set(1, -2, 4); scene.add(key);
    const controls = new THREE.OrbitControls(camera, canvas); controls.target.copy(sphere.center); controls.enableDamping = true; controls.dampingFactor = 0.08;
    const resize = () => { const w = canvas.clientWidth, h = canvas.clientHeight || 320; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
    resize(); const ro = new ResizeObserver(resize); ro.observe(canvas);
    let active = true;
    const draw = () => { if (!active) return; controls.update(); renderer.render(scene, camera); requestAnimationFrame(draw); };
    draw();
    canvas._disposeScan = () => { active = false; ro.disconnect(); controls.dispose(); renderer.dispose(); geometry.dispose(); material.dispose(); };
  }

  function renderResult(error = '') {
    const r = session.result || {}, bounds = r.approximate_bounds_mm || [];
    host().innerHTML = `<section class="scanScreen scanResultScreen"><header class="scanHead"><button type="button" class="scanBack" data-scan-action="close">×</button><span>SCAN READY · EXPERIMENTAL</span><button type="button" class="scanTextButton" data-scan-action="home">Done</button></header><div class="scanMeshWrap"><canvas id="scanViewer" aria-label="Interactive 3D scan model"></canvas><span class="scanMeshHint">Drag to rotate · Pinch to zoom</span></div><div class="scanResultBody"><p class="scanKicker">${safe(r.frames_registered || '—')} OF ${safe(r.frames_total || session.frames.length)} VIEWS ALIGNED</p><h1>${safe(session.name)}</h1><div class="scanMetricGrid"><div><b>${safe(r.mesh_faces || '—')}</b><span>surface faces</span></div><div><b>${safe(r.sparse_points || '—')}</b><span>matched points</span></div><div><b>${safe(bounds.map(n => Math.round(n)).join(' × ') || '—')}</b><span>approx mm spans*</span></div></div><p class="scanCaution">*Scale uses your ${safe(session.scaleValue)} ${safe(session.scaleUnit)} measurement on the ${safe(session.scaleDimension === 'w' ? 'width' : session.scaleDimension === 'd' ? 'depth' : 'height')} principal span. Photo reconstruction can soften edges and miss hidden faces; verify all dimensions before cutting.</p>${error ? `<p class="scanError">${safe(error)}</p>` : ''}<div class="scanResultActions"><button class="scanPrimary" data-scan-action="use">Make CAD draft from scan views</button><button class="scanSecondary full" data-scan-action="home">Back to projects</button></div></div></section>`;
    loadMesh($('#scanViewer')).catch(e => { const el = $('.scanMeshHint'); if (el) el.textContent = e.message; });
  }

  Scan.openSaved = async function (id) {
    const list = await CAD.store.scanList(); session = list.find(s => s.id === id);
    if (!session) return;
    setRoute('editor'); document.body.classList.add('scan-open');
    if (session.jobId && session.status === 'ready' && session.result) renderResult();
    else if (session.jobId && ['uploading', 'processing'].includes(session.status)) processScan();
    else if (session.status === 'capturing' || session.status === 'ready' || session.status === 'failed') renderReview(session.error || '');
    else renderReview('This scan session is saved on this phone. Resume capture or process it when the worker is available.');
  };

  Scan.listHtml = function () {
    return CAD.store.scanList().then(items => !items.length
      ? `<div class="mobileListEmpty"><div class="mobileEmptyIcon">▱</div><b>No scans yet</b><p>Capture overlapping views of a piece and build your first 3D scan here.</p><button type="button" class="mobileListAction" data-scan-action="new">Start guided capture</button></div>`
      : `<div class="mobileScanList">${items.map(s => `<div class="mobileScanRow"><button type="button" class="mobileScanCard" data-open-scan="${safe(s.id)}"><span class="mobileScanThumb">${s.frames && s.frames[0] ? `<img src="${s.frames[0].dataUrl}" alt="">` : '◌'}</span><span class="mobileScanCopy"><b>${safe(s.name)}</b><small>${(s.frames || []).length} views · ${safe(s.status || 'saved')}</small></span><span class="mobileArrow">→</span></button><button type="button" class="mobileScanDelete" data-delete-scan="${safe(s.id)}" aria-label="Delete ${safe(s.name)}">×</button></div>`).join('')}</div>`);
  };

  Scan.init = function (callbacks = {}) {
    routeCallbacks = callbacks;
    document.addEventListener('click', async e => {
      const newScan = e.target.closest('[data-scan-action="new"]');
      if (newScan && !host().contains(newScan)) Scan.open();
      const open = e.target.closest('[data-open-scan]');
      if (open) await Scan.openSaved(open.dataset.openScan);
      const del = e.target.closest('[data-delete-scan]');
      if (del) {
        const items = await CAD.store.scanList(), item = items.find(s => s.id === del.dataset.deleteScan);
        if (!item || !confirm(`Delete scan “${item.name}” from this phone?`)) return;
        await CAD.store.scanDelete(item.id);
        if (routeCallbacks.route) routeCallbacks.route('scans');
      }
    });
    host().addEventListener('click', async e => {
      const action = e.target.closest('[data-scan-action]')?.dataset.scanAction;
      if (action === 'close') close();
      else if (action === 'camera') await startCamera();
      else if (action === 'undo') await undoFrame();
      else if (action === 'auto-toggle') { if (autoCaptureTimer) stopAutoCapture(); else startAutoCapture(); updateCaptureUI(); }
      else if (action === 'next-pass' && phase < phases.length - 1 && session.phaseCounts[phase] >= 6) { phase++; updateCaptureUI(); }
      else if (action === 'finish') renderReview(session.frames.length < minimum ? 'Capture at least 18 overlapping views across the low, middle, and high passes.' : '');
      else if (action === 'back-capture') {
        if (!stream) {
          try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }); }
          catch (_) { return renderReview('Camera permission is needed to capture more views.'); }
        }
        phase = Math.min(2, Math.max(0, session.phaseCounts.findIndex(c => c < perPass))); renderCapture(); $('#scanVideo').srcObject = stream; $('#scanVideo').play().then(startAutoCapture).catch(() => {});
      }
      else if (action === 'confirm-close') { if (confirm('Keep this capture as a draft?')) close(); }
      else if (action === 'process') await processScan();
      else if (action === 'background' || action === 'home') { close(); setRoute('home'); }
      else if (action === 'use') { close(); if (routeCallbacks.use) routeCallbacks.use(session); }
      else if (action === 'new') Scan.open();
    });
  };
})(window);

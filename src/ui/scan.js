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
  let session = null, stream = null, phase = 0, routeCallbacks = {}, setupDraft = {}, autoCaptureTimer = null, autoCaptureBusy = false, videoImportToken = 0;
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
    videoImportToken++;
    stopCamera();
    const canvas = $('#scanViewer'); if (canvas && canvas._disposeScan) canvas._disposeScan();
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
        <div class="scanRequirements"><b>For an easier video capture</b><ul><li>Record a slow 30–60 second walk around the stationary object.</li><li>Make a low, middle, and high pass. Keep the whole object in frame and use 1× zoom.</li><li>Use even light and avoid sudden movement or glare.</li><li>Enter one known end-to-end measurement to set scale.</li></ul></div>
        <label class="scanFieldLabel" for="scanName">Scan name</label><input class="scanField" id="scanName" maxlength="60" placeholder="e.g. Hallway console" value="${safe(session && session.name || setupDraft.name || '')}">
        <label class="scanFieldLabel" for="scanScale">Known overall measurement</label><div class="scanScaleRow"><input class="scanField" id="scanScale" type="number" min="1" step="any" inputmode="decimal" placeholder="e.g. 48" value="${safe(setupDraft.scale || '')}"><select class="scanField" id="scanUnit" aria-label="Measurement units"><option value="in"${setupDraft.unit !== 'mm' ? ' selected' : ''}>inches</option><option value="mm"${setupDraft.unit === 'mm' ? ' selected' : ''}>mm</option></select></div>
        <label class="scanFieldLabel" for="scanSpan">Which overall span is that measurement?</label><select class="scanField" id="scanSpan"><option value="longest"${setupDraft.span !== 'middle' && setupDraft.span !== 'shortest' ? ' selected' : ''}>Longest span</option><option value="middle"${setupDraft.span === 'middle' ? ' selected' : ''}>Middle span</option><option value="shortest"${setupDraft.span === 'shortest' ? ' selected' : ''}>Shortest span</option></select><p class="scanPrivacy">A span is an end-to-end dimension. Choose whether your measurement matches the longest, middle, or shortest dimension. The scan uses it to set scale.</p>
        ${error ? `<p class="scanError" role="alert">${safe(error)}</p>` : ''}
        <button type="button" class="scanPrimary" data-scan-action="camera">Open camera</button><button type="button" class="scanSecondary full" data-scan-action="choose-video">Choose walk-around video</button><input type="file" id="scanVideoFile" accept="video/*" hidden><p class="scanPrivacy">Record a slow walk around the object at low, middle, and high angles using your phone camera. The app selects frames on this device. Photos are sent to the worker only after you choose Process scan.</p>
      </div></section>`;
  }

  function readSetup() {
    const value = Number($('#scanScale').value), unit = $('#scanUnit').value;
    setupDraft = { name: $('#scanName').value, scale: $('#scanScale').value, unit, span: $('#scanSpan').value };
    const mm = value * (unit === 'in' ? 25.4 : 1);
    if (!Number.isFinite(mm) || mm < 25 || mm > 12000) { renderSetup('Enter a known measurement between 1 inch and about 39 feet.'); return null; }
    return { value, unit, mm, span: setupDraft.span, name: setupDraft.name.trim() || 'Untitled scan' };
  }

  async function startCamera() {
    const setup = readSetup(); if (!setup) return;
    const { value, unit, mm } = setup;
    if (location.protocol === 'file:') return renderSetup('Open the hosted HTTPS site or run the app on localhost. A file preview cannot reach the scan-processing worker.');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return renderSetup('This browser does not provide live camera capture. Open the hosted HTTPS site in Safari or Chrome.');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      session = {
        id: 'scan_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        name: ($('#scanName').value || '').trim() || 'Untitled scan',
        created: Date.now(), updated: Date.now(), status: 'capturing',
        scaleMm: mm, scaleUnit: unit, scaleValue: value, scaleSpan: $('#scanSpan').value,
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

  function videoEvent(video, event, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const clean = () => { clearTimeout(timer); video.removeEventListener(event, done); video.removeEventListener('error', failed); };
      const done = () => { clean(); resolve(); };
      const failed = () => { clean(); reject(new Error('This browser could not read the video. Try an MP4 or MOV file supported by your phone.')); };
      const timer = setTimeout(() => { clean(); reject(new Error('Video reading took too long. Try a shorter video.')); }, timeout);
      video.addEventListener(event, done, { once: true }); video.addEventListener('error', failed, { once: true });
    });
  }

  function chooseVideo() {
    const setup = readSetup(); if (!setup) return;
    const input = $('#scanVideoFile');
    input.onchange = () => { const file = input.files && input.files[0]; if (file) importVideo(file, setup); input.value = ''; };
    input.click();
  }

  async function importVideo(file, setup) {
    const token = ++videoImportToken;
    const video = document.createElement('video'), url = URL.createObjectURL(file);
    video.muted = true; video.playsInline = true; video.preload = 'auto';
    video.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none';
    document.body.appendChild(video);
    const canvas = document.createElement('canvas'), tiny = document.createElement('canvas');
    tiny.width = tiny.height = 96;
    const small = tiny.getContext('2d', { willReadFrequently: true }), ctx = canvas.getContext('2d', { alpha: false });
    const check = () => { if (token !== videoImportToken) throw new Error('Video import cancelled.'); };
    host().innerHTML = `<section class="scanScreen"><header class="scanHead"><button type="button" class="scanBack" data-scan-action="cancel-video" aria-label="Cancel import">×</button><span>IMPORT VIDEO</span></header><div class="scanReviewBody"><p class="scanKicker">ON THIS DEVICE</p><h1>Selecting<br><em>camera views.</em></h1><p class="scanLead" id="scanVideoProgress" role="status">Reading video…</p><div class="scanProgressTrack"><i id="scanVideoFill" style="width:0%"></i></div><button type="button" class="scanSecondary full" data-scan-action="cancel-video">Cancel import</button></div></section>`;
    try {
      const loaded = videoEvent(video, 'loadedmetadata'); video.src = url; await loaded; check();
      if (!Number.isFinite(video.duration) || video.duration < 2 || video.duration > 180 || !video.videoWidth) throw new Error('Choose a video between 2 seconds and 3 minutes long.');
      if (!small || !ctx) throw new Error('This browser cannot extract video frames.');
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
      const frames = []; let previous = null;
      // Sample twice in each time interval, favoring sharp views with some change.
      for (let i = 0; i < maximum; i++) {
        let best = null;
        for (const fraction of [0.25, 0.75]) {
          check();
          const target = Math.min(video.duration - 0.01, (i + fraction) * video.duration / maximum);
          const sought = videoEvent(video, 'seeked'); video.currentTime = target; await sought; check();
          small.drawImage(video, 0, 0, 96, 96);
          const rgba = small.getImageData(0, 0, 96, 96).data, gray = new Float32Array(96 * 96);
          for (let j = 0; j < gray.length; j++) gray[j] = (rgba[4*j] + 2*rgba[4*j+1] + rgba[4*j+2]) / 4;
          let sharp = 0, change = 0;
          for (let y = 1; y < 95; y++) for (let x = 1; x < 95; x++) {
            const j = y * 96 + x; sharp += Math.abs(4*gray[j] - gray[j-1] - gray[j+1] - gray[j-96] - gray[j+96]);
            if (previous) change += Math.abs(gray[j] - previous[j]);
          }
          const score = sharp / 8836 + Math.min(12, change / 8836) * 0.25;
          if (!best || score > best.score) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            best = { score, gray, dataUrl: canvas.toDataURL('image/jpeg', 0.78) };
          }
        }
        previous = best.gray;
        frames.push({ index: i + 1, phase: phases[Math.min(2, Math.floor(i * 3 / maximum))].id, dataUrl: best.dataUrl, captured: Date.now() });
        if ($('#scanVideoProgress')) $('#scanVideoProgress').textContent = `Selecting view ${i + 1} of ${maximum}…`;
        if ($('#scanVideoFill')) $('#scanVideoFill').style.width = `${(i + 1) / maximum * 100}%`;
      }
      check();
      session = { id: 'scan_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), name: setup.name, created: Date.now(), updated: Date.now(), status: 'ready', scaleMm: setup.mm, scaleUnit: setup.unit, scaleValue: setup.value, scaleSpan: setup.span, frames, phaseCounts: phases.map(p => frames.filter(f => f.phase === p.id).length), jobId: null, result: null };
      await CAD.store.scanSave(session); check(); renderReview();
    } catch (e) {
      if (token === videoImportToken) renderSetup(e.message || 'Could not extract video frames.');
    } finally {
      video.removeAttribute('src'); video.load(); video.remove(); URL.revokeObjectURL(url);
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
    stopCamera(); if (session.status === 'capturing') session.status = 'ready'; session.updated = Date.now(); CAD.store.scanSave(session).catch(() => {});
    const alignmentError = /camera views did not align|surface points aligned|could not reconstruct|could not be aligned|usable surface could not be formed|clean surface points/i.test(error);
    const message = alignmentError ? 'The software could not reliably turn these views into a measured surface. Your saved photos can still be used to make an approximate CAD draft without taking them again.' : error;
    const thumbs = session.frames.map((f, i) => `<div class="scanThumb"><img src="${f.dataUrl}" alt="Captured view ${i + 1}"><span>${i + 1} · ${safe(f.phase)}</span></div>`).join('');
    host().innerHTML = `<section class="scanScreen scanReviewScreen"><header class="scanHead"><button type="button" class="scanBack" data-scan-action="close" aria-label="Close review">×</button><span>REVIEW YOUR CAPTURE</span><span></span></header><div class="scanReviewBody"><p class="scanKicker">${session.frames.length} CAMERA VIEWS</p><h1>Ready to make<br><em>a 3D scan?</em></h1><p class="scanLead">The worker will try to align the views and create an experimental surface mesh. You can also make an approximate CAD draft directly from your saved photos.</p><div class="scanFrameGrid">${thumbs}</div><div class="scanScaleSummary"><b>Scale reference</b><span>${safe(session.scaleValue)} ${safe(session.scaleUnit)} · ${safe(session.scaleSpan)} span</span></div>${error ? `<p class="scanError" role="alert">${safe(message)} ${alignmentError ? '' : 'Your photos are saved on this device.'}</p>` : ''}${alignmentError ? '<button type="button" class="scanPrimary" data-scan-action="use">Make CAD draft from saved photos</button>' : ''}<button type="button" class="${alignmentError ? 'scanSecondary full' : 'scanPrimary'}" data-scan-action="process">${session.jobId && session.status !== 'failed' ? 'Resume scan' : alignmentError ? 'Retry 3D reconstruction' : 'Process scan'} · ${session.frames.length} views</button>${alignmentError ? '' : '<button type="button" class="scanSecondary full" data-scan-action="use">Make CAD draft from saved photos</button>'}<button type="button" class="scanSecondary full" data-scan-action="save-photos">Save photos to Files</button><button type="button" class="scanSecondary full" data-scan-action="back-capture">Capture more views</button><p class="scanPrivacy">A photo-based draft needs your target dimensions and construction review before cutting.</p></div></section>`;
  }

  function savePhotos() {
    // Store JPEGs without compression in a standard ZIP, entirely on the device.
    try {
      const encoder = new TextEncoder(), entries = session.frames.map((frame, i) => {
        const binary = atob(frame.dataUrl.split(',')[1]);
        return { name: `frame_${String(i + 1).padStart(4, '0')}.jpg`, data: Uint8Array.from(binary, c => c.charCodeAt(0)) };
      });
      entries.push({ name: 'scan.json', data: encoder.encode(JSON.stringify({
        name: session.name, scale_mm: session.scaleMm, scale_span: session.scaleSpan,
        phases: session.frames.map(f => f.phase)
      }, null, 2)) });
      const crc32 = bytes => {
        let crc = 0xffffffff;
        for (const byte of bytes) {
          crc ^= byte;
          for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
        return (crc ^ 0xffffffff) >>> 0;
      };
      const local = [], central = []; let offset = 0, centralSize = 0;
      for (const entry of entries) {
        const name = encoder.encode(entry.name), size = entry.data.length, crc = crc32(entry.data);
        const header = new Uint8Array(30), h = new DataView(header.buffer);
        h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(12, 0x21, true);
        h.setUint32(14, crc, true); h.setUint32(18, size, true); h.setUint32(22, size, true); h.setUint16(26, name.length, true);
        const record = new Uint8Array(46), c = new DataView(record.buffer);
        c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(14, 0x21, true);
        c.setUint32(16, crc, true); c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
        local.push(header, name, entry.data); central.push(record, name);
        offset += header.length + name.length + size; centralSize += record.length + name.length;
      }
      const end = new Uint8Array(22), e = new DataView(end.buffer);
      e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
      e.setUint32(12, centralSize, true); e.setUint32(16, offset, true);
      const url = URL.createObjectURL(new Blob([...local, ...central, end], { type: 'application/zip' }));
      const link = document.createElement('a'); link.href = url;
      link.download = (session.name.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '') || 'scan') + '-photos.zip';
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) { alert('Could not save the photo archive on this device. ' + (err.message || '')); }
  }

  function restorePhotos() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.zip,application/zip';
    input.onchange = async () => {
      const file = input.files && input.files[0]; if (!file) return;
      try {
        if (file.size > 64 * 1024 * 1024) throw new Error('This archive is too large.');
        const buffer = await file.arrayBuffer(), view = new DataView(buffer), bytes = new Uint8Array(buffer);
        const decoder = new TextDecoder(); let offset = 0, meta = null; const images = [];
        // Read the uncompressed ZIP files created by Save photos to Files.
        while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
          const flags = view.getUint16(offset + 6, true), method = view.getUint16(offset + 8, true);
          const size = view.getUint32(offset + 18, true), nameLength = view.getUint16(offset + 26, true);
          const extraLength = view.getUint16(offset + 28, true), start = offset + 30 + nameLength + extraLength;
          if ((flags & 9) || method !== 0 || start + size > bytes.length) throw new Error('Use the ZIP exported by this app.');
          const name = decoder.decode(bytes.slice(offset + 30, offset + 30 + nameLength));
          const data = bytes.slice(start, start + size);
          if (name === 'scan.json') meta = JSON.parse(decoder.decode(data));
          else if (/^frame_\d{4}\.jpg$/.test(name)) images.push({ name, data });
          offset = start + size;
        }
        if (!meta || images.length < minimum || images.length > 48 || !Number.isFinite(meta.scale_mm) ||
            meta.scale_mm < 25 || meta.scale_mm > 12000 || !['longest', 'middle', 'shortest'].includes(meta.scale_span)) {
          throw new Error('This archive does not contain a valid saved scan.');
        }
        images.sort((a, b) => a.name.localeCompare(b.name));
        const frames = await Promise.all(images.map((image, i) => new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve({ index: i + 1, phase: phases.some(p => p.id === (meta.phases || [])[i]) ? meta.phases[i] : phases[Math.min(2, Math.floor(i * 3 / images.length))].id, dataUrl: reader.result });
          reader.onerror = reject; reader.readAsDataURL(new Blob([image.data], { type: 'image/jpeg' }));
        })));
        const restored = {
          id: 'scan_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
          name: String(meta.name || 'Restored scan').slice(0, 60), created: Date.now(), updated: Date.now(),
          status: 'ready', scaleMm: meta.scale_mm, scaleValue: meta.scale_mm, scaleUnit: 'mm',
          scaleSpan: meta.scale_span, frames, phaseCounts: phases.map(p => frames.filter(f => f.phase === p.id).length),
          jobId: null, result: null
        };
        await CAD.store.scanSave(restored); await Scan.openSaved(restored.id);
      } catch (error) { alert(error.message || 'Could not restore this scan archive.'); }
    };
    input.click();
  }

  function renderProcessing(text = 'Preparing scan job…', progress = 0) {
    host().innerHTML = `<section class="scanScreen scanProcessing"><header class="scanHead"><span></span><span>BUILDING YOUR SCAN</span><span></span></header><div class="scanProcessingBody"><div class="scanSpinner"></div><p class="scanKicker">${session.frames.length} VIEWS UPLOADED</p><h1>${safe(text)}</h1><p class="scanLead">This runs on the scan worker. You can leave this view open while the camera frames are aligned and cleaned up.</p><div class="scanProgressTrack large"><i style="width:${Math.round(progress * 100)}%"></i></div><span class="scanProgressText">${Math.round(progress * 100)}%</span><button type="button" class="scanSecondary full" data-scan-action="background">Keep scan and return home</button></div></section>`;
  }

  function workerBase() {
    try { return (CAD.shop && CAD.shop.workerBase ? CAD.shop.workerBase() : '').replace(/\/$/, ''); } catch (_) { return ''; }
  }
  function jobUrl(jobId, suffix = '') {
    return CAD.shop.jobsUrl('/jobs/' + encodeURIComponent(jobId) + suffix);
  }
  async function request(url, body) {
    // Frame uploads are idempotent on the worker. Job creation is not.
    const workerPath = new URL(url, location.href).searchParams.get('workerPath') || url;
    const retryable = !body || /\/(frames|run)$/.test(workerPath);
    for (let attempt = 0; ; attempt++) {
      let response, data, error;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 55000);
        try {
          response = await CAD.shop.workerFetch(url, body
            ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal }
            : { cache: 'no-store', signal: controller.signal });
          data = (response.headers.get('content-type') || '').includes('json') ? await response.json() : null;
        } finally { clearTimeout(timer); }
        if (response.ok) return data;
        error = new Error((data && (data.error && (data.error.message || data.error) || data.message)) || `Worker request failed (${response.status})`);
        error.status = response.status;
      } catch (e) {
        error = new Error('The connection to the scan worker was interrupted.');
      }
      const transient = !error.status || [502, 503, 504].includes(error.status);
      if (!retryable || !transient || attempt >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, [1200, 3000, 7000][attempt]));
    }
  }

  async function processScan() {
    if (session.frames.length < minimum) return renderReview('Capture at least 18 overlapping views before processing.');
    let stage = session.status === 'processing' ? 'processing' : 'uploading';
    let reconstructionFailed = false;
    try {
      const resumeExistingJob = session.status === 'processing' && !!session.jobId;
      if (session.status === 'failed') {
        // Older versions marked connection failures as failed jobs too.
        if (session.jobId && /worker relay failed|fetch failed|connection .*interrupted/i.test(session.error || '')) {
          session.status = 'uploading';
        } else {
          session.jobId = null; session.uploadedFrames = 0;
        }
      }
      session.error = '';
      if (!session.jobId) {
        session.status = 'uploading'; session.updated = Date.now(); await CAD.store.scanSave(session);
        renderProcessing('Preparing scan job…', 0.03);
        const started = await request(workerBase() ? workerBase() + '/jobs' : '/api/jobs', {
          task: 'scan', prompt: 'Build a reviewable surface scan from the uploaded phone frames.',
          scan: { name: session.name, scale_mm: session.scaleMm, scale_span: session.scaleSpan, frames_total: session.frames.length }
        });
        // The worker returns a job directly on creation. Some relays wrap it.
        const createdJob = started && (started.job || started);
        session.jobId = createdJob && createdJob.id;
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
        stage = 'processing'; session.status = 'processing'; await CAD.store.scanSave(session);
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
        if (job && job.status === 'failed') {
          reconstructionFailed = true;
          throw new Error(job.error || 'The scan worker could not reconstruct these views.');
        }
      }
      throw new Error('The scan is still running. Reopen Scans to check its status.');
    } catch (e) {
      if (e.status === 404 && session.jobId) { session.jobId = null; session.uploadedFrames = 0; }
      session.status = session.jobId ? (reconstructionFailed ? 'failed' : stage) : 'ready';
      session.error = e.message; session.updated = Date.now(); await CAD.store.scanSave(session);
      if (document.body.classList.contains('scan-open')) renderReview(e.message);
    }
  }

  async function loadMesh(canvas) {
    if (!session.jobId || !g.THREE || !THREE.PLYLoader || !THREE.OrbitControls) return;
    const url = jobUrl(session.jobId, '/artifacts/scan_mesh.ply');
    const response = await CAD.shop.workerFetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error('Scan mesh download failed');
    const buffer = await response.arrayBuffer();
    const loader = new THREE.PLYLoader();
    const geometry = loader.parse(buffer); geometry.computeVertexNormals(); geometry.computeBoundingSphere();
    mountMesh(canvas, new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: !!geometry.getAttribute('color'), roughness: 0.86, metalness: 0 })));
  }

  function readMesh(blob, format) {
    return blob.arrayBuffer().then(buffer => new Promise((resolve, reject) => {
      try {
        if (!g.THREE) return reject(new Error('3D preview is unavailable in this browser.'));
        if (format === 'ply') {
          const geometry = new THREE.PLYLoader().parse(buffer);
          if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
          const object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: !!geometry.getAttribute('color'), roughness: 0.86 }));
          resolve(object);
        } else if (format === 'obj') {
          const object = new THREE.OBJLoader().parse(new TextDecoder().decode(buffer));
          object.traverse(child => { if (child.isMesh && !child.material) child.material = new THREE.MeshStandardMaterial({ color: 0xb38a64, roughness: 0.85 }); });
          resolve(object);
        } else if (format === 'glb') {
          new THREE.GLTFLoader().parse(buffer, '', data => resolve(data.scene), reject);
        } else reject(new Error('Choose an OBJ, PLY, or GLB file.'));
      } catch (err) { reject(err); }
    }));
  }

  function meshStats(object) {
    object.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(object), size = box.getSize(new THREE.Vector3());
    let vertices = 0, faces = 0;
    object.traverse(child => {
      if (!child.isMesh || !child.geometry) return;
      const geo = child.geometry, pos = geo.getAttribute('position');
      if (!pos) return;
      vertices += pos.count; faces += (geo.index ? geo.index.count : pos.count) / 3;
      if (!child.material) child.material = new THREE.MeshStandardMaterial({ color: 0xb38a64, roughness: 0.85 });
    });
    return { size: [size.x, size.y, size.z], vertices: Math.round(vertices), faces: Math.round(faces) };
  }

  function chooseMeshFile() {
    setRoute('editor'); document.body.classList.add('scan-open');
    host().innerHTML = `<section class="scanScreen scanSetup"><header class="scanHead"><button type="button" class="scanBack" data-scan-action="import-cancel" aria-label="Back">←</button><span>IMPORT 3D MESH</span><span></span></header><div class="scanSetupBody"><p class="scanKicker">SCALED GEOMETRY REVIEW</p><h1>Choose a<br><em>3D mesh file.</em></h1><p class="scanLead">Select an OBJ, PLY, or GLB from your phone. The file stays in this browser on this device.</p></div></section>`;
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.obj,.ply,.glb,model/obj,application/octet-stream,model/gltf-binary';
    input.onchange = async () => {
      const file = input.files && input.files[0]; if (!file) return;
      if (file.size > 80 * 1024 * 1024) return showImportError('Choose a mesh smaller than 80 MB so it can be stored on this phone.');
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!['obj', 'ply', 'glb'].includes(ext)) return showImportError('Choose an OBJ, PLY, or GLB file.');
      try {
        const object = await readMesh(file, ext), stats = meshStats(object);
        if (!stats.faces || !stats.size.every(Number.isFinite)) throw new Error('No usable triangle geometry was found in this file.');
        pendingMesh = { file, format: ext, stats };
        renderImportScale();
      } catch (err) { showImportError(err.message || 'Could not read this 3D file.'); }
    };
    input.oncancel = () => { pendingMesh = null; close(); setRoute('scans'); };
    input.click();
  }
  let pendingMesh = null;

  function showImportError(message) {
    if (host()) host().innerHTML = `<section class="scanScreen scanSetup"><header class="scanHead"><button type="button" class="scanBack" data-scan-action="import-cancel">←</button><span>IMPORT 3D MESH</span><span></span></header><div class="scanSetupBody"><p class="scanError" role="alert">${safe(message)}</p><button type="button" class="scanPrimary" data-scan-action="import">Choose another mesh</button></div></section>`;
  }

  function renderImportScale(error = '') {
    const stats = pendingMesh.stats;
    host().innerHTML = `<section class="scanScreen scanSetup"><header class="scanHead"><button type="button" class="scanBack" data-scan-action="import-cancel" aria-label="Back">←</button><span>SCALE YOUR MESH</span><span></span></header><div class="scanSetupBody"><p class="scanKicker">3D FILE READY</p><h1>Set its<br><em>real scale.</em></h1><p class="scanLead">${safe(pendingMesh.file.name)} · ${stats.vertices.toLocaleString()} vertices · ${stats.faces.toLocaleString()} faces. Enter one measured length and choose which dimension it matches.</p><label class="scanFieldLabel" for="importScale">Known measurement</label><div class="scanScaleRow"><input class="scanField" id="importScale" type="number" min="1" step="any" inputmode="decimal" placeholder="e.g. 48"><select class="scanField" id="importUnit" aria-label="Measurement units"><option value="in">inches</option><option value="mm">mm</option></select></div><label class="scanFieldLabel" for="importSpan">Which overall span is that measurement?</label><select class="scanField" id="importSpan"><option value="longest">Longest span</option><option value="middle">Middle span</option><option value="shortest">Shortest span</option></select><p class="scanPrivacy">A span is an end-to-end dimension. Choose whether your measurement matches the longest, middle, or shortest dimension. The file’s original unit is not assumed.</p>${error ? `<p class="scanError" role="alert">${safe(error)}</p>` : ''}<button type="button" class="scanPrimary" data-scan-action="import-save">Save scaled mesh</button></div></section>`;
  }

  async function saveImportedMesh() {
    const value = Number($('#importScale').value), unit = $('#importUnit').value, span = $('#importSpan').value;
    const mm = value * (unit === 'in' ? 25.4 : 1), ordered = pendingMesh.stats.size.slice().sort((a, b) => b - a), index = { longest: 0, middle: 1, shortest: 2 }[span];
    if (!Number.isFinite(mm) || mm <= 0 || !ordered[index]) return renderImportScale('Enter a valid known measurement.');
    const factor = mm / ordered[index], boundsMm = ordered.map(n => n * factor);
    const name = pendingMesh.file.name.replace(/\.[^.]+$/, '') || 'Imported mesh';
    session = { id: 'scan_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), name, created: Date.now(), updated: Date.now(), status: 'ready', source: 'mesh-import', meshBlob: pendingMesh.file, meshFormat: pendingMesh.format, meshScaleFactor: factor, scaleMm: mm, scaleUnit: unit, scaleValue: value, scaleSpan: span, frames: [], jobId: null, result: null, meshInfo: { fileName: pendingMesh.file.name, vertices: pendingMesh.stats.vertices, faces: pendingMesh.stats.faces, boundsMm } };
    try { await CAD.store.scanSave(session); pendingMesh = null; renderResult(); }
    catch (err) { renderImportScale('Could not save this mesh on this phone. Try a smaller file.'); }
  }

  async function loadImportedMesh(canvas) {
    const object = await readMesh(session.meshBlob, session.meshFormat);
    object.scale.multiplyScalar(Number(session.meshScaleFactor) || 1);
    mountMesh(canvas, object);
  }

  function mountMesh(canvas, object) {
    if (!canvas || !g.THREE || !THREE.OrbitControls) return;
    const scene = new THREE.Scene(); scene.background = new THREE.Color('#edece7');
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100000); camera.position.set(0, -800, 700);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    scene.add(object);
    const box = new THREE.Box3().setFromObject(object), sphere = box.getBoundingSphere(new THREE.Sphere());
    camera.position.set(sphere.radius * 2.8, -sphere.radius * 3.2, sphere.radius * 2.4); camera.lookAt(sphere.center);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 2));
    const key = new THREE.DirectionalLight(0xffffff, 2); key.position.set(1, -2, 4); scene.add(key);
    const controls = new THREE.OrbitControls(camera, canvas); controls.target.copy(sphere.center); controls.enableDamping = true; controls.dampingFactor = 0.08;
    const resize = () => { const w = canvas.clientWidth, h = canvas.clientHeight || 320; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
    resize(); const ro = new ResizeObserver(resize); ro.observe(canvas);
    let active = true;
    const draw = () => { if (!active) return; controls.update(); renderer.render(scene, camera); requestAnimationFrame(draw); };
    draw();
    canvas._disposeScan = () => { active = false; ro.disconnect(); controls.dispose(); renderer.dispose(); object.traverse(child => { if (child.geometry) child.geometry.dispose(); if (child.material) (Array.isArray(child.material) ? child.material : [child.material]).forEach(m => m.dispose()); }); };
  }

  function renderResult(error = '') {
    const r = session.result || {}, bounds = r.approximate_bounds_mm || [];
    const imported = session.source === 'mesh-import', mesh = session.meshInfo || {};
    host().innerHTML = `<section class="scanScreen scanResultScreen"><header class="scanHead"><button type="button" class="scanBack" data-scan-action="close">×</button><span>${imported ? 'MESH IMPORT · REVIEW' : 'SCAN READY · EXPERIMENTAL'}</span><button type="button" class="scanTextButton" data-scan-action="home">Done</button></header><div class="scanMeshWrap"><canvas id="scanViewer" aria-label="Interactive 3D mesh model"></canvas><span class="scanMeshHint">Drag to rotate · Pinch to zoom</span></div><div class="scanResultBody"><p class="scanKicker">${imported ? 'IMPORTED 3D FILE' : `${safe(r.frames_registered || '—')} OF ${safe(r.frames_total || session.frames.length)} VIEWS ALIGNED`}</p><h1>${safe(session.name)}</h1><div class="scanMetricGrid"><div><b>${safe(imported ? mesh.faces || '—' : r.mesh_faces || '—')}</b><span>surface faces</span></div><div><b>${safe(imported ? mesh.vertices || '—' : r.sparse_points || '—')}</b><span>${imported ? 'vertices' : 'matched points'}</span></div><div><b>${safe((imported ? mesh.boundsMm : bounds).map(n => Math.round(n)).join(' × ') || '—')}</b><span>approx mm spans*</span></div></div><p class="scanCaution">${imported ? `${safe(mesh.fileName)} · scaled from one known length. This is a review preview; imported meshes do not yet generate woodworking parts or cut lists. Confirm dimensions before using it to plan a build.` : `*Scale uses your ${safe(session.scaleValue)} ${safe(session.scaleUnit)} measurement on the ${safe(session.scaleSpan)} principal span. Photo reconstruction can soften edges and miss hidden faces; verify all dimensions before cutting.`}</p>${error ? `<p class="scanError">${safe(error)}</p>` : ''}<div class="scanResultActions">${imported ? '' : '<button class="scanPrimary" data-scan-action="use">Make CAD draft from scan views</button>'}<button class="scanSecondary full" data-scan-action="home">Back to projects</button></div></div></section>`;
    const canvas = $('#scanViewer');
    (imported ? loadImportedMesh(canvas) : loadMesh(canvas)).catch(e => { const el = $('.scanMeshHint'); if (el) el.textContent = e.message; });
  }

  Scan.openSaved = async function (id) {
    const list = await CAD.store.scanList(); session = list.find(s => s.id === id);
    if (!session) return;
    setRoute('editor'); document.body.classList.add('scan-open');
    if (session.source === 'mesh-import' && session.meshBlob) renderResult();
    else if (session.jobId && session.status === 'ready' && session.result) renderResult();
    else if (session.jobId && ['uploading', 'processing'].includes(session.status)) processScan();
    else if (session.status === 'capturing' || session.status === 'ready' || session.status === 'failed') renderReview(session.error || '');
    else renderReview('This scan session is saved on this phone. Resume capture or process it when the worker is available.');
  };

  Scan.listHtml = function () {
    return CAD.store.scanList().then(items => `<div class="mobileScanActions"><button type="button" class="mobileListAction" data-scan-action="new">Start guided capture</button><button type="button" class="mobileListAction secondary" data-scan-action="video">Import walk-around video</button><button type="button" class="mobileListAction secondary" data-scan-action="import">Import 3D mesh</button><button type="button" class="mobileListAction secondary" data-scan-action="restore">Restore scan ZIP</button></div>${!items.length
      ? `<div class="mobileListEmpty"><div class="mobileEmptyIcon">▱</div><b>No scans yet</b><p>Capture an object here or import an existing OBJ, PLY, or GLB mesh for scaled review.</p></div>`
      : `<div class="mobileScanList">${items.map(s => `<div class="mobileScanRow"><button type="button" class="mobileScanCard" data-open-scan="${safe(s.id)}"><span class="mobileScanThumb">${s.frames && s.frames[0] ? `<img src="${s.frames[0].dataUrl}" alt="">` : '◌'}</span><span class="mobileScanCopy"><b>${safe(s.name)}</b><small>${s.source === 'mesh-import' ? `${safe(s.meshInfo && s.meshInfo.fileName || '3D mesh')} · scaled review` : `${(s.frames || []).length} views · ${safe(s.status || 'saved')}`}</small></span><span class="mobileArrow">→</span></button><button type="button" class="mobileScanDelete" data-delete-scan="${safe(s.id)}" aria-label="Delete ${safe(s.name)}">×</button></div>`).join('')}</div>`}`);
  };

  Scan.init = function (callbacks = {}) {
    routeCallbacks = callbacks;
    document.addEventListener('click', async e => {
      const newScan = e.target.closest('[data-scan-action="new"]');
      if (newScan && !host().contains(newScan)) Scan.open();
      const video = e.target.closest('[data-scan-action="video"]');
      if (video && !host().contains(video)) Scan.open();
      const importMesh = e.target.closest('[data-scan-action="import"]');
      if (importMesh && !host().contains(importMesh)) { pendingMesh = null; chooseMeshFile(); }
      const restore = e.target.closest('[data-scan-action="restore"]');
      if (restore && !host().contains(restore)) restorePhotos();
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
      else if (action === 'choose-video') chooseVideo();
      else if (action === 'cancel-video') { videoImportToken++; renderSetup(); }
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
      else if (action === 'save-photos') savePhotos();
      else if (action === 'background' || action === 'home') { close(); setRoute('home'); }
      else if (action === 'use') { close(); if (routeCallbacks.use) routeCallbacks.use(session); }
      else if (action === 'new') Scan.open();
      else if (action === 'import') { pendingMesh = null; chooseMeshFile(); }
      else if (action === 'import-save') await saveImportedMesh();
      else if (action === 'import-cancel') { pendingMesh = null; close(); setRoute('scans'); }
    });
  };
})(window);

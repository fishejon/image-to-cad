/* Serve the existing localhost scan origin without exposing the worker token. */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..'), port = 8765;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };
function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body));
}
http.createServer(async (req, res) => {
  const host = (req.headers.host || '').toLowerCase();
  if (!['localhost:' + port, '127.0.0.1:' + port].includes(host) ||
      (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      req.headers['sec-fetch-site'] === 'cross-site') {
    return send(res, 403, { error: 'Local browser access only' });
  }
  let pathname, url;
  try { url = new URL(req.url, 'http://localhost'); pathname = decodeURIComponent(url.pathname); }
  catch (_) { return send(res, 400, { error: 'Invalid URL' }); }
  if (/^\/api\/jobs(?:\/|$)/.test(pathname)) {
    if (!['GET', 'POST'].includes(req.method)) return send(res, 405, { error: 'Method not allowed' });
    const workerPath = url.searchParams.get('workerPath');
    if (workerPath && (!/^[A-Za-z0-9_-]+(?:\/(?:frames|run|resume|artifacts(?:\/[A-Za-z0-9._ -]+)?))?$/.test(workerPath) || workerPath.includes('..'))) {
      return send(res, 400, { error: 'Invalid worker path' });
    }
    try {
      const token = fs.readFileSync(path.join(root, '.scan-worker/worker-token'), 'utf8').trim();
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) return send(res, 413, { error: 'Request too large' });
        chunks.push(chunk);
      }
      const suffix = workerPath ? '/' + workerPath.split('/').map(encodeURIComponent).join('/') : pathname.slice('/api/jobs'.length);
      const response = await fetch('http://127.0.0.1:8787/jobs' + suffix, {
        method: req.method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: req.method === 'POST' ? Buffer.concat(chunks) : undefined, signal: AbortSignal.timeout(45000)
      });
      return send(res, response.status, Buffer.from(await response.arrayBuffer()),
        response.headers.get('content-type') || 'application/octet-stream');
    } catch (_) { return send(res, 502, { error: { message: 'The Mac worker is unavailable. Keep it running and retry.' } }); }
  }
  if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, { error: 'Method not allowed' });
  if (pathname === '/') pathname = '/index.html';
  if (!/^\/(?:index\.html|app-icon\.svg|manifest\.webmanifest|(?:src|examples)\/[a-zA-Z0-9_./-]+)$/.test(pathname) ||
      pathname.split('/').includes('..')) return send(res, 404, { error: 'Not found' });
  try {
    const file = path.join(root, pathname);
    return send(res, 200, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream');
  } catch (_) { return send(res, 404, { error: 'Not found' }); }
}).listen(port, '127.0.0.1', () => console.log('Local scan page: http://localhost:' + port + '/index.html'));

// Tiny static file server (no deps) — run with any Node runtime:
//   node serve.js
// Serves this folder on http://0.0.0.0:3000 (or PORT env var)
const http = require('http');
const fs = require('fs');
const path = require('path');
const root = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
};
http.createServer((req, res) => {
  // Always-on hitch + session telemetry — game POSTs compact JSONL batches here;
  // appended to prof_log.jsonl (gitignored) for offline hitch & perf analysis.
  const rawUrl = (req.url || '/').split('?')[0];
  if (req.method === 'POST' && rawUrl === '/__prof') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try {
        const logPath = path.join(root, 'prof_log.jsonl');
        if (body && body.trim()) {
          fs.appendFileSync(logPath, body.trim() + '\n');
          // Keep log bounded (~4 MB max): trim oldest half on a newline boundary
          const st = fs.statSync(logPath);
          if (st.size > 4 * 1024 * 1024) {
            const raw = fs.readFileSync(logPath, 'utf8');
            const cut = raw.indexOf('\n', Math.floor(raw.length / 2));
            if (cut > 0) fs.writeFileSync(logPath, raw.slice(cut + 1));
          }
        }
      } catch (e) {}
      res.writeHead(204); res.end();
    });
    return;
  }
  let p;
  try {
    p = decodeURIComponent(rawUrl);
  } catch (e) {
    res.writeHead(400);
    return res.end('bad request');
  }
  if (p === '/') p = '/index.html';
  const f = path.normalize(path.join(root, p));
  if (f !== root && !f.startsWith(root + path.sep)) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); return res.end('not found'); }
    const ext = path.extname(f).toLowerCase();
    const isCode = ext === '.html' || ext === '.js' || ext === '.css' || ext === '.json';
    res.writeHead(200, {
      'Content-Type': types[ext] || 'application/octet-stream',
      'Content-Length': d.length,
      'Cache-Control': isCode ? 'no-store, must-revalidate' : 'public, max-age=3600',
    });
    if (req.method === 'HEAD') return res.end();
    res.end(d);
  });
}).listen(PORT, HOST, () => console.log(`PSION serving → http://${HOST}:${PORT}`));

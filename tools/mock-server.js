#!/usr/bin/env node
/* 本機測試用假後端（HTTP 版），API 與 apps-script/Code.gs 相同。
 * 用法：node tools/mock-server.js sheets.json [port]
 * 開 http://localhost:8787/?api=http://localhost:8787/api   活動碼 111111、管理碼 22222222 */
const http = require('http'), fs = require('fs'), path = require('path');
const { createBackend } = require('../app/fake-backend.js');
const handle = createBackend(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')));
const port = +(process.argv[3] || 8787);
const APP = path.join(__dirname, '..', 'app');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.css': 'text/css; charset=utf-8' };

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api') {
    const send = o => { res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(o)); };
    if (req.method === 'POST') { let b = ''; req.on('data', d => (b += d)); req.on('end', () => { try { send(handle(JSON.parse(b))); } catch (e) { send({ ok: false, err: 'bad_json' }); } }); }
    else send(handle(Object.fromEntries(u.searchParams)));
    return;
  }
  const f = path.join(APP, u.pathname === '/' ? 'index.html' : path.normalize(u.pathname).replace(/^([/\\])+/, ''));
  if (!f.startsWith(APP) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(port, () => console.log('mock server http://localhost:' + port));

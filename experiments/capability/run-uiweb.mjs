// Headless-Chrome probe for the pure-Blood ui.web experiment (experiments/capability/uiweb).
// Usage: node experiments/capability/run-uiweb.mjs [--headed]

import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.join(here, 'uiweb', 'web');
const headed = process.argv.includes('--headed');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.wgsl': 'text/plain' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function startServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/') rel = '/index.html';
      const file = path.join(webRoot, path.normalize(rel).replace(/^([/\\])+/, ''));
      if (!file.startsWith(webRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}
function findChrome() {
  const cands = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  throw new Error('Chrome/Edge not found; set CHROME_PATH');
}

async function main() {
  const { server, port: webPort } = await startServer();
  const debugPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dustfall-uiweb-'));
  const chrome = findChrome();
  const chromeArgs = [
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--window-size=1280,1000', '--hide-scrollbars', '--enable-unsafe-swiftshader', 'about:blank',
  ];
  if (!headed) chromeArgs.unshift('--headless=new');
  const proc = spawn(chrome, chromeArgs, { stdio: 'ignore' });
  const cleanup = () => { try { proc.kill(); } catch {} try { server.close(); } catch {} try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} };
  try {
    let target = null;
    for (let i = 0; i < 100 && !target; i++) {
      await sleep(150);
      try { const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json(); target = list.find(t => t.type === 'page'); } catch {}
    }
    if (!target) throw new Error('Chrome DevTools endpoint did not come up');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let nextId = 1;
    const pending = new Map();
    const log = (...a) => { if (process.env.CAP_VERBOSE) console.error('[cdp]', ...a); };
    ws.onmessage = ev => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      if (msg.method === 'Runtime.consoleAPICalled') log('console:', msg.params.args.map(a => a.value ?? a.description).join(' '));
      if (msg.method === 'Runtime.exceptionThrown') log('page exception:', msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
    };
    const send = (method, params = {}, timeoutMs = 30000) => new Promise((res, rej) => {
      const id = nextId++;
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
      pending.set(id, { res: v => { clearTimeout(timer); res(v); }, rej: e => { clearTimeout(timer); rej(e); } });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expr => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('page exception: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    };
    await send('Page.enable');
    await send('Runtime.enable');
    if (process.argv.includes('--no-webgpu')) {
      await send('Page.addScriptToEvaluateOnNewDocument', { source: 'Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined });' });
    }
    await send('Page.navigate', { url: `http://127.0.0.1:${webPort}/index.html` });
    for (let i = 0; i < 100; i++) { await sleep(100); if (await evaluate('document.readyState === "complete" && !!window.uiwebReady')) break; }
    await evaluate('window.uiwebReady');
    await sleep(400);

    const crypto = await import('node:crypto');
    const shotHash = async () => {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      return { hash: crypto.createHash('sha256').update(shot.data).digest('hex').slice(0, 16), data: shot.data };
    };
    const results = { startedAt: new Date().toISOString(), headless: !headed };
    results.info = await evaluate('document.getElementById("info").textContent');
    results.error = await evaluate('document.getElementById("error").hidden ? "" : document.getElementById("error").textContent');
    results.webgpuAvailable = await evaluate('!!navigator.gpu');
    // Direct wire inspection: step a fresh window and count what Blood emits per plane.
    results.wire = await evaluate(`(async () => {
      const { openWindow } = await import('./window.js');
      const bytes = await (await fetch('surface.wasm')).arrayBuffer();
      const w = await openWindow(bytes, 615, 520, false);
      const f = w.step(1000, 0, 0, 0, 0);
      const out = { quads: f.count, tris: f.triCount, strokes: f.strokeCount, icons: f.iconCount, images: f.imageCount, runBytes: f.runBytes.length, textBytes: f.textBytes };
      w.close();
      return out;
    })()`);
    results.canvases = await evaluate('[...document.querySelectorAll("canvas")].map(c => ({ id: c.id, w: c.width, h: c.height }))');
    results.buttons = await evaluate('[...document.querySelectorAll("#access button")].map(b => ({ label: b.getAttribute("aria-label") || b.textContent, rect: (() => { const r = b.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })() }))');
    const s0 = await shotHash();
    results.initialShotHash = s0.hash;

    const click = async (x, y) => {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    };
    const startBtn = results.buttons.find(b => b.label.includes('Start tick loop'));
    if (!startBtn) {
      results.accessHtml = await evaluate('document.getElementById("access").innerHTML.slice(0, 800)');
      results.bodyText = await evaluate('document.body.innerText.slice(0, 500)');
      console.error(JSON.stringify(results, null, 2));
      throw new Error('start button not found in accessibility overlay');
    }
    await click(Math.round(startBtn.rect.x + startBtn.rect.w / 2), Math.round(startBtn.rect.y + startBtn.rect.h / 2));
    await sleep(300);
    results.buttonsAfterStart = await evaluate('[...document.querySelectorAll("#access button")].map(b => b.getAttribute("aria-label") || b.textContent)');
    const s1 = await shotHash();
    await sleep(700);
    const s2 = await shotHash();
    results.tickAnimation = { shotHashAt0: s1.hash, shotHashAt700ms: s2.hash, changing: s1.hash !== s2.hash };

    const key = async (k, code, vk) => {
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
      await sleep(30);
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    };
    await key('ArrowLeft', 'ArrowLeft', 37);
    await sleep(250);
    const s3 = await shotHash();
    results.keyboard = { shotHashBefore: s2.hash, shotHashAfterArrowLeft: s3.hash, changed: s2.hash !== s3.hash };

    const shotName = process.argv.includes('--no-webgpu') ? 'uiweb-shot-canvas2d.png' : 'uiweb-shot.png';
    fs.writeFileSync(path.join(here, shotName), Buffer.from(s3.data, 'base64'));
    results.screenshot = shotName;
    results.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(here, 'uiweb-results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
    ws.close();
  } finally {
    cleanup();
  }
}

main().catch(err => { console.error('uiweb probe failed:', err); process.exit(1); });

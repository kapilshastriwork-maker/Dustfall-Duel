// Headless-Chrome capability runner for the Blood Wasm experiments.
// Zero npm dependencies: uses Node 24's built-in fetch/WebSocket and Chrome DevTools Protocol.
// Usage: node experiments/capability/run-cdp.mjs [--headed] [--seconds 4] [--out results.json]

import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.join(here, 'web');
const args = process.argv.slice(2);
const headed = args.includes('--headed');
const secArg = args.indexOf('--seconds');
const seconds = secArg >= 0 ? Number(args[secArg + 1]) : 4;
const outArg = args.indexOf('--out');
const outFile = outArg >= 0 ? args[outArg + 1] : path.join(here, 'results.json');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.css': 'text/css' };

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
  const cands = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  throw new Error('Chrome/Edge not found; set CHROME_PATH');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  const { server, port: webPort } = await startServer();
  const debugPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dustfall-cdp-'));
  const chrome = findChrome();
  const chromeArgs = [
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--autoplay-policy=no-user-gesture-required', '--window-size=1280,1000', '--hide-scrollbars',
    '--enable-unsafe-swiftshader', 'about:blank',
  ];
  if (!headed) chromeArgs.unshift('--headless=new');
  const proc = spawn(chrome, chromeArgs, { stdio: 'ignore' });
  const cleanup = () => { try { proc.kill(); } catch {} try { server.close(); } catch {} try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} };
  try {
    let target = null;
    for (let i = 0; i < 100 && !target; i++) {
      await sleep(150);
      try {
        const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
        target = list.find(t => t.type === 'page');
      } catch {}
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
    const url = `http://127.0.0.1:${webPort}/index.html`;
    log('navigate', url);
    await send('Page.navigate', { url });
    for (let i = 0; i < 100; i++) {
      await sleep(100);
      if (await evaluate('document.readyState === "complete" && !!window.cap')) break;
    }
    log('page loaded, waiting for cap.ready');
    await evaluate('window.cap.ready.then(() => true)');
    log('cap.ready resolved');

    const results = { url, seconds, chrome: path.basename(chrome), headless: !headed, startedAt: new Date().toISOString() };
    results.wasmHello = await evaluate('window.cap.hello()');
    results.webgl = await evaluate('window.cap.glInfo()');
    results.pixel2d = await evaluate(`window.cap.pixel2d(${seconds})`);
    results.pixelgl = await evaluate(`window.cap.pixelgl(${seconds})`);
    results.particles = await evaluate(`window.cap.particles(${seconds})`);
    results.additive = await evaluate('window.cap.additiveCheck()');

    // Real input through the browser: click + drag on the stage, then keys.
    const rect = await evaluate('(() => { const r = document.getElementById("stage").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()');
    const cx = Math.round(rect.x + rect.w * 0.5), cy = Math.round(rect.y + rect.h * 0.5);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none', buttons: 0 });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx + 40, y: cy + 25, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx + 40, y: cy + 25, button: 'left', buttons: 0, clickCount: 1 });
    const keys = [['ArrowLeft', 'ArrowLeft', 37], ['ArrowRight', 'ArrowRight', 39], ['ArrowUp', 'ArrowUp', 38], ['ArrowDown', 'ArrowDown', 40], [' ', 'Space', 32], ['r', 'KeyR', 82]];
    for (const [key, code, vk] of keys) {
      const text = key === ' ' ? ' ' : (key.length === 1 ? key : undefined);
      await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, text });
      await sleep(30);
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    }
    await sleep(100);
    results.input = await evaluate('window.cap.inputState()');

    results.audio = await evaluate('window.cap.audioTest()');
    results.boom = await evaluate('window.cap.playBoom()');
    results.finishedAt = new Date().toISOString();
    fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
    ws.close();
  } finally {
    cleanup();
  }
}

main().catch(err => { console.error('capability run failed:', err); process.exit(1); });

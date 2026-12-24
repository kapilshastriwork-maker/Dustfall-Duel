// Browser smoke + performance test for the real game page (web/index.html + web/dustfall.wasm).
// Drives headless Chrome over the DevTools protocol with real key events, checks the HUD,
// fires a shell, waits for the crater, presses R, measures FPS and saves screenshots.
// Usage: node tools/play-test.mjs [--headed] [--seconds 3]
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildWasm } from './build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(root, 'web');
const shotsDir = path.join(root, 'docs', 'screenshots');
const args = process.argv.slice(2);
const headed = args.includes('--headed');
const secIdx = args.indexOf('--seconds');
const measureSeconds = secIdx >= 0 ? Number(args[secIdx + 1]) : 3;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (!fs.existsSync(path.join(webRoot, 'dustfall.wasm')) || args.includes('--build')) buildWasm();
fs.mkdirSync(shotsDir, { recursive: true });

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
  const cands = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  throw new Error('Chrome/Edge not found; set CHROME_PATH');
}

async function main() {
  const { server, port: webPort } = await startServer();
  const debugPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dustfall-play-'));
  const chrome = findChrome();
  const chromeArgs = [
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--autoplay-policy=no-user-gesture-required', '--window-size=1360,1000', '--hide-scrollbars', 'about:blank',
  ];
  if (!headed) chromeArgs.unshift('--headless=new');
  const proc = spawn(chrome, chromeArgs, { stdio: 'ignore' });
  const cleanup = () => { try { proc.kill(); } catch {} try { server.close(); } catch {} try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} };
  const results = { headless: !headed, startedAt: new Date().toISOString() };
  let failed = 0;
  const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`); };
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
    const log = (...a) => { if (process.env.PLAY_VERBOSE) console.error('[cdp]', ...a); };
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
    const shot = async name => {
      const s = await send('Page.captureScreenshot', { format: 'png' });
      const buf = Buffer.from(s.data, 'base64');
      fs.writeFileSync(path.join(shotsDir, name), buf);
      return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    };
    const key = async (type, k, code, vk) => {
      const extra = k === ' ' ? { text: ' ' } : {};
      await send('Input.dispatchKeyEvent', { type: type === 'down' ? 'rawKeyDown' : 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...extra });
    };
    const tap = async (k, code, vk) => { await key('down', k, code, vk); await sleep(40); await key('up', k, code, vk); };
    const hud = () => evaluate('window.dustfall.hud()');
    const domHud = () => evaluate('({ angle: document.getElementById("angle").textContent, power: document.getElementById("power").textContent, phase: document.getElementById("phase").textContent, fps: document.getElementById("fps").textContent })');
    const waitFor = async (expr, timeoutMs = 5000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) { if (await evaluate(expr)) return true; await sleep(25); }
      return false;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: `http://127.0.0.1:${webPort}/index.html` });
    // Wait until the first rendered frame has published HUD state from Blood.
    await waitFor('document.readyState === "complete" && !!window.dustfall && window.dustfall.hud().angle >= 0', 10000);
    await sleep(300);

    const start = await hud();
    results.start = start;
    check('page boots and reports angle 45, power 70, aiming', start.angle === 45 && start.power === 70 && start.phase === 0, JSON.stringify(start));
    const dom0 = await domHud();
    check('HUD DOM shows ANGLE 45 and POWER 70', dom0.angle === '45' && dom0.power === '70' && dom0.phase === 'AIMING', JSON.stringify(dom0));
    const shotStart = await shot('phase1-start.png');
    results.shotStart = shotStart;

    // FPS measurement while the game is idle-aiming (full render + blit every rAF).
    const perf = await evaluate(`new Promise(res => {
      const iv = []; let n = 0, last = 0; const t0 = performance.now();
      function tick(t) { if (last) iv.push(t - last); last = t; n++; if (t - t0 >= ${measureSeconds * 1000}) { iv.sort((a,b)=>a-b); const q = p => iv[Math.min(iv.length-1, Math.floor(p*iv.length))] || 0; res({ frames: n, ms: +(t - t0).toFixed(1), fps: +(n * 1000 / (t - t0)).toFixed(1), p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), max: +(iv[iv.length-1]||0).toFixed(2), over20: iv.filter(v => v > 20).length, hudFps: window.dustfall.fps() }); } else requestAnimationFrame(tick); }
      requestAnimationFrame(tick);
    })`);
    results.perf = perf;
    check('game holds at least 60 fps', perf.fps >= 59.5 && perf.p95 <= 17.5, `avg ${perf.fps} fps, p95 interval ${perf.p95} ms, max ${perf.max} ms, frames > 20 ms: ${perf.over20}/${perf.frames}`);

    // Hold Right for 500 ms: angle should climb by about 30 degrees (60 deg/s).
    await key('down', 'ArrowRight', 'ArrowRight', 39);
    await sleep(500);
    await key('up', 'ArrowRight', 'ArrowRight', 39);
    await sleep(80);
    const afterRight = await hud();
    results.afterRight = afterRight;
    check('holding Right raises the angle (about 60 deg/s)', afterRight.angle > start.angle + 18 && afterRight.angle < start.angle + 42, `${start.angle} -> ${afterRight.angle}`);
    check('HUD DOM mirrors the core angle', (await domHud()).angle === String(afterRight.angle));

    // Hold Up: power rises towards 100.
    await key('down', 'ArrowUp', 'ArrowUp', 38);
    await sleep(600);
    await key('up', 'ArrowUp', 'ArrowUp', 38);
    await sleep(80);
    const afterUp = await hud();
    results.afterUp = afterUp;
    check('holding Up raises power and clamps at 100', afterUp.power > afterRight.power && afterUp.power <= 100, `${afterRight.power} -> ${afterUp.power}`);
    check('audio unlocked by the key press and running', (await evaluate('window.dustfall.audio()')).state === 'running', JSON.stringify(await evaluate('window.dustfall.audio()')));

    // Fire with Space; catch the shell mid-flight and the blast, then wait for aiming again.
    await tap(' ', 'Space', 32);
    const inFlight = await waitFor('window.dustfall.hud().phase === 1', 1000);
    await sleep(220);
    const shotFlight = await shot('phase1-flight.png');
    results.shotFlight = shotFlight;
    const blastSeen = await waitFor('window.dustfall.hud().phase === 2', 4000);
    await sleep(120);
    const shotBlast = await shot('phase1-blast.png');
    results.shotBlast = shotBlast;
    const backToAiming = await waitFor('window.dustfall.hud().phase === 0', 3000);
    await sleep(120);
    const shotAfter = await shot('phase1-after.png');
    results.shotAfter = shotAfter;
    const dbg = await evaluate('(() => { const e = window.dustfall.exports(), h = window.dustfall.handle(); const d = e.df_debug(h); return { x: Number((d >> 2n) & 1023n), y: Number((d >> 12n) & 1023n), crater: Number((d >> 22n) & 65535n) }; })()');
    results.impact = dbg;
    check('Space fires a shell (InFlight -> Blast -> Aiming)', inFlight && blastSeen && backToAiming, `inFlight ${inFlight}, blast ${blastSeen}, backToAiming ${backToAiming}`);
    check('shell carved a crater in the terrain', dbg.crater > 200, `impact (${dbg.x}, ${dbg.y}), removed ${dbg.crater} px`);
    check('screenshots change across start / flight / blast / after', new Set([shotStart, shotFlight, shotBlast, shotAfter]).size >= 3, `${shotStart}, ${shotFlight}, ${shotBlast}, ${shotAfter}`);
    const audioAfter = await evaluate('window.dustfall.audio()');
    results.audio = audioAfter;
    check('core events triggered synthesized fire thump and boom', audioAfter.played.thump >= 1 && audioAfter.played.boom >= 1, JSON.stringify(audioAfter));

    // R: new map resets aim and changes the terrain.
    const hashBefore = await evaluate('window.dustfall.exports().df_terrain_hash(window.dustfall.handle()).toString()');
    await tap('r', 'KeyR', 82);
    await sleep(300);
    const afterR = await hud();
    const hashAfter = await evaluate('window.dustfall.exports().df_terrain_hash(window.dustfall.handle()).toString()');
    const shotNew = await shot('phase1-newmap.png');
    results.afterR = afterR;
    results.shotNew = shotNew;
    check('R builds a new map and resets angle/power to 45/70', afterR.angle === 45 && afterR.power === 70 && afterR.phase === 0 && hashAfter !== hashBefore && shotNew !== shotAfter, `${hashBefore} -> ${hashAfter}`);

    // Second shot at the default aim to confirm repeat firing works after R.
    await tap(' ', 'Space', 32);
    const secondFlight = await waitFor('window.dustfall.hud().phase === 1', 1000);
    const secondDone = await waitFor('window.dustfall.hud().phase === 0', 5000);
    check('a second shell can be fired after a new map', secondFlight && secondDone);

    results.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(shotsDir, 'play-test.json'), JSON.stringify(results, null, 2));
    console.log(`\n${failed === 0 ? 'all play checks passed' : failed + ' play check(s) failed'} (screenshots in docs/screenshots)`);
    ws.close();
  } finally {
    cleanup();
  }
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(err => { console.error('play-test failed:', err); process.exit(1); });

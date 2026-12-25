// Host/core leak + slowdown probe: plays 3 fast-forwarded matches in a row and
// reports frame times, JS/Wasm memory, particle counts, audio node counts and
// event-listener counts after each match. Saves docs/screenshots/leak-check.json.
// Usage: node tools/leak-check.mjs [--build] [--headed]
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildWasm } from './build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(root, 'web');
const shotsDir = path.join(root, 'docs', 'screenshots');
const args = process.argv.slice(2);
const headed = args.includes('--headed');
const matchIdx = args.indexOf('--matches');
const MATCHES = matchIdx >= 0 ? Math.max(1, Number(args[matchIdx + 1]) || 3) : 3;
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

const PROBE = `(() => {
  const probe = window.__probe = {
    persistentListeners: 0, transientListeners: 0, listenerTypes: {}, removed: 0,
    audio: { contexts: 0, sources: 0, live: 0, peak: 0, gains: 0, liveGains: 0, buffers: 0, compressors: 0, disconnected: 0 },
  };
  const origAdd = EventTarget.prototype.addEventListener;
  const rem = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function(type, fn, opts) {
    const persistent = this === window || this === document || (this && this.id);
    if (persistent) { probe.persistentListeners++; probe.listenerTypes[type] = (probe.listenerTypes[type] || 0) + 1; }
    else probe.transientListeners++;
    return origAdd.call(this, type, fn, opts);
  };
  EventTarget.prototype.removeEventListener = function(type, fn, opts) {
    probe.removed++;
    return rem.call(this, type, fn, opts);
  };
  const AC = window.AudioContext || window.webkitAudioContext;
  if (AC) {
    const P = AC.prototype;
    const origCtx = window.AudioContext;
    window.AudioContext = function(...a) { probe.audio.contexts++; return new origCtx(...a); };
    window.AudioContext.prototype = origCtx.prototype;
    if (window.webkitAudioContext) window.webkitAudioContext = window.AudioContext;
    const obs = P.createBufferSource, og = P.createGain, ob = P.createBuffer, oc = P.createDynamicsCompressor;
    P.createBufferSource = function() {
      const n = obs.call(this);
      probe.audio.sources++; probe.audio.live++;
      if (probe.audio.live > probe.audio.peak) probe.audio.peak = probe.audio.live;
      const st = n.start.bind(n);
      n.start = function(...a) {
        try { origAdd.call(n, 'ended', () => { probe.audio.live = Math.max(0, probe.audio.live - 1); }); } catch {}
        return st(...a);
      };
      return n;
    };
    P.createGain = function() {
      const n = og.call(this);
      probe.audio.gains++; probe.audio.liveGains++;
      const od = n.disconnect.bind(n);
      n.disconnect = function(...a) { if (!n.__disc) { n.__disc = true; probe.audio.liveGains = Math.max(0, probe.audio.liveGains - 1); probe.audio.disconnected++; } return od(...a); };
      return n;
    };
    P.createBuffer = function(...a) { probe.audio.buffers++; return ob.apply(this, a); };
    P.createDynamicsCompressor = function(...a) { probe.audio.compressors++; return oc.apply(this, a); };
  }
})();`;

async function main() {
  const { server, port: webPort } = await startServer();
  const debugPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dustfall-leak-'));
  const chrome = findChrome();
  const chromeArgs = [
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info',
    '--window-size=1360,1000', '--hide-scrollbars', 'about:blank',
  ];
  if (!headed) chromeArgs.unshift('--headless=new');
  const proc = spawn(chrome, chromeArgs, { stdio: 'ignore' });
  const cleanup = () => { try { proc.kill(); } catch {} try { server.close(); } catch {} try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} };
  const report = { headless: !headed, startedAt: new Date().toISOString(), matches: [] };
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
    ws.onmessage = ev => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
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
    const waitFor = async (expr, timeoutMs = 8000, poll = 25) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) { if (await evaluate(expr)) return true; await sleep(poll); }
      return false;
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });
    await send('Page.navigate', { url: `http://127.0.0.1:${webPort}/index.html` });
    await waitFor('document.readyState === "complete" && !!window.dustfall && window.dustfall.hud().angle >= 0', 10000);
    await sleep(300);
    // Unlock Web Audio via the normal host gesture path.
    await evaluate('window.dispatchEvent(new PointerEvent("pointerdown"))');
    await sleep(200);
    const measureFps = seconds => evaluate(`new Promise(res => {
      const iv = []; let n = 0, last = 0; const t0 = performance.now();
      function tick(t) { if (last) iv.push(t - last); last = t; n++; if (t - t0 >= ${seconds * 1000}) { iv.sort((a,b)=>a-b); const q = p => iv[Math.min(iv.length-1, Math.floor(p*iv.length))] || 0; res({ frames: n, fps: +(n * 1000 / (t - t0)).toFixed(1), p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), worst: +(iv[iv.length-1]||0).toFixed(2), over20: iv.filter(v => v > 20).length }); } else requestAnimationFrame(tick); }
      requestAnimationFrame(tick);
    })`);
    const snapshot = async label => {
      const fps = await measureFps(2.0);
      const s = await evaluate(`(() => {
        const ex = window.dustfall.exports(), h = window.dustfall.handle();
        const v = BigInt.asUintN(64, ex.df_vfx_debug(h));
        const d = BigInt.asUintN(64, ex.df_debug(h));
        const p = window.__probe;
        const a = window.dustfall.audio();
        const c = document.getElementById('view');
        return {
          phase: window.dustfall.hud().phase,
          wasmBytes: ex.memory.buffer.byteLength,
          jsHeap: performance.memory ? performance.memory.usedJSHeapSize : null,
          jsHeapTotal: performance.memory ? performance.memory.totalJSHeapSize : null,
          domNodes: document.getElementsByTagName('*').length,
          floaters: document.querySelectorAll('#floaters *').length,
          canvasTransform: c.style.transform || '',
          vfxParticles: Number(v & 0xFFFFn), vfxRings: Number((v >> 16n) & 0xFFn), vfxScorch: Number((v >> 24n) & 0xFFn),
          coreProj: Number((d >> 40n) & 31n), coreFx: Number((d >> 45n) & 31n), coreDirt: Number((d >> 50n) & 0xFFFn),
          probeAudio: { ...p.audio }, persistentListeners: p.persistentListeners, transientListeners: p.transientListeners, probeListenerTypes: { ...p.listenerTypes }, probeRemoved: p.removed,
          audioState: a.state, audioPeakVoices: a.peakVoices, audioVoices: a.voices, audioLiveNodes: a.liveNodes, audioPlayed: a.played, audioWeapons: Object.keys(a.weapons || {}).length,
        };
      })()`);
      const row = { label, ...s, fps };
      report.matches.push(row);
      console.log(`${label}: fps ${fps.fps} (p50 ${fps.p50}, p95 ${fps.p95}, worst ${fps.worst}) | heap ${(s.jsHeap / 1048576).toFixed(1)} MB | wasm ${(s.wasmBytes / 1048576).toFixed(2)} MB | DOM ${s.domNodes}, floaters ${s.floaters} | vfx p${s.vfxParticles}/r${s.vfxRings}/s${s.vfxScorch} | audio ctx ${s.probeAudio.contexts} state ${s.audioState} src ${s.probeAudio.sources} live ${s.probeAudio.live} peak ${s.probeAudio.peak} gains ${s.probeAudio.gains} liveGains ${s.probeAudio.liveGains} voices ${s.audioVoices} peakVoices ${s.audioPeakVoices} liveNodes ${s.audioLiveNodes} | listeners persistent ${s.persistentListeners} transient ${s.transientListeners}`);
      return row;
    };
    await snapshot('baseline');
    // Play 3 fast-forwarded matches: each shot fires, core steps to completion, host
    // processes events on the next frames (normal audio/DOM path), then Rematch.
    const playMatch = async (idx) => {
      await evaluate(`(() => {
        const ex = window.dustfall.exports(), h = window.dustfall.handle();
        window.__matchShots = 0;
        return true;
      })()`);
      for (let si = 0; si < 20; si++) {
        const ok = await evaluate(`(() => {
          const ex = window.dustfall.exports(), h = window.dustfall.handle();
          const phase = Number((ex.df_hud(h) >> 16n) & 7n);
          if (phase !== 0) return 'badphase ' + phase;
          const fired = ex.df_input(h, 5, true);
          if (!fired) return 'firefail';
          let guard = 0;
          while (Number((ex.df_hud(h) >> 16n) & 7n) !== 0 && guard < 2000) { ex.df_step(h, 32); guard++; }
          return 'ok';
        })()`);
        if (ok !== 'ok') throw new Error(`match ${idx} shot ${si}: ${ok}`);
        await sleep(130); // let the host rAF pop events, play audio, spawn floaters
      }
      // Results screen, then Rematch via the real button/input.
      await sleep(120);
      await evaluate('window.dustfall.exports().df_input(window.dustfall.handle(), 8, true)');
      await waitFor('window.dustfall.hud().phase === 0 && window.dustfall.hud().turn === 0', 3000, 20);
      await sleep(500);
    };
    for (let m = 1; m <= MATCHES; m++) {
      await playMatch(m);
      await snapshot(`after-match-${m}`);
    }
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(shotsDir, 'leak-check.json'), JSON.stringify(report, null, 2));
    ws.close();
  } finally {
    cleanup();
  }
  process.exit(0);
}
main().catch(err => { console.error('leak-check failed:', err); process.exit(1); });

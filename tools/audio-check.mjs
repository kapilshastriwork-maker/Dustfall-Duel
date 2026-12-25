// Audio verification in headless Chrome: renders every named sound through the
// real synthesis graph in OfflineAudioContext (checks no clipping, no silence),
// renders a dense stress mix through the limiter, and checks live voice/node
// counts return to baseline after sounds finish / stopAll.
// Usage: node tools/audio-check.mjs [--headed]
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(root, 'web');
const shotsDir = path.join(root, 'docs', 'screenshots');
const args = process.argv.slice(2);
const headed = args.includes('--headed');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dustfall-audio-'));
  const chrome = findChrome();
  const chromeArgs = [
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--autoplay-policy=no-user-gesture-required', '--window-size=1360,1000', '--hide-scrollbars', 'about:blank',
  ];
  if (!headed) chromeArgs.unshift('--headless=new');
  const proc = spawn(chrome, chromeArgs, { stdio: 'ignore' });
  const cleanup = () => { try { proc.kill(); } catch {} try { server.close(); } catch {} try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} };
  let failed = 0;
  const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`); };
  const report = { startedAt: new Date().toISOString(), sounds: [] };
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
    const send = (method, params = {}, timeoutMs = 120000) => new Promise((res, rej) => {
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
    await send('Page.navigate', { url: `http://127.0.0.1:${webPort}/index.html` });
    await waitFor('document.readyState === "complete" && !!window.dustfall && window.dustfall.hud().angle >= 0', 10000);
    await sleep(200);
    const names = await evaluate('window.dustfall.audioNames()');
    report.soundCount = names.length;
    let worstPeak = 0, minRms = 1, totalClip = 0, silentCount = 0;
    const failures = [];
    for (const name of names) {
      const r = await evaluate(`window.dustfall.audioRender(${JSON.stringify(name)})`);
      report.sounds.push(r);
      if (r.peak > worstPeak) worstPeak = r.peak;
      if (r.rms < minRms) minRms = r.rms;
      totalClip += r.clipping;
      if (r.silent) silentCount++;
      if (r.peak > 0.99 || r.clipping > 0 || r.silent) failures.push({ name, peak: r.peak, rms: r.rms, clipping: r.clipping, silent: r.silent });
    }
    check(`offline render: all ${names.length} named sounds are audible (no silent renders)`, silentCount === 0 && failures.length === 0, `min RMS ${minRms}, worst peak ${worstPeak}, clipping ${totalClip}, failed ${failures.length}${failures.length ? ' ' + JSON.stringify(failures.slice(0, 4)) : ''}`);
    check('offline render: no clipping in any named sound', totalClip === 0 && worstPeak <= 0.99, `worst peak ${worstPeak}, clipping samples ${totalClip}`);
    const mix = await evaluate(`window.dustfall.audioRenderMix(['Meteor Call impact','Big Anvil impact','Hailstorm impact','Cinder Flow impact','Sky Lance impact','Arc Coil impact','Meteor Call impact','Big Anvil impact'])`);
    report.mix = mix;
    check('offline render: 8 large impacts at once are limited, audible and not clipping', mix.clipping === 0 && mix.peak <= 0.99 && !mix.silent && mix.rms > 0.01, JSON.stringify(mix));

    // Live voice/node baseline: unlock, let beds start, play sounds, wait, stopAll.
    await evaluate('window.dispatchEvent(new PointerEvent("pointerdown"))');
    await sleep(350);
    const base = await evaluate('window.dustfall.audio()');
    await evaluate(`(() => { for (let i = 0; i < 6; i++) window.dustfall.audioPlay('Big Anvil impact'); return true; })()`);
    await sleep(120);
    const busy = await evaluate('window.dustfall.audio()');
    await sleep(2400);
    const after = await evaluate('window.dustfall.audio()');
    check('live audio: voices rise during playback and return to baseline after sounds finish', busy.sfxVoices > 0 && after.sfxVoices === 0 && after.voices === base.voices && after.liveNodes === base.liveNodes, `base ${base.voices}v/${base.liveNodes}n, busy ${busy.sfxVoices}v/${busy.liveNodes}n, after ${after.voices}v/${after.liveNodes}n`);
    // Voice cap: a 40-sound burst steals oldest voices, keeping one-shots at 24 and nodes bounded.
    const burst = await evaluate(`(() => { for (let i = 0; i < 40; i++) window.dustfall.audioPlay('Big Anvil impact'); return window.dustfall.audio(); })()`);
    check('voice limit caps simultaneous one-shot voices at 24', burst.sfxVoices === 24 && burst.peakVoices <= 24 && burst.liveNodes <= burst.persistentNodes + 12 + 24 * 3, `sfx ${burst.sfxVoices}, peak ${burst.peakVoices}, live nodes ${burst.liveNodes}`);
    report.burst = burst;
    await sleep(2200);
    const burstAfter = await evaluate('window.dustfall.audio()');
    check('voices return to baseline after the burst', burstAfter.sfxVoices === 0 && burstAfter.voices === base.voices && burstAfter.liveNodes === base.liveNodes, `${burstAfter.voices}v/${burstAfter.liveNodes}n`);
    // Tab hidden suspends the context; visible resumes and restarts beds.
    await evaluate(`(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
    await sleep(180);
    const hiddenState = await evaluate('window.dustfall.audio()');
    await evaluate(`(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
    await sleep(300);
    const resumed = await evaluate('window.dustfall.audio()');
    check('audio suspends when the tab is hidden and resumes with beds when visible', hiddenState.state === 'suspended' && resumed.state === 'running' && resumed.voices === base.voices, `hidden ${hiddenState.state}, visible ${resumed.state}/${resumed.voices}v`);
    const stopped = await evaluate('(() => { window.dustfall.audioStopAll(); return window.dustfall.audio(); })()');
    await sleep(80);
    const rebedded = await evaluate('window.dustfall.audio()');
    check('stopAll stops every voice and disconnects to the persistent baseline (beds restart next frame)', stopped.voices === 0 && stopped.liveNodes === stopped.persistentNodes && rebedded.voices === base.voices && rebedded.liveNodes === base.liveNodes, `stopped ${stopped.voices}v/${stopped.liveNodes}n, next frame ${rebedded.voices}v/${rebedded.liveNodes}n`);
    report.live = { base, busy, after, hiddenState, resumed, stopped, rebedded };

    // Mixer UI persists to localStorage and restores on reload.
    await evaluate(`(() => { const m = document.getElementById('vol-master'); m.value = '55'; m.dispatchEvent(new Event('input', { bubbles: true })); const mu = document.getElementById('mute-audio'); mu.checked = true; mu.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await sleep(80);
    const saved = await evaluate('localStorage.getItem("dustfall-audio-mixer")');
    await send('Page.reload', { ignoreCache: true });
    await waitFor('document.readyState === "complete" && !!window.dustfall && window.dustfall.hud().angle >= 0', 10000);
    await sleep(200);
    const restored = await evaluate('({ mixer: window.dustfall.audio().mixer, slider: document.getElementById("vol-master").value, muted: document.getElementById("mute-audio").checked })');
    check('mixer settings save to localStorage and restore on reload', !!saved && restored.mixer.master === 0.55 && restored.mixer.muted === true && restored.slider === '55' && restored.muted === true, `saved ${saved}; restored ${JSON.stringify(restored)}`);
    report.mixer = { saved, restored };
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(shotsDir, 'audio-check.json'), JSON.stringify(report, null, 2));
    ws.close();
  } finally {
    cleanup();
  }
  console.log(failed === 0 ? '\nall audio checks passed' : `\n${failed} audio check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}
main().catch(err => { console.error('audio-check failed:', err); process.exit(1); });

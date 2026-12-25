// Browser end-to-end test for the real game page (web/index.html + web/dustfall.wasm).
// Drives headless Chrome over the DevTools protocol: practice range (weapon cycling,
// target move, reset map, all Batch A weapons), a full 10-volley match with dealt
// weapons, results, Rematch, the off-screen shell arrow, FPS measurement and
// screenshots. Saves docs/screenshots/play-test.json.
// Usage: node tools/play-test.mjs [--headed] [--seconds 3] [--build]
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
const WINNER_TEXT = { 1: 'PLAYER 1 WINS', 2: 'PLAYER 2 WINS', 3: 'DRAW' };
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
  // 60 fps average, allowing occasional scheduling/GC hitches on a shared machine;
  // worst frame times are always reported in the detail string.
  const fpsOk = p => p.fps >= 59.5 && p.p95 <= 25 && p.over20 <= Math.max(2, Math.ceil(p.frames * 0.15));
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
    const hud = () => evaluate('window.dustfall.hud()');
    const weapons = () => evaluate('window.dustfall.weapons()');
    const dom = () => evaluate(`({
      angle: document.getElementById('angle').textContent, power: document.getElementById('power').textContent,
      phase: document.getElementById('phase').textContent, fps: document.getElementById('fps').textContent,
      volley: document.getElementById('volley').textContent, score0: document.getElementById('score0').textContent,
      score1: document.getElementById('score1').textContent, moves: document.getElementById('moves-left').textContent,
      windArrow: document.getElementById('wind-arrow').textContent, windValue: document.getElementById('wind-value').textContent,
      p1Active: document.getElementById('card-p1').classList.contains('active'),
      p2Active: document.getElementById('card-p2').classList.contains('active'),
      banner: document.getElementById('banner').textContent, bannerShown: document.getElementById('banner').classList.contains('show'),
      resultsHidden: document.getElementById('results').hidden, resultsTitle: document.getElementById('results-title').textContent,
      res0: document.getElementById('res-score0').textContent, res1: document.getElementById('res-score1').textContent,
      floaters: document.querySelectorAll('#floaters .float-score').length,
      fireDisabled: document.getElementById('fire').disabled,
      barrelWarning: document.getElementById('barrel-warning').classList.contains('show'),
      barrelWarningText: document.getElementById('barrel-warning').textContent,
      demoBtnText: document.getElementById('demo-all').textContent,
      demoBtnDisabled: document.getElementById('demo-all').disabled,
      soundTestDisabled: document.getElementById('sound-test').disabled,
      soundTestLabel: document.getElementById('sound-test-label').textContent,
      settingsHidden: document.getElementById('settings-panel').hidden,
      demoActive: window.dustfall.hud().demoActive,
      weaponName: document.getElementById('weapon-name').textContent,
      weaponMeta: document.getElementById('weapon-meta').textContent,
      weaponDesc: document.getElementById('weapon-desc').textContent,
      weaponLeft: document.getElementById('weapon-left').textContent,
      weaponNextDisabled: document.getElementById('weapon-next').disabled,
      practice: document.getElementById('app').classList.contains('practice'),
      modeMatch: document.getElementById('mode-match').classList.contains('active'),
      modePractice: document.getElementById('mode-practice').classList.contains('active'),
      toolsVisible: document.getElementById('target-left').getBoundingClientRect().width > 0
        && document.getElementById('test-pillar').getBoundingClientRect().width > 0
        && document.getElementById('test-bury').getBoundingClientRect().width > 0,
    })`);
    const waitFor = async (expr, timeoutMs = 8000, poll = 25) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) { if (await evaluate(expr)) return true; await sleep(poll); }
      return false;
    };
    const key = async (type, k, code, vk) => {
      const extra = k === ' ' ? { text: ' ' } : {};
      await send('Input.dispatchKeyEvent', { type: type === 'down' ? 'rawKeyDown' : 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...extra });
    };
    const tap = async (k, code, vk) => { await key('down', k, code, vk); await sleep(40); await key('up', k, code, vk); };
    const rectOf = async sel => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()`);
    const mouseDown = async (x, y) => send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    const mouseUp = async (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    const clickSel = async sel => { const r = await rectOf(sel); await mouseDown(r.x, r.y); await sleep(30); await mouseUp(r.x, r.y); await sleep(60); };
    const holdSelUntil = async (sel, expr, maxMs = 3500) => {
      const r = await rectOf(sel);
      await mouseDown(r.x, r.y);
      const ok = await waitFor(expr, maxMs, 30);
      await mouseUp(r.x, r.y);
      await sleep(80);
      return ok;
    };
    const holdKeyUntil = async (k, code, vk, expr, maxMs = 3500) => {
      await key('down', k, code, vk);
      const ok = await waitFor(expr, maxMs, 30);
      await key('up', k, code, vk);
      await sleep(80);
      return ok;
    };
    const terrainHash = () => evaluate('window.dustfall.exports().df_terrain_hash(window.dustfall.handle()).toString()');
    const tank = i => evaluate(`(() => { const v = window.dustfall.exports().df_tank(window.dustfall.handle(), ${i}) >>> 0; return { x: v & 0xFFFF, y: v >>> 16 }; })()`);
    const audioState = () => evaluate('window.dustfall.audio()');
    const weaponNameOf = id => evaluate(`window.dustfall.weaponInfo(${id}).name`);
    const measureFps = seconds => evaluate(`new Promise(res => {
      const iv = []; let n = 0, last = 0; const t0 = performance.now();
      function tick(t) { if (last) iv.push(t - last); last = t; n++; if (t - t0 >= ${seconds * 1000}) { iv.sort((a,b)=>a-b); const q = p => iv[Math.min(iv.length-1, Math.floor(p*iv.length))] || 0; res({ frames: n, ms: +(t - t0).toFixed(1), fps: +(n * 1000 / (t - t0)).toFixed(1), p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), max: +(iv[iv.length-1]||0).toFixed(2), over20: iv.filter(v => v > 20).length }); } else requestAnimationFrame(tick); }
      requestAnimationFrame(tick);
    })`);
    const fireSpaceAndWait = async (maxMs = 12000) => {
      await key('down', ' ', 'Space', 32);
      await key('up', ' ', 'Space', 32);
      const launched = await waitFor('window.dustfall.hud().phase === 1', 1500, 12);
      const ended = await waitFor('window.dustfall.hud().phase === 0 || window.dustfall.hud().phase === 3', maxMs, 25);
      return launched && ended;
    };
    const solidAt = (x, y) => evaluate(`!!window.dustfall.exports().df_debug_solid(window.dustfall.handle(), ${x}, ${y})`);
    const debugState = () => evaluate(`(() => { const d = window.dustfall.exports().df_debug(window.dustfall.handle()); return { x: Number((d >> 3n) & 1023n), y: Number((d >> 13n) & 1023n), crater: Number((d >> 23n) & 0xFFFFn) }; })()`);
    const setupTest = async (weapon, aim, power) => {
      await evaluate(`window.dustfall.exports().df_test_setup(window.dustfall.handle(), ${weapon}, 200, 800, ${aim}, ${power}, 0)`);
      await sleep(120);
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: `http://127.0.0.1:${webPort}/index.html` });
    await waitFor('document.readyState === "complete" && !!window.dustfall && window.dustfall.hud().angle >= 0', 10000);
    await sleep(120);

    // ---------------------------------------------------------- boot (match) --
    const h0 = await hud();
    const w0 = await weapons();
    const d0 = await dom();
    results.initial = { hud: h0, weapons: w0, dom: d0 };
    const startName = await weaponNameOf(w0.weapon);
    results.shotStart = await shot('phase3-start.png');
    check('boots into a match: volley 1 / 10, player 1 aiming, 45 deg, power 70, 4 moves', h0.phase === 0 && h0.turn === 0 && h0.volley === 0 && h0.angle === 45 && h0.power === 70 && h0.moves[0] === 4 && h0.moves[1] === 4 && h0.scores[0] === 0 && h0.scores[1] === 0 && w0.mode === 0, JSON.stringify({ h0, w0 }));
    check('HUD shows scores 0 : 0, VOLLEY 1 / 10, AIMING, 4 LEFT, player 1 active', d0.score0 === '0' && d0.score1 === '0' && d0.volley === 'VOLLEY 1 / 10' && d0.phase === 'AIMING' && d0.moves === '4 LEFT' && d0.p1Active && !d0.p2Active, JSON.stringify({ volley: d0.volley, phase: d0.phase, moves: d0.moves }));
    check('match starts with a dealt weapon card (10 left, name/desc from Blood, practice tools hidden)', w0.weapon < 20 && w0.remaining === 10 && w0.unused0 === 0x3FF && w0.unused1 === 0x3FF && d0.weaponName === startName && d0.weaponDesc.length > 10 && d0.weaponLeft === '10 LEFT' && d0.modeMatch && !d0.modePractice && !d0.practice && !d0.toolsVisible && d0.soundTestDisabled, JSON.stringify({ weapon: w0.weapon, card: d0.weaponName, meta: d0.weaponMeta, soundTestDisabled: d0.soundTestDisabled }));
    const windOk = (h0.wind > 0 && d0.windArrow === '→' && d0.windValue === '+' + h0.wind) || (h0.wind < 0 && d0.windArrow === '←' && d0.windValue === String(h0.wind)) || (h0.wind === 0 && d0.windArrow === '·' && d0.windValue === '0');
    check('HUD wind arrow and number match the core wind (-40..40)', windOk && Math.abs(h0.wind) <= 40, `wind ${h0.wind} shown as ${d0.windArrow} ${d0.windValue}`);
    check('turn banner announces PLAYER 1 and VOLLEY 1 / 10', d0.bannerShown && d0.banner.includes('PLAYER 1') && d0.banner.includes('VOLLEY 1 / 10'), d0.banner.replace(/\s+/g, ' '));

    // Real-match movement with real key presses and clicks: A/D and buttons drive 24 px.
    const mv0 = await tank(0);
    await tap('d', 'KeyD', 68);
    await sleep(320);
    const mvD = await tank(0), hMD = await hud();
    await tap('a', 'KeyA', 65);
    await sleep(320);
    const mvA = await tank(0), hMA = await hud();
    await clickSel('#move-right');
    await sleep(320);
    const mvBtnR = await tank(0), hMR = await hud();
    await clickSel('#move-left');
    await sleep(320);
    const mvBtnL = await tank(0), hML = await hud();
    check('real match: D/A keys and move buttons drive the tank 24 px each and use one move', mvD.x === mv0.x + 24 && mvA.x === mv0.x && mvBtnR.x === mv0.x + 24 && mvBtnL.x === mv0.x && hMD.moves[0] === 3 && hMA.moves[0] === 2 && hMR.moves[0] === 1 && hML.moves[0] === 0, `x ${mv0.x} -> ${mvD.x} -> ${mvA.x} -> ${mvBtnR.x} -> ${mvBtnL.x}, moves ${hMD.moves[0]},${hMA.moves[0]},${hMR.moves[0]},${hML.moves[0]}`);
    await tap('d', 'KeyD', 68);
    await sleep(120);
    const mvBlocked = await tank(0), hMB = await hud();
    const mrBlocked = await evaluate('window.dustfall.moveReason()');
    check('blocked move uses no move, leaves the tank put and shows why', mvBlocked.x === mv0.x && hMB.moves[0] === 0 && mrBlocked === 'BLOCKED', `x ${mvBlocked.x}, moves ${hMB.moves[0]}, reason "${mrBlocked}"`);

    // ------------------------------------------------------- visual settings --
    await clickSel('#settings-btn');
    await sleep(80);
    const dSet = await dom();
    const vSet0 = await evaluate('window.dustfall.vfx()');
    results.shotSettings = await shot('phase4-settings.png');
    check('settings panel opens with screen shake, flashes and reduced particles toggles', !dSet.settingsHidden && vSet0.settings.shake === true && vSet0.settings.flashes === true && vSet0.settings.reducedParticles === false && vSet0.flags === 0, JSON.stringify(vSet0.settings));
    // Toggle reduced particles + flashes off, verify flags passed to Blood; then restore.
    await clickSel('#set-particles');
    await clickSel('#set-flashes');
    await sleep(80);
    const vSet1 = await evaluate('window.dustfall.vfx()');
    check('reduced particles and flashes-off toggles set the core VFX flags', vSet1.settings.reducedParticles === true && vSet1.settings.flashes === false && (vSet1.flags & 1) === 1 && (vSet1.flags & 2) === 2, JSON.stringify({ flags: vSet1.flags, settings: vSet1.settings }));
    await clickSel('#set-particles');
    await clickSel('#set-flashes');
    await clickSel('#set-shake');
    await sleep(80);
    const vSet2 = await evaluate('window.dustfall.vfx()');
    await clickSel('#set-shake');
    await sleep(60);
    const vSet3 = await evaluate('window.dustfall.vfx()');
    check('screen shake toggle updates settings and restores', vSet2.settings.shake === false && vSet3.settings.shake === true && vSet3.flags === 0, JSON.stringify({ off: vSet2.settings.shake, on: vSet3.settings.shake }));
    // Mixer sliders + mute update the engine and persist to localStorage; then restore.
    const mix0 = await evaluate('window.dustfall.audio().mixer');
    await evaluate(`(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); }; set('vol-master', 40); set('vol-music', 25); set('vol-sfx', 60); return true; })()`);
    await clickSel('#mute-audio');
    await sleep(80);
    const mix1 = await evaluate(`({ m: window.dustfall.audio().mixer, saved: JSON.parse(localStorage.getItem('dustfall-audio-mixer') || '{}'), vals: [...document.querySelectorAll('#settings-panel .slider-row b')].map(e => e.textContent), muted: document.getElementById('mute-audio').checked })`);
    check('mixer sliders and mute update the audio engine, labels and localStorage', mix0.master === 0.8 && mix1.m.master === 0.4 && mix1.m.music === 0.25 && mix1.m.sfx === 0.6 && mix1.m.muted === true && mix1.saved.master === 0.4 && mix1.saved.music === 0.25 && mix1.saved.sfx === 0.6 && mix1.saved.muted === true && mix1.vals.join(',') === '40,25,60' && mix1.muted, JSON.stringify(mix1));
    await evaluate(`(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); }; set('vol-master', 80); set('vol-music', 45); set('vol-sfx', 85); return true; })()`);
    await clickSel('#mute-audio');
    await sleep(80);
    const mix2 = await evaluate('window.dustfall.audio().mixer');
    check('mixer restores default volumes and unmutes', mix2.master === 0.8 && mix2.music === 0.45 && mix2.sfx === 0.85 && mix2.muted === false, JSON.stringify(mix2));
    await tap('Escape', 'Escape', 27);
    await sleep(60);
    check('Escape closes the settings panel', (await dom()).settingsHidden);

    // ---------------------------------------------------------------- FPS ---
    const perf = await measureFps(measureSeconds);
    results.perf = perf;
    check('game holds at least 60 fps', fpsOk(perf), `avg ${perf.fps} fps, p95 interval ${perf.p95} ms, worst ${perf.max} ms, frames > 20 ms: ${perf.over20}/${perf.frames}`);

    // ------------------------------------------------------- practice range --
    await clickSel('#mode-practice');
    const inPractice = await waitFor('window.dustfall.weapons().mode === 1 && window.dustfall.hud().phase === 0', 3000, 20);
    await sleep(160);
    const wp0 = await weapons();
    const hp0 = await hud();
    const dp0 = await dom();
    check('Practice toggle switches to the range: calm wind, free play, tools shown', inPractice && wp0.mode === 1 && hp0.wind === 0 && dp0.practice && dp0.modePractice && !dp0.modeMatch && dp0.volley === 'PRACTICE RANGE' && dp0.weaponLeft === 'FREE PLAY' && dp0.moves === '∞' && dp0.toolsVisible && hp0.scores[0] === 0 && hp0.scores[1] === 0, JSON.stringify({ mode: wp0.mode, wind: hp0.wind, volley: dp0.volley, moves: dp0.moves, tools: dp0.toolsVisible }));
    // Cycle with the on-screen arrows and Q/E keys.
    const wn = wp0.weapon;
    await clickSel('#weapon-next');
    const wNextBtn = await weapons();
    const nameNextBtn = (await dom()).weaponName;
    await clickSel('#weapon-prev');
    const wPrevBtn = await weapons();
    await tap('e', 'KeyE', 69);
    const wKeyNext = await weapons();
    await tap('q', 'KeyQ', 81);
    const wKeyPrev = await weapons();
    check('weapon card cycles with ◀/▶ buttons and Q/E keys in practice', wNextBtn.weapon === (wn + 1) % 20 && nameNextBtn === await weaponNameOf(wNextBtn.weapon) && wPrevBtn.weapon === wn && wKeyNext.weapon === (wn + 1) % 20 && wKeyPrev.weapon === wn, `start ${wn}, next ${wNextBtn.weapon}, prev ${wPrevBtn.weapon}`);
    // Select Thumper deterministically (practice cycles all 20).
    for (let i = 0; i < 21 && (await weapons()).weapon !== 0; i++) await tap('e', 'KeyE', 69);
    await sleep(80);
    const wThumper = await weapons();
    const dThumper = await dom();
    check('practice can pick Thumper (any weapon) and shows its card', wThumper.weapon === 0 && wThumper.remaining === 20 && dThumper.weaponName === 'Thumper' && dThumper.weaponMeta.includes('100 pts') && dThumper.weaponDesc === 'Reliable single blast. A good all-round shell.', JSON.stringify({ weapon: wThumper.weapon, meta: dThumper.weaponMeta }));

    // Practice "Sound Test": plays every named sound in turn (launch/flight/impact for all 20 weapons + extras).
    const stNames = await evaluate('window.dustfall.audioNames()');
    const stBefore = await audioState();
    await clickSel('#sound-test');
    const stStarted = await waitFor('window.dustfall.soundTest().active === true', 1200, 20);
    await sleep(450);
    const stMid = await evaluate('window.dustfall.soundTest()');
    const stDom = await dom();
    results.shotSoundTest = await shot('phase5-sound-test.png');
    const stDone = await waitFor('window.dustfall.soundTest().active === false', 32000, 100);
    await sleep(1100);
    const stEnd = await evaluate('window.dustfall.soundTest()');
    const stAudio = await audioState();
    const stExpect = ['L:0', 'F:0', 'I:0', 'L:19', 'F:19', 'I:19', 'WARN:beam', 'WARN:meteor', 'WARN:vortex', 'WARN:echo', 'MOVE', 'HIT', 'LOW', 'DIRT', 'THUD', 'WIND', 'CLICK', 'TURN', 'MAP', 'WIN', 'DRAW', 'MUSIC_GAME', 'MUSIC_RESULT'];
    const stPlayed = stExpect.filter(k => (stAudio.played[k] || 0) > (stBefore.played[k] || 0));
    check('practice Sound Test button plays every one of the 77 sounds by name and stops cleanly', stStarted && stDone && stNames.length === 77 && stEnd.history.length === stNames.length && stEnd.history.every((n, i) => n === stNames[i]) && new Set(stNames).size === stNames.length && stMid.active && stMid.label.startsWith(`SOUND TEST ${stMid.index}/${stNames.length} — `) && stDom.soundTestLabel.startsWith('SOUND TEST') && stPlayed.length === stExpect.length && stAudio.sfxVoices === 0 && stAudio.voices === 2 && stAudio.liveNodes === 11 && (await evaluate('window.dustfall.hud().phase')) === 0, `played ${stEnd.history.length}/${stNames.length}, keys ${stPlayed.length}/${stExpect.length}, label "${stMid.label}", after ${stAudio.voices}v/${stAudio.liveNodes}n`);
    results.soundTest = { count: stNames.length, label: stMid.label, played: stPlayed.length, after: { voices: stAudio.voices, liveNodes: stAudio.liveNodes } };

    // --------------------------------------- press behavior: taps and holds --
    await setupTest(0, 45, 70);
    await sleep(100);
    const p0 = await hud();
    await tap('ArrowLeft', 'ArrowLeft', 37); await sleep(45); const pAL = await hud();
    await tap('ArrowRight', 'ArrowRight', 39); await sleep(45); const pAR = await hud();
    await clickSel('#aim-left'); const pBL = await hud();
    await clickSel('#aim-right'); const pBR = await hud();
    await tap('ArrowUp', 'ArrowUp', 38); await sleep(45); const pAU = await hud();
    await tap('ArrowDown', 'ArrowDown', 40); await sleep(45); const pAD = await hud();
    await clickSel('#power-up'); const pBU = await hud();
    await clickSel('#power-down'); const pBD = await hud();
    check('one tap of angle/power keys and on-screen buttons changes exactly 1, Left/Right toward screen left/right', p0.angle === 45 && pAL.angle === 46 && pAR.angle === 45 && pBL.angle === 46 && pBR.angle === 45 && p0.power === 70 && pAU.power === 71 && pAD.power === 70 && pBU.power === 71 && pBD.power === 70, `angle ${p0.angle}->${pAL.angle}->${pAR.angle}->${pBL.angle}->${pBR.angle}; power ${p0.power}->${pAU.power}->${pAD.power}->${pBU.power}->${pBD.power}`);

    // OS key repeat (autoRepeat) is ignored: one press is still exactly +1.
    await key('down', 'ArrowLeft', 'ArrowLeft', 37);
    await sleep(40);
    const pRep0 = await hud();
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37, autoRepeat: true });
    await sleep(60);
    const pRep1 = await hud();
    await key('up', 'ArrowLeft', 'ArrowLeft', 37);
    await sleep(60);
    const pRep2 = await hud();
    check('OS key repeat is ignored; one press changes the angle by exactly 1', pRep0.angle === 46 && pRep1.angle === 46 && pRep2.angle === 46, `angle ${pRep0.angle} -> ${pRep1.angle} -> ${pRep2.angle}`);

    // Hold key: ~300 ms wait then repeats until released.
    await setupTest(0, 45, 70);
    await sleep(100);
    await key('down', 'ArrowLeft', 'ArrowLeft', 37);
    await sleep(80); const hHold0 = await hud();
    await sleep(300); const hHold1 = await hud();
    await sleep(180); const hHold2 = await hud();
    await key('up', 'ArrowLeft', 'ArrowLeft', 37);
    await sleep(120); const hHold3 = await hud();
    await sleep(180); const hHold4 = await hud();
    check('holding an angle key waits ~300 ms, then repeats until released', hHold0.angle === 46 && hHold1.angle >= 47 && hHold2.angle > hHold1.angle && hHold3.angle === hHold4.angle, `angle ${hHold0.angle} (80ms) -> ${hHold1.angle} (380ms) -> ${hHold2.angle} (560ms) -> stop ${hHold3.angle}/${hHold4.angle}`);

    // Hold on-screen power button: same delay/repeat/release behavior.
    await setupTest(0, 45, 70);
    await sleep(100);
    const upRect = await rectOf('#power-up');
    await mouseDown(upRect.x, upRect.y);
    await sleep(80); const bHold0 = await hud();
    await sleep(300); const bHold1 = await hud();
    await sleep(160); const bHold2 = await hud();
    await mouseUp(upRect.x, upRect.y);
    await sleep(120); const bHold3 = await hud();
    await sleep(180); const bHold4 = await hud();
    check('holding an on-screen button waits ~300 ms, then repeats until released', bHold0.power === 71 && bHold1.power >= 72 && bHold2.power > bHold1.power && bHold3.power === bHold4.power, `power ${bHold0.power} (80ms) -> ${bHold1.power} (380ms) -> ${bHold2.power} (560ms) -> stop ${bHold3.power}/${bHold4.power}`);

    // Losing window focus releases held keys and buttons and stops repeating.
    await setupTest(0, 45, 70);
    await sleep(100);
    await key('down', 'ArrowUp', 'ArrowUp', 38);
    await sleep(400);
    const blur0 = await hud();
    await evaluate('window.dispatchEvent(new Event("blur"))');
    await sleep(90);
    const blur1 = await hud();
    await sleep(220);
    const blur2 = await hud();
    await key('up', 'ArrowUp', 'ArrowUp', 38);
    await setupTest(0, 45, 70);
    await sleep(100);
    const downRect = await rectOf('#power-down');
    await mouseDown(downRect.x, downRect.y);
    await sleep(400);
    const blurBtn0 = await hud();
    await evaluate('window.dispatchEvent(new Event("blur"))');
    await sleep(90);
    const blurBtn1 = await hud();
    await sleep(220);
    const blurBtn2 = await hud();
    await mouseUp(downRect.x, downRect.y);
    check('window blur releases held keys and buttons and stops repeating', blur0.power > 71 && blur2.power === blur1.power && blurBtn0.power < 69 && blurBtn2.power === blurBtn1.power, `key ${blur0.power}->${blur1.power}/${blur2.power}, button ${blurBtn0.power}->${blurBtn1.power}/${blurBtn2.power}`);
    await setupTest(0, 45, 70);
    await sleep(100);

    // Aim straight up, power 0: a Thumper shell falls back on the shooter (self-hit).
    const to90 = await holdKeyUntil('ArrowLeft', 'ArrowLeft', 37, 'window.dustfall.hud().angle >= 90', 3000);
    const toZero = await holdSelUntil('#power-down', 'window.dustfall.hud().power === 0', 3000);
    const hAim = await hud();
    const audioBefore = await audioState();
    await key('down', ' ', 'Space', 32); await key('up', ' ', 'Space', 32);
    const launched1 = await waitFor('window.dustfall.hud().phase === 1', 1500, 12);
    const blast1 = await waitFor('window.dustfall.hud().phase === 2', 3000, 15);
    const sawFloater = await waitFor('document.querySelectorAll("#floaters .float-score").length > 0', 1200, 15);
    const floaterText = await evaluate('(document.querySelector("#floaters .float-score") || {}).textContent || ""');
    const settled1 = await waitFor('window.dustfall.hud().phase === 0', 8000, 20);
    await sleep(120);
    const hShot1 = await hud();
    const audio1 = await audioState();
    check('practice: aim/power controls work and a self-hit blast shows a floating score', to90 && toZero && hAim.angle >= 90 && hAim.power === 0 && launched1 && blast1 && sawFloater && /\+100/.test(floaterText) && floaterText.includes('PLAYER 2'), `${hAim.angle} deg, power ${hAim.power}, floater "${floaterText.replace(/\s+/g, ' ')}"`);
    check('practice: unlimited shots keep player 1 aiming, turn and volley unchanged, score accumulates', settled1 && hShot1.phase === 0 && hShot1.turn === 0 && hShot1.volley === 0 && hShot1.scores[1] === 100 && hShot1.scores[0] === 0 && (await weapons()).weapon === 0, JSON.stringify({ turn: hShot1.turn, volley: hShot1.volley, scores: hShot1.scores }));
    const vfxAfterHit = await evaluate('window.dustfall.vfx()');
    check('explosion and tank hit trigger screen shake and brief slow motion (cosmetic)', vfxAfterHit.stats.shakeTriggers >= 1 && vfxAfterHit.stats.slowmoTriggers >= 1, JSON.stringify(vfxAfterHit.stats));
    check('audio unlocked and fired/exploded events played launch + weapon sound', audio1.state === 'running' && audio1.played.thump > (audioBefore.played.thump || 0) && audio1.played.boom > (audioBefore.played.boom || 0) && (audio1.weapons[0] || 0) > (audioBefore.weapons[0] || 0), JSON.stringify({ played: audio1.played, weapons: audio1.weapons }));
    const second = await fireSpaceAndWait();
    const hShot2 = await hud();
    check('practice: a second shot with the same weapon fires again and scores again', second && hShot2.phase === 0 && hShot2.turn === 0 && hShot2.scores[1] > hShot1.scores[1] && (await weapons()).weapon === 0, JSON.stringify({ scores: hShot2.scores }));

    // Target move (keys Z/X and buttons) and map reset (key R and button).
    const tg0 = await tank(1);
    await tap('x', 'KeyX', 88);
    const tgX = await tank(1);
    await tap('z', 'KeyZ', 90);
    const tgZ = await tank(1);
    await clickSel('#target-right');
    const tgR = await tank(1);
    await clickSel('#target-left');
    const tgL = await tank(1);
    check('practice target moves 24 px with X/Z keys and ◀/▶ buttons', tgX.x === tg0.x + 24 && tgZ.x === tg0.x && tgR.x === tg0.x + 24 && tgL.x === tg0.x, `x ${tg0.x} -> ${tgX.x} -> ${tgZ.x} -> ${tgR.x} -> ${tgL.x}`);
    const hashP0 = await terrainHash();
    await tap('r', 'KeyR', 82);
    await sleep(120);
    const wpR = await weapons();
    const hpR = await hud();
    const hashP1 = await terrainHash();
    const dPR = await dom();
    check('practice: R resets the map, clears scores, keeps the chosen weapon and calm wind', hashP1 !== hashP0 && wpR.mode === 1 && wpR.weapon === 0 && hpR.scores[0] === 0 && hpR.scores[1] === 0 && hpR.wind === 0 && hpR.phase === 0 && dPR.weaponName === 'Thumper', `hash ${hashP0} -> ${hashP1}, weapon ${wpR.weapon}`);
    await clickSel('#reset-map');
    await sleep(120);
    const hashP2 = await terrainHash();
    check('practice: Reset map button rolls another map', hashP2 !== hashP1, `hash ${hashP1} -> ${hashP2}`);
    results.shotPractice = await shot('phase3-practice.png');

    // Every Batch A weapon fires on the flat test range, settles back to Aiming, and plays its own sound.
    const batchA = [0, 1, 2, 3, 4, 5, 6, 7];
    let batchOk = true;
    const batchLog = [];
    let perfFx = null;
    for (const id of batchA) {
      await setupTest(id, 45, 60);
      const dW = await dom();
      const wW = await weapons();
      const nameOk = wW.weapon === id && dW.weaponName === await weaponNameOf(id) && !dW.weaponMeta.includes('preview');
      const before = await audioState();
      await key('down', ' ', 'Space', 32); await key('up', ' ', 'Space', 32);
      const launched = await waitFor('window.dustfall.hud().phase === 1', 1500, 12);
      let fxPromise = null;
      if (id === 4) {
        await sleep(420);
        results.shotHailstorm = await shot('phase3-hailstorm.png');
        // Measure after the screenshot so the capture stall is not counted.
        fxPromise = measureFps(1.5);
      } else if (id === 5) {
        await sleep(900);
        results.shotLantern = await shot('phase3-lantern.png');
      }
      const ended = await waitFor('window.dustfall.hud().phase === 0', 20000, 25);
      if (fxPromise) perfFx = await fxPromise;
      await sleep(60);
      const after = await audioState();
      const hW = await hud();
      const soundOk = (after.weapons[id] || 0) > (before.weapons[id] || 0);
      const stillPractice = hW.turn === 0 && hW.volley === 0 && (await weapons()).mode === 1 && (await weapons()).weapon === id;
      if (!nameOk || !launched || !ended || !soundOk || !stillPractice) batchOk = false;
      batchLog.push({ id, name: dW.weaponName, nameOk, launched, ended, soundOk, stillPractice, before: before.weapons[id] || 0, after: after.weapons[id] || 0, phase: hW.phase, turn: hW.turn, volley: hW.volley });
    }
    results.batchA = batchLog;
    results.perfFx = perfFx;
    check('all 8 Batch A weapons fire in practice, settle back to Aiming and play their own sound', batchOk, batchLog.map(b => `${b.name}:${b.nameOk && b.launched && b.ended && b.soundOk && b.stillPractice ? 'ok' : 'FAIL ' + JSON.stringify(b)}`).join(', '));
    if (perfFx) check('60 fps holds during Hailstorm multi-blast effects', fpsOk(perfFx), `avg ${perfFx.fps} fps, p95 ${perfFx.p95} ms, worst ${perfFx.max} ms, over20 ${perfFx.over20}/${perfFx.frames}`);

    // Off-screen shell arrow with Thumper at 90 deg / power 100 on the flat test range
    // (deterministic tank height so the arc always clears the top of the field).
    await evaluate('window.dustfall.exports().df_test_setup(window.dustfall.handle(), 0, 200, 800, 90, 100, 0)');
    await sleep(120);
    const hSteep = await hud();
    const dSteep = await dom();
    check('test range setup shows Thumper at 90 deg / power 100 in practice', dSteep.weaponName === 'Thumper' && hSteep.angle === 90 && hSteep.power === 100 && hSteep.wind === 0 && (await weapons()).mode === 1, `${dSteep.weaponName} ${hSteep.angle} deg / ${hSteep.power}`);
    await key('down', ' ', 'Space', 32); await key('up', ' ', 'Space', 32);
    const steepFlight = await waitFor('window.dustfall.hud().phase === 1', 1500, 12);
    const arrowExpr = `(() => { const d = document.getElementById('view').getContext('2d').getImageData(0, 2, 960, 22).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 90 && d[i+1] > 170 && d[i+2] > 205) n++; return n; })()`;
    const arrowSeen = await waitFor(`${arrowExpr} > 40`, 2500, 30);
    const hAbove = await hud();
    const arrowPixels = await evaluate(arrowExpr);
    results.shotAbove = await shot('phase3-above.png');
    check('a steep 90 deg / power 100 shot flies above the screen with an edge arrow', hSteep.angle === 90 && hSteep.power === 100 && steepFlight && arrowSeen && hAbove.phase === 1 && arrowPixels > 40, `angle ${hSteep.angle}, power ${hSteep.power}, phase ${hAbove.phase}, bright top-row pixels ${arrowPixels}`);
    const steepEnd = await waitFor('window.dustfall.hud().phase === 0', 8000, 25);
    check('the steep practice shot lands and returns to Aiming', steepEnd && (await hud()).phase === 0);

    // ------------------------------------ Batch B practice tools & weapons --
    // Bury tool: P1 is buried, cannot drive, and firing explodes at the barrel (hurts P1).
    await setupTest(0, 45, 60);
    await clickSel('#test-bury');
    await sleep(140);
    const tBury0 = await tank(0);
    const buryShape = (await solidAt(200, 410)) && !(await solidAt(200, 440));
    const dBury = await dom();
    const hBury = await hud();
    const buryScore = await shot('phase3-bury.png');
    results.shotBury = buryScore;
    check('BARREL BLOCKED warning appears when the aim would explode at the barrel', dBury.barrelWarning && dBury.barrelWarningText.includes('BARREL BLOCKED') && hBury.barrelBlocked === true, JSON.stringify({ shown: dBury.barrelWarning, hud: hBury.barrelBlocked }));
    await clickSel('#move-right');
    await sleep(350);
    const tBury1 = await tank(0);
    const sBeforeFire = (await hud()).scores;
    await key('down', ' ', 'Space', 32); await key('up', ' ', 'Space', 32);
    // A blocked shot goes InFlight -> Settling within one frame: wait for it to leave Aiming,
    // then for the blast and dirt settle to finish.
    const buryStarted = await waitFor('window.dustfall.hud().phase !== 0', 1500, 8);
    const buryEnded = await waitFor('window.dustfall.hud().phase === 0', 8000, 25);
    await sleep(80);
    const buryDbg = await debugState();
    const hBuryFire = await hud();
    check('practice Bury tool buries P1 without overwriting it; buried tank cannot drive', tBury0.x === 200 && tBury0.y === 450 && buryShape && tBury1.x === 200, JSON.stringify({ tank: tBury0, afterMove: tBury1.x, buryShape }));
    check('buried tank fires: the shot explodes at the barrel and hurts its owner', buryStarted && buryEnded && buryDbg.x > 190 && buryDbg.x < 235 && buryDbg.y < 450 && buryDbg.y > 380 && hBuryFire.scores[1] > sBeforeFire[1] && hBuryFire.scores[0] === sBeforeFire[0] && hBuryFire.turn === 0, JSON.stringify({ impact: [buryDbg.x, buryDbg.y], scores: hBuryFire.scores }));
    // Clear the dirt and the same move is legal again.
    await evaluate('window.dustfall.exports().df_test_fill(window.dustfall.handle(), 140, 380, 270, 455, false)');
    await sleep(140);
    const dCleared = await dom();
    await clickSel('#move-right');
    await sleep(350);
    const tBury2 = await tank(0);
    check('buried tank can drive once the dirt is cleared and the warning clears', tBury2.x === 224 && !dCleared.barrelWarning, `x ${tBury0.x} -> ${tBury1.x} -> ${tBury2.x}, warning ${dCleared.barrelWarning}`);

    // Pillar tool: raises a pillar between the tanks that blocks a flat shot.
    await setupTest(0, 0, 100);
    await clickSel('#test-pillar');
    await sleep(140);
    const pillarShape = (await solidAt(500, 440)) && (await solidAt(500, 360)) && !(await solidAt(484, 400));
    results.shotPillar = await shot('phase3-pillar.png');
    // Driving into the pillar is blocked with a "Too steep" reason and uses no move.
    await evaluate('window.dustfall.exports().df_test_tank(window.dustfall.handle(), 0, 470, 450, 0, 100)');
    await sleep(100);
    await clickSel('#move-right');
    await sleep(140);
    const tPillarBlocked = await tank(0);
    const mrSteep = await evaluate('window.dustfall.moveReason()');
    check('driving into a pillar is blocked with TOO STEEP and uses no move', tPillarBlocked.x === 470 && mrSteep === 'TOO STEEP', `x ${tPillarBlocked.x}, reason "${mrSteep}"`);
    // Place the shooter closer so a flat shot reaches the pillar before dropping below its base.
    await evaluate('window.dustfall.exports().df_test_tank(window.dustfall.handle(), 0, 300, 450, 0, 100)');
    await sleep(100);
    await key('down', ' ', 'Space', 32); await key('up', ' ', 'Space', 32);
    const pillarLaunched = await waitFor('window.dustfall.hud().phase === 1', 1500, 12);
    const pillarEnded = await waitFor('window.dustfall.hud().phase === 0', 8000, 25);
    const pillarDbg = await debugState();
    check('practice Pillar tool raises a test pillar between tanks and blocks a flat shot', pillarShape && pillarLaunched && pillarEnded && pillarDbg.x === 485 && pillarDbg.y === 441, JSON.stringify({ pillarShape, impact: [pillarDbg.x, pillarDbg.y] }));

    // Batch B weapons in the practice range: card shows them as live weapons, each fires and sounds.
    const batchB = [[8, 'Mole'], [9, 'Scoop'], [10, 'Mudslinger'], [11, 'Spire']];
    let batchBOk = true;
    const batchBLog = [];
    for (const [id, name] of batchB) {
      await setupTest(id, 45, 60);
      const dB = await dom();
      const cardOk = dB.weaponName === name && dB.weaponMeta.includes('pts') && !dB.weaponMeta.includes('preview');
      const before = await audioState();
      await key('down', ' ', 'Space', 32); await key('up', ' ', 'Space', 32);
      const launched = await waitFor('window.dustfall.hud().phase === 1', 1500, 12);
      if (id === 8) {
        const tunnelling = await waitFor('window.dustfall.hud().phase === 1 && (window.dustfall.exports().df_debug(window.dustfall.handle()) >> 23n & 0xFFFFn) > 100n', 4000, 15);
        results.shotMole = await shot('phase3-mole.png');
        if (!tunnelling) batchBOk = false;
      }
      const ended = await waitFor('window.dustfall.hud().phase === 0', 12000, 25);
      await sleep(80);
      if (id === 9) results.shotScoop = await shot('phase3-scoop.png');
      if (id === 10) results.shotMudslinger = await shot('phase3-mudslinger.png');
      const after = await audioState();
      const hB = await hud();
      const soundOk = (after.weapons[id] || 0) > (before.weapons[id] || 0);
      const stillPractice = hB.turn === 0 && hB.volley === 0 && (await weapons()).mode === 1;
      if (!cardOk || !launched || !ended || !soundOk || !stillPractice) batchBOk = false;
      batchBLog.push({ id, name, cardOk, launched, ended, soundOk, stillPractice, meta: dB.weaponMeta });
    }
    results.batchB = batchBLog;
    check('Batch B weapons (Mole, Scoop, Mudslinger, Spire) are live in practice: card, fire, settle, sound', batchBOk, batchBLog.map(b => `${b.name}:${b.cardOk && b.launched && b.ended && b.soundOk && b.stillPractice ? 'ok' : 'FAIL ' + JSON.stringify(b)}`).join(', '));

    // Batch C weapons in the practice range: live cards (no preview labels), delays/effects, sounds.
    const batchC = [[12, 'Cinder Flow'], [13, 'Sky Lance'], [14, 'Arc Coil'], [15, 'Seeker'], [16, 'Shove'], [17, 'Vortex'], [18, 'Echo'], [19, 'Meteor Call']];
    let batchCOk = true;
    const batchCLog = [];
    for (const [id, name] of batchC) {
      await setupTest(id, 45, 60);
      const dC = await dom();
      const cardOk = dC.weaponName === name && dC.weaponMeta.includes('pts') && !dC.weaponMeta.includes('preview');
      const before = await audioState();
      await key('down', ' ', 'Space', 32); await key('up', ' ', 'Space', 32);
      const launched = await waitFor('window.dustfall.hud().phase !== 0', 1500, 8);
      if (id === 13) {
        const warned = await waitFor('window.dustfall.hud().phase === 1 && ((window.dustfall.exports().df_debug(window.dustfall.handle()) >> 45n) & 31n) > 0n', 5000, 15);
        results.shotSkyLance = await shot('phase3-skylance.png');
        if (!warned) batchCOk = false;
      } else if (id === 19) {
        const marked = await waitFor('window.dustfall.hud().phase === 1 && ((window.dustfall.exports().df_debug(window.dustfall.handle()) >> 45n) & 31n) > 0n', 5000, 15);
        results.shotMeteor = await shot('phase3-meteor.png');
        if (!marked) batchCOk = false;
      }
      const ended = await waitFor('window.dustfall.hud().phase === 0', 15000, 25);
      await sleep(80);
      if (id === 12) results.shotCinder = await shot('phase3-cinder.png');
      if (id === 17) results.shotVortex = await shot('phase3-vortex.png');
      const after = await audioState();
      const hC = await hud();
      const soundOk = (after.weapons[id] || 0) > (before.weapons[id] || 0);
      const stillPractice = hC.turn === 0 && hC.volley === 0 && (await weapons()).mode === 1;
      if (!cardOk || !launched || !ended || !soundOk || !stillPractice) batchCOk = false;
      batchCLog.push({ id, name, cardOk, launched, ended, soundOk, stillPractice, meta: dC.weaponMeta });
    }
    results.batchC = batchCLog;
    check('Batch C weapons (Cinder Flow, Sky Lance, Arc Coil, Seeker, Shove, Vortex, Echo, Meteor Call) are live in practice: card, fire, settle, sound', batchCOk, batchCLog.map(b => `${b.name}:${b.cardOk && b.launched && b.ended && b.soundOk && b.stillPractice ? 'ok' : 'FAIL ' + JSON.stringify(b)}`).join(', '));
    // Blocked barrel with a delayed weapon (Echo): one plain blast, no second echo, warning shown.
    await setupTest(18, 45, 60);
    await clickSel('#test-bury');
    await sleep(140);
    const dEchoWarn = await dom();
    const echoBefore = await audioState();
    // Turn screen shake off to prove the setting is respected.
    await clickSel('#settings-btn'); await clickSel('#set-shake'); await tap('Escape', 'Escape', 27);
    await sleep(80);
    const vfxNoShake0 = await evaluate('window.dustfall.vfx()');
    await key('down', ' ', 'Space', 32); await key('up', ' ', 'Space', 32);
    const echoStarted = await waitFor('window.dustfall.hud().phase !== 0', 1500, 8);
    const echoEnded = await waitFor('window.dustfall.hud().phase === 0', 8000, 25);
    await sleep(120);
    const echoAfter = await audioState();
    const hEcho = await hud();
    const vfxNoShake1 = await evaluate('window.dustfall.vfx()');
    check('blocked barrel warning and single blast for Echo (no delayed second blast)', dEchoWarn.barrelWarning && echoStarted && echoEnded && (echoAfter.weapons[18] || 0) === (echoBefore.weapons[18] || 0) + 1 && hEcho.scores[1] > 0 && hEcho.scores[0] === 0, JSON.stringify({ warn: dEchoWarn.barrelWarning, echoBooms: (echoAfter.weapons[18] || 0) - (echoBefore.weapons[18] || 0), scores: hEcho.scores }));
    check('screen shake toggle off prevents shake triggers', vfxNoShake0.settings.shake === false && vfxNoShake1.stats.shakeTriggers === vfxNoShake0.stats.shakeTriggers, JSON.stringify({ before: vfxNoShake0.stats.shakeTriggers, after: vfxNoShake1.stats.shakeTriggers }));
    await clickSel('#settings-btn'); await clickSel('#set-shake'); await tap('Escape', 'Escape', 27);
    await sleep(60);

    // ------------------------------- VFX stress: several large effects at once --
    await setupTest(0, 45, 60);
    await evaluate(`(() => { const ex = window.dustfall.exports(), h = window.dustfall.handle();
      ex.df_test_impact(h, 19, 600, 450);
      ex.df_test_impact(h, 1, 480, 450);
      ex.df_test_impact(h, 13, 660, 450);
      ex.df_test_impact(h, 17, 560, 450);
      ex.df_test_impact(h, 12, 420, 450);
      ex.df_test_impact(h, 18, 720, 450);
      return true; })()`);
    await sleep(420);
    results.shotStress = await shot('phase4-stress.png');
    // Let the screenshot capture settle before measuring frame intervals.
    await sleep(180);
    const perfStress = await measureFps(1.8);
    results.perfStress = perfStress;
    check('60 fps holds with several large effects at once', fpsOk(perfStress), `avg ${perfStress.fps} fps, p95 ${perfStress.p95} ms, worst ${perfStress.max} ms, frames > 20 ms: ${perfStress.over20}/${perfStress.frames}`);
    await waitFor('window.dustfall.hud().phase === 0', 12000, 25);
    await sleep(120);

    // ------------------------------- practice "Demo all weapons" button --------
    const audioBeforeDemo = await audioState();
    await clickSel('#demo-all');
    const demoStarted = await waitFor('window.dustfall.hud().demoActive === true', 2000, 20);
    await sleep(140);
    const dDemo = await dom();
    check('practice Demo all weapons button starts the demo and disables normal controls', demoStarted && dDemo.demoActive && dDemo.demoBtnDisabled && dDemo.demoBtnText.includes('DEMO'), JSON.stringify({ active: dDemo.demoActive, text: dDemo.demoBtnText }));
    await waitFor('document.getElementById("weapon-name").textContent === "Meteor Call"', 90000, 100);
    await sleep(1250);
    results.shotDemo = await shot('phase4-demo.png');
    const demoDone = await waitFor('window.dustfall.hud().demoActive === false', 60000, 100);
    await sleep(180);
    const dDemoEnd = await dom();
    const hDemoEnd = await hud();
    const audioAfterDemo = await audioState();
    const demoWeapons = Object.keys(audioAfterDemo.weapons).map(Number).filter(id => audioAfterDemo.weapons[id] > (audioBeforeDemo.weapons[id] || 0));
    check('Demo all weapons plays every one of the 20 effects in turn and returns to Aiming', demoStarted && demoDone && demoWeapons.length === 20 && hDemoEnd.phase === 0 && hDemoEnd.turn === 0 && (await weapons()).mode === 1 && dDemoEnd.demoBtnText.includes('DEMO ALL'), `played ${demoWeapons.length}/20 weapons, card ${dDemoEnd.weaponName}`);

    // ------------------------------------------------- back to match (deal) --
    const hashBeforeMatch = await terrainHash();
    await clickSel('#mode-match');
    const inMatch = await waitFor('window.dustfall.weapons().mode === 0 && window.dustfall.hud().phase === 0', 3000, 20);
    await sleep(160);
    const wM = await weapons();
    const hM = await hud();
    const dM = await dom();
    const hashAfterMatch = await terrainHash();
    check('switching back to Match deals a fresh match on a new map', inMatch && wM.mode === 0 && wM.remaining === 10 && wM.unused0 === 0x3FF && wM.unused1 === 0x3FF && wM.weapon < 20 && hM.volley === 0 && hM.turn === 0 && hM.phase === 0 && hM.scores[0] === 0 && hM.scores[1] === 0 && hM.moves[0] === 4 && hM.moves[1] === 4 && Math.abs(hM.wind) <= 40 && hashAfterMatch !== hashBeforeMatch && dM.modeMatch && !dM.practice && !dM.toolsVisible && dM.weaponLeft === '10 LEFT', JSON.stringify({ weapon: wM.weapon, wind: hM.wind, card: dM.weaponName }));
    check('weapon card shows the dealt weapon name and description', dM.weaponName === await weaponNameOf(wM.weapon) && dM.weaponDesc.length > 10 && dM.weaponDesc === await evaluate(`window.dustfall.weaponInfo(${wM.weapon}).desc`), dM.weaponName);

    // Cycle player 1's dealt weapons with E: 10 distinct weapons, back to the first.
    const p1Cycle = [];
    for (let i = 0; i < 10; i++) {
      await tap('e', 'KeyE', 69);
      p1Cycle.push((await weapons()).weapon);
    }
    await sleep(60);
    const wAfterCycle = await weapons();
    check('player 1 is dealt 10 distinct weapons (E cycles through them)', new Set(p1Cycle).size === 10 && wAfterCycle.weapon === wM.weapon && p1Cycle.includes(wM.weapon), p1Cycle.join(','));

    // Player 1 aims straight up (90 deg, power 70) for a long arc; player 2 keeps 135 deg / 70.
    await holdKeyUntil('ArrowLeft', 'ArrowLeft', 37, 'window.dustfall.hud().angle >= 90', 3000);

    // ------------------------------------------- full 10-volley match (keys) --
    const firedIds = [];
    let matchOk = true;
    const matchLog = [];
    const prevSlot = [-1, -1];
    const prevWeapon = [-1, -1];
    const pop10 = n => { let c = 0; for (let i = 0; i < 10; i++) if ((n >> i) & 1) c++; return c; };
    for (let si = 0; si < 20; si++) {
      const expectedTurn = si % 2;
      const hBefore = await hud();
      const wBefore = await weapons();
      const dBefore = await dom();
      if (hBefore.turn !== expectedTurn || hBefore.phase !== 0) matchOk = false;
      const cardOk = dBefore.weaponName === await weaponNameOf(wBefore.weapon) && !dBefore.weaponMeta.includes('preview');
      // Auto-advance: the weapon shown for this turn differs from the player's previous shot.
      const advanced = prevSlot[expectedTurn] < 0 || (wBefore.slot !== prevSlot[expectedTurn] && wBefore.weapon !== prevWeapon[expectedTurn]);
      firedIds.push(wBefore.weapon);
      if (!cardOk || !advanced) matchOk = false;
      prevSlot[expectedTurn] = wBefore.slot;
      prevWeapon[expectedTurn] = wBefore.weapon;
      if (si === 1) {
        // Player 2's first turn: Left/Right keys and on-screen arrows swing toward screen left/right, exactly 1 per tap.
        const p2a0 = (await hud()).angle;
        await tap('ArrowLeft', 'ArrowLeft', 37); await sleep(45); const p2aL = (await hud()).angle;
        await tap('ArrowRight', 'ArrowRight', 39); await sleep(45); const p2aR = (await hud()).angle;
        await clickSel('#aim-left'); const p2bL = (await hud()).angle;
        await clickSel('#aim-right'); const p2bR = (await hud()).angle;
        check('player 2 arrow keys and on-screen arrows swing toward screen left/right by 1 per tap', p2a0 === 135 && p2aL === 136 && p2aR === 135 && p2bL === 136 && p2bR === 135, `angle ${p2a0}->${p2aL}->${p2aR}->${p2bL}->${p2bR}`);
      }
      // Fire with the button on the first shot, Space on the rest.
      if (si === 0) await clickSel('#fire'); else { await key('down', ' ', 'Space', 32); await key('up', ' ', 'Space', 32); }
      // A shot blocked at the barrel (buried tank) goes InFlight -> Settling within one
      // frame, so wait for the phase to leave Aiming rather than for InFlight specifically.
      const launched = await waitFor('window.dustfall.hud().phase !== 0', 1500, 8);
      if (!launched) matchOk = false;
      if (si === 0) {
        // Input is ignored while the weapon is in flight.
        const frozen = await hud();
        const frozenW = await weapons();
        await tap('ArrowLeft', 'ArrowLeft', 37);
        await tap('ArrowUp', 'ArrowUp', 38);
        await tap('a', 'KeyA', 65);
        await tap('e', 'KeyE', 69);
        await sleep(100);
        const during = await hud();
        const duringW = await weapons();
        check('gameplay inputs are ignored while a weapon is in flight', during.phase === 1 && during.angle === frozen.angle && during.power === frozen.power && during.moves[0] === frozen.moves[0] && duringW.weapon === frozenW.weapon && duringW.slot === frozenW.slot, `angle ${frozen.angle}, power ${frozen.power}, phase ${during.phase}`);
        const blast = await waitFor('window.dustfall.hud().phase === 2', 8000, 15);
        if (blast) { await sleep(90); results.shotBlast = await shot('phase3-blast.png'); }
      } else if (si === 1) {
        await sleep(380);
        results.shotFlight = await shot('phase3-flight.png');
      }
      const ended = await waitFor('window.dustfall.hud().phase === 0 || window.dustfall.hud().phase === 3', 15000, 25);
      await sleep(40);
      const hAfter = await hud();
      const wAfter = await weapons();
      const p1Fired = si % 2 === 0 ? si / 2 + 1 : (si + 1) / 2;
      const p2Fired = si % 2 === 0 ? si / 2 : (si + 1) / 2;
      const usedOk = 10 - pop10(wAfter.unused0) === p1Fired && 10 - pop10(wAfter.unused1) === p2Fired;
      // `remaining` belongs to the next active player.
      const activeFired = expectedTurn === 0 ? p2Fired : p1Fired;
      const remOk = wAfter.remaining === 10 - activeFired;
      const turnOk = si < 19
        ? (ended && hAfter.phase === 0 && hAfter.turn === 1 - expectedTurn && hAfter.volley === Math.floor((si + 1) / 2))
        : (ended && hAfter.phase === 3 && hAfter.volley === 10);
      if (!ended || !turnOk || !remOk || !usedOk) matchOk = false;
      matchLog.push({ shot: si, weapon: wBefore.weapon, slot: wBefore.slot, rem: wBefore.remaining, afterRem: wAfter.remaining, afterWeapon: wAfter.weapon, phase: hAfter.phase, turn: hAfter.turn, volley: hAfter.volley, advanced, usedOk, remOk, turnOk });
    }
    results.matchLog = matchLog;
    const hEnd = await hud();
    results.matchEnd = hEnd;
    const sortedIds = [...firedIds].sort((a, b) => a - b);
    const allDealt = firedIds.length === 20 && sortedIds.every((v, i) => v === i);
    check('all 20 scripted shots fired through the full 10 volleys, each dealt weapon used once', matchOk && allDealt && hEnd.phase === 3 && hEnd.volley === 10, JSON.stringify({ phase: hEnd.phase, volley: hEnd.volley, scores: hEnd.scores, winner: hEnd.winner, ids: sortedIds.join(',') }));
    check('weapon selection auto-advances after each shot (next unused weapon shown)', matchLog.every(m => m.advanced && m.usedOk && m.remOk), matchLog.slice(0, 6).map(m => `${m.weapon}@${m.slot}:${m.rem}->${m.afterRem}`).join(' '));
    check('a winner or draw was decided from the scores', [1, 2, 3].includes(hEnd.winner) && (hEnd.winner === 3 ? hEnd.scores[0] === hEnd.scores[1] : (hEnd.winner === 1 ? hEnd.scores[0] > hEnd.scores[1] : hEnd.scores[1] > hEnd.scores[0])), `winner ${hEnd.winner}, scores ${hEnd.scores[0]} : ${hEnd.scores[1]}`);

    // ---------------------------------------------------------- results -----
    await sleep(350);
    const dEnd = await dom();
    results.shotResults = await shot('phase3-results.png');
    check('results screen shows the winner and both final scores', !dEnd.resultsHidden && dEnd.resultsTitle === WINNER_TEXT[hEnd.winner] && dEnd.res0 === String(hEnd.scores[0]) && dEnd.res1 === String(hEnd.scores[1]), `${dEnd.resultsTitle} ${dEnd.res0} : ${dEnd.res1}`);
    check('deck buttons are disabled on the results screen', dEnd.fireDisabled && dEnd.weaponNextDisabled);
    await tap('ArrowLeft', 'ArrowLeft', 37);
    await tap('a', 'KeyA', 65);
    await sleep(100);
    const hStill = await hud();
    check('gameplay inputs are ignored on the results screen', hStill.phase === 3 && hStill.angle === hEnd.angle && hStill.power === hEnd.power && hStill.scores[0] === hEnd.scores[0] && hStill.scores[1] === hEnd.scores[1]);
    const audioEnd = await audioState();
    results.audio = audioEnd;
    const weaponSounds = Object.keys(audioEnd.weapons).map(Number).filter(id => audioEnd.weapons[id] > 0);
    const batchASounded = [0, 1, 2, 3, 4, 5, 6, 7].every(id => audioEnd.weapons[id] > 0);
    // A shell that leaves the field ends without a blast, so up to a couple of the 20 dealt
    // weapons may not explode in a random match; every explosion must play its weapon sound.
    check('match end played the fanfare; launch sounds, blasts and per-weapon sounds played', audioEnd.played.fanfare >= 1 && audioEnd.played.thump >= 20 && audioEnd.played.boom >= 16 && batchASounded && weaponSounds.length >= 16 && weaponSounds.every(id => id >= 0 && id < 20), `booms ${audioEnd.played.boom}, weapon sounds ${weaponSounds.length}/20, batch A all sounded ${batchASounded}`);
    check('results switch the music loop and big blasts ducked the music during the match', audioEnd.musicMode === 'results' && audioEnd.ducks >= 1 && audioEnd.musicNodes === 3, `mode ${audioEnd.musicMode}, ducks ${audioEnd.ducks}`);

    // ---------------------------------------------------------- rematch -----
    const hashBefore = await terrainHash();
    await clickSel('#rematch');
    const rematched = await waitFor('window.dustfall.hud().phase === 0', 3000, 20);
    await sleep(300);
    const hR = await hud();
    const wR = await weapons();
    const dR = await dom();
    const hashAfter = await terrainHash();
    results.shotRematch = await shot('phase3-rematch.png');
    check('Rematch button starts a fresh match on a new map with a fresh deal', rematched && hR.phase === 0 && hR.turn === 0 && hR.volley === 0 && hR.scores[0] === 0 && hR.scores[1] === 0 && hR.moves[0] === 4 && hR.moves[1] === 4 && hR.angle === 45 && hR.power === 70 && hR.winner === 0 && wR.mode === 0 && wR.remaining === 10 && wR.unused0 === 0x3FF && wR.unused1 === 0x3FF && hashAfter !== hashBefore, `hash ${hashBefore} -> ${hashAfter}`);
    check('HUD resets after Rematch and hides the results screen', dR.resultsHidden && dR.volley === 'VOLLEY 1 / 10' && dR.score0 === '0' && dR.score1 === '0' && dR.moves === '4 LEFT' && dR.p1Active && dR.weaponLeft === '10 LEFT', JSON.stringify({ resultsHidden: dR.resultsHidden, volley: dR.volley, moves: dR.moves, card: dR.weaponName }));
    const audioR = await audioState();
    check('Rematch stops old audio cleanly: no leftover one-shot voices and back to the gameplay baseline', audioR.state === 'running' && audioR.musicMode === 'game' && audioR.sfxVoices === 0 && audioR.voices === 2 && audioR.liveNodes === 11, `${audioR.voices}v/${audioR.liveNodes}n (${audioR.sfxVoices} sfx), music ${audioR.musicMode}`);

    // ------------------------------------------------------ FPS after rematch --
    // Let any capture/GC work from the long match settle before measuring.
    await sleep(900);
    const perf2 = await measureFps(measureSeconds);
    results.perfAfterRematch = perf2;
    check('still holds at least 60 fps after a full match', fpsOk(perf2), `avg ${perf2.fps} fps, p95 ${perf2.p95} ms, worst ${perf2.max} ms, frames > 20 ms: ${perf2.over20}/${perf2.frames}`);

    // ------------------------------------------- full-window layout & fullscreen --
    const layoutOk = (L, vw, vh) => L.vw === vw && L.vh === vh && L.scrollW <= vw && L.scrollH <= vh && L.bodyScrollW <= vw && L.bodyScrollH <= vh
      && Math.abs(L.stage.ratio - 1.6) < 0.02 && L.stage.x >= -0.5 && L.stage.y >= -0.5 && L.stage.x + L.stage.w <= vw + 0.5 && L.stage.y + L.stage.h <= vh + 0.5
      && L.stage.w >= vw * 0.5 && L.stage.h >= vh * 0.55 && !L.overlaps && L.deck.y + L.deck.h <= vh + 0.5
      && Math.abs(L.canvas.w - L.stage.w) <= 1 && Math.abs(L.canvas.h - L.stage.h) <= 1
      && /pixelated|crisp-edges/.test(L.sharp);
    for (const [vw, vh, shotName] of [[1366, 768, 'phase5-layout-1366x768.png'], [1920, 1080, 'phase5-layout-1920x1080.png']]) {
      await send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: 1, mobile: false });
      await sleep(320);
      const L = await evaluate('window.dustfall.layout()');
      const fp = await evaluate(`(() => { const c = window.dustfall.layout().canvas; return { mid: window.dustfall.fieldPoint(c.x + c.w / 2, c.y + c.h / 2), q: window.dustfall.fieldPoint(c.x + c.w * 0.25, c.y + c.h * 0.75) }; })()`);
      results['layout' + vw] = L;
      if (vw === 1366) results.shotLayout1366 = await shot(shotName);
      else results.shotLayout1920 = await shot(shotName);
      check(`layout fills ${vw}x${vh} at 16:10 with no scroll/overlap, sharp pixels and correct pointer mapping`, layoutOk(L, vw, vh) && Math.abs(fp.mid.x - 480) <= 1 && Math.abs(fp.mid.y - 300) <= 1 && Math.abs(fp.q.x - 240) <= 1 && Math.abs(fp.q.y - 450) <= 1,
        `stage ${L.stage.w.toFixed(0)}x${L.stage.h.toFixed(0)} ratio ${L.stage.ratio.toFixed(3)}, scroll ${L.scrollW}x${L.scrollH}, overlaps ${L.overlaps}, sharp ${L.sharp}, pointer ${JSON.stringify(fp)}`);
    }
    await send('Emulation.clearDeviceMetricsOverride');
    await sleep(220);
    // Fullscreen button and F key toggle; Esc exits.
    await tap('f', 'KeyF', 70);
    const fsKeyOn = await waitFor('window.dustfall.fullscreen().active === true', 1500, 25);
    await sleep(160);
    const fsOn = await evaluate('({ fs: window.dustfall.fullscreen(), layout: window.dustfall.layout() })');
    await tap('Escape', 'Escape', 27);
    const fsKeyOff = await waitFor('window.dustfall.fullscreen().active === false', 1500, 25);
    await sleep(160);
    const fsOff = await evaluate('window.dustfall.fullscreen()');
    await clickSel('#fullscreen-btn');
    const fsBtnOn = await waitFor('window.dustfall.fullscreen().active === true', 1500, 25);
    await sleep(120);
    const fsBtnState = await evaluate('window.dustfall.fullscreen()');
    await tap('Escape', 'Escape', 27);
    const fsBtnOff = await waitFor('window.dustfall.fullscreen().active === false', 1500, 25);
    check('F key and Fullscreen button toggle fullscreen; Esc exits; label and layout update', fsKeyOn && fsOn.fs.label.includes('EXIT FULLSCREEN') && fsOn.fs.active && fsKeyOff && !fsOff.active && fsOff.label.includes('FULLSCREEN') && fsBtnOn && fsBtnState.label.includes('EXIT FULLSCREEN') && fsBtnOff, JSON.stringify({ fsOn: fsOn.fs, fsOff, fsBtnState }));
    results.fullscreen = { fsOn, fsOff, fsBtnState };

    // ------------------------------------- reduced-motion preference defaults --
    await evaluate('localStorage.removeItem("dustfall-vfx-settings")');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await send('Page.reload');
    await waitFor('document.readyState === "complete" && !!window.dustfall && window.dustfall.hud().angle >= 0', 10000);
    await sleep(220);
    const vRed = await evaluate('window.dustfall.vfx()');
    const redUI = await evaluate(`({ shake: document.getElementById('set-shake').checked, shakeDisabled: document.getElementById('set-shake').disabled, flashes: document.getElementById('set-flashes').checked, particles: document.getElementById('set-particles').checked })`);
    check('reduced-motion preference defaults to no shake/flashes, reduced particles and disables shake', vRed.reducedMotion === true && vRed.settings.shake === false && vRed.settings.flashes === false && vRed.settings.reducedParticles === true && redUI.shake === false && redUI.shakeDisabled === true && redUI.flashes === false && redUI.particles === true && (vRed.flags & 3) === 3, JSON.stringify({ settings: vRed.settings, redUI, flags: vRed.flags }));
    await send('Emulation.setEmulatedMedia', { features: [] });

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

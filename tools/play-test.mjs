// Browser end-to-end test for the real game page (web/index.html + web/dustfall.wasm).
// Drives headless Chrome over the DevTools protocol: deck buttons with mouse presses,
// keyboard input, a full 10-volley match to the results screen, Rematch, the off-screen
// shell arrow, FPS measurement and screenshots. Saves docs/screenshots/play-test.json.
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
    const clickSel = async sel => { const r = await rectOf(sel); await mouseDown(r.x, r.y); await sleep(30); await mouseUp(r.x, r.y); };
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
    const measureFps = seconds => evaluate(`new Promise(res => {
      const iv = []; let n = 0, last = 0; const t0 = performance.now();
      function tick(t) { if (last) iv.push(t - last); last = t; n++; if (t - t0 >= ${seconds * 1000}) { iv.sort((a,b)=>a-b); const q = p => iv[Math.min(iv.length-1, Math.floor(p*iv.length))] || 0; res({ frames: n, ms: +(t - t0).toFixed(1), fps: +(n * 1000 / (t - t0)).toFixed(1), p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), max: +(iv[iv.length-1]||0).toFixed(2), over20: iv.filter(v => v > 20).length }); } else requestAnimationFrame(tick); }
      requestAnimationFrame(tick);
    })`);
    // Fire with Space and wait until the turn has ended (next Aiming) or the match is over.
    const fireKeyAndWait = async () => {
      await key('down', ' ', 'Space', 32);
      await key('up', ' ', 'Space', 32);
      const launched = await waitFor('window.dustfall.hud().phase === 1', 1500, 12);
      const ended = await waitFor('window.dustfall.hud().phase === 0 || window.dustfall.hud().phase === 3', 8000, 25);
      return launched && ended;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: `http://127.0.0.1:${webPort}/index.html` });
    await waitFor('document.readyState === "complete" && !!window.dustfall && window.dustfall.hud().angle >= 0', 10000);
    await sleep(120);
    // Read the HUD before the screenshot (capturing a screenshot can take a few hundred ms,
    // and the boot turn banner fades after 1.4 s).
    const h0 = await hud();
    const d0 = await dom();
    results.initial = { hud: h0, dom: d0 };
    const shotStart = await shot('phase2-start.png');
    results.shotStart = shotStart;
    check('boots into volley 1 / 10, player 1 aiming, 45 deg, power 70, 4 moves', h0.phase === 0 && h0.turn === 0 && h0.volley === 0 && h0.angle === 45 && h0.power === 70 && h0.moves[0] === 4 && h0.moves[1] === 4 && h0.scores[0] === 0 && h0.scores[1] === 0, JSON.stringify(h0));
    check('HUD shows scores 0 : 0, VOLLEY 1 / 10, AIMING, 4 LEFT, player 1 active', d0.score0 === '0' && d0.score1 === '0' && d0.volley === 'VOLLEY 1 / 10' && d0.phase === 'AIMING' && d0.moves === '4 LEFT' && d0.p1Active && !d0.p2Active, JSON.stringify(d0));
    const windOk = (h0.wind > 0 && d0.windArrow === '→' && d0.windValue === '+' + h0.wind) || (h0.wind < 0 && d0.windArrow === '←' && d0.windValue === String(h0.wind)) || (h0.wind === 0 && d0.windArrow === '·' && d0.windValue === '0');
    check('HUD wind arrow and number match the core wind', windOk, `wind ${h0.wind} shown as ${d0.windArrow} ${d0.windValue}`);
    check('turn banner announces PLAYER 1 and VOLLEY 1 / 10', d0.bannerShown && d0.banner.includes('PLAYER 1') && d0.banner.includes('VOLLEY 1 / 10'), d0.banner.replace(/\s+/g, ' '));

    // ---------------------------------------------------------------- FPS ---
    const perf = await measureFps(measureSeconds);
    results.perf = perf;
    check('game holds at least 60 fps', perf.fps >= 59.5 && perf.p95 <= 17.5, `avg ${perf.fps} fps, p95 interval ${perf.p95} ms, max ${perf.max} ms, frames > 20 ms: ${perf.over20}/${perf.frames}`);

    // ------------------------------------------------- deck buttons (mouse) --
    const angleBefore = (await hud()).angle;
    const aimHeld = await holdSelUntil('#aim-right', 'window.dustfall.hud().angle >= 70', 2000);
    await sleep(120);
    const afterAim = await hud();
    check('mouse-hold on the aim ▶ button turns the active tank (about 60 deg/s)', aimHeld && afterAim.angle > angleBefore + 15 && afterAim.angle <= angleBefore + 40, `${angleBefore} -> ${afterAim.angle}`);
    check('angle readout mirrors the core', (await dom()).angle === String(afterAim.angle));
    const aimBack = await holdSelUntil('#aim-left', `window.dustfall.hud().angle <= ${afterAim.angle - 5}`, 1500);
    await sleep(80);
    check('mouse-hold on the aim ◀ button turns back', aimBack && (await hud()).angle < afterAim.angle);
    // Move right once via the deck button.
    const t0 = await tank(0);
    await clickSel('#move-right');
    await sleep(320);
    const t1 = await tank(0);
    const afterMove = await hud();
    const dMove = await dom();
    check('Move ▶ button slides player 1 24 px and uses one move', t1.x === t0.x + 24 && afterMove.moves[0] === 3 && afterMove.moves[1] === 4 && dMove.moves === '3 LEFT', `x ${t0.x} -> ${t1.x}, moves ${afterMove.moves}`);
    // Power down to 0 with the − button (this is player 1's shot power for the scripted match).
    const powerZero = await holdSelUntil('#power-down', 'window.dustfall.hud().power === 0', 3000);
    const dPower = await dom();
    check('mouse-hold on the power − button lowers power to 0', powerZero && dPower.power === '0', `power ${dPower.power}`);

    // ------------------------------------------- volley 1: fire with button --
    await clickSel('#fire');
    const flight1 = await waitFor('window.dustfall.hud().phase === 1', 1500, 12);
    // Input is ignored while the shell is in flight.
    const frozen = await hud();
    await tap('ArrowLeft', 'ArrowLeft', 37);
    await tap('ArrowUp', 'ArrowUp', 38);
    await tap('a', 'KeyA', 65);
    await sleep(120);
    const duringFlight = await hud();
    const tDuring = await tank(0);
    check('Space/arrow/move inputs are ignored while the shell is in flight', flight1 && duringFlight.angle === frozen.angle && duringFlight.power === frozen.power && duringFlight.moves[0] === frozen.moves[0] && tDuring.x === t1.x, `angle ${frozen.angle}, power ${frozen.power}`);
    const blast1 = await waitFor('window.dustfall.hud().phase === 2', 3000, 15);
    await sleep(90);
    const shotBlast = await shot('phase2-blast.png');
    results.shotBlast = shotBlast;
    const sawFloater = await waitFor('document.querySelectorAll("#floaters .float-score").length > 0', 1200, 15);
    const floaterText = await evaluate('(document.querySelector("#floaters .float-score") || {}).textContent || ""');
    check('self-hit blast shows a floating score number', sawFloater && /\+[0-9]+/.test(floaterText), floaterText.replace(/\s+/g, ' '));
    const turn1 = await waitFor('window.dustfall.hud().phase === 0 && window.dustfall.hud().turn === 1', 5000, 20);
    await sleep(120);
    const hAfter1 = await hud();
    const dAfter1 = await dom();
    check('player 1 shot ends, turn passes to player 2 with a banner and updated score', turn1 && hAfter1.turn === 1 && hAfter1.volley === 0 && hAfter1.scores[1] > 0 && hAfter1.scores[0] === 0 && dAfter1.p2Active && !dAfter1.p1Active && dAfter1.bannerShown && dAfter1.banner.includes('PLAYER 2'), JSON.stringify({ turn: hAfter1.turn, volley: hAfter1.volley, scores: hAfter1.scores, banner: dAfter1.banner.replace(/\s+/g, ' '), p2Active: dAfter1.p2Active }));
    const audio1 = await evaluate('window.dustfall.audio()');
    check('audio unlocked and core events played thump, boom and score chime', audio1.state === 'running' && audio1.played.thump >= 1 && audio1.played.boom >= 1 && audio1.played.chime >= 1, JSON.stringify(audio1));

    // ---------------------------------------- volley 1: player 2 (keyboard) --
    const powerFull = await holdSelUntil('#power-up', 'window.dustfall.hud().power === 100', 2500);
    check('mouse-hold on the power + button raises player 2 power to 100', powerFull && (await hud()).power === 100);
    await key('down', ' ', 'Space', 32); await key('up', ' ', 'Space', 32);
    const flight2 = await waitFor('window.dustfall.hud().phase === 1', 1500, 12);
    await sleep(420);
    const shotFlight = await shot('phase2-flight.png');
    results.shotFlight = shotFlight;
    const volley2 = await waitFor('window.dustfall.hud().phase === 0 && window.dustfall.hud().turn === 0', 8000, 25);
    await sleep(100);
    const hAfter2 = await hud();
    const dAfter2 = await dom();
    check('player 2 shot ends volley 1; volley 2 starts with player 1', flight2 && volley2 && hAfter2.volley === 1 && dAfter2.volley === 'VOLLEY 2 / 10' && hAfter2.turn === 0, `volley ${hAfter2.volley}, wind ${hAfter2.wind}, scores ${hAfter2.scores}`);

    // ------------------------------------------- volleys 2..10 (keyboard) ----
    let allVolleys = true;
    let lastFloaters = 0;
    for (let volley = 2; volley <= 10; volley++) {
      // Player 1 (power stays 0, self-hit).
      const ok1 = await fireKeyAndWait();
      const h1 = await hud();
      if (!ok1 || h1.turn !== 1) allVolleys = false;
      // Player 2 (power stays 100).
      const ok2 = await fireKeyAndWait();
      const h2 = await hud();
      if (volley < 10) {
        if (!ok2 || h2.turn !== 0 || h2.volley !== volley || h2.phase !== 0) allVolleys = false;
      } else if (!ok2 || h2.phase !== 3 || h2.volley !== 10) {
        allVolleys = false;
      }
    }
    const hEnd = await hud();
    results.matchEnd = hEnd;
    check('all 20 scripted shots fired through the full 10 volleys', allVolleys && hEnd.phase === 3 && hEnd.volley === 10, JSON.stringify({ phase: hEnd.phase, volley: hEnd.volley, scores: hEnd.scores, winner: hEnd.winner }));
    check('a winner or draw was decided from the scores', [1, 2, 3].includes(hEnd.winner) && (hEnd.winner === 3 ? hEnd.scores[0] === hEnd.scores[1] : (hEnd.winner === 1 ? hEnd.scores[0] > hEnd.scores[1] : hEnd.scores[1] > hEnd.scores[0])), `winner ${hEnd.winner}, scores ${hEnd.scores[0]} : ${hEnd.scores[1]}`);

    // ---------------------------------------------------------- results -----
    await sleep(350);
    const dEnd = await dom();
    const shotResults = await shot('phase2-results.png');
    results.shotResults = shotResults;
    check('results screen shows the winner and both final scores', !dEnd.resultsHidden && dEnd.resultsTitle === WINNER_TEXT[hEnd.winner] && dEnd.res0 === String(hEnd.scores[0]) && dEnd.res1 === String(hEnd.scores[1]), `${dEnd.resultsTitle} ${dEnd.res0} : ${dEnd.res1}`);
    check('deck buttons are disabled on the results screen', dEnd.fireDisabled);
    await tap('ArrowLeft', 'ArrowLeft', 37);
    await tap('a', 'KeyA', 65);
    await sleep(100);
    const hStill = await hud();
    check('gameplay inputs are ignored on the results screen', hStill.phase === 3 && hStill.angle === hEnd.angle && hStill.power === hEnd.power && hStill.scores[0] === hEnd.scores[0] && hStill.scores[1] === hEnd.scores[1]);
    const audioEnd = await evaluate('window.dustfall.audio()');
    results.audio = audioEnd;
    check('match end played the fanfare; every shot played thump and explosions played boom', audioEnd.played.fanfare >= 1 && audioEnd.played.thump >= 20 && audioEnd.played.boom >= 5 && audioEnd.played.chime >= 5, JSON.stringify(audioEnd.played));

    // ---------------------------------------------------------- rematch -----
    const hashBefore = await terrainHash();
    await clickSel('#rematch');
    const rematched = await waitFor('window.dustfall.hud().phase === 0', 3000, 20);
    await sleep(300);
    const hR = await hud();
    const dR = await dom();
    const hashAfter = await terrainHash();
    const shotRematch = await shot('phase2-rematch.png');
    results.shotRematch = shotRematch;
    check('Rematch button starts a fresh match on a new map', rematched && hR.phase === 0 && hR.turn === 0 && hR.volley === 0 && hR.scores[0] === 0 && hR.scores[1] === 0 && hR.moves[0] === 4 && hR.moves[1] === 4 && hR.angle === 45 && hR.power === 70 && hR.winner === 0 && hashAfter !== hashBefore, `hash ${hashBefore} -> ${hashAfter}`);
    check('HUD resets after Rematch and hides the results screen', dR.resultsHidden && dR.volley === 'VOLLEY 1 / 10' && dR.score0 === '0' && dR.score1 === '0' && dR.moves === '4 LEFT' && dR.p1Active, JSON.stringify({ resultsHidden: dR.resultsHidden, volley: dR.volley, scores: [dR.score0, dR.score1] }));

    // ------------------------------------- off-screen shell arrow (steep shot) --
    const to90 = await holdKeyUntil('ArrowRight', 'ArrowRight', 39, 'window.dustfall.hud().angle >= 90', 3000);
    const to100 = await holdKeyUntil('ArrowUp', 'ArrowUp', 38, 'window.dustfall.hud().power >= 100', 2500);
    const hSteep = await hud();
    await key('down', ' ', 'Space', 32); await key('up', ' ', 'Space', 32);
    const steepFlight = await waitFor('window.dustfall.hud().phase === 1', 1500, 12);
    await sleep(1050);
    const hAbove = await hud();
    const arrowPixels = await evaluate(`(() => { const d = document.getElementById('view').getContext('2d').getImageData(0, 2, 960, 22).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 90 && d[i+1] > 170 && d[i+2] > 205) n++; return n; })()`);
    const shotAbove = await shot('phase2-above.png');
    results.shotAbove = shotAbove;
    check('a steep 90 deg / power 100 shot flies above the screen with an edge arrow', to90 && to100 && hSteep.angle >= 90 && hSteep.power === 100 && steepFlight && hAbove.phase === 1 && arrowPixels > 40, `angle ${hSteep.angle}, power ${hSteep.power}, bright top-row pixels ${arrowPixels}`);
    const steepEnd = await waitFor('window.dustfall.hud().phase === 0 && window.dustfall.hud().turn === 1', 8000, 25);
    const hSteepEnd = await hud();
    check('the steep shot lands, scores and passes the turn', steepEnd && hSteepEnd.turn === 1 && hSteepEnd.scores[1] > 0, JSON.stringify({ turn: hSteepEnd.turn, scores: hSteepEnd.scores }));

    // ------------------------------------------------------ FPS after rematch --
    const perf2 = await measureFps(measureSeconds);
    results.perfAfterRematch = perf2;
    check('still holds at least 60 fps after a full match', perf2.fps >= 59.5 && perf2.p95 <= 17.5, `avg ${perf2.fps} fps, p95 ${perf2.p95} ms, frames > 20 ms: ${perf2.over20}/${perf2.frames}`);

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

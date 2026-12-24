// Thin browser host for the Dustfall Duel Blood/Wasm core.
// It owns no game rules: it maps keys and deck buttons to df_input, converts
// elapsed time into whole 120 Hz steps, blits the Blood-rendered RGBA frame,
// plays sounds for core events, and mirrors the HUD state Blood reports.

import { createAudio } from './audio.js';

const W = 960, H = 600, BYTES = W * H * 4;
const STEP_NS = 1e9 / 120;
const MAX_STEPS_PER_FRAME = 8;
const PHASE_NAMES = ['AIMING', 'IN FLIGHT', 'SETTLING', 'RESULTS'];
const WINNER_TEXT = { 1: 'PLAYER 1 WINS', 2: 'PLAYER 2 WINS', 3: 'DRAW' };
const WINNER_CLASS = { 1: 'p1', 2: 'p2', 3: 'draw' };

const $ = id => document.getElementById(id);
const canvas = $('view');
const ctx = canvas.getContext('2d', { alpha: false });
const el = {
  angle: $('angle'), power: $('power'), powerBar: $('power-bar'), phase: $('phase'), fps: $('fps'),
  toast: $('toast'), error: $('error'), score: [$('score0'), $('score1')], card: [$('card-p1'), $('card-p2')],
  volley: $('volley'), windbox: $('windbox'), windArrow: $('wind-arrow'), windValue: $('wind-value'),
  movesLeft: $('moves-left'), banner: $('banner'), floaters: $('floaters'), results: $('results'),
  resultsTitle: $('results-title'), resScore: [$('res-score0'), $('res-score1')], rematch: $('rematch'),
  hold: [...document.querySelectorAll('#deck .btn.hold')],
  moveBtns: [$('move-left'), $('move-right')],
  fireBtn: $('fire'),
};

const audio = createAudio();

let ex = null;
let handle = 0n;
let ptr = 0;
let image = null;
let memBuffer = null;
let audioUnlocked = false;
let fpsShown = 0;

// Wasm memory.grow (new map, terrain rebuild, vector growth) detaches existing
// JS views of the linear memory, so the ImageData view is rebuilt when that happens.
// The pixel buffer offset itself stays valid across growth.
function refreshPixelView() {
  if (!ex || !ptr) return;
  if (ex.memory.buffer !== memBuffer) {
    memBuffer = ex.memory.buffer;
    image = new ImageData(new Uint8ClampedArray(memBuffer, ptr, BYTES), W, H);
  }
}

const hud = {
  angle: -1, power: -1, phase: -1, turn: -1, volley: -1, wind: 999,
  moves: [-1, -1], scores: [-1, -1], winner: -1, moving: false,
};

// Action codes shared with src/core/sim.blood and src/app/exports.blood.
const KEY_ACTIONS = { ArrowLeft: 1, ArrowRight: 2, ArrowUp: 3, ArrowDown: 4, Space: 5, KeyA: 6, KeyD: 7 };
const held = new Set();

function fail(err) {
  el.error.textContent = 'Could not start Dustfall Duel:\n' + (err && err.message ? err.message : String(err));
  el.error.classList.add('show');
  console.error(err);
}

function unlockAudio() {
  if (audioUnlocked) return;
  audioUnlocked = true;
  audio.unlock();
  el.toast.classList.add('hidden');
}

function sendInput(action, down) {
  if (!ex || !handle) return 0;
  return ex.df_input(handle, action, down);
}

// ------------------------------------------------------------------ input ----

function rematch() {
  unlockAudio();
  sendInput(8, true);
}

function onKeyDown(e) {
  if (!ex) return;
  // On the results screen Space / Enter trigger the Rematch button.
  if (hud.phase === 3) {
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      rematch();
    }
    return;
  }
  const action = KEY_ACTIONS[e.code];
  if (!action) return;
  e.preventDefault();
  unlockAudio();
  if (e.repeat) return;
  if (action <= 4) {
    held.add(action);
    sendInput(action, true);
  } else {
    // Fire (5) and Move (6/7) are one-shot presses; the core acts on key-down.
    sendInput(action, true);
  }
}

function onKeyUp(e) {
  const action = KEY_ACTIONS[e.code];
  if (!action || !ex || action > 4) return;
  e.preventDefault();
  if (held.delete(action)) sendInput(action, false);
}

function releaseHeld() {
  if (!ex) return;
  for (const action of held) sendInput(action, false);
  held.clear();
}

// Deck buttons: hold buttons send down/up on pointer press/release; move and
// fire are one-shot clicks. The core ignores anything it does not allow.
function wireButtons() {
  for (const btn of el.hold) {
    const action = Number(btn.dataset.action);
    let pressed = false;
    const release = () => {
      if (!pressed) return;
      pressed = false;
      btn.classList.remove('pressed');
      sendInput(action, false);
    };
    btn.addEventListener('pointerdown', e => {
      if (btn.disabled || pressed) return;
      e.preventDefault();
      unlockAudio();
      pressed = true;
      btn.classList.add('pressed');
      try { btn.setPointerCapture(e.pointerId); } catch {}
      sendInput(action, true);
    });
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('lostpointercapture', release);
    btn.addEventListener('contextmenu', e => e.preventDefault());
  }
  for (const btn of [...el.moveBtns, el.fireBtn]) {
    const action = Number(btn.dataset.action);
    btn.addEventListener('click', () => {
      unlockAudio();
      sendInput(action, true);
    });
  }
  el.rematch.addEventListener('click', rematch);
}

// ------------------------------------------------------------------- HUD -----

let bannerTimer = 0;
function showBanner(turn, volley) {
  el.banner.innerHTML = `PLAYER ${turn + 1}${turn === 1 ? '’S TURN' : ''}<span class="sub">VOLLEY ${volley + 1} / 10</span>`;
  el.banner.classList.remove('p1', 'p2');
  el.banner.classList.add(turn === 0 ? 'p1' : 'p2', 'show');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => el.banner.classList.remove('show'), 1400);
}

function addFloater(victim, points, scorer) {
  const v = ex.df_tank(handle, victim) >>> 0;
  const x = v & 0xFFFF, y = v >>> 16;
  const d = document.createElement('div');
  d.className = 'float-score ' + (scorer === 0 ? 'p1' : 'p2');
  d.innerHTML = `<small>PLAYER ${scorer + 1}</small>+${points}`;
  d.style.left = Math.max(7, Math.min(93, (x / W) * 100)).toFixed(2) + '%';
  d.style.top = Math.max(12, Math.min(86, ((y - 36) / H) * 100)).toFixed(2) + '%';
  el.floaters.appendChild(d);
  d.addEventListener('animationend', () => d.remove());
  setTimeout(() => d.remove(), 2200);
}

function handleEvent(ev) {
  const code = Number(ev & 0xFFn);
  const a = Number((ev >> 8n) & 0xFFFFn);
  const b = Number((ev >> 24n) & 0xFFFFn);
  const c = Number((ev >> 40n) & 0xFFFFn);
  audio.onEvent(code);
  if (code === 4) addFloater(a, b, c);
  else if (code === 5) showBanner(a, b);
}

function decodeHud(v) {
  return {
    angle: Number(v & 255n),
    power: Number((v >> 8n) & 255n),
    phase: Number((v >> 16n) & 7n),
    turn: Number((v >> 19n) & 1n),
    volley: Number((v >> 20n) & 15n),
    wind: Number((v >> 24n) & 63n) - 32,
    moves: [Number((v >> 30n) & 7n), Number((v >> 33n) & 7n)],
    scores: [Number((v >> 36n) & 2047n), Number((v >> 47n) & 2047n)],
    winner: Number((v >> 58n) & 3n),
    moving: Number((v >> 60n) & 1n) === 1,
  };
}

function updateHud() {
  const h = decodeHud(ex.df_hud(handle));
  if (h.angle !== hud.angle) { hud.angle = h.angle; el.angle.textContent = String(h.angle); }
  if (h.power !== hud.power) { hud.power = h.power; el.power.textContent = String(h.power); el.powerBar.style.width = h.power + '%'; }
  if (h.phase !== hud.phase) {
    hud.phase = h.phase;
    el.phase.textContent = PHASE_NAMES[h.phase] || '—';
    el.phase.dataset.phase = String(h.phase);
    const aiming = h.phase === 0;
    for (const b of el.hold) b.disabled = !aiming;
    for (const b of el.moveBtns) b.disabled = !aiming || h.moving;
    el.fireBtn.disabled = !aiming || h.moving;
    if (h.phase === 3) showResults(h); else hideResults();
  }
  if (h.moving !== hud.moving) {
    hud.moving = h.moving;
    const canAct = hud.phase === 0 && !h.moving;
    for (const b of el.moveBtns) b.disabled = !canAct;
    el.fireBtn.disabled = !canAct;
  }
  if (h.turn !== hud.turn) {
    hud.turn = h.turn;
    el.card[0].classList.toggle('active', h.turn === 0 && h.phase !== 3);
    el.card[1].classList.toggle('active', h.turn === 1 && h.phase !== 3);
  }
  if (h.phase === 3 && (hud.turn !== -1)) { el.card[0].classList.remove('active'); el.card[1].classList.remove('active'); }
  if (h.volley !== hud.volley) {
    hud.volley = h.volley;
    el.volley.textContent = `VOLLEY ${Math.min(h.volley + 1, 10)} / 10`;
  }
  if (h.wind !== hud.wind) {
    hud.wind = h.wind;
    el.windbox.classList.remove('right', 'left');
    if (h.wind > 0) { el.windbox.classList.add('right'); el.windArrow.textContent = '→'; el.windValue.textContent = '+' + h.wind; }
    else if (h.wind < 0) { el.windbox.classList.add('left'); el.windArrow.textContent = '←'; el.windValue.textContent = String(h.wind); }
    else { el.windArrow.textContent = '·'; el.windValue.textContent = '0'; }
  }
  if (h.scores[0] !== hud.scores[0]) { hud.scores[0] = h.scores[0]; el.score[0].textContent = String(h.scores[0]); }
  if (h.scores[1] !== hud.scores[1]) { hud.scores[1] = h.scores[1]; el.score[1].textContent = String(h.scores[1]); }
  if (h.moves[0] !== hud.moves[0] || h.moves[1] !== hud.moves[1] || h.turn !== hud.turn || h.phase !== hud.phase) {
    hud.moves[0] = h.moves[0]; hud.moves[1] = h.moves[1];
    const left = h.moves[h.turn] ?? 0;
    el.movesLeft.textContent = `${left} LEFT`;
    el.movesLeft.classList.toggle('empty', left === 0);
  }
  if (h.winner !== hud.winner) hud.winner = h.winner;
}

function showResults(h) {
  if (!el.results.hidden) return;
  el.resultsTitle.textContent = WINNER_TEXT[h.winner] || 'MATCH COMPLETE';
  el.resultsTitle.className = WINNER_CLASS[h.winner] || '';
  el.resScore[0].textContent = String(h.scores[0]);
  el.resScore[1].textContent = String(h.scores[1]);
  el.results.hidden = false;
  el.card[0].classList.remove('active');
  el.card[1].classList.remove('active');
  try { el.rematch.focus({ preventScroll: true }); } catch {}
}

function hideResults() {
  if (!el.results.hidden) el.results.hidden = true;
}

// ------------------------------------------------------------------ loop -----

let last = 0, acc = 0, frames = 0, fpsSince = 0, bootAt = 0;

function frame(now) {
  if (last === 0) { last = now; fpsSince = now; bootAt = now; }
  let dtMs = now - last;
  last = now;
  if (dtMs > 100) dtMs = 100; // tab switch or long stall: do not fast-forward
  acc += dtMs * 1e6;
  let steps = Math.floor(acc / STEP_NS);
  if (steps > MAX_STEPS_PER_FRAME) { steps = MAX_STEPS_PER_FRAME; acc = 0; } else { acc -= steps * STEP_NS; }
  if (steps > 0) ex.df_step(handle, steps);

  let ev;
  while ((ev = ex.df_pop_event(handle)) !== 0n) handleEvent(ev);

  const written = ex.df_render(handle, ptr, BYTES);
  if (written === BYTES) {
    refreshPixelView();
    ctx.putImageData(image, 0, 0);
  }
  updateHud();

  frames++;
  if (now - bootAt < 1000) {
    // Warm-up: ignore the slow first frames right after load.
    frames = 0;
    fpsSince = now;
  } else if (now - fpsSince >= 500) {
    fpsShown = Math.round((frames * 1000) / (now - fpsSince));
    el.fps.textContent = fpsShown + ' FPS';
    frames = 0;
    fpsSince = now;
  }
  requestAnimationFrame(frame);
}

async function boot() {
  const res = await fetch('./dustfall.wasm', { cache: 'no-store' });
  if (!res.ok) throw new Error(`dustfall.wasm failed to load (${res.status})`);
  const bytes = await res.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  ex = instance.exports;
  if (ex.__wasm_call_ctors) ex.__wasm_call_ctors();

  // The host picks the initial seed; everything after that is deterministic in Blood.
  const r = new Uint32Array(2);
  (globalThis.crypto || {}).getRandomValues?.(r);
  const seed = (BigInt(r[0] || (Date.now() >>> 0)) << 32n) | BigInt(r[1] || 0x9E3779B9);
  handle = ex.df_new(seed);
  if (!handle) throw new Error('df_new failed');

  ptr = ex.blood_alloc(BYTES, 16) >>> 0;
  if (!ptr) throw new Error('blood_alloc failed for the pixel buffer');
  refreshPixelView();

  wireButtons();
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', releaseHeld);
  window.addEventListener('pointerdown', unlockAudio, { passive: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseHeld(); });

  updateHud();
  showBanner(0, 0);

  // Test/debug hooks only; the game does not depend on them.
  window.dustfall = {
    exports: () => ex,
    handle: () => handle,
    hud: () => ({ ...hud, moves: [...hud.moves], scores: [...hud.scores] }),
    fps: () => fpsShown,
    audio: () => audio.debug(),
  };

  requestAnimationFrame(frame);
}

boot().catch(fail);

// Thin browser host for the Dustfall Duel Blood/Wasm core.
// It owns no game rules: it maps keys to df_input, converts elapsed time into
// whole 120 Hz steps, blits the Blood-rendered RGBA frame, plays sounds for
// core events, and mirrors the HUD numbers that Blood reports.

import { createAudio } from './audio.js';

const W = 960, H = 600, BYTES = W * H * 4;
const STEP_NS = 1e9 / 120;
const MAX_STEPS_PER_FRAME = 8;

const canvas = document.getElementById('view');
const ctx = canvas.getContext('2d', { alpha: false });
const angleEl = document.getElementById('angle');
const powerEl = document.getElementById('power');
const powerBar = document.getElementById('power-bar');
const phaseEl = document.getElementById('phase');
const fpsEl = document.getElementById('fps');
const toastEl = document.getElementById('toast');
const errorEl = document.getElementById('error');

const audio = createAudio();
const PHASE_NAMES = ['AIMING', 'IN FLIGHT', 'BLAST'];

let ex = null;
let handle = 0n;
let ptr = 0;
let image = null;
let memBuffer = null;
let audioUnlocked = false;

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

const hud = { angle: -1, power: -1, phase: -1 };
let fpsShown = 0;

// Action codes shared with src/core/sim.blood and src/app/exports.blood.
const KEY_ACTIONS = { ArrowLeft: 1, ArrowRight: 2, ArrowUp: 3, ArrowDown: 4, Space: 5, KeyR: 6 };
const held = new Set();

function fail(err) {
  errorEl.textContent = 'Could not start Dustfall Duel:\n' + (err && err.message ? err.message : String(err));
  errorEl.classList.add('show');
  console.error(err);
}

function unlockAudio() {
  if (audioUnlocked) return;
  audioUnlocked = true;
  audio.unlock();
  toastEl.classList.add('hidden');
}

function onKeyDown(e) {
  const action = KEY_ACTIONS[e.code];
  if (!action || !ex) return;
  e.preventDefault();
  unlockAudio();
  if (e.repeat) return;
  if (action <= 4) {
    held.add(action);
    ex.df_input(handle, action, true);
  } else {
    // Fire (5) and New map (6) are one-shot presses; the core acts on key-down.
    ex.df_input(handle, action, true);
  }
}

function onKeyUp(e) {
  const action = KEY_ACTIONS[e.code];
  if (!action || !ex || action > 4) return;
  e.preventDefault();
  if (held.delete(action)) ex.df_input(handle, action, false);
}

function releaseHeld() {
  if (!ex) return;
  for (const action of held) ex.df_input(handle, action, false);
  held.clear();
}

function updateHud() {
  const v = ex.df_hud(handle) >>> 0;
  const angle = v & 255, power = (v >> 8) & 255, phase = (v >> 16) & 3;
  if (angle !== hud.angle) { hud.angle = angle; angleEl.textContent = String(angle); }
  if (power !== hud.power) { hud.power = power; powerEl.textContent = String(power); powerBar.style.width = power + '%'; }
  if (phase !== hud.phase) { hud.phase = phase; phaseEl.textContent = PHASE_NAMES[phase] || '—'; phaseEl.dataset.phase = String(phase); }
}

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
  while ((ev = ex.df_pop_event(handle)) !== 0) audio.onEvent(ev);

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
    fpsEl.textContent = fpsShown + ' FPS';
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

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', releaseHeld);
  window.addEventListener('pointerdown', unlockAudio, { passive: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseHeld(); });

  // Test/debug hooks only; the game does not depend on them.
  window.dustfall = {
    exports: () => ex,
    handle: () => handle,
    hud: () => ({ ...hud }),
    fps: () => fpsShown,
    audio: () => audio.debug(),
  };

  requestAnimationFrame(frame);
}

boot().catch(fail);

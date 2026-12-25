// Thin browser host for the Dustfall Duel Blood/Wasm core.
// It owns no game rules: it maps keys and deck buttons to df_input, converts
// elapsed time into whole 120 Hz steps, blits the Blood-rendered RGBA frame,
// plays sounds for core events, and mirrors the HUD and weapon state Blood reports.

import { createAudio } from './audio.js';

const W = 960, H = 600, BYTES = W * H * 4;
const STEP_NS = 1e9 / 120;
const MAX_STEPS_PER_FRAME = 8;
const PHASE_NAMES = ['AIMING', 'IN FLIGHT', 'SETTLING', 'RESULTS'];
const WINNER_TEXT = { 1: 'PLAYER 1 WINS', 2: 'PLAYER 2 WINS', 3: 'DRAW' };
const WINNER_CLASS = { 1: 'p1', 2: 'p2', 3: 'draw' };
// HUD swatch colours, mirroring src/core/palette.blood (presentation only).
const SWATCH = [
  '#ffac48', '#ff7040', '#aaf5ff', '#96ff78', '#70b4ff', '#ffd870', '#ff78c8', '#be84ff',
  '#d6965c', '#ffe896', '#b07a54', '#a096e6', '#ff5c34', '#7ce8ff', '#8e98ff', '#78ffc0',
  '#fff6ac', '#de5cff', '#f5ebff', '#ff5448',
];

const $ = id => document.getElementById(id);
const canvas = $('view');
const ctx = canvas.getContext('2d', { alpha: false });
ctx.imageSmoothingEnabled = false;
const el = {
  app: $('app'), stageWrap: $('stage-wrap'), stage: $('stage'),
  fullscreenBtn: $('fullscreen-btn'),
  angle: $('angle'), power: $('power'), powerBar: $('power-bar'), phase: $('phase'), fps: $('fps'),
  toast: $('toast'), error: $('error'), score: [$('score0'), $('score1')], card: [$('card-p1'), $('card-p2')],
  volley: $('volley'), windbox: $('windbox'), windArrow: $('wind-arrow'), windValue: $('wind-value'),
  movesLeft: $('moves-left'), moveReason: $('move-reason'), banner: $('banner'), barrelWarning: $('barrel-warning'), floaters: $('floaters'), results: $('results'),
  resultsTitle: $('results-title'), resScore: [$('res-score0'), $('res-score1')], rematch: $('rematch'),
  modeMatch: $('mode-match'), modePractice: $('mode-practice'),
  weaponName: $('weapon-name'), weaponMeta: $('weapon-meta'), weaponDesc: $('weapon-desc'),
  weaponDot: $('weapon-dot'), weaponLeft: $('weapon-left'),
  weaponBtns: [$('weapon-prev'), $('weapon-next')],
  toolBtns: [$('target-left'), $('target-right'), $('test-pillar'), $('test-bury'), $('reset-map')],
  demoAll: $('demo-all'),
  resetMap: $('reset-map'),
  settingsBtn: $('settings-btn'), settingsPanel: $('settings-panel'),
  checkShake: $('set-shake'), checkFlashes: $('set-flashes'), checkParticles: $('set-particles'),
  volMaster: $('vol-master'), volMusic: $('vol-music'), volSfx: $('vol-sfx'), muteAudio: $('mute-audio'),
  volMasterVal: $('vol-master-val'), volMusicVal: $('vol-music-val'), volSfxVal: $('vol-sfx-val'),
  soundTest: $('sound-test'), soundTestLabel: $('sound-test-label'),
  hold: [...document.querySelectorAll('#deck .btn.hold')],
  moveBtns: [$('move-left'), $('move-right')],
  fireBtn: $('fire'),
};

const audio = createAudio();

let ex = null;
let handle = 0n;
let ptr = 0;
let textPtr = 0;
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

// Fit the 960x600 stage inside the available middle row, preserving 16:10 at any
// window size. The canvas backing store stays 960x600 and is blitted 1:1, so CSS
// scaling with image-rendering: pixelated keeps pixels sharp.
let lastFitW = 0, lastFitH = 0;
function fitStage() {
  if (!el.stageWrap || !el.stage) return;
  const availW = Math.max(1, el.stageWrap.clientWidth);
  const availH = Math.max(1, el.stageWrap.clientHeight);
  lastFitW = availW;
  lastFitH = availH;
  const scale = Math.min(availW / W, availH / H);
  let w = Math.max(1, Math.round(W * scale));
  let h = Math.max(1, Math.round(H * scale));
  if (w > availW) w = availW;
  if (h > availH) h = availH;
  el.stage.style.width = w + 'px';
  el.stage.style.height = h + 'px';
}

// Map a client (mouse/touch) point into the 960x600 logical field at any size.
function fieldPoint(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return { x: 0, y: 0 };
  const x = Math.max(0, Math.min(W - 1, Math.floor(((clientX - r.left) / r.width) * W)));
  const y = Math.max(0, Math.min(H - 1, Math.floor(((clientY - r.top) / r.height) * H)));
  return { x, y };
}

// ------------------------------------------------------------ fullscreen -----
function pseudoFullscreen() { return document.documentElement.classList.contains('pseudo-fullscreen'); }
function fullscreenActive() { return !!document.fullscreenElement || pseudoFullscreen(); }
function updateFullscreenUI() {
  if (el.fullscreenBtn) {
    const on = fullscreenActive();
    el.fullscreenBtn.innerHTML = on ? '<kbd>F</kbd>EXIT FULLSCREEN' : '<kbd>F</kbd>FULLSCREEN';
    el.fullscreenBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  fitStage();
}
function enterPseudoFullscreen() {
  document.documentElement.classList.add('pseudo-fullscreen');
  updateFullscreenUI();
}
function exitFullscreen() {
  if (document.fullscreenElement) {
    try { document.exitFullscreen().catch(() => {}); } catch {}
  }
  if (pseudoFullscreen()) document.documentElement.classList.remove('pseudo-fullscreen');
  updateFullscreenUI();
}
function toggleFullscreen() {
  if (document.fullscreenElement) { exitFullscreen(); return; }
  if (pseudoFullscreen()) { exitFullscreen(); return; }
  const root = document.documentElement;
  if (root.requestFullscreen) {
    try {
      const p = root.requestFullscreen();
      if (p && p.catch) p.catch(() => enterPseudoFullscreen());
    } catch { enterPseudoFullscreen(); }
  } else {
    enterPseudoFullscreen();
  }
}

const hud = {
  angle: -1, power: -1, phase: -1, turn: -1, volley: -1, wind: 999,
  moves: [-1, -1], scores: [-1, -1], winner: -1, moving: false, barrelBlocked: false, demoActive: false,
};

// ------------------------------------------------------- visual settings -----
const SETTINGS_KEY = 'dustfall-vfx-settings';
const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
let reducedMotion = !!motionQuery.matches;
const settings = { shake: !reducedMotion, flashes: !reducedMotion, reducedParticles: reducedMotion };
let storedSettings = false;
try {
  const raw = localStorage.getItem(SETTINGS_KEY);
  if (raw) {
    const s = JSON.parse(raw);
    if (typeof s.shake === 'boolean') settings.shake = s.shake;
    if (typeof s.flashes === 'boolean') settings.flashes = s.flashes;
    if (typeof s.reducedParticles === 'boolean') settings.reducedParticles = s.reducedParticles;
    storedSettings = true;
  }
} catch {}
// Respect reduced-motion: screen shake and slow motion stay off while it is preferred.
if (reducedMotion) settings.shake = false;
const fxStats = { shakeTriggers: 0, slowmoTriggers: 0, shakeFrames: 0 };
let shakeUntil = 0, shakeMag = 0, slowUntil = 0;

function vfxFlags() {
  let f = 0;
  if (settings.reducedParticles) f |= 1;
  if (!settings.flashes) f |= 2;
  return f;
}

function applyVfxSettings() {
  if (reducedMotion) settings.shake = false;
  if (ex && handle) ex.df_set_vfx(handle, vfxFlags());
  if (el.checkShake) {
    el.checkShake.checked = settings.shake;
    el.checkShake.disabled = reducedMotion;
  }
  if (el.checkFlashes) el.checkFlashes.checked = settings.flashes;
  if (el.checkParticles) el.checkParticles.checked = settings.reducedParticles;
  if (!settings.shake || reducedMotion) {
    canvas.style.transform = '';
    shakeUntil = 0;
  }
}

function saveVfxSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); storedSettings = true; } catch {}
}
const wep = { weapon: -1, mode: -1, slot: -1, remaining: -1, controls: '' };
const weaponCache = new Map();
const decoder = new TextDecoder('utf-8');

function readText(fn, id) {
  const n = fn(id, textPtr, 256);
  if (!n) return '';
  return decoder.decode(new Uint8Array(ex.memory.buffer, textPtr, n));
}

function weaponInfo(id) {
  let info = weaponCache.get(id);
  if (info) return info;
  const v = ex.df_weapon_stats(id);
  info = {
    id,
    name: readText(ex.df_weapon_name, id),
    desc: readText(ex.df_weapon_desc, id),
    points: Number(v & 255n),
    cap: Number((v >> 8n) & 255n),
    radius: Number((v >> 16n) & 255n),
    scoreRadius: Number((v >> 24n) & 255n),
    color: Number((v >> 32n) & 31n),
    sound: Number((v >> 37n) & 31n),
    sparks: Number((v >> 42n) & 255n),
    behaviour: Number((v >> 50n) & 15n),
  };
  weaponCache.set(id, info);
  return info;
}

// Action codes shared with src/core/sim.blood and src/app/exports.blood.
const KEY_ACTIONS = {
  ArrowLeft: 1, ArrowRight: 2, ArrowUp: 3, ArrowDown: 4, Space: 5, KeyA: 6, KeyD: 7,
  KeyQ: 9, KeyE: 10, KeyZ: 11, KeyX: 12, KeyR: 13, KeyT: 14, KeyB: 15, KeyG: 16,
};
const held = new Set();
const holdReleases = [];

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

function tankPos(i) {
  const v = ex.df_tank(handle, i) >>> 0;
  return { x: v & 0xFFFF, y: v >>> 16 };
}

function syncMixerUI() {
  const m = audio.getMixer();
  if (el.volMaster) el.volMaster.value = String(Math.round(m.master * 100));
  if (el.volMusic) el.volMusic.value = String(Math.round(m.music * 100));
  if (el.volSfx) el.volSfx.value = String(Math.round(m.sfx * 100));
  if (el.volMasterVal) el.volMasterVal.textContent = String(Math.round(m.master * 100));
  if (el.volMusicVal) el.volMusicVal.textContent = String(Math.round(m.music * 100));
  if (el.volSfxVal) el.volSfxVal.textContent = String(Math.round(m.sfx * 100));
  if (el.muteAudio) el.muteAudio.checked = !!m.muted;
}

// --------------------------------------------------------- sound test ------
let soundTestNames = [];
let soundTestIdx = -1;
let soundTestTimer = 0;
let soundTestHistory = [];
const soundTestActive = () => soundTestIdx >= 0;

function finishSoundTest() {
  if (soundTestTimer) { clearTimeout(soundTestTimer); soundTestTimer = 0; }
  soundTestIdx = -1;
  if (el.soundTestLabel) { el.soundTestLabel.classList.remove('show'); el.soundTestLabel.textContent = ''; }
  wep.controls = '';
}

function cancelSoundTest() {
  if (!soundTestActive()) return;
  finishSoundTest();
  audio.stopSfx();
}

function runSoundTestStep() {
  if (!soundTestActive()) return;
  if (soundTestIdx >= soundTestNames.length) { finishSoundTest(); return; }
  const name = soundTestNames[soundTestIdx];
  soundTestHistory.push(name);
  el.soundTestLabel.textContent = `SOUND TEST ${soundTestIdx + 1}/${soundTestNames.length} — ${name}`;
  el.soundTestLabel.classList.add('show');
  audio.playNamed(name);
  soundTestIdx++;
  soundTestTimer = setTimeout(runSoundTestStep, 190);
}

function startSoundTest() {
  unlockAudio();
  cancelSoundTest();
  soundTestNames = audio.soundNames();
  soundTestHistory = [];
  soundTestIdx = 0;
  wep.controls = '';
  runSoundTestStep();
}

function toggleSoundTest() {
  if (soundTestActive()) cancelSoundTest(); else startSoundTest();
}

function sendInput(action, down) {
  if (!ex || !handle) return 0;
  return ex.df_input(handle, action, down);
}

let moveReasonTimer = 0;
function showMoveReason(code) {
  const text = code === 1 ? 'TOO STEEP' : code === 2 ? 'BLOCKED' : '';
  if (!el.moveReason) return;
  if (!text) { el.moveReason.textContent = ''; return; }
  el.moveReason.textContent = text;
  if (moveReasonTimer) clearTimeout(moveReasonTimer);
  moveReasonTimer = setTimeout(() => { el.moveReason.textContent = ''; moveReasonTimer = 0; }, 1400);
}

function reportMoveResult(action, ok) {
  if (action !== 6 && action !== 7) return;
  if (ok) { showMoveReason(0); return; }
  const code = ex && ex.df_move_block ? Number(ex.df_move_block(handle)) : 0;
  if (code) showMoveReason(code);
}

// ------------------------------------------------------------------ input ----

function rematch() {
  unlockAudio();
  cancelSoundTest();
  audio.stopAll();
  audio.setMusicMode('game');
  el.floaters.replaceChildren();
  sendInput(8, true);
}

function setMode(mode) {
  if (!ex || !handle) return;
  if (hud.phase === 1 || hud.phase === 2) return;
  unlockAudio();
  cancelSoundTest();
  audio.stopAll();
  audio.setMusicMode('game');
  ex.df_set_mode(handle, mode);
  hideResults();
  // Force every mirrored HUD bit to re-render on the next frame.
  hud.phase = -1; hud.turn = -1; hud.volley = -1; hud.moving = -1;
  hud.barrelBlocked = false; el.barrelWarning.classList.remove('show');
  hud.demoActive = false;
  hud.winner = -1; hud.angle = -1; hud.power = -1; hud.wind = 999;
  hud.scores = [-1, -1]; hud.moves = [-1, -1];
  wep.weapon = -1; wep.mode = -1; wep.slot = -1; wep.remaining = -1; wep.controls = '';
  el.floaters.replaceChildren();
}

function onKeyDown(e) {
  if (!ex) return;
  if (e.code === 'Escape') {
    if (el.settingsPanel && !el.settingsPanel.hidden) {
      el.settingsPanel.hidden = true;
      el.settingsBtn.setAttribute('aria-expanded', 'false');
      return;
    }
    if (fullscreenActive()) {
      e.preventDefault();
      exitFullscreen();
      return;
    }
  }
  if (e.code === 'KeyF') {
    e.preventDefault();
    unlockAudio();
    if (!e.repeat) toggleFullscreen();
    return;
  }
  // On the results screen Space / Enter trigger the Rematch button.
  if (hud.phase === 3) {
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      rematch();
    }
    return;
  }
  if (e.code === 'KeyY') {
    if (decodeWeapons(ex.df_weapons(handle)).mode === 1) {
      e.preventDefault();
      unlockAudio();
      if (!e.repeat) toggleSoundTest();
    }
    return;
  }
  const action = KEY_ACTIONS[e.code];
  if (!action) return;
  e.preventDefault();
  unlockAudio();
  if (e.repeat) return;
  cancelSoundTest();
  if (action <= 4) {
    held.add(action);
    sendInput(action, true);
  } else {
    // Fire (5), Move (6/7), weapon (9/10) and range tools (11..16) are one-shot presses.
    const ok = sendInput(action, true);
    reportMoveResult(action, ok);
    if (ok) {
      if (action === 6 || action === 7) audio.tankMove(tankPos(hud.turn).x, false);
      else if (action === 11 || action === 12) audio.tankMove(tankPos(1).x, true);
      else if (action === 13 || action === 14 || action === 15 || action === 16) audio.uiClick();
    }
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
  for (const release of holdReleases) release();
}

// Deck buttons: hold buttons send down/up on pointer press/release; move, fire,
// weapon and range buttons are one-shot clicks. The core ignores anything it does not allow.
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
      cancelSoundTest();
      pressed = true;
      btn.classList.add('pressed');
      try { btn.setPointerCapture(e.pointerId); } catch {}
      sendInput(action, true);
    });
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('lostpointercapture', release);
    btn.addEventListener('contextmenu', e => e.preventDefault());
    holdReleases.push(release);
  }
  for (const btn of [...el.moveBtns, ...el.weaponBtns, ...el.toolBtns, el.demoAll, el.fireBtn]) {
    const action = Number(btn.dataset.action);
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      unlockAudio();
      cancelSoundTest();
      const ok = sendInput(action, true);
      reportMoveResult(action, ok);
      if (ok) {
        if (action === 6 || action === 7) audio.tankMove(tankPos(hud.turn).x, false);
        else if (action === 11 || action === 12) audio.tankMove(tankPos(1).x, true);
        else if (action === 9 || action === 10 || action === 13 || action === 14 || action === 15 || action === 16) audio.uiClick();
      }
    });
  }
  el.soundTest.addEventListener('click', () => {
    if (el.soundTest.disabled) return;
    unlockAudio();
    toggleSoundTest();
  });
  // One delegated listener removes finished floating scores (no per-floater listeners).
  el.floaters.addEventListener('animationend', e => {
    const t = e.target;
    if (t && t.classList && t.classList.contains('float-score')) t.remove();
  });
  el.rematch.addEventListener('click', () => { unlockAudio(); rematch(); });
  el.modeMatch.addEventListener('click', () => { unlockAudio(); setMode(0); audio.uiClick(); });
  el.modePractice.addEventListener('click', () => { unlockAudio(); setMode(1); audio.uiClick(); });
  el.fullscreenBtn.addEventListener('click', () => {
    unlockAudio();
    audio.uiClick();
    toggleFullscreen();
  });
  el.settingsBtn.addEventListener('click', () => {
    unlockAudio();
    audio.uiClick();
    const show = el.settingsPanel.hidden;
    el.settingsPanel.hidden = !show;
    el.settingsBtn.setAttribute('aria-expanded', show ? 'true' : 'false');
  });
  el.checkShake.addEventListener('change', () => { settings.shake = el.checkShake.checked && !reducedMotion; saveVfxSettings(); applyVfxSettings(); });
  el.checkFlashes.addEventListener('change', () => { settings.flashes = el.checkFlashes.checked; saveVfxSettings(); applyVfxSettings(); });
  el.checkParticles.addEventListener('change', () => { settings.reducedParticles = el.checkParticles.checked; saveVfxSettings(); applyVfxSettings(); });
  const onMix = () => {
    unlockAudio();
    audio.setMixer({
      master: Number(el.volMaster.value) / 100,
      music: Number(el.volMusic.value) / 100,
      sfx: Number(el.volSfx.value) / 100,
      muted: el.muteAudio.checked,
    });
    syncMixerUI();
  };
  el.volMaster.addEventListener('input', onMix);
  el.volMusic.addEventListener('input', onMix);
  el.volSfx.addEventListener('input', onMix);
  el.muteAudio.addEventListener('change', onMix);
}

// ------------------------------------------------------------------- HUD -----

let bannerTimer = 0;
function showBanner(turn, volley, practice) {
  if (practice) {
    el.banner.innerHTML = 'PRACTICE RANGE<span class="sub">TARGET Z/X · PILLAR T · BURY B · DEMO G · RESET R</span>';
    el.banner.classList.remove('p1', 'p2');
    el.banner.classList.add('practice', 'show');
  } else {
    el.banner.innerHTML = `PLAYER ${turn + 1}${turn === 1 ? '’S TURN' : ''}<span class="sub">VOLLEY ${volley + 1} / 10</span>`;
    el.banner.classList.remove('p1', 'p2', 'practice');
    el.banner.classList.add(turn === 0 ? 'p1' : 'p2', 'show');
  }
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
  setTimeout(() => d.remove(), 2200);
}

function handleEvent(ev) {
  const code = Number(ev & 0xFFn);
  const a = Number((ev >> 8n) & 0xFFFFn);
  const b = Number((ev >> 24n) & 0xFFFFn);
  const c = Number((ev >> 40n) & 0xFFFFn);
  const nowMs = performance.now();
  if (code === 1) {
    // Fired: launch sound; flight/whistle is driven by df_shell_audio each frame.
    const weapon = (c >> 8) & 0xFF;
    const power = c & 0xFF;
    audio.weaponLaunch(weapon, tankPos(a).x, power);
  } else if (code === 2) {
    // Exploded: layered impact sized to the blast (delayed weapons fire here on strike).
    const info = weaponInfo(c);
    audio.weaponImpact(c, a, b, info.radius);
    if (settings.shake && !reducedMotion) {
      const mag = Math.min(5, 1.5 + info.radius / 18);
      shakeMag = Math.max(shakeMag, mag);
      shakeUntil = Math.max(shakeUntil, nowMs + 230);
      fxStats.shakeTriggers++;
    }
  } else if (code === 3) {
    audio.newMap();
    if (decodeWeapons(ex.df_weapons(handle)).mode === 1) showBanner(0, 0, true);
  } else if (code === 4) {
    audio.tankHit(b, tankPos(a).x);
    addFloater(a, b, c);
    // Brief slow motion on a tank hit: playback speed only, never the simulation step.
    if (!reducedMotion && b > 0) {
      if (nowMs >= slowUntil) fxStats.slowmoTriggers++;
      slowUntil = Math.max(slowUntil, nowMs + 260);
    }
  } else if (code === 5) {
    audio.turnChange(a);
    showBanner(a, b, decodeWeapons(ex.df_weapons(handle)).mode === 1);
  } else if (code === 6) {
    audio.dirt(a);
  } else if (code === 7) {
    audio.matchEnd(a);
  }
}

function decodeHud(v) {
  return {
    angle: Number(v & 255n),
    power: Number((v >> 8n) & 255n),
    phase: Number((v >> 16n) & 7n),
    turn: Number((v >> 19n) & 1n),
    volley: Number((v >> 20n) & 15n),
    wind: Number((v >> 24n) & 127n) - 64,
    moves: [Number((v >> 31n) & 7n), Number((v >> 34n) & 7n)],
    scores: [Number((v >> 37n) & 2047n), Number((v >> 48n) & 2047n)],
    winner: Number((v >> 59n) & 3n),
    moving: Number((v >> 61n) & 1n) === 1,
    barrelBlocked: Number((v >> 62n) & 1n) === 1,
    demoActive: Number((v >> 63n) & 1n) === 1,
  };
}

function decodeWeapons(v) {
  return {
    weapon: Number(v & 31n),
    mode: Number((v >> 5n) & 1n),
    slot: Number((v >> 6n) & 15n),
    unused0: Number((v >> 10n) & 0x3FFn),
    unused1: Number((v >> 20n) & 0x3FFn),
    remaining: Number((v >> 30n) & 31n),
  };
}

function refreshWeaponCard(id, mode) {
  const practice = mode === 1;
  if (id >= 20) {
    el.weaponName.textContent = 'No weapons left';
    el.weaponMeta.textContent = '—';
    el.weaponDesc.textContent = '';
    el.weaponDot.style.background = '#55506e';
    return;
  }
  const info = weaponInfo(id);
  el.weaponName.textContent = info.name;
  el.weaponMeta.textContent = `${info.points} pts · r${info.radius} · cap ${info.cap}`;
  el.weaponDesc.textContent = info.desc;
  el.weaponDot.style.background = SWATCH[info.color] || '#ffcf7a';
  el.weaponDot.style.boxShadow = `0 0 8px ${SWATCH[info.color] || '#ffcf7a'}`;
}

function updateHud() {
  const h = decodeHud(ex.df_hud(handle));
  const w = decodeWeapons(ex.df_weapons(handle));
  const aiming = h.phase === 0 && !h.moving;
  const practice = w.mode === 1;
  const prevPhase = hud.phase;

  if (w.mode !== wep.mode) {
    wep.mode = w.mode;
    el.app.classList.toggle('practice', practice);
    el.modeMatch.classList.toggle('active', !practice);
    el.modePractice.classList.toggle('active', practice);
    fitStage();
    if (practice) {
      hud.volley = h.volley;
      el.volley.textContent = 'PRACTICE RANGE';
      el.card[0].classList.add('active');
      el.card[1].classList.remove('active');
    } else {
      hud.volley = -1;
    }
  }
  if (w.weapon !== wep.weapon || w.mode !== wep.mode) {
    wep.weapon = w.weapon;
    refreshWeaponCard(w.weapon, w.mode);
  }
  if (w.remaining !== wep.remaining) {
    wep.remaining = w.remaining;
    el.weaponLeft.textContent = practice ? 'FREE PLAY' : `${w.remaining} LEFT`;
    el.weaponLeft.classList.toggle('empty', !practice && w.remaining === 0);
  }
  wep.slot = w.slot;

  if (h.angle !== hud.angle) { hud.angle = h.angle; el.angle.textContent = String(h.angle); }
  if (h.power !== hud.power) { hud.power = h.power; el.power.textContent = String(h.power); el.powerBar.style.width = h.power + '%'; }
  if (h.phase !== hud.phase) {
    hud.phase = h.phase;
    el.phase.textContent = PHASE_NAMES[h.phase] || '—';
    el.phase.dataset.phase = String(h.phase);
    if (prevPhase === 2 && h.phase !== 2) audio.settleEnd();
    if (h.phase === 3) showResults(h); else hideResults();
  }
  const stActive = soundTestActive();
  const controls = `${h.phase}|${h.moving}|${w.weapon >= 20}|${w.mode}|${h.demoActive}|${stActive}`;
  if (controls !== wep.controls) {
    wep.controls = controls;
    el.soundTest.classList.toggle('pressed', stActive);
    el.soundTest.innerHTML = stActive ? '<kbd>Y</kbd> STOP TEST' : '<kbd>Y</kbd> SOUND TEST';
    el.soundTest.disabled = !practice || h.demoActive;
    const canMode = h.phase === 0 || h.phase === 3;
    el.modeMatch.disabled = !canMode;
    el.modePractice.disabled = !canMode;
    const demo = h.demoActive;
    for (const b of el.hold) b.disabled = !aiming || demo;
    for (const b of el.moveBtns) b.disabled = !aiming || demo;
    for (const b of el.weaponBtns) b.disabled = !aiming || w.weapon >= 20 || demo;
    for (const b of el.toolBtns) b.disabled = !aiming || !practice || demo;
    // Reset map stays available during the demo (it cancels the demo).
    el.resetMap.disabled = !(practice && h.phase === 0);
    el.fireBtn.disabled = !aiming || w.weapon >= 20 || demo;
    el.demoAll.disabled = !aiming || !practice || demo;
    el.demoAll.textContent = demo ? 'DEMO RUNNING…' : 'DEMO ALL';
    el.demoAll.classList.toggle('pressed', demo);
  }
  if (h.demoActive !== hud.demoActive) hud.demoActive = h.demoActive;
  if (h.moving !== hud.moving) hud.moving = h.moving;
  if (h.turn !== hud.turn) {
    hud.turn = h.turn;
    if (!practice || h.phase === 3) {
      el.card[0].classList.toggle('active', h.turn === 0 && h.phase !== 3);
      el.card[1].classList.toggle('active', h.turn === 1 && h.phase !== 3);
    }
  }
  if (h.phase === 3 && (hud.turn !== -1)) { el.card[0].classList.remove('active'); el.card[1].classList.remove('active'); }
  if (h.volley !== hud.volley) {
    hud.volley = h.volley;
    if (!practice) el.volley.textContent = `VOLLEY ${Math.min(h.volley + 1, 10)} / 10`;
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
    el.movesLeft.textContent = practice ? '∞' : `${left} LEFT`;
    el.movesLeft.classList.toggle('empty', !practice && left === 0);
  }
  if (h.barrelBlocked !== hud.barrelBlocked) {
    hud.barrelBlocked = h.barrelBlocked;
    el.barrelWarning.classList.toggle('show', h.barrelBlocked);
  }
  if (h.winner !== hud.winner) hud.winner = h.winner;
  return h;
}

function decodeShellAudio(v) {
  if (!v) return { active: false, x: 0, y: 0, speed: 0, weapon: 0, kind: 0 };
  return {
    active: true,
    x: Number(v & 1023n), y: Number((v >> 10n) & 1023n), speed: Number((v >> 20n) & 4095n),
    weapon: Number((v >> 32n) & 31n), kind: Number((v >> 37n) & 7n),
  };
}
function decodeFxAudio(v) {
  if (!v) return { active: false, kind: 0, x: 0, y: 0, weapon: 0, timer: 0 };
  return {
    active: true,
    kind: Number(v & 7n), x: Number((v >> 3n) & 1023n), y: Number((v >> 13n) & 1023n),
    weapon: Number((v >> 23n) & 31n), timer: Number((v >> 28n) & 4095n),
  };
}

function updateAudioFrame(h) {
  if (!ex || !handle) return;
  const shell = ex.df_shell_audio ? decodeShellAudio(ex.df_shell_audio(handle)) : { active: false };
  const fx = ex.df_audio_fx ? decodeFxAudio(ex.df_audio_fx(handle)) : { active: false, kind: 0 };
  audio.updateFrame({ shell, fx, wind: h ? h.wind : 0 });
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
  if (el.stageWrap && (el.stageWrap.clientWidth !== lastFitW || el.stageWrap.clientHeight !== lastFitH)) fitStage();
  if (last === 0) { last = now; fpsSince = now; bootAt = now; }
  let dtMs = now - last;
  last = now;
  if (dtMs > 100) dtMs = 100; // tab switch or long stall: do not fast-forward
  // Slow motion only scales wall-clock playback speed; simulation steps stay fixed 120 Hz.
  const slow = !reducedMotion && now < slowUntil;
  acc += dtMs * 1e6 * (slow ? 0.35 : 1);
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
  // Screen shake: small bounded CSS transform of the canvas inside the clipped stage.
  if (settings.shake && !reducedMotion && now < shakeUntil) {
    const k = Math.max(0, (shakeUntil - now) / 230);
    const mag = shakeMag * k;
    const dx = Math.sin(now * 0.061) * mag;
    const dy = Math.cos(now * 0.083) * mag;
    canvas.style.transform = `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px) scale(1.03)`;
    fxStats.shakeFrames++;
  } else if (canvas.style.transform) {
    canvas.style.transform = '';
    if (now >= shakeUntil) shakeMag = 0;
  }
  const h = updateHud();
  updateAudioFrame(h);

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
  // Cosmetic VFX are off by default in the core; the host enables them per settings.
  applyVfxSettings();

  ptr = ex.blood_alloc(BYTES, 16) >>> 0;
  if (!ptr) throw new Error('blood_alloc failed for the pixel buffer');
  textPtr = ex.blood_alloc(256, 1) >>> 0;
  if (!textPtr) throw new Error('blood_alloc failed for the text buffer');
  refreshPixelView();

  wireButtons();
  applyVfxSettings();
  if (motionQuery.addEventListener) {
    motionQuery.addEventListener('change', ev => {
      reducedMotion = !!ev.matches;
      if (reducedMotion) {
        settings.shake = false;
        if (!storedSettings) { settings.flashes = false; settings.reducedParticles = true; }
      } else if (!storedSettings) {
        settings.flashes = true;
        settings.reducedParticles = false;
      }
      applyVfxSettings();
    });
  }
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', releaseHeld);
  window.addEventListener('pointerdown', unlockAudio, { passive: true });
  const refit = () => { fitStage(); requestAnimationFrame(() => fitStage()); setTimeout(() => fitStage(), 60); };
  window.addEventListener('resize', refit);
  if (window.visualViewport && window.visualViewport.addEventListener) window.visualViewport.addEventListener('resize', refit);
  document.addEventListener('fullscreenchange', updateFullscreenUI);
  if (window.ResizeObserver && el.stageWrap) {
    new ResizeObserver(() => fitStage()).observe(el.stageWrap);
  }
  fitStage();
  updateFullscreenUI();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      releaseHeld();
      cancelSoundTest();
      audio.setHidden(true);
    } else {
      audio.setHidden(false);
    }
  });

  syncMixerUI();
  audio.setMusicMode('game');
  updateHud();
  showBanner(0, 0, false);

  // Test/debug hooks only; the game does not depend on them.
  window.dustfall = {
    exports: () => ex,
    handle: () => handle,
    hud: () => ({ ...hud, moves: [...hud.moves], scores: [...hud.scores] }),
    weapons: () => decodeWeapons(ex.df_weapons(handle)),
    weaponInfo,
    fps: () => fpsShown,
    audio: () => audio.debug(),
    audioNames: () => audio.soundNames(),
    audioRender: name => audio.renderOffline(name),
    audioRenderMix: names => audio.renderMixOffline(names),
    audioPlay: name => audio.playNamed(name),
    audioStopAll: () => audio.stopAll(),
    soundTest: () => ({ active: soundTestActive(), index: soundTestIdx, total: soundTestNames.length, label: el.soundTestLabel.textContent, history: [...soundTestHistory] }),
    moveBlock: () => (ex && ex.df_move_block ? Number(ex.df_move_block(handle)) : 0),
    moveReason: () => (el.moveReason ? el.moveReason.textContent : ''),
    fieldPoint: (cx, cy) => fieldPoint(cx, cy),
    layout: () => {
      const stage = el.stage.getBoundingClientRect();
      const canvasRect = canvas.getBoundingClientRect();
      const top = document.querySelector('.topbar').getBoundingClientRect();
      const deck = el.app.querySelector('#deck').getBoundingClientRect();
      return {
        vw: window.innerWidth, vh: window.innerHeight,
        scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight,
        bodyScrollW: document.body.scrollWidth, bodyScrollH: document.body.scrollHeight,
        stage: { x: stage.x, y: stage.y, w: stage.width, h: stage.height, ratio: stage.width / stage.height },
        canvas: { x: canvasRect.x, y: canvasRect.y, w: canvasRect.width, h: canvasRect.height },
        topbar: { x: top.x, y: top.y, w: top.width, h: top.height },
        deck: { x: deck.x, y: deck.y, w: deck.width, h: deck.height },
        overlaps: stage.y < top.y + top.height - 0.5 || stage.y + stage.height > deck.y + 0.5,
        sharp: getComputedStyle(canvas).imageRendering,
      };
    },
    fullscreen: () => ({ active: fullscreenActive(), native: !!document.fullscreenElement, pseudo: pseudoFullscreen(), label: el.fullscreenBtn ? el.fullscreenBtn.textContent : '' }),
    vfx: () => ({
      flags: vfxFlags(), settings: { ...settings }, reducedMotion,
      stats: { ...fxStats }, slowmoActive: performance.now() < slowUntil,
      shakeActive: performance.now() < shakeUntil,
    }),
  };

  requestAnimationFrame(frame);
}

boot().catch(fail);

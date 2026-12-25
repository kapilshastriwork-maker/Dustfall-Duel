// Dustfall Duel audio engine: every sound is synthesized in code with Web Audio
// (no asset files). Pure-PCM buffer synthesis feeds both live playback and
// OfflineAudioContext renders. Sound is cosmetic: it only reacts to core events.

const STORAGE_KEY = 'dustfall-audio-mixer';
const MAX_VOICES = 24;
const WEAPON_NAMES = [
  'Thumper', 'Big Anvil', 'Pinpoint', 'Trident', 'Hailstorm', 'Lantern Rain', 'Skipjack', 'Tumbler',
  'Mole', 'Scoop', 'Mudslinger', 'Spire', 'Cinder Flow', 'Sky Lance', 'Arc Coil', 'Seeker',
  'Shove', 'Vortex', 'Echo', 'Meteor Call',
];
// Presentation sizes matching the weapon blast radii (audio layering only).
const WEAPON_RADIUS = [34, 54, 16, 26, 18, 22, 30, 30, 20, 58, 46, 28, 14, 26, 20, 28, 36, 44, 32, 58];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const panForX = x => clamp((x / 960) * 2 - 1, -0.85, 0.85) * 0.8;

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ------------------------------------------------------- PCM synthesis ------

function toneInto(out, sr, start, dur, f0, f1, amp, wave, decay, opts = {}) {
  const n0 = Math.floor(start * sr);
  const n = Math.max(1, Math.floor(dur * sr));
  const vibHz = opts.vibHz || 0;
  const vib = opts.vib || 0;
  const sweep = opts.sweep !== undefined ? opts.sweep : decay * 1.5;
  const attack = opts.attack !== undefined ? opts.attack : 120;
  const twoPi = Math.PI * 2;
  for (let i = 0; i < n; i++) {
    const idx = n0 + i;
    if (idx < 0 || idx >= out.length) continue;
    const t = i / sr;
    const f = f1 + (f0 - f1) * Math.exp(-t * sweep);
    const vibF = vibHz ? 1 + vib * Math.sin(twoPi * vibHz * t) : 1;
    const ph = twoPi * f * vibF * t;
    let s;
    if (wave === 'triangle') s = (2 / Math.PI) * Math.asin(Math.sin(ph));
    else if (wave === 'square') s = Math.tanh(Math.sin(ph) * 4);
    else if (wave === 'saw') { const u = ph / twoPi; s = (u - Math.floor(u)) * 2 - 1; }
    else s = Math.sin(ph);
    const env = Math.min(1, t * attack + 0.0001) * Math.exp(-t * decay);
    out[idx] += s * env * amp;
  }
}

function noiseInto(out, sr, rng, start, dur, amp, decay, lpCoef, opts = {}) {
  const n0 = Math.floor(start * sr);
  const n = Math.max(1, Math.floor(dur * sr));
  let lp = 0;
  const attack = opts.attack !== undefined ? opts.attack : 140;
  const lp2 = opts.lp2 || 0;
  let lpB = 0;
  for (let i = 0; i < n; i++) {
    const idx = n0 + i;
    const t = i / sr;
    const raw = rng() * 2 - 1;
    lp += lpCoef * (raw - lp);
    let v = lp;
    if (lp2 > 0) { lpB += lp2 * (lp - lpB); v = lpB; }
    const env = Math.min(1, t * attack + 0.0001) * Math.exp(-t * decay);
    if (idx >= 0 && idx < out.length) out[idx] += v * env * amp;
  }
}

function debrisInto(out, sr, rng, start, dur, count, amp) {
  for (let k = 0; k < count; k++) {
    const st = start + rng() * dur;
    const f = 90 + rng() * 520;
    const a = amp * (0.45 + rng() * 0.75);
    toneInto(out, sr, st, 0.025 + rng() * 0.045, f, f * 0.55, a, 'triangle', 42, { sweep: 60 });
    noiseInto(out, sr, rng, st, 0.02, a * 0.8, 60, 0.35);
  }
}

function softClip(out, target = 0.82) {
  let peak = 0;
  for (let i = 0; i < out.length; i++) { out[i] = Math.tanh(out[i] * 1.25); const a = Math.abs(out[i]); if (a > peak) peak = a; }
  if (peak > 0) {
    const k = target / peak;
    for (let i = 0; i < out.length; i++) out[i] *= k;
  }
}

function normalize(out, target = 0.5) {
  let peak = 0;
  for (let i = 0; i < out.length; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a; }
  if (peak > 0) { const k = target / peak; for (let i = 0; i < out.length; i++) out[i] *= k; }
}

// Per-weapon launch recipes: [dur, f0, f1, noise, wave, wobble]
const LAUNCH = [
  [0.22, 150, 75, 0.35, 'sine', 0], [0.36, 95, 42, 0.45, 'sine', 0], [0.10, 1300, 600, 0.2, 'triangle', 0],
  [0.26, 330, 520, 0.15, 'triangle', 0], [0.28, 900, 500, 0.55, 'sine', 0], [0.30, 560, 740, 0.12, 'sine', 0],
  [0.24, 300, 140, 0.2, 'triangle', 1], [0.28, 130, 90, 0.4, 'saw', 0], [0.30, 110, 60, 0.5, 'saw', 0],
  [0.30, 180, 90, 0.6, 'sine', 0], [0.28, 170, 80, 0.5, 'sine', 0], [0.30, 320, 900, 0.12, 'sine', 0],
  [0.32, 240, 120, 0.6, 'saw', 0], [0.30, 900, 260, 0.3, 'square', 0], [0.22, 1100, 350, 0.5, 'square', 0],
  [0.26, 420, 640, 0.1, 'sine', 0], [0.22, 230, 110, 0.55, 'sine', 0], [0.32, 95, 330, 0.4, 'sine', 0],
  [0.34, 520, 760, 0.15, 'sine', 0], [0.40, 75, 48, 0.5, 'sine', 0],
];

function synthLaunch(sr, id) {
  const [dur, f0, f1, noise, wave, wobble] = LAUNCH[id];
  const frames = Math.ceil(dur * sr);
  const out = new Float32Array(frames);
  const rng = makeRng(1000 + id * 37);
  toneInto(out, sr, 0, dur * 0.85, f0, f1, 0.45, wave, 10, { vibHz: wobble ? 18 : 0, vib: wobble ? 0.25 : 0 });
  noiseInto(out, sr, rng, 0, dur * 0.55, noise, 18, 0.18);
  if (id === 3) { toneInto(out, sr, 0.06, 0.12, 520, 700, 0.25, 'triangle', 18); toneInto(out, sr, 0.12, 0.12, 760, 900, 0.22, 'triangle', 20); }
  if (id === 5) { toneInto(out, sr, 0.05, 0.25, 880, 1320, 0.16, 'sine', 12); }
  if (id === 12) { for (let k = 0; k < 4; k++) noiseInto(out, sr, rng, 0.04 + k * 0.05, 0.06, 0.22, 32, 0.6); }
  if (id === 13 || id === 14) { toneInto(out, sr, 0.02, dur * 0.6, 1700, 700, 0.18, 'square', 16); noiseInto(out, sr, rng, 0.03, dur * 0.5, 0.3, 22, 0.5); }
  if (id === 18) { toneInto(out, sr, 0.14, 0.22, 760, 520, 0.2, 'sine', 12); }
  if (id === 8) { debrisInto(out, sr, rng, 0.02, 0.16, 4, 0.1); }
  softClip(out, 0.78);
  return { ch: [out], frames };
}

// Flight loops: [baseFreq, noiseMix, harm2, vibHz, vibDepth, tremHz, tremDepth]
const FLIGHT = [
  [260, 0.15, 0.2, 0, 0, 0, 0], [120, 0.35, 0.4, 0, 0, 0, 0], [900, 0.05, 0.1, 0, 0, 0, 0],
  [330, 0.1, 0.5, 6, 0.05, 4, 0.3], [600, 0.4, 0.2, 7, 0.06, 5, 0.25], [520, 0.1, 0.3, 4, 0.03, 3, 0.2],
  [280, 0.15, 0.5, 5, 0.12, 6, 0.2], [140, 0.45, 0.3, 0, 0, 8, 0.2], [110, 0.5, 0.6, 10, 0.05, 6, 0.3],
  [220, 0.65, 0.1, 0, 0, 3, 0.2], [130, 0.5, 0.3, 0, 0, 4, 0.2], [400, 0.1, 0.4, 4, 0.04, 4, 0.2],
  [300, 0.75, 0.3, 9, 0.08, 7, 0.35], [700, 0.35, 0.6, 12, 0.1, 6, 0.25], [850, 0.55, 0.8, 14, 0.15, 8, 0.4],
  [460, 0.1, 0.3, 5, 0.08, 5, 0.25], [190, 0.5, 0.2, 0, 0, 2, 0.2], [100, 0.35, 0.5, 3, 0.1, 3, 0.35],
  [620, 0.05, 0.4, 4, 0.05, 4, 0.35], [90, 0.55, 0.5, 0, 0, 4, 0.3],
];

function synthFlight(sr, id) {
  const dur = 1.0;
  const frames = sr;
  const out = new Float32Array(frames);
  const [base, noiseMix, harm2, vibHz, vibDepth, tremHz, tremDepth] = FLIGHT[id];
  const rng = makeRng(2000 + id * 53);
  const partials = [];
  for (let k = 0; k < 10; k++) {
    partials.push({ f: Math.max(1, Math.round(70 + rng() * 900)), ph: rng() * Math.PI * 2, a: (0.4 + rng() * 0.6) / 10 });
  }
  const twoPi = Math.PI * 2;
  for (let i = 0; i < frames; i++) {
    const t = i / sr;
    const vibF = vibHz ? 1 + vibDepth * Math.sin(twoPi * vibHz * t) : 1;
    const ph = twoPi * base * vibF * t;
    let s = Math.sin(ph) + harm2 * Math.sin(2 * ph + 0.6) + 0.3 * harm2 * Math.sin(3 * ph + 1.1);
    let nz = 0;
    for (const p of partials) nz += p.a * Math.sin(twoPi * p.f * t + p.ph);
    s += nz * noiseMix * 2.2;
    const trem = tremHz ? 1 + tremDepth * Math.sin(twoPi * tremHz * t) : 1;
    out[i] = s * trem;
  }
  normalize(out, 0.5);
  return { ch: [out], frames };
}

function synthImpact(sr, id) {
  const radius = WEAPON_RADIUS[id];
  const size = Math.min(1, radius / 58);
  const dur = 0.55 + radius * 0.013;
  const frames = Math.ceil(dur * sr);
  const out = new Float32Array(frames);
  const rng = makeRng(5000 + id * 91);
  // Layer 1: low thump sized to the blast.
  const f0 = 115 - 65 * size;
  toneInto(out, sr, 0, dur * 0.8, f0, f0 * 0.42, 0.5 + 0.25 * size, 'sine', 2.8 - 1.0 * size);
  // Layer 2: filtered noise burst.
  noiseInto(out, sr, rng, 0, 0.25 + 0.35 * size, 0.38 + 0.22 * size, 10 - 5 * size, 0.07 + 0.05 * size, { lp2: 0.1 });
  // Layer 3: crack.
  noiseInto(out, sr, rng, 0, 0.07 + 0.04 * size, 0.22 + 0.08 * size, 42, 0.35);
  // Layer 4: debris tail.
  debrisInto(out, sr, rng, 0.05, dur * 0.75, Math.round(6 + radius * 0.3), 0.16);
  // Weapon-specific character layer.
  if (id === 0) toneInto(out, sr, 0, 0.2, 190, 95, 0.14, 'sine', 12);
  if (id === 1) { toneInto(out, sr, 0, dur * 0.9, 40, 30, 0.35, 'sine', 2.2); noiseInto(out, sr, rng, 0.05, 0.6, 0.25, 4, 0.04); }
  if (id === 2) toneInto(out, sr, 0, 0.14, 1500, 900, 0.24, 'triangle', 26);
  if (id === 3) { [520, 660, 820].forEach((f, k) => toneInto(out, sr, 0.02 + k * 0.05, 0.2, f, f * 1.1, 0.16, 'triangle', 16)); }
  if (id === 4) { toneInto(out, sr, 0, 0.2, 1300, 900, 0.16, 'sine', 22); for (let k = 0; k < 6; k++) noiseInto(out, sr, rng, 0.02 + k * 0.04, 0.05, 0.18, 34, 0.7); }
  if (id === 5) { [880, 1175, 1568].forEach((f, k) => toneInto(out, sr, 0.03 + k * 0.06, 0.3, f, f, 0.15, 'sine', 10)); }
  if (id === 6) toneInto(out, sr, 0.02, 0.3, 260, 120, 0.2, 'triangle', 9, { vibHz: 14, vib: 0.2 });
  if (id === 7) noiseInto(out, sr, rng, 0.05, 0.5, 0.24, 6, 0.09, { lp2: 0.08 });
  if (id === 8 || id === 9) { noiseInto(out, sr, rng, 0.02, 0.45, 0.24, 6, 0.12); debrisInto(out, sr, rng, 0.05, 0.4, 10, 0.14); }
  if (id === 10) { toneInto(out, sr, 0, 0.22, 150, 70, 0.22, 'sine', 10); noiseInto(out, sr, rng, 0, 0.3, 0.3, 9, 0.16, { lp2: 0.2 }); }
  if (id === 11) { toneInto(out, sr, 0, 0.35, 900, 1400, 0.16, 'sine', 12); toneInto(out, sr, 0.04, 0.3, 1400, 1900, 0.1, 'sine', 14); }
  if (id === 12) { for (let k = 0; k < 6; k++) noiseInto(out, sr, rng, 0.02 + k * 0.05, 0.08, 0.2, 24, 0.55); noiseInto(out, sr, rng, 0.1, 0.5, 0.16, 5, 0.3); }
  if (id === 13) { toneInto(out, sr, 0, 0.35, 1600, 280, 0.24, 'square', 9); noiseInto(out, sr, rng, 0.02, 0.3, 0.26, 14, 0.5); }
  if (id === 14) { for (let k = 0; k < 4; k++) { toneInto(out, sr, 0.01 + k * 0.035, 0.07, 1100, 380, 0.2, 'square', 30); noiseInto(out, sr, rng, 0.01 + k * 0.035, 0.06, 0.22, 36, 0.65); } }
  if (id === 15) toneInto(out, sr, 0.02, 0.2, 650, 320, 0.15, 'sine', 14);
  if (id === 16) { noiseInto(out, sr, rng, 0, 0.35, 0.32, 7, 0.2, { lp2: 0.2 }); toneInto(out, sr, 0, 0.25, 150, 70, 0.2, 'sine', 8); }
  if (id === 17) { toneInto(out, sr, 0, 0.35, 90, 380, 0.2, 'sine', 7); noiseInto(out, sr, rng, 0.05, 0.4, 0.2, 7, 0.12); }
  if (id === 18) toneInto(out, sr, 0.14, 0.32, 500, 340, 0.18, 'sine', 9, { vibHz: 6, vib: 0.05 });
  if (id === 19) { toneInto(out, sr, 0, dur * 0.9, 46, 30, 0.35, 'sine', 2.0); noiseInto(out, sr, rng, 0.05, 0.7, 0.25, 3.5, 0.05, { lp2: 0.08 }); toneInto(out, sr, 0.12, 0.4, 70, 42, 0.22, 'sine', 5); }
  softClip(out, 0.84);
  return { ch: [out], frames };
}

function synthWarn(sr, kind) {
  const dur = 1.0;
  const frames = sr;
  const out = new Float32Array(frames);
  const rng = makeRng(7000 + kind.length * 17);
  const twoPi = Math.PI * 2;
  if (kind === 'beam') {
    for (let i = 0; i < frames; i++) {
      const t = i / sr;
      const ph = twoPi * 180 * t;
      const s = Math.tanh(Math.sin(ph) * 3) * 0.5 + 0.3 * Math.sin(ph * 2) + 0.2 * Math.sin(twoPi * 720 * t);
      const trem = 0.75 + 0.25 * Math.sin(twoPi * 8 * t);
      out[i] = s * trem;
    }
  } else if (kind === 'meteor') {
    for (let i = 0; i < frames; i++) {
      const t = i / sr;
      const s = Math.sin(twoPi * 55 * t) + 0.5 * Math.sin(twoPi * 110 * t + 0.4) + 0.35 * Math.sin(twoPi * 165 * t + 1.1);
      const trem = 0.7 + 0.3 * Math.sin(twoPi * 5 * t);
      out[i] = s * trem;
    }
    noiseInto(out, sr, rng, 0, 1.0, 0.6, 0, 0.08, { attack: 2000, lp2: 0.05 });
  } else if (kind === 'vortex') {
    for (let i = 0; i < frames; i++) {
      const t = i / sr;
      const s = Math.sin(twoPi * 70 * t) + 0.5 * Math.sin(twoPi * 140 * t + 0.7) + 0.25 * Math.sin(twoPi * 210 * t);
      const trem = 0.65 + 0.35 * Math.sin(twoPi * 3 * t);
      out[i] = s * trem;
    }
  } else { // echo
    for (let i = 0; i < frames; i++) {
      const t = i / sr;
      const pulse = Math.pow(0.5 + 0.5 * Math.sin(twoPi * 6 * t), 2);
      const s = Math.sin(twoPi * 480 * t) + 0.4 * Math.sin(twoPi * 720 * t);
      out[i] = s * pulse;
    }
  }
  normalize(out, 0.42);
  return { ch: [out], frames };
}

function synthWind(sr) {
  // 4 s seamless filtered-noise loop (crossfades the last 0.5 s into the start).
  const dur = 4.0, xf = 0.5;
  const frames = Math.floor(dur * sr);
  const n = frames + Math.floor(xf * sr);
  const tmp = new Float32Array(n);
  const rng = makeRng(9001);
  let lp = 0, lp2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const raw = rng() * 2 - 1;
    const coef = 0.012 + 0.01 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 0.17 * t));
    lp += coef * (raw - lp);
    lp2 += 0.08 * (lp - lp2);
    tmp[i] = lp2 * 3.2 + lp * 0.35;
  }
  const out = new Float32Array(frames);
  const xfN = Math.floor(xf * sr);
  for (let i = 0; i < frames; i++) out[i] = tmp[i];
  for (let i = 0; i < xfN; i++) {
    const w = i / xfN;
    out[i] = tmp[i] * w + tmp[frames + i] * (1 - w);
  }
  normalize(out, 0.45);
  return { ch: [out], frames };
}

function synthOneShot(sr, key) {
  const rng = makeRng(key.length * 313 + 17);
  let dur = 0.2;
  if (key === 'MOVE') dur = 0.18;
  else if (key === 'HIT') dur = 0.5;
  else if (key === 'LOW') dur = 0.13;
  else if (key === 'DIRT') dur = 0.95;
  else if (key === 'THUD') dur = 0.26;
  else if (key === 'CLICK') dur = 0.06;
  else if (key === 'TURN') dur = 0.38;
  else if (key === 'MAP') dur = 0.48;
  else if (key === 'WIN') dur = 1.45;
  else if (key === 'DRAW') dur = 0.95;
  const frames = Math.ceil(dur * sr);
  const out = new Float32Array(frames);
  if (key === 'MOVE') {
    toneInto(out, sr, 0, 0.15, 70, 95, 0.4, 'saw', 8, { vibHz: 24, vib: 0.15 });
    noiseInto(out, sr, rng, 0, 0.14, 0.35, 14, 0.2);
    for (let k = 0; k < 4; k++) toneInto(out, sr, 0.02 + k * 0.035, 0.025, 300 + k * 40, 200, 0.16, 'triangle', 40);
  } else if (key === 'HIT') {
    toneInto(out, sr, 0, 0.4, 180, 150, 0.3, 'triangle', 10);
    toneInto(out, sr, 0, 0.35, 320, 290, 0.22, 'sine', 12);
    toneInto(out, sr, 0, 0.3, 510, 470, 0.16, 'sine', 16);
    noiseInto(out, sr, rng, 0, 0.08, 0.35, 40, 0.4);
    toneInto(out, sr, 0, 0.25, 95, 55, 0.35, 'sine', 9);
  } else if (key === 'LOW') {
    toneInto(out, sr, 0, 0.1, 230, 170, 0.4, 'sine', 20);
    noiseInto(out, sr, rng, 0, 0.04, 0.12, 50, 0.4);
  } else if (key === 'DIRT') {
    noiseInto(out, sr, rng, 0, 0.85, 0.5, 3.2, 0.06, { lp2: 0.08, attack: 30 });
    debrisInto(out, sr, rng, 0.05, 0.75, 26, 0.15);
    toneInto(out, sr, 0, 0.4, 70, 45, 0.2, 'sine', 5);
  } else if (key === 'THUD') {
    toneInto(out, sr, 0, 0.22, 85, 50, 0.4, 'sine', 14);
    noiseInto(out, sr, rng, 0, 0.16, 0.22, 18, 0.1);
  } else if (key === 'CLICK') {
    toneInto(out, sr, 0, 0.05, 950, 700, 0.35, 'sine', 50);
    noiseInto(out, sr, rng, 0, 0.02, 0.12, 80, 0.5);
  } else if (key === 'TURN') {
    toneInto(out, sr, 0, 0.22, 523, 523, 0.28, 'sine', 10);
    toneInto(out, sr, 0.11, 0.24, 659, 659, 0.25, 'sine', 10);
    toneInto(out, sr, 0.11, 0.24, 1318, 1318, 0.08, 'sine', 14);
  } else if (key === 'MAP') {
    noiseInto(out, sr, rng, 0, 0.4, 0.35, 6, 0.15, { lp2: 0.15 });
    toneInto(out, sr, 0.05, 0.3, 330, 440, 0.18, 'sine', 9);
  } else if (key === 'WIN') {
    const notes = [[523.25, 0.0], [659.25, 0.2], [783.99, 0.4], [1046.5, 0.64]];
    for (const [f, st] of notes) {
      toneInto(out, sr, st, 0.75, f, f, 0.3, 'triangle', 4.5);
      toneInto(out, sr, st, 0.75, f * 2, f * 2, 0.1, 'sine', 5.5);
    }
  } else if (key === 'DRAW') {
    toneInto(out, sr, 0, 0.8, 440, 440, 0.28, 'sine', 4);
    toneInto(out, sr, 0.12, 0.75, 523.25, 523.25, 0.22, 'sine', 4);
  }
  softClip(out, 0.78);
  return { ch: [out], frames };
}

// Short original generative music loops (procedural, seeded, wrapped seamlessly).
function synthMusic(sr, mode) {
  const isGame = mode === 'game';
  const dur = isGame ? 8.0 : 6.0;
  const frames = Math.floor(dur * sr);
  const L = new Float32Array(frames);
  const R = new Float32Array(frames);
  const rng = makeRng(isGame ? 0xD057A11 : 0x5EEDBEEF);
  const bpm = 120;
  const beat = 60 / bpm;
  const bars = Math.round(dur / (4 * beat));
  const roots = isGame ? [110, 87.31, 130.81, 98.0] : [130.81, 98.0, 110];
  const scales = isGame ? [0, 3, 5, 7, 10, 12] : [0, 2, 4, 7, 9, 12];
  const addNote = (startSec, lenSec, freq, amp, wave, pan, decay, attack = 30) => {
    const n0 = Math.floor(startSec * sr);
    const n = Math.floor(lenSec * sr);
    const twoPi = Math.PI * 2;
    const gl = Math.cos((pan + 1) * Math.PI / 4);
    const gr = Math.sin((pan + 1) * Math.PI / 4);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const ph = twoPi * freq * t;
      let s;
      if (wave === 'triangle') s = (2 / Math.PI) * Math.asin(Math.sin(ph));
      else if (wave === 'sine') s = Math.sin(ph);
      else s = Math.sin(ph) + 0.3 * Math.sin(2 * ph);
      const env = Math.min(1, t * attack + 0.001) * Math.exp(-t * decay);
      const v = s * env * amp;
      const idx = ((n0 + i) % frames + frames) % frames;
      L[idx] += v * gl;
      R[idx] += v * gr;
    }
  };
  for (let bar = 0; bar < bars; bar++) {
    const root = roots[bar % roots.length];
    const barStart = bar * 4 * beat;
    // Pad chord: root, fifth, minor/major third.
    const third = isGame ? 3 : 4;
    for (const [semis, amp] of [[0, 0.12], [7, 0.09], [12 + third, 0.08]]) {
      addNote(barStart, 4 * beat, root * Math.pow(2, semis / 12), amp, 'sine', (semis - 6) / 18, 0.7, 12);
    }
    // Bass pulse on beats 1 and 3.
    addNote(barStart, beat * 1.4, root / 2, 0.22, 'triangle', 0, 3.0, 40);
    addNote(barStart + 2 * beat, beat * 1.4, root / 2, 0.18, 'triangle', 0, 3.0, 40);
    // Generative arpeggio in 8th notes from the scale.
    for (let step = 0; step < 8; step++) {
      if (rng() < (isGame ? 0.28 : 0.18)) continue;
      const deg = Math.floor(rng() * scales.length);
      const semis = scales[deg];
      const octave = rng() < 0.25 ? 2 : 1;
      const freq = root * 2 * Math.pow(2, semis / 12) * octave;
      const pan = step % 2 === 0 ? -0.35 : 0.35;
      addNote(barStart + step * 0.5 * beat, beat * 0.6, freq, isGame ? 0.09 : 0.10, 'triangle', pan, 6.0, 60);
    }
  }
  // Normalize stereo loop to a quiet bed (mixer keeps music below effects).
  let peak = 0;
  for (let i = 0; i < frames; i++) { const a = Math.max(Math.abs(L[i]), Math.abs(R[i])); if (a > peak) peak = a; }
  if (peak > 0) {
    const k = 0.55 / peak;
    for (let i = 0; i < frames; i++) { L[i] *= k; R[i] *= k; }
  }
  return { ch: [L, R], frames };
}

const pcmCache = new Map();
function getPcm(key, sr) {
  const id = `${sr}:${key}`;
  let p = pcmCache.get(id);
  if (p) return p;
  if (key.startsWith('L:')) p = synthLaunch(sr, Number(key.slice(2)));
  else if (key.startsWith('F:')) p = synthFlight(sr, Number(key.slice(2)));
  else if (key.startsWith('I:')) p = synthImpact(sr, Number(key.slice(2)));
  else if (key.startsWith('WARN:')) p = synthWarn(sr, key.slice(5));
  else if (key === 'WIND') p = synthWind(sr);
  else if (key === 'MUSIC_GAME') p = synthMusic(sr, 'game');
  else if (key === 'MUSIC_RESULT') p = synthMusic(sr, 'result');
  else p = synthOneShot(sr, key);
  pcmCache.set(id, p);
  return p;
}

const bufferCache = new WeakMap();
function getBuffer(c, key) {
  let m = bufferCache.get(c);
  if (!m) { m = new Map(); bufferCache.set(c, m); }
  let b = m.get(key);
  if (b) return b;
  const p = getPcm(key, c.sampleRate);
  b = c.createBuffer(p.ch.length, p.frames, c.sampleRate);
  for (let i = 0; i < p.ch.length; i++) b.getChannelData(i).set(p.ch[i]);
  m.set(key, b);
  return b;
}

// ------------------------------------------------------ name mapping --------

const EXTRA_SOUNDS = [
  'Sky Lance warning', 'Meteor Call warning', 'Vortex warning', 'Echo warning',
  'Tank move', 'Tank hit', 'Low score', 'Dirt settle', 'Settle thud', 'Wind ambience',
  'UI click', 'Turn change', 'New map', 'Win fanfare', 'Draw chord',
  'Music gameplay', 'Music results',
];
const EXTRA_KEYS = {
  'Sky Lance warning': 'WARN:beam', 'Meteor Call warning': 'WARN:meteor', 'Vortex warning': 'WARN:vortex', 'Echo warning': 'WARN:echo',
  'Tank move': 'MOVE', 'Tank hit': 'HIT', 'Low score': 'LOW', 'Dirt settle': 'DIRT', 'Settle thud': 'THUD',
  'Wind ambience': 'WIND', 'UI click': 'CLICK', 'Turn change': 'TURN', 'New map': 'MAP',
  'Win fanfare': 'WIN', 'Draw chord': 'DRAW', 'Music gameplay': 'MUSIC_GAME', 'Music results': 'MUSIC_RESULT',
};

function allSoundNames() {
  const list = [];
  for (let i = 0; i < 20; i++) {
    list.push(`${WEAPON_NAMES[i]} launch`, `${WEAPON_NAMES[i]} flight`, `${WEAPON_NAMES[i]} impact`);
  }
  for (const n of EXTRA_SOUNDS) list.push(n);
  return list;
}

function keyForName(name) {
  const sp = name.lastIndexOf(' ');
  const tail = name.slice(sp + 1);
  if (tail === 'launch' || tail === 'flight' || tail === 'impact') {
    const id = WEAPON_NAMES.indexOf(name.slice(0, sp));
    if (id >= 0) return (tail === 'launch' ? 'L:' : tail === 'flight' ? 'F:' : 'I:') + id;
  }
  return EXTRA_KEYS[name] || 'CLICK';
}
const LOOP_KEYS = new Set(['WIND', 'MUSIC_GAME', 'MUSIC_RESULT']);
const isLoopKey = key => key.startsWith('F:') || key.startsWith('WARN:') || LOOP_KEYS.has(key);

// ----------------------------------------------------------- live engine ----

function loadMixer() {
  const def = { master: 0.8, music: 0.45, sfx: 0.85, muted: false };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (typeof s.master === 'number') def.master = clamp(s.master, 0, 1);
      if (typeof s.music === 'number') def.music = clamp(s.music, 0, 1);
      if (typeof s.sfx === 'number') def.sfx = clamp(s.sfx, 0, 1);
      if (typeof s.muted === 'boolean') def.muted = s.muted;
    }
  } catch {}
  return def;
}

export function createAudio() {
  let ctx = null;
  let masterGain = null, limiter = null, sfxGain = null, musicVolGain = null, duckGain = null;
  let windVoice = null, flightVoice = null, fxVoice = null, musicVoice = null;
  let desiredMusic = 'game';
  let hiddenFlag = false;
  let mixer = loadMixer();
  let windLevel = 0;
  let sfxEpoch = 0;
  const activeVoices = new Set();
  const stats = { created: 0, peak: 0, musicModes: 0, ducks: 0 };
  const played = { thump: 0, boom: 0, fanfare: 0 };
  const weaponsPlayed = {};

  const panner = (dest) => {
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = 0;
      p.connect(dest);
      return p;
    }
    const g = ctx.createGain();
    g.connect(dest);
    return g;
  };
  const setPan = (node, pan) => { if (node && node.pan && typeof node.pan.value === 'number') node.pan.value = clamp(pan, -1, 1); };
  const now = () => ctx.currentTime;

  function applyMixer(smooth = true) {
    if (!ctx) return;
    const t = now();
    const m = mixer.muted ? 0 : mixer.master;
    const set = (param, v) => {
      if (smooth) { try { param.cancelScheduledValues(t); param.setTargetAtTime(v, t, 0.03); } catch { param.value = v; } }
      else param.value = v;
    };
    set(masterGain.gain, m);
    set(sfxGain.gain, mixer.sfx);
    set(musicVolGain.gain, mixer.music);
  }

  function buildGraph() {
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 8;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.16;
    limiter.connect(ctx.destination);
    masterGain = ctx.createGain();
    masterGain.gain.value = 1;
    masterGain.connect(limiter);
    sfxGain = ctx.createGain();
    sfxGain.gain.value = mixer.sfx;
    sfxGain.connect(masterGain);
    musicVolGain = ctx.createGain();
    musicVolGain.gain.value = mixer.music;
    duckGain = ctx.createGain();
    duckGain.gain.value = 1;
    musicVolGain.connect(duckGain);
    duckGain.connect(masterGain);
    applyMixer(false);
  }

  function cleanupVoice(v) {
    if (!v || v.done) return;
    v.done = true;
    activeVoices.delete(v);
    try { v.src.onended = null; } catch {}
    try { v.src.stop(); } catch {}
    try { v.src.disconnect(); } catch {}
    try { v.gain.disconnect(); } catch {}
    try { v.pan.disconnect(); } catch {}
  }

  function trackVoice(src, gain, pan) {
    stats.created++;
    const v = { src, gain, pan, done: false };
    activeVoices.add(v);
    if (activeVoices.size > stats.peak) stats.peak = activeVoices.size;
    src.onended = () => cleanupVoice(v);
    return v;
  }

  function enforceVoiceLimit() {
    while (activeVoices.size >= MAX_VOICES) {
      const oldest = activeVoices.values().next().value;
      if (!oldest) break;
      cleanupVoice(oldest);
    }
  }

  function playKey(key, opts = {}) {
    if (!ctx || hiddenFlag) return;
    if (ctx.state === 'suspended') {
      // Unlock can resolve a tick after the first gesture; replay once running,
      // unless stopAll/stopSfx canceled it while waiting.
      const epoch = sfxEpoch;
      ctx.resume().then(() => { if (ctx.state === 'running' && !hiddenFlag && epoch === sfxEpoch) playKey(key, opts); }).catch(() => {});
      return;
    }
    if (ctx.state !== 'running') return;
    const buffer = getBuffer(ctx, key);
    enforceVoiceLimit();
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const pitch = opts.rate !== undefined ? opts.rate : 1;
    src.playbackRate.value = pitch * (1 + (Math.random() - 0.5) * 0.04);
    const g = ctx.createGain();
    g.gain.value = opts.gain !== undefined ? opts.gain : 0.7;
    const p = panner(sfxGain);
    setPan(p, opts.pan !== undefined ? opts.pan : 0);
    src.connect(g); g.connect(p);
    trackVoice(src, g, p);
    const excerpt = opts.excerpt;
    if (excerpt && excerpt < buffer.duration) src.start(now(), 0, excerpt);
    else src.start(now());
    played[key] = (played[key] || 0) + 1;
  }

  function startLoopVoice(slot, key, dest) {
    if (!ctx || ctx.state !== 'running') return null;
    const src = ctx.createBufferSource();
    src.buffer = getBuffer(ctx, key);
    src.loop = true;
    const g = ctx.createGain();
    g.gain.value = 0;
    const p = panner(dest);
    src.connect(g); g.connect(p);
    src.start(now());
    return { src, gain: g, pan: p, key, done: false };
  }

  function stopLoopVoice(v) {
    if (!v || v.done) return;
    v.done = true;
    try { v.src.stop(); } catch {}
    try { v.src.disconnect(); } catch {}
    try { v.gain.disconnect(); } catch {}
    try { v.pan.disconnect(); } catch {}
  }

  function ensureBeds() {
    if (!ctx || ctx.state !== 'running' || hiddenFlag) return;
    if (!windVoice) {
      windVoice = startLoopVoice('wind', 'WIND', sfxGain);
      if (windVoice) {
        windVoice.gain.gain.value = 0.035 + windLevel * 0.09;
        setPan(windVoice.pan, windLevel * 0.25);
      }
    }
    if (!musicVoice) {
      const key = desiredMusic === 'results' ? 'MUSIC_RESULT' : 'MUSIC_GAME';
      musicVoice = startLoopVoice('music', key, musicVolGain);
      if (musicVoice) musicVoice.gain.gain.value = 0.9;
    }
  }

  function restartMusic() {
    if (musicVoice) { stopLoopVoice(musicVoice); musicVoice = null; }
    if (ctx && ctx.state === 'running' && !hiddenFlag) ensureBeds();
  }

  function unlock() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC();
      buildGraph();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    ensureBeds();
    return true;
  }

  function stopSfx() {
    sfxEpoch++;
    for (const v of [...activeVoices]) cleanupVoice(v);
    if (flightVoice) { stopLoopVoice(flightVoice); flightVoice = null; }
    if (fxVoice) { stopLoopVoice(fxVoice); fxVoice = null; }
  }

  function stopAll() {
    stopSfx();
    if (musicVoice) { stopLoopVoice(musicVoice); musicVoice = null; }
    if (windVoice) { stopLoopVoice(windVoice); windVoice = null; }
    if (duckGain) { try { duckGain.gain.cancelScheduledValues(now()); duckGain.gain.value = 1; } catch {} }
  }

  function setHidden(hidden) {
    hiddenFlag = !!hidden;
    if (!ctx) return;
    if (hidden) { ctx.suspend().catch(() => {}); }
    else { ctx.resume().then(() => ensureBeds()).catch(() => {}); }
  }

  function setMusicMode(mode) {
    desiredMusic = mode === 'results' ? 'results' : 'game';
    if (!ctx) return;
    if (!musicVoice || musicVoice.key !== (desiredMusic === 'results' ? 'MUSIC_RESULT' : 'MUSIC_GAME')) restartMusic();
  }

  function duckMusic(strength = 0.5, hold = 0.18) {
    if (!ctx || !duckGain || ctx.state !== 'running') return;
    const t = now();
    try {
      duckGain.gain.cancelScheduledValues(t);
      duckGain.gain.setTargetAtTime(strength, t, 0.015);
      duckGain.gain.setTargetAtTime(1, t + hold, 0.22);
      stats.ducks++;
    } catch {}
  }

  // ---- event sounds ----
  function weaponLaunch(id, x, power) {
    const key = `L:${clamp(id | 0, 0, 19)}`;
    played.thump = (played.thump || 0) + 1;
    playKey(key, { gain: 0.72, pan: panForX(x), rate: 0.96 + (power || 0) / 1250 });
  }
  function weaponImpact(id, x, y, radius) {
    const w = clamp(id | 0, 0, 19);
    weaponsPlayed[w] = (weaponsPlayed[w] || 0) + 1;
    played.boom = (played.boom || 0) + 1;
    playKey(`I:${w}`, { gain: 0.92, pan: panForX(x), rate: 1 });
    const r = radius || WEAPON_RADIUS[w] || 30;
    if (r >= 40) duckMusic(r >= 54 ? 0.32 : 0.45, r >= 54 ? 0.26 : 0.18);
  }
  function tankHit(points, x) {
    if (points < 25) playKey('LOW', { gain: 0.65, pan: panForX(x), rate: 0.95 + points / 500 });
    else playKey('HIT', { gain: clamp(0.5 + points / 220, 0.55, 1.0), pan: panForX(x), rate: 0.96 + points / 900 });
  }
  function dirt(cells) {
    playKey('DIRT', { gain: clamp(0.35 + cells / 4500, 0.35, 0.9), pan: 0, rate: 0.92 + Math.min(0.2, cells / 20000) });
  }
  function settleEnd() { playKey('THUD', { gain: 0.42, pan: 0 }); }
  function turnChange(player) { playKey('TURN', { gain: 0.5, pan: 0, rate: player === 1 ? 0.92 : 1.06 }); }
  function newMap() { playKey('MAP', { gain: 0.5, pan: 0 }); }
  function uiClick() { playKey('CLICK', { gain: 0.32, pan: 0 }); }
  function tankMove(x, soft) { playKey('MOVE', { gain: soft ? 0.3 : 0.45, pan: panForX(x || 0), rate: soft ? 1.12 : 0.96 }); }
  function matchEnd(winner) {
    if (winner === 3) playKey('DRAW', { gain: 0.72, pan: 0 });
    else { played.fanfare = (played.fanfare || 0) + 1; playKey('WIN', { gain: 0.78, pan: 0 }); }
    setMusicMode('results');
  }

  function updateFrame(info = {}) {
    if (!ctx || ctx.state !== 'running' || hiddenFlag) return;
    ensureBeds();
    // Wind ambience follows wind strength/direction.
    const wind = clamp(info.wind || 0, -40, 40);
    const target = Math.min(1, Math.abs(wind) / 40);
    windLevel += (target - windLevel) * 0.06;
    if (windVoice) {
      const t = now();
      try {
        windVoice.gain.gain.setTargetAtTime(0.025 + windLevel * 0.11, t, 0.12);
        windVoice.src.playbackRate.setTargetAtTime(0.85 + windLevel * 0.4, t, 0.12);
      } catch {}
      setPan(windVoice.pan, clamp(wind / 40, -1, 1) * 0.28);
    }
    // Shell flight voice follows speed and screen x.
    const shell = info.shell;
    if (shell && shell.active && shell.speed > 25) {
      const key = `F:${shell.weapon}`;
      if (!flightVoice || flightVoice.key !== key) {
        if (flightVoice) stopLoopVoice(flightVoice);
        flightVoice = startLoopVoice('flight', key, sfxGain);
      }
      if (flightVoice) {
        const sp = clamp(shell.speed, 0, 1200);
        const rate = clamp(0.45 + (sp / 900) * 1.15, 0.45, 1.9);
        const gain = 0.025 + Math.min(1, sp / 700) * 0.095;
        try {
          flightVoice.src.playbackRate.setTargetAtTime(rate, now(), 0.02);
          flightVoice.gain.gain.setTargetAtTime(gain, now(), 0.03);
        } catch {}
        setPan(flightVoice.pan, panForX(shell.x) * 0.85);
      }
    } else if (flightVoice) {
      stopLoopVoice(flightVoice);
      flightVoice = null;
    }
    // Delayed-effect warning voice (beam charge, meteor fall, vortex hum, echo pulse).
    const fx = info.fx;
    const warnKind = fx && fx.kind ? fx.kind : 0;
    let warnKey = null;
    if (warnKind === 3) warnKey = 'WARN:beam';
    else if (warnKind === 2) warnKey = 'WARN:meteor';
    else if (warnKind === 4) warnKey = 'WARN:vortex';
    else if (warnKind === 1) warnKey = 'WARN:echo';
    if (warnKey) {
      if (!fxVoice || fxVoice.key !== warnKey) {
        if (fxVoice) stopLoopVoice(fxVoice);
        fxVoice = startLoopVoice('fx', warnKey, sfxGain);
      }
      if (fxVoice) {
        let progress = 0.5;
        if (warnKind === 3) progress = 1 - clamp(fx.timer, 0, 80) / 80;
        else if (warnKind === 2) progress = 1 - clamp(fx.timer, 0, 120) / 120;
        else if (warnKind === 4) progress = 1 - clamp(fx.timer, 0, 24) / 24;
        else if (warnKind === 1) progress = 1 - clamp(fx.timer, 0, 30) / 30;
        let rate = 1, gain = 0.06;
        if (warnKind === 3) { rate = 0.8 + progress * 1.2; gain = 0.04 + progress * 0.09; }
        else if (warnKind === 2) { rate = 0.7 + progress * 0.8; gain = 0.05 + progress * 0.11; }
        else if (warnKind === 4) { rate = 0.8 + progress * 0.55; gain = 0.05 + progress * 0.06; }
        else if (warnKind === 1) { rate = 1; gain = 0.045; }
        try {
          fxVoice.src.playbackRate.setTargetAtTime(rate, now(), 0.04);
          fxVoice.gain.gain.setTargetAtTime(gain, now(), 0.05);
        } catch {}
        setPan(fxVoice.pan, panForX(fx.x || 0) * 0.7);
      }
    } else if (fxVoice) {
      stopLoopVoice(fxVoice);
      fxVoice = null;
    }
  }

  function playNamed(name) {
    const key = keyForName(name);
    const loop = isLoopKey(key);
    const gain = key.startsWith('I:') ? 0.78 : key.startsWith('L:') ? 0.65 : key.startsWith('F:') ? 0.55 : key.startsWith('WARN:') ? 0.65 : key.startsWith('MUSIC') ? 0.55 : 0.6;
    playKey(key, { gain, pan: 0, rate: 1, excerpt: loop ? (key.startsWith('MUSIC') ? 0.75 : 0.5) : undefined });
  }

  function setMixer(partial) {
    if (!partial) return getMixer();
    if (typeof partial.master === 'number') mixer.master = clamp(partial.master, 0, 1);
    if (typeof partial.music === 'number') mixer.music = clamp(partial.music, 0, 1);
    if (typeof partial.sfx === 'number') mixer.sfx = clamp(partial.sfx, 0, 1);
    if (typeof partial.muted === 'boolean') mixer.muted = partial.muted;
    applyMixer(true);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(mixer)); } catch {}
    return getMixer();
  }
  function getMixer() { return { ...mixer }; }

  function debug() {
    const persistentNodes = ctx ? 5 : 0;
    const loopNodes = (windVoice ? 3 : 0) + (flightVoice ? 3 : 0) + (fxVoice ? 3 : 0) + (musicVoice ? 3 : 0);
    const sfxNodes = activeVoices.size * 3;
    return {
      hasContext: !!ctx, state: ctx ? ctx.state : 'none', mixer: getMixer(), musicMode: desiredMusic,
      voices: activeVoices.size + (windVoice ? 1 : 0) + (flightVoice ? 1 : 0) + (fxVoice ? 1 : 0) + (musicVoice ? 1 : 0),
      sfxVoices: activeVoices.size, peakVoices: stats.peak, createdVoices: stats.created,
      liveNodes: persistentNodes + loopNodes + sfxNodes, persistentNodes,
      musicNodes: musicVoice ? 3 : 0, ambienceNodes: windVoice ? 3 : 0,
      flight: flightVoice ? flightVoice.key : '', fx: fxVoice ? fxVoice.key : '',
      ducks: stats.ducks, played: { ...played }, weapons: { ...weaponsPlayed },
      buffersCached: pcmCache.size,
    };
  }

  // ---- offline rendering (OfflineAudioContext) ----
  async function renderOffline(name) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) throw new Error('OfflineAudioContext unavailable');
    const key = keyForName(name);
    const sr = 48000;
    const pcm = getPcm(key, sr);
    const seconds = Math.max(0.1, pcm.frames / sr + 0.12);
    const frames = Math.ceil(seconds * sr);
    const oc = new OAC(2, frames, sr);
    const lim = oc.createDynamicsCompressor();
    lim.threshold.value = -10; lim.knee.value = 8; lim.ratio.value = 20; lim.attack.value = 0.003; lim.release.value = 0.16;
    lim.connect(oc.destination);
    const m = oc.createGain(); m.gain.value = mixer.muted ? 0 : mixer.master; m.connect(lim);
    const bus = oc.createGain(); bus.gain.value = mixer.sfx; bus.connect(m);
    const src = oc.createBufferSource();
    src.buffer = getBuffer(oc, key);
    const g = oc.createGain();
    g.gain.value = key.startsWith('I:') ? 0.92 : 0.7;
    src.connect(g); g.connect(bus);
    src.start(0);
    const rendered = await oc.startRendering();
    let peak = 0, sum = 0, clip = 0, n = 0;
    for (let c = 0; c < rendered.numberOfChannels; c++) {
      const data = rendered.getChannelData(c);
      for (let i = 0; i < data.length; i++) {
        const v = data[i]; const a = Math.abs(v);
        if (a > peak) peak = a;
        if (a >= 0.999) clip++;
        sum += v * v; n++;
      }
    }
    const rms = Math.sqrt(sum / Math.max(1, n));
    return { name, key, seconds: +(pcm.frames / sr).toFixed(2), peak: +peak.toFixed(4), rms: +rms.toFixed(5), clipping: clip, silent: rms < 0.0005 };
  }

  async function renderMixOffline(names) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) throw new Error('OfflineAudioContext unavailable');
    const sr = 48000;
    let maxFrames = sr * 2;
    for (const name of names) {
      const pcm = getPcm(keyForName(name), sr);
      if (pcm.frames > maxFrames) maxFrames = pcm.frames;
    }
    const frames = maxFrames + Math.floor(0.3 * sr);
    const oc = new OAC(2, frames, sr);
    const lim = oc.createDynamicsCompressor();
    lim.threshold.value = -10; lim.knee.value = 8; lim.ratio.value = 20; lim.attack.value = 0.003; lim.release.value = 0.16;
    lim.connect(oc.destination);
    const m = oc.createGain(); m.gain.value = mixer.muted ? 0 : mixer.master; m.connect(lim);
    const bus = oc.createGain(); bus.gain.value = mixer.sfx; bus.connect(m);
    names.forEach((name, i) => {
      const key = keyForName(name);
      const src = oc.createBufferSource();
      src.buffer = getBuffer(oc, key);
      const g = oc.createGain();
      g.gain.value = key.startsWith('I:') ? 0.92 : 0.7;
      src.connect(g); g.connect(bus);
      src.start(i * 0.01);
    });
    const rendered = await oc.startRendering();
    let peak = 0, sum = 0, clip = 0, n = 0;
    for (let c = 0; c < rendered.numberOfChannels; c++) {
      const data = rendered.getChannelData(c);
      for (let i = 0; i < data.length; i++) {
        const v = data[i]; const a = Math.abs(v);
        if (a > peak) peak = a;
        if (a >= 0.999) clip++;
        sum += v * v; n++;
      }
    }
    const rms = Math.sqrt(sum / Math.max(1, n));
    return { count: names.length, peak: +peak.toFixed(4), rms: +rms.toFixed(5), clipping: clip, silent: rms < 0.0005 };
  }

  return {
    unlock, stopAll, stopSfx, setHidden, setMusicMode, setMixer, getMixer,
    weaponLaunch, weaponImpact, tankHit, dirt, settleEnd, turnChange, newMap, uiClick, tankMove, matchEnd,
    duckMusic, updateFrame, playNamed, soundNames: allSoundNames, debug,
    renderOffline, renderMixOffline,
  };
}

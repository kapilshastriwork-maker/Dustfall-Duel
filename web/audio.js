// Synthesized sound effects for Dustfall Duel (Web Audio, zero assets).
// Everything is generated from noise and sine sweeps; nothing is sampled or licensed.
// Each weapon id 0..19 has its own launch pitch and explosion recipe.

export function createAudio() {
  let ctx = null;
  let master = null;
  let buffers = null;
  const weaponBuffers = new Map();
  const played = { thump: 0, boom: 0, whoosh: 0, chime: 0, rumble: 0, fanfare: 0 };
  const weaponsPlayed = {};
  const activeVoices = new Set();
  const voiceStats = { created: 0, peak: 0 };

  // Per-weapon launch pitch multiplier (0..19).
  const LAUNCH_RATE = [
    0.94, 0.72, 1.32, 1.08, 1.22, 1.42, 1.12, 0.86,
    0.8, 0.76, 0.7, 1.02, 1.18, 1.5, 1.26, 1.34,
    0.9, 0.82, 1.06, 0.68,
  ];

  // Explosion recipes: [f0, f1, decay, noise, crack, seconds, pulses, wobbleHz].
  // f0/f1 are the start/end sub tone in Hz, noise is the low-pass amount,
  // crack is the noise crack decay, pulses repeat the hit (multi-blast weapons).
  const RECIPES = [
    [34, 102, 2.6, 0.09, 38, 1.35, 1, 0],   // 0 Thumper
    [24, 70, 1.9, 0.06, 30, 1.9, 1, 0],     // 1 Big Anvil
    [180, 620, 9.0, 0.25, 60, 0.45, 1, 0],  // 2 Pinpoint
    [150, 300, 5.0, 0.12, 46, 0.9, 3, 0],   // 3 Trident
    [90, 240, 7.0, 0.35, 55, 1.1, 8, 0],    // 4 Hailstorm
    [320, 520, 4.0, 0.10, 30, 1.3, 6, 3],   // 5 Lantern Rain
    [120, 260, 4.5, 0.14, 42, 1.1, 4, 0],   // 6 Skipjack
    [70, 110, 2.2, 0.20, 20, 1.5, 1, 8],    // 7 Tumbler
    [60, 140, 3.2, 0.40, 24, 1.2, 1, 0],    // 8 Mole
    [50, 90, 2.4, 0.30, 18, 1.4, 1, 0],     // 9 Scoop
    [40, 75, 2.8, 0.45, 16, 1.3, 1, 0],     // 10 Mudslinger
    [110, 420, 3.5, 0.18, 34, 1.2, 1, 0],   // 11 Spire
    [200, 90, 2.6, 0.50, 22, 1.6, 3, 5],    // 12 Cinder Flow
    [900, 180, 8.0, 0.20, 70, 0.7, 1, 0],   // 13 Sky Lance
    [600, 260, 10, 0.45, 90, 0.6, 2, 18],   // 14 Arc Coil
    [260, 420, 5.0, 0.12, 40, 0.8, 1, 14],  // 15 Seeker
    [45, 160, 6.0, 0.30, 50, 0.6, 1, 0],    // 16 Shove
    [400, 50, 2.2, 0.30, 12, 1.7, 1, 9],    // 17 Vortex
    [80, 160, 4.0, 0.15, 35, 1.3, 2, 0],    // 18 Echo
    [28, 48, 1.6, 0.50, 14, 2.2, 1, 3],     // 19 Meteor Call
  ];

  function boomBuffer(c, seconds = 1.35) {
    const sr = c.sampleRate, n = Math.floor(sr * seconds);
    const buf = c.createBuffer(1, n, sr), d = buf.getChannelData(0);
    let seed = 0x1B873593, lp = 0, lp2 = 0;
    for (let i = 0; i < n; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = (seed / 4294967296) * 2 - 1;
      const t = i / sr;
      // Low rumble: two cascaded one-pole low-passes over noise.
      lp += 0.09 * (noise - lp);
      lp2 += 0.05 * (lp - lp2);
      const body = Math.exp(-t * 3.4);
      const sub = Math.sin(2 * Math.PI * (34 + 68 * Math.exp(-t * 4.2)) * t) * Math.exp(-t * 2.6);
      const crack = noise * Math.exp(-t * 38) * 0.5;
      d[i] = Math.tanh((lp2 * 2.6 + lp * 0.8 + crack) * body + sub * 0.95);
    }
    return buf;
  }

  function weaponBoomBuffer(c, id) {
    const [f0, f1, decay, noiseAmt, crack, seconds, pulses, wobble] = RECIPES[id] || RECIPES[0];
    const sr = c.sampleRate, n = Math.floor(sr * seconds);
    const buf = c.createBuffer(1, n, sr), d = buf.getChannelData(0);
    let seed = (0x9E3779B9 ^ Math.imul(id + 1, 0x45D9F3B)) >>> 0, lp = 0;
    const spacing = pulses > 1 ? (seconds * 0.55) / pulses : 0;
    const pulseGain = 1 / Math.sqrt(pulses);
    const twoPi = Math.PI * 2;
    for (let i = 0; i < n; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = (seed / 4294967296) * 2 - 1;
      const t = i / sr;
      lp += noiseAmt * (noise - lp);
      let s = 0;
      for (let p = 0; p < pulses; p++) {
        const u = t - p * spacing;
        if (u < 0) continue;
        const env = Math.min(1, u * 160) * Math.exp(-u * decay);
        const phase = f1 * u + ((f0 - f1) * (1 - Math.exp(-u * decay))) / decay;
        const wob = wobble > 0 ? 1 + 0.07 * Math.sin(twoPi * wobble * u) : 1;
        const tone = Math.sin(twoPi * phase * wob);
        const ck = noise * Math.exp(-u * crack) * 0.45;
        s += (tone + lp * 1.6 * Math.exp(-u * decay * 0.7) + ck) * env;
      }
      d[i] = Math.tanh(s * pulseGain * 1.15);
    }
    return buf;
  }

  function thumpBuffer(c, seconds = 0.24) {
    const sr = c.sampleRate, n = Math.floor(sr * seconds);
    const buf = c.createBuffer(1, n, sr), d = buf.getChannelData(0);
    let seed = 0x2545F491, lp = 0;
    for (let i = 0; i < n; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = (seed / 4294967296) * 2 - 1;
      const t = i / sr;
      const freq = 58 + 130 * Math.exp(-t * 28);
      const env = Math.exp(-t * 18);
      lp += 0.25 * (noise - lp);
      d[i] = Math.tanh((Math.sin(2 * Math.PI * freq * t) * 0.9 + lp * 0.5) * env);
    }
    return buf;
  }

  function whooshBuffer(c, seconds = 0.42) {
    const sr = c.sampleRate, n = Math.floor(sr * seconds);
    const buf = c.createBuffer(1, n, sr), d = buf.getChannelData(0);
    let seed = 0x9E3779B9, lp = 0;
    for (let i = 0; i < n; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = (seed / 4294967296) * 2 - 1;
      const t = i / (n - 1);
      // Filter opens then closes: a quick "map unfolding" sweep.
      const a = 0.04 + 0.22 * Math.sin(Math.PI * t);
      lp += a * (noise - lp);
      const env = Math.sin(Math.PI * t) ** 1.4;
      d[i] = lp * env * 1.6;
    }
    return buf;
  }

  function rumbleBuffer(c, seconds = 0.7) {
    const sr = c.sampleRate, n = Math.floor(sr * seconds);
    const buf = c.createBuffer(1, n, sr), d = buf.getChannelData(0);
    let seed = 0x7F4A7C15, lp = 0, lp2 = 0;
    for (let i = 0; i < n; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = (seed / 4294967296) * 2 - 1;
      const t = i / sr;
      lp += 0.045 * (noise - lp);
      lp2 += 0.08 * (lp - lp2);
      // Slow wobble so it reads as sliding earth rather than a flat hiss.
      const env = Math.min(1, t * 14) * Math.exp(-t * 3.2) * (0.75 + 0.25 * Math.sin(2 * Math.PI * 13 * t));
      d[i] = Math.tanh(lp2 * 5.5 * env);
    }
    return buf;
  }

  function chimeBuffer(c, seconds = 0.6) {
    const sr = c.sampleRate, n = Math.floor(sr * seconds);
    const buf = c.createBuffer(1, n, sr), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const env = Math.exp(-t * 7.5);
      const a = Math.sin(2 * Math.PI * 880 * t);
      const b = Math.sin(2 * Math.PI * 1320 * t) * 0.55;
      const c3 = Math.sin(2 * Math.PI * 1760 * t) * 0.25 * Math.exp(-t * 16);
      d[i] = Math.tanh((a + b + c3) * env * 0.8);
    }
    return buf;
  }

  function fanfareBuffer(c, seconds = 1.15) {
    const sr = c.sampleRate, n = Math.floor(sr * seconds);
    const buf = c.createBuffer(1, n, sr), d = buf.getChannelData(0);
    const notes = [[523.25, 0.0], [659.25, 0.17], [783.99, 0.34], [1046.5, 0.56]];
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      let s = 0;
      for (const [freq, start] of notes) {
        if (t >= start) {
          const u = t - start;
          const env = Math.min(1, u * 90) * Math.exp(-u * 4.2);
          s += (Math.sin(2 * Math.PI * freq * u) + 0.35 * Math.sin(4 * Math.PI * freq * u)) * env;
        }
      }
      d[i] = Math.tanh(s * 0.45);
    }
    return buf;
  }

  function makeBuffers(c) {
    return {
      boom: boomBuffer(c), thump: thumpBuffer(c), whoosh: whooshBuffer(c),
      rumble: rumbleBuffer(c), chime: chimeBuffer(c), fanfare: fanfareBuffer(c),
    };
  }

  /// Call from a user gesture (keydown / pointerdown). Safe to call repeatedly.
  function unlock() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.knee.value = 14;
      comp.ratio.value = 8;
      comp.attack.value = 0.003;
      comp.release.value = 0.22;
      master = ctx.createGain();
      master.gain.value = 0.85;
      master.connect(comp);
      comp.connect(ctx.destination);
      buffers = makeBuffers(ctx);
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return true;
  }

  // Tracks one voice and disconnects both nodes as soon as it finishes (or is stopped).
  function startVoice(src, gain) {
    voiceStats.created++;
    const voice = { src, gain, done: false };
    const finish = () => {
      if (voice.done) return;
      voice.done = true;
      activeVoices.delete(voice);
      try { src.onended = null; } catch {}
      try { src.disconnect(); } catch {}
      try { gain.disconnect(); } catch {}
    };
    voice.finish = finish;
    activeVoices.add(voice);
    if (activeVoices.size > voiceStats.peak) voiceStats.peak = activeVoices.size;
    src.onended = finish;
    src.start();
    return voice;
  }

  function play(name, gain, rate) {
    if (!ctx || ctx.state !== 'running') return;
    const src = ctx.createBufferSource();
    src.buffer = buffers[name];
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    g.connect(master);
    startVoice(src, g);
    played[name]++;
  }

  function playWeaponBoom(id) {
    if (!ctx || ctx.state !== 'running') return;
    const w = id >= 0 && id < 20 ? id : 0;
    let buf = weaponBuffers.get(w);
    if (!buf) { buf = weaponBoomBuffer(ctx, w); weaponBuffers.set(w, buf); }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 0.97 + Math.random() * 0.06;
    const g = ctx.createGain();
    g.gain.value = 0.9;
    src.connect(g);
    g.connect(master);
    startVoice(src, g);
    played.boom++;
    weaponsPlayed[w] = (weaponsPlayed[w] || 0) + 1;
  }

  /// Stops every active voice immediately and disconnects its nodes.
  function stopAll() {
    for (const v of [...activeVoices]) {
      try { v.src.stop(); } catch {}
      v.finish();
    }
  }

  /// Reacts to core events:
  /// 1 Fired (c = power | weapon<<8), 2 Exploded (c = weapon), 3 NewMap,
  /// 4 TankHit (score), 6 Dirt, 7 MatchEnd.
  function onEvent(code, a, b, c) {
    if (code === 1) {
      const w = (c >> 8) & 0xFF;
      play('thump', 0.6, LAUNCH_RATE[w] || 1);
    } else if (code === 2) playWeaponBoom(c & 0xFF);
    else if (code === 3) play('whoosh', 0.5, 0.95 + Math.random() * 0.1);
    else if (code === 4) play('chime', 0.5, 0.96 + Math.random() * 0.08);
    else if (code === 6) play('rumble', 0.7, 0.92 + Math.random() * 0.12);
    else if (code === 7) play('fanfare', 0.65, 1);
  }

  function debug() {
    return {
      hasContext: !!ctx, state: ctx ? ctx.state : 'none', played: { ...played }, weapons: { ...weaponsPlayed },
      voices: activeVoices.size, peakVoices: voiceStats.peak, createdVoices: voiceStats.created,
    };
  }

  return { unlock, onEvent, debug, stopAll };
}

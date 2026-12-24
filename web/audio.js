// Synthesized sound effects for Dustfall Duel (Web Audio, zero assets).
// Everything is generated from noise and sine sweeps; nothing is sampled or licensed.

export function createAudio() {
  let ctx = null;
  let master = null;
  let buffers = null;
  const played = { thump: 0, boom: 0, whoosh: 0, chime: 0, rumble: 0, fanfare: 0 };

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

  function play(name, gain, rate) {
    if (!ctx || ctx.state !== 'running') return;
    const src = ctx.createBufferSource();
    src.buffer = buffers[name];
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    g.connect(master);
    src.start();
    played[name]++;
  }

  /// Reacts to core events:
  /// 1 Fired, 2 Exploded, 3 NewMap, 4 TankHit (score), 6 Dirt, 7 MatchEnd.
  function onEvent(code) {
    if (code === 1) play('thump', 0.6, 0.94 + Math.random() * 0.12);
    else if (code === 2) play('boom', 0.95, 0.93 + Math.random() * 0.14);
    else if (code === 3) play('whoosh', 0.5, 0.95 + Math.random() * 0.1);
    else if (code === 4) play('chime', 0.5, 0.96 + Math.random() * 0.08);
    else if (code === 6) play('rumble', 0.7, 0.92 + Math.random() * 0.12);
    else if (code === 7) play('fanfare', 0.65, 1);
  }

  function debug() {
    return { hasContext: !!ctx, state: ctx ? ctx.state : 'none', played: { ...played } };
  }

  return { unlock, onEvent, debug };
}

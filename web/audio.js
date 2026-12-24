// Synthesized sound effects for Dustfall Duel (Web Audio, zero assets).
// Everything is generated from noise and sine sweeps; nothing is sampled or licensed.

export function createAudio() {
  let ctx = null;
  let master = null;
  let buffers = null;
  const played = { thump: 0, boom: 0, whoosh: 0 };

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

  function makeBuffers(c) {
    return { boom: boomBuffer(c), thump: thumpBuffer(c), whoosh: whooshBuffer(c) };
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

  /// Reacts to core events: 1 Fired, 2 Exploded, 3 NewMap.
  function onEvent(code) {
    if (code === 1) play('thump', 0.6, 0.94 + Math.random() * 0.12);
    else if (code === 2) play('boom', 0.95, 0.93 + Math.random() * 0.14);
    else if (code === 3) play('whoosh', 0.5, 0.95 + Math.random() * 0.1);
  }

  function debug() {
    return { hasContext: !!ctx, state: ctx ? ctx.state : 'none', played: { ...played } };
  }

  return { unlock, onEvent, debug };
}

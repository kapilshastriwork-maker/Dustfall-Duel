// Capability test host: loads the Blood Wasm module and exercises pixel upload,
// additive particles, keyboard/pointer input and Web Audio synthesis.

const W = 960, H = 600, BYTES = W * H * 4;
const canvas = document.getElementById('view');
const stage = document.getElementById('stage');
const statusEl = document.getElementById('status');
const outEl = document.getElementById('out');
const ctx2d = canvas.getContext('2d', { alpha: false });

let ex = null;          // Wasm exports
let ptr = 0;            // Blood-owned RGBA buffer
let rgba = null;        // Uint8ClampedArray view over Wasm memory
let image = null;       // ImageData over the same memory (no copy)
let gl = null, glTex = null, glProg = null;
let raf = 0, active = null;

function setStatus(s) { statusEl.textContent = s; }
function show(label, value) { outEl.textContent = label + '\n' + JSON.stringify(value, null, 2); }

// ---------------------------------------------------------------- input ----
const input = {
  keydowns: 0, keyups: 0, keys: {}, lastKey: '',
  pointerdowns: 0, pointermoves: 0, pointerups: 0, lastX: 0, lastY: 0,
};
window.addEventListener('keydown', e => {
  if (e.repeat) return;
  input.keydowns++; input.keys[e.key] = true; input.lastKey = e.key;
  if (e.key === ' ' || e.key.startsWith('Arrow')) e.preventDefault();
  refreshInput();
});
window.addEventListener('keyup', e => {
  input.keyups++; input.keys[e.key] = false;
  refreshInput();
});
stage.addEventListener('pointerdown', e => {
  input.pointerdowns++; input.lastX = e.clientX; input.lastY = e.clientY;
  refreshInput();
});
window.addEventListener('pointermove', e => {
  input.pointermoves++; input.lastX = e.clientX; input.lastY = e.clientY;
});
window.addEventListener('pointerup', e => {
  input.pointerups++;
  refreshInput();
});
function refreshInput() {
  setStatus(`keys down: ${Object.keys(input.keys).filter(k => input.keys[k]).join(' ') || '—'} · last: ${input.lastKey || '—'} · pointer (${Math.round(input.lastX)}, ${Math.round(input.lastY)})`);
}

// --------------------------------------------------------------- audio -----
let audioCtx = null;

// Original boom: decaying low sine thump + filtered noise burst, saturated.
function boomBuffer(ctx, seconds = 1.2) {
  const sr = ctx.sampleRate, n = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(1, n, sr), d = buf.getChannelData(0);
  let seed = 0x2545F491, lp = 0;
  for (let i = 0; i < n; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = (seed / 4294967296) * 2 - 1;
    const t = i / sr;
    const env = Math.exp(-t * 4.2);
    const freq = 38 + 95 * Math.exp(-t * 3.5);
    const thump = Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 3.0);
    lp += 0.18 * (noise - lp);
    d[i] = Math.tanh((lp * 0.55 + thump * 0.85) * env);
  }
  return buf;
}

async function audioTest() {
  const res = { hasAudioContext: typeof AudioContext !== 'undefined' };
  const offline = new OfflineAudioContext(1, 44100, 44100);
  const src = offline.createBufferSource();
  src.buffer = boomBuffer(offline, 1.0);
  src.connect(offline.destination);
  src.start();
  const rendered = await offline.startRendering();
  const data = rendered.getChannelData(0);
  let peak = 0, sum = 0;
  for (const s of data) { const a = Math.abs(s); if (a > peak) peak = a; sum += s * s; }
  res.offlineSamples = data.length;
  res.offlinePeak = +peak.toFixed(4);
  res.offlineRms = +Math.sqrt(sum / data.length).toFixed(4);
  if (!audioCtx) audioCtx = new AudioContext();
  if (audioCtx.state !== 'running') { try { await audioCtx.resume(); } catch {} }
  const t0 = audioCtx.currentTime;
  await new Promise(r => setTimeout(r, 350));
  res.state = audioCtx.state;
  res.sampleRate = audioCtx.sampleRate;
  res.clockAdvancedSec = +(audioCtx.currentTime - t0).toFixed(3);
  return res;
}

function playBoom() {
  if (!audioCtx) audioCtx = new AudioContext();
  if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
  const src = audioCtx.createBufferSource();
  src.buffer = boomBuffer(audioCtx, 1.2);
  const g = audioCtx.createGain();
  g.gain.value = 0.8;
  src.connect(g).connect(audioCtx.destination);
  src.start();
  return { played: true, state: audioCtx.state };
}

// ----------------------------------------------------------- particles -----
const P_COUNT = 1500;
const particles = new Float32Array(P_COUNT * 6); // x, y, vx, vy, life, maxLife
const sprites = [];
let pSeed = 0x9E3779B9;
function rand() { pSeed = (Math.imul(pSeed, 1664525) + 1013904223) >>> 0; return pSeed / 4294967296; }
function makeSprites() {
  const colors = [[80, 220, 255], [255, 90, 200], [255, 200, 90], [150, 120, 255]];
  for (const [r, g, b] of colors) {
    const c = document.createElement('canvas'); c.width = c.height = 48;
    const x = c.getContext('2d');
    const grad = x.createRadialGradient(24, 24, 0, 24, 24, 24);
    grad.addColorStop(0, `rgba(${r},${g},${b},1)`);
    grad.addColorStop(0.35, `rgba(${r},${g},${b},0.45)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    x.fillStyle = grad; x.fillRect(0, 0, 48, 48);
    sprites.push(c);
  }
}
function spawn(i) {
  const o = i * 6;
  particles[o] = 480 + (rand() - 0.5) * 80;
  particles[o + 1] = 300 + (rand() - 0.5) * 80;
  const a = rand() * Math.PI * 2, sp = 40 + rand() * 220;
  particles[o + 2] = Math.cos(a) * sp;
  particles[o + 3] = Math.sin(a) * sp - 60;
  particles[o + 4] = 0;
  particles[o + 5] = 0.8 + rand() * 1.6;
}
function initParticles() { makeSprites(); for (let i = 0; i < P_COUNT; i++) { spawn(i); particles[i * 6 + 4] = rand() * particles[i * 6 + 5]; } }
function drawParticles(dt) {
  ctx2d.globalCompositeOperation = 'source-over';
  ctx2d.fillStyle = '#070616';
  ctx2d.fillRect(0, 0, W, H);
  ctx2d.globalCompositeOperation = 'lighter';
  for (let i = 0; i < P_COUNT; i++) {
    const o = i * 6;
    particles[o + 4] += dt;
    if (particles[o + 4] >= particles[o + 5]) { spawn(i); continue; }
    particles[o + 3] += 140 * dt;
    particles[o] += particles[o + 2] * dt;
    particles[o + 1] += particles[o + 3] * dt;
    const k = 1 - particles[o + 4] / particles[o + 5];
    const size = 10 + 34 * k;
    ctx2d.globalAlpha = Math.min(1, k * 1.4);
    ctx2d.drawImage(sprites[i & 3], particles[o] - size / 2, particles[o + 1] - size / 2, size, size);
  }
  ctx2d.globalAlpha = 1;
  ctx2d.globalCompositeOperation = 'source-over';
}
function additiveCheck() {
  // Two overlapping flat rectangles under 'lighter': the overlap must equal the sum.
  const c = document.createElement('canvas'); c.width = c.height = 96;
  const x = c.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, 96, 96);
  x.globalCompositeOperation = 'lighter';
  x.fillStyle = 'rgb(90, 60, 30)';
  x.fillRect(6, 20, 50, 50);
  x.fillRect(36, 20, 50, 50);
  const px = (a, b) => Array.from(x.getImageData(a, b, 1, 1).data.slice(0, 3));
  const left = px(20, 45), right = px(80, 45), mid = px(50, 45);
  const lum = p => p[0] + p[1] + p[2];
  return { left, mid, right, additive: lum(mid) > Math.max(lum(left), lum(right)) && mid[0] === Math.min(255, left[0] + right[0]) };
}

// ----------------------------------------------------------- pixel paths ---
// A canvas can only ever have one context kind, so the WebGL path uses its own canvas.
let glCanvas = null;
function setupGL() {
  if (gl) return true;
  glCanvas = document.createElement('canvas');
  glCanvas.width = W; glCanvas.height = H;
  glCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:none';
  stage.appendChild(glCanvas);
  gl = glCanvas.getContext('webgl2') || glCanvas.getContext('webgl');
  if (!gl) return false;
  const vs = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vs, 'attribute vec2 p; varying vec2 uv; void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }');
  gl.compileShader(vs);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fs, 'precision mediump float; varying vec2 uv; uniform sampler2D tex; void main(){ gl_FragColor = texture2D(tex, vec2(uv.x, 1.0 - uv.y)); }');
  gl.compileShader(fs);
  glProg = gl.createProgram();
  gl.attachShader(glProg, vs); gl.attachShader(glProg, fs); gl.linkProgram(glProg);
  gl.useProgram(glProg);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(glProg, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  glTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, glTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  return true;
}
function glInfo() {
  if (!setupGL()) return { webgl: false };
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return { webgl: true, version: gl.getParameter(gl.VERSION), renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
}

function stats(a) {
  const sorted = [...a].sort((x, y) => x - y);
  const q = p => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] || 0;
  const sum = a.reduce((s, v) => s + v, 0);
  return { avg: +(sum / (a.length || 1)).toFixed(2), p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), max: +(sorted[sorted.length - 1] || 0).toFixed(2) };
}

function runAnimation(mode, seconds) {
  return new Promise(resolve => {
    if (active) { active.stop = true; cancelAnimationFrame(raf); }
    const token = { stop: false, mode };
    active = token;
    if (mode === 'pixelgl') { setupGL(); }
    if (glCanvas) glCanvas.style.display = mode === 'pixelgl' ? 'block' : 'none';
    canvas.style.visibility = mode === 'pixelgl' ? 'hidden' : 'visible';
    if (mode === 'pixel2d') { ctx2d.globalCompositeOperation = 'source-over'; }
    const work = [], intervals = [];
    let frames = 0, start = 0, last = 0, tick = 0;
    function finish() {
      if (active === token) active = null;
      const elapsed = last - start;
      const intervals20 = intervals.filter(v => v > 20).length;
      resolve({
        mode, frames, seconds: +(elapsed / 1000).toFixed(3),
        fps: +(frames / (elapsed / 1000)).toFixed(1),
        workMs: stats(work), frameIntervalMs: stats(intervals),
        framesOver20ms: intervals20, workOver16_7ms: work.filter(v => v > 16.7).length,
      });
    }
    function step(now) {
      try {
        if (token.stop) { finish(); return; }
        if (start === 0) { start = now; last = now; }
        const t0 = performance.now();
        if (mode === 'pixel2d') {
          ex.cap_fill_pixels(ptr, BYTES, W, H, tick);
          ctx2d.putImageData(image, 0, 0);
        } else if (mode === 'pixelgl') {
          if (!gl) throw new Error('WebGL unavailable');
          ex.cap_fill_pixels(ptr, BYTES, W, H, tick);
          gl.viewport(0, 0, W, H);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        } else if (mode === 'particles') {
          drawParticles(tick === 0 ? 0.016 : Math.min(0.05, (now - last) / 1000));
        }
        const t1 = performance.now();
        if (tick > 0) { work.push(t1 - t0); intervals.push(now - last); }
        last = now; frames++; tick++;
        if (now - start >= seconds * 1000) { finish(); return; }
        raf = requestAnimationFrame(step);
      } catch (err) {
        if (active === token) active = null;
        resolve({ mode, error: String(err && err.stack || err) });
      }
    }
    raf = requestAnimationFrame(step);
  });
}

function stop() { if (active) { active.stop = true; cancelAnimationFrame(raf); } return { stopped: true }; }

async function boot() {
  const bytes = await (await fetch('cap.wasm')).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  ex = instance.exports;
  ex.__wasm_call_ctors?.();
  ptr = ex.blood_alloc(BYTES, 16) >>> 0;
  rgba = new Uint8ClampedArray(ex.memory.buffer, ptr, BYTES);
  image = new ImageData(rgba, W, H);
  setStatus('ready: cap.wasm loaded (' + bytes.byteLength + ' bytes)');
  outEl.textContent = 'Wasm exports: ' + Object.keys(ex).join(', ');
  initParticles();
}

// Public API used by run-cdp.mjs (and the buttons).
const ready = boot().catch(err => { setStatus('failed: ' + err.message); console.error(err); throw err; });

window.cap = {
  ready,
  async hello() {
    await ready;
    const p = ex.blood_alloc(64, 1) >>> 0;
    const n = ex.cap_greeting(p, 64);
    const text = new TextDecoder().decode(new Uint8Array(ex.memory.buffer, p, n));
    ex.blood_free(p, 64);
    return { answer: ex.cap_answer(), add: ex.cap_add(20, 22), greeting: text, greetingLen: n };
  },
  pixel2d: async (s = 4) => { await ready; return runAnimation('pixel2d', s); },
  pixelgl: async (s = 4) => { await ready; return runAnimation('pixelgl', s); },
  particles: async (s = 4) => { await ready; return runAnimation('particles', s); },
  additiveCheck: async () => { await ready; return additiveCheck(); },
  glInfo,
  inputState: () => ({ ...input, keys: { ...input.keys } }),
  audioTest: async () => { await ready; return audioTest(); },
  playBoom: async () => { await ready; return playBoom(); },
  stop,
};

document.getElementById('btn-pixel2d').onclick = () => window.cap.pixel2d(5).then(m => show('pixel2d', m));
document.getElementById('btn-pixelgl').onclick = () => window.cap.pixelgl(5).then(m => show('pixelgl', m));
document.getElementById('btn-particles').onclick = () => window.cap.particles(5).then(m => show('particles', m));
document.getElementById('btn-boom').onclick = () => window.cap.playBoom().then(m => show('boom', m));
document.getElementById('btn-stop').onclick = () => stop();

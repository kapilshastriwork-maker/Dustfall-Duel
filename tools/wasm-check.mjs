// Runs the key simulation checks against the real Wasm build in Node, catching any
// VM/Wasm differences. The expected numbers are asserted by the VM tests in tests/.
// Usage: node tools/wasm-check.mjs [--build]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWasm } from './build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wasmPath = path.join(root, 'web', 'dustfall.wasm');
if (process.argv.includes('--build') || !fs.existsSync(wasmPath)) buildWasm();

const bytes = fs.readFileSync(wasmPath);
const mod = new WebAssembly.Module(bytes);
const imports = WebAssembly.Module.imports(mod);
const instance = new WebAssembly.Instance(mod, {});
const e = instance.exports;
if (e.__wasm_call_ctors) e.__wasm_call_ctors();

const u64 = v => BigInt.asUintN(64, v);
const hex = v => '0x' + u64(v).toString(16).toUpperCase().padStart(16, '0');
const FP = 65536n;
const FRAME_BYTES = 960 * 600 * 4;

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
};
const phaseOf = h => (e.df_hud(h) >> 16) & 3;
const hudOf = h => { const v = e.df_hud(h); return { angle: v & 255, power: (v >> 8) & 255, phase: (v >> 16) & 3 }; };
const debugOf = h => { const d = e.df_debug(h); return { phase: Number(d & 3n), x: Number((d >> 2n) & 1023n), y: Number((d >> 12n) & 1023n), crater: Number((d >> 22n) & 65535n) }; };
const drain = h => { const ev = []; let x; while ((x = e.df_pop_event(h)) !== 0) ev.push(x); return ev; };
const stepUntilAiming = (h, max = 4000) => { let n = 0; while (phaseOf(h) !== 0 && n < max) { e.df_step(h, 1); n++; } return n; };
// df_step caps a single call at 32 steps; the host calls it once per animation frame.
const advance = (h, n) => { while (n > 0) { const k = Math.min(n, 32); e.df_step(h, k); n -= k; } };

// 1. Module shape.
check('wasm module has zero imports', imports.length === 0, imports.map(i => i.module + '.' + i.name).join(', '));
const required = ['df_new', 'df_free', 'df_input', 'df_step', 'df_pop_event', 'df_hud', 'df_render', 'df_terrain_hash', 'df_debug', 'df_debug_solid', 'df_test_scenario', 'blood_alloc', 'blood_free'];
const missing = required.filter(n => typeof e[n] !== 'function');
check('wasm exports the full df_* ABI', missing.length === 0, missing.length ? 'missing ' + missing.join(',') : `${required.length} exports, ${bytes.length} bytes`);

// 2. Same seed -> same terrain; known hash matches the VM test for Game.new(1234).
{
  const a = e.df_new(1234n), b = e.df_new(1234n), c = e.df_new(1235n);
  const ha = u64(e.df_terrain_hash(a)), hb = u64(e.df_terrain_hash(b)), hc = u64(e.df_terrain_hash(c));
  check('same seed gives the same terrain (Wasm)', ha === hb, hex(ha));
  check('seed 1234 terrain hash matches the VM test', ha === 0x99E35D67926372FDn, hex(ha));
  check('different seed gives different terrain (Wasm)', ha !== hc, hex(hc));
  check('new game starts at angle 45, power 70, aiming', JSON.stringify(hudOf(a)) === JSON.stringify({ angle: 45, power: 70, phase: 0 }), JSON.stringify(hudOf(a)));
  e.df_free(a); e.df_free(b); e.df_free(c);
}

// 3. Known shot: scenario 0 (flat ground, angle 45, power 60) lands at (634, 450) and digs 1847 px.
{
  const h = e.df_new(1234n), ref = e.df_new(1234n);
  e.df_test_scenario(h, 0); e.df_test_scenario(ref, 0);
  const fired = e.df_input(h, 5, true);
  const evFire = drain(h);
  const steps = stepUntilAiming(h);
  const dbg = debugOf(h);
  const evBlast = drain(h);
  check('scenario 0 fires one shell and emits Fired', !!fired && JSON.stringify(evFire) === '[1]', JSON.stringify(evFire));
  check('known shot lands where expected (Wasm)', dbg.x === 634 && dbg.y === 450, `impact (${dbg.x}, ${dbg.y}) after ${steps} steps`);
  check('known shot takes 202 steps (VM reference)', steps === 202, String(steps));
  check('known shot crater matches VM (1847 px)', dbg.crater === 1847, String(dbg.crater));
  check('explosion emits Exploded and returns to aiming', JSON.stringify(evBlast) === '[2]' && phaseOf(h) === 0, JSON.stringify(evBlast));

  // Explosion removes only pixels inside its radius: compare the fired game with a fresh scenario 0.
  const r = 34, cx = dbg.x, cy = dbg.y;
  let mismatches = 0, removed = 0, added = 0;
  for (let y = cy - r - 2; y <= cy + r + 2; y++) {
    for (let x = cx - r - 2; x <= cx + r + 2; x++) {
      const before = e.df_debug_solid(ref, x, y), after = e.df_debug_solid(h, x, y);
      const dx = x - cx, dy = y - cy;
      const inside = dx * dx + dy * dy <= r * r;
      if (before && !after) { removed++; if (!inside) mismatches++; }
      if (!before && after) { added++; mismatches++; }
      if (before === after && inside && y >= 450) mismatches++;
    }
  }
  let outsideChanged = 0;
  for (let y = 0; y < 600; y += 7) {
    for (let x = 0; x < 960; x += 11) {
      if (x >= cx - r - 2 && x <= cx + r + 2 && y >= cy - r - 2 && y <= cy + r + 2) continue;
      if (e.df_debug_solid(ref, x, y) !== e.df_debug_solid(h, x, y)) outsideChanged++;
    }
  }
  check('explosion removes only pixels inside its radius (Wasm)', mismatches === 0 && added === 0 && outsideChanged === 0 && removed === dbg.crater,
    `removed ${removed}, added ${added}, mismatches ${mismatches}, outside changed ${outsideChanged}`);
  e.df_free(h); e.df_free(ref);
}

// 4. Fast shell cannot tunnel: scenario 1 (1 px wall at x = 300, 800 px/s = 6.67 px per step).
{
  const h = e.df_new(1234n);
  e.df_test_scenario(h, 1);
  const hud = hudOf(h);
  const fired = e.df_input(h, 5, true);
  const steps = stepUntilAiming(h);
  const dbg = debugOf(h);
  const ev = drain(h);
  check('scenario 1 sets angle 0, power 100', hud.angle === 0 && hud.power === 100, JSON.stringify(hud));
  check('fast shell hits the 1 px wall instead of tunneling (Wasm)', !!fired && dbg.x === 300 && dbg.y === 443 && steps === 81, `impact (${dbg.x}, ${dbg.y}) after ${steps} steps`);
  check('wall crater matches VM (1417 px) and events are Fired, Exploded', dbg.crater === 1417 && JSON.stringify(ev) === '[1,2]', `crater ${dbg.crater}, events ${JSON.stringify(ev)}`);
  check('wall above and below the crater still stands', e.df_debug_solid(h, 300, 100) && e.df_debug_solid(h, 300, 500) && !e.df_debug_solid(h, 300, 443));
  e.df_free(h);
}

// 5. Input: held keys change aim/power at 60 units/s with clamps.
{
  const h = e.df_new(7n);
  e.df_test_scenario(h, 0);
  e.df_input(h, 2, true); advance(h, 20); e.df_input(h, 2, false);
  const a1 = hudOf(h).angle;
  e.df_input(h, 3, true); advance(h, 100); e.df_input(h, 3, false);
  const p1 = hudOf(h).power;
  e.df_input(h, 4, true); advance(h, 200); e.df_input(h, 4, false);
  const p2 = hudOf(h).power;
  e.df_input(h, 1, true); advance(h, 200); e.df_input(h, 1, false);
  const a2 = hudOf(h).angle;
  check('held aim/power keys change HUD values with clamps (Wasm)', a1 === 55 && p1 === 100 && p2 === 0 && a2 === 0, `angle ${a1}, power ${p1}->${p2}, angle ${a2}`);
  e.df_free(h);
}

// 6. New map (R): fresh terrain, event 3, default aim, handles free cleanly.
{
  const h = e.df_new(99n);
  const h0 = u64(e.df_terrain_hash(h));
  const ok = e.df_input(h, 6, true);
  const ev = drain(h);
  const h1 = u64(e.df_terrain_hash(h));
  const hud = hudOf(h);
  check('new map regenerates terrain and emits NewMap (Wasm)', !!ok && ev.includes(3) && h1 !== h0 && hud.angle === 45 && hud.power === 70, `${hex(h0)} -> ${hex(h1)}`);
  check('df_free releases a handle', !!e.df_free(h));
}

// 7. Renderer: full RGBA frame, sky pixel, timing.
{
  const h = e.df_new(1234n);
  e.df_test_scenario(h, 0);
  const ptr = e.blood_alloc(FRAME_BYTES, 16) >>> 0;
  const ret = e.df_render(h, ptr, FRAME_BYTES);
  const px = new Uint8Array(e.memory.buffer, ptr, FRAME_BYTES);
  const topLeft = [px[0], px[1], px[2], px[3]];
  let alphaOk = true, nonBlack = 0;
  for (let i = 0; i < FRAME_BYTES; i += 4) { if (px[i + 3] !== 255) alphaOk = false; if (px[i] | px[i + 1] | px[i + 2]) nonBlack++; }
  check('df_render fills a full 960x600 RGBA frame', ret === FRAME_BYTES && alphaOk && nonBlack === 960 * 600, `ret ${ret}, opaque ${alphaOk}, non-black ${nonBlack}`);
  check('sky gradient top-left pixel is deep indigo (8, 8, 32)', topLeft.join(',') === '8,8,32,255', topLeft.join(','));
  // Render during a blast to exercise trail, shockwave and sparks.
  e.df_input(h, 5, true);
  while (phaseOf(h) !== 2) e.df_step(h, 1);
  e.df_step(h, 6);
  const ret2 = e.df_render(h, ptr, FRAME_BYTES);
  let bright = 0;
  for (let i = 0; i < FRAME_BYTES; i += 4) if (px[i] > 200 && px[i + 1] > 120) bright++;
  check('df_render draws blast effects (trail, shockwave, sparks)', ret2 === FRAME_BYTES && bright > 200, `warm/bright pixels ${bright}`);
  const t0 = performance.now();
  const N = 30;
  for (let i = 0; i < N; i++) e.df_render(h, ptr, FRAME_BYTES);
  const ms = (performance.now() - t0) / N;
  check('df_render stays well inside a 60 fps frame budget', ms < 16.7, `${ms.toFixed(2)} ms/frame in Node`);
  e.blood_free(ptr, FRAME_BYTES);
  e.df_free(h);
}

console.log(failed === 0 ? '\nall Wasm checks passed' : `\n${failed} Wasm check(s) failed`);
process.exit(failed === 0 ? 0 : 1);

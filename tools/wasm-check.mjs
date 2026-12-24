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
const FRAME_BYTES = 960 * 600 * 4;

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
};

// ---- ABI decoders ----
const PHASES = ['Aiming', 'InFlight', 'Settling', 'Results'];
const hudOf = h => {
  const v = e.df_hud(h);
  return {
    angle: Number(v & 255n), power: Number((v >> 8n) & 255n), phase: Number((v >> 16n) & 7n),
    turn: Number((v >> 19n) & 1n), volley: Number((v >> 20n) & 15n), wind: Number((v >> 24n) & 63n) - 32,
    moves: [Number((v >> 30n) & 7n), Number((v >> 33n) & 7n)],
    scores: [Number((v >> 36n) & 2047n), Number((v >> 47n) & 2047n)],
    winner: Number((v >> 58n) & 3n), moving: Number((v >> 60n) & 1n),
  };
};
const debugOf = h => {
  const d = e.df_debug(h);
  return { phase: Number(d & 7n), x: Number((d >> 3n) & 1023n), y: Number((d >> 13n) & 1023n), crater: Number((d >> 23n) & 0xFFFFn), blast: Number((d >> 39n) & 1n) };
};
const tankOf = (h, i) => { const v = e.df_tank(h, i) >>> 0; return { x: v & 0xFFFF, y: v >>> 16 }; };
const drain = h => {
  const out = [];
  for (;;) {
    const ev = e.df_pop_event(h);
    if (ev === 0n) break;
    out.push({ code: Number(ev & 0xFFn), a: Number((ev >> 8n) & 0xFFFFn), b: Number((ev >> 24n) & 0xFFFFn), c: Number((ev >> 40n) & 0xFFFFn) });
  }
  return out;
};
const advance = (h, n) => { while (n > 0) { const k = Math.min(n, 32); e.df_step(h, k); n -= k; } };
const stepUntilTurnEnd = (h, max = 4000) => {
  let n = 0;
  while (hudOf(h).phase !== 0 && hudOf(h).phase !== 3 && n < max) { e.df_step(h, 1); n++; }
  return n;
};
const stepUntilPhase = (h, phase, max = 4000) => {
  let n = 0;
  while (hudOf(h).phase !== phase && n < max) { e.df_step(h, 1); n++; }
  return n;
};
const surfaceY = (h, x) => { for (let y = 0; y < 600; y++) if (e.df_debug_solid(h, x, y)) return y; return 600; };
const fireShot = h => {
  const ok = !!e.df_input(h, 5, true);
  const steps = stepUntilTurnEnd(h);
  return { ok, steps };
};

// 1. Module shape.
check('wasm module has zero imports', imports.length === 0, imports.map(i => i.module + '.' + i.name).join(', '));
const required = ['df_new', 'df_free', 'df_input', 'df_step', 'df_pop_event', 'df_hud', 'df_tank', 'df_render', 'df_terrain_hash', 'df_debug', 'df_debug_solid', 'df_test_scenario', 'blood_alloc', 'blood_free'];
const missing = required.filter(n => typeof e[n] !== 'function');
check('wasm exports the full df_* ABI', missing.length === 0, missing.length ? 'missing ' + missing.join(',') : `${required.length} exports, ${bytes.length} bytes`);

// 2. Seeded match start: same seed -> same terrain and wind; hash matches the VM test.
{
  const a = e.df_new(1234n), b = e.df_new(1234n), c = e.df_new(1235n);
  const ha = u64(e.df_terrain_hash(a)), hb = u64(e.df_terrain_hash(b)), hc = u64(e.df_terrain_hash(c));
  check('same seed gives the same terrain (Wasm)', ha === hb, hex(ha));
  check('seed 1234 terrain hash matches the VM test', ha === 0xD9F9A3C49CB7BABFn, hex(ha));
  check('different seed gives different terrain (Wasm)', ha !== hc, hex(hc));
  const h = hudOf(a);
  const ok = h.angle === 45 && h.power === 70 && h.phase === 0 && h.turn === 0 && h.volley === 0 && h.wind === 6
    && h.moves[0] === 4 && h.moves[1] === 4 && h.scores[0] === 0 && h.scores[1] === 0 && h.winner === 0 && h.moving === 0;
  check('new match starts at 45 deg / power 70, volley 0, wind 6, 4 moves each', ok, JSON.stringify(h));
  const t0 = tankOf(a, 0), t1 = tankOf(a, 1);
  check('tanks rest on the blended pads (155,440) and (782,430)', t0.x === 155 && t0.y === 440 && t1.x === 782 && t1.y === 430, `${t0.x},${t0.y} / ${t1.x},${t1.y}`);
  e.df_free(a); e.df_free(b); e.df_free(c);
}

// 3. Scenario 0: known shot (angle 45, power 60, no wind) -> (634, 450), 1847 px crater, 203 steps to next turn.
{
  const h = e.df_new(42n), ref = e.df_new(42n);
  e.df_test_scenario(h, 0); e.df_test_scenario(ref, 0);
  const fired = e.df_input(h, 5, true);
  const evFire = drain(h);
  const steps = stepUntilTurnEnd(h);
  const dbg = debugOf(h);
  const evRest = drain(h);
  const hud = hudOf(h);
  check('scenario 0 fires one shell and emits Fired (shooter 0, 45 deg, power 60)', !!fired && evFire.length === 1 && evFire[0].code === 1 && evFire[0].a === 0 && evFire[0].b === 45 && evFire[0].c === 60, JSON.stringify(evFire));
  check('known shot lands where expected (Wasm)', dbg.x === 634 && dbg.y === 450 && steps === 203, `impact (${dbg.x}, ${dbg.y}) after ${steps} steps`);
  check('known shot crater matches VM (1847 px)', dbg.crater === 1847 && dbg.blast === 1, String(dbg.crater));
  const exploded = evRest.find(x => x.code === 2);
  const turn = evRest.find(x => x.code === 5);
  check('events are Exploded (634, 450, 1847) then Turn (player 2, volley 0)', exploded && exploded.a === 634 && exploded.b === 450 && exploded.c === 1847 && turn && turn.a === 1 && turn.b === 0 && !evRest.some(x => x.code === 4), JSON.stringify(evRest));
  check('turn passes to player 2 with scores 0 : 0', hud.turn === 1 && hud.volley === 0 && hud.scores[0] === 0 && hud.scores[1] === 0, JSON.stringify({ turn: hud.turn, scores: hud.scores }));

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

// 4. Scenario 1: fast shell hits the 1 px wall instead of tunneling.
{
  const h = e.df_new(42n);
  e.df_test_scenario(h, 1);
  const hud0 = hudOf(h);
  const { ok, steps } = fireShot(h);
  const dbg = debugOf(h);
  const ev = drain(h);
  check('scenario 1 sets angle 0, power 100', hud0.angle === 0 && hud0.power === 100, JSON.stringify({ angle: hud0.angle, power: hud0.power }));
  check('fast shell hits the 1 px wall instead of tunneling (Wasm)', ok && dbg.x === 300 && dbg.y === 443, `impact (${dbg.x}, ${dbg.y}) after ${steps} steps`);
  const dirtEv = ev.find(x => x.code === 6);
  check('wall crater matches VM (1417 px), events Fired, Exploded, Dirt, Turn', dbg.crater === 1417 && dirtEv && dirtEv.a === 359 && ev.some(x => x.code === 1) && ev.some(x => x.code === 2) && ev.some(x => x.code === 5), `crater ${dbg.crater}, dirt ${dirtEv && dirtEv.a}, events ${ev.map(x => x.code)}`);
  // Cutting the 1 px wall at row 443 leaves 359 wall cells unsupported; they fall and stack on the crater floor (rows 119..477).
  const wallTop = surfaceY(h, 300);
  check('the cut wall falls into the crater and stacks (Wasm = VM)', !e.df_debug_solid(h, 300, 100) && wallTop === 119 && e.df_debug_solid(h, 300, 119) && !e.df_debug_solid(h, 300, 118) && e.df_debug_solid(h, 300, 500), `top at x=300 is ${wallTop}`);
  e.df_free(h);
}

// 5. Wind: scenarios 2 (+10) and 3 (-10) shift the landing point (634 -> 642 / 627).
{
  const h = e.df_new(42n);
  e.df_test_scenario(h, 2);
  const w2 = hudOf(h).wind;
  fireShot(h);
  const d2 = debugOf(h);
  e.df_test_scenario(h, 3);
  const w3 = hudOf(h).wind;
  fireShot(h);
  const d3 = debugOf(h);
  check('wind +10 / -10 shifts the shot right / left (Wasm)', w2 === 10 && d2.x === 642 && w3 === -10 && d3.x === 627, `${w2} -> ${d2.x}, ${w3} -> ${d3.x}`);
  e.df_free(h);
}

// 6. Scoring + tank drop: scenario 4 (direct hit on player 2) and scenario 5 (self-hit).
{
  const h = e.df_new(42n);
  e.df_test_scenario(h, 4);
  fireShot(h);
  const hud4 = hudOf(h);
  const ev4 = drain(h);
  const t1 = tankOf(h, 1), t0 = tankOf(h, 0);
  const hit4 = ev4.find(x => x.code === 4);
  check('scenario 4 direct hit scores 100 for player 1', hud4.scores[0] === 100 && hud4.scores[1] === 0 && hit4 && hit4.a === 1 && hit4.b === 100 && hit4.c === 0, JSON.stringify({ scores: hud4.scores, hit: hit4 }));
  check('scenario 4 player 2 drops from row 450 to the crater floor 485, no fall damage', t1.y === 485 && t0.y === 450 && surfaceY(h, 634) === 485, `tank1 y ${t1.y}`);
  e.df_test_scenario(h, 5);
  fireShot(h);
  const hud5 = hudOf(h);
  const ev5 = drain(h);
  const t0b = tankOf(h, 0);
  const hit5 = ev5.find(x => x.code === 4);
  check('scenario 5 self-hit scores 100 for player 2', hud5.scores[0] === 0 && hud5.scores[1] === 100 && hit5 && hit5.a === 0 && hit5.b === 100 && hit5.c === 1, JSON.stringify({ scores: hud5.scores, hit: hit5 }));
  check('scenario 5 player 1 drops to row 485', t0b.y === 485, `tank0 y ${t0b.y}`);
  e.df_free(h);
}

// 7. Falling dirt: scenario 6.
{
  const h = e.df_new(42n);
  e.df_test_scenario(h, 6);
  const pre = e.df_debug_solid(h, 318, 400) && e.df_debug_solid(h, 300, 365);
  const fired = e.df_input(h, 5, true);
  const flight = stepUntilPhase(h, 2);
  const dbg = debugOf(h);
  const ev = drain(h);
  const dirtEv = ev.find(x => x.code === 6);
  const detached = e.df_debug_solid(h, 318, 400) || e.df_debug_solid(h, 300, 365);
  const settle = stepUntilPhase(h, 0);
  const hud = hudOf(h);
  const top300 = surfaceY(h, 300), top316 = surfaceY(h, 316);
  check('scenario 6 blasts the pillar base at (316, 556) after 29 steps', !!fired && flight === 29 && dbg.x === 316 && dbg.y === 556 && pre, `impact (${dbg.x}, ${dbg.y}), flight ${flight}`);
  check('unsupported dirt detaches at once and emits Dirt (Wasm)', dirtEv && dirtEv.a > 1000 && !detached, `dirt cells ${dirtEv && dirtEv.a}`);
  check('dirt falls, settles and ends the turn (Wasm)', settle > 54 && hud.turn === 1 && hud.phase === 0 && hud.scores[0] === 0 && hud.scores[1] === 0, `settle ${settle} steps, top(300) ${top300}, top(316) ${top316}`);
  check('fallen chunk rests lower: slab at x=300 dropped below row 560, pillar column 316 below 560', top300 > 560 && top316 > 400 && top316 < 560, `top300 ${top300}, top316 ${top316}`);
  e.df_free(h);
}

// 8. Full 10-volley match parity with the VM test (seed 4242, scenario 0, P1 power 0).
{
  const h = e.df_new(4242n);
  e.df_test_scenario(h, 0);
  e.df_input(h, 4, true); advance(h, 120); e.df_input(h, 4, false);
  const p1power = hudOf(h).power;
  let allFired = true;
  for (let shot = 0; shot < 20; shot++) {
    const expectedTurn = shot % 2;
    if (hudOf(h).turn !== expectedTurn) allFired = false;
    if (!e.df_input(h, 5, true)) allFired = false;
    stepUntilTurnEnd(h);
  }
  const hud = hudOf(h);
  const hash = u64(e.df_terrain_hash(h));
  const ev = drain(h);
  const end = ev.find(x => x.code === 7);
  check('scripted match: P1 power drops to 0 before firing', p1power === 0 && allFired);
  check('full 10-volley match ends with P2 winning 0 : 680 (Wasm = VM)', hud.phase === 3 && hud.volley === 10 && hud.winner === 2 && hud.scores[0] === 0 && hud.scores[1] === 680, JSON.stringify({ phase: PHASES[hud.phase], volley: hud.volley, winner: hud.winner, scores: hud.scores }));
  check('final terrain hash matches the VM test (0xEAABE9F8A7012A63)', hash === 0xEAABE9F8A7012A63n, hex(hash));
  check('MatchEnd event carries winner 2 and scores 0 / 680', end && end.a === 2 && end.b === 0 && end.c === 680, JSON.stringify(end));
  check('inputs are ignored in Results except Rematch', !e.df_input(h, 5, true) && !e.df_input(h, 1, true) && !e.df_input(h, 7, true) && hudOf(h).phase === 3);
  // Rematch restarts on a fresh map and is playable.
  const rematched = e.df_input(h, 8, true);
  const hudR = hudOf(h);
  const hashR = u64(e.df_terrain_hash(h));
  check('Rematch resets scores, volley, moves and map (Wasm)', !!rematched && hudR.phase === 0 && hudR.turn === 0 && hudR.volley === 0 && hudR.scores[0] === 0 && hudR.scores[1] === 0 && hudR.moves[0] === 4 && hudR.moves[1] === 4 && hudR.angle === 45 && hudR.power === 70 && hashR !== hash, `${hex(hash)} -> ${hex(hashR)}`);
  const first = fireShot(h);
  check('a shot can be fired after Rematch', first.ok && hudOf(h).turn === 1, `settled in ${first.steps} steps`);
  e.df_free(h);
}

// 9. Input handling: movement via ABI, ignored while sliding, per-player moves.
{
  const h = e.df_new(7n);
  e.df_test_scenario(h, 0);
  const moved = !!e.df_input(h, 7, true);          // move right
  const again = !!e.df_input(h, 7, true);          // blocked while sliding
  advance(h, 12);
  const t = tankOf(h, 0), hud = hudOf(h);
  check('move right slides the active tank 24 px and uses one move (Wasm)', moved && !again && t.x === 224 && t.y === 450 && hud.moves[0] === 3 && hud.moves[1] === 4, `tank x ${t.x}, moves ${hud.moves}`);
  e.df_free(h);
}

// 10. Renderer: full RGBA frame, sky pixel, blast frame, timing.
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
  e.df_input(h, 5, true);
  stepUntilPhase(h, 2);
  advance(h, 6);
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

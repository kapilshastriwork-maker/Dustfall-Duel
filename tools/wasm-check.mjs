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
    turn: Number((v >> 19n) & 1n), volley: Number((v >> 20n) & 15n), wind: Number((v >> 24n) & 127n) - 64,
    moves: [Number((v >> 31n) & 7n), Number((v >> 34n) & 7n)],
    scores: [Number((v >> 37n) & 2047n), Number((v >> 48n) & 2047n)],
    winner: Number((v >> 59n) & 3n), moving: Number((v >> 61n) & 1n),
    barrelBlocked: Number((v >> 62n) & 1n) === 1,
  };
};
const weaponsOf = h => {
  const v = e.df_weapons(h);
  return { weapon: Number(v & 31n), mode: Number((v >> 5n) & 1n), slot: Number((v >> 6n) & 15n), unused0: Number((v >> 10n) & 0x3FFn), unused1: Number((v >> 20n) & 0x3FFn), remaining: Number((v >> 30n) & 31n) };
};
const debugOf = h => {
  const d = e.df_debug(h);
  return { phase: Number(d & 7n), x: Number((d >> 3n) & 1023n), y: Number((d >> 13n) & 1023n), crater: Number((d >> 23n) & 0xFFFFn), blast: Number((d >> 39n) & 1n), proj: Number((d >> 40n) & 31n), fx: Number((d >> 45n) & 31n), dirt: Number((d >> 50n) & 0xFFFn) };
};
const tankOf = (h, i) => { const v = e.df_tank(h, i) >>> 0; return { x: v & 0xFFFF, y: v >>> 16 }; };
const vfxOf = h => {
  const v = u64(e.df_vfx_debug(h));
  return { particles: Number(v & 0xFFFFn), rings: Number((v >> 16n) & 0xFFn), scorch: Number((v >> 24n) & 0xFFn), flags: Number((v >> 32n) & 0xFFn), recoil: Number((v >> 40n) & 15n), muzzle: Number((v >> 44n) & 15n), hit: Number((v >> 48n) & 15n), hit2: Number((v >> 52n) & 15n) };
};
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
const stepUntilTurnEnd = (h, max = 8000) => {
  let n = 0;
  while (hudOf(h).phase !== 0 && hudOf(h).phase !== 3 && n < max) { e.df_step(h, 1); n++; }
  return n;
};
const stepUntilPhase = (h, phase, max = 8000) => {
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
const text = (fn, id) => { const p = e.blood_alloc(256, 1) >>> 0; const n = fn(id, p, 256); const s = Buffer.from(new Uint8Array(e.memory.buffer, p, n)).toString('utf8'); e.blood_free(p, 256); return s; };
const statsOf = id => { const v = e.df_weapon_stats(id); return { points: Number(v & 255n), cap: Number((v >> 8n) & 255n), radius: Number((v >> 16n) & 255n), score: Number((v >> 24n) & 255n), color: Number((v >> 32n) & 31n), sound: Number((v >> 37n) & 31n), sparks: Number((v >> 42n) & 255n), beh: Number((v >> 50n) & 15n) }; };
// Fires the current practice weapon on a fresh handle (seed 42) and steps to the next Aiming.
const weaponShot = (weapon, power, seed = 42n) => {
  const h = e.df_new(seed);
  e.df_test_setup(h, weapon, 200, 800, 45, power, 0);
  e.df_input(h, 5, true);
  let steps = 0, maxProj = 0;
  while ((hudOf(h).phase === 1 || hudOf(h).phase === 2) && steps < 8000) { e.df_step(h, 1); steps++; const p = debugOf(h).proj; if (p > maxProj) maxProj = p; }
  const ev = drain(h);
  const out = { steps, maxProj, dbg: debugOf(h), hud: hudOf(h), hash: u64(e.df_terrain_hash(h)), ev };
  e.df_free(h);
  return out;
};
const explodedCodes = ev => ev.filter(x => x.code === 2).map(x => x.c);

// 1. Module shape.
check('wasm module has zero imports', imports.length === 0, imports.map(i => i.module + '.' + i.name).join(', '));
const required = ['df_new', 'df_free', 'df_input', 'df_step', 'df_pop_event', 'df_hud', 'df_weapons', 'df_tank', 'df_move_block', 'df_weapon_name', 'df_weapon_desc', 'df_weapon_stats', 'df_set_mode', 'df_set_vfx', 'df_vfx_debug', 'df_shell_audio', 'df_audio_fx', 'df_render', 'df_terrain_hash', 'df_debug', 'df_debug_solid', 'df_test_scenario', 'df_test_setup', 'df_test_tank', 'df_test_fill', 'df_test_impact', 'blood_alloc', 'blood_free'];
const missing = required.filter(n => typeof e[n] !== 'function');
check('wasm exports the full df_* ABI', missing.length === 0, missing.length ? 'missing ' + missing.join(',') : `${required.length} exports, ${bytes.length} bytes`);

// 2. Weapon data and ABI text.
{
  const n0 = text(e.df_weapon_name, 0), n19 = text(e.df_weapon_name, 19), d0 = text(e.df_weapon_desc, 0);
  const s0 = statsOf(0), s3 = statsOf(3), s6 = statsOf(6), s7 = statsOf(7);
  check('weapon names and descriptions come from Blood data', n0 === 'Thumper' && n19 === 'Meteor Call' && d0 === 'Reliable single blast. A good all-round shell.', `${n0} / ${n19}`);
  check('weapon stats pack correctly (Thumper, Trident, Skipjack, Tumbler)', s0.points === 100 && s0.cap === 100 && s0.radius === 34 && s0.score === 60 && s0.color === 0 && s0.sparks === 64 && s0.beh === 0
    && s3.points === 60 && s3.cap === 120 && s3.beh === 1 && s6.beh === 3 && s6.points === 80 && s7.beh === 4 && s7.points === 85, JSON.stringify(s0));
  const s8 = statsOf(8), s9 = statsOf(9), s10 = statsOf(10), s11 = statsOf(11);
  check('Batch B weapon stats: Mole tunnel + Scoop/Mudslinger/Spire terrain ops and tactical caps', s8.beh === 5 && s8.points === 60 && s8.cap === 60 && s8.radius === 20 && s8.score === 44
    && s9.beh === 6 && s9.points === 10 && s9.cap === 10 && s9.radius === 58 && s9.score === 30
    && s10.beh === 6 && s10.points === 20 && s10.cap === 20 && s10.radius === 46 && s10.score === 36
    && s11.beh === 6 && s11.points === 20 && s11.cap === 20 && s11.radius === 28 && s11.score === 32,
    JSON.stringify({ s8, s9, s10, s11 }));
  const s12 = statsOf(12), s13 = statsOf(13), s14 = statsOf(14), s15 = statsOf(15);
  const s16 = statsOf(16), s17 = statsOf(17), s18 = statsOf(18), s19 = statsOf(19);
  check('Batch C weapon stats: Cinder/Sky/Arc/Seeker/Shove/Vortex/Echo/Meteor numbers', s12.beh === 7 && s12.points === 25 && s12.cap === 100
    && s13.beh === 8 && s13.points === 90 && s13.cap === 90
    && s14.beh === 9 && s14.points === 70 && s14.cap === 100
    && s15.beh === 10 && s15.points === 75 && s15.cap === 75
    && s16.beh === 11 && s16.points === 45 && s16.cap === 45
    && s17.beh === 12 && s17.points === 65 && s17.cap === 65
    && s18.beh === 13 && s18.points === 55 && s18.cap === 110
    && s19.beh === 14 && s19.points === 100 && s19.cap === 100 && s19.score === 68,
    JSON.stringify({ s12, s13, s14, s15, s16, s17, s18, s19 }));
}

// 3. Seeded match start: same seed -> same terrain, wind and dealt weapons.
{
  const a = e.df_new(1234n), b = e.df_new(1234n), c = e.df_new(1235n);
  const ha = u64(e.df_terrain_hash(a)), hb = u64(e.df_terrain_hash(b)), hc = u64(e.df_terrain_hash(c));
  check('same seed gives the same terrain (Wasm)', ha === hb, hex(ha));
  check('seed 1234 terrain hash matches the VM test', ha === 0xD9F9A3C49CB7BABFn, hex(ha));
  check('different seed gives different terrain (Wasm)', ha !== hc, hex(hc));
  const h = hudOf(a), w = weaponsOf(a);
  const ok = h.angle === 45 && h.power === 70 && h.phase === 0 && h.turn === 0 && h.volley === 0 && h.wind === 6
    && h.moves[0] === 4 && h.moves[1] === 4 && h.scores[0] === 0 && h.scores[1] === 0 && h.winner === 0 && h.moving === 0;
  check('new match starts at 45 deg / power 70, volley 0, wind 6, 4 moves each', ok, JSON.stringify(h));
  check('match deals 10 weapons per player (seed 1234 starts with weapon 2)', w.mode === 0 && w.weapon === 2 && w.remaining === 10 && w.unused0 === 0x3FF && w.unused1 === 0x3FF && w.slot === 0, JSON.stringify(w));
  const t0 = tankOf(a, 0), t1 = tankOf(a, 1);
  check('tanks rest on the blended pads (155,440) and (782,430)', t0.x === 155 && t0.y === 440 && t1.x === 782 && t1.y === 430, `${t0.x},${t0.y} / ${t1.x},${t1.y}`);
  e.df_free(a); e.df_free(b); e.df_free(c);
}

// 4. Scenario 0: Thumper known shot -> (634, 450), 1847 px crater, 204 steps to next turn.
{
  const h = e.df_new(42n), ref = e.df_new(42n);
  e.df_test_scenario(h, 0); e.df_test_scenario(ref, 0);
  const fired = e.df_input(h, 5, true);
  const evFire = drain(h);
  const steps = stepUntilTurnEnd(h);
  const dbg = debugOf(h);
  const evRest = drain(h);
  const hud = hudOf(h);
  check('scenario 0 fires one Thumper shell (Fired: shooter 0, 45 deg, power 60)', !!fired && evFire.length === 1 && evFire[0].code === 1 && evFire[0].a === 0 && evFire[0].b === 45 && evFire[0].c === 60, JSON.stringify(evFire));
  check('known shot lands where expected (Wasm)', dbg.x === 634 && dbg.y === 450 && steps === 204, `impact (${dbg.x}, ${dbg.y}) after ${steps} steps`);
  check('known shot crater matches VM (1847 px)', dbg.crater === 1847 && dbg.blast === 1, String(dbg.crater));
  const exploded = evRest.find(x => x.code === 2);
  const turn = evRest.find(x => x.code === 5);
  check('events are Exploded (634, 450, Thumper=0) then Turn (player 2, volley 0)', exploded && exploded.a === 634 && exploded.b === 450 && exploded.c === 0 && turn && turn.a === 1 && turn.b === 0 && !evRest.some(x => x.code === 4), JSON.stringify(evRest));
  check('turn passes to player 2 with scores 0 : 0', hud.turn === 1 && hud.volley === 0 && hud.scores[0] === 0 && hud.scores[1] === 0, JSON.stringify({ turn: hud.turn, scores: hud.scores }));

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

// 5. Scenario 1: fast shell hits the 1 px wall; the cut wall falls and stacks.
{
  const h = e.df_new(42n);
  e.df_test_scenario(h, 1);
  const { ok, steps } = fireShot(h);
  const dbg = debugOf(h);
  const ev = drain(h);
  const dirtEv = ev.find(x => x.code === 6);
  check('fast shell hits the 1 px wall instead of tunneling (Wasm)', ok && dbg.x === 300 && dbg.y === 443 && dbg.crater === 1417, `impact (${dbg.x}, ${dbg.y}) after ${steps} steps, crater ${dbg.crater}`);
  check('cut wall detaches 359 dirt cells and emits Dirt', dirtEv && dirtEv.a === 359, `dirt ${dirtEv && dirtEv.a}`);
  const wallTop = surfaceY(h, 300);
  check('the cut wall falls into the crater and stacks (Wasm = VM)', !e.df_debug_solid(h, 300, 100) && wallTop === 119 && e.df_debug_solid(h, 300, 119) && !e.df_debug_solid(h, 300, 118) && e.df_debug_solid(h, 300, 500), `top at x=300 is ${wallTop}`);
  e.df_free(h);
}

// 6. Wind 40: scenarios 2 (+40) and 3 (-40) shift the landing point (634 -> 665 / 604).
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
  check('wind +40 / -40 shifts the shot right / left (Wasm)', w2 === 40 && d2.x === 665 && w3 === -40 && d3.x === 604, `${w2} -> ${d2.x}, ${w3} -> ${d3.x}`);
  e.df_free(h);
}

// 7. Scoring + tank drop: scenario 4 (direct hit on player 2) and scenario 5 (self-hit).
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

// 8. Falling dirt: scenario 6.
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
  check('scenario 6 blasts the pillar base at (316, 556) after 30 steps', !!fired && flight === 30 && dbg.x === 316 && dbg.y === 556 && pre, `impact (${dbg.x}, ${dbg.y}), flight ${flight}`);
  check('unsupported dirt detaches at once and emits Dirt (Wasm)', dirtEv && dirtEv.a > 1000 && !detached, `dirt cells ${dirtEv && dirtEv.a}`);
  check('dirt falls, settles and ends the turn (Wasm)', settle > 54 && hud.turn === 1 && hud.phase === 0 && hud.scores[0] === 0 && hud.scores[1] === 0, `settle ${settle} steps, top(300) ${top300}, top(316) ${top316}`);
  check('fallen chunk rests lower: slab at x=300 dropped below row 560, pillar column 316 below 560', top300 > 560 && top316 > 400 && top316 < 560, `top300 ${top300}, top316 ${top316}`);
  e.df_free(h);
}

// 9. Batch A weapons: canonical practice shots must match the VM fingerprints exactly.
{
  const t = weaponShot(0, 60);
  check('Thumper fingerprint: (634,450), 1847 px, hash 0x53DA6C3B2F70CB18', t.steps === 204 && t.maxProj === 1 && t.dbg.x === 634 && t.dbg.y === 450 && t.dbg.crater === 1847 && t.hash === 0x53DA6C3B2F70CB18n && JSON.stringify(explodedCodes(t.ev)) === '[0]', `steps ${t.steps}, hash ${hex(t.hash)}`);
  const a = weaponShot(1, 60);
  check('Big Anvil fingerprint: (634,450), 4627 px crater, hash 0x7C4ED4A115D33C28', a.steps === 204 && a.dbg.crater === 4627 && a.dbg.x === 634 && a.hash === 0x7C4ED4A115D33C28n && JSON.stringify(explodedCodes(a.ev)) === '[1]', `crater ${a.dbg.crater}, hash ${hex(a.hash)}`);
  const p = weaponShot(2, 60);
  check('Pinpoint fingerprint: (634,450), 415 px crater, hash 0x4C67CCE5EFAA38E8', p.steps === 204 && p.dbg.crater === 415 && p.hash === 0x4C67CCE5EFAA38E8n && JSON.stringify(explodedCodes(p.ev)) === '[2]', `crater ${p.dbg.crater}, hash ${hex(p.hash)}`);
  const tr = weaponShot(3, 70);
  check('Trident fingerprint: 3 shells at apex, 3 blasts, scores [53,0], hash 0x49777F2E5D9F9398', tr.steps === 221 && tr.maxProj === 3 && tr.dbg.x === 649 && tr.dbg.y === 450 && tr.dbg.crater === 1087 && JSON.stringify(tr.hud.scores) === '[53,0]' && tr.hash === 0x49777F2E5D9F9398n && JSON.stringify(explodedCodes(tr.ev)) === '[3,3,3]', `steps ${tr.steps}, scores ${tr.hud.scores}, hash ${hex(tr.hash)}`);
  const ha = weaponShot(4, 70);
  check('Hailstorm fingerprint: 8 bomblets, 8 blasts, (553,466), hash 0x470CFCDDF7187D28', ha.steps === 218 && ha.maxProj === 8 && ha.dbg.x === 553 && ha.dbg.y === 466 && ha.dbg.crater === 501 && ha.hash === 0x470CFCDDF7187D28n && explodedCodes(ha.ev).length === 8 && explodedCodes(ha.ev).every(c => c === 4), `steps ${ha.steps}, hash ${hex(ha.hash)}`);
  const la = weaponShot(5, 70);
  check('Lantern Rain fingerprint: 6 flares, 6 blasts, (634,472), hash 0x8B6734A76B0D1705', la.steps === 338 && la.maxProj === 6 && la.dbg.x === 634 && la.dbg.y === 472 && la.dbg.crater === 708 && la.hash === 0x8B6734A76B0D1705n && explodedCodes(la.ev).length === 6 && explodedCodes(la.ev).every(c => c === 5), `steps ${la.steps}, hash ${hex(la.hash)}`);
  const sk = weaponShot(6, 70);
  check('Skipjack fingerprint: bounces then bursts at (830,450), scores [74,0], hash 0x2470BB45B2CF3E40', sk.steps === 333 && sk.dbg.x === 830 && sk.dbg.y === 450 && sk.dbg.crater === 1441 && JSON.stringify(sk.hud.scores) === '[74,0]' && sk.hash === 0x2470BB45B2CF3E40n && JSON.stringify(explodedCodes(sk.ev)) === '[6]', `steps ${sk.steps}, impact ${sk.dbg.x}, hash ${hex(sk.hash)}`);
}

// 9b. Batch B terrain weapons: canonical shots must match the VM fingerprints.
{
  const mo = weaponShot(8, 60);
  check('Mole fingerprint: tunnels to (760,599), hash 0x0291718F14CF7CC2', mo.steps === 270 && mo.maxProj === 1 && mo.dbg.x === 760 && mo.dbg.y === 599 && mo.dbg.crater === 162 && JSON.stringify(mo.hud.scores) === '[0,0]' && mo.hash === 0x0291718F14CF7CC2n && JSON.stringify(explodedCodes(mo.ev)) === '[8]', `steps ${mo.steps}, impact (${mo.dbg.x},${mo.dbg.y}), hash ${hex(mo.hash)}`);
  const sc = weaponShot(9, 60);
  check('Scoop fingerprint: bowl at (634,450), 4061 px, hash 0xF5EE9BF6D5A617E0', sc.steps === 204 && sc.dbg.x === 634 && sc.dbg.y === 450 && sc.dbg.crater === 4061 && sc.hash === 0xF5EE9BF6D5A617E0n && JSON.stringify(explodedCodes(sc.ev)) === '[9]', `crater ${sc.dbg.crater}, hash ${hex(sc.hash)}`);
  const mu = weaponShot(10, 60);
  check('Mudslinger fingerprint: mound at (634,450), hash 0x49F8A0A30912AC69', mu.steps === 204 && mu.dbg.x === 634 && mu.dbg.y === 450 && mu.dbg.crater === 0 && mu.hash === 0x49F8A0A30912AC69n && JSON.stringify(explodedCodes(mu.ev)) === '[10]', `steps ${mu.steps}, hash ${hex(mu.hash)}`);
  const sp = weaponShot(11, 60);
  check('Spire fingerprint: pillar at (634,450), hash 0x9CAE491AF9455DA5', sp.steps === 204 && sp.dbg.x === 634 && sp.dbg.y === 450 && sp.dbg.crater === 0 && sp.hash === 0x9CAE491AF9455DA5n && JSON.stringify(explodedCodes(sp.ev)) === '[11]', `steps ${sp.steps}, hash ${hex(sp.hash)}`);
}

// 9c. Batch B edge rules through the ABI (Wasm = VM).
{
  const h = e.df_new(1n);
  // Mole tunnel under a pillar: its top detaches and falls.
  e.df_test_setup(h, 8, 100, 800, 0, 100, 0);
  e.df_test_fill(h, 300, 350, 320, 449, true);
  e.df_input(h, 5, true);
  stepUntilTurnEnd(h);
  const evMole = drain(h);
  const dirtMole = evMole.find(x => x.code === 6);
  check('Mole tunnel under a pillar detaches and lowers the pillar top (Wasm)', dirtMole && dirtMole.a > 100 && !e.df_debug_solid(h, 310, 360) && surfaceY(h, 310) > 370 && surfaceY(h, 310) < 430, `dirt ${dirtMole && dirtMole.a}, top ${surfaceY(h, 310)}`);

  // Scoop under a pillar: slab + pillar detach and fall.
  e.df_test_setup(h, 9, 200, 800, 45, 60, 0);
  e.df_test_fill(h, 0, 0, 959, 599, false);
  e.df_test_fill(h, 0, 520, 959, 599, true);
  e.df_test_fill(h, 316, 380, 320, 519, true);
  e.df_test_fill(h, 300, 360, 340, 379, true);
  e.df_test_impact(h, 9, 318, 520);
  stepUntilTurnEnd(h);
  const evScoop = drain(h);
  const dirtScoop = evScoop.find(x => x.code === 6);
  check('Scoop under a pillar detaches and drops it (Wasm)', dirtScoop && dirtScoop.a > 1000 && !e.df_debug_solid(h, 318, 360) && surfaceY(h, 318) > 430 && surfaceY(h, 318) < 520, `dirt ${dirtScoop && dirtScoop.a}, top ${surfaceY(h, 318)}`);

  // Scoop under a tank: the tank falls onto what is left.
  e.df_test_setup(h, 9, 200, 700, 45, 60, 0);
  e.df_test_fill(h, 0, 0, 959, 599, false);
  e.df_test_fill(h, 0, 520, 959, 599, true);
  e.df_test_fill(h, 674, 400, 726, 519, true);
  e.df_test_tank(h, 1, 700, 400, 135, 70);
  e.df_test_impact(h, 9, 700, 400);
  stepUntilTurnEnd(h);
  const tDrop = tankOf(h, 1);
  check('Scoop under a tank makes it fall to the new surface (Wasm)', tDrop.x === 700 && tDrop.y === surfaceY(h, 700) && tDrop.y > 420 && tDrop.y < 599, `tank (${tDrop.x},${tDrop.y})`);

  // Mudslinger buries a tank without overwriting it, and the cap holds at 20.
  e.df_test_setup(h, 10, 200, 700, 45, 60, 0);
  e.df_test_impact(h, 10, 700, 450);
  stepUntilTurnEnd(h);
  const tBury = tankOf(h, 1);
  let bodySolid = 0;
  for (let x = 674; x <= 726; x++) for (let y = 421; y <= 449; y++) if (e.df_debug_solid(h, x, y)) bodySolid++;
  const huBury = hudOf(h);
  e.df_test_impact(h, 10, 700, 450);
  stepUntilTurnEnd(h);
  const huCap = hudOf(h);
  check('Mudslinger buries the target in a pocket (body empty, roof solid), scores 20 and caps at 20 (Wasm)', tBury.x === 700 && tBury.y === 450 && bodySolid === 0 && e.df_debug_solid(h, 700, 410) && !e.df_debug_solid(h, 700, 430) && huBury.scores[0] === 20 && huCap.scores[0] === 20, `body solid ${bodySolid}, scores ${huBury.scores[0]} -> ${huCap.scores[0]}`);

  // Spire at a tank never overwrites it; unsupported pillar dirt lands on the roof.
  e.df_test_setup(h, 11, 200, 700, 45, 60, 0);
  e.df_test_impact(h, 11, 700, 450);
  stepUntilTurnEnd(h);
  const tSpire = tankOf(h, 1);
  let bodySolid2 = 0;
  for (let x = 674; x <= 726; x++) for (let y = 421; y <= 449; y++) if (e.df_debug_solid(h, x, y)) bodySolid2++;
  check('Spire at a tank keeps it in place with an empty body and dirt on its roof (Wasm)', tSpire.x === 700 && tSpire.y === 450 && bodySolid2 === 0 && e.df_debug_solid(h, 700, 420) && !e.df_debug_solid(h, 700, 430), `body solid ${bodySolid2}, roof ${e.df_debug_solid(h, 700, 420)}`);

  // Spire blocks a flat Thumper shot at (385, 441).
  e.df_test_setup(h, 0, 200, 800, 0, 100, 0);
  e.df_test_impact(h, 11, 400, 450);
  stepUntilTurnEnd(h);
  e.df_input(h, 5, true);
  stepUntilTurnEnd(h);
  const dBlock = debugOf(h);
  check('Spire pillar blocks a flat shot at the pillar side (385, 441) (Wasm)', dBlock.x === 385 && dBlock.y === 441 && hudOf(h).scores[0] === 0 && hudOf(h).scores[1] === 0, `impact (${dBlock.x},${dBlock.y})`);

  // Practice tools: bury + blocked barrel hurts owner; cannot drive until cleared; Pillar tool.
  e.df_test_setup(h, 0, 200, 800, 45, 60, 0);
  const buryOk = !!e.df_input(h, 15, true);
  const tB0 = tankOf(h, 0);
  let bodySolid3 = 0;
  for (let x = 174; x <= 226; x++) for (let y = 421; y <= 449; y++) if (e.df_debug_solid(h, x, y)) bodySolid3++;
  const roofBefore = e.df_debug_solid(h, 200, 410);
  const warnOn = hudOf(h).barrelBlocked;
  const moveBlocked = !e.df_input(h, 7, true);
const moveBlockReason = e.df_move_block(h);
  e.df_input(h, 5, true);
  stepUntilTurnEnd(h);
  const dFire = debugOf(h);
  const huFire = hudOf(h);
  e.df_test_fill(h, 140, 380, 270, 455, false);
  const warnOff = !hudOf(h).barrelBlocked;
  const moveOk = !!e.df_input(h, 7, true);
  advance(h, 12);
  const tB1 = tankOf(h, 0);
  const pillarOk = !!e.df_input(h, 14, true);
  check('buried tank: bury tool keeps body empty, barrel-blocked warning on, drive blocked, blocked barrel explodes near tank and scores for P2, drive works once cleared, Pillar tool raises a pillar', buryOk && tB0.x === 200 && tB0.y === 450 && bodySolid3 === 0 && roofBefore && warnOn && moveBlocked && moveBlockReason === 2 && e.df_move_block(h) === 0 && dFire.x > 190 && dFire.x < 235 && dFire.y < 450 && dFire.y > 380 && huFire.scores[1] > 0 && huFire.scores[0] === 0 && warnOff && moveOk && tB1.x === 224 && pillarOk && e.df_debug_solid(h, 512, 440) && e.df_debug_solid(h, 512, 360) && !e.df_debug_solid(h, 496, 400), JSON.stringify({ buryOk, bodySolid3, warnOn, moveBlocked, moveBlockReason, fire: [dFire.x, dFire.y], scores: huFire.scores, warnOff, moveOk, x: tB1.x, pillarOk }));

  // Edge effects stay in bounds.
  e.df_test_setup(h, 11, 200, 800, 45, 60, 0);
  e.df_test_impact(h, 11, 0, 450);
  stepUntilTurnEnd(h);
  const spireEdge = e.df_debug_solid(h, 0, 400) && e.df_debug_solid(h, 15, 400) && !e.df_debug_solid(h, 16, 400) && !e.df_debug_solid(h, 0, 353);
  e.df_test_setup(h, 10, 200, 800, 45, 60, 0);
  e.df_test_impact(h, 10, 959, 450);
  stepUntilTurnEnd(h);
  const mudEdge = e.df_debug_solid(h, 959, 410) && e.df_debug_solid(h, 945, 430);
  check('field-edge Spire and Mudslinger effects stay in bounds (Wasm)', spireEdge && mudEdge);
  e.df_free(h);
}

// 9d. Batch C energy/control/special weapons: canonical shots match the VM fingerprints.
{
  const ci = weaponShot(12, 60);
  const ciEx = ci.ev.filter(x => x.code === 2);
  check('Cinder Flow fingerprint: 10 droplets burst, hash 0x9D14EB754C6F501B', ci.steps === 399 && ci.maxProj === 10 && ci.hash === 0x9D14EB754C6F501Bn && ciEx.length === 10 && ciEx.every(x => x.c === 12) && ci.hud.scores[0] === 0, `steps ${ci.steps}, maxProj ${ci.maxProj}, blasts ${ciEx.length}, hash ${hex(ci.hash)}`);
  const sk = weaponShot(13, 60);
  check('Sky Lance fingerprint: beam at (634,450), 725 px slot, hash 0x6B255F5372F23898', sk.steps === 284 && sk.dbg.x === 634 && sk.dbg.y === 450 && sk.dbg.crater === 725 && sk.hash === 0x6B255F5372F23898n && JSON.stringify(explodedCodes(sk.ev)) === '[13]', `steps ${sk.steps}, crater ${sk.dbg.crater}, hash ${hex(sk.hash)}`);
  const ar = weaponShot(14, 60);
  check('Arc Coil fingerprint: chains 25 to target at 800, hash 0xFF322CDEB3BC3480', ar.steps === 214 && ar.dbg.crater === 169 && JSON.stringify(ar.hud.scores) === '[25,0]' && ar.hash === 0xFF322CDEB3BC3480n && JSON.stringify(explodedCodes(ar.ev)) === '[14]', `steps ${ar.steps}, scores ${ar.hud.scores}, hash ${hex(ar.hash)}`);
  const se = weaponShot(15, 60);
  check('Seeker fingerprint: homes from 634 to (734,450), 19 pts, hash 0xED85594D87D6B558', se.steps === 200 && se.dbg.x === 734 && se.dbg.y === 450 && se.dbg.crater === 1255 && JSON.stringify(se.hud.scores) === '[19,0]' && se.hash === 0xED85594D87D6B558n && JSON.stringify(explodedCodes(se.ev)) === '[15]', `steps ${se.steps}, impact (${se.dbg.x},${se.dbg.y}), hash ${hex(se.hash)}`);
  const sh = weaponShot(16, 60);
  check('Shove fingerprint: blast at (634,450), 2063 px, hash 0x2F515838C0290CA8', sh.steps === 204 && sh.dbg.x === 634 && sh.dbg.y === 450 && sh.dbg.crater === 2063 && sh.hash === 0x2F515838C0290CA8n && JSON.stringify(explodedCodes(sh.ev)) === '[16]', `crater ${sh.dbg.crater}, hash ${hex(sh.hash)}`);
  const vo = weaponShot(17, 60);
  check('Vortex fingerprint: implodes at (634,450), 415 px, hash 0x4C67CCE5EFAA38E8', vo.steps === 228 && vo.dbg.x === 634 && vo.dbg.y === 450 && vo.dbg.crater === 415 && vo.hash === 0x4C67CCE5EFAA38E8n && JSON.stringify(explodedCodes(vo.ev)) === '[17]', `steps ${vo.steps}, hash ${hex(vo.hash)}`);
  const ec = weaponShot(18, 60);
  check('Echo fingerprint: two blasts at (634,450), hash 0x072C9FC9F48A08C8', ec.steps === 234 && ec.dbg.x === 634 && ec.dbg.y === 450 && ec.hash === 0x072C9FC9F48A08C8n && JSON.stringify(explodedCodes(ec.ev)) === '[18,18]', `steps ${ec.steps}, hash ${hex(ec.hash)}`);
  const me = weaponShot(19, 60);
  const meEx = me.ev.filter(x => x.code === 2);
  check('Meteor Call fingerprint: 5 seeded meteors, main at (634,450), hash 0x620739308D339B30', me.steps === 324 && me.dbg.x === 634 && me.dbg.y === 450 && me.dbg.crater === 4403 && me.hash === 0x620739308D339B30n && meEx.length === 5 && meEx.every(x => x.c === 19), `steps ${me.steps}, blasts ${meEx.length}, hash ${hex(me.hash)}`);
}

// 9e. Batch C edge rules through the ABI (delays, caps, pushes/pulls, blocked barrels).
{
  const h = e.df_new(1n);
  // Sky Lance: 80-step delay, then 90 damage.
  e.df_test_setup(h, 13, 200, 700, 45, 60, 0);
  e.df_test_impact(h, 13, 700, 450);
  const skyPre = hudOf(h).scores[0];
  advance(h, 79); const sky79 = hudOf(h).scores[0];
  advance(h, 1); const sky80 = hudOf(h).scores[0];
  stepUntilTurnEnd(h);
  check('Sky Lance: no damage during 80-step warning, 90 on strike (Wasm)', skyPre === 0 && sky79 === 0 && sky80 === 90 && hudOf(h).scores[1] === 0 && debugOf(h).fx === 0, `${skyPre}/${sky79}/${sky80}`);
  // Echo: 55 now, 55 after 30 steps, cap 110.
  e.df_test_setup(h, 18, 200, 700, 45, 60, 0);
  e.df_test_impact(h, 18, 700, 450);
  const echo0 = hudOf(h).scores[0];
  advance(h, 29); const echo29 = hudOf(h).scores[0];
  advance(h, 1); const echo30 = hudOf(h).scores[0];
  stepUntilTurnEnd(h);
  const echoEv = drain(h);
  check('Echo: 55 now + 55 after 30 steps = 110 cap (Wasm)', echo0 === 55 && echo29 === 55 && echo30 === 110 && hudOf(h).scores[1] === 0 && echoEv.filter(x => x.code === 2).length === 2 && echoEv.filter(x => x.code === 4).length === 2, `${echo0}/${echo29}/${echo30}`);
  // Vortex: 24-step delay, 65 damage.
  e.df_test_setup(h, 17, 200, 700, 45, 60, 0);
  e.df_test_impact(h, 17, 700, 450);
  const vor0 = hudOf(h).scores[0];
  advance(h, 23); const vor23 = hudOf(h).scores[0];
  advance(h, 1); const vor24 = hudOf(h).scores[0];
  stepUntilTurnEnd(h);
  check('Vortex: 24-step delay, 65 damage (Wasm)', vor0 === 0 && vor23 === 0 && vor24 === 65 && hudOf(h).scores[1] === 0, `${vor0}/${vor23}/${vor24}`);
  // Meteor Call: 120-step delay, 5 seeded meteors, cap 100.
  e.df_test_setup(h, 19, 200, 700, 45, 60, 0);
  e.df_test_impact(h, 19, 700, 450);
  const met0 = hudOf(h).scores[0];
  advance(h, 119); const met119 = hudOf(h).scores[0];
  advance(h, 1); const met120 = hudOf(h).scores[0];
  stepUntilTurnEnd(h);
  const metEv = drain(h);
  const metHits = metEv.filter(x => x.code === 4);
  const metHitSum = metHits.reduce((s, x) => s + x.b, 0);
  check('Meteor Call: 120-step mark, 5 meteors, total damage capped at 100 (Wasm)', met0 === 0 && met119 === 0 && met120 === 100 && hudOf(h).scores[1] === 0 && metEv.filter(x => x.code === 2).length === 5 && metHits.length >= 1 && metHitSum === 100, `${met0}/${met119}/${met120}, hits ${metHitSum}`);
  // Arc Coil direct hit: 70 + 70 capped at 100.
  e.df_test_setup(h, 14, 200, 700, 45, 60, 0);
  e.df_test_impact(h, 14, 700, 450);
  stepUntilTurnEnd(h);
  const arcEv = drain(h);
  check('Arc Coil direct hit: 70 zap + 70 link capped at 100 (Wasm)', hudOf(h).scores[0] === 100 && hudOf(h).scores[1] === 0 && arcEv.filter(x => x.code === 4).length === 2, JSON.stringify(hudOf(h).scores));
  // Shove: 32 pts and pushes tank 700 -> 736; stops before a wall at 740..745.
  e.df_test_setup(h, 16, 200, 700, 45, 60, 0);
  e.df_test_impact(h, 16, 660, 450);
  stepUntilTurnEnd(h);
  const shT = tankOf(h, 1), shS = hudOf(h).scores[0];
  e.df_test_setup(h, 16, 200, 700, 45, 60, 0);
  e.df_test_fill(h, 740, 380, 745, 449, true);
  e.df_test_impact(h, 16, 660, 450);
  stepUntilTurnEnd(h);
  const shWall = tankOf(h, 1);
  check('Shove: pushes 36 px, scores 32, stops before solid dirt wall (Wasm)', shT.x === 736 && shT.y === 450 && shS === 32 && shWall.x === 713, `${shT.x} pts ${shS}, wall stop ${shWall.x}`);
  // Vortex: pulls tank toward center, stops before wall; close tanks never overlap.
  e.df_test_setup(h, 17, 200, 700, 45, 60, 0);
  e.df_test_fill(h, 655, 380, 660, 449, true);
  e.df_test_impact(h, 17, 600, 450);
  stepUntilTurnEnd(h);
  const voWall = tankOf(h, 1);
  e.df_test_setup(h, 17, 200, 700, 45, 60, 0);
  e.df_test_tank(h, 0, 440, 450, 45, 60);
  e.df_test_tank(h, 1, 500, 450, 135, 70);
  e.df_test_impact(h, 17, 470, 450);
  stepUntilTurnEnd(h);
  const vo0 = tankOf(h, 0), vo1 = tankOf(h, 1);
  check('Vortex: stops before dirt wall; two close tanks pulled without overlap (Wasm)', voWall.x === 687 && vo0.x === 447 && vo1.x === 500 && vo1.x - vo0.x >= 53, `wall ${voWall.x}, pair ${vo0.x}/${vo1.x}`);
  // Seeker fired backwards misses and ends cleanly.
  e.df_test_setup(h, 15, 200, 800, 160, 60, 0);
  e.df_input(h, 5, true);
  const seSteps = stepUntilTurnEnd(h);
  const seEv = drain(h);
  check('Seeker fired backwards misses (no blast) and the turn ends (Wasm)', seSteps < 200 && hudOf(h).scores[0] === 0 && seEv.filter(x => x.code === 2).length === 0 && debugOf(h).proj === 0, `steps ${seSteps}`);

  // Blocked barrel for every one of the 20 weapons: one plain blast, owner hurt, no leftovers.
  let blockedOk = true;
  const blockedBad = [];
  for (let w = 0; w < 20; w++) {
    e.df_test_setup(h, w, 200, 800, 45, 60, 0);
    const warnBefore = hudOf(h).barrelBlocked;
    e.df_input(h, 15, true); // bury shooter
    const warn = hudOf(h).barrelBlocked;
    e.df_input(h, 5, true);
    const steps = stepUntilTurnEnd(h);
    const ev = drain(h);
    const hu = hudOf(h);
    const d = debugOf(h);
    const ok = !warnBefore && warn && steps < 400 && hu.phase === 0 && hu.turn === 0 && hu.scores[0] === 0 && hu.scores[1] > 0 && d.proj === 0 && d.fx === 0 && ev.filter(x => x.code === 2).length === 1 && ev.filter(x => x.code === 2)[0].c === w;
    if (!ok) { blockedOk = false; blockedBad.push({ w, steps, scores: hu.scores, exploded: ev.filter(x => x.code === 2) }); }
  }
  check('blocked barrel is one plain blast for all 20 weapons (Wasm)', blockedOk, blockedBad.length ? JSON.stringify(blockedBad) : 'all 20 ok');
  e.df_free(h);
}

// 10. Tumbler on a slope: rolls downhill then bursts (Wasm = VM).
{
  const h = e.df_new(42n);
  e.df_test_setup(h, 7, 100, 900, 0, 20, 0);
  e.df_test_fill(h, 0, 0, 959, 599, false);
  e.df_test_fill(h, 0, 550, 959, 599, true);
  for (let r = 0; r <= 250; r++) e.df_test_fill(h, 0, 300 + r, 150 + r, 300 + r, true);
  e.df_test_tank(h, 0, 100, 300, 0, 20);
  e.df_test_tank(h, 1, 900, 550, 135, 70);
  e.df_input(h, 5, true);
  let steps = 0;
  while (hudOf(h).phase === 1 && steps < 8000) { e.df_step(h, 1); steps++; }
  stepUntilTurnEnd(h);
  const dbg = debugOf(h);
  const ev = drain(h);
  const hash = u64(e.df_terrain_hash(h));
  check('Tumbler fingerprint: rolls downhill to (644,550), 1441 px crater, hash 0x9353116825A56E33', steps === 388 && dbg.x === 644 && dbg.y === 550 && dbg.crater === 1441 && hash === 0x9353116825A56E33n && JSON.stringify(explodedCodes(ev)) === '[7]', `flight steps ${steps}, impact (${dbg.x}, ${dbg.y}), hash ${hex(hash)}`);
  e.df_free(h);
}

// 11. Practice range and mode switch through the ABI.
{
  const h = e.df_new(42n);
  e.df_test_setup(h, 0, 200, 800, 45, 60, 0);
  const w0 = weaponsOf(h), hud0 = hudOf(h);
  check('practice range: any weapon, calm wind, unlimited weapons/moves', w0.mode === 1 && w0.weapon === 0 && w0.remaining === 20 && hud0.wind === 0 && hud0.moves[0] === 3 && hud0.moves[1] === 3, JSON.stringify({ w0, wind: hud0.wind }));
  e.df_input(h, 10, true);
  const w1 = weaponsOf(h);
  check('Q/E next weapon cycles in practice', w1.weapon === 1 && w1.remaining === 20, JSON.stringify(w1));
  e.df_input(h, 12, true);
  const tg = tankOf(h, 1);
  check('practice target moves right by 24 px', tg.x === 824 && tg.y === 450, `${tg.x},${tg.y}`);
  const h0 = u64(e.df_terrain_hash(h));
  e.df_input(h, 13, true);
  const w2 = weaponsOf(h), hud2 = hudOf(h);
  check('practice reset map: new terrain, weapon kept, scores cleared', u64(e.df_terrain_hash(h)) !== h0 && w2.mode === 1 && w2.weapon === 1 && hud2.scores[0] === 0 && hud2.scores[1] === 0 && hud2.wind === 0);
  e.df_set_mode(h, 0);
  const w3 = weaponsOf(h), hud3 = hudOf(h);
  check('switching to match deals fresh loadouts and a real wind', w3.mode === 0 && w3.remaining === 10 && w3.unused0 === 0x3FF && w3.unused1 === 0x3FF && hud3.wind >= -40 && hud3.wind <= 40 && hud3.turn === 0 && hud3.phase === 0, JSON.stringify({ w3, wind: hud3.wind }));
  e.df_free(h);
}

// 12. Full 10-volley match parity with the VM test (seed 4242, scenario 0, P1 power 0).
{
  const h = e.df_new(4242n);
  e.df_test_scenario(h, 0);
  e.df_input(h, 4, true); advance(h, 160); e.df_input(h, 4, false);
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
  check('full 10-volley match ends with P2 winning 0 : 696 (Wasm = VM)', hud.phase === 3 && hud.volley === 10 && hud.winner === 2 && hud.scores[0] === 0 && hud.scores[1] === 696, JSON.stringify({ phase: PHASES[hud.phase], volley: hud.volley, winner: hud.winner, scores: hud.scores }));
  check('final terrain hash matches the VM test (0x90CDB01C163798F0)', hash === 0x90CDB01C163798F0n, hex(hash));
  check('MatchEnd event carries winner 2 and scores 0 / 696', end && end.a === 2 && end.b === 0 && end.c === 696, JSON.stringify(end));
  check('inputs are ignored in Results except Rematch', !e.df_input(h, 5, true) && !e.df_input(h, 1, true) && !e.df_input(h, 7, true) && hudOf(h).phase === 3);
  const rematched = e.df_input(h, 8, true);
  const hudR = hudOf(h), wR = weaponsOf(h);
  const hashR = u64(e.df_terrain_hash(h));
  check('Rematch resets scores, volley, moves, weapons and map (Wasm)', !!rematched && hudR.phase === 0 && hudR.turn === 0 && hudR.volley === 0 && hudR.scores[0] === 0 && hudR.scores[1] === 0 && hudR.moves[0] === 4 && hudR.moves[1] === 4 && hudR.angle === 45 && hudR.power === 70 && wR.remaining === 10 && wR.unused0 === 0x3FF && hashR !== hash, `${hex(hash)} -> ${hex(hashR)}`);
  const first = fireShot(h);
  check('a shot can be fired after Rematch', first.ok && hudOf(h).turn === 1, `settled in ${first.steps} steps`);
  e.df_free(h);
}

// 12b. Full 10-volley match using every one of the 20 weapons (fixed seed 777).
// Run with cosmetic VFX fully on (flags 0) and fully off (flags 7): rules must match exactly.
{
  const runMatch = (seed, flags, hints = false) => {
    const h = e.df_new(seed);
    e.df_set_vfx(h, flags);
    const fired = [];
    let steps = 0, ok = true, sawShell = false, sawFx = false;
    for (let si = 0; si < 20; si++) {
      if (hudOf(h).phase !== 0 || hudOf(h).turn !== si % 2) { ok = false; break; }
      if (!e.df_input(h, 5, true)) { ok = false; break; }
      let ended = false, n = 0;
      while (!ended && n < 15000) {
        e.df_step(h, 1); n++; steps++;
        if (hints) {
          if (u64(e.df_shell_audio(h))) sawShell = true;
          if (u64(e.df_audio_fx(h))) sawFx = true;
        }
        const ph = hudOf(h).phase;
        if (ph === 0 || ph === 3) ended = true;
      }
      const ev = drain(h);
      for (const x of ev) if (x.code === 1) fired.push((x.c >> 8) & 0xFF);
      if (!ended) { ok = false; break; }
    }
    const hud = hudOf(h), hash = u64(e.df_terrain_hash(h));
    const dbg = debugOf(h);
    e.df_free(h);
    return { ok, hud, hash, fired, steps, dbg, sawShell, sawFx };
  };
  const a = runMatch(777n, 0), b = runMatch(777n, 7), c = runMatch(777n, 1), d = runMatch(777n, 0, true);
  const distinct = new Set(a.fired).size;
  check('full 10-volley match with all 20 weapons ends in Results, deterministic (seed 777)', a.ok && b.ok && c.ok && a.hud.phase === 3 && a.hud.volley === 10
    && a.fired.length === 20 && distinct === 20
    && a.hud.scores[0] === b.hud.scores[0] && a.hud.scores[1] === b.hud.scores[1] && a.hud.winner === b.hud.winner && a.hash === b.hash
    && a.steps < 15000 && a.dbg.proj === 0 && a.dbg.fx === 0,
    `winner ${a.hud.winner}, scores ${a.hud.scores[0]}:${a.hud.scores[1]}, ${distinct}/20 weapons, ${a.steps} steps, hash ${hex(a.hash)}`);
  check('full match: effects on vs off vs reduced give identical terrain, scores, winner and steps', b.hud.scores[0] === a.hud.scores[0] && b.hud.scores[1] === a.hud.scores[1]
    && c.hud.scores[0] === a.hud.scores[0] && c.hud.scores[1] === a.hud.scores[1]
    && b.hash === a.hash && c.hash === a.hash && b.hud.winner === a.hud.winner && c.hud.winner === a.hud.winner
    && b.steps === a.steps && c.steps === a.steps && JSON.stringify(b.fired) === JSON.stringify(a.fired),
    `on ${a.hud.scores[0]}:${a.hud.scores[1]} / off ${b.hud.scores[0]}:${b.hud.scores[1]} / reduced ${c.hud.scores[0]}:${c.hud.scores[1]}`);
  check('audio hints (shell flight + delayed effects) are cosmetic: identical match with hints polled every step', d.ok && d.sawShell && d.sawFx
    && d.hash === a.hash && d.steps === a.steps && d.hud.winner === a.hud.winner
    && d.hud.scores[0] === a.hud.scores[0] && d.hud.scores[1] === a.hud.scores[1]
    && JSON.stringify(d.fired) === JSON.stringify(a.fired),
    `hints shell ${d.sawShell}, fx ${d.sawFx}, ${d.hud.scores[0]}:${d.hud.scores[1]}, ${d.steps} steps, hash ${hex(d.hash)}`);
}

// 12c. VFX toolkit: pooled particles/rings/scorch, tank feedback, effects on/off parity.
{
  const run = flags => {
    const h = e.df_new(1234n);
    e.df_set_vfx(h, flags);
    e.df_test_setup(h, 1, 200, 700, 45, 60, 0); // Big Anvil
    e.df_input(h, 5, true);
    const launch = vfxOf(h);
    let n = 0;
    while (hudOf(h).phase === 1 && n < 2000) { e.df_step(h, 1); n++; }
    const blast = vfxOf(h);
    stepUntilTurnEnd(h);
    const end = { hud: hudOf(h), hash: u64(e.df_terrain_hash(h)), dbg: debugOf(h), vfx: vfxOf(h) };
    e.df_free(h);
    return { launch, blast, end };
  };
  const on = run(0), off = run(7), reduced = run(1);
  check('VFX toolkit: launch sets recoil/muzzle and spawns particles; blast spawns particles, rings, scorch and tank hit feedback', on.launch.recoil === 8 && on.launch.muzzle === 6 && on.launch.particles > 0
    && on.blast.particles > 0 && on.blast.rings > 0 && on.blast.scorch >= 1 && on.blast.hit2 > 0 && on.end.vfx.scorch >= 1,
    JSON.stringify({ launch: on.launch, blast: on.blast }));
  check('VFX off spawns no particles/rings/scorch and reduced spawns fewer particles', off.blast.particles === 0 && off.blast.rings === 0 && off.blast.scorch === 0 && off.end.vfx.scorch === 0
    && reduced.blast.particles > 0 && reduced.blast.particles <= on.blast.particles && reduced.blast.rings <= on.blast.rings,
    `on ${on.blast.particles}p/${on.blast.rings}r, reduced ${reduced.blast.particles}p/${reduced.blast.rings}r, off ${off.blast.particles}p`);
  check('VFX on/off/reduced: identical Big Anvil terrain, scores and impact', on.end.hash === off.end.hash && on.end.hash === reduced.end.hash
    && JSON.stringify(on.end.hud.scores) === JSON.stringify(off.end.hud.scores) && JSON.stringify(on.end.hud.scores) === JSON.stringify(reduced.end.hud.scores)
    && on.end.dbg.x === off.end.dbg.x && on.end.dbg.x === reduced.end.dbg.x && on.end.dbg.y === off.end.dbg.y,
    `on ${on.end.hud.scores}, off ${off.end.hud.scores}, hash ${hex(on.end.hash)}`);
}

// 12d. Every weapon impact spawns cosmetic particles, rings and a scorch mark.
{
  const h = e.df_new(7n);
  e.df_set_vfx(h, 0);
  let ok = true;
  const bad = [];
  for (let w = 0; w < 20; w++) {
    e.df_test_setup(h, w, 200, 700, 45, 60, 0);
    e.df_test_impact(h, w, 600, 450);
    // Delayed weapons (Sky Lance, Vortex, Echo, Meteor) trigger while InFlight.
    let n = 0;
    while (hudOf(h).phase === 1 && n < 4000) { e.df_step(h, 1); n++; }
    const v = vfxOf(h);
    if (!(v.particles > 0 && v.rings > 0 && v.scorch >= 1)) { ok = false; bad.push({ w, ...v }); }
    while (hudOf(h).phase !== 0 && n < 8000) { e.df_step(h, 1); n++; }
    drain(h);
  }
  check('every one of the 20 weapon impacts spawns particles, rings and scorch (Wasm)', ok, bad.length ? JSON.stringify(bad) : 'all 20 ok');
  e.df_free(h);
}

// 12e. Practice "Demo all weapons" plays every weapon 0..19 in turn and returns to Aiming.
{
  const h = e.df_new(1234n);
  e.df_set_vfx(h, 0);
  e.df_set_mode(h, 1);
  const started = e.df_input(h, 16, true);
  const active0 = ((e.df_hud(h) >> 63n) & 1n) === 1n;
  const fired = [];
  let n = 0, seenOff = false;
  while (n < 30000) {
    e.df_step(h, 1);
    n++;
    const ev = drain(h);
    for (const x of ev) if (x.code === 1) fired.push((x.c >> 8) & 0xFF);
    if (((e.df_hud(h) >> 63n) & 1n) === 0n) { seenOff = true; break; }
  }
  const hud = hudOf(h), dbg = debugOf(h);
  check('practice Demo all weapons plays all 20 weapons 0..19 in turn and returns to Aiming', started && active0 && seenOff && fired.length === 20 && fired.every((w, i) => w === i) && hud.phase === 0 && hud.turn === 0 && dbg.proj === 0 && dbg.fx === 0, `fired ${fired.length} (${fired.join(',')}), ${n} steps`);
  e.df_free(h);
}

// 13. Renderer: full RGBA frame, sky pixel, blast frame, timing.
{
  const h = e.df_new(1234n);
  e.df_set_vfx(h, 0);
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

// 14. Renderer stress: several large weapon effects active at once (worst frame time).
{
  const h = e.df_new(7n);
  e.df_set_vfx(h, 0);
  e.df_test_setup(h, 0, 200, 800, 45, 60, 0);
  e.df_test_impact(h, 19, 600, 450); // Meteor mark + strike
  e.df_test_impact(h, 1, 480, 450);  // Big Anvil blast
  e.df_test_impact(h, 13, 660, 450); // Sky Lance column
  e.df_test_impact(h, 17, 560, 450); // Vortex
  e.df_test_impact(h, 12, 420, 450); // Cinder droplets
  e.df_test_impact(h, 18, 720, 450); // Echo
  advance(h, 20);
  const v = vfxOf(h);
  const ptr = e.blood_alloc(FRAME_BYTES, 16) >>> 0;
  let worst = 0, total = 0;
  const N = 30;
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    e.df_render(h, ptr, FRAME_BYTES);
    const ms = performance.now() - t0;
    total += ms;
    if (ms > worst) worst = ms;
  }
  check('df_render stress: several large effects at once stays under 16.7 ms worst frame (Node)', worst < 16.7 && v.particles > 0 && v.rings > 0 && v.scorch >= 1,
    `avg ${(total / N).toFixed(2)} ms, worst ${worst.toFixed(2)} ms, ${v.particles} particles, ${v.rings} rings, ${v.scorch} scorch`);
  e.blood_free(ptr, FRAME_BYTES);
  e.df_free(h);
}

console.log(failed === 0 ? '\nall Wasm checks passed' : `\n${failed} Wasm check(s) failed`);
process.exit(failed === 0 ? 0 : 1);

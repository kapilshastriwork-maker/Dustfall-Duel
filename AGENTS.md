# AGENTS.md — Dustfall Duel

Original turn-based artillery game in the Blood language. Read `docs/PLAN.md`
first. Phase 1 (Foundation) is complete; **do not start Phase 2** without being
asked. Commit after each working step and run `blood check` after every change.

## Toolchain (pinned)

- **Blood 0.0.22** — `blood 0.0.22 (#bf91a928, store vintage #97d9c993)`.
  Installed at `%LOCALAPPDATA%\Programs\Blood\bin\blood.exe` (see
  `docs/blood-version.md`). `package.blood` pins `toolchain: "0.0.22"`.
- Host: Windows x86-64, Node 24, Chrome/Edge. **No native linking** on this
  machine (Windows SDK / CRT import libs missing) — by decision the project
  targets the browser (Wasm) only. Never work around this in code; native
  builds are simply out of scope here.
- The skill copy lives in `.opencode/skills/blood/` (from tag `v0.0.22`).
  Never guess Blood syntax or APIs: check the skill, `blood show`, `blood map`
  or the reference checkout `C:\Users\kapil\blood-ref-0.0.22`, then run
  `blood check`.

## Commands

```powershell
# Typecheck / ownership / lints (whole package)
blood check

# Tests on the VM engine (native test lane needs the Windows SDK, unavailable here)
blood test --engine vm

# Build the Blood Wasm core -> web/dustfall.wasm
node tools/build.mjs

# Key simulation checks against the real Wasm module in Node (VM/Wasm parity)
node tools/wasm-check.mjs            # add --build to rebuild first

# ONE COMMAND TO PLAY: build Wasm, serve web/ on localhost, open the browser
node tools/run.mjs                   # --port 4173, --no-open

# Headless-browser check of the real page: HUD, keys, fire, crater, new map, FPS, screenshots
node tools/play-test.mjs             # --headed, --seconds N
```

`blood` may not be on a fresh shell's PATH; `tools/build.mjs` and `run.mjs`
fall back to `%LOCALAPPDATA%\Programs\Blood\bin`. For direct `blood` calls:
`$env:Path = "$env:LOCALAPPDATA\Programs\Blood\bin;$env:Path"`.

`node tools/play-test.mjs` and `tools/wasm-check.mjs` must pass before a
Phase 1 change is called done. Screenshots land in `docs/screenshots/`.

## Architecture rules

- **Everything that decides or simulates game state is Blood.** The JS host
  (`web/host.js`, `web/audio.js`) owns no game rules: it maps keys to
  `df_input`, turns elapsed time into whole 120 Hz steps, blits the RGBA frame
  Blood rendered, plays sounds for core events, and mirrors HUD numbers.
- **Deterministic core** (`src/core/`, `src/fx/`): fixed 120 Hz step
  (`field.STEP_HZ`), seeded SplitMix64 RNG, integer-only math — positions and
  velocities are Q16.16 fixed point, trig comes from integer degree tables
  (`src/core/trig.blood`). No clock, randomness, filesystem, or platform calls.
  The VM and Wasm builds produce identical numbers (checked by
  `tools/wasm-check.mjs`).
- **Events, not side effects:** the core queues event codes (`sim.EVENT_FIRED`
  = 1, `EVENT_EXPLODED` = 2, `EVENT_NEW_MAP` = 3) that the host drains with
  `df_pop_event`. Audio/VFX only react to these events.
- **Presentation:** the software renderer (`src/app/render.blood`) writes
  960×600 RGBA pixels straight into Wasm memory; the host blits with
  `putImageData` and draws the HUD text as DOM. Additive effects (trail, shell
  glow, sparks, shockwave) are done in the Blood pixel renderer.
- **Wasm ABI** (`src/app/exports.blood`): every export is `df_*`; a game lives
  behind an opaque `u64` handle created by `df_new(seed)` and freed by
  `df_free(handle)`; state is borrowed with `std.hot.try_box_take` and restored
  with `defer { std.hot.box_put(...) }`. `df_step` caps one call at 32 steps.
  Test-only exports: `df_test_scenario`, `df_debug`, `df_debug_solid`,
  `df_terrain_hash`.
- **Wasm memory:** `blood_alloc`/terrain rebuilds can grow Wasm memory and
  detach JS typed-array views. `web/host.js` rebuilds its `ImageData` view
  whenever `ex.memory.buffer` changes (`refreshPixelView`). Keep the pixel
  buffer pointer; never cache a typed-array view across Wasm calls.

### Layout

```
package.blood              Blood package (name dustfall, toolchain 0.0.22, ffi df_*)
src/core/field.blood       constants: 960x600, 120 Hz, Q16.16, gravity, power scale
src/core/rng.blood         SplitMix64 seeded RNG
src/core/trig.blood        integer sin/cos tables (0..180 and wrapped 360)
src/core/terrain.blood     solid/empty mask, hilly generation + tank pads, carve_circle
src/core/tank.blood        tank placement and muzzle geometry
src/core/ballistics.blood  fixed-point shell, swept collision (<= 1/4 px substeps), trail ring
src/core/fx.blood          deterministic spark burst particles
src/core/sim.blood         Game state, phase machine, input holds, fire, explode, events
src/app/render.blood       RGBA software renderer (sky, ridges, terrain, tanks, fx)
src/app/exports.blood      df_* Wasm exports
tests/*_tests.blood        VM tests (rng, terrain, ballistics, sim)
web/index.html, host.js, audio.js   thin browser host + Web Audio synth (no assets)
web/dustfall.wasm          build output (gitignored)
tools/build.mjs            blood build wrapper
tools/run.mjs              build + static server + open browser
tools/wasm-check.mjs       Node checks against the real Wasm module
tools/play-test.mjs        headless Chrome CDP test + FPS + screenshots
docs/                      PLAN.md, capability.md, blood-version.md, blood-issues.md, screenshots/
experiments/capability/    Phase 1 capability probes (separate packages, not part of game)
```

### Where things go next (Phase 2+, not yet built)

- Turn rules, movement, wind, scoring, falling dirt/tanks → `src/core/sim.blood`
  (and new `match`/`scoring` modules), emitting new event codes; HUD deck in
  `web/index.html` + `web/host.js`.
- Weapons → `src/weapons/` data + shared behaviour modules; keep every rule in
  Blood, add tests in `tests/` and extend `tools/wasm-check.mjs` for parity.
- Tests go in `tests/<area>_tests.blood` with `namespace dustfall.tests.<area>`.

## Test coverage map (DONE WHEN, Phase 1)

| Requirement | VM tests (`blood test --engine vm`) | Wasm (`node tools/wasm-check.mjs`) |
|---|---|---|
| Same seed gives same terrain | `rng: same seed gives the same sequence`, `terrain: same seed gives the same terrain`, `terrain: different seeds give different terrain`, `sim: known new-game terrain for seed 1234` | seed 1234 hash `0x99E35D67926372FD`, equality, divergence |
| Known shot lands where expected | `ballistics: known 45 degree shot lands where expected` (fixed-point (641,450), 156 steps; analytic ~644.5), vertical/flat/zero-power shots, `sim: firing launches one shell...` (scenario 0 → (634,450), 202 steps, 1847 px crater) | scenario 0 impact (634,450), 202 steps, crater 1847, events [1,2] |
| Explosion removes only pixels inside its radius | `terrain: explosion removes only pixels inside its radius`, `sim: known scenario 0 shot crater` | full mask diff of fired vs untouched scenario: removed 1847, added 0, mismatches 0, outside changed 0 |
| Fast shells don't tunnel | `ballistics: fast shell cannot tunnel through a 1 px wall` (6000 and 20000 px/s), `... 1 px floor`, `sim: scenario 1 fast horizontal shot hits the 1 px wall` | scenario 1 (6.67 px/step vs 1 px wall) impact (300,443), 81 steps, crater 1417 |
| Holds 60 fps | `df_render` ~3.5 ms/frame in Node | `tools/play-test.mjs`: avg > 100 fps in headless Chrome, 0–1 frames over 20 ms |

## Verified Blood 0.0.22 notes

Learned by compiling and running this project; re-check if the compiler changes.

- **Literal ranges are `u64`.** `for x in 0..960 { t.solid(x, y) }` fails:
  `expected i32, found u64`. Bind `let xi = x.to_i32()` or use `while` loops
  with typed counters. `for i in 0..9u64` + indexing arrays works directly.
- **Annotate untyped literals that meet runtime values.** `let n = 0;
  while n < 3000` is `untyped_literal`; write `let n: u32 = 0`. Likewise
  `let same = 0; same += 1` needs `let same: u32 = 0`.
- **Tuple literals need a slot type.** `let (r, g, b) = if c { (1, 2, 3) } else
  { (4, 5, 6) }` is refused; write `let (r, g, b): (i32, i32, i32) = ...`.
- **Overflow is checked by default, even in release builds.** Intentional
  wrapping (SplitMix64, FNV-1a) needs `@overflow(wrap)` on the function.
  Multiplication of two large `i32`s traps unless it fits; widen to `i64` or
  mask into 32 bits inside `i64`.
- `/` truncates toward zero; `>>` on signed integers is arithmetic. The
  fixed-point integrator relies on this and is bit-identical on VM and Wasm.
- **Arrays:** `[value; N]` repeat literals work (`[0i32; 960]`), `mut [T; N]`
  coerces to `mut [T]`, arrays auto-borrow to `[T]`. `std.Vec.zeroed_u8(n)`
  gives a zeroed `Vec<u8>` in one allocation (used for the 576 KB terrain mask).
- **Methods** are companion functions: `pub fn Shell.step(mut s: Shell, ...)`
  called as `shell.step(...)`; dot calls supply `mut` automatically. `pub`
  fields are needed across namespaces; `priv` helpers stay file-local.
- **Wasm cdylib:** `blood build dustfall --emit cdylib --target
  wasm32-unknown-unknown -o web/dustfall.wasm`. `@export` functions need
  `ffi: Ffi { symbols: ["df_*"] }` in `package.blood` (wildcard prefix works).
  The module has zero imports. `u64`/`i64` exports arrive in JS as signed
  BigInt (`BigInt.asUintN(64, v)` to compare with `u64` constants); `bool`
  returns 0/1. `std.hot.box_new<Session>` / `try_box_take` / `box_put` /
  `try_box_drop` give stable handles; `blood_alloc(n, align)` returns a pointer
  and `blood_free(ptr, n)` releases it.
- **Memory growth detaches JS views:** rebuild any `Uint8ClampedArray` /
  `ImageData` over Wasm memory when `memory.buffer` changes (it happens after
  `df_new`, new maps, terrain rebuilds). This bit the first host build; fixed
  in `web/host.js`.
- **Tests on this machine:** `blood test --engine vm` runs pure tests in the
  VM lane; the VM lane has a byte budget, so sample large pixel loops (e.g.,
  stride 37 columns / 7 rows) instead of asserting 576k times. A test with a
  missing literal type is reported as `refused` and the whole run exits 1.
- **`ui.web` limitation:** its browser renderer ignores the strokes/tris
  planes, has no audio and no additive blend (see `docs/blood-issues.md` and
  `docs/capability.md`); that is why the presentation is a JS Canvas host.
- **Windows native link is broken here** (`lld-link: could not open
  'kernel32.lib'`): environment limitation, not a Blood bug; see
  `experiments/capability/native-link-failure.txt`.

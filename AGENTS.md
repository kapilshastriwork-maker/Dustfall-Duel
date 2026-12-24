# AGENTS.md — Dustfall Duel

Original turn-based artillery game in the Blood language. Read `docs/PLAN.md`
first. **Phase 2 (Match rules) is complete; do not start Phase 3 without being
asked.** Commit after each working step and run `blood check` after every change.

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
blood lint

# Tests on the VM engine (native test lane needs the Windows SDK, unavailable here)
blood test --engine vm

# Build the Blood Wasm core -> web/dustfall.wasm
node tools/build.mjs

# Simulation checks against the real Wasm module in Node (VM/Wasm parity)
node tools/wasm-check.mjs            # add --build to rebuild first

# ONE COMMAND TO PLAY: build Wasm, serve web/ on localhost, open the browser
node tools/run.mjs                   # --port 4173, --no-open

# Headless-browser end-to-end test: buttons, keys, full 10-volley match, results, Rematch, FPS, screenshots
node tools/play-test.mjs             # --headed, --seconds N, --build
```

`blood` may not be on a fresh shell's PATH; `tools/build.mjs` and `run.mjs`
fall back to `%LOCALAPPDATA%\Programs\Blood\bin`. For direct `blood` calls:
`$env:Path = "$env:LOCALAPPDATA\Programs\Blood\bin;$env:Path"`.

Before calling a change done: `blood check`, `blood lint`,
`blood test --engine vm`, `node tools/wasm-check.mjs --build` and
`node tools/play-test.mjs` must all pass. Screenshots land in
`docs/screenshots/`.

## Architecture rules

- **Everything that decides or simulates game state is Blood.** The JS host
  (`web/host.js`, `web/audio.js`) owns no game rules: it maps keys and deck
  buttons to `df_input`, turns elapsed time into whole 120 Hz steps, blits the
  RGBA frame Blood rendered, plays sounds for core events, shows floating
  scores / turn banner / results from core events and HUD bits, and mirrors
  HUD numbers. It never decides a score, a turn or a match result.
- **Deterministic core** (`src/core/`, `src/fx/`): fixed 120 Hz step
  (`field.STEP_HZ`), seeded SplitMix64 RNG, integer-only math — positions and
  velocities are Q16.16 fixed point, trig comes from integer degree tables
  (`src/core/trig.blood`). No clock, randomness, filesystem, or platform calls.
  The VM and Wasm builds produce identical numbers, including a whole scripted
  10-volley match (checked by `tools/wasm-check.mjs`).
- **Match rules (named constants in `src/core/field.blood`):**
  - Two players on one screen, alternating turns; **10 volleys**, one volley is
    one shot from each player (player 1 shoots first in every volley). Each
    tank keeps its own `aim` (0..180) and `power` (0..100) in `Tank`.
  - **Moves:** `A`/`D` or deck buttons, `MOVES_PER_MATCH = 4` per player,
    `MOVE_PX = 24` px per move, blocked when the ground height at the target
    or midpoint differs from the tank's row by more than
    `MOVE_MAX_CLIMB = 14` px, or when the tank would leave the field. The
    slide takes `MOVE_ANIM_STEPS = 12` steps; firing and further moves are
    blocked while sliding.
  - **Wind:** signed acceleration in px/s^2, `WIND_MIN..WIND_MAX = -10..10`
    (`+` blows right), added to `vx` every step in `Shell.step`. Drawn from
    the game RNG at match start and again after each completed volley; the
    same value applies to both players in that volley.
  - **Scoring** (`src/core/scoring.blood`): up to `SCORE_MAX = 100` points per
    blast, falling linearly to 0 at `SCORE_RADIUS = 60` px from the tank's
    hitbox (`x ± 26`, `y - 29 .. y`). Points always go to the player who does
    NOT own the hit tank, so hitting the opponent scores for the shooter and a
    self-hit scores for the opponent.
  - **Phases:** `Aiming -> InFlight -> Settling -> (next Aiming | Results)`.
    All input is ignored in `InFlight` and `Settling`; in `Results` only
    `INPUT_REMATCH` is accepted.
  - **Shell leaving the field** through a side or the bottom ends the flight
    (`Outcome.Gone`): no crater, no score; a short settle then ends the turn.
  - **Settling:** unsupported dirt (solid cells no longer connected to the
    bottom row or side walls) detaches and falls as animated cells, then tanks
    drop onto the remaining ground (no fall damage). A tank whose column is
    blasted away comes to rest on the bottom row (y = 599).
  - **Match end:** after player 2's 10th shot settles, higher score wins,
    equal scores are a draw. Rematch draws a new map seed from the game RNG
    and resets scores, volleys, moves, wind, tanks and terrain.
- **Events, not side effects:** the core queues packed `u64` events
  (`code | a << 8 | b << 24 | c << 40`, three 16-bit fields):
  `EVENT_FIRED = 1` (a shooter, b angle, c power), `EVENT_EXPLODED = 2`
  (a x, b y, c crater px), `EVENT_NEW_MAP = 3`, `EVENT_TANK_HIT = 4`
  (a victim, b points, c scorer), `EVENT_TURN = 5` (a next player, b volley),
  `EVENT_DIRT = 6` (a detached cells), `EVENT_MATCH_END = 7`
  (a winner 1/2/3, b score0, c score1). Helpers: `sim.event_code/a/b/c`.
  Audio and DOM effects (floating score, banner, results) only react to these.
- **Presentation:** `src/app/render.blood` writes 960x600 RGBA pixels straight
  into Wasm memory: sky, stars, ridges (clipped at the terrain surface),
  world-space soil strata (keyed by absolute row, never by depth below the
  surface), rim highlight, falling dirt, tanks with an active-turn chevron,
  trail/shell glow, the top-edge arrow while the shell is above the field,
  blast flash/shockwave and additive sparks. The host blits with
  `putImageData`; the HUD, control deck, banner, floating scores and results
  are DOM outside or over the canvas (the deck sits below the field and never
  covers terrain).
- **Wasm ABI** (`src/app/exports.blood`): every export is `df_*`; a match lives
  behind an opaque `u64` handle (`df_new(seed)`, `df_free(handle)`); state is
  borrowed with `std.hot.try_box_take` and restored with
  `defer { std.hot.box_put(...) }`. `df_step` caps one call at 32 steps.
  - `df_input(handle, action, down)`: 1 left, 2 right, 3 power up, 4 power
    down, 5 fire, 6 move left, 7 move right, 8 rematch.
  - `df_pop_event(handle) -> u64` packed event (0 = empty).
  - `df_hud(handle) -> u64`: angle 0..7, power 8..15, phase 16..18 (0 Aiming,
    1 InFlight, 2 Settling, 3 Results), turn bit 19, volley 20..23, wind+32
    24..29, moves left P1 30..32, P2 33..35, score P1 36..46, score P2 47..57,
    winner 58..59 (0 none, 1 P1, 2 P2, 3 draw), moving bit 60.
  - `df_tank(handle, idx) -> u32` = `x | y << 16` (for floating score placement).
  - `df_debug(handle) -> u64`: phase 0..2, impact x 3..12, impact y 13..22,
    crater px 23..38, last shot exploded bit 39.
  - Test-only: `df_test_scenario(handle, id)` (ids 0..6), `df_debug_solid`,
    `df_terrain_hash`.
- **Wasm memory:** `blood_alloc`/terrain rebuilds can grow Wasm memory and
  detach JS typed-array views. `web/host.js` rebuilds its `ImageData` view
  whenever `ex.memory.buffer` changes (`refreshPixelView`). Keep the pixel
  buffer pointer; never cache a typed-array view across Wasm calls.
- **Browser performance:** large blurred CSS `box-shadow`s on wide elements
  (the deck/stage) dropped headless rAF from 140 fps to ~50 fps on this
  machine; keep panels flat (borders/backgrounds only). The renderer avoids
  per-pixel divisions (soil colour LUT per row, ridges clipped at the terrain
  surface).

### Layout

```
package.blood              Blood package (name dustfall, toolchain 0.0.22, ffi df_*)
src/core/field.blood       constants: field, 120 Hz, physics, match rules (volleys, moves, wind, scoring)
src/core/rng.blood         SplitMix64 seeded RNG
src/core/trig.blood        integer sin/cos tables (0..180 and wrapped 360)
src/core/terrain.blood     solid/empty mask, hilly generation + blended tank pads, carve_circle
src/core/tank.blood        tank placement, own aim/power, muzzle geometry
src/core/ballistics.blood  fixed-point shell, wind, swept collision (<= 1/4 px substeps), trail ring
src/core/scoring.blood     hitbox distance, linear blast points, match outcome
src/core/settle.blood      falling dirt: support check near crater, DirtCell simulation
src/core/fx.blood          deterministic spark burst particles (i32 Q16.16, single-pass step)
src/core/sim.blood         Game state, phases, turns, volleys, input, moves, fire, explode, settle, rematch, events
src/app/render.blood       RGBA software renderer (sky, ridges, strata, dirt, tanks, fx, edge arrow)
src/app/exports.blood      df_* Wasm exports
tests/*_tests.blood        VM tests (rng, terrain, ballistics, scoring, settle, sim, match)
web/index.html, host.js, audio.js   thin browser host, control deck, Web Audio synth (no assets)
web/dustfall.wasm          build output (gitignored)
tools/build.mjs            blood build wrapper
tools/run.mjs              build + static server + open browser
tools/wasm-check.mjs       Node checks against the real Wasm module (incl. full match parity)
tools/play-test.mjs        headless Chrome CDP test: buttons, keys, full match, results, rematch, FPS, screenshots
docs/                      PLAN.md, capability.md, blood-version.md, blood-issues.md, screenshots/
experiments/capability/    Phase 1 capability probes (separate packages, not part of game)
```

### Where things go next (Phase 3+, not yet built)

- Weapons → `src/weapons/` data + shared behaviour modules (radius, points,
  behaviour, colours, sound recipe) with one shared shell/behaviour pipeline;
  keep every rule in Blood, add tests in `tests/` and extend
  `tools/wasm-check.mjs` for parity. No draft, AI or menu yet (Phases 6+).
- Tests go in `tests/<area>_tests.blood` with `namespace dustfall.tests.<area>`.

## Test coverage map (Phase 2 DONE WHEN)

| Requirement | VM tests (`blood test --engine vm`) | Wasm (`node tools/wasm-check.mjs`) |
|---|---|---|
| Full 10-volley match to a result and restart | `match: a full 10-volley match ends with a winner` (20 shots → P2 wins 0:680, hash `0xEAABE9F8A7012A63`), `match: Rematch restarts a finished match on a fresh map`, `match: equal scores at the end of volley 10 end in a draw` | scripted 20-shot match: phase Results, winner 2, 0:680, same terrain hash, MatchEnd event, inputs ignored, Rematch resets + new map, shot after rematch |
| Turn order | `match: turn order alternates and volleys advance`, `match: each tank keeps its own angle and power across turns` | full-match script checks expected turn before every shot; TURN events |
| Move limits | `match: moving slides 24 px, uses one of four moves, and blocks steep or out-of-field steps` (flat, slide timing, 4-move budget per player, 50 px cliff, 30 px drop, mid-step spike, 10 px rise, field edges) | move right via ABI: 24 px, one move used, second blocked while sliding |
| Wind effect | `ballistics: wind pushes the shell sideways`, `match: wind changes where a shot lands` (634 → 642 / 627), `match: wind is seeded, shared within a volley, and redrawn each volley` | scenarios 2/3: +10 → 642, -10 → 627 |
| Scoring incl. self-hits | `scoring: ...` (hitbox 100, linear falloff, 59 px = 1, 60 px = 0, diagonal), `sim: scenario 4 direct hit scores 100 for player 1`, `sim: scenario 5 self-hit scores 100 for the opponent` | scenarios 4/5 scores, TankHit payloads, tank drops |
| Falling dirt | `settle: ...` (support, detach 901 cells, visible fall, stacking, supported overhang), `sim: scenario 1 ... cut wall falls`, `sim: scenario 6 unsupported dirt falls with animation, then the turn ends` | scenario 1 wall falls/stacks (top row 119), scenario 6 dirt 1534 cells, settle 96 steps, chunk lands lower |
| Tank drop | `sim: scenario 4 ... drops player 2` (450 → 485, no fall damage), `sim: scenario 5 ...`, `sim: a tank whose ground is blasted away rests on the bottom edge` | scenarios 4/5 tank y = 485; match tanks stay on ground |
| Shell leaving sides/bottom | `ballistics: leaving the field ends the flight without an impact`, `match: shell leaving the sides or bottom ends the turn without a crater` | covered by scripted match misses (no Exploded event) |
| Same seed + inputs → identical VM/Wasm | full-match constants above, `sim: known new-game terrain for seed 1234` | full-match script asserts the same scores/winner/terrain hash; all scenario impacts match |
| Holds 60 fps | `df_render` ~2-4 ms/frame in Node | `tools/play-test.mjs`: > 100 fps headless Chrome at start and after a full match |
| HUD & flow | — (DOM) | `tools/play-test.mjs`: deck buttons (mouse holds/clicks), keyboard, ignored inputs in flight/results, floating score, turn banner, results screen, Rematch, edge arrow |

## Verified Blood 0.0.22 notes

Learned by compiling and running this project; re-check if the compiler changes.

- **Literal ranges are `u64`.** `for x in 0..960 { t.solid(x, y) }` fails:
  `expected i32, found u64`. Bind `let xi = x.to_i32()` or use `while` loops
  with typed counters. `for i in 0..9u64` + indexing arrays works directly.
- **`let` is mutable by default; `let mut x = ...` is rejected** (old syntax).
  Use `mut` only on parameters and call sites. `let n = 0; while n < 3000` is
  `untyped_literal`; annotate `let n: u32 = 0`. `let same = 0; same += 1`
  needs a type too.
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
  gives a zeroed `Vec<u8>` in one allocation (terrain mask, dirt work marks).
- **Methods** are companion functions: `pub fn Shell.step(mut s: Shell, ...)`
  called as `shell.step(...)`; dot calls supply `mut` automatically. `pub`
  fields are needed across namespaces; `priv` helpers stay file-local.
  Several `mut` fields of one struct can be passed to one call
  (`f(mut g.terrain, mut g.work, mut g.dirt)`).
- **`Vec.pop` fails `NotFound`**: `cells.pop() ?? fallback` discards it.
- **VM test byte cap (64 MiB per test).** The VM lane counts executed bytecode;
  a heavy test fails with `VM byte cap spent (67108864)`. Lessons:
  - `fx.step` dominates: keep particles small (`i32` Q16.16 fields, 80 sparks,
    life 26..79 steps) and remove expired ones by swap-remove in the same pass
    (no second `retain` pass).
  - Falling-dirt support check must not walk all 576k cells: compute each
    crater-column's bottom-connected run (`solid_from[x]`), skip cells at or
    below it, and only walk components of cells above it.
  - Split heavy tests: a 20-shot full match fits, but adding Rematch + another
    shot to the same test does not; test Rematch from a constructed Results
    state in its own test. Avoid calling `Game.new` + `load_scenario` many
    times in one test.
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
  `df_new`, new maps, terrain rebuilds).
- **`ui.web` limitation:** its browser renderer ignores the strokes/tris
  planes, has no audio and no additive blend (see `docs/blood-issues.md` and
  `docs/capability.md`); that is why the presentation is a JS Canvas host.
- **Windows native link is broken here** (`lld-link: could not open
  'kernel32.lib'`): environment limitation, not a Blood bug; see
  `experiments/capability/native-link-failure.txt`.

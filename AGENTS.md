# AGENTS.md — Dustfall Duel

Original turn-based artillery game in the Blood language. Read `docs/PLAN.md`
first. **Phase 3 (Weapons) Batches A and B are complete: framework, practice
range, match dealing/selection, Batch A (Thumper, Big Anvil, Pinpoint, Trident,
Hailstorm, Lantern Rain, Skipjack, Tumbler) and Batch B terrain weapons (Mole,
Scoop, Mudslinger, Spire). Batch C (energy/control/special: Cinder Flow, Sky
Lance, Arc Coil, Seeker, Shove, Vortex, Echo, Meteor Call) is next — do not
start it without being asked.** The 8 Batch C weapons exist in the data table
with their own points/cap/radius/colour/sound and future behaviour tags but
temporarily run as plain blasts (`resolve_impact` only special-cases terrain
weapons). Commit after each working step and run `blood check` after every
change.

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
    `MOVE_MAX_CLIMB = 14` px, when the tank would leave the field, or when
    the target tank body contains solid dirt (`body_clear`: a buried tank
    cannot drive through dirt until it is cleared). The slide takes
    `MOVE_ANIM_STEPS = 12` steps; firing and further moves are blocked while
    sliding.
  - **Wind:** signed acceleration in px/s^2, `WIND_MIN..WIND_MAX = -40..40`
    (`+` blows right), added to `vx` every step of a projectile. Drawn from
    the game RNG at match start and again after each completed volley; the
    same value applies to both players in that volley. Practice range wind is 0.
  - **Scoring** (`src/core/scoring.blood`): `blast_points(x, y, tank, max_points,
    radius)` gives up to the weapon's `points` per blast, falling linearly to
    0 at the weapon's `score_radius` px from the tank's hitbox (`x ± 26`,
    `y - 29 .. y`). Points always go to the player who does NOT own the hit
    tank, so hitting the opponent scores for the shooter and a self-hit scores
    for the opponent. Each weapon also has a per-turn cap (`stats.cap`): the
    points awarded to each recipient in one turn are accumulated in
    `turn_award[2]` and capped (e.g. Trident 60×3 capped at 120).
  - **Weapons** (`src/weapons/weapons.blood`): 20 weapons (ids 0..19, also
    colour/sound ids) as data rows (`Stats`: points, cap, radius,
    score_radius, color, sound, sparks, behaviour, p1..p6). The sim dispatches
    only on `behaviour` (`BEH_BLAST`, `BEH_SPLIT`, `BEH_FLARE`, `BEH_BOUNCE`,
    `BEH_ROLL`, `BEH_TUNNEL`, `BEH_TERRAIN`; Batch C tags exist but currently
    fall through to plain blasts). No per-weapon checks in the loop.
    Batch A: Thumper (basic blast), Big Anvil (wide blast), Pinpoint (tiny
    high-score blast), Trident (3-shell fan at apex), Hailstorm (8 scatter
    bomblets at apex), Lantern Rain (6 slow flares, fuse 300 steps, gravity
    90 px/s², wind ×1.5), Skipjack (up to 3 bounces, restitution 40%, extra
    ground friction 55%, min speed 55 px/s), Tumbler (rolls downhill:
    cap 260 px/s, 45 px/s² per slope px, brake 420 uphill / 140 flat, stop
    < 20 px/s or 360 steps).
    Batch B (named tuning constants in `weapons.blood`; tactical tools with
    low direct damage):
    - **Mole** (60 pts / cap 60 / r20 / sr44, `BEH_TUNNEL`): enters the ground
      at first contact and tunnels along its velocity direction for 240 px
      (radius 13, speed kept 70%, min 200 px/s), carving a tube, then blasts.
      Support is re-checked along the tunnel midpoint so undermined pillars fall.
    - **Scoop** (10 pts / cap 10 / r58 / sr30, `BEH_TERRAIN` op 0): carves a
      116×44 px elliptical bowl, detaches unsupported dirt; tiny direct damage.
    - **Mudslinger** (20 pts / cap 20 / r46 / sr36, op 1): drops a 110×48 px
      parabolic mound on the local surface; buries tanks in a pocket (tank
      body cells are never written).
    - **Spire** (20 pts / cap 20 / r28 / sr32, op 2): raises a 30×96 px
      narrow pillar from the impact point; blocks shots. If a tank blocks the
      pillar footprint, the dirt above it detaches and falls onto its roof.
    - **Edge rules:** added dirt (Mudslinger, Spire, falling dirt) never
      overwrites a tank body and never lifts/moves a tank; tank support is the
      first solid cell at or below its base row (`support_y`), so a buried tank
      stays buried, while removing dirt under a tank/pillar makes it fall.
      A buried tank can still aim and fire; a shot blocked along the barrel
      (pivot → muzzle crosses solid) explodes at the first solid pixel and can
      hurt its owner. A buried tank cannot drive until its body is clear.
      Terrain ops clamp to the field (edge effects stay in bounds).
  - **Combat pipeline:** up to 16 projectiles (`Projectile`, `fresh` flag
    skips the first tick), parallel trails (`Vec<Trail>`, 128 points), 16
    delayed effects (`Effect`), 12 flashes. A turn is `InFlight` while any
    projectile is active, then `Settling` (blast flash, dirt detach/fall, tank
    drop) until dirt and effects are done. Multi-blast turns accumulate dirt
    (`settle.detach_unsupported` appends) and score under the turn cap.
  - **Phases:** `Aiming -> InFlight -> Settling -> (next Aiming | Results)`.
    All input is ignored in `InFlight` and `Settling`; in `Results` only
    `INPUT_REMATCH` is accepted.
  - **Modes:** Match (default) and Practice range. Practice: any of the 20
    weapons via Q/E or buttons (cycles with wrap-around), unlimited shots
    (weapon not consumed, player 1 keeps the turn, scores accumulate), wind 0,
    unlimited moves (`PRACTICE_MOVES = 99`, shown as ∞), target tank movable
    Z/X (24 px, clamped to field), R resets the map (fresh terrain, keeps
    weapon, clears scores), plus practice-only test tools: T Pillar (raises a
    Spire-sized pillar between the tanks) and B Bury (drops a Mudslinger-sized
    mound over the shooter) so the Batch B edge cases can be tried directly.
    Match: each player is dealt 10 distinct random
    weapons (Fisher-Yates on the 20 ids after the volley-1 wind draw: P1 gets
    the first 10, P2 the last 10); each used once, auto-advance to the next
    unused slot, Q/E cycles only unused slots. Rematch deals fresh weapons.
  - **Shell leaving the field** through a side or the bottom ends the flight
    (`Outcome.Gone`): no crater, no score; a short settle then ends the turn.
  - **Settling:** unsupported dirt (solid cells no longer connected to the
    bottom row or side walls) detaches and falls as animated cells
    (`settle.step_dirt_tanks` never writes into a tank body — falling dirt
    rests on top of a tank), then tanks drop onto the first solid cell at or
    below their base (`support_y`; no fall damage, never lifted through dirt).
    A tank whose column is blasted away comes to rest on the bottom row
    (y = 599).
  - **Match end:** after player 2's 10th shot settles, higher score wins,
    equal scores are a draw. Rematch draws a new map seed from the game RNG
    and resets scores, volleys, moves, wind, tanks, weapons and terrain.
- **Events, not side effects:** the core queues packed `u64` events
  (`code | a << 8 | b << 24 | c << 40`, three 16-bit fields):
  `EVENT_FIRED = 1` (a shooter, b angle, c power | weapon << 8),
  `EVENT_EXPLODED = 2` (a x, b y, c weapon id), `EVENT_NEW_MAP = 3`,
  `EVENT_TANK_HIT = 4` (a victim, b points, c scorer), `EVENT_TURN = 5`
  (a next player, b volley), `EVENT_DIRT = 6` (a detached cells),
  `EVENT_MATCH_END = 7` (a winner 1/2/3, b score0, c score1).
  Helpers: `sim.event_code/a/b/c`. Audio and DOM effects (floating score,
  banner, results, weapon card) only react to these and HUD/weapon packs.
- **Presentation:** `src/app/render.blood` writes 960x600 RGBA pixels straight
  into Wasm memory: sky, stars, ridges (clipped at the terrain surface),
  world-space soil strata (keyed by absolute row, never by depth below the
  surface), rim highlight, falling dirt, tanks with an active-turn chevron,
  projectile trails/shell glow (weapon colour), top-edge markers while any
  projectile is above the field, blast flash/shockwave and additive sparks
  tinted from the weapon palette (`src/core/palette.blood`). The host blits
  with `putImageData`; the HUD, control deck, weapon card, banner, floating
  scores and results are DOM outside or over the canvas (the deck sits below
  the field and never covers terrain).
- **Wasm ABI** (`src/app/exports.blood`): every export is `df_*`; a match lives
  behind an opaque `u64` handle (`df_new(seed)`, `df_free(handle)`); state is
  borrowed with `std.hot.try_box_take` and restored with
  `defer { std.hot.box_put(...) }`. `df_step` caps one call at 32 steps.
  - `df_input(handle, action, down)`: 1 left, 2 right, 3 power up, 4 power
    down, 5 fire, 6 move left, 7 move right, 8 rematch, 9 weapon prev (Q),
    10 weapon next (E), 11 target left (Z, practice), 12 target right (X,
    practice), 13 reset map (R, practice), 14 test pillar (T, practice),
    15 test bury (B, practice).
  - `df_pop_event(handle) -> u64` packed event (0 = empty).
  - `df_hud(handle) -> u64`: angle 0..7, power 8..15, phase 16..18 (0 Aiming,
    1 InFlight, 2 Settling, 3 Results), turn bit 19, volley 20..23, wind+64
    24..30 (wind -40..40), moves left P1 31..33, P2 34..36, score P1 37..47,
    score P2 48..58, winner 59..60 (0 none, 1 P1, 2 P2, 3 draw), moving bit 61,
    barrel blocked bit 62 (`Game.barrel_blocked()`: current aim crosses solid
    dirt before the muzzle; the host shows a "BARREL BLOCKED" warning).
  - `df_weapons(handle) -> u64`: weapon id 0..4 (31 = none), mode bit 5 (0 match,
    1 practice), selected slot 6..9, unused slot masks P1 10..19 / P2 20..29,
    weapons remaining for the active player 30..34 (20 in practice).
  - `df_weapon_name(id, out)`, `df_weapon_desc(id, out)` (UTF-8 into caller
    buffer, return length), `df_weapon_stats(id) -> u64` (points 0..7, cap
    8..15, radius 16..23, score_radius 24..31, colour 32..36, sound 37..41,
    sparks 42..49, behaviour 50..53), `df_set_mode(handle, 0 match | 1 practice)`.
  - `df_tank(handle, idx) -> u32` = `x | y << 16` (for floating score placement).
  - `df_debug(handle) -> u64`: phase 0..2, impact x 3..12, impact y 13..22,
    crater px 23..38, last shot exploded bit 39, active projectiles 40..44,
    active effects 45..49, falling dirt cells 50..61 (clamped 12 bits).
  - Test-only: `df_test_scenario(handle, id)` (ids 0..6), `df_test_setup`,
    `df_test_tank`, `df_test_fill`, `df_test_impact(handle, weapon, x, y)`,
    `df_debug_solid`, `df_terrain_hash`.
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
src/core/field.blood       constants: field, 120 Hz, physics, match rules (volleys, moves, wind ±40, scoring, practice moves)
src/core/rng.blood         SplitMix64 seeded RNG
src/core/trig.blood        integer sin/cos tables (0..180 and wrapped 360)
src/core/terrain.blood     solid/empty mask, hilly generation + blended tank pads, carve_circle, carve_bowl, fill_rect, hash
src/core/tank.blood        tank placement, own aim/power, muzzle geometry
src/core/ballistics.blood  fixed-point shell, wind, swept collision (<= 1/4 px substeps), trail ring
src/core/scoring.blood     hitbox distance, linear blast points (weapon max/radius), match outcome
src/core/settle.blood      falling dirt: support check near crater, DirtCell simulation (appends for multi-blast; step_dirt_tanks avoids tank bodies)
src/core/fx.blood          deterministic palette-tinted spark bursts (i32 Q16.16, single-pass step, append bursts)
src/core/palette.blood     shared neon palette (20 weapon colours + warm white)
src/core/projectile.blood  Projectile (<=64 B), Trail, Effect, Flash structs and pools constants
src/weapons/weapons.blood  20-weapon data table: stats, behaviour tags, names, descriptions
src/core/sim.blood         Game state, modes, loadouts, selection, projectiles, effects, behaviours, blasts, settle, rematch, events
src/app/render.blood       RGBA software renderer (sky, ridges, strata, dirt, tanks, trails/shells, fx, edge markers)
src/app/exports.blood      df_* Wasm exports
tests/*_tests.blood        VM tests (rng, terrain, ballistics, scoring, settle, sim, match, weapons, terrain_weapons)
web/index.html, host.js, audio.js   thin browser host, weapon card + mode toggle, Web Audio synth per weapon (no assets)
web/dustfall.wasm          build output (gitignored)
tools/build.mjs            blood build wrapper
tools/run.mjs              build + static server + open browser
tools/wasm-check.mjs       Node checks against the real Wasm module (incl. full match parity)
tools/play-test.mjs        headless Chrome CDP test: buttons, keys, full match, results, rematch, FPS, screenshots
docs/                      PLAN.md, capability.md, blood-version.md, blood-issues.md, screenshots/
experiments/capability/    Phase 1 capability probes (separate packages, not part of game)
```

### Where things go next (Phase 3 Batch C+, not yet built)

- Batch C (energy/control/special): Cinder Flow, Sky Lance, Arc Coil, Seeker,
  Shove, Vortex, Echo, Meteor Call — implement `BEH_LIQUID/BEAM/CHAIN/HOMING/
  KNOCKBACK/VORTEX/ECHO/METEOR` (Echo/Meteor use the existing `Effect` slots;
  the data rows already carry their params and tags, and currently fall
  through to plain blasts). Replace `is_placeholder` checks/tests then.
- Detailed VFX are Phase 4; no draft, AI or menu yet (Phases 6+).
- Tests go in `tests/<area>_tests.blood` with `namespace dustfall.tests.<area>`.

## Test coverage map (Phase 3 Batch B DONE WHEN)

| Requirement | VM tests (`blood test --engine vm`) | Wasm (`node tools/wasm-check.mjs`) |
|---|---|---|
| Batch B weapons: Mole, Scoop, Mudslinger, Spire | `terrain weapons: Batch B data is named, tactical and implemented`, `Mole tunnels through dirt then blasts`, `Scoop carves a wide shallow bowl`, `Mudslinger drops a parabolic mound`, `Spire raises a narrow grounded pillar`, `Spire pillar blocks shots` | stats + fingerprints: Mole (760,599) `0x0291718F14CF7CC2`, Scoop 4061 px `0xF5EE9BF6D5A617E0`, Mudslinger `0x49F8A0A30912AC69`, Spire `0x9CAE491AF9455DA5` |
| Point caps (tactical, low direct damage) | `terrain weapons: Batch B per-turn caps` (Mole 60, Scoop 10, Mudslinger 20, Spire 20, self-hits capped for recipient) | Wasm Mudslinger double-blast cap 20; stats carry caps |
| Added dirt never overwrites a tank or moves it | `Mudslinger mound buries a tank without overwriting it`, `Spire at a tank never overwrites or moves it`, `falling dirt lands on a tank, never inside it` | Wasm bury/spire body-empty + roof checks; falling dirt VM test |
| Buried tank aims/fires; barrel block hurts owner; cannot drive until cleared | `buried tank aims and fires; blocked barrel hurts owner; drive blocked until cleared` (aim 46, power 61, impact near tank, score to P2, move fails then succeeds) | Wasm same via ABI (bury tool, impact (208,420), scores [0,98], move blocked then x=224) |
| Removing dirt under tank/pillar makes it fall | `Scoop removes dirt under a tank, and the tank falls`, `Scoop removes dirt under a pillar, and it falls`, `Mole tunnel under a pillar makes the pillar top fall` | Wasm Scoop tank drop y=445, Scoop pillar detach (dirt 1304), Mole pillar detach (dirt 1723, top 376) |
| Effects at field edges stay in bounds | `field edge effects stay in bounds (Spire, Mudslinger)`, `field edge effects stay in bounds (Scoop, Mole)` | Wasm Spire at x=0, Mudslinger at x=959 clipped |
| Practice range tools for each case | `practice range pillar and bury tools work only in practice` | Wasm Pillar/Bury inputs; play-test Bury (drive blocked, blocked shot, clear+drive), Pillar blocks shot, Mole/Scoop/Mudslinger/Spire live cards + sounds + screenshots |
| Holds 60 fps | `df_render` ~2 ms/frame in Node | `tools/play-test.mjs`: start, Hailstorm multi-blast, after rematch all > 130 fps |

## Test coverage map (Phase 3 Batch A DONE WHEN)

| Requirement | VM tests (`blood test --engine vm`) | Wasm (`node tools/wasm-check.mjs`) |
|---|---|---|
| 20-weapon data table, distinct colours/sounds | `weapons: data table has 20 valid, distinct weapons` | `df_weapon_name/desc/stats` for Thumper, Trident, Skipjack, Tumbler |
| Match deal: 10 distinct seeded weapons each, used once, auto-advance | `weapons: match deals 10 distinct weapons per player, seeded`, `weapons: selection cycles unused slots and firing consumes the weapon once` | `df_weapons` seed 1234 deal, full-match script uses all 20 distinct weapons once; play-test cycles and fires all 20 |
| Per-turn point cap | `weapons: each weapon's points are capped per player per turn` (Trident 60×3 -> 120, self-hits capped for recipient) + cap checks in each weapon test | VM/Wasm fingerprints cover Trident 53, Skipjack 74; caps tested on VM; Wasm weapon stats carry cap |
| Practice range | `weapons: practice range has all weapons and unlimited shots and moves`, `weapons: practice target moves, map resets, and mode switches to a dealt match` | practice range: any weapon, calm wind, unlimited weapons/moves, Q/E cycle, target 24 px, reset map, set_mode deal |
| Thumper / Big Anvil / Pinpoint | `weapons: Thumper ...`, `weapons: Big Anvil ...`, `weapons: Pinpoint has a tiny crater`, `weapons: Pinpoint scores 150 and caps there` | fingerprints: Thumper 1847 px `0x53DA6C3B2F70CB18`, Anvil 4627 px `0x7C4ED4A115D33C28`, Pinpoint 415 px `0x4C67CCE5EFAA38E8` |
| Trident / Hailstorm / Lantern Rain (multi-projectile, delayed) | `weapons: Trident splits into three shells at apex...`, `weapons: Hailstorm bursts into eight bomblets...`, `weapons: Lantern Rain releases six slow flares...` | fingerprints: Trident 3 shells/3 blasts/53 pts, Hailstorm 8/8, Lantern 6/6, exact hashes |
| Skipjack / Tumbler (terrain-following) | `weapons: Skipjack bounces off the ground...`, `weapons: Tumbler rolls downhill...` (bounces, roll start, roll distance, cap) | fingerprints: Skipjack bounces to (830,450) 74 pts; Tumbler rolls to (644,550), exact hashes |
| Buried/moved/edge tanks don't break turns | `weapons: buried, moved and edge tanks do not break turns` | scenario 4/5 tank drops + full match |
| Holds 60 fps | `df_render` ~2 ms/frame in Node | `tools/play-test.mjs`: start, Hailstorm multi-blast, after rematch all > 130 fps; Node render 2.1 ms/frame |
| Host UI & flow | — (DOM) | `tools/play-test.mjs`: weapon card + Q/E + buttons, practice range (target Z/X, reset R, 8 Batch A weapons, floater), match auto-advance, full match with all 20 weapons, per-weapon sounds, results, Rematch, edge arrow |

## Phase 2 (Match rules) test map

Phase 2 coverage is unchanged and still in the VM/Wasm suites: full 10-volley
match to a result and restart, turn order, move limits, wind, scoring incl.
self-hits, falling dirt, tank drop, shells leaving the field, VM/Wasm parity,
60 fps and HUD/flow (see the `match`/`sim`/`scoring`/`settle`/`ballistics`
tests and `tools/wasm-check.mjs` scenarios 0..6). Constants were re-baselined
for Phase 3 (wind ±40, weapon deal, palette particles): full scripted match
ends P2 wins 0 : 696, terrain hash 0x90CDB01C163798F0; wind ±40 lands 665 / 604.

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

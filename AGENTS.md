# AGENTS.md — Dustfall Duel

Original turn-based artillery game in the Blood language. Read `docs/PLAN.md`
first. **Phases 1–5 are complete. Phase 5 (Audio) is done: fully synthesized
Web Audio engine with per-weapon launch/flight/impact, layered explosions,
speed-following shell whistle, delayed-effect warnings, movement/hit/dirt/UI/
turn/map/low-score/win/draw sounds, wind ambience, generative gameplay and
results music with ducking, master/music/effects mixer + mute (localStorage),
voice limit, limiter, screen-position panning, pitch variation, clean stopAll,
tab-hidden suspend, and a practice "sound test" that plays all 77 named sounds.
Phase 6 (Game flow and AI) is next — do not start it without being asked.**
VFX and audio never affect rules, scoring, wind, RNG or match results.
Commit after each working step and run `blood check` after every change.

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

# Headless-browser audio verification: offline render of all 77 sounds + stress mix, live voice/node baseline,
# tab-hidden suspend, stopAll, mixer persistence
node tools/audio-check.mjs           # --headed

# Multi-match leak / slowdown probe (fast-forwarded matches): audio node/gain/listener counts, heap, FPS
node tools/leak-check.mjs            # --matches 5, --build, --headed
```

`blood` may not be on a fresh shell's PATH; `tools/build.mjs` and `run.mjs`
fall back to `%LOCALAPPDATA%\Programs\Blood\bin`. For direct `blood` calls:
`$env:Path = "$env:LOCALAPPDATA\Programs\Blood\bin;$env:Path"`.

Before calling a change done: `blood check`, `blood lint`,
`blood test --engine vm`, `node tools/wasm-check.mjs --build`,
`node tools/play-test.mjs` and `node tools/audio-check.mjs` must all pass
(plus `node tools/leak-check.mjs` for host/audio/memory changes). Screenshots
and JSON evidence land in `docs/screenshots/`.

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
  - **Moves:** `A`/`D` or deck buttons (`A` = left, `D` = right),
    `MOVES_PER_MATCH = 4` per player, `MOVE_PX = 24` px per move. `try_move`
    walks the 24 px path in 1 px steps following the ground (so normal hills
    and shallow craters are drivable); a move is blocked with no move spent
    by the field edge, the other tank (center separation < 53 px), dirt
    overhead in the tank's own column (buried tank), or a wall / steep
    climb or drop where adjacent ground height changes by more than
    `MOVE_MAX_STEP = 10` px (path or hull footprint; generated hills are
    <= 5 px/column, shallow crater rims <= 10 px). `Game.move_block` records
    the reason (0 none, 1 too steep, 2 blocked; exported as
    `df_move_block`; host shows "TOO STEEP" / "BLOCKED" beside MOVE). The
    slide takes `MOVE_ANIM_STEPS = 12` steps and samples the ground each
    step; firing and further moves are blocked while sliding.
  - **Aim/power presses:** `Game.set_hold` applies +1/-1 immediately on a new
    press (one tap = exactly 1; Left increases aim toward 180 = screen left,
    Right decreases aim toward 0 = screen right, for both players; Up/Down
    change power). Holding waits `HOLD_DELAY_STEPS = 36` steps (300 ms at
    120 Hz) then repeats every `AIM_HOLD_STEPS = 2` steps (60/s) until
    released. Repeated down while already held is ignored (OS key repeat safe
    in host too via `e.repeat`); window blur releases held keys and on-screen
    hold buttons via `releaseHeld` -> `df_input(..., false)`. Keys and deck
    buttons use the same down/up path (`Game.hold_delay` / `hold_repeat` per
    bit).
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
    `BEH_ROLL`, `BEH_TUNNEL`, `BEH_TERRAIN`, `BEH_LIQUID`, `BEH_BEAM`,
    `BEH_CHAIN`, `BEH_HOMING`, `BEH_KNOCKBACK`, `BEH_VORTEX`, `BEH_ECHO`,
    `BEH_METEOR`). No per-weapon checks in the loop.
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
      hurt its owner (`Game.barrel_blocked()` drives the HUD warning). A buried
      tank cannot drive until its body is clear. Terrain ops clamp to the
      field (edge effects stay in bounds).
    Batch C (named tuning constants in `weapons.blood`):
    - **Cinder Flow** (25 pts / cap 100 / r14 / sr30, `BEH_LIQUID`): parent
      impact releases 10 seeded liquid droplets (`PK_LIQUID`, spread 26 px,
      initial speed 60..140 px/s). Droplets roll downhill along the terrain
      (slope accel 70, flat friction 90, uphill 260 px/s², cap 140 px/s, stop
      < 20 px/s or 160 steps), pool, burn 36 steps, then burst (each blast
      25 pts under the 100 cap).
    - **Sky Lance** (90 pts / cap 90 / r26 / sr50, `BEH_BEAM`): marks the
      column, waits 80 steps (warning column rendered), then strikes a 29 px
      wide vertical beam (carve depth 24 px below impact, length 420 px up),
      scoring tanks in the column with linear falloff from the column rect.
    - **Arc Coil** (70 pts / cap 100 / r20 / sr44, `BEH_CHAIN`): 10 px zap
      blast at impact, then lightning chains up to 3 links from point to
      point to nearest un-hit tanks within 220 px; each link deals
      70*(220-d)/220 points; arcs drawn for 10 steps (`EK_CHAIN`). Direct hit
      is 70 + 70 capped at 100.
    - **Seeker** (75 pts / cap 75 / r28 / sr54, `BEH_HOMING`): homes toward
      the opponent tank's hitbox centre for up to 240 steps with 220 px/s²
      steering, turn rate limited to 55 deg/s and max speed 520 px/s; gravity
      and wind still apply and it can miss (e.g. fired backwards off the field).
    - **Shove** (45 pts / cap 45 / r36 / sr50, `BEH_KNOCKBACK`): blast then
      pushes tanks within 160 px away from the blast by up to 40 px (linear
      falloff); `move_tank_horizontal` stops at the field edge, 53 px
      separation from the other tank, or solid dirt; the settle phase drops it
      onto lower ground.
    - **Vortex** (65 pts / cap 65 / r44 / sr60, `BEH_VORTEX`): 24-step delayed
      implosion (`EK_VORTEX`); carves a 16 px crater, detaches unsupported
      dirt, pulls loose dirt cells within 80 px up to 36 px toward the centre
      and pulls nearby tanks within 170 px up to 36 px inward (same collision
      rules as Shove), then scores under the 65 cap.
    - **Echo** (55 pts / cap 110 / r32 / sr56, `BEH_ECHO`): blasts immediately
      and queues `EK_ECHO` for a second identical blast at the same spot after
      30 steps (55 + 55 capped at 110).
    - **Meteor Call** (100 pts / cap 100 / r58 / sr68, `BEH_METEOR`): marks the
      impact, waits 120 steps (`EK_METEOR`), then drops 4 seeded secondary
      meteors (radius 16, scattered within 26 px via game RNG) and the main
      meteor at the mark (radius 58); all damage shares the 100 cap.
    - **Hard limits:** every effect uses a bounded timer (80/120/30/24/10
      steps), liquid droplets cap at 160 roll + 36 burn steps, projectiles cap
      at `MAX_FLIGHT_STEPS`, so no turn can hang. Blocked-barrel shots are
      always one plain blast at the barrel (`do_blast`), never delayed effects.
  - **Combat pipeline:** up to 16 projectiles (`Projectile`, `fresh` flag
    skips the first tick), parallel trails (`Vec<Trail>`, 128 points), 16
    delayed effects (`Effect`: EK_ECHO, EK_METEOR, EK_BEAM, EK_VORTEX,
    EK_CHAIN), 12 flashes. A turn is `InFlight` while any projectile or effect
    is active, then `Settling` (blast flash, dirt detach/fall, tank drop) until
    dirt and effects are done. Multi-blast turns accumulate dirt
    (`settle.detach_unsupported` appends) and score under the turn cap.
    Renderer draws effect visuals too (beam warning column, meteor mark, echo
    ring, vortex rings, chain arcs) and small liquid droplets.
  - **Phases:** `Aiming -> InFlight -> Settling -> (next Aiming | Results)`.
    All input is ignored in `InFlight` and `Settling`; in `Results` only
    `INPUT_REMATCH` is accepted.
  - **Modes:** Match (default) and Practice range. Practice: any of the 20
    weapons via Q/E or buttons (cycles with wrap-around), unlimited shots
    (weapon not consumed, player 1 keeps the turn, scores accumulate), wind 0,
    unlimited moves (`PRACTICE_MOVES = 99`, shown as ∞), target tank movable
    Z/X (24 px, clamped to field), R resets the map (fresh terrain, keeps
    weapon, clears scores), plus practice-only test tools: T Pillar (raises a
    Spire-sized pillar between the tanks), B Bury (drops a Mudslinger-sized
    mound over the shooter) and G Demo all weapons (fires weapons 0..19 in turn
    on a clean flat range with a 24-step gap, cancels on Reset map / mode
    switch; HUD bit 63 shows the demo running). Match: each player is dealt 10
    distinct random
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
- **Presentation & VFX (cosmetic only):** `src/app/render.blood` writes
  960x600 RGBA pixels straight into Wasm memory. Phase 4 VFX:
  - `src/core/vfx.blood` holds pooled cosmetic particles (glow, ember, smoke,
    soil debris; `Vec` capped at 384), 16 rings (shock/dust/vortex/echo), 24
    persistent scorch marks, and its own cosmetic `rng` seeded from the game
    seed. It is advanced in `Game.step` and never read by any rule; the rules
    RNG stream is untouched, so effects on/off/reduced give identical terrain,
    scores, winner and steps (tested VM + Wasm full match). Cosmetic tank
    timers (`recoil`, `muzzle_flash`, `hit_flash`, `damage`, `last_weapon`) are
    likewise presentation-only.
  - Per-weapon launch (`vfx.launch` + `weapon_launch`), trail/shell styles,
    flash styles and impact (`vfx.impact` + `weapon_impact`) for all 20
    weapons; priority visuals: Sky Lance warning column + vertical beam, Arc
    Coil jagged bolts + chain arcs, Vortex spiral/rings + inward debris,
    Meteor Call mark + incoming streak + radial streaks, Cinder Flow flame
    droplets/trail/scorch.
  - Renderer: twinkling stars, slowly drifting parallax ridges, wind-driven
    dust streaks showing wind direction, tank recoil/muzzle flash/hit flash/
    damage smoke, scorch decals on solid ground, blast light tinting nearby
    ground, additive VFX particles/smoke/debris, existing flashes/sparks.
  - Settings flags in `Game.vfx_flags` (`FLAG_REDUCED=1`, `FLAG_NO_FLASHES=2`,
    `FLAG_OFF=4`; set via `df_set_vfx`; core defaults to `FLAG_OFF`, host
    enables per settings). `FLAG_OFF` skips spawning and drawing cosmetic VFX;
    reduced halves counts and skips extra layers; flashes off skips flash
    cores/rings/ground light and muzzle/hit flash. Host toggles: screen shake,
    flashes & light, reduced particles; reduced-motion preference forces shake
    and slow motion off and defaults flashes off/reduced particles on.
  - Host-only: screen shake (bounded CSS canvas transform, max 5 px, 230 ms),
    slow motion on TankHit (260 ms at 0.35x wall-clock playback; only scales
    the step accumulator, `df_step` still advances whole fixed 120 Hz steps),
    settings persisted in localStorage. No full-screen flashes.
  The host blits with `putImageData`; the HUD, control deck, weapon card,
  banner, floating scores, settings panel and results are DOM outside or over
  the canvas (the deck sits below the field and never covers terrain).
  Layout: `#app` fills the window (`100vw x 100dvh`, CSS grid rows: compact
  topbar / `#stage-wrap` 1fr / compact deck), `fitStage()` sizes `#stage` to
  fit `#stage-wrap` at 16:10 (called on boot, resize, ResizeObserver,
  visualViewport, fullscreenchange, mode changes and when `#stage-wrap` size
  changes in the frame loop). The canvas backing store stays 960x600 and CSS
  scales it with `image-rendering: pixelated/crisp-edges`; `fieldPoint()`
  maps client mouse/touch coordinates into 960x600 logical pixels at any
  size. Fullscreen: topbar button and `F` key toggle
  `document.documentElement.requestFullscreen()` (pseudo-fullscreen CSS
  fallback if the browser refuses); `Esc` exits; `fullscreenchange` updates
  the button label and refits. Browser layout checks cover 1366x768 and
  1920x1080 (`phase5-layout-*.png`).
- **Audio (Phase 5, cosmetic only):** `web/audio.js` synthesizes all PCM in
  code (no asset files, deterministic seeded synthesis) and plays it through
  Web Audio. Graph: `sfxGain` / `musicVolGain -> duckGain` -> `masterGain` ->
  DynamicsCompressor limiter -> destination. Mixer (`master`, `music`, `sfx`,
  `muted`) persists in localStorage `dustfall-audio-mixer` and is controlled by
  sliders + mute in the settings panel. One-shot effects use a voice cap
  (`MAX_VOICES = 24`, oldest voice stolen), slight random pitch, StereoPanner
  pan from screen x, and disconnect source/gain/pan on `ended` or `stopAll`.
  Loop beds (wind ambience, flight voice, delayed-effect warning, music) are
  stopped/disconnected on `stopAll`/rematch/mode switch and restart on the next
  frame. `visibilitychange` suspends the context when hidden and resumes with
  beds when visible. Music: short original generative gameplay/results loops,
  kept below SFX and ducked (`duckGain`) for large blasts. Event mapping is
  host-side from core events (`EVENT_FIRED` launch, `EVENT_EXPLODED` layered
  impact sized by blast radius, `EVENT_TANK_HIT` hit/low-score, `EVENT_DIRT`
  dirt, `EVENT_TURN` turn chime, `EVENT_NEW_MAP` map sound, `EVENT_MATCH_END`
  win fanfare/draw + results music). Per-weapon launch/flight/impact recipes
  cover all 20 weapons; flight loop playbackRate/gain follow shell speed from
  `df_shell_audio`, delayed effects (Sky Lance beam, Meteor Call, Vortex, Echo)
  play warning loops driven by `df_audio_fx` and impacts from real events
  (Cinder Flow droplets / Echo second blast / meteor strikes trigger their own
  `EVENT_EXPLODED`). Practice "sound test" (`Y` key or SOUND TEST button, host
  only, cancelled by gameplay input/mode switch/hidden tab) plays all 77 named
  sounds in order with an on-screen label. Offline renders use
  `OfflineAudioContext` for `tools/audio-check.mjs`.
- **Wasm ABI** (`src/app/exports.blood`): every export is `df_*`; a match lives
  behind an opaque `u64` handle (`df_new(seed)`, `df_free(handle)`); state is
  borrowed with `std.hot.try_box_take` and restored with
  `defer { std.hot.box_put(...) }`. `df_step` caps one call at 32 steps.
  - `df_input(handle, action, down)`: 1 left, 2 right, 3 power up, 4 power
    down, 5 fire, 6 move left, 7 move right, 8 rematch, 9 weapon prev (Q),
    10 weapon next (E), 11 target left (Z, practice), 12 target right (X,
    practice), 13 reset map (R, practice), 14 test pillar (T, practice),
    15 test bury (B, practice), 16 demo all weapons (G, practice).
  - `df_pop_event(handle) -> u64` packed event (0 = empty).
  - `df_hud(handle) -> u64`: angle 0..7, power 8..15, phase 16..18 (0 Aiming,
    1 InFlight, 2 Settling, 3 Results), turn bit 19, volley 20..23, wind+64
    24..30 (wind -40..40), moves left P1 31..33, P2 34..36, score P1 37..47,
    score P2 48..58, winner 59..60 (0 none, 1 P1, 2 P2, 3 draw), moving bit 61,
    barrel blocked bit 62 (`Game.barrel_blocked()`: current aim crosses solid
    dirt before the muzzle; the host shows a "BARREL BLOCKED" warning), demo
    running bit 63 (practice demo all weapons).
  - `df_weapons(handle) -> u64`: weapon id 0..4 (31 = none), mode bit 5 (0 match,
    1 practice), selected slot 6..9, unused slot masks P1 10..19 / P2 20..29,
    weapons remaining for the active player 30..34 (20 in practice).
  - `df_weapon_name(id, out)`, `df_weapon_desc(id, out)` (UTF-8 into caller
    buffer, return length), `df_weapon_stats(id) -> u64` (points 0..7, cap
    8..15, radius 16..23, score_radius 24..31, colour 32..36, sound 37..41,
    sparks 42..49, behaviour 50..53), `df_set_mode(handle, 0 match | 1 practice)`.
  - `df_tank(handle, idx) -> u32` = `x | y << 16` (for floating score placement).
  - `df_move_block(handle) -> u32`: reason of the last failed move attempt
    (0 none, 1 too steep, 2 blocked: field edge / other tank / buried / no
    moves left). Cosmetic HUD hint; set by `Game.try_move`.
  - `df_debug(handle) -> u64`: phase 0..2, impact x 3..12, impact y 13..22,
    crater px 23..38, last shot exploded bit 39, active projectiles 40..44,
    active effects 45..49, falling dirt cells 50..61 (clamped 12 bits).
  - `df_set_vfx(handle, flags)` sets cosmetic VFX flags (1 reduced particles,
    2 flashes off, 4 VFX off); `df_vfx_debug(handle) -> u64` packs particle
    count 0..15, rings 16..23, scorch 24..31, flags 32..39, recoil P1 40..43,
    muzzle flash P1 44..47, hit flash P1 48..51, hit flash P2 52..55.
  - `df_shell_audio(handle) -> u64` (read-only cosmetic hint): first active
    projectile packed x 0..9, y 10..19, speed px/s 20..31, weapon 32..36,
    kind 37..39, active bit 40; 0 when no shell is active.
  - `df_audio_fx(handle) -> u64` (read-only cosmetic hint): first active delayed
    effect kind 0..2 (0 none, 1 echo, 2 meteor, 3 beam, 4 vortex, 5 chain),
    x 3..12, y 13..22, weapon 23..27, timer 28..39; 0 when none.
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
src/core/vfx.blood         cosmetic VFX pools (particles/rings/scorch, own RNG, flags, per-weapon launch/impact)
src/core/palette.blood     shared neon palette (20 weapon colours + warm white)
src/core/projectile.blood  Projectile (<=64 B), Trail, Effect, Flash structs and pools constants
src/weapons/weapons.blood  20-weapon data table: stats, behaviour tags, names, descriptions
src/core/sim.blood         Game state, modes, loadouts, selection, projectiles, effects, behaviours, blasts, settle, rematch, events
src/app/render.blood       RGBA software renderer (sky, ridges, strata, dirt, tanks, trails/shells, fx, edge markers)
src/app/exports.blood      df_* Wasm exports
tests/*_tests.blood        VM tests (rng, terrain, ballistics, scoring, settle, sim, match, weapons, terrain_weapons, energy_weapons, vfx, demo)
web/index.html, host.js, audio.js   thin browser host, weapon card + mode toggle, synthesized Web Audio engine + mixer/music/sound test (no assets)
web/dustfall.wasm          build output (gitignored)
tools/build.mjs            blood build wrapper
tools/run.mjs              build + static server + open browser
tools/wasm-check.mjs       Node checks against the real Wasm module (incl. full match parity and audio-hint parity)
tools/play-test.mjs        headless Chrome CDP test: buttons, keys, full match, results, rematch, mixer, sound test, FPS, screenshots
tools/audio-check.mjs      headless Chrome offline audio renders, live voice/node baseline, suspend, stopAll, mixer persistence
tools/leak-check.mjs       multi-match memory/audio-node/listener/FPS probe
docs/                      PLAN.md, capability.md, blood-version.md, blood-issues.md, screenshots/
experiments/capability/    Phase 1 capability probes (separate packages, not part of game)
```

### Where things go next (Phase 6+, not yet built)

- Phase 6 Game flow and AI: menu, draft screen, AI levels, results flow,
  settings screen (no draft, AI or menu yet).
- Tests go in `tests/<area>_tests.blood` with `namespace dustfall.tests.<area>`.

## Test coverage map (Playtest fixes: aim direction, movement, fullscreen, presses)

| Fix | VM tests (`blood test --engine vm`) | Browser (`tools/play-test.mjs`) |
|---|---|---|
| 1. Angle direction: Left swings toward screen left, Right toward screen right, both players, keys + on-screen arrows | `match: Left arrow swings toward screen left and Right toward screen right for both players`; `sim: aim/power taps change exactly 1...`; `terrain weapons: buried tank aims...` | practice: tap/hold Left/Right keys and `#aim-left`/`#aim-right`; full match: player 2 arrows at 135° -> 136 -> 135 both keys and buttons |
| 2. Movement: cause was `body_clear` rejecting the rectangular hull against uphill terrain even on flat pads (midpoint/target height delta 0, 34–42 solid cells in hull footprint); now 1 px ground-following path + local hull wall check; blocked shows reason and uses no move | `movement: flat ground, gentle slope, wall, edge, other tank and blocked reasons`; `movement: gentle 10 px slope...`; `movement: shallow Thumper crater is drivable`; `movement: generated hills are drivable across seeds 1&2 / 3&7 / 42&55 / 777&2024` (8 seeds, 4 moves each + P2); `match: moving slides 24 px...`; buried tank tests | real match: D/A keys and `#move-right`/`#move-left` buttons move 24 px and use one move each; blocked move at 0 moves stays put and shows `BLOCKED`; pillar shows `TOO STEEP`; buried tank drive blocked then cleared moves; Wasm `df_move_block` reason checks |
| 3. Fullscreen/full-window 16:10 layout, compact bars, no scrolling/overlap, sharp pixels, pointer mapping, Fullscreen button + F + Esc | — (host/CSS; layout not in VM) | layout checks at 1366x768 (stage 992x620) and 1920x1080 (stage 1491x932), ratio 1.600, scroll == viewport, no bar overlap, crisp-edges, `fieldPoint` center/quarter mapping; F key and button toggle, Esc exits, label updates; screenshots `phase5-layout-1366x768.png`, `phase5-layout-1920x1080.png` |
| 4. Presses: tap = exactly 1; hold waits 300 ms then repeats 60/s; keys and buttons same; OS repeat ignored; blur releases held keys/buttons | `sim: aim/power taps change exactly 1; holding waits 300 ms then repeats; clamps; P2 untouched`; `match: each tank keeps its own angle and power across turns`; `terrain weapons: buried tank aims...` | one tap of Arrow keys/Up/Down and `#aim-*`/`#power-*` changes exactly 1; autoRepeat keydown ignored; hold key angle 46@80ms -> 53@380ms -> 64@560ms -> stop; hold `#power-up` 71 -> 78 -> 89 -> stop; window blur stops held key and held button; full match P2 taps |

## Test coverage map (Phase 5 Audio DONE WHEN)

| Requirement | Evidence |
|---|---|
| Audit existing sounds; 20 weapons have recognizable launch, flight and impact; delayed weapons match visual timing | `tools/audio-check.mjs` renders all 77 named sounds via OfflineAudioContext (min RMS 0.036, worst peak 0.693, 0 clipping, 0 silent); `play-test.mjs` checks all 20 weapon cards/sounds, demo 20/20, Echo blocked barrel single blast; delayed effects drive `df_audio_fx` warnings (beam/meteor/vortex/echo) and real `EVENT_EXPLODED` impacts (Cinder droplets, Echo 2nd blast, Meteor strikes) |
| Layered explosions sized to blast (low thump, noise burst, debris tail) | `synthImpact` layers low sine thump, filtered noise burst, crack and seeded debris tail scaled by blast radius; offline render + 8-impact stress mix through limiter: peak 0.878, 0 clipping, RMS 0.253 |
| Shell whistle follows speed; tank move, hit, dirt settling, wind ambience, UI, turn change, low-score, win sounds | Flight loop playbackRate/gain driven by `df_shell_audio` speed + screen pan; event mappings in host; sound test plays all named extras (Tank move, Tank hit, Low score, Dirt settle, Settle thud, Wind ambience, UI click, Turn change, New map, Win fanfare, Draw chord) |
| Original generative gameplay/results music, quieter than effects, ducked under big blasts | `synthMusic` seeded 8 s gameplay / 6 s results loops, normalized bed under SFX; `play-test.mjs`: results switch music loop, ducks 34 during full match |
| Mixer: master, music, effects + mute saved in localStorage | `play-test.mjs`: sliders/mute update engine, labels and localStorage, restore defaults; `audio-check.mjs`: save to localStorage and restore on reload |
| Limit simultaneous voices, limiter, pan by screen position, pitch variation, clean stopAll, suspend when hidden | `MAX_VOICES=24` oldest-steal + DynamicsCompressor limiter + StereoPanner + random pitch in `web/audio.js`; `audio-check.mjs`: voices rise and return to baseline, tab hidden suspends and visible resumes, stopAll disconnects to persistent baseline (next frame rebeds); `leak-check.mjs --matches 5`: liveGains stable at 6, live sources 2 after each match, listeners persistent 52 / transient 2, DOM 144, heap bounded, FPS ~138–145 |
| Sound is cosmetic: identical results audio on/off | `wasm-check.mjs`: audio hints polled every step of the full 20-weapon match gives identical hash/scores/steps/fired order; audio only reads events/hints |
| Practice sound test plays every sound by name | `play-test.mjs`: SOUND TEST button plays all 77 names in order with label (screenshot `phase5-sound-test.png`), all 23 sound key groups increment, returns to 2 voices / 11 nodes; `sound-test` disabled in match |
| No clipping / no silent sounds offline | `tools/audio-check.mjs` + `docs/screenshots/audio-check.json` |
| Voice/node counts return to baseline after a match; frame times no worse | `play-test.mjs`: Rematch leaves 2 voices / 11 live nodes / 0 SFX voices, post-match FPS passes; `leak-check.mjs`; `play-test` start/stress/post-match FPS all pass (start 144 fps, Hailstorm 144.5, stress 97.1, post-rematch 132.1) |

## Test coverage map (Phase 4 VFX DONE WHEN)

| Requirement | VM tests (`blood test --engine vm`) | Wasm / browser (`wasm-check.mjs`, `play-test.mjs`) |
|---|---|---|
| Shared toolkit: pooled particles, rings, scorch, light tint, tank feedback | `vfx: launch, impact and hit spawn pooled cosmetic effects`, `vfx: cosmetic state stays bounded and is cleared on a new match` | `VFX toolkit: launch sets recoil/muzzle ...`, `df_render` frames + Node stress render worst frame 8.08 ms |
| Each of 20 weapons distinct launch/trail/impact | `vfx: all 20 weapons have distinct launch and impact signatures` (impact >=16 distinct, launch >=14 distinct) | `every one of the 20 weapon impacts spawns particles, rings and scorch`, priority screenshots (Sky Lance, Meteor, Cinder, Vortex, stress) |
| Same seed/inputs -> same terrain/scores with effects on/off | `vfx: effects on/off give identical terrain and scores` | full 20-weapon match seed 777 run flags 0 / 7 / 1: identical scores, winner, steps, terrain hash; Big Anvil on/off/reduced parity |
| Practice "demo all weapons" button | `demo: practice demo all weapons starts, fires and advances...`, `demo: reset map cancels...`, `demo: demo is practice-only` | Wasm demo fires 0..19 in turn (5363 steps) returns to Aiming; play-test button starts, plays 20/20 sounds, returns to Aiming, screenshot `phase4-demo.png` |
| Sky, wind dust, tank recoil/muzzle/hit/damage smoke | renderer checks (no direct VM) | Node render frame/timing; play-test screenshots (`phase3-start.png` wind dust/twinkle/parallax, `phase4-stress.png`, tank hit/smoke) |
| Settings toggles + reduced motion + slow motion/shake | — (host DOM) | play-test: settings panel, flags 1/2 toggles, shake toggle off prevents triggers, shake+slowmo triggers on hits, reduced-motion emulation defaults (shake off/disabled, flashes off, reduced particles on, flags 3) |
| 60 fps with several large effects; worst frame times | — | play-test stress (Meteor+Anvil+Sky+Vortex+Cinder+Echo): avg ~107 fps, p95 14 ms, worst frame ~21 ms (1/194 frames >20 ms); Node render stress avg 2.93 ms, worst 8.08 ms; start 144 fps / worst 8.4 ms |
| No rapid full-screen flashing | local flashes/light only, no full-screen overlays | flashes toggle + reduced-motion defaults; local ground tint alpha capped |

## Test coverage map (Phase 3 Batch C DONE WHEN)

| Requirement | VM tests (`blood test --engine vm`) | Wasm (`node tools/wasm-check.mjs`) |
|---|---|---|
| Cinder Flow runs downhill, pools, burns out | `Cinder Flow runs, pools and burns out (10 droplets)` (399 steps, 10 blasts, hash `0x9D14EB754C6F501B`), `Cinder Flow liquid flows downhill on a slope` | fingerprint steps 399 / 10 blasts / hash; slope via VM |
| Sky Lance column after warning | `Sky Lance marks, waits and strikes the column` (284 steps, 725 px slot, hash `0x6B255F5372F23898`), `Sky Lance delay 80 steps then column damage` (0 at 79, 90 at 80) | fingerprint + 0/0/90 at steps 79/80 |
| Arc Coil chains nearby tanks | `Arc Coil chains to a nearby tank from the impact` (25 pts, hash `0xFF322CDEB3BC3480`), `Arc Coil range, direct hit and cap` (out of range 0; direct 70+30=100) | fingerprint + direct hit 100 with two TankHits |
| Seeker homing + can miss | `Seeker homes toward the opponent and can still miss` (impact 634→734, 19 pts; backwards leaves field in 73 steps) | fingerprint + backwards miss |
| Shove pushes, low damage | `Shove blast and push near target` (32 pts, 700→736), `Shove push stays in field and stops before dirt`, `Shove never overlaps tanks and pushes off ledges` | fingerprint + push 736/wall 713 + ledge/two-tank rules via VM |
| Vortex pulls tanks and loose dirt | `Vortex implodes after a 24-step delay` (hash `0x4C67CCE5EFAA38E8`), `Vortex pulls close tanks without overlap and stops at dirt`, `Vortex pulls loose dirt to its center` (all cells pulled to x=400), `Vortex pulls a tank off a ledge and it falls` | fingerprint + 24-step delay + wall 687 + pair 447/500 |
| Echo double blast | `Echo explodes twice at the same spot` (234 steps, hash `0x072C9FC9F48A08C8`), `Echo second blast after 30 steps, capped at 110` | fingerprint + 55/55/110 at 29/30 steps |
| Meteor Call mark + seeded meteors | `Meteor Call marks, waits 120 steps, then seeded meteors fall around it` (324 steps, 5 blasts, hash `0x620739308D339B30`), `Meteor Call delay and cap 100` | fingerprint + 0/0/100 delay + 5 blasts + total damage 100 |
| Hard time limits | `hard time limits Cinder Flow and Sky Lance`, `Arc Coil and Seeker`, `Shove and Vortex`, `Echo and Meteor Call` (<800 steps, no leftovers) | full-match all-20 step bound + blocked loop; VM covers limits |
| Per-turn caps for multi-hit/delayed | `Batch C per-turn point caps` + delay/cap checks above | delay/cap checks above + full match |
| Blocked barrel for every weapon | `blocked barrel is a single plain blast for weapons 0..4 / 5..9 / 10..14 / 15..19` (single blast, no delayed effects, owner hurt) | blocked barrel loop all 20 weapons: warn bit, 1 blast, owner hurt, no leftovers |
| No preview labels + all 20 in a full match | `Batch C data ... fully non-preview` (all 20 `is_placeholder` false) | full 10-volley match seed 777 uses all 20 weapons once, deterministic, ends Results; play-test full match checks every card has no "preview" |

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

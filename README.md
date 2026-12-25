# Dustfall Duel

An original turn-based artillery game written in [Blood](https://github.com/anomalyco/blood),
compiled to WebAssembly and played in the browser. **Phases 3 (Weapons) and 4
(VFX) are complete**: all 20 weapons are live, and every weapon has its own
cosmetic launch, trail, flash and impact effects (pooled particles, shockwave
rings, scorch marks, ground light tint, twinkling stars, parallax ridges,
wind-driven dust, tank recoil/muzzle/hit flash/damage smoke, screen shake and
brief slow motion on hits).

![Dustfall Duel — match](docs/screenshots/phase3-start.png)

![Dustfall Duel — several weapon effects at once](docs/screenshots/phase4-stress.png)

## Play

```powershell
node tools/run.mjs
```

Builds `web/dustfall.wasm` with Blood 0.0.22, serves `web/` on localhost and
opens the browser (use `--no-open` or `--port N` if needed). Requires Blood
0.0.22 (see `docs/blood-version.md`) and Node 24.

**Controls (keyboard):** `←` `→` swing the barrel toward the left / right of
the screen for both players (0–180°), `↑` `↓` power (0–100), `A` `D` move
left / right (4 moves per player, 24 px each, following hills and shallow
craters), `Q` `E` previous/next weapon, `Space` fire. A tap changes aim or
power by exactly 1; hold for about 300 ms and it repeats until released. A
blocked move shows `TOO STEEP` or `BLOCKED` and uses no move. `F` (or the
Fullscreen button) toggles fullscreen and `Esc` exits. In **Practice** mode:
`Z` `X` move the target, `T` raises a test pillar between the tanks, `B`
buries the shooter under a mound, `G` starts **Demo all weapons** (fires all
20 in turn), `Y` runs the Sound Test, `R` resets the map. The **SETTINGS**
button toggles screen shake, flashes & light, reduced particles and the
master/music/effects audio mixer with mute; the browser's reduced-motion
preference turns shake/slow motion off and defaults to calmer effects. On the
results screen `Space`/`Enter` or the Rematch button starts a new match. The
control deck below the field has mouse and touch buttons for everything, plus
a MATCH / PRACTICE toggle. The field fills the window at 16:10 with sharp
pixels at any size. Click or press a key once to enable sound.

## Modes & rules

- **Match:** two players alternate turns; 10 volleys, one shot from each
  player per volley. Each player is dealt 10 distinct seeded random weapons
  (all 20 dealt across both players); each weapon is used once and selection
  auto-advances to the next unused one (Q/E cycles unused weapons).
- **Practice range:** any of the 20 weapons via Q/E, unlimited shots, calm
  wind (0), unlimited moves, a movable target tank (Z/X), a map reset (R), and
  test tools (T Pillar, B Bury) so the terrain edge cases can be tried
  directly. Scores accumulate so you can see a weapon's blast and point cap.
- **Wind** is seeded, redrawn each volley, shared by both players in that
  volley, and ranges −40..40 px/s².
- **Weapons** are data rows in `src/weapons/weapons.blood` (points per blast,
  per-turn cap, blast radius, score radius, colour, sound recipe, behaviour
  tag + params). Batch A behaviours:
  - **Thumper** — reliable single blast (100 pts, radius 34).
  - **Big Anvil** — wide, heavy blast (80 pts, radius 54).
  - **Pinpoint** — tiny precise blast, high score (150 pts, radius 16).
  - **Trident** — splits into 3 shells at apex (60 each, cap 120).
  - **Hailstorm** — bursts into 8 scatter bomblets at apex (30 each, cap 120).
  - **Lantern Rain** — 6 slow drifting flares with a 300-step fuse (35 each,
    cap 105).
  - **Skipjack** — bounces up to 3 times before bursting (80 pts, cap 80).
  - **Tumbler** — rolls downhill on first contact, bursts when it stops
    (85 pts, cap 85).
  - **Mole** — enters the ground and tunnels 240 px along its travel
    direction, carving a tube, then bursts (60 pts, cap 60).
  - **Scoop** — removes a wide, shallow bowl of dirt; almost no damage
    (10 pts, cap 10).
  - **Mudslinger** — drops a mound of dirt that buries tanks in a pocket
    (20 pts, cap 20).
  - **Spire** — raises a narrow pillar that blocks shots (20 pts, cap 20).
  - **Cinder Flow** — releases 10 burning liquid droplets that run downhill,
    pool and burn out (25 each, cap 100).
  - **Sky Lance** — marks a column, waits 80 steps, then a vertical beam
    strikes it (90 pts, cap 90).
  - **Arc Coil** — lightning chains from the impact to nearby tanks within
    220 px (70 per link, cap 100).
  - **Seeker** — weak, turn-rate-limited homing toward the opponent; it can
    still miss (75 pts, cap 75).
  - **Shove** — low-damage blast that pushes nearby tanks away (45 pts,
    cap 45).
  - **Vortex** — implodes after 24 steps, pulling nearby tanks and loose dirt
    toward its centre (65 pts, cap 65).
  - **Echo** — explodes, then explodes again at the same spot 30 steps later
    (55 each, cap 110).
  - **Meteor Call** — marks the impact, waits 120 steps, then seeded meteors
    fall around it (100 pts total, cap 100).
- **Terrain edge rules:** added dirt never overwrites a tank or moves it
  through the ground; a buried tank can still aim and fire (a shot blocked at
  the barrel explodes there and can hurt its owner, and the HUD shows a clear
  **BARREL BLOCKED** warning while the current aim crosses dirt) but cannot
  drive until the dirt is cleared; removing dirt under a tank or pillar makes
  it fall; edge effects stay in bounds.
- **Scoring:** each blast scores up to its weapon's points, falling linearly
  to 0 at its score radius from the target's hitbox. Points go to the player
  who does NOT own the hit tank; each recipient's total is capped per turn by
  the weapon's cap. Hitting yourself scores for your opponent.
- **Terrain:** after blasts, unsupported dirt falls with a short animation,
  then tanks drop onto the remaining ground (no fall damage). A shell leaving
  the sides or bottom ends the turn without a crater.
- **Match end:** higher score after 10 volleys wins; equal scores are a draw.
  Rematch draws a new map, wind and weapon deal.

All of these rules and their numbers live in Blood (`src/core/field.blood`,
`src/weapons/weapons.blood`, `scoring.blood`, `settle.blood`, `sim.blood`).

## What runs where

| Layer | Language | Job |
|---|---|---|
| Core (`src/core/`, `src/weapons/`, `src/fx/`) | Blood | seeded RNG, integer trig, terrain mask + craters, blended pads, fixed-point projectiles with wind and swept collision, weapon behaviours, scoring + turn caps, falling dirt, tank drops, turns/volleys, practice/match modes, palette-tinted sparks, events |
| Renderer + ABI (`src/app/`) | Blood → Wasm | 960×600 RGBA software renderer (weapon-coloured trails, shells, flashes, edge markers), `df_*` exports |
| Host (`web/`) | JavaScript | pixel blit, keyboard + deck buttons, weapon card and mode toggle, synthesized Web Audio engine (per-weapon launch/flight/impact, layered blasts, generative music, mixer, sound test), DOM HUD / banner / floating scores / results |

The simulation is deterministic: fixed 120 Hz step, seeded SplitMix64,
Q16.16 integer math, integer-only. The same seed and inputs give the same
result on the VM and in Wasm, including every Batch A weapon's full turn and a
scripted 10-volley match.

## Verify

```powershell
$env:Path = "$env:LOCALAPPDATA\Programs\Blood\bin;$env:Path"
blood check
blood lint
blood test --engine vm        # 123 tests
node tools/wasm-check.mjs     # Wasm parity: scenarios, all 20 weapons, VFX toolkit, audio hints, demo, full matches, render stress
node tools/play-test.mjs      # headless Chrome: practice/demo, settings, mixer, sound test, VFX stress FPS, full match, results, Rematch
node tools/audio-check.mjs    # headless Chrome: offline renders of all 77 sounds, limiter stress mix, voice/node baseline, suspend, mixer persistence
node tools/leak-check.mjs --matches 5   # multi-match audio node/gain/listener/heap/FPS probe
```

## Docs

- `docs/PLAN.md` — full build plan (Phases 1–7)
- `docs/capability.md` — Phase 1 toolchain capability test and architecture recommendation
- `docs/blood-version.md` — pinned toolchain details
- `docs/blood-issues.md` — Blood/ui.web issues found (with minimal repro)
- `AGENTS.md` — architecture rules, commands, verified Blood notes

## Known limitations

- Native Windows builds/tests are unavailable on this machine (missing Windows
  SDK); the project targets the browser Wasm build and runs tests on the VM
  engine plus Node Wasm checks.
- Draft, AI, menu and a full settings screen are Phases 6–7 (Phase 5 audio is
  complete: 77 named sounds, generative gameplay/results music with ducking,
  mixer + mute saved in localStorage, practice Sound Test, tab-hidden suspend,
  and clean audio teardown on rematch).
- VFX and audio are cosmetic only: the same seed and inputs give the same
  terrain, scores and winner with effects/audio on, reduced or off.
- If a tank's whole column is blasted to the bottom of the field, it comes to
  rest on the bottom edge (row 599) instead of falling out of the world.

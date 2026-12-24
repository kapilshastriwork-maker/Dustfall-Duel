# Dustfall Duel

An original turn-based artillery game written in [Blood](https://github.com/anomalyco/blood),
compiled to WebAssembly and played in the browser. Phase 3 (Weapons) **Batch A**
is in: 20-weapon data table, shared multi-projectile pipeline, per-turn point
caps, practice range, match weapon dealing, and 8 playable weapons (Thumper,
Big Anvil, Pinpoint, Trident, Hailstorm, Lantern Rain, Skipjack, Tumbler).
The other 12 weapons are in the table and dealt in matches as plain-blast
previews until Batches B (terrain) and C (energy/control/special) land.

![Dustfall Duel — match](docs/screenshots/phase3-start.png)

## Play

```powershell
node tools/run.mjs
```

Builds `web/dustfall.wasm` with Blood 0.0.22, serves `web/` on localhost and
opens the browser (use `--no-open` or `--port N` if needed). Requires Blood
0.0.22 (see `docs/blood-version.md`) and Node 24.

**Controls (keyboard):** `←` `→` aim (0–180°), `↑` `↓` power (0–100),
`A` `D` move (4 moves per player, 24 px each), `Q` `E` previous/next weapon,
`Space` fire. In **Practice** mode: `Z` `X` move the target, `R` resets the
map. On the results screen `Space`/`Enter` or the Rematch button starts a new
match. The control deck below the field has mouse and touch buttons for
everything, plus a MATCH / PRACTICE toggle. Click or press a key once to
enable sound.

## Modes & rules

- **Match:** two players alternate turns; 10 volleys, one shot from each
  player per volley. Each player is dealt 10 distinct seeded random weapons
  (all 20 dealt across both players); each weapon is used once and selection
  auto-advances to the next unused one (Q/E cycles unused weapons).
- **Practice range:** any of the 20 weapons via Q/E, unlimited shots, calm
  wind (0), unlimited moves, a movable target tank (Z/X) and a map reset (R).
  Scores accumulate so you can see a weapon's blast and point cap.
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
| Host (`web/`) | JavaScript | pixel blit, keyboard + deck buttons, weapon card and mode toggle, Web Audio synthesis (per-weapon recipes), DOM HUD / banner / floating scores / results |

The simulation is deterministic: fixed 120 Hz step, seeded SplitMix64,
Q16.16 integer math, integer-only. The same seed and inputs give the same
result on the VM and in Wasm, including every Batch A weapon's full turn and a
scripted 10-volley match.

## Verify

```powershell
$env:Path = "$env:LOCALAPPDATA\Programs\Blood\bin;$env:Path"
blood check
blood lint
blood test --engine vm        # 71 tests
node tools/wasm-check.mjs     # Wasm parity: scenarios, Batch A weapons, practice/deal, full match, render
node tools/play-test.mjs      # headless Chrome: practice range, all Batch A weapons, full match, results, Rematch, FPS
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
- Batches B (Mole, Scoop, Mudslinger, Spire) and C (Cinder Flow, Sky Lance,
  Arc Coil, Seeker, Shove, Vortex, Echo, Meteor Call) are not implemented yet;
  those 12 weapons currently fire as plain blasts with their own stats,
  colours and sounds (marked "preview" on the weapon card).
- Detailed weapon VFX, draft, AI, menu and settings are Phases 4–6.
- If a tank's whole column is blasted to the bottom of the field, it comes to
  rest on the bottom edge (row 599) instead of falling out of the world.

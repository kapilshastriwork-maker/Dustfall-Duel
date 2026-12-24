# Dustfall Duel

An original turn-based artillery game written in [Blood](https://github.com/anomalyco/blood),
compiled to WebAssembly and played in the browser. Phase 2 (Match rules): two
players on one screen, 10 volleys, seeded wind, movement, destructible
neon-dusk terrain with falling dirt, tank drops, scoring and a results screen.

![Dustfall Duel — match](docs/screenshots/phase2-start.png)

## Play

```powershell
node tools/run.mjs
```

Builds `web/dustfall.wasm` with Blood 0.0.22, serves `web/` on localhost and
opens the browser (use `--no-open` or `--port N` if needed). Requires Blood
0.0.22 (see `docs/blood-version.md`) and Node 24.

**Controls (keyboard):** `←` `→` aim (0–180°), `↑` `↓` power (0–100),
`A` `D` move (4 moves per player, 24 px each), `Space` fire. On the results
screen `Space`/`Enter` or the Rematch button starts a new match. The control
deck below the field has mouse and touch buttons for aim, power, move and fire.
Click or press a key once to enable sound.

## Match rules

- Two players alternate turns; a volley is one shot from each player and a
  match lasts 10 volleys. Each tank keeps its own angle and power.
- Wind is seeded, redrawn each volley, shared by both players in that volley
  and bends the shell sideways.
- Blasts score up to 100 points, falling linearly to 0 at 60 px from the
  target's hitbox. Hitting yourself scores for your opponent.
- After a blast, unsupported dirt falls with a short animation, then tanks
  drop onto the remaining ground (no fall damage). A shell leaving the sides
  or bottom ends the turn without a crater.
- Higher score after 10 volleys wins; equal scores are a draw.

All of these rules and their starting values live in Blood
(`src/core/field.blood`, `scoring.blood`, `settle.blood`, `sim.blood`).

## What runs where

| Layer | Language | Job |
|---|---|---|
| Core (`src/core/`, `src/fx/`) | Blood | seeded RNG, integer trig, terrain mask + craters, blended pads, fixed-point ballistics with wind and swept collision, scoring, falling dirt, tank drops, turns/volleys, sparks, events |
| Renderer + ABI (`src/app/`) | Blood → Wasm | 960×600 RGBA software renderer, `df_*` exports |
| Host (`web/`) | JavaScript | pixel blit, keyboard + deck buttons, Web Audio synthesis, DOM HUD / banner / floating scores / results |

The simulation is deterministic: fixed 120 Hz step, seeded SplitMix64,
Q16.16 integer math, integer-only. The same seed and inputs give the same
result on the VM and in Wasm, including a full scripted 10-volley match.

## Verify

```powershell
$env:Path = "$env:LOCALAPPDATA\Programs\Blood\bin;$env:Path"
blood check
blood lint
blood test --engine vm        # 54 tests
node tools/wasm-check.mjs     # Wasm parity: scenarios, full match, rematch, render
node tools/play-test.mjs      # headless Chrome: buttons, keys, full match, results, Rematch, FPS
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
- No weapons, draft, AI, menu or settings yet — those are Phases 3–6. Every
  shot uses the single basic shell; both players share the screen.
- If a tank's whole column is blasted to the bottom of the field, it comes to
  rest on the bottom edge (row 599) instead of falling out of the world.

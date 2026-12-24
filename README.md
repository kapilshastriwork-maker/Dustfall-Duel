# Dustfall Duel

An original turn-based artillery game written in [Blood](https://github.com/anomalyco/blood),
compiled to WebAssembly and played in the browser. Phase 1 (Foundation): one
tank, one shell, destructible neon-dusk terrain, synthesized boom.

![Dustfall Duel — blast](docs/screenshots/phase1-blast.png)

## Play

```powershell
node tools/run.mjs
```

Builds `web/dustfall.wasm` with Blood 0.0.22, serves `web/` on localhost and
opens the browser (use `--no-open` or `--port N` if needed). Requires Blood
0.0.22 (see `docs/blood-version.md`) and Node 24.

**Controls:** `←` `→` angle (0–180°), `↑` `↓` power (0–100), `Space` fire,
`R` new map. Click or press a key once to enable sound.

## What runs where

| Layer | Language | Job |
|---|---|---|
| Core (`src/core/`, `src/fx/`) | Blood | seeded RNG, integer trig, terrain mask + craters, fixed-point ballistics with swept collision, tanks, sparks, events |
| Renderer + ABI (`src/app/`) | Blood → Wasm | 960×600 RGBA software renderer, `df_*` exports |
| Host (`web/`) | JavaScript | pixel blit, key mapping, Web Audio synthesis, DOM HUD |

The simulation is deterministic: fixed 120 Hz step, seeded SplitMix64,
Q16.16 integer math, integer-only. The same seed gives the same terrain and
shot on the VM and in Wasm.

## Verify

```powershell
$env:Path = "$env:LOCALAPPDATA\Programs\Blood\bin;$env:Path"
blood check
blood test --engine vm        # 31 tests
node tools/wasm-check.mjs     # key checks against the real Wasm build in Node
node tools/play-test.mjs      # headless Chrome: keys, fire, crater, new map, FPS
```

## Docs

- `docs/PLAN.md` — full build plan (Phases 1–7)
- `docs/capability.md` — Phase 1 toolchain capability test and architecture recommendation
- `docs/blood-version.md` — pinned toolchain details
- `docs/blood-issues.md` — Blood/ui.web issues found (with minimal repro)
- `AGENTS.md` — architecture rules, commands, verified Blood notes

## Phase 1 limitations

- Native Windows builds/tests are unavailable on this machine (missing Windows
  SDK); the project targets the browser Wasm build and runs tests on the VM
  engine plus Node Wasm checks.
- No turn switching, wind, scoring, falling dirt, weapons or AI yet — those are
  Phases 2–6. Both tanks are on the field; only the teal (left) tank fires.

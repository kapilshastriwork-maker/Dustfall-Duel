# Dustfall Duel (working title): build plan

An original turn-based artillery game inspired by the genre of Scorched Earth and Pocket Tanks. It has its own name, art, weapons, UI, sounds and music. Nothing is copied from either game.

## 1. What makes the genre work

- Two tanks on random, destructible terrain take turns firing.
- The player sets angle and power, may move a few steps, and picks one weapon per turn.
- Points depend on the weapon and how close the blast lands. After 10 volleys, the higher score wins.
- Weapons are chosen in a draft before the match, and each is used once.
- Depth comes from terrain play (digging, burying, pedestals), wind, and weapons with very different behaviour.

## 2. Toolchain facts (checked 24 December 2026)

- Blood is early pre-alpha, with no backward compatibility before 1.0. Pin the exact version.
- It compiles to native code and WebAssembly. Native builds need Clang 16+. Wasm also needs `wasm-ld`, and one tutorial found Clang 18 failed with Blood 0.0.19, so use Clang 20+.
- Linux and macOS are supported. Windows is experimental, so use WSL2 there.
- The repo has `skills/blood/SKILL.md` for coding agents, a native GPU `ui` library and a browser `ui.web` package.
- Not yet verified: how well `ui` or `ui.web` handles custom pixel drawing, particles and audio. Phase 1 tests this.

## 3. Architecture

Default target: browser (Wasm). This gives easy sharing and Web Audio for sound.

| Layer | Language | Job |
|---|---|---|
| Simulation core | Blood | Terrain, physics, weapons, turns, scoring, AI, particles |
| Presentation | Blood (`ui.web`) if capable, else a thin JavaScript host | Canvas/WebGL drawing, Web Audio, input |

Rules:
- The core is deterministic: fixed 120 Hz step, seeded random numbers, no clock or platform calls.
- The core emits events (`Fired`, `Exploded`, `TankHit`, `DirtAdded`). VFX and audio only react to events.
- A JavaScript host, if needed, contains no game rules.

```
dustfall/
  AGENTS.md           rules for opencode
  PLAN.md             this file
  src/core/           rng, terrain, ballistics, tank, match, scoring
  src/weapons/        one module per behaviour family
  src/ai/
  src/fx/             particles, shake, lighting
  src/app/            entry point, input, screens
  web/                index.html, host glue, audio synth
  tests/
```
Adjust the layout to Blood's package conventions.

## 4. Game design

**Field.** 960 × 600 logical pixels, scaled to fit. Terrain is a solid/empty mask so tunnels and overhangs are possible. Unsupported dirt falls after each shot.

**Ballistics.** `vx = cos(angle) * power * k`, `vy = -sin(angle) * power * k`. Each step: `vx += wind * dt`, `vy += g * dt`. Collision is swept along the path so fast shells cannot pass through thin ground.

**Controls.** Angle 0–180° (Left/Right), power 0–100 (Up/Down), move (A/D, 4 per match), weapon (Q/E), fire (Space). Mouse and touch buttons do the same.

**Turn states.** Draft → Aim → InFlight → Resolve → Settle → next Aim → Results.

**Scoring.** Each weapon has max points and a blast radius. Points fall off linearly with distance. Damaging yourself gives the points to your opponent.

**AI.** Simulate candidate angle and power pairs with the real physics, then add error. Easy: large error. Medium: small error. Hard: small error, picks weapons well and uses moves.

## 5. Weapons (all original)

Draft pool of 20, players pick 10 each in turns.

| Family | Weapons |
|---|---|
| Blast | Thumper (basic), Big Anvil (wide), Pinpoint (tiny, high points) |
| Split | Trident (3 shells at apex), Hailstorm (many bomblets), Lantern Rain (flares) |
| Bounce and roll | Skipjack (bounces), Tumbler (rolls downhill) |
| Terrain | Mole (tunnels), Scoop (removes dirt), Mudslinger (adds dirt), Spire (raises a pillar) |
| Fire and energy | Cinder Flow (burning liquid), Sky Lance (vertical beam), Arc Coil (chain lightning) |
| Control | Seeker (weak homing), Shove (knockback), Vortex (pulls tank and dirt) |
| Special | Echo (explodes twice), Meteor Call (marks a strike zone) |

Define each as data (radius, points, behaviour, colours, sound recipe) plus one of a few shared behaviours.

## 6. Visual design

- Style: neon dusk. Deep indigo sky, parallax ridges, stars, terrain with a lit rim and layered soil colours.
- Effects: glowing shell trails, additive sparks, smoke, falling debris, shockwave ring, screen shake, hit flash, scorch marks, floating score numbers, brief slow motion on a direct hit.
- HUD: bottom control deck with angle dial, power bar, move counter, weapon card and Fire button. Scores and wind at the top.
- Budget: 60 fps with 2,000 pooled particles and no per-frame allocation.
- Settings: reduce shake and flashes.

## 7. Audio design

Synthesize everything with Web Audio, so there are no licensing issues.
- Effects: fire thump, flight whistle that follows velocity, layered explosions (noise burst plus low sine), dirt rumble, zap, UI clicks, score chime.
- Music: a short original generative loop for menu and match.
- Separate music and effects volume, mute, slight random pitch, a limiter, and audio unlock on first click.

## 8. Phases

Finish and commit each phase before starting the next.

| Phase | Build | Done when |
|---|---|---|
| 1. Foundation | Setup, capability test, terrain, two tanks, one shell, craters | You can aim, fire and dig a crater at 60 fps; tests pass |
| 2. Match rules | Turns, movement, wind, scoring, falling dirt and tanks, basic HUD | A full 10-volley two-player match ends with a winner |
| 3. Weapons | Weapon data, shared behaviours, all 20 weapons | Every weapon works in a practice range and has a test |
| 4. VFX | Particles, trails, shake, lighting, sky | Each weapon looks distinct; frame budget holds |
| 5. Audio | Synth, effects, music, mixer | Every game event has a sound; mute works |
| 6. Game flow and AI | Menu, draft screen, AI levels, results, settings | A solo match plays from menu to rematch |
| 7. Polish and release | Balance, touch, accessibility, performance, web build | 20 matches with no crash; deployed build loads |

Later, if wanted: online play (the deterministic core lets you send only the inputs), replays, more weapons.

## 9. Working with opencode

- Plan first (Tab switches to Plan mode), read the plan, then Build.
- One phase per session. Commit after each working step.
- Never accept Blood syntax or APIs from model memory. Check the skill, `blood guide` and the repo source, then run `blood check`.
- If the compiler seems wrong, make a small reproduction and record it in `docs/blood-issues.md`.
- Test the look and sound yourself; passing tests cannot judge either.

## 10. Risks

| Risk | Response |
|---|---|
| Blood changes under you | Pin the version; upgrade only between phases |
| Agent invents APIs | Compile after every small change |
| UI library lacks drawing or audio features | Use the JavaScript host |
| Wasm toolchain fails | Prove it on day one; native build as fallback |
| Slow terrain redraw | Redraw only changed rectangles |

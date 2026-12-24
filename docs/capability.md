# Phase 1 capability test — Blood 0.0.22 on Windows

Date: 24 December 2026. Compiler: `blood 0.0.22 (#bf91a928, store vintage #97d9c993)`,
installed from the official Windows archive (see `docs/blood-version.md`).
All experiments are in `experiments/capability/` and can be re-run (see its README).

## Environment limits (decided with the user)

- **Windows-only, no more installs; target is the browser (Wasm).**
- Native linking on this machine fails because the Windows SDK / MSVC CRT import
  libraries are not installed. This is an environment gap, not a Blood bug.
  Native builds, native `ui` apps and native tests are skipped for this project.
- Workaround in use: `blood test --engine vm` for tests, and Wasm builds
  (`--target wasm32-unknown-unknown --emit cdylib`, `--target wasm32-wasip1`)
  with the LLVM 23.1.7 `wasm-ld` already on the machine.
- Consequence: key simulation checks are run twice — on the VM engine
  (`blood test --engine vm`) and against the real Wasm module in Node
  (`node tools/wasm-check.mjs`, added in Step 3).

## Results

| Experiment | Result | Evidence |
|---|---|---|
| Native hello (`blood build hello.main -o hello.exe`, default `blood test`) | **Blocked** — `lld-link: error: could not open 'kernel32.lib'` (also `synchronization.lib`, `bcrypt.lib`, `ws2_32.lib`, `legacy_stdio_definitions.lib`, `msvcrt.lib`, `ucrt.lib`, `vcruntime.lib`) | `experiments/capability/native-link-failure.txt` |
| `blood check` / `blood test --engine vm` | **Works** | `ok: check`; `hello.greets` passes on the VM engine |
| Wasm "hello" (WASI) | **Works** — prints `hello from Blood Wasm (WASI)` under Node 24's `node:wasi` | `blood build cap.main --target wasm32-wasip1 -o web/hello-wasi.wasm` |
| Wasm "hello" (cdylib, zero imports) | **Works** — `cap_answer() == 42`, `cap_add(20, 22) == 42`, `cap_greeting()` writes `hello from Blood Wasm` (21 bytes) into Wasm memory; runs in Node and in Chrome | `blood build cap --emit cdylib --target wasm32-unknown-unknown -o web/cap.wasm` |
| Changing pixel buffer at 60 fps | **Works, with headroom** — Blood fills a 960×600 RGBA buffer (2,304,000 bytes) in Wasm; JS uploads it every rAF. Canvas 2D `putImageData`: **142.7 fps**, 3.06 ms avg work (p95 4.5 ms, max 7.5 ms). WebGL 2 texture upload: **144 fps**, 3.29 ms avg work (p95 4.6 ms). Work inside `cap_fill_pixels` alone: ~2.6 ms/frame (Node, 100-frame average). | `experiments/capability/results.json` (`pixel2d`, `pixelgl`) |
| Additive-blended particles | **Works** — 1,500 pooled radial-gradient sprites on a 960×600 Canvas 2D with `globalCompositeOperation = 'lighter'`: **87.9 fps** avg, 1.6 ms avg JS work (p95 2.6 ms), 17 of 352 frames over 20 ms in headless Chrome. Additive blending verified pixel-exact: two `rgb(90,60,30)` rects overlap as `rgb(180,120,60)`. | `results.json` (`particles`, `additive`) |
| Keyboard and mouse input | **Works** — real CDP-dispatched events reached the page: 6 keydowns / 6 keyups (`ArrowLeft`, `ArrowRight`, `ArrowUp`, `ArrowDown`, `Space`, `r`), pointerdown 1, pointermove 2, pointerup 1, last pointer (671, 388). | `results.json` (`input`) |
| Synthesized sound | **Works** — Web Audio `AudioContext` exists, reaches `running`, sample rate 48 kHz, clock advances (0.26 s over a 0.35 s wait). Offline-rendered original boom (decaying low sine thump + filtered noise burst): peak 0.7497, RMS 0.1486 over 44,100 samples. Real-time playback started without error. | `results.json` (`audio`, `boom`) |
| Pure Blood `ui.web` probe (for comparison) | **Builds and runs, but not enough for the game.** The ui.web host started, rendered text + 3 quads, HTML buttons worked (click changed the button label), the 16 ms tick loop animated the screen, and `ArrowLeft` changed state. **But the 2 strokes emitted by `v.canvas` never appear on screen** — the wire frame carries `strokes: 2`, `render.js` simply never draws the strokes/tris planes. | `experiments/capability/uiweb/`, `uiweb-results.json`, `uiweb-shot.png` |

Notes on the numbers:

- The test machine's display runs at 144 Hz, so rAF delivers ~144 callbacks/s
  when work fits in a frame. "Holds 60 fps" therefore means per-frame work stays
  far below 16.7 ms, which it does (~3 ms for a full 960×600 pixel upload).
- The headless Chrome run used the real Intel UHD GPU for WebGL
  (`ANGLE (Intel, Intel(R) UHD Graphics, Direct3D11)`). Canvas 2D and the
  particle test are software-rasterised in headless mode, so a normal windowed
  browser should be at least as fast.
- Sound was verified as sample data and a running audio clock; audibility was
  not judged by ear.

## Pure Blood (`ui` / `ui.web`) findings from the sources

- `pkg/ui` native: layout, controls, text, a **vector** canvas (`ui.canvas.Ctx`:
  lines, arcs, Béziers, rings, triangles — not a raw pixel buffer), images.
  Cannot be built or run here (native link blocked).
- `pkg/ui/web` is a browser host for `ui.App`: a Wasm-retained `ui.Scene` that
  emits 7 GPU planes (`quads`, `tris`, `icons`, `runs`, `glyphs`, `strokes`,
  `images`) plus text, clips, controls and surfaces. Its JS renderer
  (`render.js`) implements **only quads + text labels + HTML accessibility
  controls**; the strokes/tris/icons/glyphs/images planes are fetched by
  `window.js` and then ignored. Confirmed by the probe above.
- Blending: WebGPU pipeline uses premultiplied source-over only
  (`srcFactor: 'one', dstFactor: 'one-minus-src-alpha'`); Canvas 2D fallback
  uses `source-over`. No additive mode is exposed.
- Audio: no `AudioContext` or sound API anywhere in `pkg/ui/web`.
- Scheduling: rAF only while the scene wants a frame; a self-scheduling
  `cmds.after(16 ms, Msg.Tick)` loop does animate, but every frame goes through
  layout + scene diffing + projection.

## Recommendation: **Blood Wasm core + thin JavaScript Canvas + Web Audio host**

Not pure Blood `ui`/`ui.web`.

1. **Capability:** ui.web cannot draw vector strokes (bug), has no raw pixel
   buffer, no additive blending and no audio. The JS host covers all four at
   60 fps+ with measured headroom.
2. **Fit:** the game needs a 960×600 pixel field with a destructible mask, a
   lit rim, additive sparks, a trail and synthesized sound — a 2D backbuffer and
   Web Audio, not a retained UI layout engine.
3. **Determinism:** all rules (RNG, terrain, ballistics, craters, later turns,
   wind, scoring) live in Blood with a fixed 120 Hz step and emit events; the JS
   host only renders snapshots and reacts to events (no game rules in JS).
4. **Path forward:** Blood stays the whole simulation and is tested on the VM
   engine and as the real Wasm build; JS stays thin (~a few hundred lines:
   canvas blit, input, audio synth, HUD text). If Blood's ui.web later draws
   strokes, pixels and audio, the host can be swapped without touching the core.

## Known limitations recorded for this project

- No native Windows builds/tests on this machine (missing Windows SDK). Not a
  Blood bug; see `native-link-failure.txt`.
- `blood test` must be run with `--engine vm` here.
- ui.web drops the strokes/tris planes; minimal reproduction in
  `docs/blood-issues.md`.

# Blood 0.0.22 issues found during Phase 1

Only issues in Blood itself are listed here. The missing Windows SDK on this
machine is an environment limitation and is recorded in `docs/capability.md`.

## 1. `ui.web`: the browser renderer ignores the strokes (and tris) planes, so `v.canvas` draws nothing

**Severity:** medium for pure-Blood UI apps; not blocking Dustfall Duel (we use a
JS Canvas host).

**Observed:** A view with a `v.canvas` painter that calls `c.line` and `c.ring`
renders its text, quads and HTML buttons, but the canvas drawing never appears.
The wire frame carries the strokes — stepping the same Wasm module through
`openWindow(...).step(...)` returns `strokeCount: 2` (with `quads: 3`) — yet the
page shows no stroke, with both the WebGPU renderer and the forced Canvas 2D
fallback.

**Cause (source reading):** `pkg/ui/web/js/window.js` pulls all planes,
including `strokes`, into the frame snapshot, but `pkg/ui/web/js/render.js`
only draws quads (`drawQuads2d`, WebGPU quad pass) and labels. A search for
`strokes` / `strokeCount` / `triCount` / `imageCount` in `render.js` finds no
use. `read_surface_strokes` is exported and wired up in `window.js`
(`planes.strokes`), so the Blood side and the wire are fine.

**Minimal reproduction:** `experiments/capability/uiweb/`

```sh
cd experiments/capability/uiweb
blood build uiwebcap --emit cdylib --target wasm32-unknown-unknown -o web/surface.wasm
cd ../../..
node experiments/capability/run-uiweb.mjs --no-webgpu
```

The view (`cap.blood`) draws one gold `c.line` and one cyan `c.ring` per tick.
`uiweb-results.json` reports `wire.strokes == 2`, and
`uiweb-shot-canvas2d.png` shows the HUD text and buttons but no line or ring.
Adding `strokes`/`tris` rendering to `render.js` (or a note that `v.canvas` is
unsupported on the web) would fix the documentation/behaviour mismatch.

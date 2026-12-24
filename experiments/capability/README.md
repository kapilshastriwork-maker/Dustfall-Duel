# Capability experiments (Phase 1, Blood 0.0.22)

Small probes behind `docs/capability.md`. None of this is part of the game
package; each Blood package here has its own `package.blood` and `.blood/` store.

| Path | What it is |
|---|---|
| `blood/` | Tiny Blood package `cap`: WASI hello (`cap.main`) and Wasm exports `cap_answer`, `cap_add`, `cap_greeting`, `cap_fill_pixels` (fills a 960×600 RGBA buffer with integer-only math) |
| `web/` | Browser host probe: loads `cap.wasm`, uploads the pixel buffer via Canvas 2D `putImageData` or WebGL, draws 1,500 additive particles, captures keyboard/pointer input, synthesizes a boom with Web Audio |
| `run-cdp.mjs` | Zero-dependency Node 24 script: serves `web/`, drives headless Chrome over the DevTools protocol, runs all probes, dispatches real key/mouse events, writes `results.json` |
| `uiweb/` | Pure-Blood `ui.web` probe: self-ticking view with a `v.canvas` painter and buttons, using the release packages `ui` and `ui.web` |
| `run-uiweb.mjs` | Drives the ui.web probe in headless Chrome, inspects the wire frame and screenshots, writes `uiweb-results.json` |
| `results.json`, `uiweb-results.json` | Recorded results (see `docs/capability.md`) |
| `uiweb-shot*.png` | Screenshots of the ui.web probe (strokes missing) |
| `native-link-failure.txt` | Output of `blood build hello.main -o hello.exe` on this machine (missing Windows SDK) |

## Re-run

```powershell
$env:Path = "$env:LOCALAPPDATA\Programs\Blood\bin;$env:Path"

# 1. Build the Blood Wasm modules
cd experiments/capability/blood
blood check
blood build cap --emit cdylib --target wasm32-unknown-unknown -o ../web/cap.wasm
blood build cap.main --target wasm32-wasip1 -o ../web/hello-wasi.wasm
cd ..

# 2. WASI hello under Node
node -e "const {WASI}=require('node:wasi'),fs=require('fs');const w=new WASI({version:'preview1',args:['cap']});WebAssembly.instantiate(fs.readFileSync('web/hello-wasi.wasm'),{wasi_snapshot_preview1:w.wasiImport}).then(r=>w.start(r.instance))"

# 3. Browser probes (Chrome or Edge installed; set CHROME_PATH to override)
cd ../..
node experiments/capability/run-cdp.mjs --seconds 4
node experiments/capability/run-uiweb.mjs --no-webgpu

# 4. ui.web probe build (needed before run-uiweb.mjs on a fresh clone; *.wasm is gitignored)
cd experiments/capability/uiweb
blood pkg lock
blood check
blood build uiwebcap --emit cdylib --target wasm32-unknown-unknown -o web/surface.wasm
```

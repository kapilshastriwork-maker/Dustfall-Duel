# Blood toolchain (pinned)

Pinned on 24 December 2026. Blood is pre-alpha and has no backward compatibility
before 1.0, so the project must not be built with another version.

| Item | Value |
|---|---|
| Version | **0.0.22** (latest release at the time of setup) |
| Version banner | `blood 0.0.22 (#bf91a928, store vintage #97d9c993)` |
| Release tag | `v0.0.22` (commit `0d07ddcf89721ce27cff19f8a346029fc0f28937`) |
| Windows archive | `blood-0.0.22-windows-x86_64.zip` |
| Archive SHA-256 | `52292dd17861f8f33edab7b8f395e52487d184c5da01c6e2392d2cb2132cfbff` |
| Installer | `tools/install/install.ps1` from tag `v0.0.22` (SHA-256 `DA5754A5722F46C3A09663583363E41B76FB5E22EE559320AB98E50E41F2EA63`) |
| Installed at | `%LOCALAPPDATA%\Programs\Blood` (per-user, `bin\blood.exe`) |
| Reference checkout | `C:\Users\kapil\blood-ref-0.0.22` (tag `v0.0.22`, outside this project) |
| Agent skill | `.opencode/skills/blood/` (copied from `skills/blood/` at tag `v0.0.22`) |

## Pin

The root `package.blood` declares `toolchain: "0.0.22"`. Blood switches to that
compiler version (or refuses to build) before loading the project.

## Environment notes (this machine)

- Host: Windows x86-64. Blood runs natively on Windows (experimental in 0.x).
- LLVM 23.1.7 (`clang.exe`, `lld-link.exe`, `wasm-ld.exe`, `LLVM-C.dll`) is in
  `C:\Program Files\LLVM\bin`.
- The Windows SDK / MSVC CRT import libraries (`kernel32.lib`, `ucrt.lib`,
  `msvcrt.lib`, ...) are **not installed**, so native linking (`blood build`
  for the host, default native `blood test`, native `ui` apps) fails at link
  time. See `docs/capability.md`.
- Wasm builds (`--target wasm32-unknown-unknown`, `--emit cdylib`) work, and
  pure tests run on the VM engine (`blood test --engine vm`).
- Browser: Chrome and Edge are installed. Node.js v24 is installed.

## Re-install on a fresh machine

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File <blood-checkout>\tools\install\install.ps1 -Version 0.0.22
$env:Path = "$env:LOCALAPPDATA\Programs\Blood\bin;$env:Path"
blood --version
```

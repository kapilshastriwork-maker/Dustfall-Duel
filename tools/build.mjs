// Builds the Blood Wasm core into web/dustfall.wasm.
// Usage: node tools/build.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/// Finds the Blood compiler on PATH, or the default per-user Windows install location.
export function findBlood() {
  const names = process.platform === 'win32' ? ['blood.exe', 'blood'] : ['blood'];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Blood', 'bin'));
  }
  for (const dir of dirs) {
    for (const name of names) {
      const cand = path.join(dir, name);
      if (fs.existsSync(cand)) return cand;
    }
  }
  throw new Error('blood not found on PATH or in %LOCALAPPDATA%\\Programs\\Blood\\bin (see docs/blood-version.md)');
}

export function buildWasm({ quiet = false } = {}) {
  const blood = findBlood();
  const out = path.join(root, 'web', 'dustfall.wasm');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const args = ['build', 'dustfall', '--emit', 'cdylib', '--target', 'wasm32-unknown-unknown', '-o', out];
  const res = spawnSync(blood, args, {
    cwd: root,
    stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    env: { ...process.env, PATH: path.dirname(blood) + path.delimiter + (process.env.PATH || '') },
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    if (quiet) process.stderr.write((res.stdout || '') + (res.stderr || ''));
    throw new Error(`blood build failed with exit code ${res.status}`);
  }
  if (!fs.existsSync(out)) throw new Error('blood build reported success but web/dustfall.wasm is missing');
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const out = buildWasm();
    const size = fs.statSync(out).size;
    console.log(`built web/dustfall.wasm (${size} bytes)`);
  } catch (err) {
    console.error(String(err.message || err));
    process.exit(1);
  }
}

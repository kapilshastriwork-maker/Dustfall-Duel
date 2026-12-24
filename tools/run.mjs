// One-command build + play: builds web/dustfall.wasm, serves web/ on localhost and opens the browser.
// Usage: node tools/run.mjs [--port 4173] [--no-open]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { buildWasm, root } from './build.mjs';

const args = process.argv.slice(2);
const noOpen = args.includes('--no-open');
const portIdx = args.indexOf('--port');
const basePort = portIdx >= 0 ? Number(args[portIdx + 1]) : 4173;
const webRoot = path.join(root, 'web');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

try {
  const out = buildWasm({ quiet: true });
  console.log(`built ${path.relative(root, out)} (${fs.statSync(out).size} bytes)`);
} catch (err) {
  console.error('Build failed: ' + (err.message || err));
  process.exit(1);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.join(webRoot, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!file.startsWith(webRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
    return;
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  fs.createReadStream(file).pipe(res);
});

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
    } else {
      spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    }
  } catch {
    // The URL is printed anyway.
  }
}

let port = basePort;
let attempts = 0;
server.on('error', err => {
  if (err.code === 'EADDRINUSE' && attempts < 20) {
    attempts++;
    port++;
    server.listen(port, '127.0.0.1');
  } else {
    console.error('Server error: ' + err.message);
    process.exit(1);
  }
});
server.on('listening', () => {
  const url = `http://127.0.0.1:${port}/`;
  console.log(`Dustfall Duel is running at ${url}`);
  console.log('Controls: Left/Right aim, Up/Down power, A/D move, Space fire (or use the deck buttons). Press Ctrl+C to stop.');
  if (!noOpen) openBrowser(url);
});
server.listen(port, '127.0.0.1');

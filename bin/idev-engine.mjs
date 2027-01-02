#!/usr/bin/env node
/**
 * idev-engine: let an AI (or you) LOOK at a game built with the engine. Opens ANY page in a headless Chrome or Edge with WebGPU on, waits, and prints
 * ONE JSON object (page errors, console errors, a result) and optionally saves a screenshot. It works on your own project: no repository checkout needed.
 *
 *   npx idev-engine shot  <target> [--out shot.png] [--wait 3000] [--size 1280x720] [--eval "<js>"] [--script "<steps>"]
 *   npx idev-engine eval  <target> "<js expression>" [--wait 1000]        run JS in the page, print the result
 *   npx idev-engine perf  <target> [--seconds 5] [--wait 2000]           frame pacing (average, p50, p95, worst, fps) from requestAnimationFrame at the display's refresh rate: 60 fps / 16.7 ms is the ceiling, so it says
 *                                                                         whether the game keeps up, not how much headroom it has (for headroom use the engine's own `engine.status()` / GPU timer in an eval)
 *   npx idev-engine doctor                                               is there a browser, does it have WebGPU?
 *   npx idev-engine net <url | folder> [--clients 2] [--latency 80] [--loss 2]   play a multiplayer game with itself and measure it (tools/net.mjs)
 *   npx idev-engine relay [--port 8787]                                  the multiplayer relay server (see docs/guide/ "Multiplayer")
 *
 * The MODELLER and SOUND tools of the repository also run from the package (prebuilt pages, nothing to clone): each prints one JSON object and writes pictures next to where you run it.
 *   npx idev-engine inspect --model my-model.mjs [--views front,q1,head] [--out sheet.png]   contact sheet + proportions of YOUR model (an ES module: default export a ModelDef, or a function returning one;
 *                                         it may `import { lowPoly... } from 'idev-engine'`); or a built-in unit: --unit lowpoly-deer (ids in docs/MODELS.md)
 *   npx idev-engine sound [name] [--play "s => s.gunshot()"] [--ref real.wav]   measure a sound, lint it against its kind, write a spectrogram picture and a wav; no name = the catalogue
 *   npx idev-engine sound --from recording.wav --name coin   fit a recording to a synth recipe and write TypeScript
 *   npx idev-engine fit | trace | landmarks    fit a parametric model to silhouettes, trace a model from a reference sheet, compare a face profile (see docs/guide/ and `idev.mjs` header)
 *
 * <target> is one of
 *   http://localhost:5173/        a URL (your dev server is already running)
 *   .  or  ./my-game              a folder with a Vite project: the Vite dev server of the project is started (and stopped when done); use --page game.html for a page other than index.html
 *   page.html                     a file: served from its folder with a tiny static server (works for plain pages with <script type="module"> that use a built bundle, not for bare npm imports)
 *
 * Options:  --browser <path>   Chrome / Edge executable (auto-detected)    --ready "<js>"   page is ready when this is truthy (default: the page has loaded; an engine game takes seconds to start, so use e.g. --ready \"!!window.__game\")
 *           --pre "<js>"       run once the page is ready, before waiting  --hide-hud      (nothing to hide: for scripts that expect it)
 *           --timeout <ms>     give up (default 120000)                    --script "<steps>" | @file    real key and mouse input with timing (see docs/AI_GUIDE.md "Scripted input"):
 *                                                                          "wait 2000; hold W 1500; shot a.png; check window.score > 0"
 * Exit code 0 = ran, 2 = bad usage, 4 = a script `check` failed, 1 = something broke. `errors` in the JSON is what the page logged as errors: read it first, then LOOK at the picture.
 * No dependencies: Node 22+ (WebSocket built in), or Node 18+ with the `ws` package installed (the engine depends on it).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, extname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- arguments ----------------------------------------------------------------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const cmd = argv.shift();
const opts = {}, positional = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    const k = argv[i].slice(2), next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) opts[k] = true; else { opts[k] = next; i++; }
  } else positional.push(argv[i]);
}
const TOOL_COMMANDS = ['inspect', 'sound', 'fit', 'trace', 'landmarks'];
if (TOOL_COMMANDS.includes(cmd)) {
  // the repository's modeller and sound tools, run on the prebuilt pages in dist-tools with `idev-engine` mapped to dist-lib
  const pkg = join(here, '..');
  const r = spawnSync(process.execPath, [join(pkg, 'tools', 'idev.mjs'), cmd, ...argv, '--static', join(pkg, 'dist-tools'), '--pkg', join(pkg, 'dist-lib')], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
if (cmd === 'relay' || cmd === 'net') {
  const r = spawnSync(process.execPath, [join(here, '..', 'tools', cmd === 'net' ? 'net.mjs' : 'netserver.mjs'), ...argv], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
if (!['shot', 'eval', 'perf', 'doctor'].includes(cmd)) {
  console.error('usage: idev-engine <shot|eval|perf|doctor> <url | folder | page.html> [options]   |   idev-engine <inspect|sound|fit|trace|landmarks> [options]   (see the top of bin/idev-engine.mjs or docs/QUICKSTART.md)');
  process.exit(2);
}

function WebSocketClass() {
  if (typeof globalThis.WebSocket === 'function') return globalThis.WebSocket;
  try { return require('ws'); } catch { throw new Error('No WebSocket: use Node 22 or newer, or install the "ws" package.'); }
}

function findBrowser() {
  if (opts.browser) return opts.browser;
  if (process.env.IDEV_BROWSER) return process.env.IDEV_BROWSER;
  const c = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
  ];
  const found = c.find((p) => existsSync(p));
  if (!found) throw new Error('No Chrome or Edge found. Pass --browser <path> or set IDEV_BROWSER.');
  return found;
}

const children = [], profiles = [], servers = [];
function cleanup() {
  for (const c of children) { try { c.kill(); } catch { /* gone */ } }
  for (const s of servers) { try { s.close(); } catch { /* gone */ } }
  for (const p of profiles.splice(0)) { try { rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); } catch { /* the OS temp cleaner gets it */ } }
}
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

async function waitHttp(url, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { const r = await fetch(url); if (r.status < 500) return; } catch { /* not up yet */ } await sleep(250); }
  throw new Error('server did not start: ' + url);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.wav': 'audio/wav', '.glb': 'model/gltf-binary' };
function staticServer(dir) {
  return new Promise((res) => {
    const s = createServer((req, rsp) => {
      let f = join(dir, decodeURIComponent((req.url || '/').split('?')[0]));
      if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
      if (!f.startsWith(dir) || !existsSync(f)) { rsp.writeHead(404); rsp.end('not found'); return; }
      rsp.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream' });
      rsp.end(readFileSync(f));
    }).listen(0, '127.0.0.1', () => res({ server: s, port: s.address().port }));
    servers.push(s);
  });
}

/** Turn the target into a URL to open (starting a server when needed). */
async function resolveTarget(target) {
  if (/^(https?|data|file):/i.test(target)) return target;
  const p = resolve(target);
  if (!existsSync(p)) throw new Error('target not found: ' + target);
  if (statSync(p).isFile()) {
    // serve from the site root: the nearest folder up the tree that has an assets/ folder or a package.json (absolute paths like /assets/x.js then work), else the file's own folder
    let root = dirname(p);
    for (let d = root, n = 0; n < 5; d = dirname(d), n++) { if (existsSync(join(d, 'assets')) || existsSync(join(d, 'package.json'))) { root = d; break; } if (dirname(d) === d) break; }
    const { port } = await staticServer(root);
    return `http://127.0.0.1:${port}/${p.slice(root.length + 1).replace(/[\\/]+/g, '/')}`;
  }
  // a folder: a Vite project, or a folder of static files
  const vite = join(p, 'node_modules', 'vite', 'bin', 'vite.js');
  const page = typeof opts.page === 'string' ? opts.page : '';
  if (existsSync(vite)) {
    const port = 5600 + Math.floor(Math.random() * 300);
    const v = spawn(process.execPath, [vite, '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: p, stdio: 'ignore' });
    children.push(v);
    const base = `http://127.0.0.1:${port}/`;
    await waitHttp(base);
    return base + page;
  }
  const { port } = await staticServer(p);
  return `http://127.0.0.1:${port}/${page}`;
}

async function main() {
  if (cmd === 'doctor') return doctor();
  const target = positional[0];
  if (!target) { console.error('give a target: a URL, a project folder or a page.html'); process.exit(2); }
  const url = await resolveTarget(target);
  const WS = WebSocketClass();
  const dbg = 9500 + Math.floor(Math.random() * 400);
  const size = String(opts.size || '1280x720').replace('x', ',');
  const profile = mkdtempSync(join(tmpdir(), 'idev-browser-'));
  profiles.push(profile);
  children.push(spawn(findBrowser(), [
    '--headless=new', '--enable-automation', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${dbg}`, `--window-size=${size}`, ...(cmd === 'perf' ? [] : ['--disable-frame-rate-limit', '--disable-gpu-vsync']), 'about:blank',
  ], { stdio: 'ignore' }));
  let targets;
  for (let i = 0; i < 80; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${dbg}/json`)).json(); if (targets.some((t) => t.type === 'page')) break; } catch { /* retry */ }
    await sleep(250);
  }
  if (!targets) throw new Error('the browser did not start');
  const ws = new WS(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => (ws.addEventListener ? ws.addEventListener('open', r) : ws.on('open', r)));
  let id = 0;
  const pending = new Map(), errors = [];
  const onMessage = (raw) => {
    const d = JSON.parse(typeof raw === 'string' ? raw : (raw.data ?? raw).toString());
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d.result ?? { error: d.error }); pending.delete(d.id); return; }
    if (d.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text));
    else if (d.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(d.params.type)) errors.push('console.' + d.params.type + ': ' + d.params.args.map((a) => a.value ?? a.description).join(' '));
    else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push('log: ' + d.params.entry.text + ' ' + (d.params.entry.url ?? ''));
  };
  if (ws.addEventListener) ws.addEventListener('message', onMessage); else ws.on('message', onMessage);
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text };
    return r.result?.value;
  };
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
  await send('Page.navigate', { url });
  const ready = typeof opts.ready === 'string' ? opts.ready : "document.readyState === 'complete'";
  let isReady = false;
  for (let i = 0; i < 240; i++) { if ((await evalJs(ready)) === true) { isReady = true; break; } await sleep(250); }
  const out = { command: cmd, url, ready: isReady, webgpu: await evalJs('!!navigator.gpu') };
  if (typeof opts.pre === 'string') await evalJs(opts.pre);
  if (typeof opts.script === 'string') {
    const { runScript } = await import(pathToFileURL(join(here, '..', 'tools', 'script.mjs')).href);
    const scriptOut = {};
    await runScript({ text: opts.script, send, evalJs, sleep, out: scriptOut });
    Object.assign(out, scriptOut);
  }
  if (cmd === 'eval') {
    await sleep(Number(opts.wait ?? 500));
    out.result = await evalJs(positional[1] ?? opts.eval);
  } else if (cmd === 'perf') {
    await sleep(Number(opts.wait ?? 2000));
    out.result = await evalJs(`new Promise((done) => { const dts = []; let last = performance.now(); const end = last + ${Number(opts.seconds ?? 5) * 1000};
      const f = (t) => { dts.push(t - last); last = t; if (t < end) requestAnimationFrame(f); else { dts.shift(); dts.sort((a, b) => a - b); const q = (p) => +dts[Math.min(dts.length - 1, Math.floor(dts.length * p))].toFixed(2);
        const avg = dts.reduce((a, b) => a + b, 0) / dts.length; done({ frames: dts.length, avgMs: +avg.toFixed(2), fps: +(1000 / avg).toFixed(1), p50Ms: q(0.5), p95Ms: q(0.95), worstMs: +dts[dts.length - 1].toFixed(2) }); } };
      requestAnimationFrame(f); })`);
  } else {
    if (typeof opts.eval === 'string') out.evalResult = await evalJs(opts.eval);
    await sleep(Number(opts.wait ?? 3000));
    const jpeg = /\.jpe?g$/i.test(String(opts.out || ''));
    const shot = await send('Page.captureScreenshot', jpeg ? { format: 'jpeg', quality: 84 } : { format: 'png' });
    const file = resolve(typeof opts.out === 'string' ? opts.out : 'idev-shot.png');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(shot.data, 'base64'));
    out.screenshot = file;
  }
  out.errors = errors;
  console.log(JSON.stringify(out, null, 2));
  ws.close();
  if (out.script?.failed?.length) process.exitCode = 4;
}

async function doctor() {
  const out = { node: process.version, websocket: typeof globalThis.WebSocket === 'function' ? 'built in' : (() => { try { require('ws'); return 'ws package'; } catch { return 'MISSING (use Node 22+ or install ws)'; } })() };
  try { out.browser = findBrowser(); } catch (e) { out.browser = 'MISSING: ' + e.message; }
  console.log(JSON.stringify(out, null, 2));
  if (String(out.browser).startsWith('MISSING')) process.exitCode = 1;
}

setTimeout(() => { console.error(JSON.stringify({ fatal: 'idev-engine: timed out after ' + (Number(opts.timeout) || 120000) + ' ms' })); cleanup(); process.exit(124); }, Number(opts.timeout) || 120000).unref();
main().then(() => { cleanup(); process.exit(process.exitCode ?? 0); }).catch((e) => {
  console.log(JSON.stringify({ command: cmd, fatal: String(e?.message ?? e) }, null, 2));
  cleanup();
  process.exit(1);
});

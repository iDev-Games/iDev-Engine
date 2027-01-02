#!/usr/bin/env node
/**
 * iDev AI loop v1 - lets an AI (or a human) run the engine headlessly and look at the result.
 *
 *   node tools/idev.mjs shot  [--query "?mat=water&n=262144"] [--wait 8000] [--eval "<js>"] [--out shot.png]
 *   node tools/idev.mjs eval  "<js expression>"  [--query ...] [--wait ...]
 *   node tools/idev.mjs bench [--n 1048576] [--fn suite|profile|quality] [--query ...]
 *   node tools/idev.mjs fit --model car --masks masks.json   fit a parametric model to reference silhouettes (tools/fit.mjs)
 *   node tools/idev.mjs sound [name] [--ref real.wav] [--play "s => ..."]   look at a sound: metrics, lint, spectrogram picture, wav (tools/sound.mjs)
 *   node tools/idev.mjs inspect --unit legionary [--ref front.png] [--hide a,b] [--views ...]   model inspector: contact sheet + proportions (see tools/inspect.mjs)
 *   node tools/idev.mjs docs                  regenerate generated docs (docs/MODELS.md) from the code
 *   node tools/idev.mjs landmarks --unit person-sculpt --ref sheet.png --rows 109,650 --side 470,600 --eye 3.484 --chin 3.24   face profile vs a reference, feature by feature (tools/landmarks.mjs)
 *   node tools/idev.mjs timelapse --page examples/world.html [--times 6,12,17.7,0]   one sheet of the light through the day + brightness checks (tools/views.mjs)
 *   node tools/idev.mjs tour --page examples/world.html [--save dir | --baseline dir]   fixed camera places on one sheet, optionally diffed against a saved baseline (tools/views.mjs)
 *   node tools/idev.mjs budget --page examples/world.html   frame time and fps against tools/budgets.json; exit code 3 when over (tools/views.mjs)
 *
 * Every command prints ONE JSON object on stdout (machine readable): result, page errors, HUD text.
 * It starts a Vite dev server and a headless Chromium browser (Edge or Chrome, WebGPU on) and stops
 * both when done. It never touches other browser processes.
 *
 * Common options:
 *   --url <http://...>   use an already running server instead of starting Vite
 *   --static <dir>       serve PREBUILT pages from <dir> instead of starting Vite (what `npx idev-engine inspect|sound|...` does, with the package's dist-tools); with --pkg <dist-lib dir>
 *                        the page's `import 'idev-engine'` resolves to the package, and the current folder is served under /__user/ (see inspect --model)
 *   --page <path>        HTML page to open (default app.html; e.g. examples/crowd.html)
 *   --size 1280x720      window size
 *   --browser <path>     browser executable (auto-detected on Windows/macOS/Linux)
 *   --hide-hud           press H before capturing
 *   --pre "<js>"         JS to run once the app is ready, before waiting/capturing
 *   --script "<steps>"  real key and mouse input with timing, screenshots and checks ("wait 3000; hold W 2000; shot a.png"; `@file` reads a file); see tools/script.mjs
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runInspect, inspectQuery } from './inspect.mjs';
import { fitScript, writeFitResult } from './fit.mjs';
import { traceScript, writeTrace } from './trace.mjs';
import { landmarksScript } from './landmarks.mjs';
import { runTimelapse, runTour, runBudget } from './views.mjs';
import { runScript } from './script.mjs';
import { runSound, soundPage } from './sound.mjs';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- args -------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const cmd = argv.shift();
const opts = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    const k = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) opts[k] = true;
    else { opts[k] = next; i++; }
  } else positional.push(argv[i]);
}
if (!['shot', 'eval', 'bench', 'docs', 'inspect', 'fit', 'trace', 'landmarks', 'timelapse', 'tour', 'budget', 'sound'].includes(cmd)) {
  console.error('usage: node tools/idev.mjs <shot|eval|bench|docs|inspect|fit|trace|landmarks|timelapse|tour|budget|sound> [options]   (see header of tools/idev.mjs)');
  process.exit(2);
}

function findBrowser() {
  if (opts.browser) return opts.browser;
  const c = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
  ];
  const found = c.find((p) => existsSync(p));
  if (!found) throw new Error('No Chrome/Edge found. Pass --browser <path>.');
  return found;
}

const children = [];
const profiles = [];   // temp browser profiles we created (each is hundreds of MB: always delete them)
function cleanup() {
  for (const c of children) { try { c.kill(); } catch { /* already gone */ } }
  for (const p of profiles.splice(0)) { try { rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); } catch { /* still locked: the OS temp cleaner gets it */ } }
}
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

async function waitHttp(url, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error(`server did not start: ${url}`);
}

// ---- prebuilt pages (no Vite): the package's dist-tools, with `idev-engine` mapped to its dist-lib and your project under /__user/ ---------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.wav': 'audio/wav', '.map': 'application/json' };
async function staticPages(dir, pkgLib) {
  const site = resolve(dir), user = resolve(process.cwd());
  const importMap = '<script type="importmap">' + JSON.stringify({ imports: pkgLib ? { 'idev-engine': '/__pkg/idev-engine.js', 'idev-engine/advanced': '/__pkg/advanced.js', 'idev-engine/tools': '/__pkg/tools.js' } : {} }) + '</script>';
  const server = createServer((req, rsp) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    let f, rootDir;
    const entry = { '/src/index.ts': 'idev-engine.js', '/src/advanced.ts': 'advanced.js', '/src/tools.ts': 'tools.js' }[url];
    if (entry && pkgLib) { rsp.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-store' }); rsp.end(`export * from '/__pkg/${entry}';`); return; }
    if (url.startsWith('/__user/')) { rootDir = user; f = join(user, url.slice(8)); }
    else if (url.startsWith('/__pkg/') && pkgLib) { rootDir = resolve(pkgLib); f = join(rootDir, url.slice(7)); }
    else { rootDir = site; f = join(site, url === '/' ? 'app.html' : url); }
    if (/^\/(img\/|favicon)/.test(url) && !existsSync(f)) { rsp.writeHead(204); rsp.end(); return; }   // the pages' icons are the website's: a 404 would show up in `errors`
    if (!resolve(f).startsWith(rootDir) || !existsSync(f) || statSync(f).isDirectory()) { rsp.writeHead(404); rsp.end('not found'); return; }
    let body = readFileSync(f);
    const type = MIME[extname(f)] || 'application/octet-stream';
    if (extname(f) === '.html') body = Buffer.from(body.toString('utf8').replace('<head>', '<head>' + importMap));
    rsp.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    rsp.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  children.push({ kill: () => server.close() });
  return `http://127.0.0.1:${server.address().port}/`;
}

// ---- main -------------------------------------------------------------------------------
async function main() {
  const port = 5100 + Math.floor(Math.random() * 400);
  const dbgPort = 9300 + Math.floor(Math.random() * 400);
  let base = opts.url;
  if (!base && opts.static) base = await staticPages(String(opts.static), opts.pkg ? String(opts.pkg) : null);
  if (!base) {
    const vite = spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
      cwd: root, stdio: 'ignore',
    });
    children.push(vite);
    base = `http://127.0.0.1:${port}/`;
    await waitHttp(base + 'app.html');
  }
  if (!base.endsWith('/')) base += '/';
  const size = (opts.size || (cmd === 'inspect' ? '640x640' : '1280x720')).replace('x', ',');
  const profile = mkdtempSync(join(tmpdir(), 'idev-browser-'));
  profiles.push(profile);
  const query = opts.query || (cmd === 'docs' ? '?demo=models' : cmd === 'inspect' ? inspectQuery(opts) : cmd === 'tour' || cmd === 'timelapse' || cmd === 'budget' ? '?budget=0' : '');   // tour/timelapse: no adaptive quality, so two runs match
  const browser = spawn(findBrowser(), [
    '--headless=new', '--enable-automation', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${dbgPort}`, `--window-size=${size}`,
    '--disable-frame-rate-limit', '--disable-gpu-vsync', 'about:blank',
  ], { stdio: 'ignore' });
  children.push(browser);

  let targets;
  for (let i = 0; i < 60; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${dbgPort}/json`)).json(); if (targets.some((t) => t.type === 'page')) break; } catch { /* retry */ }
    await sleep(250);
  }
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => ws.on('open', r));
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.on('message', (m) => {
    const d = JSON.parse(m);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d.result ?? { error: d.error }); pending.delete(d.id); return; }
    if (d.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text));
    else if (d.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(d.params.type))
      errors.push('console.' + d.params.type + ': ' + d.params.args.map((a) => a.value ?? a.description).join(' '));
    else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push('log: ' + d.params.entry.text + ' ' + (d.params.entry.url ?? ''));
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text };
    return r.result?.value;
  };
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: base + (opts.page || (cmd === 'sound' ? soundPage() : 'app.html')) + query });

  // wait until the app reports it started and has drawn its HUD (or an error is shown)
  let ready = false;
  for (let i = 0; i < 120; i++) {
    const s = await evalJs("window.__started === true && (!document.getElementById('hud') || document.getElementById('hud').textContent.length > 0 || document.getElementById('err')?.textContent.length > 0)");
    if (s === true) { ready = true; break; }
    await sleep(250);
  }
  if (opts['hide-hud']) await evalJs("window.dispatchEvent(new KeyboardEvent('keydown',{key:'h'}))");
  if (opts.pre) await evalJs(opts.pre);
  const scriptOut = {};
  if (opts.script && typeof opts.script === 'string' && !['docs', 'inspect', 'fit', 'trace', 'landmarks', 'bench'].includes(cmd)) await runScript({ text: opts.script, send, evalJs, sleep, out: scriptOut });

  const out = { command: cmd, ready, query, ...scriptOut };
  if (cmd === 'docs') {
    // Generated documentation: ask the running engine to describe itself and write the result to docs/.
    const md = await evalJs('window.__engine.describeModels()');
    if (typeof md !== 'string' || md.length < 100) throw new Error('describeModels() returned nothing: ' + JSON.stringify(md));
    const file = join(root, 'docs', 'MODELS.md');
    writeFileSync(file, md.endsWith('\n') ? md : md + '\n');
    out.written = file;
    out.bytes = md.length;
  } else if (cmd === 'inspect') {
    await runInspect({ opts, evalJs, send, sleep, out });
  } else if (cmd === 'sound') {
    await runSound({ opts, positional, evalJs, out });
  } else if (cmd === 'timelapse') {
    await runTimelapse({ opts, evalJs, send, sleep, out, wait: Number(opts.wait || 5000) });
  } else if (cmd === 'tour') {
    await sleep(Number(opts.wait || 5000));
    await runTour({ opts, evalJs, send, sleep, out });
  } else if (cmd === 'budget') {
    await runBudget({ opts, evalJs, sleep, out });
  } else if (cmd === 'trace') {
    out.trace = await evalJs(traceScript(opts));
    writeTrace(opts, out.trace);
  } else if (cmd === 'landmarks') {
    out.landmarks = await evalJs(landmarksScript(opts));
  } else if (cmd === 'fit') {
    out.fit = await evalJs(fitScript(opts));
    writeFitResult(opts, out.fit);
  } else if (cmd === 'eval') {
    await sleep(Number(opts.wait || 0));
    // --profile: a CPU profile of the eval (CDP Profiler): prints the functions with the most SELF time, as file:line, so a hitch can be traced to code without guessing
    if (opts.profile) { await send('Profiler.enable'); await send('Profiler.setSamplingInterval', { interval: 500 }); await send('Profiler.start'); }
    out.result = await evalJs(positional[0] ?? opts.eval);
    if (opts.profile) {
      const prof = (await send('Profiler.stop')).profile;
      const self = new Map(), byId = new Map(prof.nodes.map((n) => [n.id, n]));
      const dt = prof.timeDeltas;
      prof.samples.forEach((sid, i) => { const n = byId.get(sid), cf = n.callFrame, key = (cf.functionName || '(anon)') + ' ' + cf.url.replace(/^.*\/(src|examples|node_modules)\//, '$1/') + ':' + (cf.lineNumber + 1); self.set(key, (self.get(key) || 0) + (dt[i] || 0)); });
      const parent = new Map(); for (const n of prof.nodes) for (const c of n.children || []) parent.set(c, n.id);
      const label = (n) => (n.callFrame.functionName || '(anon)') + ' ' + n.callFrame.url.replace(/^.*\/(src|examples|node_modules)\//, '$1/') + ':' + (n.callFrame.lineNumber + 1);
      const callers = new Map();                                    // for the hottest self-time entries: who called them (the first frame above that is in our code)
      prof.samples.forEach((sid, i) => { const n = byId.get(sid); const nm = n.callFrame.functionName; if (nm !== 'writeBuffer' && nm !== 'state') return; let q = parent.get(sid), hops = 0; while (q && hops++ < 8) { const pn = byId.get(q); if (/src\/|examples\//.test(pn.callFrame.url)) { const k = nm + ' <- ' + label(pn); callers.set(k, (callers.get(k) || 0) + (dt[i] || 0)); break; } q = parent.get(q); } });
      out.callers = [...callers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${(v / 1000).toFixed(0)} ms  ${k}`);
      const total = [...self.values()].reduce((a, b) => a + b, 0);
      out.profile = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, Number(opts.profile === true ? 25 : opts.profile) || 25).map(([k, v]) => `${(v / 1000).toFixed(0)} ms  ${(100 * v / total).toFixed(1)}%  ${k}`);
    }
  } else if (cmd === 'bench') {
    const fn = opts.fn || 'suite';
    const n = Number(opts.n || 262144);
    out.result = await evalJs(`window.__bench.${fn}(${n}).then(x => x)`);
  } else {
    if (opts.eval) out.evalResult = await evalJs(opts.eval);
    await sleep(Number(opts.wait || 6000));
    const jpeg = /\.jpe?g$/i.test(opts.out || '');   // --out shot.jpg writes a JPEG (much smaller: used for the website)
    const shot = await send('Page.captureScreenshot', jpeg ? { format: 'jpeg', quality: 84 } : { format: 'png' });
    const file = resolve(opts.out || 'idev-shot.png');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(shot.data, 'base64'));
    out.screenshot = file;
  }
  out.hud = await evalJs("document.getElementById('hud')?.textContent ?? ''");
  out.pageError = await evalJs("document.getElementById('err')?.textContent ?? ''");
  out.errors = errors;
  console.log(JSON.stringify(out, null, 2));
  ws.close();
  if (cmd === 'budget' && out.ok === false) process.exitCode = 3;
}

// watchdog: a page that never answers must not leave a browser running for ever (default 4 minutes; --timeout <ms>)
setTimeout(() => { console.error(JSON.stringify({ fatal: 'idev: timed out after ' + (Number(opts.timeout) || 240000) + ' ms' })); cleanup(); process.exit(124); }, Number(opts.timeout) || 240000).unref();
main().then(() => { cleanup(); process.exit(process.exitCode ?? 0); }).catch((e) => {
  console.log(JSON.stringify({ command: cmd, fatal: String(e?.stack ?? e) }, null, 2));
  cleanup();
  process.exit(1);
});


#!/usr/bin/env node
/**
 * iDev live session: ONE long-lived Vite server + headless GPU browser that you talk to, so a look at a model costs about a second
 * instead of the ten-plus seconds a cold `idev.mjs` run needs. The page reloads by itself when anything under src/ or examples/ changed
 * since the last look (Vite serves the new modules), and is NOT reloaded when only the views changed.
 *
 *   node tools/live.mjs start [--page app.html] [--size 1000x800]    start the session in the background (prints the session file)
 *   node tools/live.mjs look --unit lowpoly-hatchback --views right,q1 [--cols 2] [--out ai-out/look.png] [--fov 25]
 *                            [--ref sheet.png --refs "right@x0,y0,x1,y1;..."] [--hide a,b] [--only a,b]
 *                                                                      the model inspector (same options as `idev.mjs inspect`)
 *   node tools/live.mjs eval "<js>" [--page tools/fixtures/lowpoly.html] [--query "?car=1"]
 *   node tools/live.mjs shot [--page tools/fixtures/lowpoly.html] [--query "?car=1"] [--out shot.png] [--wait 1200]
 *   node tools/live.mjs reload | status | stop
 *
 * Every command prints ONE JSON object (with `ms`: how long it took, `reloaded`: whether the page was reloaded). The session stops by
 * itself after 30 idle minutes and deletes its temporary browser profile. It never touches other browser processes.
 */
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync, readFileSync, mkdirSync, mkdtempSync, rmSync, watch, openSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runInspect, inspectQuery } from './inspect.mjs';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sessionFile = join(root, 'ai-out', 'live-session.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const argv = process.argv.slice(2);
const cmd = argv.shift();
const opts = {}, positional = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) { const k = argv[i].slice(2), next = argv[i + 1]; if (next === undefined || next.startsWith('--')) opts[k] = true; else { opts[k] = next; i++; } }
  else positional.push(argv[i]);
}

// ================================================ client =========================================================
function post(port, body, ms = 180000) {
  return new Promise((res, rej) => {
    const data = JSON.stringify(body);
    const r = request({ host: '127.0.0.1', port, method: 'POST', path: '/cmd', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }, timeout: ms }, (resp) => {
      let s = ''; resp.on('data', (c) => (s += c)); resp.on('end', () => res(s));
    });
    r.on('error', rej); r.on('timeout', () => { r.destroy(new Error('timeout')); });
    r.end(data);
  });
}
const readSession = () => (existsSync(sessionFile) ? JSON.parse(readFileSync(sessionFile, 'utf8')) : null);
async function alive() { const s = readSession(); if (!s) return null; try { await post(s.port, { cmd: 'status' }, 3000); return s; } catch { return null; } }

async function client() {
  if (cmd === 'start') {
    if (await alive()) { console.log(JSON.stringify({ started: false, note: 'a session is already running', session: readSession() })); return; }
    mkdirSync(dirname(sessionFile), { recursive: true });
    const log = openSync(join(root, 'ai-out', 'live.log'), 'w');
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'daemon', ...process.argv.slice(3)], { cwd: root, detached: true, stdio: ['ignore', log, log] });
    child.unref();
    for (let i = 0; i < 120; i++) { await sleep(500); const s = await alive(); if (s) { console.log(JSON.stringify({ started: true, session: s })); return; } }
    console.log(JSON.stringify({ started: false, error: 'the session did not come up; see ai-out/live.log' })); process.exit(1);
  }
  const s = await alive();
  if (!s) { console.log(JSON.stringify({ error: 'no live session: run `node tools/live.mjs start` first' })); process.exit(1); }
  const text = await post(s.port, { cmd, opts, positional });
  console.log(text);
}

// ================================================ daemon =========================================================
async function daemon() {
  const WebSocket = require('ws');
  const children = [], profiles = [];
  const cleanup = () => { for (const c of children) { try { c.kill(); } catch { /* gone */ } } for (const p of profiles.splice(0)) { try { rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); } catch { /* temp cleaner */ } } try { rmSync(sessionFile, { force: true }); } catch { /* ok */ } };
  process.on('exit', cleanup); process.on('SIGINT', () => process.exit(0)); process.on('SIGTERM', () => process.exit(0));

  const find = () => {
    if (opts.browser) return opts.browser;
    const c = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
    const f = c.find((p) => existsSync(p)); if (!f) throw new Error('No Chrome/Edge found. Pass --browser <path>.'); return f;
  };
  const vitePort = 5600 + Math.floor(Math.random() * 300), dbgPort = 9700 + Math.floor(Math.random() * 300);
  const vite = spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), '--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'], { cwd: root, stdio: 'ignore', env: { ...process.env, IDEV_NO_HMR: '1' } });
  children.push(vite);
  const base = `http://127.0.0.1:${vitePort}/`;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + 'app.html')).ok) break; } catch { /* wait */ } await sleep(250); }
  const profile = mkdtempSync(join(tmpdir(), 'idev-browser-')); profiles.push(profile);
  const size = String(opts.size || '1000x800').replace('x', ',');
  const browser = spawn(find(), ['--headless=new', '--enable-automation', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', `--user-data-dir=${profile}`, `--remote-debugging-port=${dbgPort}`, `--window-size=${size}`, '--disable-frame-rate-limit', '--disable-gpu-vsync', 'about:blank'], { stdio: 'ignore' });
  children.push(browser);
  let targets;
  for (let i = 0; i < 60; i++) { try { targets = await (await fetch(`http://127.0.0.1:${dbgPort}/json`)).json(); if (targets.some((t) => t.type === 'page')) break; } catch { /* retry */ } await sleep(250); }
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => ws.on('open', r));
  let id = 0; const pending = new Map(); let errors = [];
  ws.on('message', (m) => {
    const d = JSON.parse(m);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d.result ?? { error: d.error }); pending.delete(d.id); return; }
    if (d.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text));
    else if (d.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(d.params.type)) errors.push('console.' + d.params.type + ': ' + d.params.args.map((a) => a.value ?? a.description).join(' '));
    else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push('log: ' + d.params.entry.text + ' ' + (d.params.entry.url ?? ''));
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text }; return r.result?.value; };
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');

  // the page reloads when source changed since it was loaded
  let dirty = true, current = '';
  const changed = new Set();       // files edited since the page was last (re)loaded
  for (const dir of ['src', 'examples']) { try { watch(join(root, dir), { recursive: true }, (_e, f) => { dirty = true; changed.add(dir + '/' + String(f ?? '').split(String.fromCharCode(92)).join('/')); }); } catch { /* unsupported platform: always reload */ } }
  // an edit to a unit's own builder module needs no page reload: the inspector imports it fresh and rebuilds (UnitSpec.hot)
  const hotFiles = /^src\/modeling\/[A-Za-z]+\.ts$/;
  const frames = (n) => evalJs(`new Promise(r=>{let n=${n};const f=()=>--n<=0?r(1):requestAnimationFrame(f);requestAnimationFrame(f)})`);

  async function ensure(page, query, force) {
    const key = page + query;
    const hot = !force && dirty && key === current && key.startsWith('app.html?demo=inspect') && changed.size > 0 && [...changed].every((f) => hotFiles.test(f));
    if (hot) {
      const r = await evalJs('__engine.inspect().hotReload()');
      if (r && r.__error) {
        // the browser only says "failed to fetch"; the dev server says why (a syntax or type error in the edited file)
        for (const f of changed) { try { const resp = await fetch(base + f); if (!resp.ok) errors.push(f + ': ' + (await resp.text()).replace(/\s+/g, ' ').slice(0, 400)); } catch { /* ignore */ } }
        errors.push('hot reload failed (page kept, edit again): ' + String(r.__error).slice(0, 300)); return false; }
      dirty = false; changed.clear(); hotCount++;
      return false;
    }
    const reload = force || dirty || key !== current;
    if (reload) {
      dirty = false; changed.clear(); current = key;
      await send('Page.navigate', { url: base + page + query });
      let ready = false;
      for (let i = 0; i < 160; i++) {
        const s = await evalJs("window.__started === true && (!document.getElementById('hud') || document.getElementById('hud').textContent.length > 0 || document.getElementById('err')?.textContent.length > 0)");
        if (s === true) { ready = true; break; }
        await sleep(100);
      }
      if (!ready) errors.push('the page did not report started');
    }
    return reload;
  }

  let hotCount = 0, last = Date.now();
  const opts0 = { page: opts.page || 'app.html', query: opts.query || '' };
  const handlers = {
    status: async () => ({ ok: true, page: current, dirty, vite: base }),
    reload: async () => ({ reloaded: await ensure(opts0.page, opts0.query, true) }),
    stop: async () => { setTimeout(() => process.exit(0), 100); return { stopping: true }; },
    eval: async (o, pos) => {
      const reloaded = await ensure(o.page || 'app.html', o.query || '');
      if (o.wait) await sleep(Number(o.wait));
      return { reloaded, result: await evalJs(pos[0] ?? o.eval) };
    },
    shot: async (o) => {
      const reloaded = await ensure(o.page || 'app.html', o.query || '');
      await sleep(Number(o.wait ?? 1200));
      const jpeg = /\.jpe?g$/i.test(o.out || '');
      const shot = await send('Page.captureScreenshot', jpeg ? { format: 'jpeg', quality: 84 } : { format: 'png' });
      const file = resolve(o.out || 'idev-shot.png'); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, Buffer.from(shot.data, 'base64'));
      return { reloaded, screenshot: file };
    },
    look: async (o) => {
      const t0 = Date.now();
      const reloaded = await ensure('app.html', inspectQuery(o));
      const out = { loadMs: Date.now() - t0 };
      // the inspector's fixed sleeps become waits for rendered frames
      await frames(12); await sleep(150);
      await runInspect({ opts: { ...o, fast: true }, evalJs, send, sleep: async (ms) => { await frames(4); await sleep(Math.round(ms * 0.4)); }, out });
      return { reloaded, hotRebuilds: hotCount, ...out };
    },
  };

  const server = createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', async () => {
      const t0 = Date.now(); last = t0; errors = [];
      let out;
      try {
        const { cmd: c, opts: o = {}, positional: p = [] } = JSON.parse(body);
        const h = handlers[c];
        out = h ? await h(o, p) : { error: 'unknown command ' + c };
        if (c !== 'status') { out.pageError = await evalJs("document.getElementById('err')?.textContent ?? ''"); out.errors = errors; out.ms = Date.now() - t0; }
      } catch (e) { out = { fatal: String(e?.stack ?? e) }; }
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(out, null, 2));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  mkdirSync(dirname(sessionFile), { recursive: true });
  writeFileSync(sessionFile, JSON.stringify({ port: server.address().port, pid: process.pid, vite: base }));
  setInterval(() => { if (Date.now() - last > 30 * 60 * 1000) process.exit(0); }, 30000).unref();
}

if (cmd === 'daemon') daemon().catch((e) => { console.error(e); process.exit(1); });
else if (['start', 'look', 'eval', 'shot', 'reload', 'status', 'stop'].includes(cmd)) client().catch((e) => { console.log(JSON.stringify({ error: String(e) })); process.exit(1); });
else { console.error('usage: node tools/live.mjs <start|look|eval|shot|reload|status|stop> [options]   (see the header of tools/live.mjs)'); process.exit(2); }

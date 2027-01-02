#!/usr/bin/env node
/**
 * Play a multiplayer game with itself and measure it: a relay with pretend delay and loss, a host and N players in separate headless browsers, and how far what each player
 * sees is from what the host says.
 *
 *   npx idev-engine net <url | project folder> [--page game.html] [--clients 2] [--seconds 15] [--latency 80] [--loss 2] [--max-error 1] [--host-leaves] [--out net.png]
 *
 * The page must (1) start a session from its address: `?host&room=R&relay=ws://...` or `?join&room=R&relay=ws://...` (plus `&bot`, to move by itself), and
 * (2) set `window.__net` to its `NetSession`. `examples/net.ts` does both. Prints ONE JSON object and saves one picture per player (net.host.png, net.p1.png ...).
 * `latency` is one way, per hop through the relay, in ms. For each thing a player sees: `lagMs` = how far behind the host it is drawn (below 0 = ahead: their own, which
 * they predict), `mean` / `p95` = distance from the host's path once that lag is allowed for, in cells. Exit code 3 when the p95 of something that is not the player's own, or a correction of their own, is over `--max-error`.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { startRelay } from './netserver.mjs';

const require = createRequire(import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const argv = process.argv.slice(2);
const opts = {}, positional = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) { const next = argv[i + 1]; if (next === undefined || next.startsWith('--')) opts[argv[i].slice(2)] = true; else { opts[argv[i].slice(2)] = next; i++; } } else positional.push(argv[i]);
}
const players = Math.max(1, Number(opts.clients ?? 2)), seconds = Number(opts.seconds ?? 15), latency = Number(opts.latency ?? 80), loss = Number(opts.loss ?? 2), maxError = Number(opts['max-error'] ?? 1);

const children = [], profiles = [];
let relay = null;
function cleanup() {
  for (const c of children.splice(0)) { try { c.kill(); } catch { /* gone */ } }
  for (const p of profiles.splice(0)) { try { rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); } catch { /* the OS temp cleaner gets it */ } }
}
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

function findBrowser() {
  const c = [opts.browser, process.env.IDEV_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  const found = c.find((p) => p && existsSync(p));
  if (!found) throw new Error('No Chrome or Edge found. Pass --browser <path> or set IDEV_BROWSER.');
  return found;
}

async function baseUrl(target) {
  if (/^https?:/i.test(target)) return target;
  const dir = resolve(target);
  const vite = join(dir, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!existsSync(dir) || !statSync(dir).isDirectory() || !existsSync(vite)) throw new Error(`give a URL or a Vite project folder (got "${target}")`);
  const port = 5600 + Math.floor(Math.random() * 300);
  children.push(spawn(process.execPath, [vite, '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: dir, stdio: 'ignore' }));
  const url = `http://127.0.0.1:${port}/${typeof opts.page === 'string' ? opts.page : ''}`;
  for (let i = 0; i < 120; i++) { try { if ((await fetch(url)).status < 500) return url; } catch { /* not up yet */ } await sleep(250); }
  throw new Error('the dev server did not start');
}

/** One player: a headless browser on `url`. */
async function open(url) {
  const profile = mkdtempSync(join(tmpdir(), 'idev-browser-'));
  profiles.push(profile);
  children.push(spawn(findBrowser(), ['--headless=new', '--enable-automation', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=960,600', 'about:blank'], { stdio: 'ignore' }));
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(200);
    try { const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch { /* not yet */ }
  }
  if (!target) throw new Error('the browser did not start');
  const WS = typeof globalThis.WebSocket === 'function' ? globalThis.WebSocket : require('ws');
  const ws = new WS(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let n = 0;
  const pending = new Map(), errors = [];
  ws.addEventListener('message', (ev) => {
    const d = JSON.parse(String(ev.data));
    if (d.id) { pending.get(d.id)?.(d.result ?? {}); pending.delete(d.id); }
    else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
    else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  const send = (method, params = {}) => new Promise((r) => { pending.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const evalJs = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url });
  return { send, evalJs, errors };
}

// runs in each page: where everything is, ten times a second, stamped with this computer's clock (which all the browsers share)
const RECORD = `(() => {
  const net = window.__net, trace = [];
  window.__trace = trace;
  setInterval(() => {
    const at = {};
    for (const e of net.entities.list()) {
      const s = net.entities.read(e.id), p = Object.values(s).find((v) => Array.isArray(v) && typeof v[0] === 'number');
      if (p) at[e.id] = { p, own: e.owner === net.id };
    }
    trace.push({ t: Date.now(), at });
  }, 100);
  return true;
})()`;

/** Where the host had `id` at time `t`, or null. */
function hostAt(trace, id, t) {
  let i = 0;
  while (i < trace.length && trace[i].t < t) i++;
  const a = trace[i - 1], b = trace[i];
  if (!a || !b || !a.at[id] || !b.at[id]) return null;
  const k = (t - a.t) / Math.max(1, b.t - a.t);
  return a.at[id].p.map((v, j) => v + (b.at[id].p[j] - v) * k);
}

/** Find the lag that best lines a player's view of `id` up with the host's path, and how far off it still is. */
function compare(host, seen, id) {
  let best = null;
  for (let lag = -800; lag <= 1000; lag += 20) {
    const d = [];
    for (const s of seen) {
      const mine = s.at[id], theirs = mine && hostAt(host, id, s.t - lag);
      if (theirs) d.push(Math.hypot(...mine.p.map((v, j) => v - theirs[j])));
    }
    if (d.length < 20) continue;
    const mean = d.reduce((a, b) => a + b, 0) / d.length;
    if (!best || mean < best.mean) { d.sort((a, b) => a - b); best = { lagMs: lag, mean, p95: d[Math.floor(d.length * 0.95)], samples: d.length }; }
  }
  return best && { lagMs: best.lagMs, mean: +best.mean.toFixed(3), p95: +best.p95.toFixed(3), samples: best.samples };
}

async function main() {
  if (!positional[0]) { console.error('usage: idev-engine net <url | project folder> [--page game.html] [--clients 2] [--seconds 15] [--latency 80] [--loss 2] [--max-error 1] [--out net.png]'); process.exit(2); }
  const base = await baseUrl(positional[0]);
  relay = await startRelay({ port: 0, latency, loss: loss / 100 });
  const room = Math.random().toString(36).slice(2, 8);
  const address = (role) => { const u = new URL(base); u.search = `?${role}&room=${room}&relay=ws://127.0.0.1:${relay.port}&bot`; return u.href; };
  const ready = async (page, name) => {
    for (let i = 0; i < 240; i++) { if ((await page.evalJs('!!(window.__net && window.__net.ready)')) === true) return; await sleep(250); }
    throw new Error(`${name} never got ready: window.__net.ready stayed false. Errors: ${page.errors.join(' | ') || 'none'}`);
  };
  const pages = [await open(address('host'))];
  await ready(pages[0], 'the host');
  for (let i = 1; i <= players; i++) { pages.push(await open(address('join'))); await ready(pages[i], `player ${i}`); }
  await sleep(1000);
  for (const p of pages) await p.evalJs(RECORD);
  const sent = () => Promise.all(pages.map((p) => p.evalJs('window.__net.stats.sent')));
  const before = await sent();
  await sleep(seconds * 1000);
  const after = await sent();
  const traces = [];
  for (const p of pages) traces.push(JSON.parse(await p.evalJs('JSON.stringify(window.__trace)')));
  const out = { command: 'net', players, seconds, latencyMs: latency, lossPercent: loss, bytesPerSecond: {}, clients: [], screenshots: [], errors: [], ok: true };
  out.bytesPerSecond.hostPerPlayer = Math.round((after[0] - before[0]) / seconds / players);
  out.bytesPerSecond.eachPlayer = Math.round(after.slice(1).reduce((a, v, i) => a + v - before[i + 1], 0) / seconds / players);
  for (let i = 1; i < pages.length; i++) {
    const ids = Object.keys(traces[i].at(-1)?.at ?? {});
    const things = {};
    for (const id of ids) {
      // things that never move say nothing about lag
      const path = traces[0].map((s) => s.at[id]?.p).filter(Boolean);
      if (!path.length || path.every((p) => Math.hypot(...p.map((v, j) => v - path[0][j])) < 0.5)) continue;
      const r = compare(traces[0], traces[i], id);
      if (!r) continue;
      things[id] = { ...r, own: !!traces[i].at(-1).at[id].own };
      // your own things are ahead of the host, and a lost packet leaves the host behind for a moment: those are judged by how much they had to be corrected
      if (!things[id].own && r.p95 > maxError) out.ok = false;
    }
    if (!Object.keys(things).length) { out.ok = false; out.errors.push(`player ${i}: nothing moved, so nothing could be measured (does the page move with &bot?)`); }
    const stats = await pages[i].evalJs('window.__net.stats');
    if (stats.correction > maxError) out.ok = false;
    out.clients.push({ things, roundTripMs: Math.round(stats.roundTrip * 1000), lastCorrection: +stats.correction.toFixed(4) });
  }
  const file = resolve(typeof opts.out === 'string' ? opts.out : 'net.png');
  mkdirSync(dirname(file), { recursive: true });
  for (let i = 0; i < pages.length; i++) {
    const shot = await pages[i].send('Page.captureScreenshot', { format: 'png' });
    const name = file.replace(/(\.png)?$/i, `.${i ? `p${i}` : 'host'}.png`);
    writeFileSync(name, Buffer.from(shot.data, 'base64'));
    out.screenshots.push(name);
    out.errors.push(...pages[i].errors);
  }
  if (opts['host-leaves']) {
    // close the host's page and see that the first player takes the room over and the others follow
    const began = Date.now();
    await pages[0].send('Page.navigate', { url: 'about:blank' });
    let took = false;
    while (!took && Date.now() - began < 60_000) {
      await sleep(250);
      took = (await pages[1].evalJs('window.__net.host && window.__net.ready')) === true;
      for (let i = 2; took && i < pages.length; i++) took = (await pages[i].evalJs(`window.__net.ready && window.__net.players !== undefined && !window.__net.migrating`)) === true;
    }
    await sleep(1500);
    const playersAfter = took ? await pages[1].evalJs('window.__net.players.length') : 0;
    out.migration = { ok: took && playersAfter === players - 1, seconds: +((Date.now() - began) / 1000).toFixed(1), playersWithNewHost: playersAfter };
    if (!out.migration.ok) out.ok = false;
    for (const p of pages.slice(1)) out.errors.push(...p.errors.splice(0).filter((e) => !out.errors.includes(e)));
  }
  if (out.errors.length) out.ok = false;
  console.log(JSON.stringify(out, null, 2));
  if (!out.ok) process.exitCode = 3;
}

setTimeout(() => { console.error(JSON.stringify({ fatal: 'idev-engine net: timed out' })); cleanup(); process.exit(124); }, (seconds + 260) * 1000).unref();
main().catch((e) => { console.log(JSON.stringify({ command: 'net', fatal: String(e?.message ?? e) }, null, 2)); process.exitCode = 1; })
  .finally(async () => { cleanup(); await relay?.close(); process.exit(process.exitCode ?? 0); });

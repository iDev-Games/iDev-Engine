#!/usr/bin/env node
/**
 * Smoke test: opens every demo and example in the headless GPU browser (tools/idev.mjs) and fails if a page does not become
 * ready or reports ANY page / console / GPU error. Also checks that the built npm library (dist-lib) imports in plain Node.
 *
 *   npm run smoke                 all pages (about 3-4 minutes)
 *   npm run smoke -- --only ragdoll,crowd     only pages whose name contains one of these
 *
 * Needs a GPU-capable Chromium/Edge (see tools/idev.mjs). Exit code 1 on any failure, so it can gate a CI job on a GPU runner.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const only = (() => { const i = process.argv.indexOf('--only'); return i > 0 ? process.argv[i + 1].split(',') : null; })();

const PAGES = [
  { name: 'battle (castle + armies)', page: 'app.html', query: '?demo=battle&n=300&def=40' },
  { name: 'models (unit x clip line-up)', page: 'app.html', query: '?demo=models' },
  { name: 'army march', page: 'app.html', query: '?demo=army&n=500' },
  { name: 'forest', page: 'app.html', query: '?demo=forest&trees=3000&half=250' },
  { name: 'ragdoll', page: 'app.html', query: '?demo=ragdoll' },
  { name: 'inspect (model inspector)', page: 'app.html', query: '?demo=inspect&unit=legionary' },
  { name: 'water sandbox', page: 'app.html', query: '?mat=water&n=65536' },
  { name: 'truck crash', page: 'app.html', query: '?mat=solid&scene=crash&drive=1&auto=1' },
  { name: 'example: crowd', page: 'examples/crowd.html', query: '' },
  { name: 'example: ragdoll', page: 'examples/ragdoll.html', query: '' },
].filter((p) => !only || only.some((o) => p.name.includes(o) || p.page.includes(o)));

const results = [];
let failed = 0;

// 1. the npm library must import without a browser (no top-level window/location use)
if (!only) {
  const lib = join(root, 'dist-lib', 'idev-engine.js');
  if (!existsSync(lib)) {
    results.push({ name: 'npm library import', ok: false, detail: 'dist-lib missing - run npm run build:lib first' });
    failed++;
  } else {
    const r = spawnSync(process.execPath, ['-e', `import(${JSON.stringify('file:///' + lib.replace(/\\/g, '/'))}).then(m=>{console.log(Object.keys(m).length)}).catch(e=>{console.error(e.message);process.exit(1)})`], { encoding: 'utf8' });
    const ok = r.status === 0;
    results.push({ name: 'npm library import', ok, detail: ok ? `${r.stdout.trim()} exports` : (r.stderr || '').trim() });
    if (!ok) failed++;
  }
}

// 2. every page in the headless GPU browser
for (const p of PAGES) {
  const args = [join(root, 'tools', 'idev.mjs'), 'shot', '--page', p.page, '--wait', '4000', '--out', join(root, 'ai-out', 'smoke.png')];
  if (p.query) args.push('--query', p.query);
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 });
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = { fatal: (r.stdout + r.stderr).slice(0, 300) }; }
  const errs = [...(out.errors ?? []), ...(out.pageError ? [out.pageError] : []), ...(out.fatal ? [out.fatal] : [])];
  const ok = out.ready === true && errs.length === 0;
  results.push({ name: p.name, ok, detail: ok ? 'ready, no errors' : (out.ready ? '' : 'not ready; ') + errs.join(' | ').slice(0, 300) });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${p.name}${ok ? '' : '\n      ' + results[results.length - 1].detail}`);
}
if (!only) console.log(`${results[0].ok ? 'PASS' : 'FAIL'}  ${results[0].name}  ${results[0].detail}`);
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);

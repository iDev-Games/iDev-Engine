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
  { name: 'forest', page: 'app.html', query: '?demo=forest&trees=3000&half=250',
    // D must strafe to the camera's right-hand side (this was inverted in 0.1.0): fps.right has to agree with the camera's own right vector
    assert: "(async()=>{const f=__engine.forest().fps;const fr=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));for(const yaw of [0,1.3,-2.2]){f.yaw=yaw;await fr();const r=__engine.camera.matrices(1.7).right;const d=r[0]*f.right[0]+r[2]*f.right[1];if(d<0.97)return false;}return true})()" },
  { name: 'ragdoll', page: 'app.html', query: '?demo=ragdoll' },
  { name: 'inspect (model inspector)', page: 'app.html', query: '?demo=inspect&unit=legionary' },
  { name: 'water sandbox', page: 'app.html', query: '?mat=water&n=65536' },
  { name: 'truck crash', page: 'app.html', query: '?mat=solid&scene=crash&drive=1&auto=1' },
  { name: 'example: crowd (+ GPU ragdolls)', page: 'examples/crowd.html', query: '',
    // a blast must turn the soldiers in its radius into ragdolls (GPU solver, spawn + step kernels), and they must come to rest
    assert: "(async()=>{const e=__example;await new Promise(s=>setTimeout(s,1500));e.legion.blast([64,0,-20],40);await new Promise(s=>setTimeout(s,2500));const st=await e.legion.ragdollStats();return st.allocated>50})()" },
  { name: 'example: ragdoll', page: 'examples/ragdoll.html', query: '' },
  { name: 'example: tower (addBody + explode + chunks)', page: 'examples/tower.html', query: '',
    // the click handler must break a good part of the tower (and rigid chunk promotion must be callable)
    assert: "(async()=>{const e=__example;const w=e.engine.world;await new Promise(s=>setTimeout(s,1200));e.fps.pitch=0.5;await e.fps.clicks[0]();await new Promise(s=>setTimeout(s,2500));const st=await w.solidStats();await w.promoteChunks();return st.particles>3000&&st.brokenPct>5})()" },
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
    for (const [label, file] of [['npm library import (idev-engine)', lib], ['npm advanced entry import (idev-engine/advanced)', join(root, 'dist-lib', 'advanced.js')]]) {
      const code = `import(${JSON.stringify('file:///' + file.replace(/\\/g, '/'))}).then(m=>{console.log(Object.keys(m).length)}).catch(e=>{console.error(e.message);process.exit(1)})`;
      const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
      const ok = r.status === 0;
      results.push({ name: label, ok, detail: ok ? `${r.stdout.trim()} exports` : (r.stderr || '').trim() });
      if (!ok) failed++;
    }
  }
}

// 2. every page in the headless GPU browser
for (const p of PAGES) {
  const args = [join(root, 'tools', 'idev.mjs'), 'shot', '--page', p.page, '--wait', '4000', '--out', join(root, 'ai-out', 'smoke.png')];
  if (p.query) args.push('--query', p.query);
  if (p.assert) args.push('--eval', p.assert);
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 });
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = { fatal: (r.stdout + r.stderr).slice(0, 300) }; }
  const errs = [...(out.errors ?? []), ...(out.pageError ? [out.pageError] : []), ...(out.fatal ? [out.fatal] : [])];
  if (p.assert && out.evalResult !== true) errs.push('assertion failed: ' + JSON.stringify(out.evalResult).slice(0, 100));
  const ok = out.ready === true && errs.length === 0;
  results.push({ name: p.name, ok, detail: ok ? 'ready, no errors' : (out.ready ? '' : 'not ready; ') + errs.join(' | ').slice(0, 300) });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${p.name}${ok ? '' : '\n      ' + results[results.length - 1].detail}`);
}
if (!only) for (const r of results.slice(0, 2)) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);

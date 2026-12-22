/**
 * npm run gpu-report
 *
 * Prints one JSON object describing this machine's GPU/browser and how the engine performs on it, in a repeatable way (static
 * scenes, fixed camera, median of three 2 s windows after the scene has settled). Paste the output into an issue when you want us to
 * know how iDev Engine runs on your hardware. Takes about a minute and needs Chrome or Edge (same as `npm run ai`).
 *
 *   npm run gpu-report                 print to the terminal
 *   npm run gpu-report -- --out r.json also save to a file
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outIdx = process.argv.indexOf('--out');
const outFile = outIdx > 0 ? process.argv[outIdx + 1] : null;

const script = `(async () => {
  const e = __example.engine, I = await import('/src/index.ts');
  const info = {};
  try {
    const a = await navigator.gpu.requestAdapter();
    const i = a.info ?? (await a.requestAdapterInfo?.()) ?? {};
    info.adapter = { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description };
    info.limits = { maxBufferSize: a.limits.maxBufferSize, maxStorageBufferBindingSize: a.limits.maxStorageBufferBindingSize, maxComputeInvocationsPerWorkgroup: a.limits.maxComputeInvocationsPerWorkgroup };
    info.features = { timestampQuery: a.features.has('timestamp-query'), shaderF16: a.features.has('shader-f16') };
  } catch (err) { info.adapterError = String(err); }
  info.userAgent = navigator.userAgent;
  info.canvas = e.status().canvas;
  e.camera.override = { eye: [64, 30, 60], target: [64, 2, -20] };
  const win = async (ms) => { const f0 = e.status().frames, t0 = performance.now(); await new Promise((r) => setTimeout(r, ms)); return (performance.now() - t0) / (e.status().frames - f0); };
  const med = async () => { const v = [await win(2000), await win(2000), await win(2000)].sort((a, b) => a - b); return +v[1].toFixed(2); };
  const results = {};
  const clear = () => { e.world.clearParticles(); };
  // A: the crowd example as it loads (1,200 marching soldiers), world idle
  clear(); await new Promise((r) => setTimeout(r, 1500));
  results.crowd1200_ms = await med();
  // B: 262,144 settled grains (sand) alone
  e.world.setMaterial('grains'); e.world.reset(262144); await new Promise((r) => setTimeout(r, 9000));
  results.grains262k_ms = await med();
  // C: the same grains plus 20,000 standing soldiers
  const big = await e.addCrowd('legionary', 24000);
  const s = []; for (let i = 0; i < 20000; i++) { const x = 8 + (i % 200) * 0.5, z = -5 - Math.floor(i / 200) * 0.5; s.push({ x, z, heading: 0, team: 0, state: I.STATE.hold, tx: x, tz: z }); }
  big.spawn(s); await new Promise((r) => setTimeout(r, 2000));
  results.grains262k_plus_20k_soldiers_ms = await med();
  // D: castle in a flood (bonded solids + water, 262k particles)
  big.spawn([]); e.world.setMaterial('mixed'); e.world.reset(262144); await new Promise((r) => setTimeout(r, 6000));
  results.mixedCastleFlood262k_ms = await med();
  for (const k of Object.keys(results)) results[k.replace('_ms', '_fps')] = +(1000 / results[k]).toFixed(0);
  return JSON.stringify({ info, results, errors: e.status().gpuErrors });
})()`;

const r = spawnSync(process.execPath, [join(root, 'tools/idev.mjs'), 'eval', script, '--page', 'examples/crowd.html', '--wait', '1500'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(1); }
let out;
try { out = JSON.parse(r.stdout); } catch { console.error('Unexpected output from the browser tool: ' + r.stdout.slice(0, 2000)); process.exit(1); }
if (out.result === undefined) { console.error('No result. pageError: ' + out.pageError + ' errors: ' + JSON.stringify(out.errors)); process.exit(1); }
const report = JSON.parse(out.result);
report.engineVersion = JSON.parse((await import('node:fs')).readFileSync(join(root, 'package.json'), 'utf8')).version;
report.note = 'median of three 2 s windows, headless, fixed camera, 1280x720, static scenes; vsync off';
const text = JSON.stringify(report, null, 2);
console.log(text);
if (outFile) writeFileSync(outFile, text + '\n');

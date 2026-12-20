// Deep check of src/render/meshopt.ts against the official meshoptimizer ENCODER (random data, all strides, 16/32-bit indices, filters).
//   npm run test:meshopt        (needs the meshoptimizer devDependency)
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'idev-meshopt-')), 'meshopt.cjs');
await build({ entryPoints: [join(root, 'src/render/meshopt.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent' });
const mine = createRequire(import.meta.url)(out);
await MeshoptEncoder.ready; await MeshoptDecoder.ready;
let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
let fails = 0; const ok = (n, c) => { console.log((c ? 'PASS  ' : 'FAIL  ') + n); if (!c) fails++; };

for (const [count, stride] of [[1, 4], [17, 12], [300, 12], [1000, 16], [513, 8], [64, 32], [5000, 4]]) {
  const bytes = new Uint8Array(count * stride), f = new Float32Array(bytes.buffer);
  for (let i = 0; i < count; i++) for (let k = 0; k < stride / 4; k++) f[i * stride / 4 + k] = Math.sin(i * 0.1 + k) * 10 + rnd() * 0.01;
  const enc = MeshoptEncoder.encodeVertexBuffer(bytes, count, stride);
  const dec = mine.decodeVertexBuffer(count, stride, enc);
  ok(`vertex buffer ${count} x ${stride} bytes (${enc.length} compressed)`, dec.length === bytes.length && dec.every((v, i) => v === bytes[i]));
}
for (const stride of [2, 4]) {
  const n = 5000, idx = stride === 2 ? new Uint16Array(n * 3) : new Uint32Array(n * 3);
  for (let i = 0; i < n; i++) { idx[i * 3] = i % 800; idx[i * 3 + 1] = (i + 1) % 800; idx[i * 3 + 2] = (i * 7 + 3) % 800; }
  const enc = MeshoptEncoder.encodeIndexBuffer(new Uint8Array(idx.buffer), idx.length, stride);
  const dec = mine.decodeIndexBuffer(idx.length, stride, enc), o = stride === 2 ? new Uint16Array(dec.buffer) : new Uint32Array(dec.buffer);
  const canon = (a, i) => { const t = [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]; const m = t.indexOf(Math.min(...t)); return [t[m], t[(m + 1) % 3], t[(m + 2) % 3]].join(); };
  let same = true; for (let i = 0; i < n; i++) if (canon(o, i) !== canon(idx, i)) { same = false; break; }
  ok(`triangle indices ${stride * 8}-bit (same triangles and winding)`, same);
}
{ const idx = new Uint32Array(2000); for (let i = 0; i < idx.length; i++) idx[i] = (i * 3 + (i % 5)) % 700;
  const enc = MeshoptEncoder.encodeIndexSequence(new Uint8Array(idx.buffer), idx.length, 4);
  ok('index sequence', new Uint32Array(mine.decodeIndexSequence(idx.length, 4, enc).buffer).every((v, i) => v === idx[i])); }
const ref = (count, size, enc, filter) => { const t = new Uint8Array(count * size); MeshoptDecoder.decodeGltfBuffer(t, count, size, enc, 'ATTRIBUTES', filter); return t; };
{ const count = 400, nrm = new Float32Array(count * 4); for (let i = 0; i < count; i++) { const v = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], l = Math.hypot(...v); nrm.set([v[0] / l, v[1] / l, v[2] / l, 0], i * 4); }
  const enc = MeshoptEncoder.encodeVertexBuffer(MeshoptEncoder.encodeFilterOct(nrm, count, 4, 8), count, 4);
  const a = mine.decodeVertexBuffer(count, 4, enc, 'OCTAHEDRAL'), b = ref(count, 4, enc, 'OCTAHEDRAL'), d = new Int8Array(a.buffer);
  let e = 0; for (let i = 0; i < count; i++) e = Math.max(e, Math.abs(d[i * 4] / 127 - nrm[i * 4]));
  ok('octahedral filter matches the official decoder (error ' + e.toFixed(3) + ')', a.every((v, i) => v === b[i]) && e < 0.03); }
{ const count = 300, q = new Float32Array(count * 4); for (let i = 0; i < count; i++) { const v = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], l = Math.hypot(...v); q.set(v.map((x) => x / l), i * 4); }
  const enc = MeshoptEncoder.encodeVertexBuffer(MeshoptEncoder.encodeFilterQuat(q, count, 8, 16), count, 8);
  const a = new Int16Array(mine.decodeVertexBuffer(count, 8, enc, 'QUATERNION').buffer), b = new Int16Array(ref(count, 8, enc, 'QUATERNION').buffer);
  let lsb = 0, ang = 0; for (let i = 0; i < a.length; i++) lsb = Math.max(lsb, Math.abs(a[i] - b[i]));
  for (let i = 0; i < count; i++) { let dp = 0; for (let k = 0; k < 4; k++) dp += (a[i * 4 + k] / 32767) * q[i * 4 + k]; ang = Math.max(ang, 1 - Math.abs(dp)); }
  ok(`quaternion filter within 1 LSB of the official decoder (rounding), 1-|dot| to the original ${ang.toExponential(1)}`, lsb <= 1 && ang < 1e-4); }
{ const count = 500, p = new Float32Array(count * 3); for (let i = 0; i < p.length; i++) p[i] = (rnd() - 0.5) * 200;
  const enc = MeshoptEncoder.encodeVertexBuffer(MeshoptEncoder.encodeFilterExp(p, count, 12, 14, 'Separate'), count, 12);
  const a = mine.decodeVertexBuffer(count, 12, enc, 'EXPONENTIAL'), b = ref(count, 12, enc, 'EXPONENTIAL'), d = new Float32Array(a.buffer);
  let e = 0; for (let i = 0; i < p.length; i++) e = Math.max(e, Math.abs(d[i] - p[i]));
  ok('exponential filter matches the official decoder (error ' + e.toExponential(1) + ')', a.every((v, i) => v === b[i]) && e < 0.05); }
console.log(fails ? fails + ' FAILED' : 'all meshopt checks passed');
process.exit(fails ? 1 : 0);

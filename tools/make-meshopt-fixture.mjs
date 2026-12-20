// Writes tools/fixtures/meshopt.glb: a small glTF compressed with the official meshoptimizer encoder (what `gltfpack -c` produces):
// quantised int16 positions (KHR_mesh_quantization, with the node scale / translation undoing the quantisation), int8 octahedral-filtered
// normals, uint16 texture coordinates, 16-bit triangle indices (TRIANGLES mode), and a rotation animation using the quaternion filter.
// The expected numbers are stored in asset.extras so the smoke test can check the decoder against them.
//
//   npm i -D meshoptimizer && node tools/make-meshopt-fixture.mjs
import { MeshoptEncoder } from 'meshoptimizer';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

await MeshoptEncoder.ready;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// a hexagonal column, 5 rings of 6 vertices, radius 1.5 and height 4 (metres), as quantised data
const RINGS = 5, SIDES = 6, R = 1.5, H = 4;
const verts = RINGS * SIDES;
const real = [], nrm = [], uv = [];
for (let r = 0; r < RINGS; r++) for (let s = 0; s < SIDES; s++) {
  const a = (s / SIDES) * Math.PI * 2, rr = R * (1 - 0.15 * Math.sin((r / (RINGS - 1)) * Math.PI));
  real.push(Math.cos(a) * rr, (r / (RINGS - 1)) * H, Math.sin(a) * rr);
  const n = [Math.cos(a), 0.2, Math.sin(a)], l = Math.hypot(...n);
  nrm.push(n[0] / l, n[1] / l, n[2] / l); uv.push(s / SIDES, r / (RINGS - 1));
}
const idx = [];
for (let r = 0; r < RINGS - 1; r++) for (let s = 0; s < SIDES; s++) { const a = r * SIDES + s, b = r * SIDES + ((s + 1) % SIDES); idx.push(a, b, b + SIDES, a, b + SIDES, a + SIDES); }
// quantise positions to int16 (range +-2.0 horizontally, 0..4 vertically): q = round(real / scale), node scale = scale
const SCALE = 4 / 32767;
const pq = new Int16Array(verts * 4);                       // padded to 4 components (stride 8) as gltfpack does
for (let i = 0; i < verts; i++) for (let k = 0; k < 3; k++) pq[i * 4 + k] = Math.round(real[i * 3 + k] / SCALE);
// normals: octahedral filter, 8 bit, stride 4
const nIn = new Float32Array(verts * 4); for (let i = 0; i < verts; i++) nIn.set([nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2], 0], i * 4);
const nFiltered = MeshoptEncoder.encodeFilterOct(nIn, verts, 4, 8);
// uv: uint16 normalised, stride 4
const uq = new Uint16Array(verts * 2); for (let i = 0; i < verts * 2; i++) uq[i] = Math.round(uv[i] * 65535);
// animation: 8 keys of a rotation about Y, quaternion filter 16 bit, stride 8; times float32 (stride 4)
const KEYS = 8, qIn = new Float32Array(KEYS * 4), times = new Float32Array(KEYS), qExpected = [];
for (let k = 0; k < KEYS; k++) { const ang = (k / (KEYS - 1)) * Math.PI * 1.5, q = [0, Math.sin(ang / 2), 0, Math.cos(ang / 2)]; qIn.set(q, k * 4); qExpected.push(q); times[k] = k * 0.25; }
const qFiltered = MeshoptEncoder.encodeFilterQuat(qIn, KEYS, 8, 16);

const chunks = [], views = [];
let off = 0;
const addRaw = (bytes) => { const pad = (4 - (bytes.length % 4)) % 4; chunks.push(bytes, new Uint8Array(pad)); const o = off; off += bytes.length + pad; return o; };
// each compressed view: the compressed bytes live in buffer 0, the (virtual) uncompressed view in the fallback buffer 1
let fallbackOff = 0;
const addCompressed = (data, count, size, mode, filter) => {
  const enc = mode === 'ATTRIBUTES' ? MeshoptEncoder.encodeVertexBuffer(data, count, size) : MeshoptEncoder.encodeIndexBuffer(data, count, size);
  const byteOffset = addRaw(enc);
  const ext = { buffer: 0, byteOffset, byteLength: enc.length, byteStride: size, count, mode, ...(filter && filter !== 'NONE' ? { filter } : {}) };
  views.push({ buffer: 1, byteOffset: fallbackOff, byteLength: count * size, ...(mode === 'ATTRIBUTES' ? { byteStride: size } : {}), extensions: { EXT_meshopt_compression: ext } });
  fallbackOff += count * size + ((4 - ((count * size) % 4)) % 4);
  return views.length - 1;
};
const vPos = addCompressed(new Uint8Array(pq.buffer), verts, 8, 'ATTRIBUTES');
const vNrm = addCompressed(nFiltered, verts, 4, 'ATTRIBUTES', 'OCTAHEDRAL');
const vUv = addCompressed(new Uint8Array(uq.buffer), verts, 4, 'ATTRIBUTES');
const vIdx = addCompressed(new Uint8Array(new Uint16Array(idx).buffer), idx.length, 2, 'TRIANGLES');
const vTime = addCompressed(new Uint8Array(times.buffer), KEYS, 4, 'ATTRIBUTES');
const vRot = addCompressed(qFiltered, KEYS, 8, 'ATTRIBUTES', 'QUATERNION');

const json = {
  asset: {
    version: '2.0', generator: 'iDev Engine make-meshopt-fixture',
    extras: {
      expectedWorld: [0, 1, 2, 7, 8, 14, 23, 29].map((i) => [real[i * 3], real[i * 3 + 1], real[i * 3 + 2]]),
      expectedIndexVertices: [0, 1, 2, 7, 8, 14, 23, 29],
      expectedNormals: [0, 7, 23].map((i) => [nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]]),
      expectedUv: [[uv[0], uv[1]], [uv[2 * 7], uv[2 * 7 + 1]]],
      triangles: idx.length / 3, vertices: verts,
      rotationKeys: qExpected, times: Array.from(times),
    },
  },
  extensionsUsed: ['EXT_meshopt_compression', 'KHR_mesh_quantization'],
  extensionsRequired: ['EXT_meshopt_compression', 'KHR_mesh_quantization'],
  scene: 0, scenes: [{ nodes: [0] }],
  nodes: [{ name: 'column', mesh: 0, scale: [SCALE, SCALE, SCALE] }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
  materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.8, 0.6, 0.3, 1], metallicFactor: 0, roughnessFactor: 0.6 } }],
  animations: [{ name: 'spin', samplers: [{ input: 4, output: 5 }], channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }] }],
  buffers: [{ byteLength: off }, { byteLength: fallbackOff, extensions: { EXT_meshopt_compression: { fallback: true } } }],
  bufferViews: views,
  accessors: [
    { bufferView: vPos, componentType: 5122, count: verts, type: 'VEC3', min: [-32767, 0, -32767], max: [32767, 32767, 32767] },
    { bufferView: vNrm, componentType: 5120, normalized: true, count: verts, type: 'VEC3' },
    { bufferView: vUv, componentType: 5123, normalized: true, count: verts, type: 'VEC2' },
    { bufferView: vIdx, componentType: 5123, count: idx.length, type: 'SCALAR' },
    { bufferView: vTime, componentType: 5126, count: KEYS, type: 'SCALAR', min: [0], max: [times[KEYS - 1]] },
    { bufferView: vRot, componentType: 5122, normalized: true, count: KEYS, type: 'VEC4' },
  ],
};

let js = new TextEncoder().encode(JSON.stringify(json));
const jp = (4 - (js.byteLength % 4)) % 4;
if (jp) { const p = new Uint8Array(js.byteLength + jp).fill(0x20); p.set(js); js = p; }
const bin = new Uint8Array(off); let o = 0; for (const c of chunks) { bin.set(c, o); o += c.byteLength; }
const total = 12 + 8 + js.byteLength + 8 + bin.byteLength;
const out = new ArrayBuffer(total), dv = new DataView(out), u8 = new Uint8Array(out);
dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
dv.setUint32(12, js.byteLength, true); dv.setUint32(16, 0x4e4f534a, true); u8.set(js, 20);
const o2 = 20 + js.byteLength;
dv.setUint32(o2, bin.byteLength, true); dv.setUint32(o2 + 4, 0x004e4942, true); u8.set(bin, o2 + 8);
mkdirSync(join(root, 'tools', 'fixtures'), { recursive: true });
writeFileSync(join(root, 'tools', 'fixtures', 'meshopt.glb'), new Uint8Array(out));
console.log('wrote tools/fixtures/meshopt.glb', total, 'bytes (uncompressed data would be', fallbackOff, 'bytes)');

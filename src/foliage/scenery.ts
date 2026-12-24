import type { GeometryData } from '../render/geometry';
import { hash2, rng } from './noise';

/**
 * SCENERY generators for `FoliageField` (and anything else): rocks and boulders, bushes and flowers, all from a seed, no files. Each returns plain `GeometryData`
 * (positions, normals, UVs, vertex colours, indices) in cells (1 cell = 0.5 m), standing on y = 0 with their middle at x = z = 0. Node-safe. @experimental
 */

// ---- a little 3D value noise for the rock surface
const h3 = (x: number, y: number, z: number, s: number) => hash2(x * 73 + z * 19 | 0, y * 41 + z * 7 | 0, s);
function noise3(x: number, y: number, z: number, s: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const c = (a: number, b: number, d: number) => h3(xi + a, yi + b, zi + d, s);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(l(l(c(0, 0, 0), c(1, 0, 0), u), l(c(0, 1, 0), c(1, 1, 0), u), v), l(l(c(0, 0, 1), c(1, 0, 1), u), l(c(0, 1, 1), c(1, 1, 1), u), v), w);
}

export interface RockOptions {
  /** 0 = 20 triangles (far), 1 = 80, 2 = 320 (default 2). */
  detail?: 0 | 1 | 2;
  /** 'granite' (grey), 'sandstone' (warm, layered), 'dark' (basalt). */
  kind?: 'granite' | 'sandstone' | 'dark';
  /** Scale the finished stone along x, y, z (tall slabs for rock faces `[1, 2.2, 1]`, a long block for a wall `[2.4, 1, 1]`). */
  stretch?: [number, number, number];
}
export interface SceneryGeometry extends GeometryData { positions: Float32Array; normals: Float32Array; colors: Uint8Array; uvs: Float32Array; indices: Uint32Array; triangles: number; /** Horizontal radius at its widest. */ radius: number; height: number }

function icosphere(level: number): { v: number[][]; f: number[][] } {
  const t = (1 + Math.sqrt(5)) / 2;
  let v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((p) => { const l = Math.hypot(p[0], p[1], p[2]); return [p[0] / l, p[1] / l, p[2] / l]; });
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let n = 0; n < level; n++) {
    const cache = new Map<string, number>(), mid = (a: number, b: number) => {
      const k = a < b ? a + ',' + b : b + ',' + a, hit = cache.get(k);
      if (hit !== undefined) return hit;
      const p = [(v[a][0] + v[b][0]) / 2, (v[a][1] + v[b][1]) / 2, (v[a][2] + v[b][2]) / 2], l = Math.hypot(p[0], p[1], p[2]);
      v.push([p[0] / l, p[1] / l, p[2] / l]); cache.set(k, v.length - 1); return v.length - 1;
    };
    const nf: number[][] = [];
    for (const [a, b, c] of f) { const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a); nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    f = nf;
  }
  return { v, f };
}

/**
 * A rock or boulder: a lumpy, flat-shaded stone from a noise-displaced icosphere, flattened at the base so it sits on the ground, with per-face colour (a little lighter on
 * top, darker in the crevices and at the foot, sandstone with layers). About one cell wide at scale 1.
 */
export function generateRock(seed: number, o: RockOptions = {}): SceneryGeometry {
  const detail = o.detail ?? 2, kind = o.kind ?? (['granite', 'granite', 'sandstone', 'dark'] as const)[Math.floor(hash2(seed, 5, 9) * 4)];
  const r = rng(seed * 7 + 3), sx = 0.9 + r() * 0.5, sy = 0.5 + r() * 0.35, sz = 0.8 + r() * 0.45, rot = r() * Math.PI * 2, base = -0.28 - r() * 0.1;
  const { v, f } = icosphere(detail === 2 ? 2 : detail === 1 ? 1 : 0);
  const rotC = Math.cos(rot), rotS = Math.sin(rot), str = o.stretch ?? [1, 1, 1];
  const pts = v.map(([x, y, z]) => {
    const n1 = noise3(x * 1.7 + seed, y * 1.7, z * 1.7, seed), n2 = noise3(x * 4.1, y * 4.1 + seed, z * 4.1, seed + 9), ridge = 1 - Math.abs(noise3(x * 2.6, y * 2.6, z * 2.6 + seed, seed + 4) * 2 - 1);
    const rad = 1 + (n1 - 0.5) * 0.7 + (n2 - 0.5) * 0.22 + (ridge - 0.5) * 0.28;
    let px = x * rad * sx, py = y * rad * sy, pz = z * rad * sz;
    const qx = px * rotC - pz * rotS, qz = px * rotS + pz * rotC;
    px = qx; pz = qz;
    if (py < base) py = base + (py - base) * 0.08;                        // flat on the ground (a little squashed rather than cut)
    return [px * str[0], (py - base) * str[1], pz * str[2]];
  });
  const tone = kind === 'granite' ? [128, 126, 122] : kind === 'sandstone' ? [176, 150, 112] : [78, 76, 78];
  const moss = hash2(seed, 12, 3) < 0.4;
  const pos: number[] = [], nrm: number[] = [], col: number[] = [], uv: number[] = [], idx: number[] = [];
  let maxR = 0, maxY = 0;
  for (const [a, b, c] of f) {
    const A = pts[a], B = pts[b], C = pts[c];
    let nx = (B[1] - A[1]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[1] - A[1]), ny = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]), nz = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
    const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    const cy = (A[1] + B[1] + C[1]) / 3, up = Math.max(0, ny), jitter = 0.86 + hash2(a * 3 + b, c, seed) * 0.28;
    const layer = kind === 'sandstone' ? 0.88 + 0.12 * Math.sin(cy * 9 + seed) : 1;
    let k = (0.62 + 0.3 * up + 0.18 * Math.min(1, cy)) * jitter * layer;
    let cr = tone[0] * k, cg = tone[1] * k, cb = tone[2] * k;
    if (moss && up > 0.55) { const m = (up - 0.55) * 1.6; cr = cr * (1 - m * 0.5) + 60 * m * 0.5; cg = cg * (1 - m * 0.5) + 104 * m * 0.5; cb = cb * (1 - m * 0.5) + 44 * m * 0.5; }
    const base0 = pos.length / 3;
    for (const P of [A, B, C]) { pos.push(P[0], P[1], P[2]); nrm.push(nx, ny, nz); col.push(Math.min(255, cr), Math.min(255, cg), Math.min(255, cb), 255); uv.push(P[0] * 0.5 + 0.5, P[2] * 0.5 + 0.5); maxR = Math.max(maxR, Math.hypot(P[0], P[2])); maxY = Math.max(maxY, P[1]); }
    idx.push(base0, base0 + 1, base0 + 2);
  }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nrm), colors: Uint8Array.from(col), uvs: Float32Array.from(uv), indices: Uint32Array.from(idx), triangles: idx.length / 3, radius: maxR, height: maxY };
}

export interface BushOptions {
  /** 0 = full (about 400 triangles), 1 = lighter (about 120). */
  lod?: 0 | 1;
  /** Leaf colour palettes (sRGB), default greens. */
  colors?: [number, number, number][];
}
export interface BushGeometry { stems: SceneryGeometry; leaves: SceneryGeometry; height: number; radius: number }

/** Build typed arrays from a batch of loose geometry. */
function pack(pos: number[], nrm: number[], col: number[], uv: number[], idx: number[]): SceneryGeometry {
  let maxR = 0, maxY = 0;
  for (let i = 0; i < pos.length; i += 3) { maxR = Math.max(maxR, Math.hypot(pos[i], pos[i + 2])); maxY = Math.max(maxY, pos[i + 1]); }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nrm), colors: Uint8Array.from(col), uvs: Float32Array.from(uv), indices: Uint32Array.from(idx), triangles: idx.length / 3, radius: maxR, height: maxY };
}

/**
 * A bush: seven to ten thin curved stems from one root, each carrying leaf cards (the same sprig texture as the trees: `leafTexture('leaf', ...)`), so one `FoliageVariant` with
 * two parts, `stems` (a plain brown material) and `leaves` (alpha-cut, `keepNormals`). About 2.5 to 3.5 cells high, 5 wide.
 */
export function generateBush(seed: number, o: BushOptions = {}): BushGeometry {
  const lod = o.lod ?? 0, r = rng(seed * 13 + 5), palette = o.colors ?? [[64, 112, 42], [82, 128, 50], [58, 98, 40], [98, 132, 52]];
  const sp: number[] = [], sn: number[] = [], sc: number[] = [], su: number[] = [], si: number[] = [];
  const lp: number[] = [], ln: number[] = [], lc: number[] = [], lu: number[] = [], li: number[] = [];
  const stems = (lod === 0 ? 8 : 5) + Math.floor(r() * 3), H = 2.4 + r() * 1.2, tone = palette[Math.floor(r() * palette.length)];
  for (let s = 0; s < stems; s++) {
    const ang = (s / stems) * Math.PI * 2 + r() * 0.6, lean = 0.5 + r() * 0.55, len = H * (0.75 + r() * 0.4), segs = 3;
    const pts: number[][] = [[0, -0.1, 0]];
    for (let k = 1; k <= segs; k++) { const t = k / segs, out = lean * len * (t * t * 0.9 + t * 0.15); pts.push([Math.cos(ang) * out, len * (t * (1.0 - 0.3 * t)), Math.sin(ang) * out]); }
    // the stem: a four-sided tube tapering to a point
    for (let k = 0; k < segs; k++) {
      const a = pts[k], b = pts[k + 1], ra = 0.1 * (1 - k / segs), rb = 0.1 * (1 - (k + 1) / segs);
      const base = sp.length / 3;
      for (const [P, rr] of [[a, ra], [b, rb]] as [number[], number][]) for (let q = 0; q < 4; q++) { const qa = (q / 4) * Math.PI * 2, cx = Math.cos(qa), cz = Math.sin(qa); sp.push(P[0] + cx * rr, P[1], P[2] + cz * rr); sn.push(cx, 0.2, cz); sc.push(70, 52, 36, 255); su.push(q / 4, 0); }
      for (let q = 0; q < 4; q++) { const q2 = (q + 1) % 4; si.push(base + q, base + q2, base + 4 + q, base + q2, base + 4 + q2, base + 4 + q); }
    }
    // leaf cards along the upper stem, facing outwards and up
    const nCards = lod === 0 ? 8 + Math.floor(r() * 5) : 4;
    for (let c = 0; c < nCards; c++) {
      const t = 0.3 + 0.7 * ((c + r()) / nCards), seg = Math.min(segs - 1, Math.floor(t * segs)), u = t * segs - seg, A = pts[seg], B = pts[seg + 1];
      const px = A[0] + (B[0] - A[0]) * u, py = A[1] + (B[1] - A[1]) * u, pz = A[2] + (B[2] - A[2]) * u;
      const dirA = ang + (r() - 0.5) * 1.8, ox = Math.cos(dirA), oz = Math.sin(dirA), size = 0.8 + r() * 0.6;
      const hx = Math.cos(dirA + Math.PI / 2), hz = Math.sin(dirA + Math.PI / 2);
      const tiltUp = 0.45 + r() * 0.4, w = size, h = size * 1.1;
      const bx = ox * (1 - tiltUp), by = tiltUp, bz = oz * (1 - tiltUp);
      const k = 0.78 + r() * 0.4, cr = tone[0] * k, cg = tone[1] * k, cb = tone[2] * k;
      let nxx = ox * 0.7, nyy = 0.8, nzz = oz * 0.7; const nl = Math.hypot(nxx, nyy, nzz); nxx /= nl; nyy /= nl; nzz /= nl;
      const base = lp.length / 3;
      for (const [cxn, cyn, uu, vv] of [[-0.5, 0, 0, 1], [0.5, 0, 1, 1], [0.5, 1, 1, 0], [-0.5, 1, 0, 0]] as [number, number, number, number][]) {
        lp.push(px + hx * w * cxn + bx * h * cyn, py + by * h * cyn, pz + hz * w * cxn + bz * h * cyn); ln.push(nxx, nyy, nzz); lc.push(Math.min(255, cr), Math.min(255, cg), Math.min(255, cb), 255); lu.push(uu, vv);
      }
      li.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const stemsG = pack(sp, sn, sc, su, si), leavesG = pack(lp, ln, lc, lu, li);
  return { stems: stemsG, leaves: leavesG, height: H, radius: Math.max(stemsG.radius, leavesG.radius) };
}

/**
 * A patch of wild flowers: five to seven stems about 1.2 cells high, each topped with a flower (six petals round a yellow eye), as one coloured geometry. `hex` is the petal
 * colour; use it with the grass material (wind) as a `FoliageField` variant.
 */
export function flowerPatch(seed: number, hex = 0xf2f2f0): SceneryGeometry {
  const r = rng(seed * 31 + 7), pos: number[] = [], nrm: number[] = [], col: number[] = [], uv: number[] = [], idx: number[] = [];
  const pr = (hex >> 16) & 255, pg = (hex >> 8) & 255, pb = hex & 255, n = 5 + Math.floor(r() * 3);
  const quad = (a: number[], b: number[], c: number[], d: number[], nn: number[], rgb: number[]) => {
    const base = pos.length / 3;
    for (const p of [a, b, c, d]) { pos.push(p[0], p[1], p[2]); nrm.push(nn[0], nn[1], nn[2]); col.push(rgb[0], rgb[1], rgb[2], 255); uv.push(0.5, 0.5); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (let s = 0; s < n; s++) {
    const a = r() * Math.PI * 2, rad = 0.15 + r() * 0.5, x = Math.cos(a) * rad, z = Math.sin(a) * rad, H = 0.9 + r() * 0.6, lx = x + (r() - 0.5) * 0.3, lz = z + (r() - 0.5) * 0.3;
    quad([x - 0.025, 0, z], [x + 0.025, 0, z], [lx + 0.02, H, lz], [lx - 0.02, H, lz], [0, 0, 1], [60, 110, 40]);
    quad([x, 0, z - 0.025], [x, 0, z + 0.025], [lx, H, lz + 0.02], [lx, H, lz - 0.02], [1, 0, 0], [60, 110, 40]);
    const rs = 0.2 + r() * 0.1;
    for (let p = 0; p < 6; p++) {
      const pa = (p / 6) * Math.PI * 2, c = Math.cos(pa), sn = Math.sin(pa), pw = 0.07;
      quad([lx, H, lz], [lx + c * rs - sn * pw, H + 0.05, lz + sn * rs + c * pw], [lx + c * rs * 1.25, H + 0.08, lz + sn * rs * 1.25], [lx + c * rs + sn * pw, H + 0.05, lz + sn * rs - c * pw], [0, 1, 0], [pr, pg, pb]);
    }
    quad([lx - 0.06, H + 0.07, lz - 0.06], [lx + 0.06, H + 0.07, lz - 0.06], [lx + 0.06, H + 0.07, lz + 0.06], [lx - 0.06, H + 0.07, lz + 0.06], [0, 1, 0], [236, 190, 40]);
  }
  return pack(pos, nrm, col, uv, idx);
}

const packFrom = (b: { pos: number[]; nrm: number[]; col: number[]; uv: number[]; idx: number[] }) => pack(b.pos, b.nrm, b.col, b.uv, b.idx);
function batch() {
  const b = { pos: [] as number[], nrm: [] as number[], col: [] as number[], uv: [] as number[], idx: [] as number[] };
  const quad = (a: number[], p: number[], c: number[], d: number[], n: number[], rgb: number[], uvs?: number[][]) => {
    const base = b.pos.length / 3;
    [a, p, c, d].forEach((v, i) => { b.pos.push(v[0], v[1], v[2]); b.nrm.push(n[0], n[1], n[2]); b.col.push(rgb[0], rgb[1], rgb[2], 255); b.uv.push(uvs ? uvs[i][0] : 0.5, uvs ? uvs[i][1] : 0.5); });
    b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  return { b, quad };
}

/** A clump of reeds and cattails: eight to twelve tall thin blades bending outwards, a few with a brown seed head. About 3 cells high. Use with the grass wind material. */
export function reedClump(seed: number): SceneryGeometry {
  const r = rng(seed * 17 + 3), { b, quad } = batch(), n = 8 + Math.floor(r() * 5);
  for (let i = 0; i < n; i++) {
    const a = r() * Math.PI * 2, rad = r() * 0.5, x = Math.cos(a) * rad, z = Math.sin(a) * rad, H = 2.2 + r() * 1.4, lean = (0.1 + r() * 0.5), la = r() * Math.PI * 2, w = 0.06 + r() * 0.03;
    const tipx = x + Math.cos(la) * lean, tipz = z + Math.sin(la) * lean, ax = Math.cos(la + Math.PI / 2) * w, az = Math.sin(la + Math.PI / 2) * w, g = 0.8 + r() * 0.35;
    const col = [96 * g, 128 * g, 62 * g];
    const midx = x + Math.cos(la) * lean * 0.25, midz = z + Math.sin(la) * lean * 0.25;
    quad([x - ax, 0, z - az], [x + ax, 0, z + az], [midx + ax, H * 0.55, midz + az], [midx - ax, H * 0.55, midz - az], [Math.cos(la), 0.2, Math.sin(la)], col);
    quad([midx - ax, H * 0.55, midz - az], [midx + ax, H * 0.55, midz + az], [tipx + ax * 0.15, H, tipz + az * 0.15], [tipx - ax * 0.15, H, tipz - az * 0.15], [Math.cos(la), 0.3, Math.sin(la)], col);
    if (r() < 0.4) {                                                          // a cattail: a brown cylinder near the tip
      const y0 = H * 0.7, y1 = H * 0.88, px = x + Math.cos(la) * lean * 0.7, pz = z + Math.sin(la) * lean * 0.7, rr = 0.1;
      for (let s = 0; s < 4; s++) { const s2 = (s + 1) % 4, a0 = (s / 4) * Math.PI * 2, a1 = (s2 / 4) * Math.PI * 2; quad([px + Math.cos(a0) * rr, y0, pz + Math.sin(a0) * rr], [px + Math.cos(a1) * rr, y0, pz + Math.sin(a1) * rr], [px + Math.cos(a1) * rr, y1, pz + Math.sin(a1) * rr], [px + Math.cos(a0) * rr, y1, pz + Math.sin(a0) * rr], [Math.cos(a0), 0, Math.sin(a0)], [92, 58, 36]); }
    }
  }
  return packFrom(b);
}

/** A lily pad: a flat disc with a notch, floating, with a pink flower on some. Put it on the water surface (a field whose ground is the lake level). */
export function lilyPad(seed: number): SceneryGeometry {
  const r = rng(seed * 23 + 11), { b, quad } = batch(), seg = 14, rad = 0.7 + r() * 0.4, notch = r() * Math.PI * 2, g = 0.85 + r() * 0.3;
  const base = b.pos.length / 3;
  b.pos.push(0, 0.02, 0); b.nrm.push(0, 1, 0); b.col.push(70 * g, 118 * g, 50 * g, 255); b.uv.push(0.5, 0.5);
  for (let s = 0; s <= seg; s++) { const a = notch + 0.35 + (s / seg) * (Math.PI * 2 - 0.7); b.pos.push(Math.cos(a) * rad, 0.02, Math.sin(a) * rad); b.nrm.push(0, 1, 0); b.col.push(56 * g, 100 * g, 42 * g, 255); b.uv.push(0.5, 0.5); }
  for (let s = 0; s < seg; s++) b.idx.push(base, base + 2 + s, base + 1 + s);
  if (r() < 0.3) for (let p = 0; p < 7; p++) { const a = (p / 7) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a); quad([0, 0.05, 0], [c * 0.3 - s * 0.1, 0.18, s * 0.3 + c * 0.1], [c * 0.38, 0.22, s * 0.38], [c * 0.3 + s * 0.1, 0.18, s * 0.3 - c * 0.1], [0, 1, 0], [236, 150, 190]); }
  return packFrom(b);
}

/** A cluster of three to five mushrooms (stem and cap, red, brown or pale), about 0.6 cells high. */
export function mushroomCluster(seed: number): SceneryGeometry {
  const r = rng(seed * 29 + 1), { b, quad } = batch(), n = 3 + Math.floor(r() * 3), cap = [[184, 52, 40], [150, 104, 70], [220, 214, 196]][Math.floor(r() * 3)];
  for (let i = 0; i < n; i++) {
    const a = r() * Math.PI * 2, d = r() * 0.5, cx = Math.cos(a) * d, cz = Math.sin(a) * d, H = 0.25 + r() * 0.35, cr = 0.14 + r() * 0.12, sr = 0.05;
    for (let s = 0; s < 5; s++) { const a0 = (s / 5) * Math.PI * 2, a1 = ((s + 1) / 5) * Math.PI * 2; quad([cx + Math.cos(a0) * sr, 0, cz + Math.sin(a0) * sr], [cx + Math.cos(a1) * sr, 0, cz + Math.sin(a1) * sr], [cx + Math.cos(a1) * sr, H, cz + Math.sin(a1) * sr], [cx + Math.cos(a0) * sr, H, cz + Math.sin(a0) * sr], [Math.cos(a0), 0, Math.sin(a0)], [226, 220, 204]); }
    const base = b.pos.length / 3, rings = 3, seg = 7;
    b.pos.push(cx, H + cr * 0.55, cz); b.nrm.push(0, 1, 0); b.col.push(cap[0], cap[1], cap[2], 255); b.uv.push(0.5, 0.5);
    for (let k = 1; k <= rings; k++) { const f = k / rings, y = H + cr * 0.55 * Math.cos(f * Math.PI / 2 * 0.95), rr = cr * Math.sin(f * Math.PI / 2 * 0.95 + 0.05); for (let s = 0; s < seg; s++) { const a0 = (s / seg) * Math.PI * 2; b.pos.push(cx + Math.cos(a0) * rr, y, cz + Math.sin(a0) * rr); b.nrm.push(Math.cos(a0) * f, 1 - f * 0.5, Math.sin(a0) * f); b.col.push(cap[0] * (1 - 0.1 * f), cap[1] * (1 - 0.1 * f), cap[2] * (1 - 0.1 * f), 255); b.uv.push(0.5, 0.5); } }
    for (let s = 0; s < seg; s++) b.idx.push(base, base + 1 + s, base + 1 + ((s + 1) % seg));
    for (let k = 1; k < rings; k++) for (let s = 0; s < seg; s++) { const a0 = base + 1 + (k - 1) * seg + s, a1 = base + 1 + (k - 1) * seg + ((s + 1) % seg), c0 = base + 1 + k * seg + s, c1 = base + 1 + k * seg + ((s + 1) % seg); b.idx.push(a0, c0, a1, a1, c0, c1); }
  }
  return packFrom(b);
}

/** A fallen log lying along x: a tapering ten-sided trunk 7 to 10 cells long, a ragged broken end and two stubs of branches, UVs for the bark textures (u round, v along). */
export function fallenLog(seed: number): SceneryGeometry {
  const r = rng(seed * 41 + 9), { b } = batch(), len = 7 + r() * 3, r0 = 0.65 + r() * 0.25, r1 = r0 * (0.55 + r() * 0.2), sides = 10, rings = 5, tone = 0.8 + r() * 0.3;
  const ringPts = (k: number) => { const f = k / rings, rr = r0 + (r1 - r0) * f, x = -len / 2 + len * f; return Array.from({ length: sides }, (_, s) => { const a = (s / sides) * Math.PI * 2, jag = k === rings ? 0.75 + r() * 0.5 : 1; return [x + (k === rings ? (r() - 0.5) * 0.5 : 0), r0 * 0.85 + Math.sin(a) * rr * jag, Math.cos(a) * rr * jag, a, f]; }); };
  const rs = Array.from({ length: rings + 1 }, (_, k) => ringPts(k));
  const addTube = (rs2: number[][][]) => {
    const base = b.pos.length / 3;
    const ns = rs2[0].length;
    rs2.forEach((ring) => ring.concat([ring[0]]).forEach((p, s) => { const nx = 0, ny = Math.sin(p[3]), nz = Math.cos(p[3]); b.pos.push(p[0], p[1], p[2]); b.nrm.push(nx, ny, nz); b.col.push(150 * tone, 130 * tone, 112 * tone, 255); b.uv.push(s / ns * 3, p[4] * len * 0.35); }));
    const w = ns + 1;
    for (let k = 0; k + 1 < rs2.length; k++) for (let s = 0; s < ns; s++) { const a = base + k * w + s; b.idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1); }
  };
  addTube(rs);
  // the broken end: a pale cap
  const capBase = b.pos.length / 3, last = rs[rings];
  b.pos.push(last.reduce((s, p) => s + p[0], 0) / sides, last.reduce((s, p) => s + p[1], 0) / sides, 0); b.nrm.push(1, 0, 0); b.col.push(200, 176, 130, 255); b.uv.push(0.5, 0.5);
  last.forEach((p) => { b.pos.push(p[0], p[1], p[2]); b.nrm.push(1, 0, 0); b.col.push(190, 164, 118, 255); b.uv.push(0.5, 0.5); });
  for (let s = 0; s < sides; s++) b.idx.push(capBase, capBase + 1 + s, capBase + 1 + ((s + 1) % sides));
  for (let k = 0; k < 2; k++) {                                              // branch stubs
    const x = -len / 2 + len * (0.25 + 0.4 * r()), ang = r() < 0.5 ? 0.9 : 2.3, br = 0.18, bl = 1.2 + r() * 1.0;
    const stub = [0, 1].map((e) => Array.from({ length: 6 }, (_, s) => { const a = (s / 6) * Math.PI * 2; const lx = Math.cos(a) * br * (1 - e * 0.3), ly = Math.sin(a) * br * (1 - e * 0.3), along = e * bl; return [x + lx, r0 * 0.85 + Math.sin(ang) * (r0 * 0.7 + along) + ly, Math.cos(ang) * (r0 * 0.7 + along) + (ang > 1.5 ? 0.1 : 0), a, e]; }));
    addTube(stub);
  }
  return packFrom(b);
}

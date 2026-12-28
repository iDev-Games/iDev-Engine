/**
 * Signed-distance-field modelling: describe a shape as math, mesh it with surface nets. Built for code (and AI) to author organic forms:
 * capsules and ellipsoids blend into each other with a smooth union, cloth is a shell around a body, details are carved with subtraction.
 *
 * ```ts
 * const arm = smoothUnion(capsule([0, 0, 0], [0, -1, 0], 0.16), capsule([0, -1, 0], [0, -1.8, 0.1], 0.12), 0.1);
 * const body = smoothUnion(ellipsoid([0, 0.5, 0], [0.4, 0.6, 0.25]), arm, 0.15);
 * const mesh = meshSdf(body, { min: [-1, -2, -1], max: [1, 1.5, 1], cell: 0.04 });   // positions, normals, indices
 * ```
 * All distances are in model units (the humanoid models here use 1 unit = 1 m). Works in Node and the browser. @experimental
 */
export type V3 = [number, number, number];
/** A signed distance function: negative inside, positive outside, zero on the surface. It only needs to be approximately a distance. */
export type Sdf = (x: number, y: number, z: number) => number;

const len3 = (x: number, y: number, z: number) => Math.hypot(x, y, z);

// ------------------------------------------------------------------ primitives
export const sphere = (c: V3, r: number): Sdf => (x, y, z) => len3(x - c[0], y - c[1], z - c[2]) - r;

/** A capsule between two points with a radius (or two radii: `r1` at `a`, `r2` at `b`, a rounded cone). */
export function capsule(a: V3, b: V3, r1: number, r2 = r1): Sdf {
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2], baba = bax * bax + bay * bay + baz * baz || 1e-9;
  return (x, y, z) => {
    const pax = x - a[0], pay = y - a[1], paz = z - a[2];
    const h = Math.min(1, Math.max(0, (pax * bax + pay * bay + paz * baz) / baba));
    return len3(pax - bax * h, pay - bay * h, paz - baz * h) - (r1 + (r2 - r1) * h);
  };
}

/** An axis-aligned ellipsoid (a good, soft torso or head); the distance is approximate (scaled), which is fine for meshing and blending. */
export function ellipsoid(c: V3, radii: V3): Sdf {
  const m = Math.min(radii[0], radii[1], radii[2]);
  return (x, y, z) => (len3((x - c[0]) / radii[0], (y - c[1]) / radii[1], (z - c[2]) / radii[2]) - 1) * m;
}

/** A box with rounded edges: `half` extents (including the rounding), `round` radius of the edges. */
export function roundBox(c: V3, half: V3, round: number): Sdf {
  return (x, y, z) => {
    const qx = Math.abs(x - c[0]) - half[0] + round, qy = Math.abs(y - c[1]) - half[1] + round, qz = Math.abs(z - c[2]) - half[2] + round;
    return len3(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - round;
  };
}

/** A torus around the y axis (`major` ring radius, `minor` tube radius). */
export function torus(c: V3, major: number, minor: number): Sdf {
  return (x, y, z) => { const qx = Math.hypot(x - c[0], z - c[2]) - major; return Math.hypot(qx, y - c[1]) - minor; };
}

/** A half-space: everything below the plane through `p` with normal `n` (unit) is inside. */
export function plane(p: V3, n: V3): Sdf { return (x, y, z) => (x - p[0]) * n[0] + (y - p[1]) * n[1] + (z - p[2]) * n[2]; }

// ------------------------------------------------------------------ combining
/** Smooth minimum (polynomial): blends two distances over a width `k`. */
function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
/** Join shapes; with `k > 0` the join is blended over that width (muscles flowing into bones, a neck into a head). */
/** A blend width: one number, or a function of the point (a broad blend in one place and a tight one in another, e.g. round shoulders over clean armpits). */
export type BlendWidth = number | ((x: number, y: number, z: number) => number);
export function smoothUnion(a: Sdf, b: Sdf, k: BlendWidth = 0.1): Sdf {
  if (typeof k === 'function') return (x, y, z) => { const kk = k(x, y, z); return kk > 0 ? smin(a(x, y, z), b(x, y, z), kk) : Math.min(a(x, y, z), b(x, y, z)); };
  return k > 0 ? (x, y, z) => smin(a(x, y, z), b(x, y, z), k) : (x, y, z) => Math.min(a(x, y, z), b(x, y, z));
}
/** Union of many shapes with one blend width (a number or a function of the point). */
export function unionAll(shapes: Sdf[], k: BlendWidth = 0.1): Sdf { return shapes.reduce((acc, s) => smoothUnion(acc, s, k)); }
/** Cut `b` out of `a`; `k` rounds the rim of the cut. */
export function subtract(a: Sdf, b: Sdf, k = 0): Sdf {
  return k > 0 ? (x, y, z) => { const da = a(x, y, z), db = -b(x, y, z); const h = Math.max(k - Math.abs(da - db), 0) / k; return Math.max(da, db) + h * h * k * 0.25; } : (x, y, z) => Math.max(a(x, y, z), -b(x, y, z));
}
/** Only the part of `a` inside `b`. */
export function intersect(a: Sdf, b: Sdf, k = 0): Sdf {
  return k > 0 ? (x, y, z) => { const da = a(x, y, z), db = b(x, y, z); const h = Math.max(k - Math.abs(da - db), 0) / k; return Math.max(da, db) + h * h * k * 0.25; } : (x, y, z) => Math.max(a(x, y, z), b(x, y, z));
}
/** Grow (positive) or shrink (negative) a shape by `d`: padding, thickness. */
export const inflate = (a: Sdf, d: number): Sdf => (x, y, z) => a(x, y, z) - d;
/** A hollow skin of thickness `t` centred on the surface (an onion layer): cloth, armour plates, shells. */
export const shell = (a: Sdf, t: number): Sdf => (x, y, z) => Math.abs(a(x, y, z)) - t / 2;
/** Mirror across the x = 0 plane (model one half, get both). */
export const mirrorX = (a: Sdf): Sdf => (x, y, z) => a(Math.abs(x), y, z);
/** Move a shape. */
export const translate = (a: Sdf, d: V3): Sdf => (x, y, z) => a(x - d[0], y - d[1], z - d[2]);
/** Add a displacement (noise, folds, bumps) to the surface: `f(x, y, z)` in model units, positive pushes the surface outwards. */
export const displace = (a: Sdf, f: (x: number, y: number, z: number) => number): Sdf => (x, y, z) => a(x, y, z) - f(x, y, z);
/** Bend a shape around the z axis: x offsets by `k * y^2`-style curvature (a curved sword, a drooping branch). */
export const bendX = (a: Sdf, k: number): Sdf => (x, y, z) => a(x - k * y * y, y, z);
/** Curve a shape around a vertical axis: z shifts by `k * x^2` (a shield, a curved wall; positive k bends the edges back). */
export const bendZ = (a: Sdf, k: number): Sdf => (x, y, z) => a(x, y, z - k * x * x);
/** Scale a shape about the origin. */
export const scaleSdf = (a: Sdf, s: number): Sdf => (x, y, z) => a(x / s, y / s, z / s) * s;

/** A curve as samples `[t, value]` sorted by t (a profile traced from a picture: half-width by height, the front of a face by height...). */
export type Curve = [number, number][];
/** The value of a curve at `t`: smooth (Catmull-Rom) between the samples, held flat beyond the ends. */
export function curveAt(c: Curve, t: number): number {
  const n = c.length;
  if (n === 0) return 0;
  if (t <= c[0][0]) return c[0][1];
  if (t >= c[n - 1][0]) return c[n - 1][1];
  let i = 1; while (c[i][0] < t) i++;
  const p1 = c[i - 1], p2 = c[i], p0 = c[i - 2] ?? p1, p3 = c[i + 1] ?? p2, u = (t - p1[0]) / (p2[0] - p1[0] || 1);
  const m1 = (p2[1] - p0[1]) / ((p2[0] - p0[0]) || 1) * (p2[0] - p1[0]), m2 = (p3[1] - p1[1]) / ((p3[0] - p1[0]) || 1) * (p2[0] - p1[0]);
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p1[1] + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * p2[1] + (u3 - u2) * m2;
}
const curveOrNum = (v: number | Curve, t: number): number => (typeof v === 'number' ? v : curveAt(v, t));

/**
 * A solid from TRACED SILHOUETTES along y: the front view gives the half-width at each height (`halfWidth`), the side view the front and back (`front`, `back`: z of the outline at each
 * height). Each horizontal slice is a superellipse between them, `power` (number or curve by height; 2 = an oval, 3 = a soft box) in the front half and `backPower` in the back half
 * (a face is flatter in front than the skull is behind). The solid spans the y range of `halfWidth`; let the curves go to (nearly) zero at its ends to round them off. `x` moves the centre.
 * The distance is approximate (good near the surface, which is what meshing and smooth unions need). Use it for the MASS of a head, a torso, a vase, a hull; add the features as relief.
 */
export function silhouetteSolid(o: { halfWidth: Curve; front: Curve; back: Curve; power?: number | Curve; backPower?: number | Curve; x?: number }): Sdf {
  const y0 = o.halfWidth[0][0], y1 = o.halfWidth[o.halfWidth.length - 1][0], cx = o.x ?? 0;
  return (x, y, z) => {
    const yc = Math.min(y1, Math.max(y0, y));
    const w = Math.max(0.004, curveAt(o.halfWidth, yc)), f = curveAt(o.front, yc), b = curveAt(o.back, yc);
    const c = (f + b) / 2, r = Math.max(0.004, (f - b) / 2), front = z >= c;
    const p = curveOrNum(front ? o.power ?? 2.4 : o.backPower ?? o.power ?? 2.4, yc);
    const u = Math.abs(x - cx) / w, v = Math.abs(z - c) / r, q = Math.pow(Math.pow(u, p) + Math.pow(v, p), 1 / p);
    const d = (q - 1) * Math.min(w, r);
    const dy = Math.abs(y - yc);
    return dy > 0 ? Math.max(d, 0) + dy : d;
  };
}

/**
 * Relief along a CURVE in space (a stroke of a sculpting brush): pushes the surface out (`amount` > 0, a ridge, a lip edge, a vein) or in (`amount` < 0, a crease, a fold, a groove)
 * within `width` of the polyline `path`. `sharp` gives a V-shaped crease instead of a round one; `taper` (default 1) fades the stroke towards its ends (0 = full strength to the ends).
 * `flat: 'xy'` measures the distance in the front plane only (ignores z: draw on a face seen from the front without knowing how deep the surface is; gate the depth yourself), 'xz' / 'yz' likewise.
 * Use with `displace(field, curveRelief(...))`, several strokes summed. Most facial features are lines (the lid crease, the lip line, the smile fold, the jaw edge), not round bumps.
 */
export function curveRelief(path0: V3[], o: { amount: number; width: number; sharp?: boolean; taper?: number; flat?: 'xy' | 'xz' | 'yz' }): (x: number, y: number, z: number) => number {
  const drop = o.flat === 'xy' ? 2 : o.flat === 'xz' ? 1 : o.flat === 'yz' ? 0 : -1;
  const path: V3[] = path0.map((p) => p.map((v, k) => (k === drop ? 0 : v)) as V3);
  const taper = o.taper ?? 1, w = o.width, segs: { a: V3; d: V3; len2: number; t0: number; t1: number }[] = [];
  let total = 0; const lens: number[] = [];
  for (let i = 0; i + 1 < path.length; i++) { const l = Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1], path[i + 1][2] - path[i][2]); lens.push(l); total += l; }
  let acc = 0;
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i], d: V3 = [path[i + 1][0] - a[0], path[i + 1][1] - a[1], path[i + 1][2] - a[2]];
    segs.push({ a, d, len2: d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1e-12, t0: acc / (total || 1), t1: (acc + lens[i]) / (total || 1) }); acc += lens[i];
  }
  const lo = [0, 1, 2].map((k) => Math.min(...path.map((p) => p[k])) - 3 * w), hi = [0, 1, 2].map((k) => Math.max(...path.map((p) => p[k])) + 3 * w);
  return (x0, y0, z0) => {
    const x = drop === 0 ? 0 : x0, y = drop === 1 ? 0 : y0, z = drop === 2 ? 0 : z0;
    if (x < lo[0] || x > hi[0] || y < lo[1] || y > hi[1] || z < lo[2] || z > hi[2]) return 0;
    let best = Infinity, bt = 0;
    for (const s of segs) {
      const px = x - s.a[0], py = y - s.a[1], pz = z - s.a[2];
      const h = Math.max(0, Math.min(1, (px * s.d[0] + py * s.d[1] + pz * s.d[2]) / s.len2));
      const ex = px - s.d[0] * h, ey = py - s.d[1] * h, ez = pz - s.d[2] * h, dd = ex * ex + ey * ey + ez * ez;
      if (dd < best) { best = dd; bt = s.t0 + (s.t1 - s.t0) * h; }
    }
    const dist = Math.sqrt(best), fall = o.sharp ? Math.max(0, 1 - dist / w) ** 2 : Math.exp(-((dist / w) ** 2));
    const ends = taper > 0 ? Math.pow(Math.sin(Math.PI * bt), taper) : 1;
    return o.amount * fall * ends;
  };
}

/** Smooth value noise in 3D, -0.5 .. 0.5 (cheap, for displacement: skin pores, cloth grain, rock). */
export function noise3(x: number, y: number, z: number, seed = 1): number {
  const h = (ix: number, iy: number, iz: number) => { let n = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 144665) | 0; n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296 - 0.5; };
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z), fx = x - ix, fy = y - iy, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(l(l(h(ix, iy, iz), h(ix + 1, iy, iz), u), l(h(ix, iy + 1, iz), h(ix + 1, iy + 1, iz), u), v), l(l(h(ix, iy, iz + 1), h(ix + 1, iy, iz + 1), u), l(h(ix, iy + 1, iz + 1), h(ix + 1, iy + 1, iz + 1), u), v), w);
}

// ------------------------------------------------------------------ meshing (surface nets)
export interface SdfMesh { positions: Float32Array; normals: Float32Array; indices: Uint32Array }
export interface MeshOptions {
  /** Corners of the box to sample. */
  min: V3;
  max: V3;
  /** Cell size in model units (smaller = finer and heavier; 0.03 to 0.05 suits a human at 1 unit = 1 m). */
  cell: number;
}

/**
 * Turn an SDF into a smooth triangle mesh with surface nets: one vertex per cell that the surface crosses, placed at the average of its edge
 * crossings, quads between neighbouring crossing cells. Smoother and with fewer sliver triangles than marching cubes. Normals come from the
 * SDF gradient, so the shading is smooth.
 */
export function meshSdf(f: Sdf, o: MeshOptions): SdfMesh {
  const cell = o.cell;
  const nx = Math.max(2, Math.ceil((o.max[0] - o.min[0]) / cell)), ny = Math.max(2, Math.ceil((o.max[1] - o.min[1]) / cell)), nz = Math.max(2, Math.ceil((o.max[2] - o.min[2]) / cell));
  const sx = nx + 1, sy = ny + 1, sz = nz + 1;
  const val = new Float32Array(sx * sy * sz);
  const gi = (x: number, y: number, z: number) => (z * sy + y) * sx + x;
  for (let z = 0; z < sz; z++) for (let y = 0; y < sy; y++) for (let x = 0; x < sx; x++) val[gi(x, y, z)] = f(o.min[0] + x * cell, o.min[1] + y * cell, o.min[2] + z * cell);
  const vid = new Int32Array(nx * ny * nz).fill(-1);
  const cid = (x: number, y: number, z: number) => (z * ny + y) * nx + x;
  const pos: number[] = [];
  const corner: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges: [number, number][] = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const d: number[] = [];
    let mask = 0;
    for (let c = 0; c < 8; c++) { const v = val[gi(x + corner[c][0], y + corner[c][1], z + corner[c][2])]; d.push(v); if (v < 0) mask |= 1 << c; }
    if (mask === 0 || mask === 255) continue;
    let ax = 0, ay = 0, az = 0, n = 0;
    for (const [a, b] of edges) {
      const da = d[a], db = d[b];
      if ((da < 0) === (db < 0)) continue;
      const t = da / (da - db), ca = corner[a], cb = corner[b];
      ax += ca[0] + (cb[0] - ca[0]) * t; ay += ca[1] + (cb[1] - ca[1]) * t; az += ca[2] + (cb[2] - ca[2]) * t; n++;
    }
    vid[cid(x, y, z)] = pos.length / 3;
    pos.push(o.min[0] + (x + ax / n) * cell, o.min[1] + (y + ay / n) * cell, o.min[2] + (z + az / n) * cell);
  }
  const idx: number[] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (!flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d); };
  // one quad per grid edge that crosses the surface, joining the four cells around that edge
  for (let z = 1; z < nz; z++) for (let y = 1; y < ny; y++) for (let x = 0; x < nx; x++) {          // edges along x
    const a = val[gi(x, y, z)], b = val[gi(x + 1, y, z)];
    if ((a < 0) !== (b < 0)) quad(vid[cid(x, y - 1, z - 1)], vid[cid(x, y, z - 1)], vid[cid(x, y, z)], vid[cid(x, y - 1, z)], a < 0);
  }
  for (let z = 1; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 1; x < nx; x++) {          // edges along y
    const a = val[gi(x, y, z)], b = val[gi(x, y + 1, z)];
    if ((a < 0) !== (b < 0)) quad(vid[cid(x - 1, y, z - 1)], vid[cid(x - 1, y, z)], vid[cid(x, y, z)], vid[cid(x, y, z - 1)], a < 0);
  }
  for (let z = 0; z < nz; z++) for (let y = 1; y < ny; y++) for (let x = 1; x < nx; x++) {          // edges along z
    const a = val[gi(x, y, z)], b = val[gi(x, y, z + 1)];
    if ((a < 0) !== (b < 0)) quad(vid[cid(x - 1, y - 1, z)], vid[cid(x, y - 1, z)], vid[cid(x, y, z)], vid[cid(x - 1, y, z)], a < 0);
  }
  const positions = Float32Array.from(pos), normals = new Float32Array(positions.length), e = cell * 0.5;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    let gx = f(x + e, y, z) - f(x - e, y, z), gy = f(x, y + e, z) - f(x, y - e, z), gz = f(x, y, z + e) - f(x, y, z - e);
    const l = Math.hypot(gx, gy, gz) || 1; gx /= l; gy /= l; gz /= l;
    normals[i] = gx; normals[i + 1] = gy; normals[i + 2] = gz;
  }
  return { positions, normals, indices: Uint32Array.from(idx) };
}

// ------------------------------------------------------------------ skinning
export interface Bone { name: string; a: V3; b: V3 }

/**
 * Automatic skin weights: every vertex is weighted to the nearest bone segments by distance (inverse-distance cubed, the nearest four kept
 * and normalised), which gives smooth bending near joints. Returns `joints` (4 bone indices per vertex) and `weights` (4 floats per vertex).
 */
export function autoSkin(positions: Float32Array, bones: Bone[], opts: { falloff?: number } = {}): { joints: Uint16Array; weights: Float32Array } {
  const n = positions.length / 3, joints = new Uint16Array(n * 4), weights = new Float32Array(n * 4);
  const p = opts.falloff ?? 3;
  const dist = new Float32Array(bones.length);
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    for (let j = 0; j < bones.length; j++) {
      const { a, b } = bones[j];
      const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2], bb = bx * bx + by * by + bz * bz || 1e-9;
      const t = Math.min(1, Math.max(0, ((x - a[0]) * bx + (y - a[1]) * by + (z - a[2]) * bz) / bb));
      dist[j] = len3(x - a[0] - bx * t, y - a[1] - by * t, z - a[2] - bz * t);
    }
    const order = Array.from(dist.keys()).sort((u, v) => dist[u] - dist[v]).slice(0, 4);
    let sum = 0;
    const w = order.map((j) => { const k = 1 / Math.pow(Math.max(dist[j], 1e-3), p); sum += k; return k; });
    for (let k = 0; k < 4; k++) { joints[i * 4 + k] = order[k] ?? 0; weights[i * 4 + k] = order[k] !== undefined ? w[k] / sum : 0; }
  }
  return { joints, weights };
}

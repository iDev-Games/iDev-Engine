import type { CompoundChild, ShapeDef } from './bodies';

type V3 = [number, number, number];

export interface MeshColliderOptions {
  /** Scale applied to the mesh (a number, or per axis). Default 1. */
  scale?: number | V3;
  /** Boxes along the longest side of the mesh (default 16; more = tighter fit, more boxes). */
  resolution?: number;
  /** At most this many boxes (default 64): the grid is coarsened until the merged result fits. */
  maxBoxes?: number;
  /** Fill the inside of closed meshes (default true); false keeps only a shell of boxes along the surface. */
  fill?: boolean;
}

export interface MeshColliderResult {
  /** A compound shape of boxes: pass it as `shape` to `physics.addBody` (children are relative to the centre of the mesh's bounds, like `addMesh`). */
  shape: ShapeDef;
  /** How many boxes it has. */
  boxes: number;
  /** The grid resolution that was finally used. */
  resolution: number;
}

/**
 * A collision shape for ANY mesh, convex or concave (a torus with its hole, a bowl, stairs, a statue): the mesh is voxelized and the voxels
 * are merged into a handful of boxes, which the rigid-body world already collides well (stacking, friction, sleeping). It is an
 * approximation: edges are as coarse as the grid (the longest side is split into `resolution` boxes), so use more resolution for small
 * features and fewer boxes for speed. `physics.addMesh(mesh, { shape: 'mesh' })` does this for you.
 * ```ts
 * const { shape } = meshCollider(torus.geometry, { scale: torus.scale, resolution: 24 });
 * physics.addBody({ shape, mass: 0, position: torus.position });
 * ```
 * Works in Node and the browser. @experimental
 */
export function meshCollider(geo: { positions: ArrayLike<number>; indices: ArrayLike<number> }, o: MeshColliderOptions = {}): MeshColliderResult {
  const sc: V3 = typeof o.scale === 'number' ? [o.scale, o.scale, o.scale] : o.scale ?? [1, 1, 1];
  const P = geo.positions, I = geo.indices, nv = Math.floor(P.length / 3);
  const V = new Float64Array(nv * 3);
  const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) { const v = P[i * 3 + k] * sc[k]; V[i * 3 + k] = v; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  const size: V3 = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const centre: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const longest = Math.max(size[0], size[1], size[2], 1e-6);
  const maxBoxes = o.maxBoxes ?? 64;
  let res = Math.max(2, Math.round(o.resolution ?? 16));
  for (;;) {
    const r = build(V, I, lo, size, longest, res, o.fill !== false);
    if (r.length <= maxBoxes || res <= 3) {
      const children: CompoundChild[] = r.map((b) => ({
        shape: { type: 'box', half: [b.h[0], b.h[1], b.h[2]] },
        position: [b.c[0] - centre[0], b.c[1] - centre[1], b.c[2] - centre[2]],
      }));
      if (children.length === 0) children.push({ shape: { type: 'box', half: [size[0] / 2 || 0.1, size[1] / 2 || 0.1, size[2] / 2 || 0.1] }, position: [0, 0, 0] });
      return { shape: { type: 'compound', children }, boxes: children.length, resolution: res };
    }
    res = Math.max(3, Math.floor(res * 0.78));
  }
}

function build(V: Float64Array, I: ArrayLike<number>, lo: V3, size: V3, longest: number, res: number, fill: boolean): { c: V3; h: V3 }[] {
  const cell = longest / res;
  const nx = Math.max(1, Math.ceil(size[0] / cell - 1e-9)), ny = Math.max(1, Math.ceil(size[1] / cell - 1e-9)), nz = Math.max(1, Math.ceil(size[2] / cell - 1e-9));
  const solid = new Uint8Array(nx * ny * nz);
  const at = (x: number, y: number, z: number) => (z * ny + y) * nx + x;
  const hc = cell / 2;
  const tri = new Float64Array(9);
  const crossings: number[][] = fill ? Array.from({ length: nx * ny }, () => []) : [];
  const nt = Math.floor(I.length / 3);
  for (let t = 0; t < nt; t++) {
    let minC: V3 = [Infinity, Infinity, Infinity], maxC: V3 = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) {
      const v = V[I[t * 3 + k] * 3 + a] - lo[a]; tri[k * 3 + a] = v;
      if (v < minC[a]) minC[a] = v; if (v > maxC[a]) maxC[a] = v;
    }
    const x0 = Math.max(0, Math.floor(minC[0] / cell)), x1 = Math.min(nx - 1, Math.floor(maxC[0] / cell));
    const y0 = Math.max(0, Math.floor(minC[1] / cell)), y1 = Math.min(ny - 1, Math.floor(maxC[1] / cell));
    const z0 = Math.max(0, Math.floor(minC[2] / cell)), z1 = Math.min(nz - 1, Math.floor(maxC[2] / cell));
    for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (triBox(tri, (x + 0.5) * cell, (y + 0.5) * cell, (z + 0.5) * cell, hc)) solid[at(x, y, z)] = 1;
    }
    if (fill) {
      // ray along +z through each column centre: record where the surface is crossed
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const z = rayZ(tri, (x + 0.5) * cell, (y + 0.5) * cell);
        if (z !== null) crossings[y * nx + x].push(z);
      }
    }
  }
  if (fill) {
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const c = crossings[y * nx + x].sort((a, b) => a - b);
      if (c.length < 2 || c.length % 2 === 1) continue;                      // open or degenerate column: keep the shell only
      for (let k = 0; k + 1 < c.length; k += 2) {
        const za = Math.max(0, Math.floor(c[k] / cell)), zb = Math.min(nz - 1, Math.floor(c[k + 1] / cell));
        for (let z = za; z <= zb; z++) solid[at(x, y, z)] = 1;
      }
    }
  }
  // greedy merge into boxes: grow along x, then y, then z while everything is still solid and unused
  const used = new Uint8Array(solid.length), out: { c: V3; h: V3 }[] = [];
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    if (!solid[at(x, y, z)] || used[at(x, y, z)]) continue;
    let ex = x; while (ex + 1 < nx && solid[at(ex + 1, y, z)] && !used[at(ex + 1, y, z)]) ex++;
    let ey = y;
    for (;;) { let ok = ey + 1 < ny; if (ok) for (let xx = x; xx <= ex; xx++) if (!solid[at(xx, ey + 1, z)] || used[at(xx, ey + 1, z)]) { ok = false; break; } if (!ok) break; ey++; }
    let ez = z;
    for (;;) { let ok = ez + 1 < nz; if (ok) for (let yy = y; yy <= ey && ok; yy++) for (let xx = x; xx <= ex; xx++) if (!solid[at(xx, yy, ez + 1)] || used[at(xx, yy, ez + 1)]) { ok = false; break; } if (!ok) break; ez++; }
    for (let zz = z; zz <= ez; zz++) for (let yy = y; yy <= ey; yy++) for (let xx = x; xx <= ex; xx++) used[at(xx, yy, zz)] = 1;
    const w = (ex - x + 1) * cell / 2, h = (ey - y + 1) * cell / 2, d = (ez - z + 1) * cell / 2;
    out.push({ c: [lo[0] + x * cell + w, lo[1] + y * cell + h, lo[2] + z * cell + d], h: [w, h, d] });
  }
  return out;
}

/** Where the +z ray through (px, py) crosses the triangle (z value), or null. */
function rayZ(t: Float64Array, px: number, py: number): number | null {
  // barycentric test in the xy plane
  const x0 = t[0], y0 = t[1], x1 = t[3], y1 = t[4], x2 = t[6], y2 = t[7];
  const d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
  if (Math.abs(d) < 1e-12) return null;                                       // edge-on
  const a = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / d, b = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / d, c = 1 - a - b;
  if (a < 0 || b < 0 || c < 0) return null;
  return a * t[2] + b * t[5] + c * t[8];
}

/** Triangle (relative to the grid origin) against an axis-aligned box centred at (cx, cy, cz) with half size h: the separating axis test of Akenine-Moller. */
function triBox(t: Float64Array, cx: number, cy: number, cz: number, h: number): boolean {
  const v0 = [t[0] - cx, t[1] - cy, t[2] - cz], v1 = [t[3] - cx, t[4] - cy, t[5] - cz], v2 = [t[6] - cx, t[7] - cy, t[8] - cz];
  const e0 = [v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]], e1 = [v2[0] - v1[0], v2[1] - v1[1], v2[2] - v1[2]], e2 = [v0[0] - v2[0], v0[1] - v2[1], v0[2] - v2[2]];
  const axisTest = (ax: number, ay: number, az: number): boolean => {
    const p0 = ax * v0[0] + ay * v0[1] + az * v0[2], p1 = ax * v1[0] + ay * v1[1] + az * v1[2], p2 = ax * v2[0] + ay * v2[1] + az * v2[2];
    const r = h * (Math.abs(ax) + Math.abs(ay) + Math.abs(az));
    return Math.min(p0, p1, p2) > r || Math.max(p0, p1, p2) < -r;              // true = separated
  };
  for (const e of [e0, e1, e2]) {
    if (axisTest(0, -e[2], e[1]) || axisTest(e[2], 0, -e[0]) || axisTest(-e[1], e[0], 0)) return false;
  }
  for (let a = 0; a < 3; a++) {
    const mn = Math.min(v0[a], v1[a], v2[a]), mx = Math.max(v0[a], v1[a], v2[a]);
    if (mn > h || mx < -h) return false;
  }
  const nx = e0[1] * e1[2] - e0[2] * e1[1], ny = e0[2] * e1[0] - e0[0] * e1[2], nz = e0[0] * e1[1] - e0[1] * e1[0];
  const d = nx * v0[0] + ny * v0[1] + nz * v0[2], r = h * (Math.abs(nx) + Math.abs(ny) + Math.abs(nz));
  return Math.abs(d) <= r;
}

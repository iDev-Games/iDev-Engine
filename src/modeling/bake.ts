import type { Vec3 } from './model';

/**
 * Baking: turn the SHAPE of a model into per-vertex data, the way Blender's bake does, but on the CPU and in code (so it works in Node, runs once when the model is built, and costs
 * nothing per frame). `bakeAO` casts rays from every vertex into the hemisphere above it and measures how much of it is blocked by ANY of the meshes you give it (the arch over the wheel,
 * the bumper over the lamp, the sill under the door): that darkness is what makes creases, recesses and contact areas read as real depth. Multiply the result into the part's vertex colours
 * with `shadeColors`. A BVH keeps it fast (about a second for a 60k triangle car at 24 rays).
 */
export interface BakeMesh { verts: Vec3[]; faces: number[][] }
export interface AOOptions {
  /** Rays per vertex (default 24). More = smoother, slower. */
  rays?: number;
  /** How far an occluder can be and still count (cells, default 1.2). */
  distance?: number;
  /** Rays start this far along the normal and ignore hits closer than this (cells, default 0.02): stops a surface shadowing itself and a lamp shadowing the panel it sits on. */
  bias?: number;
  /** Seed of the ray pattern (the bake is deterministic). */
  seed?: number;
}

type Tri = { a: Vec3; b: Vec3; c: Vec3 };

function mulberry(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export class Bvh {
  /** Triangles as [ax, ay, az, e1x, e1y, e1z, e2x, e2y, e2z] (corner and two edges, for Moller-Trumbore). */
  private t: Float32Array;
  private order: number[];
  /** Nodes: min xyz, max xyz, then left/start and right/count. Leaf when count > 0. */
  private nodes: { min: Vec3; max: Vec3; l: number; r: number; start: number; count: number }[] = [];

  /** A BVH over the triangles of the meshes (quads and polygons are fanned). */
  static fromMeshes(meshes: BakeMesh[]): Bvh {
    const tris: Tri[] = [];
    for (const m of meshes) for (const f of m.faces) for (let i = 1; i + 1 < f.length; i++) tris.push({ a: m.verts[f[0]], b: m.verts[f[i]], c: m.verts[f[i + 1]] });
    return new Bvh(tris);
  }

  constructor(tris: Tri[]) {
    this.t = new Float32Array(tris.length * 9);
    tris.forEach((q, i) => { for (let k = 0; k < 3; k++) { this.t[i * 9 + k] = q.a[k]; this.t[i * 9 + 3 + k] = q.b[k] - q.a[k]; this.t[i * 9 + 6 + k] = q.c[k] - q.a[k]; } });
    this.order = tris.map((_, i) => i);
    const cen = tris.map((q) => [(q.a[0] + q.b[0] + q.c[0]) / 3, (q.a[1] + q.b[1] + q.c[1]) / 3, (q.a[2] + q.b[2] + q.c[2]) / 3]);
    const bounds = (lo: number, hi: number): { min: Vec3; max: Vec3 } => {
      const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (let i = lo; i < hi; i++) { const q = tris[this.order[i]]; for (const p of [q.a, q.b, q.c]) for (let k = 0; k < 3; k++) { if (p[k] < min[k]) min[k] = p[k]; if (p[k] > max[k]) max[k] = p[k]; } }
      return { min, max };
    };
    const build = (lo: number, hi: number): number => {
      const idx = this.nodes.length, { min, max } = bounds(lo, hi);
      this.nodes.push({ min, max, l: -1, r: -1, start: lo, count: hi - lo });
      if (hi - lo <= 6) return idx;
      let axis = 0;
      for (let k = 1; k < 3; k++) if (max[k] - min[k] > max[axis] - min[axis]) axis = k;
      const part = this.order.slice(lo, hi).sort((x, y) => cen[x][axis] - cen[y][axis]);
      for (let i = 0; i < part.length; i++) this.order[lo + i] = part[i];
      const mid = (lo + hi) >> 1;
      this.nodes[idx].l = build(lo, mid);
      this.nodes[idx].r = build(mid, hi);
      this.nodes[idx].count = 0;
      return idx;
    };
    if (tris.length) build(0, tris.length);
  }

  /** The distance of the nearest hit along the ray in (tMin, tMax), or Infinity. */
  hit(o: Vec3, d: Vec3, tMin: number, tMax: number): number {
    if (!this.nodes.length) return Infinity;
    let best = Infinity;
    const stack = [0], inv = [1 / (d[0] || 1e-12), 1 / (d[1] || 1e-12), 1 / (d[2] || 1e-12)];
    while (stack.length) {
      const n = this.nodes[stack.pop()!];
      let t0 = tMin, t1 = Math.min(tMax, best);
      for (let k = 0; k < 3; k++) {
        let a = (n.min[k] - o[k]) * inv[k], b = (n.max[k] - o[k]) * inv[k];
        if (a > b) { const x = a; a = b; b = x; }
        if (a > t0) t0 = a;
        if (b < t1) t1 = b;
        if (t0 > t1) break;
      }
      if (t0 > t1) continue;
      if (n.count > 0) {
        for (let i = n.start; i < n.start + n.count; i++) {
          const j = this.order[i] * 9, t = this.t;
          const e1x = t[j + 3], e1y = t[j + 4], e1z = t[j + 5], e2x = t[j + 6], e2y = t[j + 7], e2z = t[j + 8];
          const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
          const det = e1x * px + e1y * py + e1z * pz;
          if (Math.abs(det) < 1e-12) continue;
          const id = 1 / det, sx = o[0] - t[j], sy = o[1] - t[j + 1], sz = o[2] - t[j + 2];
          const u = (sx * px + sy * py + sz * pz) * id;
          if (u < 0 || u > 1) continue;
          const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
          const v = (d[0] * qx + d[1] * qy + d[2] * qz) * id;
          if (v < 0 || u + v > 1) continue;
          const tt = (e2x * qx + e2y * qy + e2z * qz) * id;
          if (tt > tMin && tt < best) best = tt;
        }
      } else { stack.push(n.l, n.r); }
    }
    return best;
  }
}

/** Vertex normals of a mesh (area weighted, pointing out of counter-clockwise faces). */
export function vertexNormals(m: BakeMesh): Vec3[] {
  const n: Vec3[] = m.verts.map(() => [0, 0, 0]);
  for (const f of m.faces) {
    // Newell normal of the polygon (its length is twice the area: a natural weight)
    const fn: Vec3 = [0, 0, 0];
    for (let i = 0; i < f.length; i++) { const a = m.verts[f[i]], b = m.verts[f[(i + 1) % f.length]]; fn[0] += (a[1] - b[1]) * (a[2] + b[2]); fn[1] += (a[2] - b[2]) * (a[0] + b[0]); fn[2] += (a[0] - b[0]) * (a[1] + b[1]); }
    for (const i of f) { n[i][0] += fn[0]; n[i][1] += fn[1]; n[i][2] += fn[2]; }
  }
  return n.map((v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l] as Vec3; });
}

/**
 * Ambient occlusion per vertex for each mesh: 1 = open sky, 0 = fully enclosed. All the meshes occlude each other (give the whole model, not one part).
 * Hits are weighted by distance (a close wall blocks more than a far one), so the result is soft and has no hard cut-off at `distance`.
 */
export function bakeAO(meshes: BakeMesh[], o: AOOptions = {}): Float32Array[] {
  const rays = o.rays ?? 24, dist = o.distance ?? 1.2, bias = o.bias ?? 0.02, rnd = mulberry(o.seed ?? 7);
  const tris: Tri[] = [];
  for (const m of meshes) for (const f of m.faces) for (let i = 1; i + 1 < f.length; i++) tris.push({ a: m.verts[f[0]], b: m.verts[f[i]], c: m.verts[f[i + 1]] });
  const bvh = new Bvh(tris);
  // one fixed cosine-weighted set of directions in a local frame (z = up), rotated per vertex
  const dirs: Vec3[] = Array.from({ length: rays }, (_, i) => {
    const u = (i + rnd()) / rays, v = rnd(), r = Math.sqrt(u), a = v * Math.PI * 2;
    return [r * Math.cos(a), r * Math.sin(a), Math.sqrt(Math.max(0, 1 - u))];
  });
  return meshes.map((m) => {
    const nrm = vertexNormals(m), out = new Float32Array(m.verts.length);
    for (let vi = 0; vi < m.verts.length; vi++) {
      const n = nrm[vi], p = m.verts[vi];
      // tangent frame
      const up: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      let tx: Vec3 = [up[1] * n[2] - up[2] * n[1], up[2] * n[0] - up[0] * n[2], up[0] * n[1] - up[1] * n[0]];
      const tl = Math.hypot(tx[0], tx[1], tx[2]) || 1; tx = [tx[0] / tl, tx[1] / tl, tx[2] / tl];
      const ty: Vec3 = [n[1] * tx[2] - n[2] * tx[1], n[2] * tx[0] - n[0] * tx[2], n[0] * tx[1] - n[1] * tx[0]];
      let occ = 0;
      const o0: Vec3 = [p[0] + n[0] * bias * 0.5, p[1] + n[1] * bias * 0.5, p[2] + n[2] * bias * 0.5];
      for (const d of dirs) {
        const w: Vec3 = [tx[0] * d[0] + ty[0] * d[1] + n[0] * d[2], tx[1] * d[0] + ty[1] * d[1] + n[1] * d[2], tx[2] * d[0] + ty[2] * d[1] + n[2] * d[2]];
        const t = bvh.hit(o0, w, bias, dist);
        if (t < Infinity) occ += 1 - t / dist;
      }
      out[vi] = 1 - occ / rays;
    }
    return out;
  });
}

/**
 * Curvature per vertex: positive on convex edges and ridges (a panel edge, the lip of an arch), negative in concave creases, about 0 on flats. Measured from how the vertex normals
 * of neighbouring vertices turn along each edge (mean over the edges, in 1/cells), so it depends on the mesh density: subdivide first and use the same level every time.
 */
export function bakeCurvature(m: BakeMesh): Float32Array {
  const nrm = vertexNormals(m), sum = new Float32Array(m.verts.length), cnt = new Float32Array(m.verts.length), seen = new Set<number>();
  for (const f of m.faces) for (let i = 0; i < f.length; i++) {
    const a = f[i], b = f[(i + 1) % f.length], k = a < b ? a * 65536 * 16 + b : b * 65536 * 16 + a;
    if (seen.has(k)) continue;
    seen.add(k);
    const pa = m.verts[a], pb = m.verts[b], d: Vec3 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], l2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
    // convex when the normals diverge along the edge: (n_b - n_a) . (p_b - p_a) > 0
    const c = ((nrm[b][0] - nrm[a][0]) * d[0] + (nrm[b][1] - nrm[a][1]) * d[1] + (nrm[b][2] - nrm[a][2]) * d[2]) / l2;
    sum[a] += c; sum[b] += c; cnt[a]++; cnt[b]++;
  }
  return sum.map((v, i) => (cnt[i] ? v / cnt[i] : 0));
}

/**
 * Edge wear: lighten convex edges towards `edgeColor` (paint chipped to bare metal, a polished edge, dust on a ridge) and darken concave creases (dirt), from `bakeCurvature`.
 * `scale` is the curvature that counts as full wear (default 1.5 per cell), `amount` 0..1 how strong, `dirt` 0..1 how dark the cavities get.
 */
export function wearColors(base: number, curvature: ArrayLike<number>, o: { edgeColor?: number; amount?: number; dirt?: number; scale?: number } = {}): number[] {
  const e = o.edgeColor ?? 0xb8bcc2, amount = o.amount ?? 0.6, dirt = o.dirt ?? 0.3, scale = o.scale ?? 1.5, out: number[] = [];
  const ch = (v: number, s: number) => (v >> s) & 255;
  for (let i = 0; i < curvature.length; i++) {
    const c = curvature[i] / scale, w = Math.max(0, Math.min(1, c)) * amount, d = Math.max(0, Math.min(1, -c)) * dirt;
    const mix = (s: number) => { const v = ch(base, s) * (1 - w) + ch(e, s) * w; return Math.round(v * (1 - d)); };
    out.push((mix(16) << 16) | (mix(8) << 8) | mix(0));
  }
  return out;
}

/** Multiply a base colour (0xRRGGBB, or one per vertex, e.g. from `wearColors`) by an AO value per vertex: the `colors` of a mesh part. `strength` 0..1 is how dark the deepest crease gets (default 0.85); `floor` keeps a little light there. */
export function shadeColors(base: number | ArrayLike<number>, ao: ArrayLike<number>, strength = 0.85): number[] {
  const out: number[] = [];
  for (let i = 0; i < ao.length; i++) {
    const c = typeof base === 'number' ? base : base[i], r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
    const k = 1 - strength * (1 - Math.max(0, Math.min(1, ao[i])));
    out.push((Math.round(r * k) << 16) | (Math.round(g * k) << 8) | Math.round(b * k));
  }
  return out;
}

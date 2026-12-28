import type { Vec3 } from './model';
import { Bvh, vertexNormals, type BakeMesh } from './bake';
import { csg, type CsgOp, type CsgPolygon } from './csg';

/**
 * PolyMesh: an editable polygon mesh with the operations hard-surface modellers use (the kind Blender calls modifiers): Catmull-Clark SUBDIVISION with
 * semi-sharp CREASES (an edge with sharpness 2 stays crisp for two levels and then relaxes into a small bevel, so a coarse cage gives smooth panels with
 * tight, light-catching edges), INSET and EXTRUDE of faces (window openings, panel recesses, shut lines), MIRROR, and welding. Everything is plain arrays
 * (`verts`, `faces` as lists of vertex indices, counter-clockwise from outside) so a model stays readable code. `toMesh()` feeds `LowPoly.mesh`.
 *
 * Creases live on edges: `setCrease(a, b, s)`. s = 0 smooth, 1 = sharp for one level, `Infinity` = always sharp. Open edges (a border) are always sharp.
 */
export interface PolyData { verts: Vec3[]; faces: number[][] }

const ek = (a: number, b: number): string => (a < b ? a + '_' + b : b + '_' + a);
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** Remove repeated neighbours (and a repeated first/last) from a face's vertex list. */
const dedupe = (f: number[]): number[] => { const o: number[] = []; for (const v of f) if (o[o.length - 1] !== v) o.push(v); while (o.length > 1 && o[0] === o[o.length - 1]) o.pop(); return o; };
const avg = (pts: Vec3[]): Vec3 => { const s: Vec3 = [0, 0, 0]; for (const p of pts) { s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; } return mul(s, 1 / pts.length); };

/** Vertex normals of a PolyMesh (area weighted). */
function vertexNormalsOf(m: PolyMesh): Vec3[] { return vertexNormals(m); }

export class PolyMesh implements PolyData {
  verts: Vec3[];
  faces: number[][];
  /** Edge sharpness by edge key (see `setCrease`). */
  crease = new Map<string, number>();
  /** A group number per face (default 0) that survives every operation: use it to give windows, trim and paint different materials (`part`). */
  tags: number[];

  constructor(verts: Vec3[] = [], faces: number[][] = [], tags?: number[]) {
    this.verts = verts.map((v) => [...v] as Vec3);
    this.faces = faces.map((f) => [...f]);
    this.tags = tags ? [...tags] : this.faces.map(() => 0);
  }

  clone(): PolyMesh {
    const m = new PolyMesh(this.verts, this.faces, this.tags);
    m.crease = new Map(this.crease);
    return m;
  }

  /**
   * A mesh from a stack of rings (the same rings `LowPoly.rings` takes): quads between neighbouring rings, round the ring (closed), and the two ends capped
   * with one polygon each when `caps` (default true). The winding is fixed up so the faces point outwards.
   */
  static fromRings(rings: Vec3[][], o: { caps?: boolean; closed?: boolean; loop?: boolean } = {}): PolyMesh {
    const n = rings[0].length, closed = o.closed !== false, verts: Vec3[] = [], faces: number[][] = [];
    for (const r of rings) for (const p of r) verts.push(p);
    const at = (k: number, i: number) => k * n + (((i % n) + n) % n);
    const K = o.loop ? rings.length : rings.length - 1;                            // `loop`: the last ring joins the first (a torus, a ring road)
    for (let k = 0; k < K; k++) for (let i = 0; i < (closed ? n : n - 1); i++) faces.push([at(k, i), at(k, i + 1), at((k + 1) % rings.length, i + 1), at((k + 1) % rings.length, i)]);
    if (o.caps !== false && !o.loop) {
      // a cap runs along each shared edge the opposite way to the quad beside it: down the first ring, up the last
      faces.push(Array.from({ length: n }, (_, i) => at(0, n - 1 - i)));
      faces.push(Array.from({ length: n }, (_, i) => at(rings.length - 1, i)));
    }
    const m = new PolyMesh(verts, faces);
    if (m.volume() < 0) m.flip();
    return m;
  }

  /** An axis aligned box (size = full width, height, depth) centred on `c`. */
  static box(size: Vec3, c: Vec3 = [0, 0, 0]): PolyMesh {
    const [x, y, z] = [size[0] / 2, size[1] / 2, size[2] / 2];
    const v: Vec3[] = [[-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z], [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]].map((p) => add(p as Vec3, c));
    return new PolyMesh(v, [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]]);
  }

  /** Give the faces in `which` the group `tag`. */
  tag(which: number[], tag: number): this { for (const f of which) this.tags[f] = tag; return this; }

  /**
   * A polygon given as [x, y] points (in the XY plane) pushed along z from `z` by `depth` (negative = towards -z): lamps, grilles, plates, badges. Both ends are one polygon each,
   * so give a convex or gently curved outline. With `crease` every edge is crisp for that many subdivision levels (then relaxes into a small bevel), `levels` subdivides.
   */
  static prism(outline: [number, number][], z: number, depth: number, o: { crease?: number; levels?: number; bevel?: number; segments?: number } = {}): PolyMesh {
    const n = outline.length, v: Vec3[] = [];
    for (const [x, y] of outline) v.push([x, y, z]);
    for (const [x, y] of outline) v.push([x, y, z + depth]);
    const f: number[][] = [Array.from({ length: n }, (_, i) => i).reverse(), Array.from({ length: n }, (_, i) => n + i)];
    for (let i = 0; i < n; i++) f.push([i, (i + 1) % n, n + ((i + 1) % n), n + i]);
    const m = new PolyMesh(v, f);
    if (m.volume() < 0) m.flip();
    if (o.bevel) m.bevel(o.bevel, { angle: 30, segments: o.segments ?? 2 });
    if (o.crease) m.creaseWhere(() => true, o.crease);
    return m.subdivide(o.levels ?? 0);
  }

  /**
   * SWEEP: pull a closed 2D `profile` ([x, y] points) along a 3D `path`, turning it with the path (parallel transport, no twisting unless you ask) and optionally scaling it
   * (`scale(t)` gives a factor, or [sx, sy]) or twisting it (`twist(t)` in radians), t = 0..1 along the path. Pipes, rails, trim strips, hoses, a mudguard lip, a gun barrel.
   * `closed` makes the path a loop (a torus); otherwise both ends are capped. `crease` sharpens the ring edges at those path indices (a sharp step along the pipe).
   */
  static sweep(profile: [number, number][], path: Vec3[], o: { closed?: boolean; scale?: (t: number) => number | [number, number]; twist?: (t: number) => number; creaseAt?: number[]; crease?: number } = {}): PolyMesh {
    const n = path.length, T: Vec3[] = [];
    for (let i = 0; i < n; i++) {
      const a = path[o.closed ? (i - 1 + n) % n : Math.max(0, i - 1)], b = path[o.closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
      T.push(norm3(sub3(b, a)));
    }
    let N: Vec3 = Math.abs(T[0][1]) < 0.9 ? norm3(cross3([0, 1, 0], T[0])) : norm3(cross3([1, 0, 0], T[0]));
    const rings: Vec3[][] = [];
    for (let i = 0; i < n; i++) {
      if (i > 0) { const d = N[0] * T[i][0] + N[1] * T[i][1] + N[2] * T[i][2]; N = norm3([N[0] - T[i][0] * d, N[1] - T[i][1] * d, N[2] - T[i][2] * d]); }
      const B = cross3(T[i], N), t = n > 1 ? i / (n - 1) : 0, sc = o.scale ? o.scale(t) : 1, [sx, sy] = Array.isArray(sc) ? sc : [sc, sc], tw = o.twist ? o.twist(t) : 0, c = Math.cos(tw), sn = Math.sin(tw);
      rings.push(profile.map(([x, y]) => { const u = (x * c - y * sn) * sx, v = (x * sn + y * c) * sy; return [path[i][0] + N[0] * u + B[0] * v, path[i][1] + N[1] * u + B[1] * v, path[i][2] + N[2] * u + B[2] * v] as Vec3; }));
    }
    const m = PolyMesh.fromRings(rings, { loop: o.closed, caps: !o.closed }), np = profile.length;
    for (const k of o.creaseAt ?? []) for (let i = 0; i < np; i++) m.setCrease(k * np + i, k * np + ((i + 1) % np), o.crease ?? Infinity);
    return m;
  }

  /**
   * LATHE: revolve a profile of [radius, y] points (listed from one end to the other) round the Y axis with `segments` sides: bottles, wheels, barrels, columns, pipes, tyres.
   * Points at radius 0 at either end become a flat cap; an end at any other radius is capped with a flat disc too unless `caps: false` (a tyre or a pipe left open: the cap used to be a plane across a tyre's bore). `sharp` are profile point indices whose ring is a CREASE (the lip of a rim, a step in a barrel) with sharpness `crease`.
   */
  static lathe(profile: [number, number][], o: { segments?: number; sharp?: number[]; crease?: number; caps?: boolean } = {}): PolyMesh {
    const seg = o.segments ?? 24, pts = profile.filter(([r], i) => !(r < 1e-6 && (i === 0 || i === profile.length - 1))), drop = profile.length - pts.length && profile[0][0] < 1e-6 ? 1 : 0;
    const rings = pts.map(([r, y]) => Array.from({ length: seg }, (_, i) => [r * Math.cos((i / seg) * Math.PI * 2), y, r * Math.sin((i / seg) * Math.PI * 2)] as Vec3));
    const m = PolyMesh.fromRings(rings, { caps: o.caps });
    for (const k of o.sharp ?? []) { const kk = k - drop; if (kk < 0 || kk >= rings.length) continue; for (let i = 0; i < seg; i++) m.setCrease(kk * seg + i, kk * seg + ((i + 1) % seg), o.crease ?? Infinity); }
    return m;
  }

  /**
   * BOOLEAN with another closed mesh: 'union', 'subtract' (this minus `other`: arches, vents, openings, windows) or 'intersect'. Both must be CLOSED and outward facing (`orient()`
   * fixes winding). The cut walls take `cutTag`. It works on triangles through BSP trees (`csg.ts`), so cost grows quickly: with `local` (default) only the faces near `other` are
   * cut and the rest of the mesh passes through untouched, which makes cutting an arch into a large body cheap. The result is welded but has T-junctions where faces were cut and loses
   * creases, so DO BOOLEANS AS A LATE STEP (after subdividing, or on small parts), then bake and write out; do not subdivide the result.
   */
  boolean(other: PolyMesh, op: CsgOp, o: { cutTag?: number; local?: boolean; weld?: number } = {}): PolyMesh {
    const ob = other.bounds(), pad = 1e-3, local = o.local !== false;
    const near = (f: number[]): boolean => {
      for (let k = 0; k < 3; k++) { let lo = Infinity, hi = -Infinity; for (const i of f) { lo = Math.min(lo, this.verts[i][k]); hi = Math.max(hi, this.verts[i][k]); } if (hi < ob.min[k] - pad || lo > ob.max[k] + pad) return false; }
      return true;
    };
    const A: CsgPolygon[] = [], keep: { pts: Vec3[]; tag: number }[] = [];
    this.faces.forEach((f, fi) => {
      if (local && op !== 'intersect' && !near(f)) { keep.push({ pts: f.map((i) => this.verts[i]), tag: this.tags[fi] }); return; }
      for (let i = 1; i + 1 < f.length; i++) A.push({ pts: [this.verts[f[0]], this.verts[f[i]], this.verts[f[i + 1]]], tag: this.tags[fi] });
    });
    const B: CsgPolygon[] = [];
    other.faces.forEach((f) => { for (let i = 1; i + 1 < f.length; i++) B.push({ pts: [other.verts[f[0]], other.verts[f[i]], other.verts[f[i + 1]]], tag: o.cutTag ?? 0 }); });
    const out = [...csg(A, B, op), ...keep], w = o.weld ?? 1e-4, id = new Map<string, number>(), verts: Vec3[] = [], faces: number[][] = [], tags: number[] = [];
    for (const poly of out) {
      const f: number[] = [];
      for (const p of poly.pts) { const key = Math.round(p[0] / w) + ',' + Math.round(p[1] / w) + ',' + Math.round(p[2] / w); let j = id.get(key); if (j === undefined) { j = verts.push([p[0], p[1], p[2]]) - 1; id.set(key, j); } if (f[f.length - 1] !== j) f.push(j); }
      while (f.length > 1 && f[0] === f[f.length - 1]) f.pop();
      if (f.length >= 3) { faces.push(f); tags.push(poly.tag); }
    }
    return new PolyMesh(verts, faces, tags);
  }

  /**
   * A box with rounded edges: every face is inset by `radius` (support loops, the standard hard-surface trick) and the result subdivided, so the edges become constant-width
   * roundovers of about `radius` while the flats stay flat. Default radius is a fifth of the smallest side. (A CREASE alone cannot do this: a crease of sharpness s stays perfectly
   * sharp for s levels and only relaxes after that, with a width set by the cage, not by you.)
   */
  static roundedBox(size: Vec3, c: Vec3 = [0, 0, 0], o: { radius?: number; levels?: number } = {}): PolyMesh {
    const m = PolyMesh.box(size, c), r = o.radius ?? Math.min(size[0], size[1], size[2]) / 5;
    for (let f = 0; f < 6; f++) m.insetRegion([f], r);
    return m.subdivide(o.levels ?? 2);
  }

  /** Reverse every face (turn the mesh inside out). */
  flip(): this { for (const f of this.faces) f.reverse(); return this; }

  /** Signed volume: positive when the faces point outwards. */
  volume(): number {
    let v = 0;
    for (const f of this.faces) for (let i = 1; i + 1 < f.length; i++) { const a = this.verts[f[0]], b = this.verts[f[i]], c = this.verts[f[i + 1]]; v += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]); }
    return v / 6;
  }

  setCrease(a: number, b: number, s = Infinity): this { if (s > 0) this.crease.set(ek(a, b), s); else this.crease.delete(ek(a, b)); return this; }
  /** Crease every edge for which `pick(positionA, positionB)` is true. */
  creaseWhere(pick: (a: Vec3, b: Vec3) => boolean, s = Infinity): this {
    for (const f of this.faces) for (let i = 0; i < f.length; i++) { const a = f[i], b = f[(i + 1) % f.length]; if (pick(this.verts[a], this.verts[b])) this.setCrease(a, b, s); }
    return this;
  }
  /** Crease every edge of the faces in `faces` (the outline of a panel, a window). */
  creaseFaces(faces: number[], s = Infinity): this {
    for (const fi of faces) { const f = this.faces[fi]; for (let i = 0; i < f.length; i++) this.setCrease(f[i], f[(i + 1) % f.length], s); }
    return this;
  }

  faceCentre(fi: number): Vec3 { return avg(this.faces[fi].map((i) => this.verts[i])); }
  /** The unit normal of a face (Newell's method: fine for non-planar polygons). */
  faceNormal(fi: number): Vec3 {
    const f = this.faces[fi], n: Vec3 = [0, 0, 0];
    for (let i = 0; i < f.length; i++) { const a = this.verts[f[i]], b = this.verts[f[(i + 1) % f.length]]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); }
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    return [n[0] / l, n[1] / l, n[2] / l];
  }
  /** Indices of the faces for which `pick(centre, normal)` is true. */
  facesWhere(pick: (centre: Vec3, normal: Vec3, index: number) => boolean): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.faces.length; i++) if (pick(this.faceCentre(i), this.faceNormal(i), i)) out.push(i);
    return out;
  }

  /**
   * Inset faces: each selected face shrinks towards its centre by `amount` (0..1 of the way) and a ring of quads joins it to the old outline. The new inner
   * face keeps its index; the ring faces are appended. `lift` pushes the inner face along the normal (negative = a recess: a window, a panel). `crease` sharpens
   * the new outline so the step stays crisp when the mesh is subdivided. Returns the indices of the inner faces (the same as `which`) and of the ring faces.
   */
  inset(which: number[], amount: number, o: { lift?: number; crease?: number; tag?: number } = {}): { inner: number[]; ring: number[] } {
    const ring: number[] = [];
    for (const fi of which) {
      const f = this.faces[fi], c = this.faceCentre(fi), nrm = this.faceNormal(fi), nv: number[] = [];
      for (const vi of f) { const p = lerp(this.verts[vi], c, amount); nv.push(this.verts.push(o.lift ? add(p, mul(nrm, o.lift)) : p) - 1); }
      for (let i = 0; i < f.length; i++) {
        const j = (i + 1) % f.length;
        this.tags.push(this.tags[fi]);
        ring.push(this.faces.push([f[i], f[j], nv[j], nv[i]]) - 1);
        if (o.crease) this.setCrease(nv[i], nv[j], o.crease);
      }
      this.faces[fi] = nv;
      if (o.tag !== undefined) this.tags[fi] = o.tag;
    }
    return { inner: which, ring };
  }

  /**
   * Inset a whole REGION of faces as one piece (a window made of several cage quads, a panel): only the outline of the region moves inwards, by `distance` (cells, measured
   * in the surface), and the faces inside stay joined. `lift` moves the whole region along the surface normal (negative = recessed); `crease` sharpens the new outline;
   * `tag` is the group of the region's faces afterwards and `ringTag` that of the frame between old and new outline (default: unchanged).
   */
  insetRegion(which: number[], distance: number, o: { lift?: number; crease?: number; tag?: number; ringTag?: number } = {}): { inner: number[]; ring: number[] } {
    const edgeCount = new Map<string, number>();
    for (const fi of which) { const f = this.faces[fi]; for (let i = 0; i < f.length; i++) { const k = ek(f[i], f[(i + 1) % f.length]); edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1); } }
    // outline edges: used once by the region
    const outline: { a: number; b: number; fi: number }[] = [];
    for (const fi of which) { const f = this.faces[fi]; for (let i = 0; i < f.length; i++) { const a = f[i], b = f[(i + 1) % f.length]; if (edgeCount.get(ek(a, b)) === 1) outline.push({ a, b, fi }); } }
    const dirs = new Map<number, Vec3[]>(), nrm = new Map<number, Vec3[]>();
    for (const { a, b, fi } of outline) {
      const n = this.faceNormal(fi), e = sub3(this.verts[b], this.verts[a]);
      let d = norm3(cross3(n, e));
      const mid = lerp(this.verts[a], this.verts[b], 0.5), toC = sub3(this.faceCentre(fi), mid);
      if (d[0] * toC[0] + d[1] * toC[1] + d[2] * toC[2] < 0) d = mul(d, -1);
      for (const v of [a, b]) { (dirs.get(v) ?? dirs.set(v, []).get(v)!).push(d); (nrm.get(v) ?? nrm.set(v, []).get(v)!).push(n); }
    }
    const nv = new Map<number, number>();
    for (const [v, ds] of dirs) {
      const sum = ds.reduce((p, d) => add(p, d), [0, 0, 0] as Vec3), l2 = sum[0] * sum[0] + sum[1] * sum[1] + sum[2] * sum[2];
      let off: Vec3 = ds.length === 1 ? mul(ds[0], distance) : l2 < 1e-6 ? [0, 0, 0] : mul(sum, (2 / l2) * distance);      // miter: the outline moves `distance` along every edge
      const ol = Math.hypot(off[0], off[1], off[2]);
      if (ol > 3 * distance) off = mul(off, (3 * distance) / ol);
      const nn = norm3(nrm.get(v)!.reduce((p, d) => add(p, d), [0, 0, 0] as Vec3));
      nv.set(v, this.verts.push(add(add(this.verts[v], off), o.lift ? mul(nn, o.lift) : [0, 0, 0] as Vec3)) - 1);
    }
    // interior vertices of the region follow the lift
    const touched = new Set<number>();
    for (const fi of which) for (const v of this.faces[fi]) if (!nv.has(v) && !touched.has(v)) { touched.add(v); if (o.lift) this.verts[v] = add(this.verts[v], mul(this.faceNormal(fi), o.lift)); }
    const ring: number[] = [];
    for (const { a, b, fi } of outline) {
      this.tags.push(o.ringTag ?? this.tags[fi]);
      ring.push(this.faces.push([a, b, nv.get(b)!, nv.get(a)!]) - 1);
      if (o.crease) this.setCrease(nv.get(a)!, nv.get(b)!, o.crease);
    }
    for (const fi of which) { this.faces[fi] = this.faces[fi].map((v) => nv.get(v) ?? v); if (o.tag !== undefined) this.tags[fi] = o.tag; }
    return { inner: which, ring };
  }

  /** Extrude faces along their own normal by `dist` (negative = into the mesh); side walls are added. Same return as `inset`. */
  extrude(which: number[], dist: number, o: { crease?: number; tag?: number } = {}): { inner: number[]; ring: number[] } { return this.inset(which, 0, { lift: dist, crease: o.crease, tag: o.tag }); }

  /**
   * LOOP CUT: add `cuts` new edge loops across the ring of quads that the edge (a, b) belongs to (the edges parallel to it, found by stepping across each quad to the opposite edge until
   * the ring closes or reaches a border or a non-quad). `at` are the positions along the edge as fractions from a to b (default evenly spaced). New edges inherit the crease and the face
   * tags of what they split. Use it to add support loops next to an edge, to add resolution where a lamp will go, or to split a long panel. Returns the new vertex indices (per cut, in ring order).
   */
  loopCut(a: number, b: number, cuts = 1, at?: number[]): number[][] {
    const frac = at ?? Array.from({ length: cuts }, (_, i) => (i + 1) / (cuts + 1)), nCut = frac.length;
    const edgeFaces = new Map<string, number[]>();
    this.faces.forEach((f, fi) => { for (let i = 0; i < f.length; i++) { const k = ek(f[i], f[(i + 1) % f.length]); (edgeFaces.get(k) ?? edgeFaces.set(k, []).get(k)!).push(fi); } });
    const start = edgeFaces.get(ek(a, b));
    if (!start || !start.length) throw new Error('loopCut: (' + a + ', ' + b + ') is not an edge');
    // a ring face with the entry edge as it runs in the face (u0 -> u1); its exit edge is the opposite side (v1 -> v0)
    type RF = { fi: number; u0: number; u1: number; v1: number; v0: number };
    const entryIn = (fi: number, p: number, q: number): RF | null => {
      const f = this.faces[fi];
      if (f.length !== 4) return null;
      for (let i = 0; i < 4; i++) if ((f[i] === p && f[(i + 1) % 4] === q) || (f[i] === q && f[(i + 1) % 4] === p)) return { fi, u0: f[i], u1: f[(i + 1) % 4], v1: f[(i + 2) % 4], v0: f[(i + 3) % 4] };
      return null;
    };
    const first = entryIn(start[0], a, b);
    if (!first) throw new Error('loopCut: the face beside the edge is not a quad');
    const ring: RF[] = [first], inRing = new Set<number>([first.fi]);
    const step = (cur: RF, forward: boolean): RF | null => {
      // forward: across the exit edge (v1, v0); backward: across the entry edge (u0, u1)
      const p = forward ? cur.v1 : cur.u0, q = forward ? cur.v0 : cur.u1;
      const other = (edgeFaces.get(ek(p, q)) ?? []).find((x) => x !== cur.fi);
      if (other === undefined) return null;
      const e = entryIn(other, p, q);
      if (!e) return null;
      // orient the new face so that its entry edge is the shared one, and `forward` keeps meaning "away from where we came"
      return forward ? e : { fi: e.fi, u0: e.v1, u1: e.v0, v1: e.u0, v0: e.u1 };
    };
    for (let cur = first; ;) { const nx = step(cur, true); if (!nx || inRing.has(nx.fi)) break; ring.push(nx); inRing.add(nx.fi); cur = nx; }
    for (let cur = first; ;) { const nx = step(cur, false); if (!nx || inRing.has(nx.fi)) break; ring.unshift(nx); inRing.add(nx.fi); cur = nx; }
    // the new vertices on every edge of the ring, listed from the lower vertex index to the higher
    const split = new Map<string, number[]>();
    const along = (p: number, q: number): number[] => {
      const k = ek(p, q);
      let ids = split.get(k);
      if (!ids) { const lo = Math.min(p, q), hi = Math.max(p, q); ids = frac.map((t) => this.verts.push(lerp(this.verts[lo], this.verts[hi], t)) - 1); split.set(k, ids); }
      return p < q ? ids : [...ids].reverse();       // ordered from p to q
    };
    const newFaces: number[][] = [], newTags: number[] = [];
    const loopVerts: number[][] = Array.from({ length: nCut }, () => []);
    for (const rf of ring) {
      const U = [rf.u0, ...along(rf.u0, rf.u1), rf.u1], V = [rf.v0, ...along(rf.v0, rf.v1), rf.v1];
      for (let i = 0; i <= nCut; i++) { newFaces.push([U[i], U[i + 1], V[i + 1], V[i]]); newTags.push(this.tags[rf.fi]); }
      for (let i = 0; i < nCut; i++) { if (!loopVerts[i].includes(U[i + 1])) loopVerts[i].push(U[i + 1]); if (!loopVerts[i].includes(V[i + 1])) loopVerts[i].push(V[i + 1]); }
    }
    // creases of the split edges carry over to their pieces
    for (const [k, ids] of split) { const s = this.crease.get(k); if (!s) continue; const [p, q] = k.split('_').map(Number), chain = [p, ...ids, q]; this.crease.delete(k); for (let i = 0; i + 1 < chain.length; i++) this.crease.set(ek(chain[i], chain[i + 1]), s); }
    // faces outside the ring that touch a split edge (the ends of an open ring, a neighbour n-gon) get the new vertices along that edge so nothing cracks
    const faces: number[][] = [], tags: number[] = [];
    this.faces.forEach((f, fi) => {
      if (inRing.has(fi)) return;
      const out: number[] = [];
      for (let i = 0; i < f.length; i++) { const p = f[i], q = f[(i + 1) % f.length]; out.push(p); const ids = split.get(ek(p, q)); if (ids) out.push(...(p < q ? ids : [...ids].reverse())); }
      faces.push(out); tags.push(this.tags[fi]);
    });
    this.faces = [...faces, ...newFaces]; this.tags = [...tags, ...newTags];
    return loopVerts;
  }

  /**
   * SHRINKWRAP: move every vertex onto the surface of `target` along a direction (default: its own normal, searching both ways up to `maxDistance`), then `offset` along the way it
   * moved from. Vertices that find nothing stay. Use it to lay a lamp outline, a badge or a trim strip onto a curved body, or to snap a rough cage onto a scanned shape.
   */
  shrinkwrap(target: BakeMesh | BakeMesh[], o: { direction?: Vec3; offset?: number; maxDistance?: number; only?: (v: Vec3, index: number) => boolean } = {}): this {
    const bvh = Bvh.fromMeshes(Array.isArray(target) ? target : [target]), max = o.maxDistance ?? 10;
    const nrm = o.direction ? null : vertexNormalsOf(this);
    this.verts = this.verts.map((p, i) => {
      if (o.only && !o.only(p, i)) return p;
      const d: Vec3 = o.direction ? norm3(o.direction) : nrm![i];
      const t1 = bvh.hit(p, d, 0, max), t2 = bvh.hit(p, mul(d, -1), 0, max);
      if (t1 === Infinity && t2 === Infinity) return p;
      const dir = t1 <= t2 ? d : mul(d, -1), t = Math.min(t1, t2);
      return add(add(p, mul(dir, t)), mul(dir, -(o.offset ?? 0)));
    });
    return this;
  }

  /**
   * PROPORTIONAL EDIT (soft selection): move the vertices near `centre` by `delta`, fading to nothing at `radius` (smoothstep by default; `falloff` can be any 1 -> 0 curve of the
   * normalised distance). Dent a panel, raise a bonnet bulge, pinch a nose.
   */
  pull(centre: Vec3, radius: number, delta: Vec3, falloff: (t: number) => number = (t) => 1 - t * t * (3 - 2 * t)): this {
    this.verts = this.verts.map((p) => { const d = Math.hypot(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]) / radius; return d >= 1 ? p : add(p, mul(delta, falloff(d))); });
    return this;
  }

  /** A copy that keeps only the faces for which `pick(centre, tag, index)` is true (vertices are renumbered). For clean-up after a late boolean: drop the sliver of a cutter that ended up outside the part. */
  keep(pick: (centre: Vec3, tag: number, index: number) => boolean): PolyMesh {
    const m = new PolyMesh(this.verts, this.faces.filter((_, i) => pick(this.faceCentre(i), this.tags[i], i)), this.tags.filter((_, i) => pick(this.faceCentre(i), this.tags[i], i)));
    return m.compact();
  }

  /** Add another mesh to this one (vertices, faces, tags and creases are copied; nothing is welded): merge many small parts, such as the teeth of a rail, into one. */
  append(other: PolyData & { tags?: number[]; crease?: Map<string, number> }): this {
    const base = this.verts.length;
    for (const v of other.verts) this.verts.push([...v] as Vec3);
    other.faces.forEach((f, i) => { this.faces.push(f.map((x) => x + base)); this.tags.push(other.tags ? other.tags[i] : 0); });
    if (other.crease) for (const [k, s] of other.crease) { const [a, b] = k.split('_').map(Number); this.crease.set(ek(a + base, b + base), s); }
    return this;
  }

  /** Make every face wind the same way as its neighbours (each shared edge is walked in opposite directions), then outwards when the mesh is closed. */
  orient(): this {
    const edgeFaces = new Map<string, number[]>();
    this.faces.forEach((f, fi) => { for (let i = 0; i < f.length; i++) { const k = ek(f[i], f[(i + 1) % f.length]); (edgeFaces.get(k) ?? edgeFaces.set(k, []).get(k)!).push(fi); } });
    const done = new Array<boolean>(this.faces.length).fill(false);
    const dirOf = (fi: number, p: number, q: number): boolean => { const f = this.faces[fi]; for (let i = 0; i < f.length; i++) if (f[i] === p && f[(i + 1) % f.length] === q) return true; return false; };
    for (let s = 0; s < this.faces.length; s++) {
      if (done[s]) continue;
      done[s] = true;
      const queue = [s];
      while (queue.length) {
        const fi = queue.pop()!, f = this.faces[fi];
        for (let i = 0; i < f.length; i++) {
          const p = f[i], q = f[(i + 1) % f.length];
          for (const g of edgeFaces.get(ek(p, q)) ?? []) {
            if (g === fi || done[g]) continue;
            if (dirOf(g, p, q)) this.faces[g].reverse();
            done[g] = true; queue.push(g);
          }
        }
      }
    }
    if (this.volume() < 0) this.flip();
    return this;
  }

  /** Drop vertices no face uses (and renumber), e.g. after a bevel replaced them. */
  compact(): this {
    const map = new Map<number, number>(), verts: Vec3[] = [];
    const id = (i: number) => { let j = map.get(i); if (j === undefined) { j = verts.push(this.verts[i]) - 1; map.set(i, j); } return j; };
    this.faces = this.faces.map((f) => f.map(id));
    const crease = new Map<string, number>();
    for (const [k, v] of this.crease) { const [a, b] = k.split('_').map(Number); if (map.has(a) && map.has(b)) crease.set(ek(map.get(a)!, map.get(b)!), v); }
    this.verts = verts; this.crease = crease;
    return this;
  }

  /** Edges (as [a, b] pairs) whose two faces meet at more than `angle` degrees: the hard edges of a model, for `bevel`. */
  sharpEdges(angle = 30): [number, number][] {
    const edgeFaces = new Map<string, number[]>(), out: [number, number][] = [];
    this.faces.forEach((f, fi) => { for (let i = 0; i < f.length; i++) { const k = ek(f[i], f[(i + 1) % f.length]); (edgeFaces.get(k) ?? edgeFaces.set(k, []).get(k)!).push(fi); } });
    const cosA = Math.cos((angle * Math.PI) / 180);
    for (const [k, fs] of edgeFaces) {
      if (fs.length !== 2) continue;
      const n0 = this.faceNormal(fs[0]), n1 = this.faceNormal(fs[1]);
      if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] < cosA) { const [a, b] = k.split('_').map(Number); out.push([a, b]); }
    }
    return out;
  }

  /**
   * BEVEL: replace each edge in `edges` by a strip of `segments` quads of width `width` (cells, measured along the faces on each side), with a round profile (`profile` 1 = circular
   * arc, 0 = flat chamfer). Works on closed manifold meshes and where only SOME edges at a vertex are bevelled (a vertex is split into one vertex per sector between bevelled edges,
   * and the corner is filled with a patch). `edges` can be `[a, b]` pairs, or leave it out to take every edge sharper than `angle` degrees (default 30), or `creased: true` to take every
   * creased edge (and clear those creases: the bevel replaces them). A vertex with only one bevelled edge is not split (the strip tapers to a point there). Returns the new strip faces.
   */
  bevel(width: number, o: { edges?: [number, number][]; angle?: number; creased?: boolean; segments?: number; profile?: number; tag?: number } = {}): number[] {
    const S = Math.max(1, Math.round(o.segments ?? 1)), prof = o.profile ?? 1;
    let picked: [number, number][];
    if (o.edges) picked = o.edges;
    else if (o.creased) { picked = []; for (const [k, v] of this.crease) if (v > 0) picked.push(k.split('_').map(Number) as [number, number]); }
    else picked = this.sharpEdges(o.angle ?? 30);
    const sel = new Set(picked.map(([a, b]) => ek(a, b)));
    const edgeFaces = new Map<string, number[]>();
    this.faces.forEach((f, fi) => { for (let i = 0; i < f.length; i++) { const k = ek(f[i], f[(i + 1) % f.length]); (edgeFaces.get(k) ?? edgeFaces.set(k, []).get(k)!).push(fi); } });
    for (const k of [...sel]) if ((edgeFaces.get(k) ?? []).length !== 2) sel.delete(k);
    if (!sel.size) return [];
    // the fan of faces round each vertex, split into sectors by the bevelled edges
    const faceAt = new Map<number, { f: number; i: number }[]>();
    this.faces.forEach((f, fi) => f.forEach((v, i) => (faceAt.get(v) ?? faceAt.set(v, []).get(v)!).push({ f: fi, i })));
    type Sector = { faces: number[]; edges: [number, number][]; pos: Vec3; id: number };
    const sectors = new Map<number, Sector[]>(), sectorOf = new Map<string, Sector>();
    const V0 = this.verts.map((p) => p);
    const inward = (fi: number, a: number, b: number): Vec3 => {       // in the plane of face fi, perpendicular to edge (a, b), pointing into the face
      const n = this.faceNormal(fi), e = sub3(V0[b], V0[a]);
      let d = norm3(cross3(n, e)), c = sub3(this.faceCentre(fi), lerp(V0[a], V0[b], 0.5));
      if (d[0] * c[0] + d[1] * c[1] + d[2] * c[2] < 0) d = mul(d, -1);
      return d;
    };
    for (const [v, list] of faceAt) {
      // walk the fan: from a face across its "next" edge (v, next) to the neighbour, until we are back
      const first = list[0], order: { f: number; prev: number; next: number }[] = [];
      let cur = first;
      for (let guard = 0; guard < list.length + 1; guard++) {
        const f = this.faces[cur.f], n = f.length;
        order.push({ f: cur.f, prev: f[(cur.i - 1 + n) % n], next: f[(cur.i + 1) % n] });
        const nextV = f[(cur.i + 1) % n], g = (edgeFaces.get(ek(v, nextV)) ?? []).find((x) => x !== cur.f);
        if (g === undefined) { order.length = 0; break; }
        const nx = (faceAt.get(v) ?? []).find((x) => x.f === g);
        if (!nx) { order.length = 0; break; }
        if (nx.f === first.f) break;
        cur = nx;
      }
      if (order.length !== list.length) continue;                        // an open fan (a border vertex) or a pinched one: leave it alone
      const isSel = order.map((x) => sel.has(ek(v, x.next)));            // the edge after face i
      const k = isSel.filter(Boolean).length;
      if (k < 2) continue;
      const start = isSel.findIndex(Boolean) + 1, secs: Sector[] = [];
      let acc: number[] = [], accEdges: [number, number][] = [];
      let lowerEdge: [number, number] = [v, order[(start - 1 + order.length) % order.length].next];
      for (let t = 0; t < order.length; t++) {
        const idx = (start + t) % order.length;
        acc.push(order[idx].f);
        if (isSel[idx]) {
          accEdges = [lowerEdge, [v, order[idx].next]];
          const dirs: Vec3[] = [inward(acc[0], v, lowerEdge[1]), inward(acc[acc.length - 1], v, order[idx].next)];
          const sum = add(dirs[0], dirs[1]), l2 = sum[0] * sum[0] + sum[1] * sum[1] + sum[2] * sum[2];
          let off: Vec3 = l2 < 1e-6 ? mul(dirs[0], width) : mul(sum, (2 / l2) * width);
          const ol = Math.hypot(off[0], off[1], off[2]); if (ol > 3 * width) off = mul(off, (3 * width) / ol);
          const sec: Sector = { faces: acc, edges: accEdges, pos: add(V0[v], off), id: secs.length };
          secs.push(sec);
          for (const fi of acc) sectorOf.set(v + '_' + fi, sec);
          acc = []; lowerEdge = [v, order[idx].next];
        }
      }
      sectors.set(v, secs);
    }
    // new vertices: one per sector
    const nvOf = new Map<Sector, number>();
    for (const secs of sectors.values()) for (const sec of secs) nvOf.set(sec, this.verts.push(sec.pos) - 1);
    const pointOf = (v: number, fi: number): number => { const sec = sectorOf.get(v + '_' + fi); return sec ? nvOf.get(sec)! : v; };
    // arcs between two sectors of one vertex (shared by every edge that joins them)
    const arcs = new Map<string, number[]>();
    const arcBetween = (v: number, a: Sector | undefined, b: Sector | undefined): number[] => {
      if (!a || !b || a === b) { const p = a ? nvOf.get(a)! : v; return Array.from({ length: S + 1 }, () => p); }
      const lo = a.id < b.id ? a : b, hi = lo === a ? b : a, key = v + '|' + lo.id + '|' + hi.id;
      let pts = arcs.get(key);
      if (!pts) {
        const A = this.verts[nvOf.get(lo)!], B = this.verts[nvOf.get(hi)!], C = lerp(lerp(A, B, 0.5), V0[v], prof);
        pts = [nvOf.get(lo)!];
        for (let j = 1; j < S; j++) { const t = j / S, w0 = (1 - t) * (1 - t), w1 = 2 * t * (1 - t), w2 = t * t; pts.push(this.verts.push([A[0] * w0 + C[0] * w1 + B[0] * w2, A[1] * w0 + C[1] * w1 + B[1] * w2, A[2] * w0 + C[2] * w1 + B[2] * w2]) - 1); }
        pts.push(nvOf.get(hi)!);
        arcs.set(key, pts);
      }
      return lo === a ? pts : [...pts].reverse();
    };
    // the strips along the bevelled edges
    const stripFaces: number[][] = [], stripTags: number[] = [];
    for (const k of sel) {
      const [a, b] = k.split('_').map(Number), [f1, f2] = edgeFaces.get(k)!;
      const pa = arcBetween(a, sectorOf.get(a + '_' + f1), sectorOf.get(a + '_' + f2)), pb = arcBetween(b, sectorOf.get(b + '_' + f1), sectorOf.get(b + '_' + f2));
      for (let j = 0; j < S; j++) { stripFaces.push([pb[j], pa[j], pa[j + 1], pb[j + 1]]); stripTags.push(o.tag ?? this.tags[f1]); }
    }
    // the corner patches: where three or more sectors meet, the arcs between them close into a polygon
    const cornerFaces: number[][] = [], cornerTags: number[] = [];
    for (const [v, secs] of sectors) {
      if (secs.length < 3) continue;
      // order the sectors round the vertex: each sector's upper edge leads to the next sector, the one whose lower edge is that edge
      const poly: number[] = [];
      for (let i = 0; i < secs.length; i++) { const a = secs[i], b = secs[(i + 1) % secs.length], arc = arcBetween(v, a, b); poly.push(...arc.slice(0, -1)); }
      cornerFaces.push(poly); cornerTags.push(this.tags[secs[0].faces[0]]);
    }
    // the faces themselves move to their sector's vertex
    this.faces = this.faces.map((f, fi) => f.map((v) => pointOf(v, fi)));
    // creases of the edges that stay are renamed; the bevelled ones are gone
    const crease = new Map<string, number>();
    for (const [k, val] of this.crease) {
      if (sel.has(k)) continue;
      const [p, q] = k.split('_').map(Number), fs = edgeFaces.get(k);
      if (!fs) continue;
      crease.set(ek(pointOf(p, fs[0]), pointOf(q, fs[0])), val);
    }
    const first = this.faces.length;
    for (let i = 0; i < stripFaces.length; i++) { const f = dedupe(stripFaces[i]); if (f.length >= 3) { this.faces.push(f); this.tags.push(stripTags[i]); } }
    for (let i = 0; i < cornerFaces.length; i++) { const f = dedupe(cornerFaces[i]); if (f.length >= 3) { this.faces.push(f); this.tags.push(cornerTags[i]); } }
    this.crease = crease;
    this.orient();
    this.compact();
    return Array.from({ length: this.faces.length - first }, (_, i) => first + i);
  }

  /** Move every vertex for which `pick(position)` is true through `move`. */
  warp(move: (p: Vec3) => Vec3): this { this.verts = this.verts.map((p) => move(p)); return this; }

  /** Add the mirror image across x = 0 (the +x half is mirrored to -x); vertices closer than `weld` to the plane are shared, so a half body becomes one closed mesh. */
  mirrorX(weld = 1e-4): this {
    const map: number[] = [], n = this.verts.length;
    for (let i = 0; i < n; i++) {
      const v = this.verts[i];
      if (Math.abs(v[0]) <= weld) { map.push(i); this.verts[i] = [0, v[1], v[2]]; } else map.push(this.verts.push([-v[0], v[1], v[2]]) - 1);
    }
    const nf = this.faces.length;
    for (let fi = 0; fi < nf; fi++) { const f = this.faces[fi].map((i) => map[i]).reverse(); this.faces.push(f); this.tags.push(this.tags[fi]); }
    for (const [k, s] of [...this.crease]) { const [a, b] = k.split('_').map(Number); if (map[a] !== a || map[b] !== b) this.setCrease(map[a], map[b], s); }
    return this;
  }

  /** Catmull-Clark subdivision, `levels` times, with semi-sharp creases (OpenSubdiv rules: a crease of sharpness s is sharp for s levels). Every face becomes quads. */
  subdivide(levels = 1): this {
    for (let l = 0; l < levels; l++) this.subdivideOnce();
    return this;
  }

  private subdivideOnce(): void {
    const V = this.verts, F = this.faces;
    const fp = F.map((f) => avg(f.map((i) => V[i])));
    // edges and the faces beside them
    const edges = new Map<string, { a: number; b: number; f: number[] }>();
    F.forEach((f, fi) => { for (let i = 0; i < f.length; i++) { const a = f[i], b = f[(i + 1) % f.length], k = ek(a, b), e = edges.get(k); if (e) e.f.push(fi); else edges.set(k, { a, b, f: [fi] }); } });
    const sharp = (k: string, e: { f: number[] }): number => (e.f.length !== 2 ? Infinity : this.crease.get(k) ?? 0);
    const newV: Vec3[] = V.map((p) => p);                 // filled below
    const epIndex = new Map<string, number>(), out: Vec3[] = [];
    // vertex neighbourhoods
    const inc: { k: string; other: number }[][] = V.map(() => []);
    const vfaces: number[][] = V.map(() => []);
    for (const [k, e] of edges) { inc[e.a].push({ k, other: e.b }); inc[e.b].push({ k, other: e.a }); }
    F.forEach((f, fi) => { for (const i of f) vfaces[i].push(fi); });
    // new positions of the old vertices
    for (let v = 0; v < V.length; v++) {
      const P = V[v], n = inc[v].length;
      if (n === 0) continue;
      const Fa = avg(vfaces[v].map((fi) => fp[fi])), R = avg(inc[v].map(({ other }) => lerp(P, V[other], 0.5)));
      const smooth = mul(add(add(Fa, mul(R, 2)), mul(P, n - 3)), 1 / n);
      const sh = inc[v].map((x) => ({ ...x, s: sharp(x.k, edges.get(x.k)!) })).filter((x) => x.s > 0);
      let result = smooth;
      if (sh.length >= 3) result = lerp(smooth, P, Math.min(1, sh.reduce((a, x) => a + Math.min(1, x.s), 0) / sh.length));
      else if (sh.length === 2) { const crease = mul(add(add(mul(P, 6), V[sh[0].other]), V[sh[1].other]), 1 / 8); result = lerp(smooth, crease, Math.min(1, (Math.min(1, sh[0].s) + Math.min(1, sh[1].s)) / 2)); }
      newV[v] = result;
    }
    out.push(...newV);
    const faceBase = out.length;
    for (const p of fp) out.push(p);
    for (const [k, e] of edges) {
      const s = sharp(k, e), a = V[e.a], b = V[e.b], mid = lerp(a, b, 0.5);
      let p = mid;
      if (s < 1 && e.f.length === 2) { const smoothP = mul(add(add(a, b), add(fp[e.f[0]], fp[e.f[1]])), 0.25); p = lerp(smoothP, mid, Math.min(1, s)); }
      epIndex.set(k, out.push(p) - 1);
    }
    const faces: number[][] = [], tags: number[] = [];
    F.forEach((f, fi) => {
      for (let i = 0; i < f.length; i++) {
        const cur = f[i], nxt = f[(i + 1) % f.length], prv = f[(i - 1 + f.length) % f.length];
        tags.push(this.tags[fi]);
        faces.push([cur, epIndex.get(ek(cur, nxt))!, faceBase + fi, epIndex.get(ek(prv, cur))!]);
      }
    });
    const crease = new Map<string, number>();
    for (const [k, e] of edges) {
      const s = this.crease.get(k) ?? 0;
      if (s > 1) { const m = epIndex.get(k)!; crease.set(ek(e.a, m), s - 1); crease.set(ek(m, e.b), s - 1); }
    }
    this.verts = out; this.faces = faces; this.tags = tags; this.crease = crease;
  }

  /** Only the faces of group `tag`, with their vertices renumbered: one part (a material) of the model. */
  part(tag: number): PolyData {
    const map = new Map<number, number>(), verts: Vec3[] = [], faces: number[][] = [];
    this.faces.forEach((f, fi) => { if (this.tags[fi] !== tag) return; faces.push(f.map((i) => { let j = map.get(i); if (j === undefined) { j = verts.push([...this.verts[i]] as Vec3) - 1; map.set(i, j); } return j; })); });
    return { verts, faces };
  }

  /** The vertices and faces for `LowPoly.mesh`. */
  toMesh(): PolyData { return { verts: this.verts.map((v) => [...v] as Vec3), faces: this.faces.map((f) => [...f]) }; }

  /** Axis aligned bounds, for sanity checks. */
  bounds(): { min: Vec3; max: Vec3 } {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const v of this.verts) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], v[k]); max[k] = Math.max(max[k], v[k]); }
    return { min, max };
  }
}

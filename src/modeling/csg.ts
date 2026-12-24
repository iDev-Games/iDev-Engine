import type { Vec3 } from './model';

/**
 * Solid booleans on closed triangle meshes (union, subtract, intersect), by BSP trees (the csg.js algorithm). It works on polygons: every input face keeps a
 * `tag` (which part / colour it came from), faces are split where the other solid cuts them, and the result is a list of convex polygons with their tags.
 * Cost grows quickly with face count (a 20,000 triangle body takes seconds; keep operands to a few thousand triangles: a wall, a window block, a rock).
 * Both solids must be CLOSED (watertight) and wound outwards, or the inside/outside decisions are wrong.
 */
export interface CsgPolygon { pts: Vec3[]; tag: number }

const EPS = 1e-5;
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

class Plane {
  constructor(public n: Vec3, public w: number) {}
  static from(a: Vec3, b: Vec3, c: Vec3): Plane | null {
    const n = cross(sub(b, a), sub(c, a)), l = Math.hypot(n[0], n[1], n[2]);
    if (l < 1e-12) return null;
    const u: Vec3 = [n[0] / l, n[1] / l, n[2] / l];
    return new Plane(u, dot(u, a));
  }
  flip() { this.n = [-this.n[0], -this.n[1], -this.n[2]]; this.w = -this.w; }
  clone() { return new Plane([...this.n] as Vec3, this.w); }
  /** Split `poly` by this plane into the four lists. */
  split(poly: Poly, coplanarFront: Poly[], coplanarBack: Poly[], front: Poly[], back: Poly[]) {
    const COPLANAR = 0, FRONT = 1, BACK = 2, SPANNING = 3;
    let type = 0;
    const types: number[] = [];
    for (const p of poly.pts) {
      const t = dot(this.n, p) - this.w, ty = t < -EPS ? BACK : t > EPS ? FRONT : COPLANAR;
      type |= ty; types.push(ty);
    }
    if (type === COPLANAR) { (dot(this.n, poly.plane.n) > 0 ? coplanarFront : coplanarBack).push(poly); return; }
    if (type === FRONT) { front.push(poly); return; }
    if (type === BACK) { back.push(poly); return; }
    const f: Vec3[] = [], b: Vec3[] = [];
    for (let i = 0; i < poly.pts.length; i++) {
      const j = (i + 1) % poly.pts.length, ti = types[i], tj = types[j], vi = poly.pts[i], vj = poly.pts[j];
      if (ti !== BACK) f.push(vi);
      if (ti !== FRONT) b.push(vi);
      if ((ti | tj) === SPANNING) {
        const t = (this.w - dot(this.n, vi)) / dot(this.n, sub(vj, vi)), v = lerp(vi, vj, t);
        f.push(v); b.push(v);
      }
    }
    if (f.length >= 3) front.push(new Poly(f, poly.tag, poly.plane));
    if (b.length >= 3) back.push(new Poly(b, poly.tag, poly.plane));
  }
}

class Poly {
  plane: Plane;
  constructor(public pts: Vec3[], public tag: number, plane?: Plane) {
    this.plane = plane ?? Plane.from(pts[0], pts[1], pts[2]) ?? new Plane([0, 1, 0], 0);
  }
  flip() { this.pts.reverse(); this.plane.flip(); }
  clone() { return new Poly(this.pts.map((p) => [...p] as Vec3), this.tag, this.plane.clone()); }
}

class Node {
  plane: Plane | null = null;
  front: Node | null = null;
  back: Node | null = null;
  polys: Poly[] = [];
  constructor(polys?: Poly[]) { if (polys) this.build(polys); }
  clone(): Node {
    const n = new Node();
    n.plane = this.plane?.clone() ?? null; n.front = this.front?.clone() ?? null; n.back = this.back?.clone() ?? null; n.polys = this.polys.map((p) => p.clone());
    return n;
  }
  invert() {
    for (const p of this.polys) p.flip();
    this.plane?.flip();
    this.front?.invert(); this.back?.invert();
    const t = this.front; this.front = this.back; this.back = t;
  }
  clipPolys(polys: Poly[]): Poly[] {
    if (!this.plane) return polys.slice();
    let front: Poly[] = [], back: Poly[] = [];
    for (const p of polys) this.plane.split(p, front, back, front, back);
    front = this.front ? this.front.clipPolys(front) : front;
    back = this.back ? this.back.clipPolys(back) : [];
    return front.concat(back);
  }
  clipTo(bsp: Node) {
    this.polys = bsp.clipPolys(this.polys);
    this.front?.clipTo(bsp); this.back?.clipTo(bsp);
  }
  all(): Poly[] {
    let r = this.polys.slice();
    if (this.front) r = r.concat(this.front.all());
    if (this.back) r = r.concat(this.back.all());
    return r;
  }
  build(polys: Poly[]) {
    if (!polys.length) return;
    if (!this.plane) this.plane = polys[0].plane.clone();
    const front: Poly[] = [], back: Poly[] = [];
    for (const p of polys) this.plane.split(p, this.polys, this.polys, front, back);
    if (front.length) { if (!this.front) this.front = new Node(); this.front.build(front); }
    if (back.length) { if (!this.back) this.back = new Node(); this.back.build(back); }
  }
}

export type CsgOp = 'union' | 'subtract' | 'intersect';

/** Combine two solids (lists of polygons, each polygon a convex list of points wound counter-clockwise from outside). The result's faces keep the tag of the solid they came from. */
export function csg(a: CsgPolygon[], b: CsgPolygon[], op: CsgOp): CsgPolygon[] {
  const mk = (l: CsgPolygon[]) => l.filter((p) => p.pts.length >= 3).map((p) => new Poly(p.pts.map((v) => [...v] as Vec3), p.tag));
  const A = new Node(mk(a)), B = new Node(mk(b));
  if (op === 'union') {
    A.clipTo(B); B.clipTo(A); B.invert(); B.clipTo(A); B.invert(); A.build(B.all());
  } else if (op === 'subtract') {
    A.invert(); A.clipTo(B); B.clipTo(A); B.invert(); B.clipTo(A); B.invert(); A.build(B.all()); A.invert();
  } else {
    A.invert(); B.clipTo(A); B.invert(); A.clipTo(B); B.clipTo(A); A.build(B.all()); A.invert();
  }
  return A.all().map((p) => ({ pts: p.pts, tag: p.tag }));
}

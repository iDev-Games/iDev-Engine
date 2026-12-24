import type { Vec3 } from './model';

/**
 * Shape tools for ring cages (`LowPoly.rings` lofts): turn a flat end face into cells, put a ring exactly where you need one, cover a polygon with cells,
 * push a surface out of a cutter. Pure functions on `Vec3[][]` (rings of points), Node-safe, no GPU.
 */

const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const centroid = (r: Vec3[]): Vec3 => [r.reduce((s, p) => s + p[0], 0) / r.length, r.reduce((s, p) => s + p[1], 0) / r.length, r.reduce((s, p) => s + p[2], 0) / r.length];

/**
 * CAPS AS CELLS. A loft closes its ends with a fan that nothing can address (no panel, opening, patch or hinge can use it). `capRings` appends `steps`
 * rings that shrink the end ring towards `toward` (default its centroid; give a point lower on the face to make the cells fan out from there), the last
 * one collapsed to that point, so the flat face is `steps` rows of cells: `opening`, `detach`, `panel`, `patch` and `decal` all work on them. The cap stops
 * being a separate fan: make the part with `openStart` / `openEnd` set for the end you capped this way. Call it AFTER `subdivideRings` (the cap is flat).
 */
export function capRings(rings: Vec3[][], end: 'start' | 'end', o: { steps?: number; toward?: Vec3 } = {}): Vec3[][] {
  const steps = Math.max(1, Math.round(o.steps ?? 3));
  const ring = end === 'end' ? rings[rings.length - 1] : rings[0], to = o.toward ?? centroid(ring);
  const extra: Vec3[][] = [];
  for (let j = 1; j <= steps; j++) { const s = j / steps; extra.push(ring.map((p) => mix(p, to, s))); }
  return end === 'end' ? [...rings, ...extra] : [...extra.reverse(), ...rings];
}

/**
 * RINGS WHERE YOU NEED THEM. `insertRings(rings, 'z', [1.62, -0.55])` makes sure there is a ring at each coordinate (along the axis the rings progress
 * on; 'x' | 'y' | 'z', or omit to use the one the ring centres move most along): a new ring is a cubic (Catmull-Rom through the neighbours, with the real
 * spacing) of the surrounding rings, so an inserted ring lies on the same smooth surface and changes nothing you can see. Values within `tol` of an
 * existing ring reuse it. Returns the new rings and the index of each requested value (`k` for `opening`, `detach`, `panel`).
 */
export function insertRings(rings: Vec3[][], axis: 'x' | 'y' | 'z' | undefined, values: number[], o: { tol?: number } = {}): { rings: Vec3[][]; index: number[] } {
  const ax = axis ?? ((): 'x' | 'y' | 'z' => {
    const c0 = centroid(rings[0]), c1 = centroid(rings[rings.length - 1]);
    const d = [Math.abs(c1[0] - c0[0]), Math.abs(c1[1] - c0[1]), Math.abs(c1[2] - c0[2])];
    return d[2] >= d[0] && d[2] >= d[1] ? 'z' : d[1] >= d[0] ? 'y' : 'x';
  })();
  const a = { x: 0, y: 1, z: 2 }[ax], tol = o.tol ?? 1e-3;
  let list = rings.map((r) => r.map((p) => [...p] as Vec3));
  const pos = (r: Vec3[]) => centroid(r)[a];
  const index: number[] = [];
  const asc = pos(list[list.length - 1]) > pos(list[0]);
  for (const v of values) {
    const ps = list.map(pos);
    let hit = ps.findIndex((p) => Math.abs(p - v) <= tol);
    if (hit < 0) {
      let k = -1;
      for (let i = 0; i + 1 < ps.length; i++) if (asc ? v > ps[i] && v < ps[i + 1] : v < ps[i] && v > ps[i + 1]) { k = i; break; }
      if (k < 0) throw new Error(`insertRings: ${v} is outside the rings (${ps[0].toFixed(2)} .. ${ps[ps.length - 1].toFixed(2)})`);
      const t = (v - ps[k]) / (ps[k + 1] - ps[k]), n = list[k].length;
      const p0 = list[Math.max(0, k - 1)], p1 = list[k], p2 = list[k + 1], p3 = list[Math.min(list.length - 1, k + 2)];
      const x0 = ps[Math.max(0, k - 1)], x1 = ps[k], x2 = ps[k + 1], x3 = ps[Math.min(list.length - 1, k + 2)];
      const h = x2 - x1, t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      const ring: Vec3[] = [];
      for (let i = 0; i < n; i++) {
        const pt: Vec3 = [0, 0, 0];
        for (let c = 0; c < 3; c++) {
          // tangents from the neighbours with their real spacing (one-sided at the ends)
          const m1 = k > 0 ? (p2[i][c] - p0[i][c]) / ((x2 - x0) || 1) : (p2[i][c] - p1[i][c]) / (h || 1);
          const m2 = k + 2 < list.length ? (p3[i][c] - p1[i][c]) / ((x3 - x1) || 1) : (p2[i][c] - p1[i][c]) / (h || 1);
          pt[c] = h00 * p1[i][c] + h10 * h * m1 + h01 * p2[i][c] + h11 * h * m2;
        }
        pt[a] = p1[i][a] + (p2[i][a] - p1[i][a]) * t;                      // exactly on the requested plane when the rings are planar
        ring.push(pt);
      }
      list = [...list.slice(0, k + 1), ring, ...list.slice(k + 1)];
      hit = k + 1;
    }
    index.push(hit);
  }
  // the earlier indices shift when later rings were inserted before them: recompute from positions
  const ps = list.map(pos);
  return { rings: list, index: values.map((v) => ps.findIndex((p) => Math.abs(p - v) <= tol)) };
}

/**
 * POLYGONS ON A LOFT'S GRID. `cellsInPolygon([[k, i], ...])` returns a predicate `(k, i) => boolean` for `cut` (opening / detach): true for the cells whose
 * 3 x 3 sample points are mostly inside the polygon given in fractional ring / point coordinates (wrap-around in `i` is not handled: keep i inside 0..n).
 * `polygonBounds` gives the whole-number k and i ranges that contain it. (Cells are whole: for an exact edge lay a `patch` over the stepped cut.)
 */
export function cellsInPolygon(poly: [number, number][]): (k: number, i: number) => boolean {
  const inside = (k: number, i: number) => {
    let ins = false;
    for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
      const [ka, ia] = poly[a], [kb, ib] = poly[b];
      if (ia > i !== ib > i && k < ((kb - ka) * (i - ia)) / (ib - ia) + ka) ins = !ins;
    }
    return ins;
  };
  return (k, i) => {
    let n = 0;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (inside(k + (a + 0.5) / 3, i + (b + 0.5) / 3)) n++;
    return n >= 5;
  };
}
export function polygonBounds(poly: [number, number][]): { k: [number, number]; i: [number, number] } {
  const ks = poly.map((p) => p[0]), is = poly.map((p) => p[1]);
  return { k: [Math.floor(Math.min(...ks)), Math.ceil(Math.max(...ks))], i: [Math.floor(Math.min(...is)), Math.ceil(Math.max(...is))] };
}

/** A solid to push a surface out of. Cylinders run along `axis` through the point `center` (its two other coordinates, in x/y/z order: axis 'x' -> [y, z]); a `range` limits them along the axis. */
export type Cutter =
  | { shape: 'cylinder'; axis: 'x' | 'y' | 'z'; center: [number, number]; radius: number; range?: [number, number] }
  | { shape: 'sphere'; center: Vec3; radius: number }
  | { shape: 'box'; min: Vec3; max: Vec3 };

/**
 * CARVE: every point of the rings that is inside the cutter is moved out to the cutter's surface (along the line from the cutter's axis / centre, for a box to
 * the nearest face), plus `margin`. It is a deformation, not a boolean: no cells are added or removed, so give it enough rings and points near the cutter
 * (`insertRings`) for the edge to be smooth. It is how a wheel arch, a dent from a sphere or a scooped hollow is made without hand-lifting profile points.
 * (For a true solid boolean on closed meshes see `LowPoly.boolean`.) `only` limits it to the points for which it returns true (one side of a car).
 */
export function carveRings(rings: Vec3[][], cutter: Cutter, o: { margin?: number; only?: (p: Vec3, k: number, i: number) => boolean } = {}): Vec3[][] {
  const m = o.margin ?? 0;
  const out = rings.map((r, k) => r.map((p, i): Vec3 => {
    if (o.only && !o.only(p, k, i)) return p;
    if (cutter.shape === 'sphere') {
      const d: Vec3 = [p[0] - cutter.center[0], p[1] - cutter.center[1], p[2] - cutter.center[2]], l = Math.hypot(d[0], d[1], d[2]);
      if (l >= cutter.radius || l < 1e-9) return p;
      const s = (cutter.radius + m) / l;
      return [cutter.center[0] + d[0] * s, cutter.center[1] + d[1] * s, cutter.center[2] + d[2] * s];
    }
    if (cutter.shape === 'cylinder') {
      const ia = { x: 0, y: 1, z: 2 }[cutter.axis], o1 = (ia + 1) % 3, o2 = (ia + 2) % 3;
      if (cutter.range && (p[ia] < cutter.range[0] || p[ia] > cutter.range[1])) return p;
      const d1 = p[o1] - cutter.center[0], d2 = p[o2] - cutter.center[1], l = Math.hypot(d1, d2);
      if (l >= cutter.radius || l < 1e-9) return p;
      const s = (cutter.radius + m) / l, q: Vec3 = [p[0], p[1], p[2]];
      q[o1] = cutter.center[0] + d1 * s; q[o2] = cutter.center[1] + d2 * s;
      return q;
    }
    for (let c = 0; c < 3; c++) if (p[c] <= cutter.min[c] || p[c] >= cutter.max[c]) return p;
    // inside the box: out through the nearest face
    let best = 0, bd = Infinity, side = 1;
    for (let c = 0; c < 3; c++) { const dl = p[c] - cutter.min[c], dh = cutter.max[c] - p[c]; if (dl < bd) { bd = dl; best = c; side = -1; } if (dh < bd) { bd = dh; best = c; side = 1; } }
    const q: Vec3 = [p[0], p[1], p[2]];
    q[best] = side < 0 ? cutter.min[best] - m : cutter.max[best] + m;
    return q;
  }));
  return out;
}

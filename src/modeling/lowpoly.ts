import { csg, type CsgOp, type CsgPolygon } from './csg';
import { cellsInPolygon, polygonBounds } from './shapeTools';
import { freeMesh, loftMesh, smoothNormals, type Blend, type JointDef, type Part, type Pattern, type Vec3 } from './model';
import type { DecalTexture } from './decals';
import { rng } from '../foliage/noise';

/**
 * Low-poly modelling by placing vertices. A body part is a stack of cross SECTIONS (a height, a half width, a half depth, an optional centre
 * offset and optional per-point bumps); each section becomes a ring of vertices and the rings are stitched into flat-shaded facets (see
 * `Part.shape = 'loft'`). Everything is authored in WORLD rest-pose coordinates (+Y up, +Z forward, 1 unit = 0.5 m); the helper subtracts the
 * pivot of the joint a part is bound to. Nothing here needs a browser, so models can be generated and checked in Node.
 */
export interface Section {
  /** Height of this section (world Y). */
  y: number;
  /** Half width (X) and half depth (Z) of the flat sides. `d` defaults to `w`. */
  w: number;
  d?: number;
  /** Centre of the section (default 0, 0): lean a limb, push a foot forward. */
  x?: number;
  z?: number;
  /** One multiplier per ring point (angle order: starts at the front, runs towards +X) to push single vertices in or out (pecs, brow, calf). */
  bump?: number[];
}

export interface PartOptions {
  color: number;
  /** Skinning: pull this part's vertices towards other joints (see `Part.blend`): `blend: [{ to: 'armL_l', rings: [2, 4] }]` on an upper-arm loft makes its rings 2..4 ramp onto the forearm joint. */
  blend?: Blend[];
  /** loft: intended creases (final ring / point indices): the smoothness lint ignores wobbles next to them (`sharpIndices` maps the lists you gave `subdivideRings`). */
  creases?: { rings?: number[]; points?: number[] };
  /** Points per ring (4 = a box, 8 = chamfered, 10+ = rounder). Default 8. */
  n?: number;
  /** 0.5 (default) puts a flat facet at the front; 0 puts a vertex there. */
  offset?: number;
  mirrorTo?: string;
  rough?: number;
  metal?: number;
  pattern?: Pattern;
  team?: boolean;
  smooth?: boolean;
  /** With `smooth`: edges sharper than this many degrees stay creased (default 40). */
  creaseAngle?: number;
  openStart?: boolean;
  openEnd?: boolean;
  variant?: number;
  physics?: boolean;
  /**
   * WELDING across a joint: one continuous skin that bends. Each entry says that between the heights `from` and `until` (world y; `from` is where the skin is still fully on the part's own joint)
   * the vertices ramp onto joint `to` (and onto `mirrorTo` for the mirrored copy), so a whole arm or leg is ONE loft with no seam at the elbow or the knee. It becomes a `blend` on ring indices
   * (smoothstep), so it bends in the GPU renderers that skin (the inspector, the crowd) and stays rigid in the CPU rig of `meshesFromModel`. Up to three entries.
   */
  bend?: { to: string; mirrorTo?: string; from: number; until: number }[];
  /**
   * For things a character HOLDS (a shield, a bow): author the points in world rest-pose coordinates as usual, then say where they live in the
   * joint's own frame. `anchor` is a world point of the item (its centre or grip), `at` is where that point sits relative to the joint pivot, and
   * `rot` is the Euler rotation (radians) from the authored frame into the joint's frame. The item then follows the joint through every
   * animation clip instead of sticking out in the rest-pose orientation.
   */
  held?: { anchor: Vec3; at: Vec3; rot: Vec3 };
  /** `box` only: chamfer every edge by this much (cells), so props get soft edges without extra parts (needs `bevel` < half of the smallest side / 2). */
  bevel?: number;
}

/**
 * Per-point multipliers that turn a ring of `n` points into a rounded rectangle (a superellipse of exponent `p`: 2 = ellipse, 4 = soft square)
 * with the same extents. Use it for the cross sections of boxy things (a skirt that must contain two thighs, a torso, a crate).
 */
export function rounded(n: number, p = 4, offset = 0.5): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = ((i + offset) / n) * Math.PI * 2;
    out.push(1 / Math.pow(Math.pow(Math.abs(Math.sin(a)), p) + Math.pow(Math.abs(Math.cos(a)), p), 1 / p));
  }
  return out;
}

/**
 * A closed ring in the XY plane at depth `z` (rings that run along the LENGTH of a car, a boat, a wing): give the RIGHT half of the profile
 * from the bottom centre up to the top centre (first and last point on x = 0); the left half is mirrored. Feed the rings to `LowPoly.rings`.
 */
export function ringZ(z: number, half: [number, number][]): Vec3[] {
  const pts: Vec3[] = half.map(([x, y]) => [x, y, z] as Vec3);
  for (let i = half.length - 2; i >= 1; i--) pts.push([-half[i][0], half[i][1], z]);
  return pts;
}

/** A circle (or a star: pass one radius per point) in the YZ plane at position `x` along an axle: tyres, rims, pipes, columns lying on their side. */
export function ringX(x: number, cy: number, cz: number, r: number | number[], n = 12): Vec3[] {
  const pts: Vec3[] = [];
  const count = Array.isArray(r) ? r.length : n;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2, rad = Array.isArray(r) ? r[i] : r;
    pts.push([x, cy + rad * Math.cos(a), cz + rad * Math.sin(a)]);
  }
  return pts;
}

/** The points of one section in world space. With `offset` 0.5 the flat sides sit exactly at +-w and +-d (for n = 4 or 8). */
export function ringPoints(s: Section, n = 8, offset = 0.5): Vec3[] {
  const d = s.d ?? s.w, cx = s.x ?? 0, cz = s.z ?? 0, k = 1 / Math.cos(Math.PI / n);
  const out: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const a = ((i + offset) / n) * Math.PI * 2, b = s.bump?.[i] ?? 1;
    out.push([cx + s.w * Math.sin(a) * k * b, s.y, cz + d * Math.cos(a) * k * b]);
  }
  return out;
}

export interface SubdivideOptions {
  /** Passes round each ring (every pass doubles the points of a ring; the original points keep their place at even indices). Default 1. */
  across?: number;
  /** Passes along the stack of rings (doubles the number of rings; originals stay at even indices). Default 1. */
  along?: number;
  /** Ring point indices that are CREASES (a sharp edge runs along the whole length through them): shoulder lines, sills, the lip of an arch. */
  sharpAcross?: number[];
  /** Ring (station) indices that are creases: the tip of a nose, the edge of a wheel arch, a place where the shape jumps. */
  sharpAlong?: number[];
}

/**
 * Smooth a coarse cage of rings into a finer surface: INTERPOLATING subdivision (four-point scheme), so every original vertex stays exactly where
 * you put it and only new vertices are added between them, on a smooth curve. Edges next to a crease stay straight. Rings run round (closed) and
 * along (open, with the real spacing between rings taken into account). Use a handful of control rings and let this make the curvature: that is
 * how a few dozen placed vertices become a car body. The original ring `k` becomes ring `k * 2^along` and point `i` becomes `i * 2^across`,
 * so panels and crease lists stay easy to translate (`panel` ranges just scale).
 */
export function subdivideRings(rings: Vec3[][], o: SubdivideOptions = {}): Vec3[][] {
  let R = rings.map((r) => r.map((p) => [...p] as Vec3));
  let sa = new Set(o.sharpAcross ?? []), sl = new Set(o.sharpAlong ?? []);
  const mix = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s];
  for (let pass = 0; pass < (o.across ?? 1); pass++) {
    R = R.map((ring) => {
      const n = ring.length, out: Vec3[] = [];
      for (let i = 0; i < n; i++) {
        const p0 = ring[i], p1 = ring[(i + 1) % n];
        out.push(p0);
        if (sa.has(i) || sa.has((i + 1) % n)) { out.push(mix(p0, p1, 0.5)); continue; }
        const pm = ring[(i - 1 + n) % n], p2 = ring[(i + 2) % n];
        out.push([0, 1, 2].map((k) => (9 * (p0[k] + p1[k]) - pm[k] - p2[k]) / 16) as Vec3);
      }
      return out;
    });
    sa = new Set([...sa].map((i) => i * 2));
  }
  for (let pass = 0; pass < (o.along ?? 1); pass++) {
    const m = R.length, n = R[0].length, out: Vec3[][] = [];
    const zs = R.map((r) => r[0][2]);          // only used for the spacing of the stations: the stack runs along z
    for (let k = 0; k < m; k++) {
      out.push(R[k]);
      if (k + 1 >= m) break;
      const ring: Vec3[] = [];
      // the four stations of the stencil; a crease (or the end of the stack) never lets the stencil reach across it: the far neighbour is the mirror image of the near one
      const reflect = (c: number, o: number) => ({ z: 2 * zs[c] - zs[o], p: (j: number): Vec3 => [2 * R[c][j][0] - R[o][j][0], 2 * R[c][j][1] - R[o][j][1], 2 * R[c][j][2] - R[o][j][2]] });
      const before = k === 0 || sl.has(k) ? reflect(k, k + 1) : { z: zs[k - 1], p: (j: number) => R[k - 1][j] };
      const after = k + 2 >= m || sl.has(k + 1) ? reflect(k + 1, k) : { z: zs[k + 2], p: (j: number) => R[k + 2][j] };
      const zz = [before.z, zs[k], zs[k + 1], after.z], zq = (zs[k] + zs[k + 1]) / 2;
      const w = zz.map((za, ai) => zz.reduce((p, zb, bi) => (bi === ai ? p : (p * (zq - zb)) / (za - zb)), 1));
      for (let j = 0; j < n; j++) {
        const pts = [before.p(j), R[k][j], R[k + 1][j], after.p(j)];
        // limiter: a cubic through unevenly spaced rings can overshoot; keep the new vertex within a quarter of the gap of its two neighbours
        ring.push([0, 1, 2].map((c) => { const v = pts.reduce((s, pt, q) => s + w[q] * pt[c], 0), lo = Math.min(R[k][j][c], R[k + 1][j][c]), hi = Math.max(R[k][j][c], R[k + 1][j][c]), d = (hi - lo) * 0.25; return Math.min(hi + d, Math.max(lo - d, v)); }) as Vec3);
      }
      out.push(ring);
    }
    R = out;
    sl = new Set([...sl].map((i) => i * 2));
  }
  return R;
}

/** Where the sharp ring and point indices you gave `subdivideRings` end up in its result (ring k -> k * 2^along, point i -> i * 2^across): the `creases` for the part made from it. */
export function sharpIndices(o: { across?: number; along?: number; sharpAcross?: number[]; sharpAlong?: number[] }): { rings: number[]; points: number[] } {
  const fa = 2 ** (o.across ?? 0), fl = 2 ** (o.along ?? 0);
  return { rings: (o.sharpAlong ?? []).map((k) => k * fl), points: (o.sharpAcross ?? []).map((i) => i * fa) };
}

/** The index of the point of `ring` closest to the world position (x, y) (z is ignored: it is one ring): find a cell by where it is instead of counting. */
export function iNear(ring: Vec3[], x: number, y: number): number {
  let best = 0, bd = Infinity;
  ring.forEach((p, i) => { const d = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (d < bd) { bd = d; best = i; } });
  return best;
}

/** The fractional ring index of position `pos` in a list of ring positions (sorted either way): the `k` of `LowPoly.panel`. */
export function kOf(positions: number[], pos: number): number {
  const down = positions[0] > positions[positions.length - 1];
  for (let i = 0; i + 1 < positions.length; i++) {
    const a = positions[i], b = positions[i + 1];
    if (down ? pos <= a && pos >= b : pos >= a && pos <= b) return i + (pos - a) / (b - a || 1);
  }
  return pos <= positions[0] === down ? 0 : positions.length - 1;
}

/** The cells k0..k1 x i0..i1 that a cut takes (all of them, or those the `cut` predicate accepts: a trapezoid window, a swept lamp), as a membership test, the runs of cells per row (for `Part.holes`) and the border edges. */
function cellSet(k0: number, k1: number, i0: number, i1: number, cut?: (k: number, i: number) => boolean) {
  const inC = (k: number, i: number) => k >= k0 && k < k1 && i >= i0 && i < i1 && (!cut || cut(k, i));
  const runs: [number, number, number, number][] = [];
  for (let k = k0; k < k1; k++) { let s = -1; for (let i = i0; i <= i1; i++) { const on = i < i1 && inC(k, i); if (on && s < 0) s = i; if (!on && s >= 0) { const last = runs[runs.length - 1]; if (last && last[1] === k && last[2] === s && last[3] === i) last[1] = k + 1; else runs.push([k, k + 1, s, i]); s = -1; } } }
  const edges: [[number, number], [number, number]][] = [];
  for (let k = k0; k < k1; k++) for (let i = i0; i < i1; i++) if (inC(k, i)) {
    if (!inC(k - 1, i)) edges.push([[k, i], [k, i + 1]]);
    if (!inC(k + 1, i)) edges.push([[k + 1, i], [k + 1, i + 1]]);
    if (!inC(k, i - 1)) edges.push([[k, i], [k + 1, i]]);
    if (!inC(k, i + 1)) edges.push([[k, i + 1], [k + 1, i + 1]]);
  }
  if (runs.length === 0) throw new Error('cut: the predicate leaves no cells');
  return { inC, runs, edges };
}

export class LowPoly {
  private rests = new Map<string, Vec3>();
  /** The sections and ring settings of every `loft`, by part name, so `shell` can build clothing from a body part. */
  private sources = new Map<string, { sections: Section[]; n: number; offset: number }>();
  readonly parts: Part[] = [];

  constructor(readonly joints: JointDef[]) {
    for (const j of joints) {
      const p = j.parent ? this.rests.get(j.parent)! : [0, 0, 0];
      this.rests.set(j.name, [p[0] + j.offset[0], p[1] + j.offset[1], p[2] + j.offset[2]]);
    }
  }

  /** Add a joint at a world position (for a hinge: a door, a bonnet, a flap). Its parent is another joint; the pivot is the world point given. */
  addJoint(name: string, parent: string, pivot: Vec3): void {
    const p = this.rest(parent);
    this.joints.push({ name, parent, offset: [pivot[0] - p[0], pivot[1] - p[1], pivot[2] - p[2]] });
    this.rests.set(name, [pivot[0], pivot[1], pivot[2]]);
  }

  /** World rest position of a joint's pivot. */
  rest(joint: string): Vec3 {
    const r = this.rests.get(joint);
    if (!r) throw new Error(`unknown joint ${joint}`);
    return r;
  }

  private local(joint: string, p: Vec3, o?: PartOptions): Vec3 {
    const r = o?.held ? o.held.anchor : this.rest(joint);
    return [p[0] - r[0], p[1] - r[1], p[2] - r[2]];
  }

  private base(name: string, joint: string, o: PartOptions): Part {
    return { name, joint, shape: 'loft', size: [1, 1, 1], color: o.color, mirrorTo: o.mirrorTo, rough: o.rough ?? 0.8, metal: o.metal, pattern: o.pattern,
      team: o.team, smooth: o.smooth, creaseAngle: o.creaseAngle, openStart: o.openStart, openEnd: o.openEnd, variant: o.variant, physics: o.physics,
      pos: o.held?.at, rot: o.held?.rot, creases: o.creases, blend: o.blend };
  }

  /** A solid from cross sections listed from one end to the other (top to bottom or bottom to top, the winding is fixed automatically). */
  loft(name: string, joint: string, sections: Section[], o: PartOptions): Part {
    const part = this.base(name, joint, o);
    part.rings = sections.map((s) => ringPoints(s, o.n ?? 8, o.offset ?? 0.5).map((p) => this.local(joint, p, o)));
    this.sources.set(name, { sections, n: o.n ?? 8, offset: o.offset ?? 0.5 });
    if (o.bend?.length) {
      const ys = sections.map((s) => s.y);
      part.blend = [...(o.blend ?? []), ...o.bend.map((b) => ({ to: b.to, mirrorTo: b.mirrorTo, rings: [kOf(ys, b.from), kOf(ys, b.until)] as [number, number] }))].slice(0, 3);
    }
    this.parts.push(part);
    return part;
  }

  /**
   * CLOTHING that follows the body: a loft made from the sections of another loft (`of`, by name) pushed outward by `thickness` (half widths and depths grow by it), so a sleeve,
   * a trouser leg or a boot keeps fitting when the body underneath changes, and never lets skin through. `from` / `to` keep only the part between two heights (the sections at the
   * cut are interpolated), and `cap` closes an end with a small dome ('start' = the first section, 'end' = the last, 'both'): a sleeve top over a shoulder, a boot over a toe. Give it
   * the same joint as the body part (or the joint the cloth should follow) and the usual options (colour, `smooth`, `blend` ...); `n` defaults to the body part's.
   */
  shell(name: string, joint: string, o: PartOptions & { of: string; thickness: number; from?: number; to?: number; cap?: 'start' | 'end' | 'both' }): Part {
    const src = this.sources.get(o.of);
    if (!src) throw new Error(`shell ${name}: no loft called ${o.of} (make it with loft() first)`);
    const lerp = (a: Section, b: Section, s: number): Section => ({ y: a.y + (b.y - a.y) * s, w: a.w + (b.w - a.w) * s, d: (a.d ?? a.w) + ((b.d ?? b.w) - (a.d ?? a.w)) * s, x: (a.x ?? 0) + ((b.x ?? 0) - (a.x ?? 0)) * s, z: (a.z ?? 0) + ((b.z ?? 0) - (a.z ?? 0)) * s });
    const lo = o.from ?? -Infinity, hi = o.to ?? Infinity;
    let secs: Section[] = [];
    const S = src.sections;
    for (let i = 0; i < S.length; i++) {
      const a = S[i];
      if (a.y >= lo && a.y <= hi) secs.push(a);
      if (i + 1 < S.length) {
        const b = S[i + 1];
        for (const edge of [lo, hi]) if (Number.isFinite(edge) && (a.y - edge) * (b.y - edge) < 0) secs.push(lerp(a, b, (edge - a.y) / (b.y - a.y)));
      }
    }
    const down = S[0].y > S[S.length - 1].y;
    secs.sort((p, q) => (down ? q.y - p.y : p.y - q.y));
    if (secs.length < 2) throw new Error(`shell ${name}: fewer than two sections between from and to`);
    const t = o.thickness;
    secs = secs.map((s) => ({ y: s.y, w: s.w + t, d: (s.d ?? s.w) + t, x: s.x, z: s.z, bump: s.bump }));
    const dome = (end: Section, next: Section): Section[] => {
      const dir = Math.sign(end.y - next.y) || 1, h = Math.min(end.w, end.d ?? end.w) * 0.5;
      return [[0.45, 0.82], [0.85, 0.52], [1, 0.14]].map(([dy, k]) => ({ y: end.y + dir * h * dy, w: end.w * k, d: (end.d ?? end.w) * k, x: end.x, z: end.z }));
    };
    if (o.cap === 'start' || o.cap === 'both') secs = [...dome(secs[0], secs[1]).reverse(), ...secs];
    if (o.cap === 'end' || o.cap === 'both') secs = [...secs, ...dome(secs[secs.length - 1], secs[secs.length - 2])];
    return this.loft(name, joint, secs, { ...o, n: o.n ?? src.n, offset: o.offset ?? src.offset });
  }

  /**
   * A HAND from a few numbers, built from smooth lofts: a palm, `fingers` fingers (a middle one longest, each three sections and a rounded tip, curled forward by `curl`), and a thumb on
   * the side given by `thumbSide` (-1 = towards the body of a right hand, which is the default; `thumb: false` leaves it out). `palm: 'front'` (the default) faces the palm forward (the anatomical pose); `palm: 'in'` turns the hand a quarter turn so the palm faces the body and the thumb points forward (the relaxed hang). `at` is the wrist in world coordinates and the hand hangs down from it,
   * leaning outwards by `tilt` per unit of drop (the A-pose of an arm). Every part is bound to `joint` (the forearm) and mirrored with `mirrorTo`.
   * Sizes are in cells (2 per metre): the defaults (palm 0.3 long and 0.09 half wide, fingers 0.2) fit a 3.7 tall person.
   */
  hand(name: string, joint: string, o: PartOptions & { at: Vec3; tilt?: number; length?: number; width?: number; thickness?: number; fingers?: number; fingerLength?: number; fingerWidth?: number; thumb?: boolean; thumbSide?: -1 | 1; curl?: number; palm?: 'front' | 'in' }): Part[] {
    const [ax, ay, az] = o.at, tilt = o.tilt ?? 0, L = o.length ?? 0.3, W = o.width ?? 0.09, T = o.thickness ?? 0.05, F = o.fingers ?? 4, FL = o.fingerLength ?? 0.2, curl = o.curl ?? 0.6, inward = o.palm === 'in';
    const pitch = (W * 2) / F, FW = o.fingerWidth ?? pitch * 0.46, FT = Math.min(T * 0.62, FW * 1.0), sx = (y: number) => ax + tilt * (ay - y), by = ay - L;
    const opt = { ...o, smooth: o.smooth ?? true, creaseAngle: o.creaseAngle ?? 55 };
    // a section from a height, a half width ACROSS the hand (lateral), a half thickness through it, and an offset across (l) and towards the palm (p): the palm faces +Z, or -X (the body) when `palm: 'in'`
    const sec = (y: number, lat: number, thick: number, l: number, p: number): Section => (inward ? { y, w: thick, d: lat, x: sx(y) - p, z: az + l } : { y, w: lat, d: thick, x: sx(y) + l, z: az + p });
    const made: Part[] = [];
    made.push(this.loft(name + 'Palm', joint, [
      sec(ay + 0.04, W * 0.8, T * 0.85, 0, 0), sec(ay - L * 0.3, W, T, 0, 0), sec(ay - L * 0.7, W * 0.97, T * 0.92, 0, 0), sec(by, W * 0.9, T * 0.8, 0, 0),
    ], { ...opt, n: 8 }));
    const lens = F === 4 ? [0.88, 1, 0.94, 0.76] : Array.from({ length: F }, (_, i) => 1 - 0.1 * Math.abs(i - (F - 1) / 2));
    for (let i = 0; i < F; i++) {
      const dx = (i - (F - 1) / 2) * pitch * (inward ? -1 : 1), fl = FL * lens[i];
      const at = (pr: number, w: number, y = by + 0.04 - (fl + 0.04) * pr) => sec(y, FW * w, FT * w, dx * (1 + 0.12 * pr), T * 0.05 + curl * fl * 0.5 * pr * pr);
      made.push(this.loft(name + 'Finger' + i, joint, [at(0, 1), at(0.5, 0.94), at(1, 0.78), at(1.1, 0.3, by - fl - FW * 0.55)], { ...opt, n: 6 }));
    }
    if (o.thumb !== false) {
      const side = inward ? 1 : (o.thumbSide ?? -1), tl = FL * 0.62, y0 = ay - L * 0.5;
      const at = (pr: number, w: number, y = y0 - tl * pr) => sec(y, FW * 1.15 * w, FT * 1.2 * w, side * (W * 0.72 + tl * 0.12 * pr), T * 0.25 + tl * 0.22 * pr);
      made.push(this.loft(name + 'Thumb', joint, [at(-0.25, 0.9), at(0, 1), at(0.6, 0.95), at(1, 0.78), at(1.1, 0.3, y0 - tl - FW * 0.6)], { ...opt, n: 6 }));
    }
    return made;
  }

  /**
   * A FOOT from a few numbers: a smooth lofted foot (ankle, instep, ball, toe) with `toes` toe spheres (the big toe on the inside; none if `toes: 0`). `at` is the ankle in world coordinates (its y is
   * the ankle height, the sole is at y 0 and the toes point to +Z). `length` (0.47) and `width` (half width 0.105) scale it; bound to `joint` (the shin) and mirrored with `mirrorTo`.
   */
  foot(name: string, joint: string, o: PartOptions & { at: Vec3; length?: number; width?: number; toes?: number }): Part[] {
    const [ax, ay, az] = o.at, ls = (o.length ?? 0.47) / 0.47, ws = (o.width ?? 0.105) / 0.105, toes = o.toes ?? 5;
    const opt = { ...o, smooth: o.smooth ?? true, creaseAngle: o.creaseAngle ?? 55 };
    const made: Part[] = [this.loft(name, joint, [
      { y: ay + 0.04, w: 0.08 * ws, d: 0.09, x: ax, z: az - 0.01 * ls }, { y: ay - 0.08, w: 0.1 * ws, d: 0.15 * ls, x: ax, z: az + 0.07 * ls }, { y: Math.min(0.04, ay * 0.3), w: 0.11 * ws, d: 0.23 * ls, x: ax, z: az + 0.13 * ls }, { y: 0, w: 0.105 * ws, d: 0.235 * ls, x: ax, z: az + 0.135 * ls },
    ], { ...opt, n: o.n ?? 10 })];
    for (let i = 0; i < toes; i++) {
      const sz = [0.048, 0.04, 0.036, 0.032, 0.03][Math.min(i, 4)] * ws, p = this.local(joint, [ax + (i - (toes - 1) / 2) * 0.036 * ws, 0.022, az + (0.285 - Math.abs(i - 1) * 0.008) * ls], o);
      const part: Part = { name: name + 'Toe' + i, joint, shape: 'sphere', size: [sz, 0.04, sz * 1.1], pos: p, color: o.color, rough: o.rough ?? 0.8, segments: 6, mirrorTo: o.mirrorTo };
      this.parts.push(part); made.push(part);
    }
    return made;
  }

  /** A solid from rings of your own points (world coordinates), for cross sections that are not ellipses: a curved shield, a blade, a wedge. */
  rings(name: string, joint: string, rings: Vec3[][], o: PartOptions): Part {
    const part = this.base(name, joint, o);
    part.rings = rings.map((r) => r.map((p) => this.local(joint, p, o)));
    this.parts.push(part);
    return part;
  }

  /**
   * A PANEL laid exactly on the surface of a loft: a window, a light, a grille, a door line, a decal. `rings` are the loft's rings (the same
   * array you gave `rings()`, in world coordinates); `k` is a range of RING indices (fractional: 2.5 is half way between ring 2 and ring 3, so
   * `kOf(zs, z)` turns a position into an index) and `i` a range of POINT indices around the ring (fractional, may run past the end and
   * wrap). The panel samples the loft surface on every ring and point it crosses and sits `lift` units outside it, so it follows the curvature
   * and can never poke through or hide inside the paint. Mirror it with `mirrorTo`. This is how glass, lamps and trim should be made.
   */
  panel(name: string, joint: string, rings: Vec3[][], o: PartOptions & { k: [number, number]; i: [number, number]; lift?: number }): Part {
    const n = rings[0].length, lift = o.lift ?? 0.012;
    const steps = (a: number, b: number): number[] => {
      const lo = Math.min(a, b), hi = Math.max(a, b), out = [lo];
      for (let v = Math.floor(lo) + 1; v < hi - 1e-9; v++) out.push(v);
      out.push(hi);
      return out;
    };
    const wrap = (j: number) => ((j % n) + n) % n;
    const pointAt = (kf: number, jf: number): { p: Vec3; c: Vec3 } => {
      const k0 = Math.min(rings.length - 2, Math.max(0, Math.floor(kf))), tk = kf - k0, j0 = Math.floor(jf), tj = jf - j0;
      const g = (kk: number, jj: number) => rings[kk][wrap(jj)];
      const a = g(k0, j0), b = g(k0, j0 + 1), c = g(k0 + 1, j0 + 1), d = g(k0 + 1, j0);
      const mix = (u: Vec3, v: Vec3, s: number): Vec3 => [u[0] + (v[0] - u[0]) * s, u[1] + (v[1] - u[1]) * s, u[2] + (v[2] - u[2]) * s];
      const p = mix(mix(a, b, tj), mix(d, c, tj), tk);
      const cen = (r: Vec3[]): Vec3 => [r.reduce((s, q) => s + q[0], 0) / n, r.reduce((s, q) => s + q[1], 0) / n, r.reduce((s, q) => s + q[2], 0) / n];
      return { p, c: mix(cen(rings[k0]), cen(rings[k0 + 1]), tk) };
    };
    const ks = steps(o.k[0], o.k[1]), is = steps(o.i[0], o.i[1]);
    const verts: Vec3[] = [], out: Vec3[] = [];
    for (const kf of ks) for (const jf of is) {
      const { p, c } = pointAt(kf, jf);
      const dx = p[0] - c[0], dy = p[1] - c[1], dz = p[2] - c[2], l = Math.hypot(dx, dy, dz) || 1;
      verts.push([p[0] + (dx / l) * lift, p[1] + (dy / l) * lift, p[2] + (dz / l) * lift]);
      out.push([dx / l, dy / l, dz / l]);
    }
    const faces: number[][] = [], cols = is.length;
    for (let r = 0; r + 1 < ks.length; r++) for (let c = 0; c + 1 < cols; c++) faces.push([r * cols + c, r * cols + c + 1, (r + 1) * cols + c + 1, (r + 1) * cols + c]);
    // wind the faces so they look outwards (away from the loft's axis)
    let vote = 0;
    for (const fc of faces) {
      const [a, b, c2] = [verts[fc[0]], verts[fc[1]], verts[fc[2]]];
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c2[0] - a[0], c2[1] - a[1], c2[2] - a[2]];
      const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0], o2 = out[fc[0]];
      vote += nx * o2[0] + ny * o2[1] + nz * o2[2];
    }
    if (vote < 0) for (const fc of faces) fc.reverse();
    return this.mesh(name, joint, verts, faces, o);
  }

  /**
   * A DECAL: a procedural texture (see `decals.ts`: `Canvas`, `plateTexture`, `slatTexture`, ...) laid on a surface as a grid of flat-coloured quads, one per
   * texel, with runs of the same colour merged and see-through texels left out. `res` is the grid ([across, up]), so a texel that is 1 font pixel wide is crisp
   * pixel art, and a number plate with letters costs a few hundred triangles. The surface is either part of a loft (`rings` with a `k` range of rings and an
   * `i` range of points: u runs along `i`, v along `k`; swap a range to flip it) or a flat quad (`quad` = bottom left, bottom right, top right, top left; give
   * `facing` the direction it faces so it is lifted the right way, e.g. [0, 0, 1] for a car's nose). The decal sits `lift` outside the surface and follows
   * its curvature; `held`, `mirrorTo` and the colour options work as for any part.
   */
  decal(name: string, joint: string, surface: { rings: Vec3[][]; k: [number, number]; i: [number, number] } | { quad: [Vec3, Vec3, Vec3, Vec3]; facing?: Vec3 }, texture: DecalTexture,
    o: PartOptions & { res: [number, number]; lift?: number; maxRun?: number }): Part {
    const [nu, nv] = o.res, lift = o.lift ?? 0.01;
    type S = { p: Vec3; n: Vec3 };
    let at: (u: number, v: number) => S;
    if ('rings' in surface) {
      const R = surface.rings, n = R[0].length, wrap = (j: number) => ((j % n) + n) % n;
      const mix = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s];
      const cen = (r: Vec3[]): Vec3 => [r.reduce((s, q) => s + q[0], 0) / n, r.reduce((s, q) => s + q[1], 0) / n, r.reduce((s, q) => s + q[2], 0) / n];
      at = (u, v) => {
        const kf = surface.k[0] + (surface.k[1] - surface.k[0]) * v, jf = surface.i[0] + (surface.i[1] - surface.i[0]) * u;
        const k0 = Math.min(R.length - 2, Math.max(0, Math.floor(kf))), tk = kf - k0, j0 = Math.floor(jf), tj = jf - j0;
        const a = R[k0][wrap(j0)], b = R[k0][wrap(j0 + 1)], c = R[k0 + 1][wrap(j0 + 1)], d = R[k0 + 1][wrap(j0)];
        const p = mix(mix(a, b, tj), mix(d, c, tj), tk), ce = mix(cen(R[k0]), cen(R[k0 + 1]), tk);
        const dx = p[0] - ce[0], dy = p[1] - ce[1], dz = p[2] - ce[2], l = Math.hypot(dx, dy, dz) || 1;
        return { p, n: [dx / l, dy / l, dz / l] };
      };
    } else {
      const [a, b, c, d] = surface.quad;
      const e1: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2: Vec3 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
      let nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const f = surface.facing;
      if (f && nx * f[0] + ny * f[1] + nz * f[2] < 0) { nx = -nx; ny = -ny; nz = -nz; }
      at = (u, v) => ({
        p: [0, 1, 2].map((q) => (1 - u) * (1 - v) * a[q] + u * (1 - v) * b[q] + u * v * c[q] + (1 - u) * v * d[q]) as Vec3,
        n: [nx, ny, nz],
      });
    }
    const maxRun = o.maxRun ?? ('rings' in surface ? 3 : nu);
    const verts: Vec3[] = [], faces: number[][] = [], colors: number[] = [], outs: Vec3[] = [];
    for (let r = 0; r < nv; r++) {
      const v0 = r / nv, v1 = (r + 1) / nv, vm = (r + 0.5) / nv;
      let c = 0;
      while (c < nu) {
        const col = texture((c + 0.5) / nu, vm);
        if (col < 0) { c++; continue; }
        let e = c + 1;
        while (e < nu && e - c < maxRun && texture((e + 0.5) / nu, vm) === col) e++;
        const base = verts.length;
        for (const [uu, vv] of [[c / nu, v0], [e / nu, v0], [e / nu, v1], [c / nu, v1]] as [number, number][]) {
          const s = at(uu, vv);
          verts.push([s.p[0] + s.n[0] * lift, s.p[1] + s.n[1] * lift, s.p[2] + s.n[2] * lift]);
          outs.push(s.n);
          colors.push(col);
        }
        faces.push([base, base + 1, base + 2, base + 3]);
        c = e;
      }
    }
    // wind every quad so that it looks outwards
    for (const fc of faces) {
      const [p0, p1, p2] = [verts[fc[0]], verts[fc[1]], verts[fc[2]]], o0 = outs[fc[0]];
      const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
      const dot = (e1[1] * e2[2] - e1[2] * e2[1]) * o0[0] + (e1[2] * e2[0] - e1[0] * e2[2]) * o0[1] + (e1[0] * e2[1] - e1[1] * e2[0]) * o0[2];
      if (dot < 0) fc.reverse();
    }
    return this.mesh(name, joint, verts, faces, o, colors);
  }

  /**
   * A PATCH: a smooth free-form piece of the surface of a loft (a window, a lamp, a badge, a stripe) of any shape. `map(u, v)` takes the patch's own coordinates
   * (0..1 each way) to a FRACTIONAL position on the loft, `[k, i]` (ring and point, as `panel` and `decal` use), so the corners are wherever you put them:
   * a trapezoid window is a map whose bottom edge spans more points than its top. `cols` x `rows` quads are sampled (more for a curved edge), each vertex sits
   * `lift` above the surface. No cells are cut, so there are no steps; put a slightly bigger patch with a smaller lift under it for a frame.
   */
  patch(name: string, joint: string, rings: Vec3[][], o: PartOptions & { map: (u: number, v: number) => [number, number]; cols?: number; rows?: number; lift?: number }): Part {
    const R = rings, K = R.length, n = R[0].length, wrap = (j: number) => ((j % n) + n) % n, cols = o.cols ?? 8, rows = o.rows ?? 8, lift = o.lift ?? 0.01;
    const mix = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s];
    const cen = (r: Vec3[]): Vec3 => [0, 1, 2].map((c) => r.reduce((s, q) => s + q[c], 0) / n) as Vec3;
    const verts: Vec3[] = [], normals: Vec3[] = [], faces: number[][] = [];
    for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) {
      const [kf, jf] = o.map(c / cols, r / rows), k0 = Math.min(K - 2, Math.max(0, Math.floor(kf))), tk = kf - k0, j0 = Math.floor(jf), tj = jf - j0;
      const a = R[k0][wrap(j0)], b = R[k0][wrap(j0 + 1)], cc = R[k0 + 1][wrap(j0 + 1)], d = R[k0 + 1][wrap(j0)];
      const p = mix(mix(a, b, tj), mix(d, cc, tj), tk), ce = mix(cen(R[k0]), cen(R[k0 + 1]), tk);
      const e1: Vec3 = [b[0] - a[0] + cc[0] - d[0], b[1] - a[1] + cc[1] - d[1], b[2] - a[2] + cc[2] - d[2]], e2: Vec3 = [d[0] - a[0] + cc[0] - b[0], d[1] - a[1] + cc[1] - b[1], d[2] - a[2] + cc[2] - b[2]];
      let nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      if (nx * (p[0] - ce[0]) + ny * (p[1] - ce[1]) + nz * (p[2] - ce[2]) < 0) { nx = -nx; ny = -ny; nz = -nz; }
      verts.push([p[0] + nx * lift, p[1] + ny * lift, p[2] + nz * lift]);
      normals.push([nx, ny, nz]);
    }
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const q = r * (cols + 1) + c; faces.push([q, q + 1, q + cols + 2, q + cols + 1]); }
    // wind outwards: look at the first quad against the surface normal there
    const f = faces[0], [A, B, C] = [verts[f[0]], verts[f[1]], verts[f[2]]];
    const w: Vec3 = [(B[1] - A[1]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[1] - A[1]), (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]), (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0])];
    if (w[0] * normals[f[0]][0] + w[1] * normals[f[0]][1] + w[2] * normals[f[0]][2] < 0) for (const q of faces) q.reverse();
    const part = this.mesh(name, joint, verts, faces, o);
    part.normals = normals.map((q) => [q[0], q[1], q[2]] as Vec3);
    return part;
  }

  /**
   * An OPENING: cut a window, a lamp pocket, a vent or a handle recess into a loft and line it. `body` is the loft part (made with `rings()`), `rings` the
   * same rings in world coordinates, `k` and `i` whole numbers (the cells between ring k0..k1 and point i0..i1 are removed), `depth` how far the floor sits
   * below the surface. Two parts are made for the lining: the WALLS (the thickness of the panel round the hole, `wall` options, default the body's colour) and
   * the FLOOR (`floor` options: the glass, the lamp, the vent). `mirror` cuts the mirror image too (point i becomes n - i) and mirrors the lining across the
   * body's joint. Everything is in the loft's own cells, so it follows the curvature and has real depth: a window frame you can see the thickness of.
   */
  opening(body: Part, rings: Vec3[][], o: { name: string; k?: [number, number]; i?: [number, number]; depth: number; floor: PartOptions; wall?: PartOptions; mirror?: boolean; cut?: (k: number, i: number) => boolean; polygon?: [number, number][] }): Part[] {
    if (o.polygon) o = { ...o, ...polygonBounds(o.polygon), cut: cellsInPolygon(o.polygon) };       // a polygon in (ring, point) coordinates: its bounds and the cells it covers
    const K = rings.length, n = rings[0].length, [k0, k1] = o.k!, [i0, i1] = o.i!;
    if (!(k1 > k0 && i1 > i0 && k0 >= 0 && k1 <= K - 1)) throw new Error('opening: need whole numbers with k0 < k1 within the rings and i0 < i1');
    const cs = cellSet(k0, k1, i0, i1, o.cut);
    body.holes = body.holes ?? [];
    for (const r of cs.runs) body.holes.push(r);
    if (o.mirror) for (const r of cs.runs) body.holes.push([r[0], r[1], n - r[3], n - r[2]]);
    const wrap = (j: number) => ((j % n) + n) % n, P = (k: number, i: number): Vec3 => rings[k][wrap(i)];
    const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const unit = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
    const centroid = (k: number): Vec3 => [0, 1, 2].map((c) => rings[k].reduce((s, q) => s + q[c], 0) / n) as Vec3;
    const outward = (k: number, i: number): Vec3 => {
      const dk = sub(P(Math.min(k + 1, K - 1), i), P(Math.max(k - 1, 0), i)), di = sub(P(k, i + 1), P(k, i - 1));
      let nr = unit(cross(di, dk));
      const rad = sub(P(k, i), centroid(k));
      if (nr[0] * rad[0] + nr[1] * rad[1] + nr[2] * rad[2] < 0) nr = [-nr[0], -nr[1], -nr[2]];
      return nr;
    };
    const ni = i1 - i0 + 1, nk = k1 - k0 + 1;
    const outer: Vec3[] = [], inner: Vec3[] = [];
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
      const p = P(k, i), nr = outward(k, i);
      outer.push(p);
      inner.push([p[0] - nr[0] * o.depth, p[1] - nr[1] * o.depth, p[2] - nr[2] * o.depth]);
    }
    const at = (k: number, i: number) => (k - k0) * ni + (i - i0);
    let cx = 0, cy = 0, cz = 0;
    for (const p of inner) { cx += p[0]; cy += p[1]; cz += p[2]; }
    const mid: Vec3 = [cx / inner.length, cy / inner.length, cz / inner.length];
    // floor: the recessed copy of the cut cells, facing outwards
    const floor: number[][] = [];
    for (let k = k0; k < k1; k++) for (let i = i0; i < i1; i++) if (cs.inC(k, i)) floor.push([at(k, i), at(k, i + 1), at(k + 1, i + 1), at(k + 1, i)]);
    const facing = (verts: Vec3[], faces: number[][], want: (f: number[]) => Vec3) => {
      for (const f of faces) {
        const [a, b, c] = [verts[f[0]], verts[f[1]], verts[f[2]]], nrm = cross(sub(b, a), sub(c, a)), w = want(f);
        if (nrm[0] * w[0] + nrm[1] * w[1] + nrm[2] * w[2] < 0) f.reverse();
      }
    };
    const mp = (b: Part) => (o.mirror ? { mirrorTo: b.joint } : {});
    facing(inner, floor, (f) => outward(k0 + Math.floor(f[0] / ni), i0 + (f[0] % ni)));
    // walls: a strip of quads from the rim of the hole down to the rim of the floor, all round, facing into the hole
    const walls: number[][] = [], wv: Vec3[] = [...outer, ...inner], off = outer.length;
    const edge = (a: number, b: number) => walls.push([a, b, b + off, a + off]);
    for (const [a, b] of cs.edges) edge(at(a[0], a[1]), at(b[0], b[1]));
    facing(wv, walls, (f) => { const m: Vec3 = [(wv[f[0]][0] + wv[f[2]][0]) / 2, (wv[f[0]][1] + wv[f[2]][1]) / 2, (wv[f[0]][2] + wv[f[2]][2]) / 2]; return sub(mid, m); });
    void nk;
    const wallOpts: PartOptions = o.wall ?? { color: o.floor.color, rough: o.floor.rough, metal: o.floor.metal };
    return [
      this.mesh(o.name + '.walls', body.joint, wv, walls, { ...wallOpts, ...mp(body) }),
      this.mesh(o.name, body.joint, inner, floor, { ...o.floor, ...mp(body) }),
    ];
  }

  /**
   * A BRANCH: grow a new loft out of the surface of another one, welded. A block of cells of the parent (`k` rings, `i` points, whole numbers) is cut out of it
   * (a hole, as `opening`) and the border of that hole becomes the FIRST ring of the new part, so the seam is exact: the same vertices, nothing for the join lint to
   * find. The rest of the branch is described by `sections`: for each, `dist` (how far along the branch axis, the average direction the surface faces there,
   * or `axis`; `lift` tilts that direction up), `scale` (1 = the size of the hole), `round` (0..1, how far the rectangular border has been rounded into a circle) and `shift` (a world offset, to
   * make the branch curve or climb). The branch ends in a cap unless `capEnd` is false. It returns the part AND its rings, so a branch can have branches (a tree).
   * The child sits on the parent's joint unless `joint` says otherwise (a weld only holds at rest if both move together).
   */
  branch(parent: Part, rings: Vec3[][], o: PartOptions & { name: string; k: [number, number]; i: [number, number]; sections: { dist: number; scale?: number; round?: number; shift?: Vec3 }[]; axis?: Vec3; lift?: number; joint?: string; capEnd?: boolean }): { part: Part; rings: Vec3[][] } {
    const K = rings.length, n = rings[0].length, [k0, k1] = o.k, [i0, i1] = o.i;
    if (!(k1 > k0 && i1 > i0 && k0 >= 0 && k1 <= K - 1) || o.sections.length === 0) throw new Error('branch: need whole numbers with k0 < k1 within the rings and i0 < i1, and at least one section');
    const wrap = (j: number) => ((j % n) + n) % n, P = (k: number, i: number): Vec3 => rings[k][wrap(i)];
    const loop: Vec3[] = [], loopK: number[] = [];
    for (let i = i0; i < i1; i++) { loop.push(P(k0, i)); loopK.push(k0); }
    for (let k = k0; k < k1; k++) { loop.push(P(k, i1)); loopK.push(k); }
    for (let i = i1; i > i0; i--) { loop.push(P(k1, i)); loopK.push(k1); }
    for (let k = k1; k > k0; k--) { loop.push(P(k, i0)); loopK.push(k); }
    parent.holes = parent.holes ?? [];
    parent.holes.push([k0, k1, i0, i1]);
    const ringCentre = (k: number): Vec3 => [0, 1, 2].map((c) => rings[k].reduce((s, q) => s + q[c], 0) / n) as Vec3;
    let ax: Vec3 = o.axis ?? [0, 0, 0];
    if (!o.axis) loop.forEach((p, q) => { const c = ringCentre(loopK[q]); ax = [ax[0] + p[0] - c[0], ax[1] + p[1] - c[1], ax[2] + p[2] - c[2]]; });
    const a0 = Math.hypot(ax[0], ax[1], ax[2]) || 1;
    ax = [ax[0] / a0, ax[1] / a0 + (o.lift ?? 0), ax[2] / a0];                    // `lift` tilts the growth direction upwards (positive) or downwards
    const al = Math.hypot(ax[0], ax[1], ax[2]) || 1, axis: Vec3 = [ax[0] / al, ax[1] / al, ax[2] / al];
    const c0: Vec3 = [0, 1, 2].map((c) => loop.reduce((s, q) => s + q[c], 0) / loop.length) as Vec3;
    const r0 = loop.reduce((s, q) => s + Math.hypot(q[0] - c0[0], q[1] - c0[1], q[2] - c0[2]), 0) / loop.length;
    const out: Vec3[][] = [loop.map((p) => [...p] as Vec3)];
    for (const s of o.sections) {
      const cj: Vec3 = [c0[0] + axis[0] * s.dist + (s.shift?.[0] ?? 0), c0[1] + axis[1] * s.dist + (s.shift?.[1] ?? 0), c0[2] + axis[2] * s.dist + (s.shift?.[2] ?? 0)];
      const sc = s.scale ?? 1, rd = s.round ?? 0;
      out.push(loop.map((p) => {
        let v: Vec3 = [p[0] - c0[0], p[1] - c0[1], p[2] - c0[2]];
        if (rd > 0) {                                           // blend the border towards a circle of its mean radius, in the plane across the axis
          const along = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
          const pl: Vec3 = [v[0] - axis[0] * along, v[1] - axis[1] * along, v[2] - axis[2] * along], l = Math.hypot(pl[0], pl[1], pl[2]) || 1;
          v = [0, 1, 2].map((c) => v[c] + (pl[c] * (r0 / l) + axis[c] * along - v[c]) * rd) as Vec3;
        }
        return [cj[0] + v[0] * sc, cj[1] + v[1] * sc, cj[2] + v[2] * sc] as Vec3;
      }));
    }
    const part = this.rings(o.name, o.joint ?? parent.joint, out, { ...o, openStart: true, openEnd: o.capEnd === false });
    return { part, rings: out };
  }

  /**
   * A HINGED PANEL: a block of cells of a loft (a bonnet, a door skin, a boot lid, a flap) becomes a separate part on its own joint, so it can open. The cells are
   * cut from the body and a dark well (`well`) shows behind the gap; the panel is the same surface as a thin shell (outer skin in `skin`, a dark inner face, a rim
   * of the same colour) bound to a NEW joint `name` whose pivot is `hinge` (a world point on the hinge line). The joint's parent is `parent` (default the body's
   * joint). At rest the panel fits the hole exactly; turning the joint opens it. Returns the panel part. Draw it with `meshesFromModel` (it becomes a child mesh
   * you rotate) or animate the joint in a crowd.
   */
  detach(body: Part, rings: Vec3[][], o: { name: string; k?: [number, number]; i?: [number, number]; hinge: Vec3; parent?: string; thickness?: number; depth?: number; gap?: number; cellColors?: (k: number, i: number) => number | undefined; cut?: (k: number, i: number) => boolean; polygon?: [number, number][]; skin: PartOptions; well?: PartOptions }): Part {
    if (o.polygon) o = { ...o, ...polygonBounds(o.polygon), cut: cellsInPolygon(o.polygon) };
    const K = rings.length, n = rings[0].length, [k0, k1] = o.k!, [i0, i1] = o.i!, th = o.thickness ?? 0.05;
    if (!(k1 > k0 && i1 > i0 && k0 >= 0 && k1 <= K - 1)) throw new Error('detach: need whole numbers with k0 < k1 within the rings and i0 < i1');
    const well = o.well ?? { color: 0x121316, rough: 0.9 };
    const cs = cellSet(k0, k1, i0, i1, o.cut);
    const onEdge = new Set<number>();
    for (const [a, b] of cs.edges) { onEdge.add(a[0] * 1000 + a[1]); onEdge.add(b[0] * 1000 + b[1]); }
    this.opening(body, rings, { name: o.name + '.well', k: o.k!, i: o.i!, cut: o.cut, depth: o.depth ?? 0.14, floor: well, wall: { color: 0x1b1c20, rough: 0.9 } });
    const joint = o.name;
    this.addJoint(joint, o.parent ?? body.joint, o.hinge);
    const wrap = (j: number) => ((j % n) + n) % n, P = (k: number, i: number): Vec3 => rings[k][wrap(i)];
    const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const unit = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
    const centroid = (k: number): Vec3 => [0, 1, 2].map((c) => rings[k].reduce((s, q) => s + q[c], 0) / n) as Vec3;
    const outward = (k: number, i: number): Vec3 => {
      let nr = unit(cross(sub(P(k, i + 1), P(k, i - 1)), sub(P(Math.min(k + 1, K - 1), i), P(Math.max(k - 1, 0), i))));
      const rad = sub(P(k, i), centroid(k));
      if (nr[0] * rad[0] + nr[1] * rad[1] + nr[2] * rad[2] < 0) nr = [-nr[0], -nr[1], -nr[2]];
      return nr;
    };
    const ni = i1 - i0 + 1, at = (k: number, i: number) => (k - k0) * ni + (i - i0);
    const outer: Vec3[] = [], inner: Vec3[] = [];
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) { const p = P(k, i), nr = outward(k, i); outer.push(p); inner.push([p[0] - nr[0] * th, p[1] - nr[1] * th, p[2] - nr[2] * th]); }
    // `gap`: the panel's edge is pulled in a little, so a slit of the dark well shows round it (a shut line you can see into)
    let cmid: Vec3 = [0, 0, 0];
    for (const p of outer) cmid = [cmid[0] + p[0] / outer.length, cmid[1] + p[1] / outer.length, cmid[2] + p[2] / outer.length];
    const shift = (p: Vec3, border: boolean): Vec3 => { if (!border || !o.gap) return p; const d = unit(sub(cmid, p)); return [p[0] + d[0] * o.gap, p[1] + d[1] * o.gap, p[2] + d[2] * o.gap]; };
    const skinPts = outer.map((p, q) => { const k = k0 + Math.floor(q / ni), i = i0 + (q % ni); return shift(p, onEdge.has(k * 1000 + i)); });
    const verts: Vec3[] = [], colors: number[] = [], faces: number[][] = [];
    const skinColor = o.skin.color, dark = 0x232427, rim = skinColor;
    const src: Vec3[] = [];     // where each vertex came from on the unshifted surface: its normal is looked up there
    const addGroup = (pts: Vec3[], color: number, from: Vec3[] = pts) => { const base = verts.length; pts.forEach((p, q) => { verts.push(p); src.push(from[q]); colors.push(color); }); return base; };
    const perCell = !!o.cellColors;
    const cellVerts: number[][] = [];     // with cellColors every cell of the outer skin has its own four vertices, so a colour change is a crisp edge (they come FIRST so their indices are simple)
    let bo: number;
    if (perCell) {
      bo = verts.length;
      for (let k = k0; k < k1; k++) for (let i = i0; i < i1; i++) { if (!cs.inC(k, i)) continue; const c = o.cellColors!(k, i) ?? skinColor, b0 = verts.length; for (const q of [at(k, i), at(k, i + 1), at(k + 1, i + 1), at(k + 1, i)]) { verts.push(skinPts[q]); src.push(outer[q]); colors.push(c); } cellVerts.push([b0, b0 + 1, b0 + 2, b0 + 3]); }
    } else bo = addGroup(skinPts, skinColor, outer);
    const bi = addGroup(inner, dark), bwo = addGroup(skinPts, rim, outer), bwi = addGroup(inner, rim);
    const quad = (b: number, a1: number, a2: number, a3: number, a4: number) => faces.push([b + a1, b + a2, b + a3, b + a4]);
    const outFaces: number[][] = [], inFaces: number[][] = [], wallFaces: number[][] = [];
    let cellNo = 0;
    for (let k = k0; k < k1; k++) for (let i = i0; i < i1; i++) {
      if (!cs.inC(k, i)) continue;
      outFaces.push(perCell ? cellVerts[cellNo++] : [bo + at(k, i), bo + at(k, i + 1), bo + at(k + 1, i + 1), bo + at(k + 1, i)]);
      inFaces.push([bi + at(k, i), bi + at(k, i + 1), bi + at(k + 1, i + 1), bi + at(k + 1, i)]);
    }
    const edge = (a: number, b: number) => wallFaces.push([bwo + a, bwo + b, bwi + b, bwi + a]);
    for (const [a, b] of cs.edges) edge(at(a[0], a[1]), at(b[0], b[1]));
    // winding: the outer skin faces outwards, the inner face inwards, the rim away from the middle of the panel
    let mid: Vec3 = [0, 0, 0];
    for (const p of outer) mid = [mid[0] + p[0] / outer.length, mid[1] + p[1] / outer.length, mid[2] + p[2] / outer.length];
    const face = (f: number[], want: (f: number[]) => Vec3) => { const [a, b, c] = [verts[f[0]], verts[f[1]], verts[f[2]]], nr = cross(sub(b, a), sub(c, a)), w = want(f); if (nr[0] * w[0] + nr[1] * w[1] + nr[2] * w[2] < 0) f.reverse(); };
    const outwardAt = (p: Vec3): Vec3 => { let best = 0, bd = 1e9; for (let q = 0; q < outer.length; q++) { const d = (outer[q][0] - p[0]) ** 2 + (outer[q][1] - p[1]) ** 2 + (outer[q][2] - p[2]) ** 2; if (d < bd) { bd = d; best = q; } } return outward(k0 + Math.floor(best / ni), i0 + (best % ni)); };
    for (const f of outFaces) face(f, () => outwardAt(verts[f[0]]));
    for (const f of inFaces) face(f, (g) => { const w = outward(k0 + Math.min(k1 - k0, Math.floor((g[0] - bi) / ni)), i0 + ((g[0] - bi) % ni)); return [-w[0], -w[1], -w[2]]; });
    for (const f of wallFaces) face(f, (g) => { const m = verts[g[0]]; return sub(m, mid); });
    for (const f of [...outFaces, ...inFaces, ...wallFaces]) faces.push(f);
    void quad;
    // the outer skin takes the normals of the WHOLE surface it was cut from, so its edge shades exactly like the body round the hole
    const crease = ((body.creaseAngle ?? 40) * Math.PI) / 180, key = (p: Vec3) => Math.round(p[0] * 1e4) + ',' + Math.round(p[1] * 1e4) + ',' + Math.round(p[2] * 1e4);
    const whole = new Map<string, Vec3>();
    if (body.smooth) for (const t of smoothNormals(loftMesh(rings, false, false), crease)) t.p.forEach((p, q) => { const k = key(p); if (!whole.has(k) && t.n) whole.set(k, t.n[q]); });
    const outerEnd = perCell ? bo + (k1 - k0) * (i1 - i0) * 4 : outer.length;
    const normals: (Vec3 | undefined)[] = verts.map((_, q) => (q >= bo && q < outerEnd ? whole.get(key(src[q])) : undefined));
    const part = this.mesh(o.name, joint, verts, faces, o.skin, colors);
    if (normals.some((q) => q)) part.normals = normals.map((q) => (q ? ([q[0], q[1], q[2]] as Vec3) : undefined));
    return part;
  }

  /**
   * A PAIR of hinged panels, right and left (doors, mirrors, flaps): `detach` for the right side given by `i` (and `hinge`, `cellColors`, `cut` in the RIGHT
   * side's terms) and again for the mirror image (point i becomes n - i, hinge x negated). The joints are `name + 'R'` and `name + 'L'`; both parts are
   * returned. `cellColors` and `cut` are called with the RIGHT side's point index for both sides (the left calls them with n - 1 - i), so you describe the
   * panel once.
   */
  detachPair(body: Part, rings: Vec3[][], o: { name: string; k: [number, number]; i: [number, number]; hinge: Vec3; parent?: string; thickness?: number; depth?: number; gap?: number; cellColors?: (k: number, i: number) => number | undefined; cut?: (k: number, i: number) => boolean; skin: PartOptions; well?: PartOptions }): { right: Part; left: Part } {
    const n = rings[0].length;
    const right = this.detach(body, rings, { ...o, name: o.name + 'R' });
    const mirrorI = (i: number) => n - 1 - i;
    const left = this.detach(body, rings, {
      ...o, name: o.name + 'L', i: [n - o.i[1], n - o.i[0]], hinge: [-o.hinge[0], o.hinge[1], o.hinge[2]],
      cellColors: o.cellColors ? (k, i) => o.cellColors!(k, mirrorI(i)) : undefined,
      cut: o.cut ? (k, i) => o.cut!(k, mirrorI(i)) : undefined,
    });
    return { right, left };
  }

  /**
   * A SOLID BOOLEAN of two parts (closed shapes: a capped loft, or a mesh with every edge shared by two faces, wound outwards): 'subtract' cuts `b` out of `a`
   * (a window through a wall, a bite out of a rock, a socket), 'union' joins them into one skin with the buried faces gone, 'intersect' keeps the overlap.
   * The result replaces both parts (`keep: true` leaves them in) as ONE mesh part on `joint`, flat shaded (BSP cutting leaves slivers that smooth
   * normals would show). Faces keep the colour of the part they came from; the faces the cut creates take `cutColor` (default `b`'s colour). Both operands must be
   * in the same coordinate frame (any joints: they are put in world space first). Cost grows fast with triangles: keep each operand under a few thousand.
   */
  boolean(name: string, joint: string, a: Part, b: Part, op: CsgOp, o: PartOptions & { cutColor?: number; keep?: boolean }): Part {
    const world = (p: Part): CsgPolygon[] => {
      const r = this.rest(p.joint), c = p.pos ?? [0, 0, 0], tag = p === a ? 0 : 1;
      const tris = p.shape === 'loft' ? loftMesh(p.rings ?? [], p.openStart ?? false, p.openEnd ?? false, p.holes) : freeMesh(p.verts ?? [], p.faces ?? [], p.colors);
      return tris.map((t) => ({ tag, pts: t.p.map((q): Vec3 => [q[0] + c[0] + r[0], q[1] + c[1] + r[1], q[2] + c[2] + r[2]]) }));
    };
    // faces of the two solids that lie exactly in one plane (a door cut flush with a wall) leave duplicate or missing faces in BSP booleans: grow the cutter by 0.0002 about its centre
    const pa = world(a), pb = world(b);
    const lo: Vec3 = [1e9, 1e9, 1e9], hi: Vec3 = [-1e9, -1e9, -1e9];
    for (const p of pb) for (const q of p.pts) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], q[c]); hi[c] = Math.max(hi[c], q[c]); }
    const mid = lo.map((v, c) => (v + hi[c]) / 2), grow = lo.map((v, c) => 1 + 4e-4 / Math.max(1e-6, hi[c] - v));
    for (const p of pb) p.pts = p.pts.map((q) => [mid[0] + (q[0] - mid[0]) * grow[0], mid[1] + (q[1] - mid[1]) * grow[1], mid[2] + (q[2] - mid[2]) * grow[2]] as Vec3);
    const polys = csg(pa, pb, op);
    const verts: Vec3[] = [], faces: number[][] = [], colors: number[] = [];
    const cols = [a.color, o.cutColor ?? b.color];
    for (const p of polys) {
      const base = verts.length;
      for (const q of p.pts) { verts.push(q); colors.push(cols[p.tag]); }
      for (let i = 1; i + 1 < p.pts.length; i++) faces.push([base, base + i, base + i + 1]);
    }
    if (!o.keep) for (const p of [a, b]) { const at = this.parts.indexOf(p); if (at >= 0) this.parts.splice(at, 1); }
    return this.mesh(name, joint, verts, faces, { ...o, smooth: false }, colors);
  }

  /** An axis-aligned box from its centre and half sizes (a loft with 4 points). */
  box(name: string, joint: string, c: Vec3, half: Vec3, o: PartOptions): Part {
    const b = Math.min(o.bevel ?? 0, half[0] / 2.01, half[1] / 2.01, half[2] / 2.01);
    if (b > 0) {
      // chamfered edges: 8 points per ring (the corners cut), and an inset ring at each end
      const oct = (w: number, d: number, k: number): Vec3[] => ([[-(w - k), d], [w - k, d], [w, d - k], [w, -(d - k)], [w - k, -d], [-(w - k), -d], [-w, -(d - k)], [-w, d - k]] as [number, number][]).map(([x, z]) => [c[0] + x, 0, c[2] + z] as Vec3);
      const at = (y: number, w: number, d: number, k: number): Vec3[] => oct(w, d, k).map((p) => [p[0], y, p[2]] as Vec3);
      const rings = [at(c[1] + half[1], half[0] - b, half[2] - b, b), at(c[1] + half[1] - b, half[0], half[2], b), at(c[1] - half[1] + b, half[0], half[2], b), at(c[1] - half[1], half[0] - b, half[2] - b, b)];
      return this.rings(name, joint, rings, { ...o, n: 8 });
    }
    return this.loft(name, joint, [{ y: c[1] + half[1], w: half[0], d: half[2], x: c[0], z: c[2] }, { y: c[1] - half[1], w: half[0], d: half[2], x: c[0], z: c[2] }], { ...o, n: 4, offset: 0.5 });
  }

  /**
   * A TAPERED LIMB: a smooth tube from `from` to `to` (WORLD REST-POSE coordinates, like every other call here: the helper subtracts the pivot of `joint` itself; the line can run in any
   * direction, so a leaning arm is one call) with radius `r0` at `from` and `r1` at `to`. `bulge` swells it near `at` (0..1 along the limb, default the middle) by `amount` (a fraction,
   * 0.25 = a quarter wider) over `width` (default 0.3): a bicep, a calf, a knee. `flat` squashes it front to back (0.8 = an oval arm). `capFrom` / `capTo` close that end with a rounded
   * dome (a shoulder or an elbow that must not show a gap or a flat disc when the limb bends). `rings` is how many cross sections the straight part has (default 5, 9 with a bulge),
   * `n` the points per ring (default 10). Weld it across a joint with `bend` like a loft (heights are world y).
   */
  limb(name: string, joint: string, o: PartOptions & { from: Vec3; to: Vec3; r0: number; r1: number; bulge?: { at?: number; amount?: number; width?: number }; flat?: number; rings?: number; capFrom?: boolean; capTo?: boolean }): Part {
    const n = o.n ?? 10, off = o.offset ?? 0.5, flat = o.flat ?? 1;
    const d = vsub(o.to, o.from), len = Math.hypot(d[0], d[1], d[2]) || 1e-6, ax: Vec3 = [d[0] / len, d[1] / len, d[2] / len];
    const [u, v] = tubeFrame(ax);
    const K = Math.max(2, Math.round(o.rings ?? (o.bulge ? 9 : 5)));
    const radius = (t: number): number => {
      const base = o.r0 + (o.r1 - o.r0) * t, b = o.bulge;
      if (!b) return base;
      const w = b.width ?? 0.3, k = Math.max(0, 1 - ((t - (b.at ?? 0.5)) / w) ** 2);
      return base * (1 + (b.amount ?? 0.2) * k * k);
    };
    const ring = (c: Vec3, r: number): Vec3[] => Array.from({ length: n }, (_, i) => {
      const a = ((i + off) / n) * Math.PI * 2, s = Math.sin(a) * r, q = Math.cos(a) * r * flat;
      return [c[0] + u[0] * s + v[0] * q, c[1] + u[1] * s + v[1] * q, c[2] + u[2] * s + v[2] * q] as Vec3;
    });
    const rings: Vec3[][] = [], centres: number[] = [];
    const at = (c: Vec3, r: number) => { rings.push(ring(c, r)); centres.push(c[1]); };
    if (o.capFrom) for (const phi of [82, 60, 30]) { const p = (phi * Math.PI) / 180; at([o.from[0] - ax[0] * o.r0 * Math.sin(p), o.from[1] - ax[1] * o.r0 * Math.sin(p), o.from[2] - ax[2] * o.r0 * Math.sin(p)], o.r0 * Math.cos(p)); }
    for (let k = 0; k < K; k++) { const t = k / (K - 1); at([o.from[0] + d[0] * t, o.from[1] + d[1] * t, o.from[2] + d[2] * t], radius(t)); }
    if (o.capTo) for (const phi of [30, 60, 82]) { const p = (phi * Math.PI) / 180; at([o.to[0] + ax[0] * o.r1 * Math.sin(p), o.to[1] + ax[1] * o.r1 * Math.sin(p), o.to[2] + ax[2] * o.r1 * Math.sin(p)], o.r1 * Math.cos(p)); }
    const part = this.rings(name, joint, rings, o);
    if (o.bend?.length) part.blend = [...(o.blend ?? []), ...o.bend.map((b) => ({ to: b.to, mirrorTo: b.mirrorTo, rings: [kOf(centres, b.from), kOf(centres, b.until)] as [number, number] }))].slice(0, 3);
    return part;
  }

  /**
   * LOOSE CLOTH hanging along a path: a sleeve, a trouser leg, a coat, as a thin double-sided shell (it has a real thickness, so it never vanishes when seen from inside, down a sleeve or
   * through a torn hem). `path` is the centre line, top to hem, in WORLD REST-POSE coordinates (the helper subtracts the pivot of `joint`); `radius` is one number, one per path point, or
   * `{ top, bottom }`. `folds: { count, depth }` makes vertical folds that deepen towards the hem. `hem: { ragged, seed }` tears the bottom edge: up to `ragged` cells shorter, a different
   * length for every point, THE SAME EVERY RUN for the same `seed` (so a saved character reloads identically). `open: { width, angle }` leaves a slit down the tube (a torn shirt, an open coat):
   * `width` radians (about 1 is a hand wide on a sleeve), `angle` where it is (0 = the front, positive towards +X, default 0). `layers: [{ color, inset }]` adds cloth underneath in its own
   * colour (a dirty undershirt under a jacket): each is another part named `<name>_layer1`, `_layer2`... with the radius smaller by `inset`. `rows` is the cross sections per path segment
   * (default 3), `n` the points round the tube (default 14), `thickness` the cloth thickness (default 0.025), `flat` front-to-back squash. One cloth hangs from ONE joint: for an arm make
   * one for the upper arm and one for the forearm (they bunch at the elbow like a real sleeve).
   */
  cloth(name: string, joint: string, o: PartOptions & {
    path: Vec3[]; radius: number | number[] | { top: number; bottom: number }; rows?: number; folds?: { count: number; depth: number; phase?: number };
    hem?: { ragged: number; seed?: number }; open?: { width: number; angle?: number }; thickness?: number; flat?: number; layers?: { color: number; inset: number }[];
  }): Part {
    const P = o.path, segs = P.length - 1;
    if (segs < 1) throw new Error('cloth: path needs at least two points');
    const rows = Math.max(1, Math.round(o.rows ?? 3)), R = segs * rows + 1, flat = o.flat ?? 1, thick = o.thickness ?? 0.025;
    const rAt = (pi: number): number => Array.isArray(o.radius) ? o.radius[Math.min(o.radius.length - 1, Math.round(pi))] : typeof o.radius === 'number' ? o.radius : o.radius.top + (o.radius.bottom - o.radius.top) * (pi / segs);
    const rArr = Array.isArray(o.radius) ? o.radius : null;
    const radiusAt = (f: number): number => {      // f in 0..segs
      if (rArr) { const i = Math.min(rArr.length - 2, Math.floor(f)), t = f - i; return rArr.length === 1 ? rArr[0] : rArr[i] + (rArr[i + 1] - rArr[i]) * t; }
      return rAt(f);
    };
    const centre: Vec3[] = [], tangent: Vec3[] = [], rad: number[] = [];
    for (let k = 0; k < R; k++) {
      const f = (k / (R - 1)) * segs, i = Math.min(segs - 1, Math.floor(f)), t = f - i;
      centre.push([P[i][0] + (P[i + 1][0] - P[i][0]) * t, P[i][1] + (P[i + 1][1] - P[i][1]) * t, P[i][2] + (P[i + 1][2] - P[i][2]) * t]);
      rad.push(radiusAt(f));
    }
    for (let k = 0; k < R; k++) { const a = centre[Math.max(0, k - 1)], b = centre[Math.min(R - 1, k + 1)]; tangent.push(vnorm(vsub(b, a))); }
    const n = Math.max(6, o.n ?? 14), open = o.open;
    const m = open ? Math.max(3, Math.round((n * (Math.PI * 2 - open.width)) / (Math.PI * 2)) + 1) : n;
    const th0 = open ? (open.angle ?? 0) + open.width / 2 : (o.offset ?? 0.5) / n * Math.PI * 2, span = open ? Math.PI * 2 - open.width : Math.PI * 2;
    const fold = o.folds, total = tangent.length;
    const rnd = rngSeed(o.hem?.seed ?? 1);
    const jag = Array.from({ length: m }, () => rnd());
    const spacing = vlen(vsub(centre[R - 1], centre[R - 2]));
    const outer: Vec3[][] = [], inner: Vec3[][] = [];
    for (let k = 0; k < R; k++) {
      const [u, v] = tubeFrame(tangent[k]), t = k / (R - 1), row: Vec3[] = [], row2: Vec3[] = [];
      for (let j = 0; j < m; j++) {
        const th = th0 + (open ? (j / (m - 1)) * span : (j / m) * span);
        const f = fold ? fold.depth * (0.3 + 0.7 * t) * Math.sin(fold.count * th + (fold.phase ?? 0) + 1.3 * t) : 0;
        const r = rad[k] + f, s = Math.sin(th), q = Math.cos(th) * flat;
        const dir: Vec3 = [u[0] * s + v[0] * q, u[1] * s + v[1] * q, u[2] * s + v[2] * q];
        let p: Vec3 = [centre[k][0] + dir[0] * r, centre[k][1] + dir[1] * r, centre[k][2] + dir[2] * r];
        let pi: Vec3 = [centre[k][0] + dir[0] * (r - thick), centre[k][1] + dir[1] * (r - thick), centre[k][2] + dir[2] * (r - thick)];
        if (o.hem && o.hem.ragged > 0 && k >= R - 2) {                // torn hem: pull the last rows up by a different amount per point (identical every run for one seed)
          const amt = Math.min(o.hem.ragged * jag[j], spacing * 2.5) * (k === R - 1 ? 1 : 0.35), tg = tangent[k];
          p = [p[0] - tg[0] * amt, p[1] - tg[1] * amt, p[2] - tg[2] * amt]; pi = [pi[0] - tg[0] * amt, pi[1] - tg[1] * amt, pi[2] - tg[2] * amt];
        }
        row.push(p); row2.push(pi);
      }
      outer.push(row); inner.push(row2);
    }
    void total;
    const verts: Vec3[] = [], faces: number[][] = [], idx = (g: number, k: number, j: number) => g * R * m + k * m + j;
    for (const g of [outer, inner]) for (let k = 0; k < R; k++) for (let j = 0; j < m; j++) verts.push(g[k][j]);
    const quad = (a: number, b: number, c: number, d: number, expect: Vec3) => {
      const A = verts[a], B = verts[b], D = verts[d], nrm = vcross(vsub(B, A), vsub(D, A));
      faces.push(vdot(nrm, expect) >= 0 ? [a, b, c, d] : [d, c, b, a]);
    };
    const cols = open ? m - 1 : m;
    for (let k = 0; k < R - 1; k++) for (let j = 0; j < cols; j++) {
      const j2 = (j + 1) % m, mid = vlerp(centre[k], centre[k + 1], 0.5);
      const oa = idx(0, k, j), ob = idx(0, k, j2), oc = idx(0, k + 1, j2), od = idx(0, k + 1, j);
      const cq = vscale(vadd(vadd(verts[oa], verts[ob]), vadd(verts[oc], verts[od])), 0.25), out = vsub(cq, mid);
      quad(oa, ob, oc, od, out);
      quad(idx(1, k, j), idx(1, k, j2), idx(1, k + 1, j2), idx(1, k + 1, j), vscale(out, -1));
    }
    for (let j = 0; j < cols; j++) {                                   // the cut edges at the top and the hem have thickness
      const j2 = (j + 1) % m;
      quad(idx(0, 0, j), idx(0, 0, j2), idx(1, 0, j2), idx(1, 0, j), vsub(verts[idx(0, 0, j)], verts[idx(0, 1, j)]));
      quad(idx(0, R - 1, j), idx(0, R - 1, j2), idx(1, R - 1, j2), idx(1, R - 1, j), vsub(verts[idx(0, R - 1, j)], verts[idx(0, R - 2, j)]));
    }
    if (open) for (const j of [0, m - 1]) for (let k = 0; k < R - 1; k++) {
      const nb = j === 0 ? 1 : m - 2;
      quad(idx(0, k, j), idx(0, k + 1, j), idx(1, k + 1, j), idx(1, k, j), vsub(verts[idx(0, k, j)], verts[idx(0, k, nb)]));
    }
    const part = this.mesh(name, joint, verts, faces, o);
    o.layers?.forEach((l, i) => {
      const r2 = Array.isArray(o.radius) ? o.radius.map((x) => x - l.inset * (i + 1)) : typeof o.radius === 'number' ? o.radius - l.inset * (i + 1) : { top: o.radius.top - l.inset * (i + 1), bottom: o.radius.bottom - l.inset * (i + 1) };
      this.cloth(`${name}_layer${i + 1}`, joint, { ...o, color: l.color, radius: r2, layers: undefined, thickness: thick, folds: o.folds ? { ...o.folds, depth: o.folds.depth * 0.6 } : undefined });
    });
    return part;
  }

  /** Free vertices and faces (world coordinates, counter-clockwise from outside; quads and polygons are fanned). `colors` = one 0xRRGGBB per vertex. */
  mesh(name: string, joint: string, verts: Vec3[], faces: number[][], o: PartOptions, colors?: number[]): Part {
    const part = this.base(name, joint, o);
    part.shape = 'mesh';
    if (colors) part.colors = colors;
    part.verts = verts.map((v) => this.local(joint, v, o));
    part.faces = faces;
    this.parts.push(part);
    return part;
  }
}

// ---- small vector helpers for limb / cloth
const vsub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vadd = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vscale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const vdot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vcross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vlen = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const vnorm = (a: Vec3): Vec3 => { const l = vlen(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const vlerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** Side (u, towards +X for a hanging tube) and front (v, towards +Z) axes of a tube running along `ax`: ring point angle a = centre + u sin a + v cos a, like `ringPoints`. */
function tubeFrame(ax: Vec3): [Vec3, Vec3] {
  let v = vsub([0, 0, 1], vscale(ax, ax[2]));
  if (vlen(v) < 0.2) v = vsub([0, 1, 0], vscale(ax, ax[1]));
  v = vnorm(v);
  return [vnorm(vcross(v, ax)), v];
}
const rngSeed = rng;

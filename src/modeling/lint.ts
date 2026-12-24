import { buildRestModel, loftMesh, type ModelDef, type Part, type Tri, type Vec3 } from './model';

/**
 * Model lint: finds the join defects that are easy to miss in a screenshot and impossible for an AI to circle. It works on the vertices you
 * placed (`loft` parts), in the rest pose, and needs no GPU. Run it from the inspector (`npm run ai -- inspect --unit ...` prints `lint`) or
 * call `lintModel(def)` yourself.
 *
 *  - `rim`: an end ring of a part lies only PARTLY inside the parts around it. That leaves a shelf, a sliver or a bright rim of end cap showing
 *    (a forearm wider than the upper arm it joins, a thigh poking out of shorts). Fix: pull the ring inside, or let it run on into the neighbour.
 *  - `gap`: an end ring is outside every other part but close to one (under `gapDistance`): the two parts nearly meet and leave a crack.
 *    Fix: overlap them by at least 0.05 units.
 *  - `exposed`: an end ring that nothing covers and nothing is near (a boot sole, the top of a helmet): usually intended; listed as info.
 */
export interface LintIssue {
  severity: 'warn' | 'info';
  kind: 'rim' | 'gap' | 'exposed';
  part: string;
  /** Height (world Y) of the end ring concerned. */
  y: number;
  message: string;
}

interface Instance { part?: Part; name: string; tris: Tri[]; rings: Vec3[][]; openStart: boolean; openEnd: boolean; min: Vec3; max: Vec3 }

/** The loft parts of a model in world rest-pose space, mirrored copies included. */
function instances(def: ModelDef): Instance[] {
  const rests = new Map<string, Vec3>();
  for (const j of def.joints) {
    const p = j.parent ? rests.get(j.parent)! : [0, 0, 0];
    rests.set(j.name, [p[0] + j.offset[0], p[1] + j.offset[1], p[2] + j.offset[2]]);
  }
  const out: Instance[] = [];
  for (const part of def.parts) {
    if (part.shape !== 'loft' || !part.rings || part.rings.length < 2 || part.rot || part.rotMat) continue;     // held (rotated) parts are not linted
    const emit = (joint: string, mirror: boolean, label: string) => {
      const r = rests.get(joint);
      if (!r) return;
      const c = part.pos ?? [0, 0, 0];
      const rings = part.rings!.map((ring) => ring.map((p): Vec3 => [(mirror ? -(p[0] + c[0]) : p[0] + c[0]) + r[0], p[1] + c[1] + r[1], p[2] + c[2] + r[2]]));
      const tris = loftMesh(rings, part.openStart ?? false, part.openEnd ?? false);
      const min: Vec3 = [1e9, 1e9, 1e9], max: Vec3 = [-1e9, -1e9, -1e9];
      for (const ring of rings) for (const p of ring) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
      out.push({ part, name: label, tris, rings, openStart: part.openStart ?? false, openEnd: part.openEnd ?? false, min, max });
    };
    emit(part.joint, false, part.name);
    if (part.mirrorTo) emit(part.mirrorTo, true, part.name + ' (mirrored)');
  }
  return out;
}

/** Ray parity test (a ray towards +X with a tiny tilt so it never runs along an edge). */
function inside(p: Vec3, inst: Instance): boolean {
  if (p[1] < inst.min[1] || p[1] > inst.max[1] || p[2] < inst.min[2] || p[2] > inst.max[2] || p[0] > inst.max[0]) return false;
  const d: Vec3 = [1, 0.00131, 0.00077];
  let hits = 0;
  for (const { p: [a, b, c] } of inst.tris) {
    const e1: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const h: Vec3 = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
    const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
    if (Math.abs(det) < 1e-12) continue;
    const s: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const u = (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]) / det;
    if (u < 0 || u > 1) continue;
    const q: Vec3 = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
    const v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) / det;
    if (v < 0 || u + v > 1) continue;
    if ((e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det > 0) hits++;
  }
  return hits % 2 === 1;
}

/** Distance along a ray to the nearest triangle of an instance (Infinity when it misses). */
function rayDistance(p: Vec3, d: Vec3, inst: Instance): number {
  let best = Infinity;
  for (const { p: [a, b, c] } of inst.tris) {
    const e1: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const h: Vec3 = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
    const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
    if (Math.abs(det) < 1e-12) continue;
    const s: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const u = (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]) / det;
    if (u < 0 || u > 1) continue;
    const q: Vec3 = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
    const v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) / det;
    if (v < 0 || u + v > 1) continue;
    const dist = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det;
    if (dist > 1e-6 && dist < best) best = dist;
  }
  return best;
}

const centroid = (r: Vec3[]): Vec3 => [r.reduce((s, p) => s + p[0], 0) / r.length, r.reduce((s, p) => s + p[1], 0) / r.length, r.reduce((s, p) => s + p[2], 0) / r.length];

export function lintModel(def: ModelDef, o: { gapDistance?: number; minRadius?: number } = {}): LintIssue[] {
  const gap = o.gapDistance ?? 0.09, minR = o.minRadius ?? 0.07;     // small parts (eyes, studs, straps) sit ON a surface: they are meant to be partly embedded
  const all = instances(def), issues: (LintIssue & { size: number })[] = [];
  for (const me of all) {
    if (me.name.endsWith('(mirrored)')) continue;                       // the mirror has the same relations
    const hasMirror = all.some((x) => x.name === me.name + ' (mirrored)');
    const others = all.filter((x) => x !== me && x.name.replace(' (mirrored)', '') !== me.name);
    const ends: [Vec3[], boolean, string][] = [[me.rings[0], me.openStart, 'first'], [me.rings[me.rings.length - 1], me.openEnd, 'last']];
    for (const [ring, open, which] of ends) {
      if (open) continue;
      const c = centroid(ring);
      const radius = ring.reduce((s, p) => s + Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]), 0) / ring.length;
      if (radius < minR) continue;
      // test points pulled 10% towards the ring centre, so a ring lying ON a neighbour's surface counts as inside it
      const pts: Vec3[] = [...ring.map((p): Vec3 => [c[0] + (p[0] - c[0]) * 0.9, c[1] + (p[1] - c[1]) * 0.9, c[2] + (p[2] - c[2]) * 0.9]), c];
      let inCount = 0;
      for (const p of pts) if (others.some((x) => inside(p, x))) inCount++;
      const centreIn = others.some((x) => inside(c, x));
      if (centreIn && inCount === 1) continue;                                // a hem, cuff or sleeve: the ring wraps round a neighbour on purpose
      const y = +c[1].toFixed(3), name = me.name + (hasMirror ? ' (and its mirror)' : '');
      if (inCount === pts.length) continue;                                   // fully buried: invisible
      if (inCount > 0) {
        issues.push({ severity: 'warn', kind: 'rim', part: name, y, size: radius * (1 - inCount / pts.length), message: `${which} ring at y=${y}: ${inCount}/${pts.length} points are inside neighbours, the rest stick out (a shelf or sliver shows). Pull the ring inside the neighbour or run it on into it.` });
        continue;
      }
      // the cap faces its neighbour when a ray from the ring (along the part's axis, outwards) hits it soon
      const inner = which === 'first' ? me.rings[1] : me.rings[me.rings.length - 2], ic = centroid(inner);
      const axis: Vec3 = [c[0] - ic[0], c[1] - ic[1], c[2] - ic[2]], al = Math.hypot(...axis) || 1;
      const dir: Vec3 = [axis[0] / al, axis[1] / al, axis[2] / al];
      let best = Infinity, who = '';
      for (const x of others) for (const p of [c, ...ring]) {
        const dd = rayDistance(p, dir, x);
        if (dd < best) { best = dd; who = x.name; }
      }
      if (best < gap) issues.push({ severity: 'warn', kind: 'gap', part: name, y, size: radius, message: `${which} ring at y=${y} is ${best.toFixed(3)} from '${who}' but not inside it: a crack. Overlap them by at least 0.05.` });
      else issues.push({ severity: 'info', kind: 'exposed', part: name, y, size: 0, message: `${which} ring at y=${y} is an open end cap (nothing covers it).` });
    }
  }
  issues.sort((p, q) => (p.severity === q.severity ? q.size - p.size : p.severity === 'warn' ? -1 : 1));
  return issues.map(({ size: _s, ...i }) => i);
}

// ---- surface checks: the defects that look plausible in one screenshot and wrong in motion ------------------------------------------------

/**
 * `lintSurfaces`: checks on the BUILT triangles (rest pose, no GPU).
 *  - `zfight`: triangles of two different parts lie in the same plane (within `eps`, default 0.003 cells) facing the same way and overlap: the GPU
 *    picks one per pixel and the surface speckles. Typical causes: a hole that was not cut so the skin under a panel is still there, a decal with
 *    no `lift`, two shells built from the same cells.
 *  - `normal`: more than 5% of a part's triangles are shaded with normals that point INTO the part (a wound-inside-out or mis-smoothed surface).
 *  - `degenerate`: triangles with no area or with NaN corners.
 */
export interface SurfaceIssue {
  severity: 'warn' | 'info';
  kind: 'zfight' | 'normal' | 'degenerate';
  part: string;
  /** zfight: the other part. */
  other?: string;
  count: number;
  /** A world position where it happens. */
  at: Vec3;
  message: string;
}

export function lintSurfaces(def: ModelDef, o: { eps?: number; cell?: number } = {}): SurfaceIssue[] {
  const eps = o.eps ?? 0.003, cell = o.cell ?? 0.2;
  interface T { part: number; c: Vec3; n: Vec3; r: number; P: Vec3[] }
  const issues: SurfaceIssue[] = [];
  const all: T[] = [];
  const grid = new Map<string, T[]>();
  const key = (x: number, y: number, z: number) => Math.floor(x / cell) + ',' + Math.floor(y / cell) + ',' + Math.floor(z / cell);
  def.parts.forEach((part, pi) => {
    const b = buildRestModel({ name: def.name, joints: def.joints, parts: [part] });
    const f = new Float32Array(b.vertices);
    let inverted = 0, tris = 0, degenerate = 0, firstBad: Vec3 | null = null, firstDeg: Vec3 | null = null;
    for (let t = 0; t + 2 < b.vertexCount; t += 3) {
      tris++;
      const P = [0, 1, 2].map((k) => [f[(t + k) * 8], f[(t + k) * 8 + 1], f[(t + k) * 8 + 2]] as Vec3);
      if (P.some((p) => !Number.isFinite(p[0] + p[1] + p[2]))) { degenerate++; continue; }
      const u: Vec3 = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]], w: Vec3 = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
      const cr: Vec3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], area = Math.hypot(cr[0], cr[1], cr[2]) / 2;
      const c: Vec3 = [(P[0][0] + P[1][0] + P[2][0]) / 3, (P[0][1] + P[1][1] + P[2][1]) / 3, (P[0][2] + P[1][2] + P[2][2]) / 3];
      if (area < 1e-9) { degenerate++; firstDeg = firstDeg ?? c; continue; }
      const n: Vec3 = [cr[0] / (2 * area), cr[1] / (2 * area), cr[2] / (2 * area)];
      let vx = 0, vy = 0, vz = 0;
      for (let k = 0; k < 3; k++) { vx += f[(t + k) * 8 + 3]; vy += f[(t + k) * 8 + 4]; vz += f[(t + k) * 8 + 5]; }
      if (n[0] * vx + n[1] * vy + n[2] * vz < -0.2 * Math.hypot(vx, vy, vz)) { inverted++; firstBad = firstBad ?? c; }
      const r = Math.sqrt(area);
      const item: T = { part: pi, c, n, r, P };
      all.push(item);
      const k = key(c[0], c[1], c[2]);
      const l = grid.get(k); if (l) l.push(item); else grid.set(k, [item]);
    }
    if (inverted > 0.05 * tris && tris > 0) issues.push({ severity: 'warn', kind: 'normal', part: part.name, count: inverted, at: firstBad!, message: `${inverted} of ${tris} triangles are shaded with normals that point into the part (inside-out winding, or smoothing across a fold)` });
    if (degenerate > 0) issues.push({ severity: degenerate > 4 ? 'warn' : 'info', kind: 'degenerate', part: part.name, count: degenerate, at: firstDeg ?? [0, 0, 0], message: `${degenerate} triangles have no area or a NaN corner` });
  });
  // a point strictly inside a triangle (barycentric margin 2%, so shared edges and corners of coplanar neighbours do not count)
  const within = (p: Vec3, t: T): boolean => {
    const [a, b, c] = t.P, n = t.n;
    const s = (x: Vec3, y: Vec3): number => ((y[1] - x[1]) * (p[2] - x[2]) - (y[2] - x[2]) * (p[1] - x[1])) * n[0] + ((y[2] - x[2]) * (p[0] - x[0]) - (y[0] - x[0]) * (p[2] - x[2])) * n[1] + ((y[0] - x[0]) * (p[1] - x[1]) - (y[1] - x[1]) * (p[0] - x[0])) * n[2];
    const area = ((b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1])) * n[0] + ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])) * n[1] + ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * n[2];
    if (Math.abs(area) < 1e-12) return false;
    return s(a, b) / area > 0.02 && s(b, c) / area > 0.02 && s(c, a) / area > 0.02;
  };
  const overlap = (a: T, b: T): boolean => within(b.c, a) || within(a.c, b) || b.P.some((p) => within(p, a)) || a.P.some((p) => within(p, b));
  const pairs = new Map<string, { a: number; b: number; count: number; at: Vec3 }>();
  for (const t of all) {
    const cx = Math.floor(t.c[0] / cell), cy = Math.floor(t.c[1] / cell), cz = Math.floor(t.c[2] / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const l = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!l) continue;
      for (const u of l) {
        if (u.part <= t.part) continue;
        const d: Vec3 = [u.c[0] - t.c[0], u.c[1] - t.c[1], u.c[2] - t.c[2]];
        if (Math.abs(t.n[0] * u.n[0] + t.n[1] * u.n[1] + t.n[2] * u.n[2]) < 0.97 || t.n[0] * u.n[0] + t.n[1] * u.n[1] + t.n[2] * u.n[2] < 0) continue;       // same facing only (back to back is harmless)
        if (Math.abs(d[0] * t.n[0] + d[1] * t.n[1] + d[2] * t.n[2]) > eps || Math.abs(d[0] * u.n[0] + d[1] * u.n[1] + d[2] * u.n[2]) > eps) continue;
        if (!overlap(t, u)) continue;       // they must actually overlap (a corner or the middle of one inside the other), not be coplanar neighbours
        const k = t.part + ':' + u.part, e = pairs.get(k);
        if (e) e.count++; else pairs.set(k, { a: t.part, b: u.part, count: 1, at: t.c });
      }
    }
  }
  for (const p of pairs.values()) {
    if (p.count < 3) continue;
    const A = def.parts[p.a].name, B = def.parts[p.b].name;
    issues.push({ severity: 'warn', kind: 'zfight', part: A, other: B, count: p.count, at: p.at, message: `${p.count} triangles of "${A}" and "${B}" lie in the same plane and overlap: the surface will speckle. Cut the hole under the panel, or give the decal a lift above the surface.` });
  }
  return issues.sort((x, y) => y.count - x.count);
}

// ---- smoothness: a line that wobbles --------------------------------------------------------------------------------------------------------

/**
 * `lintSmoothness(def)`: walks every line of every loft (along the rings and round them) and reports WOBBLES: two neighbouring points that each bend the
 * line by more than \`minBend\` (default 6 degrees) in OPPOSITE directions (an S: convex, then concave). A smooth body line bends one way for a long
 * stretch; a lump in a wing line, a dip in a roof line or a bad station value shows as an S. Creases are one big bend and are not reported;
 * lines that cross a wheel arch or a bumper corner legitimately wobble, so these are \`info\`, and ranked by the bend (worst first). \`at\` is the point.
 */
export interface SmoothIssue {
  severity: 'info';
  kind: 'wobble';
  part: string;
  /** 'along' = a line of fixed point index running through the rings, 'round' = one ring. */
  direction: 'along' | 'round';
  /** Which point index (along) or ring (round). */
  line: number;
  /** Where on that line the S is. */
  index: number;
  bendDegrees: number;
  at: Vec3;
  message: string;
}

export function lintSmoothness(def: ModelDef, o: { minBend?: number } = {}): SmoothIssue[] {
  const minBend = ((o.minBend ?? 6) * Math.PI) / 180;
  const issues: SmoothIssue[] = [];
  const unit = (a: Vec3, b: Vec3): Vec3 | null => { const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(d[0], d[1], d[2]); return l > 1e-6 ? [d[0] / l, d[1] / l, d[2] / l] : null; };
  const scan = (pts: Vec3[], closed: boolean, emit: (index: number, bend: number) => void) => {
    const n = pts.length;
    if (n < 4) return;
    const bends: { b: Vec3; a: number }[] = [];
    for (let j = 0; j < n; j++) {
      const p0 = pts[(j - 1 + n) % n], p1 = pts[j], p2 = pts[(j + 1) % n];
      if (!closed && (j === 0 || j === n - 1)) { bends.push({ b: [0, 0, 0], a: 0 }); continue; }
      const d0 = unit(p0, p1), d1 = unit(p1, p2);
      if (!d0 || !d1) { bends.push({ b: [0, 0, 0], a: 0 }); continue; }
      const dot = Math.max(-1, Math.min(1, d0[0] * d1[0] + d0[1] * d1[1] + d0[2] * d1[2]));
      const dv: Vec3 = [d1[0] - d0[0], d1[1] - d0[1], d1[2] - d0[2]], l = Math.hypot(dv[0], dv[1], dv[2]) || 1;
      bends.push({ b: [dv[0] / l, dv[1] / l, dv[2] / l], a: Math.acos(dot) });
    }
    for (let j = 0; j < (closed ? n : n - 1); j++) {
      const A = bends[j], B = bends[(j + 1) % n];
      if (A.a < minBend || B.a < minBend) continue;
      if (A.b[0] * B.b[0] + A.b[1] * B.b[1] + A.b[2] * B.b[2] < -0.3) emit((j + 1) % n, Math.min(A.a, B.a));
    }
  };
  for (const inst of instances(def)) {
    if (inst.name.endsWith('(mirrored)')) continue;
    const K = inst.rings.length, N = inst.rings[0].length;
    const cr = inst.part?.creases;
    const near = (list: number[] | undefined, i: number) => !!list && list.some((c) => Math.abs(c - i) <= 1);
    const push = (direction: 'along' | 'round', line: number, index: number, bend: number, at: Vec3) => { if (direction === 'along' ? near(cr?.rings, index) || near(cr?.points, line) : near(cr?.points, index) || near(cr?.rings, line)) return; issues.push({
      severity: 'info', kind: 'wobble', part: inst.name, direction, line, index, bendDegrees: +((bend * 180) / Math.PI).toFixed(1), at: [+at[0].toFixed(2), +at[1].toFixed(2), +at[2].toFixed(2)],
      message: `"${inst.name}": the line ${direction === 'along' ? 'through point ' + line : 'round ring ' + line} bends one way and then the other at ${direction === 'along' ? 'ring' : 'point'} ${index} (${((bend * 180) / Math.PI).toFixed(0)} degrees): an S where a smooth curve was meant`,
    }); };
    for (let i = 0; i < N; i++) { const line = inst.rings.map((r) => r[i]); scan(line, false, (k, b) => push('along', i, k, b, line[k])); }
    for (let k = 0; k < K; k++) scan(inst.rings[k], true, (i, b) => push('round', k, i, b, inst.rings[k][i]));
  }
  return issues.sort((a, b) => b.bendDegrees - a.bendDegrees);
}

/**
 * LANDMARKS: measure a model's side profile against a reference picture, feature by feature, instead of judging a face by eye.
 *
 * `modelProfile` cuts the model's rest pose with a vertical plane (x = 0 by default: the centre line of a face) and returns the front-most z at every height. The same curve for the
 * reference comes from `silhouetteCurves(...).front` (modeling/trace.ts). `findLandmarks` picks named features off a profile as local maxima and minima in height windows (the tip of
 * the nose is the most forward point between the eyes and the mouth, the point under it is the deepest between the tip and the upper lip...), and `compareLandmarks` lines the two
 * profiles up (a shared z offset from a band where they should agree, e.g. the forehead) and reports, per landmark, how far the model is from the reference in height and depth.
 * `faceLandmarks(eyeY, chinY)` gives the windows for a human face from two heights. The command is `node tools/idev.mjs landmarks --unit <id> --ref sheet.png ...` (docs/AI_GUIDE.md).
 * Pure code: runs in Node and in the browser. @experimental
 */
import type { ModelDef, Vec3 } from './model';

/** A profile: `[y, z]` samples sorted by height. */
export type Profile = [number, number][];

/**
 * The side profile of a model in its rest pose: for every height from `y0` to `y1` (step `step`), the front-most (`side: 'front'`, default) or back-most z where the surface crosses the
 * plane x = `x`. `skip(partName)` leaves parts out (eyes, hair, a hat). Heights with no surface are left out.
 */
export function modelProfile(def: ModelDef, o: { y0: number; y1: number; x?: number; step?: number; side?: 'front' | 'back'; skip?: (name: string) => boolean }): Profile {
  const x0 = o.x ?? 0, step = o.step ?? 0.004, n = Math.max(1, Math.round((o.y1 - o.y0) / step)), front = (o.side ?? 'front') === 'front';
  const best = new Float64Array(n + 1).fill(front ? -Infinity : Infinity);
  const rest = new Map<string, Vec3>();
  for (const j of def.joints) { const p = j.parent ? rest.get(j.parent) ?? [0, 0, 0] : [0, 0, 0]; rest.set(j.name, [p[0] + j.offset[0], p[1] + j.offset[1], p[2] + j.offset[2]]); }
  const put = (y: number, z: number) => { const i = Math.round((y - o.y0) / step); if (i < 0 || i > n) return; if (front ? z > best[i] : z < best[i]) best[i] = z; };
  const cut = (a: Vec3, b: Vec3) => {
    // the segment a-b crosses the plane: sample it finely between its two crossings (one triangle gives one segment in the plane)
    const ya = a[1], yb = b[1], k = Math.max(1, Math.ceil(Math.abs(yb - ya) / (step * 0.5)));
    for (let s = 0; s <= k; s++) { const t = s / k; put(ya + (yb - ya) * t, a[2] + (b[2] - a[2]) * t); }
  };
  for (const p of def.parts) {
    if (!p.verts || !p.faces || (o.skip && o.skip(p.name))) continue;
    const r = rest.get(p.joint) ?? [0, 0, 0];
    const V = p.verts.map((v) => [v[0] + r[0], v[1] + r[1], v[2] + r[2]] as Vec3);
    // a mirrored part (mirrorTo) has a copy at -x: its cut is the same profile at x0 = -x, so cut the copy too
    const copies: Vec3[][] = p.mirrorTo ? [V, V.map((v) => [-v[0], v[1], v[2]] as Vec3)] : [V];
    for (const W of copies) for (const f of p.faces) for (let i = 1; i + 1 < f.length; i++) {
      const tri = [W[f[0]], W[f[i]], W[f[i + 1]]], pts: Vec3[] = [];
      for (let e = 0; e < 3; e++) {
        const a = tri[e], b = tri[(e + 1) % 3], da = a[0] - x0, db = b[0] - x0;
        if (da === 0) pts.push(a);
        if ((da < 0 && db > 0) || (da > 0 && db < 0)) { const t = da / (da - db); pts.push([x0, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]); }
      }
      if (pts.length >= 2) cut(pts[0], pts[1]);
      else if (pts.length === 1) put(pts[0][1], pts[0][2]);
    }
  }
  const out: Profile = [];
  for (let i = 0; i <= n; i++) if (Number.isFinite(best[i])) out.push([o.y0 + i * step, best[i]]);
  return out;
}

/** A named feature of a profile: the most forward (`max`) or deepest (`min`) point between two heights, given as numbers or as the names of landmarks found before it. */
export interface LandmarkSpec { name: string; kind: 'max' | 'min'; from: number | string; to: number | string }
export interface Landmark { name: string; y: number; z: number }

/**
 * The landmarks of a face profile (facing +z) from the height of the eyes and of the bottom of the chin: the brow (glabella), the root of the nose (nasion), the tip of the nose, the
 * point under it (subnasale), the upper and the lower lip, the groove above the chin (mentolabial) and the most forward point of the chin (pogonion). The windows are proportions of
 * the face, so it works for any size; the dependent ones (nasion, subnasale, mentolabial) are searched between the landmarks around them.
 */
export function faceLandmarks(eyeY: number, chinY: number): LandmarkSpec[] {
  const u = eyeY - chinY, at = (f: number) => chinY + f * u;
  return [
    { name: 'glabella', kind: 'max', from: at(1.05), to: at(1.35) },
    { name: 'noseTip', kind: 'max', from: at(0.45), to: at(0.75) },
    { name: 'nasion', kind: 'min', from: 'noseTip', to: 'glabella' },
    { name: 'upperLip', kind: 'max', from: at(0.33), to: at(0.47) },
    { name: 'subnasale', kind: 'min', from: 'upperLip', to: 'noseTip' },
    { name: 'lowerLip', kind: 'max', from: at(0.18), to: at(0.33) },
    { name: 'mentolabial', kind: 'min', from: at(0.08), to: 'lowerLip' },
    { name: 'chin', kind: 'max', from: at(-0.05), to: at(0.14) },
  ];
}

/** Pick the landmarks off a profile (in the order given: a window may name landmarks found earlier). A landmark with nothing in its window is left out. */
export function findLandmarks(profile: Profile, spec: LandmarkSpec[]): Landmark[] {
  const found = new Map<string, Landmark>();
  for (const s of spec) {
    const lim = (v: number | string) => (typeof v === 'number' ? v : found.get(v)?.y);
    const a = lim(s.from), b = lim(s.to);
    if (a === undefined || b === undefined) continue;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    let pick: Landmark | null = null;
    for (const [y, z] of profile) {
      if (y <= lo || y >= hi) continue;                                    // strictly inside: a dependent window must not return its own end points
      if (!pick || (s.kind === 'max' ? z > pick.z : z < pick.z)) pick = { name: s.name, y, z };
    }
    if (pick) found.set(s.name, pick);
  }
  return spec.map((s) => found.get(s.name)).filter((l): l is Landmark => !!l);
}

export interface LandmarkDiff { name: string; model: Landmark; ref: Landmark; /** model minus reference, after lining up (cells) */ dy: number; dz: number }

/**
 * Compare a model profile with a reference profile landmark by landmark. The reference is shifted in z so the two agree on average over `align` (a height band where they should
 * match: the forehead), and in y by `alignY` if given. Returns the shift and, per landmark, the model's minus the reference's height and depth (positive dz = the model sticks out more).
 */
export function compareLandmarks(model: Profile, ref: Profile, spec: LandmarkSpec[], o: { align?: [number, number]; alignY?: number } = {}): { zShift: number; diffs: LandmarkDiff[] } {
  const zAt = (p: Profile, y: number) => {
    let i = 1; while (i < p.length - 1 && p[i][0] < y) i++;
    const a = p[i - 1], b = p[i]; if (!a || !b) return NaN;
    const t = (y - a[0]) / ((b[0] - a[0]) || 1); return a[1] + (b[1] - a[1]) * Math.max(0, Math.min(1, t));
  };
  const dyShift = o.alignY ?? 0;
  const shifted = ref.map(([y, z]) => [y + dyShift, z] as [number, number]);
  let zShift = 0;
  if (o.align) {
    let s = 0, c = 0;
    for (const [y, z] of model) if (y >= o.align[0] && y <= o.align[1]) { const r = zAt(shifted, y); if (Number.isFinite(r)) { s += z - r; c++; } }
    zShift = c ? s / c : 0;
  }
  const refP: Profile = shifted.map(([y, z]) => [y, z + zShift]);
  const m = findLandmarks(model, spec), r = findLandmarks(refP, spec);
  const diffs: LandmarkDiff[] = [];
  for (const lm of m) { const lr = r.find((q) => q.name === lm.name); if (lr) diffs.push({ name: lm.name, model: lm, ref: lr, dy: lm.y - lr.y, dz: lm.z - lr.z }); }
  return { zShift, diffs };
}

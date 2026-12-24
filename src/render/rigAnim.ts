import type { Object3D } from './sceneMesh';
import type { Pose } from '../world/life';

/**
 * Animating a CPU rig (`meshesFromModel(def, { nested: true, ... })`, the people and animals of the world): a pose is `{ joint: [rx, ry, rz] }` (Euler radians; keys that start with
 * `_` are extras such as `_bob`, `_y`: the root moves up by them). `blendPoses` mixes two, `RigAnimator` plays pose functions with crossfades and masked layers (aim the arms while the
 * legs walk, reload on top of a run), and `solveTwoBone` bends an arm or a leg so its end reaches a world point (hands on a gun, feet on stairs).
 * @experimental
 */
type V3 = [number, number, number];
type Q4 = [number, number, number, number];

/** Mix two poses: `t` 0 = a, 1 = b. A joint missing from one side counts as zero (rest) there. */
export function blendPoses(a: Pose, b: Pose, t: number): Pose {
  const out: Pose = {}, k = Math.min(1, Math.max(0, t));
  for (const j of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[j] ?? [0, 0, 0], y = b[j] ?? [0, 0, 0];
    out[j] = [x[0] + (y[0] - x[0]) * k, x[1] + (y[1] - x[1]) * k, x[2] + (y[2] - x[2]) * k];
  }
  return out;
}

/** Euler to quaternion, X then Y then Z (the convention of `Object3D.setEuler` and the world's rigs). */
export function eulerQuat(x: number, y: number, z: number): Q4 {
  const cx = Math.cos(x / 2), sx = Math.sin(x / 2), cy = Math.cos(y / 2), sy = Math.sin(y / 2), cz = Math.cos(z / 2), sz = Math.sin(z / 2);
  return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz, cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz];
}

export interface AnimLayer {
  /** Pose at `time` seconds since the layer started. */
  gen: (time: number) => Pose;
  /** Joints this layer controls (default all the joints it names). */
  joints?: string[];
  /** 0..1, how strongly it overrides what is below (faded in and out by `fade`). */
  weight: number;
  fade: number;
  /** Seconds since it started. */
  time: number;
  target: number;
}

/**
 * Plays poses on a rig's joint nodes. `play(gen, fade)` crossfades the base animation to a new pose function (`(time) => Pose`, e.g. `(t) => poseVillager(t, 1, false, t)`);
 * `overlay(name, gen, { joints, fade })` puts a layer over some joints (`joints: ['armR_u', 'armR_l', 'spine']`) until `clearOverlay(name)`. Call `update(dt)` once per frame
 * (it writes the joints' quaternions and the root's height; run `solveTwoBone` after it).
 */
export class RigAnimator {
  private base: { gen: (t: number) => Pose; time: number }[] = [];
  private fades: number[] = [];
  private layers = new Map<string, AnimLayer>();
  private rest: V3;
  /** Seconds the animator has run. */
  time = 0;
  constructor(readonly nodes: Record<string, Object3D>, readonly root: string) { const p = nodes[root].position; this.rest = [p[0], p[1], p[2]]; }

  /** Start a new base animation, fading from the current one over `fade` seconds (0 = at once). */
  play(gen: (time: number) => Pose, fade = 0.25): this {
    if (fade <= 0 || !this.base.length) { this.base = [{ gen, time: 0 }]; this.fades = [1]; return this; }
    this.base.push({ gen, time: 0 }); this.fades.push(0); this.fadeTime = fade; return this;
  }
  private fadeTime = 0.25;

  /** A layer over some joints. Calling it again with the same name replaces the pose function and keeps the fade running. */
  overlay(name: string, gen: (time: number) => Pose, o: { joints?: string[]; fade?: number; weight?: number } = {}): this {
    const old = this.layers.get(name);
    this.layers.set(name, { gen, joints: o.joints, weight: old ? old.weight : 0, fade: o.fade ?? 0.15, time: old ? old.time : 0, target: o.weight ?? 1 });
    return this;
  }
  /** Fade a layer out and remove it. */
  clearOverlay(name: string): this { const l = this.layers.get(name); if (l) l.target = -1; return this; }

  /** The pose at this moment (after crossfades and layers), without applying it. */
  evaluate(): Pose {
    let pose: Pose = {};
    for (let i = 0; i < this.base.length; i++) {
      const p = this.base[i].gen(this.base[i].time);
      pose = i === 0 ? p : blendPoses(pose, p, this.fades[i]);
    }
    for (const l of this.layers.values()) {
      const w = Math.max(0, l.weight); if (w <= 0) continue;
      const p = l.gen(l.time), mine: Pose = {};
      for (const j of l.joints ?? Object.keys(p)) if (p[j]) mine[j] = p[j];
      const mixed = blendPoses(pose, mine, w);
      for (const j of Object.keys(mine)) pose[j] = mixed[j];
    }
    return pose;
  }

  update(dt: number): void {
    this.time += dt;
    for (const b of this.base) b.time += dt;
    // crossfades: the newest animation fades in; when it is fully in, the older ones are dropped
    for (let i = 1; i < this.base.length; i++) this.fades[i] = Math.min(1, this.fades[i] + dt / Math.max(1e-3, this.fadeTime));
    for (let i = this.base.length - 1; i > 0; i--) if (this.fades[i] >= 1) { this.base.splice(0, i); this.fades.splice(0, i); this.fades[0] = 1; break; }
    for (const [name, l] of this.layers) {
      l.time += dt;
      const goal = Math.max(0, l.target), step = dt / Math.max(1e-3, l.fade);
      l.weight = l.weight < goal ? Math.min(goal, l.weight + step) : Math.max(goal, l.weight - step);
      if (l.target < 0 && l.weight <= 0) this.layers.delete(name);
    }
    const pose = this.evaluate();
    for (const [k, v] of Object.entries(pose)) { if (k.startsWith('_')) continue; const n = this.nodes[k]; if (n) n.quaternion = eulerQuat(v[0], v[1], v[2]); }
    const r = this.nodes[this.root];
    r.position = [this.rest[0], this.rest[1] + (pose._bob?.[0] ?? 0) + (pose._y?.[0] ?? 0), this.rest[2]];
  }
}

// ------------------------------------------------------------------------------------------------------------------------------------ two-bone IK
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const qmul = (a: Q4, b: Q4): Q4 => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qinv = (q: Q4): Q4 => [-q[0], -q[1], -q[2], q[3]];
const qnorm = (q: Q4): Q4 => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
function qrot(q: Q4, v: V3): V3 { const t = cross([q[0], q[1], q[2]], v).map((x) => x * 2) as V3, c = cross([q[0], q[1], q[2]], t); return [v[0] + q[3] * t[0] + c[0], v[1] + q[3] * t[1] + c[1], v[2] + q[3] * t[2] + c[2]]; }
function fromTo(a: V3, b: V3): Q4 {
  const d = dot(a, b);
  if (d > 0.999999) return [0, 0, 0, 1];
  if (d < -0.999999) { const ax = Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]); const n = norm(ax); return [n[0], n[1], n[2], 0]; }
  const c = cross(a, b); return qnorm([c[0], c[1], c[2], 1 + d]);
}
/** The rotation part of a column-major world matrix (scale divided out). */
function worldQuat(m: ArrayLike<number>): Q4 {
  const sx = Math.hypot(m[0], m[1], m[2]) || 1, sy = Math.hypot(m[4], m[5], m[6]) || 1, sz = Math.hypot(m[8], m[9], m[10]) || 1;
  const r00 = m[0] / sx, r10 = m[1] / sx, r20 = m[2] / sx, r01 = m[4] / sy, r11 = m[5] / sy, r21 = m[6] / sy, r02 = m[8] / sz, r12 = m[9] / sz, r22 = m[10] / sz;
  const tr = r00 + r11 + r22;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; return qnorm([(r21 - r12) / s, (r02 - r20) / s, (r10 - r01) / s, s / 4]); }
  if (r00 > r11 && r00 > r22) { const s = Math.sqrt(1 + r00 - r11 - r22) * 2; return qnorm([s / 4, (r01 + r10) / s, (r02 + r20) / s, (r21 - r12) / s]); }
  if (r11 > r22) { const s = Math.sqrt(1 + r11 - r00 - r22) * 2; return qnorm([(r01 + r10) / s, s / 4, (r12 + r21) / s, (r02 - r20) / s]); }
  const s = Math.sqrt(1 + r22 - r00 - r11) * 2; return qnorm([(r02 + r20) / s, (r12 + r21) / s, s / 4, (r10 - r01) / s]);
}
const wpos = (o: Object3D): V3 => [o.worldMatrix[12], o.worldMatrix[13], o.worldMatrix[14]];

/**
 * Two-bone inverse kinematics: turn `upper` (shoulder or hip) and `lower` (elbow or knee) so the `end` node (the hand or foot joint: a child of `lower`) reaches the world point
 * `target`. If it is out of reach the limb stretches straight towards it. `pole` is a world point the elbow/knee should bend towards (default: where it bends now, else straight
 * back / forward on the rig's z). `weight` 0..1 blends from the animated pose to the solved one (aim only while firing). Call it after `RigAnimator.update` and before the
 * frame is drawn; it reads and writes the joints' local rotations, so a skinned mesh follows. Returns the distance left between the end and the target (0 when reached).
 * Example: `solveTwoBone(rig.nodes, 'armR_u', 'armR_l', 'weapon', gunGripPoint)`.
 */
export function solveTwoBone(nodes: Record<string, Object3D>, upper: string, lower: string, end: string, target: V3, o: { pole?: V3; weight?: number } = {}): number {
  const U = nodes[upper], L = nodes[lower], E = nodes[end];
  if (!U || !L || !E) throw new Error(`solveTwoBone: unknown joint (${upper}, ${lower}, ${end})`);
  let top: Object3D = U; while (top.parent) top = top.parent;
  top.updateWorldMatrix();                                   // world matrices of the whole tree, from the animated local rotations
  const S = wpos(U), El = wpos(L), H = wpos(E), l1 = len(sub(El, S)), l2 = len(sub(H, El));
  if (l1 < 1e-6 || l2 < 1e-6) return 0;
  const to = sub(target, S), dist = len(to), u = norm(to);
  const d = Math.min(Math.max(dist, Math.abs(l1 - l2) + 1e-4), l1 + l2 - 1e-4);
  // the plane the limb bends in: towards the pole (or the current elbow)
  let hint = o.pole ? sub(o.pole, S) : sub(El, [(S[0] + H[0]) / 2, (S[1] + H[1]) / 2, (S[2] + H[2]) / 2]);
  hint = sub(hint, [u[0] * dot(hint, u), u[1] * dot(hint, u), u[2] * dot(hint, u)]);
  if (len(hint) < 1e-5) { const alt = Math.abs(u[1]) < 0.9 ? [0, 1, 0] as V3 : [0, 0, 1] as V3; hint = cross(cross(u, alt), u); }
  const p = norm(hint), cosA = (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const El2: V3 = [S[0] + u[0] * l1 * cosA + p[0] * l1 * sinA, S[1] + u[1] * l1 * cosA + p[1] * l1 * sinA, S[2] + u[2] * l1 * cosA + p[2] * l1 * sinA];
  const goal: V3 = dist > d ? [S[0] + u[0] * d, S[1] + u[1] * d, S[2] + u[2] * d] : target;
  // upper bone: turn S->El onto S->El2 (a world rotation), expressed in the parent's frame
  const w = Math.min(1, Math.max(0, o.weight ?? 1));
  const qU0 = worldQuat(U.worldMatrix), qP = U.parent ? worldQuat(U.parent.worldMatrix) : [0, 0, 0, 1] as Q4;
  const d1 = fromTo(norm(sub(El, S)), norm(sub(El2, S))), qU1 = qmul(d1, qU0);
  const localU = qnorm(qmul(qinv(qP), qU1));
  // lower bone: it was carried along by the upper turn; now turn El->H (as moved) onto El2->goal
  const qL0 = worldQuat(L.worldMatrix), carried = qrot(d1, norm(sub(H, El))), d2 = fromTo(carried, norm(sub(goal, El2))), qL1 = qmul(d2, qmul(d1, qL0));
  const localL = qnorm(qmul(qinv(qU1), qL1));
  const mix = (a: Q4, b: Q4): Q4 => { const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1; return qnorm([a[0] + (b[0] * s - a[0]) * w, a[1] + (b[1] * s - a[1]) * w, a[2] + (b[2] * s - a[2]) * w, a[3] + (b[3] * s - a[3]) * w]); };
  U.quaternion = mix(U.quaternion as Q4, localU); L.quaternion = mix(L.quaternion as Q4, localL);
  top.updateWorldMatrix();
  return len(sub(target, wpos(E)));
}

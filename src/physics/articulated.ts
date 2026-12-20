/**
 * Articulated rigid bodies for active ragdolls (CPU, XPBD: "Detailed Rigid Body Simulation with Extended Position Based
 * Dynamics"). Bodies carry collision spheres; joints are ball or hinge joints with limits and a MUSCLE: a spring-damper drive
 * that pulls the child towards a target orientation relative to its parent. A controller (see demos/ragdoll.ts) moves the
 * targets every frame; setting `strength` to 0 makes the body limp.
 *
 * Conventions: quaternions are [x, y, z, w]; the child's world orientation is  q_child = q_parent * q_rel;  a body's frame
 * origin is its centre of mass.
 */
export type V3 = [number, number, number];
export type Q = [number, number, number, number];

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
export const qmul = (a: Q, b: Q): Q => [
  a[3] * b[0] + b[3] * a[0] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] + b[3] * a[1] + a[2] * b[0] - a[0] * b[2],
  a[3] * b[2] + b[3] * a[2] + a[0] * b[1] - a[1] * b[0],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const qconj = (q: Q): Q => [-q[0], -q[1], -q[2], q[3]];
export const qnorm = (q: Q): Q => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
export const qrot = (q: Q, v: V3): V3 => {
  const t = mul(cross([q[0], q[1], q[2]], v), 2);
  return add(add(v, mul(t, q[3])), cross([q[0], q[1], q[2]], t));
};
export const qaxis = (axis: V3, angle: number): Q => { const s = Math.sin(angle / 2); return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)]; };
/** Shortest rotation taking unit vector a to unit vector b. */
export const qfromto = (a: V3, b: V3): Q => {
  const c = cross(a, b);
  const d = dot(a, b);
  if (d < -0.999999) { const ax = Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]); const l = len(ax); return qaxis(mul(ax, 1 / l), Math.PI); }
  return qnorm([c[0], c[1], c[2], 1 + d]);
};
/** Rotation vector (axis * angle) of a unit quaternion, taking the short way round. */
export const qlog = (q: Q): V3 => {
  let [x, y, z, w] = q;
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.hypot(x, y, z);
  if (s < 1e-9) return [2 * x, 2 * y, 2 * z];
  const ang = 2 * Math.atan2(s, w);
  return [x / s * ang, y / s * ang, z / s * ang];
};

export interface Sphere { c: V3; r: number }

export class Body {
  x: V3 = [0, 0, 0];
  q: Q = [0, 0, 0, 1];
  v: V3 = [0, 0, 0];
  w: V3 = [0, 0, 0];
  invM: number;
  /** inverse principal inertia in the body frame */
  invI: V3;
  xPrev: V3 = [0, 0, 0];
  qPrev: Q = [0, 0, 0, 1];
  spheres: Sphere[] = [];
  /** External force, applied on every substep until the controller changes it. */
  force: V3 = [0, 0, 0];
  constructor(readonly name: string, readonly mass: number, inertia: V3) {
    this.invM = mass > 0 ? 1 / mass : 0;
    this.invI = mass > 0 ? [1 / inertia[0], 1 / inertia[1], 1 / inertia[2]] : [0, 0, 0];
  }
  /** I^-1 * v in world space. */
  invIw(v: V3): V3 {
    const l = qrot(qconj(this.q), v);
    return qrot(this.q, [l[0] * this.invI[0], l[1] * this.invI[1], l[2] * this.invI[2]]);
  }
  /** Rotate by a small world-space rotation vector. */
  rotate(dth: V3) {
    const dq = qmul([dth[0] * 0.5, dth[1] * 0.5, dth[2] * 0.5, 0], this.q);
    this.q = qnorm([this.q[0] + dq[0], this.q[1] + dq[1], this.q[2] + dq[2], this.q[3] + dq[3]]);
  }
  pointVel(p: V3): V3 { return add(this.v, cross(this.w, sub(p, this.x))); }
}

export interface Joint {
  a: number;
  b: number;
  /** attachment point in the local frames of a and b */
  ra: V3;
  rb: V3;
  kind: 'ball' | 'hinge';
  /** ball: maximum angle (rad) between parent and child orientation, measured from the rest relative orientation */
  maxAngle?: number;
  /** hinge: axis in a's and b's local frames, reference vectors perpendicular to it, and the allowed angle range */
  axisA?: V3; axisB?: V3; refA?: V3; refB?: V3; lo?: number; hi?: number;
  /** muscle: target relative orientation (child relative to parent), stiffness (torque per radian) and damping */
  target: Q;
  stiffness: number;
  damping: number;
  /** per-joint muscle multiplier (controller): 0 = this joint is limp */
  gain?: number;
}

export interface Contact { body: number; p: V3; r: V3; lambda: number }

export class ArticulatedWorld {
  bodies: Body[] = [];
  joints: Joint[] = [];
  gravity = 19.6;
  groundY = 0;
  friction = 0.9;
  /** 0 = limp, 1 = full muscle strength (scales every joint's stiffness). */
  strength = 1;
  /** optional root stabiliser: drives body 0 towards an absolute orientation (the controller's stand-in for the balance a real pelvis gets from the trunk) */
  root: { q: Q; k: number } | null = null;
  substeps = 24;
  contacts: Contact[] = [];

  addBody(b: Body) { this.bodies.push(b); return this.bodies.length - 1; }
  addJoint(j: Joint) { this.joints.push(j); return this.joints.length - 1; }

  totalMass() { return this.bodies.reduce((s, b) => s + b.mass, 0); }
  com(): V3 {
    let p: V3 = [0, 0, 0], m = 0;
    for (const b of this.bodies) { p = add(p, mul(b.x, b.mass)); m += b.mass; }
    return mul(p, 1 / m);
  }
  comVel(): V3 {
    let p: V3 = [0, 0, 0], m = 0;
    for (const b of this.bodies) { p = add(p, mul(b.v, b.mass)); m += b.mass; }
    return mul(p, 1 / m);
  }

  /** Apply an impulse (momentum change) at a world point. */
  impulse(bi: number, P: V3, at: V3) {
    const b = this.bodies[bi];
    b.v = add(b.v, mul(P, b.invM));
    b.w = add(b.w, b.invIw(cross(sub(at, b.x), P)));
  }

  step(dt: number) {
    const n = this.substeps, h = dt / n;
    for (let s = 0; s < n; s++) this.substep(h);
  }

  private applyCorrection(a: Body | null, b: Body, theta: V3, alpha: number, h: number) {
    const c = len(theta);
    if (c < 1e-9) return;
    const n = mul(theta, 1 / c);
    const wa = a ? dot(n, a.invIw(n)) : 0;
    const wb = dot(n, b.invIw(n));
    const dl = c / (wa + wb + alpha / (h * h));
    b.rotate(mul(b.invIw(n), dl));
    if (a) a.rotate(mul(a.invIw(n), -dl));
  }

  private substep(h: number) {
    const g = this.gravity;
    for (const b of this.bodies) {
      b.xPrev = b.x; b.qPrev = b.q;
      b.v = add(b.v, mul(add([0, -g, 0], mul(b.force, b.invM)), h));
      b.x = add(b.x, mul(b.v, h));
      b.q = qnorm(qmul([b.w[0] * h * 0.5, b.w[1] * h * 0.5, b.w[2] * h * 0.5, 0], b.q).map((c, i) => c + b.q[i]) as Q);
    }
    // joints
    for (const j of this.joints) {
      const A = this.bodies[j.a], B = this.bodies[j.b];
      // attachment points must coincide
      const r1 = qrot(A.q, j.ra), r2 = qrot(B.q, j.rb);
      const d = sub(add(B.x, r2), add(A.x, r1));
      const c = len(d);
      if (c > 1e-9) {
        const nn = mul(d, 1 / c);
        const w1 = A.invM + dot(cross(r1, nn), A.invIw(cross(r1, nn)));
        const w2 = B.invM + dot(cross(r2, nn), B.invIw(cross(r2, nn)));
        const dl = c / (w1 + w2);
        A.x = add(A.x, mul(nn, dl * A.invM));
        B.x = sub(B.x, mul(nn, dl * B.invM));
        A.rotate(A.invIw(cross(r1, mul(nn, dl))));
        B.rotate(B.invIw(cross(r2, mul(nn, -dl))));
      }
      if (j.kind === 'hinge' && j.axisA && j.axisB && j.refA && j.refB) {
        const ap = qrot(A.q, j.axisA), ac = qrot(B.q, j.axisB);
        this.applyCorrection(A, B, cross(ac, ap), 0, h);
        const u = qrot(A.q, j.refA), v = qrot(B.q, j.refB);
        const axis = qrot(A.q, j.axisA);
        const phi = Math.atan2(dot(axis, cross(u, v)), dot(u, v));
        const lo = j.lo ?? -3, hi = j.hi ?? 3;
        const cl = Math.min(hi, Math.max(lo, phi));
        if (cl !== phi) this.applyCorrection(A, B, mul(axis, cl - phi), 0, h);
      } else if (j.kind === 'ball' && j.maxAngle !== undefined) {
        const rel = qmul(qconj(A.q), B.q);
        const restRel = j.target;
        const dev = qlog(qmul(qconj(restRel), rel));          // deviation of the relative orientation from the rest pose (parent frame)
        const ang = len(dev);
        if (ang > j.maxAngle) {
          const axisW = qrot(A.q, qrot(restRel, mul(dev, 1 / ang)));
          this.applyCorrection(A, B, mul(axisW, -(ang - j.maxAngle)), 0, h);
        }
      }
      // muscle: drive the relative orientation to the target
      const k = j.stiffness * this.strength * (j.gain ?? 1);
      if (k > 1e-6) {
        const desired = qmul(A.q, j.target);
        const err = qlog(qmul(desired, qconj(B.q)));
        this.applyCorrection(A, B, err, 1 / k, h);
      }
    }
    if (this.root && this.root.k > 1e-6) {
      const B0 = this.bodies[0];
      this.applyCorrection(null, B0, qlog(qmul(this.root.q, qconj(B0.q))), 1 / this.root.k, h);
    }
    // ground contacts
    this.contacts.length = 0;
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      for (const s of b.spheres) {
        const r = qrot(b.q, s.c);
        const p = add(b.x, r);
        const pen = this.groundY + s.r - p[1];
        if (pen <= 0) continue;
        const nn: V3 = [0, 1, 0];
        const w = b.invM + dot(cross(r, nn), b.invIw(cross(r, nn)));
        const dl = pen / w;
        b.x = add(b.x, mul(nn, dl * b.invM));
        b.rotate(b.invIw(cross(r, mul(nn, dl))));
        this.contacts.push({ body: i, p: [p[0], this.groundY, p[2]], r, lambda: dl });
      }
    }
    // velocities from positions
    for (const b of this.bodies) {
      b.v = mul(sub(b.x, b.xPrev), 1 / h);
      const dq = qmul(b.q, qconj(b.qPrev));
      const s = dq[3] < 0 ? -1 : 1;
      b.w = mul([dq[0], dq[1], dq[2]], (2 * s) / h);
      b.v = mul(b.v, 1 - 0.02 * h);
      { const sv = len(b.v); if (sv > 30) b.v = mul(b.v, 30 / sv); const sw = len(b.w); if (sw > 40) b.w = mul(b.w, 40 / sw); }
      b.w = mul(b.w, 1 - 0.5 * h);
    }
    // muscle damping: remove part of the relative angular velocity of each driven joint
    for (const j of this.joints) {
      const k = j.stiffness * this.strength * (j.gain ?? 1);
      if (k < 1e-6 && this.strength < 0.01) continue;
      const A = this.bodies[j.a], B = this.bodies[j.b];
      const rel = sub(B.w, A.w);
      const f = Math.min(0.5, j.damping * Math.max(this.strength * (j.gain ?? 1), 0.05) * h);
      // an equal and opposite angular impulse: the relative spin drops by the fraction f, split by the inverse inertias (a light arm takes
      // nearly all of the change, the heavy torso almost none; the old "half back to the parent" rule spun the torso with every arm wobble)
      const iB = (B.invIw([1, 0, 0])[0] + B.invIw([0, 1, 0])[1] + B.invIw([0, 0, 1])[2]) / 3;
      const iA = (A.invIw([1, 0, 0])[0] + A.invIw([0, 1, 0])[1] + A.invIw([0, 0, 1])[2]) / 3;
      const sB = iB + iA > 0 ? iB / (iB + iA) : 1;
      B.w = sub(B.w, mul(rel, f * sB));
      A.w = add(A.w, mul(rel, f * (1 - sB)));
    }
    // Coulomb friction at the contact points
    for (const c of this.contacts) {
      const b = this.bodies[c.body];
      const vp = add(b.v, cross(b.w, c.r));
      const vt: V3 = [vp[0], 0, vp[2]];
      const sp = len(vt);
      if (sp < 1e-9) continue;
      const t = mul(vt, 1 / sp);
      const wt = b.invM + dot(cross(c.r, t), b.invIw(cross(c.r, t)));
      const jn = c.lambda / h;
      const jt = Math.min(sp / wt, this.friction * jn);
      b.v = sub(b.v, mul(t, jt * b.invM));
      b.w = sub(b.w, b.invIw(cross(c.r, mul(t, jt))));
    }
  }
}
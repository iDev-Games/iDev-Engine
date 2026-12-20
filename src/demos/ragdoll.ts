import { ArticulatedWorld, qaxis, qconj, qmul, qnorm, qrot, type Body, type Q, type V3 } from '../physics/articulated';
import { buildDummy, DUMMY, J, type DummyBodies } from '../modeling/dummy';
import { SoftMesh } from '../render/softMesh';
import type { ParticleWorld } from '../physics/particles';
import type { FluidRenderer } from '../render/fluidRenderer';
import type { OrbitCamera } from '../render/camera';

const BONE_BASE = 1500;        // body slots (in the rigid-body buffer) the skinned mesh reads its bones from
const L1 = 0.85, L2 = 0.7;     // thigh and shin length (cells)
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => mul(a, 1 / (len(a) || 1));

/** Orientation whose local -Y points along `down` and whose local +X is as close to `right` as possible. */
function orientDown(down: V3, right: V3): Q {
  const y = mul(unit(down), -1);
  const x = unit(sub(right, mul(y, dot(right, y))));
  const z = cross(x, y);
  // rotation matrix with columns x, y, z -> quaternion
  const m00 = x[0], m10 = x[1], m20 = x[2], m01 = y[0], m11 = y[1], m21 = y[2], m02 = z[0], m12 = z[1], m22 = z[2];
  const tr = m00 + m11 + m22;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; return qnorm([(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s]); }
  if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; return qnorm([0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]); }
  if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; return qnorm([(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]); }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
  return qnorm([(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]);
}

type State = 'stand' | 'fall';

/**
 * An active ragdoll (Euphoria-style): every joint is a muscle driven towards a target by a controller that runs each frame:
 *  - balance: a capture-point rule (centre of mass + velocity / omega0) decides whether the dummy is stable over its feet;
 *  - stepping: when the capture point leaves the support, the nearer foot swings to it (2-bone IK feeds the leg muscles);
 *  - a limited "assist" force on the pelvis stands in for the weight shift a real body gets from its ankles and hips;
 *  - when it cannot recover it goes limp, braces with its arms towards the fall, and lies where physics puts it.
 * Nothing is animated: the motion is the result of the controller, the muscles and the contacts.
 */
export class Ragdoll {
  readonly w = new ArticulatedWorld();
  d: DummyBodies;
  state: State = 'stand';
  steps = 0;
  /** hold last stats for the HUD / tests */
  info = { tilt: 0, pelvisY: 1.9, capture: 0, com: [0, 0, 0] as V3, state: 'stand' as State };
  private plant: [number, number][] = [[-0.22, 0], [0.22, 0]];
  private stepFoot = -1;
  private stepT = 0;
  private stepFrom: [number, number] = [0, 0];
  private stepTo: [number, number] = [0, 0];
  private cool = 0;
  private fallTime = 0;
  private limp = false;
  assist = 1; assistY = 1; kp = 15; kd = 8;
  /** How fast (per second) the planted feet slide back under the body while it stands calmly. */
  recenterRate = 0.6;
  private legLen = [1.5, 1.5];
  private acc = 0;
  private age = 0;
  private vcs: V3 = [0, 0, 0];
  private hud!: HTMLDivElement;
  private mesh!: SoftMesh;
  private writeBuf = new Float32Array(12);

  private constructor(private device: GPUDevice, private world: ParticleWorld, private fluid: FluidRenderer, private camera: OrbitCamera) {
    this.d = buildDummy();
    this.w.bodies.push(...this.d.bodies);
    this.w.joints.push(...this.d.joints);
  }

  /** `Ragdoll.create(engine)` (preferred) or `Ragdoll.create(device, world, renderer, camera)`. */
  static async create(engine: { device: GPUDevice; world: ParticleWorld; renderer: FluidRenderer; camera: OrbitCamera }): Promise<Ragdoll>;
  static async create(device: GPUDevice, world: ParticleWorld, renderer: FluidRenderer, camera: OrbitCamera): Promise<Ragdoll>;
  static async create(a: GPUDevice | { device: GPUDevice; world: ParticleWorld; renderer: FluidRenderer; camera: OrbitCamera }, w?: ParticleWorld, f?: FluidRenderer, c?: OrbitCamera): Promise<Ragdoll> {
    const [device, world, fluid, camera] = 'world' in a ? [a.device, a.world, a.renderer, a.camera] as const : [a, w!, f!, c!] as const;
    const r = new Ragdoll(device, world, fluid, camera);
    r.mesh = await SoftMesh.create(device, world.softBuffers, DUMMY, { kind: 'bones', base: BONE_BASE }, 'dummy');
    fluid.softMeshes.push(r.mesh);
    r.writeBones();
    camera.target = [0, 2, 0];
    camera.distance = 8;
    camera.yaw = 0.7;
    camera.pitch = 0.16;
    let shift = false;
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Shift') shift = true;
      if (e.key === 'r' || e.key === 'R') r.reset();
      if (e.key === ' ') { e.preventDefault(); r.limp = !r.limp; }
    });
    window.addEventListener('keyup', (e) => { if (e.key === 'Shift') shift = false; });
    camera.onClick = (x, y) => {
      const ray = camera.rayFromPixel(x, y);
      r.shoveRay(ray.origin as V3, ray.dir as V3, shift ? 520 : 170);
    };
    const mk = (css: string, text: string) => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;pointer-events:none;font:13px system-ui,sans-serif;color:#fff;text-shadow:0 1px 3px #000;' + css; d.textContent = text; document.body.appendChild(d); return d; };
    mk('left:14px;bottom:12px;opacity:.85', 'Click the dummy to shove it  -  Shift+click: hard shove  -  Space: go limp / recover  -  R: reset  -  drag: orbit, wheel: zoom');
    r.hud = mk('left:14px;top:10px;font-size:14px;white-space:pre', '');
    return r;
  }

  reset() {
    const fresh = buildDummy();
    this.d = fresh;
    this.w.bodies.length = 0; this.w.joints.length = 0;
    this.w.bodies.push(...fresh.bodies); this.w.joints.push(...fresh.joints);
    this.state = 'stand'; this.limp = false; this.stepFoot = -1; this.cool = 0; this.fallTime = 0;
    this.vcs = [0, 0, 0]; this.acc = 0; this.legLen = [1.5, 1.5]; this.age = 0;
    this.plant = [[-0.22, 0], [0.22, 0]];
  }

  /** Push the body part under a world ray: an impulse along the ray at the hit point. Returns the hit body index or -1. */
  shoveRay(o: V3, dir: V3, impulse: number): number {
    let best = -1, bt = 1e9, bp: V3 = [0, 0, 0];
    this.w.bodies.forEach((b, i) => {
      for (const s of b.spheres) {
        const c = add(b.x, qrot(b.q, s.c));
        const oc = sub(o, c);
        const bq = dot(oc, dir), cq = dot(oc, oc) - (s.r + 0.05) ** 2;
        const disc = bq * bq - cq;
        if (disc < 0) continue;
        const t = -bq - Math.sqrt(disc);
        if (t > 0 && t < bt) { bt = t; best = i; bp = add(o, mul(dir, t)); }
      }
    });
    if (best >= 0) this.shove(best, [dir[0], dir[1] * 0.3, dir[2]], impulse, bp);
    return best;
  }
  shove(body: number, dir: V3, impulse: number, at?: V3) {
    const b = this.w.bodies[body];
    this.w.impulse(body, mul(unit(dir), impulse), at ?? b.x);
  }

  private foot(i: number): V3 { // ankle pivot world position of foot i (0 left, 1 right)
    const bi = i === 0 ? J.footL : J.footR;
    const b = this.w.bodies[bi];
    return add(b.x, qrot(b.q, this.d.pivotLocal[bi]));
  }
  private hip(i: number): V3 {
    const j = this.d.joints[(i === 0 ? J.legL_u : J.legR_u) - 1];
    const p = this.w.bodies[j.a];
    return add(p.x, qrot(p.q, j.ra));
  }

  /** Aim a leg at an ankle target: returns world orientations for thigh, shin. */
  private legIK(hip: V3, target: V3, fwd: V3, right: V3, stanceLen: number | null): { thigh: Q; shin: Q; shinDir: V3 } {
    let d = sub(target, hip);
    let D = len(d);
    const maxD = (L1 + L2) * 0.965;
    if (stanceLen !== null) { const L = Math.min(stanceLen, maxD); d = mul(d, L / D); D = L; } else if (D > maxD) { d = mul(d, maxD / D); D = maxD; }   // a stance leg is commanded to its standing length, which is what holds the pelvis up
    const du = unit(d);
    const cosH = Math.max(-1, Math.min(1, (L1 * L1 + D * D - L2 * L2) / (2 * L1 * D)));
    const aH = Math.acos(cosH);
    let a = cross(du, fwd);
    if (len(a) < 1e-4) a = right;
    a = unit(a);
    const thighDir = add(mul(du, Math.cos(aH)), mul(cross(a, du), Math.sin(aH)));
    const knee = add(hip, mul(thighDir, L1));
    const shinDir = unit(sub(target, knee));
    return { thigh: orientDown(thighDir, right), shin: orientDown(shinDir, right), shinDir };
  }

  private control(dt: number) {
    const w = this.w, B = w.bodies, JT = this.d.joints;
    const jt = (bodyIdx: number) => JT[bodyIdx - 1];
    const pel = B[J.pelvis], spine = B[J.spine];
    const fwdV = qrot(pel.q, [0, 0, 1]);
    const yaw = Math.atan2(fwdV[0], fwdV[2]);
    const qYaw = qaxis([0, 1, 0], yaw);
    const fwd: V3 = [Math.sin(yaw), 0, Math.cos(yaw)];
    const right: V3 = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const com = w.com(), vcRaw = w.comVel();
    // low-pass the velocity so contact jitter does not trigger steps
    const a = 1 - Math.exp(-dt / 0.06);
    this.vcs = [this.vcs[0] + (vcRaw[0] - this.vcs[0]) * a, this.vcs[1] + (vcRaw[1] - this.vcs[1]) * a, this.vcs[2] + (vcRaw[2] - this.vcs[2]) * a];
    const vc = this.vcs;
    const om0 = Math.sqrt(w.gravity / Math.max(com[1], 0.8));
    const cp: [number, number] = [com[0] + vc[0] / om0, com[2] + vc[2] / om0];
    const fL = this.foot(0), fR = this.foot(1);
    const torsoUp = qrot(spine.q, [0, 1, 0]);
    const tilt = Math.acos(Math.max(-1, Math.min(1, torsoUp[1])));
    // capture point distance from the support segment between the planted feet
    const sx = [this.plant[0][0], this.plant[1][0]], sz = [this.plant[0][1], this.plant[1][1]];
    const ex = sx[1] - sx[0], ez = sz[1] - sz[0];
    const tt = Math.max(0, Math.min(1, ((cp[0] - sx[0]) * ex + (cp[1] - sz[0]) * ez) / (ex * ex + ez * ez || 1)));
    const nx = sx[0] + ex * tt, nz = sz[0] + ez * tt;
    const capDist = Math.hypot(cp[0] - nx, cp[1] - nz);
    this.info = { tilt, pelvisY: pel.x[1], capture: capDist, com, state: this.state };

    this.age += dt;
    const settling = this.age < 0.9;   // grace period: the dummy settles from its rest pose into the standing pose
    // ---- state: fall detection ----
    if (this.state === 'stand' && (this.limp || !settling) && (this.limp || tilt > 0.95 || pel.x[1] < 1.3 || capDist > 2.1)) { this.state = 'fall'; this.fallTime = 0; }
    if (this.state === 'fall') this.fallTime += dt;

    const setTarget = (bodyIdx: number, q: Q) => { jt(bodyIdx).target = q; };
    const gain = (bodyIdx: number, g: number) => { jt(bodyIdx).gain = g; };

    if (this.state === 'fall') {
      // limp, with arms bracing towards the direction of the fall while the dummy is still above the ground
      for (let bi = 1; bi < B.length; bi++) gain(bi, 0.04);
      const fallDir = unit([vc[0] + (com[0] - pel.x[0]) * 2, 0, vc[2] + (com[2] - pel.x[2]) * 2]);
      const bracing = this.fallTime < 0.9 && !this.limp && len(vc) > 0.5;
      const armGain = bracing ? 0.9 : 0.05;
      for (const [u, l, sgn] of [[J.armL_u, J.armL_l, -1], [J.armR_u, J.armR_l, 1]] as const) {
        const reach = add(mul(fallDir, 1.0), [0, 0.2, 0]);
        gain(u, armGain); gain(l, armGain * 0.6);
        // upper arm points along the fall direction and slightly down
        const worldQ = orientDown(add(mul(fallDir, 0.9), [sgn * 0.15, -0.35, 0]), right);
        setTarget(u, qmul(qconj(spine.q), worldQ));
        setTarget(l, qaxis([1, 0, 0], -0.5));
        void reach;
      }
      w.strength = 1;
      w.root = null;
      pel.force = [0, 0, 0];
      return;
    }
    w.strength = 1;
    w.root = { q: qYaw, k: 9000 };

    // ---- stepping ----
    this.cool = Math.max(0, this.cool - dt);
    if (this.stepFoot < 0 && this.cool === 0 && !settling && capDist > 0.4) {
      // swing the foot nearer to the capture point onto it
      const dl = Math.hypot(cp[0] - fL[0], cp[1] - fL[2]), dr = Math.hypot(cp[0] - fR[0], cp[1] - fR[2]);
      this.stepFoot = dl < dr ? 0 : 1;
      const stance = this.plant[1 - this.stepFoot];
      this.stepFrom = [this.plant[this.stepFoot][0], this.plant[this.stepFoot][1]];
      let tx = cp[0] + (cp[0] - com[0]) * 0.3, tz = cp[1] + (cp[1] - com[2]) * 0.3;
      const dx = tx - stance[0], dz = tz - stance[1], dd = Math.hypot(dx, dz);
      const reach = 1.0;
      if (dd > reach) { tx = stance[0] + dx / dd * reach; tz = stance[1] + dz / dd * reach; }
      // keep the feet from crossing: stay on the foot's own side of the stance foot
      const side = this.stepFoot === 0 ? -1 : 1;
      const lateral = (tx - stance[0]) * right[0] + (tz - stance[1]) * right[2];
      if (lateral * side < 0.28) { const corr = side * 0.28 - lateral; tx += right[0] * corr; tz += right[2] * corr; }
      this.stepTo = [tx, tz];
      this.stepT = 0; this.steps++;
    } else if (this.stepFoot < 0 && this.cool === 0 && !settling && capDist < 0.2 && len(vc) < 0.8) {
      // settled: if a foot has ended up far from where it belongs under the body, step it back to a narrow stance
      let worst = -1, wd = 0.5;
      for (let i = 0; i < 2; i++) {
        const home: [number, number] = [pel.x[0] + right[0] * (i === 0 ? -0.22 : 0.22), pel.x[2] + right[2] * (i === 0 ? -0.22 : 0.22)];
        const e = Math.hypot(this.plant[i][0] - home[0], this.plant[i][1] - home[1]);
        if (e > wd) { wd = e; worst = i; }
      }
      if (worst >= 0) {
        this.stepFoot = worst;
        this.stepFrom = [this.plant[worst][0], this.plant[worst][1]];
        const s = worst === 0 ? -0.22 : 0.22;
        this.stepTo = [pel.x[0] + right[0] * s, pel.x[2] + right[2] * s];
        this.stepT = 0; this.steps++;
      }
    }
    // Standing calmly, the body slowly creeps off the middle of its feet (the inverted pendulum held up by the limited assist force has a very
    // slow unstable mode). Instead of waiting for a fall, slide the planted feet back under the body: the legs never lean far enough for
    // gravity to win, the movement is a few millimetres per second and invisible, and a push still makes the dummy take real steps.
    if (this.stepFoot < 0 && !settling && len(vc) < 0.15 && tilt < 0.1 && capDist < 0.15) {
      const k = Math.min(1, dt * this.recenterRate);
      for (let i = 0; i < 2; i++) {
        const side = i === 0 ? -0.22 : 0.22;
        const hx = pel.x[0] + right[0] * side, hz = pel.x[2] + right[2] * side;
        const f = i === 0 ? fL : fR;
        if (Math.hypot(f[0] - this.plant[i][0], f[2] - this.plant[i][1]) < 0.12) this.plant[i] = [this.plant[i][0] + (hx - this.plant[i][0]) * k, this.plant[i][1] + (hz - this.plant[i][1]) * k];
      }
    }
    let tFoot: [V3, V3] = [[this.plant[0][0], 0.25, this.plant[0][1]], [this.plant[1][0], 0.25, this.plant[1][1]]];
    if (this.stepFoot >= 0) {
      this.stepT += dt;
      const T = 0.34, u = Math.min(1, this.stepT / T);
      const e = u * u * (3 - 2 * u);
      const lift = 0.42 * Math.sin(Math.PI * u);
      const p: V3 = [this.stepFrom[0] + (this.stepTo[0] - this.stepFrom[0]) * e, 0.25 + lift, this.stepFrom[1] + (this.stepTo[1] - this.stepFrom[1]) * e];
      tFoot[this.stepFoot] = p;
      if (u >= 1) { this.plant[this.stepFoot] = [this.stepTo[0], this.stepTo[1]]; this.stepFoot = -1; this.cool = 0.25; }
    }
    // a planted foot keeps its target; only if it has been dragged far away does the plant move to where the foot is
    for (let i = 0; i < 2; i++) if (i !== this.stepFoot) { const f = i === 0 ? fL : fR; if (Math.hypot(f[0] - this.plant[i][0], f[2] - this.plant[i][1]) > 0.5) this.plant[i] = [f[0], f[2]]; tFoot[i] = [this.plant[i][0], 0.25, this.plant[i][1]]; }

    // ---- legs: IK to the foot targets, muscles follow ----
    for (let i = 0; i < 2; i++) {
      const hip = this.hip(i);
      if (this.stepFoot === i) this.legLen[i] = Math.min((L1 + L2) * 0.965, len(sub(tFoot[i], hip)));
      else this.legLen[i] += Math.max(-1.2 * dt, Math.min(1.2 * dt, (L1 + L2) * 0.965 - this.legLen[i]));   // stance leg extends at a limited rate (no catapulting)
      const ik = this.legIK(hip, tFoot[i], fwd, right, this.stepFoot === i ? null : this.legLen[i]);
      const ub = i === 0 ? J.legL_u : J.legR_u, lb = i === 0 ? J.legL_l : J.legR_l, fb = i === 0 ? J.footL : J.footR;
      gain(ub, 1); gain(lb, 1); gain(fb, 1);
      setTarget(ub, qmul(qconj(pel.q), ik.thigh));
      { const l = qrot(qconj(B[ub].q), ik.shinDir); setTarget(lb, qaxis([1, 0, 0], Math.max(-0.04, Math.min(2.5, Math.atan2(-l[2], -l[1]))))); }
      const flat = this.stepFoot === i ? qmul(qYaw, qaxis([1, 0, 0], 0.12)) : qYaw;
      setTarget(fb, qmul(qconj(B[lb].q), flat));
    }
    // ---- trunk, head, arms ----
    setTarget(J.spine, qmul(qconj(pel.q), qYaw));
    setTarget(J.head, qmul(qconj(spine.q), qYaw));
    gain(J.spine, 1); gain(J.head, 1);
    // arms swing a little against the stepping foot and spread when the body is off balance
    const spread = 0.16 + Math.min(0.9, capDist * 0.9);
    setTarget(J.armL_u, qmul(qaxis([0, 0, 1], -spread), qaxis([1, 0, 0], this.stepFoot === 0 ? 0.35 : -0.15)));
    setTarget(J.armR_u, qmul(qaxis([0, 0, 1], spread), qaxis([1, 0, 0], this.stepFoot === 1 ? 0.35 : -0.15)));
    setTarget(J.armL_l, qaxis([1, 0, 0], -0.25));
    setTarget(J.armR_l, qaxis([1, 0, 0], -0.25));
    gain(J.armL_u, 1); gain(J.armR_u, 1); gain(J.armL_l, 1); gain(J.armR_l, 1);

    // ---- assist: a limited horizontal force on the pelvis towards the middle of the support ----
    let cx = (this.plant[0][0] + this.plant[1][0]) / 2, cz = (this.plant[0][1] + this.plant[1][1]) / 2;
    if (this.stepFoot >= 0) { const st = this.plant[1 - this.stepFoot]; cx = (st[0] + this.stepTo[0]) / 2; cz = (st[1] + this.stepTo[1]) / 2; }
    const M = w.totalMass(), maxF = 0.42 * M * w.gravity;
    const Kp = this.kp * M, Kd = this.kd * M;
    let fx = Kp * (cx - pel.x[0]) - Kd * pel.v[0], fz = Kp * (cz - pel.x[2]) - Kd * pel.v[2];
    const fl = Math.hypot(fx, fz);
    if (fl > maxF) { fx *= maxF / fl; fz *= maxF / fl; }
    const fy = Math.max(0, Math.min(0.5 * M * w.gravity, 25 * M * (1.8 - pel.x[1]) - 2 * 5 * M * vc[1]));
    pel.force = [fx * this.assist, fy * this.assistY, fz * this.assist];
  }

  private writeBones() {
    const dev = this.device;
    const bodies = this.world.softBuffers.bodies;
    this.w.bodies.forEach((b: Body, i: number) => {
      const p = add(b.x, qrot(b.q, this.d.pivotLocal[i]));
      const f = this.writeBuf;
      f.set([p[0], p[1], p[2], b.mass, 0, 0, 0, 0, b.q[0], b.q[1], b.q[2], b.q[3]]);
      dev.queue.writeBuffer(bodies, (BONE_BASE + i) * 144, f);
    });
  }

  update(dtReal: number) {
    // fixed internal timestep: controller + solver behave identically at any frame rate
    const DT = 1 / 480;
    this.acc = Math.min(this.acc + dtReal, 0.05);
    this.w.substeps = 12;
    while (this.acc >= DT) { this.control(DT); this.w.step(DT); this.acc -= DT; }
    this.writeBones();
    const pel = this.w.bodies[J.pelvis];
    this.camera.target = [pel.x[0], 2.0, pel.x[2]];
    this.fluid.shadowFocus = { center: [pel.x[0], 1, pel.x[2]], radius: 24 };
    const i = this.info;
    this.hud.textContent = `${this.state === 'stand' ? (this.stepFoot >= 0 ? 'STEPPING' : 'BALANCED') : (this.limp ? 'LIMP' : 'FALLING')}   steps ${this.steps}   tilt ${(i.tilt * 57.3).toFixed(0)} deg   capture ${i.capture.toFixed(2)}`;
  }
}
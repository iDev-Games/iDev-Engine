/**
 * A BODY ANIMATOR for people on the shared human skeleton (HUMAN_JOINTS: pelvis, spine, head, armL/R_u/_l, legL/R_u/_l): where `poseVillager` is a few sine waves, this keeps a little state
 * per person so the body behaves like one:
 *  - STANDING: breathing (the chest rises and the shoulders lift on a 4 s cycle), a slow WEIGHT SHIFT from one leg to the other every 4 to 9 s (the hip drops, the unloaded knee softens,
 *    the spine counter-rolls), and a faint sway, so nobody stands frozen.
 *  - WALKING: the pelvis rotates and drops with each step and the shoulders counter-rotate against it, the head stays level, the arms swing opposite the legs a little late with the elbow
 *    bending more as the arm comes forward, and the knees flex through the stance as well as the swing.
 *  - STARTING, STOPPING and TURNING: the spine leans forward while speeding up and back while stopping, rolls into a turn, and the head leads the turn.
 *  - TALKING: gestures (the right hand rises, now and then the left) held for about a second, a nod on the stressed syllables (`speech` 0..1, e.g. `PersonFace`'s jaw), a lean to the listener.
 * Pure code (numbers in, a `Pose` out): `update(dt, input)` per person per frame, then add the head turn of `PersonFace` and `applyPose`. Rotation convention as `poseVillager`:
 * `rx > 0` swings a hanging limb backwards and tilts the spine forwards, `rz > 0` swings a limb to +x, `ry` turns towards +x. Keys starting with `_` are root offsets (`_bob`: up). @experimental
 */
import type { Euler, Pose } from './life';

export interface BodyInput {
  /** Walk cycle phase in cycles (it advances with the distance walked) and the walking speed 0..1. */
  cycle: number; speed01: number;
  /** The way the body faces, radians (for the turn rate). */
  heading: number;
  talking?: boolean;
  /** How hard the current syllable is stressed 0..1 (nods and gesture accents). */
  speech?: number;
}

const S = (c: number): number => Math.sin(c * Math.PI * 2);
const C = (c: number): number => Math.cos(c * Math.PI * 2);
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
const damp = (cur: number, target: number, rate: number, dt: number): number => cur + (target - cur) * (1 - Math.exp(-rate * dt));

/** A one-off gesture played over the body pose: a startled flinch, or cowering with the hands over the head. Each blends towards its target angles with an envelope. */
export type Reaction = 'flinch' | 'cower';
const REACTIONS: Record<Reaction, { dur: number; attack: number; release: number; to: Record<string, Euler>; bob: number }> = {
  flinch: { dur: 0.95, attack: 0.07, release: 0.7, bob: -0.07, to: { spine: [0.22, 0, 0], head: [0.2, 0, 0], armR_u: [-0.9, 0, 0.25], armR_l: [-1.3, 0, 0], armL_u: [-0.9, 0, -0.25], armL_l: [-1.3, 0, 0], legR_u: [-0.22, 0, 0], legL_u: [-0.22, 0, 0], legR_l: [0.4, 0, 0], legL_l: [0.4, 0, 0] } },
  cower: { dur: 2.4, attack: 0.16, release: 0.7, bob: -0.5, to: { spine: [0.5, 0, 0], head: [0.4, 0, 0], armR_u: [-2.0, 0, 0.3], armR_l: [-2.4, 0, 0], armL_u: [-2.0, 0, -0.3], armL_l: [-2.4, 0, 0], legR_u: [-1.0, 0, 0.1], legL_u: [-1.0, 0, -0.1], legR_l: [1.7, 0, 0], legL_l: [1.7, 0, 0] } },
};

export class PersonAnimator {
  private t = 0;
  private rng: () => number;
  private lastSpeed = 0; private lastHeading: number | null = null;
  private accel = 0; private turn = 0;
  private shift = 0; private shiftTarget = 0; private nextShift = 2;
  private gestureR = 0; private gestureL = 0; private gestureRT = 0; private gestureLT = 0; private nextGesture = 0.6;
  private gesturePose = { r: [-0.5, -0.7, 0.1] as Euler, l: [-0.3, -0.5, -0.1] as Euler };
  private talk = 0;
  private nod = 0;
  private fx: { kind: Reaction; t: number; strength: number } | null = null;

  constructor(seed = 1) {
    let a = (seed * 2246822519) >>> 0 || 1;
    this.rng = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    this.t = this.rng() * 20;                       // everybody breathes out of step
    this.nextShift = this.t + 3 + this.rng() * 4;
  }

  /** Play a reaction now (it replaces one still running). `strength` 0..1 scales how far the body goes. */
  trigger(kind: Reaction, strength = 1): void { this.fx = { kind, t: 0, strength: clamp(strength, 0, 1) }; }
  /** The reaction playing now, if any. */
  get reacting(): Reaction | null { return this.fx ? this.fx.kind : null; }

  update(dt: number, i: BodyInput): Pose {
    dt = clamp(dt, 1e-3, 0.1);
    this.t += dt;
    const a = clamp(i.speed01, 0, 1), still = 1 - a, c = i.cycle, t = this.t;

    // acceleration and turn rate, smoothed: they lean the body
    const acc = (a - this.lastSpeed) / dt; this.lastSpeed = a;
    this.accel = damp(this.accel, clamp(acc, -4, 4), 6, dt);
    let rate = 0;
    if (this.lastHeading !== null) { let d = i.heading - this.lastHeading; d = Math.atan2(Math.sin(d), Math.cos(d)); rate = d / dt; }
    this.lastHeading = i.heading;
    this.turn = damp(this.turn, clamp(rate, -3, 3), 5, dt);

    // weight shift while standing: a new side every few seconds, eased
    if (t >= this.nextShift) { this.shiftTarget = this.shiftTarget > 0.3 ? -0.6 - this.rng() * 0.4 : this.shiftTarget < -0.3 ? 0.6 + this.rng() * 0.4 : (this.rng() < 0.5 ? -1 : 1) * (0.6 + this.rng() * 0.4); this.nextShift = t + 4 + this.rng() * 5; }
    this.shift = damp(this.shift, this.shiftTarget, 1.1, dt);
    const sh = this.shift * still;

    // talking: gestures, held for about a second, now and then
    this.talk = damp(this.talk, i.talking ? 1 : 0, 3, dt);
    if (i.talking && t >= this.nextGesture) {
      const right = this.rng() < 0.7;
      const g: Euler = [-0.35 - this.rng() * 0.5, -0.5 - this.rng() * 0.7, (this.rng() - 0.5) * 0.3];
      if (right) { this.gesturePose.r = g; this.gestureRT = 1; } else { this.gesturePose.l = g; this.gestureLT = 1; }
      this.nextGesture = t + 1.1 + this.rng() * 2.2;
    }
    this.gestureRT = Math.max(0, this.gestureRT - dt / 1.1); this.gestureLT = Math.max(0, this.gestureLT - dt / 1.1);
    this.gestureR = damp(this.gestureR, Math.sin(Math.PI * Math.min(1, 1 - this.gestureRT)) * (this.gestureRT > 0 ? 1 : 0), 9, dt);
    this.gestureL = damp(this.gestureL, Math.sin(Math.PI * Math.min(1, 1 - this.gestureLT)) * (this.gestureLT > 0 ? 1 : 0), 9, dt);
    const env = clamp(i.speech ?? 0, 0, 1);
    this.nod = damp(this.nod, env * this.talk, 12, dt);

    // breathing: a 4 s cycle, the chest rises in front and the shoulders lift
    const br = Math.sin(t * 1.6);

    // walking: pelvis and shoulders counter-rotate, the hips drop on the swing side
    const pelvisYaw = 0.13 * a * S(c), pelvisRoll = 0.045 * a * C(c);
    const stride = (side: number): { thigh: number; knee: number } => {
      const ph = c + (side > 0 ? 0 : 0.5), s = S(ph);
      return { thigh: 0.78 * a * s, knee: Math.max(0, -0.95 * a * S(ph + 0.25)) + 0.12 * a * Math.abs(s) };
    };
    const R = stride(1), L = stride(-1);                    // R: the right leg (+x)

    // arms: opposite the legs, a little late; the elbow bends more as the arm comes forward
    const armR = -0.72 * a * S(c - 0.06), armL = 0.72 * a * S(c - 0.06);
    const elbow = (swing: number): number => -(0.16 + 0.26 * a + 0.4 * a * Math.max(0, -swing / 0.72 / Math.max(a, 1e-3)));

    // relaxed stance when standing: the arms hang a little away from the body and the hands turn in
    const hangR = 0.07 + 0.012 * br * still, hangL = -(0.07 + 0.012 * br * still);

    const lean = clamp(0.05 * this.accel, -0.1, 0.1);        // forward while speeding up, back while stopping
    const roll = clamp(-0.1 * this.turn * a, -0.12, 0.12);   // into the turn

    const talkLean = 0.04 * this.talk, gR = this.gestureR, gL = this.gestureL;
    const pose: Pose = {
      pelvis: [0.01 * Math.sin(t * 0.37) * still, pelvisYaw, pelvisRoll + 0.04 * sh],
      spine: [0.03 * a + 0.02 * br * still + lean + talkLean + 0.03 * this.nod, -pelvisYaw * 1.25 + 0.015 * Math.sin(t * 0.3) * still, -0.5 * pelvisRoll - 0.03 * sh + roll],
      head: [-0.03 - 0.03 * a + 0.02 * Math.sin(t * 0.7) * still + 0.07 * this.nod - 0.5 * lean, pelvisYaw * 0.35 + this.turn * 0.16 * a + 0.06 * Math.sin(t * 0.4) * still, -0.5 * roll + 0.02 * sh],
      legR_u: [R.thigh - 0.02 * Math.max(0, -sh) * still, 0, 0.012 * Math.max(0, sh)], legL_u: [L.thigh - 0.02 * Math.max(0, sh) * still, 0, -0.012 * Math.max(0, -sh)],
      legR_l: [R.knee + 0.09 * Math.max(0, -sh) * still, 0, 0], legL_l: [L.knee + 0.09 * Math.max(0, sh) * still, 0, 0],
      armR_u: [armR - 0.012 * br * still + gR * this.gesturePose.r[0], 0, hangR + gR * this.gesturePose.r[2]],
      armL_u: [armL + 0.012 * br * still + gL * this.gesturePose.l[0], 0, hangL + gL * this.gesturePose.l[2]],
      armR_l: [elbow(armR) + gR * this.gesturePose.r[1], 0, 0],
      armL_l: [elbow(armL) + gL * this.gesturePose.l[1], 0, 0],
      _bob: [0.045 * a * Math.abs(S(c)) - 0.004 * sh * sh * still, 0, 0],
    };
    // breathing lifts the shoulders: a hair of z on the shoulder joints
    (pose.armR_u as Euler)[2] += 0.008 * br * still; (pose.armL_u as Euler)[2] -= 0.008 * br * still;
    // a reaction in progress: blend the joints it names towards its pose
    if (this.fx) {
      const fx = this.fx, def = REACTIONS[fx.kind];
      fx.t += dt;
      if (fx.t >= def.dur) this.fx = null;
      else {
        const env = Math.min(1, fx.t / def.attack) * Math.min(1, (def.dur - fx.t) / def.release) * fx.strength;
        const e = env * env * (3 - 2 * env);
        for (const j in def.to) { const cur = pose[j] ?? [0, 0, 0], tg = def.to[j]; pose[j] = [cur[0] + (tg[0] - cur[0]) * e, cur[1] + (tg[1] - cur[1]) * e, cur[2] + (tg[2] - cur[2]) * e]; }
        pose._bob = [pose._bob[0] + def.bob * e, 0, 0];
      }
    }
    return pose;
  }
}

import { Group, type Mesh } from '../render/sceneMesh';
import type { Material } from '../render/material';
import { meshesFromModel } from '../render/modelMeshes';
import { eulerQuat } from '../render/rigAnim';
import type { ModelDef } from '../modeling/model';
import { fpsArm, fpsPoseAngles, FPS_POSES, FPS_WRIST, type FpsArmOptions } from '../modeling/fpsArms';

type V3 = [number, number, number];
type Q4 = [number, number, number, number];
type Angles = Record<string, V3>;

/** Where one arm holds the weapon: the wrist, the direction the forearm comes from (towards the elbow, so the arm lies from the elbow to the wrist), how the palm faces and a finger pose. */
export interface ArmHold {
  /** The wrist, in the viewmodel's space (cells; the weapon's origin is its grip, +Z forward). */
  wrist: V3;
  /** A point (or direction from the wrist) towards the elbow: only the direction matters, the forearm keeps its length. */
  towardsElbow: V3;
  /** Roll of the hand about the forearm in radians: 0 = palm down, back of the hand up; -pi/2 = palm facing left (a right hand round a pistol grip). Ignored when `palm` is given. */
  roll?: number;
  /** The direction the palm faces (viewmodel space): the roll is worked out so the palm turns as near to it as the forearm allows. */
  palm?: V3;
  /** A finger pose from `FPS_POSES` (default 'grip') and how far it goes from open (0..1). */
  pose?: string;
  amount?: number;
  /** Extra bend of single joints on top of the pose (radians `[rx, ry, rz]`): e.g. `index_0` etc. to lay the trigger finger straight while the others grip. */
  extra?: Angles;
  /** The idle animations this hand may play while you stand still (names of `IDLE_CLIPS`; default the free-hand set; `[]` = none). */
  idle?: string[];
}

export interface ViewmodelArmsOptions {
  right: ArmHold;
  left: ArmHold;
  /** Materials by the first word of the part name: `skin`, `nail` (bare arm), or also `sleeve`, `glove`, `guard`, `strap` (gloved). */
  materials: Record<string, Material>;
  /** Bare arms (default true) or gloved with a sleeve. */
  bare?: boolean;
  /** More options for `fpsArm` (colours, cell size, ao). */
  arm?: FpsArmOptions;
  /** Seed of the idle animations' random choices. */
  seed?: number;
  /** Arm models you built already (`fpsArm({ side, bare })`, maybe on a worker: it takes about 5 s each); a missing one is built here. */
  models?: { right?: ModelDef; left?: ModelDef };
}

/** One idle movement: for progress `u` (0..1) the extra finger / wrist angles and a small movement of the whole arm. `k` = +1 right hand, -1 left. */
interface IdleClip { dur: [number, number]; make: (u: number, k: number) => { joints?: Angles; move?: V3; /** Turn the whole arm about the forearm axis (radians): the hand rolls over. */ spin?: number } }
const ease = (u: number): number => 0.5 - 0.5 * Math.cos(2 * Math.PI * Math.min(1, Math.max(0, u)));        // 0 -> 1 -> 0
const FINGERS = ['index', 'middle', 'ring', 'pinky'];
/**
 * The small movements that give hands life when you are standing still: each one is a few angles on the finger and wrist joints over one to three seconds, eased in and out, added to the held pose.
 * `flex` (a wave of the fingers), `wristRoll`, `drum` (the fingers tap one after another), `shift` (the hand moves a little and turns), `sway` (the hand drifts from side to side and turns a little), `flip` (the hand turns over, palm up, and back), and for a rifle
 * `trigger` (the index finger takes up the slack), `regrip` (the support hand loosens and tightens), `thumb` (the thumb moves on the grip), `settle` (a small adjustment).
 */
export const IDLE_CLIPS: Record<string, IdleClip> = {
  flex: { dur: [1.7, 2.5], make: (u) => { const j: Angles = {}; FINGERS.forEach((f, i) => { const e = ease((u - i * 0.1) / 0.7); j[f + '_0'] = [0.4 * e, 0, 0]; j[f + '_1'] = [0.65 * e, 0, 0]; j[f + '_2'] = [0.35 * e, 0, 0]; }); return { joints: j }; } },
  wristRoll: { dur: [1.8, 2.6], make: (u, k) => ({ joints: { wrist: [0.09 * Math.sin(2 * Math.PI * u), 0, 0.16 * k * Math.sin(2 * Math.PI * u)] } }) },
  drum: { dur: [1.4, 2.0], make: (u) => { const j: Angles = {}, env = ease(u); FINGERS.forEach((f, i) => { const t = Math.max(0, Math.sin(2 * Math.PI * (u * 2.2 - i * 0.16))) ** 2 * env; j[f + '_0'] = [0.22 * t, 0, 0]; j[f + '_1'] = [0.3 * t, 0, 0]; }); return { joints: j }; } },
  sway: { dur: [2.2, 3.2], make: (u, k) => { const w = Math.sin(2 * Math.PI * u), e = ease(u); return { move: [0.045 * k * w * e, 0.008 * Math.sin(4 * Math.PI * u) * e, 0.025 * w * e], spin: 0.2 * k * w * e, joints: { wrist: [0.03 * w, 0, 0.1 * k * w] } }; } },
  flip: { dur: [2.0, 2.8], make: (u, k) => { const e = ease(u); return { spin: -1.05 * k * e, move: [0, 0.01 * e, 0.012 * e], joints: { wrist: [-0.05 * e, 0, 0] } }; } },
  shift: { dur: [1.6, 2.4], make: (u, k) => { const e = ease(u); return { move: [0.016 * k * Math.sin(2 * Math.PI * u), 0.01 * e, 0.018 * e], joints: { wrist: [0.07 * e, 0, 0.1 * k * Math.sin(2 * Math.PI * u)] } }; } },
  trigger: { dur: [0.55, 0.9], make: (u) => { const e = ease(u); return { joints: { index_0: [0.12 * e, 0, 0], index_1: [0.32 * e, 0, 0], index_2: [0.12 * e, 0, 0] } }; } },
  regrip: { dur: [1.2, 1.8], make: (u) => { const e = ease(u), j: Angles = {}; for (const f of FINGERS) { j[f + '_0'] = [-0.22 * e, 0, 0]; j[f + '_1'] = [-0.3 * e, 0, 0]; } return { joints: j, move: [0, 0.004 * e, 0.01 * e] }; } },
  thumb: { dur: [1.0, 1.6], make: (u) => { const e = ease(u); return { joints: { thumb_0: [-0.1 * e, 0, 0], thumb_1: [0.3 * e, 0, 0.15 * Math.sin(2 * Math.PI * u)], thumb_2: [0.2 * e, 0, 0] } }; } },
  settle: { dur: [1.0, 1.5], make: (u, k) => { const e = ease(u); return { move: [0.006 * k * e, -0.005 * e, 0.007 * Math.sin(2 * Math.PI * u)], joints: { wrist: [0.04 * e, 0, 0] } }; } },
};
const FREE_IDLE = ['flex', 'wristRoll', 'drum', 'shift', 'sway', 'flip'];

const qmul = (a: Q4, b: Q4): Q4 => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const norm = (v: V3): V3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Rotate a vector by a quaternion. */
const rot = (q: Q4, v: V3): V3 => { const t = cross([q[0], q[1], q[2]], v).map((x) => 2 * x) as V3, c = cross([q[0], q[1], q[2]], t); return [v[0] + q[3] * t[0] + c[0], v[1] + q[3] * t[1] + c[1], v[2] + q[3] * t[2] + c[2]]; };
/** The shortest rotation taking the +Z axis to `to`. */
function fromZ(to: V3): Q4 {
  const d = to[2];
  if (d < -0.9999) return [1, 0, 0, 0];
  const x = -to[1], y = to[0], w = 1 + d, l = Math.hypot(x, y, w);
  return [x / l, y / l, 0, w / l];
}

interface ArmState {
  group: Group; nodes: Record<string, Mesh>; hold: ArmHold; base: V3; ext: V3; idleOff: V3; pose: Angles; quat: Q4; spin: number;
  clip: { name: string; t: number; dur: number } | null; next: number;
}

/**
 * TWO ARMS for a `Viewmodel`: `fpsArm` (bare, or gloved with a sleeve) skinned and posed, one per side, parented to the viewmodel's root so they follow every bob, sway and recoil of the
 * weapon. Each arm is placed from where its wrist is, which way the forearm comes from and which way the palm faces; the fingers take a pose of `FPS_POSES` plus any `extra` joint angles
 * (a trigger finger laid straight). `update(dt, moving)` plays the IDLE movements (`IDLE_CLIPS`) at random while the hands are still; `nudge` moves a whole arm (a run's swing).
 * It is a rigid hold: the arms do not reach for the weapon, the weapon is where the hands are. @experimental
 *
 * ```ts
 * const vm = new Viewmodel(engine.scene, rifle.body);
 * const arms = new ViewmodelArms(vm.root, { materials: { skin, nail }, right: { wrist: [0.08, -0.1, -0.1], towardsElbow: [0.5, -0.5, -0.7], palm: [-0.7, 0, 0.5], idle: ['trigger', 'thumb'] }, left: { ... } });
 * engine.onFrame((dt) => arms.update(dt, speed > 1 || vm.aiming));
 * ```
 */
export class ViewmodelArms {
  readonly right: ArmState;
  readonly left: ArmState;
  private rng: () => number;
  constructor(parent: Group, o: ViewmodelArmsOptions) {
    let a = ((o.seed ?? 7) * 2246822519) >>> 0 || 1;
    this.rng = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const make = (side: 'right' | 'left', hold: ArmHold): ArmState => {
      const model = o.models?.[side] ?? fpsArm({ ...o.arm, side, bare: o.bare ?? true });
      const vis = meshesFromModel(model, { materials: o.materials, nested: true, skinned: true, root: 'forearm', fallback: 'skin' });
      for (const m of Object.values(vis.nodes!)) m.castShadow = false;
      const group = new Group();
      group.add(vis.body);
      parent.add(group);
      const s: ArmState = { group, nodes: vis.nodes!, hold, base: [0, 0, 0], ext: [0, 0, 0], idleOff: [0, 0, 0], pose: {}, quat: [0, 0, 0, 1], spin: 0, clip: null, next: 1 + this.rng() * 3 };
      this.place(s);
      this.setPose(s, hold.pose ?? 'grip', hold.amount ?? 1);
      return s;
    };
    this.right = make('right', o.right);
    this.left = make('left', o.left);
  }
  private place(s: ArmState): void {
    const h = s.hold, back = norm(h.towardsElbow), a: V3 = [-back[0], -back[1], -back[2]], q0 = fromZ(a);
    let roll = h.roll ?? 0;
    if (h.palm) {                                                                                  // turn the palm (the hand's -y) as near to `palm` as the forearm axis allows
      const p = h.palm, n = norm([p[0] - dot(p, a) * a[0], p[1] - dot(p, a) * a[1], p[2] - dot(p, a) * a[2]]), y0 = rot(q0, [0, -1, 0]);
      roll = Math.atan2(dot(a, cross(y0, n)), dot(y0, n));
    }
    s.quat = qmul(q0, eulerQuat(0, 0, roll));
    s.group.quaternion = s.quat;
    s.base = [h.wrist[0] - a[0] * FPS_WRIST, h.wrist[1] - a[1] * FPS_WRIST, h.wrist[2] - a[2] * FPS_WRIST];
    this.move(s);
  }
  private turn(s: ArmState, spin: number): void { if (spin === s.spin) return; s.spin = spin; s.group.quaternion = spin ? qmul(s.quat, eulerQuat(0, 0, spin)) : s.quat; }
  private move(s: ArmState): void { s.group.position = [s.base[0] + s.ext[0] + s.idleOff[0], s.base[1] + s.ext[1] + s.idleOff[1], s.base[2] + s.ext[2] + s.idleOff[2]]; }
  private setPose(s: ArmState, pose: string, amount: number): void {
    const base = fpsPoseAngles(FPS_POSES[pose] ?? FPS_POSES.grip, amount);
    for (const [j, e] of Object.entries(s.hold.extra ?? {})) { const b = base[j] ?? [0, 0, 0]; base[j] = [b[0] + e[0], b[1] + e[1], b[2] + e[2]]; }
    s.pose = base;
    this.apply(s, null);
  }
  /** Write the held pose plus an idle clip's extra angles to the joints. */
  private apply(s: ArmState, extra: Angles | null): void {
    for (const [joint, node] of Object.entries(s.nodes)) {
      const b = s.pose[joint], d = extra?.[joint];
      if (!b && !d) continue;
      node.quaternion = eulerQuat((b?.[0] ?? 0) + (d?.[0] ?? 0), (b?.[1] ?? 0) + (d?.[1] ?? 0), (b?.[2] ?? 0) + (d?.[2] ?? 0));
    }
  }
  /** Move one whole arm away from its hold by `d` (viewmodel space, cells): a running swing, a reach. `[0, 0, 0]` puts it back. */
  nudge(side: 'right' | 'left', d: V3): void { const s = this[side]; s.ext = d; this.move(s); }
  /** Change one hand's finger pose (`FPS_POSES` name, 0..1 from open). */
  pose(side: 'right' | 'left', name: string, amount = 1): void { this.setPose(this[side], name, amount); }
  /** Once a frame. While `moving` is false each hand starts an idle movement now and then (a random one of its `idle` list, a few seconds apart, the two hands out of step). */
  update(dt: number, moving: boolean): void {
    dt = Math.min(Math.max(dt, 0), 0.1);
    for (const side of ['right', 'left'] as const) {
      const s = this[side], k = side === 'right' ? 1 : -1, list = s.hold.idle ?? FREE_IDLE;
      if (s.clip && moving) s.clip.t = Math.max(s.clip.t, s.clip.dur * 0.5);                      // moving off: finish by easing out
      if (!s.clip) {
        s.next -= dt;
        if (!moving && s.next <= 0 && list.length) {
          const name = list[Math.floor(this.rng() * list.length)], c = IDLE_CLIPS[name];
          if (c) s.clip = { name, t: 0, dur: c.dur[0] + this.rng() * (c.dur[1] - c.dur[0]) };
          s.next = 2.5 + this.rng() * 4;
        }
      }
      if (s.clip) {
        s.clip.t += dt;
        const u = s.clip.t / s.clip.dur;
        if (u >= 1) { s.clip = null; s.idleOff = [0, 0, 0]; this.apply(s, null); this.move(s); this.turn(s, 0); continue; }
        const r = IDLE_CLIPS[s.clip.name].make(u, k);
        this.apply(s, r.joints ?? null);
        s.idleOff = r.move ?? [0, 0, 0];
        this.move(s);
        this.turn(s, r.spin ?? 0);
      }
    }
  }
  /** Show or hide both arms. */
  set visible(v: boolean) { this.right.group.visible = v; this.left.group.visible = v; }
  get visible(): boolean { return this.right.group.visible; }
}

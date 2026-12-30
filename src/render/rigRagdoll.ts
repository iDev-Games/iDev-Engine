import type { Object3D } from './sceneMesh';
import { PhysicsWorld, RigidBody, BallJoint, ConeJoint, HingeJoint } from '../physics/bodies';
import { qmul, qconj, qrot, qfromto, qnorm, type Q, type V3 } from '../physics/articulated';

/**
 * A ragdoll for a CPU rig (`meshesFromModel(def, { nested: true })`: people, animals, anything with joint nodes). One capsule body per bone, ball joints at the shoulders, hips
 * and neck, hinges with limits at the elbows and knees, all in the ordinary `PhysicsWorld` (`engine.physics`), so the body falls on terrain, hits walls, trees and cars, and
 * can be shot or blasted. `sync()` copies the bodies back onto the joint nodes; call it once a frame after the physics step.
 *
 * ```ts
 * const rag = new RigRagdoll(engine.physics!, rig.nodes, { velocity: [3, 2, 0] });   // from the pose the rig is in right now
 * engine.onFrame((dt) => rag.sync());
 * rag.impulse([0, 4, -8], 'spine');         // a shot in the back
 * rag.dispose();                            // remove the bodies (the rig stays in its last pose)
 * ```
 * @experimental
 */
export interface RigBone {
  /** The joint node this bone starts at (its body is a capsule from here to `to`, or `extend` further down the same way). */
  joint: string;
  /** The joint it ends at (a child node). */
  to?: string;
  /** Without `to`: how far it reaches along the joint's local -y... or +y when `up` (a head), as a fraction of the joint's own offset length (legs, arms) or a fixed length. */
  extend?: number;
  /** Where the capsule starts, in the joint's own space at rig scale 1 (default: the joint). With `end` it lays a capsule any way you like, e.g. along an animal's body. */
  from?: V3;
  /** Where the capsule ends, in the joint's own space at rig scale 1 (instead of `to` / `extend`). */
  end?: V3;
  /** Extend upwards (head) instead of down the limb. */
  up?: boolean;
  /** Capsule radius, in the same cells as the model at scale 1 (multiplied by the rig scale). */
  radius: number;
  /** Mass share (relative). */
  weight: number;
  /** Ball joints only: the largest tilt (radians) from the rest direction and the largest turn about the bone's own axis (`ConeJoint`); without them the joint is free. */
  swing?: number;
  twist?: number;
  /** A hinge instead of a ball joint to the parent bone: [min, max] radians of bend about the joint's local x (knees [0, 2.4], elbows [-2.4, 0]). */
  hinge?: [number, number];
}

/**
 * The bones of a FOUR-LEGGED rig with the joint names of `lowPolyDeer` (body, neck, head, legFL_u / legFL_l, legFR_*, legBL_*, legBR_*), sized for the deer. A horse or dog of your
 * own that uses these names works too: `scale` follows the length of its upper front leg. For other names or proportions, copy the list and change it.
 */
export const QUADRUPED_BONES: RigBone[] = [
  { joint: 'body', from: [0, 0, -1.2], end: [0, 0.1, 1.0], radius: 0.62, weight: 45 },
  { joint: 'neck', to: 'head', radius: 0.26, weight: 8, swing: 0.7, twist: 0.3 },
  { joint: 'head', end: [0, -0.1, 0.8], radius: 0.26, weight: 5, swing: 0.6, twist: 0.4 },
  { joint: 'legFL_u', to: 'legFL_l', radius: 0.17, weight: 5, swing: 1.1, twist: 0.3 },
  { joint: 'legFL_l', extend: 0.95, radius: 0.11, weight: 2.5, hinge: [0, 2.2] },
  { joint: 'legFR_u', to: 'legFR_l', radius: 0.17, weight: 5, swing: 1.1, twist: 0.3 },
  { joint: 'legFR_l', extend: 0.95, radius: 0.11, weight: 2.5, hinge: [0, 2.2] },
  { joint: 'legBL_u', to: 'legBL_l', radius: 0.2, weight: 6, swing: 1.1, twist: 0.3 },
  { joint: 'legBL_l', extend: 0.95, radius: 0.11, weight: 2.5, hinge: [-2.2, 0] },
  { joint: 'legBR_u', to: 'legBR_l', radius: 0.2, weight: 6, swing: 1.1, twist: 0.3 },
  { joint: 'legBR_l', extend: 0.95, radius: 0.11, weight: 2.5, hinge: [-2.2, 0] },
];

/** The bones of a `lowPolyPerson` / villager rig (a humanoid with 13 joints), parents first. */
export const PERSON_BONES: RigBone[] = [
  { joint: 'pelvis', to: 'spine', radius: 0.26, weight: 12 },
  { joint: 'spine', to: 'head', radius: 0.24, weight: 26, swing: 0.55, twist: 0.35 },
  { joint: 'head', extend: 0.5, up: true, radius: 0.2, weight: 5, swing: 0.85, twist: 0.7 },
  { joint: 'armL_u', to: 'armL_l', radius: 0.09, weight: 2.5, swing: 2.2, twist: 0.8 },
  { joint: 'armL_l', to: 'offhand', radius: 0.08, weight: 1.5, hinge: [-2.4, 0] },
  { joint: 'armR_u', to: 'armR_l', radius: 0.09, weight: 2.5, swing: 2.2, twist: 0.8 },
  { joint: 'armR_l', to: 'weapon', radius: 0.08, weight: 1.5, hinge: [-2.4, 0] },
  { joint: 'legL_u', to: 'legL_l', radius: 0.13, weight: 8, swing: 1.5, twist: 0.45 },
  { joint: 'legL_l', extend: 0.8, radius: 0.11, weight: 4, hinge: [0, 2.4] },
  { joint: 'legR_u', to: 'legR_l', radius: 0.13, weight: 8, swing: 1.5, twist: 0.45 },
  { joint: 'legR_l', extend: 0.8, radius: 0.11, weight: 4, hinge: [0, 2.4] },
];

export interface RigRagdollOptions {
  /** Bones to build (default `PERSON_BONES`). Parents must come before their children. */
  bones?: RigBone[];
  /** Total mass (default 70). */
  mass?: number;
  /** Starting velocity of every bone (a body that was walking carries on). */
  velocity?: V3;
  /** Size of the rig relative to the person model (default: worked out from the leg length). */
  scale?: number;
  friction?: number;
  /** Bounciness (default 0.05). */
  restitution?: number;
  /** Bones collide with the world, not with each other (the default group). Give each ragdoll bone this `group` bit; its mask leaves the bit out. Default 2. */
  group?: number;
  /** Stored on every bone body, for ray hits and contact callbacks. */
  userData?: unknown;
}

interface BoneState { spec: RigBone; node: Object3D; body: RigidBody; rel: Q; anchor: V3; parent: number }

const wquat = (n: Object3D): Q => {
  // world rotation of a node from its parents' local quaternions (scale ignored)
  let q: Q = [n.quaternion[0], n.quaternion[1], n.quaternion[2], n.quaternion[3]];
  for (let p = n.parent; p; p = p.parent) q = qmul([p.quaternion[0], p.quaternion[1], p.quaternion[2], p.quaternion[3]], q);
  return q;
};
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export class RigRagdoll {
  readonly bones: BoneState[] = [];
  readonly root: string;
  private rootNode: Object3D;
  private disposed = false;

  constructor(readonly world: PhysicsWorld, readonly nodes: Record<string, Object3D>, o: RigRagdollOptions = {}) {
    const specs = o.bones ?? PERSON_BONES, group = o.group ?? 2;
    this.root = specs[0].joint;
    this.rootNode = nodes[this.root];
    if (!this.rootNode) throw new Error(`RigRagdoll: no joint "${this.root}" (joints: ${Object.keys(nodes).join(', ')})`);
    let top: Object3D = this.rootNode; while (top.parent) top = top.parent; top.updateWorldMatrix();
    const wp = (n: Object3D): V3 => [n.worldMatrix[12], n.worldMatrix[13], n.worldMatrix[14]];
    // rig size: the leg's own offset length against the humanoid 0.85
    const leg = nodes['legL_l'] ?? nodes['legR_l'];
    const foreleg = nodes['legFL_l'];
    const scale = o.scale ?? (leg ? Math.hypot(leg.position[0], leg.position[1], leg.position[2]) / 0.85 : foreleg ? Math.hypot(foreleg.position[0], foreleg.position[1], foreleg.position[2]) / 0.8 : 1);
    // body shapes first (mass needs the volumes)
    const raw = specs.map((spec) => {
      const node = nodes[spec.joint];
      if (!node) throw new Error(`RigRagdoll: no joint "${spec.joint}" (joints: ${Object.keys(nodes).join(', ')})`);
      const at = wp(node), q = wquat(node);
      const local = (v: V3): V3 => { const r = qrot(q, [v[0] * scale, v[1] * scale, v[2] * scale]); return [at[0] + r[0], at[1] + r[1], at[2] + r[2]]; };
      const a = spec.from ? local(spec.from) : at;
      let e: V3;
      if (spec.end) e = local(spec.end);
      else if (spec.to) { const t = nodes[spec.to]; if (!t) throw new Error(`RigRagdoll: no joint "${spec.to}"`); e = wp(t); }
      else {
        const own = Math.hypot(node.position[0], node.position[1], node.position[2]) || 1;
        const len = (spec.extend ?? 0.5) * (spec.up ? scale : own);
        e = qrot(q, [0, spec.up ? len : -len, 0]); e = [a[0] + e[0], a[1] + e[1], a[2] + e[2]];
      }
      const d = sub(e, a), len = Math.max(Math.hypot(d[0], d[1], d[2]), 1e-4), r = spec.radius * scale;
      const hh = Math.max(0, len / 2 - r);
      const vol = Math.PI * r * r * 2 * hh + 4 / 3 * Math.PI * r * r * r;
      return { spec, node, at, a, d, len, r, hh, q, vol };
    });
    const totalW = specs.reduce((s, b) => s + b.weight, 0), mass = o.mass ?? 70;
    for (let i = 0; i < raw.length; i++) {
      const b = raw[i];
      const c: V3 = [b.a[0] + b.d[0] / 2, b.a[1] + b.d[1] / 2, b.a[2] + b.d[2] / 2];
      const bq = qnorm(qfromto([0, 1, 0], [b.d[0] / b.len, b.d[1] / b.len, b.d[2] / b.len]));
      const body = world.addBody({
        shape: { type: 'capsule', radius: b.r, halfHeight: b.hh }, mass: mass * b.spec.weight / totalW, position: c, quaternion: bq, velocity: o.velocity ? [...o.velocity] as V3 : undefined,
        friction: o.friction ?? 0.7, restitution: o.restitution ?? 0.05, linearDamping: 0.05, angularDamping: 0.3, group, mask: ~group, userData: o.userData ?? this, canSleep: true,
      });
      const anchor = qrot(qconj(bq), sub(b.at, c));
      const parentName = b.node.parent ? Object.keys(nodes).find((k) => nodes[k] === b.node.parent) : undefined;
      const parent = raw.findIndex((x, k) => k < i && x.spec.joint === parentName);
      this.bones.push({ spec: b.spec, node: b.node, body, rel: qmul(qconj(bq), b.q), anchor, parent });
    }
    // joints: each bone to the nearest bone above it in the skeleton
    for (let i = 0; i < this.bones.length; i++) {
      const s = this.bones[i];
      let pi = s.parent;
      if (pi < 0) {   // the parent node is not a bone (arms hang off the spine through no bone of their own): walk up until one is
        for (let p = s.node.parent; p && pi < 0; p = p.parent) pi = this.bones.findIndex((x, k) => k < i && x.node === p);
      }
      s.parent = pi;
      if (pi < 0) continue;
      const P = this.bones[pi], A = s.body, B = P.body, at = wp(s.node);
      const la = qrot(qconj(A.quaternion), sub(at, A.position)), lb = qrot(qconj(B.quaternion), sub(at, B.position));
      if (s.spec.hinge) {
        // knee / elbow: bends about the joint's own x axis (body A = lower bone, B = upper); limits are relative to the pose the joint is made in, so shift by the bend it already has
        const wx = qrot(wquat(s.node), [1, 0, 0]);
        const bend = 2 * Math.atan2(s.node.quaternion[0], s.node.quaternion[3]);
        const [lo, hi] = s.spec.hinge;
        world.addJoint(new HingeJoint(A, B, la, lb, qrot(qconj(A.quaternion), wx), qrot(qconj(B.quaternion), wx), [lo - bend, hi - bend]));
      } else if (s.spec.swing !== undefined) world.addJoint(new ConeJoint(A, B, la, lb, s.spec.swing, s.spec.twist ?? 0.8));
      else world.addJoint(new BallJoint(A, B, la, lb));
    }
    this.sync();
  }

  /** Copy the bodies onto the joint nodes (root position, every bone's rotation). Call once a frame after the physics step, before drawing. */
  sync(): void {
    if (this.disposed) return;
    let top: Object3D = this.rootNode; while (top.parent) top = top.parent; top.updateWorldMatrix();      // the parents' world matrices are current
    const wq: Q[] = [];
    for (let i = 0; i < this.bones.length; i++) {
      const s = this.bones[i], b = s.body;
      const q = qmul(b.quaternion, s.rel);
      wq[i] = q;
      let pq: Q;
      if (s.parent >= 0) pq = wq[s.parent];
      else if (s.node.parent) pq = wquat(s.node.parent);
      else pq = [0, 0, 0, 1];
      s.node.quaternion = qnorm(qmul(qconj(pq), q));
      if (i === 0) {
        const o = qrot(b.quaternion, s.anchor), w: V3 = [b.position[0] + o[0], b.position[1] + o[1], b.position[2] + o[2]], par = s.node.parent;
        if (par) { const pw = par.getWorldPosition(), l = qrot(qconj(pq), [w[0] - pw[0], w[1] - pw[1], w[2] - pw[2]]), sc = par.scale; s.node.position = [l[0] / sc[0], l[1] / sc[1], l[2] / sc[2]]; }   // the rig sits in a group: into its local frame
        else s.node.position = w;
      }
    }
    this.rootNode.updateWorldMatrix();
  }

  /** Where the ragdoll is (the root joint, world). */
  position(): V3 { const b = this.bones[0]; const o = qrot(b.body.quaternion, b.anchor); return [b.body.position[0] + o[0], b.body.position[1] + o[1], b.body.position[2] + o[2]]; }

  /** True once every bone has fallen asleep (lying still). */
  get settled(): boolean { return this.bones.every((b) => b.body.sleeping); }

  /** Push the ragdoll: an impulse (mass x cells/s) on the bone at `joint` (default the spine), e.g. a bullet or a blast. */
  impulse(v: V3, joint = 'spine', at?: V3): void {
    const b = this.bones.find((x) => x.spec.joint === joint) ?? this.bones[0];
    b.body.applyImpulse(v, at); b.body.wake();
  }

  /** The bone body for a joint name (to attach things, read its velocity, apply forces). */
  body(joint: string): RigidBody | undefined { return this.bones.find((b) => b.spec.joint === joint)?.body; }

  /** Remove every bone body and joint from the world. The rig stays in its last pose. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const b of this.bones) this.world.removeBody(b.body);
  }
}

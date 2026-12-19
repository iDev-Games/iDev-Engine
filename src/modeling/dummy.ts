import type { JointDef, ModelDef, Part, Vec3 } from './model';
import { Body, qaxis, type Joint, type Q, type Sphere, type V3 } from '../physics/articulated';

/**
 * A crash-test dummy: the rig, the mesh, AND the physical description (mass, inertia, collision spheres, joint limits and muscle
 * strengths) of an articulated character. Units are lattice cells (0.5 m); the dummy is ~1.8 m tall and stands at the origin facing +Z.
 * Every joint has exactly one body whose centre of mass is `com` (world, standing pose); the joint pivot is where the bone starts.
 */
export const DUMMY_JOINTS: JointDef[] = [
  { name: 'pelvis', offset: [0, 1.85, 0] },
  { name: 'spine', parent: 'pelvis', offset: [0, 0.15, 0] },
  { name: 'head', parent: 'spine', offset: [0, 1.05, 0] },
  { name: 'armL_u', parent: 'spine', offset: [-0.55, 0.95, 0] },
  { name: 'armL_l', parent: 'armL_u', offset: [0, -0.65, 0] },
  { name: 'armR_u', parent: 'spine', offset: [0.55, 0.95, 0] },
  { name: 'armR_l', parent: 'armR_u', offset: [0, -0.65, 0] },
  { name: 'legL_u', parent: 'pelvis', offset: [-0.22, -0.05, 0] },
  { name: 'legL_l', parent: 'legL_u', offset: [0, -0.85, 0] },
  { name: 'footL', parent: 'legL_l', offset: [0, -0.7, 0] },
  { name: 'legR_u', parent: 'pelvis', offset: [0.22, -0.05, 0] },
  { name: 'legR_l', parent: 'legR_u', offset: [0, -0.85, 0] },
  { name: 'footR', parent: 'legR_l', offset: [0, -0.7, 0] },
];
export const J = Object.fromEntries(DUMMY_JOINTS.map((j, i) => [j.name, i])) as Record<string, number>;

const YEL = 0xe9a820, DARK = 0x1c1d20, WHITE = 0xe8e8e2;
const part = (name: string, shape: Part['shape'], size: Vec3, pos: Vec3, joint: string, color = YEL, extra: Partial<Part> = {}): Part =>
  ({ name, shape, size, pos, joint, color, rough: 0.45, metal: 0.05, segments: 12, physics: false, ...extra });

export const DUMMY: ModelDef = {
  name: 'dummy',
  joints: DUMMY_JOINTS,
  parts: [
    part('hips', 'box', [0.62, 0.32, 0.4], [0, 0.0, 0], 'pelvis'),
    part('belt', 'box', [0.66, 0.08, 0.44], [0, 0.17, 0], 'pelvis', DARK),
    part('chest', 'box', [0.86, 1.0, 0.46], [0, 0.58, 0], 'spine'),
    part('chestRound', 'capsule', [0.5, 0.95, 0.5], [0, 0.55, 0], 'spine', YEL, { rot: [0, 0, Math.PI / 2], size: [0.5, 0.95, 0.5] }),
    part('chestStripe', 'box', [0.88, 0.1, 0.48], [0, 0.78, 0], 'spine', WHITE),
    part('collar', 'box', [0.9, 0.12, 0.48], [0, 0.18, 0], 'spine', DARK),
    part('neck', 'capsule', [0.18, 0.3, 0.18], [0, 0.0, 0], 'head', DARK),
    part('skull', 'sphere', [0.52, 0.6, 0.54], [0, 0.32, 0], 'head', YEL, { segments: 16 }),
    part('faceplate', 'box', [0.38, 0.14, 0.04], [0, 0.34, 0.27], 'head', DARK),
    part('headMarkA', 'box', [0.26, 0.26, 0.02], [0, 0.4, 0.28], 'head', WHITE),
    ...(['armL_u', 'armR_u'] as const).flatMap((j) => [
      part('shoulder_' + j, 'sphere', [0.28, 0.28, 0.28], [0, 0, 0], j, DARK),
      part('upperArm_' + j, 'capsule', [0.2, 0.62, 0.2], [0, -0.31, 0], j),
    ]),
    ...(['armL_l', 'armR_l'] as const).flatMap((j) => [
      part('elbow_' + j, 'sphere', [0.2, 0.2, 0.2], [0, 0, 0], j, DARK),
      part('foreArm_' + j, 'capsule', [0.17, 0.62, 0.17], [0, -0.32, 0], j),
      part('hand_' + j, 'sphere', [0.2, 0.22, 0.2], [0, -0.68, 0], j, DARK),
    ]),
    ...(['legL_u', 'legR_u'] as const).flatMap((j) => [
      part('hip_' + j, 'sphere', [0.3, 0.3, 0.3], [0, 0, 0], j, DARK),
      part('thigh_' + j, 'capsule', [0.3, 0.9, 0.3], [0, -0.43, 0], j),
    ]),
    ...(['legL_l', 'legR_l'] as const).flatMap((j) => [
      part('knee_' + j, 'sphere', [0.24, 0.24, 0.24], [0, 0, 0], j, DARK),
      part('shin_' + j, 'capsule', [0.23, 0.78, 0.23], [0, -0.35, 0], j),
    ]),
    ...(['footL', 'footR'] as const).map((j) => part('shoe_' + j, 'box', [0.27, 0.24, 0.62], [0, -0.13, 0.12], j, DARK, { rough: 0.7 })),
  ],
};

/** Physical description of each joint's body. com is the standing-pose world position of the centre of mass. */
interface Spec { joint: string; com: V3; mass: number; dims: V3; spheres: Sphere[]; parent?: string }
const S = (c: V3, r: number): Sphere => ({ c, r });
const SPECS: Spec[] = [
  { joint: 'pelvis', com: [0, 1.9, 0], mass: 11, dims: [0.6, 0.3, 0.38], spheres: [S([-0.17, 0, 0], 0.19), S([0.17, 0, 0], 0.19)] },
  { joint: 'spine', com: [0, 2.55, 0], mass: 26, dims: [0.85, 1.1, 0.45], parent: 'pelvis', spheres: [S([0, -0.3, 0], 0.25), S([0, 0.1, 0], 0.27), S([-0.32, 0.4, 0], 0.15), S([0.32, 0.4, 0], 0.15)] },
  { joint: 'head', com: [0, 3.35, 0], mass: 5, dims: [0.5, 0.55, 0.5], parent: 'spine', spheres: [S([0, 0, 0], 0.27)] },
  { joint: 'armL_u', com: [-0.55, 2.62, 0], mass: 2.3, dims: [0.2, 0.65, 0.2], parent: 'spine', spheres: [S([0, 0.18, 0], 0.11), S([0, -0.18, 0], 0.11)] },
  { joint: 'armL_l', com: [-0.55, 1.97, 0], mass: 1.7, dims: [0.17, 0.65, 0.17], parent: 'armL_u', spheres: [S([0, 0.2, 0], 0.1), S([0, -0.28, 0], 0.11)] },
  { joint: 'armR_u', com: [0.55, 2.62, 0], mass: 2.3, dims: [0.2, 0.65, 0.2], parent: 'spine', spheres: [S([0, 0.18, 0], 0.11), S([0, -0.18, 0], 0.11)] },
  { joint: 'armR_l', com: [0.55, 1.97, 0], mass: 1.7, dims: [0.17, 0.65, 0.17], parent: 'armR_u', spheres: [S([0, 0.2, 0], 0.1), S([0, -0.28, 0], 0.11)] },
  { joint: 'legL_u', com: [-0.22, 1.375, 0], mass: 8.5, dims: [0.3, 0.85, 0.3], parent: 'pelvis', spheres: [S([0, 0.27, 0], 0.15), S([0, -0.27, 0], 0.14)] },
  { joint: 'legL_l', com: [-0.22, 0.6, 0], mass: 4, dims: [0.23, 0.7, 0.23], parent: 'legL_u', spheres: [S([0, 0.2, 0], 0.12), S([0, -0.2, 0], 0.11)] },
  { joint: 'footL', com: [-0.22, 0.12, 0.1], mass: 1.4, dims: [0.26, 0.25, 0.6], parent: 'legL_l', spheres: [S([-0.07, -0.02, -0.17], 0.1), S([0.07, -0.02, -0.17], 0.1), S([-0.07, -0.02, 0.23], 0.1), S([0.07, -0.02, 0.23], 0.1)] },
  { joint: 'legR_u', com: [0.22, 1.375, 0], mass: 8.5, dims: [0.3, 0.85, 0.3], parent: 'pelvis', spheres: [S([0, 0.27, 0], 0.15), S([0, -0.27, 0], 0.14)] },
  { joint: 'legR_l', com: [0.22, 0.6, 0], mass: 4, dims: [0.23, 0.7, 0.23], parent: 'legR_u', spheres: [S([0, 0.2, 0], 0.12), S([0, -0.2, 0], 0.11)] },
  { joint: 'footR', com: [0.22, 0.12, 0.1], mass: 1.4, dims: [0.26, 0.25, 0.6], parent: 'legR_l', spheres: [S([-0.07, -0.02, -0.17], 0.1), S([0.07, -0.02, -0.17], 0.1), S([-0.07, -0.02, 0.23], 0.1), S([0.07, -0.02, 0.23], 0.1)] },
];

/** Standing-pose world position of every joint pivot. */
export function pivotRest(): V3[] {
  const out: V3[] = [];
  DUMMY_JOINTS.forEach((j) => {
    const p = j.parent ? out[J[j.parent]] : [0, 0, 0];
    out.push([p[0] + j.offset[0], p[1] + j.offset[1], p[2] + j.offset[2]]);
  });
  return out;
}

export interface DummyBodies {
  bodies: Body[];
  joints: Joint[];
  /** pivot of each body in the body's local frame (render transform = body pose applied to this point) */
  pivotLocal: V3[];
  pivotWorldRest: V3[];
  /** hinge info per joint index (undefined = ball) used by the controller */
  strengths: number[];
}

const IDQ: Q = [0, 0, 0, 1];
/** Build the bodies and joints at the standing pose, offset by `at` (x, z). */
export function buildDummy(at: [number, number] = [0, 0]): DummyBodies {
  const piv = pivotRest();
  const bodies: Body[] = [];
  const pivotLocal: V3[] = [];
  for (const sp of SPECS) {
    const [dx, dy, dz] = sp.dims;
    const m = sp.mass;
    const I: V3 = [m * (dy * dy + dz * dz) / 12 * 1.1, m * (dx * dx + dz * dz) / 12 * 1.1, m * (dx * dx + dy * dy) / 12 * 1.1];
    const b = new Body(sp.joint, m, I);
    b.x = [sp.com[0] + at[0], sp.com[1], sp.com[2] + at[1]];
    b.spheres = sp.spheres;
    bodies.push(b);
    const p = piv[J[sp.joint]];
    pivotLocal.push([p[0] - sp.com[0], p[1] - sp.com[1], p[2] - sp.com[2]]);
  }
  const joints: Joint[] = [];
  const strengths: number[] = [];
  const cfg: Record<string, { kind: 'ball' | 'hinge'; k: number; d: number; max?: number; lo?: number; hi?: number }> = {
    spine: { kind: 'ball', k: 9000, d: 30, max: 0.8 },
    head: { kind: 'ball', k: 420, d: 14, max: 1.0 },
    armL_u: { kind: 'ball', k: 520, d: 12, max: 2.8 },
    armR_u: { kind: 'ball', k: 520, d: 12, max: 2.8 },
    armL_l: { kind: 'hinge', k: 260, d: 10, lo: -2.55, hi: 0.05 },
    armR_l: { kind: 'hinge', k: 260, d: 10, lo: -2.55, hi: 0.05 },
    legL_u: { kind: 'ball', k: 16000, d: 40, max: 1.9 },
    legR_u: { kind: 'ball', k: 16000, d: 40, max: 1.9 },
    legL_l: { kind: 'hinge', k: 16000, d: 40, lo: -0.04, hi: 2.5 },
    legR_l: { kind: 'hinge', k: 16000, d: 40, lo: -0.04, hi: 2.5 },
    footL: { kind: 'ball', k: 3000, d: 20, max: 0.7 },
    footR: { kind: 'ball', k: 3000, d: 20, max: 0.7 },
  };
  SPECS.forEach((sp, bi) => {
    if (!sp.parent) return;
    const pi = J[sp.parent];
    const c = cfg[sp.joint];
    const pivot = piv[J[sp.joint]];
    const A = SPECS[pi];
    const ra: V3 = [pivot[0] - A.com[0], pivot[1] - A.com[1], pivot[2] - A.com[2]];
    const rb: V3 = [pivot[0] - sp.com[0], pivot[1] - sp.com[1], pivot[2] - sp.com[2]];
    const j: Joint = { a: pi, b: bi, ra, rb, kind: c.kind, target: IDQ, stiffness: c.k, damping: c.d };
    if (c.kind === 'hinge') {
      j.axisA = [1, 0, 0]; j.axisB = [1, 0, 0]; j.refA = [0, 0, 1]; j.refB = [0, 0, 1]; j.lo = c.lo; j.hi = c.hi;
    } else {
      j.maxAngle = c.max;
    }
    joints.push(j);
    strengths.push(c.k);
  });
  void qaxis;
  return { bodies, joints, pivotLocal, pivotWorldRest: piv.map((p) => [p[0] + at[0], p[1], p[2] + at[1]] as V3), strengths };
}
import { HUMAN_JOINTS } from './humanoid';

/**
 * Physical description of the soldier ragdoll that runs on the GPU (src/crowd/ragdolls.ts, shaders/crowd_ragdoll.wgsl):
 * 11 rigid bodies (one per skeleton joint pelvis..legR_l; the hands' weapon / offhand follow their forearms) joined by
 * 10 joints (ball with a cone limit, or hinge for elbows and knees). Units are lattice cells (0.5 m); total mass 77.8.
 * Body index == skeleton joint index, so the pose pass and the ragdoll write the same jointMats layout.
 */
export const RAGDOLL_BODIES = 11;
export const RAGDOLL_JOINTS = 10;
/** Bytes of one body spec / joint spec in the GPU buffers (must match BodySpec / JointSpec in crowd_ragdoll.wgsl). */
export const BODY_SPEC_BYTES = 112;
export const JOINT_SPEC_BYTES = 80;

type V3 = [number, number, number];
interface Sph { c: V3; r: number }
interface BodyDef { j: string; com: V3; mass: number; dims: V3; sph: Sph[] }

export function soldierRagdollSpec() {
  // rest-pose world pivot of every skeleton joint
  const piv: V3[] = [];
  HUMAN_JOINTS.forEach((j) => {
    const p = j.parent ? piv[HUMAN_JOINTS.findIndex((q) => q.name === j.parent)] : [0, 0, 0];
    piv.push([p[0] + j.offset[0], p[1] + j.offset[1], p[2] + j.offset[2]]);
  });
  const id = (n: string) => HUMAN_JOINTS.findIndex((j) => j.name === n);
  const mid = (a: V3, b: V3): V3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const S = (c: V3, r: number): Sph => ({ c, r });
  // centres of mass: midway between a joint and the next one down the chain
  const defs: BodyDef[] = [
    { j: 'pelvis', com: piv[id('pelvis')], mass: 11, dims: [0.6, 0.3, 0.38], sph: [S([-0.15, 0, 0], 0.17), S([0.15, 0, 0], 0.17)] },
    { j: 'spine', com: [0, 2.55, 0], mass: 26, dims: [0.7, 1.0, 0.42], sph: [S([0, -0.3, 0], 0.21), S([0, 0.1, 0], 0.23), S([-0.26, 0.4, 0], 0.13), S([0.26, 0.4, 0], 0.13)] },
    { j: 'head', com: [0, 3.35, 0], mass: 5, dims: [0.4, 0.5, 0.45], sph: [S([0, 0, 0], 0.24)] },
    { j: 'armL_u', com: mid(piv[id('armL_u')], piv[id('armL_l')]), mass: 2.3, dims: [0.2, 0.65, 0.2], sph: [S([0, 0.18, 0], 0.1), S([0, -0.18, 0], 0.1)] },
    { j: 'armL_l', com: [piv[id('armL_l')][0], 1.98, 0], mass: 1.7, dims: [0.17, 0.6, 0.17], sph: [S([0, 0.18, 0], 0.09), S([0, -0.24, 0], 0.1)] },
    { j: 'armR_u', com: mid(piv[id('armR_u')], piv[id('armR_l')]), mass: 2.3, dims: [0.2, 0.65, 0.2], sph: [S([0, 0.18, 0], 0.1), S([0, -0.18, 0], 0.1)] },
    { j: 'armR_l', com: [piv[id('armR_l')][0], 1.98, 0], mass: 1.7, dims: [0.17, 0.6, 0.17], sph: [S([0, 0.18, 0], 0.09), S([0, -0.24, 0], 0.1)] },
    { j: 'legL_u', com: mid(piv[id('legL_u')], piv[id('legL_l')]), mass: 8.5, dims: [0.3, 0.8, 0.3], sph: [S([0, 0.25, 0], 0.15), S([0, -0.25, 0], 0.14)] },
    { j: 'legL_l', com: [piv[id('legL_l')][0], 0.51, 0], mass: 5.4, dims: [0.25, 0.9, 0.3], sph: [S([0, 0.2, 0], 0.11), S([0, -0.15, 0], 0.1), S([0, -0.41, 0.0], 0.1), S([0, -0.41, 0.2], 0.1)] },
    { j: 'legR_u', com: mid(piv[id('legR_u')], piv[id('legR_l')]), mass: 8.5, dims: [0.3, 0.8, 0.3], sph: [S([0, 0.25, 0], 0.15), S([0, -0.25, 0], 0.14)] },
    { j: 'legR_l', com: [piv[id('legR_l')][0], 0.51, 0], mass: 5.4, dims: [0.25, 0.9, 0.3], sph: [S([0, 0.2, 0], 0.11), S([0, -0.15, 0], 0.1), S([0, -0.41, 0.0], 0.1), S([0, -0.41, 0.2], 0.1)] },
  ];
  defs.forEach((d, i) => { if (id(d.j) !== i) throw new Error('ragdoll body order must equal the skeleton joint order: ' + d.j); });

  // joints: parent body -> child body; the pivot is the child joint's rest position
  type JDef = { a: string; b: string; kind: 0 | 1; maxAngle: number; lo: number; hi: number; damp: number };
  const jdefs: JDef[] = [
    { a: 'pelvis', b: 'spine', kind: 0, maxAngle: 0.8, lo: 0, hi: 0, damp: 9 },
    { a: 'spine', b: 'head', kind: 0, maxAngle: 1.0, lo: 0, hi: 0, damp: 6 },
    { a: 'spine', b: 'armL_u', kind: 0, maxAngle: 2.8, lo: 0, hi: 0, damp: 5 },
    { a: 'armL_u', b: 'armL_l', kind: 1, maxAngle: 0, lo: -2.55, hi: 0.05, damp: 5 },
    { a: 'spine', b: 'armR_u', kind: 0, maxAngle: 2.8, lo: 0, hi: 0, damp: 5 },
    { a: 'armR_u', b: 'armR_l', kind: 1, maxAngle: 0, lo: -2.55, hi: 0.05, damp: 5 },
    { a: 'pelvis', b: 'legL_u', kind: 0, maxAngle: 1.9, lo: 0, hi: 0, damp: 8 },
    { a: 'legL_u', b: 'legL_l', kind: 1, maxAngle: 0, lo: -0.04, hi: 2.5, damp: 8 },
    { a: 'pelvis', b: 'legR_u', kind: 0, maxAngle: 1.9, lo: 0, hi: 0, damp: 8 },
    { a: 'legR_u', b: 'legR_l', kind: 1, maxAngle: 0, lo: -0.04, hi: 2.5, damp: 8 },
  ];

  const bodies = new ArrayBuffer(RAGDOLL_BODIES * BODY_SPEC_BYTES);
  const bf = new Float32Array(bodies), bu = new Uint32Array(bodies);
  defs.forEach((d, i) => {
    const o = (i * BODY_SPEC_BYTES) / 4;
    const [dx, dy, dz] = d.dims, m = d.mass;
    const inertia: V3 = [m * (dy * dy + dz * dz) / 12 * 1.1, m * (dx * dx + dz * dz) / 12 * 1.1, m * (dx * dx + dy * dy) / 12 * 1.1];
    bf[o] = 1 / m; bu[o + 1] = d.sph.length;
    bf.set([1 / inertia[0], 1 / inertia[1], 1 / inertia[2], 0], o + 4);
    // pivot of the skeleton joint in the body frame (render transform = body pose applied to this point)
    const p = piv[i];
    bf.set([p[0] - d.com[0], p[1] - d.com[1], p[2] - d.com[2], 0], o + 8);
    d.sph.forEach((s, k) => bf.set([s.c[0], s.c[1], s.c[2], s.r], o + 12 + k * 4));
  });
  const joints = new ArrayBuffer(RAGDOLL_JOINTS * JOINT_SPEC_BYTES);
  const jf = new Float32Array(joints), ju = new Uint32Array(joints);
  jdefs.forEach((d, i) => {
    const o = (i * JOINT_SPEC_BYTES) / 4;
    const a = id(d.a), b = id(d.b), p = piv[b];
    ju[o] = a; ju[o + 1] = b; ju[o + 2] = d.kind;
    jf.set([p[0] - defs[a].com[0], p[1] - defs[a].com[1], p[2] - defs[a].com[2], 0], o + 4);
    jf.set([p[0] - defs[b].com[0], p[1] - defs[b].com[1], p[2] - defs[b].com[2], 0], o + 8);
    jf.set([d.maxAngle, d.lo, d.hi, d.damp], o + 12);
  });
  // offsets of the hand joints below their forearm pivots (weapon below armR_l, offhand below armL_l)
  const weaponOff = HUMAN_JOINTS[id('weapon')].offset[1], offhandOff = HUMAN_JOINTS[id('offhand')].offset[1];
  return { bodies, joints, weaponOff, offhandOff };
}

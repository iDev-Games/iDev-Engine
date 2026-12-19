import type { ClipDef } from '../animation/clips';
import type { JointDef, ModelDef, Part, Vec3 } from './model';

/**
 * Procedural trees, authored in the modeler: a trunk of tapered lathe segments on a small rig (so wind can bend it) with
 * foliage made of cones (conifer) or lumpy ellipsoids (oak). Units are lattice cells (0.5 m): a conifer is ~16 m tall.
 * The rig: root (the stump, 0..4) -> t1 -> t2 -> t3 -> t4. Chopping splits a tree at the root/t1 boundary: the stump stays,
 * everything on t1.. becomes a falling body (see demos/forest.ts).
 */
export const TREE_JOINTS: JointDef[] = [
  { name: 'root', offset: [0, 0, 0] },
  { name: 't1', parent: 'root', offset: [0, 4, 0] },
  { name: 't2', parent: 't1', offset: [0, 8, 0] },
  { name: 't3', parent: 't2', offset: [0, 8, 0] },
  { name: 't4', parent: 't3', offset: [0, 8, 0] },
];
const BARK = 0x7a6248;
const bark = (name: string, joint: string, profile: [number, number][], color = BARK): Part =>
  ({ name, shape: 'lathe', profile, size: [1, 1, 1], segments: 10, joint, color, pattern: 'bark', rough: 0.95 });
const leaf = (name: string, joint: string, shape: Part['shape'], size: Vec3, pos: Vec3, color: number, extra: Partial<Part> = {}): Part =>
  ({ name, shape, size, pos, joint, color, pattern: 'foliage', rough: 0.85, physics: false, segments: 10, ...extra });

function trunk(): Part[] {
  return [
    bark('stump', 'root', [[1.25, 4], [1.35, 2.5], [1.7, 0.6], [2.2, 0]]),
    bark('trunk1', 't1', [[1.0, 8], [1.22, 0]]),
    bark('trunk2', 't2', [[0.78, 8], [1.0, 0]]),
    bark('trunk3', 't3', [[0.52, 8], [0.78, 0]]),
    bark('trunk4', 't4', [[0.05, 5], [0.52, 0]]),
  ];
}

/** Conifer (spruce / pine): stacked, slightly drooping cone tiers. */
export const CONIFER: ModelDef = (() => {
  const parts = trunk();
  const base: Record<string, number> = { t1: 4, t2: 12, t3: 20, t4: 28 };
  const tiers: [number, number, number][] = [[6, 9, 6.8], [11, 9, 5.9], [15.5, 8.5, 4.9], [20, 8, 3.9], [24, 7, 2.9], [27.5, 6, 2.0], [30, 4.5, 1.2]];
  tiers.forEach(([y, h, r], i) => {
    const joint = y >= 28 ? 't4' : y >= 20 ? 't3' : y >= 12 ? 't2' : 't1';
    const color = i % 2 ? 0x2b5430 : 0x234a2b;
    for (let k = 0; k < 2; k++) {
      parts.push(leaf(`tier${i}_${k}`, joint, 'cone', [r * 2 - k * 0.8, h, r * 2 - k * 0.8], [0, y - base[joint] + h / 2 - k * 0.6, 0], color, { rot: [0, k * 0.5, 0], segments: 11 }));
    }
  });
  return { name: 'conifer', joints: TREE_JOINTS, parts };
})();

export const CONIFER_LOW: ModelDef = {
  name: 'conifer_low', joints: TREE_JOINTS,
  parts: [
    { name: 'stumpL', shape: 'cylinder', size: [2.2, 4, 2.2], pos: [0, 2, 0], joint: 'root', color: BARK, segments: 5, rough: 0.95 },
    { name: 'trunkL', shape: 'cylinder', size: [1.6, 24, 1.6], pos: [0, 12, 0], joint: 't1', color: BARK, segments: 5, rough: 0.95 },
    { name: 'coneA', shape: 'cone', size: [13, 15, 13], pos: [0, 4, 0], joint: 't1', color: 0x244c2c, segments: 7, rough: 0.9, pattern: 'foliage' },
    { name: 'coneB', shape: 'cone', size: [9, 12, 9], pos: [0, 6, 0], joint: 't2', color: 0x2a5330, segments: 7, rough: 0.9, pattern: 'foliage' },
    { name: 'coneC', shape: 'cone', size: [5, 9, 5], pos: [0, 6, 0], joint: 't3', color: 0x244c2c, segments: 6, rough: 0.9, pattern: 'foliage' },
  ],
};

/** Broadleaf (oak): a short thick trunk, forked branches and lumpy crown blobs. */
export const OAK: ModelDef = (() => {
  const parts = trunk();
  parts.push(
    { name: 'limbA', shape: 'capsule', size: [1.0, 9, 1.0], pos: [-2.6, 4.2, 0.4], rot: [0, 0, 0.55], joint: 't2', color: BARK, pattern: 'bark', rough: 0.95, segments: 7 },
    { name: 'limbB', shape: 'capsule', size: [1.0, 9, 1.0], pos: [2.5, 4.4, -0.5], rot: [0.1, 0, -0.6], joint: 't2', color: BARK, pattern: 'bark', rough: 0.95, segments: 7 },
    { name: 'limbC', shape: 'capsule', size: [0.9, 8, 0.9], pos: [0.3, 5.0, 2.6], rot: [-0.6, 0, 0.05], joint: 't3', color: BARK, pattern: 'bark', rough: 0.95, segments: 7 },
  );
  const crown: [string, Vec3, Vec3, number][] = [
    ['crownTop', [0, 6, 0], [13, 10, 13], 0x4a7a2f],
    ['crownL', [-6.5, 1.5, 1.5], [10, 8, 10], 0x3f6f2b],
    ['crownR', [6.5, 2.5, -1.5], [10, 8, 10], 0x527f31],
    ['crownF', [1.5, 0.5, 6.5], [9, 7, 9], 0x44742d],
    ['crownB', [-1.5, 2, -6.5], [9, 7, 9], 0x3d6a29],
  ];
  for (const [n, p, s, c] of crown) parts.push(leaf(n, 't3', 'sphere', s, p, c, { segments: 12 }));
  return { name: 'oak', joints: TREE_JOINTS, parts };
})();

export const OAK_LOW: ModelDef = {
  name: 'oak_low', joints: TREE_JOINTS,
  parts: [
    { name: 'stumpL', shape: 'cylinder', size: [2.6, 4, 2.6], pos: [0, 2, 0], joint: 'root', color: BARK, segments: 5, rough: 0.95 },
    { name: 'trunkL', shape: 'cylinder', size: [2.2, 18, 2.2], pos: [0, 9, 0], joint: 't1', color: BARK, segments: 5, rough: 0.95 },
    { name: 'crownL', shape: 'sphere', size: [22, 15, 22], pos: [0, 8, 0], joint: 't3', color: 0x467630, segments: 7, rough: 0.9, pattern: 'foliage' },
  ],
};

/** Wind: every joint of the trunk sways a little, more towards the top. Phase per tree is chosen by the forest so gusts roll across it. */
export const TREE_CLIPS: ClipDef[] = [
  {
    name: 'sway', freq: 0.22,
    joints: {
      t1: { rx: [0, 0.010, 0.0], rz: [0, 0.013, 0.25] },
      t2: { rx: [0, 0.018, 0.08], rz: [0, 0.022, 0.33] },
      t3: { rx: [0, 0.030, 0.17], rz: [0, 0.036, 0.42] },
      t4: { rx: [0, 0.045, 0.26], rz: [0, 0.052, 0.5] },
    },
  },
];
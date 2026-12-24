import { LowPoly } from './lowpoly';
import { LOWPOLY_JOINTS, addBody } from './lowpolyHuman';
import type { JointDef, ModelDef, Part, Vec3 } from './model';

/**
 * People and animals for the open world, built from parts: `lowPolyVillager` (the low-poly human with clothes, hair and a hat, so every villager can look different), and
 * `lowPolyDeer`, `lowPolyRabbit`, `lowPolyBird`, `lowPolyDuck`. Each model is a joint HIERARCHY (legs in two segments, a neck, ears, wings...) meant to be shown with
 * `meshesFromModel(def, { nested: true, root })` and animated by turning the joint meshes on the CPU (see `src/world/life.ts`). Units are cells (0.5 m), feet on y = 0, facing +z.
 * @experimental
 */
export interface VillagerOptions { skin?: number; shirt?: number; trousers?: number; boots?: number; hair?: number; hat?: 'none' | 'straw' | 'cap' | 'hood'; hatColor?: number; apron?: number; beard?: boolean; scale?: number }

/** A villager: the low-poly body (skin) dressed in a shirt with sleeves, trousers, boots, hair and perhaps a hat, a beard or an apron. */
export function lowPolyVillager(o: VillagerOptions = {}): ModelDef {
  const SKIN = o.skin ?? 0xd9a07c, SHIRT = o.shirt ?? 0x8a7a5a, TROUSERS = o.trousers ?? 0x4a4036, BOOTS = o.boots ?? 0x2a211a, HAIR = o.hair ?? 0x4a3322;
  const m = new LowPoly(LOWPOLY_JOINTS);
  addBody(m, SKIN);
  // shirt: over the torso, short sleeves on the upper arms
  m.loft('shirt', 'spine', [
    { y: 1.9, w: 0.4, d: 0.25 }, { y: 2.25, w: 0.4, d: 0.25 }, { y: 2.58, w: 0.5, d: 0.31 }, { y: 2.76, w: 0.55, d: 0.325 }, { y: 2.92, w: 0.56, d: 0.285 }, { y: 3.02, w: 0.44, d: 0.235 }, { y: 3.08, w: 0.3, d: 0.19 },
  ], { color: SHIRT, rough: 0.9, n: 12 });
  m.loft('sleeve', 'armR_u', [{ y: 3.06, w: 0.085, d: 0.105, x: 0.46 }, { y: 3.02, w: 0.15, d: 0.165, x: 0.49 }, { y: 2.93, w: 0.19, d: 0.19, x: 0.53 }, { y: 2.62, w: 0.165, d: 0.17, x: 0.53 }, { y: 2.36, w: 0.132, d: 0.137, x: 0.525 }], { color: SHIRT, rough: 0.9, n: 10, mirrorTo: 'armL_u' });
  m.loft('cuff', 'armR_l', [{ y: 2.33, w: 0.115, d: 0.12, x: 0.52 }, { y: 2.2, w: 0.136, d: 0.142, x: 0.535 }, { y: 2.08, w: 0.139, d: 0.144, x: 0.55 }], { color: SHIRT, rough: 0.9, n: 10, mirrorTo: 'armL_l' });
  // trousers: thigh and shin down into the boots
  m.loft('trouserUpper', 'legR_u', [{ y: 1.97, w: 0.19, d: 0.22, x: 0.22 }, { y: 1.8, w: 0.235, d: 0.255, x: 0.235 }, { y: 1.6, w: 0.25, d: 0.27, x: 0.24 }, { y: 1.34, w: 0.215, d: 0.235, x: 0.235 }, { y: 1.1, w: 0.18, d: 0.2, x: 0.228 }], { color: TROUSERS, rough: 0.9, n: 10, mirrorTo: 'legL_u' });
  m.loft('trouserLower', 'legR_l', [{ y: 1.13, w: 0.17, d: 0.19, x: 0.225 }, { y: 0.95, w: 0.175, d: 0.19, x: 0.222 }, { y: 0.6, w: 0.145, d: 0.16, x: 0.222 }, { y: 0.34, w: 0.125, d: 0.14, x: 0.222 }], { color: TROUSERS, rough: 0.9, n: 10, mirrorTo: 'legL_l' });
  m.loft('boot', 'legR_l', [{ y: 0.42, w: 0.138, d: 0.14, x: 0.222 }, { y: 0.26, w: 0.15, d: 0.165, x: 0.222, z: 0.02 }, { y: 0.14, w: 0.152, d: 0.2, x: 0.222, z: 0.06 }, { y: 0.07, w: 0.155, d: 0.215, x: 0.222, z: 0.075 }, { y: 0.0, w: 0.158, d: 0.22, x: 0.222, z: 0.075 }], { color: BOOTS, rough: 0.7, n: 8, mirrorTo: 'legL_l' });
  // hair and a hat (the head rings are scaled like the head: y' = 3.5 + (y - 3.5) * 1.12 - 0.09, widths x 1.15)
  const H = (y: number, w: number, d: number, z = 0) => ({ y: 3.5 + (y - 3.5) * 1.12 - 0.09, w: w * 1.15, d: d * 1.15, z });
  if (o.hat !== 'hood') m.loft('hair', 'head', [H(3.5, 0.188, 0.205, -0.01), H(3.6, 0.178, 0.2, -0.015), H(3.69, 0.13, 0.15, -0.015), H(3.76, 0.06, 0.08, -0.01)], { color: HAIR, rough: 0.9, n: 10 });
  if (o.hat === 'straw') { m.loft('hatBrim', 'head', [H(3.62, 0.34, 0.34), H(3.64, 0.31, 0.31), H(3.66, 0.2, 0.2)], { color: o.hatColor ?? 0xc8a85a, rough: 0.95, n: 12 }); m.loft('hatTop', 'head', [H(3.66, 0.19, 0.2), H(3.74, 0.17, 0.18), H(3.8, 0.14, 0.15), H(3.81, 0.01, 0.01)], { color: o.hatColor ?? 0xc8a85a, rough: 0.95, n: 10 }); }
  if (o.hat === 'cap') m.loft('cap', 'head', [H(3.58, 0.2, 0.215, -0.01), H(3.66, 0.19, 0.205, -0.015), H(3.74, 0.14, 0.16), H(3.79, 0.05, 0.07), { ...H(3.6, 0.17, 0.2, 0.17) }], { color: o.hatColor ?? 0x3a4a6a, rough: 0.9, n: 10 });
  if (o.hat === 'hood') m.loft('hood', 'head', [H(3.3, 0.2, 0.22, -0.02), H(3.5, 0.215, 0.235, -0.03), H(3.68, 0.19, 0.21, -0.03), H(3.78, 0.1, 0.12, -0.02), H(3.82, 0.02, 0.03)], { color: o.hatColor ?? 0x4a5a3a, rough: 0.95, n: 10 });
  if (o.beard) m.loft('beard', 'head', [H(3.34, 0.12, 0.1, 0.17), H(3.26, 0.15, 0.13, 0.15), H(3.12, 0.12, 0.12, 0.12), H(3.04, 0.05, 0.06, 0.1)], { color: HAIR, rough: 0.95, n: 8 });
  if (o.apron) m.loft('apron', 'spine', [{ y: 2.8, w: 0.3, d: 0.01, z: 0.285 }, { y: 2.3, w: 0.36, d: 0.012, z: 0.255 }, { y: 1.75, w: 0.36, d: 0.012, z: 0.28 }, { y: 1.1, w: 0.34, d: 0.012, z: 0.3 }], { color: o.apron, rough: 0.95, n: 4 });
  return { name: 'lowpoly villager', joints: LOWPOLY_JOINTS, parts: m.parts };
}

// ---------------------------------------------------------------------------------------------------------------- animals
const part = (name: string, joint: string, shape: Part['shape'], size: Vec3, pos: Vec3, color: number, o: Partial<Part> = {}): Part => ({ name, joint, shape, size, pos, color, rough: 0.85, segments: 8, ...o });

/** A deer: a tan body, a long neck, a head with ears (antlers on a stag), four two-jointed legs with dark hooves, a white tail. About 4 cells at the back, 6 at the head. */
export const DEER_JOINTS: JointDef[] = [
  { name: 'body', offset: [0, 1.95, 0] }, { name: 'neck', parent: 'body', offset: [0, 0.3, 1.15] }, { name: 'head', parent: 'neck', offset: [0, 1.0, 0.45] }, { name: 'tail', parent: 'body', offset: [0, 0.35, -1.45] },
  { name: 'legFL_u', parent: 'body', offset: [-0.42, -0.3, 1.0] }, { name: 'legFL_l', parent: 'legFL_u', offset: [0, -0.8, 0] },
  { name: 'legFR_u', parent: 'body', offset: [0.42, -0.3, 1.0] }, { name: 'legFR_l', parent: 'legFR_u', offset: [0, -0.8, 0] },
  { name: 'legBL_u', parent: 'body', offset: [-0.42, -0.25, -1.0] }, { name: 'legBL_l', parent: 'legBL_u', offset: [0, -0.8, 0] },
  { name: 'legBR_u', parent: 'body', offset: [0.42, -0.25, -1.0] }, { name: 'legBR_l', parent: 'legBR_u', offset: [0, -0.8, 0] },
];
export function lowPolyDeer(o: { antlers?: boolean; tone?: number } = {}): ModelDef {
  const FUR = o.tone ?? 0x9a6a40, BELLY = 0xd8c4a0, DARK = 0x2a2018, parts: Part[] = [
    part('torso', 'body', 'capsule', [1.5, 3.3, 1.35], [0, 0, 0], FUR, { rot: [Math.PI / 2, 0, 0], segments: 10 }),
    part('belly', 'body', 'capsule', [1.2, 2.6, 0.9], [0, -0.3, 0.1], BELLY, { rot: [Math.PI / 2, 0, 0], segments: 8 }),
    part('rump', 'body', 'sphere', [1.5, 1.5, 1.5], [0, 0.05, -1.1], FUR),
    part('neck', 'neck', 'capsule', [0.62, 1.8, 0.62], [0, 0.45, 0.2], FUR, { rot: [0.5, 0, 0] }),
    part('head', 'head', 'sphere', [0.72, 0.7, 1.0], [0, 0.05, 0.15], FUR),
    part('snout', 'head', 'capsule', [0.38, 0.9, 0.38], [0, -0.1, 0.7], 0xb88a60, { rot: [Math.PI / 2 + 0.25, 0, 0] }),
    part('nose', 'head', 'sphere', [0.22, 0.2, 0.22], [0, -0.22, 1.12], DARK, { segments: 6 }),
    part('earL', 'head', 'cone', [0.28, 0.7, 0.18], [-0.38, 0.4, -0.05], FUR, { rot: [0, 0, 0.9], segments: 5 }),
    part('earR', 'head', 'cone', [0.28, 0.7, 0.18], [0.38, 0.4, -0.05], FUR, { rot: [0, 0, -0.9], segments: 5 }),
    part('eyeL', 'head', 'sphere', [0.13, 0.13, 0.13], [-0.31, 0.12, 0.38], DARK, { segments: 6 }),
    part('eyeR', 'head', 'sphere', [0.13, 0.13, 0.13], [0.31, 0.12, 0.38], DARK, { segments: 6 }),
    part('tail', 'tail', 'cone', [0.36, 0.7, 0.2], [0, -0.1, -0.1], 0xf0e8d8, { rot: [2.4, 0, 0], segments: 5 }),
  ];
  for (const leg of ['FL', 'FR', 'BL', 'BR']) {
    parts.push(part('thigh' + leg, 'leg' + leg + '_u', 'capsule', [0.36, 1.0, 0.36], [0, -0.38, 0], FUR, { segments: 6 }));
    parts.push(part('shin' + leg, 'leg' + leg + '_l', 'capsule', [0.24, 0.95, 0.24], [0, -0.36, 0], 0x7a5230, { segments: 6 }));
    parts.push(part('hoof' + leg, 'leg' + leg + '_l', 'box', [0.28, 0.2, 0.34], [0, -0.78, 0.03], DARK));
  }
  if (o.antlers) for (const s of [-1, 1]) {
    parts.push(part('antlerMain' + s, 'head', 'cylinder', [0.1, 1.5, 0.1], [s * 0.3, 0.95, -0.15], 0x5a4632, { rot: [-0.2, 0, -s * 0.35], segments: 5 }));
    for (const [y, l] of [[0.75, 0.55], [1.15, 0.5], [1.5, 0.4]]) parts.push(part('tine' + s + y, 'head', 'cylinder', [0.07, l, 0.07], [s * (0.36 + y * 0.05), y, 0.0 + y * 0.05], 0x5a4632, { rot: [-0.9, 0, -s * 0.5], segments: 4 }));
  }
  return { name: 'lowpoly deer', joints: DEER_JOINTS, parts };
}

/** A rabbit: a round brown body, big hind legs, long ears, a white tail. About 1.2 cells high. */
export const RABBIT_JOINTS: JointDef[] = [
  { name: 'body', offset: [0, 0.55, 0] }, { name: 'head', parent: 'body', offset: [0, 0.2, 0.55] }, { name: 'earL', parent: 'head', offset: [-0.14, 0.2, -0.05] }, { name: 'earR', parent: 'head', offset: [0.14, 0.2, -0.05] },
  { name: 'legB', parent: 'body', offset: [0, -0.1, -0.35] }, { name: 'legF', parent: 'body', offset: [0, -0.2, 0.4] }, { name: 'tail', parent: 'body', offset: [0, 0.05, -0.62] },
];
export function lowPolyRabbit(o: { tone?: number } = {}): ModelDef {
  const FUR = o.tone ?? 0x8a7258;
  return { name: 'lowpoly rabbit', joints: RABBIT_JOINTS, parts: [
    part('torso', 'body', 'sphere', [0.8, 0.8, 1.3], [0, 0, 0], FUR),
    part('rump', 'body', 'sphere', [0.85, 0.85, 0.8], [0, 0.05, -0.3], FUR),
    part('head', 'head', 'sphere', [0.5, 0.48, 0.58], [0, 0.05, 0.12], FUR),
    part('nose', 'head', 'sphere', [0.1, 0.1, 0.1], [0, -0.04, 0.42], 0xd8a8a0, { segments: 5 }),
    part('eyeL', 'head', 'sphere', [0.08, 0.08, 0.08], [-0.2, 0.1, 0.2], 0x1a1410, { segments: 5 }), part('eyeR', 'head', 'sphere', [0.08, 0.08, 0.08], [0.2, 0.1, 0.2], 0x1a1410, { segments: 5 }),
    part('earL', 'earL', 'capsule', [0.14, 0.75, 0.07], [0, 0.32, 0], FUR, { segments: 5, rot: [0, 0, 0.12] }), part('earR', 'earR', 'capsule', [0.14, 0.75, 0.07], [0, 0.32, 0], FUR, { segments: 5, rot: [0, 0, -0.12] }),
    part('thighL', 'legB', 'sphere', [0.28, 0.6, 0.7], [-0.3, -0.15, 0.05], FUR), part('thighR', 'legB', 'sphere', [0.28, 0.6, 0.7], [0.3, -0.15, 0.05], FUR),
    part('footL', 'legB', 'box', [0.16, 0.1, 0.6], [-0.3, -0.42, 0.15], 0x6a563e), part('footR', 'legB', 'box', [0.16, 0.1, 0.6], [0.3, -0.42, 0.15], 0x6a563e),
    part('armL', 'legF', 'capsule', [0.14, 0.45, 0.14], [-0.2, -0.12, 0], FUR, { segments: 5 }), part('armR', 'legF', 'capsule', [0.14, 0.45, 0.14], [0.2, -0.12, 0], FUR, { segments: 5 }),
    part('tail', 'tail', 'sphere', [0.22, 0.22, 0.22], [0, 0, -0.08], 0xf0ece4, { segments: 6 }),
  ] };
}

/** A bird in flight: a small body, a tail, a head and two wings that flap about the shoulder joints. About 3.4 cells from wing tip to wing tip. */
export const BIRD_JOINTS: JointDef[] = [
  { name: 'body', offset: [0, 0, 0] }, { name: 'head', parent: 'body', offset: [0, 0.08, 0.42] }, { name: 'tail', parent: 'body', offset: [0, 0, -0.4] },
  { name: 'wingL', parent: 'body', offset: [-0.14, 0.06, 0.05] }, { name: 'wingL_t', parent: 'wingL', offset: [-0.7, 0, 0] }, { name: 'wingR', parent: 'body', offset: [0.14, 0.06, 0.05] }, { name: 'wingR_t', parent: 'wingR', offset: [0.7, 0, 0] },
];
export function lowPolyBird(o: { tone?: number; belly?: number } = {}): ModelDef {
  const C = o.tone ?? 0x3a3630, B = o.belly ?? 0xd8d2c4;
  return { name: 'lowpoly bird', joints: BIRD_JOINTS, parts: [
    part('torso', 'body', 'sphere', [0.34, 0.32, 0.9], [0, 0, 0], C, { segments: 6 }), part('belly', 'body', 'sphere', [0.28, 0.2, 0.7], [0, -0.1, 0.05], B, { segments: 6 }),
    part('head', 'head', 'sphere', [0.24, 0.24, 0.3], [0, 0.02, 0.08], C, { segments: 6 }), part('beak', 'head', 'cone', [0.08, 0.22, 0.08], [0, -0.02, 0.3], 0xd8a030, { rot: [Math.PI / 2, 0, 0], segments: 4 }),
    part('tail', 'tail', 'wedge', [0.34, 0.04, 0.5], [0, 0, -0.22], C),
    part('wingL', 'wingL', 'wedge', [0.8, 0.05, 0.55], [-0.4, 0, 0], C, { rot: [0, Math.PI, 0] }), part('wingLt', 'wingL_t', 'wedge', [0.6, 0.04, 0.4], [-0.3, 0, -0.05], C, { rot: [0, Math.PI, 0] }),
    part('wingR', 'wingR', 'wedge', [0.8, 0.05, 0.55], [0.4, 0, 0], C), part('wingRt', 'wingR_t', 'wedge', [0.6, 0.04, 0.4], [0.3, 0, -0.05], C),
  ] };
}

/** A duck afloat: a round body low in the water, a neck and head with a flat bill, a pointed tail. About 1.6 cells long. */
export const DUCK_JOINTS: JointDef[] = [{ name: 'body', offset: [0, 0.18, 0] }, { name: 'neck', parent: 'body', offset: [0, 0.2, 0.45] }, { name: 'head', parent: 'neck', offset: [0, 0.4, 0.08] }, { name: 'tail', parent: 'body', offset: [0, 0.1, -0.55] }];
export function lowPolyDuck(o: { drake?: boolean } = {}): ModelDef {
  const body = o.drake ? 0x8a8a84 : 0x7a5a3a, head = o.drake ? 0x1f5a3a : 0x6a4a2c;
  return { name: 'lowpoly duck', joints: DUCK_JOINTS, parts: [
    part('torso', 'body', 'sphere', [0.7, 0.55, 1.2], [0, 0, 0], body), part('wing', 'body', 'sphere', [0.72, 0.3, 0.8], [0, 0.12, -0.05], o.drake ? 0x6a6a64 : 0x5a4028),
    part('neck', 'neck', 'capsule', [0.24, 0.5, 0.24], [0, 0.15, 0.02], head, { segments: 6 }), part('head', 'head', 'sphere', [0.32, 0.3, 0.4], [0, 0, 0.05], head, { segments: 7 }),
    part('bill', 'head', 'box', [0.2, 0.07, 0.3], [0, -0.04, 0.3], 0xd8a828), part('tail', 'tail', 'cone', [0.3, 0.4, 0.1], [0, 0.05, -0.1], body, { rot: [-1.8, 0, 0], segments: 4 }),
  ] };
}

import { LowPoly } from './lowpoly';
import { LOWPOLY_JOINTS } from './lowpolyHuman';
import type { JointDef, ModelDef, Part, Vec3 } from './model';

/** The shared low-poly human skeleton with the mannequin's proportions: narrower shoulders (0.4 from the middle), hips 0.2 apart, the knee 0.91 above the floor. Same joint names, so the shared clips apply. */
export const MANNEQUIN_JOINTS: JointDef[] = LOWPOLY_JOINTS.map((j) => {
  if (j.name === 'armL_u') return { ...j, offset: [-0.4, 0.87, 0] as Vec3 };
  if (j.name === 'armR_u') return { ...j, offset: [0.4, 0.87, 0] as Vec3 };
  if (j.name === 'legL_u') return { ...j, offset: [-0.2, -0.1, 0] as Vec3 };
  if (j.name === 'legR_u') return { ...j, offset: [0.2, -0.1, 0] as Vec3 };
  if (j.name === 'legL_l' || j.name === 'legR_l') return { ...j, offset: [0, -0.89, 0] as Vec3 };
  return j;
});

/**
 * An ARTICULATED ART MANNEQUIN, modelled from a photograph of one (matte white plastic): an egg head with no face, a neck, a chest shell with a curved lower rim, an exposed
 * waist joint, a pelvis plate with the two hip slots, ball joints at the shoulders, hips, knees and ankles, double-hinged elbows, forearms, open hands with separate fingers,
 * thighs and shins, feet with five toes. It is built from placed vertices (`LowPoly.loft`) on the same skeleton as every low-poly human, so the shared clips (idle, walk, run...)
 * pose it, and every piece is a separate rigid part like the toy it copies. 3.7 cells (1.85 m) tall.
 */
const W = 0xe8e6e0, G = 0xc6c4be, D = 0x4e4a46, PL = { color: W, rough: 0.52 }, GR = { color: G, rough: 0.6 };

const sphere = (name: string, joint: string, d: number, pos: Vec3, color: number, mirrorTo?: string, segs = 12): Part => ({ name, joint, shape: 'sphere', size: [d, d, d], pos, color, rough: 0.55, segments: segs, mirrorTo });
const box = (name: string, joint: string, size: Vec3, pos: Vec3, color: number, mirrorTo?: string, rot?: Vec3): Part => ({ name, joint, shape: 'box', size, pos, color, rough: 0.55, mirrorTo, rot });

export function lowPolyMannequin(): ModelDef {
  const m = new LowPoly(MANNEQUIN_JOINTS);
  const rel = (joint: string, p: Vec3): Vec3 => { const r = m.rest(joint); return [p[0] - r[0], p[1] - r[1], p[2] - r[2]]; };
  const front = (a: number, b: number): number[] => [a, b, 1, 1, 1, 1, 1, 1, 1, 1, b, a];      // push the two front points of a 12-point ring (pecs)

  // ---- head: an egg, smooth, no features; the neck
  const hs = (s: { y: number; w: number; d: number; z: number }) => ({ ...s, y: 3.115 + (s.y - 3.115) * 0.93, w: s.w * 0.96, d: s.d * 0.96 });
  m.loft('head', 'head', ([
    { y: 3.115, w: 0.065, d: 0.085, z: 0.025 }, { y: 3.19, w: 0.135, d: 0.155, z: 0.02 }, { y: 3.31, w: 0.185, d: 0.205, z: 0.012 }, { y: 3.45, w: 0.2, d: 0.222, z: 0.0 },
    { y: 3.57, w: 0.19, d: 0.212, z: -0.006 }, { y: 3.66, w: 0.145, d: 0.162, z: -0.008 }, { y: 3.72, w: 0.07, d: 0.08, z: -0.006 }, { y: 3.745, w: 0.012, d: 0.014, z: -0.004 },
  ] as { y: number; w: number; d: number; z: number }[]).map(hs), { ...PL, n: 18, smooth: true });
  m.loft('neck', 'head', [{ y: 2.96, w: 0.115, d: 0.11 }, { y: 3.04, w: 0.098, d: 0.098 }, { y: 3.14, w: 0.094, d: 0.096 }], { ...GR, n: 12, smooth: true });

  // ---- the chest shell: pecs, a curved lower rim, shoulder line sloping into the neck
  m.loft('chest', 'spine', [
    { y: 2.46, w: 0.29, d: 0.2 }, { y: 2.52, w: 0.31, d: 0.215 }, { y: 2.62, w: 0.335, d: 0.238, bump: front(1.12, 1.05) }, { y: 2.75, w: 0.36, d: 0.248, bump: front(1.1, 1.04) },
    { y: 2.87, w: 0.375, d: 0.228 }, { y: 2.95, w: 0.33, d: 0.2 }, { y: 3.0, w: 0.22, d: 0.15 }, { y: 3.03, w: 0.11, d: 0.1 },
  ], { ...PL, n: 12, smooth: true, creaseAngle: 40 });
  // the rim of the shell: a thin lip so the lower edge reads as a separate plate
  m.loft('chestRim', 'spine', [{ y: 2.44, w: 0.295, d: 0.205 }, { y: 2.47, w: 0.302, d: 0.21 }], { ...PL, n: 12 });
  // ---- the exposed waist: a narrower grey cylinder
  m.loft('waist', 'spine', [{ y: 2.1, w: 0.25, d: 0.16 }, { y: 2.2, w: 0.235, d: 0.15 }, { y: 2.34, w: 0.235, d: 0.15 }, { y: 2.46, w: 0.26, d: 0.165 }], { ...GR, n: 12, smooth: true });

  // ---- the pelvis plate with its two hip slots
  m.loft('pelvis', 'pelvis', [
    { y: 1.74, w: 0.17, d: 0.12 }, { y: 1.8, w: 0.28, d: 0.19 }, { y: 1.87, w: 0.35, d: 0.215 }, { y: 1.98, w: 0.375, d: 0.225 }, { y: 2.07, w: 0.36, d: 0.215 }, { y: 2.13, w: 0.29, d: 0.185 }, { y: 2.16, w: 0.24, d: 0.16 },
  ], { ...PL, n: 12, smooth: true, creaseAngle: 40 });
  m.parts.push(box('hipSlot', 'pelvis', [0.028, 0.24, 0.012], rel('pelvis', [0.17, 1.93, 0.222]), D, 'pelvis'));

  // ---- shoulders: a grey ball in a cup, then the upper arm shell
  m.parts.push(sphere('shoulderBall', 'armR_u', 0.31, rel('armR_u', [0.4, 2.93, 0]), G, 'armL_u'));
  m.loft('upperArm', 'armR_u', [
    { y: 2.97, w: 0.105, d: 0.118, x: 0.4 }, { y: 2.93, w: 0.135, d: 0.145, x: 0.415 }, { y: 2.82, w: 0.145, d: 0.155, x: 0.425 }, { y: 2.62, w: 0.13, d: 0.14, x: 0.428 },
    { y: 2.46, w: 0.11, d: 0.12, x: 0.43 }, { y: 2.38, w: 0.098, d: 0.105, x: 0.432 },
  ], { ...PL, n: 16, smooth: true, mirrorTo: 'armL_u' });
  // ---- the double-hinged elbow: two grey knuckles with a dark slot between
  m.loft('elbowHinge', 'armR_l', [{ y: 2.4, w: 0.09, d: 0.1, x: 0.432 }, { y: 2.3, w: 0.078, d: 0.088, x: 0.434 }, { y: 2.21, w: 0.09, d: 0.1, x: 0.438 }, { y: 2.15, w: 0.085, d: 0.095, x: 0.44 }], { ...GR, n: 10, smooth: true, mirrorTo: 'armL_l' });
  m.parts.push(box('elbowSlot', 'armR_l', [0.035, 0.07, 0.05], rel('armR_l', [0.5, 2.31, 0.02]), D, 'armL_l'));
  m.loft('foreArm', 'armR_l', [
    { y: 2.2, w: 0.106, d: 0.115, x: 0.44 }, { y: 2.06, w: 0.112, d: 0.12, x: 0.455 }, { y: 1.92, w: 0.09, d: 0.095, x: 0.48 }, { y: 1.82, w: 0.07, d: 0.075, x: 0.495 }, { y: 1.78, w: 0.062, d: 0.067, x: 0.5 },
  ], { ...PL, n: 12, smooth: true, mirrorTo: 'armL_l' });
  m.parts.push(sphere('wrist', 'armR_l', 0.13, rel('armR_l', [0.5, 1.75, 0]), G, 'armL_l', 10));

  // ---- the hand: a palm, four fingers and a thumb, a little open
  const hand = (): Part[] => {
    const hx = 0.508, ps: Part[] = [box('palm', 'armR_l', [0.115, 0.16, 0.055], rel('armR_l', [hx, 1.64, 0.012]), W, 'armL_l')];
    ([[-0.044, 0.14], [-0.015, 0.165], [0.015, 0.155], [0.044, 0.12]] as [number, number][]).forEach(([dx, l], i) => {
      ps.push(box('finger' + i, 'armR_l', [0.026, l * 0.52, 0.03], rel('armR_l', [hx + dx, 1.52 - l * 0.26 + 0.04, 0.02 + i * 0.002]), W, 'armL_l'));
      ps.push(box('fingerTip' + i, 'armR_l', [0.024, l * 0.45, 0.028], rel('armR_l', [hx + dx, 1.52 - l * 0.7 - 0.015, 0.032]), W, 'armL_l', [0.25, 0, 0]));
    });
    ps.push(box('thumb', 'armR_l', [0.032, 0.12, 0.034], rel('armR_l', [hx - 0.075, 1.6, 0.045]), W, 'armL_l', [0.3, 0, -0.55]));
    return ps;
  };
  m.parts.push(...hand());

  // ---- legs: a ball at the hip, a block thigh, a ball knee with a collar, the shin, a ball ankle, a foot with five toes
  m.parts.push(sphere('hipBall', 'legR_u', 0.26, rel('legR_u', [0.2, 1.8, 0]), G, 'legL_u'));
  m.loft('thigh', 'legR_u', [
    { y: 1.78, w: 0.14, d: 0.165, x: 0.2 }, { y: 1.7, w: 0.185, d: 0.205, x: 0.21 }, { y: 1.56, w: 0.2, d: 0.225, x: 0.214 }, { y: 1.3, w: 0.18, d: 0.2, x: 0.212 },
    { y: 1.08, w: 0.15, d: 0.175, x: 0.208 }, { y: 0.98, w: 0.13, d: 0.155, x: 0.206 },
  ], { ...PL, n: 12, smooth: true, mirrorTo: 'legL_u' });
  m.parts.push(sphere('knee', 'legR_l', 0.22, rel('legR_l', [0.208, 0.91, 0.015]), W, 'legL_l'));
  m.loft('kneeCollar', 'legR_l', [{ y: 1.02, w: 0.125, d: 0.14, x: 0.208 }, { y: 0.95, w: 0.14, d: 0.155, x: 0.208 }, { y: 0.87, w: 0.125, d: 0.14, x: 0.206 }], { ...GR, n: 10, smooth: true, mirrorTo: 'legL_l' });
  m.loft('shin', 'legR_l', [
    { y: 0.89, w: 0.115, d: 0.13, x: 0.206 }, { y: 0.78, w: 0.135, d: 0.15, x: 0.206, z: -0.01 }, { y: 0.5, w: 0.108, d: 0.12, x: 0.204 }, { y: 0.26, w: 0.08, d: 0.09, x: 0.202 }, { y: 0.17, w: 0.068, d: 0.078, x: 0.2 }, { y: 0.07, w: 0.062, d: 0.07, x: 0.2 },
  ], { ...PL, n: 12, smooth: true, mirrorTo: 'legL_l' });
  m.parts.push(sphere('ankle', 'legR_l', 0.13, rel('legR_l', [0.2, 0.14, 0]), G, 'legL_l', 10));
  m.loft('foot', 'legR_l', [{ y: 0.12, w: 0.082, d: 0.092, x: 0.2, z: -0.015 }, { y: 0.075, w: 0.098, d: 0.15, x: 0.2, z: 0.05 }, { y: 0.035, w: 0.106, d: 0.2, x: 0.2, z: 0.09 }, { y: 0.0, w: 0.1, d: 0.205, x: 0.2, z: 0.092 }], { ...PL, n: 10, smooth: true, mirrorTo: 'legL_l' });
  [0, 1, 2, 3, 4].forEach((i) => {
    const sz = [0.048, 0.04, 0.036, 0.032, 0.03][i];
    m.parts.push({ name: 'toe' + i, joint: 'legR_l', shape: 'sphere', size: [sz, 0.04, sz * 1.1], pos: rel('legR_l', [0.2 + (2 - i) * 0.036 * -1, 0.022, 0.285 - Math.abs(i - 1) * 0.008]), color: W, rough: 0.55, segments: 6, mirrorTo: 'legL_l' });
  });
  return { name: 'lowpoly mannequin', joints: MANNEQUIN_JOINTS, parts: m.parts };
}

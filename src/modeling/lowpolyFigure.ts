import { LowPoly, ringPoints } from './lowpoly';
import type { Section } from './lowpoly';
import { addFace } from './face';
import { LEGIONARY_JOINTS } from './lowpolyHuman';
import type { ModelDef, Part } from './model';

/**
 * A SOFT-FACETED LOW-POLY MAN in matte grey clay, modelled from a reference render: an angular head with a brow and jaw but no face, a long neck, trapezius sloping into
 * square shoulders, pecs over a ribcage plate with a curved lower edge, an abdomen block, a pelvis in the shape of briefs, deltoid caps, forearms that flare at the elbow,
 * hands with separate fingers, big thighs, kneecaps, calves, wedge feet. Flat shaded (every ring has 8-10 points and no smoothing), so the facets ARE the look.
 * Built from placed vertices (`LowPoly.loft`) on the shared low-poly skeleton, so the shared clips pose it. 3.75 cells (1.87 m) tall, arms held a little out (A-pose).
 */
export interface LowPolyFigureOptions { /** Dress him (jacket with a swinging hem, sleeves, trousers, boots, hair). Default true. */ clothed?: boolean; skin?: number; coat?: number; hair?: number; pants?: number; boots?: number; /** A hat (default none), its colour, a leather or cloth apron colour and a beard, for characters with a job. */ hat?: 'none' | 'straw' | 'cap' | 'hood'; hatColor?: number; apron?: number; beard?: boolean; /** Varies the face (and nothing else): 0 is the plain default. */ seed?: number }

export function lowPolyFigure(o: LowPolyFigureOptions = {}): ModelDef {
  const C = o.skin ?? 0xd2a07e, S = { color: C, rough: 0.7 };
  const m = new LowPoly(LEGIONARY_JOINTS);

  // ---- head: long, narrow, a flat face plane, a brow, a jaw that tapers to the chin; and the neck
  const headSections: Section[] = [
    { y: 3.19, w: 0.06, d: 0.08, z: 0.1 }, { y: 3.26, w: 0.12, d: 0.12, z: 0.08 }, { y: 3.36, w: 0.165, d: 0.17, z: 0.04 }, { y: 3.5, w: 0.185, d: 0.2, z: 0.0 },
    { y: 3.62, w: 0.18, d: 0.2, z: -0.01 }, { y: 3.71, w: 0.12, d: 0.15, z: -0.01 }, { y: 3.755, w: 0.04, d: 0.06, z: -0.01 },
  ];
  m.loft('head', 'head', headSections, { ...S, smooth: true, creaseAngle: 55, n: 10 });
  m.loft('neck', 'head', [{ y: 2.92, w: 0.13, d: 0.12 }, { y: 3.06, w: 0.1, d: 0.1 }, { y: 3.26, w: 0.092, d: 0.1, z: 0.02 }], { ...S, smooth: true, creaseAngle: 55, n: 10 });

  // ---- torso: the ribcage plate with pecs, the abdomen, the briefs-shaped pelvis
  m.loft('chest', 'spine', [
    { y: 2.52, w: 0.3, d: 0.19 }, { y: 2.6, w: 0.345, d: 0.225 }, { y: 2.72, w: 0.375, d: 0.25 }, { y: 2.84, w: 0.385, d: 0.235 },
    { y: 2.94, w: 0.36, d: 0.19 }, { y: 3.0, w: 0.26, d: 0.15 }, { y: 3.06, w: 0.13, d: 0.11 },
  ], { ...S, smooth: true, creaseAngle: 55, n: 12 });
  m.loft('abdomen', 'spine', [{ y: 2.16, w: 0.285, d: 0.18 }, { y: 2.3, w: 0.275, d: 0.18 }, { y: 2.44, w: 0.29, d: 0.19 }, { y: 2.58, w: 0.31, d: 0.2 }], { ...S, smooth: true, creaseAngle: 55, n: 12 });
  m.loft('pelvis', 'pelvis', [
    { y: 1.74, w: 0.13, d: 0.11 }, { y: 1.82, w: 0.25, d: 0.155 }, { y: 1.96, w: 0.33, d: 0.2 }, { y: 2.1, w: 0.325, d: 0.19 }, { y: 2.22, w: 0.315, d: 0.185 },
  ], { ...S, smooth: true, creaseAngle: 55, n: 12 });
  m.loft('waistBand', 'pelvis', [{ y: 2.1, w: 0.305, d: 0.19 }, { y: 2.16, w: 0.305, d: 0.19 }], { ...S, smooth: true, creaseAngle: 55, n: 12 });

  // ---- arms (held a little out): deltoid cap, upper arm, elbow, forearm that flares, hand
  // ONE skin from the shoulder to the wrist: it ramps onto the forearm joint over the elbow (`bend`), so the arm bends without a seam
  const elbowY = m.rest('armR_l')[1], kneeY = m.rest('legR_l')[1];
  const ARM_BEND = [{ to: 'armR_l', mirrorTo: 'armL_l', from: elbowY + 0.13, until: elbowY - 0.13 }];
  m.loft('arm', 'armR_u', [
    { y: 2.93, w: 0.122, d: 0.132, x: 0.462 }, { y: 2.78, w: 0.117, d: 0.126, x: 0.482 }, { y: 2.6, w: 0.106, d: 0.115, x: 0.5 },
    { y: 2.46, w: 0.096, d: 0.105, x: 0.514 }, { y: 2.34, w: 0.093, d: 0.103, x: 0.524 }, { y: 2.2, w: 0.1, d: 0.113, x: 0.537 }, { y: 2.06, w: 0.086, d: 0.096, x: 0.562 },
    { y: 1.94, w: 0.066, d: 0.076, x: 0.595 }, { y: 1.88, w: 0.06, d: 0.07, x: 0.608 },
  ], { ...S, smooth: true, creaseAngle: 55, n: 10, mirrorTo: 'armL_u', bend: ARM_BEND });
  m.hand('hand', 'armR_l', { ...S, palm: 'in', at: [0.608, 1.9, 0], tilt: 0.12, length: 0.3, width: 0.088, thickness: 0.052, fingerLength: 0.13, fingerWidth: 0.026, mirrorTo: 'armL_l' });

  // ---- legs: a big thigh, a kneecap, a shin with a calf, an ankle, a wedge foot
  // the same for the leg: thigh, knee (with its cap) and shin are one skin that ramps onto the shin joint over the knee
  const LEG_BEND = [{ to: 'legR_l', mirrorTo: 'legL_l', from: kneeY + 0.1, until: kneeY - 0.1 }];
  m.loft('leg', 'legR_u', [
    { y: 1.94, w: 0.15, d: 0.175, x: 0.185 }, { y: 1.8, w: 0.17, d: 0.195, x: 0.19 }, { y: 1.56, w: 0.18, d: 0.2, x: 0.2 }, { y: 1.3, w: 0.18, d: 0.19, x: 0.208 },
    { y: 1.12, w: 0.14, d: 0.165, x: 0.21, z: 0.01 }, { y: 1.04, w: 0.138, d: 0.17, x: 0.21, z: 0.03 }, { y: 0.96, w: 0.134, d: 0.165, x: 0.21, z: 0.02 }, { y: 0.88, w: 0.134, d: 0.155, x: 0.21, z: -0.01 }, { y: 0.66, w: 0.125, d: 0.15, x: 0.208, z: -0.015 },
    { y: 0.42, w: 0.095, d: 0.115, x: 0.205 }, { y: 0.28, w: 0.075, d: 0.09, x: 0.205 }, { y: 0.2, w: 0.075, d: 0.085, x: 0.205 },
  ], { ...S, smooth: true, creaseAngle: 55, n: 10, mirrorTo: 'legL_u', bend: LEG_BEND });
  m.foot('foot', 'legR_l', { ...S, at: [0.21, 0.22, 0], toes: o.clothed === false ? 5 : 0, mirrorTo: 'legL_l' });
  if (o.clothed !== false) {
    const COAT = o.coat ?? 0x3d5a7a, PANTS = o.pants ?? 0x4a4540, BOOT = o.boots ?? 0x3a2a1e, HAIR = o.hair ?? 0x2c2118, CL = { color: COAT, rough: 0.92, smooth: true, creaseAngle: 60, n: 12 };
    // hair: a short cap above the brow line
    const lowFront = [0.55, 0.8, 1, 1, 1, 1, 1, 1, 1, 1, 0.8, 0.55];
    m.loft('hair', 'head', [{ y: 3.47, w: 0.2, d: 0.215, z: -0.02, bump: lowFront }, { y: 3.55, w: 0.205, d: 0.225, z: -0.02, bump: lowFront }, { y: 3.6, w: 0.2, d: 0.215, z: -0.015 }, { y: 3.67, w: 0.19, d: 0.215, z: -0.02 }, { y: 3.73, w: 0.14, d: 0.17, z: -0.02 }, { y: 3.785, w: 0.05, d: 0.07, z: -0.015 }], { color: HAIR, rough: 0.9, smooth: true, creaseAngle: 60, n: 12 });
    // hat, beard and apron (a job's look)
    if (o.hat === 'straw') {
      const HC = o.hatColor ?? 0xc8a85a, HM = { color: HC, rough: 0.95, smooth: true, creaseAngle: 60, n: 12 };
      m.loft('hatBrim', 'head', [{ y: 3.6, w: 0.31, d: 0.31 }, { y: 3.62, w: 0.285, d: 0.285 }, { y: 3.65, w: 0.2, d: 0.205 }], HM);
      m.loft('hatTop', 'head', [{ y: 3.64, w: 0.195, d: 0.205, z: -0.01 }, { y: 3.72, w: 0.175, d: 0.19, z: -0.015 }, { y: 3.79, w: 0.145, d: 0.16, z: -0.015 }, { y: 3.81, w: 0.01, d: 0.01 }], HM);
    }
    if (o.hat === 'cap') m.loft('cap', 'head', [{ y: 3.55, w: 0.205, d: 0.225, z: -0.02, bump: lowFront }, { y: 3.62, w: 0.2, d: 0.22, z: -0.015 }, { y: 3.7, w: 0.17, d: 0.19, z: -0.02 }, { y: 3.78, w: 0.1, d: 0.12, z: -0.015 }, { y: 3.82, w: 0.02, d: 0.03 }], { color: o.hatColor ?? 0x3a4a6a, rough: 0.9, smooth: true, creaseAngle: 60, n: 12 });
    if (o.hat === 'hood') m.loft('hood', 'head', [{ y: 3.25, w: 0.2, d: 0.225, z: -0.03, bump: lowFront }, { y: 3.45, w: 0.215, d: 0.24, z: -0.03, bump: lowFront }, { y: 3.62, w: 0.205, d: 0.225, z: -0.03, bump: lowFront }, { y: 3.72, w: 0.17, d: 0.19, z: -0.025 }, { y: 3.8, w: 0.09, d: 0.11, z: -0.02 }, { y: 3.84, w: 0.02, d: 0.03 }], { color: o.hatColor ?? 0x4a5a3a, rough: 0.95, smooth: true, creaseAngle: 60, n: 12 });
    if (o.beard) m.loft('beard', 'head', [{ y: 3.27, w: 0.1, d: 0.07, z: 0.15 }, { y: 3.2, w: 0.125, d: 0.1, z: 0.13 }, { y: 3.1, w: 0.1, d: 0.09, z: 0.1 }, { y: 3.03, w: 0.045, d: 0.05, z: 0.08 }], { color: o.hair ?? 0x2c2118, rough: 0.95, smooth: true, creaseAngle: 60, n: 10 });
    if (o.apron) m.loft('apron', 'spine', [{ y: 2.8, w: 0.3, d: 0.01, z: 0.29 }, { y: 2.3, w: 0.36, d: 0.012, z: 0.265 }, { y: 1.75, w: 0.36, d: 0.012, z: 0.29 }, { y: 1.1, w: 0.34, d: 0.012, z: 0.28 }], { color: o.apron, rough: 0.95, n: 4 });
    // jacket body and sleeves, over the skin with a thin gap
    m.loft('jacket', 'spine', [
      { y: 2.0, w: 0.375, d: 0.235 }, { y: 2.3, w: 0.365, d: 0.235 }, { y: 2.52, w: 0.335, d: 0.22 }, { y: 2.62, w: 0.375, d: 0.25 }, { y: 2.74, w: 0.4, d: 0.272 },
      { y: 2.86, w: 0.41, d: 0.258 }, { y: 2.96, w: 0.405, d: 0.225 }, { y: 3.03, w: 0.36, d: 0.19 }, { y: 3.08, w: 0.15, d: 0.125 },
    ], CL);
    m.loft('collar', 'spine', [{ y: 3.02, w: 0.16, d: 0.14 }, { y: 3.1, w: 0.125, d: 0.125 }, { y: 3.16, w: 0.12, d: 0.12 }], { color: 0xe6e2da, rough: 0.9, smooth: true, n: 12 });
    // sleeves are SHELLS of the arm lofts (the cloth follows the body and closes over the shoulder)
    m.shell('sleeve', 'armR_u', { ...CL, of: 'arm', thickness: 0.022, from: 1.97, cap: 'start', n: 10, mirrorTo: 'armL_u', bend: ARM_BEND });
    // the hem: a hip-length skirt of the jacket; the welds below make each side follow its leg (no more thigh through the cloth) and the back flutter on skirtB
    m.loft('coatHem', 'pelvis', [{ y: 2.1, w: 0.38, d: 0.24 }, { y: 1.95, w: 0.4, d: 0.255 }, { y: 1.78, w: 0.42, d: 0.27 }, { y: 1.62, w: 0.43, d: 0.28 }], CL);
    // trousers and boots
    const TR = { color: PANTS, rough: 0.9, smooth: true, creaseAngle: 60, n: 10 };
    m.loft('trousersTop', 'pelvis', [{ y: 1.75, w: 0.16, d: 0.125 }, { y: 1.84, w: 0.27, d: 0.18 }, { y: 1.96, w: 0.34, d: 0.22 }, { y: 2.1, w: 0.35, d: 0.21 }], TR);
    m.shell('trousers', 'legR_u', { ...TR, of: 'leg', thickness: 0.026, from: 0.3, mirrorTo: 'legL_u', bend: LEG_BEND });
    const BT = { color: BOOT, rough: 0.55, smooth: true, creaseAngle: 60, n: 10, mirrorTo: 'legL_l' };
    m.shell('bootShaft', 'legR_l', { ...BT, of: 'leg', thickness: 0.035, from: 0.2, to: 0.5 });
    m.shell('boot', 'legR_l', { ...BT, of: 'foot', thickness: 0.03 });
  }

  // ---- WELDS across the torso joints: vertices near a joint follow BOTH sides, so there is no gap when the hip or the shoulder turns
  const sm = (x: number): number => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
  /** Add skin weights to a part: `f(x, y, z)` (world rest position of a vertex) returns one 0..1 weight per target joint. */
  const weigh = (p: Part | undefined, joint: string, targets: string[], fn: (x: number, y: number, z: number) => number[]): void => {
    if (!p?.rings) return;
    const r = m.rest(joint), w = targets.map(() => [] as number[]);
    for (const ring of p.rings) for (const q of ring) fn(q[0] + r[0], q[1] + r[1], q[2] + r[2]).forEach((v, i) => w[i].push(v));
    p.blend = [...(p.blend ?? []), ...targets.map((to, i) => ({ to, weights: w[i] }))].slice(0, 3);
  };
  const part = (n: string): Part | undefined => m.parts.find((p) => p.name === n);
  // hips: the pelvis, the trousers and the hem follow the leg on their own side (left of the middle follows the left leg), more towards the bottom
  for (const [n, len] of [['pelvis', 0.25], ['trousersTop', 0.25], ['coatHem', 0.45]] as [string, number][]) {
    weigh(part(n), 'pelvis', n === 'coatHem' ? ['legR_u', 'legL_u', 'skirtB'] : ['legR_u', 'legL_u'], (x, y, z) => {
      const r = sm((2.0 - y) / len) * 0.85, back = Math.max(0, -z / (Math.hypot(x, z) || 1)) * sm((1.95 - y) / 0.3) * 0.5;
      return n === 'coatHem' ? [r * sm(x / 0.1), r * sm(-x / 0.1), back] : [r * sm(x / 0.1), r * sm(-x / 0.1)];
    });
  }
  // the top of each leg follows the pelvis
  for (const n of ['leg', 'trousers']) weigh(part(n), 'legR_u', ['pelvis'], (_x, y) => [sm((y - 1.7) / 0.28)]);
  // shoulders: the shoulder cap of the arm and the sleeve follows the torso by half, the shoulder of the chest and the jacket follows the arm by half, so they meet
  for (const n of ['arm', 'sleeve']) weigh(part(n), 'armR_u', ['spine'], (_x, y) => [0.5 * sm((y - 2.75) / 0.25)]);
  for (const n of ['chest', 'jacket']) weigh(part(n), 'spine', ['armR_u', 'armL_u'], (x, y) => { const s = sm((y - 2.7) / 0.2) * 0.5; return [s * sm((x - 0.28) / 0.12), s * sm((-x - 0.28) / 0.12)]; });

  // waist: the abdomen and the jacket follow the pelvis near their bottom, the pelvis, the trousers' top and the waist band follow the spine near their top; the two weights
  // at any height add up to one, so both sides of the seam move the same
  const fWaist = (y: number): number => sm((2.4 - y) / 0.4);
  for (const n of ['abdomen', 'jacket']) weigh(part(n), 'spine', ['pelvis'], (_x, y) => [fWaist(y)]);
  for (const n of ['pelvis', 'trousersTop', 'waistBand']) weigh(part(n), 'pelvis', ['spine'], (_x, y) => [1 - fWaist(y)]);
  // the apron: its upper part follows the pelvis like the jacket, its lower part follows the legs by side like the hem
  weigh(part('apron'), 'spine', ['legR_u', 'legL_u', 'pelvis'], (x, y) => { const r = sm((2.0 - y) / 0.5) * 0.85; return [r * sm(x / 0.1), r * sm(-x / 0.1), fWaist(y)]; });
  // neck: its base follows the torso, the collar and the top of the chest follow the head near the top
  const fNeck = (y: number): number => sm((3.2 - y) / 0.28);
  weigh(part('neck'), 'head', ['spine'], (_x, y) => [fNeck(y)]);
  for (const n of ['collar', 'chest']) weigh(part(n), 'spine', ['head'], (_x, y) => [1 - fNeck(y)]);

  // ---- a generated face (see face.ts): centred on the front of the head, varied by `seed`
  addFace(m, 'head', headSections.map((s) => ringPoints(s, 10)), { skin: C, brow: o.hair ?? 0x2c2118, seed: o.seed });
  return { name: 'lowpoly figure', joints: LEGIONARY_JOINTS, parts: m.parts };
}

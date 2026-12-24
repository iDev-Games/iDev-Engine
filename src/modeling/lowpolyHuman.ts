import { HUMAN_JOINTS } from './humanoid';
import { LowPoly, rounded } from './lowpoly';
import { wingsTexture } from './decals';
import type { JointDef, ModelDef } from './model';
import type { Section } from './lowpoly';
import type { Vec3 } from './model';

/**
 * The low-poly human: a stocky, faceted figure in the PS2 / "low poly character" style, built entirely from placed vertices (`LowPoly.loft`).
 * It uses the same joint NAMES as every other humanoid, so the shared animation clips drive it. The shoulders and hips are wider than the
 * realistic base skeleton because the body is bulkier; clips only rotate joints, so they still play.
 */
export const LOWPOLY_JOINTS: JointDef[] = HUMAN_JOINTS.map((j) => {
  if (j.name === 'armL_u') return { ...j, offset: [-0.46, 0.87, 0] as [number, number, number] };
  if (j.name === 'armR_u') return { ...j, offset: [0.46, 0.87, 0] as [number, number, number] };
  if (j.name === 'legL_u') return { ...j, offset: [-0.22, -0.1, 0] as [number, number, number] };
  if (j.name === 'legR_u') return { ...j, offset: [0.22, -0.1, 0] as [number, number, number] };
  return j;
});

/** The rest-pose world position of a joint of `joints` (pivots summed up the parents). */
function restOf(joints: JointDef[], name: string): Vec3 {
  let p: Vec3 = [0, 0, 0], cur: JointDef | undefined = joints.find((j) => j.name === name);
  while (cur) { p = [p[0] + cur.offset[0], p[1] + cur.offset[1], p[2] + cur.offset[2]]; cur = cur.parent ? joints.find((j) => j.name === cur!.parent) : undefined; }
  return p;
}
/** Cloth joints for the legionary, added after the 13 human ones (so the clips' joint indices stay): `capeU` high on the cape, `capeL` below it, `skirtF` / `skirtB` the front and back of the skirt. */
export const LEGIONARY_JOINTS: JointDef[] = (() => {
  const js = [...LOWPOLY_JOINTS];
  for (const [name, parent, at] of [['capeU', 'spine', [0, 3.0, -0.26]], ['capeL', 'capeU', [0, 2.1, -0.36]], ['skirtF', 'pelvis', [0, 2.12, 0.2]], ['skirtB', 'pelvis', [0, 2.12, -0.2]]] as [string, string, Vec3][]) {
    const pr = restOf(js, parent);
    js.push({ name, parent, offset: [at[0] - pr[0], at[1] - pr[1], at[2] - pr[2]] });
  }
  return js;
})();

export interface LowPolyHumanOptions { skin?: number; shorts?: number; boots?: number; band?: number }

/** The bare body shared by every low-poly human: torso, neck, head with a face, arms with fists, thighs, knees and calves (skin only). */
export function addBody(m: LowPoly, SKIN: number): void {
  const skin = { color: SKIN, rough: 0.75 };

  // ---- torso: hips, waist, ribs, chest (pecs pushed out at the two front points), shoulder line, traps
  const front = (a: number, b: number): number[] => [a, b, 1, 1, 1, 1, 1, 1, 1, 1, b, a];     // push the two front points (+-15 deg) and the next two (+-45 deg) of a 12-point ring
  m.loft('torso', 'spine', [
    { y: 1.9, w: 0.36, d: 0.215 },
    { y: 2.08, w: 0.335, d: 0.2, bump: front(1.03, 1) },
    { y: 2.25, w: 0.35, d: 0.21, bump: front(1.05, 1.02) },                       // abs
    { y: 2.42, w: 0.39, d: 0.225, bump: front(1.04, 1.02) },
    { y: 2.58, w: 0.44, d: 0.255, bump: front(1.13, 1.07) },                      // lower pecs
    { y: 2.76, w: 0.485, d: 0.265, bump: front(1.1, 1.05) },                      // upper pecs
    { y: 2.92, w: 0.5, d: 0.24 }, { y: 3.0, w: 0.4, d: 0.21 }, { y: 3.06, w: 0.26, d: 0.17 }, { y: 3.12, w: 0.12, d: 0.1 },   // shoulder line sloping up into the neck (the last ring is buried in it)
  ], { ...skin, n: 12 });
  // ---- neck and head: a heavy neck, a jaw, cheeks, a brow ridge pushed out at the two front points, a skull; a nose wedge, eyes, mouth, ears
  const H = (s: Section): Section => ({ ...s, y: 3.5 + (s.y - 3.5) * 1.12 - 0.09, w: s.w * 1.15, d: (s.d ?? s.w) * 1.15, x: s.x === undefined ? undefined : s.x * 1.15, z: s.z === undefined ? undefined : s.z * 1.15 });   // scale the head up a little and sink it onto the neck
  m.loft('neck', 'head', [{ y: 2.98, w: 0.17, d: 0.15 }, { y: 3.1, w: 0.155, d: 0.14 }, { y: 3.22, w: 0.14, d: 0.13, z: 0.01 }], { ...skin, blend: [{ to: 'spine', rings: [1.2, 0] }] });
  const brow = [1.1, 1, 1, 1, 1, 1, 1, 1, 1, 1.1];
  m.loft('head', 'head', [
    { y: 3.27, w: 0.105, d: 0.11, z: 0.03 },
    { y: 3.32, w: 0.135, d: 0.15, z: 0.04 },
    { y: 3.41, w: 0.165, d: 0.172, z: 0.02 },
    { y: 3.51, w: 0.178, d: 0.192, z: 0.0, bump: brow },
    { y: 3.6, w: 0.166, d: 0.186, z: -0.005 },
    { y: 3.69, w: 0.12, d: 0.14, z: -0.01 },
    { y: 3.745, w: 0.05, d: 0.07, z: -0.01 },
  ].map(H), { ...skin, n: 10 });
  m.loft('nose', 'head', [{ y: 3.52, w: 0.03, d: 0.02, z: 0.2 }, { y: 3.46, w: 0.036, d: 0.04, z: 0.225 }, { y: 3.39, w: 0.052, d: 0.05, z: 0.22 }].map(H), { ...skin, n: 4 });
  m.loft('eyes', 'head', [{ y: 3.525, w: 0.032, d: 0.012, x: 0.075, z: 0.2 }, { y: 3.5, w: 0.032, d: 0.012, x: 0.075, z: 0.2 }].map(H), { color: 0x2a1a14, n: 4, mirrorTo: 'head', rough: 0.5 });
  m.loft('mouth', 'head', [{ y: 3.355, w: 0.06, d: 0.012, z: 0.188 }, { y: 3.34, w: 0.06, d: 0.012, z: 0.188 }].map(H), { color: 0x8a4a38, n: 4 });
  m.loft('ear', 'head', [{ y: 3.52, w: 0.016, d: 0.03, x: 0.2 }, { y: 3.4, w: 0.016, d: 0.034, x: 0.2 }].map(H), { ...skin, n: 4, mirrorTo: 'head' });

  // ---- arms (right, mirrored): deltoid, biceps, forearm, wristband, fist
  m.loft('upperArm', 'armR_u', [
    { y: 3.075, w: 0.07, d: 0.09, x: 0.46 }, { y: 3.03, w: 0.13, d: 0.15, x: 0.49 }, { y: 2.93, w: 0.175, d: 0.175, x: 0.53 }, { y: 2.62, w: 0.15, d: 0.155, x: 0.53 }, { y: 2.38, w: 0.118, d: 0.123, x: 0.525 }, { y: 2.2, w: 0.108, d: 0.113, x: 0.52 },
  ], { ...skin, n: 10, mirrorTo: 'armL_u', blend: [{ to: 'armR_l', mirrorTo: 'armL_l', rings: [3, 5] }] });
  m.loft('foreArm', 'armR_l', [
    { y: 2.33, w: 0.1, d: 0.105, x: 0.52 }, { y: 2.2, w: 0.122, d: 0.128, x: 0.535 }, { y: 2.08, w: 0.125, d: 0.13, x: 0.55 }, { y: 1.92, w: 0.092, d: 0.1, x: 0.572 }, { y: 1.77, w: 0.072, d: 0.085, x: 0.592 },
  ], { ...skin, mirrorTo: 'armL_l', blend: [{ to: 'armR_u', mirrorTo: 'armL_u', rings: [2, 0] }] });
  m.loft('fist', 'armR_l', [
    { y: 1.84, w: 0.058, d: 0.064, x: 0.586 }, { y: 1.72, w: 0.088, d: 0.068, x: 0.598, z: 0.01 }, { y: 1.62, w: 0.09, d: 0.064, x: 0.602, z: 0.02 }, { y: 1.52, w: 0.066, d: 0.05, x: 0.604, z: 0.025 },
  ], { ...skin, n: 4, mirrorTo: 'armL_l' });

  // ---- legs: thigh, knee, calf (back bump), and the shorts over the top
  m.loft('thigh', 'legR_u', [
    { y: 1.86, w: 0.16, d: 0.19, x: 0.215 }, { y: 1.72, w: 0.205, d: 0.22, x: 0.232 }, { y: 1.6, w: 0.225, d: 0.24, x: 0.24 }, { y: 1.34, w: 0.195, d: 0.215, x: 0.235 }, { y: 1.1, w: 0.16, d: 0.18, x: 0.228 },
  ], { ...skin, mirrorTo: 'legL_u', blend: [{ to: 'legR_l', mirrorTo: 'legL_l', rings: [3, 5] }] });
  m.loft('knee', 'legR_l', [{ y: 1.13, w: 0.15, d: 0.17, x: 0.225 }, { y: 1.04, w: 0.17, d: 0.2, x: 0.225, z: 0.02, bump: [1.12, 1, 1, 1, 1, 1, 1, 1.12] }, { y: 0.95, w: 0.15, d: 0.16, x: 0.222 }], { ...skin, mirrorTo: 'legL_l', blend: [{ to: 'legR_u', mirrorTo: 'legL_u', rings: [2.5, -0.5] }] });
  m.loft('calf', 'legR_l', [
    { y: 0.99, w: 0.14, d: 0.145, x: 0.222 }, { y: 0.84, w: 0.165, d: 0.18, x: 0.222, z: -0.025, bump: [1, 1, 1.12, 1.12, 1.12, 1.12, 1, 1] }, { y: 0.6, w: 0.13, d: 0.14, x: 0.222 }, { y: 0.4, w: 0.1, d: 0.11, x: 0.222 },
  ], { ...skin, mirrorTo: 'legL_l', blend: [{ to: 'legR_u', mirrorTo: 'legL_u', rings: [1, -1.5] }] });
}

/** A bare-chested bruiser in shorts and boots: the style reference for the low-poly human. */
export function lowPolyBrawler(o: LowPolyHumanOptions = {}): ModelDef {
  const SKIN = o.skin ?? 0xd98e5a, SHORTS = o.shorts ?? 0x1d1d20, BOOTS = o.boots ?? 0x17171a, BAND = o.band ?? 0xeeeeee;
  const m = new LowPoly(LOWPOLY_JOINTS);
  addBody(m, SKIN);
  m.loft('wristband', 'armR_l', [{ y: 1.86, w: 0.088, d: 0.1, x: 0.585 }, { y: 1.76, w: 0.083, d: 0.095, x: 0.593 }], { color: BAND, rough: 0.7, mirrorTo: 'armL_l' });
  m.loft('waist', 'pelvis', [{ y: 2.13, w: 0.345, d: 0.205 }, { y: 1.96, w: 0.375, d: 0.225 }, { y: 1.76, w: 0.435, d: 0.245 }], { color: SHORTS, rough: 0.9 });
  m.loft('shortsLeg', 'legR_u', [{ y: 1.92, w: 0.19, d: 0.22, x: 0.22 }, { y: 1.74, w: 0.245, d: 0.255, x: 0.235 }, { y: 1.55, w: 0.252, d: 0.262, x: 0.238 }, { y: 1.28, w: 0.23, d: 0.245, x: 0.233 }], { color: SHORTS, rough: 0.9, mirrorTo: 'legL_u' });
  m.loft('waistband', 'pelvis', [{ y: 2.15, w: 0.352, d: 0.212 }, { y: 2.07, w: 0.352, d: 0.212 }], { color: 0x0e0e10, rough: 0.9 });

  // ---- boots: a shaft, a heel, a toe that runs forward, a thick sole
  m.loft('boot', 'legR_l', [
    { y: 0.74, w: 0.138, d: 0.14, x: 0.222 }, { y: 0.46, w: 0.142, d: 0.145, x: 0.222 }, { y: 0.26, w: 0.15, d: 0.165, x: 0.222, z: 0.02 }, { y: 0.14, w: 0.152, d: 0.2, x: 0.222, z: 0.06 }, { y: 0.07, w: 0.158, d: 0.225, x: 0.222, z: 0.075 },
  ], { color: BOOTS, rough: 0.6, mirrorTo: 'legL_l' });
  m.loft('sole', 'legR_l', [{ y: 0.075, w: 0.16, d: 0.23, x: 0.222, z: 0.075 }, { y: 0.0, w: 0.163, d: 0.235, x: 0.222, z: 0.075 }], { color: 0x0a0a0c, rough: 0.9, n: 4, mirrorTo: 'legL_l' });

  return { name: 'lowpoly brawler', joints: LOWPOLY_JOINTS, parts: m.parts };
}

// ======================================================================================================
//  The legionary in the same style
// ======================================================================================================
const lerp = (xs: number[], ys: number[], v: number): number => {      // piecewise-linear lookup (xs descending)
  if (v >= xs[0]) return ys[0];
  for (let i = 0; i + 1 < xs.length; i++) if (v >= xs[i + 1]) return ys[i] + ((ys[i + 1] - ys[i]) * (xs[i] - v)) / (xs[i] - xs[i + 1]);
  return ys[ys.length - 1];
};
// half width and depth of the bare torso by height (mirrors the torso sections above), used to wrap plates around it
const TY = [3.04, 2.92, 2.76, 2.58, 2.42, 2.25, 2.08, 1.9], TW = [0.34, 0.5, 0.485, 0.44, 0.39, 0.35, 0.335, 0.36], TD = [0.185, 0.24, 0.265, 0.255, 0.225, 0.21, 0.2, 0.215];

/**
 * A Roman legionary: segmented plate armour (overlapping bands), tiered shoulder guards, a tunic with sleeves and a knee-length skirt, a cape,
 * a helmet with cheek and neck guards, a curved shield with a boss, a gladius, socks and sandals. Tunic, sleeves, cape and shield take the
 * team colour.
 */
export function lowPolyLegionary(): ModelDef {
  const SKIN = 0xd2a07e, STEEL = 0xaab1b9, STEEL2 = 0x9aa1aa, LEATHER = 0x5b3a22, BRASS = 0xc9a24a, SOCK = 0xcdbf9f, SANDAL = 0x6a4528, RED = 0xb3282a;
  const m = new LowPoly(LEGIONARY_JOINTS);
  addBody(m, SKIN);
  const H = (s: Section): Section => ({ ...s, y: 3.5 + (s.y - 3.5) * 1.12 - 0.09, w: s.w * 1.15, d: (s.d ?? s.w) * 1.15, x: s.x === undefined ? undefined : s.x * 1.15, z: s.z === undefined ? undefined : s.z * 1.15 });

  // ---- tunic: a skirt to the knee, short sleeves, a waist section between the plates and the belt
  m.loft('skirt', 'pelvis', [{ y: 2.12, w: 0.36, d: 0.22 }, { y: 1.95, w: 0.41, d: 0.25 }, { y: 1.7, w: 0.5, d: 0.33 }, { y: 1.45, w: 0.5, d: 0.33 }, { y: 1.2, w: 0.5, d: 0.33 }].map((s) => ({ ...s, bump: rounded(16, 3.2) })), { color: RED, team: true, rough: 0.92, pattern: 'cloth', n: 16 });
  // the skirt hem swings with the legs: front points follow skirtF, back points skirtB (weights per ring point, growing from the waist to the hem)
  {
    const sk = m.parts.find((p) => p.name === 'skirt')!, wf: number[] = [], wb: number[] = [];
    sk.rings!.forEach((ring, k) => { const t = Math.min(1, Math.max(0, (k - 0.6) / 3)), ramp = t * t * (3 - 2 * t); ring.forEach((p) => { const c = p[2] / (Math.hypot(p[0], p[2]) || 1); wf.push(ramp * Math.max(0, c)); wb.push(ramp * Math.max(0, -c)); }); });
    sk.blend = [{ to: 'skirtF', weights: wf }, { to: 'skirtB', weights: wb }];
  }
  m.loft('sleeve', 'armR_u', [{ y: 3.05, w: 0.15, d: 0.17, x: 0.51 }, { y: 2.9, w: 0.195, d: 0.2, x: 0.535 }, { y: 2.66, w: 0.175, d: 0.18, x: 0.525 }, { y: 2.52, w: 0.16, d: 0.165, x: 0.515 }], { color: RED, team: true, rough: 0.92, pattern: 'cloth', mirrorTo: 'armL_u', n: 8 });
  m.loft('tunicWaist', 'spine', [{ y: 2.3, w: 0.375, d: 0.235 }, { y: 2.15, w: 0.36, d: 0.225 }, { y: 2.0, w: 0.365, d: 0.23 }], { color: RED, team: true, rough: 0.92, pattern: 'cloth', n: 12 });

  // ---- lorica segmentata: six overlapping plate bands, each with a lip, wrapped around the torso
  for (let i = 0; i < 7; i++) {
    const top = 2.98 - i * 0.095, w = (y: number) => lerp(TY, TW, y), d = (y: number) => lerp(TY, TD, y);
    m.loft('plate' + i, 'spine', [
      { y: top, w: w(top) + 0.035, d: d(top) + 0.03 },
      { y: top - 0.035, w: w(top - 0.035) + 0.065, d: d(top - 0.035) + 0.055 },
      { y: top - 0.125, w: w(top - 0.125) + 0.045, d: d(top - 0.125) + 0.04 },
    ], { color: i % 2 ? STEEL2 : STEEL, metal: 0.6, rough: 0.5, n: 12 });
  }
  m.loft('collarPlate', 'spine', [{ y: 3.14, w: 0.24, d: 0.19 }, { y: 3.06, w: 0.36, d: 0.25 }, { y: 2.96, w: 0.5, d: 0.3 }], { color: STEEL, metal: 0.6, rough: 0.5, n: 12 });
  // ---- shoulder guards: three tiers that step down over the arm
  for (let i = 0; i < 3; i++) m.loft('guard' + i, 'armR_u', [{ y: 3.12 - i * 0.079, w: 0.2 - i * 0.02, d: 0.22 - i * 0.02, x: 0.54 }, { y: 3.06 - i * 0.079, w: 0.235 - i * 0.02, d: 0.25 - i * 0.02, x: 0.55 }, { y: 2.98 - i * 0.081, w: 0.225 - i * 0.02, d: 0.24 - i * 0.02, x: 0.55 }], { color: i % 2 ? STEEL2 : STEEL, metal: 0.6, rough: 0.5, mirrorTo: 'armL_u', n: 8 });
  // ---- belt, buckle and the hanging apron of studded straps
  m.loft('belt', 'pelvis', [{ y: 2.17, w: 0.37, d: 0.235 }, { y: 2.04, w: 0.375, d: 0.24 }], { color: LEATHER, rough: 0.7, n: 12 });
  m.box('buckle', 'pelvis', [0, 2.1, 0.245], [0.06, 0.055, 0.02], { color: BRASS, metal: 0.8, rough: 0.35 });
  for (let k = 0; k < 4; k++) {
    const sx = 0.035 + k * 0.058;
    m.box('strap' + k, 'skirtF', [sx, 1.83, 0.275], [0.022, 0.2, 0.012], { color: LEATHER, rough: 0.7, mirrorTo: 'skirtF' });
    for (let s = 0; s < 3; s++) m.box('stud' + k + s, 'skirtF', [sx, 1.98 - s * 0.1, 0.289], [0.012, 0.012, 0.008], { color: BRASS, metal: 0.8, rough: 0.35, mirrorTo: 'skirtF' });
    m.box('tip' + k, 'skirtF', [sx, 1.64, 0.285], [0.018, 0.03, 0.01], { color: BRASS, metal: 0.8, rough: 0.35, mirrorTo: 'skirtF' });
  }
  // ---- cape: a collar of cloth round the neck and a sheet down the back
  // the focale (a scarf round the neck, bunched at the front) and the cape: a sheet that curves round the back from the shoulders, widening and folding as it falls;
  // each cross section is an outer arc and a thinner inner arc (a closed thin shell), the folds are a sine on the radius
  m.loft('cowl', 'spine', [{ y: 3.24, w: 0.2, d: 0.18 }, { y: 3.12, w: 0.28, d: 0.23, bump: rounded(10, 3) }, { y: 3.0, w: 0.36, d: 0.27 }, { y: 2.92, w: 0.4, d: 0.28 }], { color: 0x9b2a26, team: true, rough: 0.95, pattern: 'cloth', n: 10 });
  const capeRing = (y: number, rx: number, rz: number, fold: number): Vec3[] => {
    const out: Vec3[] = [], inn: Vec3[] = [], N = 9, span = (82 * Math.PI) / 180;
    for (let q = 0; q < N; q++) {
      const th = -span + (2 * span * q) / (N - 1), f = 1 + fold * Math.sin(3.2 * th + y * 3.1);
      out.push([rx * f * Math.sin(th), y, -rz * f * Math.cos(th)]);
      inn.push([(rx - 0.035) * f * Math.sin(th), y, -(rz - 0.035) * f * Math.cos(th)]);
    }
    return [...out, ...inn.reverse()];
  };
  m.rings('cape', 'spine', [capeRing(3.0, 0.5, 0.3, 0.0), capeRing(2.7, 0.6, 0.33, 0.025), capeRing(2.2, 0.68, 0.38, 0.05), capeRing(1.6, 0.76, 0.45, 0.06), capeRing(1.0, 0.84, 0.52, 0.07), capeRing(0.55, 0.9, 0.57, 0.06)], { color: 0x8a1f1c, team: true, rough: 0.95, pattern: 'cloth', smooth: true, creaseAngle: 60,
    blend: [{ to: 'capeU', rings: [0, 2, 3, 5] }, { to: 'capeL', rings: [3, 5] }] });

  // ---- helmet: dome, brow band, cheek guards, a neck guard that flares to the back
  m.loft('helmet', 'head', [{ y: 3.43, w: 0.2, d: 0.215 }, { y: 3.55, w: 0.205, d: 0.22 }, { y: 3.67, w: 0.175, d: 0.19 }, { y: 3.76, w: 0.11, d: 0.125 }, { y: 3.81, w: 0.04, d: 0.05 }].map(H), { color: STEEL, metal: 0.65, rough: 0.4, n: 10 });
  m.loft('browBand', 'head', [{ y: 3.5, w: 0.21, d: 0.225 }, { y: 3.44, w: 0.205, d: 0.22 }].map(H), { color: BRASS, metal: 0.8, rough: 0.35, n: 10 });
  m.loft('cheekGuard', 'head', [{ y: 3.46, w: 0.022, d: 0.1, x: 0.205, z: 0.02 }, { y: 3.28, w: 0.022, d: 0.075, x: 0.2, z: 0.05 }].map(H), { color: STEEL, metal: 0.65, rough: 0.4, n: 4, mirrorTo: 'head' });
  m.loft('neckGuard', 'head', [{ y: 3.485, w: 0.2, d: 0.07, z: -0.17 }, { y: 3.3, w: 0.235, d: 0.085, z: -0.25 }].map(H), { color: STEEL, metal: 0.65, rough: 0.4, n: 4 });

  // ---- scutum: a curved plate (a cross section that is an arc), a boss and gold bands; held on the left forearm
  // The idle clip bends the left forearm ~86 degrees forward, so in the hand frame +Z is up and -Y is forward. The shield is authored upright and facing forward (like the rest pose)
  // and rotated +90 degrees about X into that frame, so it stands in front of the body while the clips play (it lies flat in the static rest pose).
  const HELD_SHIELD = { anchor: [-0.6, 1.85, 0.3] as Vec3, at: [-0.09, -0.08, 0.0] as Vec3, rot: [Math.PI / 2, 0, 0] as Vec3 };
  const shieldRing = (y: number, hw: number, bulge: number, t: number): Vec3[] => {
    const pts: Vec3[] = [], cx = -0.6, cz = 0.27;
    for (let k = 0; k <= 4; k++) { const u = -1 + k / 2; pts.push([cx + u * hw, y, cz + bulge * (1 - u * u)]); }
    for (let k = 4; k >= 0; k--) { const u = -1 + k / 2; pts.push([cx + u * hw, y, cz + bulge * (1 - u * u) - t]); }
    return pts;
  };
  const shieldRings = [shieldRing(2.72, 0.2, 0.06, 0.04), shieldRing(2.6, 0.3, 0.09, 0.04), shieldRing(1.85, 0.32, 0.1, 0.04), shieldRing(1.1, 0.3, 0.09, 0.04), shieldRing(0.98, 0.2, 0.06, 0.04)];
  m.rings('shield', 'offhand', shieldRings, { color: RED, team: true, rough: 0.6, pattern: 'leather', held: HELD_SHIELD });
  m.rings('shieldTop', 'offhand', [shieldRing(2.74, 0.205, 0.065, 0.06), shieldRing(2.66, 0.27, 0.085, 0.06)], { color: BRASS, metal: 0.7, rough: 0.4, held: HELD_SHIELD });
  m.rings('shieldBottom', 'offhand', [shieldRing(1.04, 0.275, 0.085, 0.06), shieldRing(0.96, 0.205, 0.065, 0.06)], { color: BRASS, metal: 0.7, rough: 0.4, held: HELD_SHIELD });
  m.loft('boss', 'offhand', [{ y: 1.99, w: 0.05, d: 0.05, x: -0.6, z: 0.39 }, { y: 1.93, w: 0.105, d: 0.105, x: -0.6, z: 0.4 }, { y: 1.77, w: 0.105, d: 0.105, x: -0.6, z: 0.4 }, { y: 1.71, w: 0.05, d: 0.05, x: -0.6, z: 0.39 }], { color: BRASS, metal: 0.8, rough: 0.35, n: 8, held: HELD_SHIELD });
  m.box('shieldBar', 'offhand', [-0.6, 1.85, 0.395], [0.2, 0.018, 0.012], { color: BRASS, metal: 0.7, rough: 0.4, held: HELD_SHIELD });
  // the crest is a decal on the shield's face: front arc points 0..4 run across, rings 1..3 run from the top band down to the lower band
  m.decal('decal.shieldCrest', 'offhand', { rings: shieldRings, k: [3, 1], i: [0.45, 3.55] }, wingsTexture(0.31, BRASS), { color: BRASS, metal: 0.7, rough: 0.4, res: [18, 52], lift: 0.012, maxRun: 2, held: HELD_SHIELD });

  // ---- gladius on the right hip, socks and sandals
  m.loft('scabbard', 'pelvis', [{ y: 2.07, w: 0.04, d: 0.022, x: 0.37, z: -0.16 }, { y: 1.5, w: 0.036, d: 0.02, x: 0.4, z: -0.18 }, { y: 1.25, w: 0.016, d: 0.014, x: 0.41, z: -0.185 }], { color: LEATHER, rough: 0.7, n: 4 });
  m.loft('pugio', 'pelvis', [{ y: 2.06, w: 0.03, d: 0.018, x: -0.36, z: 0.12 }, { y: 1.78, w: 0.026, d: 0.016, x: -0.375, z: 0.13 }, { y: 1.64, w: 0.012, d: 0.012, x: -0.38, z: 0.13 }], { color: LEATHER, rough: 0.7, n: 4 });
  m.loft('pugioHilt', 'pelvis', [{ y: 2.14, w: 0.02, d: 0.02, x: -0.36, z: 0.12 }, { y: 2.05, w: 0.026, d: 0.022, x: -0.36, z: 0.12 }], { color: BRASS, metal: 0.8, rough: 0.35, n: 4 });
  m.loft('hilt', 'pelvis', [{ y: 2.14, w: 0.026, d: 0.026, x: 0.37, z: -0.16 }, { y: 2.0, w: 0.03, d: 0.028, x: 0.37, z: -0.16 }], { color: BRASS, metal: 0.8, rough: 0.35, n: 4 });
  m.loft('sock', 'legR_l', [{ y: 0.56, w: 0.118, d: 0.124, x: 0.222 }, { y: 0.3, w: 0.114, d: 0.122, x: 0.222 }], { color: SOCK, rough: 0.95, pattern: 'cloth', mirrorTo: 'legL_l' });
  m.loft('foot', 'legR_l', [{ y: 0.42, w: 0.1, d: 0.105, x: 0.222 }, { y: 0.26, w: 0.108, d: 0.125, x: 0.222, z: 0.01 }, { y: 0.14, w: 0.116, d: 0.17, x: 0.222, z: 0.05 }, { y: 0.06, w: 0.12, d: 0.215, x: 0.222, z: 0.075 }], { color: SKIN, rough: 0.75, mirrorTo: 'legL_l' });
  m.loft('sole', 'legR_l', [{ y: 0.07, w: 0.134, d: 0.23, x: 0.222, z: 0.075 }, { y: 0.0, w: 0.136, d: 0.235, x: 0.222, z: 0.075 }], { color: SANDAL, rough: 0.85, n: 4, mirrorTo: 'legL_l' });
  m.loft('ankleStrap', 'legR_l', [{ y: 0.34, w: 0.122, d: 0.128, x: 0.222 }, { y: 0.27, w: 0.122, d: 0.134, x: 0.222, z: 0.005 }], { color: SANDAL, rough: 0.85, n: 8, mirrorTo: 'legL_l' });
  m.loft('footStrap', 'legR_l', [{ y: 0.17, w: 0.13, d: 0.18, x: 0.222, z: 0.05 }, { y: 0.1, w: 0.132, d: 0.2, x: 0.222, z: 0.06 }], { color: SANDAL, rough: 0.85, n: 8, mirrorTo: 'legL_l' });

  return { name: 'lowpoly legionary', joints: LEGIONARY_JOINTS, parts: m.parts };
}

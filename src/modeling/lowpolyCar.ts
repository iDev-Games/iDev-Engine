import { LowPoly, kOf, ringX, ringZ, sharpIndices, subdivideRings, type PartOptions } from './lowpoly';
import type { JointDef, ModelDef, Vec3 } from './model';
import type { FitParam } from './fit';
import { PixelCanvas, meshTexture, plateRes, plateTexture, roundelTexture, slatTexture } from './decals';

/**
 * A five-door hatchback (a 2010 Golf: 4.2 m long, 1.78 m wide, 1.48 m tall; 1 unit = 0.5 m) rebuilt from a measured reference sheet. The whole body is ONE loft whose rings
 * run along the length of the car (`ringZ`) and whose cross section includes the greenhouse (13 points a side: underside, wheel arch, rocker, door side, shoulder crease,
 * belt line, glass, roof rail, roof). Because it is one surface, everything that is a part of the body is a block of its cells: the windscreen is an OPENING, the four doors,
 * the bonnet and the tailgate are HINGED PANELS (`LowPoly.detach`, each on its own joint, windows and handles painted as cells of the panel), the tail lamps are openings.
 * Wheel arches are cut into the profile; lamps, grille, plate and badge are decals on the flat front face. +Z is forward, +Y up. Part names start with the material they
 * want: glass, tyre, rim, chrome, dark, light, decal (anything else is paint).
 */
export const CAR_JOINTS: JointDef[] = [
  { name: 'root', offset: [0, 0, 0] },
  { name: 'wheelFR', parent: 'root', offset: [1.58, 0.66, 2.56] },
  { name: 'wheelFL', parent: 'root', offset: [-1.58, 0.66, 2.56] },
  { name: 'wheelRR', parent: 'root', offset: [1.58, 0.66, -2.78] },
  { name: 'wheelRL', parent: 'root', offset: [-1.58, 0.66, -2.78] },
];

const WHEEL_R = 0.66, AXLES = [2.56, -2.78], ARCH_R = 0.82, TRACK = 1.58;
/**
 * What a \`Vehicle\` needs to drive this model: the chassis centre in model coordinates (\`origin\`: halfway between the axles, 0.25 above the wheel centres), the box the
 * physics uses for the body, the wheel radius, \`track\` and \`axleZ\`. Spread it into \`new Vehicle(physics, scene, { ...CAR_VEHICLE, visual })\`.
 */
export const CAR_VEHICLE = { origin: [0, WHEEL_R + 0.25, (AXLES[0] + AXLES[1]) / 2] as Vec3, chassisHalf: [1.8, 0.55, 4.0] as Vec3, wheelRadius: WHEEL_R, track: TRACK, axleZ: (AXLES[0] - AXLES[1]) / 2, mass: 40 };

/**
 * The numbers that decide the car's proportions; everything else follows from them and \`fitModel\` can tune them against reference silhouettes (\`CAR_PARAMS\`).
 * Lengths are in cells (0.5 m); z runs front (+) to back (-).
 */
export interface CarParams {
  /** Half width of the body at the doors. */
  width: number;
  /** Height of the roof above the ground. */
  roofY: number;
  /** z of the foot of the windscreen, of the front and the rear edge of the roof, and of the foot of the rear window. */
  windscreenZ: number; roofFrontZ: number; roofRearZ: number; rearGlassZ: number;
  /** Offsets of the body top line: along the doors (belt), on the bonnet, at the nose, at the tail. */
  beltY: number; hoodY: number; noseY: number; tailY: number;
  /** Height of the underside of the bumpers at the very front and rear. */
  bumperFront: number; bumperRear: number;
}
export const CAR_DEFAULTS: CarParams = { width: 1.885, roofY: 3.075, windscreenZ: 2.07, roofFrontZ: -0.51, roofRearZ: -2.49, rearGlassZ: -3.86, beltY: 0, hoodY: -0.0625, noseY: 0.155, tailY: 0.025, bumperFront: 0.475, bumperRear: 0.68 };
/** The parameters as \`fitModel\` wants them (starting value, range, first step). */
export const CAR_PARAMS: FitParam[] = [
  { name: 'width', value: CAR_DEFAULTS.width, min: 1.65, max: 1.98, step: 0.03 },
  { name: 'roofY', value: CAR_DEFAULTS.roofY, min: 2.85, max: 3.4, step: 0.06 },
  { name: 'windscreenZ', value: CAR_DEFAULTS.windscreenZ, min: 1.7, max: 2.5, step: 0.1 },
  { name: 'roofFrontZ', value: CAR_DEFAULTS.roofFrontZ, min: -1.0, max: 0.6, step: 0.12 },
  { name: 'roofRearZ', value: CAR_DEFAULTS.roofRearZ, min: -3.1, max: -1.9, step: 0.12 },
  { name: 'rearGlassZ', value: CAR_DEFAULTS.rearGlassZ, min: -4.05, max: -3.5, step: 0.08 },
  { name: 'beltY', value: 0, min: -0.2, max: 0.2, step: 0.04 },
  { name: 'hoodY', value: 0, min: -0.25, max: 0.25, step: 0.05 },
  { name: 'noseY', value: CAR_DEFAULTS.noseY, min: -0.3, max: 0.45, step: 0.05 },
  { name: 'tailY', value: 0, min: -0.3, max: 0.3, step: 0.05 },
  { name: 'bumperFront', value: CAR_DEFAULTS.bumperFront, min: 0.35, max: 0.8, step: 0.05 },
  { name: 'bumperRear', value: CAR_DEFAULTS.bumperRear, min: 0.35, max: 0.8, step: 0.05 },
];

/** Linear interpolation in a list of [position, value] pairs sorted from large position to small. */
function lerpTable(pts: [number, number][], z: number): number {
  if (z >= pts[0][0]) return pts[0][1];
  for (let i = 0; i + 1 < pts.length; i++) if (z >= pts[i + 1][0]) { const u = (pts[i][0] - z) / (pts[i][0] - pts[i + 1][0]); return pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u; }
  return pts[pts.length - 1][1];
}
/** The same for a curve given as [t, value] with t rising 0 to 1. */
function curve(pts: [number, number][], t: number): number {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 0; i + 1 < pts.length; i++) if (t <= pts[i + 1][0]) { const u = (t - pts[i][0]) / (pts[i + 1][0] - pts[i][0]); return pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u; }
  return pts[pts.length - 1][1];
}

/** Height of the wheel arch at z (0 where there is none): a circle round each axle. */
function archY(z: number): number {
  let a = 0;
  for (const cz of AXLES) { const d = Math.abs(z - cz); if (d < ARCH_R) a = Math.max(a, WHEEL_R + Math.sqrt(ARCH_R * ARCH_R - d * d)); }
  return a;
}

const WS_CURVE: [number, number][] = [[0, 0], [0.15, 0.2], [0.35, 0.47], [0.55, 0.7], [0.75, 0.87], [0.9, 0.96], [1, 1]];     // the windscreen: fraction of the roof height along its length
const RG_CURVE: [number, number][] = [[0, 1], [0.3, 0.92], [0.62, 0.65], [0.95, 0.2], [1, 0.16]];                                // the rear window

/** Everything the cross section needs at one z. */
function station(z: number, p: CarParams) {
  const k = p.width / 1.8, doorBelt = 2.2 + p.beltY;
  const yb = lerpTable([[4.2, p.bumperFront], [4.16, p.bumperFront - 0.11], [4.1, p.bumperFront - 0.19], [4.0, 0.35], [3.88, 0.32], [3.7, 0.3], [-3.95, 0.32], [-4.06, 0.38], [-4.14, p.bumperRear - 0.12], [-4.2, p.bumperRear]], z);
  const w = k * lerpTable([[4.2, 1.4], [4.16, 1.53], [4.1, 1.63], [4.0, 1.71], [3.88, 1.77], [3.7, 1.8], [-3.95, 1.79], [-4.06, 1.72], [-4.14, 1.64], [-4.2, 1.5]], z);
  const belt = lerpTable([
    [4.2, 1.34], [4.16, 1.4], [4.1, 1.45], [4.0, 1.5], [3.88, 1.55], [3.7, 1.68],
    [3.45, 1.8 + p.hoodY], [2.9, 1.96 + p.hoodY], [2.5, 2.04 + p.hoodY], [2.12, 2.12 + p.hoodY], [1.8, doorBelt], [-3.7, doorBelt],
    [-3.85, doorBelt - 0.02 + p.tailY], [-3.95, 2.1 + p.tailY], [-4.06, 2.0 + p.tailY], [-4.14, 1.92 + p.tailY], [-4.2, 1.84 + p.tailY],
  ], z);
  const fade = Math.pow(Math.max(0, Math.min(1, (z - 3.0) / 1.2)), 1.5);
  const beltFaded = belt + p.noseY * fade;
  // the greenhouse height above the belt: nothing on the bonnet, the raked windscreen, the flat roof, the sloping rear window
  let f = 0;
  if (z <= p.windscreenZ && z >= p.roofFrontZ) f = curve(WS_CURVE, (p.windscreenZ - z) / (p.windscreenZ - p.roofFrontZ));
  else if (z < p.roofFrontZ && z >= p.roofRearZ) f = 1;
  else if (z < p.roofRearZ && z >= p.rearGlassZ) f = curve(RG_CURVE, (p.roofRearZ - z) / (p.roofRearZ - p.rearGlassZ));
  else if (z < p.rearGlassZ) f = 0.16 * Math.max(0, 1 - (p.rearGlassZ - z) / 0.1);
  return { yb, w, belt: beltFaded, h: f * Math.max(0, p.roofY - belt) };
}

/** The cross section at z: 13 points of the right half (bottom centre to top centre), mirrored to 24 by ringZ. */
function bodyRing(z: number, p: CarParams): Vec3[] {
  const { yb, w, belt, h } = station(z, p), A = archY(z);
  const cr = 0.05 * (1 - Math.min(1, h / 0.1));                       // the bonnet and the deck are slightly domed
  const xf = [0, 0.78, 0.79, 0.97, 1, 1, 0.99, 0.94, 0.89, 0.85, 0.76, 0.45, 0];
  const ys = [yb, yb, Math.max(yb + 0.02, A), Math.max(yb + 0.1, A), Math.max(0.62, A + 0.005), belt - 0.55, belt - 0.24, belt - 0.02,
    belt + 0.2 * h + 0.15 * cr, belt + 0.55 * h + 0.4 * cr, belt + 0.94 * h + 0.7 * cr, belt + 1.0 * h + 0.95 * cr, belt + 1.02 * h + cr];
  for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + 0.004);       // keep it climbing
  return ringZ(z, xf.map((f, i) => [f * w, ys[i]] as [number, number]));
}

/** The stations of the body: every edge of every panel needs a ring exactly there, plus a ring every 30 degrees round each wheel arch. */
const STATIONS = [4.2, 4.16, 4.1, 4.0, 3.88, 3.7, 3.45, 2.9, 2.5, 2.12, 1.62, 1.3, 0.6, 0.0, -0.4, -0.55, -0.62, -0.85, -1.6, -2.3, -2.62, -2.95, -3.3, -3.65, -3.85, -3.95, -4.06, -4.14, -4.2];
function stationList(): number[] {
  const zs = [...STATIONS];
  for (const cz of AXLES) for (let a = 0; a <= 180; a += 30) { const z = cz + ARCH_R * Math.cos((a * Math.PI) / 180); if (!STATIONS.some((s) => Math.abs(s - z) < 0.06)) zs.push(z); }
  return zs.sort((x, y) => y - x);
}

/** The coarse cage of the body (rings front to back, 24 points each) and which point columns / rings are creases: what `lowPolyHatchback` smooths, for building the same body with other tools (`PolyMesh`). */
export function hatchbackCage(o: Partial<CarParams> = {}): { rings: Vec3[][]; sharpAcross: number[]; sharpAlong: number[] } {
  const p: CarParams = { ...CAR_DEFAULTS, ...o }, zs = stationList();
  const nearest = (z: number) => zs.reduce((b, v, i) => (Math.abs(v - z) < Math.abs(zs[b] - z) ? i : b), 0);
  const sharpAlong = [0, zs.length - 1];
  for (const cz of AXLES) for (const edge of [cz + ARCH_R, cz - ARCH_R]) { const i = nearest(edge); sharpAlong.push(i, i + (edge > cz ? 1 : -1)); }
  return { rings: zs.map((z) => bodyRing(z, p)), sharpAcross: [1, 2, 3, 5, 6, 7, 23, 22, 21, 19, 18, 17], sharpAlong };
}

export function lowPolyHatchback(o: { paint?: number } & Partial<CarParams> = {}): ModelDef {
  const PAINT = o.paint ?? 0x6f757b;
  const p: CarParams = { ...CAR_DEFAULTS, ...o };
  const m = new LowPoly(CAR_JOINTS.map((j) => ({ ...j, offset: [...j.offset] as Vec3 })));      // a copy: hinged parts add joints
  const paint = { color: PAINT, metal: 0.55, rough: 0.28, smooth: true, creaseAngle: 38 };
  const GLASS = 0x151b21, CHROME = 0xc4c9ce;

  // ---- THE body: one loft. Smoothed once round and once along; creases keep the underside, the arch lips, the shoulder and the belt edge sharp
  const zs = stationList();
  const nearest = (z: number) => zs.reduce((b, v, i) => (Math.abs(v - z) < Math.abs(zs[b] - z) ? i : b), 0);
  const sharpAlong = [0, zs.length - 1];
  for (const cz of AXLES) for (const edge of [cz + ARCH_R, cz - ARCH_R]) { const i = nearest(edge); sharpAlong.push(i, i + (edge > cz ? 1 : -1)); }
  const lower = subdivideRings(zs.map((z) => bodyRing(z, p)), { across: 1, along: 1, sharpAcross: [1, 2, 3, 5, 6, 7, 23, 22, 21, 19, 18, 17], sharpAlong });
  const sub = { across: 1, along: 1, sharpAcross: [1, 2, 3, 5, 6, 7, 23, 22, 21, 19, 18, 17], sharpAlong };
  const body = m.rings('body', 'root', lower, { ...paint, creases: sharpIndices(sub) });
  const LZ = lower.map((r) => r[0][2]), N = lower[0].length;       // N = 48: right point q is at i = 2q, left at N - 2q, the roof centre at 24
  const kl = (z: number) => Math.round(kOf(LZ, z));
  const centreY = (k: number) => lower[k][24][1];

  // ---- the windscreen: a recessed opening in the roof cells, a thin pillar either side
  // glass is a PATCH (free corners on the surface, no stepped cuts): the windscreen is wider at the foot than at the roof, over a dark frame patch
  const wsK0 = kl(p.windscreenZ), wsK1 = kl(0.0);
  const glass = (name: string, joint: string, map: (u: number, v: number) => [number, number], cols: number, rows: number, extra: Partial<PartOptions> = {}) => {
    const grow = (g: number) => (u: number, v: number) => map(0.5 + (u - 0.5) * g, 0.5 + (v - 0.5) * g);
    m.patch(name + '.frame', joint, lower, { color: 0x15181c, rough: 0.5, map: grow(1.07), cols, rows, lift: 0.014, ...extra });
    m.patch(name, joint, lower, { color: GLASS, rough: 0.08, metal: 0.4, pattern: 'glass', smooth: true, map, cols, rows, lift: 0.024, ...extra });
  };
  // u across the width (0 = left, 1 = right), v from the foot (0) to the roof (1)
  glass('glass.windscreen', 'root', (u, v) => [wsK0 + 0.35 + (wsK1 - wsK0 - 0.35) * v, 24 + (u - 0.5) * (8.4 - 3.0 * v)], 8, 10);
  // (the tail lamps are decals on the rear face, below)

  // ---- doors: a block of cells on each side from the sill to the roof rail, hinged at the front edge; the glass and the handle are painted cells of the panel
  const doorSpec = [
    { name: 'door', z0: 1.62, z1: -0.55, w0: 1.3, w1: -0.4, handle: -0.4 },
    { name: 'doorR', z0: -0.62, z1: -2.3, w0: -0.85, w1: -2.3, handle: -2.3 },
  ];
  // each door is described ONCE for the right side; detachPair makes the left from it (joints doorFR/doorFL, doorRR/doorRL)
  for (const d of doorSpec) {
    const kk0 = kl(d.z0), kk1 = kl(d.z1), wk0 = kl(d.w0), wk1 = kl(d.w1), hk = kl(d.handle) - 2, jn = d.name === 'doorR' ? 'doorR' : 'doorF';
    m.detachPair(body, lower, {
      name: jn, k: [kk0, kk1], i: [8, 20], hinge: [lower[kk0][12][0], lower[kk0][12][1], lower[kk0][12][2]], gap: 0.02, thickness: 0.06,
      cellColors: (k, i) => ((k === hk || k === hk + 1) && i === 11 ? CHROME : undefined), skin: paint,
    });
    // the glass: u from the belt (0) to the roof rail (1), v from the front edge (0) to the rear edge (1); the edges rake, so the belt is longer than the top
    const slant = d.name === 'doorR' ? [0.06, 0.16] : [0.22, 0.07];
    for (const right of [true, false]) {
      glass('glass.' + jn + (right ? 'R' : 'L'), jn + (right ? 'R' : 'L'), (u, v) => { const kk = wk0 + (wk1 - wk0) * (slant[0] * u + v * (1 - slant[0] * u - slant[1] * u)); return [kk, right ? 15 + 4 * u : N - 15 - 4 * u]; }, 8, 8);
    }
  }
  // ---- the bonnet and the tailgate
  const bk0 = kl(3.88), bk1 = kl(p.windscreenZ);
  m.detach(body, lower, { name: 'bonnet', k: [bk0, bk1], i: [16, 32], hinge: [0, centreY(bk1), LZ[bk1]], gap: 0.02, thickness: 0.06, skin: paint });
  const tk0 = kl(-2.62), tk1 = kl(-3.95);
  m.detach(body, lower, { name: 'tailgate', k: [tk0, tk1], i: [18, 30], hinge: [0, centreY(tk0), LZ[tk0]], gap: 0.02, thickness: 0.06,
    skin: paint });
  glass('glass.tailgate', 'tailgate', (u, v) => [tk0 + 1 + (kl(-3.85) - tk0 - 1) * v, 24 + (u - 0.5) * (6.0 + 2.4 * v)], 10, 6);

  // ---- front end: lamps wrapping the corner, grille with a badge, plate and intake on the flat face (decals), the wrap strips on the wing
  const zf = 4.2 + 0.012;
  const face = (name: string, pts: [number, number][], z: number, opt: PartOptions, front = true) =>
    m.mesh(name, 'root', pts.map(([x, y]) => [x, y, z] as Vec3), [front ? pts.map((_, i) => i) : pts.map((_, i) => pts.length - 1 - i)], opt);
  // the headlamp is ONE swept shape built from vector layers (convex polygons stacked 0.005 apart, mirrored): housing, lens, two projectors, indicator.
  // (u, v) = 0..1 across the lamp: u from the grille (0) to the wing (1), v up. They are real polygons, so the edge is crisp at any distance.
  {
    const x0 = 0.56, w = 0.82, y0 = 1.24, h = 0.36;
    const P = (pts: number[][]): [number, number][] => pts.map(([u, v]) => [x0 + u * w, y0 + v * h]);
    const circle = (cx: number, cy: number, r: number): [number, number][] => Array.from({ length: 14 }, (_, i) => [x0 + cx * w + Math.cos((i / 14) * 6.2832) * r * h, y0 + cy * h + Math.sin((i / 14) * 6.2832) * r * h]);
    const layer = (name: string, pts: [number, number][], k: number, opt: PartOptions) => face(name, pts, zf + 0.004 + k * 0.005, { ...opt, mirrorTo: 'root' });
    layer('dark.headlamp', P([[0, 0.08], [0.5, 0], [0.92, 0.2], [1, 0.55], [0.95, 0.95], [0.6, 1], [0, 0.5]]), 0, { color: 0x15181c, rough: 0.5 });
    layer('light.headlampLens', P([[0.04, 0.14], [0.5, 0.08], [0.86, 0.26], [0.94, 0.55], [0.9, 0.86], [0.6, 0.92], [0.04, 0.46]]), 1, { color: 0xb8c4cc, metal: 0.8, rough: 0.08 });
    for (const [cx, cy, r] of [[0.3, 0.42, 0.2], [0.58, 0.55, 0.16]]) {
      layer('dark.headlampRing', circle(cx, cy, r), 2, { color: 0x23272c, rough: 0.5 });
      layer('light.headlampBulb', circle(cx, cy, r * 0.8), 3, { color: 0x8d9aa5, metal: 0.9, rough: 0.1 });
      layer('light.headlampCore', circle(cx, cy, r * 0.35), 4, { color: 0xe9eef2, metal: 0.6, rough: 0.1 });
    }
    layer('light.indicator', P([[0.76, 0.34], [0.9, 0.4], [0.9, 0.72], [0.76, 0.66]]), 2, { color: 0xd9992e, rough: 0.2 });
  }
  m.decal('decal.grille', 'root', { quad: [[-0.5, 1.34, zf], [0.5, 1.34, zf], [0.5, 1.5, zf], [-0.5, 1.5, zf]], facing: [0, 0, 1] }, slatTexture(14), { color: 0xffffff, metal: 0.6, rough: 0.35, res: [50, 14], lift: 0.008 });
  m.decal('decal.badge', 'root', { quad: [[-0.11, 1.32, zf], [0.11, 1.32, zf], [0.11, 1.54, zf], [-0.11, 1.54, zf]], facing: [0, 0, 1] }, roundelTexture(1), { color: 0xffffff, metal: 0.8, rough: 0.2, res: [16, 16], lift: 0.016 });
  m.decal('decal.plateFront', 'root', { quad: [[-0.5, 0.84, zf], [0.5, 0.84, zf], [0.5, 1.04, zf], [-0.5, 1.04, zf]], facing: [0, 0, 1] }, plateTexture('IDEV 26'), { color: 0xffffff, rough: 0.5, res: plateRes('IDEV 26'), lift: 0.006 });
  face('dark.intake', [[-0.95, 0.6], [0.95, 0.6], [1.22, 0.8], [1.2, 0.9], [-1.2, 0.9], [-1.22, 0.8]], zf, { color: 0x101012, rough: 0.6 });
  m.decal('decal.intakeMesh', 'root', { quad: [[-1.04, 0.64, zf], [1.04, 0.64, zf], [1.04, 0.82, zf], [-1.04, 0.82, zf]], facing: [0, 0, 1] }, meshTexture(64, 8), { color: 0xffffff, rough: 0.6, res: [64, 8], lift: 0.006 });
  face('light.fog', [[1.12, 0.68], [1.3, 0.69], [1.28, 0.84], [1.14, 0.84]], zf + 0.004, { color: 0xe4e8ea, metal: 0.5, rough: 0.12, mirrorTo: 'root' });
  // ---- rear: plate, bumper insert, exhaust, reflectors
  {
    // a horizontal wedge: tall at the outer end, shorter at the inner end, a clear reversing lamp low and inside (u = 0 is the OUTER end, x = 1.55; u = 1 the inner, x = 0.8)
    const zr = -4.2 - 0.012, P = (pts: number[][]): [number, number][] => pts.map(([u, v]) => [1.55 - u * 0.75, 1.62 + v * 0.36]);
    const layer = (name: string, pts: [number, number][], k: number, opt: PartOptions) => face(name, pts, zr - 0.004 - k * 0.005, { ...opt, mirrorTo: 'root' }, false);
    layer('dark.tailLamp', P([[0, 0.02], [0, 1], [1, 0.9], [1, 0.42]]), 0, { color: 0x14090a, rough: 0.5 });
    layer('light.tailLens', P([[0.03, 0.08], [0.03, 0.94], [0.97, 0.85], [0.97, 0.47]]), 1, { color: 0xa81616, metal: 0.3, rough: 0.2 });
    layer('light.tailClear', P([[0.5, 0.2], [0.5, 0.47], [0.97, 0.45], [0.97, 0.08]]), 2, { color: 0xc9c2b8, metal: 0.3, rough: 0.2 });
    layer('light.tailDark', P([[0.03, 0.5], [0.03, 0.94], [0.5, 0.9], [0.5, 0.5]]), 2, { color: 0x7d1010, metal: 0.3, rough: 0.2 });
  }
  {
    // the badge on the tailgate and the hatch's lower edge (a U round the plate: the tailgate panel's outline, which the photo shows as a crease)
    m.decal('decal.badgeRear', 'root', { quad: [[0.13, 1.72, -4.212], [-0.13, 1.72, -4.212], [-0.13, 1.98, -4.212], [0.13, 1.98, -4.212]], facing: [0, 0, -1] }, roundelTexture(1), { color: 0xffffff, metal: 0.8, rough: 0.2, res: [16, 16], lift: 0.006 });
    const W = 3.4, H = 0.7, X = (x: number) => (x + 1.7) / W * W, Y = (y: number) => y - 1.25;       // canvas units = cells: x from -1.7, y from 1.25
    const crease = new PixelCanvas(W, H);
    const pts: [number, number][] = [[1.5, 1.95], [1.5, 1.62], [1.34, 1.5], [0.9, 1.44], [0.0, 1.43], [-0.9, 1.44], [-1.34, 1.5], [-1.5, 1.62], [-1.5, 1.95]];
    for (let i = 0; i + 1 < pts.length; i++) crease.line(X(pts[i][0]), Y(pts[i][1]), X(pts[i + 1][0]), Y(pts[i + 1][1]), 0.022, 0x1c1d20);
    m.decal('decal.tailgateLine', 'root', { quad: [[1.7, 1.25, -4.212], [-1.7, 1.25, -4.212], [-1.7, 1.95, -4.212], [1.7, 1.95, -4.212]], facing: [0, 0, -1] }, crease.build(), { color: 0xffffff, rough: 0.6, res: [136, 28], lift: 0.003 });
  }
  m.decal('decal.plateRear', 'root', { quad: [[0.5, 0.9, -4.212], [-0.5, 0.9, -4.212], [-0.5, 1.1, -4.212], [0.5, 1.1, -4.212]], facing: [0, 0, -1] }, plateTexture('IDEV 26'), { color: 0xffffff, rough: 0.5, res: plateRes('IDEV 26'), lift: 0.004 });
  face('dark.rearInsert', [[-1.05, 0.64], [1.05, 0.64], [1.1, 0.72], [-1.1, 0.72]], -4.2 - 0.012, { color: 0x131315, rough: 0.6 }, false);
  m.box('dark.exhaust', 'root', [0.55, 0.38, -4.2], [0.07, 0.05, 0.04], { color: 0x202022, metal: 0.6, rough: 0.4, mirrorTo: 'root' });
  // ---- roof spoiler on the tailgate, high brake light, antenna (heights read off the roof at their own z)
  const roofAt = (z: number) => { const s = station(z, p); return s.belt + s.h * 1.02; };
  const rz = p.roofRearZ, zsp = rz - 0.16, ysp = roofAt(zsp), cwg = station(rz, p).w * 0.76;
  m.box('spoiler', 'tailgate', [0, ysp - 0.07, zsp], [cwg * 0.6, 0.11, 0.2], { ...paint });
  m.box('spoilerCap', 'tailgate', [cwg * 0.62, ysp - 0.06, zsp], [0.03, 0.12, 0.19], { ...paint, mirrorTo: 'tailgate' });
  m.box('light.brake', 'tailgate', [0, roofAt(rz - 0.42) - 0.01, rz - 0.42], [cwg * 0.3, 0.014, 0.025], { color: 0xb01818, rough: 0.2, metal: 0.3 });
  m.box('dark.antenna', 'root', [-cwg * 0.35, roofAt(rz + 0.25) + 0.12, rz + 0.25], [0.011, 0.14, 0.011], { color: 0x15171a, rough: 0.5 });
  // ---- sides: wing mirrors on the front doors, sills
  const mw = station(1.3, p).w;
  m.box('mirror', 'doorFR', [mw + 0.1, station(1.3, p).belt + 0.12, 1.32], [0.12, 0.075, 0.095], { ...paint });
  m.box('dark.mirrorStalk', 'doorFR', [mw - 0.02, station(1.3, p).belt + 0.06, 1.34], [0.13, 0.025, 0.05], { color: 0x202024 });
  m.box('mirror', 'doorFL', [-(mw + 0.1), station(1.3, p).belt + 0.12, 1.32], [0.12, 0.075, 0.095], { ...paint });
  m.box('dark.mirrorStalk', 'doorFL', [-(mw - 0.02), station(1.3, p).belt + 0.06, 1.34], [0.13, 0.025, 0.05], { color: 0x202024 });
  m.panel('dark.sill', 'root', lower, { color: 0x26272a, rough: 0.7, k: [kl(1.62), kl(-1.6)], i: [6.5, 7.5], lift: 0.012, mirrorTo: 'root' });

  // ---- wheels (right front and right rear, mirrored): tyre, hub, five double-spoke rim, and a dark wheel well that fills the arch behind them
  for (const [joint, mirror, cz] of [['wheelFR', 'wheelFL', AXLES[0]], ['wheelRR', 'wheelRL', AXLES[1]]] as [string, string, number][]) {
    const cx = TRACK, cy = WHEEL_R;
    const tyre: [number, number][] = [[-0.19, 0.49], [-0.17, 0.62], [-0.09, 0.665], [0.09, 0.665], [0.17, 0.62], [0.19, 0.49]];
    m.rings('tyre', joint, tyre.map(([dx, r]) => ringX(cx + dx, cy, cz, r, 16)), { color: 0x141416, rough: 0.9, smooth: true, creaseAngle: 50, mirrorTo: mirror });
    m.rings('dark.hub', joint, [0.12, 0.15].map((dx) => ringX(cx + dx, cy, cz, 0.41, 16)), { color: 0x25262a, rough: 0.6, mirrorTo: mirror });
    const spokes = Array.from({ length: 20 }, (_, i) => [0.47, 0.47, 0.2, 0.2][i % 4]);
    m.rings('rim', joint, [0.16, 0.215].map((dx) => ringX(cx + dx, cy, cz, spokes)), { color: 0xc9ced3, metal: 0.9, rough: 0.3, mirrorTo: mirror });
    m.rings('chrome.cap', joint, [0.215, 0.23].map((dx) => ringX(cx + dx, cy, cz, 0.09, 10)), { color: 0xe3e6e9, metal: 1, rough: 0.2, mirrorTo: mirror });
    m.rings('dark.well', 'root', [1.4, 1.76].map((x) => ringX(x, cy, cz, ARCH_R - 0.015, 18)), { color: 0x0e0e10, rough: 0.9, smooth: true, mirrorTo: 'root' });
  }
  return { name: 'lowpoly hatchback', joints: m.joints, parts: m.parts };
}

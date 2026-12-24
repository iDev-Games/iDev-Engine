import { LowPoly, kOf, ringX, ringZ, sharpIndices, type PartOptions } from './lowpoly';
import type { JointDef, ModelDef, Vec3 } from './model';
import { Canvas, meshTexture, plateRes, plateTexture, slatTexture } from './decals';

/**
 * An overlanding station wagon in the style of a Land Rover Defender 110 (4.8 m, 1.8 m wide, 2.1 m tall, lifted on 33 inch mud tyres, 1 unit = 0.5 m), modelled from a
 * reference sheet: slab sides and a flat roof, a short flat bonnet, a nearly upright windscreen, black flared wheel arches, a steel winch bumper, round lamps,
 * a roof rack with a light bar, recovery boards and a box, a snorkel on the right A pillar and a spare wheel on the side-hinged rear door. One body loft (rings
 * along the length, \`ringZ\`), four hinged doors and a bonnet cut out of it (\`detachPair\`, \`detach\`), glass as patches, everything else lofts, boxes and decals.
 * Part names start with the material they want: glass, tyre, rim, chrome, dark, light, decal (anything else is paint). +Z is forward, +Y up.
 */
const WHEEL_R = 1.0, AXLES = [2.8, -2.8], ARCH_R = 1.38, TRACK = 1.72, WS = WHEEL_R / 0.84;      // WS scales the tyre, rim and hub that were drawn for 0.84
export const DEFENDER_JOINTS: JointDef[] = [
  { name: 'root', offset: [0, 0, 0] },
  { name: 'wheelFR', parent: 'root', offset: [TRACK, WHEEL_R, AXLES[0]] },
  { name: 'wheelFL', parent: 'root', offset: [-TRACK, WHEEL_R, AXLES[0]] },
  { name: 'wheelRR', parent: 'root', offset: [TRACK, WHEEL_R, AXLES[1]] },
  { name: 'wheelRL', parent: 'root', offset: [-TRACK, WHEEL_R, AXLES[1]] },
];
/** What a `Vehicle` needs to drive this model (see `CAR_VEHICLE`). */
export const DEFENDER_VEHICLE = { origin: [0, WHEEL_R, 0] as Vec3, chassisHalf: [1.9, 0.6, 4.6] as Vec3, rideHeight: 0.55, steerSpeed: 20, steerPower: 2, antiRoll: 2, cabin: { half: [1.75, 0.6, 3.1] as Vec3, offset: [0, 1.15, -0.4] as Vec3 }, wheelRadius: WHEEL_R, track: TRACK, axleZ: AXLES[0], mass: 55 };

/** Linear interpolation in [position, value] pairs sorted from large position to small. */
function table(pts: [number, number][], z: number): number {
  if (z >= pts[0][0]) return pts[0][1];
  for (let i = 0; i + 1 < pts.length; i++) if (z >= pts[i + 1][0]) { const u = (pts[i][0] - z) / (pts[i][0] - pts[i + 1][0]); return pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u; }
  return pts[pts.length - 1][1];
}
const archY = (z: number) => { let a = 0; for (const cz of AXLES) { const d = Math.abs(z - cz); if (d < ARCH_R) a = Math.max(a, WHEEL_R + Math.sqrt(ARCH_R * ARCH_R - d * d)); } return a; };

const BELT = 3.0, BONNET = 2.5, ROOF = 4.12;
/** Height of the top of the doors' glass (the roof) along the car: nothing over the bonnet, the nearly upright windscreen, the flat roof. */
const roofAt = (z: number) => table([[4.6, BONNET], [2.25, BONNET], [2.05, BONNET + 0.15], [1.5, ROOF], [-4.15, ROOF], [-4.4, ROOF - 0.05]], z);
const beltAt = (z: number) => table([[4.6, BONNET], [4.3, BONNET + 0.02], [2.3, BONNET + 0.1], [2.0, BONNET + 0.18], [1.5, BELT], [-4.3, BELT], [-4.4, BELT - 0.05]], z);
const widthAt = (z: number) => table([[4.6, 1.5], [4.45, 1.58], [4.3, 1.66], [2.4, 1.7], [-4.3, 1.7], [-4.42, 1.62]], z);
const bottomAt = (z: number) => table([[4.6, 1.3], [4.45, 1.2], [4.2, 1.05], [3.9, 1.0], [-4.1, 1.0], [-4.35, 1.1], [-4.4, 1.3]], z);

function bodyRing(z: number): Vec3[] {
  const w = widthAt(z), yb = bottomAt(z), A = archY(z), belt = beltAt(z), roof = roofAt(z), h = Math.max(0, roof - belt), bonnet = h < 0.05;
  const crown = bonnet ? 0.1 : 0.05;
  const xf = [0, 0.92, 1, 1, 0.985, 0.97, 0.9, 0.7, 0];
  const ys = [yb, yb, Math.max(yb + 0.15, A), Math.max(yb + 0.4, A + 0.02, belt - 0.55), belt, belt + 0.5 * h + 0.01, belt + 0.97 * h, roof, roof + crown];
  for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + 0.004);
  return ringZ(z, xf.map((f, i) => [f * w, ys[i]] as [number, number]));
}

const STATIONS = [4.6, 4.52, 4.4, 4.2, 3.4, 2.6, 2.25, 2.05, 1.5, 1.3, 0.6, -0.1, -0.35, -0.85, -1.05, -1.5, -2.0, -2.95, -3.4, -4.0, -4.3, -4.4];
function stationList(): number[] {
  const zs = [...STATIONS];
  for (const cz of AXLES) for (let a = 0; a <= 180; a += 30) { const z = cz + ARCH_R * Math.cos((a * Math.PI) / 180); if (!STATIONS.some((s) => Math.abs(s - z) < 0.08)) zs.push(z); }
  return zs.sort((x, y) => y - x);
}

/** A tube along a polyline (a snorkel, a rack rail): `sides`-gon rings of radius `r` at every point, as a loft that can be made with `rings`. */
function tube(path: Vec3[], r: number, sides = 6): Vec3[][] {
  return path.map((p, i) => {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)];
    let t: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const tl = Math.hypot(...t) || 1; t = [t[0] / tl, t[1] / tl, t[2] / tl];
    const up: Vec3 = Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let n: Vec3 = [t[1] * up[2] - t[2] * up[1], t[2] * up[0] - t[0] * up[2], t[0] * up[1] - t[1] * up[0]]; const nl = Math.hypot(...n) || 1; n = [n[0] / nl, n[1] / nl, n[2] / nl];
    const bn: Vec3 = [t[1] * n[2] - t[2] * n[1], t[2] * n[0] - t[0] * n[2], t[0] * n[1] - t[1] * n[0]];
    return Array.from({ length: sides }, (_, k) => { const ang = (k / sides) * Math.PI * 2, c = Math.cos(ang) * r, s = Math.sin(ang) * r; return [p[0] + n[0] * c + bn[0] * s, p[1] + n[1] * c + bn[1] * s, p[2] + n[2] * c + bn[2] * s] as Vec3; });
  });
}
/** Rings of a wheel-like disc whose axis is Z (the spare on the back): at z, centre (cx, cy), radius r. */
const ringAlongZ = (z: number, cx: number, cy: number, r: number | number[], n = 18): Vec3[] => Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2, rr = Array.isArray(r) ? r[i % r.length] : r; return [cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, z] as Vec3; });

export function lowPolyDefender(o: { paint?: number } = {}): ModelDef {
  const PAINT = o.paint ?? 0x5a6347;
  const m = new LowPoly(DEFENDER_JOINTS.map((j) => ({ ...j, offset: [...j.offset] as Vec3 })));
  const paint: PartOptions = { color: PAINT, metal: 0.25, rough: 0.55, smooth: true, creaseAngle: 32 };
  const BLACK = 0x17181a, GLASS = 0x1a2129, STEEL = 0x2b2d30;
  const zs = stationList();
  const lower = zs.map((z) => bodyRing(z));
  const LZ = lower.map((r) => r[0][2]), N = lower[0].length, K = lower.length;
  const kl = (z: number) => Math.round(kOf(LZ, z));
  const body = m.rings('body', 'root', lower, { ...paint, creases: { rings: [0, K - 1], points: [2, 3, 4, N - 3, N - 4, N - 5] } });
  void body; void sharpIndices;

  // ---- doors: front pair and rear pair (detachPair describes the right side once), cut round the wheel arch at the rear; windows are patches on top
  const glass = (name: string, joint: string, map: (u: number, v: number) => [number, number], cols = 6, rows = 6) => {
    const grow = (g: number) => (u: number, v: number) => map(0.5 + (u - 0.5) * g, 0.5 + (v - 0.5) * g);
    m.patch(name + '.frame', joint, lower, { color: BLACK, rough: 0.6, map: grow(1.05), cols, rows, lift: 0.022 });
    m.patch(name, joint, lower, { color: GLASS, rough: 0.08, metal: 0.4, pattern: 'glass', smooth: true, map, cols, rows, lift: 0.042 });
  };
  // the FRONT doors reach down to the sill (point 2 of the ring, not point 3); the rear side doors are not cut out any more (no seam lines): the rear windows sit in the plain body
  const doors = [
    { name: 'doorF', z0: 1.5, z1: -0.85, handleZ: -0.35, hinged: true },
    { name: 'doorR', z0: -1.05, z1: -2.95, handleZ: -2.6, hinged: false },
  ];
  for (const d of doors) {
    const k0 = kl(d.z0), k1 = kl(d.z1);
    const cut = (k: number, i: number) => { const y = lower[k][i][1], z = lower[k][i][2]; return y > archY(z) + 0.12 || archY(z) === 0; };
    if (d.hinged) m.detachPair(body, lower, {
      name: d.name, k: [k0, k1], i: [2, 6], hinge: [lower[k0][4][0], lower[k0][4][1], lower[k0][4][2]], gap: 0.02, thickness: 0.07, cut,
      cellColors: (k, i) => (i === 4 && (k === kl(d.handleZ) || k === kl(d.handleZ) + 1) ? STEEL : undefined), skin: paint,
    });
    for (const right of [true, false]) {
      const side = right ? 'R' : 'L', jn = d.hinged ? d.name + side : 'root', wk0 = kl(d.z0 - 0.22), wk1 = kl(d.z1 + 0.22);
      glass('glass.' + d.name + side, jn, (u, v) => [wk0 + (wk1 - wk0) * v, right ? 4.1 + 1.6 * u : N - 4.1 - 1.6 * u], 6, 6);
    }
  }
  // the rear quarter window, both sides: the body's own side behind the rear door
  for (const right of [true, false]) glass('glass.quarter' + (right ? 'R' : 'L'), 'root', (u, v) => [kl(-3.05) + (kl(-4.1) - kl(-3.05)) * v, right ? 4.1 + 1.6 * u : N - 4.1 - 1.6 * u], 5, 6);
  // ---- bonnet: a hinged flat panel from the grille to the cowl
  m.detach(body, lower, { name: 'bonnet', k: [kl(4.4), kl(2.25)], i: [6, 10], hinge: [0, roofAt(2.25) + 0.1, 2.25], gap: 0.02, thickness: 0.07, skin: paint });
  void ringX;

  // ---- windscreen (a near-upright patch) and rear window
  glass('glass.windscreen', 'root', (u, v) => [kl(2.05) + (kl(1.5) - kl(2.05)) * v, 6.2 + 3.6 * u], 8, 4);

  // the window in the rear door, on the flat rear face
  m.mesh('glass.rearFrame', 'root', [[-1.22, 2.98, -4.409], [1.22, 2.98, -4.409], [1.22, 3.98, -4.409], [-1.22, 3.98, -4.409]].map((p) => p as Vec3), [[3, 2, 1, 0]], { color: BLACK, rough: 0.6 });
  m.mesh('glass.rearWindow', 'root', [[-1.15, 3.05, -4.42], [1.15, 3.05, -4.42], [1.15, 3.9, -4.42], [-1.15, 3.9, -4.42]].map((p) => p as Vec3), [[3, 2, 1, 0]], { color: GLASS, rough: 0.08, metal: 0.4, pattern: 'glass' });
  // ---- the front face: grille, round lamps (stacked polygons), indicators, plate
  const zf = 4.6 + 0.012;
  const face = (name: string, pts: [number, number][], z: number, opt: PartOptions, front = true) =>
    m.mesh(name, 'root', pts.map(([x, y]) => [x, y, z] as Vec3), [front ? pts.map((_, i) => i) : pts.map((_, i) => pts.length - 1 - i)], opt);
  const disc = (cx: number, cy: number, r: number, n = 16): [number, number][] => Array.from({ length: n }, (_, i) => [cx + Math.cos((i / n) * Math.PI * 2) * r, cy + Math.sin((i / n) * Math.PI * 2) * r]);
  face('dark.grille', [[-0.78, 1.66], [0.78, 1.66], [0.78, 2.38], [-0.78, 2.38]], zf, { color: 0x101113, rough: 0.6 });
  m.decal('decal.grilleSlats', 'root', { quad: [[-0.74, 1.7, zf], [0.74, 1.7, zf], [0.74, 2.34, zf], [-0.74, 2.34, zf]], facing: [0, 0, 1] }, meshTexture(48, 10), { color: 0xffffff, rough: 0.5, res: [48, 14], lift: 0.01 });
  for (const sx of [1, -1]) {
    const cx = 1.12 * sx;
    face('dark.lampBezel' + (sx > 0 ? 'R' : 'L'), disc(cx, 2.05, 0.3), zf + 0.004, { color: 0x151618, rough: 0.5 });
    face('chrome.lampRing' + (sx > 0 ? 'R' : 'L'), disc(cx, 2.05, 0.25), zf + 0.009, { color: 0xc9ccd0, metal: 1, rough: 0.2 });
    face('lamp.lampLens' + (sx > 0 ? 'R' : 'L'), disc(cx, 2.05, 0.2), zf + 0.014, { color: 0xdfe6ea, metal: 0.4, rough: 0.05 });
    face('lamp.lampBulb' + (sx > 0 ? 'R' : 'L'), disc(cx, 2.05, 0.09, 10), zf + 0.019, { color: 0xfffbe8, rough: 0.1 });
    face('light.indicator' + (sx > 0 ? 'R' : 'L'), [[cx - 0.17, 1.62], [cx + 0.17, 1.62], [cx + 0.17, 1.74], [cx - 0.17, 1.74]], zf + 0.004, { color: 0xd9992e, rough: 0.2 });
  }
  // ---- the winch bumper: a steel beam, a bull-bar hoop, the winch with its fairlead, a skid plate, recovery shackles
  m.box('dark.bumper', 'root', [0, 1.12, 4.82], [1.78, 0.2, 0.2], { color: STEEL, metal: 0.5, rough: 0.5 });
  m.box('dark.bumperEnds', 'root', [1.74, 1.14, 4.72], [0.16, 0.22, 0.34], { color: STEEL, metal: 0.5, rough: 0.5, mirrorTo: 'root' });
  m.box('dark.winch', 'root', [0, 1.28, 4.84], [0.42, 0.16, 0.14], { color: 0x202225, metal: 0.6, rough: 0.4 });
  m.box('dark.fairlead', 'root', [0, 1.2, 5.06], [0.3, 0.06, 0.04], { color: 0x303236, metal: 0.8, rough: 0.3 });
  m.box('light.winchTag', 'root', [0, 1.33, 5.02], [0.1, 0.03, 0.02], { color: 0xc02a22, rough: 0.5 });
  m.box('dark.skid', 'root', [0, 0.95, 4.35], [1.0, 0.04, 0.55], { color: 0x202225, metal: 0.5, rough: 0.5 });
  for (const sx of [1, -1]) m.box('light.shackle', 'root', [0.95 * sx, 1.1, 5.04], [0.07, 0.1, 0.03], { color: 0xc02a22, metal: 0.3, rough: 0.4 });
  const hoop = tube([[-1.2, 1.3, 4.9], [-1.25, 1.85, 4.98], [-0.9, 2.2, 5.0], [0.9, 2.2, 5.0], [1.25, 1.85, 4.98], [1.2, 1.3, 4.9]], 0.07, 6);
  m.rings('dark.bullbar', 'root', hoop, { color: STEEL, metal: 0.6, rough: 0.4, smooth: true });

  // ---- wheel arches: a black flare (a rectangular section swept round the arch), a dark well behind the wheel
  const flareRings = (cz: number): Vec3[][] => Array.from({ length: 15 }, (_, i) => {
    const a = (4 + (i / 14) * 172) * Math.PI / 180, R = ARCH_R + 0.02, xs = widthAt(cz);
    const dy = Math.sin(a), dz = Math.cos(a);
    return ([[xs - 0.1, R], [xs + 0.3, R], [xs + 0.3, R + 0.2], [xs - 0.1, R + 0.2]] as [number, number][]).map(([x, r]) => [x, WHEEL_R + dy * r, cz + dz * r] as Vec3);
  });
  for (const cz of AXLES) m.rings('dark.flare', 'root', flareRings(cz), { color: 0x131416, rough: 0.8, smooth: true, creaseAngle: 50, mirrorTo: 'root' });

  // ---- wheels: mud-terrain tyre (lugs on the tread), black steel rim with holes, hub cap
  const TN = 36, SIDEWALL_TEXT = 'IDEV MUD TERRAIN', SIDEWALL_RES = Math.ceil((SIDEWALL_TEXT.length * 6 - 1) * 7 / 7) + 3;
  const SIDEWALL = new Canvas(SIDEWALL_RES, 9).text(SIDEWALL_TEXT, 2, 1, 7, 0xc9ccd0).build();
  for (const [joint, mirror, cz] of [['wheelFR', 'wheelFL', AXLES[0]], ['wheelRR', 'wheelRL', AXLES[1]]] as [string, string, number][]) {
    const cx = TRACK, cy = WHEEL_R;
    // tyre: a mud-terrain tread of staggered blocks (a centre row offset from the two shoulder rows, so the blocks run diagonally), big shoulder lugs that wrap onto the sidewall, faceted
    const blocks = (shift: number, hi: number, lo: number) => Array.from({ length: TN }, (_, i) => ((i + shift) % 4 < 2 ? hi : lo) * WS);
    const profile: [number, number | number[]][] = [[-0.31, 0.55 * WS], [-0.3, 0.7 * WS], [-0.27, blocks(0, 0.84, 0.7)], [-0.2, blocks(0, 0.85, 0.8)], [-0.06, blocks(2, 0.85, 0.79)], [0.06, blocks(2, 0.85, 0.79)], [0.2, blocks(0, 0.85, 0.8)], [0.27, blocks(0, 0.84, 0.7)], [0.3, 0.7 * WS], [0.31, 0.55 * WS]];
    m.rings('tyre', joint, profile.map(([dx, r]) => ringX(cx + dx, cy, cz, r as number | number[], TN)), { color: 0x131315, rough: 0.95, openStart: true, openEnd: true, mirrorTo: mirror });
    // rim: a silver steel wheel: a barrel with a lip, five spokes, a hub plate with six wheel nuts and a cap, and a brake disc seen through the spokes
    const RIM = { color: 0x9aa0a8, metal: 0.85, rough: 0.35 };
    const barrel: [number, number][] = [[0.1, 0.56], [0.28, 0.56], [0.29, 0.6], [0.31, 0.6], [0.31, 0.55]];
    m.rings('rim.barrel', joint, barrel.map(([dx, r]) => ringX(cx + dx, cy, cz, r * WS, 30)), { ...RIM, openStart: true, openEnd: true, mirrorTo: mirror });
    const star = Array.from({ length: 36 }, (_, i) => (i % 6 < 2 ? 0.6 : 0.37) * WS);
    m.rings('rim.spokes', joint, [0.17, 0.25].map((dx) => ringX(cx + dx, cy, cz, star)), { ...RIM, mirrorTo: mirror });
    m.rings('rim.plate', joint, [0.16, 0.26].map((dx) => ringX(cx + dx, cy, cz, 0.33 * WS, 14)), { ...RIM, mirrorTo: mirror });
    m.rings('dark.disc', joint, [0.04, 0.08].map((dx) => ringX(cx + dx, cy, cz, 0.47 * WS, 24)), { color: 0x6b6f75, metal: 0.7, rough: 0.5, mirrorTo: mirror });
    m.rings('dark.hubBack', joint, [0.12, 0.18].map((dx) => ringX(cx + dx, cy, cz, 0.3 * WS, 12)), { color: 0x2a2b2e, metal: 0.6, rough: 0.5, mirrorTo: mirror });
    m.rings('chrome.cap', joint, [0.26, 0.29, 0.3].map((dx, k) => ringX(cx + dx, cy, cz, [0.14, 0.12, 0.05][k], 10)), { color: 0xc4c8cc, metal: 1, rough: 0.25, mirrorTo: mirror });
    for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2 + 0.0873; m.box('chrome.nut', joint, [cx + 0.28, cy + Math.cos(a) * 0.22 * WS, cz + Math.sin(a) * 0.22 * WS], [0.06, 0.06, 0.06], { color: 0xc4c8cc, metal: 1, rough: 0.25, mirrorTo: mirror }); }
    // lettering on the outer sidewall, round the top of the wheel (the left wheel is its own mirror image so it reads from outside too)
    for (const side of [1, -1]) {
      const rings = [0.6, 0.69].map((r) => ringX(side * (cx + 0.312), cy, cz, r * WS, TN));
      m.decal('decal.sidewall', side > 0 ? joint : mirror, { rings, k: [0, 1], i: side > 0 ? [8, -8] : [-8, 8] }, SIDEWALL, { color: 0xffffff, rough: 0.8, res: [SIDEWALL_RES, 9], lift: 0.002 });
    }
    m.rings('dark.well', 'root', [1.3, 1.68].map((x) => Array.from({ length: 13 }, (_, i) => { const a = (i / 12) * Math.PI; return [x, cy + Math.sin(a) * (ARCH_R - 0.02), cz + Math.cos(a) * (ARCH_R - 0.02)] as Vec3; })), { color: 0x0c0c0e, rough: 0.9, smooth: true, openStart: true, openEnd: true, mirrorTo: 'root' });
  }
  // ---- sills, mud flaps, mirrors
  m.box('dark.slider', 'root', [1.78, 0.98, 0.1], [0.12, 0.1, 1.6], { color: STEEL, metal: 0.5, rough: 0.5, mirrorTo: 'root' });
  m.box('dark.mudflap', 'root', [1.66, 0.82, -3.95], [0.03, 0.3, 0.34], { color: 0x0f0f10, rough: 0.9, mirrorTo: 'root' });
  m.box('dark.mirrorArm', 'doorFR', [1.92, 3.3, 1.45], [0.18, 0.03, 0.03], { color: BLACK, rough: 0.6 });
  m.box('dark.mirror', 'doorFR', [2.12, 3.36, 1.48], [0.05, 0.24, 0.17], { color: BLACK, rough: 0.5 });
  m.box('dark.mirrorArm', 'doorFL', [-1.92, 3.3, 1.45], [0.18, 0.03, 0.03], { color: BLACK, rough: 0.6 });
  m.box('dark.mirror', 'doorFL', [-2.12, 3.36, 1.48], [0.05, 0.24, 0.17], { color: BLACK, rough: 0.5 });

  // ---- the snorkel: up the right A pillar to a forward-facing intake above the roof line
  const snork = tube([[1.55, 2.55, 3.1], [1.74, 2.7, 2.5], [1.8, 3.1, 2.0], [1.8, 4.1, 1.62], [1.78, 4.5, 1.7], [1.78, 4.62, 1.9]], 0.1, 7);
  m.rings('dark.snorkel', 'root', snork, { color: 0x151618, rough: 0.7, smooth: true });
  m.box('dark.snorkelHead', 'root', [1.78, 4.62, 2.12], [0.12, 0.14, 0.13], { color: 0x151618, rough: 0.7 });

  // ---- the roof rack: rails and cross bars on legs, a light bar across the front, two recovery boards, a hard case and a jerry can
  const RZ0 = 1.3, RZ1 = -4.1, RY = ROOF + 0.32;
  for (const sx of [1, -1]) m.box('dark.rackRail', 'root', [1.3 * sx, RY, (RZ0 + RZ1) / 2], [0.045, 0.045, (RZ0 - RZ1) / 2], { color: BLACK, rough: 0.6 });
  for (let z = RZ0; z >= RZ1 - 0.01; z -= 0.9) {
    m.box('dark.rackBar', 'root', [0, RY, z], [1.3, 0.04, 0.04], { color: BLACK, rough: 0.6 });
    for (const sx of [1, -1]) m.box('dark.rackLeg', 'root', [1.3 * sx, ROOF + 0.17, z], [0.04, 0.17, 0.04], { color: BLACK, rough: 0.6 });
  }
  m.box('dark.lightBar', 'root', [0, RY + 0.16, RZ0 + 0.06], [1.2, 0.09, 0.07], { color: 0x101113, metal: 0.4, rough: 0.5 });
  m.box('light.lightBarLens', 'root', [0, RY + 0.16, RZ0 + 0.135], [1.12, 0.06, 0.012], { color: 0xdfe6ea, metal: 0.4, rough: 0.1 });
  for (const sx of [0.48, -0.48]) m.box('dark.board', 'root', [sx, RY + 0.12, -1.1], [0.3, 0.07, 1.25], { color: 0x1a1b1d, rough: 0.8 });
  m.decal('decal.boardTeethR', 'root', { quad: [[0.2, RY + 0.195, -2.3], [0.76, RY + 0.195, -2.3], [0.76, RY + 0.195, 0.1], [0.2, RY + 0.195, 0.1]], facing: [0, 1, 0] }, meshTexture(10, 40, 0x2a2b2d, 0x0d0d0e), { color: 0xffffff, rough: 0.8, res: [10, 40], lift: 0.004 });
  m.decal('decal.boardTeethL', 'root', { quad: [[-0.76, RY + 0.195, -2.3], [-0.2, RY + 0.195, -2.3], [-0.2, RY + 0.195, 0.1], [-0.76, RY + 0.195, 0.1]], facing: [0, 1, 0] }, meshTexture(10, 40, 0x2a2b2d, 0x0d0d0e), { color: 0xffffff, rough: 0.8, res: [10, 40], lift: 0.004 });
  m.box('dark.case', 'root', [0.1, RY + 0.22, -3.1], [0.65, 0.2, 0.42], { color: 0x1d1e20, rough: 0.7 });
  m.box('jerry', 'root', [-0.85, RY + 0.25, -3.35], [0.34, 0.26, 0.14], { color: 0x4a5236, rough: 0.7 });

  // ---- the rear: spare wheel on the door, lamps, plate, bumper step
  const spare = (dz: number): Vec3[] => ringAlongZ(-4.4 - dz, -0.45, 2.2, 0.84, 28);
  m.rings('tyre.spare', 'root', [[0.0, 0.5], [0.08, 0.74], [0.18, 0.84], [0.62, 0.84], [0.72, 0.74], [0.8, 0.5]].map(([dz, r]) => ringAlongZ(-4.42 - dz, -0.45, 2.0, r * WS, 26)), { color: 0x131315, rough: 0.95, smooth: true, creaseAngle: 55 });
  m.rings('rim.spare', 'root', [0.7, 0.86].map((dz) => ringAlongZ(-4.42 - dz, -0.45, 2.0, Array.from({ length: 36 }, (_, i) => (i % 6 < 2 ? 0.6 : 0.37) * WS))), { color: 0x9aa0a8, metal: 0.85, rough: 0.35 });
  m.rings('chrome.spareCap', 'root', [0.88, 0.92, 0.95].map((dz, k) => ringAlongZ(-4.42 - dz, -0.45, 2.0, [0.14, 0.12, 0.05][k] * WS, 10)), { color: 0xc4c8cc, metal: 1, rough: 0.25 });
  void spare;
  m.box('dark.rearBumper', 'root', [0, 1.1, -4.62], [1.7, 0.22, 0.22], { color: STEEL, metal: 0.5, rough: 0.5 });
  m.box('dark.rearStep', 'root', [0, 1.36, -4.76], [0.6, 0.04, 0.16], { color: 0x2e3033, metal: 0.4, rough: 0.6 });
  for (const sx of [1, -1]) m.box('taillamp.tailLamp', 'root', [1.58 * sx, 2.25, -4.43], [0.1, 0.4, 0.02], { color: 0xb01818, metal: 0.3, rough: 0.2 });
  m.decal('decal.plateRear', 'root', { quad: [[0.7, 1.25, -4.5], [0.0, 1.25, -4.5], [0.0, 1.45, -4.5], [0.7, 1.45, -4.5]], facing: [0, 0, -1] }, plateTexture('IDEV 26'), { color: 0xffffff, rough: 0.5, res: plateRes('IDEV 26'), lift: 0.004 });
  m.decal('decal.plateFront', 'root', { quad: [[-0.5, 1.14, 5.1], [0.5, 1.14, 5.1], [0.5, 1.34, 5.1], [-0.5, 1.34, 5.1]], facing: [0, 0, 1] }, plateTexture('IDEV 26'), { color: 0xffffff, rough: 0.5, res: plateRes('IDEV 26'), lift: 0.004 });
  void Canvas; void slatTexture; void sharpIndices;
  return { name: 'lowpoly defender', joints: m.joints, parts: m.parts };
}

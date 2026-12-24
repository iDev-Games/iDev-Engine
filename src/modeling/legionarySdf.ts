import { bendZ, translate, capsule, displace, ellipsoid, inflate, intersect, meshSdf, mirrorX, noise3, plane, roundBox, smoothUnion, subtract, torus, unionAll, autoSkin, type Bone, type Sdf, type V3 } from './sdf';

/** One part of a sculpted model: a distance field and the colour (and finish) of its surface. */
export interface SculptPart { name: string; sdf: Sdf; color: number; rough?: number; metal?: number;
  /** Added to this part's distance when deciding which part a surface point belongs to: a positive bias makes it lose ties (the skin under a tunic). */
  bias?: number }

export interface SculptModel {
  positions: Float32Array;
  normals: Float32Array;
  /** r, g, b, a per vertex (sRGB 0..255), the colour of the part each vertex belongs to. */
  colors: Uint8Array;
  indices: Uint32Array;
  /** Bone indices (4 per vertex) and weights from `autoSkin`. */
  joints: Uint16Array;
  weights: Float32Array;
  bones: Bone[];
  /** The triangles split by the part they belong to (nearest part to the triangle's centre), so each part can get its own material. */
  groups: { name: string; color: number; indices: Uint32Array }[];
}

/** Bones of the humanoid skeleton in model space (matches `HUMAN_JOINTS`: hip at 1.9, shoulders at 2.95, 1 unit = 1 cell = 0.5 m). */
export const HUMAN_BONES: Bone[] = [
  { name: 'pelvis', a: [0, 1.9, 0], b: [0, 2.08, 0] },
  { name: 'spine', a: [0, 2.08, 0], b: [0, 3.1, 0] },
  { name: 'head', a: [0, 3.1, 0], b: [0, 3.55, 0] },
  { name: 'armL_u', a: [-0.36, 2.95, 0], b: [-0.36, 2.27, 0] },
  { name: 'armL_l', a: [-0.36, 2.27, 0], b: [-0.36, 1.69, 0] },
  { name: 'armR_u', a: [0.36, 2.95, 0], b: [0.36, 2.27, 0] },
  { name: 'armR_l', a: [0.36, 2.27, 0], b: [0.36, 1.69, 0] },
  { name: 'legL_u', a: [-0.2, 1.8, 0], b: [-0.2, 1.02, 0] },
  { name: 'legL_l', a: [-0.2, 1.02, 0], b: [-0.2, 0.06, 0] },
  { name: 'legR_u', a: [0.2, 1.8, 0], b: [0.2, 1.02, 0] },
  { name: 'legR_l', a: [0.2, 1.02, 0], b: [0.2, 0.06, 0] },
];

const SKIN = 0xd2a07e, TUNIC = 0xa8281e, STEEL = 0xd0d4d8, LEATHER = 0x5a3a22, BRASS = 0xc9a24a, BOOT = 0x4a3220, SHIELD = 0xb03020, SHIELD_TRIM = 0xd8b04a, CAPE = 0x8a1f1c, SOCK = 0xcdbf9f;

/**
 * A Roman legionary sculpted as distance fields: a one-piece body (torso, neck, head, arms, legs blended into each other), a tunic that is
 * sleeves and a skirt, segmented plate armour (stacked bands and shoulder guards), a helmet with a crest, a curved shield, a pilum and sandals.
 * Everything is symmetric about x = 0 where it can be (one half is described and mirrored). The parts, their colours and the mesher are all
 * code: this is the prototype of the "sculpted code" approach to models.
 */
export function legionaryParts(): SculptPart[] {
  // Proportions follow a reference sheet of a legionary: a big head (about 1/7 of the height), broad shoulders in layered guards, thick
  // thighs and calves, a knee-length tunic, an apron of studded straps, a cape, a flared neck guard, a gladius, socks and sandals.
  // ---- the body (skin): strong limbs that taper, a chest and a pelvis that blend, a real head
  const armU = capsule([0.44, 2.95, 0], [0.5, 2.27, 0.01], 0.14, 0.115), armL = capsule([0.5, 2.27, 0.01], [0.53, 1.74, 0.09], 0.105, 0.078);
  const hand = ellipsoid([0.54, 1.62, 0.1], [0.07, 0.105, 0.055]);
  const thigh = capsule([0.22, 1.85, 0], [0.21, 1.04, 0.03], 0.21, 0.145), shin = capsule([0.21, 1.04, 0.03], [0.2, 0.2, 0.0], 0.125, 0.082);
  const calf = ellipsoid([0.2, 0.68, -0.03], [0.12, 0.24, 0.135]);
  const knee = ellipsoid([0.21, 1.03, 0.05], [0.125, 0.1, 0.11]);
  const foot = ellipsoid([0.2, 0.07, 0.1], [0.095, 0.07, 0.21]);
  const half = unionAll([armU, armL, hand, thigh, shin, calf, knee, foot], 0.08);
  const torso = smoothUnion(ellipsoid([0, 2.6, 0], [0.45, 0.52, 0.255]), ellipsoid([0, 2.0, 0], [0.37, 0.28, 0.23]), 0.22);
  const neck = capsule([0, 3.0, 0], [0, 3.26, 0.01], 0.115, 0.1);
  const head = unionAll([ellipsoid([0, 3.45, 0.01], [0.19, 0.235, 0.205]), ellipsoid([0, 3.34, 0.06], [0.135, 0.14, 0.135]), ellipsoid([0, 3.39, 0.19], [0.026, 0.045, 0.034])], 0.05);
  const face = unionAll([capsule([0, 3.43, 0.19], [0, 3.35, 0.222], 0.016, 0.024), ellipsoid([0, 3.53, 0.17], [0.135, 0.026, 0.06]), mirrorX(ellipsoid([0.19, 3.42, 0.0], [0.022, 0.055, 0.04]))], 0.02);
  let body: Sdf = unionAll([torso, neck, head, face, mirrorX(half)], 0.13);
  body = subtract(body, mirrorX(ellipsoid([0.075, 3.45, 0.19], [0.04, 0.025, 0.035])), 0.015);   // eye sockets
  body = subtract(body, ellipsoid([0, 3.27, 0.185], [0.06, 0.01, 0.035]), 0.01);                   // mouth line

  // ---- the tunic: short sleeves, a knee-length skirt below the belt, a collar
  const hips = unionAll([ellipsoid([0, 1.98, 0], [0.37, 0.3, 0.235]), ellipsoid([0, 1.6, 0], [0.4, 0.46, 0.275]), mirrorX(capsule([0.22, 1.85, 0], [0.21, 1.3, 0.03], 0.2, 0.2))], 0.08);
  const slab = (lo: number, hi: number): Sdf => intersect(plane([0, lo, 0], [0, 1, 0].map((v) => -v) as V3), plane([0, hi, 0], [0, 1, 0]));
  const skirt = displace(intersect(intersect(inflate(hips, 0.04), slab(1.2, 2.25)), roundBox([0, 1.7, 0], [0.46, 1, 0.5], 0)), (x, y, z) => 0.018 * noise3(x * 8, y * 6, z * 8, 3) + 0.016 * Math.sin(x * 26 + z * 9) * (1.9 - y));   // a hem that hangs in folds
  const sleeves = mirrorX(capsule([0.44, 2.99, 0], [0.49, 2.46, 0.0], 0.17, 0.152));
  const collar = ellipsoid([0, 3.0, 0], [0.2, 0.06, 0.17]);
  const torsoShell = intersect(intersect(inflate(torso, 0.03), slab(2.0, 2.5)), roundBox([0, 2.3, 0], [0.34, 1, 0.5], 0));   // the tunic between the lowest plate and the belt (not on the arms)
  const tunic = unionAll([skirt, sleeves, collar, torsoShell], 0.03);

  // ---- the cape: a collar of cloth over the shoulders and a sheet hanging down the back, in folds
  const drape = ellipsoid([0, 3.0, -0.04], [0.52, 0.13, 0.34]);
  const sheet: Sdf = (x, y, z) => roundBox([0, 2.15, -0.33], [0.46 + (3.0 - y) * 0.08, 0.9, 0.028], 0.02)(x, y, z - 0.06 * Math.sin(x * 11 + y * 1.5) * (3.0 - y) * 0.5);
  const cape = unionAll([drape, sheet], 0.05);

  // ---- plate armour: stacked bands that overlap, a centre seam, shoulder guards in tiers, a belt with a buckle
  const bands: Sdf[] = [];
  for (let i = 0; i < 8; i++) { const y = 3.02 - i * 0.092, w = 1 - i * 0.012; bands.push(ellipsoid([0, y, 0], [0.5 * w, 0.085, 0.305 * w])); }
  const bandsAll = unionAll(bands, 0.014);
  const chest = intersect(bandsAll, plane([0, 2.2, 0], [0, -1, 0]), 0);                        // nothing below the lowest band's edge (keep y > 2.2)
  const seam = ellipsoid([0, 2.72, 0.315], [0.022, 0.46, 0.05]);
  const shoulders: Sdf[] = [];
  for (let i = 0; i < 4; i++) shoulders.push(ellipsoid([0.52 - i * 0.015, 3.07 - i * 0.065, 0.0], [0.21 - i * 0.012, 0.068, 0.23 - i * 0.014]));
  const armour = unionAll([subtract(chest, seam, 0.012), mirrorX(unionAll(shoulders, 0.008))], 0.008);
  const belt = roundBox([0, 2.08, 0], [0.4, 0.065, 0.265], 0.03);
  const buckle = roundBox([0, 2.08, 0.265], [0.07, 0.058, 0.025], 0.012);
  const straps = mirrorX(unionAll([0, 1, 2].map((i) => roundBox([0.07 + i * 0.07, 1.86, 0.255], [0.02, 0.17, 0.014], 0.008)), 0.004));   // the hanging apron of studded strips
  const studs = mirrorX(unionAll([0, 1, 2].flatMap((i) => [0, 1, 2, 3].map((j) => ellipsoid([0.07 + i * 0.07, 2.02 - j * 0.085, 0.272], [0.018, 0.018, 0.012]))), 0.002));

  // ---- helmet: a skull cap, a brow band, hanging cheek guards, a flared neck guard
  const cap = intersect(ellipsoid([0, 3.5, 0.005], [0.215, 0.245, 0.23]), plane([0, 3.45, 0], [0, -1, 0]), 0.012);
  const cheek = mirrorX(ellipsoid([0.15, 3.31, 0.03], [0.034, 0.12, 0.11]));
  const brow = roundBox([0, 3.57, 0.0], [0.22, 0.022, 0.225], 0.014);
  const neckGuard = intersect(ellipsoid([0, 3.37, -0.22], [0.25, 0.1, 0.16]), plane([0, 3.2, 0], [0, -1, 0]), 0.01);
  const helmet = unionAll([cap, cheek, brow, neckGuard], 0.018);

  // ---- the left-arm shield (scutum): a tall curved plate, a boss and a rim, held at the left side
  const curve = (hx: number, hy: number, hz: number, r: number): Sdf => translate(bendZ(roundBox([0, 0, 0], [hx, hy, hz], r), 0.8), [-0.6, 2.05, 0.2]);
  const plate = curve(0.31, 0.75, 0.03, 0.022);
  const boss = translate(ellipsoid([0, 0, 0], [0.11, 0.11, 0.055]), [-0.6, 2.05, 0.27]);
  const rim = subtract(curve(0.325, 0.765, 0.042, 0.03), curve(0.285, 0.725, 0.06, 0.01), 0);
  const wings = unionAll([-1, 1].flatMap((s) => [ellipsoid([-0.6, 2.05 + s * 0.38, 0.235], [0.16, 0.05, 0.012]), ellipsoid([-0.6, 2.05 + s * 0.26, 0.235], [0.1, 0.04, 0.012])]), 0.01);
  // ---- the gladius on the right hip (behind the arm): a scabbard, a hilt and a pommel
  const scabbard = capsule([0.34, 1.98, -0.2], [0.38, 1.18, -0.24], 0.05, 0.034);
  const hilt = unionAll([capsule([0.34, 2.0, -0.2], [0.34, 2.2, -0.2], 0.03, 0.03), ellipsoid([0.34, 2.24, -0.2], [0.04, 0.035, 0.04]), roundBox([0.34, 1.97, -0.2], [0.08, 0.02, 0.04], 0.01)], 0.01);
  // ---- socks and sandals
  const socks = mirrorX(capsule([0.2, 0.2, 0.0], [0.2, 0.42, -0.01], 0.1, 0.105));
  const sole = mirrorX(roundBox([0.2, 0.03, 0.1], [0.11, 0.03, 0.235], 0.02));
  const strap = mirrorX(unionAll([0.1, 0.2].map((y) => torus([0.2, y, 0.02], 0.11, 0.016)).concat([torus([0.2, 0.62, -0.02], 0.125, 0.016)]), 0.004));

  return [
    { name: 'skin', sdf: body, color: SKIN, rough: 0.6, bias: 0.012 },
    { name: 'tunic', sdf: tunic, color: TUNIC, rough: 0.9 },
    { name: 'cape', sdf: cape, color: CAPE, rough: 0.9 },
    { name: 'armour', sdf: armour, color: STEEL, rough: 0.6, metal: 0.85 },
    { name: 'belt', sdf: unionAll([belt, buckle, straps, scabbard], 0.01), color: LEATHER, rough: 0.7 },
    { name: 'helmet', sdf: helmet, color: STEEL, rough: 0.55, metal: 0.85 },
    { name: 'socks', sdf: socks, color: SOCK, rough: 0.95 },
    { name: 'sandals', sdf: unionAll([sole, strap], 0.01), color: BOOT, rough: 0.8 },
    { name: 'shield', sdf: plate, color: SHIELD, rough: 0.6 },
    { name: 'shieldRim', sdf: unionAll([rim, boss, wings], 0.01), color: SHIELD_TRIM, rough: 0.4, metal: 0.8 },
    { name: 'brass', sdf: unionAll([studs, hilt, mirrorX(ellipsoid([0.52, 3.1, 0.0], [0.022, 0.022, 0.022]))], 0.004), color: BRASS, rough: 0.3, metal: 1 },
  ];
}

/**
 * Mesh a list of sculpted parts into ONE model: the surface is the union of all parts (meshed once, so the pieces share a clean surface); each
 * vertex takes the colour of the part nearest to it; the skin weights come from the bones.
 */
export function sculpt(parts: SculptPart[], bones: Bone[], o: { min: V3; max: V3; cell: number; blend?: number }): SculptModel {
  const all = unionAll(parts.map((p) => p.sdf), o.blend ?? 0.004);
  const m = meshSdf(all, { min: o.min, max: o.max, cell: o.cell });
  const n = m.positions.length / 3, colors = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const x = m.positions[i * 3], y = m.positions[i * 3 + 1], z = m.positions[i * 3 + 2];
    let best = 1e9, c = parts[0].color;
    for (const p of parts) { const d = p.sdf(x, y, z) + (p.bias ?? 0); if (d < best) { best = d; c = p.color; } }
    colors[i * 4] = (c >> 16) & 255; colors[i * 4 + 1] = (c >> 8) & 255; colors[i * 4 + 2] = c & 255; colors[i * 4 + 3] = 255;
  }
  const sk = autoSkin(m.positions, bones);
  const buckets: number[][] = parts.map(() => []);
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = m.indices[t] * 3, b = m.indices[t + 1] * 3, c = m.indices[t + 2] * 3, P = m.positions;
    const x = (P[a] + P[b] + P[c]) / 3, y = (P[a + 1] + P[b + 1] + P[c + 1]) / 3, z = (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
    let best = 1e9, bi = 0;
    for (let i = 0; i < parts.length; i++) { const d = parts[i].sdf(x, y, z) + (parts[i].bias ?? 0); if (d < best) { best = d; bi = i; } }
    buckets[bi].push(m.indices[t], m.indices[t + 1], m.indices[t + 2]);
  }
  const groups = parts.map((p, i) => ({ name: p.name, color: p.color, indices: Uint32Array.from(buckets[i]) })).filter((g) => g.indices.length > 0);
  return { positions: m.positions, normals: m.normals, colors, indices: m.indices, joints: sk.joints, weights: sk.weights, bones, groups };
}

import { placeParts, type ModelDef, type Part, type Vec3 } from './model';

/**
 * Render models for the crash / drive truck. They are authored in TRUCK-LOCAL cells (x 0..12 across, z 0..30 front = +Z,
 * y up from the ground) to match `crashScene()`'s physics lattice, then placed in the world with `placeParts`. The mesh is
 * what you SEE; the physics lattice underneath is invisible nodes and the mesh is skinned onto it (render/softMesh.ts), so
 * detail is not limited by the 0.5 m lattice.
 */
const PAINT = 0xa51a1a;
const CHROME = 0xd8dce0;
const BLACK = 0x15161a;
const ROOT = [{ name: 'root', offset: [0, 0, 0] as Vec3 }];

const paint = (name: string, shape: Part['shape'], size: Vec3, pos: Vec3, extra: Partial<Part> = {}): Part =>
  ({ name, shape, size, pos, joint: 'root', color: PAINT, metal: 0.45, rough: 0.26, pattern: 'camo' as const, ...extra });
const trim = (name: string, shape: Part['shape'], size: Vec3, pos: Vec3, color: number, extra: Partial<Part> = {}): Part =>
  ({ name, shape, size, pos, joint: 'root', color, metal: 0.2, rough: 0.5, ...extra });

export function truckParts(): Part[] {
  // NOTE: pattern 'camo' is reused as "metallic car paint" by the vehicle material in softmesh.wgsl (flake + clear coat).
  const parts: Part[] = [];
  // ---- hood and front end ----
  parts.push(
    paint('hoodTop', 'box', [11.7, 0.55, 9.9], [6, 8.2, 25]),
    paint('hoodLipFront', 'box', [11.7, 1.1, 0.6], [6, 7.8, 29.9]),
    paint('hoodSideL', 'box', [0.5, 4.6, 9.9], [0.3, 5.9, 25]),
    paint('hoodSideR', 'box', [0.5, 4.6, 9.9], [11.7, 5.9, 25]),
    paint('frontPanel', 'box', [11.7, 3.8, 0.5], [6, 5.4, 29.95]),
    trim('grille', 'box', [7.8, 2.6, 0.3], [6, 5.6, 30.25], BLACK, { rough: 0.4, metal: 0.6 }),
  );
  for (let i = 0; i < 4; i++) parts.push(trim(`grilleBar${i}`, 'box', [8.0, 0.22, 0.25], [6, 4.7 + i * 0.62, 30.42], CHROME, { metal: 1, rough: 0.2 }));
  parts.push(
    trim('headlightL', 'sphere', [1.9, 1.7, 0.9], [1.7, 6.4, 30.2], 0xfff4d8, { pattern: 'emissive', rough: 0.1, segments: 12 }),
    trim('headlightR', 'sphere', [1.9, 1.7, 0.9], [10.3, 6.4, 30.2], 0xfff4d8, { pattern: 'emissive', rough: 0.1, segments: 12 }),
    trim('bumperFront', 'capsule', [0.95, 12.6, 1.0], [6, 3.1, 30.45], CHROME, { rot: [0, 0, Math.PI / 2], metal: 1, rough: 0.16, segments: 12 }),
    trim('hoodBadge', 'sphere', [0.8, 0.5, 0.25], [6, 7.6, 30.3], CHROME, { metal: 1, rough: 0.15, segments: 8 }),
  );
  // ---- cab: lower body, glass band, roof, pillars ----
  parts.push(
    paint('cabLower', 'box', [11.8, 4.7, 10.2], [6, 5.65, 15]),
    trim('glass', 'box', [11.55, 4.2, 9.6], [6, 9.9, 15], 0x0c141c, { pattern: 'glass', metal: 0.55, rough: 0.05 }),
    paint('roof', 'box', [11.8, 0.9, 10.6], [6, 12.55, 15]),
    paint('pillarFL', 'box', [0.7, 4.5, 0.7], [0.45, 9.95, 19.7], { rot: [0.3, 0, 0] }),
    paint('pillarFR', 'box', [0.7, 4.5, 0.7], [11.55, 9.95, 19.7], { rot: [0.3, 0, 0] }),
    paint('pillarRL', 'box', [0.7, 4.5, 0.7], [0.45, 9.95, 10.4]),
    paint('pillarRR', 'box', [0.7, 4.5, 0.7], [11.55, 9.95, 10.4]),
    paint('cowl', 'box', [11.8, 0.7, 1.4], [6, 8.5, 19.6]),
    trim('mirrorStalkL', 'box', [1.0, 0.25, 0.25], [-0.5, 9.4, 18.6], BLACK),
    trim('mirrorStalkR', 'box', [1.0, 0.25, 0.25], [12.5, 9.4, 18.6], BLACK),
    trim('mirrorL', 'box', [0.45, 1.5, 1.0], [-1.1, 9.5, 18.6], BLACK, { rough: 0.3 }),
    trim('mirrorR', 'box', [0.45, 1.5, 1.0], [13.1, 9.5, 18.6], BLACK, { rough: 0.3 }),
    trim('seatBase', 'box', [4.2, 1.0, 3.2], [3.2, 4.6, 13.2], 0x2b2f36, { pattern: 'leather', rough: 0.7 }),
    trim('seatBack', 'box', [4.2, 3.2, 0.9], [3.2, 6.6, 11.6], 0x2b2f36, { pattern: 'leather', rough: 0.7 }),
    trim('dash', 'box', [11.0, 1.3, 1.6], [6, 7.9, 18.7], 0x1d2026, { rough: 0.6 }),
  );
  // ---- bed ----
  parts.push(
    paint('bedFloor', 'box', [11.8, 0.6, 10.2], [6, 3.4, 5]),
    paint('bedSideL', 'box', [0.55, 3.9, 10.2], [0.3, 5.4, 5]),
    paint('bedSideR', 'box', [0.55, 3.9, 10.2], [11.7, 5.4, 5]),
    paint('bedFront', 'box', [11.8, 3.9, 0.55], [6, 5.4, 10.1]),
    paint('tailgate', 'box', [11.8, 3.7, 0.55], [6, 5.3, 0.1]),
    trim('bedRailL', 'box', [0.8, 0.45, 10.4], [0.1, 7.5, 5], CHROME, { metal: 0.9, rough: 0.25 }),
    trim('bedRailR', 'box', [0.8, 0.45, 10.4], [11.9, 7.5, 5], CHROME, { metal: 0.9, rough: 0.25 }),
    trim('bumperRear', 'capsule', [0.95, 12.6, 1.0], [6, 3.1, -0.45], CHROME, { rot: [0, 0, Math.PI / 2], metal: 1, rough: 0.16, segments: 12 }),
    trim('tailLightL', 'box', [1.4, 1.1, 0.35], [1.3, 5.7, -0.25], 0xff2a1a, { pattern: 'emissive', rough: 0.3 }),
    trim('tailLightR', 'box', [1.4, 1.1, 0.35], [10.7, 5.7, -0.25], 0xff2a1a, { pattern: 'emissive', rough: 0.3 }),
    trim('plate', 'box', [3.0, 1.2, 0.12], [6, 4.4, -0.35], 0xe9e6da, { rough: 0.4 }),
  );
  // ---- underside ----
  parts.push(trim('underbody', 'box', [10.4, 0.8, 28.5], [6, 2.2, 15], 0x0e0f11, { rough: 0.9 }));
  // ---- wheel arches over the four wheels: arcs whose circumference runs along Z and whose extent runs along X ----
  const arch = (name: string, x: number, zc: number): Part => ({
    name, shape: 'arc', size: [10.6, 2.9, 0.32], bend: 2.4, pos: [x, 3 + 10.6 / 2.4, zc],
    rotMat: [0, 1, 0, 0, 0, 1, 1, 0, 0], joint: 'root', color: PAINT, metal: 0.45, rough: 0.26, pattern: 'camo', segments: 16,
  });
  parts.push(arch('archFL', -0.9, 24), arch('archFR', 12.9, 24), arch('archRL', -0.9, 5), arch('archRR', 12.9, 5));
  // The engine block is an (almost) solid physical lump under the hood; it renders hidden under the hood panel.
  parts.push(trim('engine', 'box', [6, 3.2, 7], [6, 4.6, 24.5], 0x2a2a2a, { rough: 0.8 }));
  // Visual only: trim, lights, glass, interior and fenders are drawn but do not become physics nodes (see voxelize.ts).
  const visual = /^(grille|grilleBar|headlight|hoodBadge|glass|mirror|seat|dash|bedRail|tailLight|plate|arch)/;
  for (const p of parts) if (visual.test(p.name)) p.physics = false;
  return parts;
}

/** The truck body as a model placed in the world (origin = the lattice's truck origin). */
export function truckModel(x0: number, z0: number): ModelDef {
  return { name: 'truck', joints: ROOT, parts: placeParts(truckParts(), [x0, 0, z0]) };
}

/** One wheel (tyre + rim + hub), centred on the origin with its axle along +X. */
export function wheelModel(): ModelDef {
  const rot: Vec3 = [0, 0, -Math.PI / 2];   // lathe axis Y -> world X
  const parts: Part[] = [
    { name: 'tyre', shape: 'lathe', profile: [[2.0, 1.0], [2.8, 1.0], [3.15, 0.82], [3.3, 0.45], [3.3, -0.45], [3.15, -0.82], [2.8, -1.0], [2.0, -1.0]], size: [1, 1, 1], segments: 32, rot, joint: 'root', color: 0x141414, rough: 0.92 },
    { name: 'tread', shape: 'lathe', profile: [[3.3, 0.45], [3.36, 0.3], [3.36, -0.3], [3.3, -0.45]], size: [1, 1, 1], segments: 32, rot, joint: 'root', color: 0x0c0c0c, rough: 0.95 },
    { name: 'rim', shape: 'lathe', profile: [[0, 1.05], [1.9, 1.05], [2.05, 0.9], [2.05, -0.9], [1.9, -1.05], [0, -1.05]], size: [1, 1, 1], segments: 24, rot, joint: 'root', color: 0xc9ced4, metal: 1, rough: 0.22 },
    { name: 'hubcap', shape: 'lathe', profile: [[0, 1.3], [0.55, 1.28], [0.8, 1.1], [0.8, 1.0]], size: [1, 1, 1], segments: 16, rot, joint: 'root', color: 0x9aa0a8, metal: 1, rough: 0.3 },
    { name: 'hubcapIn', shape: 'lathe', profile: [[0, -1.3], [0.8, -1.0], [0.8, -1.1], [0.55, -1.28]], size: [1, 1, 1], segments: 16, rot, joint: 'root', color: 0x9aa0a8, metal: 1, rough: 0.3 },
  ];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    parts.push({ name: `lug${i}`, shape: 'cylinder', size: [0.22, 0.3, 0.22], segments: 6, pos: [1.08, Math.cos(a) * 1.25, Math.sin(a) * 1.25], rot: [0, 0, -Math.PI / 2], joint: 'root', color: 0xbfc4ca, metal: 1, rough: 0.25 });
  }
  return { name: 'wheel', joints: ROOT, parts };
}
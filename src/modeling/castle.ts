import { placeParts, type ModelDef, type Part, type Vec3 } from './model';
import type { Voxels } from '../physics/structures';

/**
 * The castle as an authored mesh (stone courses are a procedural pattern evaluated in REST space, so they ride the deformation).
 * It matches the physics lattice built by `structures.ts` (same footprint, wall height and tower size) and is skinned onto it,
 * so what you see breaks where the physics breaks. Battlements, tower roofs, arrow slits and the string course are visual only.
 */
export function castleModel(L: Voxels['layout']): ModelDef {
  const { cx, cz, L: half, H, t, ts, towerH } = L;
  const x0 = cx - half, x1 = cx + half, z0 = cz - half, z1 = cz + half;
  const STONE = 0x8a7f6c;
  const stone = (name: string, size: Vec3, pos: Vec3, extra: Partial<Part> = {}): Part =>
    ({ name, shape: 'box', size, pos, joint: 'root', color: STONE, pattern: 'stone', rough: 0.93, ...extra });
  const parts: Part[] = [];
  const TESS = 2;
  // curtain walls (between the towers) and towers, each tessellated so local damage deforms local triangles
  parts.push(
    stone('wallFront', [2 * half, H, t], [cx, H / 2, z0 + t / 2], { tess: TESS }),
    stone('wallBack', [2 * half, H, t], [cx, H / 2, z1 - t / 2], { tess: TESS }),
    stone('wallLeft', [t, H, 2 * half - 2 * t], [x0 + t / 2, H / 2, cz], { tess: TESS }),
    stone('wallRight', [t, H, 2 * half - 2 * t], [x1 - t / 2, H / 2, cz], { tess: TESS }),
  );
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const tx = sx < 0 ? x0 + ts / 2 - 0.15 : x1 - ts / 2 + 0.15;
    const tz = sz < 0 ? z0 + ts / 2 - 0.15 : z1 - ts / 2 + 0.15;
    parts.push(stone(`tower${sx}${sz}`, [ts + 0.3, towerH, ts + 0.3], [tx, towerH / 2, tz], { tess: TESS }));
    // battlement ring around the tower top
    for (let k = 0; k < ts; k += 3) {
      for (const s of [-1, 1]) {
        parts.push(stone(`tm${sx}${sz}a${k}${s}`, [2, 2, 1.2], [tx - ts / 2 + 1.2 + k, towerH + 1, tz + s * (ts / 2 - 0.5)]));
        parts.push(stone(`tm${sx}${sz}b${k}${s}`, [1.2, 2, 2], [tx + s * (ts / 2 - 0.5), towerH + 1, tz - ts / 2 + 1.2 + k]));
      }
    }
    parts.push({ name: `roof${sx}${sz}`, shape: 'cone', size: [ts * 0.95, 8, ts * 0.95], pos: [tx, towerH + 2 + 4, tz], joint: 'root', color: 0x7a3b2a, rough: 0.8, segments: 12, pattern: 'none' });
    // arrow slits on the two outward faces of the tower
    for (const y of [towerH * 0.4, towerH * 0.75]) {
      parts.push({ name: `slitA${sx}${sz}${y}`, shape: 'box', size: [0.5, 3, 0.4], pos: [tx, y, tz + sz * (ts / 2 + 0.05)], joint: 'root', color: 0x0c0c0e, rough: 0.9 });
      parts.push({ name: `slitB${sx}${sz}${y}`, shape: 'box', size: [0.4, 3, 0.5], pos: [tx + sx * (ts / 2 + 0.05), y, tz], joint: 'root', color: 0x0c0c0e, rough: 0.9 });
    }
  }
  // battlements along the curtain walls: outer and inner rows
  for (let x = x0 + ts + 1.5; x < x1 - ts - 1; x += 4) {
    parts.push(stone(`mf${x}o`, [2.4, 2.2, 1.2], [x, H + 1.1, z0 + 0.6]), stone(`mf${x}i`, [2.4, 2.2, 1.2], [x, H + 1.1, z0 + t - 0.6]));
    parts.push(stone(`mb${x}o`, [2.4, 2.2, 1.2], [x, H + 1.1, z1 - 0.6]), stone(`mb${x}i`, [2.4, 2.2, 1.2], [x, H + 1.1, z1 - t + 0.6]));
  }
  for (let z = z0 + ts + 1.5; z < z1 - ts - 1; z += 4) {
    parts.push(stone(`ml${z}o`, [1.2, 2.2, 2.4], [x0 + 0.6, H + 1.1, z]), stone(`ml${z}i`, [1.2, 2.2, 2.4], [x0 + t - 0.6, H + 1.1, z]));
    parts.push(stone(`mr${z}o`, [1.2, 2.2, 2.4], [x1 - 0.6, H + 1.1, z]), stone(`mr${z}i`, [1.2, 2.2, 2.4], [x1 - t + 0.6, H + 1.1, z]));
  }
  // string course (a slightly proud band) and arrow slits on the front wall
  parts.push(stone('course', [2 * half - 2 * ts + 0.2, 0.7, t + 0.5], [cx, H * 0.62, z0 + t / 2 - 0.1], { tess: TESS }));
  for (let x = x0 + ts + 4; x < x1 - ts - 3; x += 9) {
    parts.push({ name: `slit${x}`, shape: 'box', size: [0.5, 3.4, 0.4], pos: [x, H * 0.5, z0 - 0.05], joint: 'root', color: 0x0c0c0e, rough: 0.9 });
  }
  return { name: 'castle', joints: [{ name: 'root', offset: [0, 0, 0] as Vec3 }], parts: placeParts(parts, [0, 0, 0]) };
}
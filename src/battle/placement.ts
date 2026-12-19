import type { Voxels } from '../physics/structures';

export interface Post {
  x: number; y: number; z: number;
  /** Heading (radians, 0 = +Z) facing away from the castle centre. */
  heading: number;
}

/**
 * Where defenders stand on a castle built by physics/structures.ts: along the middle of each curtain wall and on
 * the tower tops, facing outwards. `front` (-Z wall, where the army arrives) is filled fully, other sides sparsely.
 * `max` caps the total (front wall and towers are kept first).
 */
export function battlementPosts(layout: Voxels['layout'], max: number, spacing = 1.7): Post[] {
  const { cx, cz, L, H, t, ts, towerH } = layout;
  const out: Post[] = [];
  const mid = t / 2;
  const edge = (side: 'front' | 'back' | 'left' | 'right', keepEvery: number) => {
    let k = 0;
    for (let a = -L + ts + 1; a < L - ts - 1; a += spacing) {
      if (k++ % keepEvery !== 0) continue;
      for (const depth of t >= 6 ? [mid - 1.2, mid + 1.2] : [mid]) {
        if (side === 'front') out.push({ x: cx + a, y: H, z: cz - L + depth, heading: Math.PI });
        else if (side === 'back') out.push({ x: cx + a, y: H, z: cz + L - depth, heading: 0 });
        else if (side === 'left') out.push({ x: cx - L + depth, y: H, z: cz + a, heading: -Math.PI / 2 });
        else out.push({ x: cx + L - depth, y: H, z: cz + a, heading: Math.PI / 2 });
      }
    }
  };
  // Tower roofs: a loose grid, capped per tower (front towers get more, they face the army).
  const towers: Post[] = [];
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const x0 = cx + sx * L - (sx > 0 ? ts : 0);
    const z0 = cz + sz * L - (sz > 0 ? ts : 0);
    const cap = sz < 0 ? 24 : 9;
    let n = 0;
    for (let i = 1.4; i < ts - 0.8 && n < cap; i += spacing * 1.5) for (let j = 1.4; j < ts - 0.8 && n < cap; j += spacing * 1.5) {
      towers.push({ x: x0 + i, y: towerH, z: z0 + j, heading: Math.atan2(sx, sz) });
      n++;
    }
  }
  edge('front', 1);
  edge('left', 3);
  edge('right', 3);
  edge('back', 4);
  return [...out.slice(0, Math.max(0, max - towers.length)), ...towers].slice(0, max);
}
import { LowPoly, ringPoints } from './lowpoly';
import type { JointDef, ModelDef, Vec3 } from './model';

/**
 * A low-poly tree grown from a seed, the worked example of WELDED BRANCHES (`LowPoly.branch`): the trunk is a loft; each branch is cut out of the trunk's
 * surface and grows from it (its first ring IS the border of the hole); sub-branches grow out of the branches the same way; foliage is faceted blobs at the tips.
 * Same seed, same tree; different seeds give different trees (height, lean, how many branches, where they go, how thick the crown is). Part names start with
 * the material they want: `bark`, `leaf`. 1 unit = 0.5 m.
 */
export const TREE_JOINTS: JointDef[] = [{ name: 'root', offset: [0, 0, 0] }];

export interface TreeParams {
  seed?: number;
  /** Trunk height in cells (default 9 = 4.5 m). */
  height?: number;
  /** Trunk radius at the foot in cells. */
  trunk?: number;
  /** Number of main branches. */
  branches?: number;
  /** Foliage size multiplier. */
  leaf?: number;
  /** Base foliage colour (0xRRGGBB); each blob varies a little. */
  leafColor?: number;
}

const rng = (seed: number) => {            // mulberry32
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
};
const tint = (c: number, f: number) => { const ch = (s: number) => Math.max(0, Math.min(255, Math.round(((c >> s) & 255) * f))); return (ch(16) << 16) | (ch(8) << 8) | ch(0); };

export function lowPolyTree(o: TreeParams = {}): ModelDef {
  const r = rng(o.seed ?? 1), H = o.height ?? 7 + r() * 4, R0 = o.trunk ?? 0.3 + r() * 0.1, leaf = o.leaf ?? 1, leafColor = o.leafColor ?? 0x4d8a2e;
  const m = new LowPoly(TREE_JOINTS);
  const N = 10, step = 0.45, K = Math.floor(H / step) + 1;
  const lean = (r() - 0.5) * 0.8, lean2 = (r() - 0.5) * 0.8;

  // ---- trunk: rings that taper, flare at the foot and drift a little
  const trunk = Array.from({ length: K }, (_, k) => {
    const t = k / (K - 1), y = t * H;
    const rad = 0.09 + (R0 - 0.09) * Math.pow(1 - t, 1.3) + R0 * 0.5 * Math.exp(-y * 3.2) + (r() - 0.5) * 0.015;
    return ringPoints({ y, w: rad, d: rad * (0.95 + r() * 0.1), x: lean * t * t * H * 0.25, z: lean2 * t * t * H * 0.25 }, N);
  });
  const trunkPart = m.rings('bark.trunk', 'root', trunk, { color: 0x6b4a31, rough: 0.95, smooth: true, creaseAngle: 50 });

  const blob = (c: Vec3, rx: number, ry: number, name: string, color: number) => {
    const rz = rx * (0.85 + r() * 0.3);
    const secs = [0.12, 0.3, 0.5, 0.7, 0.88].map((u) => { const a = u * Math.PI; return { y: c[1] + ry * Math.cos(a), w: Math.max(0.06, rx * Math.sin(a)), d: Math.max(0.06, rz * Math.sin(a)), x: c[0], z: c[2] }; });
    m.loft(name, 'root', secs, { color, rough: 0.9, n: 8, offset: r() * 0.5 });
  };

  // ---- branches: welded to the trunk, curving up; each may carry sub-branches; foliage at the tips
  let blobs = 0;
  // foliage is a few overlapping blobs around a point (more natural than one lollipop)
  const cluster = (c: Vec3, s: number) => {
    const nb = 2 + Math.floor(r() * 2);
    for (let q = 0; q < nb; q++) blob([c[0] + (r() - 0.5) * s * 1.1, c[1] + 0.2 * s + (r() - 0.3) * s * 0.7, c[2] + (r() - 0.5) * s * 1.1], (0.65 + r() * 0.4) * s, (0.5 + r() * 0.3) * s, 'leaf.blob' + blobs++, tint(leafColor, 0.78 + r() * 0.45));
  };
  const used: { k: number; i: number }[] = [];
  const count = o.branches ?? 5 + Math.floor(r() * 4);
  for (let b = 0; b < count; b++) {
    const t = 0.32 + 0.55 * ((b + r() * 0.5) / count);
    const k0 = Math.min(K - 4, Math.max(1, Math.round(t * (K - 1)))), i0 = Math.floor(((b * 2.399 + r() * 0.8) / (2 * Math.PI)) * N * 1.0) % N;
    if (used.some((u) => Math.abs(u.k - k0) < 3 && Math.min((u.i - i0 + N) % N, (i0 - u.i + N) % N) < 3)) continue;
    used.push({ k: k0, i: i0 });
    const L = (1.2 + r() * 0.8) * (1.55 - t) * 1.4;
    const sections = [1, 2, 3, 4, 5].map((j) => { const f = j / 5; return { dist: L * f, scale: 0.6 * (1 - 0.72 * f) + 0.06, round: j === 1 ? 0.6 : 1, shift: [0, 0.5 * L * f * f, 0] as Vec3 }; });
    const br = m.branch(trunkPart, trunk, { name: 'bark.branch', k: [k0, k0 + 2], i: [i0, i0 + 2], lift: 0.5, sections, color: tint(0x6b4a31, 0.9 + r() * 0.2), rough: 0.95, smooth: true, creaseAngle: 50 });
    const tip = br.rings[br.rings.length - 1], tc: Vec3 = [0, 1, 2].map((c) => tip.reduce((s, q) => s + q[c], 0) / tip.length) as Vec3;
    // sub-branches from the branch's own surface (its rings 1..4, points round the 8-point border)
    let subs = 0;
    for (const [sk, si] of [[1, 0], [3, 4]] as [number, number][]) {
      if (r() < 0.25) continue;
      const L2 = L * (0.45 + r() * 0.2);
      const secs = [1, 2, 3, 4].map((j) => { const f = j / 4; return { dist: L2 * f, scale: 0.7 * (1 - 0.7 * f) + 0.08, round: 1, shift: [0, 0.55 * L2 * f * f, 0] as Vec3 }; });
      const sub = m.branch(br.part, br.rings, { name: 'bark.twig', k: [sk, sk + 2], i: [si, si + 2], lift: 1.1, sections: secs, color: tint(0x6b4a31, 0.85 + r() * 0.2), rough: 0.95, smooth: true, creaseAngle: 50 });
      const st = sub.rings[sub.rings.length - 1], sc: Vec3 = [0, 1, 2].map((c) => st.reduce((s, q) => s + q[c], 0) / st.length) as Vec3;
      cluster(sc, 0.8 * leaf);
      subs++;
    }
    if (subs < 2 || r() < 0.6) cluster(tc, 1.0 * leaf);
  }
  const top = trunk[K - 1], topC: Vec3 = [0, 1, 2].map((c) => top.reduce((s, q) => s + q[c], 0) / top.length) as Vec3;
  blob([topC[0], topC[1] + 0.6 * leaf, topC[2]], 1.6 * leaf, 1.15 * leaf, 'leaf.crown', tint(leafColor, 1.05));
  cluster([topC[0], topC[1] - 0.6 * leaf, topC[2]], 1.4 * leaf);
  return { name: 'lowpoly tree', joints: TREE_JOINTS, parts: m.parts };
}

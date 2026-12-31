import type { GeometryData } from '../render/geometry';
import { hash2, rng } from './noise';

/**
 * A TREE GENERATOR: grows a tree from a seed and a species. The skeleton is a recursive branching process (a trunk, then levels of branches that leave it at
 * a golden-angle roll, at an angle from the parent, shorter and thinner, bending under random wobble and a tropism that lifts or droops them); the mesh is
 * tapered tubes along those paths and the foliage is CARDS: small quads carrying a procedural alpha-cut sprig (see `leafTexture`) scattered along the finest
 * twigs, oriented outwards, coloured per card, shaded darker towards the middle of the crown (a cheap occlusion that gives the canopy its depth) and lit with
 * normals blended towards the crown's outward direction, so a whole crown shades like one soft volume instead of a pile of flat cards.
 * Pure geometry (no GPU): `generateTree` runs in Node. Units are cells (0.5 m). Render it with a bark material and a leaf material that has `alphaCutoff`.
 */
export interface TreeLevel {
  /** Children per parent branch. */
  count: [number, number];
  /** Where along the parent they start (0..1). */
  start: number;
  /** Angle from the parent's direction (degrees). */
  angle: [number, number];
  /** Child length as a fraction of the parent's length. */
  length: [number, number];
  /** Child radius as a fraction of the parent's radius where it leaves. */
  radius: number;
  /** Tropism: positive turns growth upwards (per unit length), negative droops. */
  up: number;
  /** Random bending per segment (radians). */
  wobble: number;
  segments: number;
  sides: number;
}

export interface TreeSpecies {
  name: string;
  /** Total height range (cells). */
  height: [number, number];
  /** Trunk length as a fraction of the height. */
  trunkLength: number;
  /** Trunk base radius as a fraction of the height. */
  trunkRadius: number;
  /** Radius at the tip of a branch / its radius at the base. */
  taper: number;
  /** Lean of the trunk (radians) and its random bend per segment. */
  lean: number;
  trunkWobble: number;
  levels: TreeLevel[];
  /** Length multiplier of first-level branches by where they leave the trunk (0 = trunk base, 1 = tip). */
  crown: (t: number) => number;
  leaf: {
    kind: 'leaf' | 'needle';
    /** Card size (cells), width of the sprig. */
    size: [number, number];
    /** Cards per unit length of the finest twigs. */
    density: number;
    /** sRGB colours picked per card. */
    colors: number[];
    /** 0..1: how much the lighting normal follows the crown's outward direction instead of the card's own. */
    clump: number;
    /** How much the twig tips droop the cards (0 = they follow the twig). */
    hang: number;
  };
  /** Bark tint range (sRGB hex pair, mixed per vertex in streaks). It MULTIPLIES the bark texture (`barkTextures`), so use light tints: the texture carries the darkness. */
  bark: [number, number];
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };
type V3 = [number, number, number];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const hexRgb = (c: number): V3 => [(c >> 16) & 255, (c >> 8) & 255, c & 255];

/** The species that ship. Heights are in cells (0.5 m): an oak of 36 cells is 18 m. */
export const TREE_SPECIES: Record<string, TreeSpecies> = {
  /** A broad-crowned broadleaf (oak / beech): a short thick trunk, big spreading limbs, dense rounded foliage: the trees of a hedgerow or a forest edge. */
  oak: {
    name: 'oak', height: [30, 44], trunkLength: 0.42, trunkRadius: 0.05, taper: 0.5, lean: 0.06, trunkWobble: 0.07,
    levels: [
      { count: [10, 14], start: 0.5, angle: [38, 62], length: [0.9, 1.25], radius: 0.7, up: 0.03, wobble: 0.14, segments: 5, sides: 6 },
      { count: [6, 9], start: 0.22, angle: [32, 66], length: [0.5, 0.72], radius: 0.6, up: 0.02, wobble: 0.2, segments: 4, sides: 5 },
      { count: [9, 13], start: 0.18, angle: [30, 70], length: [0.42, 0.62], radius: 0.6, up: -0.005, wobble: 0.25, segments: 3, sides: 4 },
    ],
    crown: (t) => Math.sin(Math.PI * smooth((t - 0.38) / 0.62)) * 0.75 + 0.35,
    leaf: { kind: 'leaf', size: [1.1, 1.7], density: 2.6, colors: [0xd0ecb0, 0xb8dc98, 0xa0cc80, 0xe4f4b8, 0x90bc70, 0xc4e0a0], clump: 0.88, hang: 0.25 },
    bark: [0xa89684, 0xc8b8a2],
  },
  /** A slim birch: a pale straight trunk, thin drooping branches, small bright leaves. */
  birch: {
    name: 'birch', height: [26, 38], trunkLength: 0.7, trunkRadius: 0.016, taper: 0.4, lean: 0.07, trunkWobble: 0.05,
    levels: [
      { count: [16, 22], start: 0.3, angle: [30, 56], length: [0.5, 0.85], radius: 0.4, up: -0.02, wobble: 0.12, segments: 4, sides: 4 },
      { count: [6, 9], start: 0.2, angle: [30, 64], length: [0.45, 0.65], radius: 0.55, up: -0.07, wobble: 0.2, segments: 3, sides: 3 },
    ],
    crown: (t) => Math.sin(Math.PI * smooth((t - 0.2) / 0.8)) * 0.6 + 0.4,
    leaf: { kind: 'leaf', size: [0.9, 1.35], density: 3.0, colors: [0xe8f4b8, 0xd8ec9a, 0xf0f8c8, 0xc4e090], clump: 0.6, hang: 0.5 },
    bark: [0xf2f0ea, 0xffffff],
  },
  /** A spruce: a straight trunk with whorls of drooping boughs in a cone, dark needles. */
  spruce: {
    name: 'spruce', height: [34, 52], trunkLength: 0.96, trunkRadius: 0.022, taper: 0.1, lean: 0.01, trunkWobble: 0.01,
    levels: [
      { count: [38, 52], start: 0.16, angle: [74, 96], length: [0.7, 1.0], radius: 0.22, up: -0.02, wobble: 0.05, segments: 4, sides: 4 },
      { count: [10, 14], start: 0.1, angle: [52, 70], length: [0.22, 0.36], radius: 0.4, up: -0.04, wobble: 0.08, segments: 2, sides: 3 },
    ],
    crown: (t) => Math.pow(Math.max(0, 1 - t), 0.9) * 0.8 + 0.03,
    leaf: { kind: 'needle', size: [1.5, 2.2], density: 2.6, colors: [0x78a688, 0x6a9a7c, 0x84b090, 0x5e8e70], clump: 0.55, hang: 0.55 },
    bark: [0x9a8670, 0xbaa68e],
  },
  /** A pine: a long bare trunk with a flat, irregular crown of horizontal limbs and tufted needles. */
  pine: {
    name: 'pine', height: [32, 48], trunkLength: 0.8, trunkRadius: 0.024, taper: 0.3, lean: 0.05, trunkWobble: 0.06,
    levels: [
      { count: [10, 14], start: 0.62, angle: [55, 85], length: [0.35, 0.65], radius: 0.4, up: 0.02, wobble: 0.14, segments: 4, sides: 4 },
      { count: [6, 9], start: 0.35, angle: [30, 60], length: [0.3, 0.5], radius: 0.5, up: 0.04, wobble: 0.2, segments: 3, sides: 3 },
    ],
    crown: (t) => 0.4 + 0.6 * Math.sin(Math.PI * smooth((t - 0.6) / 0.4)),
    leaf: { kind: 'needle', size: [1.6, 2.2], density: 2.2, colors: [0x9cc080, 0x8cb070, 0xa8c88a], clump: 0.7, hang: 0.3 },
    bark: [0xc08a64, 0xdca07a],
  },
};

export interface TreeOptions {
  /** 0 = full detail; 1 and 2 halve the tube sides / segments and the card count (cards grow to cover) for distant trees; 3 = a BLOB tree for a far forest: the trunk and the crown as a handful of lumpy, vertex-coloured, soft-lit blobs (about 600 triangles, no texture needed). */
  lod?: 0 | 1 | 2 | 3;
  /**
   * CONIFERS ONLY (needle species): each bough is one drooping strip carrying a whole spray of needles instead of hundreds of small cards on twig tubes: about a tenth of the
   * triangles and a fuller shape close up. Give the leaves `leafTexture('frond')` and `translucency`.
   */
  fronds?: boolean;
  /** Multiply the whole tree (default 1). */
  scale?: number;
}

export interface TreeGeometry {
  trunk: GeometryData;
  leaves: GeometryData;
  /** Total height (cells) and the radius of the crown. */
  height: number;
  crownRadius: number;
  crownCentre: [number, number, number];
  triangles: number;
}

interface Branch { pts: V3[]; r: number[]; level: number; len: number; leafy: boolean }

/** The height of every species/seed/scale at full detail, so the cheaper LODs can be scaled to the same height (they grow fewer branches and come out shorter and narrower otherwise). */
const fullHeights = new Map<string, number>();

/** Grow a tree. The same species and seed always give the same tree. */
export function generateTree(species: TreeSpecies | string, seed: number, o: TreeOptions = {}): TreeGeometry {
  const sp = typeof species === 'string' ? TREE_SPECIES[species] : species;
  if (!sp) throw new Error('generateTree: unknown species ' + species + ' (have ' + Object.keys(TREE_SPECIES).join(', ') + ')');
  const fronds = !!o.fronds && sp.leaf.kind === 'needle';
  const rnd = rng(seed * 7919 + 13), lod = o.lod ?? 0, sc = o.scale ?? 1;       // lod 3 grows like lod 2 (the blobs are made from its twig points)
  const H = lerp(sp.height[0], sp.height[1], rnd()) * sc;
  const branches: Branch[] = [];
  const golden = 2.399963;

  const grow = (origin: V3, dir0: V3, length: number, r0: number, level: number, wobble: number, up: number, segs: number): Branch => {
    const n = Math.max(2, lod === 0 ? segs : Math.ceil(segs / 2)), step = length / n;
    const pts: V3[] = [origin], r: number[] = [r0];
    let d = dir0, p = origin;
    for (let i = 0; i < n; i++) {
      d = norm(add(d, [(rnd() - 0.5) * 2 * wobble, (rnd() - 0.5) * wobble + up * step * 0.5, (rnd() - 0.5) * 2 * wobble]));
      p = add(p, mul(d, step));
      pts.push(p);
      const t = (i + 1) / n;
      r.push(r0 * (1 - (1 - sp.taper) * Math.pow(t, 0.85)));
    }
    const b: Branch = { pts, r, level, len: length, leafy: level >= sp.levels.length };
    branches.push(b);
    return b;
  };

  const spawn = (parent: Branch, level: number) => {
    const spec = sp.levels[level];
    if (!spec || (fronds && level >= 1)) return;                // fronds stand in for the finest twigs
    // a species with few limbs (a pine) needs more of them when the strips are all the foliage there is
    const more = fronds ? Math.max(1.3, 30 / ((spec.count[0] + spec.count[1]) / 2)) : 1;
    const n = Math.round(lerp(spec.count[0], spec.count[1], rnd()) * more * (lod === 0 ? 1 : lod === 1 ? 0.6 : 0.4));
    let roll = rnd() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const t = spec.start + (1 - spec.start) * ((i + rnd() * 0.9) / Math.max(1, n));
      const f = t * (parent.pts.length - 1), k = Math.min(parent.pts.length - 2, Math.floor(f)), u = f - k;
      const pos = add(parent.pts[k], mul(sub(parent.pts[k + 1], parent.pts[k]), u));
      const pr = lerp(parent.r[k], parent.r[k + 1], u), pd = norm(sub(parent.pts[k + 1], parent.pts[k]));
      const helper: V3 = Math.abs(pd[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const e1 = norm(cross(pd, helper)), e2 = cross(pd, e1);
      roll += golden + (rnd() - 0.5) * 0.7;
      const th = (lerp(spec.angle[0], spec.angle[1], rnd()) * Math.PI) / 180;
      const dir = norm(add(mul(pd, Math.cos(th)), mul(add(mul(e1, Math.cos(roll)), mul(e2, Math.sin(roll))), Math.sin(th))));
      let len = parent.len * lerp(spec.length[0], spec.length[1], rnd());
      if (level === 0) len = H * lerp(spec.length[0], spec.length[1], rnd()) * sp.crown(t) * 0.55;
      else len *= 1 - 0.45 * t;
      const child = grow(pos, dir, Math.max(0.6, len), Math.min(pr * spec.radius, pr * 0.9), level + 1, spec.wobble, spec.up, spec.segments);
      spawn(child, level + 1);
    }
  };

  // the trunk (level 0): leans a little, wobbles, tapers
  const trunkLen = H * sp.trunkLength, r0 = H * sp.trunkRadius;
  const lean = sp.lean * (rnd() - 0.5) * 2, leanDir = rnd() * Math.PI * 2;
  const trunk = grow([0, -r0 * 0.4, 0], norm([Math.sin(lean) * Math.cos(leanDir), 1, Math.sin(lean) * Math.sin(leanDir)]), trunkLen + r0 * 0.4, r0, 0, sp.trunkWobble, 0.002, 8);
  spawn(trunk, 0);

  // ---- tubes
  const pos: number[] = [], nrm: number[] = [], col: number[] = [], uv: number[] = [], idx: number[] = [];
  const barkA = hexRgb(sp.bark[0]), barkB = hexRgb(sp.bark[1]);
  for (const b of branches) {
    if (lod === 3 && b.level >= 1) continue;                   // a far tree is a trunk, its main limbs and blobs
    if (lod === 1 && b.level >= sp.levels.length) continue;                    // at 72 to 170 cells the finest twigs are not worth a tube: the cards that sit on them are drawn
    if (lod === 2 && b.level >= Math.max(2, sp.levels.length - 1)) continue;   // a mid-distance tree draws no twig tubes, only the cards that sit on them
    const sides = Math.max(3, Math.round((sp.levels[Math.max(0, b.level - 1)]?.sides ?? 7) * (b.level === 0 ? 1.4 : 1) * (lod === 0 ? 1 : lod === 1 ? 0.7 : 0.5)));
    let nrmFrame: V3 = Math.abs(b.pts[1][1] - b.pts[0][1]) < 0.9 * Math.hypot(...sub(b.pts[1], b.pts[0])) ? [0, 1, 0] : [1, 0, 0];
    const base = pos.length / 3;
    let lenAcc = 0, prevRad = b.r[0];
    for (let i = 0; i < b.pts.length; i++) {
      const t = norm(sub(b.pts[Math.min(b.pts.length - 1, i + 1)], b.pts[Math.max(0, i - 1)]));
      let nf = sub(nrmFrame, mul(t, dot(nrmFrame, t)));
      if (Math.hypot(...nf) < 1e-4) nf = cross(t, [0, 0, 1]);
      nf = norm(nf); nrmFrame = nf;
      const bf = cross(t, nf);
      // the trunk flares into roots at the base
      let rad = b.r[i];
      if (b.level === 0) { const q = i / (b.pts.length - 1); rad *= 1 + 0.9 * Math.pow(Math.max(0, 1 - q / 0.12), 2); }
      if (b.level >= 1) rad = Math.max(rad, 0.03 * Math.min(1, sc + 0.4));      // a bough or twig never thins below about 6 cm across: tapering to nothing left the needle fans on the outer boughs hanging on an invisible stick (they read as floating)
      // the texture runs along the SURFACE: on the flare the radius grows fast, so count that too (else the grain turns sideways)
      if (i > 0) lenAcc += Math.hypot(Math.hypot(...sub(b.pts[i], b.pts[i - 1])), rad - prevRad);
      prevRad = rad;
      const shade = 0.78 + 0.22 * hash2(Math.round(b.pts[i][0] * 7), Math.round(b.pts[i][1] * 7), seed);
      const mixv = hash2(base + i, b.level, seed);
      for (let s = 0; s <= sides; s++) {
        const a = (s / sides) * Math.PI * 2, cx = Math.cos(a), sy = Math.sin(a);
        const nx = nf[0] * cx + bf[0] * sy, ny = nf[1] * cx + bf[1] * sy, nz = nf[2] * cx + bf[2] * sy;
        pos.push(b.pts[i][0] + nx * rad, b.pts[i][1] + ny * rad, b.pts[i][2] + nz * rad);
        nrm.push(nx, ny, nz);
        // bark colour: mixed between the two tones in vertical streaks, darker in the furrows (every other column)
        const streak = hash2(s * 3 + b.level * 11, Math.floor(lenAcc * 0.8), seed);
        const m = Math.min(1, Math.max(0, 0.5 * mixv + 0.7 * streak)) * (s % 2 ? 0.85 : 1.0) * shade;
        col.push(lerp(barkA[0], barkB[0], m) * shade, lerp(barkA[1], barkB[1], m) * shade, lerp(barkA[2], barkB[2], m) * shade, 255);
        uv.push((s / sides) * Math.max(1, Math.round(rad * 2.5)), lenAcc * 0.35);
      }
    }
    const ring = sides + 1;
    for (let i = 0; i + 1 < b.pts.length; i++) for (let s = 0; s < sides; s++) {
      const a = base + i * ring + s, c = a + ring;
      idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  const trunkData: GeometryData = { positions: pos, normals: nrm, colors: col, uvs: uv, indices: idx };

  // ---- the crown: where the leaves are
  let cx = 0, cy = 0, cz = 0, cn = 0, top = 0;
  for (const b of branches) if (b.level >= 1) for (const p of b.pts) { cx += p[0]; cy += p[1]; cz += p[2]; cn++; top = Math.max(top, p[1]); }
  const centre: V3 = cn ? [cx / cn, cy / cn, cz / cn] : [0, H * 0.7, 0];
  let crownR = 1;
  for (const b of branches) for (const p of b.pts) crownR = Math.max(crownR, Math.hypot(p[0] - centre[0], (p[1] - centre[1]) * 0.8, p[2] - centre[2]));

  const lp: number[] = [], ln: number[] = [], lc: number[] = [], lu: number[] = [], li: number[] = [];
  // the cheaper LODs keep the CANOPY: fewer cards but bigger, and enough of them that the crown covers as much of the sky as the full tree does (the leaf area at LOD 1 and 2 was 28% and 11% of LOD 0: distant trees looked thin)
  const cardScale = lod === 0 ? 1 : lod === 1 ? 1.35 : lod === 2 ? 2.6 : 1.6, densityK = lod === 0 ? 1 : lod === 1 ? 0.7 : lod === 2 ? 0.22 : 0.25;
  const palette = sp.leaf.colors.map(hexRgb);
  const addCard = (p: V3, axis: V3, size: number) => {
    const out = norm(sub(p, centre));
    // the card's long axis runs along the twig, tilted outwards, and (a little) hangs; its normal faces out of the crown
    let y = norm(add(add(mul(axis, 1 - sp.leaf.hang * 0.5), mul(out, 0.5)), [rnd() * 0.5 - 0.25, -sp.leaf.hang * 0.45, rnd() * 0.5 - 0.25]));
    let nCard = norm(add(mul(out, 0.8), [rnd() - 0.5, rnd() * 0.6, rnd() - 0.5]));
    let x = cross(y, nCard);
    if (Math.hypot(...x) < 1e-3) x = cross(y, [1, 0, 0]);
    x = norm(x);
    nCard = norm(cross(x, y));
    if (dot(nCard, out) < 0) nCard = mul(nCard, -1);
    const w = size * (0.75 + rnd() * 0.5) * cardScale, h = size * (0.9 + rnd() * 0.4) * cardScale;
    const dist = Math.hypot(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]) / crownR;
    const ao = 0.62 + 0.38 * smooth(dist * 1.05 + (rnd() - 0.5) * 0.2);            // darker towards the middle of the crown
    const c = palette[Math.floor(rnd() * palette.length)];
    const k = (0.8 + rnd() * 0.4) * ao;
    const light = norm(add(mul(nCard, 1 - sp.leaf.clump), mul(out, sp.leaf.clump)));
    const base = lp.length / 3;
    const corners: [number, number, number, number][] = [[-0.5, 0, 0, 1], [0.5, 0, 1, 1], [0.5, 1, 1, 0], [-0.5, 1, 0, 0]];
    for (const [cxn, cyn, u, v] of corners) {
      lp.push(p[0] + x[0] * w * cxn + y[0] * h * cyn, p[1] + x[1] * w * cxn + y[1] * h * cyn, p[2] + x[2] * w * cxn + y[2] * h * cyn);
      ln.push(light[0], light[1], light[2]);
      lc.push(Math.min(255, c[0] * k), Math.min(255, c[1] * k), Math.min(255, c[2] * k), 255);
      lu.push(u, v);
    }
    li.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const size0 = lerp(sp.leaf.size[0], sp.leaf.size[1], 0.5);
  // FRONDS: along each bough a strip with a raised middle (seen from above and below) and a hanging strip under it (seen from the side)
  const addFrond = (b: Branch) => {
    const tip = b.pts[b.pts.length - 1], before = b.pts[b.pts.length - 2];
    const path = [...b.pts, add(tip, mul(norm(sub(tip, before)), b.len * 0.14))];
    const c = palette[Math.floor(rnd() * palette.length)], tone = 0.82 + rnd() * 0.36;
    const wide = (b.len * 0.3 + 0.55) * (0.85 + rnd() * 0.3) * (lod === 0 ? 1 : lod === 1 ? 1.25 : 1.6);
    const hang = sp.leaf.hang;
    const strip = (offsets: (side: V3, w: number) => V3[], us: number[]) => {
      const base = lp.length / 3, across = us.length;
      for (let i = 0; i < path.length; i++) {
        const t = i / (path.length - 1), p = path[i];
        const dir = norm(sub(path[Math.min(path.length - 1, i + 1)], path[Math.max(0, i - 1)]));
        let side = cross(dir, [0, 1, 0]);
        if (Math.hypot(...side) < 1e-3) side = [1, 0, 0];
        side = norm(side);
        const w = wide * (0.45 + 0.55 * Math.sin(Math.PI * Math.min(1, t * 0.85 + 0.1)));
        const dist = Math.hypot(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]) / crownR;
        const k = tone * (0.6 + 0.4 * smooth(dist * 1.1));
        const out = norm(sub(p, centre)), light = norm(add(mul(out, sp.leaf.clump), [0, 1 - sp.leaf.clump * 0.5, 0]));
        offsets(side, w).forEach((off, j) => {
          lp.push(p[0] + off[0], p[1] + off[1], p[2] + off[2]);
          ln.push(light[0], light[1], light[2]);
          lc.push(Math.min(255, c[0] * k), Math.min(255, c[1] * k), Math.min(255, c[2] * k), 255);
          lu.push(us[j], 1 - t);
        });
      }
      for (let i = 0; i + 1 < path.length; i++) for (let j = 0; j + 1 < across; j++) {
        const a = base + i * across + j, d = a + across;
        li.push(a, a + 1, d + 1, a, d + 1, d);
      }
    };
    strip((s, w) => [add(mul(s, -w), [0, -w * hang * 0.7, 0]), [0, 0.06, 0], add(mul(s, w), [0, -w * hang * 0.7, 0])], [0, 0.5, 1]);
    const lean = (rnd() - 0.5) * 0.6;
    strip((s, w) => [[0, 0.02, 0], add(mul(s, w * lean), [0, -w * (0.55 + hang * 0.5), 0])], [0.5, 0.98]);
  };
  for (const b of branches) {
    if (fronds) { if (b.level >= 1) addFrond(b); continue; }
    if (b.level < Math.max(1, sp.levels.length - 1)) continue;            // leaves grow on the finest two levels of twigs; the limbs stay bare
    const n = Math.max(1, Math.round(b.len * sp.leaf.density * densityK));
    for (let q = 0; q < n; q++) {
      const t = 0.25 + 0.75 * ((q + rnd()) / n), f = t * (b.pts.length - 1), k = Math.min(b.pts.length - 2, Math.floor(f)), u = f - k;
      const p = add(b.pts[k], mul(sub(b.pts[k + 1], b.pts[k]), u));
      addCard(p, norm(sub(b.pts[k + 1], b.pts[k])), size0 * (0.8 + rnd() * 0.5));
    }
    // a cluster at the tip
    const last = b.pts[b.pts.length - 1];
    addCard(last, norm(sub(last, b.pts[b.pts.length - 2])), size0 * 1.1);
  }
  if (fronds) {
    // the very top: a last pair of short strips standing up round the leader
    const t0 = trunk.pts[trunk.pts.length - 1];
    for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI * 2; addFrond({ pts: [sub(t0, [0, 2.2, 0]), add(t0, [Math.cos(a) * 0.25, -0.7, Math.sin(a) * 0.25]), add(t0, [0, 0.9, 0])], r: [0, 0, 0], level: 1, len: 2.2, leafy: true }); }
  }
  if (lod === 3) {
    // BLOB crown: the leaf-bearing twig points are binned in a coarse 3D grid; every occupied bin is one lumpy ellipsoid, coloured from the species palette, darker towards the middle
    const bins = new Map<string, { s: V3; n: number }>(), bsz = Math.max(2, crownR / 1.4);
    for (const b of branches) {
      if (b.level < Math.max(1, sp.levels.length - 1)) continue;
      for (const p of b.pts) {
        const key = Math.floor(p[0] / bsz) + ',' + Math.floor(p[1] / bsz) + ',' + Math.floor(p[2] / bsz), e = bins.get(key);
        if (e) { e.s = add(e.s, p); e.n++; } else bins.set(key, { s: p, n: 1 });
      }
    }
    lp.length = ln.length = lc.length = lu.length = li.length = 0;
    const needle = sp.leaf.kind === 'needle', maxN = Math.max(...[...bins.values()].map((b) => b.n));
    for (const b of bins.values()) {
      const c = mul(b.s, 1 / b.n), r = bsz * (0.55 + 0.5 * Math.sqrt(b.n / maxN)) * (needle ? 0.8 : 1), ry = r * (needle ? 1.5 : 0.85);
      const out0 = norm(sub(c, centre)), dist = Math.hypot(c[0] - centre[0], c[1] - centre[1], c[2] - centre[2]) / crownR;
      const tone = palette[Math.floor(rnd() * palette.length)], k = (0.62 + 0.38 * smooth(dist * 1.1 + (rnd() - 0.5) * 0.3)) * (0.85 + rnd() * 0.3);
      const SEG = 6, RING = 3, base = lp.length / 3;
      for (let i = 0; i <= RING; i++) for (let j = 0; j < SEG; j++) {
        const th = (i / RING) * Math.PI, ph = (j / SEG) * Math.PI * 2, lump = 0.8 + 0.4 * hash2(j + base, i, seed);
        const x = Math.sin(th) * Math.cos(ph), y = Math.cos(th), z = Math.sin(th) * Math.sin(ph);
        lp.push(c[0] + x * r * lump, c[1] + y * ry * lump, c[2] + z * r * lump);
        const nn = norm(add(mul([x, y, z], 0.5), mul(out0, 0.5)));
        ln.push(nn[0], nn[1], nn[2]);
        const shade = k * (0.8 + 0.2 * (y * 0.5 + 0.5));
        lc.push(Math.min(255, tone[0] * shade * 0.62), Math.min(255, tone[1] * shade * 0.7), Math.min(255, tone[2] * shade * 0.5), 255);
        lu.push(0.5, 0.5);
      }
      for (let i = 0; i < RING; i++) for (let j = 0; j < SEG; j++) {
        const a = base + i * SEG + j, bq = base + i * SEG + ((j + 1) % SEG), c2 = a + SEG, d = bq + SEG;
        li.push(a, bq, c2, bq, d, c2);
      }
    }
  }
  const leaves: GeometryData = { positions: lp, normals: ln, colors: lc, uvs: lu, indices: li };
  // the same height at every level of detail: scale the whole tree (a tree with fewer branches grows shorter and narrower)
  const fkey = (typeof species === 'string' ? species : sp.name ?? 'custom') + '|' + seed + '|' + sc + (fronds ? '|f' : '');
  let k = 1;
  if (lod === 0) fullHeights.set(fkey, top);
  else {
    let ref = fullHeights.get(fkey);
    if (ref === undefined) ref = generateTree(species, seed, { ...o, lod: 0 }).height;
    k = Math.min(1.3, Math.max(1, ref / Math.max(top, 1e-3)));
    if (k > 1.001) { for (const a of [trunkData.positions, leaves.positions]) for (let i = 0; i < a.length; i++) a[i] *= k; }
  }
  return { trunk: trunkData, leaves, height: top * k, crownRadius: crownR * k, crownCentre: [centre[0] * k, centre[1] * k, centre[2] * k], triangles: (idx.length + li.length) / 3 };
}

// =====================================================================================================================================================
//  Procedural leaf textures (RGBA pixels, Node-safe): upload with Texture.fromPixels(device, w, h, rgba) and use with Material({ alphaCutoff: 0.4 })
// =====================================================================================================================================================

/**
 * A sprig on a transparent background, stem at the bottom centre: `leaf` = a fan of pointed leaves with midribs on a twig, `needle` = a bundle of fine needles
 * along a spray. Colours are NEUTRAL light greens (the card's vertex colour tints them). 4 x 4 supersampled edges, so the alpha cut stays smooth in the mips.
 */
export function leafTexture(kind: 'leaf' | 'needle' | 'frond', seed = 1, size = kind === 'frond' ? 256 : 128): { width: number; height: number; rgba: Uint8Array } {
  if (kind === 'frond') return frondTexture(seed, size);
  const rnd = rng(seed * 31 + 5), N = size, ss = 3;
  const rgba = new Uint8Array(N * N * 4);
  // shapes as (centre line from the stem, half-width profile)
  interface Shape { ox: number; oy: number; ang: number; len: number; wid: number; tone: number; needle: boolean }
  const shapes: Shape[] = [];
  const stem: V3 = [0.5, 0.97, 0];
  if (kind === 'leaf') {
    const rows = 4;
    for (let r = 0; r < rows; r++) {
      const y = 0.9 - r * 0.2, spread = 0.95 - r * 0.12;
      for (const side of [-1, 1]) shapes.push({ ox: 0.5, oy: y, ang: side * (0.75 + rnd() * 0.25) - Math.PI / 2 + (rnd() - 0.5) * 0.2, len: 0.34 - r * 0.02, wid: 0.1, tone: 0.8 + rnd() * 0.3, needle: false });
      void spread;
    }
    shapes.push({ ox: 0.5, oy: 0.3, ang: -Math.PI / 2, len: 0.3, wid: 0.1, tone: 0.9 + rnd() * 0.2, needle: false });
  } else {
    for (let i = 0; i < 34; i++) {
      const t = i / 34, y = 0.95 - t * 0.85, side = i % 2 ? 1 : -1;
      shapes.push({ ox: 0.5 + (rnd() - 0.5) * 0.02, oy: y, ang: -Math.PI / 2 + side * (0.9 + rnd() * 0.35 - t * 0.35), len: 0.33 - t * 0.12 + rnd() * 0.06, wid: 0.012, tone: 0.7 + rnd() * 0.5, needle: true });
    }
  }
  for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
    let cover = 0, rr = 0, gg = 0, bb = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const x = (px + (sx + 0.5) / ss) / N, y = (py + (sy + 0.5) / ss) / N;
      let hit = false, tone = 0, rib = 0;
      // the twig
      if (Math.abs(x - stem[0] + (0.97 - y) * 0.02) < 0.012 && y > 0.1 && y < 0.99) { hit = true; tone = 0.45; }
      for (const s of shapes) {
        const dx = x - s.ox, dy = y - s.oy, ca = Math.cos(s.ang), sa = Math.sin(s.ang);
        const u = dx * ca + dy * sa, v = -dx * sa + dy * ca;                       // u along the leaf, v across
        if (u < 0 || u > s.len) continue;
        const t = u / s.len;
        const half = s.needle ? s.wid * (1 - t * 0.7) : s.wid * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.75)), 0.8) * (1 - 0.15 * t);
        if (Math.abs(v) <= half) { hit = true; tone = s.tone; rib = s.needle ? 0 : Math.abs(v) < s.wid * 0.07 ? 1 : 0; }
      }
      if (hit) { cover++; const k = tone * (rib ? 1.25 : 1); rr += 150 * k; gg += 200 * k; bb += 110 * k; }
    }
    const o = (py * N + px) * 4;
    if (cover > 0) { rgba[o] = Math.min(255, rr / cover); rgba[o + 1] = Math.min(255, gg / cover); rgba[o + 2] = Math.min(255, bb / cover); rgba[o + 3] = Math.round((cover / (ss * ss)) * 255); }
  }
  return { width: N, height: N, rgba };
}

/**
 * A whole bough seen from above, stem at the bottom centre: a spine with side twigs that shorten towards the tip, every twig thick with fine needles. Drawn as thousands of
 * short strokes into a coverage buffer (2 x supersampled), darker near the spine, lighter at the young tips.
 */
function frondTexture(seed: number, N: number): { width: number; height: number; rgba: Uint8Array } {
  const rnd = rng(seed * 57 + 3), S = N * 2;
  const cover = new Uint8Array(S * S), tone = new Float32Array(S * S);
  const stroke = (x0: number, y0: number, x1: number, y1: number, w: number, k: number) => {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * S));
    for (let i = 0; i <= n; i++) {
      const t = i / n, x = (x0 + (x1 - x0) * t) * S, y = (y0 + (y1 - y0) * t) * S, r = Math.max(0.6, w * S * (1 - t * 0.6));
      for (let py = Math.max(0, Math.floor(y - r)); py <= Math.min(S - 1, y + r); py++) for (let px = Math.max(0, Math.floor(x - r)); px <= Math.min(S - 1, x + r); px++) {
        if ((px - x) ** 2 + (py - y) ** 2 > r * r) continue;
        cover[py * S + px] = 1; tone[py * S + px] = k;
      }
    }
  };
  const needles = (x0: number, y0: number, x1: number, y1: number, len: number, step: number) => {
    const L = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / L, uy = (y1 - y0) / L;
    for (let d = 0; d < L; d += step) for (const side of [-1, 1]) {
      const a = side * (0.75 + rnd() * 0.45), ca = Math.cos(a), sa = Math.sin(a), l = len * (0.7 + rnd() * 0.5) * (1 - 0.45 * (d / L));
      const x = x0 + ux * d, y = y0 + uy * d;
      stroke(x, y, x + (ux * ca - uy * sa) * l, y + (uy * ca + ux * sa) * l, 0.0052, 0.62 + rnd() * 0.45 + 0.3 * (d / L));
    }
  };
  const twigs = 13;
  for (let i = 0; i < twigs; i++) for (const side of [-1, 1]) {
    const t = (i + (side > 0 ? 0.5 : 0) + 0.3) / (twigs + 0.6), y = 0.97 - t * 0.86;
    const len = 0.46 * Math.pow(1 - t, 0.65) + 0.07, a = 0.62 + rnd() * 0.25;               // angle from the spine
    const x1 = 0.5 + side * Math.sin(a) * len, y1 = y - Math.cos(a) * len * 0.75;
    stroke(0.5, y, x1, y1, 0.006, 0.45);
    needles(0.5, y, x1, y1, 0.062, 0.011);
  }
  stroke(0.5, 0.99, 0.5, 0.06, 0.011, 0.4);
  needles(0.5, 0.95, 0.5, 0.02, 0.07, 0.012);
  const rgba = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let c = 0, k = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const o = (y * 2 + j) * S + x * 2 + i; if (cover[o]) { c++; k += tone[o]; } }
    const o = (y * N + x) * 4, m = c ? k / c : 0.8;                                        // colour outside the needles too: mips must not darken the edges
    rgba[o] = Math.min(255, 150 * m); rgba[o + 1] = Math.min(255, 200 * m); rgba[o + 2] = Math.min(255, 110 * m); rgba[o + 3] = Math.round((c / 4) * 255);
  }
  return { width: N, height: N, rgba };
}

import { Material, Texture } from './material';

/** The surfaces the library can make (each is generated from noise: no image files). */
export type SurfaceKind = 'cloth' | 'leather' | 'steel' | 'stone' | 'brick' | 'wood' | 'skin' | 'bark' | 'sand' | 'plaster' | 'gold' | 'rust' | 'rubber' | 'paint' | 'leaf' | 'tiles' | 'planks' | 'limewash' | 'timber' | 'concrete';

export interface SurfaceOptions {
  /** Base colour (sRGB hex), multiplied with the generated pattern. Default depends on the kind. */
  color?: number;
  /** Texture size in pixels (default 256; it tiles seamlessly). */
  size?: number;
  /** Seed for the noise: change it for a different variation of the same kind. */
  seed?: number;
  /** Cells of surface that one repeat of the texture covers when used with triplanar mapping (default depends on the kind). */
  tile?: number;
  /** Strength of the bumps in the normal map (default depends on the kind). */
  bump?: number;
  /** Clear coat 0..1: default 1 for `paint`, 0 for everything else. */
  clearcoat?: number;
  /** Overrides the kind's base roughness (0 mirror .. 1 matte), for example a duller steel. */
  roughness?: number;
  /** Map by position instead of through UVs (default true: sculpted and generated meshes have none). */
  triplanar?: boolean;
  /** 'object' (default): the texture is attached to the object and moves with it; 'world': it stays fixed in space. */
  space?: 'object' | 'world';
}

interface Spec { color: number; tile: number; bump: number; rough: number; metal: number }
const SPECS: Record<SurfaceKind, Spec> = {
  cloth: { color: 0xb03a2e, tile: 0.35, bump: 2.2, rough: 0.92, metal: 0 },
  leather: { color: 0x6a4527, tile: 0.2, bump: 2.6, rough: 0.62, metal: 0 },
  steel: { color: 0xc4cad0, tile: 0.8, bump: 0.8, rough: 0.44, metal: 1 },
  stone: { color: 0x8a8782, tile: 2.2, bump: 3.2, rough: 0.9, metal: 0 },
  brick: { color: 0xa5563a, tile: 3.0, bump: 3.0, rough: 0.88, metal: 0 },
  wood: { color: 0x8a5e34, tile: 2.4, bump: 3.4, rough: 0.72, metal: 0 },
  skin: { color: 0xd8a888, tile: 0.35, bump: 0.7, rough: 0.58, metal: 0 },
  bark: { color: 0x5a4632, tile: 1.8, bump: 4.0, rough: 0.95, metal: 0 },
  sand: { color: 0xcdb98a, tile: 1.2, bump: 1.4, rough: 0.95, metal: 0 },
  plaster: { color: 0xd8d2c4, tile: 2.0, bump: 1.0, rough: 0.9, metal: 0 },
  gold: { color: 0xe2b84a, tile: 0.8, bump: 0.7, rough: 0.3, metal: 1 },
  rust: { color: 0x8a5230, tile: 1.4, bump: 2.4, rough: 0.8, metal: 1 },
  rubber: { color: 0x2a2a2c, tile: 0.4, bump: 1.4, rough: 0.9, metal: 0 },
  paint: { color: 0xb02a22, tile: 0.6, bump: 0.5, rough: 0.34, metal: 0.35 },
  leaf: { color: 0x3f7a2a, tile: 0.7, bump: 1.8, rough: 0.62, metal: 0 },
  tiles: { color: 0xb5603f, tile: 3.0, bump: 2.6, rough: 0.8, metal: 0 },
  planks: { color: 0x9a7048, tile: 4.0, bump: 2.2, rough: 0.62, metal: 0 },
  concrete: { color: 0xb4b2ac, tile: 4.0, bump: 1.8, rough: 0.92, metal: 0 },
  timber: { color: 0x8a5e34, tile: 3.0, bump: 1.6, rough: 0.74, metal: 0 },
  limewash: { color: 0xe6dcc6, tile: 5.0, bump: 0.5, rough: 0.94, metal: 0 },
};

// ---- tileable noise: every lattice lookup wraps at `period`, so the texture repeats seamlessly
function hash(ix: number, iy: number, seed: number): number {
  let n = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 144665)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x: number, y: number, period: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const w = (a: number) => ((a % period) + period) % period;
  const a = hash(w(ix), w(iy), seed), b = hash(w(ix + 1), w(iy), seed), c = hash(w(ix), w(iy + 1), seed), d = hash(w(ix + 1), w(iy + 1), seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** Fractal noise 0..1 that tiles over the unit square at `base` cells. */
function fbm(u: number, v: number, base: number, octaves: number, seed: number): number {
  let s = 0, a = 0.5, f = base, norm = 0;
  for (let o = 0; o < octaves; o++) { s += a * vnoise(u * f, v * f, f, seed + o * 17); norm += a; a *= 0.5; f *= 2; }
  return s / norm;
}
/** Tileable Worley noise: distance to the nearest of one jittered point per cell (F1), and to the second nearest (F2). */
function worley(u: number, v: number, cells: number, seed: number): [number, number] {
  const x = u * cells, y = v * cells, ix = Math.floor(x), iy = Math.floor(y);
  let f1 = 9, f2 = 9;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = ix + i, cy = iy + j, wx = ((cx % cells) + cells) % cells, wy = ((cy % cells) + cells) % cells;
    const px = cx + hash(wx, wy, seed), py = cy + hash(wx, wy, seed + 91);
    const d = Math.hypot(px - x, py - y);
    if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
  }
  return [f1, f2];
}

function woodBoards(u: number, v: number, seed: number, boards: number): { h: number; shade: number; rough: number; metal: number } {                                     // four boards per tile: long streaky grain, faint rings, dark seams that sit lower than the faces
      const bv = v * boards, id = Math.floor(bv), fv = bv - id, off = hash(id, 7, seed) * 5;
      const seam = Math.min(fv, 1 - fv) < 0.035 ? 1 : 0;
      const warp = fbm(u + off, fv * 0.5, 3, 3, seed + id) * 2.2;
      const ring = 0.5 + 0.5 * Math.sin((fv * 5 + warp) * Math.PI * 2);
      const streak = fbm(u * 1.5 + off, fv * 70, 2, 3, seed + 11 + id), pores = fbm(u * 40, fv * 160, 40, 2, seed + 5);
      const tone = 0.78 + 0.22 * hash(id, 3, seed);                // each board a slightly different shade
      return { h: seam ? 0.05 : 0.55 + 0.22 * streak + 0.1 * ring + 0.06 * pores, shade: seam ? 0.25 : tone * (0.7 + 0.28 * streak + 0.18 * ring * (0.5 + streak)), rough: 0.08 * (streak - 0.5) + 0.12 * seam, metal: 0 };
    }

/** The pattern of a kind: a height (0..1), a brightness multiplier for the albedo, a roughness offset and a metalness. */
function pattern(kind: SurfaceKind, u: number, v: number, seed: number): { h: number; shade: number; rough: number; metal: number } {
  switch (kind) {
    case 'cloth': {                                    // plain weave: over-under threads in two directions
      const N = 64, tx = u * N, ty = v * N;
      const over = ((Math.floor(tx) + Math.floor(ty)) & 1) === 0;
      const warp = 0.5 + 0.5 * Math.sin((tx % 1) * Math.PI), weft = 0.5 + 0.5 * Math.sin((ty % 1) * Math.PI);
      const h = over ? warp * 0.75 + weft * 0.25 : weft * 0.75 + warp * 0.25;
      const fibre = fbm(u * 3, v * 120, 3, 2, seed) * 0.15 + fbm(u * 120, v * 3, 3, 2, seed + 5) * 0.15;
      return { h: h * 0.55 + fibre * 0.6, shade: 0.82 + 0.2 * h + 0.2 * (fbm(u, v, 6, 3, seed + 2) - 0.5), rough: 0, metal: 0 };
    }
    case 'leather': {                                  // a pebbled grain: cells with darker creases between them
      const [f1, f2] = worley(u, v, 22, seed), edge = Math.min(1, (f2 - f1) * 2.2), n = fbm(u, v, 8, 3, seed + 3);
      return { h: edge * 0.8 + n * 0.2, shade: 0.55 + 0.45 * edge + 0.2 * (n - 0.5), rough: (1 - edge) * 0.1, metal: 0 };
    }
    case 'steel': {                                    // brushed along x with a few scratches
      const brush = fbm(u * 2, v * 220, 2, 2, seed), sc = fbm(u * 30, v * 4, 30, 2, seed + 4);
      const scratch = sc > 0.78 ? (sc - 0.78) * 4 : 0;
      return { h: brush * 0.5 + scratch, shade: 0.82 + 0.25 * (brush - 0.5) + scratch * 0.5, rough: 0.12 * (brush - 0.5) + scratch * 0.3, metal: 1 };
    }
    case 'stone': {                                    // mottled grains with fine cracks
      const [f1, f2] = worley(u, v, 7, seed), crack = Math.min(1, (f2 - f1) * 5), n = fbm(u, v, 10, 5, seed + 1), g = fbm(u, v, 80, 2, seed + 6);
      return { h: n * 0.6 + g * 0.2 + crack * 0.25, shade: 0.7 + 0.45 * n - 0.18 * (1 - crack) + 0.1 * g, rough: 0.05 * g, metal: 0 };
    }
    case 'brick': {                                    // courses of bricks with mortar lines
      const rows = 8, cols = 4, ry = v * rows, row = Math.floor(ry), rx = u * cols + (row & 1) * 0.5;
      const fx = rx - Math.floor(rx), fy = ry - row;
      const mortar = fx < 0.04 || fy < 0.08 ? 1 : 0, id = hash(Math.floor(rx) % cols, row, seed);
      const n = fbm(u, v, 24, 4, seed + 2);
      return { h: mortar ? 0.15 : 0.7 + 0.2 * n, shade: mortar ? 0.8 : 0.75 + 0.4 * id + 0.25 * (n - 0.5), rough: mortar ? 0.08 : 0, metal: 0 };
    }
    case 'wood': return woodBoards(u, v, seed, 4);
    case 'timber': return woodBoards(v, u, seed, 12);          // vertical boards, 12 across a tile: doors, barn walls, shutters
    case 'skin': {                                     // fine pores and soft mottling
      const [f1] = worley(u, v, 40, seed), pore = Math.max(0, 0.22 - f1) * 1.1, n = fbm(u, v, 5, 4, seed + 1);   // pores are faint (1.7 mm dark dots at 60 per tile were sub-pixel grain at conversation distance)
      return { h: 0.55 - pore + n * 0.12, shade: 0.9 + 0.2 * (n - 0.5) - pore * 0.08, rough: 0.06 * n, metal: 0 };
    }
    case 'bark': {                                     // deep vertical ridges
      const n = fbm(u * 4, v * 1, 4, 5, seed) , r = fbm(u * 10, v * 2, 10, 3, seed + 2), ridge = 1 - Math.abs(2 * r - 1);
      return { h: ridge * 0.7 + n * 0.3, shade: 0.45 + 0.7 * ridge * (0.5 + 0.5 * n), rough: 0, metal: 0 };
    }
    case 'sand': {                                     // soft ripples and grains
      const ripple = 0.5 + 0.5 * Math.sin((v * 9 + fbm(u, v, 4, 3, seed) * 3) * Math.PI * 2), g = fbm(u * 6, v * 6, 60, 2, seed + 3);
      return { h: ripple * 0.35 + g * 0.35, shade: 0.85 + 0.25 * g + 0.1 * ripple, rough: 0, metal: 0 };
    }
    case 'plaster': {                                  // a rendered wall: soft cloudy mottling, long trowel sweeps, hairline cracks and a very fine grain (a coarse grain read as sand paper)
      const n = fbm(u, v, 4, 5, seed), sweep = fbm(u * 2 + fbm(u, v, 3, 2, seed + 7) * 0.8, v * 6, 2, 3, seed + 3), [f1, f2] = worley(u, v, 3, seed + 9), crack = Math.max(0, 0.012 - (f2 - f1)) * 5, g = fbm(u, v, 90, 2, seed + 2);
      return { h: n * 0.35 + sweep * 0.35 + g * 0.1 - crack * 0.5, shade: 0.9 + 0.22 * (n - 0.5) + 0.1 * (sweep - 0.5) - crack * 0.16, rough: 0.04 * (n - 0.5) + 0.03 * g, metal: 0 };
    }
    case 'concrete': {                                 // weathered board-formed concrete: faint horizontal form lines, pits, hairline cracks, long rain stains, dark mould patches
      const n = fbm(u, v, 5, 5, seed), forms = Math.abs(((v * 6) % 1) - 0.5) > 0.47 ? 1 : 0, pit = Math.max(0, fbm(u, v, 60, 2, seed + 4) - 0.72) * 3, [f1, f2] = worley(u, v, 4, seed + 9), crack = Math.max(0, 0.014 - (f2 - f1)) * 9;
      const stain = fbm(u * 6, v * 1.2, 6, 3, seed + 6), mould = Math.max(0, fbm(u, v, 3, 4, seed + 12) - 0.58) * 2.2;
      return { h: n * 0.4 - forms * 0.12 - pit * 0.5 - crack * 0.6, shade: 0.86 + 0.25 * (n - 0.5) - 0.16 * stain * stain - 0.15 * mould - pit * 0.12 - crack * 0.2 - forms * 0.06, rough: 0.05 * (n - 0.5) + 0.04 * pit, metal: 0 };
    }
    case 'limewash': {                                 // an interior wall: brushed limewash, cloudy and uneven where the coats overlap, almost no relief
      const cloud = fbm(u, v, 3, 5, seed), brush = fbm(u * 3 + fbm(u, v, 4, 2, seed + 5) * 1.2, v * 3 + fbm(u, v, 3, 2, seed + 8) * 0.8, 6, 3, seed + 1), g = fbm(u, v, 110, 2, seed + 2);
      return { h: brush * 0.3 + cloud * 0.3 + g * 0.05, shade: 0.94 + 0.16 * (cloud - 0.5) + 0.05 * (brush - 0.5), rough: 0.03 * (brush - 0.5), metal: 0 };
    }
    case 'tiles': {                                    // clay roof tiles: rows that overlap, a thick lower edge and a thin top that disappears under the row above, grooves between tiles, every tile its own shade
      const rows = 10, cols = 6, ry = v * rows, row = Math.floor(ry), fy = ry - row, rx = u * cols + (row & 1) * 0.5, col = Math.floor(rx), fx = rx - col;
      const id = hash(col % cols, row, seed), id2 = hash(col % cols, row, seed + 5), n = fbm(u, v, 30, 4, seed + 2);
      const groove = Math.min(fx, 1 - fx) < 0.05 ? 1 : 0, rise = 1 - fy * 0.7, lip = fy < 0.1 ? 1 - fy / 0.1 : 0;
      const wear = Math.max(0, n - 0.55) * 1.2 + (id2 > 0.9 ? 0.25 : 0);                       // a few pale chipped or lichened tiles
      return { h: groove ? 0.1 : 0.35 + 0.5 * rise + 0.1 * n, shade: (groove ? 0.35 : 0.68 + 0.38 * id + 0.2 * (n - 0.5)) * (1 - 0.15 * (1 - rise)) * (1 + wear * 0.25) + lip * 0.06, rough: (groove ? 0.1 : 0.12 * (id - 0.5)) + wear * 0.1, metal: 0 };
    }
    case 'planks': {                                   // floorboards: 12 across, butt joints staggered along the run, nail heads at the ends, worn pale in the middle of each board, dark grimy seams
      const boards = 12, bv = v * boards, id = Math.floor(bv), fv = bv - id, per = 3, off = hash(id, 11, seed) * per, su = (u * per + off) % per, cut = Math.floor(u * per + off), fu = su - Math.floor(su);
      const bid = hash(id, cut, seed), seamV = Math.min(fv, 1 - fv) < 0.045, seamU = Math.min(fu, 1 - fu) < 0.012 || fu > 0.988, seam = seamV || seamU;
      const warp = fbm(u * 2 + bid * 7, fv * 0.6, 3, 3, seed + id) * 4, ring = 0.5 + 0.5 * Math.sin((fv * 3 + warp) * Math.PI * 2);
      const streak = fbm(u * 3 + bid * 5, fv * 40, 3, 3, seed + 11 + id), wear = fbm(u * 2, v * 2, 4, 3, seed + 21);
      const nail = (Math.abs(fv - 0.5) < 0.18 && (Math.abs(fu - 0.07) < 0.012 || Math.abs(fu - 0.93) < 0.012) && Math.abs(((fv - 0.5) * 7) % 1) < 0.25) ? 1 : 0;
      const tone = 0.68 + 0.34 * bid;
      return { h: seam ? 0.05 : 0.6 + 0.16 * streak + 0.08 * ring - 0.04 * (1 - Math.abs(fv - 0.5) * 2) * wear + (nail ? -0.08 : 0), shade: seam ? 0.2 : tone * (0.72 + 0.26 * streak + 0.14 * ring) * (0.88 + 0.25 * wear) * (nail ? 0.6 : 1), rough: seam ? 0.1 : 0.14 * (wear - 0.5) + 0.06 * (streak - 0.5), metal: 0 };
    }
    case 'gold': {
      const brush = fbm(u * 3, v * 160, 3, 2, seed), n = fbm(u, v, 8, 3, seed + 1);
      return { h: brush * 0.4 + n * 0.2, shade: 0.9 + 0.2 * (n - 0.5), rough: 0.1 * (brush - 0.5), metal: 1 };
    }
    case 'rubber': {                                   // fine moulded grain
      const g = fbm(u, v, 90, 2, seed), n = fbm(u, v, 12, 3, seed + 1);
      return { h: g * 0.6 + n * 0.3, shade: 0.8 + 0.3 * g + 0.1 * (n - 0.5), rough: 0.08 * g, metal: 0 };
    }
    case 'paint': {                                    // an even coat with a faint orange-peel ripple
      const peel = fbm(u, v, 48, 3, seed), n = fbm(u, v, 5, 3, seed + 1);
      return { h: peel * 0.5, shade: 0.96 + 0.06 * (n - 0.5), rough: 0.04 * (peel - 0.5), metal: 1 };
    }
    case 'leaf': {                                     // veins branching from a midrib, soft mottling
      const [f1, f2] = worley(u, v, 9, seed), vein = 1 - Math.min(1, (f2 - f1) * 3), n = fbm(u, v, 14, 4, seed + 2), mid = 1 - Math.min(1, Math.abs(u - 0.5) * 22);
      return { h: 0.5 + 0.2 * vein + 0.25 * mid + 0.12 * n, shade: 0.7 + 0.25 * n + 0.12 * vein + 0.1 * mid, rough: 0.05 * n, metal: 0 };
    }
    case 'rust': {                                     // bare metal showing through patches of corrosion
      const n = fbm(u, v, 5, 5, seed), blotch = Math.min(1, Math.max(0, (n - 0.38) * 5)), g = fbm(u, v, 60, 2, seed + 2);
      return { h: blotch * 0.6 + g * 0.3, shade: 0.5 + 0.6 * (1 - blotch) * 0.6 + 0.4 * g, rough: 0.35 * blotch, metal: 1 - 0.7 * blotch };
    }
  }
}

const cache = new WeakMap<GPUDevice, Map<string, Material>>();

/**
 * A ready PBR material for a kind of surface, generated from noise in code: an albedo pattern (multiplied with `color` and any vertex colours),
 * a tangent-space normal map from the pattern's height, roughness and metalness from the pattern, and cavity ambient occlusion. Tiles seamlessly,
 * and by default maps in OBJECT space (`triplanar`): the texture is attached to the mesh and moves, tumbles and scales with it, so it fits sculpted or generated meshes that have no UVs.
 * ```ts
 * const leather = proceduralMaterial(engine.device, 'leather', { color: 0x5a3a22 });
 * const steel = proceduralMaterial(engine.device, 'steel');
 * ```
 * Results are cached per device and options. Browser only (it makes GPU textures). @experimental
 */
export function proceduralMaterial(device: GPUDevice, kind: SurfaceKind, o: SurfaceOptions = {}): Material {
  const spec = SPECS[kind], size = o.size ?? 256, seed = o.seed ?? 1, bump = o.bump ?? spec.bump;
  const key = [kind, size, seed, bump, o.color ?? spec.color, o.tile ?? spec.tile, o.triplanar ?? true, o.space ?? 'object', o.roughness ?? '', o.clearcoat ?? ''].join('|');
  let perDevice = cache.get(device);
  if (!perDevice) { perDevice = new Map(); cache.set(device, perDevice); }
  const hit = perDevice.get(key);
  if (hit) return hit;

  const px = size * size;
  const H = new Float32Array(px), shade = new Float32Array(px), rough = new Float32Array(px), metal = new Float32Array(px);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const p = pattern(kind, x / size, y / size, seed), i = y * size + x;
    H[i] = p.h; shade[i] = p.shade; rough[i] = p.rough; metal[i] = p.metal;
  }
  const albedo = new Uint8Array(px * 4), normal = new Uint8Array(px * 4), mr = new Uint8Array(px * 4), ao = new Uint8Array(px * 4);
  const at = (x: number, y: number) => H[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, o4 = i * 4;
    const gx = (at(x + 1, y) - at(x - 1, y)) * 0.5 * bump * size / 64, gy = (at(x, y + 1) - at(x, y - 1)) * 0.5 * bump * size / 64;
    const l = Math.hypot(gx, gy, 1);
    normal[o4] = Math.round((-gx / l * 0.5 + 0.5) * 255); normal[o4 + 1] = Math.round((gy / l * 0.5 + 0.5) * 255); normal[o4 + 2] = Math.round((1 / l * 0.5 + 0.5) * 255); normal[o4 + 3] = 255;
    const s = Math.min(255, Math.max(0, Math.round(shade[i] * 255)));
    albedo[o4] = albedo[o4 + 1] = albedo[o4 + 2] = s; albedo[o4 + 3] = 255;
    mr[o4] = 0; mr[o4 + 1] = Math.min(255, Math.max(0, Math.round((0.5 + rough[i]) * 255))); mr[o4 + 2] = Math.round(Math.min(1, Math.max(0, spec.metal === 0 ? 0 : metal[i])) * 255); mr[o4 + 3] = 255;
    // cavity AO: lower than the neighbourhood average = darker
    const avg = (at(x - 2, y) + at(x + 2, y) + at(x, y - 2) + at(x, y + 2)) * 0.25;
    const a = Math.min(255, Math.max(0, Math.round((1 - Math.max(0, avg - H[i]) * bump * 1.2) * 255)));
    ao[o4] = ao[o4 + 1] = ao[o4 + 2] = a; ao[o4 + 3] = 255;
  }
  const m = new Material({
    color: o.color ?? spec.color, roughness: o.roughness ?? spec.rough, metalness: spec.metal,
    map: Texture.fromPixels(device, size, size, albedo),
    normalMap: Texture.fromPixels(device, size, size, normal, { srgb: false }),
    metalnessRoughnessMap: Texture.fromPixels(device, size, size, mr, { srgb: false }),
    aoMap: Texture.fromPixels(device, size, size, ao, { srgb: false }),
    triplanar: (o.triplanar ?? true) ? (o.tile ?? spec.tile) : 0,
    triplanarSpace: o.space ?? 'object',
    clearcoat: o.clearcoat ?? (kind === 'paint' ? 1 : 0),
    subsurface: kind === 'skin' ? { strength: 0.7, color: 0xb8553f } : null,    // skin glows red at the edge of the light and where it is thin
  });
  perDevice.set(key, m);
  return m;
}

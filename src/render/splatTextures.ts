import { hash2 } from '../foliage/noise';

/**
 * The four ground layers of terrain splatting, generated in code (no files): grass, dirt, rock and sand, each a tileable albedo detail map (its mean is `ALBEDO_MEAN`, so it
 * only adds structure to the terrain's own colours; the height of the layer is in the alpha channel and drives the blend) and a tangent-space normal map. They are packed in a 2 x 2
 * ATLAS with a wrapped gutter of `SPLAT_PAD` texels round every tile, so the bilinear filter never reads the neighbouring tile; the terrain shader (`mesh.wgsl`) wraps the world
 * position into a tile itself. Pure code, Node-safe.
 * @experimental
 */
export const SPLAT_TILE = 256;
export const SPLAT_PAD = 16;
/** Texels in the atlas side: two padded tiles. */
export const SPLAT_ATLAS = 2 * (SPLAT_TILE + 2 * SPLAT_PAD);
/** The average of every albedo layer (linear): the terrain's vertex colours are brightened by 1 / this so the ground keeps its brightness. */
export const ALBEDO_MEAN = 0.82;

// ---- periodic noise: lattice period is in cells, the texture coordinate runs 0..1 over one tile, so the result tiles
const lat = (i: number, p: number) => ((i % p) + p) % p;
function pnoise(u: number, v: number, px: number, py: number, seed: number): number {
  const x = u * px, y = v * py, xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(lat(xi, px), lat(yi, py), seed), b = hash2(lat(xi + 1, px), lat(yi, py), seed), c = hash2(lat(xi, px), lat(yi + 1, py), seed), d = hash2(lat(xi + 1, px), lat(yi + 1, py), seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
function fbmP(u: number, v: number, px: number, py: number, oct: number, seed: number, gain = 0.5): number {
  let s = 0, a = 1, n = 0, kx = px, ky = py;
  for (let o = 0; o < oct; o++) { s += a * pnoise(u, v, kx, ky, seed + o * 31); n += a; a *= gain; kx *= 2; ky *= 2; }
  return s / n;
}
/** Periodic cellular noise: distance to the nearest and second nearest feature point (cells of the grid `g`). */
/** Like `worley`, but also the id (0..1) of the nearest feature point's cell, so a layer can vary stone by stone. */
function worleyId(u: number, v: number, g: number, seed: number): [number, number] {
  const x = u * g, y = v * g, xi = Math.floor(x), yi = Math.floor(y);
  let d1 = 9, id = 0;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = xi + i, cy = yi + j, hx = lat(cx, g), hy = lat(cy, g);
    const d = Math.hypot(cx + hash2(hx, hy, seed) - x, cy + hash2(hx, hy, seed + 77) - y);
    if (d < d1) { d1 = d; id = hash2(hx, hy, seed + 191); }
  }
  return [d1, id];
}
function worley(u: number, v: number, g: number, seed: number): [number, number] {
  const x = u * g, y = v * g, xi = Math.floor(x), yi = Math.floor(y);
  let d1 = 9, d2 = 9;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = xi + i, cy = yi + j, hx = lat(cx, g), hy = lat(cy, g);
    const px = cx + hash2(hx, hy, seed), py = cy + hash2(hx, hy, seed + 77);
    const d = Math.hypot(px - x, py - y);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return [d1, d2];
}
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** One layer as `N x N` albedo multipliers and a height field. */
function layer(kind: number, N: number, seed: number): { albedo: Float32Array; h: Float32Array; strength: number } {
  const albedo = new Float32Array(N * N * 3), h = new Float32Array(N * N);
  let strength = 1;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N;
    let height = 0.5, lum = 1, tint: [number, number, number] = [1, 1, 1];
    if (kind === 0) {                                              // grass: stretched blades over a soft mottling
      const blades = fbmP(u, v, 64, 14, 3, seed + 1), mott = fbmP(u, v, 6, 6, 4, seed + 2), tufts = fbmP(u, v, 22, 22, 3, seed + 3);
      height = 0.45 * blades + 0.3 * tufts + 0.25 * mott;
      lum = 0.72 + 0.62 * (height - 0.35);
      tint = [0.96 + 0.1 * mott, 1.03, 0.9 + 0.1 * (1 - mott)];
      strength = 0.6;
    } else if (kind === 1) {                                       // dirt: mottled soil with a few big pale pebbles (many tiny ones read as pockmarks)
      const soil = fbmP(u, v, 5, 5, 5, seed + 11), clods = fbmP(u, v, 18, 18, 3, seed + 14), grit = fbmP(u, v, 96, 96, 2, seed + 15);
      const [d1, sid] = worleyId(u, v, 9, seed + 12), stones = (sid > 0.5 ? 1 : 0) * (1 - smooth(0, 0.16 + 0.24 * sid, d1)) * (0.6 + 0.4 * hash2(Math.floor(u * 9), Math.floor(v * 9), seed + 16));
      height = 0.46 * soil + 0.22 * clods + 0.08 * grit + 0.34 * stones;
      lum = 0.8 + 0.55 * (soil - 0.5) + 0.3 * (clods - 0.5) + 0.12 * (grit - 0.5) + stones * 0.14;
      tint = [1.06, 1.0, 0.9];
      strength = 0.45;
    } else if (kind === 2) {                                       // rock: warped strata, ridged grain, a few thin cracks
      const warp = fbmP(u, v, 4, 4, 3, seed + 21);
      const strata = fbmP(u, v + 0.18 * warp, 2, 14, 4, seed + 22), ridge = 1 - Math.abs(2 * fbmP(u, v, 10, 10, 5, seed + 23) - 1);
      const [ca, cb] = worley(u + 0.07 * warp, v + 0.07 * warp, 5, seed + 24), crack = 1 - smooth(0.012, 0.05, cb - ca);
      height = 0.4 * strata + 0.4 * ridge + 0.2 - 0.3 * crack;
      lum = 0.7 + 0.55 * (height - 0.4) - 0.22 * crack;
      tint = [1.0, 1.0, 1.03];
      strength = 1.1;
    } else {                                                       // sand: soft irregular ripples that cross, fine grain
      const warp = fbmP(u, v, 3, 3, 4, seed + 31), warp2 = fbmP(u, v, 6, 6, 3, seed + 33), grain = fbmP(u, v, 128, 128, 2, seed + 32);
      const r1 = 0.5 + 0.5 * Math.sin(2 * Math.PI * (8 * u + 1.8 * warp + 0.6 * warp2)), r2 = 0.5 + 0.5 * Math.sin(2 * Math.PI * (5 * u + 5 * v + 1.2 * warp2));
      height = 0.42 * r1 + 0.2 * r2 + 0.25 * grain + 0.13 * warp;
      lum = 0.82 + 0.34 * (height - 0.4);
      tint = [1.05, 1.0, 0.88];
      strength = 0.45;
    }
    const i = y * N + x;
    h[i] = Math.min(1, Math.max(0, height));
    albedo[i * 3] = lum * tint[0]; albedo[i * 3 + 1] = lum * tint[1]; albedo[i * 3 + 2] = lum * tint[2];
  }
  // every layer averages ALBEDO_MEAN, whatever its pattern
  let mean = 0; for (let i = 0; i < albedo.length; i++) mean += albedo[i];
  const k = ALBEDO_MEAN / (mean / albedo.length);
  for (let i = 0; i < albedo.length; i++) albedo[i] = Math.min(1.25, albedo[i] * k);
  return { albedo, h, strength };
}

/** The atlas pixels: `albedo` (linear multipliers in rgb, the layer height in alpha) and `normal` (tangent space), both `SPLAT_ATLAS` square RGBA8. Layer order: grass, dirt, rock, sand. */
export function splatAtlas(seed = 7): { albedo: Uint8Array; normal: Uint8Array; size: number } {
  const N = SPLAT_TILE, P = SPLAT_PAD, T = N + 2 * P, size = 2 * T;
  const albedo = new Uint8Array(size * size * 4), normal = new Uint8Array(size * size * 4);
  for (let li = 0; li < 4; li++) {
    const L = layer(li, N, seed + li * 101), ox = (li % 2) * T, oy = (li >> 1) * T;
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
      const sx = lat(x - P, N), sy = lat(y - P, N), i = sy * N + sx, o = ((oy + y) * size + ox + x) * 4;
      albedo[o] = Math.min(255, L.albedo[i * 3] * 255); albedo[o + 1] = Math.min(255, L.albedo[i * 3 + 1] * 255); albedo[o + 2] = Math.min(255, L.albedo[i * 3 + 2] * 255); albedo[o + 3] = L.h[i] * 255;
      const dx = L.h[sy * N + lat(sx + 1, N)] - L.h[sy * N + lat(sx - 1, N)], dy = L.h[lat(sy + 1, N) * N + sx] - L.h[lat(sy - 1, N) * N + sx];
      const kx = -dx * 9 * L.strength, ky = dy * 9 * L.strength, nl = Math.hypot(kx, ky, 1);
      normal[o] = (kx / nl * 0.5 + 0.5) * 255; normal[o + 1] = (ky / nl * 0.5 + 0.5) * 255; normal[o + 2] = (1 / nl * 0.5 + 0.5) * 255; normal[o + 3] = 255;
    }
  }
  return { albedo, normal, size };
}


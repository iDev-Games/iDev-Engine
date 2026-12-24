/** Small deterministic helpers shared by the foliage generators: a seeded random stream, integer hashes and value noise. Node-safe. */

/** A seeded random stream (mulberry32): the same seed always gives the same numbers. */
export function rng(seed: number): () => number {
  let a = (seed | 0) ^ 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit hash of two integers (and a seed) as a number in [0, 1). The same cell always hashes the same: scatter by cell and the world is stable. */
export function hash2(x: number, y: number, seed = 0): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1] (bilinear with smoothstep over a hashed lattice). */
export function valueNoise(x: number, y: number, seed = 0): number {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed), c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Fractal noise: `octaves` of value noise, each twice as fine and `gain` as strong; the result is in [0, 1]. */
export function fbm(x: number, y: number, octaves = 4, seed = 0, gain = 0.5): number {
  let s = 0, a = 1, f = 1, norm = 0;
  for (let i = 0; i < octaves; i++) { s += a * valueNoise(x * f, y * f, seed + i * 17); norm += a; a *= gain; f *= 2; }
  return s / norm;
}

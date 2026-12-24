import { hash2 } from './noise';

/**
 * PROCEDURAL BARK: tileable RGBA albedo and tangent-space normal pixels (Node-safe) for the tubes `generateTree` makes (their UVs run round the trunk in u and along it in
 * v, both repeating). `oak` = deep furrows broken into blocky plates, `birch` = near-white paper bark with dark horizontal lenticels, `conifer` = scaly plates in
 * long ridges. Upload with `Texture.fromPixels(device, w, h, albedo)` (sRGB) and `Texture.fromPixels(device, w, h, normal, { srgb: false })`, then
 * `new Material({ color: 0xffffff, map, normalMap, normalScale: 1.3, roughness: 0.95 })`. The vertex colours of the tubes tint it per tree and per streak.
 */
export type BarkKind = 'oak' | 'birch' | 'conifer';

/** Periodic value noise: repeats every `px` cells in x and `py` in y, so the texture tiles. */
function pnoise(x: number, y: number, px: number, py: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const h = (a: number, b: number) => hash2(((a % px) + px) % px, ((b % py) + py) % py, seed);
  const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function pfbm(x: number, y: number, px: number, py: number, oct: number, seed: number): number {
  let s = 0, a = 1, f = 1, n = 0;
  for (let i = 0; i < oct; i++) { s += a * pnoise(x * f, y * f, px * f, py * f, seed + i * 31); n += a; a *= 0.5; f *= 2; }
  return s / n;
}

export function barkTextures(kind: BarkKind, seed = 1, size = 128): { width: number; height: number; albedo: Uint8Array; normal: Uint8Array; height01: Float32Array } {
  const W = size, H = size * 2, hmap = new Float32Array(W * H), albedo = new Uint8Array(W * H * 4), normal = new Uint8Array(W * H * 4);
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const x = px / W, y = py / H;
    let h = 0, shade = 1, tint = 0;
    if (kind === 'oak') {
      // furrows: ridged noise stretched along the trunk, plates broken across it by a second noise
      const cols = 9, rid = 1 - Math.abs(2 * pfbm(x * cols + 0.5 * pfbm(x * 4, y * 2, 4, 2, 2, seed + 3), y * 3, cols, 3, 3, seed) - 1);
      const brk = pfbm(x * 14, y * 10, 14, 10, 3, seed + 7);
      h = Math.pow(rid, 1.6) * (0.55 + 0.45 * brk);
      shade = 0.38 + 0.8 * h; tint = pfbm(x * 6, y * 6, 6, 6, 2, seed + 11) * 0.12;
    } else if (kind === 'birch') {
      // smooth paper bark, dark horizontal lenticels and a faint peel
      const len = pfbm(x * 3, y * 24, 3, 24, 2, seed + 5), mark = Math.max(0, len - 0.62) * 5, peel = pfbm(x * 5, y * 5, 5, 5, 3, seed + 9);
      h = 0.5 + 0.12 * peel - 0.35 * Math.min(1, mark);
      shade = 0.9 - 0.62 * Math.min(1, mark) - 0.08 * peel; tint = 0;
    } else {
      // conifer: long ridges split into scales
      const cols = 7, rid = 1 - Math.abs(2 * pfbm(x * cols, y * 2, cols, 2, 3, seed) - 1), scale = Math.abs(Math.sin((y * 14 + Math.floor(x * cols) * 0.37) * Math.PI)), brk = pfbm(x * 10, y * 8, 10, 8, 3, seed + 4);
      h = rid * (0.6 + 0.4 * scale) * (0.6 + 0.4 * brk);
      shade = 0.42 + 0.75 * h; tint = brk * 0.1;
    }
    hmap[py * W + px] = h;
    const o = (py * W + px) * 4, k = Math.min(1.1, Math.max(0.15, shade));
    albedo[o] = Math.min(255, 200 * k * (1 + tint)); albedo[o + 1] = Math.min(255, 188 * k); albedo[o + 2] = Math.min(255, 172 * k * (1 - tint)); albedo[o + 3] = 255;
  }
  // normals from the height field (wrapping), strength depends on the bark
  const k = kind === 'birch' ? 1.2 : 3.2;
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const l = hmap[py * W + ((px + W - 1) % W)], r = hmap[py * W + ((px + 1) % W)], u = hmap[((py + H - 1) % H) * W + px], d = hmap[((py + 1) % H) * W + px];
    let nx = (l - r) * k, ny = (u - d) * k;
    const nz = 1, len = Math.hypot(nx, ny, nz);
    nx /= len; ny /= len;
    const o = (py * W + px) * 4;
    normal[o] = Math.round((nx * 0.5 + 0.5) * 255); normal[o + 1] = Math.round((ny * 0.5 + 0.5) * 255); normal[o + 2] = Math.round((nz / len * 0.5 + 0.5) * 255); normal[o + 3] = 255;
  }
  return { width: W, height: H, albedo, normal, height01: hmap };
}

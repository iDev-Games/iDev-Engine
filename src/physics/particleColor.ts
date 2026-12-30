/**
 * Pack a per-particle colour for `ParticleWorld.addBody({ color })` / `setColors`: `hex` is `0xRRGGBB` (sRGB) and `ao` (0..1, default 1) a baked ambient occlusion that darkens
 * the cube's faces (bake your own light into the colour: multiply it by the light level). The result is never 0, which would mean "no colour". @experimental
 */
export function packParticleColor(hex: number, ao = 1): number {
  const r = (hex >> 16) & 255, g = (hex >> 8) & 255, b = hex & 255, a = 1 + Math.round(Math.max(0, Math.min(1, ao)) * 254);
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

import type { LowPoly } from './lowpoly';
import { kOf } from './lowpoly';
import { PixelCanvas, type DecalTexture } from './decals';
import type { Part, Vec3 } from './model';

/**
 * FACE GENERATION: a face is a decal (see `decals.ts`) on the front of a head loft, drawn from a handful of proportions. `faceTexture(o)` makes the texture, `addFace(m, joint, headRings, o)`
 * lays it on the head so that the MIDDLE OF THE FACE is the front of the head (the loft's ring points start half a step to one side of the front, which is why a hand-placed decal came out
 * off centre) and the face spans the right heights. Give a `seed` and the proportions, the eye colour, the brow slant and the expression vary from it (the same seed always gives the
 * same face; seed 0 is the plain default); any field you set yourself wins over the seed. Everything is code: no image.
 */
export interface FaceOptions {
  /** Skin colour of the head: the shading round the eyes, the nose and the lids is a darker mix of it, the lips a redder one. Default 0xd2a07e. */
  skin?: number;
  /** Colour of the brows (and lashes): the hair colour. Default 0x3a2a20. */
  brow?: number;
  eye?: number;
  lips?: number;
  /** Half the distance between the eyes as a fraction of the face width (default 0.183). */
  eyeSpacing?: number;
  /** Eye width as a fraction of the face width (default 0.14) and openness as a fraction of its height (default 0.047). */
  eyeSize?: number;
  eyeOpen?: number;
  /** Brow slant (-1 = sad, 0 = flat, 1 = angry), thickness as a fraction of the face height (default 0.037) and height (default 0.72). */
  browSlant?: number;
  browThick?: number;
  browHeight?: number;
  /** Nose width (default 0.19 of the face width) and where its tip is (default 0.4 of the face height). */
  noseWidth?: number;
  noseTip?: number;
  /** Mouth width (default 0.37 of the face width), height on the face (default 0.25) and smile (-1..1, default 0.15: the corners rise or fall by that much of 0.03 of the face height). */
  mouthWidth?: number;
  mouthHeight?: number;
  smile?: number;
  /** Texture resolution (default [30, 38], about 0.011 cells a texel on a head 0.4 across). */
  res?: [number, number];
  seed?: number;
  /** Degrees of the head's circumference the face covers (default 97). */
  arc?: number;
  /** World heights the face spans (defaults: just above the chin up to 82% of the head). */
  from?: number;
  to?: number;
  lift?: number;
}

const mix = (a: number, b: number, t: number): number => {
  const c = (s: number) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return (c(16) << 16) | (c(8) << 8) | c(0);
};
const EYES = [0x58788c, 0x4a3322, 0x4f6e4a, 0x7a8086, 0x6b5a3a];

/** Fill in a face's proportions: the seed's draw for every field the caller left out. */
export function faceStyle(o: FaceOptions = {}): Required<Omit<FaceOptions, 'seed' | 'from' | 'to' | 'res' | 'arc' | 'lift'>> {
  const s = o.seed ?? 0;
  let a = (s * 2654435761) >>> 0;
  const r = (): number => { a = (a + 0x6d2b79f5) >>> 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const v = (def: number, spread: number): number => (s === 0 ? def : def + (r() - 0.5) * 2 * spread);
  const skin = o.skin ?? 0xd2a07e;
  return {
    skin, brow: o.brow ?? 0x3a2a20,
    eye: o.eye ?? (s === 0 ? EYES[0] : EYES[Math.floor(r() * EYES.length)]),
    lips: o.lips ?? mix(skin, 0xa5302e, 0.55),
    eyeSpacing: o.eyeSpacing ?? v(0.183, 0.025), eyeSize: o.eyeSize ?? v(0.14, 0.012), eyeOpen: o.eyeOpen ?? v(0.047, 0.005),
    browSlant: o.browSlant ?? v(0.1, 0.5), browThick: o.browThick ?? v(0.037, 0.012), browHeight: o.browHeight ?? v(0.72, 0.02),
    noseWidth: o.noseWidth ?? v(0.19, 0.04), noseTip: o.noseTip ?? v(0.4, 0.03),
    mouthWidth: o.mouthWidth ?? v(0.37, 0.06), mouthHeight: o.mouthHeight ?? v(0.25, 0.02), smile: o.smile ?? v(0.15, 0.5),
  };
}

/** The face as a decal texture (canvas units are texels: `res`), the eyes at 0.63 of its height, the nose tip, the mouth: see `FaceOptions`. */
export function faceTexture(o: FaceOptions = {}): { texture: DecalTexture; res: [number, number] } {
  const f = faceStyle(o), res = o.res ?? [30, 38], [W, H] = res, shade = mix(f.skin, 0x1a0e08, 0.35), white = 0xf2f1ee, c = new PixelCanvas(W, H);
  const eyeY = H * 0.63, ew = W * f.eyeSize, eh = H * f.eyeOpen;
  for (const side of [-1, 1]) {
    const ex = W * (0.5 + side * f.eyeSpacing);
    c.polygon([[ex - ew, eyeY], [ex, eyeY + eh * 0.9], [ex + ew, eyeY], [ex, eyeY - eh * 0.9]], white);     // the white of the eye
    c.circle(ex, eyeY, Math.max(1.2, eh * 1.15), f.eye).circle(ex, eyeY, Math.max(0.6, eh * 0.55), 0x141414);   // iris and pupil
    const by = H * f.browHeight, slant = f.browSlant * H * 0.025 * -side;                                   // brow: a bar, slanted by the expression
    c.polygon([[ex - ew * 1.1, by + slant - H * f.browThick / 2], [ex + ew * 1.1, by - slant - H * f.browThick / 2], [ex + ew * 1.1, by - slant + H * f.browThick / 2], [ex - ew * 1.1, by + slant + H * f.browThick / 2]], f.brow);
    c.line(ex - ew * 1.05, eyeY - eh * 0.9, ex + ew * 1.05, eyeY - eh * 0.9, 0.7, shade);                   // lower lid
  }
  const nx = W * 0.5, nw = W * f.noseWidth / 2, ntop = H * 0.66, nbot = H * f.noseTip;
  c.line(nx, ntop, nx, nbot + H * 0.04, 0.9, shade).polygon([[nx - nw, nbot], [nx + nw, nbot], [nx + nw * 0.55, nbot + H * 0.058], [nx - nw * 0.55, nbot + H * 0.058]], shade);   // the nose
  const my = H * f.mouthHeight, mw = W * f.mouthWidth / 2, sm = f.smile * H * 0.03;
  c.polygon([[nx - mw, my + sm], [nx + mw, my + sm], [nx + mw * 0.55, my - H * 0.058], [nx - mw * 0.55, my - H * 0.058]], f.lips).line(nx - mw, my + sm, nx + mw, my + sm, 0.8, shade);   // lips and the line between
  return { texture: c.build(), res };
}

/**
 * Lay a generated face on a head. `headRings` are the head loft's rings in WORLD coordinates (`headSections.map((s) => ringPoints(s, n))`); the face is centred on the front whatever the ring
 * count, covers `arc` degrees round and the heights `from` .. `to`. Bound to `joint` (the head). Returns the decal part.
 */
export function addFace(m: LowPoly, joint: string, headRings: Vec3[][], o: FaceOptions & { name?: string; offset?: number } = {}): Part {
  const n = headRings[0].length, offset = o.offset ?? 0.5, half = ((o.arc ?? 97) / 2 / 360) * n, ys = headRings.map((r) => r[0][1]);
  const lo = o.from ?? ys[0] + 0.02, hi = o.to ?? ys[0] + (ys[ys.length - 1] - ys[0]) * 0.82;
  const { texture, res } = faceTexture(o);
  return m.decal(o.name ?? 'face', joint, { rings: headRings, k: [kOf(ys, lo), kOf(ys, hi)], i: [-offset - half, -offset + half] }, texture, { color: 0xffffff, rough: 0.7, res, lift: o.lift ?? 0.006 });
}

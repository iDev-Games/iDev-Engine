import { lowPolyFigure } from './lowpolyFigure';
import type { LowPolyFigureOptions } from './lowpolyFigure';
import type { ModelDef, Part, Vec3 } from './model';

/** Scale a whole model about the origin (the floor under the feet): joint offsets, every part's position, size and vertices. Use it for height (`sy`) and build (`sx`, `sz`). */
export function scaleModel(def: ModelDef, s: Vec3): ModelDef {
  const [sx, sy, sz] = s, v = (p: Vec3): Vec3 => [p[0] * sx, p[1] * sy, p[2] * sz];
  const part = (p: Part): Part => ({
    ...p, pos: p.pos ? v(p.pos) : p.pos, size: [p.size[0] * Math.abs(sx), p.size[1] * Math.abs(sy), p.size[2] * Math.abs(sz)],
    rings: p.rings ? p.rings.map((r) => r.map(v)) : p.rings, verts: p.verts ? p.verts.map(v) : p.verts, profile: p.profile ? p.profile.map(([r, y]) => [r * (sx + sz) / 2, y * sy] as [number, number]) : p.profile,
  });
  return { name: def.name, joints: def.joints.map((j) => ({ ...j, offset: v(j.offset) })), parts: def.parts.map(part) };
}

const SKIN = [0xf1c8a5, 0xd9a47c, 0xc08a62, 0x9a6642, 0x7a4c32, 0x5a3825];
const HAIR = [0x1c1410, 0x2c2118, 0x4a3320, 0x7a5a30, 0xb8894a, 0x8a8a88];
const COAT = [0x3d5a7a, 0x6b3a3a, 0x4a6b44, 0x7a6a3a, 0x5a4a6a, 0x3a3a40, 0x8a5a2a];
const PANTS = [0x4a4540, 0x34363c, 0x5a4a38, 0x3a4636];
const BOOTS = [0x3a2a1e, 0x24201c, 0x5a3a22];

export interface PersonOptions extends LowPolyFigureOptions {
  seed?: number;
  /** Height in cells (2 per metre): 3.45 .. 3.95 by default from the seed. The figure is 3.78 tall. */
  height?: number;
  /** -1 slim .. 1 broad (scales width and depth by up to +-12% and +-8%); from the seed by default. */
  build?: number;
}

/** What a seed decides about a person (before any option overrides it): useful to show a name tag or to place a person in a world. */
export function personLook(seed: number, o: PersonOptions = {}): Required<Pick<PersonOptions, 'skin' | 'hair' | 'coat' | 'pants' | 'boots' | 'height' | 'build'>> {
  let a = ((seed + 1) * 2654435761) >>> 0;
  const r = (): number => { a = (a + 0x6d2b79f5) >>> 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const pick = <T,>(l: T[]): T => l[Math.floor(r() * l.length)];
  const skin = pick(SKIN), hair = pick(HAIR), coat = pick(COAT), pants = pick(PANTS), boots = pick(BOOTS), height = 3.45 + r() * 0.5, build = (r() - 0.5) * 2;
  return { skin: o.skin ?? skin, hair: o.hair ?? hair, coat: o.coat ?? coat, pants: o.pants ?? pants, boots: o.boots ?? boots, height: o.height ?? height, build: o.build ?? build };
}

/**
 * A whole PERSON from a seed: `lowPolyFigure` with a skin tone, hair, coat, trousers and boots drawn from palettes, a generated face (`addFace`, same seed), a height and a build
 * (`scaleModel`). The same seed always gives the same person; any option you pass wins over the seed. Same skeleton and cloth joints as the figure, so the shared clips pose it.
 */
export function lowPolyPerson(o: PersonOptions = {}): ModelDef {
  const seed = o.seed ?? 1, look = personLook(seed, o);
  const def = lowPolyFigure({ ...o, skin: look.skin, hair: look.hair, coat: look.coat, pants: look.pants, boots: look.boots, seed });
  const sy = look.height / 3.78, sx = 1 + look.build * 0.12, sz = 1 + look.build * 0.08;
  return { ...scaleModel(def, [sx, sy, sz]), name: 'lowpoly person ' + seed };
}

import type { GeometryData } from '../render/geometry';
import { rng } from './noise';

/**
 * A GRASS TUFT: a handful of curved, tapering blades from one root, as one mesh (geometry only, no GPU). Scatter thousands with `FoliageField` (each tuft is one
 * instance) and sway them with a `Material` that has `wind`. Units are cells (0.5 m): the default tuft is about 0.45 m tall.
 * Blades are strips of `segments` quads narrowing to a point and bending over (more at the tip), coloured by vertex colours from a dark root to a pale tip with a
 * little variation per blade (some dry, some bluer); the normals lean towards the sky so a whole field lights softly like a carpet instead of showing single blades.
 */
export interface GrassOptions {
  seed?: number;
  blades?: number;
  /** Mean blade height (cells). */
  height?: number;
  /** Blade width at the root (cells). */
  width?: number;
  /** Radius the roots are spread over (cells). */
  spread?: number;
  /** How far the tip leans out, as a fraction of the height (0 = straight up). */
  bend?: number;
  /** Segments per blade (3 is plenty). */
  segments?: number;
  /** Root and tip colours (sRGB hex). */
  root?: number;
  tip?: number;
  /** 0..1: how many blades are dry / yellow. */
  dry?: number;
}

const hexRgb = (c: number): [number, number, number] => [(c >> 16) & 255, (c >> 8) & 255, c & 255];

export function grassTuft(o: GrassOptions = {}): GeometryData {
  const rnd = rng(o.seed ?? 1), blades = o.blades ?? 7, H = o.height ?? 0.9, W = o.width ?? 0.07, spread = o.spread ?? 0.3, bend = o.bend ?? 0.45, S = o.segments ?? 3;
  const root = hexRgb(o.root ?? 0x4f7428), tip = hexRgb(o.tip ?? 0xaed05a), dryC: [number, number, number] = [0xb5, 0xa4, 0x5a], dry = o.dry ?? 0.12;
  const pos: number[] = [], nrm: number[] = [], col: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let b = 0; b < blades; b++) {
    const ang = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * spread, rx = Math.cos(ang) * rr, rz = Math.sin(ang) * rr;
    const face = rnd() * Math.PI * 2, dx = Math.cos(face), dz = Math.sin(face);          // the direction the blade leans
    const h = H * (0.55 + rnd() * 0.65), w = W * (0.7 + rnd() * 0.6), lean = bend * (0.3 + rnd() * 0.9);
    const isDry = rnd() < dry, tone = 0.8 + rnd() * 0.4, blue = rnd() * 0.12;
    const base = pos.length / 3;
    // the strip's side axis is perpendicular to the lean direction
    const sx = -dz, sz = dx;
    for (let s = 0; s <= S; s++) {
      const t = s / S, y = h * t, out = lean * h * t * t, half = s === S ? 0 : w * 0.5 * (1 - t * 0.75) * (s === 0 ? 1 : 1);
      const cx = rx + dx * out, cz = rz + dz * out;
      // the blade surface faces sideways of its lean; lean the normal up a little more with height
      const slope = lean * 2 * t, nl = Math.hypot(1, slope);
      const fnx = (-dx * slope) / nl, fny = 1 / nl, fnz = (-dz * slope) / nl;       // the face normal: up and against the lean
      const nx = fnx * 0.55 + sx * 0.0, ny = fny * 0.55 + 0.8, nz = fnz * 0.55 + sz * 0.0, nn = Math.hypot(nx, ny, nz);
      const c0 = isDry ? dryC : tip, mixT = Math.pow(t, 0.8);
      const r = (root[0] + (c0[0] - root[0]) * mixT) * tone, g = (root[1] + (c0[1] - root[1]) * mixT) * tone, bl = (root[2] + (c0[2] - root[2]) * mixT) * tone + blue * 40 * t;
      const colr = [Math.min(255, r), Math.min(255, g), Math.min(255, bl), 255];
      if (s === S) { pos.push(cx, y, cz); nrm.push(nx / nn, ny / nn, nz / nn); col.push(...colr); uv.push(0.5, 1); }
      else for (const side of [-1, 1]) { pos.push(cx + sx * half * side, y, cz + sz * half * side); nrm.push(nx / nn, ny / nn, nz / nn); col.push(...colr); uv.push(side < 0 ? 0 : 1, t); }
    }
    // indices: quads between rows (2 verts per row, the last row is the single tip vertex)
    for (let s = 0; s < S; s++) {
      const a = base + s * 2;
      if (s < S - 1) idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
      else idx.push(a, a + 1, base + S * 2);
    }
  }
  return { positions: pos, normals: nrm, colors: col, uvs: uv, indices: idx };
}

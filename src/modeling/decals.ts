/**
 * Procedural decals: small textures that are code, not image files. A texture is a function of (u, v) in 0..1 (v = 1 at the top) that returns a colour
 * (0xRRGGBB) or -1 for "see through"; `LowPoly.decal` lays one on a surface as a grid of flat-coloured pixel quads (each texel is geometry, same-coloured
 * runs are merged), so a number plate with its letters, a badge, a grille, a shield emblem or a lamp reflector costs a few hundred triangles and needs no
 * UVs, no image and no change to the vertex format. \`Canvas\` is a tiny drawing API for them, in canvas units (x 0..width, y 0..height, y up).
 */
export type Texel = number;
export type DecalTexture = (u: number, v: number) => Texel;
export const CLEAR = -1;

// 5 x 7 bitmap font (rows top to bottom, 1 = ink), upper case, digits and a little punctuation
const FONT: Record<string, string> = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110', C: '01110 10001 10000 10000 10000 10001 01110',
  D: '11110 10001 10001 10001 10001 10001 11110', E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001', I: '01110 00100 00100 00100 00100 00100 01110',
  J: '00111 00010 00010 00010 00010 10010 01100', K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 11001 10101 10011 10001 10001 10001', O: '01110 10001 10001 10001 10001 10001 01110',
  P: '11110 10001 10001 11110 10000 10000 10000', Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100', U: '10001 10001 10001 10001 10001 10001 01110',
  V: '10001 10001 10001 10001 10001 01010 00100', W: '10001 10001 10001 10101 10101 10101 01010', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110', 1: '00100 01100 00100 00100 00100 00100 01110', 2: '01110 10001 00001 00010 00100 01000 11111',
  3: '11110 00001 00001 01110 00001 00001 11110', 4: '00010 00110 01010 10010 11111 00010 00010', 5: '11111 10000 11110 00001 00001 10001 01110',
  6: '00110 01000 10000 11110 10001 10001 01110', 7: '11111 00001 00010 00100 01000 01000 01000', 8: '01110 10001 10001 01110 10001 10001 01110',
  9: '01110 10001 10001 01111 00001 00010 01100',
  '-': '00000 00000 00000 11111 00000 00000 00000', '/': '00001 00001 00010 00100 01000 10000 10000', '.': '00000 00000 00000 00000 00000 01100 01100',
  ' ': '00000 00000 00000 00000 00000 00000 00000',
};
const GLYPHS = new Map(Object.entries(FONT).map(([k, v]) => [k, v.split(' ')]));

/** Width in canvas units of `text` drawn with capitals `h` units tall (a character is 5 columns of ink and 1 of space, each h / 7). */
export function textWidth(text: string, h: number): number { return (text.length * 6 - 1) * (h / 7); }

/** Layers of shapes painted one over another; later layers cover earlier ones. `build()` returns the texture function. */
export class PixelCanvas {
  private layers: DecalTexture[] = [];
  constructor(readonly width: number, readonly height = 1) {}

  private add(inside: (x: number, y: number) => boolean, color: number): this {
    const W = this.width, H = this.height;
    this.layers.push((u, v) => (inside(u * W, v * H) ? color : CLEAR));
    return this;
  }
  fill(color: number): this { return this.add(() => true, color); }
  rect(x0: number, y0: number, x1: number, y1: number, color: number): this { return this.add((x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1, color); }
  circle(cx: number, cy: number, r: number, color: number): this { return this.add((x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r, color); }
  ring(cx: number, cy: number, r0: number, r1: number, color: number): this { return this.add((x, y) => { const d = (x - cx) ** 2 + (y - cy) ** 2; return d >= r0 * r0 && d <= r1 * r1; }, color); }
  /** A filled polygon from its corners in canvas units (any winding; convex or not): a raked window, a swept lamp. */
  polygon(pts: [number, number][], color: number): this {
    return this.add((x, y) => {
      let inside = false;
      for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
        const [ax, ay] = pts[a], [bx, by] = pts[b];
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
      }
      return inside;
    }, color);
  }
  /** A thick line segment from (ax, ay) to (bx, by), `w` units wide. */
  line(ax: number, ay: number, bx: number, by: number, w: number, color: number): this {
    return this.add((x, y) => {
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
      return (x - (ax + t * dx)) ** 2 + (y - (ay + t * dy)) ** 2 <= (w / 2) ** 2;
    }, color);
  }
  /** Text in the 5 x 7 font; (x, y) is the bottom left, `h` the height of capitals in canvas units. */
  text(text: string, x: number, y: number, h: number, color: number): this {
    const px = h / 7, up = text.toUpperCase();
    return this.add((cx, cy) => {
      const col = Math.floor((cx - x) / px), row = Math.floor((y + h - cy) / px);
      if (col < 0 || row < 0 || row > 6) return false;
      const ci = Math.floor(col / 6), cc = col % 6;
      if (ci >= up.length || cc > 4) return false;
      const g = GLYPHS.get(up[ci]);
      return !!g && g[row][cc] === '1';
    }, color);
  }
  build(): DecalTexture {
    const L = this.layers;
    return (u, v) => { for (let i = L.length - 1; i >= 0; i--) { const c = L[i](u, v); if (c !== CLEAR) return c; } return CLEAR; };
  }
}

// ---- ready-made textures ----------------------------------------------------------------------------------------------------------------

/** A European style number plate: white, dark border, a blue strip, the text in black. Resolution: `plateRes(text)`. */
export function plateRes(text: string): [number, number] { return [Math.ceil(textWidth(text, 7)) + 11, 11]; }
export function plateTexture(text: string, o: { ink?: number; paper?: number; strip?: number } = {}): DecalTexture {
  const [W, H] = plateRes(text), ink = o.ink ?? 0x15171a, paper = o.paper ?? 0xf1f1ec;
  const c = new PixelCanvas(W, H).fill(paper);
  c.rect(0, 0, W, 1, ink).rect(0, H - 1, W, H, ink).rect(0, 0, 1, H, ink).rect(W - 1, 0, W, H, ink);
  c.rect(1, 1, 6, H - 1, o.strip ?? 0x1d3f9a);
  c.text(text, 8, 2, 7, ink);
  return c.build();
}

/** Horizontal slats: `bars` chrome bars on a dark background (a grille). */
export function slatTexture(rows: number, bar = 0xd6dadd, dark = 0x131316): DecalTexture {
  return (_u, v) => (Math.floor((1 - v) * rows) % 3 === 1 ? bar : dark);
}

/** A honeycomb / mesh of small dark cells on black (an air intake). */
export function meshTexture(cols: number, rows: number, cell = 0x2b2d31, wire = 0x0d0d0f): DecalTexture {
  return (u, v) => { const x = Math.floor(u * cols), y = Math.floor((1 - v) * rows); return (x + (y % 2) * 2) % 4 < 3 ? cell : wire; };
}

/** A round badge: a chrome ring, a dark blue field and a white diagonal. `aspect` = width / height of the surface so it stays round. */
export function roundelTexture(aspect = 1, field = 0x1b3a6b, rim = 0xe8ecef): DecalTexture {
  const c = new PixelCanvas(aspect, 1);
  c.circle(aspect / 2, 0.5, 0.5, rim).circle(aspect / 2, 0.5, 0.4, field).line(aspect / 2 - 0.16, 0.3, aspect / 2 + 0.16, 0.7, 0.12, rim);
  return c.build();
}

/** A headlamp lens: a big projector and a smaller one, each a dark ring with a bright centre, and an amber indicator bar. `aspect` = width / height. */
export function lampTexture(aspect: number, lens = 0xb8c4cc): DecalTexture {
  const c = new PixelCanvas(aspect, 1).fill(lens);
  const p = (cx: number, r: number) => c.ring(cx, 0.5, r * 0.8, r, 0x23272c).circle(cx, 0.5, r * 0.8, 0x8d9aa5).circle(cx, 0.5, r * 0.35, 0xe9eef2);
  p(aspect * 0.27, 0.42); p(aspect * 0.6, 0.3);
  c.rect(aspect * 0.8, 0.28, aspect * 0.96, 0.72, 0xd9992e);
  return c.build();
}

/** A shield crest: a boss ring at the centre, a bolt along the axis and pairs of swept feathers above and below it, in one colour on see-through. `aspect` = width / height. */
export function wingsTexture(aspect: number, color = 0xd8b04a): DecalTexture {
  const c = new PixelCanvas(aspect, 1), cx = aspect / 2, half = aspect / 2 - 0.03, rb = Math.min(0.12, half * 0.7);
  c.ring(cx, 0.5, rb * 0.62, rb, color).circle(cx, 0.5, rb * 0.25, color);
  c.line(cx, 0.9, cx, 0.5 + rb, 0.035, color).line(cx, 0.1, cx, 0.5 - rb, 0.035, color);
  for (const s of [-1, 1]) for (const up of [1, -1]) for (let j = 0; j < 4; j++) {
    const y = 0.5 + up * (rb + 0.07 + 0.075 * j);
    c.line(cx + s * half * 0.12, y, cx + s * half * (0.95 - 0.1 * j), y + up * (0.05 + 0.015 * j), 0.032, color);
  }
  return c.build();
}

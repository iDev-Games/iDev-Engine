import { Batch } from './buildings';

/**
 * REAL FURNITURE from boxes, tapered legs and chamfers: a dining table with turned-in tapered legs and a chamfered top, a spindle-back chair with an upholstered seat, a sofa with
 * cushions, a bed with headboard, pillows and a blanket, a wardrobe with panelled doors, a bookshelf with books, kitchen cabinets with a sink, a stove, a nightstand, a chest,
 * an armchair. Sizes are in cells (1 cell = 0.5 m) and true to life (a table is 0.75 m = 1.5 cells high, a seat 0.45 m). Each builder returns the footprint and a `draw`
 * that fills the `wood`, `cloth` (upholstery, bedding), `metal` (handles, burners) and `paper` (books) batches in the piece's own frame: origin in the middle of the footprint on the
 * floor, the FRONT towards +z. Node-safe. @experimental
 */
export interface FurnitureStyle { wood: [number, number, number]; dark: [number, number, number]; paint: [number, number, number]; cloth: [number, number, number]; cloth2: [number, number, number] }
export interface FurnitureBuild { w: number; d: number; h: number; draw(wood: Batch, cloth: Batch, metal: Batch, books?: Batch): void }
const mul = (c: [number, number, number], k: number): [number, number, number] => [Math.min(255, c[0] * k), Math.min(255, c[1] * k), Math.min(255, c[2] * k)];
const BLACK: [number, number, number] = [30, 30, 34];

/** Pick a furniture look from a seed value in 0..1 values: light oak, walnut, painted, with matching upholstery. */
export function furnitureStyle(a: number, b: number, c: number): FurnitureStyle {
  const woods: [number, number, number][] = [[198, 158, 106], [150, 104, 66], [176, 128, 84], [120, 82, 52]], cloths: [number, number, number][] = [[176, 160, 130], [96, 112, 132], [132, 70, 62], [92, 120, 92], [150, 138, 150]];
  const w = woods[Math.floor(a * woods.length) % woods.length];
  return { wood: w, dark: mul(w, 0.62), paint: [[232, 228, 218], [196, 208, 196], [206, 198, 178]][Math.floor(b * 3) % 3] as [number, number, number], cloth: cloths[Math.floor(c * cloths.length) % cloths.length], cloth2: mul(cloths[Math.floor((c * 7.3) % 1 * cloths.length) % cloths.length], 1.1) };
}

/** A dining table: a chamfered top on a thin apron, four tapered legs. */
export function diningTable(s: FurnitureStyle, w = 3.8, d = 2.1): FurnitureBuild {
  const h = 1.5;
  return { w, d, h, draw(wood, cloth) {
    cloth.color(mul(s.cloth, 0.75)); cloth.box(-w / 2 - 0.9, 0.005, -d / 2 - 0.9, w / 2 + 0.9, 0.04, d / 2 + 0.9);           // a rug under the table and its chairs
    cloth.color(mul(s.cloth, 1.15)); cloth.box(-w / 2 - 0.75, 0.04, -d / 2 - 0.75, w / 2 + 0.75, 0.05, -d / 2 - 0.65); cloth.box(-w / 2 - 0.75, 0.04, d / 2 + 0.65, w / 2 + 0.75, 0.05, d / 2 + 0.75);
    wood.color(s.wood); wood.chamfer(-w / 2, h - 0.16, -d / 2, w / 2, h, d / 2, 0.06);
    wood.color(mul(s.wood, 0.9));
    wood.box(-w / 2 + 0.22, h - 0.5, -d / 2 + 0.2, w / 2 - 0.22, h - 0.16, -d / 2 + 0.3); wood.box(-w / 2 + 0.22, h - 0.5, d / 2 - 0.3, w / 2 - 0.22, h - 0.16, d / 2 - 0.2);
    wood.box(-w / 2 + 0.2, h - 0.5, -d / 2 + 0.3, -w / 2 + 0.3, h - 0.16, d / 2 - 0.3); wood.box(w / 2 - 0.3, h - 0.5, -d / 2 + 0.3, w / 2 - 0.2, h - 0.16, d / 2 - 0.3);
    wood.color(s.wood);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) wood.frustum(sx * (w / 2 - 0.34), sz * (d / 2 - 0.32), 0, h - 0.16, 0.12, 0.24);
  } };
}

/** A spindle-back chair with an upholstered seat: tapered front legs, tall back posts, a top rail and seven spindles. */
export function chair(s: FurnitureStyle): FurnitureBuild {
  const w = 0.95, d = 0.95, h = 2.0, sh = 0.9;
  return { w, d, h, draw(wood, cloth) {
    wood.color(s.wood);
    for (const sx of [-1, 1]) wood.frustum(sx * (w / 2 - 0.12), d / 2 - 0.12, 0, sh, 0.1, 0.17);                                     // front legs
    for (const sx of [-1, 1]) wood.box(sx * (w / 2 - 0.12) - 0.085, 0, -d / 2 + 0.04, sx * (w / 2 - 0.12) + 0.085, h, -d / 2 + 0.2);   // back legs run up into the back posts
    wood.box(-w / 2 + 0.04, sh - 0.12, -d / 2 + 0.04, w / 2 - 0.04, sh, d / 2 - 0.04);                                                // the seat frame
    wood.box(-w / 2 + 0.1, 0.38, d / 2 - 0.2, w / 2 - 0.1, 0.5, d / 2 - 0.12); wood.box(-w / 2 + 0.1, 0.38, -d / 2 + 0.12, w / 2 - 0.1, 0.5, -d / 2 + 0.2);   // stretchers
    wood.box(-w / 2 + 0.06, h - 0.2, -d / 2 + 0.04, w / 2 - 0.06, h, -d / 2 + 0.18);                                                   // the top rail
    wood.box(-w / 2 + 0.1, 1.2, -d / 2 + 0.05, w / 2 - 0.1, 1.32, -d / 2 + 0.17);                                                      // a lower rail
    for (let i = 0; i < 6; i++) { const x = -w / 2 + 0.22 + (i * (w - 0.44)) / 5; wood.box(x - 0.035, 1.32, -d / 2 + 0.07, x + 0.035, h - 0.2, -d / 2 + 0.15); }   // spindles
    cloth.color(s.cloth); cloth.chamfer(-w / 2 + 0.08, sh, -d / 2 + 0.2, w / 2 - 0.08, sh + 0.14, d / 2 - 0.04, 0.04);
  } };
}

/** An armchair: low arms, a back cushion, a seat cushion. */
export function armchair(s: FurnitureStyle): FurnitureBuild {
  const w = 2.2, d = 2.0, h = 1.9;
  return { w, d, h, draw(wood, cloth) {
    wood.color(s.dark); for (const sx of [-1, 1]) for (const sz of [-1, 1]) wood.frustum(sx * (w / 2 - 0.2), sz * (d / 2 - 0.2), 0, 0.3, 0.14, 0.2);
    cloth.color(s.cloth); cloth.soft(-w / 2, 0.3, -d / 2, w / 2, 0.8, d / 2, 0.05);
    cloth.color(mul(s.cloth, 0.92)); for (const sx of [-1, 1]) cloth.soft(sx * (w / 2 - 0.28) - 0.28, 0.8, -d / 2, sx * (w / 2 - 0.28) + 0.28, 1.35, d / 2, 0.08);
    cloth.color(mul(s.cloth, 1.08)); cloth.soft(-w / 2 + 0.56, 0.8, -d / 2, w / 2 - 0.56, 0.95, d / 2 - 0.2, 0.05); cloth.soft(-w / 2 + 0.56, 0.95, -d / 2, w / 2 - 0.56, h, -d / 2 + 0.55, 0.1);
  } };
}

/** A three-seat sofa: a plinth on short legs, two seat cushions, two back cushions, arms. */
export function sofa(s: FurnitureStyle, w = 4.6): FurnitureBuild {
  const d = 1.9, h = 1.85;
  return { w, d, h, draw(wood, cloth) {
    wood.color(s.dark); for (const sx of [-1, 1]) for (const sz of [-1, 1]) wood.frustum(sx * (w / 2 - 0.2), sz * (d / 2 - 0.2), 0, 0.3, 0.14, 0.22);
    cloth.color(mul(s.cloth, 0.9)); cloth.soft(-w / 2, 0.3, -d / 2, w / 2, 0.75, d / 2, 0.05);                      // the base
    for (const sx of [-1, 1]) cloth.soft(sx * (w / 2 - 0.25) - 0.25, 0.75, -d / 2, sx * (w / 2 - 0.25) + 0.25, 1.3, d / 2, 0.08);   // the arms
    cloth.color(s.cloth); const sw = (w - 1.0) / 2;
    for (let i = 0; i < 2; i++) { const x0 = -w / 2 + 0.5 + i * sw; cloth.soft(x0 + 0.02, 0.75, -d / 2 + 0.5, x0 + sw - 0.02, 1.0, d / 2 - 0.02, 0.06); }       // seat cushions
    cloth.color(mul(s.cloth, 1.06)); for (let i = 0; i < 2; i++) { const x0 = -w / 2 + 0.5 + i * sw; cloth.soft(x0 + 0.02, 1.0, -d / 2 + 0.05, x0 + sw - 0.02, h, -d / 2 + 0.55, 0.12); }   // back cushions
  } };
}

/** A bed (head to -z): a frame with a headboard and footboard, a mattress, a blanket folded over its lower part, two pillows. */
export function bed(s: FurnitureStyle): FurnitureBuild {
  const w = 3.3, d = 4.3, h = 2.2;
  return { w, d, h, draw(wood, cloth) {
    wood.color(s.wood); wood.box(-w / 2, 0.3, -d / 2, w / 2, 0.75, d / 2);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) wood.frustum(sx * (w / 2 - 0.14), sz * (d / 2 - 0.14), 0, 0.35, 0.22, 0.26);
    wood.box(-w / 2, 0.3, -d / 2, w / 2, h, -d / 2 + 0.22);                                                                          // the headboard
    wood.color(mul(s.wood, 1.08)); wood.chamfer(-w / 2 - 0.04, h - 0.18, -d / 2 - 0.04, w / 2 + 0.04, h, -d / 2 + 0.26, 0.05);
    wood.color(s.wood); wood.box(-w / 2, 0.3, d / 2 - 0.18, w / 2, 1.1, d / 2);                                                       // the footboard
    cloth.color([232, 230, 222]); cloth.soft(-w / 2 + 0.1, 0.75, -d / 2 + 0.22, w / 2 - 0.1, 1.3, d / 2 - 0.18, 0.08);             // the mattress
    cloth.color(s.cloth); cloth.soft(-w / 2 + 0.06, 1.3, -d / 2 + 1.5, w / 2 - 0.06, 1.42, d / 2 - 0.1, 0.05);                        // the blanket
    cloth.color(mul(s.cloth, 0.85)); cloth.box(-w / 2 + 0.06, 1.1, d / 2 - 0.12, w / 2 - 0.06, 1.42, d / 2 - 0.1);                         // its fold over the foot
    cloth.color([244, 242, 234]); for (const sx of [-1, 1]) cloth.soft(sx * 0.82 - 0.7, 1.3, -d / 2 + 0.3, sx * 0.82 + 0.7, 1.62, -d / 2 + 1.2, 0.14);   // pillows
  } };
}

/** A wardrobe: a plinth, two panelled doors with handles, a cornice. */
export function wardrobe(s: FurnitureStyle): FurnitureBuild {
  const w = 2.8, d = 1.3, h = 4.1;
  return { w, d, h, draw(wood, _cloth, metal) {
    wood.color(s.dark); wood.box(-w / 2, 0, -d / 2, w / 2, 0.25, d / 2);
    wood.color(s.wood); wood.box(-w / 2, 0.25, -d / 2, w / 2, h - 0.2, d / 2 - 0.06);
    wood.color(mul(s.wood, 1.1)); wood.chamfer(-w / 2 - 0.1, h - 0.2, -d / 2 - 0.05, w / 2 + 0.1, h, d / 2 + 0.08, 0.06);
    for (const sx of [-1, 1]) {                                                                                                       // two doors with raised panels
      const x0 = sx < 0 ? -w / 2 + 0.08 : 0.03, x1 = sx < 0 ? -0.03 : w / 2 - 0.08;
      wood.color(mul(s.wood, 0.97)); wood.box(x0, 0.32, d / 2 - 0.08, x1, h - 0.28, d / 2);
      wood.color(mul(s.wood, 1.12)); wood.box(x0 + 0.18, 0.55, d / 2, x1 - 0.18, 1.7, d / 2 + 0.05); wood.box(x0 + 0.18, 2.0, d / 2, x1 - 0.18, h - 0.55, d / 2 + 0.05);
    }
    metal.color(BLACK); for (const sx of [-1, 1]) metal.box(sx * 0.2 - 0.04, 1.9, d / 2 + 0.04, sx * 0.2 + 0.04, 2.5, d / 2 + 0.1);
  } };
}

/**
 * A bookshelf with five shelves and rows of books of different heights, widths and colours. The books go in the `books` batch (a leather-grain material, so they do not shimmer like the
 * woven `cloth`): each is a soft-edged block in a leather or cloth colour with a spine that has two raised bands and a label, a few lean against their neighbour, and some shelves have a
 * gap, a pile lying flat or a small box. Without a `books` batch (older callers) they fall back to `cloth`.
 */
export function bookshelf(s: FurnitureStyle, seed = 1): FurnitureBuild {
  const w = 3.0, d = 0.9, h = 4.0;
  return { w, d, h, draw(wood, cloth, _metal, books) {
    const B = books ?? cloth;
    wood.color(s.wood);
    wood.box(-w / 2, 0, -d / 2, -w / 2 + 0.12, h, d / 2); wood.box(w / 2 - 0.12, 0, -d / 2, w / 2, h, d / 2); wood.box(-w / 2, 0, -d / 2, w / 2, h, -d / 2 + 0.06);
    for (let i = 0; i < 6; i++) wood.box(-w / 2, 0.2 + i * 0.76, -d / 2, w / 2, 0.2 + i * 0.76 + 0.1, d / 2);
    let r = seed * 9301 + 49297; const rnd = () => { r = (r * 9301 + 49297) % 233280; return r / 233280; };
    const covers: [number, number, number][] = [[124, 40, 38], [44, 70, 108], [52, 90, 62], [150, 118, 56], [86, 58, 100], [176, 168, 148], [66, 46, 34], [104, 62, 36], [38, 52, 70], [92, 30, 44]];
    const z0 = -d / 2 + 0.1, z1 = d / 2 - 0.1, dark = (c: [number, number, number], k: number): [number, number, number] => [c[0] * k, c[1] * k, c[2] * k];
    for (let i = 0; i < 5; i++) {
      const y = 0.3 + i * 0.76; let x = -w / 2 + 0.2;
      if (i === 4 && rnd() < 0.5) { for (let k = 0; k < 3; k++) { const c = covers[Math.floor(rnd() * covers.length)], bw = 0.55 - k * 0.06, bh = 0.09 + rnd() * 0.04; B.color(c); B.chamfer(w / 2 - 0.2 - bw - rnd() * 0.05, y + k * bh, z0 + 0.05, w / 2 - 0.2, y + (k + 1) * bh, z1 - 0.02, 0.012); } }   // a pile lying flat at the end
      const limit = w / 2 - (i === 4 ? 0.9 : 0.3);
      while (x < limit) {
        const bw = 0.09 + rnd() * 0.13, bh = 0.42 + rnd() * 0.26;
        if (rnd() < 0.1) { x += 0.28; continue; }
        const c = covers[Math.floor(rnd() * covers.length)], lean = rnd() < 0.06 ? 0.1 : 0;
        B.color(c); B.chamfer(x, y, z0, x + bw, y + bh, z1, 0.014);
        if (!lean) {                                                                                  // the spine: two bands and a label
          B.color(dark(c, 0.62)); B.box(x - 0.004, y + bh * 0.14, z1, x + bw + 0.004, y + bh * 0.14 + 0.035, z1 + 0.014); B.box(x - 0.004, y + bh * 0.84, z1, x + bw + 0.004, y + bh * 0.84 + 0.035, z1 + 0.014);
          B.color(rnd() < 0.5 ? [206, 178, 104] : [222, 214, 190]); B.box(x + bw * 0.2, y + bh * 0.4, z1, x + bw * 0.8, y + bh * 0.4 + bh * 0.2, z1 + 0.012);
        }
        x += bw + 0.012 + lean;
      }
    }
  } };
}

/** A kitchen counter run of `len` cells: cabinets with door fronts and handles, a worktop, a sink with a tap. */
export function counter(s: FurnitureStyle, len = 6): FurnitureBuild {
  const d = 1.3, h = 1.9;
  return { w: len, d, h, draw(wood, cloth, metal) {
    wood.color(s.paint); wood.box(-len / 2, 0.15, -d / 2, len / 2, 1.75, d / 2 - 0.05);
    wood.color(s.dark); wood.box(-len / 2, 0, -d / 2 + 0.1, len / 2, 0.15, d / 2 - 0.05);                                           // the kick board
    const n = Math.max(2, Math.round(len / 1.5)), cw = len / n;
    for (let i = 0; i < n; i++) { const x0 = -len / 2 + i * cw; wood.color(mul(s.paint, 0.96)); wood.box(x0 + 0.04, 0.22, d / 2 - 0.06, x0 + cw - 0.04, 1.7, d / 2); wood.color(mul(s.paint, 1.04)); wood.box(x0 + 0.16, 0.38, d / 2, x0 + cw - 0.16, 1.54, d / 2 + 0.04); metal.color(BLACK); metal.box(x0 + cw / 2 - 0.2, 1.3, d / 2 + 0.04, x0 + cw / 2 + 0.2, 1.36, d / 2 + 0.1); }
    cloth.color([150, 150, 148]); cloth.chamfer(-len / 2 - 0.05, 1.75, -d / 2, len / 2 + 0.05, 1.9, d / 2 + 0.08, 0.03);                // the worktop
    metal.color([160, 164, 168]); metal.box(len * 0.2 - 0.6, 1.9, -0.35, len * 0.2 + 0.6, 1.93, 0.35); metal.color([36, 38, 42]); metal.box(len * 0.2 - 0.5, 1.9, -0.25, len * 0.2 + 0.5, 1.95, 0.25);   // the sink
    metal.color([170, 172, 176]); metal.box(len * 0.2 - 0.04, 1.9, -0.5, len * 0.2 + 0.04, 2.5, -0.44); metal.box(len * 0.2 - 0.04, 2.44, -0.5, len * 0.2 + 0.04, 2.5, -0.1);   // the tap
  } };
}

/** A cast-iron stove: a black body on legs, four burners, a flue going up. */
export function stove(s: FurnitureStyle): FurnitureBuild {
  const w = 1.8, d = 1.4, h = 4.2;
  return { w, d, h, draw(wood, _c, metal) {
    metal.color([40, 40, 44]); for (const sx of [-1, 1]) for (const sz of [-1, 1]) metal.box(sx * (w / 2 - 0.15) - 0.07, 0, sz * (d / 2 - 0.15) - 0.07, sx * (w / 2 - 0.15) + 0.07, 0.3, sz * (d / 2 - 0.15) + 0.07);
    metal.color([30, 30, 34]); metal.chamfer(-w / 2, 0.3, -d / 2, w / 2, 1.8, d / 2, 0.05);
    metal.color([20, 20, 22]); metal.box(-w / 2 + 0.2, 0.5, d / 2, w / 2 - 0.2, 1.4, d / 2 + 0.05);                                      // the oven door
    metal.color([150, 152, 156]); metal.box(-w / 2 + 0.3, 1.3, d / 2 + 0.05, w / 2 - 0.3, 1.36, d / 2 + 0.12);
    metal.color([16, 16, 18]); for (const sx of [-1, 1]) for (const sz of [-1, 1]) metal.box(sx * 0.4 - 0.25, 1.8, sz * 0.32 - 0.25, sx * 0.4 + 0.25, 1.86, sz * 0.32 + 0.25);   // burners
    metal.color([36, 36, 40]); metal.box(-0.2, 1.8, -d / 2 + 0.15, 0.2, h, -d / 2 + 0.55);                                               // the flue
    void s; void wood;
  } };
}

/** A bedside table: a small cabinet with a drawer and a knob. */
export function nightstand(s: FurnitureStyle): FurnitureBuild {
  const w = 1.1, d = 1.0, h = 1.35;
  return { w, d, h, draw(wood, _c, metal) {
    wood.color(s.wood); wood.chamfer(-w / 2, h - 0.12, -d / 2, w / 2, h, d / 2, 0.04); wood.box(-w / 2 + 0.05, 0.3, -d / 2 + 0.05, w / 2 - 0.05, h - 0.12, d / 2 - 0.05);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) wood.frustum(sx * (w / 2 - 0.1), sz * (d / 2 - 0.1), 0, 0.3, 0.08, 0.13);
    wood.color(mul(s.wood, 1.1)); wood.box(-w / 2 + 0.1, 0.55, d / 2 - 0.06, w / 2 - 0.1, 1.0, d / 2); metal.color(BLACK); metal.box(-0.07, 0.72, d / 2, 0.07, 0.86, d / 2 + 0.1);
  } };
}

/** A lidded chest with iron straps. */
export function chest(s: FurnitureStyle): FurnitureBuild {
  const w = 2.2, d = 1.2, h = 1.2;
  return { w, d, h, draw(wood, _c, metal) {
    wood.color(s.dark); wood.box(-w / 2, 0, -d / 2, w / 2, 0.8, d / 2); wood.chamfer(-w / 2, 0.8, -d / 2, w / 2, h, d / 2, 0.14);
    metal.color([50, 50, 54]); for (const sx of [-1, 1]) metal.box(sx * 0.6 - 0.08, 0, d / 2, sx * 0.6 + 0.08, h - 0.02, d / 2 + 0.04); metal.box(-0.1, 0.65, d / 2, 0.1, 0.95, d / 2 + 0.07);
  } };
}

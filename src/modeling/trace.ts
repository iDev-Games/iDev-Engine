/**
 * IMAGE TO MODEL, the classical way: no neural network, so no invented hidden sides, but a clean, readable starting point an assistant can keep editing.
 *
 * `traceTube` takes two silhouettes of one elongated object seen from the front and from the side (an arm, a leg, a bottle, a tower: anything long and roughly one piece along one
 * axis), slices it along its length, and builds a smooth LOFT: at every slice the front view gives the width and where the centre is, the side view the depth, and the cross
 * section is an oval between them. Where the front silhouette splits into separate pieces below some height (the fingers of a hand, the legs of a stool) every piece becomes its own
 * thin tube (when the pieces touch in the silhouette the body just continues as a smooth mitten, and the file says to add the fingers with `limb`). `code` is a TypeScript builder in the style of `lowpolyMarksman.ts` (a table of numbers per slice, named parts, the colour sampled from the picture) that an assistant
 * then edits, checking each change with `inspect --parts` and `--ref`.
 *
 * Pure code (arrays in, a string out): runs in Node and in the browser. The command is `node tools/idev.mjs trace --ref sheet.png ...` (docs/AI_GUIDE.md "Image to model").
 * @experimental
 */
export interface Mask { w: number; h: number; data: Uint8Array }

/** Foreground = colour far from the background (the median of the four corners); thin lines (dashed guides, outlines of text) are removed by an opening of `open` pixels. */
export function maskFromRGBA(rgba: ArrayLike<number>, w: number, h: number, o: { threshold?: number; open?: number } = {}): Mask {
  const thr = o.threshold ?? 48, open = o.open ?? 2;
  const px = (x: number, y: number) => [rgba[(y * w + x) * 4], rgba[(y * w + x) * 4 + 1], rgba[(y * w + x) * 4 + 2]];
  const corners = [px(1, 1), px(w - 2, 1), px(1, h - 2), px(w - 2, h - 2)];
  const med = [0, 1, 2].map((c) => corners.map((p) => p[c]).sort((a, b) => a - b)[1]);
  let m: Uint8Array = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const d = Math.hypot(rgba[i * 4] - med[0], rgba[i * 4 + 1] - med[1], rgba[i * 4 + 2] - med[2]);
    m[i] = d > thr && rgba[i * 4 + 3] > 128 ? 1 : 0;
  }
  const shift = (src: Uint8Array, dx: number, dy: number, op: 'and' | 'or') => {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const sx = x + dx, sy = y + dy, v = sx >= 0 && sy >= 0 && sx < w && sy < h ? src[sy * w + sx] : 0;
      out[y * w + x] = op === 'and' ? src[y * w + x] & v : src[y * w + x] | v;
    }
    return out;
  };
  const morph = (src: Uint8Array, op: 'and' | 'or') => { let a = src; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) a = shift(a, dx, dy, op); return a; };
  for (let i = 0; i < open; i++) m = morph(m, 'and');
  for (let i = 0; i < open; i++) m = morph(m, 'or');
  return { w, h, data: m };
}

/**
 * Pixels of `mask` that are SKIN-coloured (within `tol` of `skin`, 0xRRGGBB): the dark outlines a drawing puts between fingers, folds and limbs drop out, so pieces that touch in the
 * silhouette fall apart. `rgba` is the picture the mask was cut from (same size). Pixels next to a removed one are removed too when `grow` is 1 (a wider gap).
 */
export function skinMask(mask: Mask, rgba: ArrayLike<number>, skin: number, tol = 70, grow = 1): Mask {
  const sr = (skin >> 16) & 255, sg = (skin >> 8) & 255, sb = skin & 255, w = mask.w, h = mask.h, out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (mask.data[i] && Math.hypot(rgba[i * 4] - sr, rgba[i * 4 + 1] - sg, rgba[i * 4 + 2] - sb) < tol) out[i] = 1;
  if (grow > 0) {
    const g = new Uint8Array(out);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (out[y * w + x] && (!out[y * w + x - 1] || !out[y * w + x + 1] || !out[(y - 1) * w + x] || !out[(y + 1) * w + x])) g[y * w + x] = 0;
    return { w, h, data: g };
  }
  return { w, h, data: out };
}

/** Connected pieces of a mask, biggest first: `{ x0, y0, x1, y1, area, mask }` (the mask is cropped to the piece). */
export function components(mask: Mask, minArea = 200): { x0: number; y0: number; x1: number; y1: number; area: number; mask: Mask }[] {
  const { w, h, data } = mask, label = new Int32Array(w * h).fill(-1), out: { x0: number; y0: number; x1: number; y1: number; area: number; px: number[] }[] = [];
  for (let s = 0; s < w * h; s++) {
    if (!data[s] || label[s] >= 0) continue;
    const id = out.length, stack = [s], px: number[] = [];
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    label[s] = id;
    while (stack.length) {
      const i = stack.pop()!, x = i % w, y = (i / w) | 0;
      px.push(i); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (data[j] && label[j] < 0) { label[j] = id; stack.push(j); }
      }
    }
    out.push({ x0, y0, x1, y1, area: px.length, px });
  }
  return out.filter((c) => c.area >= minArea).sort((a, b) => b.area - a.area).map((c) => {
    const cw = c.x1 - c.x0 + 1, ch = c.y1 - c.y0 + 1, d = new Uint8Array(cw * ch);
    for (const i of c.px) d[((i / w | 0) - c.y0) * cw + (i % w - c.x0)] = 1;
    return { x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, area: c.area, mask: { w: cw, h: ch, data: d } };
  });
}

/** The runs of foreground in one row: `[start, end]` (inclusive), left to right. */
export function rowRuns(mask: Mask, y: number): [number, number][] {
  const runs: [number, number][] = [];
  let s = -1;
  for (let x = 0; x <= mask.w; x++) {
    const on = x < mask.w && mask.data[y * mask.w + x] === 1;
    if (on && s < 0) s = x;
    if (!on && s >= 0) { runs.push([s, x - 1]); s = -1; }
  }
  return runs;
}

/**
 * The three outlines `silhouetteSolid` (modeling/sdf.ts) needs, read off a reference sheet: rows `top`..`bottom` (pixels) map to heights `yTop`..`yBottom` (cells, linearly), every `step` rows.
 * In the FRONT mask the run through `frontCenter` (a column) gives the half-width; in the SIDE mask the widest run gives the front and back (z = (zeroColumn - column) * scale when the
 * object faces LEFT in the side view, `sideFacesLeft` default true, or the mirror when it faces right). Pass masks of a single figure (or the whole sheet: only runs that touch the
 * given columns count). Returns curves in cells, sorted by height. Hair, clothes or ears in the picture are in the outline: take them off the numbers afterwards.
 */
export function silhouetteCurves(front: Mask, side: Mask, o: { top: number; bottom: number; yTop: number; yBottom: number; frontCenter: number; sideZero: number; sideFacesLeft?: boolean; step?: number; sideRange?: [number, number] }): { halfWidth: [number, number][]; front: [number, number][]; back: [number, number][] } {
  const scale = (o.yTop - o.yBottom) / (o.bottom - o.top), step = o.step ?? 2, left = o.sideFacesLeft ?? true;
  const hw: [number, number][] = [], fr: [number, number][] = [], bk: [number, number][] = [];
  for (let py = o.top; py <= o.bottom; py += step) {
    const y = o.yTop - (py - o.top) * scale;
    const fRun = rowRuns(front, py).find(([a, b]) => a <= o.frontCenter && b >= o.frontCenter);
    if (fRun) hw.push([y, ((fRun[1] - fRun[0] + 1) / 2) * scale]);
    const runs = rowRuns(side, py).filter(([a, b]) => !o.sideRange || (b >= o.sideRange[0] && a <= o.sideRange[1]));
    if (runs.length) {
      const r = runs.reduce((m, q) => (q[1] - q[0] > m[1] - m[0] ? q : m));
      const zf = left ? (o.sideZero - r[0]) * scale : (r[1] - o.sideZero) * scale, zb = left ? (o.sideZero - r[1]) * scale : (r[0] - o.sideZero) * scale;
      fr.push([y, zf]); bk.push([y, zb]);
    }
  }
  const asc = (c: [number, number][]) => c.sort((p, q) => p[0] - q[0]);
  return { halfWidth: asc(hw), front: asc(fr), back: asc(bk) };
}

export interface TraceOptions {
  /** Name of the model and of the file it is written to (`lowPolyTracedDefender` etc.). */
  name?: string;
  /** Length of the long axis in cells (1 cell = 0.5 m). */
  height: number;
  /** Points per cross-section ring (default 10: a rounded low-poly tube). */
  n?: number;
  /** In the side view the object's front is on the image's right (default true) or its left. */
  sideFrontRight?: boolean;
  /** Joints along the length: `{ name, from, to }` as fractions of the length (0 top .. 1 bottom); each becomes its own loft on a joint of that name (a chain: each joint's parent is the one before). */
  bones?: { name: string; from: number; to: number }[];
  /** Material kind prefix of the part names (`skin` -> `skin.arm`). */
  kind?: string;
  /** `'x'`: the object is long along the picture's HORIZONTAL axis (a car): `traceTube` hands over to `traceHull` (the first mask is then the TOP view, the second the SIDE view). Default `'y'` (long vertically). */
  axis?: 'x' | 'y';
  /** Corner exponent of the rounded-box cross-sections of `traceHull` (2 oval, 4 soft box (default), 8 nearly square). */
  p?: number;
  /** How many separate pieces to look for when the end of the object splits (fingers: 5). */
  fingers?: number;
  /** How close to the skin colour a pixel must be to count as skin when separating touching pieces (default 70). */
  skinTolerance?: number;
  /** Sections per body: about this many (default 44). */
  sections?: number;
  /** Colour override 0xRRGGBB (default: the average colour of the front view). */
  color?: number;
  /** Colour source for the average: RGBA pixels of the front crop (optional). */
  frontRGBA?: { data: ArrayLike<number>; w: number; h: number };
}

export interface TraceResult {
  code: string;
  /** What was found, for the report: sizes, the split height, the number of finger pieces. */
  report: { height: number; width: number; depth: number; sections: number; splitAt: number | null; pieces: number; color: number; debug?: { comps?: number[][]; skinRuns?: number[][] } };
  /** The sections as numbers (cells): [t 0..1 from the top, xMin, xMax, zMin, zMax]. */
  rows: [number, number, number, number, number][];
}

const hex = (c: number) => '0x' + c.toString(16).padStart(6, '0');
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export function traceTube(front: Mask, side: Mask, o: TraceOptions): TraceResult {
  if (o.axis === 'x') return traceHull(front, side, o);
  const name = o.name ?? 'lowPolyTraced', kind = o.kind ?? 'skin', n = o.n ?? 10, want = o.sections ?? 44;
  const bounds = (m: Mask) => { let y0 = m.h, y1 = -1, x0 = m.w, x1 = -1; for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (m.data[y * m.w + x]) { if (y < y0) y0 = y; if (y > y1) y1 = y; if (x < x0) x0 = x; if (x > x1) x1 = x; } return { x0, y0, x1, y1 }; };
  const bf = bounds(front), bs = bounds(side);
  const Hf = bf.y1 - bf.y0 + 1, Hs = bs.y1 - bs.y0 + 1, kf = o.height / Hf, ks = o.height / Hs;
  // where does the front silhouette split into separate pieces at its far end? (fingers, legs of a stool). Look UP from the bottom: the first row with a single run is the palm,
  // the row below it starts the pieces. (Looking down from the top is fooled by notches such as the one under a shoulder.)
  let splitRow = -1;
  const runsAt = (y: number) => rowRuns(front, y).filter((r) => r[1] - r[0] >= 2).length;
  let multi = 0;
  for (let y = bf.y1; y > bf.y0 + Hf * 0.3; y--) {
    const rc = runsAt(y);
    if (rc >= 2) multi++;
    else if (rc === 1 && multi >= 6) { splitRow = y + 1; break; }
    else if (rc === 1 && multi < 6) multi = 0;
  }
  // the pieces below the split: connected components of the front silhouette from the split down, each a thin tube
  const sideRow = (fy: number) => bs.y0 + Math.min(Hs - 1, Math.max(0, Math.round((fy - bf.y0) / Math.max(1, Hf - 1) * (Hs - 1))));
  const ext = (m: Mask, y: number, main: boolean): [number, number] | null => {
    const runs = rowRuns(m, y);
    if (!runs.length) return null;
    if (main) { const big = runs.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a)); return [big[0], big[1] + 1]; }
    return [runs[0][0], runs[runs.length - 1][1] + 1];
  };
  const pieces: { rows: [number, number, number][]; area: number }[] = [];
  const dbg: { comps?: number[][]; skinRuns?: number[][] } = {};
  let lastDepth = 0.2;
  if (splitRow >= 0) {
    const silhouetteSub: Mask = { w: front.w, h: front.h - splitRow, data: front.data.slice(splitRow * front.w) };
    // one attempt at finding the pieces: (silhouette) or (skin-coloured pixels at a tolerance); returns the pieces and where they start
    const attempt = (tol: number | null, skin: number): { pieces: typeof pieces; start: number } => {
      let sub = silhouetteSub, start = splitRow, grow = 0;
      if (tol !== null && o.frontRGBA) {
        const sk = skinMask(front, o.frontRGBA.data, skin, tol, 1), runsOf = (y: number) => rowRuns(sk, y).filter((q) => q[1] - q[0] >= 1).length;
        let fingerRow = -1, streak = 0;
        for (let y = bf.y1; y > splitRow - 12; y--) { if (runsOf(y) >= 3) streak++; else { if (streak >= 6) { fingerRow = y + 1; break; } streak = 0; } }
        if (fingerRow < 0 && streak >= 6) fingerRow = splitRow - 11;
        if (fingerRow < 0) return { pieces: [], start: splitRow };
        start = fingerRow; grow = 1; sub = { w: front.w, h: front.h - fingerRow, data: sk.data.slice(fingerRow * front.w) };
      }
      const cs = components(sub, 30), out: typeof pieces = [];
      const palm = tol === null ? (cs.length ? cs[0] : null) : null;       // without the skin mask the biggest piece is the palm: it is already in the body rows
      for (const c of cs) {
        if (c === palm) continue;
        const rr: [number, number, number][] = [];
        const cstep = Math.max(1, Math.round((c.y1 - c.y0 + 1) / 8));
        for (let y = c.y0; y <= c.y1; y += cstep) {
          const runs = rowRuns(c.mask, y - c.y0);
          if (!runs.length) continue;
          const seg = runs.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
          rr.push([start + y, c.x0 + seg[0] - grow, c.x0 + seg[1] + 1 + grow]);
        }
        if (rr.length >= 2 && c.y1 - c.y0 > 10) out.push({ rows: rr, area: c.area });
      }
      return { pieces: out, start };
    };
    let best = attempt(null, 0), bestTol: number | null = null;
    if (o.frontRGBA) {
      // the pieces that touch in the silhouette (fingers) are separated by the dark outlines a drawing puts between them: keep only skin-coloured pixels. How close to the skin colour
      // is the right tolerance depends on the drawing, so try several and keep the count nearest to `fingers` (default 5)
      let r = 0, g = 0, bl = 0, c = 0;
      for (let y = bf.y0 + Math.floor(Hf * 0.25); y < splitRow - 4; y += 3) for (let x = 0; x < front.w; x += 2) if (front.data[y * front.w + x]) { const i = (y * o.frontRGBA.w + x) * 4; r += o.frontRGBA.data[i]; g += o.frontRGBA.data[i + 1]; bl += o.frontRGBA.data[i + 2]; c++; }
      if (c) {
        const skin = (Math.round(r / c) << 16) | (Math.round(g / c) << 8) | Math.round(bl / c), target = o.fingers ?? 5;
        const tols = o.skinTolerance ? [o.skinTolerance] : [75, 70, 65, 60, 55, 50, 46, 42, 38];
        let bestErr = best.pieces.length ? Math.abs(best.pieces.length - target) + 1.5 : 99;
        for (const t of tols) {
          const a = attempt(t, skin);
          if (!a.pieces.length) continue;
          const err = Math.abs(a.pieces.length - target) + (a.pieces.length < target ? 0.25 : 0);       // too many is better than too few (fragments can be merged by hand)
          if (err < bestErr) { best = a; bestTol = t; bestErr = err; }
          if (a.pieces.length === target) break;
        }
      }
    }
    for (const pc of best.pieces) pieces.push(pc);
    if (pieces.length) splitRow = best.start;
    dbg.comps = [[bestTol ?? -1, pieces.length]];
    // depth of the pieces: a fraction of the side view's depth at the split
    const sRow = ext(side, sideRow(splitRow), false);
    if (sRow) lastDepth = (sRow[1] - sRow[0]) * ks * 0.5;
  }
  // no separate pieces found (the fingers touch in the silhouette): the body goes all the way to the end as a smooth mitten and the code says so
  const mitten = splitRow >= 0 && pieces.length === 0;
  const bodyEnd = splitRow >= 0 && !mitten ? splitRow : bf.y1;
  // body rows: top to the split (or the bottom)
  const step = Math.max(1, Math.round((bodyEnd - bf.y0 + 1) / want));
  const rows: [number, number, number, number, number][] = [];
  let refX = 0, refZ = 0, have = false;
  const zOf = (sx: number) => (o.sideFrontRight === false ? -(sx) : sx);
  for (let y = bf.y0; y <= bodyEnd; y += step) {
    const f = ext(front, y, false), s = ext(side, sideRow(y), false);
    if (!f || !s) continue;
    if (!have) { refX = (f[0] + f[1]) / 2; refZ = zOf((s[0] + s[1]) / 2); have = true; }
    const zc = zOf((s[0] + s[1]) / 2), half = ((s[1] - s[0]) / 2) * ks;
    rows.push([(y - bf.y0) / (Hf - 1), r3((f[0] - refX) * kf), r3((f[1] - refX) * kf), r3((zc - refZ) * ks - half), r3((zc - refZ) * ks + half)]);
  }
  // a mitten is not allowed to spread wider than the palm: past the split its width and depth taper from the palm's down to about 45% at the tip
  if (mitten && rows.length > 3) {
    const splitT = (splitRow - bf.y0) / (Hf - 1), palm = [...rows].reverse().find((r) => r[0] < splitT) ?? rows[rows.length - 1];
    const pw = palm[2] - palm[1], pd = palm[4] - palm[3];
    for (const r of rows) {
      if (r[0] < splitT) continue;
      const u = Math.min(1, (r[0] - splitT) / Math.max(1e-6, 1 - splitT)), f = 1 - 0.55 * u, cx = (palm[1] + palm[2]) / 2, cz = (palm[3] + palm[4]) / 2;
      const w = pw * f, d = pd * f;                                  // a mitten tapers smoothly from the palm: the measured tips (a thin spread of fingers) would give a flat plate
      r[1] = r3(cx - w / 2); r[2] = r3(cx + w / 2); r[3] = r3(cz - d / 2); r[4] = r3(cz + d / 2);
    }
  }
  // ---- the code
  let color = o.color ?? 0xc9a27e;
  if (o.color === undefined && o.frontRGBA) {
    let r = 0, g = 0, b = 0, c = 0;
    const { data, w } = o.frontRGBA;
    for (let y = 0; y < front.h; y += 2) for (let x = 0; x < front.w; x += 2) if (front.data[y * front.w + x]) { const i = (y * w + x) * 4; r += data[i]; g += data[i + 1]; b += data[i + 2]; c++; }
    if (c) color = (Math.round(r / c) << 16) | (Math.round(g / c) << 8) | Math.round(b / c);
  }
  const bones = o.bones?.length ? o.bones : [{ name: 'root', from: 0, to: 1 }];
  const height = o.height;
  const note = mitten ? `
 * NOTE: the silhouette showed no separate pieces below ${(splitRow >= 0 ? (splitRow - bf.y0) / (Hf - 1) : 0).toFixed(2)} (the fingers touch), so that end is a smooth MITTEN: add the fingers with m.limb(...) (tapered tube, rounded tip).` : '';
  const rowsTxt = rows.map((r) => `  [${r[0].toFixed(3)}, ${r[1]}, ${r[2]}, ${r[3]}, ${r[4]}],`).join('\n');
  const pieceTxt = pieces.map((p, i) => {
    const cells = p.rows.map((r) => `[${((r[0] - bf.y0) / (Hf - 1)).toFixed(3)}, ${r3(((r[1] + r[2]) / 2 - refX) * kf)}, ${r3((r[2] - r[1]) / 2 * kf)}]`);
    return `  // piece ${i + 1}\n  [${cells.join(', ')}],`;
  }).join('\n');
  const last = rows[rows.length - 1], pieceZ = last ? r3((last[3] + last[4]) / 2) : 0;
  const jointDefs = bones.map((b, i) => {
    const y = (1 - b.from) * height, py = i ? (1 - bones[i - 1].from) * height : 0;
    return i === 0 ? `  { name: '${b.name}', offset: [0, ${r3(y)}, 0] }` : `  { name: '${b.name}', parent: '${bones[i - 1].name}', offset: [0, ${r3(y - py)}, 0] }`;
  }).join(',\n');
  const partCalls = bones.map((b, i) => `  loft('${kind}.${b.name === 'root' ? 'body' : b.name}', '${b.name}', ${b.from}, ${b.to}, ${i > 0}, ${i < bones.length - 1});`).join('\n');
  const code = `import type { JointDef, ModelDef } from './model';
import { LowPoly, type Section } from './lowpoly';

/**
 * ${name}: TRACED from a reference picture by \`node tools/idev.mjs trace\` (src/modeling/trace.ts): the front view gave the width and the centre of every slice, the side view the depth,
 * and each slice is an oval between them, lofted into one smooth skin. The numbers below are in CELLS (1 cell = 0.5 m); \`t\` is how far down the length a slice is (0 top, 1 bottom).
 * Edit a row to change the shape there; add rows for more detail.${note}
 * Check every change with \`npm run ai -- inspect --unit <id> --parts\` and \`--ref\`.
 */
const HEIGHT = ${r3(height)};
export const ${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_JOINTS: JointDef[] = [
${jointDefs},
];

/** [t, xMin, xMax, zMin, zMax] per slice, from the top: x = across the front view, z = along the side view (front of the object is +z). */
const BODY: [number, number, number, number, number][] = [
${rowsTxt}
];
${pieces.length ? `
/** Pieces that split off below ${(splitRow >= 0 ? (splitRow - bf.y0) / (Hf - 1) : 0).toFixed(3)} (fingers, legs): [t, xCentre, halfWidth] down each; they are round tubes. */
const PIECES: [number, number, number][][] = [
${pieceTxt}
];
const PIECE_DEPTH = ${r3(lastDepth)};
const PIECE_Z = ${pieceZ};
` : ''}
export function ${name}(): ModelDef {
  const m = new LowPoly(${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_JOINTS.map((j) => ({ ...j, offset: [...j.offset] as [number, number, number] })));
  const COLOR = ${hex(color)};
  const yOf = (t: number) => (1 - t) * HEIGHT;
  const section = (r: number[]): Section => ({ y: yOf(r[0]), w: (r[2] - r[1]) / 2, d: (r[4] - r[3]) / 2, x: (r[1] + r[2]) / 2, z: (r[3] + r[4]) / 2 });
  /** The slice at exactly \`t\` (interpolated between the two rows round it), so two bones that meet share the same ring and there is no gap. */
  const rowAt = (t: number): number[] => {
    let j = BODY.findIndex((r) => r[0] > t);
    if (j < 0) j = BODY.length - 1;                                  // past the last row: hold the last slice
    const i = Math.max(0, j - 1);
    const a = BODY[i], b = BODY[Math.min(BODY.length - 1, i + 1)], k = b[0] === a[0] ? 0 : Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
    return a.map((v, j) => (j === 0 ? t : v + (b[j] - v) * k));
  };
  const loft = (part: string, joint: string, from: number, to: number, openStart: boolean, openEnd: boolean) => {
    to = Math.min(to, BODY[BODY.length - 1][0]);                      // the body ends where the pieces (fingers) begin
    const rows = [rowAt(from), ...BODY.filter((r) => r[0] > from + 1e-6 && r[0] < to - 1e-6), rowAt(to)];
    if (rows.length >= 2) m.loft(part, joint, rows.map(section), { color: COLOR, n: ${n}, rough: 0.8, openStart, openEnd });
  };
${partCalls}
${pieces.length ? `  PIECES.forEach((p, i) => {
    const first = p[0];
    // a piece starts a little INSIDE the body (so no flat end shows) and tapers to a rounded tip
    const sections: Section[] = [[first[0] - 0.03, first[1], first[2]], ...p].map((r, k, all) => ({ y: yOf(r[0]), w: r[2] * (k === all.length - 1 ? 0.5 : 1), d: Math.min(r[2], PIECE_DEPTH) * 1.1, x: r[1], z: PIECE_Z }));
    m.loft('${kind}.piece' + (i + 1), '${bones[bones.length - 1].name}', sections, { color: COLOR, n: 8, rough: 0.8 });
  });
` : ''}  return { name: '${name}', joints: m.joints, parts: m.parts };
}
`;
  const widths = rows.map((r) => r[2] - r[1]), depths = rows.map((r) => r[4] - r[3]);
  return { code, rows, report: { height: r3(height), width: r3(Math.max(...widths)), depth: r3(Math.max(...depths)), sections: rows.length, splitAt: splitRow >= 0 ? r3((splitRow - bf.y0) / (Hf - 1)) : null, pieces: pieces.length, color, debug: dbg } };
}

// ================================================================================================================== long along the HORIZONTAL axis (a car, a boat, a gun, a sword lying down)
/** Turn a picture mask so its length runs down the rows: row = distance from the FRONT, column = `across` pixels from the picture's vertical axis (flipped when `flip`). */
function lengthDown(m: Mask, frontAtRight: boolean, flip: boolean): Mask {
  const w = m.h, h = m.w, d = new Uint8Array(w * h);
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (m.data[y * m.w + x]) d[(frontAtRight ? m.w - 1 - x : x) * w + (flip ? m.h - 1 - y : y)] = 1;
  return { w, h, data: d };
}

/**
 * An object that is long along the picture's HORIZONTAL axis, from a TOP view (the width at every station) and a SIDE view (the height at every station): a car, a boat, a gun, a plane.
 * Stations are cut across the length, each a rounded box (`o.p` is the corner exponent: 2 = an oval, 4 = a soft box, 8 = nearly square) between the width and the height measured there;
 * the code is a loft of those rings along z (front +z), ground at y = 0, centred on x = 0.
 */
export function traceHull(top: Mask, side: Mask, o: TraceOptions): TraceResult {
  const name = o.name ?? 'lowPolyTraced', kind = o.kind ?? 'body', n = o.n ?? 16, p = o.p ?? 4, want = o.sections ?? 64, L = o.height;
  const frontRight = o.sideFrontRight !== false;
  const A = lengthDown(top, frontRight, false), B = lengthDown(side, frontRight, true);
  const bounds = (m: Mask) => { let y0 = m.h, y1 = -1, x0 = m.w, x1 = -1; for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (m.data[y * m.w + x]) { if (y < y0) y0 = y; if (y > y1) y1 = y; if (x < x0) x0 = x; if (x > x1) x1 = x; } return { x0, y0, x1, y1 }; };
  const ba = bounds(A), bb = bounds(B), La = ba.y1 - ba.y0 + 1, Lb = bb.y1 - bb.y0 + 1, ka = L / La, kb = L / Lb;
  const cx = (ba.x0 + ba.x1 + 1) / 2;                              // the centre line of the top view
  // the MAIN BODY of each station: the widest unbroken run (a roof rack of thin bars with gaps, a mirror on a stalk, an antenna are attachments: add them as parts)
  const ext = (m: Mask, y: number): [number, number] | null => { const r = rowRuns(m, y); if (!r.length) return null; const big = r.reduce((a, c) => (c[1] - c[0] > a[1] - a[0] ? c : a)); return [big[0], big[1] + 1]; };
  const extAll = (m: Mask, y: number): [number, number] | null => { const r = rowRuns(m, y); return r.length ? [r[0][0], r[r.length - 1][1] + 1] : null; };
  const step = Math.max(1, Math.round(La / want));
  const rows: [number, number, number, number, number][] = [];
  for (let y = ba.y0; y <= ba.y1; y += step) {
    const a = extAll(A, y), by = bb.y0 + Math.round((y - ba.y0) / Math.max(1, La - 1) * (Lb - 1)), b = ext(B, by);
    if (!a || !b) continue;
    rows.push([r3((y - ba.y0) / (La - 1)), r3((a[0] - cx) * ka), r3((a[1] - cx) * ka), r3(b[0] * kb), r3(b[1] * kb)]);
  }
  // a median over 5 stations then a 3-point average of each measurement along the length: a bar of a rack, a mirror or a stray pixel row cannot make a spike
  const med = (v: number[], i: number) => { const w = v.slice(Math.max(0, i - 2), i + 3).sort((x, y) => x - y); return w[w.length >> 1]; };
  for (let c = 1; c <= 4; c++) {
    const raw = rows.map((r) => r[c]), m1 = raw.map((_, i) => med(raw, i));
    rows.forEach((r, i) => { r[c] = r3((m1[Math.max(0, i - 1)] + m1[i] + m1[Math.min(m1.length - 1, i + 1)]) / 3); });
  }
  let color = o.color ?? 0x808060;
  if (o.color === undefined && o.frontRGBA) {
    let r = 0, g = 0, bl = 0, c = 0;
    const { data, w } = o.frontRGBA;
    for (let y = 0; y < side.h; y += 3) for (let x = 0; x < side.w; x += 3) if (side.data[y * side.w + x]) { const i = (y * w + x) * 4; r += data[i]; g += data[i + 1]; bl += data[i + 2]; c++; }
    if (c) color = (Math.round(r / c) << 16) | (Math.round(g / c) << 8) | Math.round(bl / c);
  }
  const ID = name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const rowsTxt = rows.map((r) => `  [${r[0].toFixed(3)}, ${r[1]}, ${r[2]}, ${r[3]}, ${r[4]}],`).join('\n');
  const code = `import type { JointDef, ModelDef, Vec3 } from './model';
import { LowPoly } from './lowpoly';

/**
 * ${name}: TRACED from a reference picture by \`node tools/idev.mjs trace --axis x\` (src/modeling/trace.ts): a TOP view gave the width and a SIDE view the height at every station
 * along the length, and each station is a rounded box (corner exponent P = ${p}: 2 is an oval, 8 nearly square) between them, lofted into one skin. Numbers are in CELLS (1 cell = 0.5 m);
 * \`t\` is how far back from the front a station is (0 front, 1 rear); y = 0 is the ground, x = 0 the centre line, +z is forward.
 * This is the BODY SHELL only: wheels, glass, lamps, the roof rack and the doors are for you to add (the labelled sheet and the silhouette score show what is missing).
 * Edit a row to change the shape there; add rows for more detail. Check every change with \`npm run ai -- inspect --unit <id> --parts\` and \`--ref\`.
 */
const LENGTH = ${r3(L)};
const P = ${p};
export const ${ID}_JOINTS: JointDef[] = [{ name: 'root', offset: [0, 0, 0] }];

/** [t, xMin, xMax, yMin, yMax] per station from the front: x = across (the top view), y = up from the ground (the side view). */
const BODY: [number, number, number, number, number][] = [
${rowsTxt}
];

/** The ring of a station: a rounded box (superellipse of exponent P) with \`n\` points, starting at the top and running towards +x. */
function ring(r: number[], n: number): Vec3[] {
  const z = (0.5 - r[0]) * LENGTH, cx = (r[1] + r[2]) / 2, cy = (r[3] + r[4]) / 2, hx = (r[2] - r[1]) / 2, hy = (r[4] - r[3]) / 2, e = 2 / P;
  return Array.from({ length: n }, (_, i) => {
    const a = ((i + 0.5) / n) * Math.PI * 2, s = Math.sin(a), c = Math.cos(a);
    return [cx + hx * Math.sign(s) * Math.abs(s) ** e, cy + hy * Math.sign(c) * Math.abs(c) ** e, z] as Vec3;
  });
}

export function ${name}(): ModelDef {
  const m = new LowPoly(${ID}_JOINTS.map((j) => ({ ...j, offset: [...j.offset] as [number, number, number] })));
  m.rings('${kind}.hull', 'root', BODY.map((r) => ring(r, ${n})), { color: 0x${color.toString(16).padStart(6, '0')}, rough: 0.7, metal: 0.1, n: ${n} });
  return { name: '${name}', joints: m.joints, parts: m.parts };
}
`;
  const widths = rows.map((r) => r[2] - r[1]), heights = rows.map((r) => r[4]);
  return { code, rows, report: { height: r3(L), width: r3(Math.max(...widths)), depth: r3(Math.max(...heights)), sections: rows.length, splitAt: null, pieces: 0, color } };
}

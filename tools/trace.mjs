/**
 * `node tools/idev.mjs trace --ref sheet.png --height 3.2 --name lowPolyTracedThing [--front 0 --side 1] [--bones "upper:0:0.46,lower:0.46:1"] [--axis x] [--out src/modeling/lowpolyTracedThing.ts]`
 *
 * IMAGE TO MODEL (src/modeling/trace.ts): finds the separate figures on a reference sheet (a figure = a big piece of non-background, thin guide lines are ignored), takes the
 * `--front`-th and `--side`-th from the left (default 0 and 1), and writes a TypeScript builder: smooth lofts from the two silhouettes (see "Image to model" in docs/AI_GUIDE.md).
 *   --height      length of the long axis in cells (1 cell = 0.5 m), vertical in the picture (or horizontal with --axis x). Required.
 *   --axis x      the object is long along the HORIZONTAL axis (a car): --front is then the TOP view and --side the SIDE view; the result is a loft of rounded boxes (the body shell). --p 4 is the
 *                 corner exponent (2 oval, 4 soft box, 8 nearly square). Figures are numbered in reading order: top row left to right, then the bottom row.
 *   --bones       joints along the length, `name:from:to` as fractions (0 top .. 1 bottom), separated by commas: one loft per bone on a chain of joints.
 *   --side-left   the object's front is on the LEFT of the side view (default: right).
 *   --kind skin   material-kind prefix of the part names; --n 10 ring points; --sections 44; --color 0xc9a27e (default: the average colour of the front figure).
 *   --skin-tolerance 70  how close to the skin colour a pixel must be to count as skin when separating touching pieces (fingers); lower separates more.
 *   --threshold 48  how different from the background a pixel must be; --open 2  pixels of thin line to remove.
 * Prints the report and the figures it found; with --out it writes the file (and prints the path).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, extname } from 'node:path';

export function traceScript(opts) {
  if (!opts.ref) throw new Error('--ref sheet.png is required');
  if (!opts.height) throw new Error('--height <cells> is required (the length of the long axis; 1 cell = 0.5 m)');
  const file = resolve(String(opts.ref));
  const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(file).toLowerCase()] || 'image/png';
  const data = 'data:' + mime + ';base64,' + readFileSync(file).toString('base64');
  const bones = opts.bones ? String(opts.bones).split(',').map((s) => { const [name, from, to] = s.split(':'); return { name, from: Number(from), to: Number(to) }; }) : undefined;
  const o = {
    name: opts.name ? String(opts.name) : 'lowPolyTraced', height: Number(opts.height), n: opts.n ? Number(opts.n) : undefined, sections: opts.sections ? Number(opts.sections) : undefined,
    kind: opts.kind ? String(opts.kind) : undefined, sideFrontRight: !opts['side-left'], bones, color: opts.color !== undefined ? Number(opts.color) : undefined,
    axis: opts.axis === 'x' ? 'x' : undefined, p: opts.p ? Number(opts.p) : undefined,
    skinTolerance: opts['skin-tolerance'] ? Number(opts['skin-tolerance']) : undefined, fingers: opts.fingers ? Number(opts.fingers) : undefined,
  };
  return `(async () => {
    const I = await import('/src/tools.ts');
    const bmp = await createImageBitmap(await (await fetch(${JSON.stringify(data)})).blob());
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
    const img = g.getImageData(0, 0, c.width, c.height);
    const mask = I.maskFromRGBA(img.data, c.width, c.height, { threshold: ${Number(opts.threshold || 48)}, open: ${Number(opts.open ?? 2)} });
    const figs = I.components(mask, Math.max(400, c.width * c.height * 0.004)).filter((f) => f.y1 - f.y0 > c.height * 0.25).sort((a, b) => (a.y0 + a.y1 < c.height ? 0 : 1) - (b.y0 + b.y1 < c.height ? 0 : 1) || a.x0 - b.x0);   // reading order: the top row left to right, then the bottom row
    const fi = ${Number(opts.front ?? 0)}, si = ${Number(opts.side ?? 1)};
    if (!figs[fi] || !figs[si]) return { error: 'found ' + figs.length + ' figures, need indices ' + fi + ' and ' + si, figures: figs.map((f) => [f.x0, f.y0, f.x1, f.y1]) };
    const F = figs[fi], S = figs[si];
    const CF = ${opts.axis === 'x' ? 'S' : 'F'};       // the figure the colour is taken from (the side view of a car: the top view shows the roof rack)
    const rgba = { data: new Uint8ClampedArray(CF.mask.w * CF.mask.h * 4), w: CF.mask.w, h: CF.mask.h };
    for (let y = 0; y < CF.mask.h; y++) for (let x = 0; x < CF.mask.w; x++) { const s = ((CF.y0 + y) * c.width + CF.x0 + x) * 4, d = (y * CF.mask.w + x) * 4; for (let k = 0; k < 4; k++) rgba.data[d + k] = img.data[s + k]; }
    const r = I.traceTube(F.mask, S.mask, { ...${JSON.stringify(o)}, frontRGBA: rgba });
    return { code: r.code, report: r.report, figures: figs.map((f) => [f.x0, f.y0, f.x1, f.y1]), front: fi, side: si };
  })()`;
}

export function writeTrace(opts, result) {
  if (!result || result.error || !result.code) return;
  if (opts.out) { const f = resolve(String(opts.out)); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, result.code.replace(/\r?\n/g, '\n')); result.written = f; }
  delete result.code;      // the file is the output; keep the printed JSON short
}

/**
 * `node tools/idev.mjs landmarks --unit person-sculpt --ref tools/fixtures/person-ref.png --rows 109,650 --height 3.75 --side 470,600 --eye 3.484 --chin 3.24 [--align 3.56,3.64] [--skip eye,hair] [--faces-right]`
 *
 * LANDMARKS (src/modeling/landmarks.ts): the model's centre-line side profile (x = 0, rest pose, parts named in --skip left out) against the side view on a reference sheet, feature by
 * feature: brow, root of the nose, nose tip, under the nose, upper lip, lower lip, the groove above the chin, chin. Prints per landmark the model's and the reference's height and depth
 * and the difference (model minus reference, in cells and millimetres; +dz = the model sticks out more, +dy = it sits higher).
 *   --rows top,bottom   pixel rows of the sheet that are the heights --height and 0 (the crown and the soles)
 *   --side x0,x1        the columns of the side figure; --faces-right when the face looks right in it (default: left)
 *   --eye, --chin       heights (cells) of the eyes and of the bottom of the chin: they set the search windows (faceLandmarks)
 *   --align y0,y1       the band where the two profiles are lined up in depth (default: the brow and lower forehead, eye + 0.02 .. eye + 0.1: keep hair out of it)
 *   --threshold 40      how different from the background a pixel must be in the reference
 */
import { readFileSync } from 'node:fs';
import { resolve, extname } from 'node:path';

export function landmarksScript(opts) {
  if (!opts.unit || !opts.ref) throw new Error('--unit <id> and --ref sheet.png are required');
  const file = resolve(String(opts.ref));
  const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(file).toLowerCase()] || 'image/png';
  const data = 'data:' + mime + ';base64,' + readFileSync(file).toString('base64');
  const [top, bottom] = String(opts.rows || '').split(',').map(Number), [s0, s1] = String(opts.side || '').split(',').map(Number);
  if (!(bottom > top) || !(s1 > s0)) throw new Error('--rows top,bottom and --side x0,x1 are required');
  const height = Number(opts.height || 3.75), eye = Number(opts.eye), chin = Number(opts.chin);
  if (!(eye > chin)) throw new Error('--eye and --chin (heights in cells) are required');
  const align = opts.align ? String(opts.align).split(',').map(Number) : [eye + 0.02, eye + 0.1];
  const skip = String(opts.skip ?? 'eye,hair').split(',').filter(Boolean);
  return `(async () => {
    const I = await import('/src/tools.ts'), R = await import('/src/index.ts'), A = await import('/src/advanced.ts');
    const unit = [...R.UNITS, ...A.EXTRA_MODELS].find((u) => u.id === ${JSON.stringify(String(opts.unit))});
    if (!unit) return { error: 'no unit ' + ${JSON.stringify(String(opts.unit))} };
    const def = unit.model;
    const bmp = await createImageBitmap(await (await fetch(${JSON.stringify(data)})).blob());
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
    const mask = I.maskFromRGBA(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { threshold: ${Number(opts.threshold || 40)}, open: 2 });
    const sc = I.silhouetteCurves(mask, mask, { top: ${top}, bottom: ${bottom}, yTop: ${height}, yBottom: 0, frontCenter: ${Math.round((s0 + s1) / 2)}, sideZero: ${s0}, sideRange: [${s0}, ${s1}], sideFacesLeft: ${!opts['faces-right']}, step: 1 });
    const y0 = ${chin - 0.08}, y1 = ${eye + 0.2};
    const ref = sc.front.filter((p) => p[0] >= y0 && p[0] <= y1);
    const skip = ${JSON.stringify(skip)};
    const model = I.modelProfile(def, { y0, y1, step: 0.002, skip: (n) => skip.some((s) => n.startsWith(s)) });
    const spec = I.faceLandmarks(${eye}, ${chin});
    const r = I.compareLandmarks(model, ref, spec, { align: ${JSON.stringify(align)} });
    const mm = (v) => Math.round(v * 500);
    return { unit: unit.id, scale: (${height} / (${bottom} - ${top})).toFixed(4) + ' cells per pixel', zShift: +r.zShift.toFixed(4),
      landmarks: r.diffs.map((d) => d.name.padEnd(12) + ' model y ' + d.model.y.toFixed(3) + ' z ' + d.model.z.toFixed(3) + ' | ref y ' + d.ref.y.toFixed(3) + ' z ' + d.ref.z.toFixed(3) + ' | dy ' + (d.dy >= 0 ? '+' : '') + mm(d.dy) + ' mm, dz ' + (d.dz >= 0 ? '+' : '') + mm(d.dz) + ' mm'),
      profile: (() => { const at = (p, y) => { let b = null; for (const q of p) if (!b || Math.abs(q[0] - y) < Math.abs(b[0] - y)) b = q; return b ? b[1] : NaN; }; const out = []; for (let y = y1 - 0.01; y > y0; y -= 0.01) out.push(y.toFixed(2) + ' model ' + at(model, y).toFixed(3) + ' ref ' + (at(ref, y) + r.zShift).toFixed(3)); return out; })(),
      note: 'model minus reference after lining up the depth over ' + ${JSON.stringify(align.join('..'))} + ': +dz = the model sticks out more, +dy = it sits higher; mm at 1 cell = 0.5 m' };
  })()`;
}

/**
 * Edge comparison for `inspect --ref` (see tools/refcompare.mjs): the silhouette IoU only sees the outline, but a car is judged by its INTERIOR lines
 * (window shapes, lamp shapes, shut lines, the shoulder crease). This compares edge maps of the photo and the model render, both cut to the figure's
 * box and stretched to the same size (the same alignment as the 50% blend picture), and says WHERE they disagree.
 *
 *   edge = a pixel whose luminance gradient (Sobel) is strong: the photo's top 9% of gradients (and at least 14), the model's above 10 (flat shading
 *          has few edges). Matching tolerance: 1% of the picture width.
 *   recall    = share of the photo's edges that have a model edge nearby     (low: lines the model lacks: a missing window, lamp, crease)
 *   precision = share of the model's edges that have a photo edge nearby     (low: lines the photo does not have: a wrong shape, a stray panel)
 *   worst     = the picture cut into 6 x 4 cells (columns left to right, rows top to bottom), worst first, with `missing` (photo lines the model lacks)
 *               and `extra` (model lines the photo lacks) as fractions of that cell's edges.
 *
 * `edgeCompare` runs INSIDE the page (it is sent as source), on the canvas refcompare drew: photo at (0, 30), model at (bw + 10, 30), each bw x bh.
 */
export function edgeCompare(p, bw, bh) {
  const g = p.getContext('2d', { willReadFrequently: true });
  const photo = g.getImageData(0, 30, bw, bh), model = g.getImageData(bw + 10, 30, bw, bh);
  const lum = (im) => { const L = new Float32Array(bw * bh); for (let i = 0; i < L.length; i++) L[i] = 0.299 * im.data[i * 4] + 0.587 * im.data[i * 4 + 1] + 0.114 * im.data[i * 4 + 2]; return L; };
  const grad = (L) => {
    const G = new Float32Array(bw * bh);
    for (let y = 1; y < bh - 1; y++) for (let x = 1; x < bw - 1; x++) {
      const i = y * bw + x;
      const gx = -L[i - bw - 1] - 2 * L[i - 1] - L[i + bw - 1] + L[i - bw + 1] + 2 * L[i + 1] + L[i + bw + 1];
      const gy = -L[i - bw - 1] - 2 * L[i - bw] - L[i - bw + 1] + L[i + bw - 1] + 2 * L[i + bw] + L[i + bw + 1];
      G[i] = Math.hypot(gx, gy) / 4;
    }
    return G;
  };
  const Ga = grad(lum(photo)), Gb = grad(lum(model));
  const sorted = Float32Array.from(Ga).sort(), ta = Math.max(14, sorted[Math.floor(sorted.length * 0.91)]), tb = 10;
  const Ea = new Uint8Array(bw * bh), Eb = new Uint8Array(bw * bh);
  let na = 0, nb = 0;
  for (let i = 0; i < Ea.length; i++) { if (Ga[i] > ta) { Ea[i] = 1; na++; } if (Gb[i] > tb) { Eb[i] = 1; nb++; } }
  const tol = Math.max(2, Math.round(bw * 0.01));
  const dilate = (E) => {
    const T = new Uint8Array(E.length), O = new Uint8Array(E.length);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { let v = 0; for (let d = -tol; d <= tol && !v; d++) { const xx = x + d; if (xx >= 0 && xx < bw && E[y * bw + xx]) v = 1; } T[y * bw + x] = v; }
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { let v = 0; for (let d = -tol; d <= tol && !v; d++) { const yy = y + d; if (yy >= 0 && yy < bh && T[yy * bw + x]) v = 1; } O[y * bw + x] = v; }
    return O;
  };
  const Da = dilate(Ea), Db = dilate(Eb);
  let ma = 0, mb = 0;
  for (let i = 0; i < Ea.length; i++) { if (Ea[i] && Db[i]) ma++; if (Eb[i] && Da[i]) mb++; }
  const recall = na ? ma / na : 0, precision = nb ? mb / nb : 0, f1 = recall + precision ? (2 * recall * precision) / (recall + precision) : 0;
  const COLS = 6, ROWS = 4, cells = [];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    let a = 0, b = 0, miss = 0, extra = 0;
    for (let y = Math.floor((r * bh) / ROWS); y < Math.floor(((r + 1) * bh) / ROWS); y++) for (let x = Math.floor((c * bw) / COLS); x < Math.floor(((c + 1) * bw) / COLS); x++) {
      const i = y * bw + x;
      if (Ea[i]) { a++; if (!Db[i]) miss++; }
      if (Eb[i]) { b++; if (!Da[i]) extra++; }
    }
    cells.push({ col: c, row: r, photoEdges: a, modelEdges: b, missing: a ? +(miss / a).toFixed(2) : 0, extra: b ? +(extra / b).toFixed(2) : 0, badPixels: miss + extra });
  }
  cells.sort((x, y) => y.badPixels - x.badPixels);
  const where = (c) => ['left', 'left-centre', 'centre-left', 'centre-right', 'right-centre', 'right'][c.col] + ' / ' + ['top', 'upper', 'lower', 'bottom'][c.row];
  const worst = cells.slice(0, 5).map((c) => ({ where: where(c), col: c.col, row: c.row, missing: c.missing, extra: c.extra, photoEdges: c.photoEdges, modelEdges: c.modelEdges }));
  // picture: white = both agree, cyan = a photo line the model lacks, red = a model line the photo lacks, over a dim copy of the photo
  const out = document.createElement('canvas'); out.width = bw; out.height = bh;
  const og = out.getContext('2d'); og.fillStyle = '#101216'; og.fillRect(0, 0, bw, bh);
  og.globalAlpha = 0.25; og.drawImage(p, 0, 30, bw, bh, 0, 0, bw, bh); og.globalAlpha = 1;
  const im = og.getImageData(0, 0, bw, bh);
  for (let i = 0; i < Ea.length; i++) {
    const A = Ea[i], B = Eb[i];
    if (!A && !B) continue;
    let col;
    if (A && B) col = [255, 255, 255]; else if (A) col = Db[i] ? [190, 190, 190] : [40, 220, 240]; else col = Da[i] ? [190, 190, 190] : [240, 70, 70];
    im.data[i * 4] = col[0]; im.data[i * 4 + 1] = col[1]; im.data[i * 4 + 2] = col[2]; im.data[i * 4 + 3] = 255;
  }
  og.putImageData(im, 0, 0);
  // grid lines + numbers on the three worst cells
  og.strokeStyle = 'rgba(255,214,107,0.35)'; og.lineWidth = 1;
  for (let c = 1; c < COLS; c++) { og.beginPath(); og.moveTo((c * bw) / COLS, 0); og.lineTo((c * bw) / COLS, bh); og.stroke(); }
  for (let r = 1; r < ROWS; r++) { og.beginPath(); og.moveTo(0, (r * bh) / ROWS); og.lineTo(bw, (r * bh) / ROWS); og.stroke(); }
  og.font = 'bold 14px system-ui'; og.fillStyle = '#ffd66b';
  worst.slice(0, 3).forEach((w, k) => og.fillText(String(k + 1), (w.col * bw) / COLS + 5, (w.row * bh) / ROWS + 16));
  return { recall: +recall.toFixed(3), precision: +precision.toFixed(3), f1: +f1.toFixed(3), worst, picture: out.toDataURL('image/png').split(',')[1] };
}

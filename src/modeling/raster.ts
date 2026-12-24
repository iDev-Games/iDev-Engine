import { buildRestModel, type ModelDef } from './model';

/**
 * A tiny CPU renderer for models: orthographic, z-buffered, flat-lit, in the model's own vertex colours. It exists so that a model can be
 * measured against a reference image EXACTLY (the silhouette is the projected triangles, not a screenshot with a backdrop), and so that this can
 * run without a GPU or a browser (Node, a fitting script). `yaw` / `pitch` are the inspector's camera angles: yaw 0 looks at the front (+Z side),
 * PI / 2 is the model's left, -PI / 2 its right, PI the back; pitch > 0 looks down. `fov` (radians, vertical) > 0 gives a perspective camera that
 * just contains the model (photographs of products are 10 to 25 degrees); 0 or absent is orthographic.
 */
export interface RasterResult {
  width: number;
  height: number;
  /** RGBA, transparent where nothing was drawn. */
  rgba: Uint8ClampedArray<ArrayBuffer>;
  /** 1 where the model is. */
  mask: Uint8Array;
  /** Pixel bounds of the model: x0, y0, x1, y1 (inclusive). */
  bbox: [number, number, number, number];
}

export function rasterize(def: ModelDef, view: { yaw: number; pitch: number; fov?: number }, size = 512): RasterResult {
  const b = buildRestModel(def);
  const f = new Float32Array(b.vertices), u = new Uint32Array(b.vertices);
  const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
  // camera basis: the eye sits at (sy*cp, sp, cy*cp) looking at the origin; right = f x up, up' = right x f
  const e = [sy * cp, sp, cy * cp], fw = [-e[0], -e[1], -e[2]];
  const rx = [fw[1] * 0 - fw[2] * 1, fw[2] * 0 - fw[0] * 0, fw[0] * 1 - fw[1] * 0], rl = Math.hypot(rx[0], rx[1], rx[2]) || 1;
  const right = [rx[0] / rl, rx[1] / rl, rx[2] / rl];
  const up = [right[1] * fw[2] - right[2] * fw[1], right[2] * fw[0] - right[0] * fw[2], right[0] * fw[1] - right[1] * fw[0]];
  const n = b.vertexCount;
  const sx = new Float32Array(n), sY = new Float32Array(n), sz = new Float32Array(n);
  // with a field of view the camera sits on its axis far enough away that the whole model is in view; the model's centre is the target
  let radius = 0, cxm = 0, cym = 0, czm = 0;
  for (let i = 0; i < n; i++) { cxm += f[i * 8]; cym += f[i * 8 + 1]; czm += f[i * 8 + 2]; }
  cxm /= n || 1; cym /= n || 1; czm /= n || 1;
  for (let i = 0; i < n; i++) radius = Math.max(radius, Math.hypot(f[i * 8] - cxm, f[i * 8 + 1] - cym, f[i * 8 + 2] - czm));
  const fov = view.fov ?? 0, dist = fov > 0 ? radius / Math.sin(fov / 2) : 0;
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (let i = 0; i < n; i++) {
    const p = [f[i * 8] - cxm, f[i * 8 + 1] - cym, f[i * 8 + 2] - czm];
    // the skeleton's joint pivots are folded in by buildRestModel
    const X = p[0] * right[0] + p[1] * right[1] + p[2] * right[2], Y = p[0] * up[0] + p[1] * up[1] + p[2] * up[2], Z = p[0] * e[0] + p[1] * e[1] + p[2] * e[2];   // Z larger = nearer to the camera
    const k = fov > 0 ? dist / Math.max(1e-3, dist - Z) : 1;      // perspective divide
    sx[i] = X * k; sY[i] = Y * k; sz[i] = Z;
    minX = Math.min(minX, sx[i]); maxX = Math.max(maxX, sx[i]); minY = Math.min(minY, sY[i]); maxY = Math.max(maxY, sY[i]);
  }
  const span = Math.max(maxX - minX, maxY - minY) || 1, margin = 4, scale = (size - 2 * margin) / span;
  const W = size, H = size;
  const ox = margin + ((size - 2 * margin) - (maxX - minX) * scale) / 2, oy = margin;   // centred across, resting on the bottom edge
  const px = (i: number) => ox + (sx[i] - minX) * scale, py = (i: number) => H - 1 - (oy + (sY[i] - minY) * scale);
  const depth = new Float32Array(W * H).fill(-1e9), rgba = new Uint8ClampedArray(W * H * 4), mask = new Uint8Array(W * H);
  const light = [-0.4, 0.75, 0.55], ll = Math.hypot(...light);
  let bx0 = W, by0 = H, bx1 = 0, by1 = 0;
  for (let t = 0; t + 2 < n; t += 3) {
    const x0 = px(t), y0 = py(t), x1 = px(t + 1), y1 = py(t + 1), x2 = px(t + 2), y2 = py(t + 2);
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (Math.abs(area) < 1e-9) continue;
    // shade from the vertex normals (camera space: x right, y up, z towards the viewer)
    const col = (i: number) => { const c = u[i * 8 + 6]; return [c & 255, (c >> 8) & 255, (c >> 16) & 255]; };
    const shade = (i: number) => {
      const nx = f[i * 8 + 3], ny = f[i * 8 + 4], nz = f[i * 8 + 5];
      const cx = nx * right[0] + ny * right[1] + nz * right[2], cyv = nx * up[0] + ny * up[1] + nz * up[2], cz = nx * e[0] + ny * e[1] + nz * e[2];
      return 0.35 + 0.65 * Math.max(0, (cx * light[0] + cyv * light[1] + cz * light[2]) / ll);
    };
    const c0 = col(t), c1 = col(t + 1), c2 = col(t + 2), s0 = shade(t), s1 = shade(t + 1), s2 = shade(t + 2);
    const minx = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxx = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
    const miny = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxy = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
    for (let y = miny; y <= maxy; y++) for (let x = minx; x <= maxx; x++) {
      const qx = x + 0.5, qy = y + 0.5;
      const w0 = ((x1 - qx) * (y2 - qy) - (x2 - qx) * (y1 - qy)) / area, w1 = ((x2 - qx) * (y0 - qy) - (x0 - qx) * (y2 - qy)) / area, w2 = 1 - w0 - w1;
      if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
      const z = w0 * sz[t] + w1 * sz[t + 1] + w2 * sz[t + 2];
      const k = y * W + x;
      if (z <= depth[k]) continue;
      depth[k] = z;
      const s = w0 * s0 + w1 * s1 + w2 * s2;
      rgba[k * 4] = (w0 * c0[0] + w1 * c1[0] + w2 * c2[0]) * s; rgba[k * 4 + 1] = (w0 * c0[1] + w1 * c1[1] + w2 * c2[1]) * s; rgba[k * 4 + 2] = (w0 * c0[2] + w1 * c1[2] + w2 * c2[2]) * s; rgba[k * 4 + 3] = 255;
      mask[k] = 1;
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
    }
  }
  return { width: W, height: H, rgba, mask, bbox: [bx0, by0, bx1, by1] };
}

/**
 * Fit any mask to the same frame `rasterize` uses (the larger side fills the frame minus `margin`, centred across, resting on the bottom edge), so a
 * silhouette cut out of a photograph and a rasterised model can be compared pixel for pixel.
 */
export function normalizeMask(mask: Uint8Array, width: number, height: number, size = 256, margin = 4): Uint8Array {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (mask[y * width + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const out = new Uint8Array(size * size);
  if (x1 < x0) return out;
  const w = x1 - x0 + 1, h = y1 - y0 + 1, s = (size - 2 * margin) / Math.max(w, h), ox = margin + ((size - 2 * margin) - w * s) / 2;
  for (let y = 0; y < size; y++) {
    const fromBottom = size - 1 - margin - y;               // 0 is the figure's lowest row
    if (fromBottom < 0) continue;
    const srow = y1 - Math.floor(fromBottom / s);
    if (srow < y0) continue;
    for (let x = 0; x < size; x++) {
      const sx = Math.floor((x - ox) / s) + x0;
      if (sx >= x0 && sx <= x1 && mask[srow * width + sx]) out[y * size + x] = 1;
    }
  }
  return out;
}

/** Intersection over union of two masks of the same size (after fitting both to the larger side, bottom aligned, like `inspect --ref`). */
export function maskIoU(a: Uint8Array, b: Uint8Array): number {
  let inter = 0, uni = 0;
  for (let i = 0; i < a.length; i++) { if (a[i] && b[i]) inter++; if (a[i] || b[i]) uni++; }
  return uni ? inter / uni : 0;
}

/** A greyscale picture (`gray`, width x height) cut to the bounding box of `mask` and placed in the same size x size frame as `normalizeMask` (2 x 2 samples per pixel, so a downscaled photograph does not alias into fake edges). */
export function normalizeGray(gray: Float32Array, mask: Uint8Array, width: number, height: number, size = 256, margin = 4): Float32Array {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (mask[y * width + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const out = new Float32Array(size * size).fill(255);
  if (x1 < x0) return out;
  const w = x1 - x0 + 1, h = y1 - y0 + 1, s = (size - 2 * margin) / Math.max(w, h), ox = margin + ((size - 2 * margin) - w * s) / 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let sum = 0, n = 0;
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
      const fromBottom = size - 1 - margin - (y + (a + 0.5) / 2 - 0.5), sx = Math.floor((x + (b + 0.5) / 2 - 0.5 - ox) / s) + x0, sy = y1 - Math.floor(fromBottom / s);
      if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) { sum += gray[sy * width + sx]; n++; }
    }
    if (n) out[y * size + x] = sum / n;
  }
  return out;
}

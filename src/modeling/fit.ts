import type { ModelDef } from './model';
import { maskIoU, rasterize } from './raster';

/** Sobel gradient magnitude of a greyscale picture (size x size). */
function gradient(L: Float32Array, size: number): Float32Array {
  const G = new Float32Array(size * size);
  for (let y = 1; y < size - 1; y++) for (let x = 1; x < size - 1; x++) {
    const i = y * size + x;
    const gx = -L[i - size - 1] - 2 * L[i - 1] - L[i + size - 1] + L[i - size + 1] + 2 * L[i + 1] + L[i + size + 1];
    const gy = -L[i - size - 1] - 2 * L[i - size] - L[i - size + 1] + L[i + size - 1] + 2 * L[i + size] + L[i + size + 1];
    G[i] = Math.hypot(gx, gy) / 4;
  }
  return G;
}

/** Edges of a PHOTO already in the fit frame: the strongest `keep` fraction of gradients inside the (dilated) silhouette, at least `floor`. */
export function edgeMapFromGray(gray: Float32Array, mask: Uint8Array, size: number, keep = 0.09, floor = 14): Uint8Array {
  const G = gradient(gray, size), near = dilate(mask, size, 3), vals: number[] = [];
  for (let i = 0; i < G.length; i++) if (near[i]) vals.push(G[i]);
  vals.sort((a, b) => a - b);
  const t = Math.max(floor, vals[Math.floor(vals.length * (1 - keep))] ?? floor), out = new Uint8Array(size * size);
  for (let i = 0; i < G.length; i++) if (near[i] && G[i] > t) out[i] = 1;
  return out;
}

/** Edges of a MODEL render (rgba from `rasterize`; transparent = white background): flat shading has few edges, so the threshold is lower. */
export function edgeMapFromRGBA(rgba: Uint8ClampedArray, size: number, threshold = 10): Uint8Array {
  const L = new Float32Array(size * size);
  for (let i = 0; i < L.length; i++) L[i] = rgba[i * 4 + 3] < 40 ? 255 : 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  const G = gradient(L, size), out = new Uint8Array(size * size);
  for (let i = 0; i < G.length; i++) if (G[i] > threshold) out[i] = 1;
  return out;
}

function dilate(E: Uint8Array, size: number, tol: number): Uint8Array {
  const T = new Uint8Array(E.length), O = new Uint8Array(E.length);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { let v = 0; for (let d = -tol; d <= tol && !v; d++) { const xx = x + d; if (xx >= 0 && xx < size && E[y * size + xx]) v = 1; } T[y * size + x] = v; }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { let v = 0; for (let d = -tol; d <= tol && !v; d++) { const yy = y + d; if (yy >= 0 && yy < size && T[yy * size + x]) v = 1; } O[y * size + x] = v; }
  return O;
}

/** F1 of two edge maps with a matching tolerance in pixels (recall of the photo's edges x precision of the model's). */
export function edgeF1(photo: Uint8Array, model: Uint8Array, size: number, tol = 2): number {
  const dp = dilate(photo, size, tol), dm = dilate(model, size, tol);
  let np = 0, nm = 0, mp = 0, mm = 0;
  for (let i = 0; i < photo.length; i++) { if (photo[i]) { np++; if (dm[i]) mp++; } if (model[i]) { nm++; if (dp[i]) mm++; } }
  const r = np ? mp / np : 0, p = nm ? mm / nm : 0;
  return r + p ? (2 * r * p) / (r + p) : 0;
}

/**
 * Fit a parametric model to reference silhouettes. A model builder takes a few NAMED numbers (a roof height, a belt line, a bumper clearance) and
 * returns a `ModelDef`; the fitter rasterises it from each reference view (CPU, no GPU, Node-safe), measures the silhouette IoU against the reference
 * masks and moves one parameter at a time (coordinate descent with a shrinking step), keeping what helps. It is the loop an AI would otherwise run by
 * hand: change a table value, render, look, repeat, but 100 times in a few seconds.
 *
 * Reference masks come from `npm run ai -- inspect ... --ref sheet.png --refs "..." --dump-masks masks.json` (cut out of the photograph and fitted to the
 * same frame as `rasterize`); `npm run ai -- fit` wires it all together. A small pull towards the starting values (`regularise`) keeps the shape from
 * drifting into something that only matches the outline.
 */
export interface FitParam { name: string; value: number; min: number; max: number; step: number }
export interface FitTarget { name: string; yaw: number; pitch: number; mask: Uint8Array; size: number; weight?: number;
  /** The photo's edges in the same frame (`edgeMapFromGray`): with them the fit also scores the INTERIOR lines (windows, lamps, creases), not only the outline. */
  edges?: Uint8Array }
/** A parameter called `fov` is not given to the model builder: it is the camera's field of view (radians; 0 = orthographic) and is solved for like the others. */
export interface FitResult {
  values: Record<string, number>;
  startScore: number;
  score: number;
  /** IoU per view at the start and at the end. */
  perView: { name: string; start: number; end: number; edgeStart?: number; edgeEnd?: number }[];
  evals: number;
  /** The accepted moves, in order. */
  moves: { param: string; from: number; to: number; score: number }[];
}

export function fitModel(o: {
  params: FitParam[];
  build: (values: Record<string, number>) => ModelDef;
  targets: FitTarget[];
  maxEvals?: number;
  regularise?: number;
  /** Share of the score that comes from the edge maps (0..1, default 0.4 when targets carry edges). */
  edgeWeight?: number;
  /** When no single parameter helps, try random moves along 2 or 3 at once (default true). `false` = plain coordinate descent. */
  multi?: boolean;
}): FitResult {
  const size = o.targets[0].size, reg = o.regularise ?? 0.02;
  const start: Record<string, number> = Object.fromEntries(o.params.map((p) => [p.name, p.value]));
  let evals = 0;
  const ew = o.targets.some((t) => t.edges) ? o.edgeWeight ?? 0.4 : 0;
  const edgeScores: number[][] = [];
  const views = (v: Record<string, number>) => {
    const def = o.build(v), es: number[] = [];
    const ious = o.targets.map((t, i) => {
      const r = rasterize(def, { yaw: t.yaw, pitch: t.pitch, fov: v.fov ?? 0 }, size);
      es[i] = t.edges ? edgeF1(t.edges, edgeMapFromRGBA(r.rgba, size), size) : 0;
      return maskIoU(r.mask, t.mask);
    });
    edgeScores.push(es);
    return ious;
  };
  const total = (ious: number[], v: Record<string, number>) => {
    let w = 0, s = 0;
    const es = edgeScores[edgeScores.length - 1];
    ious.forEach((x, i) => { const ww = o.targets[i].weight ?? 1; s += ww * (o.targets[i].edges ? (1 - ew) * x + ew * es[i] : x); w += ww; });
    let pen = 0;
    for (const p of o.params) pen += ((v[p.name] - start[p.name]) / (p.max - p.min)) ** 2;
    return s / w - reg * pen;
  };
  const evaluate = (v: Record<string, number>) => { evals++; const ious = views(v); return { ious, edges: edgeScores[edgeScores.length - 1], score: total(ious, v) }; };

  let cur = { ...start }, best = evaluate(cur);
  const startIous = best.ious.slice(), startEdges = best.edges.slice(), startScore = best.score;
  const moves: FitResult['moves'] = [];
  let scale = 1;
  const max = o.maxEvals ?? 150, multi = o.multi ?? true;
  let seed = 12345;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };       // deterministic: the same fit gives the same answer
  while (scale > 0.12 && evals < max) {
    let improved = false;
    for (const p of o.params) {
      for (const dir of [1, -1]) {
        if (evals >= max) break;
        const nv = Math.min(p.max, Math.max(p.min, cur[p.name] + dir * p.step * scale));
        if (Math.abs(nv - cur[p.name]) < 1e-9) continue;
        const cand = { ...cur, [p.name]: nv }, r = evaluate(cand);
        if (r.score > best.score + 1e-4) {
          moves.push({ param: p.name, from: +cur[p.name].toFixed(4), to: +nv.toFixed(4), score: +r.score.toFixed(4) });
          cur = cand; best = r; improved = true;
          break;                                      // keep this direction's gain, move on to the next parameter
        }
      }
    }
    if (!improved && multi) {
      // stuck on every single axis: parameters that only help TOGETHER (a longer roof needs a lower rear glass) need moves along several at once.
      // Random subsets of 2 to 3 parameters, each stepped by its own step at the current scale with random signs; keep the first that improves.
      const tries = 3 * o.params.length;
      for (let a = 0; a < tries && evals < max && !improved; a++) {
        const count = Math.min(o.params.length, 2 + (rnd() < 0.4 ? 1 : 0)), pick = new Set<number>();
        while (pick.size < count) pick.add(Math.floor(rnd() * o.params.length));
        const cand = { ...cur };
        for (const pi of pick) { const p = o.params[pi]; cand[p.name] = Math.min(p.max, Math.max(p.min, cand[p.name] + (rnd() < 0.5 ? 1 : -1) * p.step * scale)); }
        if (o.params.every((p) => Math.abs(cand[p.name] - cur[p.name]) < 1e-9)) continue;
        const r = evaluate(cand);
        if (r.score > best.score + 1e-4) {
          moves.push({ param: [...pick].map((pi) => o.params[pi].name).join('+'), from: 0, to: 0, score: +r.score.toFixed(4) });
          cur = cand; best = r; improved = true;
        }
      }
    }
    if (!improved) scale /= 2;
  }
  return {
    values: Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, +v.toFixed(4)])),
    startScore: +startScore.toFixed(4),
    score: +best.score.toFixed(4),
    perView: o.targets.map((t, i) => ({ name: t.name, start: +startIous[i].toFixed(3), end: +best.ious[i].toFixed(3), ...(t.edges ? { edgeStart: +startEdges[i].toFixed(3), edgeEnd: +best.edges[i].toFixed(3) } : {}) })),
    evals,
    moves,
  };
}

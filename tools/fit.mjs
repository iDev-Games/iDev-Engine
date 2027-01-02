/**
 * `node tools/idev.mjs fit --page tools/fixtures/lowpoly.html --model car --masks masks.json [--evals 150] [--reg 0.02] [--fov 20] [--out fit.json]`
 *
 * Fits a parametric model to reference silhouettes (see src/modeling/fit.ts). The masks come from
 *   node tools/idev.mjs inspect --unit lowpoly-hatchback --views right --ref sheet.png --refs "right@x0,y0,x1,y1;front@...;..." --dump-masks masks.json
 * With masks dumped by this version the fit also scores EDGES (the photo's interior lines against the model's, `--edge-weight 0.4`, `--no-edges` for outlines only).
 * `--fov 20` (degrees) also solves for the camera's field of view, starting from that value (photographs are perspective; 0 or absent = orthographic).
 * The models that can be fitted are listed below (a model = a builder that takes named numbers + the ranges to search).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MODELS = { car: { params: 'CAR_PARAMS', build: 'lowPolyHatchback' } };

export function fitScript(opts) {
  const m = MODELS[String(opts.model || 'car')];
  if (!m) throw new Error('unknown --model ' + opts.model + ' (have ' + Object.keys(MODELS).join(', ') + ')');
  if (!opts.masks) throw new Error('--masks masks.json is required (write one with inspect --dump-masks)');
  const data = readFileSync(resolve(String(opts.masks)), 'utf8');
  const fov = opts.fov ? Number(opts.fov) * Math.PI / 180 : 0;
  const fovParam = fov ? `, { name: 'fov', value: ${fov}, min: 0.05, max: 0.9, step: 0.06 }` : '';
  return `(async () => {
    const I = await import('/src/tools.ts'), A = await import('/src/advanced.ts');
    const data = ${data};
    const targets = data.views.map((v) => ({ name: v.name, yaw: v.yaw, pitch: v.pitch, size: data.size, mask: Uint8Array.from(atob(v.mask), (c) => c.charCodeAt(0)), edges: v.edges && ${opts['no-edges'] ? 'false' : 'true'} ? Uint8Array.from(atob(v.edges), (c) => c.charCodeAt(0)) : undefined }));
    const params = [...A.${m.params}${fovParam}];
    return I.fitModel({ params, build: (v) => A.${m.build}(v), targets, maxEvals: ${Number(opts.evals || 150)}, regularise: ${Number(opts.reg ?? 0.02)}, edgeWeight: ${Number(opts['edge-weight'] ?? 0.4)}, multi: ${opts['no-multi'] ? 'false' : 'true'} });
  })()`;
}

export function writeFitResult(opts, result) {
  if (opts.out) writeFileSync(resolve(String(opts.out)), JSON.stringify(result, null, 2));
}

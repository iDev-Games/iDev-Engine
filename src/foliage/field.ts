import type { Geometry } from '../render/geometry';
import type { Material } from '../render/material';
import { InstancedMesh, frustumPlanesOf, type Object3D } from '../render/sceneMesh';
import { hash2 } from './noise';

/** The ground a field grows on: any function of x, z (a Terrain's `ground`, a planet's heightmap). `normalAt` is optional (slope tests and leaning with the ground). */
export interface Ground {
  heightAt(x: number, z: number): number;
  normalAt?(x: number, z: number): [number, number, number];
}

/** One mesh of a plant (trunk, leaves, a tuft of blades) with its material. */
export interface FoliagePart { geometry: Geometry; material: Material; castShadow?: boolean }
/** One kind of plant: `lods[0]` is drawn near, later entries further away (each LOD is a list of parts). */
export interface FoliageVariant { lods: FoliagePart[][] }

export interface FoliageOptions {
  ground: Ground;
  /** Size of a placement cell (cells = 0.5 m). Every cell always makes the same plants, whatever the camera does: the world is stable. */
  cell: number;
  /** Plants are drawn within this distance (cells) of the centre, fading to nothing over the last fifth. */
  radius: number;
  /** Candidate plants per cell. */
  perCell: number;
  seed?: number;
  /** Plant scale range. */
  scale?: [number, number];
  /** 0..1 chance a candidate grows, from the position, height and the ground's up-component of the normal. Default 1. */
  density?: (x: number, z: number, height: number, normalY: number) => number;
  /** Do not grow on ground steeper than this (normal.y below it). Default 0.7. */
  minNormalY?: number;
  /** Distances (cells) where the next LOD starts: [60] with two LODs. */
  lodDistances?: number[];
  /** Do not re-place the plants more often than every this many milliseconds while the camera moves (default 0 = every frame it moved). Re-placing 100,000 blades is the cost of driving fast: 50 here keeps the frame short. A cell change or `refresh()` is never delayed. */
  minInterval?: number;
  /** Most new cells made per `update` (default unlimited; `buildMs` is the better limit). */
  cellBudget?: number;
  /**
   * Milliseconds per `update` that may go on making new cells (default 3, the first fill is not limited). The cells that are missing are made NEAREST FIRST and a little ahead of where the camera is moving,
   * so flying somewhere puts grass under you within a frame or two and fills the distance in a second or three (a cell costs about 0.04 ms: 14,000 cells cover a 170 cell radius).
   */
  buildMs?: number;
  /** 0..1: how much a plant leans with the ground's normal (0 = vertical, grass 0.6, trees 0). */
  tilt?: number;
  /** Sink plants into the ground by this much (cells). */
  sink?: number;
  /** Width / height scale jitter 0..1 (default 0.25). */
  jitter?: number;
  /** Plants closer than this (cells) are not drawn by this field, fading in over the next 15%: a far field that starts where the near one ends. */
  innerRadius?: number;
  /** How tall the tallest plant is (cells): the culling volume of a cell reaches this high. Default 4 (grass); give 60 for trees. */
  plantHeight?: number;
}

const STRIDE = 20;      // per candidate: x, y, z, yaw, width scale, height scale, up xyz, variant, candidate number, then the unit basis (right xyz, up xyz, forward xyz) so placing needs no trigonometry in its cell

interface Cell { gx: number; gz: number; n: number; data: Float32Array; y: number }

/**
 * A FIELD of plants that follows the camera: scattered by cell hash so the same cell always grows the same plants, drawn as instanced meshes (one per variant, LOD
 * and part; each variant is a different tree or tuft, so no two neighbours look alike). The ground can be anything with a `heightAt`: a terrain you edit (call
 * `refresh()` from `terrain.onChange`), or a planet's heightmap. Plants shrink away over the last fifth of the radius (no popping).
 *
 * COST: the candidates of every cell in range are made once (when a cell comes into range) and kept; every frame `update` keeps only the cells that are inside the
 * camera's view frustum (plus a ring round the camera), works out each plant's LOD and fade and writes the instance matrices of the visible ones. So the GPU draws
 * what you can see (a quarter or less of what is in range), and `quality` (0..1) thins the field further when a frame budget needs it.
 * Typical numbers: grass cell 3 / radius 100 / 34 per cell; trees cell 12 / radius 380 / 3 per cell with `plantHeight` 60.
 */
export class FoliageField {
  readonly meshes: InstancedMesh[] = [];
  /** Plants drawn by the last update, per variant. */
  placed: number[];
  /** Plants in the cells in range (before view culling). */
  candidates = 0;
  /** 0..1: draw this fraction of the candidates (the first ones of every cell) and shorten the range a little. Set it from a frame budget. */
  quality = 1;
  private groups: { variant: number; lod: number; parts: InstancedMesh[]; cap: number }[] = [];
  private cells = new Map<number, Cell>();
  private lastKey = '';
  private queue: { gx: number; gz: number }[] = [];      // cells still to make, the nearest LAST (popped from the end)
  private lastCx = 0;
  private lastCz = 0;
  private lastBuild = 0;
  private pending = false;
  private lastView = new Float32Array(16);
  private lastQ = 1;
  private dirty = true;
  private seed: number;
  private removed = new Set<string>();       // plants taken away by `remove` (cell x, cell z, candidate number): they stay gone when a cell is rebuilt
  private rcell: number;

  /** The time slice (ms) for making missing cells each `update`; change it per frame to share the frame with other work. */
  get buildMs(): number { return this.o.buildMs ?? 3; }
  set buildMs(v: number) { this.o.buildMs = v; }
  constructor(root: { add(...o: Object3D[]): unknown }, private variants: FoliageVariant[], private o: FoliageOptions) {
    this.seed = o.seed ?? 1;
    this.rcell = Math.ceil(o.radius / o.cell);
    this.placed = variants.map(() => 0);
    const cells = (2 * this.rcell + 1) ** 2, maxInst = cells * o.perCell;
    variants.forEach((v, vi) => v.lods.forEach((parts, li) => {
      // capacity: this variant's share of what can be in view (a LOD can take it all when everything is near)
      const cap = Math.max(8, Math.ceil((maxInst / variants.length) * 0.45 * (li === 0 && v.lods.length > 1 ? 0.6 : 1)));
      const ms = parts.map((p) => { const m = new InstancedMesh(p.geometry, p.material, cap); m.castShadow = p.castShadow ?? true; m.visibleCount = 0; this.meshes.push(m); root.add(m); return m; });
      this.groups.push({ variant: vi, lod: li, parts: ms, cap });
    }));
  }

  /**
   * CHOP: take away the plants whose root is within `radius` (cells) of (x, z) and return them (`{ x, y, z, variant, scale, yaw }`: the position, which variant of
   * this field's list, the height scale and the yaw they grew with) so you can drop a felled tree, a log or a pickup in their place. They stay gone, also after `refresh()`.
   */
  remove(x: number, z: number, radius: number): { x: number; y: number; z: number; variant: number; scale: number; yaw: number }[] {
    const o = this.o, out: { x: number; y: number; z: number; variant: number; scale: number; yaw: number }[] = [];
    const g0x = Math.floor((x - radius) / o.cell), g1x = Math.floor((x + radius) / o.cell), g0z = Math.floor((z - radius) / o.cell), g1z = Math.floor((z + radius) / o.cell);
    for (let gz = g0z; gz <= g1z; gz++) for (let gx = g0x; gx <= g1x; gx++) {
      const id = (gx + 100000) * 200003 + (gz + 100000), c = this.cells.get(id) ?? this.makeCell(gx, gz);
      let hit = false;
      for (let i = 0; i < c.n; i++) {
        const b = i * STRIDE;
        if (Math.hypot(c.data[b] - x, c.data[b + 2] - z) > radius) continue;
        this.removed.add(gx + ',' + gz + ',' + c.data[b + 10]);
        out.push({ x: c.data[b], y: c.data[b + 1], z: c.data[b + 2], variant: c.data[b + 9], scale: c.data[b + 5], yaw: c.data[b + 3] });
        hit = true;
      }
      if (hit) { this.cells.delete(id); this.dirty = true; this.lastKey = ''; }
    }
    return out;
  }

  /** The plants within `radius` of (x, z) that are in range of the camera now (their cells exist): `{ x, y, z, variant, scale, id }`, `id` unique and stable (use it to key colliders). */
  near(x: number, z: number, radius: number): { x: number; y: number; z: number; variant: number; scale: number; id: string }[] {
    const o = this.o, out: { x: number; y: number; z: number; variant: number; scale: number; id: string }[] = [];
    const g0x = Math.floor((x - radius) / o.cell), g1x = Math.floor((x + radius) / o.cell), g0z = Math.floor((z - radius) / o.cell), g1z = Math.floor((z + radius) / o.cell);
    for (let gz = g0z; gz <= g1z; gz++) for (let gx = g0x; gx <= g1x; gx++) {
      const c = this.cells.get((gx + 100000) * 200003 + (gz + 100000));
      if (!c) continue;
      for (let i = 0; i < c.n; i++) {
        const b = i * STRIDE;
        if (Math.hypot(c.data[b] - x, c.data[b + 2] - z) <= radius) out.push({ x: c.data[b], y: c.data[b + 1], z: c.data[b + 2], variant: c.data[b + 9], scale: c.data[b + 5], id: gx + ',' + gz + ',' + c.data[b + 10] });
      }
    }
    return out;
  }

  /** Re-place everything on the next `update` (call it after the ground changed). */
  refresh() { this.dirty = true; this.cells.clear(); }

  private makeCell(gx: number, gz: number): Cell {
    const o = this.o, minN = o.minNormalY ?? 0.7, scale = o.scale ?? [0.8, 1.25], jit = o.jitter ?? 0.25, tilt = o.tilt ?? 0, sink = o.sink ?? 0;
    const out: number[] = [];
    let ysum = 0, ny = 0;
    for (let k = 0; k < o.perCell; k++) {
      if (this.removed.size && this.removed.has(gx + ',' + gz + ',' + k)) continue;
      const x = (gx + hash2(gx * 31 + k, gz, this.seed)) * o.cell, z = (gz + hash2(gx, gz * 17 + k, this.seed + 5)) * o.cell;
      const h = o.ground.heightAt(x, z), n = o.ground.normalAt ? o.ground.normalAt(x, z) : ([0, 1, 0] as [number, number, number]);
      ysum += h; ny++;
      if (n[1] < minN) continue;
      if (o.density && hash2(gx * 7 + k, gz * 13, this.seed + 9) >= o.density(x, z, h, n[1])) continue;
      const v = Math.min(this.variants.length - 1, Math.floor(hash2(gx + k * 101, gz, this.seed + 21) * this.variants.length));
      const s = scale[0] + (scale[1] - scale[0]) * hash2(gx, gz * 3 + k, this.seed + 33);
      const yaw = hash2(gx * 5 + k, gz, this.seed + 41) * Math.PI * 2;
      const sw = s * (1 + (hash2(gx, gz, this.seed + 51 + k) - 0.5) * 2 * jit), sh = s * (1 + (hash2(gx + 9, gz, this.seed + 61 + k) - 0.5) * 2 * jit);
      const ux = n[0] * tilt, uy = 1 - tilt + n[1] * tilt, uz = n[2] * tilt, ul = Math.hypot(ux, uy, uz);
      // basis: r = normalize(cross(up, +z-ish)), f = cross(r, up), turned by the yaw (worked out once here, not on every re-placing)
      const nux = ux / ul, nuy = uy / ul, nuz = uz / ul;
      let rx = nuy, ry = -nux; const rl = Math.hypot(rx, ry) || 1; rx /= rl; ry /= rl;
      const fx = ry * nuz, fy = -rx * nuz, fz = rx * nuy - ry * nux, co = Math.cos(yaw), si = Math.sin(yaw);
      out.push(x, h - sink, z, yaw, sw, sh, nux, nuy, nuz, v, k, rx * co + fx * si, ry * co + fy * si, fz * si, -rx * si + fx * co, -ry * si + fy * co, fz * co, 0, 0, 0);
    }
    return { gx, gz, n: out.length / STRIDE, data: Float32Array.from(out), y: ny ? ysum / ny : 0 };
  }

  /**
   * Call every frame with the camera's x, z and (to draw only what is in view) its view-projection matrix (`engine.camera.matrices(aspect).viewProj`).
   * Without a matrix everything in range is drawn. Cheap when nothing moved.
   */
  update(cx: number, cz: number, viewProj?: ArrayLike<number>): void {
    const o = this.o, ix = Math.floor(cx / o.cell), iz = Math.floor(cz / o.cell), key = ix + ',' + iz, rc = this.rcell;
    const first = this.dirty || this.cells.size === 0;
    // 1. the cells that are missing, queued nearest first and a little ahead of where the camera is going
    if (key !== this.lastKey || this.dirty) {
      let vx = cx - this.lastCx, vz = cz - this.lastCz; const vl = Math.hypot(vx, vz);
      if (vl > 0.5 && !first) { vx /= vl; vz /= vl; } else { vx = 0; vz = 0; }
      for (const [id, c] of this.cells) if (Math.abs(c.gx - ix) > rc + 1 || Math.abs(c.gz - iz) > rc + 1) this.cells.delete(id);
      const missing: { gx: number; gz: number; s: number }[] = [];
      for (let dz = -rc - 1; dz <= rc + 1; dz++) for (let dx = -rc - 1; dx <= rc + 1; dx++) {
        const gx = ix + dx, gz = iz + dz;
        if (this.cells.has((gx + 100000) * 200003 + (gz + 100000))) continue;
        missing.push({ gx, gz, s: Math.hypot(dx, dz) - 0.6 * (dx * vx + dz * vz) });
      }
      missing.sort((a, b) => b.s - a.s);
      this.queue = missing;
      this.lastKey = key; this.lastCx = cx; this.lastCz = cz;
    }
    // 2. make cells from the queue for a few milliseconds (everything at once for the first fill or a refresh)
    let built = 0;
    if (this.queue.length) {
      const t0 = performance.now(), ms = (o.buildMs ?? 3) * (this.queue.length > 2000 ? 2.5 : 1), cap = o.cellBudget ?? Infinity;   // a long queue (flying somewhere new) gets a longer slice, a short hitch beats ten seconds of bare ground
      while (this.queue.length && built < cap && (first || performance.now() - t0 < ms)) {
        const q = this.queue.pop()!, id = (q.gx + 100000) * 200003 + (q.gz + 100000);
        if (!this.cells.has(id)) { this.cells.set(id, this.makeCell(q.gx, q.gz)); built++; }
      }
    }
    this.pending = this.queue.length > 0;
    let moved = built > 0 || this.dirty || this.pending || this.quality !== this.lastQ;
    if (viewProj) for (let i = 0; i < 16; i++) if (Math.abs(viewProj[i] - this.lastView[i]) > 1e-4) { moved = true; break; }
    if (!moved) return;
    // 3. re-place the plants (the expensive part: not more often than minInterval, except for a refresh)
    if (o.minInterval && !this.dirty && !first && performance.now() - this.lastBuild < o.minInterval) return;
    this.lastBuild = performance.now();
    if (viewProj) for (let i = 0; i < 16; i++) this.lastView[i] = viewProj[i];
    this.lastQ = this.quality;
    this.dirty = false;
    this.candidates = 0;
    for (const c of this.cells.values()) this.candidates += c.n;
    const planes = viewProj ? frustumPlanesOf(viewProj) : null;
    const q = Math.min(1, Math.max(0.05, this.quality)), R = o.radius * (0.55 + 0.45 * q), lods = o.lodDistances ?? [];
    const inner = o.innerRadius ?? 0, ph = o.plantHeight ?? 4, cellR = o.cell * 0.72 + ph * 0.5, near = o.cell * 2.5;
    const counts = this.groups.map(() => 0);
    const gIndex: number[] = [];
    this.groups.forEach((g, i) => { gIndex[g.variant * 16 + g.lod] = i; });
    this.placed.fill(0);
    for (const c of this.cells.values()) {
      const mx = (c.gx + 0.5) * o.cell, mz = (c.gz + 0.5) * o.cell, dx0 = mx - cx, dz0 = mz - cz, d0 = Math.sqrt(dx0 * dx0 + dz0 * dz0);
      if (d0 > R + o.cell) continue;
      if (planes && d0 > near) {
        const my = c.y + ph * 0.5;
        let out = false;
        for (let k = 0; k < 6 && !out; k++) if (planes[k * 4] * mx + planes[k * 4 + 1] * my + planes[k * 4 + 2] * mz + planes[k * 4 + 3] < -cellR) out = true;
        if (out) continue;
      }
      const take = Math.ceil(c.n * q);
      for (let i = 0; i < take; i++) {
        const b = i * STRIDE, x = c.data[b], y = c.data[b + 1], z = c.data[b + 2], ddx = x - cx, ddz = z - cz, dist = Math.sqrt(ddx * ddx + ddz * ddz);
        if (dist > R) continue;
        if (dist < inner) continue;
        const fade = dist < R * 0.8 ? 1 : 1 - (dist - R * 0.8) / (R * 0.2), fi = inner > 0 ? Math.min(1, (dist - inner) / (inner * 0.15)) : 1, s0 = fade * fade * (3 - 2 * fade), s = s0 * fi * fi * (3 - 2 * fi);
        if (s < 0.03) continue;
        const v = c.data[b + 9];
        let lod = 0;
        const lv = this.variants[v].lods.length;
        while (lod < lods.length && dist >= lods[lod] && lod + 1 < lv) lod++;
        const gi = gIndex[v * 16 + lod];
        if (gi === undefined) continue;
        const g = this.groups[gi];
        if (counts[gi] >= g.cap) continue;
        const sw = c.data[b + 4] * s, sh = c.data[b + 5] * s, upx = c.data[b + 6], upy = c.data[b + 7], upz = c.data[b + 8];
        const ax = c.data[b + 11], ay = c.data[b + 12], az = c.data[b + 13], bx = c.data[b + 14], by = c.data[b + 15], bz = c.data[b + 16];
        // model matrix (columns: x axis * width, up * height, z axis * width, translation) and its normal matrix (axes divided by the same scales); written by index
        const iw = 1 / sw, ih = 1 / sh, at = counts[gi]++, d = g.parts[0].matrices, o0 = at * 32;
        d[o0] = ax * sw; d[o0 + 1] = ay * sw; d[o0 + 2] = az * sw; d[o0 + 3] = 0; d[o0 + 4] = upx * sh; d[o0 + 5] = upy * sh; d[o0 + 6] = upz * sh; d[o0 + 7] = 0; d[o0 + 8] = bx * sw; d[o0 + 9] = by * sw; d[o0 + 10] = bz * sw; d[o0 + 11] = 0; d[o0 + 12] = x; d[o0 + 13] = y; d[o0 + 14] = z; d[o0 + 15] = 1;
        d[o0 + 16] = ax * iw; d[o0 + 17] = ay * iw; d[o0 + 18] = az * iw; d[o0 + 19] = 0; d[o0 + 20] = upx * ih; d[o0 + 21] = upy * ih; d[o0 + 22] = upz * ih; d[o0 + 23] = 0; d[o0 + 24] = bx * iw; d[o0 + 25] = by * iw; d[o0 + 26] = bz * iw; d[o0 + 27] = 0; d[o0 + 28] = 0; d[o0 + 29] = 0; d[o0 + 30] = 0; d[o0 + 31] = 1;
        for (let pi = 1; pi < g.parts.length; pi++) g.parts[pi].matrices.set(d.subarray(o0, o0 + 32), o0);
        this.placed[v]++;
      }
    }
    this.groups.forEach((g, i) => g.parts.forEach((m) => { m.visibleCount = counts[i]; m.dirty = true; }));
  }
}

import type { Geometry } from '../render/geometry';
import type { Material } from '../render/material';
import { InstancedMesh, frustumPlanesOf, type Object3D } from '../render/sceneMesh';
import { hash2 } from './noise';
import type { ShadowMap } from '../render/shadows';
import { ImpostorAtlas, ImpostorBatch } from './impostor';
import { GpuInstancePlacer } from './gpuInstances';

/** The ground a field grows on: any function of x, z (a Terrain's `ground`, a planet's heightmap). `normalAt` is optional (slope tests and leaning with the ground). */
export interface Ground {
  heightAt(x: number, z: number): number;
  normalAt?(x: number, z: number): [number, number, number];
}

/** One mesh of a plant (trunk, leaves, a tuft of blades) with its material. */
export interface FoliagePart { geometry: Geometry; material: Material; castShadow?: boolean }
/** One kind of plant: `lods[0]` is drawn near, later entries further away (each LOD is a list of parts). */
export interface FoliageVariant { lods: FoliagePart[][]; /** What the impostor is baked from when the field has `impostor` and no `atlases` (default `lods[0]`). */ bake?: FoliagePart[] }

/** Draw the plants beyond `from` cells as octahedral impostors (see foliage/impostor.ts): baked from each variant's LOD 0 when the field is made. */
export interface FoliageImpostor {
  device: GPUDevice;
  /** Where the impostors are registered (`engine.renderer`). */
  renderer: { impostors: { draw(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap): void; prepare?(encoder: GPUCommandEncoder): void }[] };
  /** Distance (cells) where the last mesh LOD hands over to the impostor (it dissolves over +-12%). */
  from: number;
  frames?: number;
  tile?: number;
  /** Already baked atlases, one per variant (another field's `imps[i].atlas`): nothing is baked again and the same pictures serve both fields. */
  atlases?: ImpostorAtlas[];
  /** No mesh LODs at all: the variants have `lods: []` and every plant of the field is an impostor (a far forest). */
  only?: boolean;
  /** (not here: `FoliageOptions.gpu`) */
  /** A SECOND impostor level with cheaper pictures (smaller atlases) from this distance (cells) on: far trees are seen small, so they read a small atlas (less texture traffic). Same positions, a hard switch. */
  tier2?: { from: number; atlases: ImpostorAtlas[] };
  /** With `only`: choose the visible plants on the GPU (a compute pass culls the field's candidates every frame and draws with an indirect call: no per-frame CPU placement loop). */
  gpu?: boolean;
  /** Share of the field's possible plants one variant's batch can hold (default 0.5; a huge far field in view only ever shows a fraction). */
  capacityShare?: number;
}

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
  /** Ask before making a cell: `(x, z) => boolean` for its middle. A cell that says no is skipped and asked again about 300 ms later (and whenever the camera enters a new cell). Use it when making a cell would make you build something big (a streaming world's regions) inside one frame. */
  cellReady?: (x: number, z: number) => boolean;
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
  /** Fraction of `radius` over which plants shrink away at the outer edge (default 0.2; 0 = a hard cut, for a hand-over to another field). */
  edgeFade?: number;
  /**
   * GPU-DRIVEN MESH INSTANCES (grass, rocks, bushes): the candidates stay in GPU buffers and a compute pass picks, levels and counts the visible instances every frame, drawn with an indirect call
   * (`GpuInstancePlacer`). The CPU only streams cells. `placed` stays 0 then (use `candidates`). Not combined with `impostor`.
   */
  gpu?: { device: GPUDevice; renderer: { impostors: { draw(...a: never[]): void; prepare?(encoder: GPUCommandEncoder): void }[] } };
  /** Half-width of the LOD cross-fade as a fraction of the switch distance (default 0.12). Small (0.03) is nearly a hard switch: no band where two versions of a plant are drawn dithered together (a mesh and its impostor never line up exactly, so a wide band shows a ghost). */
  fadeWidth?: number;
  /** Quality below 1 shrinks the radius too (default true); false keeps the full radius and only thins (use it when another field takes over exactly at `radius`). */
  qualityRadius?: boolean;
  /** Fraction of `innerRadius` over which plants grow in just outside it (default 0.15; 0 = full size at once). */
  innerFade?: number;
  /** Far plants as impostors instead of the cheapest mesh LOD: see `FoliageImpostor`. */
  impostor?: FoliageImpostor;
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
  /** Multiplier on every LOD distance (default 1): above 1 keeps the detail further out (a narrow field of view, a high quality setting), below 1 drops it sooner. */
  lodBias = 1;
  /** 0..1: draw this fraction of the candidates (the first ones of every cell) and shorten the range a little. Set it from a frame budget. */
  quality = 1;
  /**
   * HIDE plants near a point or along a line without removing them: none are drawn within `radius` (cells) of (x, z), or of the line from (x, z) to (toX, toZ) when those are
   * given, and they grow back over the next quarter of the radius. Set it every frame to keep the view clear, e.g. from the camera to the unit it follows; null shows everything.
   * Only drawing changes: `near()` still returns them (their colliders stay), and their shadows go with them. `remove` is the permanent one.
   */
  clearing: { x: number; z: number; radius: number; toX?: number; toZ?: number } | null = null;
  private clearKey = '';
  private groups: { variant: number; lod: number; parts: InstancedMesh[]; cap: number }[] = [];
  /** The impostor batch of every variant (when `impostor` is set) and how many were placed this update. */
  imps: (ImpostorBatch | null)[] = [];
  /** The batches of the second impostor level (`impostor.tier2`), one per variant. */
  imps2: (ImpostorBatch | null)[] = [];
  /** Where the last update spent its time (ms): building cells (`cell`, and the slowest single cell `cellMax`), packing and uploading GPU candidates (`pack`), the CPU placing (`place`). Reset by you (`timing.cellMax = 0`...) when sampling. */
  timing = { cell: 0, cellMax: 0, pack: 0, packMax: 0, place: 0, placeMax: 0, cells: 0, compacts: 0, compactMs: 0, killMax: 0, buildMax: 0, appendMax: 0, scanMax: 0, freshMax: 0, liveMax: 0 };
  private cells = new Map<number, Cell>();
  private lastKey = '';
  private retryAt = 0;
  private scratch: Float32Array | null = null;
  private gone: number[] = [];                 // ids of cells that were dropped / made since the last GPU pack (so a pack looks at those, not at every cell)
  private madeIds: number[] = [];
  private liveN = 0;                            // candidates in the cells that exist
  private rescan = true;                         // look at every cell once (first pack, after refresh)
  private lastQueueT = 0;
  private zombies = new Map<number, [number, number][]>();      // cells that left range whose candidates are still in the GPU list (culled by distance) until the next compaction
  private killIds = new Set<number>();
  private killAll = false;
  private queue: { gx: number; gz: number }[] = [];      // cells still to make, the nearest LAST (popped from the end)
  private lastCx = 0;
  private lastCz = 0;
  private lastBuild = 0;
  private pending = false;
  private lastView = new Float32Array(16);
  private lastQ = 1;
  private dirty = true;
  private gpuMode = false;
  private placer: GpuInstancePlacer | null = null;
  private placerGroups: number[] = [];
  /** GPU placement of the impostor level of a field that ALSO has meshes: the CPU then places only the meshes (within reach of the last mesh level). */
  private gpuNear = false;
  private gpuCells = new Map<number, { cell: Cell; ranges: [number, number][] }>();
  private candDirty = true;
  private lastPack = 0;
  private seed: number;
  private removed = new Set<string>();       // plants taken away by `remove` (cell x, cell z, candidate number): they stay gone when a cell is rebuilt
  private rcell: number;

  /** The time slice (ms) for making missing cells each `update`; change it per frame to share the frame with other work. */
  /** How much longer the `buildMs` slice may be while more than 2000 cells are missing (default 2.5: flying somewhere new fills fast at the price of a longer frame; 1 keeps every frame short). */
  queueBoost = 2.5;
  get buildMs(): number { return this.o.buildMs ?? 3; }
  set buildMs(v: number) { this.o.buildMs = v; }
  constructor(root: { add(...o: Object3D[]): unknown }, private variants: FoliageVariant[], private o: FoliageOptions) {
    this.seed = o.seed ?? 1;
    this.rcell = Math.ceil(o.radius / o.cell);
    this.placed = variants.map(() => 0);
    const cells = (2 * this.rcell + 1) ** 2, maxInst = cells * o.perCell;
    variants.forEach((v, vi) => v.lods.forEach((parts, li) => {
      // capacity: this variant's share of what can be in view (a LOD can take it all when everything is near)
      const cap = Math.max(8, Math.ceil((maxInst / variants.length) * 0.52 * (li === 0 && v.lods.length > 1 ? 0.6 : 1)));
      const ms = parts.map((p) => { const m = new InstancedMesh(p.geometry, p.material, cap); m.castShadow = p.castShadow ?? true; m.motionVectors = false; m.visibleCount = 0; this.meshes.push(m); root.add(m); return m; });
      this.groups.push({ variant: vi, lod: li, parts: ms, cap });
    }));
    if (o.gpu && !o.impostor) {
      const pl = new GpuInstancePlacer(o.gpu.device, variants.length);
      this.groups.forEach((g) => this.placerGroups.push(pl.addGroup(g.variant, g.parts, g.cap)));
      o.gpu.renderer.impostors.push(pl as never);
      this.placer = pl; this.gpuMode = true;
    }
    if (o.impostor) {
      const im = o.impostor;
      variants.forEach((v, vi) => {
        const atlas = im.atlases?.[vi] ?? ImpostorAtlas.bake(im.device, (v.bake ?? v.lods[0]).map((p) => ({ geometry: p.geometry, material: p.material })), { frames: im.frames, tile: im.tile });
        const batch = new ImpostorBatch(im.device, atlas, Math.max(8, Math.ceil((maxInst / variants.length) * (im.capacityShare ?? 0.5))));
        if (im.gpu) { batch.enableGpu(1024); this.gpuMode = true; this.gpuNear = !im.only; }
        im.renderer.impostors.push(batch);
        this.imps.push(batch);
        if (im.tier2) {
          const b2 = new ImpostorBatch(im.device, im.tier2.atlases[vi], batch.capacity);
          if (im.gpu) b2.enableGpu(1024);
          im.renderer.impostors.push(b2);
          this.imps2.push(b2);
        }
      });
    }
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
      if (hit) { if (this.cells.delete(id)) { this.gone.push(id); this.liveN -= c.n; } this.killIds.add(id); this.dirty = true; this.lastKey = ''; }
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
  refresh() { this.dirty = true; this.cells.clear(); this.killAll = true; this.rescan = true; this.liveN = 0; this.gone.length = 0; this.madeIds.length = 0; }

  private makeCell(gx: number, gz: number): Cell {
    const o = this.o, minN = o.minNormalY ?? 0.7, scale = o.scale ?? [0.8, 1.25], jit = o.jitter ?? 0.25, tilt = o.tilt ?? 0, sink = o.sink ?? 0;
    const sc = (this.scratch ??= new Float32Array(Math.max(1, o.perCell) * STRIDE));          // reused: a cell used to be built as a list of numbers (hundreds of KB of garbage per cell, a GC pause every few frames while flying)
    let nOut = 0;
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
      const w = nOut * STRIDE; nOut++;
      sc[w] = x; sc[w + 1] = h - sink; sc[w + 2] = z; sc[w + 3] = yaw; sc[w + 4] = sw; sc[w + 5] = sh; sc[w + 6] = nux; sc[w + 7] = nuy; sc[w + 8] = nuz; sc[w + 9] = v; sc[w + 10] = k;
      sc[w + 11] = rx * co + fx * si; sc[w + 12] = ry * co + fy * si; sc[w + 13] = fz * si; sc[w + 14] = -rx * si + fx * co; sc[w + 15] = -ry * si + fy * co; sc[w + 16] = fz * co; sc[w + 17] = 0; sc[w + 18] = 0; sc[w + 19] = 0;
    }
    return { gx, gz, n: nOut, data: sc.slice(0, nOut * STRIDE), y: ny ? ysum / ny : 0 };
  }

  /** GPU placement (`impostor.gpu`): re-pack the candidates of the loaded cells when they changed (at most every 250 ms) and tell every batch where the camera is. */
  private gpuUpdate(cx: number, cz: number, viewProj: ArrayLike<number> | undefined, changed: boolean): void {
    const o = this.o;
    this.candDirty = this.candDirty || changed;
    const now = performance.now();
    if (this.candDirty && this.cells.size > 0 && (now - this.lastPack > 50 || this.lastPack === 0)) {
      this.lastPack = now; this.candDirty = false; this.dirty = false;
      // INCREMENTAL: only the cells that came into range are uploaded (appended), the ones that left are switched off in place; a full re-pack happens only when most of the buffer is dead cells
      const gb = this.placer ? this.placer.cands : [...this.imps, ...this.imps2];
      const ps0 = performance.now();
      // a cell that left range is NOT switched off at once: it is further than the draw radius, so the compute pass culls it by distance anyway, and the next compaction drops it. It IS switched off
      // at once when it was chopped or refreshed (its plants changed) and before a cell with the same id is made again (U-turn): writing zeros over a window of cells was 90 ms in one frame
      const dead: [number, number][][] = gb.map(() => []);
      const killNow = (rs: [number, number][]) => rs.forEach((r, bi) => { if (r[1] > 0) dead[bi].push([r[0], r[1]]); });
      const leave = (id: number, gc: { cell: Cell; ranges: [number, number][] }) => {
        if (this.cells.get(id) === gc.cell) return;
        if (this.killAll || this.killIds.has(id)) killNow(gc.ranges); else this.zombies.set(id, gc.ranges);
        this.gpuCells.delete(id);
      };
      if (this.rescan) for (const [id, gc] of this.gpuCells) leave(id, gc);
      else for (const id of this.gone) { const gc = this.gpuCells.get(id); if (gc) leave(id, gc); }
      this.gone.length = 0;
      this.killAll = false; this.killIds.clear();
      gb.forEach((bt, bi) => { if (bt && dead[bi].length) bt.killRanges(dead[bi]); });
      dead.forEach((d) => { d.length = 0; });
      const ps1 = performance.now(); this.timing.killMax = Math.max(this.timing.killMax, ps1 - ps0);         // a window of cells that left together is a few writes
      const used = gb.reduce((sum, bt) => sum + (bt ? bt.candidatesUsed : 0), 0) / Math.max(1, gb.length / Math.max(1, this.imps.length));
      const live = this.liveN;
      if (used > live * 1.5 + 20000) {
        // SQUEEZE OUT THE DEAD ones on the GPU (copying the live ranges, nothing goes through the CPU again): re-uploading everything was 40-700 ms in one frame
        const cm0 = performance.now();
        gb.forEach((bt, bi) => {
          if (!bt) return;
          const es = [...this.gpuCells.values()].map((gc) => gc.ranges[bi]).filter((r) => r[1] > 0).sort((a, b) => a[0] - b[0]);
          const starts = bt.compact(es);
          es.forEach((r, k) => { r[0] = starts[k]; });
        });
        this.zombies.clear(); this.timing.compacts++; this.timing.compactMs = Math.max(this.timing.compactMs, performance.now() - cm0);
      }
      if (live > this.timing.liveMax) this.timing.liveMax = live;
      // every cell that came into range, packed together: ONE upload per batch (a window moving over grass brings dozens of cells per update, a compaction brings all of them)
      const nv = this.variants.length, fresh: [number, Cell][] = [];
      const slice = this.gpuCells.size === 0 ? Infinity : 320;                // the first fill goes in at once
      let more = false;
      const take = (id: number) => { const c = this.cells.get(id); if (c && !this.gpuCells.has(id)) { fresh.push([id, c]); const z = this.zombies.get(id); if (z) { killNow(z); this.zombies.delete(id); } } };
      if (this.rescan) { for (const id of this.cells.keys()) take(id); this.madeIds.length = 0; this.rescan = false; }
      else { let k = 0; for (; k < this.madeIds.length && fresh.length < slice; k++) take(this.madeIds[k]); if (k < this.madeIds.length) { more = true; this.madeIds.splice(0, k); } else this.madeIds.length = 0; }       // a slice of cells per pack, so no frame uploads a whole window
      gb.forEach((bt, bi) => { if (bt && dead[bi].length) bt.killRanges(dead[bi]); });
      if (more) this.candDirty = true;
      if (fresh.length) {
        if (fresh.length > this.timing.freshMax) this.timing.freshMax = fresh.length;
        const cnt = new Array<number>(nv).fill(0);
        for (const [, c] of fresh) for (let i = 0; i < c.n; i++) cnt[c.data[i * STRIDE + 9]]++;
        const pb0 = performance.now();
        const out = cnt.map((n) => new Float32Array(n * 16)), at = new Array<number>(nv).fill(0), where: { cell: Cell; start: number[]; n: number[] }[] = [];
        for (const [, c] of fresh) {
          const d = c.data, start = at.slice(), n = new Array<number>(nv).fill(0);
          for (let i = 0; i < c.n; i++) {
            const b = i * STRIDE, v = d[b + 9], o16 = at[v]++ * 16, f = out[v];
            n[v]++;
            f[o16] = d[b]; f[o16 + 1] = d[b + 1]; f[o16 + 2] = d[b + 2]; f[o16 + 3] = v;
            f[o16 + 4] = d[b + 11]; f[o16 + 5] = d[b + 12]; f[o16 + 6] = d[b + 13]; f[o16 + 7] = d[b + 4];
            f[o16 + 8] = d[b + 6]; f[o16 + 9] = d[b + 7]; f[o16 + 10] = d[b + 8]; f[o16 + 11] = d[b + 5];
            f[o16 + 12] = d[b + 14]; f[o16 + 13] = d[b + 15]; f[o16 + 14] = d[b + 16];
          }
          where.push({ cell: c, start, n });
        }
        const pb1 = performance.now(); this.timing.buildMax = Math.max(this.timing.buildMax, pb1 - pb0);
        const base = gb.map((bt, bi) => (bt ? bt.appendCandidates(out[bi % nv], cnt[bi % nv]) : 0));
        this.timing.appendMax = Math.max(this.timing.appendMax, performance.now() - pb1);
        fresh.forEach(([id], k) => { const w = where[k]; this.gpuCells.set(id, { cell: w.cell, ranges: gb.map((_bt, bi) => [base[bi] + w.start[bi % nv], w.n[bi % nv]] as [number, number]) }); });
      }
      this.candidates = live;
    }
    const q = Math.min(1, Math.max(0.05, this.quality)), R = o.qualityRadius === false ? o.radius : o.radius * (0.55 + 0.45 * q);
    const planes = viewProj ? frustumPlanesOf(viewProj) : null, ph = o.plantHeight ?? 4, clear = this.clearArgs();
    if (this.placer) {
      // every mesh level of every variant: drawn between the apparent distance where the level below hands over and where it hands over to the next one
      const lodsD = o.lodDistances ?? [], fwm = o.fadeWidth ?? 0.12;
      this.groups.forEach((g, gi) => this.placer!.setCull(this.placerGroups[gi], cx, cz, planes, o.innerRadius ?? 0, R, o.edgeFade ?? 0.2, o.innerFade ?? 0.15, ph * 0.6, this.quality,
        g.lod > 0 ? lodsD[g.lod - 1] : 0, g.lod < lodsD.length ? lodsD[g.lod] : 0, fwm, this.lodBias, clear));
      return;
    }
    if (!this.gpuNear) { this.imps.forEach((bt, vi) => { if (bt) bt.setCull(cx, cz, planes, o.innerRadius ?? 0, R, o.edgeFade ?? 0.2, o.innerFade ?? 0.15, vi, ph * 0.6, this.quality, undefined, clear); }); return; }
    // the impostor level(s) of a field with meshes: the first batch draws from the mesh -> impostor switch (with the cross-fade) up to the second tier's distance, the second batch beyond it
    const from = o.impostor!.from, fw = o.fadeWidth ?? 0.12, t2 = o.impostor!.tier2?.from ?? Infinity, bias = this.lodBias;
    this.imps.forEach((bt, vi) => { if (bt) bt.setCull(cx, cz, planes, o.innerRadius ?? 0, R, o.edgeFade ?? 0.2, o.innerFade ?? 0.15, vi, ph * 0.6, this.quality, { from, fade: fw, bias, effMin: from * (1 - fw), effMax: t2 }, clear); });
    this.imps2.forEach((bt, vi) => { if (bt) bt.setCull(cx, cz, planes, o.innerRadius ?? 0, R, o.edgeFade ?? 0.2, o.innerFade ?? 0.15, vi, ph * 0.6, this.quality, { from, fade: 0, bias, effMin: t2, effMax: Infinity }, clear); });
  }

  /** `clearing` as [from x, from z, to x, to z, radius] (radius 0 = none). */
  private clearArgs(): number[] {
    const c = this.clearing;
    return c && c.radius > 0 ? [c.x, c.z, c.toX ?? c.x, c.toZ ?? c.z, c.radius] : [0, 0, 0, 0, 0];
  }

  /**
   * Call every frame with the camera's x, z and (to draw only what is in view) its view-projection matrix (`engine.camera.matrices(aspect).viewProj`).
   * Without a matrix everything in range is drawn. Cheap when nothing moved.
   */
  update(cx: number, cz: number, viewProj?: ArrayLike<number>): void {
    const o = this.o, ix = Math.floor(cx / o.cell), iz = Math.floor(cz / o.cell), key = ix + ',' + iz, rc = this.rcell;
    const first = this.dirty || this.cells.size === 0;
    if (this.retryAt && performance.now() > this.retryAt) { this.retryAt = 0; this.lastKey = ''; }          // cells that were not ready are asked about again
    // 1. the cells that are missing, queued nearest first and a little ahead of where the camera is going
    const nowT = performance.now();
    if ((key !== this.lastKey && (first || nowT - this.lastQueueT > 100)) || this.dirty) {          // a new cell under the camera: look again at most 10 times a second (at speed it is every frame, and the window holds 100,000 cells)
      this.lastQueueT = nowT;
      let vx = cx - this.lastCx, vz = cz - this.lastCz; const vl = Math.hypot(vx, vz);
      if (vl > 0.5 && !first) { vx /= vl; vz /= vl; } else { vx = 0; vz = 0; }
      for (const [id, c] of this.cells) if (Math.abs(c.gx - ix) > rc + 1 || Math.abs(c.gz - iz) > rc + 1) { this.cells.delete(id); this.gone.push(id); this.liveN -= c.n; }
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
      const t0 = performance.now(), ms = (o.buildMs ?? 3) * (this.queue.length > 2000 ? this.queueBoost : 1), cap = o.cellBudget ?? Infinity;   // a long queue (flying somewhere new) gets a longer slice, a short hitch beats ten seconds of bare ground
      while (this.queue.length && built < cap && (first || performance.now() - t0 < ms)) {
        const q = this.queue.pop()!, id = (q.gx + 100000) * 200003 + (q.gz + 100000);
        if (o.cellReady && !o.cellReady((q.gx + 0.5) * o.cell, (q.gz + 0.5) * o.cell)) { this.retryAt = performance.now() + 300; continue; }
        if (!this.cells.has(id)) { const c0 = performance.now(); const nc = this.makeCell(q.gx, q.gz); this.cells.set(id, nc); this.madeIds.push(id); this.liveN += nc.n; built++; const cd = performance.now() - c0; this.timing.cell += cd; this.timing.cells++; if (cd > this.timing.cellMax) this.timing.cellMax = cd; }
      }
    }
    this.pending = this.queue.length > 0;
    if (this.gpuMode) { const g0 = performance.now(); this.gpuUpdate(cx, cz, viewProj, built > 0 || first); const gd = performance.now() - g0; this.timing.pack += gd; if (gd > this.timing.packMax) this.timing.packMax = gd; if (!this.gpuNear) return; }
    let moved = built > 0 || this.dirty || this.pending || this.quality !== this.lastQ;
    if (viewProj) for (let i = 0; i < 16; i++) if (Math.abs(viewProj[i] - this.lastView[i]) > 1e-4) { moved = true; break; }
    const clear = this.clearArgs(), clearKey = clear.join(), cleared = clearKey !== this.clearKey;
    if (!moved && !cleared) return;
    // 3. re-place the plants (the expensive part: not more often than minInterval, except for a refresh)
    if (o.minInterval && !this.dirty && !first && !cleared && performance.now() - this.lastBuild < o.minInterval) return;
    this.lastBuild = performance.now();
    if (viewProj) for (let i = 0; i < 16; i++) this.lastView[i] = viewProj[i];
    this.lastQ = this.quality;
    this.clearKey = clearKey;
    this.dirty = false;
    this.candidates = 0;
    for (const c of this.cells.values()) this.candidates += c.n;
    const planes = viewProj ? frustumPlanesOf(viewProj) : null;
    const q = Math.min(1, Math.max(0.05, this.quality)), R = o.qualityRadius === false ? o.radius : o.radius * (0.55 + 0.45 * q), lods = o.impostor ? (o.impostor.only ? [] : [...(o.lodDistances ?? []), o.impostor.from, ...(o.impostor.tier2 ? [o.impostor.tier2.from] : [])]) : (o.lodDistances ?? []);
    const inner = o.innerRadius ?? 0, ph = o.plantHeight ?? 4, cellR = o.cell * 0.72 + ph * 0.5, near = o.cell * 2.5;
    // a field with GPU-placed impostors only needs the meshes on the CPU: nothing beyond the apparent distance where the last mesh level ends (tall trees: x1.5) can be a mesh
    const Rc = this.gpuNear ? Math.min(R, lods[lods.length - (o.impostor!.tier2 ? 2 : 1)] * (1 + (o.fadeWidth ?? 0.12)) * this.lodBias * 1.5 + o.cell) : R;
    const fw = o.fadeWidth ?? 0.12;                                         // the cross-fade between two levels spans +-fw of the switch distance
    const counts = this.groups.map(() => 0);
    const impCounts = this.imps.map(() => 0), impCounts2 = this.imps2.map(() => 0);
    const gIndex: number[] = [];
    this.groups.forEach((g, i) => { gIndex[g.variant * 16 + g.lod] = i; });
    this.placed.fill(0);
    for (const c of this.cells.values()) {
      const mx = (c.gx + 0.5) * o.cell, mz = (c.gz + 0.5) * o.cell, dx0 = mx - cx, dz0 = mz - cz, d0 = Math.sqrt(dx0 * dx0 + dz0 * dz0);
      if (d0 > Rc + o.cell) continue;
      if (planes && d0 > near) {
        const my = c.y + ph * 0.5;
        let out = false;
        for (let k = 0; k < 6 && !out; k++) if (planes[k * 4] * mx + planes[k * 4 + 1] * my + planes[k * 4 + 2] * mz + planes[k * 4 + 3] < -cellR) out = true;
        if (out) continue;
      }
      const take = Math.ceil(c.n * q);
      for (let i = 0; i < take; i++) {
        const b = i * STRIDE, x = c.data[b], y = c.data[b + 1], z = c.data[b + 2], ddx = x - cx, ddz = z - cz, dist = Math.sqrt(ddx * ddx + ddz * ddz);
        if (dist > Rc) continue;
        if (dist < inner) continue;
        let open = 1;                                                       // `clearing`: the same rule as impostor_cull.wgsl
        if (clear[4] > 0) {
          const sx = clear[2] - clear[0], sz = clear[3] - clear[1], t = Math.min(1, Math.max(0, ((x - clear[0]) * sx + (z - clear[1]) * sz) / Math.max(sx * sx + sz * sz, 1e-6)));
          const g = Math.min(1, Math.max(0, (Math.hypot(x - clear[0] - sx * t, z - clear[1] - sz * t) - clear[4]) / (clear[4] * 0.25)));
          open = g * g * (3 - 2 * g);
        }
        const ef = o.edgeFade ?? 0.2, inf = o.innerFade ?? 0.15, fade = ef <= 0 || dist < R * (1 - ef) ? 1 : 1 - (dist - R * (1 - ef)) / (R * ef), fi = inner > 0 && inf > 0 ? Math.min(1, (dist - inner) / (inner * inf)) : 1, s0 = fade * fade * (3 - 2 * fade), s = s0 * fi * fi * (3 - 2 * fi) * open;
        if (s < 0.03) continue;
        const v = c.data[b + 9];
        const meshLv = this.variants[v].lods.length, lv = meshLv + (this.imps[v] ? 1 : 0) + (this.imps2[v] ? 1 : 0);          // the impostor is the level after the last mesh LOD
        // LOD by apparent size: a taller tree keeps its detail further out, a short one drops it sooner (`lodBias` scales everything)
        const eff = dist / (this.lodBias * Math.min(1.5, Math.max(0.65, c.data[b + 5])));
        let lod = 0;
        while (lod < lods.length && eff >= lods[lod] && lod + 1 < lv) lod++;
        // CROSS-FADE: within 12% of a LOD distance both levels are drawn, one dissolving into the other in complementary dither patterns (see `fadeKeep` in mesh.wgsl): no hard pop
        let lodB = -1, tf = 0;
        const kb = lod < lods.length && lod + 1 < lv && eff >= lods[lod] * (1 - fw) ? lod : (lod > 0 && eff < lods[lod - 1] * (1 + fw) ? lod - 1 : -1);
        if (kb >= 0) { const th = lods[kb], u = Math.min(1, Math.max(0, (eff - th * (1 - fw)) / (th * 2 * fw))); tf = u * u * (3 - 2 * u); lod = kb; lodB = kb + 1; }
        for (let pass = 0; pass < (lodB >= 0 ? 2 : 1); pass++) {
        const useLod = pass === 0 ? lod : lodB, lo = pass === 0 ? 0 : 1 - tf, hi = pass === 0 ? (lodB >= 0 ? 1 - tf : 1) : 1;
        if (lodB >= 0 && ((pass === 0 && tf >= 1) || (pass === 1 && tf <= 0))) continue;
        const sw = c.data[b + 4] * s, sh = c.data[b + 5] * s, upx = c.data[b + 6], upy = c.data[b + 7], upz = c.data[b + 8];
        const ax = c.data[b + 11], ay = c.data[b + 12], az = c.data[b + 13], bx = c.data[b + 14], by = c.data[b + 15], bz = c.data[b + 16];
        if (useLod >= meshLv) {                                                              // an IMPOSTOR: 16 floats (the model matrix columns, the cross-fade window in w)
          if (this.gpuNear) continue;                                                  // placed by the compute pass
          const second = useLod > meshLv, im = (second ? this.imps2[v] : this.imps[v])!, cnts = second ? impCounts2 : impCounts, at = cnts[v];
          if (at >= im.capacity) continue;
          cnts[v]++;
          const o16 = at * 16, dd = im.data;
          dd[o16] = ax * sw; dd[o16 + 1] = ay * sw; dd[o16 + 2] = az * sw; dd[o16 + 3] = lo;
          dd[o16 + 4] = upx * sh; dd[o16 + 5] = upy * sh; dd[o16 + 6] = upz * sh; dd[o16 + 7] = hi;
          dd[o16 + 8] = bx * sw; dd[o16 + 9] = by * sw; dd[o16 + 10] = bz * sw; dd[o16 + 11] = 0;
          dd[o16 + 12] = x; dd[o16 + 13] = y; dd[o16 + 14] = z; dd[o16 + 15] = 1;
          if (pass === 0 || lodB < 0) this.placed[v]++;
          continue;
        }
        const gi = gIndex[v * 16 + useLod];
        if (gi === undefined) continue;
        const g = this.groups[gi];
        if (counts[gi] >= g.cap) continue;
        // model matrix (columns: x axis * width, up * height, z axis * width, translation) and its normal matrix (axes divided by the same scales); written by index
        const iw = 1 / sw, ih = 1 / sh, at = counts[gi]++, d = g.parts[0].matrices, o0 = at * 32;
        d[o0] = ax * sw; d[o0 + 1] = ay * sw; d[o0 + 2] = az * sw; d[o0 + 3] = 0; d[o0 + 4] = upx * sh; d[o0 + 5] = upy * sh; d[o0 + 6] = upz * sh; d[o0 + 7] = 0; d[o0 + 8] = bx * sw; d[o0 + 9] = by * sw; d[o0 + 10] = bz * sw; d[o0 + 11] = 0; d[o0 + 12] = x; d[o0 + 13] = y; d[o0 + 14] = z; d[o0 + 15] = 1;
        d[o0 + 16] = ax * iw; d[o0 + 17] = ay * iw; d[o0 + 18] = az * iw; d[o0 + 19] = 0; d[o0 + 20] = upx * ih; d[o0 + 21] = upy * ih; d[o0 + 22] = upz * ih; d[o0 + 23] = 0; d[o0 + 24] = bx * iw; d[o0 + 25] = by * iw; d[o0 + 26] = bz * iw; d[o0 + 27] = 0; d[o0 + 28] = 0; d[o0 + 29] = 0; d[o0 + 30] = 0; d[o0 + 31] = 1;
        d[o0 + 19] = lo; d[o0 + 23] = hi;                                              // the cross-fade window (the unused w components of the normal matrix): keep pixels whose noise is in [lo, hi)
        for (let pi = 1; pi < g.parts.length; pi++) g.parts[pi].matrices.set(d.subarray(o0, o0 + 32), o0);
        if (pass === 0) this.placed[v]++;
        }
      }
    }
    this.groups.forEach((g, i) => g.parts.forEach((m) => { m.visibleCount = counts[i]; m.dirty = true; }));
    if (!this.gpuNear) {
      this.imps.forEach((b, i) => { if (b) { b.count = impCounts[i]; b.dirty = true; } });
      this.imps2.forEach((b, i) => { if (b) { b.count = impCounts2[i]; b.dirty = true; } });
    }
  }
}

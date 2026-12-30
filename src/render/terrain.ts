import { Geometry } from './geometry';
import { Material, Texture } from './material';
import { Group, Mesh } from './sceneMesh';
import { splatAtlas, ALBEDO_MEAN } from './splatTextures';

/**
 * Heightfield terrain: a grid of heights drawn as chunked meshes with the same lighting, shadows, fog and picking as every other mesh.
 * Heights are in lattice cells (1 cell = 0.5 m), the grid spans `size` cells from `origin` along +X and +Z. Edit it at runtime with
 * `raise`, `flatten` or `setHeight` + `refresh()` (craters, paths, building pads). `heightAt` / `normalAt` answer in O(1) for walking,
 * placing objects and your own physics. @experimental
 *
 * Phase 1 limits: the GPU particle world, crowds and GPU ragdolls still treat the ground as the flat plane y = 0 (they do not collide with
 * the terrain yet); the player (`FpsController.ground = terrain.heightAt`) and your own code do.
 */
export interface TerrainOptions {
  /** World size in cells along X and Z (default 256 = 128 m). */
  size?: number;
  /** Height samples per side (default 257, i.e. one per cell for size 256). More = finer relief and more triangles. */
  resolution?: number;
  /** World position of the (x, z) corner (default [0, 0]). */
  origin?: [number, number];
  /** Tallest feature in cells for `generate` (default 40). */
  height?: number;
  /** Random seed for `generate` (default 1). */
  seed?: number;
  /** Feature size: larger = broader hills (default 1). */
  scale?: number;
  /** 0 = rolling hills, 1 = sharp mountain ridges (default 0.35). */
  ridge?: number;
  /** Samples per chunk side (default 64): chunks are the unit of frustum culling and re-meshing. */
  chunk?: number;
  /** Sea / lowest level: heights are shifted so the minimum is at this y (default 0, where the engine's endless ground plane is). */
  baseY?: number;
  /** Fraction of the size (0..0.5) over which the heights fade to `baseY` at the border so the terrain melts into the endless plain (default 0.18). */
  edgeBlend?: number;
  /** Colours by terrain type (sRGB hex). */
  palette?: Partial<TerrainPalette>;
  /**
   * Ground lower than this share of the height range is sand (default 0.12: the bottom 12%; 0 = no sand). The range is measured from the heights, or `range` when given,
   * so changing `range` moves the sand line. `terrain.paint` and `tint` still lay sand-coloured ground wherever you ask.
   */
  sandLevel?: number;
  /** Cast shadows from hills onto the ground (default true). */
  castShadow?: boolean;
  /** Level of detail: far chunks use every 2nd / 4th height sample (default true). `distances` are the cell distances where level 1 and 2 start. */
  lod?: boolean | { distances?: [number, number] };
  /** Cells per repeat of the detail textures (default 12). */
  detailTile?: number;
  /** `engine.addTerrain` only: add the generated grain + normal-map detail textures (default true). */
  detail?: boolean;
  /** `engine.addTerrain` only: TERRAIN SPLATTING instead of the single detail map: grass, dirt, rock and sand layers (generated in code) blended per pixel by slope, altitude and paint. See `Terrain.addSplat`. Default false. */
  splat?: boolean;
  /** STREAMING: the height of the world at (x, z) in cells. `Terrain.streaming` fills the grid from it and `scroll` / `follow` fill the strips that come into view. */
  sample?: (x: number, z: number) => number;
  /** Fixed [lowest, highest] height used for the altitude colouring (default: measured from the grid; a streamed terrain must set it so tiles do not change colour as they scroll). */
  range?: [number, number];
  /** A ground colour laid over the automatic one at a world position: `[hex, weight 0..1]` or null (roads and river beds of a generated world). */
  tint?: (x: number, z: number) => [number, number] | null;
  /** A streaming terrain keeps your edits for when you come back (default true); false for a terrain whose heights you rewrite yourself (a distant horizon). */
  persist?: boolean;
}

/** What `terrain.paint` lays on the ground: a palette name or any sRGB hex colour. */
export type TerrainLayer = keyof TerrainPalette | 'road' | 'field' | 'mud' | number;
const EXTRA_LAYERS: Record<string, number> = { road: 0x6a6258, field: 0xc4ad5e, mud: 0x4e3c2a };

export interface TerrainPalette { grass: number; grass2: number; dirt: number; rock: number; sand: number; snow: number }

const DEFAULT_PALETTE: TerrainPalette = { grass: 0x3f6b2a, grass2: 0x5f8238, dirt: 0x7a5d3e, rock: 0x6d6a66, sand: 0xb9a878, snow: 0xe8eef2 };

function hash2(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed), c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export function terrainFbm(x: number, y: number, seed: number, octaves: number, ridge: number): number {
  let sum = 0, amp = 0.5, norm = 0, f = 1;
  for (let o = 0; o < octaves; o++) {
    let n = valueNoise(x * f, y * f, seed + o * 17);
    const r = 1 - Math.abs(n * 2 - 1);        // ridged noise
    n = n * (1 - ridge) + r * r * ridge;
    sum += n * amp; norm += amp; amp *= 0.5; f *= 2.03;
  }
  return sum / norm;
}

export class Terrain extends Group {
  readonly size: number;
  readonly resolution: number;
  readonly origin: [number, number];
  /** Height samples, row-major: index = z * resolution + x. Edit then call `refresh()`. */
  readonly heights: Float32Array;
  readonly material: Material;
  readonly palette: TerrainPalette;
  private readonly chunkSize: number;
  private chunks: { mesh: Mesh; cx: number; cz: number }[] = [];
  private castShadow: boolean;
  private dirty = new Set<number>();
  private listeners: (() => void)[] = [];
  /** Be told whenever `refresh()` has rebuilt the meshes after an edit (the engine uses it to re-upload the heights to the GPU). */
  onChange(cb: () => void): () => void { this.listeners.push(cb); return () => { this.listeners = this.listeners.filter((l) => l !== cb); }; }
  /** Painted ground colour per height sample: r, g, b and the weight (0 = untouched), allocated on the first `paint`. */
  private paintMap: Uint8Array | null = null;
  private filling = false;
  private persistEdits = true;
  private colorSeed: number;
  private edgeBlend: number;
  private lodOn: boolean;
  private lodDistances: [number, number];
  private tile: number;
  private detail = false;
  /** Terrain splatting is on: the vertex UVs carry the rock and dirt weights and the vertex alpha the sand weight (see `addSplat`). */
  private splat = false;
  private range: [number, number] | null = null;
  private fixedRange: [number, number] | null = null;
  private sandLevel = 0.12;
  private tintFn: ((x: number, z: number) => [number, number] | null) | null = null;
  private sampler: ((x: number, z: number) => number) | null = null;
  /** Edited chunks that scrolled out of the window (world chunk key -> heights and paint), restored when they come back. */
  private store = new Map<string, { h: Float32Array; p: Uint8Array | null }>();
  private edited = new Set<string>();
  /** Where the last `scroll` spent its time (ms): `shift` (sampling and moving the heights), `mesh` (the chunk geometry that changed), `listeners` (your `onScroll` callbacks). */
  scrollMs = { shift: 0, mesh: 0, listeners: 0 };
  private scrollListeners: (() => void)[] = [];
  /** Be told when `scroll` / `follow` moved the window (the engine re-uploads the heights). */
  onScroll(cb: () => void): () => void { this.scrollListeners.push(cb); return () => { this.scrollListeners = this.scrollListeners.filter((l) => l !== cb); }; }
  /** Per chunk: the three level-of-detail geometries (built on first use) and the level currently shown. */
  private lodGeo: (Geometry | null)[][] = [];
  private lodLevel: number[] = [];

  constructor(heights: Float32Array, resolution: number, opts: TerrainOptions = {}) {
    super();
    if (heights.length !== resolution * resolution) throw new Error(`Terrain: heights has ${heights.length} samples, expected ${resolution}x${resolution}.`);
    this.heights = heights;
    this.resolution = resolution;
    this.size = opts.size ?? resolution - 1;
    this.origin = opts.origin ?? [0, 0];
    this.chunkSize = Math.max(8, Math.min(opts.chunk ?? 64, resolution - 1));
    this.palette = { ...DEFAULT_PALETTE, ...opts.palette };
    this.castShadow = opts.castShadow ?? true;
    this.colorSeed = opts.seed ?? 1;
    this.edgeBlend = Math.min(Math.max(opts.edgeBlend ?? 0.18, 0), 0.5);
    this.lodOn = opts.lod !== false;
    this.lodDistances = (typeof opts.lod === 'object' && opts.lod.distances) || [110, 260];
    this.tile = opts.detailTile ?? 12;
    this.persistEdits = opts.persist !== false; this.fixedRange = opts.range ?? null; this.sandLevel = opts.sandLevel ?? 0.12; this.tintFn = opts.tint ?? null; this.sampler = opts.sample ?? null;
    this.material = new Material({ color: 0xffffff, roughness: 0.96, metalness: 0 });
    this.buildAll();
  }

  /** A procedural landscape (fractal noise, optionally ridged), shifted so its lowest point is at `baseY`. */
  static generate(opts: TerrainOptions = {}): Terrain {
    const size = opts.size ?? 256, res = opts.resolution ?? size + 1, seed = opts.seed ?? 1, scale = opts.scale ?? 1;
    const H = opts.height ?? 40, ridge = Math.min(Math.max(opts.ridge ?? 0.35, 0), 1);
    const heights = new Float32Array(res * res);
    let min = Infinity;
    for (let z = 0; z < res; z++) for (let x = 0; x < res; x++) {
      const wx = (x / (res - 1)) * size / (90 * scale), wz = (z / (res - 1)) * size / (90 * scale);
      // domain warp for less regular hills
      const qx = wx + 0.35 * (valueNoise(wx * 1.7 + 5.2, wz * 1.7 + 1.3, seed + 101) - 0.5);
      const qz = wz + 0.35 * (valueNoise(wx * 1.7 + 8.1, wz * 1.7 + 4.7, seed + 202) - 0.5);
      const v = terrainFbm(qx, qz, seed, 6, ridge);
      const h = Math.pow(v, 1.6) * H;
      heights[z * res + x] = h;
      if (h < min) min = h;
    }
    const base = opts.baseY ?? 0, eb = Math.min(Math.max(opts.edgeBlend ?? 0.18, 0), 0.5);
    for (let z = 0; z < res; z++) for (let x = 0; x < res; x++) {
      const i = z * res + x;
      let f = 1;
      if (eb > 0) {
        const d = Math.min(x, z, res - 1 - x, res - 1 - z) / (res - 1) / eb;       // 0 at the border, 1 inside the blend band
        f = d >= 1 ? 1 : d * d * (3 - 2 * d);
      }
      heights[i] = base + (heights[i] - min) * f;
    }
    return new Terrain(heights, res, { ...opts, size, resolution: res });
  }

  /**
   * A STREAMING terrain: a window of `size` cells whose heights come from `sample(x, z)` (any deterministic function: noise, plus roads and rivers carved in). Call
   * `follow(x, z)` every frame with the player or camera position: when it leaves the middle of the window the window scrolls by whole chunks, only the new strips are
   * sampled and meshed, and edits you made (`raise`, `flatten`, `paint`) are kept for when you come back. `range` fixes the colour scale (`[lowest, highest]` height).
   */
  static streaming(sample: (x: number, z: number) => number, opts: TerrainOptions & { range: [number, number] }, at: [number, number] = [0, 0]): Terrain {
    const size = opts.size ?? 2048, res = opts.resolution ?? 513, c = size / (res - 1), cs = Math.max(8, Math.min(opts.chunk ?? 64, res - 1));
    const ox = Math.round((at[0] - size / 2) / (cs * c)) * cs * c, oz = Math.round((at[1] - size / 2) / (cs * c)) * cs * c;
    const heights = new Float32Array(res * res);
    for (let iz = 0; iz < res; iz++) for (let ix = 0; ix < res; ix++) heights[iz * res + ix] = sample(ox + ix * c, oz + iz * c);
    return new Terrain(heights, res, { ...opts, size, resolution: res, origin: [ox, oz], edgeBlend: 0, sample });
  }

  /** From your own heights (row-major, `resolution` x `resolution`, cells above y = 0). */
  static fromHeights(heights: Float32Array | number[], resolution: number, opts: TerrainOptions = {}): Terrain {
    return new Terrain(Float32Array.from(heights), resolution, opts);
  }

  /** From a greyscale image (URL, Blob or ImageBitmap): black = 0, white = `height` cells. Needs a browser (canvas). */
  static async fromHeightmap(source: string | Blob | ImageBitmap, opts: TerrainOptions = {}): Promise<Terrain> {
    let bmp: ImageBitmap;
    if (typeof source === 'string') bmp = await createImageBitmap(await (await fetch(source)).blob());
    else if (source instanceof Blob) bmp = await createImageBitmap(source);
    else bmp = source;
    const n = Math.min(bmp.width, bmp.height);
    const c = new OffscreenCanvas(n, n), g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0, n, n);
    const px = g.getImageData(0, 0, n, n).data, H = opts.height ?? 40, heights = new Float32Array(n * n);
    for (let i = 0; i < n * n; i++) heights[i] = (px[i * 4] / 255) * H + (opts.baseY ?? 0);
    return new Terrain(heights, n, { ...opts, size: opts.size ?? n - 1 });
  }

  get cell(): number { return this.size / (this.resolution - 1); }

  /** Height of the ground at a world position (bilinear; outside the grid the nearest edge height). */
  heightAt(x: number, z: number): number {
    const r = this.resolution, c = this.cell;
    const gx = Math.min(Math.max((x - this.origin[0]) / c, 0), r - 1.0001), gz = Math.min(Math.max((z - this.origin[1]) / c, 0), r - 1.0001);
    const x0 = Math.floor(gx), z0 = Math.floor(gz), fx = gx - x0, fz = gz - z0, h = this.heights;
    const a = h[z0 * r + x0], b = h[z0 * r + x0 + 1], d = h[(z0 + 1) * r + x0], e = h[(z0 + 1) * r + x0 + 1];
    return a + (b - a) * fx + (d - a) * fz + (a - b - d + e) * fx * fz;
  }

  /** Unit surface normal at a world position. */
  normalAt(x: number, z: number): [number, number, number] {
    const e = this.cell, dx = this.heightAt(x + e, z) - this.heightAt(x - e, z), dz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    const nx = -dx / (2 * e), nz = -dz / (2 * e), l = Math.hypot(nx, 1, nz);
    return [nx / l, 1 / l, nz / l];
  }

  /** `terrain.ground` for `FpsController.ground = terrain.ground` (a bound `heightAt`). */
  readonly ground = (x: number, z: number): number => this.heightAt(x, z);

  /** Set one height sample (grid coordinates). Call `refresh()` afterwards to rebuild the meshes. */
  setHeight(ix: number, iz: number, h: number) {
    const r = this.resolution;
    if (ix < 0 || iz < 0 || ix >= r || iz >= r) return;
    this.heights[iz * r + ix] = h;
    this.markDirty(ix, iz);
  }

  /** Raise (positive) or dig (negative) a smooth round hill/crater at a world position. */
  raise(x: number, z: number, radius: number, amount: number) {
    const r = this.resolution, c = this.cell;
    const x0 = Math.floor((x - radius - this.origin[0]) / c), x1 = Math.ceil((x + radius - this.origin[0]) / c);
    const z0 = Math.floor((z - radius - this.origin[1]) / c), z1 = Math.ceil((z + radius - this.origin[1]) / c);
    for (let iz = Math.max(0, z0); iz <= Math.min(r - 1, z1); iz++) for (let ix = Math.max(0, x0); ix <= Math.min(r - 1, x1); ix++) {
      const d = Math.hypot(this.origin[0] + ix * c - x, this.origin[1] + iz * c - z) / radius;
      if (d >= 1) continue;
      const w = 0.5 + 0.5 * Math.cos(d * Math.PI);
      this.heights[iz * r + ix] += amount * w;
      this.markDirty(ix, iz);
    }
  }

  /** Blend the ground inside `radius` towards height `level` (building pads, roads). `strength` 0..1 per call. */
  flatten(x: number, z: number, radius: number, level: number, strength = 1) {
    const r = this.resolution, c = this.cell;
    const x0 = Math.floor((x - radius - this.origin[0]) / c), x1 = Math.ceil((x + radius - this.origin[0]) / c);
    const z0 = Math.floor((z - radius - this.origin[1]) / c), z1 = Math.ceil((z + radius - this.origin[1]) / c);
    for (let iz = Math.max(0, z0); iz <= Math.min(r - 1, z1); iz++) for (let ix = Math.max(0, x0); ix <= Math.min(r - 1, x1); ix++) {
      const d = Math.hypot(this.origin[0] + ix * c - x, this.origin[1] + iz * c - z) / radius;
      if (d >= 1) continue;
      const w = (0.5 + 0.5 * Math.cos(d * Math.PI)) * strength;
      const i = iz * r + ix;
      this.heights[i] += (level - this.heights[i]) * w;
      this.markDirty(ix, iz);
    }
  }

  /**
   * Paint the ground: a soft round brush of `layer` (a palette name such as 'dirt', 'road', 'field', 'mud', or a hex colour) at a world
   * position; `strength` 0..1 per call, `hardness` 0 (feathered) .. 1 (hard edge). Call `refresh()` afterwards. The paint sits on top of the
   * automatic height and slope colouring, follows the level of detail, and survives raising and digging. One sample per cell, so keep
   * features at least 3 cells wide. @experimental
   */
  paint(x: number, z: number, radius: number, layer: TerrainLayer, strength = 1, hardness = 0.5) {
    const r = this.resolution, c = this.cell;
    const hex = typeof layer === 'number' ? layer : EXTRA_LAYERS[layer] ?? this.palette[layer as keyof TerrainPalette];
    const col = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
    if (!this.paintMap) this.paintMap = new Uint8Array(r * r * 4);
    const pm = this.paintMap;
    const x0 = Math.floor((x - radius - this.origin[0]) / c), x1 = Math.ceil((x + radius - this.origin[0]) / c);
    const z0 = Math.floor((z - radius - this.origin[1]) / c), z1 = Math.ceil((z + radius - this.origin[1]) / c);
    for (let iz = Math.max(0, z0); iz <= Math.min(r - 1, z1); iz++) for (let ix = Math.max(0, x0); ix <= Math.min(r - 1, x1); ix++) {
      const d = Math.hypot(this.origin[0] + ix * c - x, this.origin[1] + iz * c - z) / radius;
      if (d >= 1) continue;
      const edge = Math.min(1, (1 - d) / Math.max(1e-3, 1 - hardness));            // 1 inside the hard core, falling to 0 at the rim
      const w = Math.min(1, strength * (0.5 - 0.5 * Math.cos(Math.min(1, edge) * Math.PI)));
      const o = (iz * r + ix) * 4, a = pm[o + 3] / 255, na = a + (1 - a) * w, mixw = na > 0 ? w / na : 0;
      for (let q = 0; q < 3; q++) pm[o + q] = Math.round(pm[o + q] + (col[q] - pm[o + q]) * (a === 0 ? 1 : mixw));
      pm[o + 3] = Math.round(na * 255);
      this.markDirty(ix, iz);
    }
  }

  /** Paint a road, a river bed or a field edge along a polyline of [x, z] points (a brush every half `width`). */
  paintPath(points: [number, number][], width: number, layer: TerrainLayer, strength = 1) {
    for (let i = 0; i + 1 < points.length; i++) {
      const [ax, az] = points[i], [bx, bz] = points[i + 1], len = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(len / (width * 0.4)));
      for (let k = 0; k <= n; k++) this.paint(ax + (bx - ax) * k / n, az + (bz - az) * k / n, width / 2, layer, strength, 0.55);
    }
  }

  /** Remove all painted ground (call `refresh()` afterwards). */
  clearPaint() { this.paintMap = null; for (let id = 0; id < this.chunks.length; id++) this.dirty.add(id); }

  private markDirty(ix: number, iz: number) {
    const cs = this.chunkSize, nc = Math.ceil((this.resolution - 1) / cs);
    if (this.sampler && !this.filling && this.persistEdits) {                      // remember which world chunks were edited (a border sample belongs to both chunks)
      const gcx = Math.round(this.origin[0] / (cs * this.cell)), gcz = Math.round(this.origin[1] / (cs * this.cell));
      for (const [a, b] of [[Math.floor(ix / cs), Math.floor(iz / cs)], [Math.floor((ix - 1) / cs), Math.floor(iz / cs)], [Math.floor(ix / cs), Math.floor((iz - 1) / cs)], [Math.floor((ix - 1) / cs), Math.floor((iz - 1) / cs)]]) if (a >= 0 && b >= 0 && a < nc && b < nc) this.edited.add((gcx + a) + ',' + (gcz + b));
    }
    // a sample on a chunk border (and its normal) affects the neighbouring chunks too
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const cx = Math.floor((ix + dx) / cs), cz = Math.floor((iz + dz) / cs);
      if (cx >= 0 && cz >= 0 && cx < nc && cz < nc) this.dirty.add(cz * nc + cx);
    }
  }

  /** Chunks edited and not yet rebuilt (see `refresh(notify, maxChunks)`). */
  get pendingChunks(): number { return this.dirty.size; }

  /** Rebuild the meshes of every chunk touched by `setHeight` / `raise` / `flatten` / `paint`. `notify: false` skips the `onChange` listeners (the foliage rebuild): for small, frequent edits such as wheel ruts. `maxChunks` rebuilds only that many dirty chunks now (the rest stay dirty for the next call): a chunk costs a few milliseconds, so ruts rebuild one at a time. */
  refresh(notify = true, maxChunks = Infinity) {
    this.range = null;
    let made = 0;
    for (const id of this.dirty) {
      if (made >= maxChunks) break;
      this.dirty.delete(id); made++;
      const ch = this.chunks[id];
      if (!ch) continue;
      for (let l = 0; l < 3; l++) { const g = this.lodGeo[id][l]; if (g && g !== ch.mesh.geometry) g.dispose(); this.lodGeo[id][l] = null; }
      const old = ch.mesh.geometry;
      const lvl = this.lodLevel[id];
      ch.mesh.geometry = this.geometryFor(id, lvl);
      old.dispose();
    }
    if (notify && this.dirty.size === 0) for (const l of this.listeners) l();
  }

  /**
   * Pick the level of detail of every chunk from its distance to `eye` (world position of the camera): level 0 = every height sample,
   * 1 = every 2nd, 2 = every 4th. Chunk borders carry a short vertical skirt so the different levels never show cracks.
   * `engine.addTerrain` calls this every frame; call it yourself for terrains you add with `scene.add`. Returns the number of chunks per level.
   */
  updateLOD(eye: [number, number, number]): [number, number, number] {
    const counts: [number, number, number] = [0, 0, 0];
    const cs = this.chunkSize, c = this.cell;
    for (let id = 0; id < this.chunks.length; id++) {
      const ch = this.chunks[id];
      let lvl = 0;
      if (this.lodOn) {
        const cx = this.origin[0] + (ch.cx * cs + cs / 2) * c, cz = this.origin[1] + (ch.cz * cs + cs / 2) * c;
        const d = Math.hypot(cx - eye[0], cz - eye[2]) - cs * c * 0.7;      // distance to the near edge, roughly
        lvl = d > this.lodDistances[1] ? 2 : d > this.lodDistances[0] ? 1 : 0;
      }
      counts[lvl]++;
      if (lvl !== this.lodLevel[id]) {
        this.lodLevel[id] = lvl;
        ch.mesh.geometry = this.geometryFor(id, lvl);
      }
    }
    return counts;
  }

  /**
   * Scroll a streaming window (see `Terrain.streaming`) by whole chunks: `dcx` / `dcz` chunks towards +X / +Z. Heights that stay in view are kept (and so are their meshes: only the
   * chunks that come into view are rebuilt), the new strips come from `sample` or from your stored edits. Fires `onScroll` listeners, not `onChange`.
   */
  scroll(dcx: number, dcz: number, defer = false) {
    if (!this.sampler || (dcx === 0 && dcz === 0)) return;
    this.drainRebuild(Infinity);                                   // chunk numbers change with a scroll: finish the ones still waiting first
    const cs = this.chunkSize, r = this.resolution, c = this.cell, nc = Math.ceil((r - 1) / cs), sample = this.sampler;
    if (Math.abs(dcx) >= nc || Math.abs(dcz) >= nc) throw new Error('Terrain.scroll: scroll by less than the window');
    const gcx0 = Math.round(this.origin[0] / (cs * c)), gcz0 = Math.round(this.origin[1] / (cs * c));
    this.filling = true;
    const tq0 = performance.now();
    // 1. keep the edits of the chunks that leave
    for (let b = 0; b < nc; b++) for (let a = 0; a < nc; a++) {
      const na = a - dcx, nb = b - dcz;
      if (na >= 0 && nb >= 0 && na < nc && nb < nc) continue;           // stays in view
      const key = (gcx0 + a) + ',' + (gcz0 + b);
      if (!this.edited.has(key)) continue;
      const hh = new Float32Array((cs + 1) * (cs + 1)), pp = this.paintMap ? new Uint8Array((cs + 1) * (cs + 1) * 4) : null;
      for (let j = 0; j <= cs; j++) for (let i = 0; i <= cs; i++) {
        const src = Math.min(r - 1, b * cs + j) * r + Math.min(r - 1, a * cs + i);
        hh[j * (cs + 1) + i] = this.heights[src];
        if (pp && this.paintMap) pp.set(this.paintMap.subarray(src * 4, src * 4 + 4), (j * (cs + 1) + i) * 4);
      }
      this.store.set(key, { h: hh, p: pp });
      this.edited.delete(key);
    }
    const pre = this.pre && this.pre.sx === dcx && this.pre.sz === dcz && this.pre.ox === this.origin[0] && this.pre.oz === this.origin[1] ? this.pre.data : null;
    this.pre = null;
    // 2. shift the samples
    const oldH = this.heights.slice(), oldP = this.paintMap ? this.paintMap.slice() : null, sx = dcx * cs, sz = dcz * cs;
    this.origin[0] += sx * c; this.origin[1] += sz * c;
    if (this.paintMap) this.paintMap.fill(0);
    for (let iz = 0; iz < r; iz++) for (let ix = 0; ix < r; ix++) {
      const ox = ix + sx, oz = iz + sz, i = iz * r + ix;
      if (ox >= 0 && oz >= 0 && ox < r && oz < r) { this.heights[i] = oldH[oz * r + ox]; if (oldP && this.paintMap) this.paintMap.set(oldP.subarray((oz * r + ox) * 4, (oz * r + ox) * 4 + 4), i * 4); }
      else { const pv = pre ? pre[i] : NaN; this.heights[i] = pv === pv ? pv : sample(this.origin[0] + ix * c, this.origin[1] + iz * c); }
    }
    // 3. edits that come back
    const gcx1 = gcx0 + dcx, gcz1 = gcz0 + dcz;
    for (let b = 0; b < nc; b++) for (let a = 0; a < nc; a++) {
      const oa = a + dcx, ob = b + dcz;
      if (oa >= 0 && ob >= 0 && oa < nc && ob < nc) continue;           // was already in view
      const key = (gcx1 + a) + ',' + (gcz1 + b), st = this.store.get(key);
      if (!st) continue;
      for (let j = 0; j <= cs; j++) for (let i = 0; i <= cs; i++) {
        const ix = a * cs + i, iz = b * cs + j;
        if (ix >= r || iz >= r) continue;
        this.heights[iz * r + ix] = st.h[j * (cs + 1) + i];
        if (st.p) { if (!this.paintMap) this.paintMap = new Uint8Array(r * r * 4); this.paintMap.set(st.p.subarray((j * (cs + 1) + i) * 4, (j * (cs + 1) + i) * 4 + 4), (iz * r + ix) * 4); }
      }
      this.edited.add(key);
      this.store.delete(key);
    }
    // 4. the chunk meshes move with their data; the ones that left are re-used for the ones that arrive
    const old = this.chunks, oldGeo = this.lodGeo, oldLvl = this.lodLevel, spare: number[] = [];
    for (let b = 0; b < nc; b++) for (let a = 0; a < nc; a++) { const na = a - dcx, nb = b - dcz; if (na < 0 || nb < 0 || na >= nc || nb >= nc) spare.push(b * nc + a); }
    const chunks: typeof old = [], geo: typeof oldGeo = [], lvl: number[] = [], dirty = new Set<number>();
    for (let b = 0; b < nc; b++) for (let a = 0; a < nc; a++) {
      const id = b * nc + a, oa = a + dcx, ob = b + dcz;
      if (oa >= 0 && ob >= 0 && oa < nc && ob < nc) {
        const oid = ob * nc + oa, ch = old[oid];
        ch.cx = a; ch.cz = b; chunks[id] = ch; geo[id] = oldGeo[oid]; lvl[id] = oldLvl[oid];
      } else {
        const sid = spare.pop()!, ch = old[sid];
        for (const g of oldGeo[sid]) if (g && g !== ch.mesh.geometry) g.dispose();
        ch.cx = a; ch.cz = b; chunks[id] = ch; geo[id] = [null, null, null]; lvl[id] = this.lodOn ? 2 : 0;
        ch.mesh.name = `terrain ${gcx1 + a},${gcz1 + b}`;
        dirty.add(id);
      }
    }
    this.chunks = chunks; this.lodGeo = geo; this.lodLevel = lvl;
    // 5. chunks next to the new ones saw clamped neighbours at the old edge: rebuild them too
    for (const id of [...dirty]) { const a = id % nc, b = Math.floor(id / nc); for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) { const x = a + dx, z = b + dz; if (x >= 0 && z >= 0 && x < nc && z < nc) dirty.add(z * nc + x); } }
    this.filling = false;
    const tq1 = performance.now();
    for (const id of dirty) {
      const ch = chunks[id];
      for (let l = 0; l < 3; l++) { const g = this.lodGeo[id][l]; if (g && g !== ch.mesh.geometry) g.dispose(); this.lodGeo[id][l] = null; }
      if (defer) { this.rebuildQueue.push(id); continue; }         // `follow` spreads the meshing over the next frames (~1 ms a chunk; all of them was 20 ms in one frame)
      const prev = ch.mesh.geometry;
      ch.mesh.geometry = this.geometryFor(id, this.lodLevel[id]);
      if (prev !== ch.mesh.geometry) prev.dispose();
    }
    this.range = null;
    const tq2 = performance.now();
    for (const l of this.scrollListeners) l();
    this.scrollMs = { shift: tq1 - tq0, mesh: tq2 - tq1, listeners: performance.now() - tq2 };
  }

  /**
   * Keep a streaming window centred on a moving point (the player, the camera): when (x, z) is more than `slack` chunks (default 1.5) from the middle, scroll by whole chunks
   * to bring it back. Cheap to call every frame (it only compares numbers); returns true on the frames it scrolled.
   */
  follow(x: number, z: number, slack = 1.5): boolean {
    if (!this.sampler) return false;
    const cs = this.chunkSize, span = cs * this.cell, cx = this.origin[0] + this.size / 2, cz = this.origin[1] + this.size / 2;
    this.drainRebuild(1.5);
    this.prefetch((x - cx) / span, (z - cz) / span, slack);
    const sx = Math.abs(x - cx) > slack * span ? Math.round((x - cx) / span) : 0, sz = Math.abs(z - cz) > slack * span ? Math.round((z - cz) / span) : 0;
    if (!sx && !sz) return false;
    const lim = Math.ceil((this.resolution - 1) / cs) - 1;
    this.scroll(Math.max(-lim, Math.min(lim, sx)), Math.max(-lim, Math.min(lim, sz)), true);
    return true;
  }

  private rebuildQueue: number[] = [];
  /** Mesh the chunks a deferred scroll left waiting, for about `ms` milliseconds (at least one). */
  private drainRebuild(ms: number): void {
    if (!this.rebuildQueue.length) return;
    const t0 = performance.now();
    while (this.rebuildQueue.length) {
      const id = this.rebuildQueue.shift()!, ch = this.chunks[id];
      if (ch) { const prev = ch.mesh.geometry; ch.mesh.geometry = this.geometryFor(id, this.lodLevel[id]); if (prev !== ch.mesh.geometry) prev.dispose(); }
      if (performance.now() - t0 > ms) break;
    }
  }
  private pre: { sx: number; sz: number; ox: number; oz: number; data: Float32Array; k: number } | null = null;
  /**
   * Sample the strip the next one-chunk scroll will need, a little each frame (`follow` calls this), so the scroll itself finds the heights ready: the sampling was half of a
   * 40-100 ms hitch every few hundred metres of flying. Starts when the point is within 0.45 chunk of triggering a scroll.
   */
  private prefetch(nx: number, nz: number, slack: number, ms = 1.2): void {
    const ax = Math.abs(nx), az = Math.abs(nz), start = Math.max(0.3, Math.min(slack, 1.5) - 0.45);
    if (Math.max(ax, az) < start) return;
    const sx = ax >= az ? Math.sign(nx) : 0, sz = ax >= az ? 0 : Math.sign(nz);
    const cs = this.chunkSize, r = this.resolution, c = this.cell, sample = this.sampler!;
    if (!this.pre || this.pre.sx !== sx || this.pre.sz !== sz || this.pre.ox !== this.origin[0] || this.pre.oz !== this.origin[1]) this.pre = { sx, sz, ox: this.origin[0], oz: this.origin[1], data: new Float32Array(r * r).fill(NaN), k: 0 };
    const p = this.pre, o0 = this.origin[0] + sx * cs * c, o1 = this.origin[1] + sz * cs * c, ox0 = sx > 0 ? r - cs : 0, oz0 = sz > 0 ? r - cs : 0;
    const w = sx ? cs : r, h = sz ? cs : r, total = w * h;                // the strip: cs columns wide on the side it scrolls towards (or cs rows)
    const t0 = performance.now();
    while (p.k < total) {
      for (let n = 0; n < 128 && p.k < total; n++, p.k++) {
        const ix = (sx ? ox0 : 0) + (p.k % w), iz = (sz ? oz0 : 0) + Math.floor(p.k / w);
        p.data[iz * r + ix] = sample(o0 + ix * c, o1 + iz * c);
      }
      if (performance.now() - t0 > ms) break;
    }
  }

  /** The chunk meshes (for custom materials or hiding). */
  get meshes(): Mesh[] { return this.chunks.map((c) => c.mesh); }

  /**
   * Add fine detail up close: a tiling albedo grain and a tiling normal map, generated in code (no files) and multiplied into the
   * vertex colours. `engine.addTerrain` calls it for you. Pass your own `Texture`s to `terrain.material.map` / `normalMap` instead for real
   * ground photos (the UVs are world position divided by `detailTile`).
   */
  addDetail(device: GPUDevice, seed = 3) {
    const s = seed, N = 256, albedo = new Uint8Array(N * N * 4), h = new Float32Array(N * N), normal = new Uint8Array(N * N * 4);
    const tn = (x: number, y: number, period: number, s: number) => {
      const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
      const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
      const p = (i: number, j: number) => hash2(((i % period) + period) % period, ((j % period) + period) % period, s);
      const a = p(xi, yi), b = p(xi + 1, yi), c = p(xi, yi + 1), d = p(xi + 1, yi + 1);
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    };
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      let v = 0, amp = 0.5, norm = 0;
      for (let o = 0; o < 5; o++) { const per = 8 << o; v += tn((x / N) * per, (y / N) * per, per, s + o) * amp; norm += amp; amp *= 0.55; }
      h[y * N + x] = v / norm;
    }
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, g = h[i];
      const dx = h[y * N + ((x + 1) % N)] - h[y * N + ((x + N - 1) % N)], dy = h[((y + 1) % N) * N + x] - h[((y + N - 1) % N) * N + x];
      const k = 9, nx = -dx * k, ny = -dy * k, nl = Math.hypot(nx, ny, 1);
      normal[i * 4] = (nx / nl * 0.5 + 0.5) * 255; normal[i * 4 + 1] = (ny / nl * 0.5 + 0.5) * 255; normal[i * 4 + 2] = (1 / nl * 0.5 + 0.5) * 255; normal[i * 4 + 3] = 255;
      const a = 255 * (0.74 + 0.26 * Math.min(Math.max((g - 0.3) * 2.2, 0), 1));
      albedo[i * 4] = a; albedo[i * 4 + 1] = a; albedo[i * 4 + 2] = a; albedo[i * 4 + 3] = 255;
    }
    this.material.map = Texture.fromPixels(device, N, N, albedo);
    this.material.normalMap = Texture.fromPixels(device, N, N, normal, { srgb: false });
    this.material.normalScale = 0.9;
    this.detail = true;
    for (let id = 0; id < this.chunks.length; id++) this.dirty.add(id);    // vertex colours are brightened to offset the albedo grain
    this.refresh();
  }

  /**
   * TERRAIN SPLATTING: replace the single tiling detail map by four ground layers (grass, dirt, rock, sand), generated in code, blended in the shader per pixel. The weights come from
   * the same rules that colour the ground (steep = rock, worn patches and painted roads and mud = dirt, low ground = sand, the rest grass), the layer HEIGHTS make the borders follow the
   * texture's own structure, each layer has its own normal map, and the terrain's colours still tint everything (so biomes, tints and paint keep working). `tile` is the cells per
   * repeat of a layer (default 6); far away the detail fades to the average colour. Call it once, after creating the terrain (`engine.addTerrain({ splat: true })` does).
   * Costs eight texture reads per terrain pixel. @experimental
   */
  addSplat(device: GPUDevice, o: { tile?: number; macro?: number; seed?: number } = {}) {
    const a = splatAtlas(o.seed ?? 7);
    this.material.map = Texture.fromPixels(device, a.size, a.size, a.albedo, { srgb: false });
    this.material.normalMap = Texture.fromPixels(device, a.size, a.size, a.normal, { srgb: false });
    this.material.normalScale = 1;
    this.material.splat = { tile: o.tile ?? 6, macro: o.macro ?? 2.0 };
    this.detail = true; this.splat = true;
    for (let id = 0; id < this.chunks.length; id++) this.dirty.add(id);     // the vertex data changes (weights in the UVs and alpha, brighter colours)
    this.refresh();
  }

  private buildAll() {
    const nc = Math.ceil((this.resolution - 1) / this.chunkSize);
    for (let cz = 0; cz < nc; cz++) for (let cx = 0; cx < nc; cx++) {
      const id = cz * nc + cx;
      this.lodGeo[id] = [null, null, null];
      this.lodLevel[id] = 0;
      const mesh = new Mesh(this.geometryFor(id, 0), this.material);
      mesh.castShadow = this.castShadow;
      mesh.name = `terrain ${cx},${cz}`;
      this.add(mesh);
      this.chunks.push({ mesh, cx, cz });
    }
  }

  private geometryFor(id: number, level: number): Geometry {
    let g = this.lodGeo[id][level];
    if (!g) {
      const ch = this.chunks[id] ?? { cx: id % Math.ceil((this.resolution - 1) / this.chunkSize), cz: Math.floor(id / Math.ceil((this.resolution - 1) / this.chunkSize)) };
      g = this.chunkGeometry(ch.cx, ch.cz, level);
      this.lodGeo[id][level] = g;
    }
    return g;
  }

  private hAt(ix: number, iz: number): number {
    const r = this.resolution;
    return this.heights[Math.min(Math.max(iz, 0), r - 1) * r + Math.min(Math.max(ix, 0), r - 1)];
  }

  private heightRange(): [number, number] {
    if (this.fixedRange) return this.fixedRange;
    if (!this.range) {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < this.heights.length; i++) { const v = this.heights[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
      this.range = [lo, hi];
    }
    return this.range;
  }

  private chunkGeometry(cx: number, cz: number, level = 0): Geometry {
    const r = this.resolution, cs = this.chunkSize, c = this.cell;
    const ix0 = cx * cs, iz0 = cz * cs, ix1 = Math.min(ix0 + cs, r - 1), iz1 = Math.min(iz0 + cs, r - 1);
    let s = 1 << level;
    while (s > 1 && ((ix1 - ix0) % s !== 0 || (iz1 - iz0) % s !== 0)) s >>= 1;
    const w = (ix1 - ix0) / s + 1, h = (iz1 - iz0) / s + 1;
    const skirtN = 2 * (w + h);                                   // one duplicate vertex per border vertex, lowered
    const total = w * h + skirtN;
    const positions = new Float32Array(total * 3), normals = new Float32Array(total * 3), uvs = new Float32Array(total * 2), colors = new Uint8Array(total * 4);
    const pal = this.palette;
    const rgb = (hex: number) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
    const cGrass = rgb(pal.grass), cGrass2 = rgb(pal.grass2), cDirt = rgb(pal.dirt), cRock = rgb(pal.rock), cSand = rgb(pal.sand), cSnow = rgb(pal.snow);
    const [hmin, hmax] = this.heightRange();
    const span = Math.max(hmax - hmin, 1e-3);
    const boost = this.splat ? 1 / ALBEDO_MEAN : this.detail ? 1.13 : 1;   // the albedo grain texture averages about 0.88 (the splat layers average ALBEDO_MEAN)
    const gox = this.origin[0] / c, goz = this.origin[1] / c;
    let k = 0;
    for (let iz = iz0; iz <= iz1; iz += s) for (let ix = ix0; ix <= ix1; ix += s, k++) {
      const hh = this.hAt(ix, iz);
      const wx = this.origin[0] + ix * c, wz = this.origin[1] + iz * c;
      positions[k * 3] = wx; positions[k * 3 + 1] = hh; positions[k * 3 + 2] = wz;
      const dx = (this.hAt(ix + s, iz) - this.hAt(ix - s, iz)) / (2 * c * s), dz = (this.hAt(ix, iz + s) - this.hAt(ix, iz - s)) / (2 * c * s);
      const nl = Math.hypot(dx, 1, dz);
      normals[k * 3] = -dx / nl; normals[k * 3 + 1] = 1 / nl; normals[k * 3 + 2] = -dz / nl;
      uvs[k * 2] = wx / this.tile; uvs[k * 2 + 1] = wz / this.tile;      // (with splatting these two are overwritten below by the rock and dirt weights)
      // colour by slope and altitude, broken up with noise
      const slope = 1 - 1 / nl;                             // 0 flat .. 1 vertical
      const alt = (hh - hmin) / span;
      const gx = ix + gox, gz = iz + goz;          // noise in WORLD sample units, so a scrolled window keeps its colours
      const n1 = valueNoise(gx * 0.09, gz * 0.09, this.colorSeed + 5), n2 = valueNoise(gx * 0.6, gz * 0.6, this.colorSeed + 9), n3 = valueNoise(gx * 0.031, gz * 0.031, this.colorSeed + 13);
      const mix = (a: number[], b: number[], t: number) => a.map((v, q) => v + (b[q] - v) * Math.min(Math.max(t, 0), 1));
      let sandAlpha = 255;
      let col = mix(cGrass, cGrass2, n1 * 1.4 - 0.2);
      const dirtW = (n3 - 0.52) * 4 * (1 - slope * 2);
      col = mix(col, cDirt, dirtW);        // worn dirt patches
      // low ground is sandy, except in the border band where the terrain melts into the grassy plain
      const edge = this.edgeBlend > 0 ? Math.min(Math.min(ix, iz, r - 1 - ix, r - 1 - iz) / (r - 1) / this.edgeBlend, 1) : 1;
      const sandW = this.sandLevel > 0 ? (this.sandLevel - alt) * 14 * edge : 0;
      col = mix(col, cSand, sandW);
      const rockW = (slope - 0.16) * 9 + (n2 - 0.5) * 0.6;
      col = mix(col, cRock, rockW);    // steep faces
      col = mix(col, cSnow, (alt - 0.78) * 12 * (1 - slope * 1.6));    // high, gentle ground
      let tintW = 0;
      if (this.tintFn) { const tn = this.tintFn(wx, wz); if (tn) { col = mix(col, rgb(tn[0]), tn[1]); tintW = tn[1]; } }       // roads, bogs and mud come through the tint: they are dirt for the splat layers
      let paintW = 0;
      if (this.paintMap) {                                   // painted ground wins over the automatic colouring AND the tint (wheel tracks show in a bog)
        const o = (iz * r + ix) * 4, pa = this.paintMap[o + 3] / 255;
        if (pa > 0) { col = mix(col, [this.paintMap[o], this.paintMap[o + 1], this.paintMap[o + 2]], pa); paintW = pa; }
      }
      if (this.splat) {                                      // the layer weights for the shader: uv = rock, dirt; alpha = 1 - sand (so every other mesh, with alpha 1, reads sand 0)
        const cl = (v: number) => Math.min(Math.max(v, 0), 1);
        uvs[k * 2] = cl(rockW); uvs[k * 2 + 1] = cl(Math.max(cl(dirtW), paintW, tintW));
        sandAlpha = 255 * (1 - cl(sandW));
      }
      const grain = (0.88 + 0.24 * n2) * boost;
      colors[k * 4] = Math.min(255, col[0] * grain); colors[k * 4 + 1] = Math.min(255, col[1] * grain); colors[k * 4 + 2] = Math.min(255, col[2] * grain); colors[k * 4 + 3] = sandAlpha;
    }
    const idx: number[] = [];
    for (let z = 0; z < h - 1; z++) for (let x = 0; x < w - 1; x++) {
      const a = z * w + x, b = a + 1, d = a + w, e = d + 1;
      idx.push(a, d, b, b, d, e);
    }
    // skirts: a copy of each border vertex pushed down, joined to the border by a vertical strip (hides LOD cracks between chunks)
    const drop = Math.max(2, c * s * 1.6);
    const border: number[][] = [
      Array.from({ length: w }, (_, i) => i),                              // z = first row
      Array.from({ length: w }, (_, i) => (h - 1) * w + i),                // z = last row
      Array.from({ length: h }, (_, j) => j * w),                          // x = first column
      Array.from({ length: h }, (_, j) => j * w + (w - 1)),                // x = last column
    ];
    let sk = w * h;
    for (const edge of border) {
      const first = sk;
      for (const vi of edge) {
        positions.copyWithin(sk * 3, vi * 3, vi * 3 + 3); positions[sk * 3 + 1] -= drop;
        normals.copyWithin(sk * 3, vi * 3, vi * 3 + 3);
        uvs.copyWithin(sk * 2, vi * 2, vi * 2 + 2);
        colors.copyWithin(sk * 4, vi * 4, vi * 4 + 4);
        sk++;
      }
      for (let i = 0; i < edge.length - 1; i++) idx.push(edge[i], first + i, edge[i + 1], edge[i + 1], first + i, first + i + 1);
    }
    return new Geometry({ positions, normals, uvs, colors, indices: Uint32Array.from(idx) });
  }
}

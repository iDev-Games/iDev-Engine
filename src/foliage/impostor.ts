/**
 * OCTAHEDRAL IMPOSTORS: a plant far away is drawn as ONE camera-facing quad that shows a picture of the plant from the right direction.
 *
 * `ImpostorAtlas.bake` renders the plant (its trunk and leaf cards, with their textures) from N x N directions spread over the WHOLE sphere (an octahedral map of the
 * directions, not only a ring round the tree: a flying vehicle sees the crowns from above, a cave or a bridge from below) into two atlas textures:
 *   - the colour (rgba8 sRGB, alpha = covered), and
 *   - the object-space normal (octahedral, 2 channels) plus the depth across the bounding sphere (so the sun can light it and the terrain can cut into it).
 * `ImpostorBatch` draws a list of instances as quads (`shaders/impostor.wgsl`): the view direction in the plant's own frame picks the neighbouring views (stochastically, with the
 * bilinear weights: temporal anti-aliasing blends them), the pixel is re-projected into that view, and the result is lit with the real sun, the shadow map, the fog and the
 * tone mapping like any other surface. Two triangles per tree instead of 5,000: it is how a forest of hundreds of thousands of trees reaches the horizon.
 * `FoliageField` uses it as the last level of detail (`FoliageOptions.impostor`), dissolving from the last mesh LOD into it with the dither cross-fade.
 * Browser only (WebGPU). @experimental
 */
import type { Geometry } from '../render/geometry';
import type { Material } from '../render/material';
import type { ShadowMap } from '../render/shadows';
import { hexToLinear } from '../render/material';
import bakeWgsl from '../shaders/impostor_bake.wgsl?raw';
import impostorWgsl from '../shaders/impostor.wgsl?raw';
import cullWgsl from '../shaders/impostor_cull.wgsl?raw';
import fluidCommonWgsl from '../shaders/fluid_common.wgsl?raw';
import noiseWgsl from '../shaders/noise.wgsl?raw';
import pbrWgsl from '../shaders/pbr.wgsl?raw';
import shadowWgsl from '../shaders/shadow.wgsl?raw';

type V3 = [number, number, number];

/** Octahedral map: a unit direction to [0, 1]^2 and back (y is the pole). The same functions as in the shaders. */
export function octEncode(n: V3): [number, number] {
  const s = Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]);
  let px = n[0] / s, pz = n[2] / s;
  if (n[1] < 0) { const ax = 1 - Math.abs(pz), az = 1 - Math.abs(px); px = ax * (px >= 0 ? 1 : -1); pz = az * (pz >= 0 ? 1 : -1); }
  return [px * 0.5 + 0.5, pz * 0.5 + 0.5];
}
export function octDecode(e: [number, number]): V3 {
  const fx = e[0] * 2 - 1, fz = e[1] * 2 - 1;
  let x = fx, y = 1 - Math.abs(fx) - Math.abs(fz), z = fz;
  const t = Math.min(1, Math.max(0, -y));
  x += x >= 0 ? -t : t; z += z >= 0 ? -t : t;
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** The right axis of the baked view from direction `d` (towards the camera): the up axis is cross(d, right). Must match `viewRight` in impostor.wgsl. */
function viewRight(d: V3): V3 {
  if (Math.abs(d[1]) > 0.999) return [1, 0, 0];
  const x = d[2], y = 0, z = -d[0];                          // cross((0, 1, 0), d)
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export interface ImpostorSource { geometry: Geometry; material: Material }
export interface BakeOptions {
  /** Views per side (default 8: 64 views over the sphere, spaced about 14 degrees apart). */
  frames?: number;
  /** Pixels per view (default 96). */
  tile?: number;
}

const PIPES = new WeakMap<GPUDevice, { bake: GPURenderPipeline; bakeBGL: GPUBindGroupLayout; draw: GPURenderPipeline }>();
/** The uniforms of every cull dispatch of a device live in ONE buffer (a 256-byte slot each) that is uploaded once per frame: about 40 dispatches each doing its own `writeBuffer` cost more CPU than the passes themselves. */
export class CullPool {
  readonly buf: GPUBuffer;
  private data = new Float32Array(512 * 64);
  private used = 0;
  private dirty = false;
  constructor(private device: GPUDevice) { this.buf = device.createBuffer({ label: 'cullPool', size: 512 * 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); }
  alloc(): number { if (this.used >= 512) throw new Error('cull uniform pool is full'); return this.used++; }
  write(slot: number, u: Float32Array): void { this.data.set(u, slot * 64); this.dirty = true; }
  flush(): void { if (!this.dirty) return; this.device.queue.writeBuffer(this.buf, 0, this.data as unknown as GPUAllowSharedBufferSource, 0, this.used * 64); this.dirty = false; }
}
const POOLS = new WeakMap<GPUDevice, CullPool>();
export function cullPool(device: GPUDevice): CullPool { let p = POOLS.get(device); if (!p) { p = new CullPool(device); POOLS.set(device, p); } return p; }

const CULL = new WeakMap<GPUDevice, GPUComputePipeline>();
export function cullPipe(device: GPUDevice): GPUComputePipeline {
  let p = CULL.get(device);
  if (!p) {
    p = device.createComputePipeline({ label: 'impostorCull', layout: 'auto', compute: { module: device.createShaderModule({ label: 'impostorCull', code: cullWgsl }), entryPoint: 'main' } });
    CULL.set(device, p);
  }
  return p;
}

function pipes(device: GPUDevice) {
  let p = PIPES.get(device);
  if (p) return p;
  const bakeMod = device.createShaderModule({ label: 'impostorBake', code: bakeWgsl });
  const bakeBGL = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 96 } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ],
  });
  const bake = device.createRenderPipeline({
    label: 'impostorBake',
    layout: device.createPipelineLayout({ bindGroupLayouts: [bakeBGL] }),
    vertex: {
      module: bakeMod, entryPoint: 'vs',
      buffers: [
        { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
        { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
        { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] },
        { arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: 'unorm8x4' }] },
      ],
    },
    fragment: { module: bakeMod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm-srgb' }, { format: 'rgba8unorm' }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
  });
  const drawMod = device.createShaderModule({ label: 'impostor', code: [fluidCommonWgsl, noiseWgsl, pbrWgsl, shadowWgsl, impostorWgsl].join('\n') });
  const draw = device.createRenderPipeline({
    label: 'impostor',
    layout: 'auto',
    vertex: { module: drawMod, entryPoint: 'vs' },
    fragment: { module: drawMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }, { format: 'r32float' }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
  });
  p = { bake, bakeBGL, draw };
  PIPES.set(device, p);
  return p;
}

/** The baked views of one plant. */
export class ImpostorAtlas {
  /** Bounding sphere (the plant's own space, cells). */
  centre: V3 = [0, 0, 0];
  radius = 1;
  private constructor(readonly albedo: GPUTexture, readonly normal: GPUTexture, readonly frames: number, readonly tile: number) {}

  /** Render the plant from `frames` x `frames` directions. The parts are the plant's full detail meshes (trunk and leaves) with their materials (a `map` with an alpha cutoff cuts out leaves). */
  static bake(device: GPUDevice, parts: ImpostorSource[], o: BakeOptions = {}): ImpostorAtlas {
    const N = o.frames ?? 8, T = o.tile ?? 96, size = N * T;
    const { bake, bakeBGL } = pipes(device);
    // the bounding sphere of every vertex
    let mn: V3 = [1e9, 1e9, 1e9], mx: V3 = [-1e9, -1e9, -1e9];
    for (const p of parts) { const a = p.geometry.positions; for (let i = 0; i < a.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], a[i + k]); mx[k] = Math.max(mx[k], a[i + k]); } }
    const centre: V3 = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
    let radius = 1e-3;
    for (const p of parts) { const a = p.geometry.positions; for (let i = 0; i < a.length; i += 3) radius = Math.max(radius, Math.hypot(a[i] - centre[0], a[i + 1] - centre[1], a[i + 2] - centre[2])); }
    radius *= 1.02;
    const mk = (format: GPUTextureFormat, label: string) => device.createTexture({ label, size: [size, size], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
    const atlas = new ImpostorAtlas(mk('rgba8unorm-srgb', 'impostorColour'), mk('rgba8unorm', 'impostorNormal'), N, T);
    atlas.centre = centre; atlas.radius = radius;
    const depth = device.createTexture({ label: 'impostorBakeDepth', size: [size, size], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });

    // GPU copies of the parts
    const buf = (data: ArrayBufferView, usage: number) => { const b = device.createBuffer({ size: Math.max(16, (data.byteLength + 3) & ~3), usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data as unknown as GPUAllowSharedBufferSource); return b; };
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });
    const white = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: white }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
    const SLOT = 256, frames = N * N;
    const ubuf = device.createBuffer({ size: SLOT * frames * parts.length, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'impostorBakeU' });
    const gp = parts.map((p, pi) => {
      const g = p.geometry, vc = g.vertexCount, colors = g.colors ?? new Uint8Array(vc * 4).fill(255);
      const m = p.material;
      const tex = m.map ? m.map.view : white.createView();
      return {
        g, count: g.indices.length,
        pos: buf(g.positions, GPUBufferUsage.VERTEX), nrm: buf(g.normals, GPUBufferUsage.VERTEX), uv: buf(g.uvs.length >= vc * 2 ? g.uvs : new Float32Array(vc * 2), GPUBufferUsage.VERTEX), col: buf(colors, GPUBufferUsage.VERTEX),
        idx: buf(g.indices, GPUBufferUsage.INDEX), cutoff: m.alphaCutoff > 0 ? m.alphaCutoff : 0.5, hasTex: m.map ? 1 : 0, color: hexToLinear(m.color),
        bg: device.createBindGroup({ layout: bakeBGL, entries: [{ binding: 0, resource: { buffer: ubuf, size: 96 } }, { binding: 1, resource: tex }, { binding: 2, resource: sampler }] }),
        slot0: pi * frames,
      };
    });
    // one orthographic camera per frame: it looks at the centre from direction d (towards the camera), 2 radii away; depth 0 = nearest .. 1 = furthest of the sphere
    const dirs: V3[] = [];
    const u = new Float32Array(24);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const d = octDecode([i / (N - 1), j / (N - 1)]);
      dirs.push(d);
      const R = viewRight(d), U = cross(d, R), r = radius;
      // column-major: x' = dot(R, p - c) / r, y' = dot(U, p - c) / r, z' = (r - dot(d, p - c)) / (2r)
      u.set([R[0] / r, U[0] / r, -d[0] / (2 * r), 0, R[1] / r, U[1] / r, -d[1] / (2 * r), 0, R[2] / r, U[2] / r, -d[2] / (2 * r), 0,
        -dot(R, centre) / r, -dot(U, centre) / r, (r + dot(d, centre)) / (2 * r), 1], 0);
      for (let pi = 0; pi < parts.length; pi++) {
        u[16] = gp[pi].cutoff; u[17] = gp[pi].hasTex; u[18] = 0; u[19] = 0;
        u.set(gp[pi].color, 20);
        device.queue.writeBuffer(ubuf, (pi * frames + j * N + i) * SLOT, u);
      }
    }
    const enc = device.createCommandEncoder({ label: 'impostorBake' });
    const pass = enc.beginRenderPass({
      colorAttachments: [
        { view: atlas.albedo.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        { view: atlas.normal.createView(), clearValue: { r: 0.5, g: 0.5, b: 1, a: 0 }, loadOp: 'clear', storeOp: 'store' },
      ],
      depthStencilAttachment: { view: depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    pass.setPipeline(bake);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      pass.setViewport(i * T, j * T, T, T, 0, 1);
      pass.setScissorRect(i * T, j * T, T, T);
      for (let pi = 0; pi < parts.length; pi++) {
        const p = gp[pi];
        pass.setBindGroup(0, p.bg, [(pi * frames + j * N + i) * SLOT]);
        pass.setVertexBuffer(0, p.pos); pass.setVertexBuffer(1, p.nrm); pass.setVertexBuffer(2, p.uv); pass.setVertexBuffer(3, p.col);
        pass.setIndexBuffer(p.idx, 'uint32');
        pass.drawIndexed(p.count);
      }
    }
    pass.end();
    device.queue.submit([enc.finish()]);
    void device.queue.onSubmittedWorkDone().then(() => { depth.destroy(); ubuf.destroy(); white.destroy(); for (const p of gp) { p.pos.destroy(); p.nrm.destroy(); p.uv.destroy(); p.col.destroy(); p.idx.destroy(); } });
    return atlas;
  }

  dispose() { this.albedo.destroy(); this.normal.destroy(); }
}

/** A run of switched-off candidates (variant -1 in the w of the first vec4... see `killCandidates`), reused for every kill. */
const DEAD_RUN = 4096;
let DEAD: Float32Array | null = null;
function deadData(): Float32Array { if (!DEAD) { DEAD = new Float32Array(DEAD_RUN * 16); for (let i = 0; i < DEAD_RUN; i++) DEAD[i * 16 + 3] = -1; } return DEAD; }
/** Merge touching ranges (sorted by start) into runs. */
export function mergeRanges(r: [number, number][]): [number, number][] {
  const s = r.filter((x) => x[1] > 0).sort((a, b) => a[0] - b[0]), out: [number, number][] = [];
  for (const [st, n] of s) { const l = out[out.length - 1]; if (l && l[0] + l[1] >= st) l[1] = Math.max(l[1], st + n - l[0]); else out.push([st, n]); }
  return out;
}
/** Switch off ranges (merged first, so a window of cells that left together is a few writes, not one per cell). */
export function killRunsOn(device: GPUDevice, buffer: GPUBuffer, ranges: [number, number][]): void {
  const d = deadData();
  for (const [st, n] of mergeRanges(ranges)) for (let o = 0; o < n; o += DEAD_RUN) { const k = Math.min(DEAD_RUN, n - o); device.queue.writeBuffer(buffer, (st + o) * 64, d as unknown as GPUAllowSharedBufferSource, 0, k * 16); }
}
/**
 * Compact on the GPU: copy only the live ranges (sorted by start) into a new buffer, one copy per run of touching ranges. Returns the new buffer and where each range now starts.
 * No candidate goes through the CPU again, so squeezing out the dead ones costs a fraction of a millisecond instead of re-uploading everything.
 */
export function compactOn(device: GPUDevice, old: GPUBuffer, cap: number, make: (cap: number) => GPUBuffer, ranges: [number, number][]): { buffer: GPUBuffer; starts: number[]; count: number } {
  const nb = make(cap), enc = device.createCommandEncoder(), starts: number[] = [];
  let at = 0, runStart = -1, runEnd = -1, runAt = 0;
  const flush = () => { if (runStart >= 0) enc.copyBufferToBuffer(old, runStart * 64, nb, runAt * 64, (runEnd - runStart) * 64); };
  for (const [st, n] of ranges) {
    if (n === 0) { starts.push(at); continue; }
    if (runStart >= 0 && st === runEnd) { starts.push(runAt + (st - runStart)); runEnd = st + n; at += n; continue; }
    flush(); runStart = st; runEnd = st + n; runAt = at; starts.push(at); at += n;
  }
  flush();
  device.queue.submit([enc.finish()]);
  old.destroy();
  return { buffer: nb, starts, count: at };
}

/** A list of instances of one plant, drawn as quads. `data` holds 16 floats per instance (the model matrix columns, xyz in each, the cross-fade window in the w of the first two: see impostor.wgsl). */
export class ImpostorBatch {
  readonly data: Float32Array;
  count = 0;
  /** Set when `data` changed: the next draw uploads it (it is not sent again every frame). */
  dirty = true;
  private inst: GPUBuffer;
  private params: GPUBuffer;
  private sampler: GPUSampler;
  private bg?: { cam: GPUBuffer; group: GPUBindGroup };
  /** GPU placement state (see `enableGpu`). */
  private g?: { cand: GPUBuffer; candCap: number; args: GPUBuffer; slot: number; group?: GPUBindGroup; count: number; instCap: number };
  private scratch = new Float32Array(48);
  /** True when the GPU decides which plants are drawn (`enableGpu`): `data` / `count` are not used then. */
  get gpuPlaced(): boolean { return !!this.g; }
  /** The views are picked per pixel with noise that temporal anti-aliasing averages out: the renderer warns once when `taa` is off. */
  readonly needsTaa = true;
  /** How many plants there are to draw (with GPU placement: candidates, not the visible ones). */
  get size(): number { return this.g ? this.g.count : this.count; }

  constructor(private device: GPUDevice, readonly atlas: ImpostorAtlas, readonly capacity: number) {
    this.data = new Float32Array(capacity * 16);
    this.inst = device.createBuffer({ label: 'impostorInstances', size: Math.max(64, capacity * 64), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.params = device.createBuffer({ label: 'impostorParams', size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.params, 0, new Float32Array([atlas.centre[0], atlas.centre[1], atlas.centre[2], atlas.radius, atlas.frames, 1 / atlas.frames, atlas.tile, 0]));
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  }

  /**
   * GPU PLACEMENT: instead of the CPU filling `data` every time the camera moves, the candidates (16 floats each: position + variant, then the three basis axes with the width and height
   * scale) live in a GPU buffer and a compute pass (`impostor_cull.wgsl`) picks the visible ones every frame and counts them into an indirect draw. Call `setCandidates` when the set
   * changes and `setCull` every frame with the camera; `FluidRenderer` runs `prepare` before the scene pass.
   */
  enableGpu(candidateCapacity = 1024): void {
    if (this.g) return;
    const cap = Math.max(64, candidateCapacity);
    this.inst.destroy();
    this.inst = this.device.createBuffer({ label: 'impostorInstances', size: Math.max(this.capacity, 131072) * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.g = {
      cand: this.makeCand(cap), candCap: cap, count: 0, instCap: Math.max(this.capacity, 131072),
      args: this.device.createBuffer({ label: 'impostorArgs', size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST }),
      slot: cullPool(this.device).alloc(),
    };
    this.device.queue.writeBuffer(this.g.args, 0, new Uint32Array([6, 0, 0, 0]));          // the vertex count, once; the compute pass only counts the instances
  }
  private makeCand(cap: number): GPUBuffer { return this.device.createBuffer({ label: 'impostorCandidates', size: cap * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }); }
  /** Candidates in use (including dead ones not yet compacted away). */
  get candidatesUsed(): number { return this.g ? this.g.count : 0; }
  /** Forget every candidate (the next `appendCandidates` starts at 0). */
  resetCandidates(): void { if (this.g) this.g.count = 0; }
  /** Add `n` candidates (n x 16 floats) at the end and return where they start. Only these bytes are uploaded; the buffer doubles when it is full. */
  appendCandidates(data: Float32Array, n: number): number {
    const g = this.g!, start = g.count;
    if (n === 0) return start;
    if (start + n > g.candCap) {
      const cap = Math.max(65536, (start + n) * 2), nb = this.makeCand(cap);
      if (start > 0) { const enc = this.device.createCommandEncoder(); enc.copyBufferToBuffer(g.cand, 0, nb, 0, start * 64); this.device.queue.submit([enc.finish()]); }
      g.cand.destroy(); g.cand = nb; g.candCap = cap; g.group = undefined;
    }
    this.device.queue.writeBuffer(g.cand, start * 64, data as unknown as GPUAllowSharedBufferSource, 0, n * 16);
    g.count = start + n;
    return start;
  }
  /** Switch off the candidates [start, start + n) (a cell that left range): their variant becomes -1, the compute pass skips them. */
  killCandidates(start: number, n: number): void {
    if (!this.g || n === 0) return;
    const z = new Float32Array(n * 16);
    for (let i = 0; i < n; i++) z[i * 16 + 3] = -1;
    this.device.queue.writeBuffer(this.g.cand, start * 64, z);
  }
  /** Switch off several ranges at once (touching ones are written together). */
  killRanges(r: [number, number][]): void { if (this.g) killRunsOn(this.device, this.g.cand, r); }
  /** Squeeze out the dead candidates on the GPU: `ranges` (sorted by start) are the live ones; returns where each now starts. */
  compact(ranges: [number, number][]): number[] {
    const g = this.g!, c = compactOn(this.device, g.cand, g.candCap, (cap) => this.makeCand(cap), ranges);
    g.cand = c.buffer; g.count = c.count; g.group = undefined;
    return c.starts;
  }
  /** Replace the whole candidate list (`count` x 16 floats). */
  setCandidates(data: Float32Array, count: number): void { this.resetCandidates(); this.appendCandidates(data, count); }
  /** Every frame: the camera (x, z), the frustum planes (6 x [nx, ny, nz, d] or null), the radius band, the edge fades, which variant this batch is, a plant's bounding radius at scale 1, the quality. */
  setCull(x: number, z: number, planes: ArrayLike<number> | null, inner: number, outer: number, edgeFade: number, innerFade: number, variant: number, radius: number, quality: number,
    lod?: { from: number; fade: number; bias: number; effMin: number; effMax: number }, clear?: ArrayLike<number>): void {
    const g = this.g!, u = this.scratch;
    u.fill(0);
    u[0] = x; u[1] = z;
    for (let k = 0; k < 6; k++) for (let j = 0; j < 4; j++) u[4 + k * 4 + j] = planes ? planes[k * 4 + j] : (j === 3 ? 1 : 0);
    u.set([inner, outer, edgeFade, innerFade, variant, g.count, radius, quality], 28);
    if (lod) u.set([1, lod.from, lod.fade, lod.bias, lod.effMin, lod.effMax, 0, 0], 36);
    if (clear) { u[2] = clear[4]; u[44] = clear[0]; u[45] = clear[1]; u[46] = clear[2]; u[47] = clear[3]; }
    cullPool(this.device).write(g.slot, u);
  }
  /** The compute pass that chooses the visible plants (run before the scene pass reads them). */
  prepare(encoder: GPUCommandEncoder): void {
    const g = this.g;
    if (!g || g.count === 0) return;
    const cp = cullPipe(this.device);
    if (!g.group) {
      g.group = this.device.createBindGroup({ layout: cp.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: cullPool(this.device).buf, offset: g.slot * 256, size: 192 } }, { binding: 1, resource: { buffer: g.cand } },
        { binding: 2, resource: { buffer: this.inst } }, { binding: 3, resource: { buffer: g.args } },
      ] });
    }
    cullPool(this.device).flush();
    encoder.clearBuffer(g.args, 4, 4);                                                       // the instance count back to 0
    const pass = encoder.beginComputePass({ label: 'impostorCull' });
    pass.setPipeline(cp);
    pass.setBindGroup(0, g.group);
    pass.dispatchWorkgroups(Math.ceil(g.count / 64));
    pass.end();
  }

  /** Draw into the scene pass (colour + linear depth, depth32float): `FluidRenderer.impostors` calls this. */
  draw(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap): void {
    if (this.g ? this.g.count === 0 : this.count === 0) return;
    const { draw } = pipes(this.device);
    if (!this.bg || this.bg.cam !== camBuf) {
      this.bg = {
        cam: camBuf,
        group: this.device.createBindGroup({
          layout: draw.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: camBuf } },
            { binding: 1, resource: { buffer: this.inst } },
            { binding: 2, resource: this.atlas.albedo.createView() },
            { binding: 3, resource: this.atlas.normal.createView() },
            { binding: 4, resource: this.sampler },
            { binding: 5, resource: { buffer: this.params } },
          ],
        }),
      };
    }
    if (!this.g && this.dirty) { this.device.queue.writeBuffer(this.inst, 0, this.data as unknown as GPUAllowSharedBufferSource, 0, this.count * 16); this.dirty = false; }
    pass.setPipeline(draw);
    pass.setBindGroup(0, this.bg.group);
    pass.setBindGroup(1, shadows.bindGroup(draw));
    if (this.g) pass.drawIndirect(this.g.args, 0); else pass.draw(6, this.count);
  }
}

/**
 * GPU-DRIVEN MESH INSTANCES for a plant field (grass, rocks, bushes: anything drawn as instanced meshes): the candidates of every loaded cell live in GPU buffers (one per variant) and a compute pass
 * (`impostor_cull.wgsl`, mode 2) picks, every frame, the ones that are in range and in view, decides each one's level of detail by its apparent distance (with the dither cross-fade window between
 * two levels) and writes the instances straight into the buffer each mesh draws from; the instance count is counted on the GPU and the draw is `drawIndexedIndirect`. The CPU only streams cells
 * (making the candidates) and uploads a cell's candidates once, when it comes into range. `FoliageOptions.gpu` turns it on. Browser only (WebGPU). @experimental
 */
import type { InstancedMesh } from '../render/sceneMesh';
import { cullPipe, cullPool, killRunsOn, compactOn } from './impostor';

/** A growing GPU list of candidates (16 floats each) that new cells are appended to and old cells are switched off in (variant -1). */
export class CandidateBuffer {
  buffer: GPUBuffer;
  private cap: number;
  private used = 0;
  /** Changes when the buffer is replaced (a bind group made with the old one is stale). */
  version = 0;
  constructor(private device: GPUDevice, cap = 4096) {
    this.cap = cap;
    this.buffer = this.make(cap);
  }
  private make(cap: number): GPUBuffer { return this.device.createBuffer({ label: 'gpuCandidates', size: cap * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }); }
  get candidatesUsed(): number { return this.used; }
  resetCandidates(): void { this.used = 0; }
  appendCandidates(data: Float32Array, n: number): number {
    const start = this.used;
    if (n === 0) return start;
    if (start + n > this.cap) {
      const cap = Math.max(16384, (start + n) * 2), nb = this.make(cap);
      if (start > 0) { const enc = this.device.createCommandEncoder(); enc.copyBufferToBuffer(this.buffer, 0, nb, 0, start * 64); this.device.queue.submit([enc.finish()]); }
      this.buffer.destroy(); this.buffer = nb; this.cap = cap; this.version++;
    }
    this.device.queue.writeBuffer(this.buffer, start * 64, data as unknown as GPUAllowSharedBufferSource, 0, n * 16);
    this.used = start + n;
    return start;
  }
  killCandidates(start: number, n: number): void {
    if (n === 0) return;
    const z = new Float32Array(n * 16);
    for (let i = 0; i < n; i++) z[i * 16 + 3] = -1;
    this.device.queue.writeBuffer(this.buffer, start * 64, z);
  }
  /** Switch off several ranges at once (touching ones are written together). */
  killRanges(r: [number, number][]): void { killRunsOn(this.device, this.buffer, r); }
  /** Squeeze out the dead candidates on the GPU: `ranges` (sorted by start) are the live ones; returns where each now starts. */
  compact(ranges: [number, number][]): number[] {
    const c = compactOn(this.device, this.buffer, this.cap, (cap) => this.make(cap), ranges);
    this.buffer = c.buffer; this.used = c.count; this.version++;
    return c.starts;
  }
}

interface Group {
  variant: number; cap: number; out: GPUBuffer; counter: GPUBuffer; slot: number;
  parts: InstancedMesh[]; partArgs: GPUBuffer[];
  bind?: GPUBindGroup; bindVersion: number;
}

export class GpuInstancePlacer {
  /** One candidate list per variant. */
  readonly cands: CandidateBuffer[];
  private groups: Group[] = [];
  private scratch = new Float32Array(48);
  constructor(private device: GPUDevice, variants: number) {
    this.cands = Array.from({ length: variants }, () => new CandidateBuffer(device));
  }
  /** A level of detail of a variant: its meshes (the parts that share one instance list) and how many instances the list can hold. Returns its index for `setCull`. */
  addGroup(variant: number, parts: InstancedMesh[], cap: number): number {
    const out = this.device.createBuffer({ label: 'gpuInstances', size: Math.max(256, cap * 128), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const counter = this.device.createBuffer({ label: 'gpuInstanceCount', size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const slot = cullPool(this.device).alloc();
    this.device.queue.writeBuffer(counter, 0, new Uint32Array([6, 0, 0, 0]));
    const partArgs = parts.map((m) => {
      const a = this.device.createBuffer({ label: 'gpuDrawArgs', size: 20, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(a, 0, new Uint32Array([m.geometry.indexCount, 0, 0, 0, 0]));
      m.gpu = { buffer: out, args: a };
      return a;
    });
    this.groups.push({ variant, cap, out, counter, slot, parts, partArgs, bindVersion: -1 });
    return this.groups.length - 1;
  }
  /** Every frame, per group: the camera, the frustum planes (or null), the radius band, the edge fades, the plant's bounding radius at scale 1, the quality and the LOD switches (`below`: the apparent distance where the level below hands over to this one, 0 = none; `above`: where this hands over to the next, 0 = none). */
  setCull(g: number, x: number, z: number, planes: ArrayLike<number> | null, inner: number, outer: number, edgeFade: number, innerFade: number, radius: number, quality: number,
    below: number, above: number, fade: number, bias: number, clear?: ArrayLike<number>): void {
    const gr = this.groups[g], u = this.scratch;
    u.fill(0);
    u[0] = x; u[1] = z;
    for (let k = 0; k < 6; k++) for (let j = 0; j < 4; j++) u[4 + k * 4 + j] = planes ? planes[k * 4 + j] : (j === 3 ? 1 : 0);
    u.set([inner, outer, edgeFade, innerFade, gr.variant, this.cands[gr.variant].candidatesUsed, radius, quality, 2, below, above, fade, bias, gr.cap, 0, 0], 28);
    if (clear) { u[2] = clear[4]; u[44] = clear[0]; u[45] = clear[1]; u[46] = clear[2]; u[47] = clear[3]; }
    cullPool(this.device).write(gr.slot, u);
  }
  /** Registered in `SceneRenderer.impostors`: it draws nothing itself, its `prepare` runs the compute passes before the scene pass. */
  draw(): void { /* the meshes draw themselves */ }
  prepare(encoder: GPUCommandEncoder): void {
    const cp = cullPipe(this.device);
    cullPool(this.device).flush();
    for (const g of this.groups) {
      const cb = this.cands[g.variant];
      if (cb.candidatesUsed === 0) {
        for (const a of g.partArgs) encoder.clearBuffer(a, 4, 4);
        continue;
      }
      if (!g.bind || g.bindVersion !== cb.version) {
        g.bind = this.device.createBindGroup({ layout: cp.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: cullPool(this.device).buf, offset: g.slot * 256, size: 192 } }, { binding: 1, resource: { buffer: cb.buffer } },
          { binding: 2, resource: { buffer: g.out } }, { binding: 3, resource: { buffer: g.counter } },
        ] });
        g.bindVersion = cb.version;
      }
      encoder.clearBuffer(g.counter, 4, 4);
      const pass = encoder.beginComputePass({ label: 'meshCull' });
      pass.setPipeline(cp);
      pass.setBindGroup(0, g.bind);
      pass.dispatchWorkgroups(Math.ceil(cb.candidatesUsed / 64));
      pass.end();
      for (const a of g.partArgs) encoder.copyBufferToBuffer(g.counter, 4, a, 4, 4);       // the counted instances become every part's instance count
    }
  }
}

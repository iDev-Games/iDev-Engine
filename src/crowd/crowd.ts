import commonWgsl from '../shaders/common.wgsl?raw';
import { readBuffer } from '../core/readback';
import fluidCommonWgsl from '../shaders/fluid_common.wgsl?raw';
import noiseWgsl from '../shaders/noise.wgsl?raw';
import pbrWgsl from '../shaders/pbr.wgsl?raw';
import shadowWgsl from '../shaders/shadow.wgsl?raw';
import poseWgsl from '../shaders/crowd_pose.wgsl?raw';
import orderWgsl from '../shaders/crowd_order.wgsl?raw';
import updateWgsl from '../shaders/crowd_update.wgsl?raw';
import terrainHeightWgsl from '../shaders/terrain_height.wgsl?raw';
import type { TerrainGpu } from '../physics/terrainGpu';
import type { FlowField } from './navigation';
import type { Terrain } from '../render/terrain';
import neighboursWgsl from '../shaders/grid_neighbors.wgsl?raw';
import cullWgsl from '../shaders/crowd_cull.wgsl?raw';
import meshWgsl from '../shaders/crowd_mesh.wgsl?raw';
import crowdShadowWgsl from '../shaders/crowd_shadow.wgsl?raw';
import { buildModel, VERTEX_STRIDE, type BuiltModel, type ModelDef } from '../modeling/model';
import { packClips, MAX_CLIPS, MAX_JOINTS, type ClipDef } from '../animation/clips';
import type { ParticleWorld } from '../physics/particles';
import type { ShadowMap } from '../render/shadows';
import { CrowdRagdolls } from './ragdolls';
import { warnOnce } from '../core/warn';
import { HUMAN_JOINTS } from '../modeling/humanoid';

/** Soldier states (shared with crowd_update.wgsl). */
export const STATE = { march: 0, fight: 1, dead: 2, preview: 3, hold: 4 } as const;
/** Ragdolled soldiers keep `STATE.dead` (so guns, the census and the fall logic need no changes) and carry clipA >= this marker. */
export const RAGDOLL_MARK = 100;

export interface SoldierInit {
  x: number; z: number;
  /** Height of the feet (e.g. on a wall top). Default 0 = ground. */
  y?: number;
  heading?: number;
  team?: number;
  /** March target; defaults to the spawn point (soldier stands still and fights). */
  tx?: number; tz?: number;
  state?: number;
  /** Clip id to show (preview) or start in. */
  clip?: number;
  scale?: number;
  speedMul?: number;
  phase?: number;
}

const SOLDIER_FLOATS = 16; // 64 bytes, must match `Soldier` in the crowd shaders

/** Frustum planes (normals pointing inwards) from a column-major view-projection matrix, WebGPU depth 0..1. */
function frustumPlanes(m: Float32Array): Float32Array {
  const row = (i: number): number[] => [m[i], m[4 + i], m[8 + i], m[12 + i]];
  const r0 = row(0), r1 = row(1), r2 = row(2), r3 = row(3);
  const add = (a: number[], b: number[], s: number) => a.map((v, i) => v + s * b[i]);
  const planes = [add(r3, r0, 1), add(r3, r0, -1), add(r3, r1, 1), add(r3, r1, -1), r2, add(r3, r2, -1)];
  const out = new Float32Array(24);
  planes.forEach((p, k) => {
    const l = Math.hypot(p[0], p[1], p[2]) || 1;
    out.set([p[0] / l, p[1] / l, p[2] / l, p[3] / l], k * 4);
  });
  return out;
}

/**
 * One army of identical-model soldiers, entirely GPU-resident: state buffer, pose evaluation, behaviour update,
 * culling + level-of-detail selection and indirect instanced drawing. Each unit has two meshes on one skeleton:
 * LOD 0 (detailed, near the camera) and LOD 1 (cheap, far). The CPU only spawns soldiers and issues a few tiny
 * dispatches per frame.
 */
export class Crowd {
  /** [detailed, cheap] meshes on the same skeleton. */
  readonly models: [BuiltModel, BuiltModel, BuiltModel];
  get model(): BuiltModel { return this.models[0]; }
  count = 0;
  /** Footprint of the structure the army attacks (x0, x1, z0, z1). */
  castle: [number, number, number, number] = [0, 0, 0, 0];
  walkSpeed = 3.2;
  runSpeed = 6.0;
  /** Beyond this distance to the target they run instead of walk. */
  runDistance = 30;
  /** Debris must be at least this fast (cells/s) to kill a soldier, and within this radius. */
  hitSpeed = 16;
  hitRadius = 2.3;
  /** Soldiers nearer than this use the detailed mesh; farther than `maxDistance` they are not drawn at all. */
  lodDistance = 75;
  /** Beyond this distance (cells) soldiers use the very cheap third mesh (about 100 triangles) and cast no shadow (default 120). */
  farDistance = 120;
  maxDistance = 1200;
  /** Re-pose the skeletons every N frames (default 1; `engine.budget` raises it under load, animation then lags a frame). */
  poseEvery = 1;
  private poseFrame = 0;
  /** Extra frustum margin so soldiers just off-screen still cast shadows into view. */
  cullMargin = 30;
  /** Soldiers killed by flying debris or by losing the masonry under their feet become GPU ragdolls (needs the human skeleton). */
  autoRagdoll = true;
  /** The GPU ragdolls of this crowd (null for non-human models such as trees). */
  ragdolls: CrowdRagdolls | null = null;

  /** What a soldier does on reaching its target: 'fight' (swing at `castle`, the default) or 'hold' (stand idle, as units under orders do). */
  arrive: 'fight' | 'hold' = 'fight';
  private orderPipe?: GPUComputePipeline;

  /**
   * ORDERS: send these living soldiers (numbers in the order of `spawn`) marching to new places: `targets[i]` = (x, z) for `indices[i]`, or one place for all
   * (use `formation()` to spread them). Dead soldiers ignore it. They walk (run when far) and follow the flow field if one is set; `arrive` says what they do there.
   * @experimental
   */
  order(indices: ArrayLike<number>, targets: readonly (readonly [number, number])[] | readonly [number, number]): void {
    if (this.disposed) return;
    const one = typeof targets[0] === 'number' ? targets as readonly [number, number] : null;
    const list: number[][] = [];
    for (let i = 0; i < indices.length; i++) {
      const at = one ?? (targets as readonly (readonly [number, number])[])[i];
      if (at && indices[i] >= 0 && indices[i] < this.count) list.push([indices[i], at[0], at[1]]);
    }
    if (!list.length) return;
    const d = this.device, data = new ArrayBuffer(list.length * 16), u = new Uint32Array(data), f = new Float32Array(data);
    list.forEach(([i, x, z], k) => { u[k * 4] = i; f[k * 4 + 1] = x; f[k * 4 + 2] = z; u[k * 4 + 3] = list.length; });
    const buf = d.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'crowdOrders' });
    d.queue.writeBuffer(buf, 0, data);
    this.orderPipe ??= d.createComputePipeline({ label: 'crowdOrder', layout: 'auto', compute: { module: d.createShaderModule({ label: 'crowdOrder', code: orderWgsl }), entryPoint: 'main' } });
    const enc = d.createCommandEncoder(), pass = enc.beginComputePass({ label: 'crowdOrder' });
    pass.setPipeline(this.orderPipe);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.orderPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.soldiers } }, { binding: 1, resource: { buffer: buf } }] }));
    pass.dispatchWorkgroups(Math.ceil(list.length / 64));
    pass.end();
    d.queue.submit([enc.finish()]);
    buf.destroy();
  }

  /**
   * Where the soldiers are now (read back from the GPU: a frame or two old when it arrives, so ask a few times a second, not every frame), in the order of `spawn`:
   * for selecting them, camera focus, win conditions. Empty after `dispose`. @experimental
   */
  async read(): Promise<{ x: number; y: number; z: number; heading: number; team: number; dead: boolean; moving: boolean }[]> {
    const n = this.count;
    if (this.disposed || n === 0) return [];
    const size = n * SOLDIER_FLOATS * 4, staging = this.device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST, label: 'crowdRead' });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.soldiers, 0, staging, 0, size);
    this.device.queue.submit([enc.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const bytes = staging.getMappedRange().slice(0), f = new Float32Array(bytes), u = new Uint32Array(bytes);
    staging.destroy();
    return Array.from({ length: n }, (_, i) => { const o = i * SOLDIER_FLOATS; return { x: f[o], y: f[o + 1], z: f[o + 2], heading: f[o + 3], team: u[o + 7], dead: u[o + 6] === STATE.dead, moving: u[o + 6] === STATE.march }; });
  }

  /** Ragdoll slots to allocate (memory: 750 bytes each; default 4096). Set with `Crowd.create(..., { ragdollSlots })`. */
  ragdollSlots = 4096;

  private soldiers: GPUBuffer;
  private jointMats: GPUBuffer;
  private vertexBufs: GPUBuffer[] = [];
  private skinBufs: GPUBuffer[] = [];
  private pivotBuf!: GPUBuffer;
  private indexBufs: GPUBuffer[] = [];
  private visible: GPUBuffer;
  private args: GPUBuffer;
  private capPad: number;
  private poseMeta: GPUBuffer;
  private updateU: GPUBuffer;
  private cullU: GPUBuffer;
  private pPose!: GPUComputePipeline;
  private pUpdate!: GPUComputePipeline;
  private pCull!: GPUComputePipeline;
  private pMesh!: GPURenderPipeline;
  private pWire?: GPURenderPipeline;
  private meshModule!: GPUShaderModule;
  private meshVertexBuffers!: GPUVertexBufferLayout[];
  /** Draw the mesh edges over the shaded model (a model-inspection aid; the line pipeline is built on first use). */
  wireframe = false;
  private wireIndexBufs: GPUBuffer[] = [];
  private wireCounts: number[] = [];
  private argsWire?: GPUBuffer;
  private pShadow!: GPURenderPipeline;
  private bgPose!: GPUBindGroup;
  private bgUpdate!: GPUBindGroup;
  private freqBuf!: GPUBuffer;
  private terrainGpu!: TerrainGpu;
  private flow: FlowField | null = null;
  private flowVersion = -1;
  private flowTex!: GPUTexture;
  private flowU!: GPUBuffer;
  private bgCull!: GPUBindGroup;
  private bgMesh?: { cam: GPUBuffer; groups: GPUBindGroup[] };
  private bgWire?: { cam: GPUBuffer; groups: GPUBindGroup[] };
  private bgShadow?: { light: GPUBuffer; groups: GPUBindGroup[] };

  private buffers: GPUBuffer[] = [];
  private own(b: GPUBuffer): GPUBuffer { this.buffers.push(b); return b; }
  private disposed = false;
  /** Set by `engine.addCrowd`: takes this crowd out of the engine's list. */
  onDispose: (() => void) | null = null;

  /**
   * Remove the army: it stops updating and drawing at once, and its GPU buffers are freed after the current frame is submitted (so it is safe to call from `onFrame`).
   * The crowd cannot be used again; make a new one with `engine.addCrowd`. Safe to call twice.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.count = 0;
    this.onDispose?.();
    this.onDispose = null;
    queueMicrotask(() => {
      for (const b of this.buffers) b.destroy();
      this.buffers = [];
      this.flowTex.destroy();
      this.ragdolls?.dispose();
      this.ragdolls = null;
    });
  }

  private constructor(
    private device: GPUDevice,
    private world: ParticleWorld,
    detailed: ModelDef,
    cheap: ModelDef,
    private clips: ClipDef[],
    readonly capacity: number,
  ) {
    const cheapBuilt = buildModel(cheap, { weld: true });
    const farBuilt = buildModel(farModel(cheap), { weld: true });
    this.models = [buildModel(detailed, { weld: true }), cheapBuilt, farBuilt.indexCount < cheapBuilt.indexCount ? farBuilt : cheapBuilt];
    if (this.models[0].jointNames.join() !== this.models[1].jointNames.join()) {
      throw new Error(`Crowd: LOD models of "${detailed.name}" must share the same skeleton`);
    }
    const m = this.models[0];
    // Visible lists are bound with a per-LOD offset, which must be 256-byte aligned: pad capacity to 64 soldiers.
    this.capPad = Math.ceil(capacity / 64) * 64;
    const mk = (size: number, usage: number, label: string) => this.own(device.createBuffer({ size: Math.max(16, size), usage, label }));
    const S = GPUBufferUsage.STORAGE;
    this.soldiers = mk(capacity * SOLDIER_FLOATS * 4, S | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'soldiers');
    this.jointMats = mk(capacity * m.jointNames.length * 48, S, 'jointMats');
    this.visible = mk(this.capPad * 3 * 4, S, 'visible');
    this.args = mk(80, S | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'crowdArgs');
    this.poseMeta = mk(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'poseMeta');
    this.updateU = mk(64, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'crowdU');
    this.cullU = mk(144, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'cullU');
    this.flowU = mk(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'flowU');
    this.flowTex = device.createTexture({ size: [1, 1], format: 'rg32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST, label: 'flowOff' });
    for (const mdl of this.models) {
      const vb = mk(mdl.vertices.byteLength, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, 'crowdVertices');
      const ib = mk(mdl.indices.byteLength, GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST, 'crowdIndices');
      device.queue.writeBuffer(vb, 0, mdl.vertices);
      device.queue.writeBuffer(ib, 0, mdl.indices);
      // skinning stream: 2 words per vertex (zeros = rigid), always present so the pipelines have one layout
      const skinData = mdl.skin && mdl.skin.length >= mdl.vertexCount * 2 ? mdl.skin : new Uint32Array(mdl.vertexCount * 2);
      const sb = mk(skinData.byteLength, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, 'crowdSkin');
      device.queue.writeBuffer(sb, 0, skinData as Uint32Array<ArrayBuffer>);
      this.skinBufs.push(sb);
      this.vertexBufs.push(vb);
      this.indexBufs.push(ib);
    }
  }

  static async create(
    device: GPUDevice,
    world: ParticleWorld,
    detailed: ModelDef,
    cheap: ModelDef,
    clips: ClipDef[],
    capacity: number,
    opts: { ragdollSlots?: number } = {},
  ): Promise<Crowd> {
    const c = new Crowd(device, world, detailed, cheap, clips, capacity);
    if (opts.ragdollSlots !== undefined) c.ragdollSlots = opts.ragdollSlots;
    await c.build();
    return c;
  }

  private async build() {
    const d = this.device;
    const m = this.models[0];
    if (m.jointNames.length > MAX_JOINTS) throw new Error('too many joints');
    if (this.clips.length > MAX_CLIPS) throw new Error('too many clips');
    const { table, freqs, keyTable } = packClips(m.jointNames, this.clips);
    const mkStorage = (data: Float32Array<ArrayBuffer>, label: string) => {
      const b = this.own(d.createBuffer({ size: Math.max(16, data.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label }));
      d.queue.writeBuffer(b, 0, data);
      return b;
    };
    const clipBuf = mkStorage(table, 'clipTable');
    const freqBuf = mkStorage(freqs, 'clipFreq');
    const keyBuf = mkStorage(keyTable, 'clipKeys');
    const skelBuf = mkStorage(m.skeleton, 'skeleton');
    // rest-pose world pivot of every joint (skinning moves a vertex between its joints' local frames with it)
    const pv = new Float32Array(m.jointNames.length * 4);
    for (let j = 0; j < m.jointNames.length; j++) { let i = j, x = 0, y = 0, z = 0; while (i >= 0) { x += m.skeleton[i * 4]; y += m.skeleton[i * 4 + 1]; z += m.skeleton[i * 4 + 2]; i = m.skeleton[i * 4 + 3]; } pv.set([x, y, z, 0], j * 4); }
    this.pivotBuf = mkStorage(pv, 'jointPivots');

    const poseMod = d.createShaderModule({ label: 'crowdPose', code: poseWgsl });
    const updMod = d.createShaderModule({ label: 'crowdUpdate', code: commonWgsl + '\n' + neighboursWgsl + '\n' + terrainHeightWgsl + '\n' + updateWgsl });
    const cullMod = d.createShaderModule({ label: 'crowdCull', code: cullWgsl });
    const meshMod = this.meshModule = d.createShaderModule({
      label: 'crowdMesh',
      code: [fluidCommonWgsl, noiseWgsl, pbrWgsl, shadowWgsl, meshWgsl].join('\n'),
    });
    const shadowMod = d.createShaderModule({ label: 'crowdShadow', code: crowdShadowWgsl });
    const vbLayout = (locations: number[]): GPUVertexBufferLayout => ({
      arrayStride: VERTEX_STRIDE,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' as GPUVertexFormat },
        { shaderLocation: 1, offset: 12, format: 'float32x3' as GPUVertexFormat },
        { shaderLocation: 2, offset: 24, format: 'unorm8x4' as GPUVertexFormat },
        { shaderLocation: 3, offset: 28, format: 'uint32' as GPUVertexFormat },
      ].filter((a) => locations.includes(a.shaderLocation)),
    });
    const skinLayout: GPUVertexBufferLayout = { arrayStride: 8, attributes: [{ shaderLocation: 4, offset: 0, format: 'uint32x2' as GPUVertexFormat }] };
    this.meshVertexBuffers = [vbLayout([0, 1, 2, 3]), skinLayout];
    [this.pPose, this.pUpdate, this.pCull, this.pMesh, this.pShadow] = await Promise.all([
      d.createComputePipelineAsync({ label: 'crowdPose', layout: 'auto', compute: { module: poseMod, entryPoint: 'main' } }),
      d.createComputePipelineAsync({ label: 'crowdUpdate', layout: 'auto', compute: { module: updMod, entryPoint: 'main' } }),
      d.createComputePipelineAsync({ label: 'crowdCull', layout: 'auto', compute: { module: cullMod, entryPoint: 'main' } }),
      d.createRenderPipelineAsync({
        label: 'crowdMesh',
        layout: 'auto',
        vertex: { module: meshMod, entryPoint: 'vs', constants: { JOINTS: m.jointNames.length }, buffers: [vbLayout([0, 1, 2, 3]), skinLayout] },
        fragment: { module: meshMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }, { format: 'r32float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'back' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      d.createRenderPipelineAsync({
        label: 'crowdShadow',
        layout: 'auto',
        vertex: { module: shadowMod, entryPoint: 'vs', constants: { JOINTS: m.jointNames.length }, buffers: [vbLayout([0, 3]), skinLayout] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 },
      }),
    ]);

    this.terrainGpu = this.world.terrainGpu;
    if (m.jointNames.join() === HUMAN_JOINTS.map((j) => j.name).join()) {
      this.ragdolls = await CrowdRagdolls.create(d, this.soldiers, this.jointMats, m.jointNames.length, Math.min(this.capacity, this.ragdollSlots), this.terrainGpu);
    }
    const entries = (bufs: GPUBuffer[], start = 0) => bufs.map((buffer, i) => ({ binding: start + i, resource: { buffer } }));
    this.bgPose = d.createBindGroup({
      layout: this.pPose.getBindGroupLayout(0),
      entries: entries([this.poseMeta, this.soldiers, clipBuf, skelBuf, this.jointMats, keyBuf]),
    });
    this.freqBuf = freqBuf;
    this.makeUpdateBindGroup();
    this.bgCull = d.createBindGroup({
      layout: this.pCull.getBindGroupLayout(0),
      entries: entries([this.cullU, this.soldiers, this.visible, this.args]),
    });
  }

  private makeUpdateBindGroup() {
    const g = this.world.gridBuffers;
    const bufs = [this.soldiers, g.offsets, g.sortedPos, g.sortedVel, this.updateU, this.freqBuf];
    this.bgUpdate = this.device.createBindGroup({
      layout: this.pUpdate.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: g.params } },
        ...bufs.map((buffer, i) => ({ binding: 1 + i, resource: { buffer } })),
        { binding: 7, resource: { buffer: this.terrainGpu.uniform } },
        { binding: 8, resource: this.terrainGpu.view },
        { binding: 9, resource: { buffer: this.flowU } },
        { binding: 10, resource: this.flowTex.createView() },
      ],
    });
  }

  /**
   * Make soldiers and GPU ragdolls stand on (and fall onto) a terrain instead of the flat floor y = 0. The engine calls this for you in
   * `engine.addTerrain` and whenever you `terrain.refresh()`; pass null to go back to the flat floor. @experimental
   */
  setTerrain(t: Terrain | null) {
    const replaced = this.world.setTerrain(t);       // the TerrainGpu is shared by the whole world (particles, rigid chunks, crowds)
    if (replaced) this.terrainBuffersReplaced();
  }

  /** The shared terrain height buffer was re-allocated: rebuild the bind groups that point at it. */
  terrainBuffersReplaced() { this.makeUpdateBindGroup(); this.ragdolls?.rebuildBindGroup(); }

  /** Replace the army with these soldiers (all on the GPU afterwards). */
  spawn(list: SoldierInit[]) {
    if (this.disposed) return;
    const n = Math.min(list.length, this.capacity);
    this.count = n;
    const buf = new ArrayBuffer(Math.max(1, n) * SOLDIER_FLOATS * 4);
    const f = new Float32Array(buf);
    const u = new Uint32Array(buf);
    for (let i = 0; i < n; i++) {
      const s = list[i];
      const o = i * SOLDIER_FLOATS;
      f[o] = s.x; f[o + 1] = s.y ?? 0; f[o + 2] = s.z; f[o + 3] = s.heading ?? 0;
      f[o + 4] = 0; f[o + 5] = s.phase ?? Math.random(); u[o + 6] = s.state ?? STATE.march; u[o + 7] = s.team ?? 0;
      f[o + 8] = 0; u[o + 9] = s.clip ?? 1; u[o + 10] = s.clip ?? 1; f[o + 11] = s.scale ?? 1;
      f[o + 12] = s.tx ?? s.x; f[o + 13] = s.tz ?? s.z; f[o + 14] = s.speedMul ?? 1; f[o + 15] = 0;
    }
    this.device.queue.writeBuffer(this.soldiers, 0, buf);
    this.ragdolls?.reset();
    this.device.queue.writeBuffer(this.poseMeta, 0, new Uint32Array([n, this.model.jointNames.length, 0, 0]));
  }

  /**
   * Make marching soldiers follow a navigation flow field (`FlowField`, see crowd/navigation.ts) instead of walking straight at their target,
   * so they route around walls, cliffs and buildings. Pass `null` to go back to straight lines. Re-`solve()` the field after changing it: the
   * new directions are uploaded automatically. Soldiers walk straight to their own target once they are within 3 cells of it, so set their
   * targets at (or near) the field's goal. @experimental
   */
  setFlowField(field: FlowField | null) {
    this.flow = field;
    this.flowVersion = -1;
    this.uploadFlow();
  }
  private uploadFlow() {
    const f = this.flow;
    this.flowTex.destroy();
    if (!f) {
      this.flowTex = this.device.createTexture({ size: [1, 1], format: 'rg32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST, label: 'flowOff' });
      this.device.queue.writeBuffer(this.flowU, 0, new Float32Array([0, 0, 1, 0]));
    } else {
      this.flowTex = this.device.createTexture({ size: [f.n, f.n], format: 'rg32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST, label: 'flow' });
      this.device.queue.writeTexture({ texture: this.flowTex }, f.dir as unknown as GPUAllowSharedBufferSource, { bytesPerRow: f.n * 8 }, [f.n, f.n]);
      this.device.queue.writeBuffer(this.flowU, 0, new Float32Array([f.origin[0], f.origin[1], 1 / f.cell, f.n]));
      this.flowVersion = f.version;
    }
    this.makeUpdateBindGroup();
  }

  /** Behaviour step (march / fight / die). `simDt` is simulated seconds this frame. */
  update(encoder: GPUCommandEncoder, simDt: number, time: number) {
    if (this.count === 0) return;
    if (this.flow && this.flow.version !== this.flowVersion) this.uploadFlow();      // the field was solved again
    const buf = new ArrayBuffer(64);
    const f = new Float32Array(buf);
    const u = new Uint32Array(buf);
    f[0] = simDt; f[1] = time; u[2] = this.count; f[3] = this.hitSpeed;
    f.set(this.castle, 4);
    f.set([this.walkSpeed, this.runSpeed, this.runDistance, this.hitRadius], 8);
    u[12] = this.world.count > 0 && this.world.solidCount > 0 ? 1 : 0; // particle grid usable for hit tests
    u[13] = this.ragdolls && this.autoRagdoll ? 1 : 0;
    u[14] = this.arrive === 'hold' ? 1 : 0;
    this.device.queue.writeBuffer(this.updateU, 0, buf);
    const pass = encoder.beginComputePass({ label: 'crowdUpdate' });
    pass.setPipeline(this.pUpdate);
    pass.setBindGroup(0, this.bgUpdate);
    pass.dispatchWorkgroups(Math.ceil(this.count / 64));
    pass.end();
    this.ragdolls?.update(encoder, this.count, simDt, time);
  }

  /** Evaluate every soldier's skeleton from the clip tables. Call once per frame before drawing. */
  pose(encoder: GPUCommandEncoder) {
    if (this.count === 0) return;
    if (this.poseEvery > 1 && this.poseFrame++ % this.poseEvery !== 0) { this.ragdolls?.emit(encoder); return; }
    const pass = encoder.beginComputePass({ label: 'crowdPose' });
    pass.setPipeline(this.pPose);
    pass.setBindGroup(0, this.bgPose);
    pass.dispatchWorkgroups(Math.ceil(this.count / 64));
    pass.end();
    this.ragdolls?.emit(encoder);
  }

  /**
   * Explosion: every living soldier within `radius` cells of `center` becomes a GPU ragdoll and is thrown outwards
   * (`strength` = speed in cells/s at the centre, falling off to 0 at the edge; `up` = extra upward speed). Takes effect on the next tick.
   */
  blast(center: [number, number, number], radius: number, strength = 14, up = 7) {
    if (!this.ragdolls) this.noRagdolls('blast');
    this.ragdolls?.blast(center, radius, strength, up);
  }

  /** Turn one soldier into a ragdoll with this initial velocity (cells/s). */
  knock(index: number, velocity: [number, number, number]) {
    if (!this.ragdolls) { this.noRagdolls('knock'); return; }
    const b = index * SOLDIER_FLOATS * 4;
    const st = new Uint32Array([STATE.dead]);
    this.device.queue.writeBuffer(this.soldiers, b + 6 * 4, st);
    this.device.queue.writeBuffer(this.soldiers, b + 9 * 4, new Uint32Array([RAGDOLL_MARK, 4]));            // clipA = pending, clipB = die
    this.device.queue.writeBuffer(this.soldiers, b + 12 * 4, new Float32Array([velocity[0], velocity[2], velocity[1]]));   // tx, tz, speedMul = x, z, y
  }

  private noRagdolls(what: string): void {
    if (this.disposed) return;
    warnOnce('crowd-ragdolls', `crowd.${what}() did nothing: GPU ragdolls need a unit whose joints are exactly HUMAN_JOINTS (names and order). This one has: ${this.model.jointNames.join(', ')}. For other shapes use RigRagdoll on a CPU rig.`);
  }

  /** Ragdoll statistics (slow readback): allocated slots, how many are still moving. */
  async ragdollStats() { return this.ragdolls ? this.ragdolls.stats() : { allocated: 0, awake: 0, capacity: 0 }; }

  /** Frustum-cull and LOD-sort the soldiers for this frame's camera (fills the visible lists + indirect args). */
  cull(encoder: GPUCommandEncoder, viewProj: Float32Array, eye: [number, number, number]) {
    if (this.count === 0) return;
    const [hi, lo] = this.models;
    // indexCount, instanceCount (filled by the shader), firstIndex, baseVertex, firstInstance  x 3 draws:
    // 0 = detailed mesh on list 0, 1 = cheap mesh on list 1, 2 = far mesh on list 2, 3 = cheap mesh on list 0 (shadows).
    const far = this.models[2];
    this.device.queue.writeBuffer(this.args, 0, new Uint32Array([
      hi.indexCount, 0, 0, 0, 0,
      lo.indexCount, 0, 0, 0, 0,
      far.indexCount, 0, 0, 0, 0,
      lo.indexCount, 0, 0, 0, 0,
    ]));
    const u = new Float32Array(36);
    u.set(frustumPlanes(viewProj), 0);
    u.set([eye[0], eye[1], eye[2], this.cullMargin], 24);
    u.set([this.lodDistance, this.maxDistance, this.capPad, this.count], 28);
    u.set([Math.max(this.farDistance, this.lodDistance), 0, 0, 0], 32);
    this.device.queue.writeBuffer(this.cullU, 0, u);
    const pass = encoder.beginComputePass({ label: 'crowdCull' });
    pass.setPipeline(this.pCull);
    pass.setBindGroup(0, this.bgCull);
    pass.dispatchWorkgroups(Math.ceil(this.count / 64));
    pass.end();
    if (this.wireframe) {
      this.ensureWire();
      // the wire draws use the same instance counts (written by the cull shader) with their own index counts
      this.device.queue.writeBuffer(this.argsWire!, 0, new Uint32Array([this.wireCounts[0], 0, 0, 0, 0, this.wireCounts[1], 0, 0, 0, 0, this.wireCounts[2], 0, 0, 0, 0]));
      for (let lod = 0; lod < 3; lod++) encoder.copyBufferToBuffer(this.args, lod * 20 + 4, this.argsWire!, lod * 20 + 4, 4);
    }
  }

  private listBinding(lod: number, binding: number): GPUBindGroupEntry {
    return { binding, resource: { buffer: this.visible, offset: lod * this.capPad * 4, size: this.capPad * 4 } };
  }

  /** The edges of every model's triangles (each shared edge once) as line-list index buffers, and the pipeline that draws them: built the first time wireframe is on. */
  private ensureWire() {
    if (this.pWire) return;
    const d = this.device;
    this.models.forEach((mdl, i) => {
      const seen = new Set<number>(), out: number[] = [], idx = mdl.indices, nv = mdl.vertexCount;
      const add = (a: number, b: number) => { const lo = Math.min(a, b), hi = Math.max(a, b), key = lo * nv + hi; if (!seen.has(key)) { seen.add(key); out.push(lo, hi); } };
      for (let t = 0; t + 2 < idx.length; t += 3) { add(idx[t], idx[t + 1]); add(idx[t + 1], idx[t + 2]); add(idx[t + 2], idx[t]); }
      const ib = this.own(d.createBuffer({ size: Math.max(16, out.length * 4), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST, label: 'crowdWireIndices' }));
      d.queue.writeBuffer(ib, 0, new Uint32Array(out));
      this.wireIndexBufs[i] = ib; this.wireCounts[i] = out.length;
    });
    this.argsWire = this.own(d.createBuffer({ size: 80, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST, label: 'crowdArgsWire' }));
    this.pWire = d.createRenderPipeline({
      label: 'crowdWire',
      layout: 'auto',
      vertex: { module: this.meshModule, entryPoint: 'vs', constants: { JOINTS: this.models[0].jointNames.length }, buffers: this.meshVertexBuffers },
      fragment: { module: this.meshModule, entryPoint: 'fsWire', targets: [{ format: 'rgba16float' }, { format: 'r32float' }] },
      primitive: { topology: 'line-list' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less-equal' },
    });
  }

  /** Draw into an open scene render pass (colour + linear depth targets, depth32float). */
  draw(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap) {
    if (this.count === 0) return;
    if (!this.bgMesh || this.bgMesh.cam !== camBuf) {
      this.bgMesh = {
        cam: camBuf,
        groups: [0, 1, 2].map((lod) =>
          this.device.createBindGroup({
            layout: this.pMesh.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: camBuf } },
              { binding: 1, resource: { buffer: this.soldiers } },
              { binding: 2, resource: { buffer: this.jointMats } },
              this.listBinding(lod, 3),
              { binding: 4, resource: { buffer: this.pivotBuf } },
            ],
          }),
        ),
      };
    }
    pass.setPipeline(this.pMesh);
    pass.setBindGroup(1, shadows.bindGroup(this.pMesh));
    for (let lod = 0; lod < 3; lod++) {
      pass.setBindGroup(0, this.bgMesh.groups[lod]);
      pass.setVertexBuffer(0, this.vertexBufs[lod]);
      pass.setVertexBuffer(1, this.skinBufs[lod]);
      pass.setIndexBuffer(this.indexBufs[lod], 'uint32');
      pass.drawIndexedIndirect(this.args, lod * 20);
    }
    if (this.wireframe && this.pWire && this.argsWire) {
      pass.setPipeline(this.pWire);
      if (!this.bgWire || this.bgWire.cam !== camBuf) {
        this.bgWire = {
          cam: camBuf,
          groups: [0, 1, 2].map((lod) => this.device.createBindGroup({
            layout: this.pWire!.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: camBuf } },
              { binding: 1, resource: { buffer: this.soldiers } },
              { binding: 2, resource: { buffer: this.jointMats } },
              this.listBinding(lod, 3),
              { binding: 4, resource: { buffer: this.pivotBuf } },
            ],
          })),
        };
      }
      for (let lod = 0; lod < 3; lod++) {
        pass.setBindGroup(0, this.bgWire.groups[lod]);
        pass.setVertexBuffer(0, this.vertexBufs[lod]);
        pass.setVertexBuffer(1, this.skinBufs[lod]);
        pass.setIndexBuffer(this.wireIndexBufs[lod], 'uint32');
        pass.drawIndexedIndirect(this.argsWire, lod * 20);
      }
    }
  }

  /** Draw depth-only into the sun shadow pass (`lightBuf` = ShadowMap.uniform). Always uses the cheap mesh. */
  drawShadow(pass: GPURenderPassEncoder, lightBuf: GPUBuffer) {
    if (this.count === 0) return;
    if (!this.bgShadow || this.bgShadow.light !== lightBuf) {
      this.bgShadow = {
        light: lightBuf,
        groups: [0, 1].map((lod) =>
          this.device.createBindGroup({
            layout: this.pShadow.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: lightBuf } },
              { binding: 1, resource: { buffer: this.jointMats } },
              this.listBinding(lod, 2),
              { binding: 3, resource: { buffer: this.pivotBuf } },
            ],
          }),
        ),
      };
    }
    pass.setPipeline(this.pShadow);
    pass.setVertexBuffer(0, this.vertexBufs[1]);
    pass.setVertexBuffer(1, this.skinBufs[1]);
    pass.setIndexBuffer(this.indexBufs[1], 'uint32');
    pass.setBindGroup(0, this.bgShadow.groups[0]);
    pass.drawIndexedIndirect(this.args, 60);   // list 0 (near soldiers) with the cheap mesh
    pass.setBindGroup(0, this.bgShadow.groups[1]);
    pass.drawIndexedIndirect(this.args, 20);   // list 1 (mid-distance soldiers); list 2 (farther than farDistance) casts no shadow
  }

  /** Debug: how many soldiers were drawn last frame per LOD (slow readback). */
  async visibleCounts(): Promise<{ lod0: number; lod1: number; lod2: number }> {
    const a = new Uint32Array(await readBuffer(this.device, this.args, 80));
    return { lod0: a[1], lod1: a[6], lod2: a[11] };
  }

  /** Change one instance's scale (0 hides it: used when a tree is felled). */
  setScale(index: number, scale: number) {
    this.device.queue.writeBuffer(this.soldiers, index * SOLDIER_FLOATS * 4 + 11 * 4, new Float32Array([scale]));
  }

  /** GPU buffer of soldiers (64 B each, see Soldier in crowd_update.wgsl): the gun kernels read and write it. */
  get soldierBuffer(): GPUBuffer { return this.soldiers; }

  /** Debug: read back soldier state counts (slow). */
  async census(): Promise<{ total: number; marching: number; fighting: number; holding: number; dead: number }> {
    const bytes = this.count * SOLDIER_FLOATS * 4;
    const u = new Uint32Array(await readBuffer(this.device, this.soldiers, bytes));
    const c = { total: this.count, marching: 0, fighting: 0, holding: 0, dead: 0 };
    for (let i = 0; i < this.count; i++) {
      const s = u[i * SOLDIER_FLOATS + 6];
      if (s === STATE.march) c.marching++;
      else if (s === STATE.fight) c.fighting++;
      else if (s === STATE.hold) c.holding++;
      else if (s === STATE.dead) c.dead++;
    }
    return c;
  }
}

/** The far-distance mesh: the cheap model cut down to its big masses (torso, hips, head, upper arms, thighs, shins) with a blocky head. Falls back to the cheap model when nothing would be saved (trees, props). */
function farModel(cheap: ModelDef): ModelDef {
  const keep = ['torso', 'hips', 'head', 'upperArm', 'thigh', 'shin'];
  const parts = cheap.parts.filter((p) => keep.includes(p.name)).map((p) => (p.shape === 'sphere' ? { ...p, segments: 4 } : p));
  return parts.length >= 3 ? { name: cheap.name + '_far', joints: cheap.joints, parts } : cheap;
}

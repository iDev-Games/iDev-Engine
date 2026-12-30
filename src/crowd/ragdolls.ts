import ragdollWgsl from '../shaders/crowd_ragdoll.wgsl?raw';
import terrainHeightWgsl from '../shaders/terrain_height.wgsl?raw';
import type { TerrainGpu } from '../physics/terrainGpu';
import { readBuffer } from '../core/readback';
import { BODY_SPEC_BYTES, JOINT_SPEC_BYTES, RAGDOLL_BODIES, RAGDOLL_JOINTS, soldierRagdollSpec } from '../modeling/ragdollSpec';

/** vec4 per ragdoll in the state buffer: 3 header + 11 bodies * (position, orientation, velocity, spin). Must match STRIDE in the shader. */
const STRIDE_VEC4 = 3 + RAGDOLL_BODIES * 4;

/**
 * GPU ragdolls for the soldiers of one Crowd: thousands of articulated bodies solved in parallel (one thread per ragdoll),
 * drawn by the ordinary crowd mesh. Created by Crowd itself when its skeleton is the human skeleton; use `crowd.blast()`,
 * `crowd.knock()` and `crowd.ragdollCount()`. See shaders/crowd_ragdoll.wgsl for the algorithm and the soldier-record markers.
 */
export class CrowdRagdolls {
  private params: GPUBuffer;
  private ctl: GPUBuffer;
  private rag: GPUBuffer;
  private bg!: GPUBindGroup;
  private pBlast!: GPUComputePipeline;
  private pSpawn!: GPUComputePipeline;
  private pStep!: GPUComputePipeline;
  private pEmit!: GPUComputePipeline;
  private pendingBlast: { c: [number, number, number]; r: number; strength: number; up: number } | null = null;
  private hands: [number, number];

  /** Gravity (cells / s^2) and ground friction of the ragdolls. */
  gravity = 19.6;
  friction = 0.9;

  private constructor(private device: GPUDevice, private soldiers: GPUBuffer, private jointMats: GPUBuffer, private jointCount: number, readonly capacity: number) {
    const spec = soldierRagdollSpec();
    this.hands = [spec.weaponOff, spec.offhandOff];
    const S = GPUBufferUsage.STORAGE;
    const mk = (size: number, usage: number, label: string) => device.createBuffer({ size: Math.max(16, size), usage, label });
    this.params = mk(96, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'ragdollParams');
    this.ctl = mk(16, S | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'ragdollCtl');
    this.rag = mk(capacity * STRIDE_VEC4 * 16, S | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'ragdolls');
    const bodySpec = mk(RAGDOLL_BODIES * BODY_SPEC_BYTES, S | GPUBufferUsage.COPY_DST, 'ragdollBodySpec');
    const jointSpec = mk(RAGDOLL_JOINTS * JOINT_SPEC_BYTES, S | GPUBufferUsage.COPY_DST, 'ragdollJointSpec');
    device.queue.writeBuffer(bodySpec, 0, spec.bodies);
    device.queue.writeBuffer(jointSpec, 0, spec.joints);
    this.specBufs = [bodySpec, jointSpec];
  }
  private specBufs: GPUBuffer[];

  /** Free the buffers (called by `crowd.dispose()`). */
  dispose(): void { for (const b of [this.params, this.ctl, this.rag, ...this.specBufs]) b.destroy(); }

  private terrain!: TerrainGpu;
  private bgl!: GPUBindGroupLayout;

  static async create(device: GPUDevice, soldiers: GPUBuffer, jointMats: GPUBuffer, jointCount: number, capacity: number, terrain: TerrainGpu): Promise<CrowdRagdolls> {
    const r = new CrowdRagdolls(device, soldiers, jointMats, jointCount, capacity);
    r.terrain = terrain;
    await r.build();
    return r;
  }

  private async build() {
    const d = this.device;
    const module = d.createShaderModule({ label: 'crowdRagdoll', code: terrainHeightWgsl + '\n' + ragdollWgsl });
    const rw = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } });
    const bgl = d.createBindGroupLayout({
      entries: [rw(0, 'uniform'), rw(1, 'storage'), rw(2, 'storage'), rw(3, 'read-only-storage'), rw(4, 'read-only-storage'), rw(5, 'storage'), rw(6, 'storage'), rw(7, 'uniform'), { binding: 8, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } }],
    });
    this.bgl = bgl;
    const layout = d.createPipelineLayout({ bindGroupLayouts: [bgl] });
    const mk = (entryPoint: string) => d.createComputePipelineAsync({ label: 'ragdoll_' + entryPoint, layout, compute: { module, entryPoint } });
    [this.pBlast, this.pSpawn, this.pStep, this.pEmit] = await Promise.all([mk('blast'), mk('spawn'), mk('step'), mk('emit')]);
    this.rebuildBindGroup();
  }

  /** Re-create the kernels' bind group (the terrain height buffer was replaced). */
  rebuildBindGroup() {
    const bufs = [this.params, this.soldiers, this.jointMats, this.specBufs[0], this.specBufs[1], this.rag, this.ctl, this.terrain.uniform];
    this.bg = this.device.createBindGroup({
      layout: this.bgl,
      entries: [...bufs.map((buffer, binding) => ({ binding, resource: { buffer } })), { binding: 8, resource: this.terrain.view }],
    });
  }

  /** Forget all ragdolls (call when the crowd is respawned). */
  reset() { this.device.queue.writeBuffer(this.ctl, 0, new Uint32Array([0, 0, 0, 0])); }

  /** Queue an explosion: every living soldier within `radius` of `center` becomes a ragdoll, knocked away (cells/s at the centre). */
  blast(center: [number, number, number], radius: number, strength = 14, up = 7) {
    this.pendingBlast = { c: center, r: radius, strength, up };
  }

  /** Spawn pending ragdolls, then advance every awake one. Call once per sim tick (after the crowd behaviour kernel). */
  update(encoder: GPUCommandEncoder, soldierCount: number, simDt: number, time: number) {
    if (soldierCount === 0) return;
    const buf = new ArrayBuffer(96);
    const u = new Uint32Array(buf), f = new Float32Array(buf);
    u.set([soldierCount, this.jointCount, this.capacity, 0], 0);
    f.set([simDt, time, this.gravity, this.friction], 4);
    const b = this.pendingBlast;
    if (b) f.set([b.c[0], b.c[1], b.c[2], b.r, b.strength, b.up, 0, 0], 8);
    f.set([this.hands[0], this.hands[1], 0, 0], 16);
    this.device.queue.writeBuffer(this.params, 0, buf);
    const groups = Math.ceil(soldierCount / 64);
    const pass = encoder.beginComputePass({ label: 'crowdRagdolls' });
    pass.setBindGroup(0, this.bg);
    if (b) { pass.setPipeline(this.pBlast); pass.dispatchWorkgroups(groups); }
    pass.setPipeline(this.pSpawn); pass.dispatchWorkgroups(groups);
    pass.setPipeline(this.pStep); pass.dispatchWorkgroups(Math.ceil(this.capacity / 64));
    pass.end();
    this.pendingBlast = null;
  }

  /** Write the ragdolls' bone matrices into the crowd's jointMats. Call after the animation pose pass, once per frame. */
  emit(encoder: GPUCommandEncoder) {
    const pass = encoder.beginComputePass({ label: 'crowdRagdollEmit' });
    pass.setPipeline(this.pEmit);
    pass.setBindGroup(0, this.bg);
    pass.dispatchWorkgroups(Math.ceil(this.capacity / 64));
    pass.end();
  }

  /** Ragdolls allocated so far, and how many are still moving (slow readback: for tests and stats). */
  async stats(): Promise<{ allocated: number; awake: number; capacity: number }> {
    const allocated = Math.min(new Uint32Array(await readBuffer(this.device, this.ctl, 16))[0], this.capacity);
    const f = new Float32Array(await readBuffer(this.device, this.rag, Math.max(16, allocated * STRIDE_VEC4 * 16)));
    let awake = 0;
    for (let i = 0; i < allocated; i++) if (f[i * STRIDE_VEC4 * 4 + 2] < 0.8) awake++;
    return { allocated, awake, capacity: this.capacity };
  }
}

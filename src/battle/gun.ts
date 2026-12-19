import fluidCommonWgsl from '../shaders/fluid_common.wgsl?raw';
import fireWgsl from '../shaders/battle_fire.wgsl?raw';
import projWgsl from '../shaders/battle_proj.wgsl?raw';
import type { Crowd } from '../crowd/crowd';

export interface GunConfig {
  /** Shots per second per shooter (a shooter must be on a post: state hold, or fight when `fightShoots`). */
  rate: number;
  /** Maximum / minimum range in cells (1 cell ~ 0.5 m). */
  range: number;
  minRange: number;
  /** Projectile horizontal speed in cells/s. */
  speed: number;
  /** Aim scatter in cells at point-blank; grows 3% per cell of range. */
  scatter: number;
  /** A landing projectile kills a soldier whose chest is within this many cells. */
  killRadius: number;
  fightShoots: boolean;
  /** Draw as an arrow (false) or a glowing tracer (true). */
  tracer: boolean;
  /** Projectile pool size (ring buffer). */
  capacity: number;
}

export const ARROW_GUN: GunConfig = {
  rate: 0.35, range: 150, minRange: 6, speed: 95, scatter: 0.7, killRadius: 1.25, fightShoots: false, tracer: false, capacity: 4096,
};
/** Defenders with rifles (fire from the wall tops). */
export const RIFLE_GUN: GunConfig = {
  rate: 0.6, range: 220, minRange: 6, speed: 260, scatter: 1.1, killRadius: 1.0, fightShoots: false, tracer: true, capacity: 4096,
};
/** Attackers with rifles: a huge crowd, each shooter fires rarely (suppressive fire from the line at the wall). */
export const RIFLE_ASSAULT_GUN: GunConfig = {
  rate: 0.05, range: 220, minRange: 6, speed: 260, scatter: 1.1, killRadius: 1.0, fightShoots: true, tracer: true, capacity: 4096,
};

const PROJ_BYTES = 48;

/**
 * Ranged weapon system for one shooter crowd against up to two enemy crowds, entirely on the GPU: shooters pick
 * targets and spawn ballistic projectiles, landing projectiles kill what they hit, and the pool is drawn as streaks
 * into the scene pass. See shaders/battle_fire.wgsl.
 */
export class Gun {
  private uniform: GPUBuffer;
  private looks: GPUBuffer;
  private projs: GPUBuffer;
  private counter: GPUBuffer;
  private dummy: GPUBuffer;
  private pFire!: GPUComputePipeline;
  private pStep!: GPUComputePipeline;
  private pDraw!: GPURenderPipeline;
  private bgFire!: GPUBindGroup;
  private bgStep!: GPUBindGroup;
  private bgDraw?: { cam: GPUBuffer; group: GPUBindGroup };
  private frame = 1;

  private constructor(private device: GPUDevice, readonly shooters: Crowd, readonly enemies: Crowd[], readonly cfg: GunConfig) {
    const mk = (size: number, usage: number, label: string) => device.createBuffer({ size: Math.max(16, size), usage, label });
    this.uniform = mk(64, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'gunU');
    this.looks = mk(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'gunLook');
    this.projs = mk(cfg.capacity * PROJ_BYTES, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'projectiles');
    this.counter = mk(16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'projCounter');
    this.dummy = mk(64, GPUBufferUsage.STORAGE, 'gunDummy');
    device.queue.writeBuffer(this.looks, 0, new Float32Array(cfg.tracer ? [6, 0.11, 5, 0] : [2.3, 0.1, 0, 0]));
  }

  static async create(device: GPUDevice, shooters: Crowd, enemies: Crowd[], cfg: GunConfig): Promise<Gun> {
    const gun = new Gun(device, shooters, enemies, cfg);
    await gun.build();
    return gun;
  }

  private async build() {
    const d = this.device;
    const fireMod = d.createShaderModule({ label: 'battleFire', code: fireWgsl });
    const drawMod = d.createShaderModule({ label: 'battleProj', code: fluidCommonWgsl + '\n' + projWgsl });
    [this.pFire, this.pStep, this.pDraw] = await Promise.all([
      d.createComputePipelineAsync({ label: 'gunFire', layout: 'auto', compute: { module: fireMod, entryPoint: 'fire' } }),
      d.createComputePipelineAsync({ label: 'gunStep', layout: 'auto', compute: { module: fireMod, entryPoint: 'step' } }),
      d.createRenderPipelineAsync({
        label: 'gunDraw',
        layout: 'auto',
        vertex: { module: drawMod, entryPoint: 'vs' },
        fragment: { module: drawMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }, { format: 'r32float' }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less' },
      }),
    ]);
    const enemyA = this.enemies[0].soldierBuffer;
    const enemyB = this.enemies[1]?.soldierBuffer ?? this.dummy;
    const e = (pairs: [number, GPUBuffer][]) => pairs.map(([binding, buffer]) => ({ binding, resource: { buffer } }));
    this.bgFire = d.createBindGroup({
      layout: this.pFire.getBindGroupLayout(0),
      entries: e([[0, this.uniform], [1, this.shooters.soldierBuffer], [2, enemyA], [3, enemyB], [4, this.projs], [5, this.counter]]),
    });
    this.bgStep = d.createBindGroup({
      layout: this.pStep.getBindGroupLayout(0),
      entries: e([[0, this.uniform], [2, enemyA], [3, enemyB], [4, this.projs]]),
    });
  }

  /** Forget all projectiles in flight (new level). */
  clear() {
    this.device.queue.writeBuffer(this.projs, 0, new Uint8Array(this.cfg.capacity * PROJ_BYTES));
    this.device.queue.writeBuffer(this.counter, 0, new Uint32Array(4));
  }

  /** Fire + resolve step. `time` is the simulation clock (same one the crowds and the camera uniform use). */
  update(encoder: GPUCommandEncoder, simDt: number, time: number) {
    if (this.shooters.count === 0 || this.enemies.length === 0) return;
    const buf = new ArrayBuffer(64);
    const f = new Float32Array(buf);
    const u = new Uint32Array(buf);
    const c = this.cfg;
    f.set([time, simDt, c.rate, c.range], 0);
    f.set([c.speed, c.scatter, c.killRadius, c.minRange], 4);
    u.set([this.shooters.count, this.enemies[0].count, this.enemies[1]?.count ?? 0, this.frame++], 8);
    u.set([c.capacity, c.fightShoots ? 1 : 0, 0, 0], 12);
    this.device.queue.writeBuffer(this.uniform, 0, buf);
    const pass = encoder.beginComputePass({ label: 'gun' });
    pass.setPipeline(this.pFire);
    pass.setBindGroup(0, this.bgFire);
    pass.dispatchWorkgroups(Math.ceil(this.shooters.count / 64));
    pass.setPipeline(this.pStep);
    pass.setBindGroup(0, this.bgStep);
    pass.dispatchWorkgroups(Math.ceil(c.capacity / 64));
    pass.end();
  }

  /** Draw the projectiles into the open scene pass. */
  draw(pass: GPURenderPassEncoder, camBuf: GPUBuffer) {
    if (this.shooters.count === 0) return;
    if (!this.bgDraw || this.bgDraw.cam !== camBuf) {
      this.bgDraw = {
        cam: camBuf,
        group: this.device.createBindGroup({
          layout: this.pDraw.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: camBuf } },
            { binding: 1, resource: { buffer: this.projs } },
            { binding: 2, resource: { buffer: this.looks } },
          ],
        }),
      };
    }
    pass.setPipeline(this.pDraw);
    pass.setBindGroup(0, this.bgDraw.group);
    pass.draw(6, this.cfg.capacity);
  }

  /** Debug: shots fired so far (slow readback). */
  async shotsFired(): Promise<number> {
    const rb = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.counter, 0, rb, 0, 16);
    this.device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const n = new Uint32Array(rb.getMappedRange().slice(0))[0];
    rb.destroy();
    return n;
  }
}
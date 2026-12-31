/**
 * MOTION VECTORS and MOTION BLUR (used by the renderer when `renderer.taa` or `renderer.motionBlur.strength` is on). Browser only.
 * Camera motion comes from the scene depth; meshes that moved (`Mesh`, `InstancedMesh`, skinned meshes, soft meshes) are drawn
 * once more for their own motion. Particles, crowds, far-tree impostors and custom draws only get the camera's.
 */
import velocityWgsl from '../shaders/velocity.wgsl?raw';
import blurWgsl from '../shaders/motion_blur.wgsl?raw';

type V3 = [number, number, number];

export interface MotionBlur {
  /** How long the "shutter" is open, in sixtieths of a second: 0 = off (default), 0.5 = a film camera, 1 = long smears. The same look at any frame rate. */
  strength: number;
  /** Longest smear in pixels (default 40). */
  maxPixels: number;
  /** Samples along the smear (default 12): more is smoother and costs more. */
  samples: number;
}

export interface MotionCamera { curVP: Float32Array; prevVP: Float32Array; jitVP: ArrayLike<number>; eye: V3; forward: V3; right: V3; up: V3; tanHalf: number; aspect: number; /** The exposure as a multiple of the frame's motion. */ shutter: number }

/** A mesh that rotates fast: blurred along its arc. */
export interface Spin { centre: V3; angle: number; axis: V3; move: [number, number] }
export const MAX_SPINS = 16;

export interface VelocityPipes {
  camera: GPURenderPipeline; rigid: GPURenderPipeline; skin: GPURenderPipeline; soft: GPURenderPipeline;
  rigidBGL: GPUBindGroupLayout; skinBGL: GPUBindGroupLayout; softBGL: GPUBindGroupLayout;
}

export class MotionPass {
  readonly pipes: VelocityPipes;
  private shared: GPUBindGroupLayout;
  private velU: GPUBuffer;
  private blurU: GPUBuffer;
  private blurData = new Float32Array(16 + 6 * 4 + MAX_SPINS * 12);
  private pTile: GPURenderPipeline;
  private pBlur: GPURenderPipeline;
  private blurBGL: GPUBindGroupLayout;
  private tileBGL: GPUBindGroupLayout;
  private samp: GPUSampler;
  private w = 0;
  private h = 0;
  private vel: GPUTexture | null = null;
  private tile: GPUTexture | null = null;
  private out: GPUTexture | null = null;
  private frame = 0;
  velView!: GPUTextureView;

  constructor(private device: GPUDevice) {
    const d = device, F = GPUShaderStage.FRAGMENT, V = GPUShaderStage.VERTEX;
    this.velU = d.createBuffer({ size: 272, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'velU' });
    this.blurU = d.createBuffer({ size: this.blurData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'motionBlurU' });
    this.samp = d.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    const uni = (binding: number, visibility: number): GPUBindGroupLayoutEntry => ({ binding, visibility, buffer: { type: 'uniform' } });
    const ro = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: V, buffer: { type: 'read-only-storage' } });
    const tex = (binding: number, sampleType: GPUTextureSampleType = 'unfilterable-float'): GPUBindGroupLayoutEntry => ({ binding, visibility: F, texture: { sampleType } });
    this.shared = d.createBindGroupLayout({ entries: [uni(0, V | F), tex(1)] });
    const rigidBGL = d.createBindGroupLayout({ entries: [uni(0, V | F), ro(1), ro(2), ro(3)] });
    const skinBGL = d.createBindGroupLayout({ entries: [uni(0, V | F), ro(3), ro(4), ro(5)] });
    const softBGL = d.createBindGroupLayout({ entries: [uni(0, V | F), ro(6), ro(7)] });
    const mod = d.createShaderModule({ label: 'velocity', code: velocityWgsl });
    const target: GPUColorTargetState[] = [{ format: 'rgba16float' }];
    const pipe = (label: string, vs: string, fs: string, layouts: GPUBindGroupLayout[], buffers: GPUVertexBufferLayout[] = []) => d.createRenderPipeline({
      label, layout: d.createPipelineLayout({ bindGroupLayouts: layouts }),
      vertex: { module: mod, entryPoint: vs, buffers }, fragment: { module: mod, entryPoint: fs, targets: target },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    const posBuf: GPUVertexBufferLayout = { arrayStride: 36, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] };
    const skinBuf: GPUVertexBufferLayout = { arrayStride: 24, attributes: [{ shaderLocation: 4, offset: 0, format: 'uint16x4' }, { shaderLocation: 5, offset: 8, format: 'float32x4' }] };
    this.pipes = {
      camera: pipe('velocityCamera', 'vsFull', 'fsCamera', [this.shared]),
      rigid: pipe('velocityRigid', 'vsRigid', 'fsMoved', [this.shared, rigidBGL], [posBuf]),
      skin: pipe('velocitySkin', 'vsSkin', 'fsMoved', [this.shared, skinBGL], [posBuf, skinBuf]),
      soft: pipe('velocitySoft', 'vsSoft', 'fsMoved', [this.shared, softBGL]),
      rigidBGL, skinBGL, softBGL,
    };
    this.tileBGL = d.createBindGroupLayout({ entries: [uni(0, F), tex(2)] });
    this.blurBGL = d.createBindGroupLayout({ entries: [uni(0, F), tex(1, 'float'), tex(2), tex(3), tex(4), { binding: 5, visibility: F, sampler: { type: 'filtering' } }] });
    const bmod = d.createShaderModule({ label: 'motionBlur', code: blurWgsl });
    const bpipe = (label: string, entry: string, bgl: GPUBindGroupLayout) => d.createRenderPipeline({
      label, layout: d.createPipelineLayout({ bindGroupLayouts: [bgl] }),
      vertex: { module: bmod, entryPoint: 'vs' }, fragment: { module: bmod, entryPoint: entry, targets: target },
      primitive: { topology: 'triangle-list' },
    });
    this.pTile = bpipe('motionTile', 'fsTile', this.tileBGL);
    this.pBlur = bpipe('motionBlur', 'fsBlur', this.blurBGL);
  }

  private resize(w: number, h: number): void {
    if (this.w === w && this.h === h) return;
    this.w = w; this.h = h;
    this.destroy();
    const RT = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    this.vel = this.device.createTexture({ size: [w, h], format: 'rgba16float', usage: RT, label: 'velocity' });
    this.velView = this.vel.createView();
  }

  private destroy(): void {
    this.vel?.destroy(); this.tile?.destroy(); this.out?.destroy();
    this.vel = this.tile = this.out = null;
  }

  /**
   * Fill the velocity texture: the camera's motion everywhere, then `moved` draws what moved by itself (with group 0 already set).
   */
  velocity(encoder: GPUCommandEncoder, w: number, h: number, cam: MotionCamera, depth: GPUTextureView, moved: (pass: GPURenderPassEncoder) => void): void {
    this.resize(w, h);
    const u = new Float32Array(68);
    u.set(cam.curVP, 0); u.set(cam.prevVP, 16); u.set(cam.jitVP, 32);
    u.set([...cam.eye, 0, ...cam.forward, 0, ...cam.right, 0, ...cam.up, 0, cam.tanHalf, cam.aspect, w, h], 48);
    this.device.queue.writeBuffer(this.velU, 0, u);
    const bg = this.device.createBindGroup({ layout: this.shared, entries: [{ binding: 0, resource: { buffer: this.velU } }, { binding: 1, resource: depth }] });
    const pass = encoder.beginRenderPass({ label: 'velocity', colorAttachments: [{ view: this.velView, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }] });
    pass.setBindGroup(0, bg);
    pass.setPipeline(this.pipes.camera);
    pass.draw(3);
    moved(pass);
    pass.end();
  }

  /** Blur `color` along the velocities (call after `velocity`). Returns the blurred picture. */
  blur(encoder: GPUCommandEncoder, color: GPUTextureView, depth: GPUTextureView, cam: MotionCamera, set: MotionBlur, spins: Spin[]): GPUTextureView {
    const RT = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    this.tile ??= this.device.createTexture({ size: [Math.ceil(this.w / 20), Math.ceil(this.h / 20)], format: 'rgba16float', usage: RT, label: 'motionTile' });
    this.out ??= this.device.createTexture({ size: [this.w, this.h], format: 'rgba16float', usage: RT, label: 'motionBlurred' });
    const d = this.blurData;
    d.fill(0);
    d.set(cam.curVP, 0);
    d.set([...cam.eye, 0, ...cam.forward, 0, ...cam.right, 0, ...cam.up, 0, cam.tanHalf, cam.aspect, this.w, this.h], 16);
    d.set([cam.shutter, Math.min(set.maxPixels, 40), Math.max(4, Math.min(32, set.samples)), this.frame++ % 64], 36);
    spins.slice(0, MAX_SPINS).forEach((s, i) => d.set([...s.centre, s.angle, ...s.axis, 0, s.move[0], s.move[1], 0, 0], 40 + i * 12));
    this.device.queue.writeBuffer(this.blurU, 0, d);
    const tileView = this.tile.createView(), outView = this.out.createView();
    const run = (label: string, pipe: GPURenderPipeline, bg: GPUBindGroup, view: GPUTextureView) => {
      const p = encoder.beginRenderPass({ label, colorAttachments: [{ view, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
      p.setPipeline(pipe); p.setBindGroup(0, bg); p.draw(3); p.end();
    };
    run('motionTile', this.pTile, this.device.createBindGroup({ layout: this.tileBGL, entries: [{ binding: 0, resource: { buffer: this.blurU } }, { binding: 2, resource: this.velView }] }), tileView);
    run('motionBlur', this.pBlur, this.device.createBindGroup({ layout: this.blurBGL, entries: [
      { binding: 0, resource: { buffer: this.blurU } }, { binding: 1, resource: color }, { binding: 2, resource: this.velView },
      { binding: 3, resource: depth }, { binding: 4, resource: tileView }, { binding: 5, resource: this.samp }] }), outView);
    return outView;
  }
}

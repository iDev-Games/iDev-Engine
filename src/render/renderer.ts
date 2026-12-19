import renderWgsl from '../shaders/render.wgsl?raw';
import type { OrbitCamera } from './camera';
import type { ParticleWorld } from '../physics/particles';
import type { GpuTimer } from '../core/timer';

/** Instanced sphere-impostor renderer: reads particle positions straight from the sim buffers. */
export class ParticleRenderer {
  private pipeline!: GPURenderPipeline;
  private bindGroup!: GPUBindGroup;
  private camBuf: GPUBuffer;
  private camData = new Float32Array(16 + 4 + 4 + 4 + 4);
  private depth?: GPUTexture;

  private constructor(
    private device: GPUDevice,
    private context: GPUCanvasContext,
    _format: GPUTextureFormat,
    private world: ParticleWorld,
  ) {
    this.camBuf = device.createBuffer({
      size: this.camData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  static async create(
    device: GPUDevice,
    context: GPUCanvasContext,
    format: GPUTextureFormat,
    world: ParticleWorld,
  ) {
    const r = new ParticleRenderer(device, context, format, world);
    const module = device.createShaderModule({ label: 'render', code: renderWgsl });
    r.pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });
    r.bindGroup = device.createBindGroup({
      layout: r.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: r.camBuf } },
        { binding: 1, resource: { buffer: world.pos } },
        { binding: 2, resource: { buffer: world.vel } },
      ],
    });
    return r;
  }

  render(
    encoder: GPUCommandEncoder,
    camera: OrbitCamera,
    sphere: [number, number, number, number],
    timer?: GpuTimer,
    slot = 2,
  ) {
    const canvas = this.context.canvas as HTMLCanvasElement;
    const w = canvas.width;
    const h = canvas.height;
    if (!this.depth || this.depth.width !== w || this.depth.height !== h) {
      this.depth?.destroy();
      this.depth = this.device.createTexture({
        size: [w, h],
        format: 'depth24plus',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    }
    const { viewProj, right, up } = camera.matrices(w / h);
    const d = this.camData;
    d.set(viewProj, 0);
    d.set([...right, 0], 16);
    d.set([...up, 0], 20);
    d.set([0.55, this.world.count, 0, 0], 24);
    d.set(sphere, 28);
    this.device.queue.writeBuffer(this.camBuf, 0, d);

    const pass = encoder.beginRenderPass({
      label: 'particles',
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          clearValue: { r: 0.027, g: 0.035, b: 0.055, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.depth.createView(),
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
      timestampWrites: timer?.writes(slot),
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(6, this.world.count + 1);
    pass.end();
  }
}

import type { Environment } from './environment';
import { lookAt, mul, normalize, ortho, type Vec3 } from '../core/math';

/** The default sun (direction TOWARDS the sun, roughly unit length). The live value is `FluidRenderer.sun`, written into the camera uniform. */
const SUN: Vec3 = [0.5, 0.69, 0.44];

/**
 * Sun shadow map: one depth texture rendered from the sun, sampled by every receiver (terrain, masonry, soldiers...)
 * through `sunVisibility()` in shaders/shadow.wgsl. Casters (solid cubes, crowds) draw depth-only into it each frame.
 *
 * Receivers bind it as GROUP 1 (uniform + depth texture + comparison sampler); casters bind the same uniform buffer
 * as group 0 to read the light matrix. Use `bindGroup(pipeline)` to get the receiver group for a pipeline.
 */
export class ShadowMap {
  readonly size: number;
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly sampler: GPUSampler;
  /** Uniform: lightViewProj (16 floats) + params (x = depth bias, y = 1/size, z = enabled, w = solid particle count). */
  readonly uniform: GPUBuffer;
  enabled = true;

  private data = new Float32Array(80);
  private env: Environment | null = null;
  private dummyEnv: GPUTexture;
  private dummyEnvView: GPUTextureView;
  private envSampler: GPUSampler;
  private groups = new Map<object, GPUBindGroup>();
  /** An EXPLICIT layout of the receiver group (group 1), for pipelines that do not use an auto layout (the composite pass reads the shadow map to light the fog). Fragment stage only. */
  readonly receiverLayout: GPUBindGroupLayout;

  constructor(private device: GPUDevice, size = 4096) {
    size = Math.max(256, Math.min(size, device.limits.maxTextureDimension2D));
    this.size = size;
    this.texture = device.createTexture({
      label: 'sunShadow',
      size: [size, size],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.view = this.texture.createView();
    this.sampler = device.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
    this.dummyEnv = device.createTexture({ label: 'noEnvironment', size: [1, 1, 6], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING });
    this.dummyEnvView = this.dummyEnv.createView({ dimension: 'cube' });
    this.envSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge' });
    this.uniform = device.createBuffer({ size: 320, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'shadowU' });
    this.receiverLayout = device.createBindGroupLayout({
      label: 'shadowReceiver',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
  }

  /** The receiver group for a pipeline made with `receiverLayout` (cached; rebuilt when the environment changes). */
  explicitGroup(): GPUBindGroup {
    let g = this.groups.get(this.receiverLayout);
    if (!g) {
      g = this.device.createBindGroup({
        layout: this.receiverLayout,
        entries: [
          { binding: 0, resource: { buffer: this.uniform } },
          { binding: 1, resource: this.view },
          { binding: 2, resource: this.sampler },
          { binding: 3, resource: this.env ? this.env.view : this.dummyEnvView },
          { binding: 4, resource: this.envSampler },
        ],
      });
      this.groups.set(this.receiverLayout, g);
    }
    return g;
  }

  /** Use this environment for image-based lighting (null = the built-in analytic sky). Bind groups are rebuilt lazily. */
  setEnvironment(e: Environment | null) {
    if (e === this.env) return;
    this.env = e;
    this.groups.clear();
  }

  /** Fit the light's orthographic box around a sphere (centre, radius in world units) and upload it. */
  update(center: Vec3, radius: number, solidCount: number, sun: Vec3 = SUN) {
    const l = normalize(sun);
    let eye: Vec3 = [center[0] + l[0] * radius * 1.8, center[1] + l[1] * radius * 1.8, center[2] + l[2] * radius * 1.8];
    // snap the map to its own texel grid: when the focus follows a walker or a car, a map that slides by fractions of a texel makes every shadow edge crawl and shimmer
    const first = lookAt(eye, center, [0, 1, 0]), texel = (2 * radius) / this.size;
    const cx = first.right[0] * center[0] + first.right[1] * center[1] + first.right[2] * center[2], cy = first.up[0] * center[0] + first.up[1] * center[1] + first.up[2] * center[2];
    const sx = Math.round(cx / texel) * texel - cx, sy = Math.round(cy / texel) * texel - cy;
    center = [center[0] + first.right[0] * sx + first.up[0] * sy, center[1] + first.right[1] * sx + first.up[1] * sy, center[2] + first.right[2] * sx + first.up[2] * sy];
    eye = [center[0] + l[0] * radius * 1.8, center[1] + l[1] * radius * 1.8, center[2] + l[2] * radius * 1.8];
    const { view } = lookAt(eye, center, [0, 1, 0]);
    const proj = ortho(-radius, radius, -radius, radius, 0.1, radius * 3.8);
    this.data.set(mul(proj, view), 0);
    this.data.set([0.0006, 1 / this.size, this.enabled ? 1 : 0, solidCount], 16);
    const e = this.env;
    this.data.set([e ? 1 : 0, e ? e.intensity : 1, e ? e.mips : 1, e && e.showBackground ? 1 : 0], 20);
    this.data.set([Math.cos(e ? e.rotation : 0), Math.sin(e ? e.rotation : 0), 0, 0], 24);
    if (e) this.data.set(e.sh, 28); else this.data.fill(0, 28, 64);
    const box = e?.box;
    if (box) {
      const c = box.centre ?? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
      this.data.set([...box.min, 1, ...box.max, 0, ...c, 0], 64);
    } else this.data.fill(0, 64, 76);
    this.device.queue.writeBuffer(this.uniform, 0, this.data);
  }

  /** Begin the depth-only pass that casters draw into. */
  begin(encoder: GPUCommandEncoder): GPURenderPassEncoder {
    return encoder.beginRenderPass({
      label: 'shadowMap',
      colorAttachments: [],
      depthStencilAttachment: { view: this.view, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
  }

  /** Group-1 bind group for a receiver pipeline (cached per pipeline). */
  bindGroup(pipeline: GPURenderPipeline): GPUBindGroup {
    let g = this.groups.get(pipeline);
    if (!g) {
      g = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: { buffer: this.uniform } },
          { binding: 1, resource: this.view },
          { binding: 2, resource: this.sampler },
          { binding: 3, resource: this.env ? this.env.view : this.dummyEnvView },
          { binding: 4, resource: this.envSampler },
        ],
      });
      this.groups.set(pipeline, g);
    }
    return g;
  }
}

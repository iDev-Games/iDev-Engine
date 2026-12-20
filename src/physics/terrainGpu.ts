import type { Terrain } from '../render/terrain';

/**
 * The terrain heights on the GPU for compute kernels (crowd walking, GPU ragdoll contacts, solids / grains / rigid chunks): an `r32float`
 * texture read with `textureLoad` (a sampled texture, so it does not count against the 8-storage-buffers-per-stage limit the particle
 * kernels already use up) plus a small uniform. Created flat (`enabled` 0, a 1 x 1 texture) so every kernel's bind group is always valid;
 * `set` uploads a real terrain.
 */
export class TerrainGpu {
  texture: GPUTexture;
  view: GPUTextureView;
  readonly uniform: GPUBuffer;
  enabled = false;
  private res = 1;

  constructor(private device: GPUDevice) {
    this.texture = this.makeTexture(1);
    this.view = this.texture.createView();
    this.uniform = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'terrainU' });
    this.writeUniform(null);
  }

  private makeTexture(res: number): GPUTexture {
    return this.device.createTexture({ label: 'terrainHeights', size: [res, res], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  }

  /** True when the texture was re-created (bind groups using `view` must be rebuilt). Pass null to go back to the flat floor. */
  set(t: Terrain | null): boolean {
    let replaced = false;
    if (t && t.resolution !== this.res) {
      this.texture.destroy();
      this.texture = this.makeTexture(t.resolution);
      this.view = this.texture.createView();
      this.res = t.resolution;
      replaced = true;
    }
    if (t) {
      this.device.queue.writeTexture({ texture: this.texture }, t.heights as unknown as GPUAllowSharedBufferSource, { bytesPerRow: t.resolution * 4, rowsPerImage: t.resolution }, [t.resolution, t.resolution]);
    }
    this.enabled = !!t;
    this.writeUniform(t);
    return replaced;
  }

  private writeUniform(t: Terrain | null) {
    const cell = t ? t.size / (t.resolution - 1) : 1;
    this.device.queue.writeBuffer(this.uniform, 0, new Float32Array(t ? [t.origin[0], t.origin[1], 1 / cell, t.resolution, 1, cell, 0, 0] : [0, 0, 1, 1, 0, 1, 0, 0]));
  }
}

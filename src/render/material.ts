/** sRGB hex (0xRRGGBB) to linear floats. */
export function hexToLinear(hex: number): [number, number, number] {
  const c = (v: number) => Math.pow(v / 255, 2.2);
  return [c((hex >> 16) & 255), c((hex >> 8) & 255), c(hex & 255)];
}

export interface MaterialOptions {
  /** Base colour as sRGB hex (0xRRGGBB). Multiplied with the vertex colours and the texture. Default white. */
  color?: number;
  /** 0 = mirror, 1 = fully rough. Default 0.8. */
  roughness?: number;
  /** 0 = dielectric (paint, wood, skin), 1 = metal. Default 0. */
  metalness?: number;
  /** Light the surface gives off, sRGB hex. Default black. */
  emissive?: number;
  emissiveIntensity?: number;
  /** Base-colour texture (sRGB). */
  map?: Texture | null;
  /** Pixels whose texture alpha is below this are discarded (cut-out leaves, fences). 0 = off. */
  alphaCutoff?: number;
  /** 1 = opaque. Below 1 (or with `transparent: true`) the mesh is alpha-blended, sorted back to front, and casts no shadow. */
  opacity?: number;
  transparent?: boolean;
  /** Tangent-space normal map (load it with `{ srgb: false }`) and how strongly it bends the normal (1 = as authored). */
  normalMap?: Texture | null;
  normalScale?: number;
  /** glTF-style packed map: green = roughness, blue = metalness (both multiply the factors). Load with `{ srgb: false }`. */
  metalnessRoughnessMap?: Texture | null;
  /** Emissive colour map (sRGB), multiplied with `emissive` x `emissiveIntensity`. */
  emissiveMap?: Texture | null;
  /** Ambient-occlusion map (red channel; load with `{ srgb: false }`). */
  aoMap?: Texture | null;
}

/**
 * How a mesh's surface looks: physically based (roughness / metalness) like everything else in the engine, so meshes light, shadow and
 * fog consistently with crowds, castles and terrain. Properties can be changed at any time.
 * @experimental
 */
export class Material {
  color: number;
  roughness: number;
  metalness: number;
  emissive: number;
  emissiveIntensity: number;
  map: Texture | null;
  alphaCutoff: number;
  opacity: number;
  transparent: boolean;
  normalMap: Texture | null;
  normalScale: number;
  metalnessRoughnessMap: Texture | null;
  emissiveMap: Texture | null;
  aoMap: Texture | null;
  /** True when the mesh must be drawn in the blended pass. */
  get isTransparent(): boolean { return this.transparent || this.opacity < 1; }
  constructor(o: MaterialOptions = {}) {
    this.color = o.color ?? 0xffffff;
    this.roughness = o.roughness ?? 0.8;
    this.metalness = o.metalness ?? 0;
    this.emissive = o.emissive ?? 0;
    this.emissiveIntensity = o.emissiveIntensity ?? 1;
    this.map = o.map ?? null;
    this.alphaCutoff = o.alphaCutoff ?? 0;
    this.opacity = o.opacity ?? 1;
    this.transparent = o.transparent ?? false;
    this.normalMap = o.normalMap ?? null;
    this.normalScale = o.normalScale ?? 1;
    this.metalnessRoughnessMap = o.metalnessRoughnessMap ?? null;
    this.emissiveMap = o.emissiveMap ?? null;
    this.aoMap = o.aoMap ?? null;
  }
}

const blitShader = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
struct VO { @builtin(position) p: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
  var q = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  var o: VO; o.p = vec4<f32>(q[i], 0.0, 1.0); o.uv = vec2<f32>(q[i].x * 0.5 + 0.5, 0.5 - q[i].y * 0.5); return o;
}
@fragment fn fs(in: VO) -> @location(0) vec4<f32> { return textureSample(src, samp, in.uv); }
`;
const blitCache = new WeakMap<GPUDevice, Map<GPUTextureFormat, { pipe: GPURenderPipeline; samp: GPUSampler }>>();
function blitFor(device: GPUDevice, format: GPUTextureFormat) {
  let m = blitCache.get(device);
  if (!m) { m = new Map(); blitCache.set(device, m); }
  let b = m.get(format);
  if (!b) {
    const module = device.createShaderModule({ code: blitShader, label: 'mipBlit' });
    b = {
      pipe: device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [{ format }] }, primitive: { topology: 'triangle-list' } }),
      samp: device.createSampler({ minFilter: 'linear', magFilter: 'linear' }),
    };
    m.set(format, b);
  }
  return b;
}

/** A 2D texture on the GPU. Create with `Texture.fromImage` (URL, Blob or ImageBitmap) or `Texture.fromPixels`. @experimental */
export class Texture {
  readonly view: GPUTextureView;
  private constructor(readonly gpu: GPUTexture, readonly width: number, readonly height: number) { this.view = gpu.createView(); }

  /** Upload decoded RGBA pixels (width * height * 4 bytes, sRGB unless `srgb` is false). */
  static fromPixels(device: GPUDevice, width: number, height: number, rgba: Uint8Array | Uint8ClampedArray, opts: { srgb?: boolean; mips?: boolean } = {}): Texture {
    const format: GPUTextureFormat = opts.srgb === false ? 'rgba8unorm' : 'rgba8unorm-srgb';
    const mips = opts.mips === false ? 1 : Math.floor(Math.log2(Math.max(width, height))) + 1;
    const gpu = device.createTexture({ size: [width, height], format, mipLevelCount: mips, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
    device.queue.writeTexture({ texture: gpu }, rgba as unknown as GPUAllowSharedBufferSource, { bytesPerRow: width * 4 }, [width, height]);
    Texture.generateMips(device, gpu, format, mips);
    return new Texture(gpu, width, height);
  }

  /** Load an image (URL string, Blob or already decoded ImageBitmap). */
  static async fromImage(device: GPUDevice, source: string | Blob | ImageBitmap, opts: { srgb?: boolean; mips?: boolean } = {}): Promise<Texture> {
    let bmp: ImageBitmap;
    if (typeof source === 'string') bmp = await createImageBitmap(await (await fetch(source)).blob(), { colorSpaceConversion: 'none' });
    else if (source instanceof Blob) bmp = await createImageBitmap(source, { colorSpaceConversion: 'none' });
    else bmp = source;
    const format: GPUTextureFormat = opts.srgb === false ? 'rgba8unorm' : 'rgba8unorm-srgb';
    const mips = opts.mips === false ? 1 : Math.floor(Math.log2(Math.max(bmp.width, bmp.height))) + 1;
    const gpu = device.createTexture({ size: [bmp.width, bmp.height], format, mipLevelCount: mips, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
    device.queue.copyExternalImageToTexture({ source: bmp }, { texture: gpu }, [bmp.width, bmp.height]);
    Texture.generateMips(device, gpu, format, mips);
    return new Texture(gpu, bmp.width, bmp.height);
  }

  private static generateMips(device: GPUDevice, tex: GPUTexture, format: GPUTextureFormat, levels: number) {
    if (levels <= 1) return;
    const { pipe, samp } = blitFor(device, format);
    const enc = device.createCommandEncoder({ label: 'mips' });
    for (let l = 1; l < levels; l++) {
      const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [
        { binding: 0, resource: tex.createView({ baseMipLevel: l - 1, mipLevelCount: 1 }) }, { binding: 1, resource: samp }] });
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView({ baseMipLevel: l, mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.draw(3); pass.end();
    }
    device.queue.submit([enc.finish()]);
  }
}

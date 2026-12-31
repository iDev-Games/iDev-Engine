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
  /**
   * Triplanar mapping: when > 0, every texture is projected from the three axes by WORLD position (no UVs needed, so sculpted and generated
   * meshes texture correctly) and blended by the surface normal. The number is how many cells one repeat of the texture covers (0.5 = a
   * 0.5 cell tile). Default 0 (use the mesh's UVs).
   */
  triplanar?: number;
  /**
   * Where triplanar mapping is anchored: 'object' (default) projects from the mesh's own coordinates, so the texture is attached to the object and
   * moves, tumbles and scales with it (balls, crates, soldiers); 'world' projects from world positions, so the texture stays put while things
   * move through it (a huge static ground or wall where seams between tiles of geometry must line up).
   */
  triplanarSpace?: 'object' | 'world';
  /** Clear coat 0..1 (default 0): a smooth glossy layer over the surface, as on car paint, lacquered wood or glazed ceramic: a sharp sun glint and a crisp sky reflection on top of a rougher base. */
  clearcoat?: number;
  /** SUBSURFACE SCATTERING (a cheap model, for skin, wax, leaves, ears): light bleeds round the terminator (a wrapped diffuse term tinted by `color`, default a warm red) and shows through thin parts lit from behind. `strength` 0 = off (default), 0.5 to 1 for skin. */
  subsurface?: { strength?: number; color?: number } | null;
  /** LIGHT THROUGH LEAVES (foliage cards): 0 = off (default), about 1 for needles and leaves. They glow when you look towards the sun through them and on the side that faces away from it, even inside the tree's own shadow. */
  translucency?: number;
  /**
   * WIND (grass, leaves, banners): the vertex shader sways the mesh. `strength` = how far (cells) a vertex at `height` (local y, in the mesh's own units) moves, `scale` = how many
   * gusts per cell of ground (0.15 is broad rolling waves, 1 is choppy), `speed` = gust rate (radians per second, 1.6 is a breeze). The sway grows with the square of the height, so
   * roots stay put; every instance gets its own phase from where it stands. Shadows follow the sway. @experimental
   */
  wind?: { strength: number; scale?: number; speed?: number; height?: number };
  /** Do not flip the normal on the back of a triangle (default: flip, right for solid thin objects). Leaf cards and grass blades set it: their vertex normals are authored to light the plant as a volume (up for grass, out of the crown for leaves), whichever side faces you. @experimental */
  keepNormals?: boolean;
  /**
   * WATER: flowing ripples on a ribbon whose UVs run u across (0..1) and v along the flow: the shader scrolls small waves along +v at `speed` (v units per second, 0.6 is a gentle
   * stream), tilts the normal by `ripple` (default 1) and adds foam where u nears the edges. Use with `transparent: true`, a dark colour and a low roughness. See `carveRiver`. @experimental
   */
  water?: { speed?: number; ripple?: number };
  /**
   * TERRAIN SPLATTING (`Terrain.addSplat` sets it up): `map` and `normalMap` are the 2 x 2 ground atlas of `splatAtlas()` and the shader blends grass, dirt, rock and sand by weights the mesh
   * carries (uv = rock, dirt; vertex alpha = 1 - sand). `tile` is how many cells one repeat of a layer covers (default 6); `macro` (default 2.0, 0 = off) is the strength of the large-scale layer (about 9 times bigger) that keeps far ground from going flat. @experimental
   */
  splat?: { tile?: number; macro?: number } | null;
  /**
   * WEATHERING for buildings, fences and walls (the base-colour texture stays underneath): `strength` 0..1.5 (0 = off) of an own tone per object, broad stains (`scale` cells across, default 7)
   * and rain streaks down the walls; `dirt` = height in cells of a dirty splash at the foot of the object (0 = none; the object's origin must be on the ground, as a building's is);
   * `moss` 0..1 on faces that look up (roofs, ledges). Needs the mesh normals. @experimental
   */
  weather?: { strength?: number; scale?: number; dirt?: number; moss?: number } | null;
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
  /** Cells per texture repeat for triplanar (world-position) mapping; 0 = use UVs. */
  triplanar: number;
  /** 'object' (default): triplanar textures move with the object; 'world': they stay fixed in space. */
  triplanarSpace: 'object' | 'world';
  /** Clear coat strength 0..1 (see MaterialOptions). */
  clearcoat: number;
  /** See `MaterialOptions.subsurface` (strength 0 = off). */
  subsurface: { strength: number; color: number };
  /** See `MaterialOptions.translucency`. */
  translucency: number;
  /** See `MaterialOptions.wind` (all 0 = still). */
  windStrength: number; windScale: number; windSpeed: number; windHeight: number;
  keepNormals: boolean;
  waterSpeed: number; waterRipple: number;
  /** Terrain splatting on (see `MaterialOptions.splat`). */
  splat: { tile: number; macro: number } | null;
  /** Weathering (see `MaterialOptions.weather`); assign `{ strength: 0.6, dirt: 1.2, moss: 0.3 }` to turn it on for an existing material. */
  weather: { strength?: number; scale?: number; dirt?: number; moss?: number } | null;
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
    this.triplanar = o.triplanar ?? 0;
    this.triplanarSpace = o.triplanarSpace ?? 'object';
    this.clearcoat = o.clearcoat ?? 0;
    this.subsurface = { strength: o.subsurface?.strength ?? 0, color: o.subsurface?.color ?? 0xc8402c };
    this.translucency = o.translucency ?? 0;
    this.windStrength = o.wind?.strength ?? 0; this.windScale = o.wind?.scale ?? 0.2; this.windSpeed = o.wind?.speed ?? 1.6; this.windHeight = o.wind?.height ?? 1;
    this.keepNormals = o.keepNormals ?? false;
    this.waterSpeed = o.water ? (o.water.speed ?? 0.6) : 0; this.waterRipple = o.water?.ripple ?? 1;
    this.splat = o.splat ? { tile: o.splat.tile ?? 6, macro: o.splat.macro ?? 2.0 } : null;
    this.weather = o.weather ?? null;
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

  /** Use a GPU texture you made (or render into) as a material map. */
  static wrap(gpu: GPUTexture): Texture { return new Texture(gpu, gpu.width, gpu.height); }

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

import commonWgsl from '../shaders/fluid_common.wgsl?raw';
import sceneWgsl from '../shaders/fluid_scene.wgsl?raw';
import boatWgsl from '../shaders/boat.wgsl?raw';
import noiseWgsl from '../shaders/noise.wgsl?raw';
import shadowWgsl from '../shaders/shadow.wgsl?raw';
import shadowSolidWgsl from '../shaders/shadow_solid.wgsl?raw';
import { ShadowMap } from './shadows';
import pbrWgsl from '../shaders/pbr.wgsl?raw';
import solidWgsl from '../shaders/fluid_solid.wgsl?raw';
import type { BoatState } from '../physics/boat';
import type { Crowd } from '../crowd/crowd';
import particlesWgsl from '../shaders/fluid_particles.wgsl?raw';
import blurWgsl from '../shaders/fluid_blur.wgsl?raw';
import compositeWgsl from '../shaders/fluid_composite.wgsl?raw';
import taaWgsl from '../shaders/taa.wgsl?raw';
import { warnOnce } from '../core/warn';
import { MotionPass, type MotionBlur, type MotionCamera, type Spin } from './motion';
import { RenderView, type RenderViewOptions } from './view';
import type { Mesh } from './sceneMesh';
import type { Environment } from './environment';
import bloomWgsl from '../shaders/bloom.wgsl?raw';
import type { OrbitCamera } from './camera';
import type { ParticleWorld } from '../physics/particles';
import type { GpuTimer } from '../core/timer';
import type { Gun } from '../battle/gun';
import type { SoftMesh } from './softMesh';
import { urlParams } from '../core/query';

/** GPU timer slots used by the fluid renderer (see GpuTimer). */
export const FLUID_SLOTS = { scene: 3, depth: 4, thick: 5, blur: 6, composite: 7 };

export interface FluidStyle {
  /** Splat radius in cells; > 0.5 so neighbouring particles overlap into a surface. */
  radius: number;
  /** Blur kernel radius in world units. */
  blurRadius: number;
  /** Depth-range sigma of the bilateral blur (world units). */
  blurRange: number;
  /** Number of H+V blur iterations (1..2). */
  blurIterations: number;
}

export const defaultFluidStyle: FluidStyle = {
  radius: Number(urlParams.get('fr')) || 1.0,
  blurRadius: 3.0,
  blurRange: 2.0,
  blurIterations: 2,
};

interface Targets {
  w: number;
  h: number;
  depthRaw: GPUTexture;
  blurA: GPUTexture;
  blurB: GPUTexture;
  thick: GPUTexture;
  sceneColor: GPUTexture;
  sceneDepth: GPUTexture;
  zbuf: GPUTexture;
  bgBlur: GPUBindGroup[]; // H raw->A, V A->B, H B->A
  bgComposite: GPUBindGroup;
  /** Temporal anti-aliasing: two history images and the composite that reads each. */
  taaTex: GPUTexture[];
  bgCompositeTaa: GPUBindGroup[];
  /** Bloom pyramid: level 0 is half resolution, each next level half again. */
  bloom: GPUTexture[];
  bgBloom: GPUBindGroup[];   // [0] sceneColor, [i] bloom[i-1] (used as the source of downsample i and upsample i-1)
}

/** A custom draw hook of the scene pass: see `FluidRenderer.customDraws`. */
export interface CustomDraw {
  /** Your compute passes: encoded every frame AFTER the particle world's simulation and BEFORE the shadow pass and everything drawn. */
  compute?(encoder: GPUCommandEncoder): void;
  /** Depth-only draw into the sun's shadow map (`depth32float`; `light` is the light's uniform: its first field is the view-projection `mat4x4<f32>`). Not called on frames the shadow map is reused. */
  drawShadow?(pass: GPURenderPassEncoder, light: GPUBuffer): void;
  draw(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap): void;
  prepare?(encoder: GPUCommandEncoder): void;
}

/**
 * Screen-space fluid renderer:
 *   scene -> particle depth -> particle thickness -> bilateral depth blur -> shade.
 */
export class FluidRenderer {
  style: FluidStyle = { ...defaultFluidStyle };
  /** Armies drawn into the scene (after the solid particles, sharing their depth buffer). */
  crowds: Crowd[] = [];
  /** Ranged-weapon projectile pools drawn after the crowds (see battle/gun.ts). */
  guns: Gun[] = [];
  /** Skinned render meshes that follow the physics (vehicles). While any exist the vehicle's physics cubes are hidden unless showNodes. */
  softMeshes: SoftMesh[] = [];
  /** Camera-facing impostor quads of far plants (`foliage/impostor.ts`: `ImpostorBatch`): drawn with the opaque scene, lit, shadowed and fogged like it. */
  impostors: CustomDraw[] = [];
  /**
   * YOUR OWN DRAWING in the opaque scene pass (same list as `impostors`): each entry's optional `prepare(encoder)` runs first (a compute pass, e.g. to choose what is visible) and
   * `draw(pass, camBuf, shadows)` records draws into the scene render pass, which has the scene colour and depth targets (`rgba16float` colour, `r32float` linear depth) and a
   * `depth32float` depth buffer. `camBuf` is the engine's camera uniform (the `Cam` struct of `shaders/fluid_common.wgsl`, bind it as group 0) and `shadows.bindGroup(pipeline)` the
   * sun shadow group 1, so your geometry is lit and shadowed like the rest. This is how a voxel game draws its own chunk meshes with per-block colour, light and ambient occlusion. @experimental
   */
  get customDraws(): CustomDraw[] { return this.impostors; }
  /**
   * Draw the lit solid / grain particles of the particle world? `null` (default) = automatic: yes unless the world is water. Set `false` when you draw the blocks yourself
   * (`customDraws`) and use the particle world only for the physics, or `true` to force them. @experimental
   */
  drawParticleSolids: boolean | null = null;
  /** General-purpose meshes (see render/sceneMesh.ts); `Engine` sets this. Drawn with the crowds, shadowed and fogged like them. */
  meshPass: {
    lightShadowSize: number;
    hasContent(): boolean;
    prepare(viewProj: ArrayLike<number>, eye: [number, number, number]): void;
    draw(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap): void;
    drawTransparent(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap): void;
    hasOverlay(): boolean;
    drawOverlay(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap): void;
    drawShadow(pass: GPURenderPassEncoder, lightBuf: GPUBuffer): void;
    drawView(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap, viewProj: ArrayLike<number>, eye: [number, number, number], hidden: (m: Mesh) => boolean, extra?: () => void): void;
    drawVelocity(pass: GPURenderPassEncoder, motion: MotionPass, cam: MotionCamera): Spin[];
    drawSoftVelocity(pass: GPURenderPassEncoder, motion: MotionPass, meshes: SoftMesh[]): void;
    renderLightShadows(encoder: GPUCommandEncoder): void;
  } | null = null;
  /** Debug: draw the physics nodes (cubes) of vehicles as well, like BeamNG's node view. */
  showNodes = false;
  /** The camera is inside the vehicle: glass panels are skipped. */
  cockpit = false;
  /** A skinned mesh stands in for every bonded physics node (castle); freed nodes still draw as rubble. */
  hideBondedNodes = false;
  /** Draw the engine debug frame (tank outline + grid). Off for the game and the army/model demos. */
  showFrame = true;
  /** Sun shadows: casters draw into this map every frame. */
  readonly shadows: ShadowMap;
  /** Region the shadow map covers (set per scene by the game; defaults to the whole tank). */
  shadowFocus: { center: [number, number, number]; radius: number } | null = null;
  private pShadowSolid!: GPURenderPipeline;
  private bgShadowSolid!: GPUBindGroup;

  private camBuf: GPUBuffer;
  private camData = new Float32Array(104);
  /** 0 = normal world, 1 = studio (neutral ground, flat backdrop), 2 = key (flat backdrop only, for silhouettes). Used by the model inspector. */
  studio: { mode: 0 | 1 | 2; color: [number, number, number] } = { mode: 0, color: [0.2, 0.2, 0.22] };
  /**
   * What is behind everything: null (default) is the world, with its endless ground and sky. A colour (sRGB hex, 0x000000 for black) draws NEITHER: no ground, no sky, no distance
   * haze, just that colour, and the pass that drew them is skipped. For rooms, boards, menus and space. Lighting and physics are unchanged (the ground still holds things up).
   */
  background: number | null = null;
  /** The linear value that comes out of tone mapping as `background` on screen. */
  private backdrop(): [number, number, number] {
    const hex = this.background ?? 0, inverse = (v: number) => {
      const y = Math.min(0.999, Math.pow(v / 255, 2.2)), a = 2.51 - y * 2.43, b = 0.03 - y * 0.59;          // tonemap (fluid_common.wgsl) run backwards
      return (-b + Math.sqrt(b * b + 4 * a * y * 0.14)) / (2 * a);
    };
    return [inverse((hex >> 16) & 255), inverse((hex >> 8) & 255), inverse(hex & 255)];
  }
  /**
   * The sun: `direction` points TOWARDS the sun (any length, but not straight down for the shadows' sake), `intensity` multiplies its light
   * (1 = default). It drives the lighting of everything (voxels, crowds, meshes, terrain), the sun shadows, the sky's sun disc and the fog
   * glow. The sky colour and ambient light do not change with it: a low sun with a blue sky is a stylised sunset, not a simulated one.
   */
  sun: { direction: [number, number, number]; intensity: number } = { direction: [0.5, 0.69, 0.44], intensity: 1 };
  /**
   * The atmosphere (what `DayNight` drives; the defaults are the clear-day look): `night` 0..1 shows stars, `overcast` 0..1 hides the sun disc and stars, `fog` multiplies the
   * fog density, `rain` 0..1 draws falling streaks; `skyTop` / `skyHorizon` are the sky colours (the fog takes the horizon one), `sunColor` the light colour from `sun.direction`
   * (linear, day is [3.1, 2.79, 2.29]), `ambient` tints and scales the sky-hemisphere ambient light, `cloudTint` multiplies the cloud colour and `cloudCover` adds to how much of
   * the sky they cover. @experimental
   */
  /**
   * VOLUMETRIC FOG and SUN SHAFTS (off by default, `density` 0): the composite pass marches 24 steps along every view ray (to the surface or `range` cells), the fog's density falling off
   * with height above the camera (`falloff` per cell), and at each step lights it with the sun THROUGH THE SHADOW MAP, so a tree, a wall or a cloud's shadow cuts shafts of light out of the mist;
   * `shafts` scales the sun's in-scattering (1 = default), `density` is per cell (about 0.0016 gives a morning mist; the atmosphere's `fog` multiplier scales it, so DayNight's haze and weather thicken it).
   */
  volumetricFog = { density: 0, falloff: 0.02, shafts: 1, range: 220 };
  atmosphere = { night: 0, overcast: 0, fog: 1, rain: 0, skyTop: [0.16, 0.36, 0.78] as [number, number, number], skyHorizon: [0.66, 0.76, 0.90] as [number, number, number], sunColor: [3.1, 2.79, 2.294] as [number, number, number], ambient: [1, 1, 1] as [number, number, number], ambientStrength: 1, cloudTint: [1, 1, 1] as [number, number, number], cloudCover: 0 };
  private blurBufH: GPUBuffer;
  private blurBufV: GPUBuffer;
  private blurData = new ArrayBuffer(32);

  private pScene!: GPURenderPipeline;
  private pLines!: GPURenderPipeline;
  private pDepth!: GPURenderPipeline;
  private pThick!: GPURenderPipeline;
  private pSolid!: GPURenderPipeline;
  private bgSolid!: GPUBindGroup;
  private pBlur!: GPUComputePipeline;
  private pComposite!: GPURenderPipeline;
  private env: Environment | null = null;
  /**
   * Image-based lighting: set an `Environment` (HDR file, image or procedural gradient) and every lit surface (terrain, voxels, crowds,
   * your meshes) gets its ambient light and reflections from it; null goes back to the built-in sky. @experimental
   */
  /**
   * Size of the shadow maps of point and spot lights (`castShadow`), in texels (default 512; 64 to 4096). 1024 or 2048 gives crisper shadows from lamps. Memory is 4 bytes a texel
   * for each of up to 16 layers (a spot uses 1, a point light 6): 64 MB at 1024 with all 16 in use. The sun's map is a separate thing.
   */
  get lightShadowSize(): number { return this.meshPass?.lightShadowSize ?? 512; }
  set lightShadowSize(v: number) { if (this.meshPass && Number.isFinite(v)) this.meshPass.lightShadowSize = Math.max(64, Math.min(4096, Math.round(v))); }
  get environment(): Environment | null { return this.env; }
  /** Point the sun (its light and shadows) at the brightest light in the current environment, honouring its rotation. No-op without one. */
  matchSunToEnvironment() { if (this.env) this.sun.direction = this.env.sunDirection(); }
  set environment(e: Environment | null) { this.env = e; this.shadows.setEnvironment(e); }
  private pBloomPre!: GPURenderPipeline;
  private pTaa!: GPURenderPipeline;
  private taaU!: GPUBuffer;
  private taaIdx = 0;
  private taaValid = false;
  private taaFrame = 0;
  private prevVP: Float32Array | null = null;
  private pBloomDown!: GPURenderPipeline;
  private pBloomUp!: GPURenderPipeline;
  private bloomBGL!: GPUBindGroupLayout;
  private bloomSamp!: GPUSampler;
  private bloomU!: GPUBuffer;
  /**
   * Bloom (glow around very bright pixels: the sun on metal, emissive materials, fire). `strength` 0 turns it off; `threshold` is the
   * HDR brightness where glow starts (about 1 = white), `knee` softens the start.
   */
  /** Re-render the sun shadow map every N frames (default 1; `engine.budget` raises it under load). */
  shadowInterval = 1;
  private shadowFrame = 0;
  bloom = { strength: 0.25, threshold: 1.0, knee: 0.6 };
  /**
   * Temporal anti-aliasing (default false): the camera jitters by a sub-pixel amount each frame and the frames are blended with the
   * reprojected history (clamped to the neighbourhood, so moving crowds and debris ghost little). Smooths foliage, wires and crowds far
   * beyond FXAA. Works on the opaque scene only: it switches itself off in frames that draw the water surface (the jitter would make
   * the water shimmer). Static pictures converge in about 16 frames. @experimental
   */
  taa = false;
  private taaUsed = false;
  private noTaaFrames = 0;
  /**
   * MOTION BLUR (off by default): `strength` is the share of the frame time the shutter is open (0.5 = a film camera). The camera and every
   * moving mesh blur by their own motion, fast-spinning meshes (wheels) along their arc. @experimental
   */
  motionBlur: MotionBlur = { strength: 0, maxPixels: 40, samples: 12 };
  private motion: MotionPass | null = null;
  /** Seconds of game time since the last drawn frame (the engine adds them up): the motion blur's exposure is measured against it. */
  frameTime = 0;
  private prevEye: [number, number, number] | null = null;
  private prevFwd: [number, number, number] = [0, 0, 1];
  /** Forget the previous frame (call after a camera cut or a teleport, so it is not blurred or ghosted). */
  resetMotion(): void { this.prevVP = null; this.taaValid = false; }
  /**
   * COLOUR GRADING of the finished picture: `exposure` multiplies the light before tone mapping; `contrast` and `saturation` 1 = unchanged;
   * `temperature` -1 (cool) .. 1 (warm); `shadows` and `highlights` tint the dark and the bright parts (0x808080 = no tint). @experimental
   */
  grade = { exposure: 1, contrast: 1, saturation: 1, temperature: 0, shadows: 0x808080, highlights: 0x808080 };
  private gradeBuf!: GPUBuffer;
  /** Extra camera views drawn into textures (mirrors, screens): see `addView`. */
  readonly views: RenderView[] = [];
  /** Draw a second camera into a texture each frame (a mirror: `mirror: true`, put `view.material()` on the glass, set `view.eye` / `view.target` every frame). @experimental */
  addView(o: RenderViewOptions = {}): RenderView {
    const v = new RenderView(this.device, o.width ?? 256, o.height ?? 128, o, (x) => { const i = this.views.indexOf(x); if (i >= 0) this.views.splice(i, 1); });
    this.views.push(v);
    return v;
  }
  /**
   * Depth of field (default off, `null`): the scene blurs away from the `focus` distance (cells from the camera). `aperture` is the
   * largest blur radius in pixels (default 10), `range` the half-width of the sharp zone around the focus in cells (default 4).
   * Applies to the opaque scene (terrain, crowds, meshes, solids); the water surface itself stays sharp. @experimental
   */
  dof: { focus: number; aperture?: number; range?: number } | null = null;
  private blurBGL!: GPUBindGroupLayout;
  private compositeBGL!: GPUBindGroupLayout;
  private bgSceneCam!: GPUBindGroup;
  private bgLinesCam!: GPUBindGroup;
  private bgDepth!: GPUBindGroup;
  private bgThick!: GPUBindGroup;
  private t?: Targets;

  private constructor(
    private device: GPUDevice,
    private context: GPUCanvasContext,
    private world: ParticleWorld,
    shadowSize = 4096,
  ) {
    const mkU = (size: number) =>
      device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.camBuf = mkU(this.camData.byteLength);
    this.blurBufH = mkU(32);
    this.blurBufV = mkU(32);
    this.shadows = new ShadowMap(device, shadowSize);
  }

  static async create(
    device: GPUDevice,
    context: GPUCanvasContext,
    format: GPUTextureFormat,
    world: ParticleWorld,
    shadowSize = 4096,
  ) {
    const r = new FluidRenderer(device, context, world, shadowSize);
    await r.build(format);
    return r;
  }

  private async build(format: GPUTextureFormat) {
    const d = this.device;
    const mod = (label: string, code: string) => d.createShaderModule({ label, code });
    const sceneMod = mod('fluidScene', commonWgsl + noiseWgsl + pbrWgsl + shadowWgsl + boatWgsl + sceneWgsl);
    const partMod = mod('fluidParticles', commonWgsl + particlesWgsl);
    const solidMod = mod('fluidSolid', commonWgsl + noiseWgsl + pbrWgsl + shadowWgsl + solidWgsl);
    const shadowSolidMod = mod('shadowSolid', shadowSolidWgsl);
    const blurMod = mod('fluidBlur', blurWgsl);
    const compMod = mod('fluidComposite', commonWgsl + noiseWgsl + shadowWgsl + compositeWgsl);

    const sceneTargets: GPUColorTargetState[] = [
      { format: 'rgba16float' },
      { format: 'r32float' },
    ];
    const lineTargets: GPUColorTargetState[] = [
      { format: 'rgba16float' },
      { format: 'r32float', writeMask: 0 }, // lines never touch scene depth
    ];
    const additive: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    };

    this.blurBGL = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32float' } },
      ],
    });
    const tex = (binding: number): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: GPUShaderStage.FRAGMENT,
      texture: { sampleType: 'unfilterable-float' },
    });
    this.compositeBGL = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        tex(1), tex(2), tex(3), tex(4),
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.gradeBuf = d.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'grade' });
    this.bloomBGL = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.bloomSamp = d.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.bloomU = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'bloomU' });
    const bloomMod = d.createShaderModule({ label: 'bloom', code: bloomWgsl });
    const bloomLayout = d.createPipelineLayout({ bindGroupLayouts: [this.bloomBGL] });
    const bloomPipe = (label: string, entry: string, additive: boolean) => d.createRenderPipeline({
      label, layout: bloomLayout,
      vertex: { module: bloomMod, entryPoint: 'vs' },
      fragment: {
        module: bloomMod, entryPoint: entry,
        targets: [{ format: 'rgba16float', blend: additive ? { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } : undefined }],
      },
      primitive: { topology: 'triangle-list' },
    });
    const taaMod = d.createShaderModule({ label: 'taa', code: commonWgsl + taaWgsl });
    this.pTaa = d.createRenderPipeline({ label: 'taa', layout: 'auto', vertex: { module: taaMod, entryPoint: 'vs_full' }, fragment: { module: taaMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] }, primitive: { topology: 'triangle-list' } });
    this.taaU = d.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'taaU' });
    this.pBloomPre = bloomPipe('bloomPre', 'fsPre', false);
    this.pBloomDown = bloomPipe('bloomDown', 'fsDown', false);
    this.pBloomUp = bloomPipe('bloomUp', 'fsUp', true);

    [this.pScene, this.pLines, this.pDepth, this.pThick, this.pBlur, this.pComposite] = await Promise.all([
      d.createRenderPipelineAsync({
        label: 'scene', layout: 'auto',
        vertex: { module: sceneMod, entryPoint: 'vs_full' },
        fragment: { module: sceneMod, entryPoint: 'fs_scene', targets: sceneTargets },
      }),
      d.createRenderPipelineAsync({
        label: 'lines', layout: 'auto',
        vertex: { module: sceneMod, entryPoint: 'vs_lines' },
        fragment: { module: sceneMod, entryPoint: 'fs_lines', targets: lineTargets },
        primitive: { topology: 'line-list' },
      }),
      d.createRenderPipelineAsync({
        label: 'fluidDepth', layout: 'auto',
        vertex: { module: partMod, entryPoint: 'vs' },
        fragment: { module: partMod, entryPoint: 'fs_depth', targets: [{ format: 'r32float' }] },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      d.createRenderPipelineAsync({
        label: 'fluidThickness', layout: 'auto',
        vertex: { module: partMod, entryPoint: 'vs' },
        fragment: { module: partMod, entryPoint: 'fs_thick', targets: [{ format: 'rg16float', blend: additive }] },
      }),
      d.createComputePipelineAsync({
        label: 'fluidBlur',
        layout: d.createPipelineLayout({ bindGroupLayouts: [this.blurBGL] }),
        compute: { module: blurMod, entryPoint: 'main' },
      }),
      d.createRenderPipelineAsync({
        label: 'fluidComposite',
        layout: d.createPipelineLayout({ bindGroupLayouts: [this.compositeBGL, this.shadows.receiverLayout] }),
        vertex: { module: compMod, entryPoint: 'vs_full' },
        fragment: { module: compMod, entryPoint: 'fs', targets: [{ format }] },
      }),
    ]);

    this.pSolid = await d.createRenderPipelineAsync({
      label: 'solidParticles', layout: 'auto',
      vertex: { module: solidMod, entryPoint: 'vs' },
      fragment: { module: solidMod, entryPoint: 'fs', targets: sceneTargets },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    const camEntry = [{ binding: 0, resource: { buffer: this.camBuf } }];
    this.bgSceneCam = d.createBindGroup({ layout: this.pScene.getBindGroupLayout(0), entries: camEntry });
    this.bgLinesCam = d.createBindGroup({ layout: this.pLines.getBindGroupLayout(0), entries: camEntry });
    const partEntries = [
      ...camEntry,
      { binding: 1, resource: { buffer: this.world.pos } },
      { binding: 2, resource: { buffer: this.world.vel } },
    ];
    this.bgDepth = d.createBindGroup({ layout: this.pDepth.getBindGroupLayout(0), entries: partEntries });
    this.bgThick = d.createBindGroup({ layout: this.pThick.getBindGroupLayout(0), entries: partEntries });
    this.bgSolid = d.createBindGroup({ layout: this.pSolid.getBindGroupLayout(0), entries: [...partEntries, { binding: 3, resource: { buffer: this.world.colors } }, { binding: 4, resource: { buffer: this.world.held } }, { binding: 5, resource: { buffer: this.world.heldParts } }] });
    this.pShadowSolid = await d.createRenderPipelineAsync({
      label: 'shadowSolid', layout: 'auto',
      vertex: { module: shadowSolidMod, entryPoint: 'vs' },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 },
    });
    this.bgShadowSolid = d.createBindGroup({
      layout: this.pShadowSolid.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.shadows.uniform } },
        { binding: 1, resource: { buffer: this.world.pos } },
        { binding: 2, resource: { buffer: this.world.vel } }, { binding: 3, resource: { buffer: this.world.held } }, { binding: 4, resource: { buffer: this.world.heldParts } },
      ],
    });
  }

  private ensureTargets(w: number, h: number): Targets {
    if (this.t && this.t.w === w && this.t.h === h) return this.t;
    if (this.t) {
      const o = this.t;
      [o.depthRaw, o.blurA, o.blurB, o.thick, o.sceneColor, o.sceneDepth, o.zbuf, ...o.bloom, ...o.taaTex].forEach((x) => x.destroy());
      this.taaValid = false;
    }
    const d = this.device;
    const RT = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const mk = (format: GPUTextureFormat, usage: number) =>
      d.createTexture({ size: [w, h], format, usage });
    const depthRaw = mk('r32float', RT);
    const blurA = mk('r32float', GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING);
    const blurB = mk('r32float', GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING);
    const thick = mk('rg16float', RT);
    const sceneColor = mk('rgba16float', RT);
    const sceneDepth = mk('r32float', RT);
    const zbuf = mk('depth32float', GPUTextureUsage.RENDER_ATTACHMENT);

    const blurBG = (buf: GPUBuffer, src: GPUTexture, dst: GPUTexture) =>
      d.createBindGroup({
        layout: this.blurBGL,
        entries: [
          { binding: 0, resource: { buffer: buf } },
          { binding: 1, resource: src.createView() },
          { binding: 2, resource: dst.createView() },
        ],
      });
    const bgBlur = [
      blurBG(this.blurBufH, depthRaw, blurA),
      blurBG(this.blurBufV, blurA, blurB),
      blurBG(this.blurBufH, blurB, blurA),
    ];
    const bloom: GPUTexture[] = [];
    for (let i = 0; i < 5; i++) {
      bloom.push(d.createTexture({ size: [Math.max(1, Math.ceil(w / 2 ** (i + 1))), Math.max(1, Math.ceil(h / 2 ** (i + 1)))], format: 'rgba16float', usage: RT, label: 'bloom' + i }));
    }
    const bloomBG = (view: GPUTextureView) => d.createBindGroup({
      layout: this.bloomBGL,
      entries: [{ binding: 0, resource: view }, { binding: 1, resource: this.bloomSamp }, { binding: 2, resource: { buffer: this.bloomU } }],
    });
    const bgBloom = [bloomBG(sceneColor.createView()), ...bloom.map((b) => bloomBG(b.createView()))];
    // temporal anti-aliasing: two history images; bgCompositeTaa[k] shows image k
    const taaTex = [0, 1].map(() => d.createTexture({ size: [w, h], format: 'rgba16float', usage: RT, label: 'taaHistory' }));
    const composite = (color: GPUTextureView) => this.compositeGroup(color, blurB, thick, sceneDepth, bloom[0]);
    const bgComposite = composite(sceneColor.createView());
    const bgCompositeTaa = taaTex.map((x) => composite(x.createView()));
    this.t = { w, h, depthRaw, blurA, blurB, thick, sceneColor, sceneDepth, zbuf, bgBlur, bgComposite, taaTex, bgCompositeTaa, bloom, bgBloom };
    return this.t;
  }

  private compositeGroup(color: GPUTextureView, blurB: GPUTexture, thick: GPUTexture, sceneDepth: GPUTexture, bloom0: GPUTexture): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.compositeBGL,
      entries: [
        { binding: 0, resource: { buffer: this.camBuf } }, { binding: 1, resource: blurB.createView() }, { binding: 2, resource: thick.createView() },
        { binding: 3, resource: color }, { binding: 4, resource: sceneDepth.createView() },
        { binding: 5, resource: bloom0.createView() }, { binding: 6, resource: this.bloomSamp }, { binding: 7, resource: { buffer: this.gradeBuf } },
      ],
    });
  }

  /** Draw the extra views (mirrors) with their own cameras, before the main scene pass. */
  private renderViews(encoder: GPUCommandEncoder) {
    for (const v of this.views) {
      if (!v.enabled || v.frame++ % Math.max(1, v.every) !== 0) continue;
      const m = v.matrices(), c = this.camData.slice();                  // the frame's atmosphere, sun and sky with this view's camera
      c.set(m.viewProj, 0); c.set([...m.right, 0], 16); c.set([...m.up, 0], 20); c.set([...m.forward, 0], 24); c.set([...m.eye, 0], 28);
      c.set([m.tanHalf, m.aspect, v.width, v.height], 32);
      this.device.queue.writeBuffer(v.camBuf, 0, c);
      v.sceneGroup ??= this.device.createBindGroup({ layout: this.pScene.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: v.camBuf } }] });
      const targets = (load: GPULoadOp): GPURenderPassColorAttachment[] => [
        { view: v.colorView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: load, storeOp: 'store' },
        { view: v.depthView, clearValue: { r: 1e9, g: 0, b: 0, a: 0 }, loadOp: load, storeOp: 'store' },
      ];
      const sky = encoder.beginRenderPass({ label: 'viewSky', colorAttachments: targets('clear') });
      sky.setPipeline(this.pScene); sky.setBindGroup(0, v.sceneGroup); sky.setBindGroup(1, this.shadows.bindGroup(this.pScene)); sky.draw(3);
      sky.end();
      const pass = encoder.beginRenderPass({ label: 'view', colorAttachments: targets('load'), depthStencilAttachment: { view: v.zView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
      this.meshPass?.drawView(pass, v.camBuf, this.shadows, m.viewProj, m.eye, (mesh) => v.hides(mesh), () => { for (const im of this.impostors) im.draw(pass, v.camBuf, this.shadows); });
      pass.end();
    }
  }

  render(
    encoder: GPUCommandEncoder,
    camera: OrbitCamera,
    sphere: [number, number, number, number],
    time: number,
    timer?: GpuTimer,
    boat?: BoatState,
    /** water: run the screen-space fluid passes; solids: draw lit solid/grain particles into the scene. */
    mode: { water: boolean; solids: boolean } = { water: true, solids: false },
  ) {
    const canvas = this.context.canvas as HTMLCanvasElement;
    const w = canvas.width;
    const h = canvas.height;
    const t = this.ensureTargets(w, h);
    const s = this.style;
    const { viewProj, right, up, forward, eye } = camera.matrices(w / h);
    const tanHalf = Math.tan((camera.override?.fov ?? camera.fov) / 2);

    // Mean chord of a unit-density sphere field: thickness = sum(chords) / (4/3 pi R^3).
    const thickScale = 1 / ((4 / 3) * Math.PI * s.radius ** 3);
    const c = this.camData;
    const useTaa = this.taa && !mode.water;
    // far trees shimmer and look speckled without TAA. Wait a second first: a game may switch it on after its first frames
    if (useTaa) this.noTaaFrames = 0;
    else if (this.impostors.some((i) => { const b = i as { needsTaa?: boolean; size?: number }; return !!b.needsTaa && !!b.size; }) && ++this.noTaaFrames === 60) {
      warnOnce('impostor-taa', mode.water
        ? 'far trees (impostors) need temporal anti-aliasing, and it is off while the world material is water or mixed: they will look speckled. Use mesh LODs for the far plants in this scene.'
        : 'far trees (impostors) need temporal anti-aliasing: set engine.renderer.taa = true, or they look speckled and shimmer.');
    }
    this.taaUsed = useTaa;
    if (useTaa) {                                                            // sub-pixel jitter (Halton 2, 3) so successive frames sample different positions
      const halton = (i: number, b: number) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
      const k = (this.taaFrame++ % 16) + 1, jx = (halton(k, 2) - 0.5) * 2 / w, jy = (halton(k, 3) - 0.5) * 2 / h;
      const vj = Float32Array.from(viewProj);
      for (let col = 0; col < 4; col++) { vj[col * 4] += jx * vj[col * 4 + 3]; vj[col * 4 + 1] += jy * vj[col * 4 + 3]; }
      c.set(vj, 0);
    } else c.set(viewProj, 0);
    c.set([...right, 0], 16);
    c.set([...up, 0], 20);
    c.set([...forward, 0], 24);
    c.set([...eye, 0], 28);
    c.set([tanHalf, w / h, w, h], 32);
    // info: x = splat radius (water splats overlap; solid spheres are drawn at true size),
    //       w = 1 when there is no fluid this frame (composite just shows the scene).
    c.set([mode.water ? s.radius : 0.52, this.world.count, thickScale, mode.water ? 0 : 1], 36);
    c.set(sphere, 40);
    // Sim walls sit 0.5 inside the domain; glass is inset so splats of radius R just touch it.
    c.set([...this.world.grid, mode.water ? s.radius - 0.5 : 0], 44); // floor sits at y=0 unless water splats poke below it
    c.set(boat?.enabled ? [boat.x, boat.y, boat.z, boat.yaw] : [0, 0, 0, 0], 48);
    c.set(boat?.enabled ? boat.dim : [0, 0, 0, 0], 52);
    c.set([this.world.solidCount, this.showFrame ? 1 : 0, time, this.world.vehicleStart], 56);
    c.set([this.world.wheelStart, this.softMeshes.length > 0 && !this.showNodes ? 1 : 0, this.cockpit ? 1 : 0, this.hideBondedNodes && !this.showNodes ? 1 : 0], 60);   // veh: first tyre id, hide vehicle nodes, cockpit   // ids below this are drawn as solids, the rest as water
    c.set([...this.sun.direction, this.sun.intensity], 64);                 // Cam.sun precedes Cam.studio in fluid_common.wgsl
    const back = this.background === null ? null : this.backdrop();
    c.set(back ? [2, ...back] : [this.studio.mode, ...this.studio.color], 68);
    c.set(this.dof && this.dof.focus > 0 ? [this.dof.focus, this.dof.aperture ?? 10, this.dof.range ?? 4, 0] : [0, 0, 0, 0], 72);
    { const a = this.atmosphere; c.set([a.night, a.overcast, back ? 0 : a.fog, a.rain, ...a.skyTop, 0, ...a.skyHorizon, 0, ...a.sunColor, 0, ...a.ambient, a.ambientStrength, ...a.cloudTint, a.cloudCover], 76); }
    { const f = this.volumetricFog; c.set([f.density, f.falloff, f.shafts, f.range], 100); }
    this.device.queue.writeBuffer(this.camBuf, 0, c);

    const focal = h / 2 / tanHalf;
    for (const [buf, dir] of [[this.blurBufH, [1, 0]], [this.blurBufV, [0, 1]]] as const) {
      const i = new Int32Array(this.blurData);
      const f = new Float32Array(this.blurData);
      i.set(dir, 0);
      f.set([s.blurRadius, s.blurRange, focal, 40, 0, 0], 2);
      this.device.queue.writeBuffer(buf, 0, this.blurData);
    }

    const ts = (slot: number) => timer?.writes(slot);

    // Cull + LOD-sort every army for this camera (feeds both the shadow pass and the scene pass).
    for (const crowd of this.crowds) crowd.cull(encoder, viewProj, eye);
    for (const im of this.impostors) im.compute?.(encoder);
    for (const sm of this.softMeshes) sm.skin(encoder);
    this.meshPass?.prepare(viewProj, eye);   // scene-graph world matrices, frustum culling, transparent sorting

    // 0. Sun shadow map: solid cubes and every crowd draw depth-only from the sun's point of view.
    if (this.shadowInterval <= 1 || this.shadowFrame++ % this.shadowInterval === 0) {
      const g = this.world.grid;
      const focus = this.shadowFocus ?? { center: [g[0] / 2, 0, g[2] / 2] as [number, number, number], radius: Math.max(g[0], g[2]) * 0.85 };
      this.shadows.update(focus.center, focus.radius, this.world.solidCount, this.sun.direction);
      const sp = this.shadows.begin(encoder);
      if (mode.solids && this.world.count > 0) {
        sp.setPipeline(this.pShadowSolid);
        sp.setBindGroup(0, this.bgShadowSolid);
        sp.draw(36, this.world.count);
      }
      for (const crowd of this.crowds) crowd.drawShadow(sp, this.shadows.uniform);
      for (const sm of this.softMeshes) sm.drawShadow(sp, this.shadows.uniform);
      for (const im of this.impostors) im.drawShadow?.(sp, this.shadows.uniform);
      this.meshPass?.drawShadow(sp, this.shadows.uniform);
      sp.end();
    }

    // 1. Opaque scene -> colour + depth.
    {
      const pass = encoder.beginRenderPass({
        label: 'scene',
        colorAttachments: [
          { view: t.sceneColor.createView(), clearValue: { r: back?.[0] ?? 0, g: back?.[1] ?? 0, b: back?.[2] ?? 0, a: 1 }, loadOp: 'clear', storeOp: 'store' },
          { view: t.sceneDepth.createView(), clearValue: { r: 1e9, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        ],
        timestampWrites: ts(FLUID_SLOTS.scene),
      });
      if (!back || sphere[3] > 0 || boat?.enabled) {           // with a plain background the clear is the whole picture (the demo ball and boat are drawn by this shader)
        pass.setPipeline(this.pScene);
        pass.setBindGroup(0, this.bgSceneCam);
        pass.setBindGroup(1, this.shadows.bindGroup(this.pScene));
        pass.draw(3);
      }
      if (this.showFrame) {
        pass.setPipeline(this.pLines);
        pass.setBindGroup(0, this.bgLinesCam);
        pass.draw(24);
      }
      pass.end();
    }

    // 1b. Solid / grain particles and crowds, lit, into the scene colour + depth (own depth buffer for sorting).
    for (const im of this.impostors) im.prepare?.(encoder);       // GPU-placed impostors: the compute pass that chooses the visible plants
    this.meshPass?.renderLightShadows(encoder);       // depth maps of shadow-casting point / spot lights (before the scene pass reads them)
    if (this.views.length) this.renderViews(encoder);
    if (mode.solids || this.crowds.length > 0 || this.softMeshes.length > 0 || this.impostors.length > 0 || this.meshPass?.hasContent()) {
      const pass = encoder.beginRenderPass({
        label: 'solidParticles',
        colorAttachments: [
          { view: t.sceneColor.createView(), loadOp: 'load', storeOp: 'store' },
          { view: t.sceneDepth.createView(), loadOp: 'load', storeOp: 'store' },
        ],
        depthStencilAttachment: {
          view: t.zbuf.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard',
        },
      });
      if (mode.solids) {
        pass.setPipeline(this.pSolid);
        pass.setBindGroup(0, this.bgSolid);
        pass.setBindGroup(1, this.shadows.bindGroup(this.pSolid));
        pass.draw(36, this.world.count); // a cube per particle
      }
      for (const crowd of this.crowds) crowd.draw(pass, this.camBuf, this.shadows);
      for (const gun of this.guns) gun.draw(pass, this.camBuf);
      for (const sm of this.softMeshes) sm.draw(pass, this.camBuf, this.shadows);
      this.meshPass?.draw(pass, this.camBuf, this.shadows);
      for (const im of this.impostors) im.draw(pass, this.camBuf, this.shadows);
      for (const sm of this.softMeshes) sm.drawGlass(pass, this.camBuf);
      this.meshPass?.drawTransparent(pass, this.camBuf, this.shadows);
      pass.end();
    }
    // 1c. The overlay (first-person weapon): same camera, depth buffer cleared, so it never clips into the world.
    if (this.meshPass?.hasOverlay()) {
      const pass = encoder.beginRenderPass({
        label: 'overlay',
        colorAttachments: [
          { view: t.sceneColor.createView(), loadOp: 'load', storeOp: 'store' },
          { view: t.sceneDepth.createView(), loadOp: 'load', storeOp: 'store' },
        ],
        depthStencilAttachment: { view: t.zbuf.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
      });
      this.meshPass.drawOverlay(pass, this.camBuf, this.shadows);
      pass.end();
    }

    // 2. Particle depth (sphere impostors with exact depth).
    if (mode.water) {
      const pass = encoder.beginRenderPass({
        label: 'fluidDepth',
        colorAttachments: [
          { view: t.depthRaw.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        ],
        depthStencilAttachment: {
          view: t.zbuf.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard',
        },
        timestampWrites: ts(FLUID_SLOTS.depth),
      });
      pass.setPipeline(this.pDepth);
      pass.setBindGroup(0, this.bgDepth);
      pass.draw(6, this.world.count);
      pass.end();
    }

    // 3. Thickness (+ speed for foam), additive.
    if (mode.water) {
      const pass = encoder.beginRenderPass({
        label: 'fluidThickness',
        colorAttachments: [
          { view: t.thick.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        ],
        timestampWrites: ts(FLUID_SLOTS.thick),
      });
      pass.setPipeline(this.pThick);
      pass.setBindGroup(0, this.bgThick);
      pass.draw(6, this.world.count);
      pass.end();
    }

    // 4. Bilateral blur: raw -> A (H) -> B (V) [-> A (H) -> B (V)]. Result always ends in B.
    if (mode.water) {
      const pass = encoder.beginComputePass({ label: 'fluidBlur', timestampWrites: ts(FLUID_SLOTS.blur) });
      pass.setPipeline(this.pBlur);
      const gx = Math.ceil(w / 8);
      const gy = Math.ceil(h / 8);
      const sequence = s.blurIterations >= 2 ? [0, 1, 2, 1] : [0, 1];
      for (const bg of sequence) {
        pass.setBindGroup(0, t.bgBlur[bg]);
        pass.dispatchWorkgroups(gx, gy);
      }
      pass.end();
    }

    // 4a. Motion vectors (for TAA and motion blur): the camera's motion everywhere, then the meshes that moved.
    let compositeBg = t.bgComposite;
    const blurOn = this.motionBlur.strength > 0;
    if (this.taaUsed || blurOn) {
      const motion = this.motion ??= new MotionPass(this.device);
      // a camera cut (a jump or a sharp turn in one frame) is not motion
      const e = this.prevEye, cut = !!e && (Math.hypot(eye[0] - e[0], eye[1] - e[1], eye[2] - e[2]) > 25 || forward[0] * this.prevFwd[0] + forward[1] * this.prevFwd[1] + forward[2] * this.prevFwd[2] < 0.5);
      if (cut) this.resetMotion();
      const cur = Float32Array.from(viewProj), known = !!this.prevVP;
      const mcam: MotionCamera = { curVP: cur, prevVP: this.prevVP ?? cur, jitVP: c.subarray(0, 16), eye, forward, right, up, tanHalf, aspect: w / h, shutter: this.motionBlur.strength / 60 / Math.min(0.1, Math.max(1 / 500, this.frameTime || 1 / 60)) };
      let spins: Spin[] = [];
      const depthView = t.sceneDepth.createView();
      motion.velocity(encoder, w, h, mcam, depthView, (pass) => {
        spins = this.meshPass?.drawVelocity(pass, motion, mcam) ?? [];
        this.meshPass?.drawSoftVelocity(pass, motion, this.softMeshes);
      });
      for (const sm of this.softMeshes) sm.keepPositions(encoder);
      let color: GPUTexture | GPUTextureView = t.sceneColor;
      // Temporal anti-aliasing: blend this frame into the reprojected history (opaque scene only).
      if (this.taaUsed) {
        this.device.queue.writeBuffer(this.taaU, 0, new Float32Array([0.1, this.taaValid && known ? 1 : 0, 0, 0]));
        const out = 1 - this.taaIdx;
        const bg = this.device.createBindGroup({ layout: this.pTaa.getBindGroupLayout(0), entries: [
          { binding: 1, resource: { buffer: this.taaU } }, { binding: 2, resource: t.sceneColor.createView() }, { binding: 3, resource: t.taaTex[this.taaIdx].createView() },
          { binding: 4, resource: motion.velView }, { binding: 5, resource: this.bloomSamp }, { binding: 6, resource: depthView }] });
        const p = encoder.beginRenderPass({ label: 'taa', colorAttachments: [{ view: t.taaTex[out].createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
        p.setPipeline(this.pTaa); p.setBindGroup(0, bg); p.draw(3); p.end();
        compositeBg = t.bgCompositeTaa[out];
        color = t.taaTex[out];
        this.taaIdx = out; this.taaValid = true;
      } else this.taaValid = false;
      if (blurOn && known) {
        const blurred = motion.blur(encoder, (color as GPUTexture).createView(), depthView, mcam, this.motionBlur, spins);
        compositeBg = this.compositeGroup(blurred, t.blurB, t.thick, t.sceneDepth, t.bloom[0]);
      }
      this.prevVP = cur; this.prevEye = [eye[0], eye[1], eye[2]]; this.prevFwd = [forward[0], forward[1], forward[2]];
    } else { this.taaValid = false; this.prevVP = null; this.prevEye = null; }
    {
      const g = this.grade, tint = (hex: number) => { const c3 = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((v) => (v - 128) / 255), mean = (c3[0] + c3[1] + c3[2]) / 3; return c3.map((v) => v - mean); };
      this.device.queue.writeBuffer(this.gradeBuf, 0, new Float32Array([g.exposure, g.contrast, g.saturation, g.temperature, ...tint(g.shadows), 0, ...tint(g.highlights), 0]));
    }

    // 4b. Bloom pyramid (or just clear level 0 when it is off, because the composite always reads it).
    {
      const b = this.bloom, n = t.bloom.length;
      const run = (label: string, pipe: GPURenderPipeline, srcBg: GPUBindGroup, dst: GPUTexture, load: GPULoadOp) => {
        const p = encoder.beginRenderPass({ label, colorAttachments: [{ view: dst.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: load, storeOp: 'store' }] });
        p.setPipeline(pipe); p.setBindGroup(0, srcBg); p.draw(3); p.end();
      };
      if (b.strength > 0) {
        this.device.queue.writeBuffer(this.bloomU, 0, new Float32Array([b.threshold, b.knee, b.strength, 0]));
        run('bloomPre', this.pBloomPre, t.bgBloom[0], t.bloom[0], 'clear');
        for (let i = 1; i < n; i++) run('bloomDown' + i, this.pBloomDown, t.bgBloom[i], t.bloom[i], 'clear');
        for (let i = n - 2; i >= 0; i--) run('bloomUp' + i, this.pBloomUp, t.bgBloom[i + 2], t.bloom[i], 'load');
      } else {
        const p = encoder.beginRenderPass({ label: 'bloomOff', colorAttachments: [{ view: t.bloom[0].createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
        p.end();
      }
    }

    // 5. Shade + composite to the canvas.
    {
      const pass = encoder.beginRenderPass({
        label: 'fluidComposite',
        colorAttachments: [
          {
            view: this.context.getCurrentTexture().createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store',
          },
        ],
        timestampWrites: ts(FLUID_SLOTS.composite),
      });
      pass.setPipeline(this.pComposite);
      pass.setBindGroup(0, compositeBg);
      pass.setBindGroup(1, this.shadows.explicitGroup());     // the fog is lit through the sun shadow map
      pass.draw(3);
      pass.end();
    }
  }
}

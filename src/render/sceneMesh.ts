import { Batcher } from './batch';
import { mergeInto, type MergeOptions, type Merged } from './merge';
import { lookAt, mul as mulM, perspective } from '../core/math';
import fluidCommonWgsl from '../shaders/fluid_common.wgsl?raw';
import noiseWgsl from '../shaders/noise.wgsl?raw';
import pbrWgsl from '../shaders/pbr.wgsl?raw';
import shadowWgsl from '../shaders/shadow.wgsl?raw';
import meshWgsl from '../shaders/mesh.wgsl?raw';
import meshShadowWgsl from '../shaders/mesh_shadow.wgsl?raw';
import type { Geometry } from './geometry';
import { hexToLinear, type Material, type Texture } from './material';
import type { ShadowMap } from './shadows';
import { MAX_SPINS, type MotionPass, type Spin, type MotionCamera } from './motion';
import type { SoftMesh } from './softMesh';

type V3 = [number, number, number];
type Q4 = [number, number, number, number];

/** Compose a column-major model matrix from translation, quaternion (x, y, z, w) and scale. */
export function composeMatrix(p: ArrayLike<number>, q: ArrayLike<number>, s: ArrayLike<number>, out: Float32Array = new Float32Array(16), o = 0) {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const xx = x * x, yy = y * y, zz = z * z;
  out[o] = (1 - 2 * (yy + zz)) * s[0]; out[o + 1] = 2 * (x * y + z * w) * s[0]; out[o + 2] = 2 * (x * z - y * w) * s[0]; out[o + 3] = 0;
  out[o + 4] = 2 * (x * y - z * w) * s[1]; out[o + 5] = (1 - 2 * (xx + zz)) * s[1]; out[o + 6] = 2 * (y * z + x * w) * s[1]; out[o + 7] = 0;
  out[o + 8] = 2 * (x * z + y * w) * s[2]; out[o + 9] = 2 * (y * z - x * w) * s[2]; out[o + 10] = (1 - 2 * (xx + yy)) * s[2]; out[o + 11] = 0;
  out[o + 12] = p[0]; out[o + 13] = p[1]; out[o + 14] = p[2]; out[o + 15] = 1;
  return out;
}

/** Normal matrix (inverse transpose of the upper 3x3, as a mat4) of a column-major model matrix, written to out[o..o+15]. */
export function normalMatrixOf(m: ArrayLike<number>, out: Float32Array, o: number) {
  const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
  const c00 = e * i - f * h, c01 = f * g - d * i, c02 = d * h - e * g;
  const c10 = c * h - b * i, c11 = a * i - c * g, c12 = b * g - a * h;
  const c20 = b * f - c * e, c21 = c * d - a * f, c22 = a * e - b * d;
  const det = a * c00 + b * c01 + c * c02;
  const k = Math.abs(det) < 1e-12 ? 0 : 1 / det;
  out[o] = c00 * k; out[o + 1] = c10 * k; out[o + 2] = c20 * k; out[o + 3] = 0;
  out[o + 4] = c01 * k; out[o + 5] = c11 * k; out[o + 6] = c21 * k; out[o + 7] = 0;
  out[o + 8] = c02 * k; out[o + 9] = c12 * k; out[o + 10] = c22 * k; out[o + 11] = 0;
  out[o + 12] = 0; out[o + 13] = 0; out[o + 14] = 0; out[o + 15] = 1;
}

/** a * b for column-major 4x4 matrices. */
export function multiplyMatrices(a: ArrayLike<number>, b: ArrayLike<number>, out: Float32Array = new Float32Array(16)): Float32Array {
  const r = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + row] * b[c * 4 + k];
    r[c * 4 + row] = s;
  }
  out.set(r);
  return out;
}

const qmul = (a: Q4, b: Q4): Q4 => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/** Six frustum planes (nx, ny, nz, d; inside = positive) from a column-major view-projection matrix (WebGPU depth 0..1). */
export function frustumPlanesOf(m: ArrayLike<number>): Float32Array {
  const row = (i: number) => [m[i], m[4 + i], m[8 + i], m[12 + i]];
  const r0 = row(0), r1 = row(1), r2 = row(2), r3 = row(3);
  const planes = [
    r3.map((v, i) => v + r0[i]), r3.map((v, i) => v - r0[i]),
    r3.map((v, i) => v + r1[i]), r3.map((v, i) => v - r1[i]),
    r2.slice(), r3.map((v, i) => v - r2[i]),
  ];
  const out = new Float32Array(24);
  planes.forEach((p, k) => { const l = Math.hypot(p[0], p[1], p[2]) || 1; out.set([p[0] / l, p[1] / l, p[2] / l, p[3] / l], k * 4); });
  return out;
}

/**
 * Anything with a place in the world: position, rotation (quaternion x, y, z, w), scale and a list of children whose transforms
 * are relative to it. `Mesh`, `Group` and `PointLight` are Object3Ds. Add roots with `engine.scene.add(...)`.
 * @experimental
 */
export class Object3D {
  position: V3 = [0, 0, 0];
  quaternion: Q4 = [0, 0, 0, 1];
  scale: V3 = [1, 1, 1];
  visible = true;
  name = '';
  parent: Object3D | null = null;
  readonly children: Object3D[] = [];
  /** World transform (column-major 4x4), refreshed by `updateWorldMatrix` (the renderer does this every frame). */
  readonly worldMatrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  protected manual: Float32Array | null = null;
  private local = new Float32Array(16);

  add(...objects: Object3D[]): this {
    for (const o of objects) { o.parent?.remove(o); o.parent = this; this.children.push(o); }
    return this;
  }
  remove(...objects: Object3D[]): this {
    for (const o of objects) { const i = this.children.indexOf(o); if (i >= 0) { this.children.splice(i, 1); o.parent = null; } }
    return this;
  }
  /** Rotation from Euler angles in radians, applied in X, then Y, then Z order (like three.js's default). */
  setEuler(x: number, y: number, z: number): this {
    const qx: Q4 = [Math.sin(x / 2), 0, 0, Math.cos(x / 2)], qy: Q4 = [0, Math.sin(y / 2), 0, Math.cos(y / 2)], qz: Q4 = [0, 0, Math.sin(z / 2), Math.cos(z / 2)];
    this.quaternion = qmul(qmul(qx, qy), qz);
    return this;
  }
  /** Use this 4x4 instead of position / quaternion / scale (pass null to go back). */
  setMatrix(m: ArrayLike<number> | null): this { this.manual = m ? Float32Array.from(m) : null; return this; }
  /** Recompute `worldMatrix` (parent world x local) for this object and everything below it. */
  updateWorldMatrix(parentWorld?: Float32Array): void {
    if (this.manual) this.local.set(this.manual); else composeMatrix(this.position, this.quaternion, this.scale, this.local);
    if (parentWorld) multiplyMatrices(parentWorld, this.local, this.worldMatrix); else this.worldMatrix.set(this.local);
    for (const c of this.children) c.updateWorldMatrix(this.worldMatrix);
  }
  /** Visit this object and every descendant (parents first). */
  traverse(fn: (o: Object3D) => void): void { fn(this); for (const c of this.children) c.traverse(fn); }
  /** World-space position (valid after the renderer's per-frame update, or after calling `updateWorldMatrix`). */
  getWorldPosition(): V3 { return [this.worldMatrix[12], this.worldMatrix[13], this.worldMatrix[14]]; }
  /** True when this object and all its ancestors are visible. */
  get worldVisible(): boolean { return this.visible && (!this.parent || this.parent.worldVisible); }
}

/** An empty node to group objects and move them together. @experimental */
export class Group extends Object3D {}

/**
 * The bones of a skinned mesh: the nodes that act as joints and each joint's inverse bind matrix (column-major mat4, 16 floats per
 * joint, stored one after another). Move / animate the joint nodes and the skinned vertices follow.
 * @experimental
 */
export class Skeleton {
  constructor(public joints: Object3D[], public inverseBindMatrices: Float32Array) {}
  /** Joint matrices for the GPU: each joint's world matrix times its inverse bind matrix (needs up-to-date world matrices). */
  computeMatrices(out: Float32Array = new Float32Array(this.joints.length * 16)): Float32Array {
    const tmp = new Float32Array(16);
    for (let k = 0; k < this.joints.length; k++) {
      multiplyMatrices(this.joints[k].worldMatrix, this.inverseBindMatrices.subarray(k * 16, k * 16 + 16), tmp);
      out.set(tmp, k * 16);
    }
    return out;
  }
}

/**
 * A geometry with a material at a place in the world: the basic thing you draw (`engine.scene.add(mesh)`).
 * @experimental
 */
export class Mesh extends Object3D {
  /** For a skinned mesh (geometry with joints + weights): the bones that deform it. The mesh's own transform is then ignored (glTF rule). */
  skeleton: Skeleton | null = null;
  /** Casts a sun shadow (default true; transparent meshes never do). Every mesh receives shadows. */
  castShadow = true;
  /** Skip drawing when the mesh is outside the camera frustum (default true; ignored for InstancedMesh). */
  frustumCulled = true;
  /** Draw this mesh's own motion into the motion vectors (motion blur, TAA). Set false for instances that change which thing they are from frame to frame. */
  motionVectors = true;
  /** Draw it in one call together with other meshes that share its geometry and material (default true; see `Scene.autoBatch`). */
  autoBatch = true;
  /** Draw it (default true). False keeps it in the scene for picking and raycasts but not on screen (what `scene.merge` does with the originals). */
  drawn = true;
  /** Rays can hit it (default true). */
  pickable = true;
  /** TRANSPARENT meshes only: lower numbers are drawn first (default 0; equal numbers are drawn far to near). For flat layers on one another: a painted picture under a ring. */
  renderOrder = 0;
  /** Blend-shape weights, one per `geometry.morphTargets` entry (typically 0..1). Set them every frame, or let an `AnimationMixer` play a glTF "weights" animation. */
  morphWeights: number[];
  constructor(public geometry: Geometry, public material: Material) {
    super();
    this.morphWeights = new Array(geometry.morphTargets.length).fill(0);
  }
  /** Set one blend-shape weight by index or target name. */
  setMorph(target: number | string, weight: number) {
    const i = typeof target === 'number' ? target : this.geometry.morphTargets.findIndex((m) => m.name === target);
    if (i < 0 || i >= this.geometry.morphTargets.length) throw new Error('Mesh.setMorph: no morph target "' + target + '"');
    this.morphWeights[i] = weight;
  }
  /** The vertex positions as drawn right now (local space): the base shape, or base + weighted morph targets. Used by picking. */
  currentPositions(): Float32Array {
    return this.geometry.hasMorph && this.morphWeights.some((w) => w !== 0) ? this.geometry.morphedPositions(this.morphWeights) : this.geometry.positions;
  }
  /** Instances drawn by this mesh (1 for a Mesh; set by InstancedMesh). */
  get instanceCount(): number { return 1; }
}

/** Many copies of one geometry + material in a single draw call. Set each instance's transform with `setMatrixAt` / `setTRSAt`. @experimental */
export class InstancedMesh extends Mesh {
  /** model matrix + normal matrix (32 floats) per instance, relative to the mesh's own world transform */
  readonly matrices: Float32Array<ArrayBuffer>;
  dirty = true;
  /** How many of the `count` instances are drawn (the first ones). Default all; a plant field draws only the ones it placed. */
  visibleCount = -1;
  /**
   * GPU-DRIVEN instances: a compute pass (`GpuInstancePlacer`) fills `buffer` (32 floats per instance, like `matrices`) and counts them into `args` (5 u32: index count, INSTANCE COUNT, 0, 0, 0), and the
   * mesh is drawn with `drawIndexedIndirect`: the CPU never sees which instances are visible. `matrices` is unused then.
   */
  gpu: { buffer: GPUBuffer; args: GPUBuffer } | null = null;
  constructor(geometry: Geometry, material: Material, readonly count: number) {
    super(geometry, material);
    this.frustumCulled = false;
    this.matrices = new Float32Array(count * 32);
    for (let i = 0; i < count; i++) this.setTRSAt(i, [0, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
  }
  override get instanceCount(): number { return this.gpu ? this.count : this.visibleCount < 0 ? this.count : Math.min(this.count, this.visibleCount); }
  setMatrixAt(i: number, m: ArrayLike<number>): void {
    for (let k = 0; k < 16; k++) this.matrices[i * 32 + k] = m[k];
    this.normalKeepColor(i, m);
    this.dirty = true;
  }
  setTRSAt(i: number, p: ArrayLike<number>, q: ArrayLike<number>, s: ArrayLike<number>): void {
    composeMatrix(p, q, s, this.matrices, i * 32);
    this.normalKeepColor(i, this.matrices.subarray(i * 32, i * 32 + 16));
    this.dirty = true;
  }
  /** Rewrite instance i's normal matrix without losing the colour kept in its unused last column. */
  private normalKeepColor(i: number, m: ArrayLike<number>): void {
    const o = i * 32 + 16, a = this.matrices, r = a[o + 12], g = a[o + 13], b = a[o + 14];
    normalMatrixOf(m, a, o);
    a[o + 12] = r; a[o + 13] = g; a[o + 14] = b;
  }
  /**
   * Tint instance `i`: the colour MULTIPLIES the material's colour (and texture and vertex colours), so give the material a white `color` for the colour to show as given.
   * `color` is a hex number (0xff8800, sRGB like `Material.color`) or `[r, g, b]` in 0..1 sRGB. Instances never coloured stay untinted. Survives later `setMatrixAt` / `setTRSAt`. @experimental
   */
  setColorAt(i: number, color: number | ArrayLike<number>): void {
    const c = typeof color === 'number' ? [((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255] : [color[0], color[1], color[2]];
    const lin = (v: number) => Math.pow(Math.max(0, v), 2.2), o = i * 32 + 16;
    // stored as (tint - 1): 0 means "no tint", which is what instances written by the GPU placers have in this slot
    this.matrices[o + 12] = lin(c[0]) - 1; this.matrices[o + 13] = lin(c[1]) - 1; this.matrices[o + 14] = lin(c[2]) - 1;
    this.dirty = true;
  }
}

/** A light that shines in all directions and lights MESHES only (the sun, sky and ambient are the world's). Up to `scene.maxLights` (default 16, at most 32) point + spot lights are used per frame, the nearest to the camera when there are more. @experimental */
export class PointLight extends Object3D {
  /** Cast shadows from meshes (`castShadow` meshes only). At most 16 shadow layers per frame are available: a spot light uses 1, a point light 6; the first lights in scene order win. */
  castShadow = false;
  constructor(position: V3 = [0, 5, 0], public color = 0xffffff, public intensity = 40, public range = 30) {
    super();
    this.position = position;
  }
}

/**
 * A cone of light (torch, car headlight, stage spot). `direction` is where it points in the parent's space (rotated by the parent
 * group, so a spot inside a car group follows the car); `angle` is the half-angle of the full-intensity-to-edge cone in radians and
 * `penumbra` (0..1) the fraction of it that fades out. Lights meshes only, no shadows. @experimental
 */
export class SpotLight extends PointLight {
  constructor(
    position: V3 = [0, 5, 0],
    public direction: V3 = [0, -1, 0],
    public angle = 0.5,
    public penumbra = 0.3,
    color = 0xffffff,
    intensity = 80,
    range = 40,
  ) {
    super(position, color, intensity, range);
  }
  /** World-space unit direction. */
  getWorldDirection(): V3 {
    const m = this.worldMatrix, d = this.direction;
    const x = m[0] * d[0] + m[4] * d[1] + m[8] * d[2], y = m[1] * d[0] + m[5] * d[1] + m[9] * d[2], z = m[2] * d[0] + m[6] * d[1] + m[10] * d[2];
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  }
}

/** Light slots in the mesh shader's uniform (also the cap of `Scene.maxLights`). */
export const MAX_LIGHT_SLOTS = 32;

/**
 * The root of everything the general mesh renderer draws. `engine.scene` is one. `add` takes meshes, groups and lights; `meshes` and
 * `lights` list every descendant (visible or not). @experimental
 */
export class Scene {
  readonly roots: Object3D[] = [];
  /** How many point / spot lights are used per frame (1 to 32, default 16). Beyond it the lights outside the view are dropped and the nearest to the camera win. Every extra light costs a little in every lit pixel it reaches. */
  maxLights = 16;
  /** Add objects. Passing something that already has a parent adds the TOP of its hierarchy instead (so `scene.add(...gltf.meshes)` keeps the model together). */
  add(...objects: Object3D[]): this {
    for (const o of objects) { let top = o; while (top.parent) top = top.parent; if (!this.roots.includes(top)) this.roots.push(top); }
    return this;
  }
  remove(...objects: Object3D[]): this {
    for (const o of objects) { let top = o; while (top.parent) top = top.parent; const i = this.roots.indexOf(top); if (i >= 0) this.roots.splice(i, 1); }
    return this;
  }
  clear(): this { this.roots.length = 0; return this; }
  /**
   * The OVERLAY: objects drawn after everything else with the depth buffer cleared, so they can never poke into a wall: a first-person weapon and hands (see `Viewmodel`). They use the
   * normal camera, so place them in WORLD space in front of it (nearer than the camera's near plane, 0.25 cells in first person, they vanish). They do not cast shadows or take part in picking.
   */
  readonly overlay: Object3D[] = [];
  addOverlay(...objects: Object3D[]): this { for (const o of objects) { let top = o; while (top.parent) top = top.parent; if (!this.overlay.includes(top)) this.overlay.push(top); } return this; }
  removeOverlay(...objects: Object3D[]): this { for (const o of objects) { let top = o; while (top.parent) top = top.parent; const i = this.overlay.indexOf(top); if (i >= 0) this.overlay.splice(i, 1); } return this; }
  get overlayMeshes(): Mesh[] { const out: Mesh[] = []; for (const r of this.overlay) r.traverse((o) => { if (o instanceof Mesh) out.push(o); }); return out; }
  /** Every Mesh in the scene, descendants included. */
  get meshes(): Mesh[] { const out: Mesh[] = []; for (const r of this.roots) r.traverse((o) => { if (o instanceof Mesh) out.push(o); }); return out; }
  /** Every PointLight in the scene, descendants included. */
  get lights(): PointLight[] { const out: PointLight[] = []; for (const r of this.roots) r.traverse((o) => { if (o instanceof PointLight) out.push(o); }); return out; }
  /**
   * AUTOMATIC BATCHING (default true): meshes that share a geometry and a material are drawn together, so thousands of separate boxes, posts or windows cost about what one
   * `InstancedMesh` does. Nothing changes for your code: they stay separate objects you can move, hide, pick and remove.
   */
  autoBatch = true;
  /**
   * MERGE static meshes with different shapes into one per material and patch of ground (a town's walls and roofs): far fewer draw calls. `root` is a group (or mesh) already in
   * the scene. The originals stay for picking and raycasts but are no longer drawn, so moving one afterwards shows nothing until you `release()` and merge again. Left alone:
   * instanced, skinned, morphing and transparent meshes, and materials with wind, weathering or object-space triplanar textures.
   */
  merge(root: Object3D, options?: MergeOptions): Merged {
    return mergeInto(root, (g) => this.add(g), (g) => this.remove(g), options);
  }
  /** Refresh every world matrix. */
  update(): void { for (const r of this.roots) r.updateWorldMatrix(); for (const r of this.overlay) r.updateWorldMatrix(); }
}

interface GeoGpu { vb: GPUBuffer; ib: GPUBuffer; indexCount: number; version: number; cpu?: ArrayBuffer; skin?: GPUBuffer; morph?: GPUBuffer }
interface MeshGpu {
  inst: GPUBuffer; cap: number; uni: GPUBuffer; uSent?: Float32Array; last: Float32Array; joints?: GPUBuffer; jointCap: number; jointFrame?: number;
  bg: Map<GPUBuffer, Map<GPURenderPipeline, { key: unknown[]; group: GPUBindGroup }>>;    // per camera buffer: a mirror view has its own
  bgShadow?: Map<GPUBuffer, { key: unknown[]; group: GPUBindGroup }>;
}

const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Draws a Scene into the engine's scene and shadow passes. Created by `Engine`; the renderer calls prepare / draw / drawShadow / drawTransparent. */
export class MeshPass {
  private pDraw: GPURenderPipeline | null = null;
  private pBlend: GPURenderPipeline | null = null;
  private pShadow: GPURenderPipeline | null = null;
  private pDrawS: GPURenderPipeline | null = null;     // skinned variants
  private pBlendS: GPURenderPipeline | null = null;
  private pShadowS: GPURenderPipeline | null = null;
  private frameNo = 0;
  /** Joint matrices of the skeletons met this frame (a car of fifteen meshes shares one skeleton: its matrices are worked out once). */
  private skinCache = new Map<Skeleton, Float32Array>();
  private geos = new WeakMap<Geometry, GeoGpu>();
  private boundsCache = new WeakMap<Geometry, { c: V3; r: number; version: number }>();
  private meshes = new WeakMap<Mesh, MeshGpu>();
  private lightBuf: GPUBuffer;
  private white: GPUTexture;
  private whiteView: GPUTextureView;
  private sampler: GPUSampler;
  private uniData = new Float32Array(88);
  private skelBufs = new WeakMap<object, { buf: GPUBuffer; cap: number; frame: number }>();
  private morphDummy!: GPUBuffer;
  private lightData = new ArrayBuffer(16 + MAX_LIGHT_SLOTS * 64);
  private opaque: Mesh[] = [];
  private blended: Mesh[] = [];
  private casters: Mesh[] = [];
  private lights: PointLight[] = [];
  private vmOpaque: Mesh[] = [];
  private vmBlended: Mesh[] = [];
  private prepared = false;
  /** Meshes skipped by frustum culling in the last frame (for tests and stats). */
  culled = 0;
  /** Meshes drawn (opaque + blended) in the last frame. */
  drawn = 0;

  constructor(private device: GPUDevice, readonly scene: Scene) {
    this.lightBuf = device.createBuffer({ size: 16 + MAX_LIGHT_SLOTS * 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'meshLights' });
    this.white = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: this.white }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
    this.whiteView = this.white.createView();
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 4 });
  }

  hasContent(): boolean { return this.scene.roots.length > 0 && this.scene.meshes.some((m) => m.worldVisible); }

  private pipelines() {
    if (this.pDraw) return;
    const d = this.device;
    const layout = (locs: number[]): GPUVertexBufferLayout => ({
      arrayStride: 36,
      attributes: ([
        { shaderLocation: 0, offset: 0, format: 'float32x3' as GPUVertexFormat },
        { shaderLocation: 1, offset: 12, format: 'float32x3' as GPUVertexFormat },
        { shaderLocation: 2, offset: 24, format: 'float32x2' as GPUVertexFormat },
        { shaderLocation: 3, offset: 32, format: 'unorm8x4' as GPUVertexFormat },
      ]).filter((a) => locs.includes(a.shaderLocation)),
    });
    const skinLayout: GPUVertexBufferLayout = {
      arrayStride: 24,
      attributes: [{ shaderLocation: 4, offset: 0, format: 'uint16x4' }, { shaderLocation: 5, offset: 8, format: 'float32x4' }],
    };
    const mod = d.createShaderModule({ label: 'sceneMesh', code: [fluidCommonWgsl, noiseWgsl, pbrWgsl, shadowWgsl, meshWgsl].join('\n') });
    const smod = d.createShaderModule({ label: 'sceneMeshShadow', code: meshShadowWgsl });
    const blend: GPUBlendState = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };
    const make = (skinned: boolean) => {
      const vs = skinned ? 'vsSkin' : 'vs';
      return {
        draw: d.createRenderPipeline({
          label: 'sceneMesh' + (skinned ? 'Skin' : ''), layout: 'auto',
          vertex: { module: mod, entryPoint: vs, buffers: skinned ? [layout([0, 1, 2, 3]), skinLayout] : [layout([0, 1, 2, 3])] },
          fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }, { format: 'r32float' }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        blend: d.createRenderPipeline({
          label: 'sceneMeshBlend' + (skinned ? 'Skin' : ''), layout: 'auto',
          vertex: { module: mod, entryPoint: vs, buffers: skinned ? [layout([0, 1, 2, 3]), skinLayout] : [layout([0, 1, 2, 3])] },
          fragment: { module: mod, entryPoint: 'fsBlend', targets: [{ format: 'rgba16float', blend }, { format: 'r32float', writeMask: 0 }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less' },
        }),
        shadow: d.createRenderPipeline({
          label: 'sceneMeshShadow' + (skinned ? 'Skin' : ''), layout: 'auto',
          vertex: { module: smod, entryPoint: vs, buffers: skinned ? [layout([0]), skinLayout] : [layout([0, 2])] },
          ...(skinned ? {} : { fragment: { module: smod, entryPoint: 'fsShadow', targets: [] } }),
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 3, depthBiasSlopeScale: 2.0 },
        }),
      };
    };
    const rigid = make(false), skin = make(true);
    this.pDraw = rigid.draw; this.pBlend = rigid.blend; this.pShadow = rigid.shadow;
    this.pDrawS = skin.draw; this.pBlendS = skin.blend; this.pShadowS = skin.shadow;
  }

  private geo(g: Geometry): GeoGpu {
    let r = this.geos.get(g);
    if (r && r.version !== g.version) {                       // touched: repack and upload the vertices that changed, into a copy kept for meshes that move
      const [first, count] = g.takeChanges(r.version);
      if (!r.cpu) r.cpu = g.interleave(); else g.interleave(r.cpu, first, count);
      if (count) this.device.queue.writeBuffer(r.vb, first * 36, r.cpu, first * 36, count * 36);
      r.version = g.version;
    }
    if (!r) {
      const vdata = g.interleave();
      const vb = this.device.createBuffer({ size: Math.max(16, vdata.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, label: 'meshVB' });
      this.device.queue.writeBuffer(vb, 0, vdata);
      const ib = this.device.createBuffer({ size: Math.max(16, g.indices.byteLength), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST, label: 'meshIB' });
      this.device.queue.writeBuffer(ib, 0, g.indices as unknown as GPUAllowSharedBufferSource);
      r = { vb, ib, indexCount: g.indexCount, version: g.version };
      if (g.isSkinned) {
        const sd = g.skinBuffer();
        r.skin = this.device.createBuffer({ size: Math.max(16, sd.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, label: 'meshSkinVB' });
        this.device.queue.writeBuffer(r.skin, 0, sd);
      }
      this.geos.set(g, r);
      const gpu = r;
      if (g.hasMorph) {
        const md = g.morphBuffer();
        gpu.morph = this.device.createBuffer({ size: Math.max(32, md.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'meshMorph' });
        this.device.queue.writeBuffer(gpu.morph, 0, md as unknown as GPUAllowSharedBufferSource);
      }
      g.onDispose(() => { gpu.vb.destroy(); gpu.ib.destroy(); gpu.skin?.destroy(); gpu.morph?.destroy(); this.geos.delete(g); });
    }
    return r;
  }

  /** Bounding sphere of a (single) mesh in world space. */
  private worldSphere(m: Mesh): { c: V3; r: number } {
    let b = this.boundsCache.get(m.geometry);
    if (!b || b.version !== m.geometry.version) {             // (a mesh that moves its own vertices must not be culled by where it started)
      const { min, max } = m.geometry.bounds();
      b = { c: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2], r: Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2, version: m.geometry.version };
      this.boundsCache.set(m.geometry, b);
    }
    const w = m.worldMatrix;
    const sx = Math.hypot(w[0], w[1], w[2]), sy = Math.hypot(w[4], w[5], w[6]), sz = Math.hypot(w[8], w[9], w[10]);
    return {
      c: [w[0] * b.c[0] + w[4] * b.c[1] + w[8] * b.c[2] + w[12], w[1] * b.c[0] + w[5] * b.c[1] + w[9] * b.c[2] + w[13], w[2] * b.c[0] + w[6] * b.c[1] + w[10] * b.c[2] + w[14]],
      r: b.r * Math.max(sx, sy, sz),
    };
  }

  /**
   * Per-frame setup, called by the renderer before the shadow pass: refresh the scene graph's world matrices and sort the visible meshes
   * into opaque (frustum culled), blended (sorted far to near) and shadow casters (not culled: an off-screen mesh can shadow the view).
   */
  prepare(viewProj: ArrayLike<number>, eye: V3) {
    this.scene.update();
    this.frameNo++; this.skinCache.clear();
    const planes = frustumPlanesOf(viewProj);
    this.opaque = []; this.blended = []; this.casters = [];
    this.culled = 0;
    const dist = new Map<Mesh, number>(), solid: Mesh[] = [];
    const outside = (c: V3, r: number) => {
      for (let k = 0; k < 6; k++) if (planes[k * 4] * c[0] + planes[k * 4 + 1] * c[1] + planes[k * 4 + 2] * c[2] + planes[k * 4 + 3] < -r) return true;
      return false;
    };
    const culledAway = (m: Mesh) => {
      if (!m.frustumCulled || m instanceof InstancedMesh || m.skeleton) return false;
      const { c, r } = this.worldSphere(m);
      return outside(c, r);
    };
    for (const m of this.scene.meshes) {
      if (!m.worldVisible || !m.drawn) continue;
      if (!m.material.isTransparent) { solid.push(m); continue; }
      if (culledAway(m)) { this.culled++; continue; }
      this.blended.push(m); dist.set(m, Math.hypot(m.worldMatrix[12] - eye[0], m.worldMatrix[13] - eye[1], m.worldMatrix[14] - eye[2]));
    }
    // meshes that share a shape and a material are drawn as one (batch.ts); a whole group is culled together
    this.batcher ??= new Batcher((m) => this.forget(m));
    const { singles, groups } = this.scene.autoBatch ? this.batcher.group(solid, (m) => this.worldSphere(m)) : { singles: solid, groups: [] };
    if (!this.scene.autoBatch) this.batcher.batched.clear();
    this.opaqueDraw = []; let drawnOpaque = 0;
    for (const m of singles) {
      if (m.castShadow) this.casters.push(m);
      if (culledAway(m)) { this.culled++; continue; }
      this.opaque.push(m); this.opaqueDraw.push(m); drawnOpaque++;
    }
    for (const g of groups) {
      const mesh = g.mesh!;
      if (mesh.castShadow) this.casters.push(mesh);
      if (g.members[0].frustumCulled && outside(g.centre, g.radius)) { this.culled += g.count; continue; }
      this.opaqueDraw.push(mesh); drawnOpaque += g.count;
      for (const m of g.members) this.opaque.push(m);              // (the motion vector pass looks at the objects themselves)
    }
    this.blended.sort((a, b) => a.renderOrder - b.renderOrder || dist.get(b)! - dist.get(a)!);
    this.pickOverlay();
    this.lights = this.pickLights(planes, eye);
    // which lights get shadow layers this frame (a spot light 1, a point light 6; 16 layers in total)
    this.shadowPlan = [];
    let layers = 0;
    for (const l of this.lights) {
      if (!l.castShadow) continue;
      const need = l instanceof SpotLight ? 1 : 6;
      if (layers + need > 16) continue;
      this.shadowPlan.push({ light: l, layer: layers, faces: need });
      layers += need;
    }
    this.shadowLayers = layers;
    this.drawn = drawnOpaque + this.blended.length;
    this.prepared = true;
  }

  /** The lights for this frame: when there are more than `scene.maxLights`, drop those outside the view and keep the ones nearest the eye (by distance to their reach). */
  private pickLights(planes?: Float32Array, eye?: V3): PointLight[] {
    const all = this.scene.lights.filter((l) => l.worldVisible), max = Math.min(MAX_LIGHT_SLOTS, Math.max(1, Math.floor(this.scene.maxLights)));
    if (all.length <= max) return all;
    const score = new Map<PointLight, number>();
    for (const l of all) {
      const p = l.getWorldPosition();
      let out = false;
      if (planes) for (let k = 0; k < 6 && !out; k++) if (planes[k * 4] * p[0] + planes[k * 4 + 1] * p[1] + planes[k * 4 + 2] * p[2] + planes[k * 4 + 3] < -l.range) out = true;
      score.set(l, out ? 1e9 : eye ? Math.hypot(p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]) - l.range : 0);
    }
    return all.filter((l) => score.get(l)! < 1e9).sort((a, b) => score.get(a)! - score.get(b)!).slice(0, max);
  }

  private batcher: Batcher | null = null;
  private opaqueDraw: Mesh[] = [];
  /** Free the buffers of a group that is gone or has outgrown them. */
  private forget(m: Mesh): void {
    const s = this.meshes.get(m);
    if (s) { s.inst.destroy(); s.uni.destroy(); this.meshes.delete(m); }
  }

  /** Per-mesh GPU state: the instance matrices (uploaded when they change) and the material / transform uniform. */
  private state(m: Mesh): MeshGpu {
    const n = m instanceof InstancedMesh ? m.count : m.instanceCount;
    let s = this.meshes.get(m);
    const ext = m instanceof InstancedMesh ? m.gpu : null;                  // a GPU-driven mesh: the instance buffer belongs to the placer
    if (!s || s.cap < n) {
      if (!s || !(s as MeshGpu & { ext?: boolean }).ext) s?.inst.destroy();
      s = {
        inst: ext ? ext.buffer : this.device.createBuffer({ size: n * 128, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'meshInst' }),
        cap: n,
        uni: s?.uni ?? this.device.createBuffer({ size: 352, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'meshU' }),
        last: new Float32Array(0), bg: new Map(), jointCap: 0, joints: s?.joints,
      };
      (s as MeshGpu & { ext?: boolean }).ext = !!ext;
      this.meshes.set(m, s);
    }
    if (ext && s.inst !== ext.buffer) { s.inst = ext.buffer; s.bg.clear(); s.bgShadow?.clear(); }
    if (m instanceof InstancedMesh && ext) {
      s.last = s.last.length ? s.last : new Float32Array(1);
    } else if (m instanceof InstancedMesh) {
      if (m.dirty || s.last.length === 0) { this.device.queue.writeBuffer(s.inst, 0, m.matrices as unknown as GPUAllowSharedBufferSource, 0, Math.max(1, m.instanceCount) * 32); m.dirty = false; s.last = new Float32Array(1); }      // only the instances in use are uploaded (a plant field fills the first `visibleCount` of a much larger capacity)
    } else if (s.last.length === 0) {                       // a single mesh: identity instance, uploaded once (its transform is the world matrix in the uniform)
      const id = new Float32Array(32);
      id[0] = id[5] = id[10] = id[15] = id[16] = id[21] = id[26] = id[31] = 1;
      this.device.queue.writeBuffer(s.inst, 0, id);
      s.last = id;
    }
    if (m.skeleton) {
      // ONE joint-matrix buffer per skeleton, uploaded once per frame: a villager's shirt, trousers, skin, hair and eyes are separate meshes on the same skeleton (they each uploaded their own copy)
      const nj = m.skeleton.joints.length;
      let sb = this.skelBufs.get(m.skeleton);
      if (!sb || sb.cap < nj) {
        sb?.buf.destroy();
        sb = { buf: this.device.createBuffer({ size: Math.max(64, nj * 64), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'meshJoints' }), cap: nj, frame: -1 };
        this.skelBufs.set(m.skeleton, sb);
      }
      if (sb.frame !== this.frameNo) {
        let a = this.skinCache.get(m.skeleton);
        if (!a) { a = m.skeleton.computeMatrices(); this.skinCache.set(m.skeleton, a); }
        this.device.queue.writeBuffer(sb.buf, 0, a as unknown as GPUAllowSharedBufferSource);
        sb.frame = this.frameNo;
      }
      s.joints = sb.buf; s.jointCap = nj;
    }
    const u = this.uniData, mt = m.material, c = hexToLinear(mt.color), e = hexToLinear(mt.emissive);
    u.set(m.worldMatrix, 0);
    normalMatrixOf(m.worldMatrix, u, 16);
    u.set([c[0], c[1], c[2], mt.opacity, e[0] * mt.emissiveIntensity, e[1] * mt.emissiveIntensity, e[2] * mt.emissiveIntensity, mt.alphaCutoff,
      mt.roughness, mt.metalness, mt.map ? 1 : 0, m.geometry.colors ? 1 : 0,
      mt.normalMap ? 1 : 0, mt.metalnessRoughnessMap ? 1 : 0, mt.emissiveMap ? 1 : 0, mt.aoMap ? 1 : 0,
      mt.normalScale, mt.triplanar, mt.triplanarSpace === 'world' ? 1 : 0, mt.clearcoat], 32);
    // blend shapes: weights (8) + [count, vertices]
    const nt = m.geometry.morphTargets.length;
    for (let i = 0; i < 8; i++) u[52 + i] = i < nt ? (m.morphWeights[i] ?? 0) : 0;
    u[60] = nt; u[61] = m.geometry.vertexCount; u[62] = 0; u[63] = 0;
    u[64] = mt.windStrength; u[65] = mt.windScale; u[66] = mt.windSpeed; u[67] = Math.max(1e-3, mt.windHeight);
    u[68] = mt.windStrength > 0 || mt.waterSpeed > 0 ? performance.now() / 1000 % 3600 : 0;   // the clock only goes in where something moves with it: a static mesh's uniform then never changes and is not uploaded again u[69] = mt.keepNormals ? 1 : 0; u[70] = mt.waterSpeed; u[71] = mt.waterRipple;
    u[72] = mt.splat ? 1 : 0; u[73] = mt.splat?.tile ?? 6; u[74] = mt.splat?.macro ?? 0; u[75] = 0;
    u[76] = mt.weather?.strength ?? 0; u[77] = mt.weather?.scale ?? 7; u[78] = mt.weather?.dirt ?? 0; u[79] = mt.weather?.moss ?? 0;
    { const sc = hexToLinear(mt.subsurface.color); u[80] = sc[0]; u[81] = sc[1]; u[82] = sc[2]; u[83] = mt.subsurface.strength; }
    u[84] = mt.translucency;
    const sent = s.uSent;
    let same = !!sent;
    if (sent) for (let i = 0; i < 88; i++) if (sent[i] !== u[i]) { same = false; break; }
    if (!same) { this.device.queue.writeBuffer(s.uni, 0, u); s.uSent = new Float32Array(u.subarray(0, 88)); }
    return s;
  }

  private uploadLights() {
    const f = new Float32Array(this.lightData), u = new Uint32Array(this.lightData);
    u[0] = this.lights.length;
    this.lights.forEach((l, i) => {
      const c = hexToLinear(l.color), o = 4 + i * 16, p = l.getWorldPosition();
      const sp = this.shadowPlan.find((q) => q.light === l);
      f.set(sp ? [sp.layer, l instanceof SpotLight ? 0 : 1, 0.0006, 0] : [-1, 0, 0, 0], o + 12);
      f.set([p[0], p[1], p[2], l.range, c[0] * l.intensity, c[1] * l.intensity, c[2] * l.intensity, 0], o);
      if (l instanceof SpotLight) {
        const d = l.getWorldDirection(), outer = Math.min(Math.max(l.angle, 0.01), 1.55), inner = outer * (1 - Math.min(Math.max(l.penumbra, 0), 1));
        f.set([d[0], d[1], d[2], Math.cos(outer)], o + 8);
        f[o + 7] = Math.cos(inner);
      } else {
        f.set([0, 0, 0, -2], o + 8);       // dir.w = -2: not a spot
      }
    });
    this.device.queue.writeBuffer(this.lightBuf, 0, this.lightData);
  }

  private bindGroup(s: MeshGpu, m: Mesh, pipe: GPURenderPipeline, camBuf: GPUBuffer): GPUBindGroup {
    const mt = m.material;
    this.lightShadowResources();
    if (!this.morphDummy) this.morphDummy = this.device.createBuffer({ size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'noMorph' });
    const morph = this.geo(m.geometry).morph ?? this.morphDummy;
    const key = [camBuf, s.inst, s.joints, mt.map, mt.normalMap, mt.metalnessRoughnessMap, mt.emissiveMap, mt.aoMap, this.lsView, morph];
    let perCam = s.bg.get(camBuf);
    if (!perCam) s.bg.set(camBuf, perCam = new Map());
    const cached = perCam.get(pipe);
    if (cached && same(cached.key, key)) return cached.group;
    const view = (t: Texture | null) => (t ? t.view : this.whiteView);
    // a skinned vertex shader does not read the per-instance matrices, so its (auto) layout has no binding 1
    const skinned = !!m.skeleton && !!s.joints;
    const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { buffer: camBuf } },
        ...(skinned ? [] : [{ binding: 1, resource: { buffer: s.inst } }]),
        { binding: 2, resource: { buffer: s.uni } },
        { binding: 3, resource: { buffer: this.lightBuf } },
        { binding: 4, resource: view(mt.map) },
        { binding: 5, resource: this.sampler },
        { binding: 6, resource: view(mt.normalMap) },
        { binding: 7, resource: view(mt.metalnessRoughnessMap) },
        { binding: 8, resource: view(mt.emissiveMap) },
        { binding: 9, resource: view(mt.aoMap) },
        { binding: 11, resource: this.lsView },
        { binding: 12, resource: this.lsSamp },
        { binding: 13, resource: { buffer: this.lsUni } },
        { binding: 14, resource: { buffer: morph } },
    ];
    if (skinned) entries.push({ binding: 10, resource: { buffer: s.joints! } });
    const group = this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
    perCam.set(pipe, { key, group });
    return group;
  }

  private drawList(pass: GPURenderPassEncoder, list: Mesh[], rigid: GPURenderPipeline, skinned: GPURenderPipeline, camBuf: GPUBuffer, shadows: ShadowMap) {
    if (list.length === 0) return;
    this.uploadLights();
    let current: GPURenderPipeline | null = null;
    for (const m of list) {
      const s = this.state(m), g = this.geo(m.geometry);
      const skin = !!m.skeleton && !!g.skin && !!s.joints;
      const pipe = skin ? skinned : rigid;
      if (pipe !== current) { pass.setPipeline(pipe); pass.setBindGroup(1, shadows.bindGroup(pipe)); current = pipe; }
      pass.setBindGroup(0, this.bindGroup(s, m, pipe, camBuf));
      pass.setVertexBuffer(0, g.vb);
      if (skin) pass.setVertexBuffer(1, g.skin!);
      pass.setIndexBuffer(g.ib, 'uint32');
      if (m instanceof InstancedMesh && m.gpu) pass.drawIndexedIndirect(m.gpu.args, 0); else pass.drawIndexed(g.indexCount, m.instanceCount);
    }
  }

  /** Draw the opaque meshes into the open scene pass. */
  draw(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap) {
    this.ensurePrepared();
    this.pipelines();
    this.drawList(pass, this.opaqueDraw, this.pDraw!, this.pDrawS!, camBuf, shadows);
  }

  private pickOverlay() {
    const vm = this.scene.overlayMeshes.filter((m) => m.worldVisible);
    this.vmOpaque = vm.filter((m) => !m.material.isTransparent); this.vmBlended = vm.filter((m) => m.material.isTransparent);
  }
  /** True when the overlay has something to draw this frame (the renderer then runs the overlay pass). */
  hasOverlay(): boolean { return this.vmOpaque.length + this.vmBlended.length > 0; }
  /** Draw the overlay (first-person weapon): call in its own pass whose depth buffer was just cleared. */
  drawOverlay(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap) {
    this.pipelines();
    this.drawList(pass, this.vmOpaque, this.pDraw!, this.pDrawS!, camBuf, shadows);
    this.drawList(pass, this.vmBlended, this.pBlend!, this.pBlendS!, camBuf, shadows);
  }

  /** Draw the transparent meshes (far to near, blended, no depth write). Call after every opaque draw of the scene pass. */
  drawTransparent(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap) {
    this.ensurePrepared();
    this.pipelines();
    this.drawList(pass, this.blended, this.pBlend!, this.pBlendS!, camBuf, shadows);
  }

  /** Side of the square depth maps of point and spot light shadows (default 512; 1024 sharpens them and quadruples the memory: 16 layers x size^2 x 4 B). */
  lightShadowSize = 512;
  private shadowPlan: { light: PointLight; layer: number; faces: number }[] = [];
  private shadowLayers = 0;
  private lsTex: GPUTexture | null = null;
  private lsTexLayers = 0;
  private lsTexSize = 0;
  private lsView!: GPUTextureView;
  private lsDummyView!: GPUTextureView;
  private lsTexView: GPUTextureView | null = null;
  private lsViews: GPUTextureView[] = [];
  private lsDummy!: GPUTexture;
  private lsSamp!: GPUSampler;
  private lsUni!: GPUBuffer;
  private lsBufs: GPUBuffer[] = [];
  private lsMats = new Float32Array(16 * 16 + 4);

  /** Create (or re-create) the depth array for this frame's shadow lights; a 1 x 1 x 1 dummy when there are none (the bindings must always exist). */
  private lightShadowResources() {
    if (!this.lsUni) {
      this.lsUni = this.device.createBuffer({ size: 16 * 64 + 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'lightShadowU' });
      this.lsSamp = this.device.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
      this.lsDummy = this.device.createTexture({ label: 'noLightShadow', size: [1, 1, 1], format: 'depth32float', usage: GPUTextureUsage.TEXTURE_BINDING });
      this.lsDummyView = this.lsDummy.createView({ dimension: '2d-array' });
      this.lsView = this.lsDummyView;
      for (let i = 0; i < 16; i++) this.lsBufs.push(this.device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'lightFaceU' + i }));
    }
    const need = this.shadowLayers;
    if (need === 0) {
      this.lsView = this.lsDummyView;
      return;
    }
    if (!this.lsTex || this.lsTexLayers < need || this.lsTexSize !== this.lightShadowSize) {
      this.lsTex?.destroy();
      const layers = Math.max(need, 4), size = Math.max(64, this.lightShadowSize);
      this.lsTex = this.device.createTexture({ label: 'lightShadows', size: [size, size, layers], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      this.lsTexLayers = layers; this.lsTexSize = size;
      this.lsViews = Array.from({ length: layers }, (_, i) => this.lsTex!.createView({ dimension: '2d', baseArrayLayer: i, arrayLayerCount: 1 }));
      this.lsTexView = this.lsTex.createView({ dimension: '2d-array' });
    }
    this.lsView = this.lsTexView!;
  }

  /**
   * Render the depth maps of every shadow-casting point / spot light (call before the scene pass; the renderer does). One pass per layer,
   * each drawing only the casters inside that face's frustum. Does nothing when no light has `castShadow`.
   */
  renderLightShadows(encoder: GPUCommandEncoder) {
    this.ensurePrepared();
    this.lightShadowResources();
    if (this.shadowPlan.length === 0 || !this.lsTex) return;
    const mats = this.lsMats;
    for (const sp of this.shadowPlan) {
      const l = sp.light, p = l.getWorldPosition();
      const far = Math.max(l.range, 1), near = Math.max(0.4, far * 0.01);
      for (let f = 0; f < sp.faces; f++) {
        let vp: Float32Array;
        if (l instanceof SpotLight) {
          const d = l.getWorldDirection(), up: V3 = Math.abs(d[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0];
          vp = mulM(perspective(Math.min(2 * l.angle * 1.08 + 0.02, 2.8), 1, near, far), lookAt(p, [p[0] + d[0], p[1] + d[1], p[2] + d[2]], up).view);
        } else {
          const D: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], U: V3[] = [[0, 1, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, 1, 0]];
          vp = mulM(perspective(Math.PI / 2 + 0.02, 1, near, far), lookAt(p, [p[0] + D[f][0], p[1] + D[f][1], p[2] + D[f][2]], U[f]).view);
        }
        const layer = sp.layer + f;
        mats.set(vp, layer * 16);
        this.device.queue.writeBuffer(this.lsBufs[layer], 0, new Float32Array([...vp, 0, 0, 0, 0]));
      }
    }
    mats[256] = 1 / this.lsTexSize;
    this.device.queue.writeBuffer(this.lsUni, 0, mats);
    for (const sp of this.shadowPlan) {
      for (let f = 0; f < sp.faces; f++) {
        const layer = sp.layer + f;
        const pass = encoder.beginRenderPass({
          label: 'lightShadow' + layer,
          colorAttachments: [],
          depthStencilAttachment: { view: this.lsViews[layer], depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
        });
        this.drawShadow(pass, this.lsBufs[layer], frustumPlanesOf(mats.subarray(layer * 16, layer * 16 + 16)));
        pass.end();
      }
    }
  }

  /** Draw all shadow-casting meshes into the sun shadow pass. */
  drawShadow(pass: GPURenderPassEncoder, lightBuf: GPUBuffer, planes?: ArrayLike<number>) {
    this.ensurePrepared();
    if (this.casters.length === 0) return;
    this.pipelines();
    let current: GPURenderPipeline | null = null;
    for (const m of this.casters) {
      if (planes && m.frustumCulled && !(m instanceof InstancedMesh) && !m.skeleton) {       // a light face only needs what is inside its own frustum
        const { c, r } = this.worldSphere(m);
        let out = false;
        for (let k = 0; k < 6 && !out; k++) if (planes[k * 4] * c[0] + planes[k * 4 + 1] * c[1] + planes[k * 4 + 2] * c[2] + planes[k * 4 + 3] < -r) out = true;
        if (out) continue;
      }
      const s = this.state(m), g = this.geo(m.geometry);
      const skin = !!m.skeleton && !!g.skin && !!s.joints;
      const pipe = skin ? this.pShadowS! : this.pShadow!;
      if (pipe !== current) { pass.setPipeline(pipe); current = pipe; }
      if (!this.morphDummy) this.morphDummy = this.device.createBuffer({ size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'noMorph' });
      const morph = g.morph ?? this.morphDummy;
      const key = [lightBuf, s.inst, s.joints, pipe, morph, m.material.map];
      if (!s.bgShadow) s.bgShadow = new Map();
      let cachedShadow = s.bgShadow.get(lightBuf);
      if (!cachedShadow || !same(cachedShadow.key, key)) {
        // the skinned shadow shader reads only the light and the joint matrices; the rigid one the light, instances and world matrix
        const entries: GPUBindGroupEntry[] = skin
          ? [{ binding: 0, resource: { buffer: lightBuf } }, { binding: 2, resource: { buffer: s.uni } }, { binding: 3, resource: { buffer: s.joints! } }, { binding: 4, resource: { buffer: morph } }]
          : [{ binding: 0, resource: { buffer: lightBuf } }, { binding: 1, resource: { buffer: s.inst } }, { binding: 2, resource: { buffer: s.uni } }, { binding: 4, resource: { buffer: morph } }, { binding: 5, resource: m.material.map ? m.material.map.view : this.whiteView }, { binding: 6, resource: this.sampler }];
        cachedShadow = { key, group: this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries }) };
        s.bgShadow.set(lightBuf, cachedShadow);
      }
      pass.setBindGroup(0, cachedShadow.group);
      pass.setVertexBuffer(0, g.vb);
      if (skin) pass.setVertexBuffer(1, g.skin!);
      pass.setIndexBuffer(g.ib, 'uint32');
      if (m instanceof InstancedMesh && m.gpu) pass.drawIndexedIndirect(m.gpu.args, 0); else pass.drawIndexed(g.indexCount, m.instanceCount);
    }
  }

  /**
   * Another camera's picture of the scene (a mirror): opaque then transparent meshes, culled for that camera. `hidden` are left out
   * (the mirror's own glass). Call after `prepare`; the lights and shadows are the main view's.
   */
  drawView(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap, viewProj: ArrayLike<number>, eye: V3, hidden: (m: Mesh) => boolean, extra?: () => void) {
    this.ensurePrepared();
    this.pipelines();
    const planes = frustumPlanesOf(viewProj), opaque: Mesh[] = [], blended: Mesh[] = [], dist = new Map<Mesh, number>();
    for (const m of this.scene.meshes) {
      if (!m.worldVisible || !m.drawn || hidden(m)) continue;
      if (m.frustumCulled && !(m instanceof InstancedMesh) && !m.skeleton) {
        const { c, r } = this.worldSphere(m);
        let out = false;
        for (let k = 0; k < 6 && !out; k++) if (planes[k * 4] * c[0] + planes[k * 4 + 1] * c[1] + planes[k * 4 + 2] * c[2] + planes[k * 4 + 3] < -r) out = true;
        if (out) continue;
      }
      if (m.material.isTransparent) { blended.push(m); dist.set(m, Math.hypot(m.worldMatrix[12] - eye[0], m.worldMatrix[13] - eye[1], m.worldMatrix[14] - eye[2])); }
      else opaque.push(m);
    }
    blended.sort((a, b) => a.renderOrder - b.renderOrder || dist.get(b)! - dist.get(a)!);
    this.drawList(pass, opaque, this.pDraw!, this.pDrawS!, camBuf, shadows);
    extra?.();
    this.drawList(pass, blended, this.pBlend!, this.pBlendS!, camBuf, shadows);
  }

  // ---- motion vectors (render/motion.ts) ----------------------------------------------------------------------------------------
  private meshHist = new WeakMap<Mesh, { frame: number; world: Float32Array; inst?: Float32Array; instBuf?: GPUBuffer; uni?: GPUBuffer }>();
  private skelHist = new WeakMap<Skeleton, { frame: number; cur: Float32Array; prev: Float32Array; buf: GPUBuffer; moved: boolean }>();
  private identInst: GPUBuffer | null = null;
  /** A buffer holding one identity instance. */
  private oneInstance(): GPUBuffer {
    if (!this.identInst) {
      this.identInst = this.device.createBuffer({ size: 128, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'identInst' });
      const id = new Float32Array(32);
      id[0] = id[5] = id[10] = id[15] = id[16] = id[21] = id[26] = id[31] = 1;
      this.device.queue.writeBuffer(this.identInst, 0, id);
    }
    return this.identInst;
  }

  private turnHist = new WeakMap<Object3D, { frame: number; q: Q4; spin: { angle: number; axis: V3 } | null }>();

  /** How far this node turned about its own origin (in its parent's space) since the last frame; remembered once per frame. */
  private turnOf(o: Object3D): { angle: number; axis: V3 } | null {
    let h = this.turnHist.get(o);
    if (h?.frame === this.frameNo) return h.spin;
    const q = o.quaternion;
    let spin: { angle: number; axis: V3 } | null = null;
    if (h && h.frame === this.frameNo - 1) {
      const d = qmul(q, [-h.q[0], -h.q[1], -h.q[2], h.q[3]]);
      const len = Math.hypot(d[0], d[1], d[2]), angle = 2 * Math.atan2(len, Math.abs(d[3]));
      if (len > 1e-6) spin = { angle, axis: [d[0] / len, d[1] / len, d[2] / len] };
    }
    if (!h) this.turnHist.set(o, h = { frame: 0, q: [0, 0, 0, 1], spin: null });
    h.frame = this.frameNo; h.q[0] = q[0]; h.q[1] = q[1]; h.q[2] = q[2]; h.q[3] = q[3]; h.spin = spin;
    return spin;
  }

  /**
   * Fast rotation since the last frame (a wheel, a rotor): the arc to blur along, or null. It is the nearest node, the mesh itself or a group above it, whose own
   * rotation changed enough: its origin is the hub.
   */
  private spinOf(m: Mesh, cam: MotionCamera): Spin | null {
    let found: { node: Object3D; angle: number; axis: V3 } | null = null;
    for (let o: Object3D | null = m; o; o = o.parent) {                  // every node is asked (each must be remembered every frame)
      const t = this.turnOf(o);
      if (!found && t && t.angle * Math.max(1, cam.shutter * 2) >= 0.14) found = { node: o, ...t };      // (below that the smear is too short to need an arc)
    }
    if (!found) return null;
    const node = found.node, p = node.parent?.worldMatrix, k = found.axis;
    let axis: V3 = k;
    if (p) {
      const x = p[0] * k[0] + p[4] * k[1] + p[8] * k[2], y = p[1] * k[0] + p[5] * k[1] + p[9] * k[2], z = p[2] * k[0] + p[6] * k[1] + p[10] * k[2], l = Math.hypot(x, y, z) || 1;
      axis = [x / l, y / l, z / l];
    }
    const centre: V3 = [node.worldMatrix[12], node.worldMatrix[13], node.worldMatrix[14]];
    const was = this.hubHist.get(node);
    const before: V3 = was && was.frame >= this.frameNo - 1 ? (was.frame === this.frameNo ? was.before : was.at) : centre;
    this.hubHist.set(node, { frame: this.frameNo, at: centre, before });
    if (Math.hypot(centre[0] - before[0], centre[1] - before[1], centre[2] - before[2]) > 12) return null;
    const uv = (vp: Float32Array, q: V3): [number, number] => {
      const w = vp[3] * q[0] + vp[7] * q[1] + vp[11] * q[2] + vp[15] || 1;
      return [0.5 + 0.5 * (vp[0] * q[0] + vp[4] * q[1] + vp[8] * q[2] + vp[12]) / w, 0.5 - 0.5 * (vp[1] * q[0] + vp[5] * q[1] + vp[9] * q[2] + vp[13]) / w];
    };
    const a = uv(cam.curVP, centre), b = uv(cam.prevVP, before);
    return { centre, angle: found.angle, axis, move: [a[0] - b[0], a[1] - b[1]] };
  }
  private hubHist = new WeakMap<Object3D, { frame: number; at: V3; before: V3 }>();

  /** Draw what moved by itself into the velocity pass, and remember where everything is for the next frame. Returns the fast spinners. */
  drawVelocity(pass: GPURenderPassEncoder, motion: MotionPass, cam: MotionCamera): Spin[] {
    const spins: Spin[] = [];
    if (!this.prepared) return spins;
    const d = this.device, pipes = motion.pipes, list = [...this.opaque, ...this.vmOpaque], frame = this.frameNo;
    let current: GPURenderPipeline | null = null;
    for (const m of list) {
      if (!m.motionVectors || (m instanceof InstancedMesh && m.gpu)) continue;
      let s = this.meshes.get(m);
      if (this.batcher?.batched.has(m)) s = { inst: this.oneInstance() } as MeshGpu;      // drawn in a group: its own transform over one identity instance
      if (!s) continue;                                                 // never drawn
      let h = this.meshHist.get(m);
      const known = !!h && h.frame === frame - 1;
      if (!h) this.meshHist.set(m, h = { frame, world: Float32Array.from(m.worldMatrix) });
      const skin = !!m.skeleton && !!s.joints;
      let moved = false;
      let sk: ReturnType<WeakMap<Skeleton, { frame: number; cur: Float32Array; prev: Float32Array; buf: GPUBuffer; moved: boolean }>['get']>;
      if (skin) {
        const skel = m.skeleton!, now = this.skinCache.get(skel);
        if (!now) continue;
        sk = this.skelHist.get(skel);
        if (!sk || sk.cur.length !== now.length) {
          sk?.buf.destroy();
          sk = { frame: -1, cur: Float32Array.from(now), prev: Float32Array.from(now), buf: d.createBuffer({ size: Math.max(64, now.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'prevJoints' }), moved: false };
          this.skelHist.set(skel, sk);
        }
        if (sk.frame !== frame) {                                       // once per skeleton and frame: its meshes share it
          const fresh = sk.frame === frame - 1;
          sk.prev.set(fresh ? sk.cur : now); sk.cur.set(now); sk.frame = frame;
          sk.moved = false;
          for (let i = 0; i < now.length; i++) if (Math.abs(sk.prev[i] - now[i]) > 1e-4) { sk.moved = true; break; }
          if (sk.moved) d.queue.writeBuffer(sk.buf, 0, sk.prev as unknown as GPUAllowSharedBufferSource);
        }
        moved = sk.moved;
      } else {
        if (known) for (let i = 0; i < 16; i++) if (Math.abs(h.world[i] - m.worldMatrix[i]) > 1e-5) { moved = true; break; }
      }
      // instances: keep the previous transforms
      let instMoved = false;
      if (m instanceof InstancedMesh) {
        const n = m.instanceCount * 32;
        if (!h.inst || h.inst.length !== m.matrices.length) { h.inst = Float32Array.from(m.matrices); h.instBuf?.destroy(); h.instBuf = undefined; }
        else if (known) for (let i = 0; i < n; i++) if (h.inst[i] !== m.matrices[i]) { instMoved = true; break; }
      }
      const before = known ? h.world : m.worldMatrix;
      // (asked whether it moved or not, so that every node's rotation is remembered every frame)
      const spin = !skin && !(m instanceof InstancedMesh) ? this.spinOf(m, cam) : null;
      if (moved || instMoved) {
        const g = this.geo(m.geometry);
        h.uni ??= d.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'velObj' });
        const u = new Float32Array(48);
        u.set(m.worldMatrix, 0); u.set(before, 16);
        const nt = m.geometry.morphTargets.length;
        for (let i = 0; i < 8; i++) u[32 + i] = i < nt ? (m.morphWeights[i] ?? 0) : 0;
        u[40] = nt; u[41] = m.geometry.vertexCount;
        if (spin) {
          let k = spins.findIndex((o) => Math.hypot(o.centre[0] - spin.centre[0], o.centre[1] - spin.centre[1], o.centre[2] - spin.centre[2]) < 0.25 && Math.abs(o.angle - spin.angle) < 0.08);      // tyre, rim and hub of one wheel share an entry
          if (k < 0 && spins.length < MAX_SPINS) k = spins.push(spin) - 1;
          if (k >= 0) u[44] = k + 1;
        }
        d.queue.writeBuffer(h.uni, 0, u);
        const morph = g.morph ?? this.morphDummy;
        let pipe: GPURenderPipeline, entries: GPUBindGroupEntry[], layout: GPUBindGroupLayout;
        if (skin) {
          pipe = pipes.skin; layout = pipes.skinBGL;
          entries = [{ binding: 0, resource: { buffer: h.uni } }, { binding: 3, resource: { buffer: morph } }, { binding: 4, resource: { buffer: s.joints! } }, { binding: 5, resource: { buffer: sk!.buf } }];
        } else {
          pipe = pipes.rigid; layout = pipes.rigidBGL;
          let prev = s.inst;
          if (instMoved) {
            h.instBuf ??= d.createBuffer({ size: m.instanceCount > 0 ? (m as InstancedMesh).count * 128 : 128, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'prevInst' });
            d.queue.writeBuffer(h.instBuf, 0, h.inst! as unknown as GPUAllowSharedBufferSource);
            prev = h.instBuf;
          } else if (!(m instanceof InstancedMesh)) {
            prev = this.oneInstance();
          }
          entries = [{ binding: 0, resource: { buffer: h.uni } }, { binding: 1, resource: { buffer: s.inst } }, { binding: 2, resource: { buffer: prev } }, { binding: 3, resource: { buffer: morph } }];
        }
        if (pipe !== current) { pass.setPipeline(pipe); current = pipe; }
        pass.setBindGroup(1, d.createBindGroup({ layout, entries }));
        pass.setVertexBuffer(0, g.vb);
        if (skin) pass.setVertexBuffer(1, g.skin!);
        pass.setIndexBuffer(g.ib, 'uint32');
        pass.drawIndexed(g.indexCount, m.instanceCount);
      }
      if (m instanceof InstancedMesh && h.inst) h.inst.set(m.matrices);
      h.world.set(m.worldMatrix);
      h.frame = frame;
    }
    return spins;
  }

  /** Soft-body meshes have their own vertex buffers. */
  drawSoftVelocity(pass: GPURenderPassEncoder, motion: MotionPass, meshes: SoftMesh[]) {
    for (const sm of meshes) sm.drawVelocity(pass, motion.pipes.soft, motion.pipes.softBGL, this.frameNo);
  }

  /** If nobody called `prepare` (a custom frame loop), draw everything without culling. */
  private ensurePrepared() {
    if (this.prepared) return;
    this.scene.update();
    const all = this.scene.meshes.filter((m) => m.worldVisible && m.drawn);
    this.opaque = all.filter((m) => !m.material.isTransparent);
    this.blended = all.filter((m) => m.material.isTransparent);
    this.casters = this.opaque.filter((m) => m.castShadow);
    this.pickOverlay();
    this.lights = this.pickLights();
  }
}

import fluidCommonWgsl from '../shaders/fluid_common.wgsl?raw';
import noiseWgsl from '../shaders/noise.wgsl?raw';
import pbrWgsl from '../shaders/pbr.wgsl?raw';
import shadowWgsl from '../shaders/shadow.wgsl?raw';
import meshWgsl from '../shaders/mesh.wgsl?raw';
import meshShadowWgsl from '../shaders/mesh_shadow.wgsl?raw';
import type { Geometry } from './geometry';
import { hexToLinear, type Material, type Texture } from './material';
import type { ShadowMap } from './shadows';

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
  // out column j = cofactor column j (cofactor / det = inverse transpose)
  out[o] = c00 * k; out[o + 1] = c10 * k; out[o + 2] = c20 * k; out[o + 3] = 0;
  out[o + 4] = c01 * k; out[o + 5] = c11 * k; out[o + 6] = c21 * k; out[o + 7] = 0;
  out[o + 8] = c02 * k; out[o + 9] = c12 * k; out[o + 10] = c22 * k; out[o + 11] = 0;
  out[o + 12] = 0; out[o + 13] = 0; out[o + 14] = 0; out[o + 15] = 1;
}

const qmul = (a: Q4, b: Q4): Q4 => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/**
 * A geometry with a material at a position: the basic thing you put in the scene (`engine.scene.add(mesh)`).
 * Set `position`, `quaternion` (x, y, z, w) and `scale`, or use `setEuler` / `setMatrix`.
 * @experimental
 */
export class Mesh {
  position: V3 = [0, 0, 0];
  quaternion: Q4 = [0, 0, 0, 1];
  scale: V3 = [1, 1, 1];
  visible = true;
  /** Casts a sun shadow (default true). Every mesh receives shadows. */
  castShadow = true;
  name = '';
  /** Instances drawn by this mesh (1 for a Mesh; set by InstancedMesh). */
  get instanceCount(): number { return 1; }
  /** When set, replaces position / quaternion / scale (a column-major 4x4). */
  protected manual: Float32Array | null = null;

  constructor(public geometry: Geometry, public material: Material) {}

  /** Rotation from Euler angles in radians, applied in X, then Y, then Z order (like three.js's default). */
  setEuler(x: number, y: number, z: number): this {
    const qx: Q4 = [Math.sin(x / 2), 0, 0, Math.cos(x / 2)], qy: Q4 = [0, Math.sin(y / 2), 0, Math.cos(y / 2)], qz: Q4 = [0, 0, Math.sin(z / 2), Math.cos(z / 2)];
    this.quaternion = qmul(qmul(qx, qy), qz);
    return this;
  }
  /** Use this matrix instead of position / quaternion / scale (pass null to go back). */
  setMatrix(m: ArrayLike<number> | null): this { this.manual = m ? Float32Array.from(m) : null; return this; }

  /** Fill `out[o..o+31]` with the model matrix and the normal matrix of instance 0. */
  writeMatrices(out: Float32Array, o = 0): void {
    if (this.manual) out.set(this.manual, o); else composeMatrix(this.position, this.quaternion, this.scale, out, o);
    normalMatrixOf(out.subarray(o, o + 16), out, o + 16);
  }
}

/** Many copies of one geometry + material in a single draw call. Set each instance's transform with `setMatrixAt` / `setTRSAt`. @experimental */
export class InstancedMesh extends Mesh {
  /** model matrix + normal matrix (32 floats) per instance */
  readonly matrices: Float32Array<ArrayBuffer>;
  dirty = true;
  constructor(geometry: Geometry, material: Material, readonly count: number) {
    super(geometry, material);
    this.matrices = new Float32Array(count * 32);
    for (let i = 0; i < count; i++) this.setTRSAt(i, [0, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
  }
  override get instanceCount(): number { return this.count; }
  setMatrixAt(i: number, m: ArrayLike<number>): void {
    for (let k = 0; k < 16; k++) this.matrices[i * 32 + k] = m[k];
    normalMatrixOf(m, this.matrices, i * 32 + 16);
    this.dirty = true;
  }
  setTRSAt(i: number, p: ArrayLike<number>, q: ArrayLike<number>, s: ArrayLike<number>): void {
    composeMatrix(p, q, s, this.matrices, i * 32);
    normalMatrixOf(this.matrices.subarray(i * 32, i * 32 + 16), this.matrices, i * 32 + 16);
    this.dirty = true;
  }
  override writeMatrices(out: Float32Array, o = 0): void { out.set(this.matrices, o); }
}

/** A light that shines in all directions and lights MESHES only (the sun, sky and ambient are the world's). Up to 8 are used. @experimental */
export class PointLight {
  visible = true;
  constructor(public position: V3 = [0, 5, 0], public color = 0xffffff, public intensity = 40, public range = 30) {}
}

/** The things drawn by the general mesh renderer. `engine.scene` is one of these. @experimental */
export class Scene {
  readonly meshes: Mesh[] = [];
  readonly lights: PointLight[] = [];
  add(...objects: (Mesh | PointLight)[]): this {
    for (const o of objects) {
      const list = o instanceof PointLight ? this.lights : this.meshes;
      if (!(list as unknown[]).includes(o)) (list as unknown[]).push(o);
    }
    return this;
  }
  remove(...objects: (Mesh | PointLight)[]): this {
    for (const o of objects) {
      const list = (o instanceof PointLight ? this.lights : this.meshes) as unknown[];
      const i = list.indexOf(o);
      if (i >= 0) list.splice(i, 1);
    }
    return this;
  }
  clear(): this { this.meshes.length = 0; this.lights.length = 0; return this; }
}

interface GeoGpu { vb: GPUBuffer; ib: GPUBuffer; indexCount: number }
interface MeshGpu {
  inst: GPUBuffer; cap: number; uni: GPUBuffer; bg?: GPUBindGroup; bgCam?: GPUBuffer; bgMap?: Texture | null | undefined; bgInst?: GPUBuffer;
  bgShadow?: GPUBindGroup; bgShadowLight?: GPUBuffer; bgShadowInst?: GPUBuffer; last: Float32Array;
}

/** Draws a Scene into the engine's scene and shadow passes. Created by `Engine`; the renderer calls draw / drawShadow. */
export class MeshPass {
  private pDraw: GPURenderPipeline | null = null;
  private pShadow: GPURenderPipeline | null = null;
  private geos = new WeakMap<Geometry, GeoGpu>();
  private meshes = new WeakMap<Mesh, MeshGpu>();
  private lightBuf: GPUBuffer;
  private white: GPUTexture;
  private whiteView: GPUTextureView;
  private sampler: GPUSampler;
  private uniData = new Float32Array(12);
  private scratch = new Float32Array(32);
  private lightData = new ArrayBuffer(16 + 8 * 32);

  constructor(private device: GPUDevice, readonly scene: Scene) {
    this.lightBuf = device.createBuffer({ size: 16 + 8 * 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'meshLights' });
    this.white = device.createTexture({ size: [1, 1], format: 'rgba8unorm-srgb', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: this.white }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
    this.whiteView = this.white.createView();
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 4 });
  }

  hasContent(): boolean { return this.scene.meshes.some((m) => m.visible); }

  private pipelines() {
    if (this.pDraw && this.pShadow) return;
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
    const mod = d.createShaderModule({ label: 'sceneMesh', code: [fluidCommonWgsl, noiseWgsl, pbrWgsl, shadowWgsl, meshWgsl].join('\n') });
    const smod = d.createShaderModule({ label: 'sceneMeshShadow', code: meshShadowWgsl });
    this.pDraw = d.createRenderPipeline({
      label: 'sceneMesh', layout: 'auto',
      vertex: { module: mod, entryPoint: 'vs', buffers: [layout([0, 1, 2, 3])] },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }, { format: 'r32float' }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.pShadow = d.createRenderPipeline({
      label: 'sceneMeshShadow', layout: 'auto',
      vertex: { module: smod, entryPoint: 'vs', buffers: [layout([0])] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 3, depthBiasSlopeScale: 2.0 },
    });
  }

  private geo(g: Geometry): GeoGpu {
    let r = this.geos.get(g);
    if (!r) {
      const vdata = g.interleave();
      const vb = this.device.createBuffer({ size: Math.max(16, vdata.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, label: 'meshVB' });
      this.device.queue.writeBuffer(vb, 0, vdata);
      const ib = this.device.createBuffer({ size: Math.max(16, g.indices.byteLength), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST, label: 'meshIB' });
      this.device.queue.writeBuffer(ib, 0, g.indices as unknown as GPUAllowSharedBufferSource);
      r = { vb, ib, indexCount: g.indexCount };
      this.geos.set(g, r);
    }
    return r;
  }

  /** Per-mesh GPU state: instance matrices (uploaded when they change) and material uniform. */
  private state(m: Mesh): MeshGpu {
    const n = m.instanceCount;
    let s = this.meshes.get(m);
    if (!s || s.cap < n) {
      s?.inst.destroy();
      s = {
        inst: this.device.createBuffer({ size: n * 128, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'meshInst' }),
        cap: n,
        uni: s?.uni ?? this.device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'meshU' }),
        last: new Float32Array(0),
      };
      this.meshes.set(m, s);
    }
    if (m instanceof InstancedMesh) {
      if (m.dirty || s.last.length === 0 || Number.isNaN(s.last[0])) { this.device.queue.writeBuffer(s.inst, 0, m.matrices as unknown as GPUAllowSharedBufferSource); m.dirty = false; s.last = new Float32Array(1); }
    } else {
      const mats = this.scratch;
      m.writeMatrices(mats, 0);
      let same = s.last.length === 32;
      for (let i = 0; same && i < 32; i++) if (mats[i] !== s.last[i]) same = false;
      if (!same) { this.device.queue.writeBuffer(s.inst, 0, mats); s.last = Float32Array.from(mats); }
    }
    const mt = m.material, c = hexToLinear(mt.color), e = hexToLinear(mt.emissive);
    const u = this.uniData;
    u.set([c[0], c[1], c[2], 1, e[0] * mt.emissiveIntensity, e[1] * mt.emissiveIntensity, e[2] * mt.emissiveIntensity, mt.alphaCutoff, mt.roughness, mt.metalness, mt.map ? 1 : 0, m.geometry.colors ? 1 : 0]);
    this.device.queue.writeBuffer(s.uni, 0, u);
    return s;
  }

  private uploadLights() {
    const lights = this.scene.lights.filter((l) => l.visible).slice(0, 8);
    const f = new Float32Array(this.lightData), u = new Uint32Array(this.lightData);
    u[0] = lights.length;
    lights.forEach((l, i) => {
      const c = hexToLinear(l.color), o = 4 + i * 8;
      f.set([l.position[0], l.position[1], l.position[2], l.range, c[0] * l.intensity, c[1] * l.intensity, c[2] * l.intensity, 0], o);
    });
    this.device.queue.writeBuffer(this.lightBuf, 0, this.lightData);
  }

  /** Draw all visible meshes into the open scene pass. */
  draw(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap) {
    const list = this.scene.meshes.filter((m) => m.visible);
    if (list.length === 0) return;
    this.pipelines();
    this.uploadLights();
    pass.setPipeline(this.pDraw!);
    pass.setBindGroup(1, shadows.bindGroup(this.pDraw!));
    for (const m of list) {
      const s = this.state(m), g = this.geo(m.geometry);
      const map = m.material.map;
      if (!s.bg || s.bgCam !== camBuf || s.bgMap !== map || s.bgInst !== s.inst) {
        s.bg = this.device.createBindGroup({
          layout: this.pDraw!.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: camBuf } },
            { binding: 1, resource: { buffer: s.inst } },
            { binding: 2, resource: { buffer: s.uni } },
            { binding: 3, resource: { buffer: this.lightBuf } },
            { binding: 4, resource: map ? map.view : this.whiteView },
            { binding: 5, resource: this.sampler },
          ],
        });
        s.bgCam = camBuf; s.bgMap = map; s.bgInst = s.inst;
      }
      pass.setBindGroup(0, s.bg);
      pass.setVertexBuffer(0, g.vb);
      pass.setIndexBuffer(g.ib, 'uint32');
      pass.drawIndexed(g.indexCount, m.instanceCount);
    }
  }

  /** Draw all shadow-casting meshes into the sun shadow pass. */
  drawShadow(pass: GPURenderPassEncoder, lightBuf: GPUBuffer) {
    const list = this.scene.meshes.filter((m) => m.visible && m.castShadow);
    if (list.length === 0) return;
    this.pipelines();
    pass.setPipeline(this.pShadow!);
    for (const m of list) {
      const s = this.state(m), g = this.geo(m.geometry);
      if (!s.bgShadow || s.bgShadowLight !== lightBuf || s.bgShadowInst !== s.inst) {
        s.bgShadow = this.device.createBindGroup({
          layout: this.pShadow!.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: lightBuf } }, { binding: 1, resource: { buffer: s.inst } }],
        });
        s.bgShadowLight = lightBuf; s.bgShadowInst = s.inst;
      }
      pass.setBindGroup(0, s.bgShadow);
      pass.setVertexBuffer(0, g.vb);
      pass.setIndexBuffer(g.ib, 'uint32');
      pass.drawIndexed(g.indexCount, m.instanceCount);
    }
  }
}

import fluidCommonWgsl from '../shaders/fluid_common.wgsl?raw';
import noiseWgsl from '../shaders/noise.wgsl?raw';
import pbrWgsl from '../shaders/pbr.wgsl?raw';
import shadowWgsl from '../shaders/shadow.wgsl?raw';
import skinWgsl from '../shaders/softmesh_skin.wgsl?raw';
import poseWgsl from '../shaders/softmesh_pose.wgsl?raw';
import drawWgsl from '../shaders/softmesh_draw.wgsl?raw';
import shadowCasterWgsl from '../shaders/softmesh_shadow.wgsl?raw';
import { buildRestModel, type BuiltModel, type ModelDef, type Vec3 } from '../modeling/model';
import type { ShadowMap } from './shadows';

/** GPU buffers of the physics world a soft mesh reads. */
export interface SoftBuffers {
  idMap: GPUBuffer;
  pos: GPUBuffer;
  vel: GPUBuffer;
  bodies: GPUBuffer;
}

export type SkinBinding =
  /** Bind each vertex to its 4 nearest particles among `ids` (rest positions from `rest`). */
  | { kind: 'skin'; ids: number[]; rest: (id: number) => Vec3 }
  /** Bind every vertex to one rigid body (a wheel); `center` = the body's centre at rest. */
  | { kind: 'rigid'; body: number; center: Vec3 }
  /** Skeleton binding: every vertex follows body slot ase + its joint index; the slot holds the joint's world pivot and orientation (written by the CPU every frame, see demos/ragdoll.ts). */
  | { kind: 'bones'; base: number };

const SKIN_WORDS = 24; // ids x4, weights x4, offsets 4 x vec4  (96 B)
const STAT_WORDS = 16; // normal vec4, face normal vec4 (w = longest rest edge), attr uvec4, rest position vec4 (64 B)

interface Pipes {
  skin: GPUComputePipeline;
  pose: GPUComputePipeline;
  draw: GPURenderPipeline;
  glass: GPURenderPipeline;
  shadow: GPURenderPipeline;
}
const pipeCache = new WeakMap<GPUDevice, Promise<Pipes>>();

function pipelines(device: GPUDevice): Promise<Pipes> {
  let p = pipeCache.get(device);
  if (!p) {
    p = (async () => {
      const skinMod = device.createShaderModule({ label: 'softSkin', code: skinWgsl });
      const poseMod = device.createShaderModule({ label: 'softPose', code: poseWgsl });
      const drawMod = device.createShaderModule({ label: 'softDraw', code: [fluidCommonWgsl, noiseWgsl, pbrWgsl, shadowWgsl, drawWgsl].join('\n') });
      const shadowMod = device.createShaderModule({ label: 'softShadow', code: shadowCasterWgsl });
      const [skin, pose, draw, glass, shadow] = await Promise.all([
        device.createComputePipelineAsync({ label: 'softSkin', layout: 'auto', compute: { module: skinMod, entryPoint: 'skin' } }),
        device.createComputePipelineAsync({ label: 'softPose', layout: 'auto', compute: { module: poseMod, entryPoint: 'pose' } }),
        device.createRenderPipelineAsync({
          label: 'softDraw',
          layout: 'auto',
          vertex: { module: drawMod, entryPoint: 'vs' },
          fragment: { module: drawMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }, { format: 'r32float' }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        device.createRenderPipelineAsync({
          label: 'softGlass',
          layout: 'auto',
          vertex: { module: drawMod, entryPoint: 'vs' },
          fragment: {
            module: drawMod, entryPoint: 'fsGlass',
            targets: [
              { format: 'rgba16float', blend: { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } },
              { format: 'r32float', writeMask: 0 },
            ],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less' },
        }),
        device.createRenderPipelineAsync({
          label: 'softShadow',
          layout: 'auto',
          vertex: { module: shadowMod, entryPoint: 'vs' },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 6, depthBiasSlopeScale: 4.0 },
        }),
      ]);
      return { skin, pose, draw, glass, shadow };
    })();
    pipeCache.set(device, p);
  }
  return p;
}

/**
 * A render mesh that follows the physics (BeamNG-style): the particles stay invisible nodes, this is what you see. Skinning
 * runs on the GPU every frame (see shaders/softmesh_skin.wgsl); drawing pulls vertices straight from the skinned buffers.
 */
export class SoftMesh {
  readonly vertexCount: number;
  private outPos: GPUBuffer;
  private outNrm: GPUBuffer;
  private stat: GPUBuffer;
  private bgSkin: GPUBindGroup;
  private bgDraw?: { cam: GPUBuffer; group: GPUBindGroup };
  private bgGlass?: { cam: GPUBuffer; group: GPUBindGroup };
  private bgShadow?: { light: GPUBuffer; group: GPUBindGroup };

  private owned: GPUBuffer[] = [];
  private prev: { buf: GPUBuffer; uni: GPUBuffer; frame: number; kept: number } | null = null;
  /** Motion vectors: draw how the vertices moved since the last frame (render/motion.ts). */
  drawVelocity(pass: GPURenderPassEncoder, pipe: GPURenderPipeline, layout: GPUBindGroupLayout, frame: number) {
    if (!this.prev) {
      const buf = this.device.createBuffer({ size: this.outPos.size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: `${this.label}.prevPos` });
      const uni = this.device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM, label: `${this.label}.velObj` });
      this.owned.push(buf, uni);
      this.prev = { buf, uni, frame: -2, kept: -2 };
    }
    this.prev.frame = frame;
    if (this.prev.kept !== frame - 1) return;                        // no previous positions yet
    pass.setPipeline(pipe);
    pass.setBindGroup(1, this.device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: this.prev.uni } }, { binding: 6, resource: { buffer: this.outPos } }, { binding: 7, resource: { buffer: this.prev.buf } }] }));
    pass.draw(this.vertexCount);
  }
  /** After the velocity pass: today's positions become the previous ones. */
  keepPositions(encoder: GPUCommandEncoder) {
    if (!this.prev) return;
    encoder.copyBufferToBuffer(this.outPos, 0, this.prev.buf, 0, this.outPos.size);
    this.prev.kept = this.prev.frame;
  }

  /** Free the GPU buffers (level change). */
  destroy() { for (const b of this.owned) b.destroy(); this.owned = []; }

  private constructor(private device: GPUDevice, private pipes: Pipes, readonly label: string, skinData: ArrayBuffer, statData: ArrayBuffer, bufs: SoftBuffers) {
    this.vertexCount = skinData.byteLength / (SKIN_WORDS * 4);
    const mk = (size: number, usage: number, l: string) => device.createBuffer({ size: Math.max(16, size), usage, label: `${label}.${l}` });
    const S = GPUBufferUsage.STORAGE;
    const skinBuf = mk(skinData.byteLength, S | GPUBufferUsage.COPY_DST, 'skin');
    this.stat = mk(statData.byteLength, S | GPUBufferUsage.COPY_DST, 'stat');
    this.outPos = mk(this.vertexCount * 16, S | GPUBufferUsage.COPY_SRC, 'outPos');
    this.outNrm = mk(this.vertexCount * 16, S, 'outNrm');
    const info = mk(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'info');
    this.owned.push(skinBuf, this.stat, this.outPos, this.outNrm, info);
    device.queue.writeBuffer(skinBuf, 0, skinData);
    device.queue.writeBuffer(this.stat, 0, statData);
    device.queue.writeBuffer(info, 0, new Uint32Array([this.vertexCount / 3, 0, 0, 0]));
    const e = (list: [number, GPUBuffer][]) => list.map(([binding, buffer]) => ({ binding, resource: { buffer } }));
    this.bgSkin = device.createBindGroup({
      layout: pipes.skin.getBindGroupLayout(0),
      entries: e([[1, skinBuf], [2, this.stat], [3, bufs.idMap], [4, bufs.pos], [5, bufs.bodies], [6, this.outPos], [7, this.outNrm], [8, info]]),
    });
  }

  static async create(device: GPUDevice, bufs: SoftBuffers, model: ModelDef | BuiltModel, bind: SkinBinding, label = 'softMesh'): Promise<SoftMesh> {
    const pipes = await pipelines(device);
    const built = 'parts' in model ? buildRestModel(model) : model;
    if (bind.kind === 'bones' && !('parts' in model)) throw new Error('bones binding needs the joint bits of a built model');
    const V = built.vertexCount;
    const f = new Float32Array(built.vertices);
    const jointRest: Vec3[] = [];
    for (let j = 0; j < built.jointNames.length; j++) {
      let i = j, x = 0, y = 0, z = 0;
      while (i >= 0) { x += built.skeleton[i * 4]; y += built.skeleton[i * 4 + 1]; z += built.skeleton[i * 4 + 2]; i = built.skeleton[i * 4 + 3]; }
      jointRest.push([x, y, z]);
    }
    const u = new Uint32Array(built.vertices);
    const skin = new ArrayBuffer(V * SKIN_WORDS * 4);
    const sf = new Float32Array(skin), su = new Uint32Array(skin);
    const stat = new ArrayBuffer(V * STAT_WORDS * 4);
    const tf = new Float32Array(stat), tu = new Uint32Array(stat);

    // Spatial hash of the candidate particles (cell size 2) for nearest-4 queries.
    const cells = new Map<number, number[]>();
    let cand: { id: number; p: Vec3 }[] = [];
    const key = (x: number, y: number, z: number) => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
    if (bind.kind === 'skin') {
      cand = bind.ids.map((id) => ({ id, p: bind.rest(id) }));
      cand.forEach((c, i) => {
        const k = key(Math.floor(c.p[0] / 2), Math.floor(c.p[1] / 2), Math.floor(c.p[2] / 2));
        let l = cells.get(k);
        if (!l) cells.set(k, (l = []));
        l.push(i);
      });
    }
    const nearest = (p: Vec3): { i: number; d2: number }[] => {
      const cx = Math.floor(p[0] / 2), cy = Math.floor(p[1] / 2), cz = Math.floor(p[2] / 2);
      for (let r = 1; r <= 6; r++) {
        const found: { i: number; d2: number }[] = [];
        for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) for (let z = cz - r; z <= cz + r; z++) {
          const l = cells.get(key(x, y, z));
          if (!l) continue;
          for (const i of l) {
            const q = cand[i].p;
            found.push({ i, d2: (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2 });
          }
        }
        if (found.length >= 4 || r === 6) { found.sort((a, b) => a.d2 - b.d2); return found.slice(0, 4); }
      }
      return [];
    };

    for (let t = 0; t < V / 3; t++) {
      // rest face normal of the triangle
      const P = [0, 1, 2].map((k) => [f[(t * 3 + k) * 8], f[(t * 3 + k) * 8 + 1], f[(t * 3 + k) * 8 + 2]] as Vec3);
      const a: Vec3 = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]];
      const b: Vec3 = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
      let fn: Vec3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const restMaxEdge = Math.max(Math.hypot(...a), Math.hypot(...b), Math.hypot(P[2][0] - P[1][0], P[2][1] - P[1][1], P[2][2] - P[1][2]));
      const fl = Math.hypot(...fn) || 1;
      fn = [fn[0] / fl, fn[1] / fl, fn[2] / fl];
      for (let k = 0; k < 3; k++) {
        const vi = t * 3 + k;
        const p = P[k];
        const so = vi * SKIN_WORDS, to = vi * STAT_WORDS;
        if (bind.kind === 'bones') {
          const j = u[vi * 8 + 7] & 255;
          su[so] = 0x80000000 | (bind.base + j);
          sf[so + 8] = p[0] - jointRest[j][0]; sf[so + 9] = p[1] - jointRest[j][1]; sf[so + 10] = p[2] - jointRest[j][2];
        } else if (bind.kind === 'rigid') {
          su[so] = 0x80000000 | bind.body;
          sf[so + 8] = p[0] - bind.center[0]; sf[so + 9] = p[1] - bind.center[1]; sf[so + 10] = p[2] - bind.center[2];
        } else {
          const nn = nearest(p);
          let wsum = 0;
          const ws = nn.map((h) => { const w = 1 / (h.d2 + 0.6); wsum += w; return w; });
          nn.forEach((h, j) => {
            const c = cand[h.i];
            su[so + j] = c.id;
            sf[so + 4 + j] = ws[j] / wsum;
            sf[so + 8 + j * 4] = p[0] - c.p[0]; sf[so + 9 + j * 4] = p[1] - c.p[1]; sf[so + 10 + j * 4] = p[2] - c.p[2];
          });
        }
        tf[to] = f[vi * 8 + 3]; tf[to + 1] = f[vi * 8 + 4]; tf[to + 2] = f[vi * 8 + 5];
        tf[to + 4] = fn[0]; tf[to + 5] = fn[1]; tf[to + 6] = fn[2];
        tf[to + 7] = restMaxEdge;   // longest rest edge of the triangle (tear test in softmesh_skin.wgsl)
        tu[to + 8] = u[vi * 8 + 6]; tu[to + 9] = u[vi * 8 + 7];
        tf[to + 12] = p[0]; tf[to + 13] = p[1]; tf[to + 14] = p[2];   // rest position (patterns evaluate here)
      }
    }
    return new SoftMesh(device, pipes, label, skin, stat, bufs);
  }

  /** Re-skin onto the current physics state. Encode this after the physics step and before the shadow / scene passes. */
  skin(encoder: GPUCommandEncoder) {
    const pass = encoder.beginComputePass({ label: `${this.label}.skin` });
    pass.setPipeline(this.pipes.skin);
    pass.setBindGroup(0, this.bgSkin);
    pass.dispatchWorkgroups(Math.ceil(this.vertexCount / 3 / 64));
    pass.end();
  }

  draw(pass: GPURenderPassEncoder, camBuf: GPUBuffer, shadows: ShadowMap) {
    if (!this.bgDraw || this.bgDraw.cam !== camBuf) {
      this.bgDraw = {
        cam: camBuf,
        group: this.device.createBindGroup({
          layout: this.pipes.draw.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: camBuf } },
            { binding: 1, resource: { buffer: this.outPos } },
            { binding: 2, resource: { buffer: this.outNrm } },
            { binding: 3, resource: { buffer: this.stat } },
          ],
        }),
      };
    }
    pass.setPipeline(this.pipes.draw);
    pass.setBindGroup(0, this.bgDraw.group);
    pass.setBindGroup(1, shadows.bindGroup(this.pipes.draw));
    pass.draw(this.vertexCount);
  }

  /** Blended glass panels (pattern glass); call after every opaque draw of the scene pass. */
  drawGlass(pass: GPURenderPassEncoder, camBuf: GPUBuffer) {
    if (!this.bgGlass || this.bgGlass.cam !== camBuf) {
      this.bgGlass = {
        cam: camBuf,
        group: this.device.createBindGroup({
          layout: this.pipes.glass.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: camBuf } },
            { binding: 1, resource: { buffer: this.outPos } },
            { binding: 2, resource: { buffer: this.outNrm } },
            { binding: 3, resource: { buffer: this.stat } },
          ],
        }),
      };
    }
    pass.setPipeline(this.pipes.glass);
    pass.setBindGroup(0, this.bgGlass.group);
    pass.draw(this.vertexCount);
  }

  drawShadow(pass: GPURenderPassEncoder, lightBuf: GPUBuffer) {
    if (!this.bgShadow || this.bgShadow.light !== lightBuf) {
      this.bgShadow = {
        light: lightBuf,
        group: this.device.createBindGroup({
          layout: this.pipes.shadow.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: lightBuf } }, { binding: 1, resource: { buffer: this.outPos } }],
        }),
      };
    }
    pass.setPipeline(this.pipes.shadow);
    pass.setBindGroup(0, this.bgShadow.group);
    pass.draw(this.vertexCount);
  }
}

/**
 * Reads the pose of a vehicle back to the CPU for cameras: four reference particles (roof corners) and their mean velocity,
 * gathered on the GPU after each frame, copied into a 3-slot staging ring and mapped asynchronously. The result is a few
 * frames old; `latest.age` (frames) lets callers extrapolate with `vel`.
 */
export class PoseProbe {
  latest: { pts: Vec3[]; vel: Vec3; frame: number } | null = null;
  private out: GPUBuffer;
  private staging: GPUBuffer[];
  private busy = [false, false, false];
  private slot = -1;
  private bg!: GPUBindGroup;
  private pipe!: GPUComputePipeline;
  private frameNo = 0;

  constructor(device: GPUDevice, bufs: SoftBuffers, refIds: number[]) {
    this.out = device.createBuffer({ size: 80, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, label: 'poseOut' });
    this.staging = [0, 1, 2].map(() => device.createBuffer({ size: 80, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ, label: 'poseStage' }));
    const refs = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'poseRefs' });
    device.queue.writeBuffer(refs, 0, new Uint32Array(refIds.slice(0, 4)));
    this.ready = pipelines(device).then((p) => {
      this.pipe = p.pose;
      this.bg = device.createBindGroup({
        layout: p.pose.getBindGroupLayout(0),
        entries: [[3, bufs.idMap], [4, bufs.pos], [9, bufs.vel], [10, refs], [11, this.out]].map(([binding, buffer]) => ({ binding: binding as number, resource: { buffer: buffer as GPUBuffer } })),
      });
    });
  }
  ready: Promise<void>;

  /** Encode the gather + a copy into a free staging slot (call after the physics step). */
  encode(encoder: GPUCommandEncoder) {
    this.slot = -1;
    if (!this.pipe) return;
    const free = this.busy.findIndex((b) => !b);
    const pass = encoder.beginComputePass({ label: 'pose' });
    pass.setPipeline(this.pipe);
    pass.setBindGroup(0, this.bg);
    pass.dispatchWorkgroups(1);
    pass.end();
    if (free >= 0) {
      encoder.copyBufferToBuffer(this.out, 0, this.staging[free], 0, 80);
      this.slot = free;
    }
  }

  /** Call right after queue.submit: maps the slot that was just filled. */
  afterSubmit() {
    const s = this.slot;
    if (s < 0) return;
    this.busy[s] = true;
    const frame = ++this.frameNo;
    this.staging[s].mapAsync(GPUMapMode.READ).then(() => {
      const a = new Float32Array(this.staging[s].getMappedRange().slice(0));
      this.staging[s].unmap();
      this.busy[s] = false;
      if (!this.latest || frame >= this.latest.frame) {
        this.latest = { pts: [0, 1, 2, 3].map((k) => [a[k * 4], a[k * 4 + 1], a[k * 4 + 2]] as Vec3), vel: [a[16], a[17], a[18]], frame };
      }
    }).catch(() => { this.busy[s] = false; });
  }
}
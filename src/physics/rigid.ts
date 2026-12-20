import commonWgsl from '../shaders/common.wgsl?raw';
import { readBuffers } from '../core/readback';
import neighboursWgsl from '../shaders/grid_neighbors.wgsl?raw';
import memberWgsl from '../shaders/rigid_member.wgsl?raw';
import terrainHeightWgsl from '../shaders/terrain_height.wgsl?raw';
import type { TerrainGpu } from './terrainGpu';
import initWgsl from '../shaders/rigid_init.wgsl?raw';
import wheelWgsl from '../shaders/rigid_wheel.wgsl?raw';
import { urlParams } from '../core/query';

/** Body slots. Bodies are 9 vec4 (144 B) and 16 i32 accumulators each, so this is a tiny fixed cost. */
export const MAX_BODIES = 2048;
/** Clusters smaller than this stay as bonded lattices (they are cheap and break up anyway). */
const MIN_CHUNK = 40;
/** Larger clusters are the structure itself (awake but standing), never chunks. */
const MAX_CHUNK = 24000;
/** A cluster must be moving at least this fast (cells/s, mean) to be worth promoting; resting ones just go to sleep. */
const MIN_SPEED = 0.8;
/** Entries one promotion batch can hold. */
const PROMO_MAX = 65536;
const BOND_SLOTS = 18;
const BOND_NONE = 0xffffffff;
/** Must match SLEEP_FRAMES in sim.wgsl. */
const SLEEP_FRAMES = 24;

export interface RigidDeps {
  device: GPUDevice;
  /** Max solid ids (sizes the per-id buffers). */
  maxIds: number;
  wg: number;
  params: GPUBuffer;
  sortedPos: GPUBuffer;
  sortedVel: GPUBuffer;
  offsets: GPUBuffer;
  pos: GPUBuffer;
  vel: GPUBuffer;
  idMap: GPUBuffer;
  bonds: GPUBuffer;
  sleepBuf: GPUBuffer;
  /** Terrain heights for the ground contact of chunks. */
  terrain: TerrainGpu;
}

/**
 * Rigid-chunk promotion. Detached, fully awake clusters of bonded particles become single rigid bodies (see
 * shaders/rigid_member.wgsl). The CPU only CHOOSES members (cheap BFS over awake particles, a few times a second);
 * the GPU builds the body (mass, centre, inertia, momentum) from the live particle state at promotion time.
 */
export class RigidChunks {
  /** URL ?rigid=0 turns the whole system off. */
  readonly urlEnabled = urlParams.get('rigid') !== '0';
  enabled = this.urlEnabled;
  /** True once any body exists (encode() is skipped otherwise: zero cost for worlds without chunks). */
  active = false;
  /** Highest used body slot + 1 (uploaded to the shaders as params.wrap.y). */
  bodyHigh = 0;

  readonly local: GPUBuffer;
  readonly bodies: GPUBuffer;
  readonly acc: GPUBuffer;
  private pacc: GPUBuffer;
  private promo: GPUBuffer;
  private info: GPUBuffer;
  private pMembers!: GPUComputePipeline;
  private pIntegrate!: GPUComputePipeline;
  private pWheel!: GPUComputePipeline;
  private bgWheel!: GPUBindGroup;
  private joints: GPUBuffer;
  private ctl: GPUBuffer;
  /** Wheel joints active (see rigid_wheel.wgsl). */
  wheelCount = 0;
  /** Wheel/vehicle tuning (cells, seconds): suspension kh/kv/ch/cv, axle alignment kA/cA, motor torque, brake gain. */
  tune = { kh: 60000, kv: 14000, ch: 3600, cv: 5200, kA: 40000, cA: 5900, motor: 18000, brake: 9000, fmax: 30000 };
  private pInit!: Record<'sums' | 'com' | 'inertia' | 'finalize' | 'mark', GPUComputePipeline>;
  private bgMembers!: GPUBindGroup;
  private bgIntegrate!: GPUBindGroup;
  private bgInit!: Record<'sums' | 'com' | 'inertia' | 'finalize' | 'mark', GPUBindGroup>;
  private busy = false;
  private epoch = 0;
  private prevSigs = new Set<string>();
  /** Total bodies promoted since the last reset (stats). */
  promoted = 0;
  private nextBody = 0;
  /** Reserve 
 consecutive body slots (explicit promotions at runtime). */
  allocBodies(n: number): number { const b = this.nextBody; this.nextBody += n; return b; }

  constructor(private d: RigidDeps) {
    const S = GPUBufferUsage.STORAGE;
    const mk = (size: number, usage: number, label: string) => d.device.createBuffer({ size: Math.max(16, size), usage, label });
    this.local = mk(d.maxIds * 16, S, 'rigidLocal');
    this.bodies = mk(MAX_BODIES * 9 * 16, S | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'rigidBodies');
    this.acc = mk(MAX_BODIES * 16 * 4, S | GPUBufferUsage.COPY_DST, 'rigidAcc');
    this.pacc = mk(MAX_BODIES * 16 * 4, S | GPUBufferUsage.COPY_DST, 'rigidPromoAcc');
    this.promo = mk(PROMO_MAX * 16, S | GPUBufferUsage.COPY_DST, 'rigidPromo');
    this.info = mk(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'rigidInfo');
    this.joints = mk(16 * 96, S | GPUBufferUsage.COPY_DST, 'wheelJoints');
    this.ctl = mk(64, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'wheelCtl');
  }

  /** (Re)create the member-force bind group (the terrain height buffer may have been replaced). */
  rebuildBindGroups() {
    const d = this.d;
    this.bgMembers = d.device.createBindGroup({
      layout: this.pMembers.getBindGroupLayout(0),
      entries: [
        ...([[0, d.params], [1, d.sortedPos], [2, d.sortedVel], [3, d.offsets], [4, d.pos], [5, d.vel], [6, this.local], [7, this.bodies], [8, this.acc], [9, d.terrain.uniform]] as [number, GPUBuffer][])
          .map(([binding, buffer]) => ({ binding, resource: { buffer } })),
        { binding: 10, resource: d.terrain.view },
      ],
    });
  }

  async build() {
    const d = this.d;
    const dev = d.device;
    const wgs = (code: string) => code.replaceAll('@workgroup_size(64)', `@workgroup_size(${d.wg})`);
    const breakForce = Number(urlParams.get('rb')) || 2200;
    const memberMod = dev.createShaderModule({ label: 'rigidMember', code: wgs(commonWgsl + '\n' + neighboursWgsl + '\n' + terrainHeightWgsl.replace('@binding(7)', '@binding(9)').replace('@binding(8)', '@binding(10)') + '\n' + memberWgsl) });
    const initMod = dev.createShaderModule({ label: 'rigidInit', code: wgs(initWgsl) });
    const cp = (label: string, module: GPUShaderModule, entryPoint: string, constants?: Record<string, number>) =>
      dev.createComputePipelineAsync({ label, layout: 'auto', compute: { module, entryPoint, constants } });
    const wheelMod = dev.createShaderModule({ label: 'rigidWheel', code: wgs(commonWgsl + '\n' + wheelWgsl) });
    this.pWheel = await cp('rigidWheel', wheelMod, 'joint');
    const [m, i, s, c, n, f, k] = await Promise.all([
      cp('rigidMembers', memberMod, 'members', { BREAK_FORCE: breakForce }),
      cp('rigidIntegrate', memberMod, 'integrate', { BREAK_FORCE: breakForce }),
      cp('rigidSums', initMod, 'sums'),
      cp('rigidCom', initMod, 'com'),
      cp('rigidInertia', initMod, 'inertia'),
      cp('rigidFinalize', initMod, 'finalize'),
      cp('rigidMark', initMod, 'mark'),
    ]);
    this.pMembers = m;
    this.pIntegrate = i;
    this.pInit = { sums: s, com: c, inertia: n, finalize: f, mark: k };
    const bg = (p: GPUComputePipeline, list: [number, GPUBuffer][]) =>
      dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries: list.map(([binding, buffer]) => ({ binding, resource: { buffer } })) });
    this.rebuildBindGroups();
    this.bgIntegrate = bg(i, [[0, d.params], [7, this.bodies], [8, this.acc]]);
    this.bgWheel = bg(this.pWheel, [[0, d.params], [1, this.joints], [2, d.idMap], [3, d.pos], [4, d.vel], [5, this.bodies], [6, this.acc], [7, this.ctl]]);
    const B = this.bodies, P = this.pacc, I = this.info;
    this.bgInit = {
      sums: bg(s, [[1, this.promo], [2, d.idMap], [3, d.pos], [4, d.vel], [6, B], [7, P], [8, I]]),
      com: bg(c, [[6, B], [7, P], [8, I]]),
      inertia: bg(n, [[1, this.promo], [2, d.idMap], [3, d.pos], [4, d.vel], [6, B], [7, P], [8, I]]),
      finalize: bg(f, [[6, B], [7, P], [8, I]]),
      mark: bg(k, [[1, this.promo], [2, d.idMap], [3, d.pos], [4, d.vel], [5, this.local], [6, B], [8, I]]),
    };
  }

  /** Forget every body (new world / new level). */
  reset() {
    this.epoch++;
    this.active = false;
    this.bodyHigh = 0;
    this.promoted = 0;
    this.wheelCount = 0;
    this.nextBody = 0;
    this.prevSigs.clear();
    const q = this.d.device.queue;
    q.writeBuffer(this.bodies, 0, new Float32Array(MAX_BODIES * 9 * 4));
    q.writeBuffer(this.acc, 0, new Int32Array(MAX_BODIES * 16));
  }

  /** Encode the rigid part of one substep, right after the particle solver, into its compute pass. */
  encode(pass: GPUComputePassEncoder, particleGroups: number) {
    pass.setPipeline(this.pMembers);
    pass.setBindGroup(0, this.bgMembers);
    pass.dispatchWorkgroups(particleGroups);
    if (this.wheelCount > 0) {
      pass.setPipeline(this.pWheel);
      pass.setBindGroup(0, this.bgWheel);
      pass.dispatchWorkgroups(1);
    }
    pass.setPipeline(this.pIntegrate);
    pass.setBindGroup(0, this.bgIntegrate);
    pass.dispatchWorkgroups(Math.ceil(this.bodyHigh / this.d.wg));
  }

  private async readBuffers(srcs: [GPUBuffer, number][]): Promise<ArrayBuffer[]> {
    return readBuffers(this.d.device, srcs);
  }

  /**
   * Find detached, fully awake bonded clusters and promote the stable ones to rigid bodies.
   * A cluster is promoted when (a) it has no bond to sleeping masonry or to an existing chunk, (b) it has at least
   * MIN_CHUNK particles, and (c) it was already found, unchanged, by the previous scan (so its bonds stopped breaking).
   */
  async scan(count: number, nSolid: number): Promise<{ promoted: number; members: number; candidates: number } | null> {
    if (!this.enabled || this.busy || nSolid <= 0 || !this.pInit) return null;
    this.busy = true;
    const epoch = this.epoch;
    try {
      const [bondsAB, sleepAB, posAB, velAB, bodiesAB] = await this.readBuffers([
        [this.d.bonds, nSolid * BOND_SLOTS * 4],
        [this.d.sleepBuf, nSolid * 4],
        [this.d.pos, count * 16],
        [this.d.vel, count * 16],
        [this.bodies, MAX_BODIES * 9 * 16],
      ]);
      if (epoch !== this.epoch) return null;
      const bonds = new Uint32Array(bondsAB);
      const sleep = new Uint32Array(sleepAB);
      const pf = new Float32Array(posAB), pu = new Uint32Array(posAB);
      const vf = new Float32Array(velAB);
      const bf = new Float32Array(bodiesAB);

      const px = new Float32Array(nSolid), py = new Float32Array(nSolid), pz = new Float32Array(nSolid);
      const vx = new Float32Array(nSolid), vy = new Float32Array(nSolid), vz = new Float32Array(nSolid);
      const member = new Uint8Array(nSolid);
      for (let k = 0; k < count; k++) {
        const id = pu[k * 4 + 3];
        if (id >= nSolid) continue;
        px[id] = pf[k * 4]; py[id] = pf[k * 4 + 1]; pz[id] = pf[k * 4 + 2];
        vx[id] = vf[k * 4]; vy[id] = vf[k * 4 + 1]; vz[id] = vf[k * 4 + 2];
        if (vf[k * 4 + 3] >= 3) member[id] = 1;
      }
      const alive = (id: number) => {
        for (let s = 0; s < BOND_SLOTS; s++) if (bonds[id * BOND_SLOTS + s] !== BOND_NONE) return true;
        return false;
      };
      const candidate = (id: number) => !member[id] && sleep[id] < SLEEP_FRAMES && alive(id);

      const visited = new Uint8Array(nSolid);
      const sigs = new Set<string>();
      const chosen: { ids: number[]; sig: string }[] = [];
      let candidates = 0;
      for (let id = 0; id < nSolid; id++) {
        if (visited[id] || !candidate(id)) continue;
        const comp: number[] = [];
        const stack = [id];
        visited[id] = 1;
        let anchored = false;
        while (stack.length) {
          const cur = stack.pop()!;
          comp.push(cur);
          for (let s = 0; s < BOND_SLOTS; s++) {
            const raw = bonds[cur * BOND_SLOTS + s];
            if (raw === BOND_NONE) continue;
            const nid = raw & 0xfffff;   // high 12 bits hold the plastic rest-length offset
            if (member[nid] || sleep[nid] >= SLEEP_FRAMES) { anchored = true; continue; }
            if (!visited[nid]) { visited[nid] = 1; stack.push(nid); }
          }
        }
        if (anchored || comp.length < MIN_CHUNK || comp.length > MAX_CHUNK) continue;
        let mx = 0, my = 0, mz = 0;
        for (const c of comp) { mx += vx[c]; my += vy[c]; mz += vz[c]; }
        if (Math.hypot(mx, my, mz) / comp.length < MIN_SPEED) continue;   // coherent motion of the whole cluster
        candidates++;
        let h = 0;
        for (const c of comp) h = (h ^ Math.imul(c + 1, 2654435761)) >>> 0;
        const sig = `${comp.length}:${h}`;
        sigs.add(sig);
        if (this.prevSigs.has(sig)) chosen.push({ ids: comp, sig });
      }
      this.prevSigs = sigs;
      if (chosen.length === 0) return { promoted: 0, members: 0, candidates };

      // Free body slots (state 0 in the snapshot) and the batch itself.
      const free: number[] = [];
      for (let b = 0; b < MAX_BODIES && free.length < chosen.length; b++) if (bf[(b * 9 + 8) * 4] < 0.5) free.push(b);
      const entries: number[] = [];
      const refs: { body: number; x: number; y: number; z: number }[] = [];
      let n = 0;
      for (const ch of chosen) {
        const body = free[n];
        if (body === undefined) break;
        if (entries.length / 4 + ch.ids.length > PROMO_MAX) continue;
        let sx = 0, sy = 0, sz = 0;
        for (const id of ch.ids) { entries.push(id, body, 0, 0); sx += px[id]; sy += py[id]; sz += pz[id]; }
        refs.push({ body, x: sx / ch.ids.length, y: sy / ch.ids.length, z: sz / ch.ids.length });
        n++;
      }
      if (n === 0) return { promoted: 0, members: 0, candidates };
      if (epoch !== this.epoch) return null;

      const dev = this.d.device;
      const q = dev.queue;
      for (const r of refs) q.writeBuffer(this.bodies, (r.body * 9 + 7) * 16, new Float32Array([r.x, r.y, r.z, 0]));
      const E = entries.length / 4;
      q.writeBuffer(this.promo, 0, new Uint32Array(entries));
      const high = Math.max(this.bodyHigh, Math.max(...refs.map((r) => r.body)) + 1);
      q.writeBuffer(this.info, 0, new Uint32Array([E, high, 0, 0]));
      const enc = dev.createCommandEncoder({ label: 'rigidPromote' });
      enc.clearBuffer(this.pacc, 0, high * 16 * 4);
      const pass = enc.beginComputePass({ label: 'rigidPromote' });
      const run = (name: 'sums' | 'com' | 'inertia' | 'finalize' | 'mark', items: number) => {
        pass.setPipeline(this.pInit[name]);
        pass.setBindGroup(0, this.bgInit[name]);
        pass.dispatchWorkgroups(Math.ceil(items / this.d.wg));
      };
      run('sums', E);
      run('com', high);
      run('inertia', E);
      run('finalize', high);
      run('mark', E);
      pass.end();
      q.submit([enc.finish()]);
      this.bodyHigh = high;
      this.active = true;
      this.promoted += n;
      return { promoted: n, members: E, candidates };
    } finally {
      this.busy = false;
    }
  }


  /**
   * Make bodies out of explicitly chosen particle groups (e.g. the wheels of a vehicle) instead of scanning for them.
   * Group i becomes body i. Needs a valid idMap: call it right after a sort. `grip` multiplies the ground slip friction.
   */
  promoteGroups(groups: { ids: number[]; center: [number, number, number] }[], grip = 1, base = 0) {
    const dev = this.d.device;
    const q = dev.queue;
    const entries: number[] = [];
    groups.forEach((g, gi) => {
      const body = base + gi;
      for (const id of g.ids) entries.push(id, body, 0, 0);
      q.writeBuffer(this.bodies, (body * 9 + 7) * 16, new Float32Array([g.center[0], g.center[1], g.center[2], grip]));
    });
    const E = entries.length / 4;
    const high = base + groups.length;
    this.nextBody = Math.max(this.nextBody, high);
    q.writeBuffer(this.promo, 0, new Uint32Array(entries));
    q.writeBuffer(this.info, 0, new Uint32Array([E, high, 0, 0]));
    const enc = dev.createCommandEncoder({ label: 'rigidPromoteGroups' });
    enc.clearBuffer(this.pacc, 0, high * 16 * 4);
    const pass = enc.beginComputePass({ label: 'rigidPromoteGroups' });
    const run = (name: 'sums' | 'com' | 'inertia' | 'finalize' | 'mark', items: number) => {
      pass.setPipeline(this.pInit[name]);
      pass.setBindGroup(0, this.bgInit[name]);
      pass.dispatchWorkgroups(Math.ceil(items / this.d.wg));
    };
    run('sums', E); run('com', high); run('inertia', E); run('finalize', high); run('mark', E);
    pass.end();
    q.submit([enc.finish()]);
    this.bodyHigh = Math.max(this.bodyHigh, high);
    this.active = true;
    this.promoted += groups.length;
  }

  /** Attach the wheel bodies (see promoteGroups) to chassis anchor particles with suspension joints. */
  setWheels(wheels: { body: number; anchors: number[]; rest: [number, number, number] }[]) {
    const buf = new ArrayBuffer(Math.max(16, wheels.length) * 96);
    const u = new Uint32Array(buf), f = new Float32Array(buf);
    wheels.forEach((w, i) => {
      const o = i * 24;
      u[o] = w.body; u[o + 1] = Math.min(16, w.anchors.length);
      w.anchors.slice(0, 16).forEach((a, k) => { u[o + 4 + k] = a; });
      f[o + 20] = w.rest[0]; f[o + 21] = w.rest[1]; f[o + 22] = w.rest[2];
    });
    this.d.device.queue.writeBuffer(this.joints, 0, buf);
    this.wheelCount = wheels.length;
    this.setDrive(0, 0);
  }

  /** Throttle -1..1 (positive = forward, +Z) and brake 0..1. Call every frame while driving. */
  setDrive(throttle: number, brake: number) {
    const t = this.tune;
    const buf = new ArrayBuffer(64);
    const f = new Float32Array(buf);
    f.set([throttle, brake, t.motor, t.brake, t.kh, t.kv, t.ch, t.cv, t.kA, t.cA, t.fmax, 0], 0);
    new Uint32Array(buf)[12] = this.wheelCount;
    this.d.device.queue.writeBuffer(this.ctl, 0, buf);
  }
  /** Debug: live bodies and how many particles they carry (slow readback). */
  async stats(): Promise<{ bodies: number; releasing: number; particles: number; largest: number; maxSpeed: number; maxSpin: number }> {
    const [ab] = await this.readBuffers([[this.bodies, MAX_BODIES * 9 * 16]]);
    const f = new Float32Array(ab);
    let bodies = 0, releasing = 0, particles = 0, largest = 0, maxSpeed = 0, maxSpin = 0;
    for (let b = 0; b < MAX_BODIES; b++) {
      const st = f[(b * 9 + 8) * 4];
      if (st < 0.5) continue;
      if (st > 1.5) releasing++; else bodies++;
      const m = f[(b * 9) * 4 + 3];
      particles += m;
      largest = Math.max(largest, m);
      maxSpeed = Math.max(maxSpeed, Math.hypot(f[(b * 9 + 1) * 4], f[(b * 9 + 1) * 4 + 1], f[(b * 9 + 1) * 4 + 2]));
      maxSpin = Math.max(maxSpin, Math.hypot(f[(b * 9 + 3) * 4], f[(b * 9 + 3) * 4 + 1], f[(b * 9 + 3) * 4 + 2]));
    }
    return { bodies, releasing, particles, largest, maxSpeed: +maxSpeed.toFixed(3), maxSpin: +maxSpin.toFixed(3) };
  }
}
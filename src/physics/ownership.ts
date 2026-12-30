import ownershipWgsl from '../shaders/ownership.wgsl?raw';
import type { Vec3 } from '../modeling/model';

/** Most owners at once, and parts (limbs) each can have. */
export const MAX_OWNERS = 32;
export const MAX_OWNER_PARTS = 32;
const MAX_OPS = 32;
const U_BYTES = 32 + MAX_OWNERS * 32 + MAX_OPS * 64;

/** What `ParticleOwnership` needs from the particle world (`ParticleWorld` passes itself). */
export interface OwnedWorld {
  readonly device: GPUDevice;
  readonly capacity: number;
  readonly count: number;
  buffers(): { pos: GPUBuffer; vel: GPUBuffer; bonds: GPUBuffer; sleep: GPUBuffer };
}

export interface OwnerOptions {
  /**
   * The slot table: 4 numbers per slot, `x, y, z` local to its part and `part` (0..31). A held block flies to its slot and stays there, moving with the part.
   * `boxSlots(w, h, d)` makes a simple one; a voxelised model (`voxelizeModel`) makes a shaped one.
   */
  slots: Float32Array;
  /** Slots that may be filled now (default all of them). Change it with `owner.setCapacity`: a shrinking body moves blocks from the tail into holes. */
  capacity?: number;
  /** Other particles collide with its settled blocks (default true). False: a ghost, a pickup that should not block anything. */
  solid?: boolean;
  /** `claim` from another owner may take its blocks (with that call's `steal` chance). Default false. */
  stealable?: boolean;
  /** Fill slot 0, 1, 2 ... in order (a blueprint that builds bottom up) instead of at random. Default false. */
  inOrder?: boolean;
  /** How fast a block flies to its slot, cells/s (default 60). */
  speed?: number;
  /** How sharply it settles once there, 1/s (default 30). */
  snap?: number;
}

/** Where an operation acts. Without `center` / `radius` it acts on everything the owner holds. */
export interface OwnershipArea { center?: Vec3; radius?: number; }

export interface ClaimOptions { center: Vec3; radius: number; /** At most this many this frame (default all). */ max?: number; /** Chance per block, 0..1 (default 1): a small value tears a little each frame. */ chance?: number; /** Chance per block held by a `stealable` owner (default 0). */ steal?: number; }
export interface ReleaseOptions extends OwnershipArea { max?: number; chance?: number; /** Velocity given to the freed blocks. */ velocity?: Vec3; /** Speed away from `center`. */ outward?: number; /** Random speed added. Default 4. */ spread?: number; }
export interface TransferOptions extends OwnershipArea { max?: number; chance?: number; velocity?: Vec3; }

/** A flat box of slots `w x h x d` cells, centred on the part in x and z and standing on it, filled bottom layer first. */
export function boxSlots(w: number, h: number, d: number, part = 0): Float32Array {
  const out = new Float32Array(w * h * d * 4);
  let k = 0;
  for (let y = 0; y < h; y++) for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) out.set([x - (w - 1) / 2, y + 0.5, z - (d - 1) / 2, part], 4 * k++);
  return out;
}

/** One owner of particles (a body, a blueprint, a thrown ball). Made by `world.ownership.create`. @experimental */
export class Owner {
  /** Blocks held now, and how many of them have arrived in their slots. Read back from the GPU, so a frame or two late. */
  count = 0;
  settled = 0;
  /** True once `destroy` has been called. */
  destroyed = false;
  /** @internal */ cap: number;
  /** @internal */ solid: boolean;
  /** @internal */ stealable: boolean;
  /** @internal */ readonly inOrder: boolean;
  /** @internal */ speed: number;
  /** @internal */ snap: number;
  /** @internal */ releaseSpread = 4;
  /** @internal */ releaseUp = 0;
  /** @internal */ freeIn = 0;

  /** @internal */
  constructor(private sys: ParticleOwnership, readonly id: number, /** @internal */ readonly base: number, /** Slots in the table. */ readonly size: number, o: OwnerOptions) {
    this.cap = Math.min(size, o.capacity ?? size);
    this.solid = o.solid ?? true; this.stealable = o.stealable ?? false; this.inOrder = o.inOrder ?? false;
    this.speed = o.speed ?? 60; this.snap = o.snap ?? 30;
  }

  /** Move a part: its world position and rotation (quaternion x, y, z, w). Call every frame for moving parts; blocks already in their slots are carried with it. */
  setPart(part: number, position: Vec3, quaternion: [number, number, number, number] = [0, 0, 0, 1]): void {
    this.sys.writePart(this.id, part, position, quaternion, false);
  }
  /** Put every part at one transform (a rigid body, a new owner). Also resets their motion, so a teleport does not fling the blocks. */
  place(position: Vec3, quaternion: [number, number, number, number] = [0, 0, 0, 1]): void {
    for (let p = 0; p < MAX_OWNER_PARTS; p++) this.sys.writePart(this.id, p, position, quaternion, true);
  }
  /** How many slots may be filled (0..size). */
  setCapacity(n: number): void { this.cap = Math.max(0, Math.min(this.size, Math.floor(n))); }
  setFlags(o: { solid?: boolean; stealable?: boolean }): void { this.solid = o.solid ?? this.solid; this.stealable = o.stealable ?? this.stealable; }
  /** New slot table of the same size or smaller (the shape changes, the blocks fly to their new places). */
  setSlots(slots: Float32Array): void { this.sys.writeSlots(this, slots); }
  /** Let everything go and free the owner. `velocity` is the random speed of the burst (default 4), `up` an upward kick. */
  destroy(o: { velocity?: number; up?: number } = {}): void {
    if (this.destroyed) return;
    this.destroyed = true; this.releaseSpread = o.velocity ?? 4; this.releaseUp = o.up ?? 0; this.freeIn = 3;
  }
}

/**
 * PARTICLE OWNERSHIP (`world.ownership`): blocks of a solid particle world that belong to something. An owner is a table of slots on up to 32 moving parts; `claim` tears loose
 * matter into it, the blocks fly to their slots and hold them while the parts move, `transfer` hands them to another owner and `release` turns them back into debris. All of it
 * runs on the GPU inside the world's frame, so it costs one pass whatever the number of blocks. A held block keeps its true position: the engine draws and shadows it (with its
 * colour) like any other, others collide with it if the owner is `solid`, `world.remove` ignores it. Operations are queued and run on the next frame. @experimental
 */
export class ParticleOwnership {
  private owners: (Owner | null)[] = new Array(MAX_OWNERS).fill(null);
  private ops: { type: number; c: Vec3; r: number; v: Vec3; out: number; a: number; b: number; max: number; chance: number; spread: number; steal: number }[] = [];
  private readonly uData = new ArrayBuffer(U_BYTES);
  private readonly parts = new Float32Array(MAX_OWNERS * MAX_OWNER_PARTS * 12);
  private readonly before = new Float32Array(MAX_OWNERS * MAX_OWNER_PARTS * 12);
  private readonly uBuf: GPUBuffer;
  private readonly partBuf: GPUBuffer;
  private readonly beforeBuf: GPUBuffer;
  private readonly held: GPUBuffer;
  private readonly taken: GPUBuffer;
  private readonly slots: GPUBuffer;
  private readonly cnt: GPUBuffer;
  private readonly staging: GPUBuffer;
  private reading = false;
  private pipeline: GPUComputePipeline;
  private bind: GPUBindGroup;
  private freeRanges: [number, number][];
  private frame = 0;
  private epoch = 0;
  /** Slots available over all owners. */
  readonly maxSlots: number;

  constructor(private world: OwnedWorld) {
    const d = world.device, S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, UN = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
    this.maxSlots = world.capacity;
    this.freeRanges = [[0, this.maxSlots]];
    const mk = (size: number, usage: number, label: string) => d.createBuffer({ size, usage, label });
    this.uBuf = mk(U_BYTES, UN, 'ownU');
    this.partBuf = mk(this.parts.byteLength, UN, 'ownParts');
    this.beforeBuf = mk(this.before.byteLength, UN, 'ownPartsBefore');
    this.held = mk(world.capacity * 4, S, 'ownHeld');
    this.taken = mk(this.maxSlots * 4, S, 'ownTaken');
    this.slots = mk(this.maxSlots * 16, S, 'ownSlots');
    this.cnt = mk(128 * 4, S, 'ownCnt');
    this.staging = mk(64 * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST, 'ownRead');
    this.pipeline = d.createComputePipeline({ label: 'ownership', layout: 'auto', compute: { module: d.createShaderModule({ label: 'ownership', code: ownershipWgsl }), entryPoint: 'main' } });
    const b = world.buffers();
    this.bind = d.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [this.uBuf, this.partBuf, this.beforeBuf, b.pos, b.vel, b.bonds, b.sleep, this.held, this.taken, this.slots, this.cnt].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
  }

  /** True when there is anything for the GPU to do (the world calls this each frame). */
  get active(): boolean { return this.ops.length > 0 || this.owners.some((o) => o !== null); }
  /** Blocks held by all owners (a frame or two late). */
  get heldCount(): number { return this.owners.reduce((n, o) => n + (o ? o.count : 0), 0); }

  /** A new owner. Its parts start at the origin: call `owner.place(position)` before the next frame. */
  create(o: OwnerOptions): Owner {
    const size = Math.floor(o.slots.length / 4);
    if (size < 1) throw new Error('ownership.create: slots is empty (4 numbers per slot: x, y, z, part; see boxSlots)');
    const id = this.owners.indexOf(null);
    if (id < 0) throw new Error(`ownership.create: all ${MAX_OWNERS} owners are in use; destroy() one first`);
    const ri = this.freeRanges.findIndex((r) => r[1] >= size);
    if (ri < 0) throw new Error(`ownership.create: no room for ${size} slots (${this.maxSlots} in total, the world capacity)`);
    const base = this.freeRanges[ri][0];
    this.freeRanges[ri] = [base + size, this.freeRanges[ri][1] - size];
    const owner = new Owner(this, id, base, size, o);
    this.owners[id] = owner;
    this.writeSlots(owner, o.slots);
    const q = this.world.device.queue;
    q.writeBuffer(this.taken, base * 4, new Uint32Array(size));
    q.writeBuffer(this.cnt, (64 + id) * 4, new Uint32Array([0]));
    owner.place([0, 0, 0]);
    return owner;
  }

  /** @internal */
  writeSlots(owner: Owner, slots: Float32Array): void {
    if (slots.length / 4 > owner.size) throw new Error(`setSlots: ${slots.length / 4} slots for an owner with room for ${owner.size}`);
    this.world.device.queue.writeBuffer(this.slots, owner.base * 16, slots as unknown as GPUAllowSharedBufferSource);
  }

  /** @internal */
  writePart(owner: number, part: number, p: Vec3, q: [number, number, number, number], still: boolean): void {
    const at = (owner * MAX_OWNER_PARTS + (part & (MAX_OWNER_PARTS - 1))) * 12, [x, y, z, w] = q, f = this.parts;
    f[at] = 1 - 2 * (y * y + z * z); f[at + 1] = 2 * (x * y - z * w); f[at + 2] = 2 * (x * z + y * w); f[at + 3] = p[0];
    f[at + 4] = 2 * (x * y + z * w); f[at + 5] = 1 - 2 * (x * x + z * z); f[at + 6] = 2 * (y * z - x * w); f[at + 7] = p[1];
    f[at + 8] = 2 * (x * z - y * w); f[at + 9] = 2 * (y * z + x * w); f[at + 10] = 1 - 2 * (x * x + y * y); f[at + 11] = p[2];
    if (still) this.before.set(f.subarray(at, at + 12), at);
  }

  private push(type: number, o: { center?: Vec3; radius?: number; velocity?: Vec3; outward?: number; max?: number; chance?: number; spread?: number; steal?: number }, a: number, b = 0) {
    if (this.ops.length >= MAX_OPS * 4) return;   // the game is queueing far faster than frames run
    this.ops.push({ type, c: o.center ?? [0, 0, 0], r: o.radius ?? 1e9, v: o.velocity ?? [0, 0, 0], out: o.outward ?? 0, a, b, max: o.max ?? 0xffffffff, chance: o.chance ?? 1, spread: o.spread ?? 4, steal: o.steal ?? 0 });
  }
  /** Tear loose matter inside a sphere into `owner` (bonds are cut; rigid chunks and removed blocks are left alone). */
  claim(owner: Owner, o: ClaimOptions): void { this.push(1, o, owner.id); }
  /** Turn blocks of `owner` back into ordinary debris. */
  release(owner: Owner, o: ReleaseOptions = {}): void { this.push(3, o, owner.id); }
  /** Move blocks from one owner to another; they fly across. */
  transfer(from: Owner, to: Owner, o: TransferOptions = {}): void { this.push(4, o, from.id, to.id); }
  /** Give particles you already have (`world.addBody(...).ids`) straight to `owner`, `ids[i]` to slot `i`. They must not be held by anyone. */
  adopt(owner: Owner, ids: ArrayLike<number>): void {
    const n = Math.min(ids.length, owner.size), q = this.world.device.queue;
    const taken = new Uint32Array(n);
    let run = 0;
    for (let i = 0; i < n; i++) taken[i] = ids[i] + 1;
    q.writeBuffer(this.taken, owner.base * 4, taken);
    for (let i = 1; i <= n; i++) {
      if (i < n && ids[i] === ids[i - 1] + 1) continue;          // consecutive ids are written in one go
      const data = new Uint32Array(i - run);
      for (let k = 0; k < data.length; k++) data[k] = (((owner.id + 1) << 24) | (run + k)) >>> 0;
      q.writeBuffer(this.held, ids[run] * 4, data);
      run = i;
    }
    q.writeBuffer(this.cnt, (64 + owner.id) * 4, new Uint32Array([n]));
  }

  /** Forget every owner (`world.clearParticles` calls this). */
  reset(): void {
    this.epoch++;
    this.owners.fill(null);
    this.ops.length = 0;
    this.freeRanges = [[0, this.maxSlots]];
    const e = this.world.device.createCommandEncoder({ label: 'ownReset' });
    e.clearBuffer(this.held); e.clearBuffer(this.taken); e.clearBuffer(this.cnt);
    this.world.device.queue.submit([e.finish()]);
  }

  private free(o: Owner) {
    this.owners[o.id] = null;
    this.freeRanges.push([o.base, o.size]);
    this.freeRanges.sort((a, b) => a[0] - b[0]);
    for (let i = 0; i + 1 < this.freeRanges.length; i++) {
      const [a, b] = [this.freeRanges[i], this.freeRanges[i + 1]];
      if (a[0] + a[1] === b[0]) { a[1] += b[1]; this.freeRanges.splice(i + 1, 1); i--; }
    }
  }

  /** Read the counts of the frame that was submitted last. */
  private readCounts() {
    if (this.reading) return;
    this.reading = true;
    const d = this.world.device, e = d.createCommandEncoder({ label: 'ownRead' }), epoch = this.epoch, who = this.owners.slice();
    e.copyBufferToBuffer(this.cnt, 0, this.staging, 0, 64 * 4);
    d.queue.submit([e.finish()]);
    void this.staging.mapAsync(GPUMapMode.READ).then(() => {
      const c = new Uint32Array(this.staging.getMappedRange());
      if (epoch === this.epoch) who.forEach((o, i) => { if (o) { o.count = c[i]; o.settled = c[32 + i]; } });
      this.staging.unmap();
      this.reading = false;
    }).catch(() => { this.reading = false; });
  }

  /** Encode this frame's ownership pass (the world does this before its sort and solve). `dt` = the frame's time step. */
  encode(encoder: GPUCommandEncoder, dt: number): void {
    const n = this.world.count;
    if (!this.active || n === 0) return;
    this.readCounts();
    const q = this.world.device.queue, f = new Float32Array(this.uData), u = new Uint32Array(this.uData);
    const ops = this.ops.splice(0, MAX_OPS);
    this.frame++;
    u.set([n, this.frame, ops.length, 0], 0);
    f.set([Math.min(dt, 0.05), 0, 0, 0], 4);
    let at = 8;
    for (let i = 0; i < MAX_OWNERS; i++, at += 8) {
      const o = this.owners[i];
      if (!o) { f.fill(0, at, at + 8); continue; }
      u.set([o.base, o.destroyed ? 0 : o.cap, o.size, (o.inOrder ? 1 : 0) | (o.solid ? 2 : 0) | (o.stealable ? 4 : 0) | (o.destroyed ? 8 : 0)], at);
      f.set([o.speed, o.snap, o.releaseSpread, o.releaseUp], at + 4);
    }
    for (const p of ops) {
      f.set([...p.c, p.r, ...p.v, p.out], at);
      u.set([p.type, p.a, p.b, p.max >>> 0], at + 8);
      f.set([p.chance, p.spread, p.steal, 0], at + 12);
      at += 16;
    }
    q.writeBuffer(this.uBuf, 0, this.uData);
    q.writeBuffer(this.partBuf, 0, this.parts);
    q.writeBuffer(this.beforeBuf, 0, this.before);
    this.before.set(this.parts);
    encoder.clearBuffer(this.cnt, 0, 64 * 4);                 // held and settled counts
    encoder.clearBuffer(this.cnt, 96 * 4, 32 * 4);            // per-operation budgets; the fill cursors (64..95) live on
    const pass = encoder.beginComputePass({ label: 'ownership' });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bind);
    pass.dispatchWorkgroups(Math.ceil(n / 64));
    pass.end();
    for (const o of this.owners) if (o?.destroyed && --o.freeIn <= 0) this.free(o);
  }
}

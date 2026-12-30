import ownershipWgsl from '../shaders/ownership.wgsl?raw';
import paintWgsl from '../shaders/ownership_paint.wgsl?raw';
import { packParticleColor } from './particleColor';
import type { Vec3 } from '../modeling/model';

/** Most owners at once, parts (limbs) one owner can have, and parts over all owners together. */
export const MAX_OWNERS = 32;
export const MAX_OWNER_PARTS = 64;
export const MAX_TOTAL_PARTS = 1280;
const MAX_OPS = 32;
const U_BYTES = 32 + MAX_OWNERS * 48 + MAX_OPS * 64;

/** What `ParticleOwnership` needs from the particle world (`ParticleWorld` passes itself). */
export interface OwnedWorld {
  readonly device: GPUDevice;
  readonly capacity: number;
  readonly count: number;
  buffers(): { pos: GPUBuffer; vel: GPUBuffer; bonds: GPUBuffer; sleep: GPUBuffer; colors: GPUBuffer; held: GPUBuffer; parts: GPUBuffer };
}

export interface OwnerOptions {
  /**
   * The slot table: 4 numbers per slot, `x, y, z` local to its part and `part` (0..63). A held block flies to its slot and stays there, moving with the part.
   * `boxSlots(w, h, d)` makes a simple one; a voxelised model (`voxelizeModel`) makes a shaped one.
   */
  slots: Float32Array;
  /** A colour per slot: a block is repainted as it takes the slot, and keeps the colour if released. `0xRRGGBB` or `packParticleColor(...)`; 0 keeps the block's own colour. */
  colors?: ArrayLike<number>;
  /** How many parts this owner has (default: the highest part in `slots` + 1). Ask for more if `setSlots` will use more later. */
  parts?: number;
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

/** Return a range to a free list, joining neighbours. */
function giveBack(list: [number, number][], at: number, size: number) {
  list.push([at, size]);
  list.sort((a, b) => a[0] - b[0]);
  for (let i = 0; i + 1 < list.length; i++) if (list[i][0] + list[i][1] === list[i + 1][0]) { list[i][1] += list[i + 1][1]; list.splice(i + 1, 1); i--; }
}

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
  /** @internal */ table: Float32Array = new Float32Array(0);
  /** @internal */ paint: Uint32Array = new Uint32Array(0);

  /** @internal */
  constructor(private sys: ParticleOwnership, readonly id: number, /** @internal */ readonly base: number, /** Slots in the table. */ readonly size: number, /** @internal */ readonly partBase: number, /** Parts this owner has. */ readonly partCount: number, o: OwnerOptions) {
    this.cap = Math.min(size, o.capacity ?? size);
    this.solid = o.solid ?? true; this.stealable = o.stealable ?? false; this.inOrder = o.inOrder ?? false;
    this.speed = o.speed ?? 60; this.snap = o.snap ?? 30;
  }

  private checkPart(part: number) {
    if (!(part >= 0 && part < this.partCount)) throw new Error(`owner.setPart: part ${part}, but this owner has ${this.partCount} (parts 0..${this.partCount - 1}); pass parts: to ownership.create for more`);
  }
  /** A colour per slot (see `OwnerOptions.colors`): blocks already held are repainted too. */
  setColors(colors: ArrayLike<number>): void { this.sys.writeSlots(this, this.table, colors); }
  /** Move a part: its world position and rotation (quaternion x, y, z, w). Call every frame for moving parts; blocks already in their slots are carried with it. */
  setPart(part: number, position: Vec3, quaternion: [number, number, number, number] = [0, 0, 0, 1]): void {
    this.checkPart(part);
    this.sys.writePart(this.partBase + part, position, quaternion, false);
  }
  /** Put every part at one transform (a rigid body, a new owner). Also resets their motion, so a teleport does not fling the blocks. */
  place(position: Vec3, quaternion: [number, number, number, number] = [0, 0, 0, 1]): void {
    for (let p = 0; p < this.partCount; p++) this.sys.writePart(this.partBase + p, position, quaternion, true);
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
  private readonly parts = new Float32Array(MAX_TOTAL_PARTS * 12);
  private readonly before = new Float32Array(MAX_TOTAL_PARTS * 12);
  private paintPipe: GPUComputePipeline;
  private paintBind: GPUBindGroup;
  private freeParts: [number, number][] = [[0, MAX_TOTAL_PARTS]];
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
    const b = world.buffers();
    this.partBuf = b.parts;
    this.beforeBuf = mk(this.before.byteLength, UN, 'ownPartsBefore');
    this.held = b.held;
    this.taken = mk(this.maxSlots * 4, S, 'ownTaken');
    this.slots = mk(this.maxSlots * 32, S, 'ownSlots');
    this.cnt = mk(128 * 4, S, 'ownCnt');
    this.staging = mk(64 * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST, 'ownRead');
    this.pipeline = d.createComputePipeline({ label: 'ownership', layout: 'auto', compute: { module: d.createShaderModule({ label: 'ownership', code: ownershipWgsl }), entryPoint: 'main' } });
    this.paintPipe = d.createComputePipeline({ label: 'ownershipPaint', layout: 'auto', compute: { module: d.createShaderModule({ label: 'ownershipPaint', code: paintWgsl }), entryPoint: 'main' } });
    this.paintBind = d.createBindGroup({ layout: this.paintPipe.getBindGroupLayout(0), entries: [this.held, b.colors].map((buffer, binding) => ({ binding, resource: { buffer } })) });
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
    let maxPart = 0;
    for (let i = 0; i < size; i++) maxPart = Math.max(maxPart, o.slots[i * 4 + 3] | 0);
    const nParts = Math.floor(o.parts ?? maxPart + 1);
    if (nParts < 1 || nParts > MAX_OWNER_PARTS || maxPart >= nParts) throw new Error(`ownership.create: ${nParts} parts with slots on part ${maxPart}; an owner has 1..${MAX_OWNER_PARTS} parts, numbered from 0`);
    const id = this.owners.indexOf(null);
    if (id < 0) throw new Error(`ownership.create: all ${MAX_OWNERS} owners are in use; destroy() one first`);
    const ri = this.freeRanges.findIndex((r) => r[1] >= size);
    if (ri < 0) throw new Error(`ownership.create: no room for ${size} slots (${this.maxSlots} in total, the world capacity)`);
    const pi = this.freeParts.findIndex((r) => r[1] >= nParts);
    if (pi < 0) throw new Error(`ownership.create: no room for ${nParts} more parts (${MAX_TOTAL_PARTS} over all owners)`);
    const base = this.freeRanges[ri][0], partBase = this.freeParts[pi][0];
    this.freeRanges[ri] = [base + size, this.freeRanges[ri][1] - size];
    this.freeParts[pi] = [partBase + nParts, this.freeParts[pi][1] - nParts];
    const owner = new Owner(this, id, base, size, partBase, nParts, o);
    this.owners[id] = owner;
    this.writeSlots(owner, o.slots, o.colors);
    this.world.device.queue.writeBuffer(this.taken, base * 4, new Uint32Array(size));
    owner.place([0, 0, 0]);
    return owner;
  }

  /** @internal */
  writeSlots(owner: Owner, slots: Float32Array, colors?: ArrayLike<number>): void {
    const n = Math.floor(slots.length / 4);
    if (n > owner.size) throw new Error(`setSlots: ${n} slots for an owner with room for ${owner.size}`);
    for (let i = 0; i < n; i++) if ((slots[i * 4 + 3] | 0) >= owner.partCount) throw new Error(`setSlots: a slot is on part ${slots[i * 4 + 3] | 0}, but this owner has ${owner.partCount} parts`);
    owner.table = slots.slice();
    if (colors) {
      owner.paint = new Uint32Array(owner.size);
      for (let i = 0; i < Math.min(owner.size, colors.length); i++) { const v = colors[i]; owner.paint[i] = v === 0 ? 0 : v <= 0xffffff ? packParticleColor(v) : v >>> 0; }
    }
    const data = new Float32Array(n * 8), u = new Uint32Array(data.buffer);
    for (let i = 0; i < n; i++) {
      data[i * 8] = slots[i * 4]; data[i * 8 + 1] = slots[i * 4 + 1]; data[i * 8 + 2] = slots[i * 4 + 2];
      u[i * 8 + 3] = slots[i * 4 + 3] | 0;
      u[i * 8 + 4] = owner.paint[i] ?? 0;
    }
    this.world.device.queue.writeBuffer(this.slots, owner.base * 32, data);
  }

  /** @internal */
  writePart(part: number, p: Vec3, q: [number, number, number, number], still: boolean): void {
    const at = part * 12, [x, y, z, w] = q, f = this.parts;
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
      const data = new Uint32Array((i - run) * 4);
      for (let k = 0; k < i - run; k++) data[k * 4] = (((owner.id + 1) << 24) | (run + k)) >>> 0;
      q.writeBuffer(this.held, ids[run] * 16, data);
      run = i;
    }
  }

  /** Forget every owner (`world.clearParticles` calls this). */
  reset(): void {
    this.epoch++;
    this.owners.fill(null);
    this.ops.length = 0;
    this.freeRanges = [[0, this.maxSlots]];
    this.freeParts = [[0, MAX_TOTAL_PARTS]];
    const e = this.world.device.createCommandEncoder({ label: 'ownReset' });
    e.clearBuffer(this.held); e.clearBuffer(this.taken); e.clearBuffer(this.cnt);
    this.world.device.queue.submit([e.finish()]);
  }

  private free(o: Owner) {
    this.owners[o.id] = null;
    giveBack(this.freeRanges, o.base, o.size);
    giveBack(this.freeParts, o.partBase, o.partCount);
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
    for (let i = 0; i < MAX_OWNERS; i++, at += 12) {
      const o = this.owners[i];
      if (!o) { f.fill(0, at, at + 12); continue; }
      u.set([o.base, o.destroyed ? 0 : o.cap, o.size, (o.inOrder ? 1 : 0) | (o.solid ? 2 : 0) | (o.stealable ? 4 : 0) | (o.destroyed ? 8 : 0)], at);
      f.set([o.speed, o.snap, o.releaseSpread, o.releaseUp], at + 4);
      u.set([o.partBase, o.partCount, 0, 0], at + 8);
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
    encoder.clearBuffer(this.cnt);                            // counts, in-order cursors and per-operation budgets
    const pass = encoder.beginComputePass({ label: 'ownership' });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bind);
    pass.dispatchWorkgroups(Math.ceil(n / 64));
    if (this.owners.some((o) => o && o.paint.length)) {       // repaint blocks in slots that have a colour (ids are below the particle count)
      pass.setPipeline(this.paintPipe);
      pass.setBindGroup(0, this.paintBind);
      pass.dispatchWorkgroups(Math.ceil(n / 64));
    }
    pass.end();
    for (const o of this.owners) if (o?.destroyed && --o.freeIn <= 0) this.free(o);
  }
}

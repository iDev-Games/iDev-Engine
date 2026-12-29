/**
 * A grid of STATIC unit blocks the GPU particle world collides with (`world.setOccupancy(grid)`): your voxel terrain, walls and floors as far as the particle solver is
 * concerned. The solver knows only a heightfield for the ground; this lets debris, rubble and grains land on and slide off real blocks, in caves and under roofs.
 *
 * The grid is a WINDOW of the world: cell (x, y, z) in world cells is texel (x - origin[0], y - origin[1], z - origin[2]). Blocks outside the window do not collide, so keep the
 * window around the action (and `setOrigin` + rewrite it as the player moves). A cell is the unit cube from (x, y, z) to (x + 1, y + 1, z + 1) in world cells, the same lattice
 * `addBody` uses (a particle of integer cell (x, y, z) sits at its centre). The CPU copy is `data` (1 = solid); `set` / `fillBox` mark what changed and the world uploads it
 * at the start of the next frame (or call `world.occupancyGpu.sync()` yourself). Memory is one byte per cell (256 x 128 x 256 = 8 MiB); each axis is at most 2048.
 * Node-safe: no GPU object is touched here. @experimental
 */
export class OccupancyGrid {
  readonly data: Uint8Array;
  /** Cells per axis. */
  readonly size: [number, number, number];
  /** World cell of texel (0, 0, 0). Change it with `setOrigin`. */
  origin: [number, number, number];
  /** Bumped by every change: the GPU copy is current when it matches. */
  version = 1;
  /** Dirty range in z slices, [lo, hi), or null when clean (internal). */
  dirtyZ: [number, number] | null = [0, 0];

  constructor(size: [number, number, number], origin: [number, number, number] = [0, 0, 0]) {
    if (size.some((n) => !Number.isInteger(n) || n < 1 || n > 2048)) throw new Error('OccupancyGrid: each axis must be an integer from 1 to 2048 cells, got ' + size.join(' x '));
    this.size = [size[0], size[1], size[2]];
    this.origin = [Math.floor(origin[0]), Math.floor(origin[1]), Math.floor(origin[2])];
    this.data = new Uint8Array(size[0] * size[1] * size[2]);
    this.markAll();
  }

  private markAll() { this.dirtyZ = [0, this.size[2]]; this.version++; }
  private mark(z0: number, z1: number) {
    this.dirtyZ = this.dirtyZ ? [Math.min(this.dirtyZ[0], z0), Math.max(this.dirtyZ[1], z1)] : [z0, z1];
    this.version++;
  }

  /** Index of world cell (x, y, z) in `data`, or -1 outside the window. */
  index(x: number, y: number, z: number): number {
    const lx = Math.floor(x) - this.origin[0], ly = Math.floor(y) - this.origin[1], lz = Math.floor(z) - this.origin[2];
    if (lx < 0 || ly < 0 || lz < 0 || lx >= this.size[0] || ly >= this.size[1] || lz >= this.size[2]) return -1;
    return lx + this.size[0] * (ly + this.size[1] * lz);
  }
  /** Is the world cell containing (x, y, z) solid? Outside the window: false. */
  get(x: number, y: number, z: number): boolean { const i = this.index(x, y, z); return i >= 0 && this.data[i] !== 0; }
  /** Make one world cell solid (or empty with `solid = false`). Cells outside the window are ignored. */
  set(x: number, y: number, z: number, solid = true): void {
    const i = this.index(x, y, z);
    if (i < 0) return;
    const v = solid ? 1 : 0;
    if (this.data[i] === v) return;
    this.data[i] = v;
    const lz = Math.floor(z) - this.origin[2];
    this.mark(lz, lz + 1);
  }
  /** Fill the world cells x0 <= x < x1, y0 <= y < y1, z0 <= z < z1 (clipped to the window). */
  fillBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, solid = true): void {
    const [sx, sy, sz] = this.size, [ox, oy, oz] = this.origin, v = solid ? 1 : 0;
    const ax = Math.max(0, Math.floor(x0) - ox), bx = Math.min(sx, Math.floor(x1) - ox);
    const ay = Math.max(0, Math.floor(y0) - oy), by = Math.min(sy, Math.floor(y1) - oy);
    const az = Math.max(0, Math.floor(z0) - oz), bz = Math.min(sz, Math.floor(z1) - oz);
    if (ax >= bx || ay >= by || az >= bz) return;
    for (let z = az; z < bz; z++) for (let y = ay; y < by; y++) this.data.fill(v, ax + sx * (y + sy * z), bx + sx * (y + sy * z));
    this.mark(az, bz);
  }
  /** Fill the whole window from a function of the WORLD cell: `grid.fill((x, y, z) => y < terrain.heightAt(x, z))`. */
  fill(solid: (x: number, y: number, z: number) => boolean): void {
    const [sx, sy, sz] = this.size, [ox, oy, oz] = this.origin;
    for (let z = 0; z < sz; z++) for (let y = 0; y < sy; y++) for (let x = 0; x < sx; x++) this.data[x + sx * (y + sy * z)] = solid(x + ox, y + oy, z + oz) ? 1 : 0;
    this.markAll();
  }
  /** Empty every cell. */
  clear(): void { this.data.fill(0); this.markAll(); }
  /** Move the window: the data stays where it is in the array, so rewrite it (`fill`, `fillBox`) for the new area. */
  setOrigin(x: number, y: number, z: number): void { this.origin = [Math.floor(x), Math.floor(y), Math.floor(z)]; this.markAll(); }
}

/**
 * The GPU side of an `OccupancyGrid`: an `r8uint` 3D texture read with `textureLoad` (a sampled texture, so it does not count against the 8 storage buffers per stage the
 * particle kernels use) plus a small uniform. Created empty (`on` 0, a 1 x 1 x 1 texture) so every bind group is valid; `set` attaches a grid. @experimental
 */
export class OccupancyGpu {
  texture: GPUTexture;
  view: GPUTextureView;
  readonly uniform: GPUBuffer;
  private grid: OccupancyGrid | null = null;
  private seen = -1;
  private dims: [number, number, number] = [1, 1, 1];

  constructor(private device: GPUDevice) {
    this.texture = this.makeTexture([1, 1, 1]);
    this.view = this.texture.createView();
    this.uniform = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'occupancyU' });
    this.writeUniform();
  }

  private makeTexture(d: [number, number, number]): GPUTexture {
    return this.device.createTexture({ label: 'occupancy', size: d, dimension: '3d', format: 'r8uint', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  }

  /** Attach a grid (or null to detach). True when the texture was re-created: the bind groups using `view` must be rebuilt. */
  set(g: OccupancyGrid | null): boolean {
    this.grid = g;
    this.seen = -1;
    if (g) { g.dirtyZ = [0, g.size[2]]; g.version++; }   // a (re)attached grid is uploaded in full
    let replaced = false;
    const want: [number, number, number] = g ? g.size : [1, 1, 1];
    if (want[0] !== this.dims[0] || want[1] !== this.dims[1] || want[2] !== this.dims[2]) {
      this.texture.destroy();
      this.texture = this.makeTexture(want);
      this.view = this.texture.createView();
      this.dims = want;
      replaced = true;
    }
    this.sync();
    return replaced;
  }

  /** Upload what changed in the grid since the last call (the world calls this every frame). */
  sync(): void {
    const g = this.grid;
    if (!g) { this.writeUniform(); return; }
    if (g.version === this.seen) return;
    const dz = g.dirtyZ;
    if (dz && dz[1] > dz[0]) {
      const [sx, sy] = g.size, n = dz[1] - dz[0];
      this.device.queue.writeTexture(
        { texture: this.texture, origin: [0, 0, dz[0]] },
        g.data.subarray(sx * sy * dz[0], sx * sy * dz[1]) as unknown as GPUAllowSharedBufferSource,
        { bytesPerRow: sx, rowsPerImage: sy },
        [sx, sy, n],
      );
    }
    g.dirtyZ = null;
    this.seen = g.version;
    this.writeUniform();
  }

  private writeUniform() {
    const g = this.grid, buf = new ArrayBuffer(48), i = new Int32Array(buf), f = new Float32Array(buf);
    if (g) { i.set([g.origin[0], g.origin[1], g.origin[2], 0, g.size[0], g.size[1], g.size[2], 0]); f[8] = 1; }
    else i.set([0, 0, 0, 0, 1, 1, 1, 0]);
    this.device.queue.writeBuffer(this.uniform, 0, buf);
  }
}

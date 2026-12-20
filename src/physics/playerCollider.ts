import type { ParticleWorld } from './particles';

export interface PlayerColliderOptions {
  /** Columns on each side of the player that are mapped (window = 2 * half + 1 cells square). Default 14. */
  half?: number;
  /** Highest step the player can climb in one go (cells; 1 cell = 0.5 m). Default 1.1. */
  stepHeight?: number;
  /** Head room needed to stand (cells). Default 3.6 (1.8 m). */
  height?: number;
  /** Player radius (cells). Default 0.45. */
  radius?: number;
  /** Minimum time between GPU readbacks (ms). Default 200. */
  refreshMs?: number;
}

/**
 * Keeps a first-person player out of the voxel world: walls and tall rubble block, low rubble can be stepped onto, and the camera
 * follows the ground height. It reads the solid particles around the player back from the GPU a few times a second, builds a tiny
 * height / clearance map and answers `collide` and `ground` synchronously from that cache, so use it for a PLAYER sized window,
 * not for hundreds of characters. Cost: 16 bytes per particle in the world per refresh (a 100k-particle world reads 1.6 MB).
 *
 * ```ts
 * const pc = new PlayerCollider(engine.world);
 * const fps = new FpsController(canvas, engine.camera, pc.collide);
 * fps.ground = pc.ground;
 * engine.onFrame((dt) => { fps.update(dt); pc.update(fps.x, fps.z); });
 * ```
 * Limits: flying debris blocks like anything solid while it is in the player's column; the map is 0.2 s old (set `refreshMs` lower at a
 * cost); only solid particles count (water does not).
 * @experimental
 */
export class PlayerCollider {
  private half: number;
  private step: number;
  private height: number;
  private radius: number;
  private refreshMs: number;
  private n: number;
  private ox = 0;
  private oz = 0;
  private haveData = false;
  private groundTop: Float32Array;
  private ceilBottom: Float32Array;
  private busy = false;
  private last = -1e9;
  private lx = NaN;
  private lz = NaN;
  /** how many solid particles fell inside the last mapped window (for tests and stats) */
  mapped = 0;

  constructor(private world: ParticleWorld, opts: PlayerColliderOptions = {}) {
    this.half = opts.half ?? 14;
    this.step = opts.stepHeight ?? 1.1;
    this.height = opts.height ?? 3.6;
    this.radius = opts.radius ?? 0.45;
    this.refreshMs = opts.refreshMs ?? 200;
    this.n = 2 * this.half + 1;
    this.groundTop = new Float32Array(this.n * this.n);
    this.ceilBottom = new Float32Array(this.n * this.n);
  }

  private col(x: number, z: number): number {
    const i = Math.floor(x) - this.ox, k = Math.floor(z) - this.oz;
    return i < 0 || k < 0 || i >= this.n || k >= this.n ? -1 : k * this.n + i;
  }

  /** Floor height (cells) under a point: 0 on bare ground, higher on rubble, stairs and ledges within reach. */
  ground = (x: number, z: number): number => {
    const c = this.haveData ? this.col(x, z) : -1;
    return c < 0 ? 0 : Math.max(0, this.groundTop[c]);
  };

  private walkable(x: number, z: number, feet: number): boolean {
    const c = this.col(x, z);
    if (c < 0) return true;
    const g = Math.max(0, this.groundTop[c]);
    if (g - feet > this.step) return false;                              // too tall to step onto
    return this.ceilBottom[c] - Math.max(g, feet) >= this.height;        // enough head room
  }

  private blockedAt(x: number, z: number, feet: number): boolean {
    const r = this.radius;
    return !(this.walkable(x, z, feet) && this.walkable(x + r, z + r, feet) && this.walkable(x - r, z + r, feet)
      && this.walkable(x + r, z - r, feet) && this.walkable(x - r, z - r, feet));
  }

  /** Pass this to `FpsController` as its collide function (a property, so it can be handed over directly). */
  collide = (x: number, z: number): [number, number] => {
    if (!this.haveData || Number.isNaN(this.lx)) { this.lx = x; this.lz = z; return [x, z]; }
    const feet = this.ground(this.lx, this.lz);
    if (this.blockedAt(x, z, feet)) {
      // slide along the obstacle: keep whichever axis is still free
      if (!this.blockedAt(x, this.lz, feet)) { this.lx = x; return [x, this.lz]; }
      if (!this.blockedAt(this.lx, z, feet)) { this.lz = z; return [this.lx, z]; }
      return [this.lx, this.lz];
    }
    this.lx = x; this.lz = z;
    return [x, z];
  };

  /** Call once per frame with the player's position: starts a throttled refresh when due or when the player nears the window edge. */
  update(x: number, z: number): void {
    if (this.busy) return;
    const now = performance.now();
    const nearEdge = !this.haveData || Math.abs(Math.floor(x) - (this.ox + this.half)) > this.half - 4 || Math.abs(Math.floor(z) - (this.oz + this.half)) > this.half - 4;
    if (now - this.last < this.refreshMs && !(nearEdge && now - this.last > 40)) return;
    void this.refresh(x, z);
  }

  /** Read the solids around (x, z) back from the GPU and rebuild the map. Resolves when the new map is in place. */
  async refresh(x: number, z: number): Promise<void> {
    this.busy = true;
    this.last = performance.now();
    try {
      const feet = this.haveData && !Number.isNaN(this.lx) ? this.ground(this.lx, this.lz) : 0;
      const f = await this.world.readPositions();
      const u = new Uint32Array(f.buffer);
      const solidIds = this.world.solidCount;
      const ox = Math.floor(x) - this.half, oz = Math.floor(z) - this.half, n = this.n;
      const g = new Float32Array(n * n).fill(-1e9);
      const c = new Float32Array(n * n).fill(1e9);
      const count = Math.floor(f.length / 4);
      const reach = feet + this.step;
      let mapped = 0;
      // pass 1: the floor of every column = top of the highest cell whose bottom is within step height of the feet
      for (let i = 0; i < count; i++) {
        const px = f[i * 4], pz = f[i * 4 + 2];
        const ci = Math.floor(px) - ox, ck = Math.floor(pz) - oz;
        if (ci < 0 || ck < 0 || ci >= n || ck >= n) continue;
        if (u[i * 4 + 3] >= solidIds) continue;                       // water
        mapped++;
        const py = f[i * 4 + 1];
        if (py - 0.5 <= reach) { const idx = ck * n + ci; if (py + 0.5 > g[idx]) g[idx] = py + 0.5; }
      }
      // pass 2: the lowest thing above that floor = the ceiling (a wall stacked on the floor has a ceiling right at it)
      for (let i = 0; i < count; i++) {
        const ci = Math.floor(f[i * 4]) - ox, ck = Math.floor(f[i * 4 + 2]) - oz;
        if (ci < 0 || ck < 0 || ci >= n || ck >= n) continue;
        if (u[i * 4 + 3] >= solidIds) continue;
        const idx = ck * n + ci;
        const bottom = f[i * 4 + 1] - 0.5;
        const floor = Math.max(g[idx], 0);
        if (bottom >= floor - 0.05 && bottom < c[idx]) c[idx] = bottom;
      }
      this.groundTop = g; this.ceilBottom = c; this.ox = ox; this.oz = oz; this.mapped = mapped; this.haveData = true;
    } finally {
      this.busy = false;
    }
  }
}

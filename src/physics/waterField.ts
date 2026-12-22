import type { ParticleWorld } from './particles';

/**
 * A coarse height map of the GPU world's water, read back a few times a second, so CPU rigid bodies can float: `level(x, z)` is the
 * height of the water surface above that point (cells), or null where there is no water. Columns are `cell` cells wide; a column
 * needs at least `minCount` water particles to count (a stray splash does not make a lake). The data is up to `interval` seconds old.
 */
export class WaterField {
  private levels = new Float32Array(0);
  private flowX = new Float32Array(0);
  private flowZ = new Float32Array(0);
  private nx = 0;
  private nz = 0;
  private busy = false;
  private since = 1e9;

  constructor(private world: ParticleWorld, readonly cell = 4, readonly interval = 0.25, readonly minCount = 6) {}

  /** Call every frame with the real frame time; refreshes the map when it is due (async, never blocks). */
  tick(dt: number) {
    this.since += dt;
    if (this.busy || this.since < this.interval || this.world.count === 0) return;
    this.since = 0;
    this.busy = true;
    void this.refresh().finally(() => { this.busy = false; });
  }

  private async refresh() {
    const w = this.world, [gx, , gz] = w.grid, c = this.cell;
    const nx = Math.ceil(gx / c), nz = Math.ceil(gz / c);
    const top = new Float32Array(nx * nz), cnt = new Uint16Array(nx * nz);
    const { pos: p, vel: v } = await w.readback();
    const sx = new Float32Array(nx * nz), sz = new Float32Array(nx * nz);
    const ids = new Uint32Array(p.buffer, p.byteOffset, p.length);
    const solids = w.solidCount;
    const n = Math.min(w.count, p.length / 4);
    for (let i = 0; i < n; i++) {
      if (ids[i * 4 + 3] < solids) continue;                         // bonded solids and debris are not water
      const cx = Math.min(nx - 1, Math.max(0, Math.floor(p[i * 4] / c))), cz = Math.min(nz - 1, Math.max(0, Math.floor(p[i * 4 + 2] / c)));
      const k = cz * nx + cx;
      cnt[k]++;
      if (p[i * 4 + 1] > top[k]) top[k] = p[i * 4 + 1];
      sx[k] += v[i * 4]; sz[k] += v[i * 4 + 2];
    }
    for (let k = 0; k < top.length; k++) top[k] = cnt[k] >= this.minCount ? top[k] + 0.5 : -1;
    for (let k = 0; k < top.length; k++) if (cnt[k] > 0) { sx[k] /= cnt[k]; sz[k] /= cnt[k]; }
    this.levels = top; this.flowX = sx; this.flowZ = sz; this.nx = nx; this.nz = nz;
  }

  /** Average horizontal velocity of the water in the column at (x, z) in cells/s, or null when there is no water there. */
  flow(x: number, z: number): [number, number] | null {
    if (this.level(x, z) === null) return null;
    const k = Math.floor(z / this.cell) * this.nx + Math.floor(x / this.cell);
    return [this.flowX[k], this.flowZ[k]];
  }

  /** Surface height above (x, z), or null when there is no water there (or no data yet). */
  level(x: number, z: number): number | null {
    if (!this.nx) return null;
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    if (cx < 0 || cz < 0 || cx >= this.nx || cz >= this.nz) return null;
    const v = this.levels[cz * this.nx + cx];
    return v < 0 ? null : v;
  }
}

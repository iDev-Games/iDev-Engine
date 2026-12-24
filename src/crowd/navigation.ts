type V2 = [number, number];

/**
 * Pathfinding for crowds and single agents: a navigation grid with blocked cells (walls, cliffs, buildings), one or more goals, and a
 * "flow field": for every free cell the direction of the shortest way to the nearest goal. Solving costs a few milliseconds on the CPU for
 * a 128 x 128 grid; following it costs nothing per soldier (a crowd samples the field on the GPU: `crowd.setFlowField(field)`), so a hundred
 * thousand soldiers route around a castle with the same effort as one.
 *
 * ```ts
 * const nav = new FlowField({ origin: [0, 0], size: 256, cell: 2 });
 * nav.blockRect(20, 30, 70, 34);                 // a wall
 * nav.blockFromTerrain(terrain, 0.7);            // cliffs and steep slopes
 * nav.setGoals([[128, 200]]);                    // where everybody is going
 * nav.solve();
 * legion.setFlowField(nav);                      // marching soldiers now follow it
 * const step = nav.dirAt(x, z);                  // or ask for a direction yourself: [dx, dz], unit length (or [0, 0] at the goal / when blocked)
 * ```
 * @experimental
 */
export class FlowField {
  readonly origin: V2;
  readonly size: number;
  readonly cell: number;
  /** Cells per side. */
  readonly n: number;
  /** 1 = blocked, 0 = free. */
  readonly blocked: Uint8Array;
  /** Cost to the nearest goal per cell (Infinity where unreachable or blocked); filled by `solve`. */
  readonly cost: Float64Array;
  /** Direction per cell, x then z interleaved (a unit vector, or zeros); filled by `solve`. */
  readonly dir: Float32Array;
  private goals: V2[] = [];
  /** Increases on every `solve` (the crowd re-uploads when it sees a new version). */
  version = 0;

  constructor(o: { origin?: V2; size: number; cell?: number }) {
    this.origin = o.origin ?? [0, 0];
    this.size = o.size;
    this.cell = o.cell ?? 2;
    this.n = Math.max(2, Math.ceil(o.size / this.cell));
    this.blocked = new Uint8Array(this.n * this.n);
    this.cost = new Float64Array(this.n * this.n).fill(Infinity);
    this.dir = new Float32Array(this.n * this.n * 2);
  }

  private cellOf(x: number, z: number): [number, number] {
    return [Math.floor((x - this.origin[0]) / this.cell), Math.floor((z - this.origin[1]) / this.cell)];
  }
  private inside(ix: number, iz: number) { return ix >= 0 && iz >= 0 && ix < this.n && iz < this.n; }

  /** Block a rectangle (world units, inclusive), grown by `margin` (about the soldier radius, default 0.8). */
  blockRect(x0: number, z0: number, x1: number, z1: number, margin = 0.8): this {
    const [a, b] = this.cellOf(Math.min(x0, x1) - margin, Math.min(z0, z1) - margin), [c, d] = this.cellOf(Math.max(x0, x1) + margin, Math.max(z0, z1) + margin);
    for (let iz = Math.max(0, b); iz <= Math.min(this.n - 1, d); iz++) for (let ix = Math.max(0, a); ix <= Math.min(this.n - 1, c); ix++) this.blocked[iz * this.n + ix] = 1;
    return this;
  }
  /** Block a disc (a tower, a rock, a pond). */
  blockCircle(x: number, z: number, radius: number, margin = 0.8): this {
    const r = radius + margin, [a, b] = this.cellOf(x - r, z - r), [c, d] = this.cellOf(x + r, z + r);
    for (let iz = Math.max(0, b); iz <= Math.min(this.n - 1, d); iz++) for (let ix = Math.max(0, a); ix <= Math.min(this.n - 1, c); ix++) {
      const cx = this.origin[0] + (ix + 0.5) * this.cell, cz = this.origin[1] + (iz + 0.5) * this.cell;
      if (Math.hypot(cx - x, cz - z) <= r + this.cell * 0.5) this.blocked[iz * this.n + ix] = 1;
    }
    return this;
  }
  /** Free a rectangle again (a gate in a wall). */
  clearRect(x0: number, z0: number, x1: number, z1: number): this {
    const [a, b] = this.cellOf(Math.min(x0, x1), Math.min(z0, z1)), [c, d] = this.cellOf(Math.max(x0, x1), Math.max(z0, z1));
    for (let iz = Math.max(0, b); iz <= Math.min(this.n - 1, d); iz++) for (let ix = Math.max(0, a); ix <= Math.min(this.n - 1, c); ix++) this.blocked[iz * this.n + ix] = 0;
    return this;
  }
  /** Block every cell where the terrain is steeper than `maxSlope` (rise over run; 0.7 is about 35 degrees). */
  blockFromTerrain(terrain: { heightAt(x: number, z: number): number }, maxSlope = 0.7): this {
    const e = this.cell * 0.5;
    for (let iz = 0; iz < this.n; iz++) for (let ix = 0; ix < this.n; ix++) {
      const x = this.origin[0] + (ix + 0.5) * this.cell, z = this.origin[1] + (iz + 0.5) * this.cell;
      const dx = (terrain.heightAt(x + e, z) - terrain.heightAt(x - e, z)) / (2 * e), dz = (terrain.heightAt(x, z + e) - terrain.heightAt(x, z - e)) / (2 * e);
      if (Math.hypot(dx, dz) > maxSlope) this.blocked[iz * this.n + ix] = 1;
    }
    return this;
  }
  /** Remove every obstacle. */
  clearBlocked(): this { this.blocked.fill(0); return this; }

  /** Where everybody is going (one or several points; each soldier walks to the nearest by path). Call `solve` afterwards. */
  setGoals(goals: V2[]): this { this.goals = goals.map((g) => [g[0], g[1]] as V2); return this; }

  /** Compute the costs and directions (Dijkstra over 8 neighbours without cutting corners). Returns how many cells can reach a goal. */
  solve(): number {
    const n = this.n, cost = this.cost, B = this.blocked;
    cost.fill(Infinity);
    // binary heap of [cost, index]
    const heap: number[] = [], idx: number[] = [];
    const push = (c: number, i: number) => {
      let k = heap.length; heap.push(c); idx.push(i);
      while (k > 0) { const p = (k - 1) >> 1; if (heap[p] <= heap[k]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; [idx[p], idx[k]] = [idx[k], idx[p]]; k = p; }
    };
    const pop = (): [number, number] => {
      const c = heap[0], i = idx[0], lc = heap.pop()!, li = idx.pop()!;
      if (heap.length) {
        heap[0] = lc; idx[0] = li;
        let k = 0;
        for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l] < heap[m]) m = l; if (r < heap.length && heap[r] < heap[m]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; [idx[m], idx[k]] = [idx[k], idx[m]]; k = m; }
      }
      return [c, i];
    };
    for (const g of this.goals) {
      let [ix, iz] = this.cellOf(g[0], g[1]);
      ix = Math.min(n - 1, Math.max(0, ix)); iz = Math.min(n - 1, Math.max(0, iz));
      // a goal inside an obstacle: use the nearest free cell
      if (B[iz * n + ix]) { let best = -1, bd = 1e9; for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) if (!B[z * n + x]) { const d = (x - ix) ** 2 + (z - iz) ** 2; if (d < bd) { bd = d; best = z * n + x; } } if (best < 0) continue; ix = best % n; iz = Math.floor(best / n); }
      cost[iz * n + ix] = 0; push(0, iz * n + ix);
    }
    const NB: [number, number, number][] = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [-1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    while (heap.length) {
      const [c, i] = pop();
      if (c > cost[i]) continue;
      const ix = i % n, iz = (i - ix) / n;
      for (const [dx, dz, w] of NB) {
        const x = ix + dx, z = iz + dz;
        if (x < 0 || z < 0 || x >= n || z >= n || B[z * n + x]) continue;
        if (dx !== 0 && dz !== 0 && (B[iz * n + x] || B[z * n + ix])) continue;     // no cutting corners
        const nc = c + w;
        if (nc < cost[z * n + x]) { cost[z * n + x] = nc; push(nc, z * n + x); }
      }
    }
    // directions: towards the cheapest neighbour (corner cutting forbidden); zeros at goals and in unreachable cells
    let reach = 0;
    this.dir.fill(0);
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const i = iz * n + ix;
      if (!isFinite(cost[i])) continue;
      reach++;
      let best = cost[i], bx = 0, bz = 0;
      for (const [dx, dz] of NB) {
        const x = ix + dx, z = iz + dz;
        if (x < 0 || z < 0 || x >= n || z >= n || B[z * n + x]) continue;
        if (dx !== 0 && dz !== 0 && (B[iz * n + x] || B[z * n + ix])) continue;
        const c = cost[z * n + x];
        if (c < best) { best = c; bx = dx; bz = dz; }
      }
      const l = Math.hypot(bx, bz);
      if (l > 0) { this.dir[i * 2] = bx / l; this.dir[i * 2 + 1] = bz / l; }
    }
    this.version++;
    return reach;
  }

  /** Is the point free (not blocked, inside the grid)? */
  isFree(x: number, z: number): boolean { const [ix, iz] = this.cellOf(x, z); return this.inside(ix, iz) && !this.blocked[iz * this.n + ix]; }
  /** Path cost to the nearest goal from a point (Infinity if there is no way). */
  costAt(x: number, z: number): number { const [ix, iz] = this.cellOf(x, z); return this.inside(ix, iz) ? this.cost[iz * this.n + ix] : Infinity; }
  /** The unit direction to walk from a point (or `[0, 0]` at a goal, inside an obstacle or where there is no route). */
  dirAt(x: number, z: number): V2 {
    const [ix, iz] = this.cellOf(x, z);
    if (!this.inside(ix, iz)) return [0, 0];
    const i = iz * this.n + ix;
    return [this.dir[i * 2], this.dir[i * 2 + 1]];
  }
  /** The route from a point to the goal as waypoints every cell (at most `max`, default 600); empty when there is none. */
  path(x: number, z: number, max = 600): V2[] {
    const out: V2[] = [];
    let [ix, iz] = this.cellOf(x, z);
    if (!this.inside(ix, iz) || !isFinite(this.cost[iz * this.n + ix])) return out;
    for (let k = 0; k < max; k++) {
      const i = iz * this.n + ix, dx = this.dir[i * 2], dz = this.dir[i * 2 + 1];
      out.push([this.origin[0] + (ix + 0.5) * this.cell, this.origin[1] + (iz + 0.5) * this.cell]);
      if (dx === 0 && dz === 0) break;
      ix += Math.round(dx); iz += Math.round(dz);
      if (!this.inside(ix, iz)) break;
    }
    return out;
  }
}

/**
 * The solver under `Cloth`: points joined by links that keep their length, some of them pinned, kept out of balls and capsules and off the ground. Position-based (Verlet), on the
 * CPU, with fixed substeps so it behaves the same at any frame rate. No rendering and no DOM: it runs in Node and in a worker. Units are cells (1 cell = 0.5 m).
 */
export type V3 = [number, number, number];

export interface SimSphere { centre: V3; radius: number }
export interface SimCapsule { from: V3; to: V3; radius: number }

export class ClothSim {
  readonly count: number;
  readonly pos: Float64Array;
  readonly prev: Float64Array;
  /** 0 = held (a pin), 1 = free. */
  readonly free: Uint8Array;
  gravity = 19.6;
  /** Wind velocity in cells per second; `gust` (0..1) varies it. */
  wind: V3 = [0, 0, 0];
  gust = 0.4;
  /** How strongly the air drags a point to the wind's speed (per second): light silk 3, hair 2, heavy rope 0.3. */
  drag = 1.2;
  /** How much of its sideways speed a point loses where it touches something (0..1). */
  friction = 0.35;
  /** How far from a surface a point is held (half the thickness of the cloth). */
  thickness = 0.04;
  iterations = 5;
  spheres: SimSphere[] = [];
  capsules: SimCapsule[] = [];
  /** Height of the ground at (x, z), or null for none. */
  ground: ((x: number, z: number) => number) | null = null;
  time = 0;

  /** Per link: its ends (already times 3), rest length squared, and how much of the correction each end takes. */
  private links: { a: Int32Array; b: Int32Array; rest2: Float64Array; wa: Float64Array; wb: Float64Array };
  private tetherTo: Int32Array;
  private tetherLen: Float32Array;
  private pinFrom: Float32Array;
  private pinTo: Float32Array;
  private acc = 0;

  /**
   * `points`: x, y, z per point. `links`: [a, b, stiffness 0..1] (the rest length is the distance now). `pins`: the points that are held.
   */
  constructor(points: ArrayLike<number>, links: ReadonlyArray<readonly [number, number, number]>, pins: ReadonlyArray<number>) {
    this.count = points.length / 3;
    this.pos = Float64Array.from(points);
    this.prev = Float64Array.from(points);
    this.free = new Uint8Array(this.count).fill(1);
    for (const i of pins) this.free[i] = 0;
    const used = links.filter(([a, b]) => this.free[a] || this.free[b]), n = used.length;
    this.links = { a: new Int32Array(n), b: new Int32Array(n), rest2: new Float64Array(n), wa: new Float64Array(n), wb: new Float64Array(n) };
    used.forEach(([a, b, s], k) => {
      const L = this.links, fa = this.free[a], fb = this.free[b], share = (2 * s) / (fa + fb);
      L.a[k] = a * 3; L.b[k] = b * 3; L.rest2[k] = this.distance(a, b) ** 2; L.wa[k] = fa * share; L.wb[k] = fb * share;
    });
    this.pinFrom = Float32Array.from(points);
    this.pinTo = Float32Array.from(points);
    // TETHERS: no point may get further from its nearest pin than the cloth between them allows (the shortest way along the stiff links). This is what stops hair and ribbons stretching when whipped.
    this.tetherTo = new Int32Array(this.count).fill(-1);
    this.tetherLen = new Float32Array(this.count).fill(Infinity);
    const near: [number, number][][] = Array.from({ length: this.count }, () => []);
    links.forEach(([a, b, s]) => { if (s >= 0.9) { const d = this.distance(a, b); near[a].push([b, d]); near[b].push([a, d]); } });
    const todo: number[] = [];
    for (const i of pins) { this.tetherTo[i] = i; this.tetherLen[i] = 0; todo.push(i); }
    for (let h = 0; h < todo.length; h++) {
      const i = todo[h];
      for (const [j, d] of near[i]) if (this.tetherLen[i] + d < this.tetherLen[j] - 1e-6) { this.tetherLen[j] = this.tetherLen[i] + d; this.tetherTo[j] = this.tetherTo[i]; todo.push(j); }
    }
  }

  private distance(a: number, b: number): number {
    const p = this.pos;
    return Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
  }

  /** Say where pin `i` should be after the next `step` (it glides there over the substeps). */
  pin(i: number, x: number, y: number, z: number): void {
    this.pinTo[i * 3] = x; this.pinTo[i * 3 + 1] = y; this.pinTo[i * 3 + 2] = z;
  }

  /** Move everything by (x, y, z) without it counting as motion (a teleport, a respawn). */
  shift(x: number, y: number, z: number): void {
    for (const a of [this.pos, this.prev, this.pinFrom]) for (let i = 0; i < a.length; i += 3) { a[i] += x; a[i + 1] += y; a[i + 2] += z; }
  }

  /** Advance by `dt` seconds, in substeps of 1/120 s (at most 6 of them: after a long stall it just carries on). */
  step(dt: number): void {
    const H = 1 / 120;
    this.acc = Math.min(this.acc + Math.max(0, dt), H * 6);
    const n = Math.floor(this.acc / H + 1e-6);
    if (n === 0) return;
    this.acc -= n * H;
    for (let s = 1; s <= n; s++) this.substep(H, s / n);
    this.pinFrom.set(this.pinTo);
  }

  private substep(h: number, k: number): void {
    const p = this.pos, q = this.prev, free = this.free;
    this.time += h;
    const t = this.time, [wx, wy, wz] = this.wind, blow = 1 - Math.exp(-this.drag * h), g = this.gravity * h * h;
    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      if (!free[i]) {
        for (let c = 0; c < 3; c++) { q[o + c] = p[o + c]; p[o + c] = this.pinFrom[o + c] + (this.pinTo[o + c] - this.pinFrom[o + c]) * k; }
        continue;
      }
      // gusts travel across the cloth, so neighbouring points are not pushed alike
      const gust = 1 + this.gust * (Math.sin(t * 2.3 + p[o] * 0.9 + p[o + 2] * 0.7) * 0.6 + Math.sin(t * 5.1 + p[o + 1] * 1.7 + p[o] * 0.4) * 0.4);
      const vx = p[o] - q[o], vy = p[o + 1] - q[o + 1], vz = p[o + 2] - q[o + 2];
      q[o] = p[o]; q[o + 1] = p[o + 1]; q[o + 2] = p[o + 2];
      p[o] += vx + (wx * gust * h - vx) * blow;
      p[o + 1] += vy + (wy * gust * h - vy) * blow - g;
      p[o + 2] += vz + (wz * gust * h - vz) * blow;
    }
    const { a, b, rest2, wa, wb } = this.links, solid = this.spheres.length > 0 || this.capsules.length > 0 || this.ground !== null;
    for (let it = 0; it < this.iterations; it++) {
      for (let l = 0; l < a.length; l++) {
        const u = a[l], v = b[l], dx = p[v] - p[u], dy = p[v + 1] - p[u + 1], dz = p[v + 2] - p[u + 2], d2 = dx * dx + dy * dy + dz * dz, r2 = rest2[l];
        const e = (d2 - r2) / (d2 + r2 + 1e-12);                       // (d - rest) / d near the rest length, with no square root
        const ea = e * wa[l] * 0.5, eb = e * wb[l] * 0.5;
        p[u] += dx * ea; p[u + 1] += dy * ea; p[u + 2] += dz * ea;
        p[v] -= dx * eb; p[v + 1] -= dy * eb; p[v + 2] -= dz * eb;
      }
      if (solid) this.collide();
    }
    this.tether();
    this.collide();
  }

  private tether(): void {
    const p = this.pos;
    for (let i = 0; i < this.count; i++) {
      const r = this.tetherTo[i];
      if (r < 0 || r === i) continue;
      const o = i * 3, u = r * 3, dx = p[o] - p[u], dy = p[o + 1] - p[u + 1], dz = p[o + 2] - p[u + 2], d = Math.sqrt(dx * dx + dy * dy + dz * dz), max = this.tetherLen[i] * 1.02;
      if (d > max) { const k = max / d; p[o] = p[u] + dx * k; p[o + 1] = p[u + 1] + dy * k; p[o + 2] = p[u + 2] + dz * k; }
    }
  }

  private collide(): void {
    const p = this.pos, q = this.prev, skin = this.thickness, slide = this.friction / this.iterations;
    for (let i = 0; i < this.count; i++) {
      if (!this.free[i]) continue;
      const o = i * 3;
      let touched = false;
      for (const s of this.spheres) {
        const R = s.radius + skin, dx = p[o] - s.centre[0], dy = p[o + 1] - s.centre[1], dz = p[o + 2] - s.centre[2], d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= R * R) continue;
        const d = Math.sqrt(d2) || 1e-9, k = R / d;
        p[o] = s.centre[0] + dx * k; p[o + 1] = s.centre[1] + dy * k; p[o + 2] = s.centre[2] + dz * k;
        touched = true;
      }
      for (const c of this.capsules) {
        const ex = c.to[0] - c.from[0], ey = c.to[1] - c.from[1], ez = c.to[2] - c.from[2], L = ex * ex + ey * ey + ez * ez || 1e-9;
        const t = Math.max(0, Math.min(1, ((p[o] - c.from[0]) * ex + (p[o + 1] - c.from[1]) * ey + (p[o + 2] - c.from[2]) * ez) / L));
        const cx = c.from[0] + ex * t, cy = c.from[1] + ey * t, cz = c.from[2] + ez * t;
        const R = c.radius + skin, dx = p[o] - cx, dy = p[o + 1] - cy, dz = p[o + 2] - cz, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= R * R) continue;
        const d = Math.sqrt(d2) || 1e-9, k = R / d;
        p[o] = cx + dx * k; p[o + 1] = cy + dy * k; p[o + 2] = cz + dz * k;
        touched = true;
      }
      if (this.ground) {
        const y = this.ground(p[o], p[o + 2]) + skin;
        if (p[o + 1] < y) { p[o + 1] = y; touched = true; }
      }
      if (touched) { q[o] += (p[o] - q[o]) * slide; q[o + 1] += (p[o + 1] - q[o + 1]) * slide; q[o + 2] += (p[o + 2] - q[o + 2]) * slide; }
    }
  }
}

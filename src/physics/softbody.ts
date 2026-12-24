type V3 = [number, number, number];

export interface SoftBodyOptions {
  /** Distance between neighbouring nodes in cells (default 0.95). The lattice is fitted to the box you give, so the real spacing is a little different. */
  spacing?: number;
  /** How hard a beam pulls back to its rest length per solver pass, 0..1 (default 0.85: steel). */
  stiffness?: number;
  /** Strain (change of length / rest length) a beam takes before it stays deformed: in compression and in tension (defaults 0.03 and 0.06). */
  yieldCompression?: number;
  yieldTension?: number;
  /** How fast the rest length follows a beam that is past its yield, 0..1 per pass (default 0.5: it crumples rather than snaps). */
  plastic?: number;
  /** A spring from every node to where the body started (default 0.2 per pass): a hit stays local and the elastic part of a dent springs back. A node whose beams have yielded takes its new place as its anchor, so that part stays. */
  anchor?: number;
  /** Velocity damping per second (default 3.5). */
  damping?: number;
  /** Solver passes per step (default 5). */
  iterations?: number;
}

const hash3 = (x: number, y: number, z: number) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };

/**
 * A SOFT BODY in the style of BeamNG: a lattice of NODES joined by BEAMS (every node to its 26 neighbours: edges, face diagonals, space diagonals), solved with position-based
 * constraints. A beam pulls back to its rest length; stretched or squashed beyond its yield it changes its rest length instead (PLASTIC deformation), so a hard hit leaves a permanent
 * crumple that spreads through the neighbours while the elastic part springs back with a wobble. The nodes live in the BODY'S OWN FRAME (a car's chassis frame); drive them with
 * `impact` (a hit at a point) and `step(dt, accel)` (accel is the frame's own acceleration seen from inside, so braking makes the nose dip).
 *
 * It does not move the body (that is the rigid body's job); it is the deformation layer: `bind` ties the vertices of a mesh to the nodes (trilinear, 4 nodes per vertex, the format of a
 * skinned mesh) and `pos - rest` is each node's displacement. See `CarDamage`, which skins the car's meshes to it on the GPU.
 */
export class SoftBody {
  readonly n: number;
  readonly dims: [number, number, number];
  readonly min: V3;
  readonly h: V3;
  /** Node positions now, at the start, and the anchors (xyz per node). */
  readonly pos: Float32Array;
  readonly rest: Float32Array;
  readonly anchor: Float32Array;
  readonly vel: Float32Array;
  /** Beams: node indices, current rest length and the rest length it started with. */
  readonly beamA: Int32Array;
  readonly beamB: Int32Array;
  readonly L0: Float32Array;
  readonly L00: Float32Array;
  /** Set when something moved since the last `step` took the energy down to nothing (so a car at rest costs no time). */
  active = false;
  private activeUntil = 0;
  private prev: Float32Array;
  private t = 0;
  private yielded: Uint8Array;
  private scratchW: Float32Array;
  private scratchS: Float32Array;
  private scratchKin: Uint8Array;
  private scratchTrans: Uint8Array;
  /** 1 for a free node, 0 for one held in place while a hit is being taken (the rest of the car does not move: it is heavy, and the crash is over in a blink). */
  private free: Float32Array;
  /** Beams only yield (and anchors only move) in the moments after a hit: the ringing and the shaking of an ordinary drive must never wear the metal away. */
  private plasticUntil = 0;
  private pending: { p: V3; dir: V3; depth: number; done: number; radius: number; base: Float32Array }[] = [];
  /** Orientation of every node (x, y, z, w per node), estimated from how its neighbours moved: skinning with it lights a dent properly (the normals turn with the metal). */
  readonly quat: Float32Array;
  private o: Required<SoftBodyOptions>;

  constructor(min: V3, max: V3, o: SoftBodyOptions = {}) {
    this.o = { spacing: o.spacing ?? 0.95, stiffness: o.stiffness ?? 0.85, yieldCompression: o.yieldCompression ?? 0.03, yieldTension: o.yieldTension ?? 0.06, plastic: o.plastic ?? 0.5, anchor: o.anchor ?? 0.2, damping: o.damping ?? 3.5, iterations: o.iterations ?? 5 };
    const nd = (a: number, b: number) => Math.max(2, Math.round((b - a) / this.o.spacing) + 1);
    this.dims = [nd(min[0], max[0]), nd(min[1], max[1]), nd(min[2], max[2])];
    this.min = [...min] as V3;
    this.h = [(max[0] - min[0]) / (this.dims[0] - 1), (max[1] - min[1]) / (this.dims[1] - 1), (max[2] - min[2]) / (this.dims[2] - 1)];
    const [nx, ny, nz] = this.dims;
    this.n = nx * ny * nz;
    this.rest = new Float32Array(this.n * 3);
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
      const id = this.index(i, j, k);
      this.rest[id * 3] = min[0] + i * this.h[0]; this.rest[id * 3 + 1] = min[1] + j * this.h[1]; this.rest[id * 3 + 2] = min[2] + k * this.h[2];
    }
    this.pos = Float32Array.from(this.rest); this.anchor = Float32Array.from(this.rest); this.vel = new Float32Array(this.n * 3); this.prev = Float32Array.from(this.rest);
    this.yielded = new Uint8Array(this.n); this.scratchW = new Float32Array(this.n * 3); this.scratchS = new Float32Array(this.n); this.scratchKin = new Uint8Array(this.n); this.scratchTrans = new Uint8Array(this.n); this.free = new Float32Array(this.n).fill(1);
    this.quat = new Float32Array(this.n * 4); for (let i = 0; i < this.n; i++) this.quat[i * 4 + 3] = 1;
    const a: number[] = [], b: number[] = [];
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        if (!(dx > 0 || (dx === 0 && dy > 0) || (dx === 0 && dy === 0 && dz > 0))) continue;      // each pair once (13 of the 26 neighbours)
        const i2 = i + dx, j2 = j + dy, k2 = k + dz;
        if (i2 < 0 || j2 < 0 || k2 < 0 || i2 >= nx || j2 >= ny || k2 >= nz) continue;
        a.push(this.index(i, j, k)); b.push(this.index(i2, j2, k2));
      }
    }
    this.beamA = Int32Array.from(a); this.beamB = Int32Array.from(b);
    this.L0 = new Float32Array(a.length);
    for (let q = 0; q < a.length; q++) this.L0[q] = this.dist(this.rest, a[q], b[q]);
    this.L00 = Float32Array.from(this.L0);
  }

  index(i: number, j: number, k: number): number { return (i * this.dims[1] + j) * this.dims[2] + k; }
  get beams(): number { return this.beamA.length; }

  private dist(p: Float32Array, a: number, b: number): number { return Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]); }

  /**
   * Tie points (x, y, z per point, in the body's frame) to the nodes for skinning: the 4 nodes with the largest trilinear weight of the 8 round the point, weights summing to 1.
   * Points outside the lattice take the nearest face. Returns `joints` (Uint16, 4 per point) and `weights` (Float32, 4 per point).
   */
  bind(points: ArrayLike<number>, offset: V3 = [0, 0, 0]): { joints: Uint16Array; weights: Float32Array } {
    const m = Math.floor(points.length / 3), joints = new Uint16Array(m * 4), weights = new Float32Array(m * 4);
    const [nx, ny, nz] = this.dims;
    const cand: { id: number; w: number }[] = new Array(8);
    for (let p = 0; p < m; p++) {
      const f = [0, 1, 2].map((q) => Math.min(this.dims[q] - 1 - 1e-6, Math.max(0, (points[p * 3 + q] + offset[q] - this.min[q]) / this.h[q])));
      const i = Math.floor(f[0]), j = Math.floor(f[1]), k = Math.floor(f[2]), tx = f[0] - i, ty = f[1] - j, tz = f[2] - k;
      let c = 0;
      for (let di = 0; di < 2; di++) for (let dj = 0; dj < 2; dj++) for (let dk = 0; dk < 2; dk++) cand[c++] = { id: this.index(Math.min(nx - 1, i + di), Math.min(ny - 1, j + dj), Math.min(nz - 1, k + dk)), w: (di ? tx : 1 - tx) * (dj ? ty : 1 - ty) * (dk ? tz : 1 - tz) };
      cand.sort((a, b) => b.w - a.w);
      const top = cand.slice(0, 4), s = top.reduce((u, v) => u + v.w, 0) || 1;
      for (let q = 0; q < 4; q++) { joints[p * 4 + q] = top[q].id; weights[p * 4 + q] = top[q].w / s; }
    }
    return { joints, weights };
  }

  /**
   * A hit: along `dir` (unit, body frame) the nodes within `radius` of `p` are driven in by up to `depth`, falling off smoothly with an uneven crumple. The drive is spread over the next
   * steps (a quarter of the node spacing at a time) and the car is held still beyond 1.6 radii, so the nodes in between take the whole strain: their beams yield and the dent is
   * permanent there, while the rest springs back. Call it with local coordinates.
   */
  impact(p: V3, dir: V3, depth: number, radius: number): void {
    this.pending.push({ p: [...p] as V3, dir: [...dir] as V3, depth, done: 0, radius, base: Float32Array.from(this.pos) });
    this.plasticUntil = this.t + 1.0 + depth / 0.2 / 60;
    this.wake(3);
  }

  private pushNodes(): void {
    const stepMax = 0.25 * Math.min(this.h[0], this.h[1], this.h[2]), fr = this.free, n = this.n, kin = this.scratchKin, trans = this.scratchTrans;
    kin.fill(0); trans.fill(0);
    for (let q = this.pending.length - 1; q >= 0; q--) {
      const hit = this.pending[q];
      hit.done = Math.min(hit.depth, hit.done + stepMax);
      const finished = hit.done >= hit.depth - 1e-6;
      for (let i = 0; i < n; i++) {
        const bx = hit.base[i * 3], by = hit.base[i * 3 + 1], bz = hit.base[i * 3 + 2], d = Math.hypot(bx - hit.p[0], by - hit.p[1], bz - hit.p[2]);
        if (d >= hit.radius * 1.6) continue;
        if (d >= hit.radius) { trans[i] = 1; continue; }
        const w = (1 - d / hit.radius) * (1 - d / hit.radius), s = hit.done * w * (0.75 + 0.5 * hash3(Math.round(this.rest[i * 3] * 4), Math.round(this.rest[i * 3 + 1] * 4), Math.round(this.rest[i * 3 + 2] * 4)));
        this.pos[i * 3] = bx + hit.dir[0] * s; this.pos[i * 3 + 1] = by + hit.dir[1] * s; this.pos[i * 3 + 2] = bz + hit.dir[2] * s;
        this.vel[i * 3] = this.vel[i * 3 + 1] = this.vel[i * 3 + 2] = 0;
        kin[i] = 1;
        if (finished) {                                                    // the crumple zone keeps most of what it was given: the anchors move there
          const keep = Math.min(1, w * 4);
          for (let k = 0; k < 3; k++) this.anchor[i * 3 + k] += (this.pos[i * 3 + k] - this.anchor[i * 3 + k]) * keep;
        }
      }
      if (finished) this.pending.splice(q, 1);
    }
    for (let i = 0; i < n; i++) fr[i] = kin[i] ? 0 : trans[i] ? 1 : 0;
  }

  /** Keep stepping for at least this many seconds (the body is moving or was just hit). */
  wake(seconds = 2): void { this.active = true; this.activeUntil = Math.max(this.activeUntil, this.t + seconds); }

  /**
   * Advance by `dt` seconds. `accel` is the body frame's acceleration in its own axes (cells / s^2): nodes feel the opposite, so braking dips the nose and a bump rocks the roof;
   * leave it out for a body at rest. Returns the largest node speed (cells / s) so you can tell when it has settled.
   */
  step(dt: number, accel?: V3): number {
    dt = Math.min(Math.max(dt, 1 / 240), 1 / 30); this.t += dt;      // never a tiny dt: the speeds are position changes divided by it
    if (this.pending.length) this.pushNodes();
    const n = this.n, o = this.o, p = this.pos, v = this.vel, prev = this.prev;
    const ax = accel ? -accel[0] : 0, ay = accel ? -accel[1] : 0, az = accel ? -accel[2] : 0, damp = Math.max(0, 1 - o.damping * dt);
    const fr = this.free, held = this.pending.length > 0;
    if (!held) fr.fill(1);
    for (let i = 0, q = 0; i < n * 3; i += 3, q++) {
      prev[i] = p[i]; prev[i + 1] = p[i + 1]; prev[i + 2] = p[i + 2];
      if (fr[q] === 0) { v[i] = v[i + 1] = v[i + 2] = 0; continue; }
      v[i] = (v[i] + ax * dt) * damp; v[i + 1] = (v[i + 1] + ay * dt) * damp; v[i + 2] = (v[i + 2] + az * dt) * damp;
      p[i] += v[i] * dt; p[i + 1] += v[i + 1] * dt; p[i + 2] += v[i + 2] * dt;
    }
    this.yielded.fill(0);
    const plasticOn = this.t < this.plasticUntil || this.pending.length > 0;
    const yl = this.yielded, A = this.beamA, B = this.beamB, L0 = this.L0, stiff = o.stiffness, yc = o.yieldCompression, yt = o.yieldTension, pl = o.plastic, ak = o.anchor / o.iterations;
    for (let it = 0; it < o.iterations; it++) {
      for (let q = 0; q < A.length; q++) {
        const wa = fr[A[q]], wb = fr[B[q]];
        if (wa + wb === 0) continue;
        const a = A[q] * 3, b = B[q] * 3;
        const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2], L = Math.hypot(dx, dy, dz) || 1e-6;
        let l0 = L0[q];
        const strain = (L - l0) / l0;
        if (!plasticOn) { /* elastic only */ }
        else if (strain < -yc) { l0 = Math.max(0.45 * this.L00[q], l0 + (L / (1 - yc) - l0) * pl); L0[q] = l0; if (yl[A[q]] < 250) yl[A[q]]++; if (yl[B[q]] < 250) yl[B[q]]++; }             // squashed past its yield: it stays shorter (never to nothing: nodes must not pass through each other)
        else if (strain > yt) { l0 = Math.min(1.8 * this.L00[q], l0 + (L / (1 + yt) - l0) * pl); L0[q] = l0; if (yl[A[q]] < 250) yl[A[q]]++; if (yl[B[q]] < 250) yl[B[q]]++; }          // stretched past its yield: it stays longer
        const c = (stiff * (L - l0)) / (L * (wa + wb)), ca = c * wa, cb = c * wb;
        p[a] += dx * ca; p[a + 1] += dy * ca; p[a + 2] += dz * ca; p[b] -= dx * cb; p[b + 1] -= dy * cb; p[b + 2] -= dz * cb;
      }
      const an = this.anchor;
      for (let i = 0, q = 0; i < n * 3; i += 3, q++) if (fr[q] !== 0) { p[i] += (an[i] - p[i]) * ak; p[i + 1] += (an[i + 1] - p[i + 1]) * ak; p[i + 2] += (an[i + 2] - p[i + 2]) * ak; }
    }
    // a node whose beams yielded takes its new place as its anchor (the dent is permanent there); the speeds come from what the solver did
    const an = this.anchor;
    let vmax = 0;
    for (let i = 0, q = 0; i < n * 3; i += 3, q++) {
      if (plasticOn && yl[q] && fr[q] !== 0) { const k = Math.min(1, 0.2 * yl[q]); an[i] += (p[i] - an[i]) * k; an[i + 1] += (p[i + 1] - an[i + 1]) * k; an[i + 2] += (p[i + 2] - an[i + 2]) * k; }
      v[i] = Math.max(-40, Math.min(40, (p[i] - prev[i]) / dt)); v[i + 1] = Math.max(-40, Math.min(40, (p[i + 1] - prev[i + 1]) / dt)); v[i + 2] = Math.max(-40, Math.min(40, (p[i + 2] - prev[i + 2]) / dt));
      vmax = Math.max(vmax, Math.abs(v[i]), Math.abs(v[i + 1]), Math.abs(v[i + 2]));
    }
    if (vmax < 0.05 && this.t > this.activeUntil && !this.pending.length) this.active = false;
    this.orient();
    return vmax;
  }

  /** Each node's rotation from the beams round it: the average of (rest offset x current offset) over the neighbours, a small-rotation estimate (clamped to 0.9 rad). */
  private orient(): void {
    const n = this.n, w = this.scratchW, s = this.scratchS, A = this.beamA, B = this.beamB, rest = this.rest, p = this.pos;
    w.fill(0); s.fill(0);
    for (let q = 0; q < A.length; q++) {
      const a = A[q] * 3, b = B[q] * 3;
      const rx = rest[b] - rest[a], ry = rest[b + 1] - rest[a + 1], rz = rest[b + 2] - rest[a + 2], dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
      const cx = ry * dz - rz * dy, cy = rz * dx - rx * dz, cz = rx * dy - ry * dx, r2 = rx * rx + ry * ry + rz * rz;
      w[a] += cx; w[a + 1] += cy; w[a + 2] += cz; w[b] += cx; w[b + 1] += cy; w[b + 2] += cz; s[A[q]] += r2; s[B[q]] += r2;
    }
    for (let i = 0; i < n; i++) {
      const k = 1.5 / (s[i] || 1);
      let x = w[i * 3] * k, y = w[i * 3 + 1] * k, z = w[i * 3 + 2] * k;
      const ang = Math.hypot(x, y, z);
      if (ang < 1e-5) { this.quat[i * 4] = 0; this.quat[i * 4 + 1] = 0; this.quat[i * 4 + 2] = 0; this.quat[i * 4 + 3] = 1; continue; }
      const a = Math.min(0.9, ang), sn = Math.sin(a / 2) / ang;
      this.quat[i * 4] = x * sn; this.quat[i * 4 + 1] = y * sn; this.quat[i * 4 + 2] = z * sn; this.quat[i * 4 + 3] = Math.cos(a / 2);
    }
  }

  /** The largest distance (cells) any node has moved from where it started, and the share of beams that have changed length by more than 1%. */
  damage(): { depth: number; beams: number } {
    let depth = 0, changed = 0;
    for (let i = 0; i < this.n; i++) depth = Math.max(depth, Math.hypot(this.pos[i * 3] - this.rest[i * 3], this.pos[i * 3 + 1] - this.rest[i * 3 + 1], this.pos[i * 3 + 2] - this.rest[i * 3 + 2]));
    for (let q = 0; q < this.L0.length; q++) if (Math.abs(this.L0[q] - this.L00[q]) > 0.01 * this.L00[q]) changed++;
    return { depth, beams: changed / Math.max(1, this.L0.length) };
  }

  /** Back to factory: nodes, anchors and beam lengths as new. */
  repair(): void {
    this.pos.set(this.rest); this.anchor.set(this.rest); this.vel.fill(0); this.prev.set(this.rest); this.L0.set(this.L00); this.free.fill(1); this.pending.length = 0; this.quat.fill(0); for (let i = 0; i < this.n; i++) this.quat[i * 4 + 3] = 1; this.active = false;
  }
}

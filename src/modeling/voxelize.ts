import { buildRestModel, transformMesh, type ModelDef, type Vec3 } from './model';

export interface VoxelizeOptions {
  /** Scale applied to the model before voxelising (1 unit = 1 lattice cell). */
  scale?: number;
  /** Rotation about Y (radians) applied after scaling. */
  yaw?: number;
  /** Where the model's origin goes in the lattice. */
  origin?: Vec3;
  /** How many cells deep the shell is, measured inward from every surface (default 1.0 -> 2 cells thick). */
  thickness?: number;
  /** Also fill the inside, so the body is solid all through (a rock, a pillar). Default false: a shell. The inside is what cannot be reached from outside, so an open shape stays hollow. */
  solid?: boolean;
  /** Keep only cells inside this box [min, max) (lattice cells). */
  bounds?: { min: Vec3; max: Vec3 };
}

export interface VoxelSet {
  x: Int32Array;
  y: Int32Array;
  z: Int32Array;
  count: number;
  /** The colour (0xRRGGBB) of the part each cell came from: `world.addBody(cells, { color: cells.color })`. */
  color: Uint32Array;
}

/**
 * Turn a modeler model into PHYSICS NODES: every triangle of every part (except `physics: false` parts) is sampled densely and
 * the lattice cells it touches, plus the cells just inside the surface, become a thin SHELL of particles. The same model can then
 * be rendered as a mesh skinned onto these nodes (render/softMesh.ts), so any model the modeler can make, and later any imported
 * mesh, becomes a deformable or destructible body. Cells need non-negative coordinates below 256 (the lattice's key packing).
 * To turn a model straight into coloured blocks of the particle world: `const c = voxelizeModel(def, { scale: 4, origin: [x, y, z], solid: true }); world.addBody(c, { color: c.color });`
 */
export function voxelizeModel(def: ModelDef, opts: VoxelizeOptions = {}): VoxelSet {
  const scale = opts.scale ?? 1;
  const origin = opts.origin ?? [0, 0, 0];
  const thick = opts.thickness ?? 1.0;
  const seen = new Map<number, number>();     // cell key -> index
  const xs: number[] = [], ys: number[] = [], zs: number[] = [], cs: number[] = [], onSurface: boolean[] = [];
  const mark = (p: Vec3, colour: number, surface: boolean) => {
    const cx = Math.floor(p[0]), cy = Math.floor(p[1]), cz = Math.floor(p[2]);
    if (cx < 0 || cy < 0 || cz < 0 || cx > 255 || cy > 255 || cz > 255) return;
    if (opts.bounds) {
      const { min, max } = opts.bounds;
      if (cx < min[0] || cy < min[1] || cz < min[2] || cx >= max[0] || cy >= max[1] || cz >= max[2]) return;
    }
    const k = (cx * 256 + cy) * 256 + cz;
    const had = seen.get(k);
    if (had !== undefined) {
      if (surface && !onSurface[had]) { cs[had] = colour; onSurface[had] = true; }   // a surface that passes through a cell beats one that only backs onto it
      return;
    }
    seen.set(k, xs.length);
    xs.push(cx); ys.push(cy); zs.push(cz); cs.push(colour); onSurface.push(surface);
  };
  for (const part of def.parts) {
    if (part.physics === false) continue;
    const m = transformMesh(buildRestModel({ name: part.name, joints: def.joints, parts: [part] }), scale, origin, opts.yaw ?? 0);
    const f = new Float32Array(m.vertices), rgba = new Uint32Array(m.vertices);
    for (let t = 0; t < m.vertexCount / 3; t++) {
      const P = [0, 1, 2].map((k) => [f[(t * 3 + k) * 8], f[(t * 3 + k) * 8 + 1], f[(t * 3 + k) * 8 + 2]] as Vec3);
      const e1: Vec3 = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]];
      const e2: Vec3 = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
      let n: Vec3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const nl = Math.hypot(...n);
      if (nl < 1e-9) continue;
      n = [n[0] / nl, n[1] / nl, n[2] / nl];
      const c = rgba[t * 3 * 8 + 6], colour = (((c & 255) << 16) | (c & 0xff00) | ((c >> 16) & 255)) >>> 0;
      const nu = Math.max(1, Math.ceil(Math.hypot(...e1) / 0.4)), nv = Math.max(1, Math.ceil(Math.hypot(...e2) / 0.4));
      for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
        const u = i / nu, v = j / nv;
        if (u + v > 1) continue;
        const p: Vec3 = [P[0][0] + u * e1[0] + v * e2[0], P[0][1] + u * e1[1] + v * e2[1], P[0][2] + u * e1[2] + v * e2[2]];
        mark(p, colour, true);
        mark([p[0] - n[0] * thick * 0.5, p[1] - n[1] * thick * 0.5, p[2] - n[2] * thick * 0.5], colour, false);
        mark([p[0] - n[0] * thick, p[1] - n[1] * thick, p[2] - n[2] * thick], colour, false);
      }
    }
  }
  if (opts.solid && xs.length) fillInside(seen, xs, ys, zs, cs);
  return { x: Int32Array.from(xs), y: Int32Array.from(ys), z: Int32Array.from(zs), count: xs.length, color: Uint32Array.from(cs) };
}
/** Append every cell the shell encloses: flood the outside of the shell's bounding box, then whatever is neither shell nor reached is inside. It takes the colour of the neighbour that filled it. */
function fillInside(seen: Map<number, number>, xs: number[], ys: number[], zs: number[], cs: number[]) {
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let i = 0; i < xs.length; i++) [xs[i], ys[i], zs[i]].forEach((v, a) => { lo[a] = Math.min(lo[a], v); hi[a] = Math.max(hi[a], v); });
  const nx = hi[0] - lo[0] + 3, ny = hi[1] - lo[1] + 3, nz = hi[2] - lo[2] + 3;   // one empty cell all round
  const grid = new Uint8Array(nx * ny * nz), steps = [1, -1, nx, -nx, nx * ny, -nx * ny];
  const at = (i: number) => (xs[i] - lo[0] + 1) + nx * ((ys[i] - lo[1] + 1) + ny * (zs[i] - lo[2] + 1));
  for (let i = 0; i < xs.length; i++) grid[at(i)] = 1;
  const stack = [0];
  grid[0] = 2;
  while (stack.length) {
    const c = stack.pop()!, x = c % nx, y = Math.floor(c / nx) % ny, z = Math.floor(c / (nx * ny));
    const open = [x + 1 < nx, x > 0, y + 1 < ny, y > 0, z + 1 < nz, z > 0];
    for (let d = 0; d < 6; d++) if (open[d] && grid[c + steps[d]] === 0) { grid[c + steps[d]] = 2; stack.push(c + steps[d]); }
  }
  const colourAt = new Map<number, number>();
  for (let i = 0; i < xs.length; i++) colourAt.set(at(i), cs[i]);
  const queue = [...colourAt.keys()];
  for (let h = 0; h < queue.length; h++) {
    const c = queue[h];
    for (const step of steps) {
      const n = c + step;
      if (grid[n] !== 0) continue;
      grid[n] = 1;
      const x = (n % nx) + lo[0] - 1, y = (Math.floor(n / nx) % ny) + lo[1] - 1, z = Math.floor(n / (nx * ny)) + lo[2] - 1;
      seen.set((x * 256 + y) * 256 + z, xs.length);
      xs.push(x); ys.push(y); zs.push(z); cs.push(colourAt.get(c)!);
      colourAt.set(n, colourAt.get(c)!);
      queue.push(n);
    }
  }
}

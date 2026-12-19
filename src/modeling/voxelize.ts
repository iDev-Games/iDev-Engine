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
  /** Keep only cells inside this box [min, max) (lattice cells). */
  bounds?: { min: Vec3; max: Vec3 };
}

export interface VoxelSet {
  x: Int32Array;
  y: Int32Array;
  z: Int32Array;
  count: number;
}

/**
 * Turn a modeler model into PHYSICS NODES: every triangle of every part (except `physics: false` parts) is sampled densely and
 * the lattice cells it touches, plus the cells just inside the surface, become a thin SHELL of particles. The same model can then
 * be rendered as a mesh skinned onto these nodes (render/softMesh.ts), so any model the modeler can make, and later any imported
 * mesh, becomes a deformable or destructible body. Cells need non-negative coordinates below 256 (the lattice's key packing).
 */
export function voxelizeModel(def: ModelDef, opts: VoxelizeOptions = {}): VoxelSet {
  const scale = opts.scale ?? 1;
  const origin = opts.origin ?? [0, 0, 0];
  const thick = opts.thickness ?? 1.0;
  const seen = new Set<number>();
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  const mark = (p: Vec3) => {
    const cx = Math.floor(p[0]), cy = Math.floor(p[1]), cz = Math.floor(p[2]);
    if (cx < 0 || cy < 0 || cz < 0 || cx > 255 || cy > 255 || cz > 255) return;
    if (opts.bounds) {
      const { min, max } = opts.bounds;
      if (cx < min[0] || cy < min[1] || cz < min[2] || cx >= max[0] || cy >= max[1] || cz >= max[2]) return;
    }
    const k = (cx * 256 + cy) * 256 + cz;
    if (seen.has(k)) return;
    seen.add(k);
    xs.push(cx); ys.push(cy); zs.push(cz);
  };
  for (const part of def.parts) {
    if (part.physics === false) continue;
    const m = transformMesh(buildRestModel({ name: part.name, joints: def.joints, parts: [part] }), scale, origin, opts.yaw ?? 0);
    const f = new Float32Array(m.vertices);
    for (let t = 0; t < m.vertexCount / 3; t++) {
      const P = [0, 1, 2].map((k) => [f[(t * 3 + k) * 8], f[(t * 3 + k) * 8 + 1], f[(t * 3 + k) * 8 + 2]] as Vec3);
      const e1: Vec3 = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]];
      const e2: Vec3 = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
      let n: Vec3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const nl = Math.hypot(...n);
      if (nl < 1e-9) continue;
      n = [n[0] / nl, n[1] / nl, n[2] / nl];
      const nu = Math.max(1, Math.ceil(Math.hypot(...e1) / 0.4)), nv = Math.max(1, Math.ceil(Math.hypot(...e2) / 0.4));
      for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
        const u = i / nu, v = j / nv;
        if (u + v > 1) continue;
        const p: Vec3 = [P[0][0] + u * e1[0] + v * e2[0], P[0][1] + u * e1[1] + v * e2[1], P[0][2] + u * e1[2] + v * e2[2]];
        mark(p);
        mark([p[0] - n[0] * thick * 0.5, p[1] - n[1] * thick * 0.5, p[2] - n[2] * thick * 0.5]);
        mark([p[0] - n[0] * thick, p[1] - n[1] * thick, p[2] - n[2] * thick]);
      }
    }
  }
  return { x: Int32Array.from(xs), y: Int32Array.from(ys), z: Int32Array.from(zs), count: xs.length };
}
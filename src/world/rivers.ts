import type { GeometryData } from '../render/geometry';

type P2 = [number, number];

/** Anything with a height field (a `Terrain`, a function wrapper...). */
export interface RiverGround { heightAt(x: number, z: number): number }
/** What `carveRiver` needs from a terrain on top of `heightAt`: the grid (`cell`, `origin`, `resolution`, `heights`) and `refresh()`. */
export interface RiverTerrain extends RiverGround {
  readonly cell: number; readonly origin: [number, number]; readonly resolution: number; readonly heights: Float32Array;
  setHeight(ix: number, iz: number, h: number): void;
  paintPath?(points: P2[], width: number, layer: 'mud' | number): void;
  refresh(): void;
}

export interface FlowPathOptions {
  /** Distance between points in cells (default 6). */
  step?: number;
  /** 0..1: how much of the old heading is kept each step (default 0.82). Higher = lazier, wider bends. */
  inertia?: number;
  /** Sideways wander in 0..1 (default 0.35), deterministic per `seed`. */
  meander?: number;
  /** Longest river in cells (default 1500). */
  maxLength?: number;
  /** [minX, minZ, maxX, maxZ]: the river stops at the edge (default none). */
  bounds?: [number, number, number, number];
  seed?: number;
}

const hash = (a: number, b: number, s: number) => { const v = Math.sin(a * 127.1 + b * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };

/**
 * Where water would run: from `start`, always heading downhill (the land's gradient measured over ~16 cells, blended with the old heading so it bends instead of
 * zig-zagging, plus a little deterministic wander). Stops at the edge of `bounds`, at `maxLength`, or in a hollow where the ground stops falling (the river ends in a pond).
 * Returns waypoints for `carveRiver`.
 */
export function flowPath(ground: RiverGround, start: P2, o: FlowPathOptions = {}): P2[] {
  const step = o.step ?? 6, inertia = o.inertia ?? 0.82, meander = o.meander ?? 0.35, maxLen = o.maxLength ?? 1500, seed = o.seed ?? 1;
  const out: P2[] = [[start[0], start[1]]];
  let [x, z] = start, hx = 0, hz = 0, len = 0;
  const grad = (px: number, pz: number): P2 => { const e = 8; return [(ground.heightAt(px + e, pz) - ground.heightAt(px - e, pz)) / (2 * e), (ground.heightAt(px, pz + e) - ground.heightAt(px, pz - e)) / (2 * e)]; };
  for (let n = 0; len < maxLen; n++) {
    const g = grad(x, z), gl = Math.hypot(g[0], g[1]);
    let dx = gl > 1e-4 ? -g[0] / gl : hx, dz = gl > 1e-4 ? -g[1] / gl : hz;
    if (n === 0 && (hx === 0 && hz === 0)) { hx = dx; hz = dz; }
    const w = (hash(Math.floor(x / 40), Math.floor(z / 40), seed) - 0.5) * 2 * meander;
    let nx = hx * inertia + dx * (1 - inertia) - dz * w * 0.5, nz = hz * inertia + dz * (1 - inertia) + dx * w * 0.5;
    const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
    hx = nx; hz = nz;
    const px = x + hx * step, pz = z + hz * step;
    if (o.bounds && (px < o.bounds[0] || pz < o.bounds[1] || px > o.bounds[2] || pz > o.bounds[3])) break;
    x = px; z = pz; len += step;
    out.push([x, z]);
    // a hollow: the ground has not fallen over the last 10 steps
    if (out.length > 12 && ground.heightAt(x, z) > ground.heightAt(out[out.length - 11][0], out[out.length - 11][1]) - 0.4) break;
  }
  return out;
}

export interface RiverOptions {
  /** Half the width of the channel at the banks, in cells (default 7). The water is a little narrower. */
  halfWidth?: number;
  /** How deep below the water line the middle of the bed is, in cells (default 3.5). */
  depth?: number;
  /** Width of the sloping bank that blends into the land, in cells (default 10). */
  bank?: number;
  /** Paint the bed and banks with this terrain layer (default 'mud'; null = leave the colour). */
  paint?: 'mud' | number | null;
}

export interface River {
  /** The centre line (a sample about every 3 cells), start (high) to end (low). */
  readonly path: P2[];
  /** The water surface height at each sample: never rises downstream. */
  readonly level: number[];
  readonly halfWidth: number;
  /** The water ribbon, ready for `new Geometry(...)` and a `Material({ water: {...}, transparent: true })`: u across 0..1, v along in 6-cell tiles. */
  readonly geometry: GeometryData;
  /** Nearest point of the river: distance to its centre line, the water level there, the unit flow direction and the sample index. */
  nearest(x: number, z: number): { d: number; level: number; flow: P2; i: number };
  /** How deep the water is at a point (0 when it is dry land): the level of the nearest sample minus the ground height. */
  depthAt(ground: RiverGround, x: number, z: number): number;
}

/** A river that has been planned (path, levels, ribbon) but not yet cut into any terrain: what a streaming world samples. */
export interface RiverPlan extends River { readonly depth: number; readonly bank: number; readonly bedDepth: number }

/** The height of the ground at a point of the channel profile: `d` = distance to the centre line, `i` = nearest path sample, `orig` = the land there. */
export function channelHeight(r: RiverPlan, d: number, i: number, orig: number): number {
  const W = r.halfWidth, R = W + r.bank;
  if (d >= R) return orig;
  const bed = r.level[i] - r.bedDepth, ch = d < W ? bed + r.depth * (d / W) * (d / W) : bed + r.depth + (d - W) * 0.7;
  const u = Math.min(1, Math.max(0, (d - W) / r.bank)), k = d <= W ? 1 : 1 - u * u * (3 - 2 * u);
  return orig + (ch - orig) * k;
}

/** Smooth a polyline (Catmull-Rom) and resample it every `spacing` cells. */
function resample(pts: P2[], spacing: number): P2[] {
  const out: P2[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)], n = Math.max(1, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / spacing));
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t, f = (a: number, b: number, c: number, e: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - e) * t2 + (-a + 3 * b - 3 * c + e) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/**
 * Cut a river into the terrain along `waypoints` (high end first: if the last is higher the order is reversed). The water level follows the land but only ever falls
 * downstream; the channel is a smooth trough (deepest in the middle, `halfWidth` at the banks, blending into the land over `bank`), the bed and banks can be painted, and
 * the result carries the water ribbon geometry plus helpers (`nearest`, `depthAt`) so cars can drag through the water and plants can stay off it. Calls `terrain.refresh()`.
 */
export function planRiver(terrain: RiverGround, waypoints: P2[], o: RiverOptions = {}): RiverPlan {
  let way = waypoints;
  if (terrain.heightAt(way[0][0], way[0][1]) < terrain.heightAt(way[way.length - 1][0], way[way.length - 1][1])) way = [...way].reverse();
  const W = o.halfWidth ?? 7, depth = o.depth ?? 3.5, bank = o.bank ?? 10;
  const path = resample(way, 3);
  const raw = path.map(([x, z]) => terrain.heightAt(x, z));
  const win = 6;
  const smooth = raw.map((_, i) => { let a = 0, n = 0; for (let k = Math.max(0, i - win); k <= Math.min(raw.length - 1, i + win); k++) { a += raw[k]; n++; } return a / n; });
  const level: number[] = [];
  for (let i = 0; i < path.length; i++) level.push(Math.min(i ? level[i - 1] - 0.005 : Infinity, smooth[i] - depth * 0.45));
  // a few smoothing passes that never raise the level above the upstream one
  for (let pass = 0; pass < 3; pass++) for (let i = 1; i < level.length - 1; i++) level[i] = Math.min(level[i - 1] - 0.002, (level[i - 1] + level[i] + level[i + 1]) / 3);
  const bedDepth = depth * 0.6;                                               // the bed's centre is this far below the water
  // the water: a ribbon a little narrower than the banks, five vertices across, at the water level
  const ww = W * 0.9, across = 5, pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
  let arc = 0;
  const flows: P2[] = path.map((_p, i) => { const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)]; const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; });
  path.forEach(([x, z], i) => {
    if (i) arc += Math.hypot(x - path[i - 1][0], z - path[i - 1][1]);
    const [fx, fz] = flows[i];
    for (let s = 0; s < across; s++) {
      const u = s / (across - 1), off = (u * 2 - 1) * ww;
      pos.push(x - fz * off, level[i] + 0.03, z + fx * off); nrm.push(0, 1, 0); uv.push(u, arc / 6);
    }
    if (i) for (let s = 0; s + 1 < across; s++) { const a = (i - 1) * across + s, b = i * across + s; idx.push(a, a + 1, b, a + 1, b + 1, b); }
  });
  const nearest = (x: number, z: number) => {
    let bd = Infinity, bi = 0;
    for (let i = 0; i < path.length; i++) { const d = (path[i][0] - x) ** 2 + (path[i][1] - z) ** 2; if (d < bd) { bd = d; bi = i; } }
    return { d: Math.sqrt(bd), level: level[bi], flow: flows[bi], i: bi };
  };
  return {
    depth, bank, bedDepth, path, level, halfWidth: W, geometry: { positions: pos, normals: nrm, uvs: uv, indices: idx }, nearest,
    depthAt: (ground, x, z) => { const n = nearest(x, z); return n.d > W * 1.2 ? 0 : Math.max(0, n.level - ground.heightAt(x, z)); },
  };
}

/**
 * Plan a river with `planRiver` and cut it into `terrain`: the channel (`channelHeight` on every grid sample near the path), the painted bed, and `terrain.refresh()`.
 */
export function carveRiver(terrain: RiverTerrain, waypoints: P2[], o: RiverOptions = {}): River {
  const plan = planRiver(terrain, waypoints, o), { path, level, halfWidth: W } = plan;
  void level;
  // carve: every grid sample near the path takes the profile of the nearest path sample
  const R = W + plan.bank, c = terrain.cell, r = terrain.resolution, ox = terrain.origin[0], oz = terrain.origin[1];
  const best = new Map<number, { d: number; i: number }>();
  path.forEach(([x, z], i) => {
    const x0 = Math.max(0, Math.floor((x - R - ox) / c)), x1 = Math.min(r - 1, Math.ceil((x + R - ox) / c)), z0 = Math.max(0, Math.floor((z - R - oz) / c)), z1 = Math.min(r - 1, Math.ceil((z + R - oz) / c));
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const d = Math.hypot(ox + ix * c - x, oz + iz * c - z);
      if (d >= R) continue;
      const key = iz * r + ix, b = best.get(key);
      if (!b || d < b.d) best.set(key, { d, i });
    }
  });
  for (const [key, { d, i }] of best) {
    terrain.setHeight(key % r, Math.floor(key / r), channelHeight(plan, d, i, terrain.heights[key]));
  }
  if (o.paint !== null) terrain.paintPath?.(path, (W + 3) * 2, o.paint ?? 'mud');
  terrain.refresh();

  return plan;
}

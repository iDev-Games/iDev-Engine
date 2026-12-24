/**
 * Procedural voxel structures for the destruction sandbox. Pure code, no assets: a structure is just a
 * set of integer lattice cells (1 cell = 1 particle diameter). The physics turns every cell into a
 * bonded particle (see physics/particles.ts).
 */
export interface Voxels {
  x: Int32Array;
  y: Int32Array;
  z: Int32Array;
  count: number;
  /** Courtyard inside the walls (lattice x/z range, end exclusive) - kept dry when water is added. */
  inner: { x0: number; x1: number; z0: number; z1: number };
  /** Dimensions of the castle (cells): centre, half footprint L, wall height H, wall thickness t, tower size/height. */
  layout: { cx: number; cz: number; L: number; H: number; t: number; ts: number; towerH: number };
  /** Water cells (x, y, z triples) for mixed worlds that place their own water instead of flooding the ground (see `damScene`). */
  water?: number[];
  /** 1 = this cell never moves (a foundation anchored to the ground; mixed worlds only). */
  pinned?: Uint8Array;
}

import { voxelizeModel } from '../modeling/voxelize';
import type { ModelDef } from '../modeling/model';
export type Vec3 = [number, number, number];
const key = (x: number, y: number, z: number) => (x * 256 + y) * 256 + z;

/** Square-ring castle: four curtain walls plus four taller corner towers, centred in the domain. */
function buildCastle(s: number, grid: [number, number, number]): Voxels {
  const [gx, gy, gz] = grid;
  const cx = Math.floor(gx / 2);
  const cz = Math.floor(gz / 2);
  const L = Math.max(12, Math.min(Math.round(30 * s), Math.floor(gx / 2) - 6)); // half footprint
  const H = Math.max(12, Math.min(Math.round(24 + 20 * s), gy - 10));            // wall height
  const t = Math.max(3, Math.round(4 * s));                                       // wall thickness
  const ts = Math.max(6, Math.round(10 * s));                                     // tower size
  const towerH = Math.min(H + 8, gy - 4);

  const seen = new Set<number>();
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const add = (x: number, y: number, z: number) => {
    const k = key(x, y, z);
    if (seen.has(k)) return;
    seen.add(k);
    xs.push(x); ys.push(y); zs.push(z);
  };

  for (let x = cx - L; x < cx + L; x++) {
    for (let z = cz - L; z < cz + L; z++) {
      const inner = x >= cx - L + t && x < cx + L - t && z >= cz - L + t && z < cz + L - t;
      if (inner) continue;
      for (let y = 0; y < H; y++) add(x, y, z);
    }
  }
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const tx = cx + sx * L - (sx > 0 ? ts : 0) + (sx > 0 ? 0 : 0);
    const tz = cz + sz * L - (sz > 0 ? ts : 0);
    for (let x = tx; x < tx + ts; x++) for (let z = tz; z < tz + ts; z++) for (let y = 0; y < towerH; y++) add(x, y, z);
  }
  return {
    x: Int32Array.from(xs), y: Int32Array.from(ys), z: Int32Array.from(zs), count: xs.length,
    inner: { x0: cx - L + t, x1: cx + L - t, z0: cz - L + t, z1: cz + L - t },
    layout: { cx, cz, L, H, t, ts, towerH },
  };
}

/** A castle with approximately `target` voxels (searches the size parameter), clamped to `maxCount`. */
export function castle(target: number, grid: [number, number, number], maxCount: number): Voxels {
  const want = Math.min(target, maxCount);
  let lo = 0.2;
  let hi = 2.6;
  let best = buildCastle(lo, grid);
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const v = buildCastle(mid, grid);
    if (v.count <= want) { best = v; lo = mid; } else hi = mid;
  }
  return best;
}

export interface WheelSpec {
  /** Particle ids of the wheel disc. */
  ids: number[];
  /** Centre of the disc (cell units, particle centres at +0.5). */
  center: Vec3;
  /** 16 chassis particle ids nearest the axle: the suspension loads these. */
  anchors: number[];
  /** Wheel centre minus the anchors' average position, at rest. */
  rest: Vec3;
}

/**
 * "Model drop" scene: ANY modeler model (a unit, a prop) voxelised into a deformable / destructible body standing on a static
 * plinth. Ids: [plinth][model]. The same model, in rest pose, is the render mesh skinned onto the nodes (see main.ts / softMesh.ts).
 */
export function modelScene(def: ModelDef, scale: number): Voxels & { barrier: number; body: number; wheels: number; wheelSpecs: WheelSpec[]; vehicle: { x0: number; x1: number; z0: number; z1: number; speedDir: Vec3 }; origin: Vec3 } {
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  for (let x = 46; x < 82; x++) for (let y = 0; y < 2; y++) for (let z = 46; z < 82; z++) { xs.push(x); ys.push(y); zs.push(z); }
  const barrier = xs.length;
  const origin: Vec3 = [64, 2.45, 64];
  const vs = voxelizeModel(def, { scale, origin });
  for (let i = 0; i < vs.count; i++) { xs.push(vs.x[i]); ys.push(vs.y[i]); zs.push(vs.z[i]); }
  return {
    x: Int32Array.from(xs), y: Int32Array.from(ys), z: Int32Array.from(zs), count: xs.length,
    inner: { x0: 0, x1: 0, z0: 0, z1: 0 },
    layout: { cx: 64, cz: 64, L: 20, H: 18, t: 4, ts: 6, towerH: 18 },
    barrier, body: vs.count, wheels: 0, wheelSpecs: [], origin,
    vehicle: { x0: 46, x1: 82, z0: 46, z1: 82, speedDir: [0, 0, 1] },
  };
}
/**
 * An arch dam holding back a reservoir, with a small village in the valley below: the scene of the `'dam'` mixed world
 * (`world.mixedScene = 'dam'`). The dam bows upstream (centre nearer the water), is 12 cells thick at the foot, 5 at the crest and 30 high; the reservoir is full to
 * 26 cells; the village is nine houses (stone block + roof slab) that the flood has to carry off. Fits the default 128 x 64 x 128 domain
 * (the walls of the domain are the canyon sides). Roughly 20k bonded solid cells, 4k village cells and 200k water cells.
 */
export function damScene(grid: [number, number, number], opts: { pinned?: boolean; thickness?: [number, number] } = {}): Voxels {
  const [gx, gy, gz] = grid;
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  const seen = new Set<number>();
  const add = (x: number, y: number, z: number) => { const k = key(x, y, z); if (seen.has(k)) return; seen.add(k); xs.push(x); ys.push(y); zs.push(z); };
  const midX = (gx - 1) / 2, half = Math.max(1, midX);
  const front = (x: number) => { const u = (x - midX) / half; return Math.round(gz * 0.47 + 9 * u * u); };
  const [tBase, tCrest] = opts.thickness ?? [12, 5];
  const H = Math.min(30, gy - 8), thick = tBase, level = Math.min(26, H - 4);
  // a gravity-arch profile: 12 cells thick at the foot, 5 at the crest, so the weight and the friction of its base hold back the water pressure
  for (let x = 0; x < gx; x++) for (let y = 0; y < H; y++) { const th = Math.round(tBase - (tBase - tCrest) * y / H); for (let z = front(x); z < front(x) + th; z++) add(x, y, z); }
  const damCount = xs.length;
  // the village: houses on the valley floor, each a stone block with a wider roof slab
  const houses: [number, number][] = [[18, 92], [40, 100], [62, 90], [84, 102], [106, 94], [28, 116], [54, 118], [78, 114], [100, 118]];
  for (const [hx, hz] of houses) {
    for (let x = hx; x < hx + 7; x++) for (let z = hz; z < hz + 7; z++) for (let y = 0; y < 5; y++) add(x, y, z);
    for (let x = hx - 1; x < hx + 8; x++) for (let z = hz - 1; z < hz + 8; z++) add(x, 5, z);
  }
  const water: number[] = [];
  for (let y = 0; y < level; y++) for (let x = 1; x < gx - 1; x++) for (let z = 1; z < front(x); z++) water.push(x, y, z);
  // the two lowest rows of the dam are anchored to the ground: water pressure cannot slide the whole dam like a sled, it has to break it
  const pinned = new Uint8Array(xs.length);
  if (opts.pinned !== false) for (let i = 0; i < damCount; i++) if (ys[i] < 2) pinned[i] = 1;
  return {
    x: Int32Array.from(xs), y: Int32Array.from(ys), z: Int32Array.from(zs), count: xs.length, water, pinned,
    inner: { x0: 0, x1: 0, z0: 0, z1: 0 }, layout: { cx: gx / 2, cz: gz / 2, L: gx / 2, H, t: thick, ts: 0, towerH: H },
  };
}

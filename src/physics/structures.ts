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
}

import { voxelizeModel } from '../modeling/voxelize';
import type { ModelDef } from '../modeling/model';
import { truckModel } from '../modeling/vehicles';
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

/**
 * Crash-test scene for soft-body (plastic) bonds: a concrete barrier and a truck built as thin SHELLS (floor pan, doors with
 * window openings, roof, hood, bumper) with a solid engine block and four wheel discs, so it can crumple. Particle ids are
 * ordered [barrier][body][wheels]; the renderer paints ids >= `barrier` as vehicle and ids >= `barrier + body` as tyres.
 * 1 cell is ~0.5 m, so this is a ~15 m truck: a prototype of the mechanism, not of a real car's scale.
 */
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

export function crashScene(hand = false): Voxels & { barrier: number; body: number; wheels: number; wheelSpecs: WheelSpec[]; vehicle: { x0: number; x1: number; z0: number; z1: number; speedDir: Vec3 } } {
  const seen = new Set<number>();
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  const add = (x: number, y: number, z: number) => {
    const k = key(x, y, z);
    if (seen.has(k)) return;
    seen.add(k);
    xs.push(x); ys.push(y); zs.push(z);
  };
  // concrete barrier across the path
  for (let x = 20; x < 108; x++) for (let y = 0; y < 18; y++) for (let z = 94; z < 106; z++) add(x, y, z);
  const barrier = xs.length;
  // truck: local x 0..11 (width), z 0..29 (length, front = +z), world offset
  const X0 = 58, Z0 = 30, LZ = 30, LX = 12;
  if (hand) {
    const side = (lz: number) => (lz < 10 ? 7 : lz < 20 ? 12 : 8);          // top of the side walls: bed, cab, hood
    for (let lx = 0; lx < LX; lx++) for (let lz = 0; lz < LZ; lz++) {
      const wx = X0 + lx, wz = Z0 + lz;
      for (let y = 1; y <= 2; y++) add(wx, y, wz);                          // floor pan
      const edge = lx < 2 || lx >= LX - 2;
      if (edge) {                                                           // doors / side panels
        for (let y = 3; y < side(lz); y++) {
          const window = lz >= 12 && lz <= 17 && y >= 8 && y <= 10 && (lx === 0 || lx === LX - 1 || lx === 1 || lx === LX - 2);
          if (!window) add(wx, y, wz);
        }
      }
      if (lz >= 10 && lz < 20) { add(wx, 11, wz); add(wx, 12, wz); }         // roof
      if (lz >= 20) { add(wx, 6, wz); add(wx, 7, wz); }                      // hood
      if (lz >= LZ - 2 && lz < LZ) for (let y = 3; y < 8; y++) add(wx, y, wz); // bumper / grille
      if (lz === 19 || lz === 20) for (let y = 3; y < 12; y++) add(wx, y, wz); // firewall
      if (lz < 2) for (let y = 3; y < 8; y++) add(wx, y, wz);                // tailgate
    }
    for (let lx = 3; lx < 9; lx++) for (let y = 3; y < 6; y++) for (let lz = 21; lz < 28; lz++) add(X0 + lx, y, Z0 + lz); // engine block
  } else {
    // The body comes from the AUTHORED truck model: its physical parts are voxelised into a 2-cell shell of nodes.
    const vs = voxelizeModel(truckModel(X0, Z0), { bounds: { min: [X0, 0, Z0 - 1], max: [X0 + LX, 40, Z0 + LZ + 1] } });
    for (let i = 0; i < vs.count; i++) add(vs.x[i], vs.y[i], vs.z[i]);
  }
  const body = xs.length - barrier;
  const wheelSpecs: WheelSpec[] = [];
  const bodyEnd = barrier + body;
  for (const zc of [5, 24]) for (const sx of [-2, LX]) {
    const first = xs.length;
    for (let t = 0; t < 2; t++) {
      for (let y = 0; y < 7; y++) for (let lz = 0; lz < LZ; lz++) {
        const dy = y + 0.5 - 3.0, dz = lz + 0.5 - zc;
        if (dy * dy + dz * dz <= 3.25 * 3.25) add(X0 + sx + t, y, Z0 + lz);
      }
    }
    const ids: number[] = [];
    let cx = 0, cy = 0, cz = 0;
    for (let i = first; i < xs.length; i++) { ids.push(i); cx += xs[i] + 0.5; cy += ys[i] + 0.5; cz += zs[i] + 0.5; }
    const center: Vec3 = [cx / ids.length, cy / ids.length, cz / ids.length];
    // chassis particles nearest the axle point on the body side the wheel sits against
    const axle: Vec3 = [X0 + (sx < 0 ? 0.5 : LX - 0.5), 3.5, Z0 + zc];
    const cand: [number, number][] = [];
    for (let i = barrier; i < bodyEnd; i++) cand.push([Math.hypot(xs[i] + 0.5 - axle[0], ys[i] + 0.5 - axle[1], zs[i] + 0.5 - axle[2]), i]);
    cand.sort((a, b) => a[0] - b[0]);
    const anchors = cand.slice(0, 16).map((c) => c[1]);
    let ax = 0, ay = 0, az = 0;
    for (const a of anchors) { ax += xs[a] + 0.5; ay += ys[a] + 0.5; az += zs[a] + 0.5; }
    const rest: Vec3 = [center[0] - ax / 16, center[1] - ay / 16, center[2] - az / 16];
    wheelSpecs.push({ ids, center, anchors, rest });
  }
  const wheels = xs.length - barrier - body;
  return {
    x: Int32Array.from(xs), y: Int32Array.from(ys), z: Int32Array.from(zs), count: xs.length,
    inner: { x0: 0, x1: 0, z0: 0, z1: 0 },
    layout: { cx: 64, cz: 64, L: 40, H: 18, t: 12, ts: 6, towerH: 18 },
    barrier, body, wheels, wheelSpecs,
    vehicle: { x0: X0 - 2, x1: X0 + LX + 2, z0: Z0, z1: Z0 + LZ, speedDir: [0, 0, 1] },
  };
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
 * (`world.mixedScene = 'dam'`). The dam bows upstream (centre nearer the water), is 5 cells thick and 30 high; the reservoir is full to
 * 26 cells; the village is nine houses (stone block + roof slab) that the flood has to carry off. Fits the default 128 x 64 x 128 domain
 * (the walls of the domain are the canyon sides). Roughly 20k bonded solid cells, 4k village cells and 200k water cells.
 */
export function damScene(grid: [number, number, number]): Voxels {
  const [gx, gy, gz] = grid;
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  const seen = new Set<number>();
  const add = (x: number, y: number, z: number) => { const k = key(x, y, z); if (seen.has(k)) return; seen.add(k); xs.push(x); ys.push(y); zs.push(z); };
  const midX = (gx - 1) / 2, half = Math.max(1, midX);
  const front = (x: number) => { const u = (x - midX) / half; return Math.round(gz * 0.47 + 9 * u * u); };
  const H = Math.min(30, gy - 8), thick = 5, level = Math.min(26, H - 4);
  for (let x = 0; x < gx; x++) for (let z = front(x); z < front(x) + thick; z++) for (let y = 0; y < H; y++) add(x, y, z);
  // the village: houses on the valley floor, each a stone block with a wider roof slab
  const houses: [number, number][] = [[18, 92], [40, 100], [62, 90], [84, 102], [106, 94], [28, 116], [54, 118], [78, 114], [100, 118]];
  for (const [hx, hz] of houses) {
    for (let x = hx; x < hx + 7; x++) for (let z = hz; z < hz + 7; z++) for (let y = 0; y < 5; y++) add(x, y, z);
    for (let x = hx - 1; x < hx + 8; x++) for (let z = hz - 1; z < hz + 8; z++) add(x, 5, z);
  }
  const water: number[] = [];
  for (let y = 0; y < level; y++) for (let x = 1; x < gx - 1; x++) for (let z = 1; z < front(x); z++) water.push(x, y, z);
  return {
    x: Int32Array.from(xs), y: Int32Array.from(ys), z: Int32Array.from(zs), count: xs.length, water,
    inner: { x0: 0, x1: 0, z0: 0, z1: 0 }, layout: { cx: gx / 2, cz: gz / 2, L: gx / 2, H, t: thick, ts: 0, towerH: H },
  };
}

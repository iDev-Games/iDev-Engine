import type { GeometryData } from '../render/geometry';
import { armchair, bed, bookshelf, chair, chest, counter, diningTable, furnitureStyle, nightstand, sofa, stove, wardrobe, type FurnitureBuild } from './furniture';

/**
 * PROCEDURAL BUILDINGS you can walk into: a house (one or two floors with a staircase), a shed or a barn from a seed, each with an optional fenced yard and props.
 * `planBuilding(seed, kind)` decides the plan (size, floors, rooms, stairs, doors, windows, roof, paint, yard), `buildBuilding(plan, ground?)` makes the meshes (one
 * `GeometryData` per material: wall, floor, roof, trim, glass, furniture, cloth; each door on its own) and the solid boxes, and `Building` is the placed instance with the
 * door states and the walker's collision and floor heights. Units are cells (1 cell = 0.5 m): a house is about 30 x 21 cells, a storey 6 cells (3 m), a door 2.4 x 4.6.
 * Local frame: x across the front, z deep, +z is the FRONT (the door side), y up, the ground floor at y = 0 and the middle of the plan at x = z = 0.
 * Node-safe (no DOM, no GPU). @experimental
 */
export type BuildingKind = 'house' | 'shed' | 'barn';
export interface Box { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number }
interface WindowDef { wall: 0 | 1 | 2 | 3; c: number; w: number; h: number; sill: number; floor: number }
interface Partition { axis: 'x' | 'z'; at: number; from: number; to: number; door: number; doorW: number }
interface DoorDef { wall: 0 | 1; c: number; w: number; h: number }
/** A straight stair along the left wall going towards -z: `steps` treads from z = zBot (the bottom) to zTop, `x0..x1` wide, rising one storey. */
export interface StairDef { x0: number; x1: number; zBot: number; zTop: number; steps: number }
/** A fenced yard: `hx` each side, `zF` to the front, `zB` to the back, a gate `gateW` wide at x = `gateC` in the front fence. */
export interface YardDef { hx: number; zF: number; zB: number; gateC: number; gateW: number }

export interface BuildingPlan {
  seed: number; kind: BuildingKind;
  /** Width (x), depth (z) and the TOTAL wall height in cells (all floors). */
  w: number; d: number; h: number;
  floors: number;
  /** Height of one storey (floor to floor). */
  storey: number;
  /** Roof: gable ridge height above the walls, or 0 for a flat roof. */
  rise: number;
  /** Wall thickness. */
  t: number;
  doors: DoorDef[];
  windows: WindowDef[];
  partitions: Partition[];
  stair: StairDef | null;
  yard: YardDef | null;
  /** Paint colours (sRGB 0..255). */
  wallColor: [number, number, number]; roofColor: [number, number, number]; trimColor: [number, number, number];
  /** Windows glow at night. */
  lit: boolean;
  /** Radius of the footprint (the ground is levelled inside it). */
  radius: number;
}

const hash = (a: number, b: number) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };
const rng = (seed: number) => { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const STOREY = 6;
const SHUTTERS: [number, number, number][] = [[62, 92, 70], [120, 62, 52], [58, 76, 108], [86, 96, 70]], CURTAINS: [number, number, number][] = [[186, 150, 110], [170, 92, 84], [120, 140, 150], [200, 190, 160]];

export function planBuilding(seed: number, kind?: BuildingKind): BuildingPlan {
  const r = rng(seed + 11);
  kind ??= r() < 0.62 ? 'house' : r() < 0.55 ? 'shed' : 'barn';
  const floors = kind === 'house' && r() < 0.45 ? 2 : 1;
  const w = kind === 'house' ? (floors > 1 ? lerp(28, 36, r()) : lerp(26, 36, r())) : kind === 'shed' ? lerp(14, 19, r()) : lerp(38, 48, r());
  const d = kind === 'house' ? (floors > 1 ? lerp(26, 29, r()) : lerp(18, 24, r())) : kind === 'shed' ? lerp(12, 16, r()) : lerp(26, 32, r());
  const h = kind === 'barn' ? 9.5 : 5.6 + (floors - 1) * STOREY, t = 0.7;
  const rise = kind === 'house' ? d * 0.3 : kind === 'barn' ? d * 0.34 : r() < 0.5 ? 0 : d * 0.22;
  const plan: BuildingPlan = {
    seed, kind, w, d, h, floors, storey: STOREY, rise, t, doors: [], windows: [], partitions: [], stair: null, yard: null,
    wallColor: [[226, 214, 190], [210, 200, 176], [190, 170, 140], [200, 120, 100], [150, 160, 168], [214, 196, 150], [120, 150, 120], [180, 100, 82]][Math.floor(r() * 8)] as [number, number, number],
    roofColor: [[122, 58, 44], [96, 70, 60], [70, 76, 84], [100, 52, 40]][Math.floor(r() * 4)] as [number, number, number],
    trimColor: kind === 'barn' ? [92, 40, 34] : [244, 240, 232],
    lit: r() < 0.7, radius: Math.hypot(w, d) / 2 + 6,
  };
  const wantYard = r() < (kind === 'house' ? 0.65 : kind === 'barn' ? 0.45 : 0);
  if (kind === 'barn') {
    plan.wallColor = [[146, 52, 42], [118, 84, 58], [150, 140, 126]][Math.floor(r() * 3)] as [number, number, number];
    plan.doors.push({ wall: 0, c: 0, w: 6.4, h: 7.2 });                       // the big double door
    plan.doors.push({ wall: 1, c: lerp(-w * 0.25, w * 0.25, r()), w: 2.4, h: 4.6 });
    if (wantYard) plan.yard = { hx: w / 2 + 8, zF: d / 2 + 12, zB: d / 2 + 6, gateC: 0, gateW: 9 };
    return plan;
  }
  const dc = lerp(-w * 0.22, w * 0.22, r());
  plan.doors.push({ wall: 0, c: dc, w: 2.4, h: 4.6 });
  if (kind === 'house' && r() < 0.6) plan.doors.push({ wall: 1, c: lerp(-w * 0.3, w * 0.3, r()), w: 2.4, h: 4.6 });
  // windows on every floor: both sides of the front door, a couple on the back and the sides
  const ww = 3.2, wh = 2.6, sill = 2.2;
  const clear = (c: number, wall: number, k: number) => k > 0 || !plan.doors.some((dd) => dd.wall === wall && Math.abs(dd.c - c) < dd.w / 2 + ww / 2 + 1.5);
  for (let k = 0; k < floors; k++) {
    for (const wall of [0, 1] as const) {
      const n = kind === 'house' ? 2 + Math.floor(r() * 2) : 1;
      for (let i = 0; i < n; i++) { const c = lerp(-w / 2 + 4, w / 2 - 4, (i + 0.5) / n + (r() - 0.5) * 0.08); if (clear(c, wall, k)) plan.windows.push({ wall, c, w: ww, h: wh, sill, floor: k }); }
    }
    for (const wall of [2, 3] as const) if (kind === 'house' || r() < 0.5) plan.windows.push({ wall, c: lerp(-d * 0.2, d * 0.2, r()), w: ww, h: wh, sill, floor: k });
  }
  // rooms: a front room, and the back split in two (houses only); two-floor houses get a stair along the left wall of the front room
  if (kind === 'house') {
    const zBot = d / 2 - t - 3.6, zTop = zBot - 10;               // a landing 3.6 cells deep in front of the foot of the stair, so you can walk up to it
    const pz = floors > 1 ? lerp(-d * 0.14, zTop - 4.4, r()) : lerp(-d * 0.08, d * 0.06, r()), px = lerp(-w * 0.18, w * 0.18, r());
    let door0 = lerp(-w * 0.28, w * 0.28, r());
    if (Math.abs(door0 - px) < 3.4) door0 = px + (door0 >= px ? 1 : -1) * 3.4;                        // the wall that meets this one must not end in its doorway
    door0 = Math.max(-w / 2 + t + 2, Math.min(w / 2 - t - 2, door0));
    plan.partitions.push({ axis: 'x', at: pz, from: -w / 2 + t, to: w / 2 - t, door: door0, doorW: 2.4 });
    plan.partitions.push({ axis: 'z', at: px, from: -d / 2 + t, to: pz, door: lerp(-d * 0.3 + (pz - d / 2) * 0.1, pz - 4, r()), doorW: 2.4 });
    if (floors > 1) plan.stair = { x0: -w / 2 + t, x1: -w / 2 + t + 3.4, zBot, zTop, steps: 10 };
  }
  // a window never sits where the stair or an inside wall would meet it
  const sx = plan.stair;
  plan.windows = plan.windows.filter((win) => {
    const half = win.w / 2 + 1.2;
    if (sx) { if (win.wall === 2 && win.c > sx.zTop - 2.2 && win.c < sx.zBot + 2.2) return false; if (win.wall === 0 && win.c - win.w / 2 < sx.x1 + 2.4) return false; }
    for (const p of plan.partitions) {
      if (p.axis === 'x' && (win.wall === 2 || win.wall === 3) && Math.abs(win.c - p.at) < half) return false;
      if (p.axis === 'z' && win.wall === 1 && Math.abs(win.c - p.at) < half) return false;
    }
    return true;
  });
  if (wantYard) plan.yard = { hx: w / 2 + 7, zF: d / 2 + 10, zB: d / 2 + 6, gateC: dc, gateW: 5.6 };
  return plan;
}

// ------------------------------------------------------------------------------------------------------------------------------------ geometry
export class Batch {
  p: number[] = []; n: number[] = []; c: number[] = []; i: number[] = [];
  private col: [number, number, number] = [255, 255, 255];
  color(c: [number, number, number]) { this.col = c; return this; }
  quad(a: number[], b: number[], c: number[], d: number[], nrm: number[]) {
    const base = this.p.length / 3;
    for (const v of [a, b, c, d]) { this.p.push(v[0], v[1], v[2]); this.n.push(nrm[0], nrm[1], nrm[2]); this.c.push(this.col[0], this.col[1], this.col[2], 255); }
    // wind so the face looks along +normal counter-clockwise
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * nrm[0] + cy * nrm[1] + cz * nrm[2] >= 0) this.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else this.i.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  tri(a: number[], b: number[], c: number[], nrm: number[]) {
    const base = this.p.length / 3;
    for (const v of [a, b, c]) { this.p.push(v[0], v[1], v[2]); this.n.push(nrm[0], nrm[1], nrm[2]); this.c.push(this.col[0], this.col[1], this.col[2], 255); }
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * nrm[0] + cy * nrm[1] + cz * nrm[2] >= 0) this.i.push(base, base + 1, base + 2); else this.i.push(base, base + 2, base + 1);
  }
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0]);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]);
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0]);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]);
  }
  /** A box whose face looking along `nrm` goes into `other` (with its colour) and the other five into this batch: the inside of an outside wall is a different surface. */
  boxSplit(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, other: Batch, nrm: [number, number, number]) {
    const faces: [number[], number[], number[], number[], number[]][] = [
      [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]], [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]],
      [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0]], [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]],
      [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0]], [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]]];
    for (const f of faces) (f[4][0] === nrm[0] && f[4][1] === nrm[1] && f[4][2] === nrm[2] ? other : this).quad(f[0], f[1], f[2], f[3], f[4]);
  }
  /** A bar from `a` to `b` (they may differ in height), `wt` thick across and `ht` high, centred on the line: a fence rail, a sloped handrail. */
  beam(a: number[], b: number[], wt: number, ht: number) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l = Math.hypot(dx, dy, dz) || 1, fx = dx / l, fy = dy / l, fz = dz / l;
    // sideways = horizontal and perpendicular to the bar; up = across both
    let sx = -fz, sz = fx; const sl = Math.hypot(sx, sz) || 1; sx /= sl; sz /= sl;
    const ux = fy * sz, uy = fz * sx - fx * sz, uz = -fy * sx;
    const P = (o: number[], s: number, u: number) => [o[0] + sx * s * wt / 2 + ux * u * ht / 2, o[1] + uy * u * ht / 2, o[2] + sz * s * wt / 2 + uz * u * ht / 2];
    const A = [P(a, -1, -1), P(a, 1, -1), P(a, 1, 1), P(a, -1, 1)], B = [P(b, -1, -1), P(b, 1, -1), P(b, 1, 1), P(b, -1, 1)];
    for (let k = 0; k < 4; k++) { const k2 = (k + 1) % 4; const mid = [(A[k][0] + A[k2][0]) / 2 - a[0], (A[k][1] + A[k2][1]) / 2 - a[1], (A[k][2] + A[k2][2]) / 2 - a[2]], ml = Math.hypot(...mid) || 1; this.quad(A[k], A[k2], B[k2], B[k], [mid[0] / ml, mid[1] / ml, mid[2] / ml]); }
    this.quad(A[0], A[3], A[2], A[1], [-fx, -fy, -fz]); this.quad(B[0], B[1], B[2], B[3], [fx, fy, fz]);
  }
  /** A square tapered post: width `w0` at y0, `w1` at y1, centred on (cx, cz). */
  frustum(cx: number, cz: number, y0: number, y1: number, w0: number, w1: number) {
    const a = w0 / 2, b = w1 / 2, B = [[cx - a, y0, cz - a], [cx + a, y0, cz - a], [cx + a, y0, cz + a], [cx - a, y0, cz + a]], T = [[cx - b, y1, cz - b], [cx + b, y1, cz - b], [cx + b, y1, cz + b], [cx - b, y1, cz + b]];
    for (let k = 0; k < 4; k++) { const k2 = (k + 1) % 4, mx = (B[k][0] + B[k2][0]) / 2 - cx, mz = (B[k][2] + B[k2][2]) / 2 - cz, l = Math.hypot(mx, mz) || 1, tilt = (a - b) / Math.max(0.001, y1 - y0); const nl = Math.hypot(1, tilt); this.quad(B[k], B[k2], T[k2], T[k], [mx / l / nl, tilt / nl, mz / l / nl]); }
    this.quad(T[0], T[3], T[2], T[1], [0, 1, 0]);
  }
  /** A box whose top edges are chamfered by `b` (a table top, a cushion). */
  chamfer(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, b: number) {
    const yb = y1 - b, i0 = x0 + b, i1 = x1 - b, k0 = z0 + b, k1 = z1 - b;
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, yb, z1], [x0, yb, z1], [0, 0, 1]); this.quad([x1, y0, z0], [x0, y0, z0], [x0, yb, z0], [x1, yb, z0], [0, 0, -1]);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, yb, z0], [x1, yb, z1], [1, 0, 0]); this.quad([x0, y0, z0], [x0, y0, z1], [x0, yb, z1], [x0, yb, z0], [-1, 0, 0]);
    const r = Math.SQRT1_2;
    this.quad([x0, yb, z1], [x1, yb, z1], [i1, y1, k1], [i0, y1, k1], [0, r, r]); this.quad([x1, yb, z0], [x0, yb, z0], [i0, y1, k0], [i1, y1, k0], [0, r, -r]);
    this.quad([x1, yb, z1], [x1, yb, z0], [i1, y1, k0], [i1, y1, k1], [r, r, 0]); this.quad([x0, yb, z0], [x0, yb, z1], [i0, y1, k1], [i0, y1, k0], [-r, r, 0]);
    this.quad([i0, y1, k1], [i1, y1, k1], [i1, y1, k0], [i0, y1, k0], [0, 1, 0]); this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]);
  }
  /** A SOFT box (a cushion, a mattress, a pillow): the vertical corners are cut (an octagonal footprint) and the top edge is bevelled by `b`, so it catches the light on every edge instead of looking like a crate. */
  soft(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, b: number) {
    const c = Math.min(b * 2.2, (x1 - x0) / 3, (z1 - z0) / 3), yb = Math.max(y0 + 0.001, y1 - b), ring = (i: number, y: number) => {
      const a0 = x0 + i, a1 = x1 - i, b0 = z0 + i, b1 = z1 - i, k = Math.max(0, c - i * 0.4);
      return [[a0 + k, y, b1], [a1 - k, y, b1], [a1, y, b1 - k], [a1, y, b0 + k], [a1 - k, y, b0], [a0 + k, y, b0], [a0, y, b0 + k], [a0, y, b1 - k]];
    };
    const rings = [ring(0, y0), ring(0, yb), ring(b, y1)], cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    for (let r = 0; r < 2; r++) for (let k = 0; k < 8; k++) {
      const A = rings[r][k], B = rings[r][(k + 1) % 8], C = rings[r + 1][(k + 1) % 8], D = rings[r + 1][k];
      const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = D[0] - A[0], vy = D[1] - A[1], vz = D[2] - A[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      if (nx * (A[0] - cx) + nz * (A[2] - cz) < 0 && Math.abs(ny) < 0.99) { nx = -nx; ny = -ny; nz = -nz; }
      this.quad(A, B, C, D, [nx, ny, nz]);
    }
    const t = rings[2], tc = t.map((v) => v);
    for (let k = 1; k < 7; k++) this.tri(tc[0], tc[k], tc[k + 1], [0, 1, 0]);
    this.quad([x0 + c, y0, z0], [x1 - c, y0, z0], [x1 - c, y0, z1], [x0 + c, y0, z1], [0, -1, 0]);
  }
  /** Copy another batch in, turned by `rot` about +Y (local +z goes to (sin rot, cos rot)) and moved by (tx, ty, tz). */
  append(src: Batch, tx: number, ty: number, tz: number, rot = 0) {
    const c = Math.cos(rot), s = Math.sin(rot), base = this.p.length / 3;
    for (let k = 0; k < src.p.length; k += 3) { const x = src.p[k], y = src.p[k + 1], z = src.p[k + 2]; this.p.push(tx + x * c + z * s, ty + y, tz - x * s + z * c); const nx = src.n[k], ny = src.n[k + 1], nz = src.n[k + 2]; this.n.push(nx * c + nz * s, ny, -nx * s + nz * c); }
    for (const v of src.c) this.c.push(v);
    for (const ix of src.i) this.i.push(base + ix);
  }
  data(): GeometryData { return { positions: this.p, normals: this.n, colors: this.c, indices: this.i }; }
}

/** The pieces of a wall of length `len` and height `h` with openings: `[s0, s1, y0, y1]` in wall coordinates (s along the wall from 0). */
function wallPieces(len: number, h: number, openings: { s0: number; s1: number; y0: number; y1: number }[]): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  // the openings are cut out of full-height columns: split the wall at every opening edge, then keep the pieces of each column that no opening covers
  const edges = new Set<number>([0, len]);
  for (const o of openings) { edges.add(Math.max(0, o.s0)); edges.add(Math.min(len, o.s1)); }
  const xs = [...edges].sort((a, b) => a - b);
  for (let i = 0; i + 1 < xs.length; i++) {
    const s0 = xs[i], s1 = xs[i + 1];
    if (s1 - s0 < 1e-4) continue;
    const mid = (s0 + s1) / 2;
    const cuts = openings.filter((o) => mid > o.s0 && mid < o.s1).sort((a, b) => a.y0 - b.y0);
    let y = 0;
    for (const o of cuts) { if (o.y0 > y + 1e-4) out.push([s0, s1, y, o.y0]); y = Math.max(y, o.y1); }
    if (y < h - 1e-4) out.push([s0, s1, y, h]);
  }
  return out;
}

export interface DoorModel { /** The leaf (and its handle) in the hinge's frame: put it at `pivot`, turn it about +Y by `Building.doorAngle`. */ geometry: GeometryData; pivot: [number, number, number]; /** The leaf in the hinge's frame when closed. */ leaf: Box; /** Radians the leaf swings (about +Y) to open, into the building. */ open: number; wall: 0 | 1; /** Centre of the doorway at floor level (to stand in front of it). */ at: [number, number, number] }
/** A loose piece (a chair, a crate, a barrel): `geometry` is centred on the item, `at` is its centre in the building's frame, `half` its half size; the world makes a rigid body of it. */
export interface ItemModel { kind: 'chair' | 'crate' | 'barrel'; at: [number, number, number]; half: [number, number, number]; mass: number; /** Turn about +y relative to the building. */ rot: number; /** Wood and the like (the world's wood material). */ geometry: GeometryData; /** Upholstery (the cloth material), if any. */ cloth?: GeometryData }
export interface BuildingModel {
  plan: BuildingPlan;
  /** Loose items (not in `solids`): the world makes them rigid bodies that a car, or a walker bumping into them, can knock about. */
  items: ItemModel[];
  /** Every piece of furniture and every loose item as a local box (for tests and tools): nothing here blocks a door, a doorway, the stair or a window. */
  furniture: Box[];
  batches: Record<'wall' | 'boards' | 'inner' | 'floor' | 'roof' | 'trim' | 'glass' | 'furniture' | 'cloth' | 'metal' | 'books', GeometryData>;
  /** Solid pieces in the local frame (walls with the doorways and windows cut out, floors, railings, the yard fence): what a walker bumps into. */
  solids: Box[];
  /** The ones a car can hit: the outside walls, the fence and the props (not the inside). */
  shell: Box[];
  doors: DoorModel[];
  /** Where a light would hang in each room, on every floor. */
  lights: [number, number, number][];
}

export function buildBuilding(plan: BuildingPlan, ground?: (lx: number, lz: number) => number): BuildingModel {
  const { w, d, h, t, rise, floors, storey } = plan, r = rng(plan.seed + 91);
  const wall = new Batch().color(plan.wallColor), floor = new Batch().color([196, 150, 106]), roof = new Batch().color(plan.roofColor), trim = new Batch().color(plan.trimColor);
  const boards = new Batch().color(plan.wallColor), inner = new Batch().color(plan.wallColor.map((c, k) => Math.round(lerp(c, [247, 226, 190][k], 0.88))) as [number, number, number]);          // the inside of the walls: limewash in a pale tone of the house's colour
  const glass = new Batch().color([255, 255, 255]), furn = new Batch().color([130, 92, 60]), cloth = new Batch().color([160, 80, 70]);
  const solids: Box[] = [], shell: Box[] = [];
  const addSolid = (b: Box, batch: Batch = wall, outside = false, innerN?: [number, number, number]) => { if (innerN) batch.boxSplit(b.x0, b.y0, b.z0, b.x1, b.y1, b.z1, inner, innerN); else batch.box(b.x0, b.y0, b.z0, b.x1, b.y1, b.z1); solids.push(b); if (outside) shell.push(b); };
  const top = h + 0.4;                                              // the front and back walls reach under the roof
  const fy = (k: number) => k * storey;                              // the floor level of storey k
  const ix0 = -w / 2 + t, ix1 = w / 2 - t, iz0 = -d / 2 + t, iz1 = d / 2 - t;

  // ---- exterior walls. wall 0 = front (+z), 1 = back (-z), 2 = left (-x), 3 = right (+x)
  const openingsOf = (wallId: number) => {
    const o: { s0: number; s1: number; y0: number; y1: number }[] = [];
    const len = wallId < 2 ? w : d - 2 * t;
    for (const dd of plan.doors) if (dd.wall === wallId) o.push({ s0: dd.c - dd.w / 2 + len / 2, s1: dd.c + dd.w / 2 + len / 2, y0: 0, y1: dd.h });
    for (const ww of plan.windows) if (ww.wall === wallId) o.push({ s0: ww.c - ww.w / 2 + len / 2, s1: ww.c + ww.w / 2 + len / 2, y0: ww.sill + fy(ww.floor), y1: ww.sill + ww.h + fy(ww.floor) });
    return o;
  };
  for (const id of [0, 1, 2, 3] as const) {
    const front = id < 2, len = front ? w : d - 2 * t, hh = front ? top : h;
    for (const [s0, s1, y0, y1] of wallPieces(len, hh, openingsOf(id))) {
      const a0 = s0 - len / 2, a1 = s1 - len / 2;
      if (plan.kind === 'barn') for (let x = a0 + 0.15; x < a1 - 0.3; x += 2.2) {                  // board and batten: a narrow strip over every seam, 2.2 cells apart
        if (id === 0) trim.box(x, y0, d / 2, x + 0.26, y1, d / 2 + 0.08); else if (id === 1) trim.box(x, y0, -d / 2 - 0.08, x + 0.26, y1, -d / 2);
        else if (id === 2) trim.box(-w / 2 - 0.08, y0, x, -w / 2, y1, x + 0.26); else trim.box(w / 2, y0, x, w / 2 + 0.08, y1, x + 0.26);
      }
      if (y0 < 0.01) {                                                // a skirting board along the foot of the inside of every wall piece that reaches the floor
        const sk = 0.07, sh = 0.5;
        if (id === 0) trim.box(a0, 0, d / 2 - t - sk, a1, sh, d / 2 - t); else if (id === 1) trim.box(a0, 0, -d / 2 + t, a1, sh, -d / 2 + t + sk);
        else if (id === 2) trim.box(-w / 2 + t, 0, a0, -w / 2 + t + sk, sh, a1); else trim.box(w / 2 - t - sk, 0, a0, w / 2 - t, sh, a1);
      }
      if (id === 0) addSolid({ x0: a0, y0, z0: d / 2 - t, x1: a1, y1, z1: d / 2 }, plan.kind === 'barn' ? boards : wall, true, [0, 0, -1]);
      else if (id === 1) addSolid({ x0: a0, y0, z0: -d / 2, x1: a1, y1, z1: -d / 2 + t }, plan.kind === 'barn' ? boards : wall, true, [0, 0, 1]);
      else if (id === 2) addSolid({ x0: -w / 2, y0, z0: a0, x1: -w / 2 + t, y1, z1: a1 }, plan.kind === 'barn' ? boards : wall, true, [1, 0, 0]);
      else addSolid({ x0: w / 2 - t, y0, z0: a0, x1: w / 2, y1, z1: a1 }, plan.kind === 'barn' ? boards : wall, true, [-1, 0, 0]);
    }
  }
  // gable ends: triangles above the side walls
  if (rise > 0) for (const sx of [-1, 1]) { const x = sx * w / 2; wall.tri([x, h, -d / 2], [x, h, d / 2], [x, h + rise, 0], [sx, 0, 0]); inner.tri([x - sx * t, h, d / 2], [x - sx * t, h, -d / 2], [x - sx * t, h + rise, 0], [-sx, 0, 0]); }

  // ---- floors, the foundation, the ceiling and the roof
  floor.box(ix0, -0.4, iz0, ix1, 0, iz1);
  wall.color([150, 148, 142]);                                       // a concrete foundation reaching deep into the ground, a little wider than the walls
  wall.box(-w / 2 - 0.5, -3, -d / 2 - 0.5, w / 2 + 0.5, -0.04, d / 2 + 0.5);                       // its top sits just under the floor: no shared plane, no flicker
  wall.color(plan.wallColor);
  const st = plan.stair;
  for (let k = 1; k < floors; k++) {                                 // an upper floor: a slab, with a stairwell where the stair arrives
    const y = fy(k), slabs: Box[] = [];
    if (st) {
      const hz0 = st.zTop, hz1 = st.zBot - 2.6;                        // the hole starts above the fourth step, where there is head room
      slabs.push({ x0: st.x1, y0: y - 0.4, z0: iz0, x1: ix1, y1: y, z1: iz1 }, { x0: ix0, y0: y - 0.4, z0: iz0, x1: st.x1, y1: y, z1: hz0 }, { x0: ix0, y0: y - 0.4, z0: hz1, x1: st.x1, y1: y, z1: iz1 });
      // a railing along the open side of the stairwell
      const rl = { x0: st.x1, y0: y, z0: hz0, x1: st.x1 + 0.25, y1: y + 2.4, z1: hz1 };
      trim.box(rl.x0, rl.y0, rl.z0, rl.x1, rl.y1, rl.z1); solids.push(rl);
    } else slabs.push({ x0: ix0, y0: y - 0.4, z0: iz0, x1: ix1, y1: y, z1: iz1 });
    for (const s of slabs) { floor.boxSplit(s.x0, s.y0, s.z0, s.x1, s.y1, s.z1, inner, [0, -1, 0]); solids.push(s); }          // the underside is the ceiling of the room below: limewash, not floorboards
  }
  inner.box(ix0, h - 0.3, iz0, ix1, h, iz1);                         // the ceiling
  for (let k = 0; k < floors; k++) {                                 // ceiling beams: dark timbers across the width, every 8 cells, on the top floor and under each upper floor
    const by = k === floors - 1 ? h - 0.3 : fy(k + 1) - 0.4, n = Math.max(2, Math.round((ix1 - ix0) / 8));
    for (let i = 0; i < n; i++) { const x = ix0 + (i + 0.5) * (ix1 - ix0) / n; furn.box(x - 0.3, by - 0.45, iz0, x + 0.3, by, iz1); }
  }
  const ov = 1.1;
  if (rise > 0) {
    const e = d / 2 + ov, x0 = -w / 2 - ov, x1 = w / 2 + ov, thick = 0.5, yE = h - 0.6, yR = h + rise;
    for (const s of [1, -1]) {                                        // two slopes: top surface, underside, and the edge
      const top0 = [x0, yE + thick, s * e], top1 = [x1, yE + thick, s * e], rt0 = [x0, yR + thick, 0], rt1 = [x1, yR + thick, 0];
      const bt0 = [x0, yE, s * e], bt1 = [x1, yE, s * e], rb0 = [x0, yR, 0], rb1 = [x1, yR, 0];
      const sl = Math.hypot(e, yR - yE), nrm = [0, e / sl, s * (yR - yE) / sl];
      roof.quad(top0, top1, rt1, rt0, nrm);
      roof.quad(bt0, rb0, rb1, bt1, [0, -nrm[1], -nrm[2]]);
      roof.quad(bt0, bt1, top1, top0, [0, 0, s]);                    // the eave edge
    }
    roof.box(x0 - 0.1, yR + thick - 0.15, -0.5, x1 + 0.1, yR + thick + 0.35, 0.5);                  // the ridge cap
    for (const s of [1, -1]) trim.box(x0, yE - 0.1, s > 0 ? e - 0.02 : -e - 0.28, x1, yE + thick + 0.1, s > 0 ? e + 0.28 : -e + 0.02);       // the fascia board along each eave
    roof.quad([x0, yR, 0], [x0, yR + 0.5, 0], [x0, yE + 0.5, e], [x0, yE, e], [-1, 0, 0]);
    roof.quad([x0, yR, 0], [x0, yE, -e], [x0, yE + 0.5, -e], [x0, yR + 0.5, 0], [-1, 0, 0]);
    roof.quad([x1, yR, 0], [x1, yE, e], [x1, yE + 0.5, e], [x1, yR + 0.5, 0], [1, 0, 0]);
    roof.quad([x1, yR, 0], [x1, yR + 0.5, 0], [x1, yE + 0.5, -e], [x1, yE, -e], [1, 0, 0]);
  } else {
    roof.box(-w / 2 - 0.6, h, -d / 2 - 0.6, w / 2 + 0.6, h + 0.6, d / 2 + 0.6);
    trim.box(-w / 2 - 0.6, h + 0.6, -d / 2 - 0.6, w / 2 + 0.6, h + 1.3, -d / 2 - 0.2); trim.box(-w / 2 - 0.6, h + 0.6, d / 2 + 0.2, w / 2 + 0.6, h + 1.3, d / 2 + 0.6);
    trim.box(-w / 2 - 0.6, h + 0.6, -d / 2 - 0.2, -w / 2 - 0.2, h + 1.3, d / 2 + 0.2); trim.box(w / 2 + 0.2, h + 0.6, -d / 2 - 0.2, w / 2 + 0.6, h + 1.3, d / 2 + 0.2);
  }
  if (plan.kind === 'house' && rise > 0) {                           // a stone chimney against the right gable
    const cx0 = w / 2 + 0.1, cx1 = w / 2 + 2.3, cz0 = -1.5, cz1 = 1.5, ct = h + rise + 2.2;
    wall.color([140, 134, 126]); wall.box(cx0, -0.4, cz0, cx1, ct, cz1); wall.box(cx0 - 0.15, ct - 0.1, cz0 - 0.15, cx1 + 0.15, ct + 0.45, cz1 + 0.15); wall.color(plan.wallColor);
    const cb = { x0: cx0, y0: 0, z0: cz0, x1: cx1, y1: ct, z1: cz1 }; solids.push(cb); shell.push(cb);
  }
  // corner boards (and a band between floors)
  for (const [x, z] of [[-w / 2, -d / 2], [w / 2 - 0.5, -d / 2], [-w / 2, d / 2 - 0.5], [w / 2 - 0.5, d / 2 - 0.5]]) trim.box(x - 0.06, 0, z - 0.06, x + 0.56, top, z + 0.56);
  for (let k = 1; k < floors; k++) { const y = fy(k) - 0.5; trim.box(-w / 2 - 0.12, y, d / 2 - 0.1, w / 2 + 0.12, y + 0.5, d / 2 + 0.12); trim.box(-w / 2 - 0.12, y, -d / 2 - 0.12, w / 2 + 0.12, y + 0.5, -d / 2 + 0.1); }

  // ---- interior walls with doorways, on every floor
  for (let k = 0; k < floors; k++) for (const p of plan.partitions) {
    const len = p.to - p.from, pt = 0.5, y0f = fy(k), hp = k < floors - 1 ? 5.6 : 5.3;
    const o = [{ s0: p.door - p.doorW / 2 - p.from, s1: p.door + p.doorW / 2 - p.from, y0: 0, y1: 4.6 }];
    for (const [s0, s1, y0, y1] of wallPieces(len, hp, o)) {
      const a0 = p.from + s0, a1 = p.from + s1;
      if (y0 < 0.01) for (const sd of [-1, 1]) { const o0 = sd < 0 ? p.at - pt / 2 - 0.07 : p.at + pt / 2, o1 = o0 + 0.07; if (p.axis === 'x') trim.box(a0, y0f, o0, a1, y0f + 0.5, o1); else trim.box(o0, y0f, a0, o1, y0f + 0.5, a1); }
      if (p.axis === 'x') addSolid({ x0: a0, y0: y0f + y0, z0: p.at - pt / 2, x1: a1, y1: y0f + y1, z1: p.at + pt / 2 }, inner);
      else addSolid({ x0: p.at - pt / 2, y0: y0f + y0, z0: a0, x1: p.at + pt / 2, y1: y0f + y1, z1: a1 }, inner);
    }
    const e0 = p.door - p.doorW / 2, e1 = p.door + p.doorW / 2, jl = 0.07, hy = y0f + 4.6;                       // jambs reach into the opening a little: no shared plane with the wall
    if (p.axis === 'x') { trim.box(e0 - 0.25, y0f, p.at - 0.4, e0 + jl, hy, p.at + 0.4); trim.box(e1 - jl, y0f, p.at - 0.4, e1 + 0.25, hy, p.at + 0.4); trim.box(e0 - 0.25, hy - jl, p.at - 0.4, e1 + 0.25, hy + 0.3, p.at + 0.4); }
    else { trim.box(p.at - 0.4, y0f, e0 - 0.25, p.at + 0.4, hy, e0 + jl); trim.box(p.at - 0.4, y0f, e1 - jl, p.at + 0.4, hy, e1 + 0.25); trim.box(p.at - 0.4, hy - jl, e0 - 0.25, p.at + 0.4, hy + 0.3, e1 + 0.25); }
  }

  // ---- the stair: treads, a side wall and a hand rail
  if (st) {
    const run = (st.zBot - st.zTop) / st.steps, rise1 = storey / st.steps;
    for (let k = 0; k < st.steps; k++) {
      const z1 = st.zBot - k * run, z0 = z1 - run;
      floor.box(st.x0, 0, z0, st.x1, (k + 1) * rise1, z1);
      trim.box(st.x1, 0, z0, st.x1 + 0.25, (k + 1) * rise1 + 2.2, z1);                     // the open side: a stringer wall with a rail on top
      if (k >= 1) solids.push({ x0: st.x1, y0: 0, z0, x1: st.x1 + 0.25, y1: (k + 1) * rise1 + 2.2, z1 });
    }
  }

  // ---- windows: frame, sill, glass
  for (const ww of plan.windows) {
    const y0 = ww.sill + fy(ww.floor), y1 = y0 + ww.h, c0 = ww.c - ww.w / 2, c1 = ww.c + ww.w / 2, f = 0.28;
    const place = (a0: number, a1: number, b0: number, b1: number, batch: Batch) => {
      if (ww.wall === 0) batch.box(a0, b0, d / 2 - t - 0.12, a1, b1, d / 2 + 0.14);
      else if (ww.wall === 1) batch.box(a0, b0, -d / 2 - 0.14, a1, b1, -d / 2 + t + 0.12);
      else if (ww.wall === 2) batch.box(-w / 2 - 0.14, b0, a0, -w / 2 + t + 0.12, b1, a1);
      else batch.box(w / 2 - t - 0.12, b0, a0, w / 2 + 0.14, b1, a1);
    };
    place(c0 - f, c1 + f, y0 - f, y0 + 0.07, trim); place(c0 - f, c1 + f, y1 - 0.07, y1 + f, trim); place(c0 - f, c0 + 0.07, y0, y1, trim); place(c1 - 0.07, c1 + f, y0, y1, trim);
    place((c0 + c1) / 2 - 0.1, (c0 + c1) / 2 + 0.1, y0, y1, trim);          // the mullion
    const pane = (a0: number, a1: number, b0: number, b1: number) => {
      if (ww.wall === 0) glass.box(a0, b0, d / 2 - t * 0.55, a1, b1, d / 2 - t * 0.45);
      else if (ww.wall === 1) glass.box(a0, b0, -d / 2 + t * 0.45, a1, b1, -d / 2 + t * 0.55);
      else if (ww.wall === 2) glass.box(-w / 2 + t * 0.45, b0, a0, -w / 2 + t * 0.55, b1, a1);
      else glass.box(w / 2 - t * 0.55, b0, a0, w / 2 - t * 0.45, b1, a1);
    };
    pane(c0, c1, y0, y1);
    if (plan.kind !== 'barn') {
      // a box placed against this window's wall, `o0..o1` cells OUT from the wall's outer face (negative = inside the room)
      const out = (a0: number, a1: number, b0: number, b1: number, batch: Batch, o0: number, o1: number) => {
        if (ww.wall === 0) batch.box(a0, b0, d / 2 + o0, a1, b1, d / 2 + o1); else if (ww.wall === 1) batch.box(a0, b0, -d / 2 - o1, a1, b1, -d / 2 - o0);
        else if (ww.wall === 2) batch.box(-w / 2 - o1, b0, a0, -w / 2 - o0, b1, a1); else batch.box(w / 2 + o0, b0, a0, w / 2 + o1, b1, a1);
      };
      const sc = SHUTTERS[Math.floor(hash(plan.seed, 5) * SHUTTERS.length)], sw = (c1 - c0) * 0.5 * 0.92;
      furn.color(sc);                                                                // shutters: a painted board on each side, with a batten across
      for (const sd of [-1, 1]) {
        const a0 = sd < 0 ? c0 - f - sw : c1 + f, a1 = a0 + sw;
        out(a0, a1, y0 - f, y1 + f, furn, 0, 0.1);
        for (const yb of [y0 + 0.4, y1 - 0.4]) out(a0 + 0.04, a1 - 0.04, yb, yb + 0.18, furn, 0.1, 0.16);
      }
      furn.color([130, 92, 60]);
      const cc = CURTAINS[Math.floor(hash(plan.seed, 9 + ww.floor) * CURTAINS.length)];       // curtains inside, gathered at the sides, on a rod
      cloth.color(cc);
      for (const sd of [-1, 1]) out(sd < 0 ? c0 - f * 0.6 : c1 - 0.55, sd < 0 ? c0 + 0.55 : c1 + f * 0.6, y0 - 0.5, y1 + 0.4, cloth, -t - 0.3, -t - 0.1);
      cloth.color([160, 80, 70]);
      out(c0 - f, c1 + f, y1 + 0.3, y1 + 0.38, furn, -t - 0.36, -t - 0.28);
    }
  }
  if (plan.kind === 'barn') {                                                      // a hayloft hatch above the big door: a dark leaf in a pale frame with a cross brace
    const hx = 1.8, hy0 = 7.55, hy1 = 9.2, zf = d / 2;
    trim.color([236, 228, 214]); trim.box(-hx - 0.3, hy0 - 0.3, zf, hx + 0.3, hy1 + 0.3, zf + 0.12);
    furn.color([58, 40, 30]); furn.box(-hx, hy0, zf + 0.1, hx, hy1, zf + 0.2); furn.color([130, 92, 60]);
    trim.box(-hx, hy0, zf + 0.2, hx, hy0 + 0.18, zf + 0.26); trim.box(-hx, hy1 - 0.18, zf + 0.2, hx, hy1, zf + 0.26); trim.box(-0.09, hy0, zf + 0.2, 0.09, hy1, zf + 0.26);
    trim.color(plan.trimColor);
  }
  for (const dd of plan.doors) {                                                    // a stone stoop in front of each door (two steps; it is only for looking at, nothing blocks on it)
    if (plan.kind === 'barn' || dd.wall > 1) continue;
    const s = dd.wall === 0 ? 1 : -1, ez = s * d / 2;
    wall.color([150, 146, 138]);
    for (const [o0, o1, hh] of [[0, 1.0, 0.24], [1.0, 1.7, 0.12]] as [number, number, number][]) { const za = ez + s * o0, zb = ez + s * o1; wall.box(dd.c - dd.w / 2 - 0.5, -0.4, Math.min(za, zb), dd.c + dd.w / 2 + 0.5, hh, Math.max(za, zb)); }
    wall.color(plan.wallColor);
  }

  // ---- doors: a casing with a cornice and a threshold, and a hinged leaf: a six-panel oak door with a frosted transom, a deadbolt and a lever handle (a barn gets planks and a brace)
  const doors: DoorModel[] = [];
  for (const dd of plan.doors) {
    const barn = dd.w > 5, zc = dd.wall === 0 ? d / 2 - t / 2 : -d / 2 + t / 2, zA = dd.wall === 0 ? d / 2 - t - 0.06 : -d / 2 - 0.06, zB = dd.wall === 0 ? d / 2 + 0.06 : -d / 2 + t + 0.06, e0 = dd.c - dd.w / 2, e1 = dd.c + dd.w / 2, jl = 0.07;
    const casing = barn ? plan.trimColor : plan.trimColor;
    void casing;
    trim.box(e0 - 0.4, 0, zA - 0.04, e0 + jl, dd.h + 0.12, zB + 0.04); trim.box(e1 - jl, 0, zA - 0.04, e1 + 0.4, dd.h + 0.12, zB + 0.04);            // the casing, proud of the wall on both faces
    trim.box(e0 - 0.4, dd.h - jl, zA - 0.04, e1 + 0.4, dd.h + 0.35, zB + 0.04);
    trim.box(e0 - 0.55, dd.h + 0.35, zA - 0.1, e1 + 0.55, dd.h + 0.55, zB + 0.1);                                                                      // a little cornice
    trim.box(e0 + jl - 0.02, 0, zA, e1 - jl + 0.02, 0.14, zB);                                                                                        // the threshold
    const leafW = dd.w - 2 * jl - 0.06, th = barn ? 0.4 : 0.36, y0 = 0.14, y1 = dd.h - jl - 0.02, sgn = dd.wall === 0 ? 1 : -1, leaf: Box = { x0: 0, y0, z0: -th / 2, x1: leafW, y1, z1: th / 2 }, lb = new Batch();
    const H = y1 - y0;
    if (barn) {
      lb.color([132, 50, 40]); lb.box(0, y0, -th / 2, leafW, y1, th / 2);
      lb.color([96, 34, 28]); for (let k = 1; k < 9; k++) for (const sd of [1, -1]) lb.box(leafW * k / 9 - 0.03, y0, sd > 0 ? th / 2 : -th / 2 - 0.02, leafW * k / 9 + 0.03, y1, sd > 0 ? th / 2 + 0.02 : -th / 2);   // plank joints
      lb.color([236, 232, 222]); for (const sd of [1, -1]) { const z = sd > 0 ? th / 2 : -th / 2 - 0.08; lb.box(0, y0, z, leafW, y0 + 0.5, z + 0.08); lb.box(0, y1 - 0.5, z, leafW, y1, z + 0.08); lb.box(0, y0 + H / 2 - 0.25, z, leafW, y0 + H / 2 + 0.25, z + 0.08); lb.beam([0.2, y0 + 0.3, sd > 0 ? th / 2 + 0.05 : -th / 2 - 0.05], [leafW - 0.2, y1 - 0.3, sd > 0 ? th / 2 + 0.05 : -th / 2 - 0.05], 0.36, 0.08); }   // rails and a diagonal brace
      lb.color([30, 30, 34]); for (const sd of [1, -1]) lb.box(leafW - 0.75, y0 + H / 2 - 0.1, sd > 0 ? th / 2 + 0.08 : -th / 2 - 0.2, leafW - 0.35, y0 + H / 2 + 0.1, sd > 0 ? th / 2 + 0.2 : -th / 2 - 0.08);   // a bar handle
    } else {
      const OAK: [number, number, number] = [158, 104, 56], FRAME: [number, number, number] = [150, 98, 52], PANEL: [number, number, number] = [138, 90, 48], MOULD: [number, number, number] = [166, 112, 62];
      lb.color(OAK); lb.box(0, y0, -th / 2, leafW, y1, th / 2);
      const st = 0.46, rb = 0.6, yMid = y0 + H * 0.46, tr0 = y1 - 1.25, tr1 = y1 - rb;                                                               // stile width, rail height, middle rail, transom band
      for (const sd of [1, -1]) {
        const z0 = sd > 0 ? th / 2 : -th / 2, z1 = z0 + sd * 0.05, zr = (a: number, b2: number) => [Math.min(a, b2), Math.max(a, b2)];
        const [za, zb] = zr(z0, z1);
        lb.color(FRAME);                                                                                                                              // stiles and rails stand proud
        void za; void zb;                                                                                                                            // the rails and stiles are the flat slab; the PANELS stand proud (raised-panel door), which keeps the screen-space occlusion thin
        const cw = (leafW - 2 * st - 0.3) / 2;                                                                                                       // the four recessed panels, each with a bevelled moulding
        const rows: [number, number][] = [[yMid + 0.26 + 0.12, tr0 - 0.2 - 0.12], [y0 + 0.55 + 0.12, yMid - 0.26 - 0.12]];
        for (const [ya, yb] of rows) for (let c = 0; c < 2; c++) {
          const xa = st + 0.04 + c * (cw + 0.22), xb = xa + cw;
          lb.color(PANEL); lb.box(xa, ya, sd > 0 ? th / 2 : -th / 2 - 0.05, xb, yb, sd > 0 ? th / 2 + 0.05 : -th / 2);
          lb.color(MOULD); const m = 0.07, zm0 = sd > 0 ? th / 2 + 0.03 : -th / 2 - 0.08, zm1 = sd > 0 ? th / 2 + 0.08 : -th / 2 - 0.03;
          lb.box(xa, ya, zm0, xb, ya + m, zm1); lb.box(xa, yb - m, zm0, xb, yb, zm1); lb.box(xa, ya, zm0, xa + m, yb, zm1); lb.box(xb - m, ya, zm0, xb, yb, zm1);
        }
        lb.color([206, 222, 228]); lb.box(st + 0.08, tr0 + 0.06, sd > 0 ? th / 2 : -th / 2 - 0.03, leafW - st - 0.08, tr1 - 0.06, sd > 0 ? th / 2 + 0.03 : -th / 2);   // the frosted transom
        lb.color(MOULD); { const g0 = sd > 0 ? th / 2 : -th / 2 - 0.06, g1 = sd > 0 ? th / 2 + 0.06 : -th / 2, xa = st + 0.04, xb = leafW - st - 0.04, ya = tr0 + 0.02, yb = tr1 - 0.02; lb.box(xa, ya, g0, xb, ya + 0.08, g1); lb.box(xa, yb - 0.08, g0, xb, yb, g1); lb.box(xa, ya, g0, xa + 0.08, yb, g1); lb.box(xb - 0.08, ya, g0, xb, yb, g1); }
        lb.color([28, 28, 32]);                                                                                                                       // a deadbolt, and a lever handle on a plate
        const hz0 = sd > 0 ? th / 2 + 0.05 : -th / 2 - 0.05, hx = leafW - 0.36, hs = sd > 0 ? 1 : -1;
        lb.box(hx - 0.14, yMid + 0.55, Math.min(hz0, hz0 + hs * 0.1), hx + 0.14, yMid + 0.83, Math.max(hz0, hz0 + hs * 0.1));
        lb.box(hx - 0.11, yMid - 0.1, Math.min(hz0, hz0 + hs * 0.06), hx + 0.11, yMid + 0.38, Math.max(hz0, hz0 + hs * 0.06));
        lb.beam([hx, yMid + 0.1, hz0 + hs * 0.06], [hx, yMid + 0.1, hz0 + hs * 0.34], 0.1, 0.1); lb.beam([hx, yMid + 0.1, hz0 + hs * 0.34], [hx - 0.55, yMid + 0.1, hz0 + hs * 0.34], 0.08, 0.1);
      }
    }
    doors.push({ geometry: lb.data(), pivot: [e0 + jl + 0.03, 0, zc], leaf, open: sgn * 1.75, wall: dd.wall, at: [dd.c, 0, dd.wall === 0 ? d / 2 : -d / 2] });
  }

  // ---- rooms and furniture, floor by floor. Everything is PLACED: it never blocks a door, a doorway, the stair or the stairwell, tall things keep away from windows, and
  // nothing overlaps. Big pieces are solid (a walker bumps into them); chairs and crates are loose items with their own geometry and mass.
  const lights: [number, number, number][] = [];
  const px = plan.partitions.find((p) => p.axis === 'x'), pz = plan.partitions.find((p) => p.axis === 'z');
  const rooms: { x0: number; x1: number; z0: number; z1: number }[] = [];
  if (px) { rooms.push({ x0: ix0, x1: ix1, z0: px.at + 0.3, z1: iz1 }); if (pz) { rooms.push({ x0: ix0, x1: pz.at - 0.3, z0: iz0, z1: px.at - 0.3 }); rooms.push({ x0: pz.at + 0.3, x1: ix1, z0: iz0, z1: px.at - 0.3 }); } else rooms.push({ x0: ix0, x1: ix1, z0: iz0, z1: px.at - 0.3 }); }
  else rooms.push({ x0: ix0, x1: ix1, z0: iz0, z1: iz1 });
  const items: ItemModel[] = [], furniture: Box[] = [], metalB = new Batch(), bookB = new Batch();
  const fst = furnitureStyle(r(), r(), r());
  type Rect = { x0: number; x1: number; z0: number; z1: number };
  const placed: { fl: number; r: Rect }[] = [];
  const noGo = (fl: number): { r: Rect; all: boolean }[] => {
    const out: { r: Rect; all: boolean }[] = [];
    if (fl === 0) for (const dd of plan.doors) out.push({ all: true, r: dd.wall === 0 ? { x0: dd.c - dd.w / 2 - 1, x1: dd.c + dd.w / 2 + 1, z0: d / 2 - t - 4.5, z1: d / 2 } : { x0: dd.c - dd.w / 2 - 1, x1: dd.c + dd.w / 2 + 1, z0: -d / 2, z1: -d / 2 + t + 4.5 } });
    for (const p of plan.partitions) out.push({ all: true, r: p.axis === 'x' ? { x0: p.door - p.doorW / 2 - 1.2, x1: p.door + p.doorW / 2 + 1.2, z0: p.at - 2.6, z1: p.at + 2.6 } : { x0: p.at - 2.6, x1: p.at + 2.6, z0: p.door - p.doorW / 2 - 1.2, z1: p.door + p.doorW / 2 + 1.2 } });
    if (st) out.push({ all: true, r: { x0: ix0 - 0.5, x1: st.x1 + 1.0, z0: st.zTop - 1.2, z1: st.zBot + 3.4 } });
    for (const ww of plan.windows) if (ww.floor === fl) {
      const c0 = ww.c - ww.w / 2 - 0.6, c1 = ww.c + ww.w / 2 + 0.6;
      out.push({ all: false, r: ww.wall === 0 ? { x0: c0, x1: c1, z0: iz1 - 2.4, z1: iz1 } : ww.wall === 1 ? { x0: c0, x1: c1, z0: iz0, z1: iz0 + 2.4 } : ww.wall === 2 ? { x0: ix0, x1: ix0 + 2.4, z0: c0, z1: c1 } : { x0: ix1 - 2.4, x1: ix1, z0: c0, z1: c1 } });
    }
    return out;
  };
  const hits = (a: Rect, b: Rect, m = 0) => a.x0 < b.x1 + m && a.x1 > b.x0 - m && a.z0 < b.z1 + m && a.z1 > b.z0 - m;
  interface Spot { rc: Rect; cx: number; cz: number; rot: number }
  /** A spot for a fw x fd piece (front +z): against one of the four walls with its front into the room, or free standing; clear of doors, doorways, the stair, windows (for tall pieces) and what is there. */
  const spot = (fl: number, room: Rect, fw: number, fd: number, tall: boolean, free = false): Spot | null => {
    const zones = noGo(fl).filter((z) => z.all || tall);
    for (let tries = 0; tries < 120; tries++) {
      const side = free ? 4 : Math.floor(r() * 4), turn = side >= 2 && side < 4, sx = turn ? fd : fw, sz = turn ? fw : fd;
      let cx = lerp(room.x0 + sx / 2 + 0.3, room.x1 - sx / 2 - 0.3, r()), cz = lerp(room.z0 + sz / 2 + 0.3, room.z1 - sz / 2 - 0.3, r());
      if (side === 0) cz = room.z1 - sz / 2 - 0.12; else if (side === 1) cz = room.z0 + sz / 2 + 0.12; else if (side === 2) cx = room.x0 + sx / 2 + 0.12; else if (side === 3) cx = room.x1 - sx / 2 - 0.12;
      if (cx - sx / 2 < room.x0 + 0.1 || cx + sx / 2 > room.x1 - 0.1 || cz - sz / 2 < room.z0 + 0.1 || cz + sz / 2 > room.z1 - 0.1) continue;
      const rc: Rect = { x0: cx - sx / 2, x1: cx + sx / 2, z0: cz - sz / 2, z1: cz + sz / 2 };
      if (zones.some((z) => hits(rc, z.r)) || placed.some((p) => p.fl === fl && hits(rc, p.r, 0.35))) continue;
      return { rc, cx, cz, rot: side === 0 ? Math.PI : side === 1 ? 0 : side === 2 ? Math.PI / 2 : side === 3 ? -Math.PI / 2 : r() < 0.5 ? 0 : Math.PI };
    }
    return null;
  };
  const drawAt = (b: FurnitureBuild, x: number, y: number, z: number, rot: number) => {
    const w2 = new Batch(), c2 = new Batch(), m2 = new Batch(), k2 = new Batch();
    b.draw(w2, c2, m2, k2);
    furn.append(w2, x, y, z, rot); cloth.append(c2, x, y, z, rot); metalB.append(m2, x, y, z, rot); bookB.append(k2, x, y, z, rot);
  };
  const footprint = (b: FurnitureBuild, cx: number, cz: number, rot: number): Rect => { const turn = Math.abs(Math.sin(rot)) > 0.5, sx = turn ? b.d : b.w, sz = turn ? b.w : b.d; return { x0: cx - sx / 2, x1: cx + sx / 2, z0: cz - sz / 2, z1: cz + sz / 2 }; };
  const addSolidRect = (fl: number, rc: Rect, h: number) => { const bx = { x0: rc.x0, y0: fy(fl), z0: rc.z0, x1: rc.x1, y1: fy(fl) + h, z1: rc.z1 }; solids.push(bx); furniture.push(bx); placed.push({ fl, r: rc }); };
  /** Place a piece of furniture; `tall` pieces keep away from windows (default: taller than the sill allows). */
  const put = (fl: number, room: Rect, b: FurnitureBuild, free = false, tall = b.h > 1.9): Spot | null => {
    const sp = spot(fl, room, b.w, b.d, tall, free);
    if (!sp) return null;
    drawAt(b, sp.cx, fy(fl), sp.cz, sp.rot); addSolidRect(fl, sp.rc, b.h);
    return sp;
  };
  /** A loose chair at (cx, cz) facing `rot` (a rigid body in the world). */
  const putChair = (fl: number, room: Rect, cx: number, cz: number, rot: number) => {
    const b = chair(fst), rc = footprint(b, cx, cz, rot);
    if (rc.x0 < room.x0 || rc.x1 > room.x1 || rc.z0 < room.z0 || rc.z1 > room.z1) return;
    if (noGo(fl).some((z) => z.all && hits(rc, z.r)) || placed.some((p) => p.fl === fl && hits(rc, p.r, 0.05))) return;
    const w2 = new Batch(), c2 = new Batch(), m2 = new Batch(); b.draw(w2, c2, m2);
    const g = new Batch(), cg = new Batch(); g.append(w2, 0, -b.h / 2, 0, 0); cg.append(c2, 0, -b.h / 2, 0, 0);
    items.push({ kind: 'chair', at: [cx, fy(fl) + b.h / 2 + 0.02, cz], half: [b.w / 2, b.h / 2, b.d / 2], mass: 3, rot, geometry: g.data(), cloth: cg.data() });
    furniture.push({ x0: rc.x0, y0: fy(fl), z0: rc.z0, x1: rc.x1, y1: fy(fl) + b.h, z1: rc.z1 }); placed.push({ fl, r: rc });
  };
  const dine = (fl: number, room: Rect, tb: FurnitureBuild, chairs: number) => {
    const sp = put(fl, room, tb, true, false); if (!sp) return;
    const sw = Math.abs(Math.sin(sp.rot)) > 0.5 ? tb.d : tb.w, hw = sw / 2 - 0.6;
    for (let i = 0; i < chairs; i++) { const sd = i % 2 ? 1 : -1, off = chairs > 2 ? (i < 2 ? -hw * 0.5 : hw * 0.5) : 0; putChair(fl, room, sp.cx + off, sp.cz + sd * ((Math.abs(Math.sin(sp.rot)) > 0.5 ? tb.w : tb.d) / 2 + 0.55), sd > 0 ? Math.PI : 0); }
  };
  for (let fl = 0; fl < floors; fl++) rooms.forEach((rm, k) => {
    const y = fy(fl), cx = (rm.x0 + rm.x1) / 2, cz = (rm.z0 + rm.z1) / 2;
    lights.push([cx, y + (fl < floors - 1 ? 5.6 : 5.3) - 0.9, cz]);
    if (plan.kind === 'barn') {
      for (let i = 0; i < 4; i++) { const sp = spot(fl, rm, 4.4, 2.4, false); if (sp) { cloth.color([196, 168, 84]); cloth.box(sp.rc.x0, y, sp.rc.z0, sp.rc.x1, y + 2.4, sp.rc.z1); cloth.color([168, 140, 64]); cloth.box(sp.rc.x0, y + 2.4, sp.rc.z0 + 0.3, sp.rc.x1, y + (i % 2 ? 4.4 : 2.4), sp.rc.z1 - 0.3); addSolidRect(fl, sp.rc, i % 2 ? 4.4 : 2.4); } }
      for (let i = 0; i < 4; i++) { const sp = spot(fl, rm, 2.2, 2.2, true); if (sp) { const g = new Batch().color([140, 104, 68]); g.box(-1.1, -1.1, -1.1, 1.1, 1.1, 1.1); g.color([100, 70, 44]); g.box(-1.1, 0.2, -1.12, 1.1, 0.45, 1.12); g.box(-1.12, -0.45, -1.1, 1.12, -0.2, 1.1); items.push({ kind: 'crate', at: [sp.cx, y + 1.12, sp.cz], half: [1.1, 1.1, 1.1], mass: 6, rot: 0, geometry: g.data() }); furniture.push({ x0: sp.rc.x0, y0: y, z0: sp.rc.z0, x1: sp.rc.x1, y1: y + 2.2, z1: sp.rc.z1 }); placed.push({ fl, r: sp.rc }); } }
      return;
    }
    if (plan.kind === 'shed') {
      put(fl, rm, bookshelf(fst, plan.seed)); put(fl, rm, counter(fst, 4.6));
      for (let i = 0; i < 3; i++) { const sp = spot(fl, rm, 2, 2, true); if (sp) { const g = new Batch().color([140, 104, 68]); g.box(-1, -1, -1, 1, 1, 1); g.color([100, 70, 44]); g.box(-1, 0.15, -1.02, 1, 0.4, 1.02); g.box(-1.02, -0.4, -1, 1.02, -0.15, 1); items.push({ kind: 'crate', at: [sp.cx, y + 1.02, sp.cz], half: [1, 1, 1], mass: 5, rot: 0, geometry: g.data() }); furniture.push({ x0: sp.rc.x0, y0: y, z0: sp.rc.z0, x1: sp.rc.x1, y1: y + 2, z1: sp.rc.z1 }); placed.push({ fl, r: sp.rc }); } }
      return;
    }
    const living = fl === 0 && k === 0;
    if (living) {                                                                                                      // a dining table with four chairs, a sofa and an armchair, a bookshelf, a rug
      dine(fl, rm, diningTable(fst), 4);
      put(fl, rm, sofa(fst)); put(fl, rm, armchair(fst)); put(fl, rm, bookshelf(fst, plan.seed + 3));
      const rg = spot(fl, rm, 7, 5, false, true); if (rg) { cloth.color(fst.cloth2); cloth.box(rg.rc.x0, y, rg.rc.z0, rg.rc.x1, y + 0.06, rg.rc.z1); cloth.color(fst.cloth); cloth.box(rg.rc.x0 + 0.3, y + 0.06, rg.rc.z0 + 0.3, rg.rc.x1 - 0.3, y + 0.075, rg.rc.z1 - 0.3); }
    } else if (k === 0 || k === 1) {                                                                                   // a bedroom (the front room upstairs too)
      const bd = put(fl, rm, bed(fst));
      if (bd) { const turn = Math.abs(Math.sin(bd.rot)) > 0.5, ox = turn ? 0 : 2.4, oz = turn ? 2.4 : 0; for (const s of [-1, 1]) { const n = nightstand(fst), rc = footprint(n, bd.cx + s * ox, bd.cz + s * oz, bd.rot); if (rc.x0 > rm.x0 && rc.x1 < rm.x1 && rc.z0 > rm.z0 && rc.z1 < rm.z1 && !noGo(fl).some((z) => hits(rc, z.r)) && !placed.some((p) => p.fl === fl && hits(rc, p.r, 0.05))) { drawAt(n, bd.cx + s * ox, y, bd.cz + s * oz, bd.rot); addSolidRect(fl, rc, n.h); } } }
      put(fl, rm, wardrobe(fst)); put(fl, rm, chest(fst)); if (r() < 0.6) put(fl, rm, bookshelf(fst, plan.seed + 7 + k));
    } else {                                                                                                           // a kitchen: a run of cabinets with a sink, a stove, a table with chairs
      put(fl, rm, counter(fst, Math.min(7, Math.max(3.5, rm.x1 - rm.x0 - 7)))); put(fl, rm, stove(fst));
      dine(fl, rm, diningTable(fst, 2.8, 1.7), 2);
    }
  });

  // ---- the yard: a fence round the building that follows the ground, with a gate gap in front, and a few props by the door
  const g = ground ?? (() => 0);
  const post = (x: number, z: number, hgt = 2.9) => { const y = g(x, z); trim.box(x - 0.28, y - 1.2, z - 0.28, x + 0.28, y + hgt, z + 0.28); };
  if (plan.yard) {
    const Y = plan.yard, rails = (a: [number, number], b: [number, number]) => {
      const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4));
      for (let i = 0; i <= n; i++) { const x = lerp(a[0], b[0], i / n), z = lerp(a[1], b[1], i / n); post(x, z); }
      for (let i = 0; i < n; i++) {
        const x0 = lerp(a[0], b[0], i / n), z0 = lerp(a[1], b[1], i / n), x1 = lerp(a[0], b[0], (i + 1) / n), z1 = lerp(a[1], b[1], (i + 1) / n);
        for (const hh of [1.1, 2.1]) furn.beam([x0, g(x0, z0) + hh, z0], [x1, g(x1, z1) + hh, z1], 0.22, 0.34);
      }
      const lo = Math.min(a[0], b[0]) - 0.15, hi = Math.max(a[0], b[0]) + 0.15, zl = Math.min(a[1], b[1]) - 0.15, zh = Math.max(a[1], b[1]) + 0.15;
      const box = { x0: lo, y0: -2, z0: zl, x1: hi, y1: 3, z1: zh };
      solids.push(box); shell.push(box);
    };
    const gx0 = Y.gateC - Y.gateW / 2, gx1 = Y.gateC + Y.gateW / 2;
    rails([-Y.hx, -Y.zB], [Y.hx, -Y.zB]);                                            // back
    rails([-Y.hx, -Y.zB], [-Y.hx, Y.zF]); rails([Y.hx, -Y.zB], [Y.hx, Y.zF]);           // sides
    rails([-Y.hx, Y.zF], [gx0, Y.zF]); rails([gx1, Y.zF], [Y.hx, Y.zF]);               // front, with the gate gap
    // props: a barrel, two crates, a wood pile, a hay bale by the door or the barn
    const bx = (plan.doors[0]?.c ?? 0) + (r() < 0.5 ? -1 : 1) * (plan.doors[0].w / 2 + 2.4), bz = d / 2 + 1.4;
    { const bb2 = new Batch().color([126, 92, 62]); for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; bb2.beam([Math.cos(a) * 0.7, -1.3, Math.sin(a) * 0.7], [Math.cos(a) * 0.7, 1.3, Math.sin(a) * 0.7], 0.55, 0.55); } items.push({ kind: 'barrel', at: [bx, 1.35, bz], half: [1, 1.3, 1], mass: 8, rot: 0, geometry: bb2.data() }); }
    cloth.color([196, 168, 84]); const hx = -w / 2 + 3 + r() * (w - 12), hz = -d / 2 - 2.4; cloth.box(hx - 1.8, 0, hz - 1.2, hx + 1.8, 2.2, hz + 1.2); cloth.box(hx - 1.6, 2.2, hz - 1.0, hx + 1.6, 4.2, hz + 1.0);
    shell.push({ x0: hx - 1.8, y0: 0, z0: hz - 1.2, x1: hx + 1.8, y1: 4.2, z1: hz + 1.2 }); solids.push({ x0: hx - 1.8, y0: 0, z0: hz - 1.2, x1: hx + 1.8, y1: 4.2, z1: hz + 1.2 });
    const wx = w / 2 + 2.6; furn.color([120, 84, 56]); for (let i = 0; i < 4; i++) for (let j = 0; j <= i % 2 + 1; j++) furn.box(wx + i * 0.01, j * 0.9, -d * 0.1 - 2.6, wx + 1.6, j * 0.9 + 0.9, -d * 0.1 + 2.6);
    shell.push({ x0: wx, y0: 0, z0: -d * 0.1 - 2.6, x1: wx + 1.6, y1: 2.7, z1: -d * 0.1 + 2.6 }); solids.push({ x0: wx, y0: 0, z0: -d * 0.1 - 2.6, x1: wx + 1.6, y1: 2.7, z1: -d * 0.1 + 2.6 });
    furn.color([130, 92, 60]);
  }

  return { plan, items, furniture, batches: { metal: metalB.data(), wall: wall.data(), boards: boards.data(), inner: inner.data(), floor: floor.data(), roof: roof.data(), trim: trim.data(), glass: glass.data(), furniture: furn.data(), cloth: cloth.data(), books: bookB.data() }, solids, shell, doors, lights };
}

// ------------------------------------------------------------------------------------------------------------------------------------ the placed building
/**
 * A building standing in the world: the model at (x, y, z) turned by `yaw` about +Y (y is the floor of the ground storey). Holds which doors are open and answers the
 * walker's questions: `floorAt` (the height to stand on: the ground floor, a stair, an upper floor, chosen by where the feet are), `collide` (push a circle out of the walls,
 * closed doors, railings and the fence) and `nearestDoor`.
 */
export class Building {
  readonly model: BuildingModel;
  readonly open: boolean[];
  /** 0..1 how far each door has swung (animated by `update`). */
  readonly swing: number[];
  private cs: number; private sn: number;
  constructor(readonly plan: BuildingPlan, readonly x: number, readonly y: number, readonly z: number, readonly yaw: number, model?: BuildingModel, ground?: (lx: number, lz: number) => number) {
    this.model = model ?? buildBuilding(plan, ground);
    this.open = this.model.doors.map(() => false);
    this.swing = this.model.doors.map(() => 0);
    this.cs = Math.cos(yaw); this.sn = Math.sin(yaw);
  }
  /** World to local: the local frame is turned by `yaw` about +Y (local +z is world (sin yaw, cos yaw)). */
  toLocal(wx: number, wz: number): [number, number] { const dx = wx - this.x, dz = wz - this.z; return [dx * this.cs - dz * this.sn, dx * this.sn + dz * this.cs]; }
  toWorld(lx: number, lz: number): [number, number] { return [this.x + lx * this.cs + lz * this.sn, this.z - lx * this.sn + lz * this.cs]; }
  /** Is a world point near enough to be worth testing? */
  near(wx: number, wz: number, margin = 6): boolean { return Math.hypot(wx - this.x, wz - this.z) < this.plan.radius + margin + (this.plan.yard ? 14 : 0); }

  /** The closed door leaves as local boxes (an open door does not block). */
  private doorBox(i: number): Box | null {
    if (this.swing[i] > 0.5) return null;
    const dm = this.model.doors[i], l = dm.leaf;
    return { x0: dm.pivot[0] + l.x0, y0: l.y0, z0: dm.pivot[2] + l.z0, x1: dm.pivot[0] + l.x1, y1: l.y1, z1: dm.pivot[2] + l.z1 };
  }

  /**
   * Push a circle of radius `r` standing at world (x, z) with its feet at world height `feetY` out of the walls, the closed doors, the railings and the fence; returns the
   * new position. Only pieces that overlap the body (from 0.7 above the feet to 3.4 above them) count, so a lintel over a door or the slab over your head does not.
   */
  collide(wx: number, wz: number, r: number, feetY = this.y): [number, number] {
    if (!this.near(wx, wz, r + 2)) return [wx, wz];
    let [lx, lz] = this.toLocal(wx, wz);
    const fy = feetY - this.y, lo = fy + 0.7, hi = fy + 3.4, boxes: Box[] = [];
    for (const b of this.model.solids) if (b.y1 > lo && b.y0 < hi) boxes.push(b);
    for (let i = 0; i < this.open.length; i++) { const b = this.doorBox(i); if (b && b.y1 > lo && b.y0 < hi) boxes.push(b); }
    for (let pass = 0; pass < 2; pass++) for (const b of boxes) {
      const cx = Math.min(Math.max(lx, b.x0), b.x1), cz = Math.min(Math.max(lz, b.z0), b.z1);
      const dx = lx - cx, dz = lz - cz, dd = Math.hypot(dx, dz);
      if (dd >= r) continue;
      if (dd < 1e-6) {                                                      // the centre is inside the box: leave by the nearest face
        const l = lx - b.x0, rr = b.x1 - lx, f = lz - b.z0, bk = b.z1 - lz, m = Math.min(l, rr, f, bk);
        if (m === l) { lx = b.x0 - r; } else if (m === rr) { lx = b.x1 + r; } else if (m === f) { lz = b.z0 - r; } else { lz = b.z1 + r; }
      } else { lx = cx + (dx / dd) * r; lz = cz + (dz / dd) * r; }
    }
    return this.toWorld(lx, lz);
  }

  /**
   * The height (world y) of the floor to stand on at world (x, z), or null when the point is not over the building. `feetY` chooses between the storeys: the highest surface that is
   * no more than a step (1 cell) above the feet. Surfaces: the ground floor (and the foundation round it), the ramp of the stair, every upper floor except over the stairwell.
   */
  floorAt(wx: number, wz: number, feetY: number): number | null {
    const [lx, lz] = this.toLocal(wx, wz), p = this.plan;
    if (Math.abs(lx) > p.w / 2 + 0.5 || Math.abs(lz) > p.d / 2 + 0.5) return null;
    const fy = feetY - this.y, cands = [0], inside = Math.abs(lx) < p.w / 2 - p.t && Math.abs(lz) < p.d / 2 - p.t, st = p.stair;
    if (inside) for (let k = 1; k < p.floors; k++) { if (st && lx < st.x1 && lz > st.zTop && lz < st.zBot - 2.6) continue; cands.push(k * p.storey); }
    if (st && lx > st.x0 - 0.2 && lx < st.x1 + 0.1 && lz > st.zTop && lz < st.zBot + 0.4) cands.push(Math.min(p.storey, Math.max(0, ((st.zBot - lz) / (st.zBot - st.zTop)) * p.storey)));
    let best = 0;
    for (const c of cands) if (c <= fy + 1.0 && c > best) best = c;
    return this.y + best;
  }

  /** The closest door within `range` cells of a world point, as `{ index, distance }`. */
  nearestDoor(wx: number, wz: number, range = 7): { index: number; distance: number } | null {
    let best: { index: number; distance: number } | null = null;
    this.model.doors.forEach((dm, i) => {
      const [ax, az] = this.toWorld(dm.at[0], dm.at[2]), dist = Math.hypot(ax - wx, az - wz);
      if (dist < range && (!best || dist < best.distance)) best = { index: i, distance: dist };
    });
    return best;
  }
  toggleDoor(i: number) { this.open[i] = !this.open[i]; }
  /** Swing the doors towards their target (call every frame with the frame time). */
  update(dt: number) { for (let i = 0; i < this.open.length; i++) { const target = this.open[i] ? 1 : 0, s = this.swing[i]; this.swing[i] = s < target ? Math.min(target, s + dt * 2.2) : Math.max(target, s - dt * 2.2); } }
  /** The door leaf's rotation about +Y (radians, in the building's frame) now. */
  doorAngle(i: number): number { return this.model.doors[i].open * this.swing[i]; }
  /** Is a world point inside the walls (on the floor plan, under the roof)? */
  inside(wx: number, wz: number): boolean { const [lx, lz] = this.toLocal(wx, wz); return Math.abs(lx) < this.plan.w / 2 - this.plan.t && Math.abs(lz) < this.plan.d / 2 - this.plan.t; }
}

export { hash as buildingHash };

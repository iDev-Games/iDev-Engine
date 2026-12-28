import type { GeometryData } from '../render/geometry';
import { rng } from '../foliage/noise';
import { Batch, type Box } from './buildings';

/**
 * ABANDONED BUILDINGS to fly a drone through: a derelict concrete frame (a factory, a warehouse, a half-built block) of three or four open storeys, with whole bays of floor and roof fallen in, wall panels
 * standing, missing or broken into a parapet or a window, columns snapped off with rebar sticking out of them, a free-standing concrete stair, rusted roof girders, a leaning slab, rubble, graffiti and
 * a tall brick chimney beside it. Every one has a guaranteed clear TUNNEL (`ruin.line`: along the building through the first floor, 4 cells above the slab) so there is always one line through that
 * a drone can fly. Node-safe, deterministic per seed. Units are cells (0.5 m); local frame: the middle of the plan is x = z = 0, the ground floor is y = 0. @experimental
 */
export interface RuinModel {
  seed: number; w: number; d: number; floors: number; storey: number;
  /** Top of the roof slab. */
  height: number;
  /** Radius of the footprint including the chimney and the rubble (the ground is levelled inside it). */
  radius: number;
  /** One `GeometryData` per surface: `concrete`, `metal` (rust), `brick` (the chimney) and `tags` (graffiti: coloured quads, plain paint). */
  batches: Record<'concrete' | 'metal' | 'brick' | 'tags', GeometryData>;
  /** Everything a drone or a walker can hit, as local boxes. */
  solids: Box[];
  /** A flight line that is clear of every solid (local coordinates, start to end). */
  line: [number, number, number][];
}

const S = 9, CS = 1.3;                                   // a storey (4.5 m) and a column's side
const GLYPH = (r: () => number): number[][] => { const g: number[][] = []; for (let y = 0; y < 5; y++) { const row = [r() < 0.7 ? 1 : 0, r() < 0.5 ? 1 : 0, r() < 0.8 ? 1 : 0]; g.push([...row, row[1], row[0]]); } return g; };   // a blocky symmetric 5 x 5 "letter"

export function buildRuin(seed: number): RuinModel {
  const r = rng(seed * 31 + 7), nx = 4 + (r() < 0.5 ? 1 : 0), nz = 2 + (r() < 0.4 ? 1 : 0), F = 3 + (r() < 0.35 ? 1 : 0);
  const bx = 11, bz = 12.5, W = nx * bx, D = nz * bz, H = F * S;
  const conc = new Batch(), metal = new Batch(), brick = new Batch().color([150, 84, 62]), tags = new Batch(), solids: Box[] = [];
  const tone = (b: Batch, base: number, v = 14) => { const k = base + (r() - 0.5) * v; b.color([k, k - 2, k - 7]); };
  const X = (i: number) => -W / 2 + i * bx, Z = (j: number) => -D / 2 + j * bz;
  const j0 = nz - 1;                                                   // the tunnel runs through this row of bays (never the stair's row 0)
  const box = (b: Batch, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, solid = true) => { b.box(x0, y0, z0, x1, y1, z1); if (solid) solids.push({ x0, y0, z0, x1, y1, z1 }); };
  const rebar = (x: number, y: number, z: number, dx: number, dz: number, n = 5) => {          // bars sticking out of a broken edge, drooping and splayed
    for (let k = 0; k < n; k++) { const l = 1 + r() * 2.2, sp = (r() - 0.5) * 1.4; metal.color([110 + r() * 40, 66 + r() * 20, 40]); metal.beam([x + (dz ? sp * 3 : 0) + (k - n / 2) * (dz ? 0.35 : 0), y + 0.2, z + (dx ? sp * 3 : 0) + (k - n / 2) * (dx ? 0.35 : 0)], [x + dx * l + (dz ? sp * 3 : 0) + (k - n / 2) * (dz ? 0.35 : 0), y + 0.2 - 0.3 - r() * 0.9, z + dz * l + (dx ? sp * 3 : 0) + (k - n / 2) * (dx ? 0.35 : 0)], 0.09, 0.09); }
  };

  // ---- ground slab (visual), slabs of the upper floors and the roof: whole bays are gone
  const slab: boolean[][][] = [];
  for (let k = 0; k <= F; k++) {
    slab[k] = [];
    for (let i = 0; i < nx; i++) {
      slab[k][i] = [];
      for (let j = 0; j < nz; j++) {
        const p = k === 0 ? 1 : k === F ? 0.55 : 0.82 - 0.06 * k, here = k === 0 ? true : !(i === 0 && j === 0) && r() < p;
        slab[k][i][j] = here;
        if (!here) continue;
        tone(conc, 156);
        if (k === 0) conc.box(X(i), -0.6, Z(j), X(i + 1), 0, Z(j + 1));
        else box(conc, X(i) - (i === 0 ? 0.2 : 0), k * S - 0.8, Z(j) - (j === 0 ? 0.2 : 0), X(i + 1) + (i === nx - 1 ? 0.2 : 0), k * S, Z(j + 1) + (j === nz - 1 ? 0.2 : 0));
      }
    }
  }
  const beams = new Set<string>();
  const beam = (k: number, x0: number, z0: number, x1: number, z1: number, key: string) => { if (beams.has(key)) return; beams.add(key); tone(conc, 146); conc.box(x0, k * S - 1.9, z0, x1, k * S - 0.8, z1); };
  for (let k = 1; k <= F; k++) for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) if (slab[k][i][j]) {
    beam(k, X(i), Z(j) - 0.4, X(i + 1), Z(j) + 0.4, `x${k}.${i}.${j}`); beam(k, X(i), Z(j + 1) - 0.4, X(i + 1), Z(j + 1) + 0.4, `x${k}.${i}.${j + 1}`);
    beam(k, X(i) - 0.4, Z(j), X(i) + 0.4, Z(j + 1), `z${k}.${i}.${j}`); beam(k, X(i + 1) - 0.4, Z(j), X(i + 1) + 0.4, Z(j + 1), `z${k}.${i + 1}.${j}`);
    const out: [number, number, number, number, number][] = [[-1, 0, X(i), (Z(j) + Z(j + 1)) / 2, 0], [1, 0, X(i + 1), (Z(j) + Z(j + 1)) / 2, 0], [0, -1, (X(i) + X(i + 1)) / 2, Z(j), 0], [0, 1, (X(i) + X(i + 1)) / 2, Z(j + 1), 0]];
    for (const [dx, dz, ex, ez] of out) { const ni = i + dx, nj = j + dz, gone = ni < 0 || nj < 0 || ni >= nx || nj >= nz ? false : !slab[k][ni][nj]; if (gone && r() < 0.8) rebar(ex, k * S - 0.4, ez, dx, dz); }
  }

  // ---- columns: some snap off in the upper storeys
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) {
    const edge = i === 0 || j === 0 || i === nx || j === nz, broken = r() < (edge ? 0.2 : 0.3), top = broken ? (F - 1) * S + 1.5 + r() * S * 0.8 : H;
    tone(conc, 150); box(conc, X(i) - CS / 2, 0, Z(j) - CS / 2, X(i) + CS / 2, top, Z(j) + CS / 2);
    if (broken) for (let k = 0; k < 6; k++) { const a = r() * 6.28, l = 1.2 + r() * 2.4; metal.color([118, 70, 42]); metal.beam([X(i) + Math.cos(a) * 0.45, top, Z(j) + Math.sin(a) * 0.45], [X(i) + Math.cos(a) * (0.45 + l * 0.35), top + l, Z(j) + Math.sin(a) * (0.45 + l * 0.35)], 0.09, 0.09); }
  }

  // ---- wall panels in the outer bays: a solid panel, one with a window, a low parapet, or nothing at all
  const tagsAt: { side: number; cx: number; y: number }[] = [];
  const panel = (side: number, i: number, k: number) => {
    const horizontal = side < 2, k0 = k * S, k1 = (k + 1) * S - 0.8, t = 0.35;
    const a0 = horizontal ? X(i) + CS / 2 : Z(i) + CS / 2, a1 = horizontal ? X(i + 1) - CS / 2 : Z(i + 1) - CS / 2, line = side === 0 ? D / 2 : side === 1 ? -D / 2 : side === 2 ? -W / 2 : W / 2;
    const tunnel = (side === 2 || side === 3) && i === j0 && k === 1;
    const loading = side === 0 && k === 0 && i === Math.floor(nx / 2);
    const roll = r();
    const seg = (b0: number, b1: number, s0 = a0, s1 = a1) => { tone(conc, 160); if (horizontal) box(conc, s0, k0 + b0, line - t, s1, k0 + b1, line + t); else box(conc, line - t, k0 + b0, s0, line + t, k0 + b1, s1); };
    if (tunnel || loading || roll > 0.62) return;                                         // open
    if (roll > 0.46) { seg(0, 2.2); return; }                                              // a parapet
    if (roll > 0.18) {                                                                      // a window: sill, lintel, two jambs
      const m = (a0 + a1) / 2, hw = (a1 - a0) * 0.32;
      seg(0, 2.2); seg(5.8, k1 - k0); seg(2.2, 5.8, a0, m - hw); seg(2.2, 5.8, m + hw, a1); return;
    }
    seg(0, k1 - k0);                                                                         // a plain panel, maybe tagged
    if (k <= 1 && r() < 0.6) tagsAt.push({ side, cx: (a0 + a1) / 2, y: k0 + 1.2 });
  };
  for (let k = 0; k < F; k++) { for (let i = 0; i < nx; i++) { panel(0, i, k); panel(1, i, k); } for (let j = 0; j < nz; j++) { panel(2, j, k); panel(3, j, k); } }
  // graffiti: blocky symbols in spray colours on the outside of the plain panels, with drips
  const PAINT: [number, number, number][] = [[230, 60, 160], [60, 200, 230], [240, 220, 60], [250, 250, 245], [255, 120, 40], [120, 230, 90]];
  for (const tg of tagsAt) {
    const col = PAINT[Math.floor(r() * PAINT.length)], px = 0.42, n = 3, gw = 5 * px, gap = 0.5, tw = n * gw + (n - 1) * gap;
    tags.color(col);
    for (let g = 0; g < n; g++) {
      const gl = GLYPH(r), u0 = -tw / 2 + g * (gw + gap);
      for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) if (gl[4 - y][x]) {
        const u = u0 + x * px, v = tg.y + y * px, o = 0.03 + (tg.side === 0 || tg.side === 3 ? 0.35 : 0.35);
        const P = (uu: number, vv: number): number[] => tg.side === 0 ? [tg.cx + uu, vv, D / 2 + o] : tg.side === 1 ? [tg.cx - uu, vv, -D / 2 - o] : tg.side === 2 ? [-W / 2 - o, vv, tg.cx - uu] : [W / 2 + o, vv, tg.cx + uu];
        const nrm = tg.side === 0 ? [0, 0, 1] : tg.side === 1 ? [0, 0, -1] : tg.side === 2 ? [-1, 0, 0] : [1, 0, 0];
        tags.quad(P(u, v), P(u + px, v), P(u + px, v + px), P(u, v + px), nrm);
        if (y === 0 && r() < 0.4) { const dl = 0.8 + r() * 2.2; tags.quad(P(u + px * 0.35, v - dl), P(u + px * 0.65, v - dl), P(u + px * 0.65, v), P(u + px * 0.35, v), nrm); }
      }
    }
  }

  // ---- a free-standing concrete stair in the corner bay (back left): flights go up and down on two lanes, with a landing at each turn
  const sx0 = X(0) + CS, steps = 14, run = (bx - 2 * CS) / steps, rise = S / steps, laneW = 3, z00 = Z(0) + CS;
  for (let k = 0; k < F; k++) {
    const dir = k % 2 === 0 ? 1 : -1, lane = z00 + (k % 2) * (laneW + 0.4), xs = dir > 0 ? sx0 : sx0 + steps * run;
    tone(conc, 150);
    for (let s = 0; s < steps; s++) { const xa = xs + dir * s * run, xb = xa + dir * run; box(conc, Math.min(xa, xb), k * S, lane, Math.max(xa, xb), k * S + (s + 1) * rise, lane + laneW); }
    const xe = dir > 0 ? sx0 + steps * run : sx0, ex0 = dir > 0 ? xe : xe - 2.2, ex1 = dir > 0 ? xe + 2.2 : xe;       // the landing at the top, across both lanes
    if (k < F - 1) box(conc, ex0, (k + 1) * S - 0.8, z00, ex1, (k + 1) * S, z00 + 2 * laneW + 0.4);
  }

  // ---- the roof: rusted girders over the top, one sagging down at a free end; a loose purlin
  for (let i = 0; i <= nx; i++) if (r() < 0.6) { const sag = r() < 0.5 ? r() * 3.5 : 0; metal.color([112 + r() * 20, 68, 42]); metal.beam([X(i), H + 0.5, -D / 2 - 1], [X(i), H + 0.5 - sag, D / 2 + 1], 0.5, 0.9); solids.push({ x0: X(i) - 0.25, y0: H - 3 + 0.3, z0: -D / 2 - 1, x1: X(i) + 0.25, y1: H + 1.1, z1: D / 2 + 1 }); }
  // ---- a slab that fell and leans against the front, and the rubble round the foot
  const lb = X(1 + Math.floor(r() * (nx - 2))) + bx / 2;
  tone(conc, 150); conc.beam([lb, F * S - 0.4, D / 2 + 0.2], [lb, 0.7, D / 2 + 8], bx * 0.8, 0.8);
  for (const t of [0.2, 0.5, 0.8]) { const yy = (F * S - 0.4) * (1 - t) + 0.7 * t, zz = D / 2 + 0.2 + 7.8 * t; solids.push({ x0: lb - bx * 0.4, y0: yy - 0.6, z0: zz - 1.5, x1: lb + bx * 0.4, y1: yy + 0.7, z1: zz + 1.5 }); }
  for (let n = 0; n < 90; n++) {
    const a = r() * 6.283, rad = 0.52 + r() * 0.5, x = Math.cos(a) * (W / 2 + 6) * rad * (n % 3 ? 1 : 0.5), z = Math.sin(a) * (D / 2 + 6) * rad * (n % 3 ? 1 : 0.5), s = 0.35 + r() * r() * 1.8;
    tone(conc, 140, 40); conc.box(x - s, 0, z - s * 0.8, x + s, s * 1.1, z + s * 0.8);
  }
  // ---- the chimney: brick, tapering, with rusted bands, 24 m tall, beside the building
  const cx = W / 2 + 9, cz = -D / 2 + 4, ch = 48, w0 = 4.4, w1 = 2.6;
  brick.frustum(cx, cz, 0, ch, w0, w1);
  for (const y of [8, 22, 38]) { const w = w0 + (w1 - w0) * (y / ch) + 0.5; metal.color([100, 60, 40]); metal.box(cx - w / 2, y, cz - w / 2, cx + w / 2, y + 0.4, cz + w / 2); }
  for (const [y0, y1, w] of [[0, 16, 4.4], [16, 32, 3.7], [32, ch, 3.0]] as [number, number, number][]) solids.push({ x0: cx - w / 2, y0, z0: cz - w / 2, x1: cx + w / 2, y1, z1: cz + w / 2 });

  const yL = S + 4, line: [number, number, number][] = [[-W / 2 - 14, yL, (Z(j0) + Z(j0 + 1)) / 2], [W / 2 + 14, yL, (Z(j0) + Z(j0 + 1)) / 2]];
  return { seed, w: W, d: D, floors: F, storey: S, height: H, radius: Math.hypot(W / 2 + 12, D / 2 + 10) + 4, batches: { concrete: conc.data(), metal: metal.data(), brick: brick.data(), tags: tags.data() }, solids, line };
}

/** A ruin placed in the world: collision against its boxes and the world <-> local transform. */
export class Ruin {
  readonly model: RuinModel;
  private cs: number; private sn: number;
  constructor(readonly x: number, readonly y: number, readonly z: number, readonly yaw: number, model: RuinModel) { this.model = model; this.cs = Math.cos(yaw); this.sn = Math.sin(yaw); }
  toLocal(wx: number, wz: number): [number, number] { const dx = wx - this.x, dz = wz - this.z; return [dx * this.cs - dz * this.sn, dx * this.sn + dz * this.cs]; }
  toWorld(lx: number, lz: number): [number, number] { return [this.x + lx * this.cs + lz * this.sn, this.z - lx * this.sn + lz * this.cs]; }
  near(wx: number, wz: number, margin = 6): boolean { return Math.hypot(wx - this.x, wz - this.z) < this.model.radius + margin; }
  /** The flight line in world coordinates. */
  worldLine(): [number, number, number][] { return this.model.line.map(([lx, ly, lz]) => { const [wx, wz] = this.toWorld(lx, lz); return [wx, this.y + ly, wz] as [number, number, number]; }); }
  /** Push a circle of radius `r` at world (x, z), feet at world height `feetY`, out of every solid that overlaps the body (0.7 to 3.4 above the feet). Returns the new position. */
  collide(wx: number, wz: number, r: number, feetY = this.y): [number, number] {
    if (!this.near(wx, wz, r + 2)) return [wx, wz];
    let [lx, lz] = this.toLocal(wx, wz);
    const fy = feetY - this.y, lo = fy + 0.7, hi = fy + 3.4;
    for (let pass = 0; pass < 2; pass++) for (const b of this.model.solids) {
      if (!(b.y1 > lo && b.y0 < hi)) continue;
      const cx = Math.min(Math.max(lx, b.x0), b.x1), cz = Math.min(Math.max(lz, b.z0), b.z1), dx = lx - cx, dz = lz - cz, dd = Math.hypot(dx, dz);
      if (dd >= r) continue;
      if (dd < 1e-6) { const l = lx - b.x0, rr = b.x1 - lx, f = lz - b.z0, bk = b.z1 - lz, m = Math.min(l, rr, f, bk); if (m === l) lx = b.x0 - r; else if (m === rr) lx = b.x1 + r; else if (m === f) lz = b.z0 - r; else lz = b.z1 + r; }
      else { lx = cx + (dx / dd) * r; lz = cz + (dz / dd) * r; }
    }
    return this.toWorld(lx, lz);
  }
}

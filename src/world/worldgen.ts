import { terrainFbm, valueNoise } from '../render/terrain';
import { channelHeight, flowPath, planRiver, type RiverPlan } from './rivers';
import { planBuilding, type BuildingKind } from './buildings';
import type { PropKind } from './props';
import { planRoute, roadNetwork } from './routes';

type P2 = [number, number];

export interface WorldGenOptions {
  seed?: number;
  /** Tallest hills in cells (default 110). */
  height?: number;
  /** Feature size of the hills: larger = broader (default 5.5; the hills are about 90 x scale cells across). */
  scale?: number;
  /** 0 = rolling hills, 1 = sharp ridges (default 0.05). */
  ridge?: number;
  /** Side of a region in cells (default 1024): roads, towns and rivers are decided per region, deterministically from the seed. */
  region?: number;
  /** A site you always start from, with a road leaving it (default [0, -30]). Flattened a little. */
  start?: P2;
  /** Extra cost of building a road through (x, z) (0 = free): `roadNetwork` goes round expensive ground (dense forest, say). */
  routeCost?: (x: number, z: number) => number;
  /** Chance that a region has a river (default 0.85). */
  riverChance?: number;
  /** Towns (road junctions) per region (default 3). */
  sites?: number;
}

interface Road { pts: P2[]; h: number[] }
/** A building to stand at (x, z) on ground at height y, its front (+z) turned by `yaw` (towards the road). */
export interface BuildingSite { key: string; seed: number; kind: BuildingKind; x: number; y: number; z: number; yaw: number; radius: number }
/** A pond or lake: a basin round (x, z) with a blobby shore (`lakeRadius(lake, angle)`), the water surface at `level`, `depth` cells below it at the middle. */
export interface LakeSite { key: string; seed: number; x: number; z: number; /** Mean radius of the waterline in cells. */ r: number; level: number; depth: number }
/** The waterline radius of a lake in the direction `angle` (a smooth blob, 0.65x to 1.4x the mean radius). */
export function lakeRadius(l: LakeSite, angle: number): number { return l.r * (1 + 0.2 * Math.sin(3 * angle + l.seed) + 0.1 * Math.sin(5 * angle + l.seed * 2.3) + 0.06 * Math.sin(8 * angle + l.seed * 0.7)); }
/** A prop on the roadside or in a village: a fence or wall along `pts` (world x, z), or a lamp, sign or well at (x, z) turned by `yaw`. */
export interface PropSite { key: string; kind: PropKind; seed: number; x: number; z: number; yaw: number; pts: P2[] }
/** An abandoned concrete frame (`buildRuin(seed)`) standing alone in the country: `radius` is the plot it needs (the ground is levelled inside it). */
export interface RuinSite { key: string; seed: number; x: number; y: number; z: number; yaw: number; radius: number }
interface Region { rx: number; rz: number; roads: Road[]; rivers: RiverPlan[]; lakes: LakeSite[]; sites: P2[]; buildings: BuildingSite[]; props: PropSite[]; ruins: RuinSite[] }
interface Sample { x: number; z: number; f: number; i: number; kind: 0 | 1 | 2 | 3; r?: number }
interface Feature { kind: 0 | 1 | 2 | 3; lake?: LakeSite; road?: Road; river?: RiverPlan; pad?: { x: number; z: number; r: number; h: number; m: number }; region: string }

const ROAD_FLAT = 4, ROAD_EDGE = 9, GRID = 36;
const smooth = (t: number) => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u); };
const hash = (a: number, b: number, s: number) => { const v = Math.sin(a * 127.1 + b * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };

/** Catmull-Rom through the waypoints, a sample about every 2.5 cells. */
function spline(pts: P2[], spacing = 2.5): P2[] {
  const out: P2[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)], n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / spacing));
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t, f = (a: number, b: number, c: number, e: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - e) * t2 + (-a + 3 * b - 3 * c + e) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/**
 * A world that exists everywhere and is decided by the seed: `height(x, z)` is rolling hills (noise) with ROADS graded into them and RIVERS cut through them, and it is the
 * `sample` of a streaming `Terrain` (`Terrain.streaming(gen.height, ...)`). Roads and rivers are decided per REGION (1024 cells square): each region picks a few town sites on
 * gentle ground, joins them like real roads (`roadNetwork`), runs a road to a gateway on each of its sides that has one (both regions agree where, so roads meet at the border)
 * and starts a river on its high ground that runs downhill (`flowPath`, `planRiver`) and may cross into the next region. Regions are made on demand (`prepare` does one per
 * call while the player moves, so nothing hitches) and dropped again when far away (`prune`). Everything is a function of the seed: the same place always looks the same.
 * Not DOM-bound: runs in Node. @experimental
 */
export class WorldGen {
  readonly seed: number;
  readonly o: Required<Omit<WorldGenOptions, 'routeCost'>> & { routeCost: (x: number, z: number) => number };
  /** Lowest and highest height of the hills (the colour range of the terrain). */
  readonly range: [number, number];
  readonly start: P2;
  /** The road that leaves the start site (made with region 0,0). */
  startRoad: P2[] | null = null;
  private regions = new Map<string, Region>();
  private features: Feature[] = [];
  private grid = new Map<number, Sample[]>();
  private lo = 0;
  private startH = 0;
  private lastKey = '';

  constructor(o: WorldGenOptions = {}) {
    this.seed = o.seed ?? 5;
    this.o = {
      seed: this.seed, height: o.height ?? 110, scale: o.scale ?? 5.5, ridge: o.ridge ?? 0.05, region: o.region ?? 1024, start: o.start ?? [0, -30],
      routeCost: o.routeCost ?? (() => 0), riverChance: o.riverChance ?? 0.85, sites: o.sites ?? 3,
    };
    this.start = this.o.start;
    // measure the hills once on a coarse grid so the lowest ground is y = 0
    let lo = Infinity, hi = -Infinity;
    for (let j = -40; j <= 40; j++) for (let i = -40; i <= 40; i++) { const h = this.raw(i * 250, j * 250); if (h < lo) lo = h; if (h > hi) hi = h; }
    this.lo = lo; this.range = [0, hi - lo];
    this.startH = this.raw(this.start[0], this.start[1]) - this.lo;
  }

  private raw(x: number, z: number): number {
    const k = 1 / (90 * this.o.scale), wx = x * k, wz = z * k, s = this.seed;
    const qx = wx + 0.35 * (valueNoise(wx * 1.7 + 5.2, wz * 1.7 + 1.3, s + 101) - 0.5), qz = wz + 0.35 * (valueNoise(wx * 1.7 + 8.1, wz * 1.7 + 4.7, s + 202) - 0.5);
    return Math.pow(terrainFbm(qx, qz, s, 6, this.o.ridge), 1.6) * this.o.height;
  }

  /** The hills alone, with a gentle pad at the start site (no roads or rivers). */
  base = (x: number, z: number): number => {
    let h = this.raw(x, z) - this.lo;
    const d = Math.hypot(x - this.start[0], z - this.start[1]);
    if (d < 80) h += (this.startH - h) * 0.85 * (1 - smooth(d / 80));
    return h;
  };

  /** The land: hills + roads graded in + rivers carved. This is the `sample` of a streaming terrain. */
  height = (x: number, z: number): number => {
    this.touch(x, z);
    let h = this.base(x, z);
    const c = this.near(x, z);
    if (c.pad) { const p = this.features[c.pad.f].pad!, k = 1 - smooth((c.padD - p.r) / 8); if (k > 0) h += (p.h - h) * k; }
    if (c.road) {
      const s = c.road, p = this.features[s.f].road!, d = c.roadD;
      const k = d <= ROAD_FLAT ? 0.97 : d >= ROAD_EDGE ? 0 : 0.97 * (0.5 + 0.5 * Math.cos(((d - ROAD_FLAT) / (ROAD_EDGE - ROAD_FLAT)) * Math.PI));
      if (k > 0) h += (p.h[s.i] - h) * k;
    }
    if (c.river) { const r = this.features[c.river.f].river!; h = channelHeight(r, c.riverD, c.river.i, h); }
    if (c.lake) h = this.lakeHeight(this.features[c.lake.f].lake!, x, z, c.lakeD, h);
    return h;
  };

  /** The ground of a lake basin at (x, z) given the land `h` there: a bowl below the waterline, banks rising from it and blending into the land. */
  private lakeHeight(l: LakeSite, x: number, z: number, d: number, h: number): number {
    const Rw = lakeRadius(l, Math.atan2(z - l.z, x - l.x)), u = d / Rw;
    if (u >= 1.65) return h;
    const c = u <= 1 ? l.level - l.depth * (1 - u * u) : l.level + (u - 1) * Rw * 0.14, k = u <= 1.05 ? 1 : 1 - smooth((u - 1.05) / 0.6);
    return h + (c - h) * k;
  }

  /** Where a point is relative to a lake: `u` = distance / waterline radius (under 1 = in the water, 1 to 1.3 the shore), the lake and the ground depth below the surface. Null when no lake is near. */
  lakeAt(x: number, z: number): { u: number; lake: LakeSite } | null {
    const c = this.near(x, z);
    if (!c.lake) return null;
    const l = this.features[c.lake.f].lake!;
    return { u: c.lakeD / lakeRadius(l, Math.atan2(z - l.z, x - l.x)), lake: l };
  }

  /** 0..1: how close a point is to the edge of water (the shore of a lake, the bank of a river): 1 on the shoreline, fading to 0 about 6 cells either way. Reeds grow where it is high. */
  waterEdge(x: number, z: number): number {
    const c = this.near(x, z);
    let e = 0;
    if (c.lake) { const l = this.features[c.lake.f].lake!, u = c.lakeD / lakeRadius(l, Math.atan2(z - l.z, x - l.x)); e = Math.max(e, 1 - Math.abs(u - 1.02) * (l.r / 6)); }
    if (c.river) { const W = this.features[c.river.f].river!.halfWidth; e = Math.max(e, 1 - Math.abs(c.riverD - W * 0.85) / 5); }
    return Math.max(0, Math.min(1, e));
  }

  /** True when the regions a `mask` / height sample at (x, z) needs already exist (all 3 x 3 round it): a far-away sample that would make regions (about 100 ms each, in one frame) can check this and skip. */
  ready(x: number, z: number): boolean {
    const [rx, rz] = this.regionOf(x, z);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (!this.regions.has(this.rkey(rx + dx, rz + dz))) return false;
    return true;
  }

  /** What plants should avoid: 255 on a road or in water (nothing grows), 128 on a verge or bank (no trees, grass ok), 0 elsewhere. */
  mask = (x: number, z: number): number => {
    const c = this.near(x, z);
    let m = 0;
    if (c.pad) { const p = this.features[c.pad.f].pad!; m = c.padD <= p.r + 3 ? 255 : c.padD <= p.m + 3 ? 128 : 0; }
    if (c.road) m = Math.max(m, c.roadD <= 4.2 ? 255 : c.roadD <= 9 ? 128 : 0);
    if (c.river) { const W = this.features[c.river.f].river!.halfWidth; m = Math.max(m, c.riverD <= W + 3 ? 255 : c.riverD <= W + 9 ? 128 : 0); }
    if (c.lake) { const l = this.features[c.lake.f].lake!, Rw = lakeRadius(l, Math.atan2(z - l.z, x - l.x)); m = Math.max(m, c.lakeD <= Rw + 2 ? 255 : c.lakeD <= Rw + 12 ? 128 : 0); }
    if (m < 255 && this.bogAt(x, z) > 0.22) m = 255;                  // a bog is bare mud: nothing grows
    return m;
  };

  /** Ground colour laid over the terrain's own: road dirt along roads, mud on river beds and banks. `[hex, weight 0..1]` or null. */
  tint = (x: number, z: number): [number, number] | null => {
    const c = this.near(x, z);
    if (c.road && c.roadD < 5.5) return [0x6a6258, 0.95 * (1 - smooth((c.roadD - 2.5) / 3))];
    if (c.river) { const W = this.features[c.river.f].river!.halfWidth; if (c.riverD < W + 4) return [0x4e3c2a, 0.9 * (1 - smooth((c.riverD - W + 1) / 5))]; }
    if (c.lake) {                                                              // a sandy shore, mud on the bed
      const l = this.features[c.lake.f].lake!, u = c.lakeD / lakeRadius(l, Math.atan2(z - l.z, x - l.x));
      if (u < 0.97) return [0x4a4030, 0.85];
      if (u < 1.35) return [0xa89c78, 0.8 * (1 - smooth((u - 1.0) / 0.35))];
    }
    const bog = this.bogAt(x, z);
    if (bog > 0.02) return [0x3a2c20, Math.min(0.95, bog * 1.25)];
    return null;
  };

  /**
   * BOGS: wide patches of open mud on gentle, low ground away from towns and roads (about one hectare in ten), the places to get stuck. 0..1, soft at the edge.
   */
  bogAt(x: number, z: number): number {
    // worked out on a 6 cell grid and blended between the four nearest points: the plants ask for it millions of times
    const u = x / 6 - 0.5, v = z / 6 - 0.5, i = Math.floor(u), j = Math.floor(v), tx = u - i, tz = v - j;
    return (this.bogCell(i, j) * (1 - tx) + this.bogCell(i + 1, j) * tx) * (1 - tz) + (this.bogCell(i, j + 1) * (1 - tx) + this.bogCell(i + 1, j + 1) * tx) * tz;
  }
  private bogCache = new Map<number, number>();
  private bogCell(i: number, j: number): number {
    const key = (i + 8192) * 16384 + (j + 8192);
    let b = this.bogCache.get(key);
    if (b === undefined) { if (this.bogCache.size > 300000) this.bogCache.clear(); b = this.bogRaw((i + 0.5) * 6, (j + 0.5) * 6); this.bogCache.set(key, b); }
    return b;
  }
  private bogRaw(x: number, z: number): number {
    const n = terrainFbm(x * 0.0105 + 31.7, z * 0.0105 + 17.3, 77, 3, 0), e = smooth((n - 0.6) / 0.07);
    if (e <= 0) return 0;
    const c = this.near(x, z);
    if (c.pad || c.road || c.river || c.lake) return 0;
    const h = this.height(x, z), slope = Math.max(Math.abs(this.height(x + 4, z) - h), Math.abs(this.height(x, z + 4) - h)) / 4;
    return e * (1 - smooth((slope - 0.18) / 0.2));
  }

  /** 0..1: how muddy the ground is: the bed and banks of a river, the bed and the wet shore of a lake (the same places `tint` paints brown). Wheels lose grip and dig in where it is high. */
  mudAt(x: number, z: number): number {
    const c = this.near(x, z);
    let m = 0;
    if (c.river) { const W = this.features[c.river.f].river!.halfWidth; m = Math.max(m, 1 - smooth((c.riverD - W - 0.5) / 4.5)); }
    if (c.lake) { const l = this.features[c.lake.f].lake!, u = c.lakeD / lakeRadius(l, Math.atan2(z - l.z, x - l.x)); m = Math.max(m, u < 1.0 ? 1 : 1 - smooth((u - 1.0) / 0.22)); }
    return Math.max(0, Math.min(1, Math.max(m, this.bogAt(x, z))));
  }

  /** Depth of the water over the ground at a point (cells), 0 on dry land. `ground` is the terrain actually drawn (it may have edits). */
  waterDepth(ground: { heightAt(x: number, z: number): number }, x: number, z: number): number {
    const c = this.near(x, z);
    let dd = 0;
    if (c.river) { const r = this.features[c.river.f].river!; if (c.riverD <= r.halfWidth * 1.2) dd = Math.max(0, r.level[c.river.i] - ground.heightAt(x, z)); }
    if (c.lake) { const l = this.features[c.lake.f].lake!; if (c.lakeD <= lakeRadius(l, Math.atan2(z - l.z, x - l.x)) * 1.02) dd = Math.max(dd, l.level - ground.heightAt(x, z)); }
    return dd;
  }

  /** The rivers of the regions that exist now, with a stable key each (to add and remove their water meshes). */
  rivers(): { key: string; river: RiverPlan }[] {
    const out: { key: string; river: RiverPlan }[] = [];
    for (const [k, r] of this.regions) r.rivers.forEach((river, i) => out.push({ key: k + '#' + i, river }));
    return out;
  }
  /** The roadside and village props of the regions that exist now. */
  props(): PropSite[] { const out: PropSite[] = []; for (const r of this.regions.values()) out.push(...r.props); return out; }
  /** The ponds and lakes of the regions that exist now. */
  lakes(): LakeSite[] { const out: LakeSite[] = []; for (const r of this.regions.values()) out.push(...r.lakes); return out; }
  /** The buildings of the regions that exist now (stable keys). */
  buildings(): BuildingSite[] { const out: BuildingSite[] = []; for (const r of this.regions.values()) out.push(...r.buildings); return out; }
  /** The abandoned buildings of the regions that exist now (stable keys): rare landmarks, one in about every three regions, and always one a few hundred cells from the start. */
  ruins(): RuinSite[] { const out: RuinSite[] = []; for (const r of this.regions.values()) out.push(...r.ruins); return out; }
  /** Roads and sites of the regions that exist now. */
  roads(): P2[][] { const out: P2[][] = []; for (const r of this.regions.values()) for (const rd of r.roads) out.push(rd.pts); return out; }
  sites(): P2[] { const out: P2[] = []; for (const r of this.regions.values()) out.push(...r.sites); return out; }

  // ------------------------------------------------------------------------------------------------------------------------ regions
  private rkey(rx: number, rz: number) { return rx + ',' + rz; }
  private regionOf(x: number, z: number): [number, number] { return [Math.floor(x / this.o.region), Math.floor(z / this.o.region)]; }

  /** Make the regions round (x, z) that do not exist yet, at most `budget` per call, nearest first (call every frame while moving). Returns how many it made. */
  prepare(x: number, z: number, ring = 2, budget = 1): number {
    const [cx, cz] = this.regionOf(x, z);
    const need: [number, number, number][] = [];
    for (let dz = -ring; dz <= ring; dz++) for (let dx = -ring; dx <= ring; dx++) if (!this.regions.has(this.rkey(cx + dx, cz + dz))) need.push([dx * dx + dz * dz, cx + dx, cz + dz]);
    need.sort((a, b) => a[0] - b[0]);
    let n = 0;
    for (const [, rx, rz] of need) { if (n >= budget) break; this.make(rx, rz); n++; }
    return n;
  }

  /** Drop the regions more than `keep` regions from (x, z). */
  prune(x: number, z: number, keep = 3) {
    const [cx, cz] = this.regionOf(x, z);
    let dropped = false;
    for (const [k, r] of [...this.regions]) if (Math.abs(r.rx - cx) > keep || Math.abs(r.rz - cz) > keep) { this.regions.delete(k); dropped = true; }
    if (dropped) this.rebuildGrid();
  }

  /** Make sure the 3 x 3 regions round a point exist (the height function does this itself, so a sample is always right, but `prepare` ahead of time avoids hitches). */
  private touch(x: number, z: number) {
    const [rx, rz] = this.regionOf(x, z), key = rx + ',' + rz;
    if (key === this.lastKey && this.regions.size > 0) return;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (!this.regions.has(this.rkey(rx + dx, rz + dz))) this.make(rx + dx, rz + dz);
    this.lastKey = key;
  }

  private gateway(side: 'E' | 'S', rx: number, rz: number): P2 | null {
    // the border between (rx, rz) and its east (E) or south (S) neighbour: where a road crosses it, decided once for both
    const R = this.o.region, s = this.seed;
    if (hash(rx, rz, s + (side === 'E' ? 11 : 23)) > 0.7) return null;
    const t = 0.25 + 0.5 * hash(rx + 7, rz + 3, s + (side === 'E' ? 5 : 9));
    return side === 'E' ? [(rx + 1) * R, (rz + t) * R] : [(rx + t) * R, (rz + 1) * R];
  }

  private make(rx: number, rz: number) {
    const R = this.o.region, key = this.rkey(rx, rz), s = this.seed;
    if (this.regions.has(key)) return;
    const bounds: [number, number, number, number] = [rx * R, rz * R, (rx + 1) * R, (rz + 1) * R];
    const ground = { heightAt: this.base };
    const hasStart = this.start[0] >= bounds[0] && this.start[0] < bounds[2] && this.start[1] >= bounds[1] && this.start[1] < bounds[3];
    const reg: Region = { rx, rz, roads: [], rivers: [], lakes: [], sites: [], buildings: [], props: [], ruins: [] };
    this.regions.set(key, reg);
    const seedN = Math.floor(hash(rx, rz, s) * 1000) + 1;
    const extra = this.o.routeCost;
    const net = this.o.sites > 0 ? roadNetwork(ground, bounds, { fixed: hasStart ? [this.start] : [], sites: this.o.sites, spacing: 260, loops: 1, step: 12, extra, seed: seedN, inset: 150 }) : { sites: [], roads: [] };
    reg.sites = net.sites;
    const paths: P2[][] = [...net.roads];
    if (hasStart) { const sr = net.roads.find((r) => Math.hypot(r[0][0] - this.start[0], r[0][1] - this.start[1]) < 30 || Math.hypot(r[r.length - 1][0] - this.start[0], r[r.length - 1][1] - this.start[1]) < 30); if (sr) this.startRoad = Math.hypot(sr[0][0] - this.start[0], sr[0][1] - this.start[1]) < 30 ? spline(sr) : spline([...sr].reverse()); }
    // gateways: roads to the border crossings shared with the neighbours (E and S are owned here; W and N come from the neighbours' keys)
    const gates: P2[] = [];
    for (const g of [this.gateway('E', rx, rz), this.gateway('S', rx, rz), this.gateway('E', rx - 1, rz), this.gateway('S', rx, rz - 1)]) if (g) gates.push(g);
    for (const g of gates) {
      if (!net.sites.length) break;
      let best = net.sites[0], bd = Infinity;
      for (const st of net.sites) { const d = Math.hypot(st[0] - g[0], st[1] - g[1]); if (d < bd) { bd = d; best = st; } }
      const r = planRoute(ground, best, g, { step: 12, extra, bounds: [bounds[0] - 40, bounds[1] - 40, bounds[2] + 40, bounds[3] + 40], seed: seedN + 1 });
      if (r) paths.push(r);
    }
    for (const way of paths) {
      const pts = spline(way), raw = pts.map(([x, z]) => this.base(x, z)), W = 10, n = pts.length;
      const prof = raw.map((_, i) => { let a = 0, c = 0; for (let k = Math.max(0, i - W); k <= Math.min(n - 1, i + W); k++) { a += raw[k]; c++; } return a / c; });
      // the two ends keep the land's own height so roads meet exactly across a region border
      const h = prof.map((v, i) => { const e = Math.min(i, n - 1 - i); return raw[i] + (v - raw[i]) * smooth(e / 10); });
      const road: Road = { pts, h };
      reg.roads.push(road);
      this.addFeature({ kind: 0, road, region: key }, pts);
    }
    if (hash(rx, rz, s + 77) < this.o.riverChance) {
      // the river starts on the high ground of the region and runs downhill
      let hi: P2 = [bounds[0] + R / 2, bounds[1] + R / 2], hh = -Infinity;
      for (let a = 0; a < 40; a++) { const x = bounds[0] + 120 + hash(a, rx, s + 3) * (R - 240), z = bounds[1] + 120 + hash(a, rz, s + 4) * (R - 240), v = this.base(x, z); if (v > hh) { hh = v; hi = [x, z]; } }
      const way = flowPath(ground, hi, { step: 6, seed: seedN, maxLength: 1100 });
      if (way.length > 14) {
        const river = planRiver(ground, way, { halfWidth: 7, depth: 3.5 });
        reg.rivers.push(river);
        this.addFeature({ kind: 1, river, region: key }, river.path);
      }
    }
    this.placeLakes(reg, key);
    this.placeBuildings(reg, key);
    this.placeRuins(reg, key, hasStart);
    this.placeProps(reg, key);
  }

  /**
   * Things beside the road: fences and dry-stone walls along stretches of road through open country (on one or both sides, 9.5 cells from the middle, never in water or
   * a village pad), lamp posts every 28 cells on the roads within 150 of a town, a signpost on each road leaving a town, a well in most villages.
   */
  private placeProps(reg: Region, key: string) {
    const s = this.seed, props = reg.props;
    const clear = (x: number, z: number) => { const c = this.near(x, z); return !c.river && !c.lake && !c.pad; };
    const nearSite = (x: number, z: number, d: number) => reg.sites.some((st) => Math.hypot(st[0] - x, st[1] - z) < d);
    // lamps and signs keep 20 cells (10 m) from each other, so a junction or two roads side by side never bunch them up
    const crowded = (x: number, z: number) => { for (const r of this.regions.values()) for (const p of r.props) if ((p.kind === 'lamp' || p.kind === 'sign') && Math.hypot(p.x - x, p.z - z) < 20) return true; return false; };
    reg.roads.forEach((rd, ri) => {
      const pts = rd.pts, n = pts.length;
      let acc = 0, nextLamp = 0, nextFence = 20 + hash(ri, reg.rx, s + 501) * 60;
      const normal = (i: number): P2 => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1; return [-dz / l, dx / l]; };
      for (let i = 1; i < n; i++) {
        acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        const [px, pz] = pts[i], nm = normal(i), near = nearSite(px, pz, 150);
        if (nearSite(px, pz, 120) && acc >= nextLamp && i > 2) {                                    // lamps, alternating sides
          nextLamp = acc + 42; const side = (Math.floor(acc / 42) % 2) ? 1 : -1, x = px + nm[0] * 7 * side, z = pz + nm[1] * 7 * side;
          if (clear(x, z) && !crowded(x, z)) props.push({ key: key + '#p' + props.length, kind: 'lamp', seed: i, x, z, yaw: Math.atan2(-nm[0] * side, -nm[1] * side), pts: [] });
        }
        if (!near && acc >= nextFence && i + 30 < n) {                             // a stretch of fence or wall on one or both sides
          const len = 40 + hash(i, ri, s + 502) * 70, kind: PropKind = hash(i, ri, s + 503) < 0.62 ? 'fence' : 'wall', sides = hash(i, ri, s + 504) < 0.4 ? [-1, 1] : [hash(i, ri, s + 505) < 0.5 ? -1 : 1];
          for (const side of sides) {
            const line: P2[] = []; let ok = true, run = 0, j = i;
            while (j < n - 1 && run < len) {
              const m = normal(j), x = pts[j][0] + m[0] * 9.5 * side, z = pts[j][1] + m[1] * 9.5 * side;
              if (!clear(x, z) || nearSite(x, z, 140)) { ok = false; break; }
              if (!line.length || Math.hypot(x - line[line.length - 1][0], z - line[line.length - 1][1]) >= 4) line.push([x, z]);
              run += Math.hypot(pts[j + 1][0] - pts[j][0], pts[j + 1][1] - pts[j][1]); j++;
            }
            if (ok && line.length >= 5) props.push({ key: key + '#p' + props.length, kind, seed: i + (side > 0 ? 1000 : 0), x: line[0][0], z: line[0][1], yaw: 0, pts: line });
          }
          nextFence = acc + len + 40 + hash(i, ri, s + 506) * 160;
        }
      }
    });
    // signposts and wells at the towns
    reg.sites.forEach((st, ti) => {
      for (const rd of reg.roads) {
        const first = Math.hypot(rd.pts[0][0] - st[0], rd.pts[0][1] - st[1]) < 40, last = Math.hypot(rd.pts[rd.pts.length - 1][0] - st[0], rd.pts[rd.pts.length - 1][1] - st[1]) < 40;
        if (!first && !last) continue;
        const list = first ? rd.pts : [...rd.pts].reverse();
        const k = list.findIndex((p) => Math.hypot(p[0] - st[0], p[1] - st[1]) > 30);
        if (k < 2 || k + 1 >= list.length) continue;
        const a = list[k - 1], b = list[k], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, x = b[0] - dz / l * 6.5, z = b[1] + dx / l * 6.5;
        if (clear(x, z) && !crowded(x, z)) props.push({ key: key + '#p' + props.length, kind: 'sign', seed: ti + k, x, z, yaw: Math.atan2(-dx, -dz) + Math.PI / 2, pts: [] });     // the arrow points back to the town
      }
      if (hash(ti, reg.rx + reg.rz * 5, s + 511) < 0.7) {
        const a = hash(ti, 4, s + 512) * Math.PI * 2, x = st[0] + Math.cos(a) * 16, z = st[1] + Math.sin(a) * 16, c = this.near(x, z);
        if (!c.road && !c.river && !c.lake && !c.pad) { props.push({ key: key + '#p' + props.length, kind: 'well', seed: ti, x, z, yaw: a, pts: [] }); this.addPad({ x, z, r: 5, h: this.base(x, z), m: 11 }, key); }
      }
    });
  }

  /** Ponds (radius 16-36) and now and then a lake (70-140): in a hollow of gentle ground clear of roads, rivers and the start, with a rim that holds the water. */
  private placeLakes(reg: Region, key: string) {
    const R = this.o.region, s = this.seed, b0x = reg.rx * R, b0z = reg.rz * R;
    const want = hash(reg.rx, reg.rz, s + 401) < 0.8 ? (hash(reg.rx, reg.rz, s + 402) < 0.3 ? 2 : 1) : 0;
    let made = 0;
    const ring = (x: number, z: number, rr: number, f: (px: number, pz: number) => number) => { const v: number[] = []; for (let k = 0; k < 16; k++) { const a = (k / 16) * Math.PI * 2; v.push(f(x + Math.cos(a) * rr, z + Math.sin(a) * rr)); } return v; };
    for (let a = 0; a < 50 && made < want; a++) {
      const big = made === 0 && hash(reg.rx * 3, reg.rz, s + 403) < 0.3, r0 = big ? 70 + hash(a, reg.rx, s + 404) * 70 : 16 + hash(a, reg.rz, s + 405) * 20;
      const x = b0x + 160 + hash(a, reg.rx * 5, s + 406) * (R - 320), z = b0z + 160 + hash(a, reg.rz * 5, s + 407) * (R - 320);
      if (Math.hypot(x - this.start[0], z - this.start[1]) < 260) continue;
      const rim = ring(x, z, r0 * 1.45, this.base), lo = Math.min(...rim), hi = Math.max(...rim);
      if (hi - lo > (big ? 9 : 5)) continue;
      const level = lo - 0.5;
      let ok = !this.near(x, z).road && !this.near(x, z).river;
      for (const q of ring(x, z, r0 * 1.7 + 14, (px, pz) => { const c = this.near(px, pz); return c.road || c.river || c.pad ? 1 : 0; })) if (q) ok = false;
      if (!ok || reg.lakes.some((l) => Math.hypot(l.x - x, l.z - z) < l.r + r0 + 30)) continue;
      const lake: LakeSite = { key: key + '#l' + reg.lakes.length, seed: Math.floor(hash(a, reg.rx + reg.rz * 7, s + 408) * 100) + 1, x, z, r: r0, level, depth: big ? 8 + hash(a, 1, s + 409) * 4 : 3 + hash(a, 2, s + 410) * 2 };
      reg.lakes.push(lake); made++;
      this.addLake(lake, key);
    }
  }

  private addLake(lake: LakeSite, region: string) {
    const id = this.features.length;
    this.features.push({ kind: 3, lake, region });
    const reach = lake.r * 1.4 * 1.65 + 6;
    for (let cz = Math.floor((lake.z - reach) / GRID); cz <= Math.floor((lake.z + reach) / GRID); cz++) for (let cx = Math.floor((lake.x - reach) / GRID); cx <= Math.floor((lake.x + reach) / GRID); cx++) {
      const k = this.cellKey(cx, cz);
      let arr = this.grid.get(k);
      if (!arr) this.grid.set(k, arr = []);
      arr.push({ x: lake.x, z: lake.z, f: id, i: 0, kind: 3, r: reach });
    }
  }

  /** Abandoned concrete frames: alone, away from roads, rivers, lakes and villages, on gentle ground (a hilltop is fine), the ground levelled under them. */
  private placeRuins(reg: Region, key: string, hasStart: boolean) {
    const R = this.o.region, s = this.seed, b0x = reg.rx * R, b0z = reg.rz * R, RR = 62;
    if (!hasStart && hash(reg.rx, reg.rz, s + 601) > 0.33) return;
    const roadPts: P2[] = [];
    for (const rd of reg.roads) for (let i = 0; i < rd.pts.length; i += 2) roadPts.push(rd.pts[i]);
    for (let a = 0; a < 80; a++) {
      let x = b0x + 140 + hash(a, reg.rx * 3, s + 602) * (R - 280), z = b0z + 140 + hash(a, reg.rz * 3, s + 603) * (R - 280);
      if (hasStart) { const an = hash(a, 5, s + 604) * Math.PI * 2, d = 300 + hash(a, 6, s + 605) * 220; x = this.start[0] + Math.cos(an) * d; z = this.start[1] + Math.sin(an) * d; if (x < b0x + 100 || z < b0z + 100 || x > b0x + R - 100 || z > b0z + R - 100) continue; }
      else if (Math.hypot(x - this.start[0], z - this.start[1]) < 260) continue;
      const e = 10, slope = Math.hypot(this.base(x + e, z) - this.base(x - e, z), this.base(x, z + e) - this.base(x, z - e)) / (2 * e);
      if (slope > 0.1) continue;
      let ok = true;
      for (let k = 0; ok && k <= 8; k++) { const q = (k / 8) * Math.PI * 2, c = this.near(k === 8 ? x : x + Math.cos(q) * RR, k === 8 ? z : z + Math.sin(q) * RR); ok = !c.road && !c.river && !c.lake; }
      for (const p of roadPts) if (ok && Math.hypot(p[0] - x, p[1] - z) < RR + 10) ok = false;
      if (ok && reg.buildings.some((b) => Math.hypot(b.x - x, b.z - z) < b.radius + RR + 10)) ok = false;
      if (!ok) continue;
      const site: RuinSite = { key: key + '#r' + reg.ruins.length, seed: Math.floor(hash(a, reg.rx + reg.rz * 7, s + 606) * 1e6) + 1, x, z, y: this.base(x, z), yaw: hash(a, 9, s + 607) * Math.PI * 2, radius: RR };
      reg.ruins.push(site); this.addPad({ x, z, r: 46, h: site.y, m: RR }, key);
      return;
    }
  }

  /** Villages: buildings round each town site, on gentle ground clear of roads and rivers, their fronts turned to the nearest road, the ground levelled under them. */
  private placeBuildings(reg: Region, key: string) {
    const s = this.seed, roadPts: P2[] = [];
    for (const rd of reg.roads) for (let i = 0; i < rd.pts.length; i += 2) roadPts.push(rd.pts[i]);
    const free = (x: number, z: number) => { const c = this.near(x, z); return !c.road && !c.river && !c.lake; };
    reg.sites.forEach((site, ti) => {
      const isStart = site[0] === this.start[0] && site[1] === this.start[1], want = isStart ? 9 : 3 + Math.floor(hash(ti, reg.rx * 7 + reg.rz, s + 301) * 4);
      let made = 0;
      for (let a = 0; a < 90 && made < want; a++) {
        const ang = hash(a, ti * 13 + reg.rx, s + 201) * Math.PI * 2, rad = 36 + hash(a * 7, ti * 5 + reg.rz, s + 202) * 90;
        const x = site[0] + Math.cos(ang) * rad, z = site[1] + Math.sin(ang) * rad;
        const e = 8, slope = Math.hypot(this.base(x + e, z) - this.base(x - e, z), this.base(x, z + e) - this.base(x, z - e)) / (2 * e);
        if (slope > 0.13) continue;
        const plan = planBuilding(Math.floor(hash(a, ti + reg.rx * 3, s + 203) * 1e6) + reg.rz);
        const R = plan.radius, Rs = plan.yard ? Math.hypot(plan.yard.hx, plan.yard.zF) + 2 : R;           // R levels the ground, Rs is the room the fenced yard needs
        // buildings keep OFF the road: the whole plot (footprint and yard) must be clear of every road sample, with a margin
        let roadGap = Infinity;
        for (const p of roadPts) { const dd = Math.hypot(p[0] - x, p[1] - z); if (dd < roadGap) roadGap = dd; }
        if (roadGap < Rs + 9) continue;
        let ok = free(x, z);
        for (let k = 0; ok && k < 8; k++) { const q = (k / 8) * Math.PI * 2; ok = free(x + Math.cos(q) * (Rs + 4), z + Math.sin(q) * (Rs + 4)); }
        if (!ok) continue;
        if (reg.buildings.some((b) => Math.hypot(b.x - x, b.z - z) < b.radius + Rs + 8)) continue;
        let yaw = Math.floor(hash(a, ti, s + 204) * 4) * Math.PI / 2, bd = 160;
        for (const p of roadPts) { const d = Math.hypot(p[0] - x, p[1] - z); if (d < bd) { bd = d; yaw = Math.atan2(p[0] - x, p[1] - z); } }
        const site2: BuildingSite = { key: key + '#b' + reg.buildings.length, seed: plan.seed, kind: plan.kind, x, z, y: this.base(x, z), yaw, radius: Rs };
        reg.buildings.push(site2); made++;
        this.addPad({ x, z, r: R, h: site2.y, m: Rs }, key);
      }
    });
  }

  private addPad(pad: { x: number; z: number; r: number; h: number; m: number }, region: string) {
    const id = this.features.length;
    this.features.push({ kind: 2, pad, region });
    const R = pad.m + 12;
    for (let cz = Math.floor((pad.z - R) / GRID); cz <= Math.floor((pad.z + R) / GRID); cz++) for (let cx = Math.floor((pad.x - R) / GRID); cx <= Math.floor((pad.x + R) / GRID); cx++) {
      const k = this.cellKey(cx, cz);
      let arr = this.grid.get(k);
      if (!arr) this.grid.set(k, arr = []);
      arr.push({ x: pad.x, z: pad.z, f: id, i: 0, kind: 2, r: pad.m });
    }
  }

  private cellKey(cx: number, cz: number) { return (cx + 32768) * 65536 + (cz + 32768); }

  private addFeature(f: Feature, pts: P2[]) {
    const id = this.features.length;
    this.features.push(f);
    pts.forEach(([x, z], i) => {
      const k = this.cellKey(Math.floor(x / GRID), Math.floor(z / GRID));
      let a = this.grid.get(k);
      if (!a) this.grid.set(k, a = []);
      a.push({ x, z, f: id, i, kind: f.kind });
    });
  }

  private rebuildGrid() {
    const keep = new Set(this.regions.keys());
    const old = this.features;
    this.features = []; this.grid = new Map();
    for (const f of old) if (keep.has(f.region)) { if (f.kind === 2) this.addPad(f.pad!, f.region); else if (f.kind === 3) this.addLake(f.lake!, f.region); else this.addFeature(f, f.kind === 0 ? f.road!.pts : f.river!.path); }
  }

  /** Nearest road sample and nearest river sample to a point (within the carve distances). */
  private near(x: number, z: number): { road: Sample | null; roadD: number; river: Sample | null; riverD: number; pad: Sample | null; padD: number; lake: Sample | null; lakeD: number } {
    const cx = Math.floor(x / GRID), cz = Math.floor(z / GRID), sx = x - cx * GRID < GRID / 2 ? -1 : 1, sz = z - cz * GRID < GRID / 2 ? -1 : 1;
    let road: Sample | null = null, river: Sample | null = null, pad: Sample | null = null, lake: Sample | null = null, lakeScore = Infinity, lakeD = 0, rd = ROAD_EDGE * ROAD_EDGE, vd = 17 * 17, padScore = Infinity, padD = 0;
    for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) {
      const list = this.grid.get(this.cellKey(cx + a * sx, cz + b * sz));
      if (!list) continue;
      for (let n = 0; n < list.length; n++) {
        const s = list[n], d = (s.x - x) * (s.x - x) + (s.z - z) * (s.z - z);
        if (s.kind === 0) { if (d < rd) { rd = d; road = s; } }
        else if (s.kind === 1) { if (d < vd) { vd = d; river = s; } }
        else if (s.kind === 3) { const rr = s.r!; if (d < rr * rr) { const q = d / (rr * rr); if (q < lakeScore) { lakeScore = q; lake = s; lakeD = Math.sqrt(d); } } }
        else { const rr = s.r! + 8; if (d < rr * rr) { const q = d / (rr * rr); if (q < padScore) { padScore = q; pad = s; padD = Math.sqrt(d); } } }
      }
    }
    return { road, roadD: Math.sqrt(rd), river, riverD: Math.sqrt(vd), pad, padD, lake, lakeD };
  }
}

/**
 * The water of a lake as a mesh: a fan of rings out to just inside the waterline (the shore of the basin passes through the surface there), at `level`. UV u runs 0.5 at the
 * middle to 1 at the edge but stays near 0.5 until close to the shore (so the foam of `Material.water` is a thin band), v follows the world z; use it with a water material
 * whose `ripple` is NEGATIVE to make the waves follow the world position instead of the UVs.
 */
export function lakeGeometry(l: LakeSite): { positions: number[]; normals: number[]; uvs: number[]; indices: number[] } {
  const rings = 7, seg = 56, pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
  pos.push(l.x, l.level + 0.03, l.z); nrm.push(0, 1, 0); uv.push(0.5, l.z / 6);
  for (let k = 1; k <= rings; k++) {
    const f = k / rings;
    for (let s = 0; s < seg; s++) {
      const a = (s / seg) * Math.PI * 2, rr = lakeRadius(l, a) * 0.992 * f;
      const x = l.x + Math.cos(a) * rr, z = l.z + Math.sin(a) * rr;
      pos.push(x, l.level + 0.03, z); nrm.push(0, 1, 0); uv.push(0.5 + 0.5 * Math.pow(f, 7), z / 6);
    }
  }
  for (let s = 0; s < seg; s++) idx.push(0, 1 + ((s + 1) % seg), 1 + s);
  for (let k = 1; k < rings; k++) for (let s = 0; s < seg; s++) {
    const a = 1 + (k - 1) * seg + s, b = 1 + (k - 1) * seg + ((s + 1) % seg), c = 1 + k * seg + s, d = 1 + k * seg + ((s + 1) % seg);
    idx.push(a, b, c, b, d, c);
  }
  return { positions: pos, normals: nrm, uvs: uv, indices: idx };
}

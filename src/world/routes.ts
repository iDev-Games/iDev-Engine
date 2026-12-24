import { fbm } from '../foliage/noise';

/**
 * NATURAL ROADS: route planning over any ground (a `Terrain`, a planet's heightmap: anything with `heightAt`). `planRoute` finds the cheapest way between two
 * points with A* on a coarse grid, where steep ground costs a lot (a road goes round a hill, follows a valley, crosses a ridge at the saddle), plus a little
 * noise so it meanders instead of running ruler-straight; `roadNetwork` picks settlement sites on gentle ground and connects them like real roads are connected
 * (a minimum spanning tree, so everything is reachable, plus a few shortcuts so there are loops). The result is plain waypoints: give them to a road builder
 * (the world example's `buildRoad` levels, paints and clears the ground along a Catmull-Rom spline through them). Pure code, no GPU, Node-safe.
 */
export interface RouteGround { heightAt(x: number, z: number): number }

export interface RouteOptions {
  /** Grid spacing of the search (cells). Coarser is faster and straighter; 10 is a good size for a road. */
  step?: number;
  /** World bounds the route must stay inside: [minX, minZ, maxX, maxZ]. */
  bounds?: [number, number, number, number];
  /** How much a slope costs: a segment's cost is length x (1 + slopeCost x (slope - flat)^2) with slope = rise / run. Default 80. */
  slopeCost?: number;
  /** Slopes below this cost nothing extra (default 0.05). */
  flat?: number;
  /** Routes never cross ground steeper than this (default 0.5 = 27 degrees). */
  maxSlope?: number;
  /** 0..1: how much the cost wobbles with noise so the road meanders (default 0.25). */
  wander?: number;
  /** Extra cost multiplier (>= 0) at a point: water, a building, a forest you would rather not cut. Return a large number to forbid it. */
  extra?: (x: number, z: number) => number;
  /** How far outside the two end points' box the search may go (cells, default 220). */
  margin?: number;
  seed?: number;
}

class Heap {
  private a: number[] = [];
  private k: number[] = [];
  get size() { return this.a.length; }
  push(item: number, key: number) {
    let i = this.a.length; this.a.push(item); this.k.push(key);
    while (i > 0) { const p = (i - 1) >> 1; if (this.k[p] <= this.k[i]) break; [this.a[p], this.a[i]] = [this.a[i], this.a[p]]; [this.k[p], this.k[i]] = [this.k[i], this.k[p]]; i = p; }
  }
  pop(): number {
    const top = this.a[0], la = this.a.pop()!, lk = this.k.pop()!;
    if (this.a.length) {
      this.a[0] = la; this.k[0] = lk;
      let i = 0;
      for (;;) { const l = 2 * i + 1, r = l + 1; let s = i; if (l < this.a.length && this.k[l] < this.k[s]) s = l; if (r < this.a.length && this.k[r] < this.k[s]) s = r; if (s === i) break; [this.a[s], this.a[i]] = [this.a[i], this.a[s]]; [this.k[s], this.k[i]] = [this.k[i], this.k[s]]; i = s; }
    }
    return top;
  }
}

/** The cheapest route from `from` to `to` as waypoints [x, z] (start and end included, a waypoint about every 3 grid steps, ready for a spline). Returns null when no route exists inside the bounds. */
export function planRoute(ground: RouteGround, from: [number, number], to: [number, number], o: RouteOptions = {}): [number, number][] | null {
  const G = o.step ?? 10, slopeCost = o.slopeCost ?? 80, flat = o.flat ?? 0.05, maxSlope = o.maxSlope ?? 0.5, wander = o.wander ?? 0.25, margin = o.margin ?? 220, seed = o.seed ?? 1;
  let x0 = Math.min(from[0], to[0]) - margin, x1 = Math.max(from[0], to[0]) + margin, z0 = Math.min(from[1], to[1]) - margin, z1 = Math.max(from[1], to[1]) + margin;
  if (o.bounds) { x0 = Math.max(x0, o.bounds[0]); z0 = Math.max(z0, o.bounds[1]); x1 = Math.min(x1, o.bounds[2]); z1 = Math.min(z1, o.bounds[3]); }
  const W = Math.max(2, Math.ceil((x1 - x0) / G) + 1), H = Math.max(2, Math.ceil((z1 - z0) / G) + 1);
  const px = (i: number) => x0 + i * G, pz = (j: number) => z0 + j * G;
  const hs = new Float32Array(W * H), ex = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    hs[j * W + i] = ground.heightAt(px(i), pz(j));
    ex[j * W + i] = (1 + wander * (2 * fbm(px(i) * 0.012, pz(j) * 0.012, 3, seed + 3) - 1)) * (o.extra ? 1 + Math.max(0, o.extra(px(i), pz(j))) : 1);
  }
  const clampI = (v: number, n: number) => Math.max(0, Math.min(n - 1, v));
  const si = clampI(Math.round((from[0] - x0) / G), W), sj = clampI(Math.round((from[1] - z0) / G), H), ti = clampI(Math.round((to[0] - x0) / G), W), tj = clampI(Math.round((to[1] - z0) / G), H);
  const start = sj * W + si, goal = tj * W + ti;
  const dist = new Float32Array(W * H).fill(Infinity), prev = new Int32Array(W * H).fill(-1), done = new Uint8Array(W * H);
  const heap = new Heap();
  dist[start] = 0; heap.push(start, Math.hypot(ti - si, tj - sj) * G);
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  while (heap.size) {
    const u = heap.pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === goal) break;
    const ui = u % W, uj = (u / W) | 0;
    for (const [di, dj] of dirs) {
      const vi = ui + di, vj = uj + dj;
      if (vi < 0 || vj < 0 || vi >= W || vj >= H) continue;
      const v = vj * W + vi;
      if (done[v]) continue;
      const run = Math.hypot(di, dj) * G, slope = Math.abs(hs[v] - hs[u]) / run;
      if (slope > maxSlope) continue;
      const extraSlope = Math.max(0, slope - flat);
      const c = dist[u] + run * (1 + slopeCost * extraSlope * extraSlope) * 0.5 * (ex[u] + ex[v]);
      if (c < dist[v]) { dist[v] = c; prev[v] = u; heap.push(v, c + Math.hypot(ti - vi, tj - vj) * G); }
    }
  }
  if (!done[goal]) return null;
  const nodes: [number, number][] = [];
  for (let u = goal; u >= 0; u = prev[u]) nodes.push([px(u % W), pz((u / W) | 0)]);
  nodes.reverse();
  nodes[0] = [from[0], from[1]]; nodes[nodes.length - 1] = [to[0], to[1]];
  // thin it: a waypoint about every 3 grid steps (the spline smooths the rest)
  const out: [number, number][] = [nodes[0]];
  for (let i = 3; i < nodes.length - 1; i += 3) out.push(nodes[i]);
  out.push(nodes[nodes.length - 1]);
  return out;
}

export interface NetworkOptions extends RouteOptions {
  /** How many settlement sites to place (default 7). */
  sites?: number;
  /** Sites are at least this far apart (cells, default 260). */
  spacing?: number;
  /** Sites avoid ground steeper than this (default 0.12) and keep this far from the bounds (cells, default 150). */
  siteSlope?: number;
  inset?: number;
  /** Extra shortcut roads on top of the spanning tree (default 2). */
  loops?: number;
  /** Fixed sites to include (e.g. where the player starts). */
  fixed?: [number, number][];
}

/** Sites and the roads between them: `{ sites, roads }` where each road is a list of waypoints. */
export function roadNetwork(ground: RouteGround, bounds: [number, number, number, number], o: NetworkOptions = {}): { sites: [number, number][]; roads: [number, number][][] } {
  const n = o.sites ?? 7, spacing = o.spacing ?? 260, maxSl = o.siteSlope ?? 0.12, inset = o.inset ?? 150, seed = o.seed ?? 1;
  const sites: [number, number][] = [...(o.fixed ?? [])];
  const rnd = (a: number, b: number) => fbm(a * 12.9898 + seed * 3.1, b * 78.233 + seed, 1, seed) ;
  let tries = 0;
  while (sites.length < n && tries++ < 4000) {
    const u = (Math.sin(tries * 12.9898 + seed * 78.233) * 43758.5453) % 1, v = (Math.sin(tries * 39.346 + seed * 11.135) * 24634.6345) % 1;
    const x = bounds[0] + inset + Math.abs(u) * (bounds[2] - bounds[0] - 2 * inset), z = bounds[1] + inset + Math.abs(v) * (bounds[3] - bounds[1] - 2 * inset);
    const e = 6, sl = Math.hypot(ground.heightAt(x + e, z) - ground.heightAt(x - e, z), ground.heightAt(x, z + e) - ground.heightAt(x, z - e)) / (2 * e);
    if (sl > maxSl) continue;
    if (sites.some((s) => Math.hypot(s[0] - x, s[1] - z) < spacing)) continue;
    sites.push([x, z]);
  }
  void rnd;
  // minimum spanning tree (Prim), then the shortest missing links as loops
  const edges: [number, number][] = [];
  const inTree = new Set<number>([0]);
  while (inTree.size < sites.length) {
    let best: [number, number] | null = null, bd = Infinity;
    for (const a of inTree) for (let b = 0; b < sites.length; b++) if (!inTree.has(b)) { const d = Math.hypot(sites[a][0] - sites[b][0], sites[a][1] - sites[b][1]); if (d < bd) { bd = d; best = [a, b]; } }
    if (!best) break;
    edges.push(best); inTree.add(best[1]);
  }
  const have = new Set(edges.map(([a, b]) => Math.min(a, b) + ',' + Math.max(a, b)));
  const extra: { a: number; b: number; d: number }[] = [];
  for (let a = 0; a < sites.length; a++) for (let b = a + 1; b < sites.length; b++) if (!have.has(a + ',' + b)) extra.push({ a, b, d: Math.hypot(sites[a][0] - sites[b][0], sites[a][1] - sites[b][1]) });
  extra.sort((p, q) => p.d - q.d);
  for (const e of extra.slice(0, o.loops ?? 2)) edges.push([e.a, e.b]);
  const roads: [number, number][][] = [];
  for (const [a, b] of edges) {
    const r = planRoute(ground, sites[a], sites[b], { ...o, bounds });
    if (r) roads.push(r);
  }
  return { sites, roads };
}

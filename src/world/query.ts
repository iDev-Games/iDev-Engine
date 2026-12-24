/**
 * World queries: one ray against everything solid (the terrain, buildings, rigid bodies and anything of your own), for bullets,
 * line of sight and "what is in front of me". Node-safe, CPU only.
 *
 * ```ts
 * const q = new WorldQuery().addTerrain(engine.terrain!).addPhysics(engine.physics!).addBuildings(() => buildings);
 * q.cast(eye, dir, 80);                 // nearest hit { distance, point, normal, kind } or null
 * q.visible(zombieEye, playerEye);      // false when a wall, hill or tree trunk is in between
 * ```
 * Walls are the solid boxes of a `Building` (doorways and window openings are open; closed doors block, open doors do not; glass does
 * not block). Trees and boulders are rigid bodies in the world demo, so `addPhysics` covers them.
 * @experimental
 */
import type { Building, Box } from './buildings';

type V3 = [number, number, number];

export interface WorldHit {
  distance: number;
  point: V3;
  normal: V3;
  /** Which source answered: 'terrain', 'building', 'body' or the name you gave `add`. */
  kind: string;
  /** The Building or RigidBody hit, when there is one. */
  object?: unknown;
}

/** A source of solids: the nearest hit along a unit ray within `max`, or null. */
export type RaySource = (origin: V3, dir: V3, max: number) => { distance: number; normal: V3; object?: unknown } | null;

interface TerrainLike { heightAt(x: number, z: number): number }
interface PhysicsLike { raycast(origin: V3, dir: V3, max?: number): { body: unknown; distance: number; point: V3; normal: V3 } | null }

const len = (v: V3) => Math.hypot(v[0], v[1], v[2]);

/** Ray against an axis-aligned box: entry distance and the face normal, or null (also null when the origin is inside). */
function rayBox(o: V3, d: V3, b: Box): { t: number; n: V3 } | null {
  let t0 = 0, t1 = Infinity, axis = -1, sign = 0;
  const lo = [b.x0, b.y0, b.z0], hi = [b.x1, b.y1, b.z1];
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < 1e-12) { if (o[a] < lo[a] || o[a] > hi[a]) return null; continue; }
    let ta = (lo[a] - o[a]) / d[a], tb = (hi[a] - o[a]) / d[a], s = -1;
    if (ta > tb) { const t = ta; ta = tb; tb = t; s = 1; }
    if (ta > t0) { t0 = ta; axis = a; sign = s; }
    if (tb < t1) t1 = tb;
    if (t0 > t1) return null;
  }
  if (axis < 0) return null;
  const n: V3 = [0, 0, 0]; n[axis] = sign;
  return { t: t0, n };
}

/** Ray against a capsule (segment a-b, radius r) by sampling the closest approach and refining: entry distance or null. `d` is a unit vector. */
function rayCapsule(o: V3, d: V3, a: V3, b: V3, r: number): number | null {
  const ab: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  const dist = (t: number): number => {
    const p: V3 = [o[0] + d[0] * t - a[0], o[1] + d[1] * t - a[1], o[2] + d[2] * t - a[2]];
    const s = L2 > 1e-12 ? Math.min(1, Math.max(0, (p[0] * ab[0] + p[1] * ab[1] + p[2] * ab[2]) / L2)) : 0;
    return Math.hypot(p[0] - ab[0] * s, p[1] - ab[1] * s, p[2] - ab[2] * s);
  };
  // the ray point nearest the segment axis (the distance to a segment is convex along the ray), by ternary search over a bounded range
  const far = Math.hypot(a[0] - o[0], a[1] - o[1], a[2] - o[2]) + Math.hypot(ab[0], ab[1], ab[2]) + r + 1;
  let lo = 0, hi = far;
  for (let i = 0; i < 40; i++) { const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3; if (dist(m1) < dist(m2)) hi = m2; else lo = m1; }
  const tc = (lo + hi) / 2;
  if (dist(tc) > r) return null;
  let t0 = 0, t1 = tc;                                              // entry: the first t where the distance drops to r
  if (dist(0) <= r) return null;                                    // the origin is inside
  for (let i = 0; i < 30; i++) { const m = (t0 + t1) / 2; if (dist(m) > r) t0 = m; else t1 = m; }
  return t1;
}

export class WorldQuery {
  private sources: { name: string; fn: RaySource }[] = [];

  /** Add your own solids: `q.add('shield', (o, d, max) => ...)`. `d` is a unit vector. */
  add(name: string, fn: RaySource): this { this.sources.push({ name, fn }); return this; }

  /** The ground: anything that has `heightAt(x, z)` (a `Terrain`, or `{ heightAt: (x, z) => 0 }`). Marches in steps of `step` cells and refines the crossing. */
  addTerrain(t: TerrainLike, step = 1): this {
    return this.add('terrain', (o, d, max) => {
      if (o[1] < t.heightAt(o[0], o[2]) && d[1] <= 0) return null;                    // under ground and looking down: nothing to hit
      const lim = Math.min(max, 4000);
      let prev = 0, prevAbove = o[1] - t.heightAt(o[0], o[2]) >= 0;
      for (let s = step; ; s += step) {
        const k = Math.min(s, lim), above = o[1] + d[1] * k - t.heightAt(o[0] + d[0] * k, o[2] + d[2] * k) >= 0;
        if (above !== prevAbove) {
          let a = prev, b = k;
          for (let i = 0; i < 12; i++) { const m = (a + b) / 2, up = o[1] + d[1] * m - t.heightAt(o[0] + d[0] * m, o[2] + d[2] * m) >= 0; if (up === prevAbove) a = m; else b = m; }
          const x = o[0] + d[0] * b, z = o[2] + d[2] * b, e = 0.5;
          const gx = t.heightAt(x - e, z) - t.heightAt(x + e, z), gz = t.heightAt(x, z - e) - t.heightAt(x, z + e), nl = Math.hypot(gx, 2 * e, gz);
          return { distance: b, normal: [gx / nl, 2 * e / nl, gz / nl] };
        }
        if (k >= lim) return null;
        prev = k; prevAbove = above;
      }
    });
  }

  /** Rigid bodies (and so the trees, boulders and cars of the world demo): `engine.physics`. */
  addPhysics(p: PhysicsLike): this {
    return this.add('body', (o, d, max) => { const h = p.raycast(o, d, max); return h ? { distance: h.distance, normal: h.normal, object: h.body } : null; });
  }

  /** Buildings: a list or a function returning the current list (so streaming villages work). Walls, floors, railings, fence and closed doors block. */
  addBuildings(list: Building[] | (() => Iterable<Building>)): this {
    return this.add('building', (o, d, max) => {
      let best: { distance: number; normal: V3; object?: unknown } | null = null;
      for (const b of typeof list === 'function' ? list() : list) {
        // cheap reject: the ray's closest approach to the building's centre against its radius
        const cx = b.x - o[0], cy = (b.y + 3) - o[1], cz = b.z - o[2], tc = Math.max(0, Math.min(max, cx * d[0] + cy * d[1] + cz * d[2]));
        const R = b.plan.radius + (b.plan.yard ? 14 : 0) + 6;
        if (Math.hypot(cx - d[0] * tc, cy - d[1] * tc, cz - d[2] * tc) > R + 8) continue;
        // into the building's frame (local x,z turned by yaw, y relative to the floor)
        const [lx, lz] = b.toLocal(o[0], o[2]), ex = b.toLocal(o[0] + d[0], o[2] + d[2]);
        const lo: V3 = [lx, o[1] - b.y, lz], ld: V3 = [ex[0] - lx, d[1], ex[1] - lz];
        const boxes: Box[] = [...b.model.solids];
        for (let i = 0; i < b.open.length; i++) {
          if (b.swing[i] > 0.5) continue;
          const dm = b.model.doors[i], l = dm.leaf;
          boxes.push({ x0: dm.pivot[0] + l.x0, y0: l.y0, z0: dm.pivot[2] + l.z0, x1: dm.pivot[0] + l.x1, y1: l.y1, z1: dm.pivot[2] + l.z1 });
        }
        for (const bx of boxes) {
          const h = rayBox(lo, ld, bx);
          if (!h || h.t > max || (best && h.t >= best.distance)) continue;
          // the normal back into world space (rotate x,z by -yaw)
          const cs = Math.cos(b.yaw), sn = Math.sin(b.yaw);
          best = { distance: h.t, normal: [h.n[0] * cs + h.n[2] * sn, h.n[1], -h.n[0] * sn + h.n[2] * cs], object: b };
        }
      }
      return best;
    });
  }

  /**
   * People, animals, zombies: upright capsules. `list` returns what exists now, each `{ position (the feet), height, radius, object }`; a hit reports kind 'character' and your `object`.
   * (Cheap: one ray-segment test each, so a few hundred are fine.)
   */
  addCapsules(list: () => Iterable<{ position: V3; height: number; radius: number; object?: unknown }>): this {
    return this.add('character', (o, d, max) => {
      let best: { distance: number; normal: V3; object?: unknown } | null = null;
      for (const c of list()) {
        const a: V3 = [c.position[0], c.position[1] + c.radius, c.position[2]], b: V3 = [c.position[0], c.position[1] + Math.max(c.radius, c.height - c.radius), c.position[2]];
        const h = rayCapsule(o, d, a, b, c.radius);
        if (h !== null && h <= max && (!best || h < best.distance)) {
          const p: V3 = [o[0] + d[0] * h, o[1] + d[1] * h, o[2] + d[2] * h], y = Math.min(b[1], Math.max(a[1], p[1])), nv: V3 = [p[0] - a[0], p[1] - y, p[2] - a[2]], nl = Math.hypot(nv[0], nv[1], nv[2]) || 1;
          best = { distance: h, normal: [nv[0] / nl, nv[1] / nl, nv[2] / nl], object: c.object };
        }
      }
      return best;
    });
  }

  /** The nearest solid along a ray (`dir` need not be unit length), or null. `ignore` skips sources by name (`['body']`, e.g. so a bullet fired from a car does not hit the car). */
  cast(origin: V3, dir: V3, maxDistance = Infinity, ignore: string[] = []): WorldHit | null {
    const n = len(dir);
    if (n < 1e-12) return null;
    const d: V3 = [dir[0] / n, dir[1] / n, dir[2] / n];
    let best: WorldHit | null = null;
    for (const s of this.sources) {
      if (ignore.includes(s.name)) continue;
      const h = s.fn(origin, d, best ? best.distance : maxDistance);
      if (h && h.distance >= 0 && h.distance <= maxDistance && (!best || h.distance < best.distance)) {
        best = { distance: h.distance, point: [origin[0] + d[0] * h.distance, origin[1] + d[1] * h.distance, origin[2] + d[2] * h.distance], normal: h.normal, kind: s.name, object: h.object };
      }
    }
    return best;
  }

  /** Can `from` see `to`? False when any solid is between them (`margin` cells short of the target are ignored, so a target standing on the ground does not hide itself). */
  visible(from: V3, to: V3, margin = 0.3, ignore: string[] = []): boolean {
    const d: V3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]], dist = len(d);
    if (dist <= margin) return true;
    return !this.cast(from, d, dist - margin, ignore);
  }
}

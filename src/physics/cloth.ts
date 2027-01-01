/**
 * CLOTH, HAIR AND ROPE, ready to hang on things: `Cloth.rope`, `.ribbon`, `.sheet` (flags, capes, washing), `.skirt` and `.hair`. Each is a mesh driven by a `ClothSim`; pin points
 * to world positions or to nodes (a rig's `head`), give it the body to stay out of, and call `engine.addCloth(it)` once.
 */
import { ClothSim, type V3 } from './clothSim';
import { Geometry } from '../render/geometry';
import { Material } from '../render/material';
import { Mesh, type Object3D } from '../render/sceneMesh';

/** A point that may move: a fixed world position, or a place on a node (`at` in the node's own space): a rig joint, a car, anything in the scene. */
export type ClothAnchor = V3 | { node: Object3D; at?: V3 };

/** Something the cloth stays out of: a ball at `at`, or a capsule from `from` to `to`. Radii are in cells. */
export type Collider = { at: ClothAnchor; radius: number } | { from: ClothAnchor; to: ClothAnchor; radius: number };

export interface ClothOptions {
  /** Colour (hex) of the default material, or give your own `material`. */
  color?: number;
  material?: Material;
  /** Bodies to stay out of. */
  colliders?: Collider[];
  /** Ground height (a number, or a function of x and z); default none. */
  ground?: number | ((x: number, z: number) => number);
  /** Wind velocity in cells per second (change `cloth.sim.wind` any time). */
  wind?: V3;
  /** How strongly the air takes hold of it (`sim.drag`). */
  drag?: number;
  gravity?: number;
}

export interface RopeOptions extends ClothOptions {
  from: ClothAnchor;
  /** Hold the far end too (a clothes line, a chain of bunting). Without it the rope hangs or swings free from `from`. */
  to?: ClothAnchor;
  /** Length in cells. With `to`, default the distance between the two plus `slack`. */
  length?: number;
  /** With `to` and no `length`: how much longer than the straight line (default 0.05 = 5%). */
  slack?: number;
  segments?: number;
  /** Radius in cells (default 0.06). */
  radius?: number;
}

export interface RibbonOptions extends ClothOptions {
  from: ClothAnchor;
  to?: ClothAnchor;
  length?: number;
  segments?: number;
  /** Width at the top and at the end, in cells (default [0.2, 0.12]). */
  width?: number | [number, number];
}

export interface SheetOptions extends ClothOptions {
  /** The top edge: two corners (the sheet hangs straight down from them until the simulation takes over). */
  topLeft: ClothAnchor;
  topRight: ClothAnchor;
  /** How far it hangs, in cells. */
  drop: number;
  /** Points across and down (default 14 x 14). */
  columns?: number;
  rows?: number;
  /** Which points are held: `'top'` (the whole top edge, default), `'corners'`, `'left'` (a flag on a pole), or your own (column, row) => boolean. */
  pinned?: 'top' | 'corners' | 'left' | ((column: number, row: number) => boolean);
}

export interface SkirtOptions extends ClothOptions {
  /** The middle of the waist (a rig's pelvis: `{ node: rig.nodes.pelvis }`). */
  waist: ClothAnchor;
  /** Radius at the waist, and of the hem hanging straight down. */
  radius?: number;
  hem?: number;
  length: number;
  /** Points round and down (default 28 x 9). */
  around?: number;
  rows?: number;
}

export interface HairOptions extends ClothOptions {
  /** What the hair grows from (a rig's head). */
  on: Object3D;
  /** The skull in `on`'s space: where its middle is and how big it is (default: the engine's human head). */
  skull?: { at: V3; radius: number };
  /** Length in cells (default 0.9). */
  length?: number;
  /** Simulated locks (default 110) and points along each (default 7). */
  locks?: number;
  segments?: number;
  /** Strands drawn around each lock (default 7) and the width of one (default 0.03 cells). */
  strands?: number;
  width?: number;
  /** How far back and down from the crown hair grows: 0 = only the top, 1 = to the nape (default 0.75). */
  coverage?: number;
  seed?: number;
}

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => mul(a, 1 / (len(a) || 1));
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Where an anchor is now (nodes' world matrices must be up to date). */
function where(a: ClothAnchor, out: V3 = [0, 0, 0]): V3 {
  if (Array.isArray(a)) { out[0] = a[0]; out[1] = a[1]; out[2] = a[2]; return out; }
  const m = a.node.worldMatrix, [x, y, z] = a.at ?? [0, 0, 0];
  out[0] = m[0] * x + m[4] * y + m[8] * z + m[12];
  out[1] = m[1] * x + m[5] * y + m[9] * z + m[13];
  out[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  return out;
}
const nodeOf = (a: ClothAnchor): Object3D | null => (Array.isArray(a) ? null : a.node);
function refresh(nodes: Iterable<Object3D>): void {
  const tops = new Set<Object3D>();
  for (const n of nodes) { let t = n; while (t.parent) t = t.parent; tops.add(t); }
  for (const t of tops) t.updateWorldMatrix();
}

interface Built {
  points: number[];
  links: [number, number, number][];
  pins: { i: number; anchor: ClothAnchor }[];
  vertices: number;
  indices: number[];
  /** Write the mesh from the points. `eye` is the camera (hair and ribbons turn to face it). */
  draw(p: ArrayLike<number>, positions: Float32Array, normals: Float32Array, eye: V3 | null): void;
  colors?: Uint8Array;
}

/** A piece of cloth, hair or rope in the world. Make one with the static methods. @experimental */
export class Cloth {
  /** The mesh that shows it (`engine.addCloth` adds it to the scene). Change its material freely. */
  readonly mesh: Mesh;
  /** The simulation: `wind`, `gravity`, `drag`, `iterations`, `pos`. */
  readonly sim: ClothSim;
  /** Hold it still (drawn as it is). */
  paused = false;
  private pins: { i: number; anchor: ClothAnchor }[];
  private solids: Collider[];
  private start: Float32Array;
  private built: Built;
  private nodes = new Set<Object3D>();
  private last: V3[] = [];

  private constructor(make: () => Built, o: ClothOptions, material: () => Material, anchors: ClothAnchor[]) {
    for (const a of anchors) { const n = nodeOf(a); if (n) this.nodes.add(n); }
    for (const c of o.colliders ?? []) for (const a of 'at' in c ? [c.at] : [c.from, c.to]) { const n = nodeOf(a); if (n) this.nodes.add(n); }
    refresh(this.nodes);
    const b = (this.built = make());
    this.pins = b.pins;
    this.solids = o.colliders ?? [];
    this.sim = new ClothSim(b.points, b.links, b.pins.map((p) => p.i));
    this.start = Float32Array.from(b.points);
    if (o.wind) this.sim.wind = [...o.wind];
    if (o.drag !== undefined) this.sim.drag = o.drag;
    if (o.gravity !== undefined) this.sim.gravity = o.gravity;
    const ground = o.ground;
    if (ground !== undefined) this.sim.ground = typeof ground === 'number' ? () => ground : ground;
    const geometry = new Geometry({ positions: new Float32Array(b.vertices * 3), normals: new Float32Array(b.vertices * 3), uvs: new Float32Array(b.vertices * 2), colors: b.colors, indices: b.indices });
    this.mesh = new Mesh(geometry, o.material ?? material());
    this.mesh.autoBatch = false;
    this.mesh.name = 'cloth';
    this.place();
    this.last = this.pins.map((p) => where(p.anchor));
    this.draw(null);
  }

  /** Put the pins and colliders where their anchors are now. Returns how far the pins have jumped together (a teleport). */
  private place(): void {
    const s = this.sim;
    for (const { i, anchor } of this.pins) { const w = where(anchor); s.pin(i, w[0], w[1], w[2]); }
    s.spheres.length = 0;
    s.capsules.length = 0;
    for (const c of this.solids) {
      if ('at' in c) s.spheres.push({ centre: where(c.at), radius: c.radius });
      else s.capsules.push({ from: where(c.from), to: where(c.to), radius: c.radius });
    }
  }

  /** Advance and redraw (what `engine.addCloth` calls every frame). `eye` is the camera position. */
  update(dt: number, eye: V3 | null = null): void {
    if (this.paused) return;
    refresh(this.nodes);
    // a pin that leaps (a respawn, a teleport) takes the whole thing with it, instead of dragging it across the world
    if (this.pins.length) {
      const now = where(this.pins[0].anchor), was = this.last[0] ?? now, d = sub(now, was);
      if (len(d) > 6) this.sim.shift(d[0], d[1], d[2]);
    }
    this.place();
    if (this.pins.length) this.last[0] = where(this.pins[0].anchor);
    this.sim.step(dt);
    this.draw(eye);
  }

  /** Hang it again as it started, moved to where its first pin is now. */
  reset(): void {
    refresh(this.nodes);
    const s = this.sim;
    s.pos.set(this.start);
    s.prev.set(this.start);
    if (this.pins.length) {
      const { i, anchor } = this.pins[0], w = where(anchor);
      s.shift(w[0] - this.start[i * 3], w[1] - this.start[i * 3 + 1], w[2] - this.start[i * 3 + 2]);
    }
    this.place();
    this.draw(null);
  }

  private draw(eye: V3 | null): void {
    const g = this.mesh.geometry;
    this.built.draw(this.sim.pos, g.positions, g.normals, eye);
    g.touch();
  }

  // ------------------------------------------------------------------------------------------------------------------ builders

  /** A rope, cable, chain or vine: a round tube. Held at `from` (and `to`). */
  static rope(o: RopeOptions): Cloth {
    return new Cloth(() => {
      const n = o.segments ?? 20, sides = 6, radius = o.radius ?? 0.06;
      const line = strandPoints(o.from, o.to, o.length, o.slack, n);
      const indices: number[] = [];
      for (let j = 0; j < n; j++) for (let s = 0; s < sides; s++) {
        const a = j * sides + s, b = j * sides + ((s + 1) % sides), c = a + sides, d = b + sides;
        indices.push(a, b, d, a, d, c);
      }
      return {
        ...line, vertices: (n + 1) * sides, indices,
        draw(p, P, N) {
          let side: V3 = [1, 0, 0];
          for (let j = 0; j <= n; j++) {
            const here: V3 = [p[j * 3], p[j * 3 + 1], p[j * 3 + 2]];
            const t = tangent(p, 0, j, n);
            side = carry(side, t);
            const up = cross(t, side);
            for (let s = 0; s < sides; s++) {
              const a = (s / sides) * Math.PI * 2, nx = side[0] * Math.cos(a) + up[0] * Math.sin(a), ny = side[1] * Math.cos(a) + up[1] * Math.sin(a), nz = side[2] * Math.cos(a) + up[2] * Math.sin(a), v = (j * sides + s) * 3;
              N[v] = nx; N[v + 1] = ny; N[v + 2] = nz;
              P[v] = here[0] + nx * radius; P[v + 1] = here[1] + ny * radius; P[v + 2] = here[2] + nz * radius;
            }
          }
        },
      };
    }, { drag: 0.3, ...o }, () => new Material({ color: o.color ?? 0x8a6f4a, roughness: 0.95 }), o.to ? [o.from, o.to] : [o.from]);
  }

  /** A flat ribbon or strap. */
  static ribbon(o: RibbonOptions): Cloth {
    return new Cloth(() => {
      const n = o.segments ?? 14, w = typeof o.width === 'number' ? [o.width, o.width] : o.width ?? [0.2, 0.12];
      const line = strandPoints(o.from, o.to, o.length ?? 2, 0.05, n);
      const indices: number[] = [];
      for (let j = 0; j < n; j++) indices.push(j * 2, j * 2 + 1, j * 2 + 3, j * 2, j * 2 + 3, j * 2 + 2);
      return {
        ...line, vertices: (n + 1) * 2, indices,
        draw(p, P, N) {
          let side: V3 = [1, 0, 0];
          for (let j = 0; j <= n; j++) {
            const t = tangent(p, 0, j, n);
            side = carry(side, t);
            const face = cross(side, t), half = (w[0] + (w[1] - w[0]) * (j / n)) / 2;
            for (let e = 0; e < 2; e++) {
              const v = (j * 2 + e) * 3, k = e ? half : -half;
              for (let c = 0; c < 3; c++) { P[v + c] = p[j * 3 + c] + side[c] * k; N[v + c] = face[c]; }
            }
          }
        },
      };
    }, { drag: 2.5, ...o }, () => new Material({ color: o.color ?? 0xc0283a, roughness: 0.6 }), o.to ? [o.from, o.to] : [o.from]);
  }

  /** A rectangle of cloth: a flag (`pinned: 'left'`), a cape, a curtain, washing on a line. */
  static sheet(o: SheetOptions): Cloth {
    return new Cloth(() => {
      const nx = Math.max(2, o.columns ?? 14), ny = Math.max(2, o.rows ?? 14), a = where(o.topLeft), b = where(o.topRight);
      const points: number[] = [], pins: Built['pins'] = [];
      const rule = typeof o.pinned === 'function' ? o.pinned : o.pinned === 'left' ? (c: number) => c === 0 : o.pinned === 'corners' ? (c: number, r: number) => r === 0 && (c === 0 || c === nx - 1) : (_c: number, r: number) => r === 0;
      const at = (c: number, r: number) => r * nx + c;
      for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
        const u = c / (nx - 1), down = (o.drop * r) / (ny - 1);
        points.push(a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u - down, a[2] + (b[2] - a[2]) * u);
        if (!rule(c, r)) continue;
        // a pinned point rides on the top edge's anchors: between the two corners, and below them by the drop
        const anchor = u <= 0.5 ? o.topLeft : o.topRight, from = where(anchor);
        const offset = sub([points[points.length - 3], points[points.length - 2], points[points.length - 1]], from);
        pins.push({ i: at(c, r), anchor: attach(anchor, offset) });
      }
      const indices: number[] = [];
      for (let r = 0; r < ny - 1; r++) for (let c = 0; c < nx - 1; c++) indices.push(at(c, r), at(c, r + 1), at(c + 1, r), at(c + 1, r), at(c, r + 1), at(c + 1, r + 1));
      return { points, links: gridLinks(nx, ny, false), pins, vertices: nx * ny, indices, draw: (p, P, N) => gridDraw(p, P, N, nx, ny, false) };
    }, { drag: 2, ...o }, () => new Material({ color: o.color ?? 0x2a4a9a, roughness: 0.85 }), [o.topLeft, o.topRight]);
  }

  /** A skirt, coat tail or tunic: a tube of cloth held round the waist. Give it the legs as capsules. */
  static skirt(o: SkirtOptions): Cloth {
    return new Cloth(() => {
      const nx = Math.max(6, o.around ?? 28), ny = Math.max(3, o.rows ?? 9), top = o.radius ?? 0.36, hem = o.hem ?? top * 2;
      const mid = where(o.waist), node = nodeOf(o.waist);
      const points: number[] = [], pins: Built['pins'] = [];
      for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
        const a = (c / nx) * Math.PI * 2, f = r / (ny - 1), rad = top + (hem - top) * f;
        const offset: V3 = [Math.sin(a) * rad, -o.length * f, Math.cos(a) * rad * 0.8];
        const local: V3 = node ? add((o.waist as { at?: V3 }).at ?? [0, 0, 0], offset) : add(mid, offset);
        const w = node ? where({ node, at: local }) : local;
        points.push(w[0], w[1], w[2]);
        if (r === 0) pins.push({ i: c, anchor: node ? { node, at: local } : local });
      }
      const at = (c: number, r: number) => r * nx + ((c + nx) % nx);
      const indices: number[] = [];
      for (let r = 0; r < ny - 1; r++) for (let c = 0; c < nx; c++) indices.push(at(c, r), at(c, r + 1), at(c + 1, r), at(c + 1, r), at(c, r + 1), at(c + 1, r + 1));
      return { points, links: gridLinks(nx, ny, true), pins, vertices: nx * ny, indices, draw: (p, P, N) => gridDraw(p, P, N, nx, ny, true) };
    }, { drag: 1.8, ...o }, () => new Material({ color: o.color ?? 0x7a2436, roughness: 0.85 }), [o.waist]);
  }

  /** A head of hair: simulated locks, each drawn as a few strands. It stays off the skull and the face (+Z of `on`) by itself; give it the shoulders and back as `colliders`. */
  static hair(o: HairOptions): Cloth {
    const skull = o.skull ?? { at: [0, 0.24, -0.01] as V3, radius: 0.285 }, colliders: Collider[] = [{ at: { node: o.on, at: skull.at }, radius: skull.radius }, { at: { node: o.on, at: [skull.at[0], skull.at[1] - skull.radius * 0.35, skull.at[2] + skull.radius * 0.55] as V3 }, radius: skull.radius * 0.8 }, ...(o.colliders ?? [])];
    const color = o.color ?? 0x3a2414;
    return new Cloth(() => {
      const locks = o.locks ?? 110, n = Math.max(2, (o.segments ?? 7) - 1), per = o.strands ?? 7, width = o.width ?? 0.03, length = o.length ?? 0.9, cover = o.coverage ?? 0.75;
      let seed = o.seed ?? 7;
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const points: number[] = [], links: Built['links'] = [], pins: Built['pins'] = [];
      for (let l = 0; l < locks; l++) {
        // roots spread over the top and back of the skull (a golden-angle spiral); the face (+Z, low) is left bare
        let dir: V3 = [0, 1, 0];
        for (let t = 0; t < 30; t++) {
          const u = (l + rnd() * 0.9) / locks, y = 1 - u * (0.6 + cover * 0.75), a = (l + t * 0.37) * 2.39996, r = Math.sqrt(Math.max(0, 1 - y * y));
          dir = [Math.sin(a) * r, y, Math.cos(a) * r];
          if (!(dir[2] > 0.2 && dir[1] < 0.75)) break;
        }
        const root = add(skull.at, mul(dir, skull.radius + 0.01)), step = (length * (0.85 + rnd() * 0.3)) / n;
        // hair LIES on the head: each lock starts along the scalp (downwards and swept back), then falls
        const flow: V3 = [dir[0] * 0.25, -1, -0.55], along = dir[0] * flow[0] + dir[1] * flow[1] + dir[2] * flow[2], tangential = norm(sub(flow, mul(dir, along)));
        let local = root;
        const base = points.length / 3, path: V3[] = [];
        for (let k = 0; k <= n; k++) {
          path.push(local);
          const w = where({ node: o.on, at: local });
          points.push(w[0], w[1], w[2]);
          const fall = Math.min(1, k / 3);
          const d = norm([tangential[0] * (1 - fall) + dir[0] * 0.18, tangential[1] * (1 - fall) - fall + dir[1] * 0.1, tangential[2] * (1 - fall) - fall * 0.3 + dir[2] * 0.18]);
          local = add(local, mul(d, step));
          const out = sub(local, skull.at), far = len(out), min = skull.radius + 0.02;
          if (far < min) local = add(skull.at, mul(out, min / far));
          if (k > 0) links.push([base + k - 1, base + k, 1]);
          if (k > 1) links.push([base + k - 2, base + k, 0.12]);
        }
        pins.push({ i: base, anchor: { node: o.on, at: path[0] } });
        pins.push({ i: base + 1, anchor: { node: o.on, at: path[1] } });
      }
      const verts = locks * per * (n + 1) * 2, colors = new Uint8Array(verts * 4), indices: number[] = [];
      const offs: [number, number, number][] = [];
      for (let l = 0; l < locks; l++) for (let s = 0; s < per; s++) {
        offs.push([(rnd() - 0.5) * width * 2.2, (rnd() - 0.5) * width * 1.2, 0.8 + rnd() * 0.2]);
        const base = (l * per + s) * (n + 1) * 2, shade = 165 + Math.floor(rnd() * 90);
        for (let j = 0; j <= n; j++) for (let e = 0; e < 2; e++) colors.set([shade, shade, shade, 255], (base + j * 2 + e) * 4);
        for (let j = 0; j < n; j++) { const a = base + j * 2; indices.push(a, a + 1, a + 3, a, a + 3, a + 2); }
      }
      return {
        points, links, pins, vertices: verts, indices, colors,
        draw(p, P, N, eye) {
          const head = where({ node: o.on, at: skull.at });
          for (let l = 0; l < locks; l++) {
            const first = l * (n + 1);
            for (let j = 0; j <= n; j++) {
              const at = (first + j) * 3, x = p[at], y = p[at + 1], z = p[at + 2];
              const t = tangent(p, first, j, n);
              // each strand is a strip turned to the camera, lit as part of a rounded head of hair
              const view: V3 = eye ? norm([eye[0] - x, eye[1] - y, eye[2] - z]) : [0, 0, 1];
              let across = cross(t, view);
              across = len(across) < 1e-3 ? [1, 0, 0] : norm(across);
              const out = norm([x - head[0], (y - head[1]) * 0.5 + 0.15, z - head[2]]);
              const nx = out[0] + view[0] * 0.5, ny = out[1] + view[1] * 0.5, nz = out[2] + view[2] * 0.5, nl = Math.hypot(nx, ny, nz) || 1;
              const lift = cross(across, t);
              for (let s = 0; s < per; s++) {
                const [u, w, cut] = offs[l * per + s], f = j / n, spread = Math.min(1, j / 2), thin = (width / 2) * (1 - 0.8 * (f / cut > 1 ? 1 : (f / cut) ** 3));
                for (let e = 0; e < 2; e++) {
                  const v = ((l * per + s) * (n + 1) * 2 + j * 2 + e) * 3, k = (e ? thin : -thin) + u * spread;
                  P[v] = x + across[0] * k + lift[0] * w * spread;
                  P[v + 1] = y + across[1] * k + lift[1] * w * spread;
                  P[v + 2] = z + across[2] * k + lift[2] * w * spread;
                  N[v] = nx / nl; N[v + 1] = ny / nl; N[v + 2] = nz / nl;
                }
              }
            }
          }
        },
      };
    }, { drag: 2.2, ...o, colliders }, () => new Material({ color, roughness: 0.55, keepNormals: true }), [{ node: o.on }]);
  }
}

/** An anchor `offset` (world, at this moment) away from another. */
function attach(a: ClothAnchor, offset: V3): ClothAnchor {
  if (Array.isArray(a)) return add(a, offset);
  const m = a.node.worldMatrix;
  // bring the world offset into the node's space (inverse of its rotation and scale, columns taken one by one)
  const local = [0, 4, 8].map((c) => (m[c] * offset[0] + m[c + 1] * offset[1] + m[c + 2] * offset[2]) / (m[c] * m[c] + m[c + 1] * m[c + 1] + m[c + 2] * m[c + 2] || 1)) as V3;
  return { node: a.node, at: add(a.at ?? [0, 0, 0], local) };
}

/** The points and links of one hanging or strung line. */
function strandPoints(from: ClothAnchor, to: ClothAnchor | undefined, length: number | undefined, slack: number | undefined, n: number): Pick<Built, 'points' | 'links' | 'pins'> {
  const a = where(from), b = to ? where(to) : null;
  const total = length ?? (b ? len(sub(b, a)) * (1 + (slack ?? 0.05)) : 3);
  const points: number[] = [], links: Built['links'] = [];
  // strung between two ends it starts as a shallow V of the right length; held at one end it hangs straight down
  const sag = b ? Math.sqrt(Math.max(0, total * total - len(sub(b, a)) ** 2)) / 2 : 0;
  for (let j = 0; j <= n; j++) {
    const f = j / n;
    if (b) points.push(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f - sag * (1 - Math.abs(2 * f - 1)), a[2] + (b[2] - a[2]) * f);
    else points.push(a[0], a[1] - total * f, a[2]);
    if (j > 0) links.push([j - 1, j, 1]);
    if (j > 1) links.push([j - 2, j, 0.08]);
  }
  // the link lengths are the true ones, whatever shape it started in
  const pins: Built['pins'] = [{ i: 0, anchor: from }];
  if (to) pins.push({ i: n, anchor: to });
  return { points, links, pins };
}

function gridLinks(nx: number, ny: number, wrap: boolean): [number, number, number][] {
  const links: [number, number, number][] = [], at = (c: number, r: number) => r * nx + ((c + nx) % nx), ok = (c: number) => wrap || c < nx;
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
    if (ok(c + 1)) links.push([at(c, r), at(c + 1, r), 1]);                              // along the threads
    if (r + 1 < ny) links.push([at(c, r), at(c, r + 1), 1]);
    if (r + 1 < ny && ok(c + 1)) { links.push([at(c, r), at(c + 1, r + 1), 0.5]); links.push([at(c + 1, r), at(c, r + 1), 0.5]); }      // shear
    if (ok(c + 2)) links.push([at(c, r), at(c + 2, r), 0.15]);                           // bending
    if (r + 2 < ny) links.push([at(c, r), at(c, r + 2), 0.15]);
  }
  return links;
}

/** A grid of points as a surface with smooth normals (drawn from both sides by the renderer). */
function gridDraw(p: ArrayLike<number>, P: Float32Array, N: Float32Array, nx: number, ny: number, wrap: boolean): void {
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
    const i = (r * nx + c) * 3;
    const l = (r * nx + (wrap ? (c - 1 + nx) % nx : Math.max(0, c - 1))) * 3, rr = (r * nx + (wrap ? (c + 1) % nx : Math.min(nx - 1, c + 1))) * 3;
    const u = (Math.max(0, r - 1) * nx + c) * 3, d = (Math.min(ny - 1, r + 1) * nx + c) * 3;
    const ax = p[rr] - p[l], ay = p[rr + 1] - p[l + 1], az = p[rr + 2] - p[l + 2], bx = p[d] - p[u], by = p[d + 1] - p[u + 1], bz = p[d + 2] - p[u + 2];
    const x = by * az - bz * ay, y = bz * ax - bx * az, z = bx * ay - by * ax, m = Math.hypot(x, y, z) || 1;
    P[i] = p[i]; P[i + 1] = p[i + 1]; P[i + 2] = p[i + 2];
    N[i] = x / m; N[i + 1] = y / m; N[i + 2] = z / m;
  }
}

/** Direction of a line at point `j` of `n` (its points start at `first`). */
function tangent(p: ArrayLike<number>, first: number, j: number, n: number): V3 {
  const a = (first + Math.max(0, j - 1)) * 3, b = (first + Math.min(n, j + 1)) * 3;
  return norm([p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]]);
}

/** Carry a side vector along a line without letting it twist: take out its part along the new direction. */
function carry(side: V3, t: V3): V3 {
  const k = side[0] * t[0] + side[1] * t[1] + side[2] * t[2], s = sub(side, mul(t, k));
  return len(s) < 1e-3 ? norm(cross(t, [0, 0, 1])) : norm(s);
}

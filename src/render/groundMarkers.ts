import { Mesh, type Scene } from './sceneMesh';
import { Geometry } from './geometry';
import { Material, Texture } from './material';

export interface GroundMarkersOptions {
  /** Ground height at (x, z), e.g. `terrain.ground`. Default flat at 0. */
  ground?: (x: number, z: number) => number;
  /** How far above the ground the markers lie, in cells (default 0.15). Raise it if they break up on rough or distant ground. */
  lift?: number;
}

export interface MarkerStyle {
  color?: number;
  /** 0..1 (default 0.9 for lines, 0.35 for filled areas). */
  opacity?: number;
}

type Point = [number, number];
/** A grid of (u, v) → ground position, the shape of every marker: `cols` x `rows` cells. */
interface Grid { cols: number; rows: number; at: (u: number, v: number) => Point; uv?: (u: number, v: number) => Point }

/** One marker on the ground. Change it with `move` / `set`; `remove` takes it away. */
export class GroundMarker {
  private shape: Grid[] = [];
  private geo: Geometry | null = null;
  private key = '';
  x = 0;
  z = 0;
  yaw = 0;
  /** @internal */
  constructor(private owner: GroundMarkers, readonly mesh: Mesh, private build: (m: GroundMarker) => Grid[]) { this.redrape(); }

  /** Put the marker's centre at (x, z), turned by `yaw` radians. Cheap when nothing changed. */
  move(x: number, z: number, yaw = this.yaw): this {
    if (x === this.x && z === this.z && yaw === this.yaw) return this;
    this.x = x; this.z = z; this.yaw = yaw;
    return this.redrape();
  }
  /** Replace the outline (used by `setPoints` of a path). */
  reshape(build: (m: GroundMarker) => Grid[]): this { this.build = build; return this.redrape(); }
  get visible(): boolean { return this.mesh.visible; }
  set visible(v: boolean) { this.mesh.visible = v; }
  setColor(color: number): this {
    if (this.mesh.material.map) this.mesh.material.color = color; else this.mesh.material.emissive = color;
    return this;
  }
  set opacity(v: number) { this.mesh.material.opacity = v; }
  get opacity(): number { return this.mesh.material.opacity; }

  /** Lay it on the ground again (after the terrain changed). */
  redrape(): this {
    this.shape = this.build(this);
    const key = this.shape.map((g) => g.cols + 'x' + g.rows).join();
    let verts = 0, tris = 0;
    for (const g of this.shape) { verts += (g.cols + 1) * (g.rows + 1); tris += g.cols * g.rows * 2; }
    const same = this.geo && key === this.key;
    const pos = same ? this.geo!.positions : new Float32Array(Math.max(3, verts * 3));
    const uvs = same ? this.geo!.uvs : new Float32Array(Math.max(2, verts * 2));
    const idx = same ? null : new Uint32Array(Math.max(3, tris * 3));      // (never an empty buffer: a path of one point draws nothing)
    let v = 0, t = 0, minY = Infinity;
    const base = this.owner.height(this.x, this.z);
    for (const g of this.shape) {
      const first = v;
      for (let j = 0; j <= g.rows; j++) for (let i = 0; i <= g.cols; i++, v++) {
        const [x, z] = g.at(i / g.cols, j / g.rows), y = this.owner.height(x, z) + this.owner.lift - base;
        pos[v * 3] = x - this.x; pos[v * 3 + 1] = y; pos[v * 3 + 2] = z - this.z;
        const uv = g.uv ? g.uv(i / g.cols, j / g.rows) : [i / g.cols, j / g.rows];
        uvs[v * 2] = uv[0]; uvs[v * 2 + 1] = uv[1];
        minY = Math.min(minY, y);
      }
      if (idx) for (let j = 0; j < g.rows; j++) for (let i = 0; i < g.cols; i++) {
        const a = first + j * (g.cols + 1) + i, b = a + 1, c = a + g.cols + 1, d = c + 1;
        idx.set([a, c, b, b, c, d], t); t += 6;
      }
    }
    // (positions are relative to the mesh, so transparent markers sort by where they are)
    this.mesh.position = [this.x, base, this.z];
    if (same) this.geo!.touch();
    else {
      const up = new Float32Array(Math.max(3, verts * 3));
      for (let i = 1; i < up.length; i += 3) up[i] = 1;
      const next = new Geometry({ positions: pos, normals: up, uvs, indices: idx! });
      this.mesh.geometry = next;
      this.geo?.dispose();
      this.geo = next;
      this.key = key;
    }
    return this;
  }

  remove(): void { this.owner.drop(this); this.geo?.dispose(); this.geo = null; }
}

const ringGrid = (m: GroundMarker, r0: number, r1: number, radialRows: number): Grid => ({
  cols: Math.max(16, Math.min(160, Math.ceil(r1 * 5))), rows: radialRows,
  at: (u, v) => { const a = u * Math.PI * 2, r = r1 + (r0 - r1) * v; return [m.x + Math.cos(a) * r, m.z + Math.sin(a) * r]; },
});

const rectGrid = (m: GroundMarker, ox: number, oz: number, w: number, d: number): Grid => ({
  cols: Math.max(1, Math.min(96, Math.ceil(w))), rows: Math.max(1, Math.min(96, Math.ceil(d))),
  at: (u, v) => {
    const a = ox + (u - 0.5) * w, b = oz + (0.5 - v) * d, s = Math.sin(m.yaw), c = Math.cos(m.yaw);
    return [m.x - c * a + s * b, m.z + s * a + c * b];
  },
});

function pathGrids(m: GroundMarker, points: readonly Point[], width: number, arrow: boolean): Grid[] {
  const out: Grid[] = [], n = points.length;
  for (let k = 0; k + 1 < n; k++) {
    const [ax, az] = points[k], [bx, bz] = points[k + 1], len = Math.hypot(bx - ax, bz - az);
    if (len < 0.01) continue;
    const dx = (bx - ax) / len, dz = (bz - az) / len, head = arrow && k === n - 2 ? Math.min(len, width * 3) : 0, body = len - head;
    if (body > 0.01) out.push({
      cols: 2, rows: Math.max(1, Math.min(200, Math.ceil(body))),
      at: (u, v) => [ax + dx * body * v + (u - 0.5) * width * dz, az + dz * body * v - (u - 0.5) * width * dx],
    });
    if (head > 0) out.push({
      cols: 4, rows: Math.max(2, Math.ceil(head)),
      at: (u, v) => { const w = width * 2.6 * (1 - v); return [ax + dx * (body + head * v) + (u - 0.5) * w * dz, az + dz * (body + head * v) - (u - 0.5) * w * dx]; },
    });
  }
  // the marker sits at the path's start (positions are relative to it)
  if (n) { m.x = points[0][0]; m.z = points[0][1]; }
  return out;
}

/**
 * Markers DRAPED over the ground: selection rings, area circles and rectangles, order lines with an arrow head, and your own pictures (decals) that bend with the hills.
 * Each is a light-emitting transparent mesh laid on the ground height, so it reads in shade too. For marks on walls and impacts (bullet holes, scorch) use `Decals`.
 *
 * ```ts
 * const marks = new GroundMarkers(engine, { ground: terrain.ground });
 * const ring = marks.ring(unit.x, unit.z, 2.2, { color: 0x66ffaa });   // ring.move(unit.x, unit.z) each frame
 * marks.disc(60, 60, 12, { color: 0x3388ff });                          // a base, a blast radius
 * marks.path([[10, 10], [30, 18], [44, 40]], { arrow: true });
 * marks.image(80, 80, 16, 16, rgbaPixels, { size: 64, yaw: 0.4 });      // your own RGBA picture on the ground
 * ```
 * Markers follow `ground`, not the terrain's distant levels of detail: use `lod: false` on a strategy map's terrain, or a larger `lift`.
 * @experimental
 */
export class GroundMarkers {
  readonly lift: number;
  private markers = new Set<GroundMarker>();

  constructor(private engine: { device: GPUDevice; scene: Scene }, private o: GroundMarkersOptions = {}) { this.lift = o.lift ?? 0.15; }

  /** @internal */
  height(x: number, z: number): number { return this.o.ground ? this.o.ground(x, z) : 0; }

  /** `layer`: what lies on what (pictures under filled areas under lines). */
  private add(layer: number, material: Material, x: number, z: number, build: (m: GroundMarker) => Grid[], yaw = 0): GroundMarker {
    const mesh = new Mesh(new Geometry({ positions: [0, 0, 0], indices: [] }), material);
    mesh.renderOrder = layer;
    mesh.castShadow = false;
    mesh.frustumCulled = false;
    let placed = false;
    const marker = new GroundMarker(this, mesh, (m) => { if (!placed) { placed = true; m.x = x; m.z = z; m.yaw = yaw; } return build(m); });
    this.engine.scene.add(mesh);
    this.markers.add(marker);
    return marker;
  }

  private glow(style: MarkerStyle, opacity: number): Material {
    return new Material({ color: 0x000000, emissive: style.color ?? 0xffffff, emissiveIntensity: 1, roughness: 1, opacity: style.opacity ?? opacity, transparent: true });
  }

  /** A circle outline, e.g. under a selected unit. */
  ring(x: number, z: number, radius: number, style: MarkerStyle & { width?: number } = {}): GroundMarker {
    const w = style.width ?? Math.max(0.18, radius * 0.12);
    return this.add(0, this.glow(style, 0.9), x, z, (m) => [ringGrid(m, radius - w, radius, 1)]);
  }

  /** A filled circle. */
  disc(x: number, z: number, radius: number, style: MarkerStyle = {}): GroundMarker {
    return this.add(-1, this.glow(style, 0.35), x, z, (m) => [ringGrid(m, 0, radius, Math.max(1, Math.min(48, Math.ceil(radius))))]);
  }

  /** A rectangle `width` across and `depth` along `yaw`: filled, or an outline `border` cells wide. */
  rect(x: number, z: number, width: number, depth: number, style: MarkerStyle & { yaw?: number; border?: number } = {}): GroundMarker {
    const b = style.border ?? 0;
    return this.add(b > 0 ? 0 : -1, this.glow(style, b > 0 ? 0.9 : 0.35), x, z, (m) => b > 0
      ? [rectGrid(m, 0, (depth - b) / 2, width, b), rectGrid(m, 0, -(depth - b) / 2, width, b), rectGrid(m, (width - b) / 2, 0, b, depth - 2 * b), rectGrid(m, -(width - b) / 2, 0, b, depth - 2 * b)]
      : [rectGrid(m, 0, 0, width, depth)], style.yaw ?? 0);
  }

  /** A line through the points (x, z), with an arrow head on the last stretch if `arrow`. Change it with `setPoints`. */
  path(points: readonly Point[], style: MarkerStyle & { width?: number; arrow?: boolean } = {}): GroundMarker & { setPoints(p: readonly Point[]): void } {
    const width = style.width ?? 0.5, arrow = style.arrow ?? false;
    const build = (p: readonly Point[]) => (m: GroundMarker) => pathGrids(m, p, width, arrow);
    const marker = this.add(0, this.glow(style, 0.8), points[0]?.[0] ?? 0, points[0]?.[1] ?? 0, build(points));
    return Object.assign(marker, { setPoints: (p: readonly Point[]) => { marker.reshape(build(p)); } });
  }

  /** Your own picture on the ground: `size` x `size` RGBA pixels (alpha cuts it out), `width` x `depth` cells, turned by `yaw`. Lit like the ground, unlike the glowing markers. */
  image(x: number, z: number, width: number, depth: number, rgba: Uint8Array | Uint8ClampedArray, o: { size: number; yaw?: number; opacity?: number; color?: number }): GroundMarker {
    const map = Texture.fromPixels(this.engine.device, o.size, o.size, rgba);
    const material = new Material({ map, color: o.color ?? 0xffffff, roughness: 1, opacity: o.opacity ?? 1, transparent: true });
    return this.add(-2, material, x, z, (m) => [rectGrid(m, 0, 0, width, depth)], o.yaw ?? 0);
  }

  /** Lay every marker on the ground again (call after `terrain.refresh()`). */
  redrape(): void { for (const m of this.markers) m.redrape(); }
  /** Remove every marker. */
  clear(): void { for (const m of [...this.markers]) m.remove(); }
  /** @internal */
  drop(m: GroundMarker): void { this.markers.delete(m); this.engine.scene.remove(m.mesh); }
}

import { buildModel, buildRestModel, type ModelDef } from '../modeling/model';

/** Raw vertex data of a mesh. Positions are required; everything else is optional. */
export interface GeometryData {
  /** x, y, z per vertex */
  positions: Float32Array | number[];
  /** x, y, z per vertex (unit length). Computed (smooth) when missing. */
  normals?: Float32Array | number[];
  /** u, v per vertex */
  uvs?: Float32Array | number[];
  /** r, g, b, a per vertex, 0..255 (sRGB). Multiplied with the material colour. */
  colors?: Uint8Array | number[];
  /** Triangle list. Omit for non-indexed geometry (every 3 vertices form a triangle). */
  indices?: Uint32Array | Uint16Array | number[];
  /** Skinning: 4 joint indices per vertex (into the mesh's `Skeleton`) and their 4 weights (summing to 1). Both or neither. */
  joints?: Uint16Array | Uint8Array | number[];
  weights?: Float32Array | number[];
  /** Morph targets (blend shapes): per-vertex offsets added to the base shape in proportion to a weight (`mesh.morphWeights`). At most 8 are used. */
  morphTargets?: MorphTarget[];
}

/** One blend shape: x, y, z offset per vertex, and optionally x, y, z normal offsets. */
export interface MorphTarget {
  positions: Float32Array | number[];
  normals?: Float32Array | number[];
  name?: string;
}

/** Most morph targets a mesh can blend (the weights live in the mesh uniform). */
export const MAX_MORPH_TARGETS = 8;

/**
 * A triangle mesh: the shape of something, with no colour or position of its own (that is the `Material` and the `Mesh`).
 * Use the primitives (`boxGeometry`, `sphereGeometry`, ...), build one from arrays, load one with `loadGLTF`, or turn a procedural
 * `ModelDef` into one with `geometryFromModel`. Units are lattice cells (1 cell = 0.5 m) like everywhere else in the engine.
 * @experimental
 */
export class Geometry {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly colors: Uint8Array | null;
  /** 4 joint indices per vertex, or null for a rigid (unskinned) mesh. */
  readonly joints: Uint16Array | null;
  readonly weights: Float32Array | null;
  readonly indices: Uint32Array;
  readonly vertexCount: number;
  readonly indexCount: number;

  private disposers: (() => void)[] = [];
  /** Bumped by `touch()`: the renderer copies the vertex data to the GPU again when it changes. */
  version = 0;
  private rangeFrom = 0;                // the dirty range below holds every change made since this version
  private dirtyLo = Infinity;
  private dirtyHi = 0;
  /**
   * Call after changing `colors` (or `positions` / `normals` / `uvs`) in place so the next frame draws the new values. `touch(first, count)` says only those vertices changed, so only
   * they are packed and uploaded (one lock of hair in a large mesh); with no arguments, all of them.
   */
  touch(first = 0, count = this.vertexCount - first) {
    const a = Math.max(0, Math.floor(first)), b = Math.min(this.vertexCount, Math.floor(first + count));
    if (b > a) { this.dirtyLo = Math.min(this.dirtyLo, a); this.dirtyHi = Math.max(this.dirtyHi, b); }
    this.version++;
  }
  /** For the renderer: the vertices `[first, count]` that a copy made at `version` has to take again; forgets the range. */
  takeChanges(version: number): [number, number] {
    const known = version >= this.rangeFrom, first = known ? this.dirtyLo : 0, end = known ? this.dirtyHi : this.vertexCount;
    this.rangeFrom = this.version; this.dirtyLo = Infinity; this.dirtyHi = 0;
    return end > first ? [first, end - first] : [0, 0];
  }
  /** Called by the renderer to register how to free its GPU copy. */
  onDispose(cb: () => void) { this.disposers.push(cb); }
  /** Free the GPU buffers of this geometry (replace a mesh's geometry, then dispose the old one, or they stay allocated). */
  dispose() { for (const d of this.disposers) d(); this.disposers = []; }

  /** Blend shapes (see `GeometryData.morphTargets`), offsets only: the base `positions` stay the weight-0 shape. */
  readonly morphTargets: { positions: Float32Array; normals: Float32Array | null; name: string }[];

  constructor(data: GeometryData) {
    this.positions = data.positions instanceof Float32Array ? data.positions : Float32Array.from(data.positions);
    this.vertexCount = Math.floor(this.positions.length / 3);
    if (data.indices) this.indices = data.indices instanceof Uint32Array ? data.indices : Uint32Array.from(data.indices);
    else { this.indices = new Uint32Array(this.vertexCount); for (let i = 0; i < this.vertexCount; i++) this.indices[i] = i; }
    this.indexCount = this.indices.length;
    this.uvs = data.uvs ? (data.uvs instanceof Float32Array ? data.uvs : Float32Array.from(data.uvs)) : new Float32Array(this.vertexCount * 2);
    this.colors = data.colors ? (data.colors instanceof Uint8Array ? data.colors : Uint8Array.from(data.colors)) : null;
    this.joints = data.joints && data.weights ? (data.joints instanceof Uint16Array ? data.joints : Uint16Array.from(data.joints)) : null;
    this.weights = data.joints && data.weights ? (data.weights instanceof Float32Array ? data.weights : Float32Array.from(data.weights)) : null;
    this.normals = data.normals ? (data.normals instanceof Float32Array ? data.normals : Float32Array.from(data.normals)) : this.smoothNormals();
    this.morphTargets = (data.morphTargets ?? []).slice(0, MAX_MORPH_TARGETS).map((m, i) => ({
      positions: m.positions instanceof Float32Array ? m.positions : Float32Array.from(m.positions),
      normals: m.normals ? (m.normals instanceof Float32Array ? m.normals : Float32Array.from(m.normals)) : null,
      name: m.name ?? 'target' + i,
    }));
  }

  /** True when the geometry has blend shapes. */
  get hasMorph(): boolean { return this.morphTargets.length > 0; }

  /** GPU layout of the blend shapes: for target t and vertex v two vec4s at index (t * vertexCount + v) * 2: position offset, normal offset. */
  morphBuffer(): Float32Array {
    const n = this.vertexCount, out = new Float32Array(Math.max(1, this.morphTargets.length) * n * 8);
    this.morphTargets.forEach((m, t) => {
      for (let v = 0; v < n; v++) {
        const o = (t * n + v) * 8;
        out[o] = m.positions[v * 3]; out[o + 1] = m.positions[v * 3 + 1]; out[o + 2] = m.positions[v * 3 + 2];
        if (m.normals) { out[o + 4] = m.normals[v * 3]; out[o + 5] = m.normals[v * 3 + 1]; out[o + 6] = m.normals[v * 3 + 2]; }
      }
    });
    return out;
  }

  /** Base positions plus the weighted offsets of every morph target (a new array). `weights[i]` belongs to `morphTargets[i]`. */
  morphedPositions(weights: ArrayLike<number>): Float32Array {
    const out = Float32Array.from(this.positions);
    this.morphTargets.forEach((m, t) => {
      const w = weights[t] ?? 0;
      if (w === 0) return;
      for (let i = 0; i < out.length; i++) out[i] += m.positions[i] * w;
    });
    return out;
  }

  /** Area-weighted smooth normals from the triangle list (vertices shared between triangles are averaged). */
  private smoothNormals(): Float32Array {
    const n = new Float32Array(this.vertexCount * 3);
    const p = this.positions, ix = this.indices;
    for (let t = 0; t + 2 < ix.length; t += 3) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;   // length = 2 x area: the weighting
      for (const o of [a, b, c]) { n[o] += nx; n[o + 1] += ny; n[o + 2] += nz; }
    }
    for (let i = 0; i < this.vertexCount; i++) {
      const l = Math.hypot(n[i * 3], n[i * 3 + 1], n[i * 3 + 2]) || 1;
      n[i * 3] /= l; n[i * 3 + 1] /= l; n[i * 3 + 2] /= l;
    }
    return n;
  }

  get isSkinned(): boolean { return this.joints !== null; }

  /** GPU layout of the skin data: 4 joint indices (u16) then 4 weights (f32) = 24 bytes per vertex. */
  skinBuffer(): ArrayBuffer {
    const buf = new ArrayBuffer(this.vertexCount * 24), u16 = new Uint16Array(buf), f = new Float32Array(buf);
    for (let i = 0; i < this.vertexCount; i++) {
      for (let k = 0; k < 4; k++) { u16[i * 12 + k] = this.joints![i * 4 + k]; f[i * 6 + 2 + k] = this.weights![i * 4 + k]; }
    }
    return buf;
  }

  /** Axis-aligned bounding box. */
  bounds(): { min: [number, number, number]; max: [number, number, number] } {
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.vertexCount; i++) for (let k = 0; k < 3; k++) {
      const v = this.positions[i * 3 + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
    if (this.morphTargets.length) {                                  // blend shapes may push vertices outwards: keep culling and picking spheres honest
      let grow = 0;
      for (const m of this.morphTargets) { let mx = 0; for (let i = 0; i < m.positions.length; i += 3) mx = Math.max(mx, Math.hypot(m.positions[i], m.positions[i + 1], m.positions[i + 2])); grow += mx; }
      for (let k = 0; k < 3; k++) { min[k] -= grow; max[k] += grow; }
    }
    return { min, max };
  }

  /**
   * GPU vertex layout: position (3 floats), normal (3), uv (2), colour (4 x unorm8) = 36 bytes per vertex. Give `into` (and a range) to repack part of an existing buffer
   * without allocating.
   */
  interleave(into: ArrayBuffer = new ArrayBuffer(this.vertexCount * 36), first = 0, count = this.vertexCount - first): ArrayBuffer {
    const f = new Float32Array(into), u8 = new Uint8Array(into), p = this.positions, n = this.normals, uv = this.uvs, c = this.colors;
    for (let i = first, end = first + count; i < end; i++) {           // plain indexing on purpose: this runs every frame for cloth and hair
      const o = i * 9, v = i * 3, b = i * 36 + 32;
      f[o] = p[v]; f[o + 1] = p[v + 1]; f[o + 2] = p[v + 2];
      f[o + 3] = n[v]; f[o + 4] = n[v + 1]; f[o + 5] = n[v + 2];
      f[o + 6] = uv[i * 2]; f[o + 7] = uv[i * 2 + 1];
      if (c) { u8[b] = c[i * 4]; u8[b + 1] = c[i * 4 + 1]; u8[b + 2] = c[i * 4 + 2]; u8[b + 3] = c[i * 4 + 3]; }
      else { u8[b] = u8[b + 1] = u8[b + 2] = u8[b + 3] = 255; }
    }
    return into;
  }
}

// ---------------------------------------------------------------------------------------------------- primitives

/** An axis-aligned box centred on the origin, flat-shaded (24 vertices), UVs 0..1 on every face. */
export function boxGeometry(width = 1, height = 1, depth = 1): Geometry {
  const x = width / 2, y = height / 2, z = depth / 2;
  const faces: { n: [number, number, number]; v: number[] }[] = [
    { n: [1, 0, 0], v: [x, -y, z, x, -y, -z, x, y, -z, x, y, z] },
    { n: [-1, 0, 0], v: [-x, -y, -z, -x, -y, z, -x, y, z, -x, y, -z] },
    { n: [0, 1, 0], v: [-x, y, z, x, y, z, x, y, -z, -x, y, -z] },
    { n: [0, -1, 0], v: [-x, -y, -z, x, -y, -z, x, -y, z, -x, -y, z] },
    { n: [0, 0, 1], v: [-x, -y, z, x, -y, z, x, y, z, -x, y, z] },
    { n: [0, 0, -1], v: [x, -y, -z, -x, -y, -z, -x, y, -z, x, y, -z] },
  ];
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  faces.forEach((f, i) => {
    positions.push(...f.v);
    for (let k = 0; k < 4; k++) normals.push(...f.n);
    uvs.push(0, 1, 1, 1, 1, 0, 0, 0);
    indices.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
  });
  return new Geometry({ positions, normals, uvs, indices });
}

/** A flat grid in the XZ plane facing +Y, centred on the origin. */
export function planeGeometry(width = 1, depth = 1, segW = 1, segD = 1): Geometry {
  const positions: number[] = [], uvs: number[] = [], indices: number[] = [];
  for (let k = 0; k <= segD; k++) for (let i = 0; i <= segW; i++) {
    positions.push((i / segW - 0.5) * width, 0, (k / segD - 0.5) * depth);
    uvs.push(i / segW, k / segD);
  }
  for (let k = 0; k < segD; k++) for (let i = 0; i < segW; i++) {
    const a = k * (segW + 1) + i, b = a + 1, c = a + segW + 1, d = c + 1;
    indices.push(a, c, b, b, c, d);
  }
  const normals = new Array((segW + 1) * (segD + 1)).fill(0).flatMap(() => [0, 1, 0]);
  return new Geometry({ positions, normals, uvs, indices });
}

/** A UV sphere, smooth-shaded. */
export function sphereGeometry(radius = 0.5, widthSegments = 24, heightSegments = 16): Geometry {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  for (let y = 0; y <= heightSegments; y++) {
    const v = y / heightSegments, phi = v * Math.PI;
    for (let x = 0; x <= widthSegments; x++) {
      const u = x / widthSegments, th = u * Math.PI * 2;
      const nx = Math.cos(th) * Math.sin(phi), ny = Math.cos(phi), nz = Math.sin(th) * Math.sin(phi);
      positions.push(nx * radius, ny * radius, nz * radius); normals.push(nx, ny, nz); uvs.push(u, v);
    }
  }
  for (let y = 0; y < heightSegments; y++) for (let x = 0; x < widthSegments; x++) {
    const a = y * (widthSegments + 1) + x, b = a + 1, c = a + widthSegments + 1, d = c + 1;
    indices.push(a, b, c, b, d, c);
  }
  return new Geometry({ positions, normals, uvs, indices });
}

/** A cylinder (or cone with radiusTop = 0) along Y, smooth sides and flat caps. */
export function cylinderGeometry(radiusTop = 0.5, radiusBottom = 0.5, height = 1, segments = 24, caps = true): Geometry {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  const slope = (radiusBottom - radiusTop) / height;
  for (let i = 0; i <= segments; i++) {
    const u = i / segments, th = u * Math.PI * 2, c = Math.cos(th), s = Math.sin(th);
    const nl = Math.hypot(1, slope);
    for (const [r, y, v] of [[radiusTop, height / 2, 0], [radiusBottom, -height / 2, 1]] as const) {
      positions.push(c * r, y, s * r); normals.push(c / nl, slope / nl, s / nl); uvs.push(u, v);
    }
  }
  for (let i = 0; i < segments; i++) { const a = i * 2; indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }      // counter-clockwise from outside, or the shader reads them as back faces and lights them inside out
  if (caps) {
    for (const [r, y, ny] of [[radiusTop, height / 2, 1], [radiusBottom, -height / 2, -1]] as const) {
      if (r <= 0) continue;
      const base = positions.length / 3;
      positions.push(0, y, 0); normals.push(0, ny, 0); uvs.push(0.5, 0.5);
      for (let i = 0; i <= segments; i++) {
        const th = (i / segments) * Math.PI * 2;
        positions.push(Math.cos(th) * r, y, Math.sin(th) * r); normals.push(0, ny, 0); uvs.push(0.5 + Math.cos(th) * 0.5, 0.5 + Math.sin(th) * 0.5);
      }
      for (let i = 0; i < segments; i++) { if (ny > 0) indices.push(base, base + i + 2, base + i + 1); else indices.push(base, base + i + 1, base + i + 2); }
    }
  }
  return new Geometry({ positions, normals, uvs, indices });
}

/** A torus lying in the XZ plane. */
export function torusGeometry(radius = 0.5, tube = 0.15, radialSegments = 16, tubularSegments = 32): Geometry {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  for (let j = 0; j <= radialSegments; j++) for (let i = 0; i <= tubularSegments; i++) {
    const u = (i / tubularSegments) * Math.PI * 2, v = (j / radialSegments) * Math.PI * 2;
    const cx = Math.cos(u) * radius, cz = Math.sin(u) * radius;
    const px = (radius + tube * Math.cos(v)) * Math.cos(u), py = tube * Math.sin(v), pz = (radius + tube * Math.cos(v)) * Math.sin(u);
    positions.push(px, py, pz);
    const nx = px - cx, ny = py, nz = pz - cz, l = Math.hypot(nx, ny, nz) || 1;
    normals.push(nx / l, ny / l, nz / l); uvs.push(i / tubularSegments, j / radialSegments);
  }
  for (let j = 0; j < radialSegments; j++) for (let i = 0; i < tubularSegments; i++) {
    const a = j * (tubularSegments + 1) + i, b = a + 1, c = a + tubularSegments + 1, d = c + 1;
    indices.push(a, c, b, b, c, d);
  }
  return new Geometry({ positions, normals, uvs, indices });
}

/**
 * A procedural `ModelDef` (a unit, a prop, anything built from parts) as ONE static mesh in its rest pose, with the part colours as vertex
 * colours. Patterns, animation and team colours are not carried over (use a `Crowd` for animated, patterned units).
 */
/**
 * The parts of a model that are bound to ONE joint, as a mesh in that joint's own frame (vertices relative to its pivot) plus an optional offset: the wheel of a
 * car (its centre at the origin), a door (its hinge at the origin), the chassis (offset by minus the body's centre). Used by `meshesFromModel`.
 */
export function geometryFromModelJoint(def: ModelDef, joint: string, offset: [number, number, number] = [0, 0, 0]): Geometry | null {
  const ji = def.joints.findIndex((j) => j.name === joint);
  if (ji < 0) return null;
  const b = buildModel(def);
  const f = new Float32Array(b.vertices), u8 = new Uint8Array(b.vertices), u32 = new Uint32Array(b.vertices);
  const keep: number[] = [];
  for (let t = 0; t + 2 < b.vertexCount; t += 3) if ((u32[t * 8 + 7] & 255) === ji) keep.push(t, t + 1, t + 2);
  if (!keep.length) return null;
  const n = keep.length, positions = new Float32Array(n * 3), normals = new Float32Array(n * 3), colors = new Uint8Array(n * 4);
  keep.forEach((v, i) => {
    positions[i * 3] = f[v * 8] + offset[0]; positions[i * 3 + 1] = f[v * 8 + 1] + offset[1]; positions[i * 3 + 2] = f[v * 8 + 2] + offset[2];
    normals.set(f.subarray(v * 8 + 3, v * 8 + 6), i * 3);
    colors[i * 4] = u8[v * 32 + 24]; colors[i * 4 + 1] = u8[v * 32 + 25]; colors[i * 4 + 2] = u8[v * 32 + 26]; colors[i * 4 + 3] = 255;
  });
  return new Geometry({ positions, normals, colors, indices: Uint32Array.from({ length: n }, (_, i) => i) });
}

export function geometryFromModel(def: ModelDef): Geometry {
  const b = buildRestModel(def);
  const f = new Float32Array(b.vertices), u8 = new Uint8Array(b.vertices);
  const n = b.vertexCount;
  const positions = new Float32Array(n * 3), normals = new Float32Array(n * 3), colors = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    positions.set(f.subarray(i * 8, i * 8 + 3), i * 3);
    normals.set(f.subarray(i * 8 + 3, i * 8 + 6), i * 3);
    colors[i * 4] = u8[i * 32 + 24]; colors[i * 4 + 1] = u8[i * 32 + 25]; colors[i * 4 + 2] = u8[i * 32 + 26]; colors[i * 4 + 3] = 255;   // alpha 255 there means "team colour"; here it is just opaque
  }
  return new Geometry({ positions, normals, colors, indices: b.indices });
}

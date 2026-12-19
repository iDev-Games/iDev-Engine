/**
 * Procedural modeler: a model is CODE - a joint tree plus a list of primitive parts. No mesh files.
 *
 * Designed so an AI can write and tweak models: every part has a readable name, sizes are in world units
 * (1 unit = one physics cell ~ 0.5 m), colours are hex numbers, and `buildModel` turns the description into GPU-ready
 * vertex/index data. Parts are rigidly attached to ONE joint each (the animator moves joints, not vertices),
 * which keeps skinning to a single matrix fetch per vertex - cheap enough for tens of thousands of soldiers.
 *
 * Realism comes from three things: smooth shapes (capsule, frustum, sphere give rounded limbs / armour / helmets),
 * per-part PHYSICAL MATERIAL (roughness + metalness) and procedural surface PATTERNS (mail, camo, cloth, leather, wood)
 * that the renderer evaluates in model space so they stay glued to the surface while the unit moves.
 */
export type Vec3 = [number, number, number];
export type Shape = 'box' | 'cylinder' | 'sphere' | 'cone' | 'wedge' | 'capsule' | 'frustum' | 'arc' | 'lathe';
export type Pattern = 'none' | 'camo' | 'mail' | 'cloth' | 'leather' | 'wood' | 'emissive' | 'glass' | 'stone' | 'foliage' | 'bark';
/** emissive = lights (glows, ignores shadows); glass = dark glossy panel that is skipped when the camera is inside the cab. */
export const PATTERN_ID: Record<Pattern, number> = { none: 0, camo: 1, mail: 2, cloth: 3, leather: 4, wood: 5, emissive: 6, glass: 7, stone: 8, foliage: 9, bark: 10 };

export interface JointDef {
  name: string;
  /** Parent joint name; the first joint (root) has none. Parents must be listed before their children. */
  parent?: string;
  /** Pivot position relative to the parent joint (model space, +Y up, +Z forward). */
  offset: Vec3;
}

export interface Part {
  /** Readable name (documentation + debugging). */
  name: string;
  shape: Shape;
  /**
   * box: full width/height/depth. cylinder & cone: [diameter, height, diameter] (axis = Y).
   * sphere: [diameterX, diameterY, diameterZ] (an ellipsoid). wedge: [width, height, depth], slope rising towards +Z.
   * capsule: [diameterX, TOTAL length, diameterZ] (axis = Y, rounded ends). frustum: [topDiameter, height, bottomDiameter].
   */
  size: Vec3;
  /** Centre of the part relative to its joint pivot. */
  pos?: Vec3;
  /** Euler rotation (radians, applied X then Y then Z) about the part centre. */
  rot?: Vec3;
  joint: string;
  /** Base colour as 0xRRGGBB (sRGB). Patterns modulate it. */
  color: number;
  /** Part takes the unit's team colour (tabards, uniforms, flags). */
  team?: boolean;
  /** Also emit a left/right mirrored copy (x -> -x) attached to this joint instead. */
  mirrorTo?: string;
  /** Radial segments for round shapes (default 8; 10-12 for helmets and heads). */
  segments?: number;
  /** Surface roughness 0 (mirror) .. 1 (matte). Default 0.75. */
  rough?: number;
  /** Metalness 0 (dielectric: cloth, skin, leather) .. 1 (steel). Default 0. */
  metal?: number;
  /** Procedural surface pattern (evaluated in model space by the renderer). Default none. */
  pattern?: Pattern;
  /** Force smooth (true) or faceted (false) normals. Default: smooth for sphere / capsule / frustum, flat otherwise. */
  smooth?: boolean;
  /**
   * arc: a curved panel (a slice of a tube). size = [arc length, height, thickness]; it bulges towards +Z and is
   * centred on its middle; end is the total angle in radians (default 1.3; 0.3 = nearly flat, 3 = half a tube).
   */
  bend?: number;
  /**
   * lathe: a surface of revolution about Y, built at final size from [radius, y] points listed from the TOP downwards
   * (like a turned part). Normals are smoothed across gentle corners and creased across sharp ones. Use size [1, 1, k]
   * for k = depth / width of an elliptical cross-section (1 = round).
   */
  profile?: [number, number][];
  /** Advanced: a row-major 3x3 rotation that replaces ot (set by placeParts). */
  rotMat?: number[];
  /**
   * Crowd equipment variant 0..15 (0 = always drawn). Part is drawn only for some soldiers, decided by a hash of the soldier:
   * groups 1..7 are visible for the fraction g/8 of soldiers; groups 8..15 are the COMPLEMENT of group g-7 (same hash), so
   * 6 = pilum (75%) and 13 = drawn sword (the other 25%) never overlap. Different group numbers use independent hashes.
   * Packed into the high nibble of the vertex's pattern byte.
   */
  variant?: number;
  /** box only: subdivide every face into a grid of about this many cells per quad (soft meshes need triangles small enough to follow local damage). */
  tess?: number;
  /** false = visual only: rendered, but oxelizeModel ignores it (mirrors, lights, trim, glass). Default true. */
  physics?: boolean;
}

export interface ModelDef {
  name: string;
  joints: JointDef[];
  parts: Part[];
}

export interface BuiltModel {
  name: string;
  jointNames: string[];
  /** Per joint: x,y,z offset, w = parent index (-1 for the root). */
  skeleton: Float32Array<ArrayBuffer>;
  /**
   * 32 bytes / vertex: position f32x3, normal f32x3, colour rgba8 (alpha 255 = team colour),
   * u32 = joint (bits 0-7) | roughness*255 (8-15) | metalness*255 (16-23) | pattern id (24-31).
   */
  vertices: ArrayBuffer;
  indices: Uint32Array<ArrayBuffer>;
  vertexCount: number;
  indexCount: number;
  /** Highest point above the root joint's pivot (for scaling / camera framing). */
  height: number;
}

export const VERTEX_STRIDE = 32;

// ---- small matrix helpers (3x3 rotation from Euler XYZ) ------------------------------------------------------

function eulerMatrix(r: Vec3): number[] {
  const [rx, ry, rz] = r;
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(rx), Math.sin(rx), Math.cos(ry), Math.sin(ry), Math.cos(rz), Math.sin(rz)];
  // R = Rz * Ry * Rx, row-major
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
}
const mulm = (a: number[], b: number[]): number[] => {
  const o: number[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]);
  return o;
};

/**
 * Place a whole sub-assembly (a shield with its rim, boss and emblem; a helmet with its crest and guards) in one go:
 * author the parts in their own frame, then move/rotate the group as a unit. Returns new parts; the originals are untouched.
 */
export function placeParts(parts: Part[], pos: Vec3, rot: Vec3 = [0, 0, 0]): Part[] {
  const G = eulerMatrix(rot);
  return parts.map((p) => {
    const P = p.rotMat ?? eulerMatrix(p.rot ?? [0, 0, 0]);
    const c = mulv(G, p.pos ?? [0, 0, 0]);
    return { ...p, pos: [c[0] + pos[0], c[1] + pos[1], c[2] + pos[2]] as Vec3, rotMat: mulm(G, P) };
  });
}

const mulv = (m: number[], v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
const norm = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

interface Tri {
  p: [Vec3, Vec3, Vec3];
  /** Optional smooth per-vertex normals (in the same space as `p`). Absent = flat shading. */
  n?: [Vec3, Vec3, Vec3];
}

interface Mesh {
  tris: Tri[];
  /** true: positions are already in final (scaled) units; false: unit shapes that still need `size`. */
  scaled: boolean;
}

/** Unit shapes (size 1 per axis, centred on the origin) that are scaled by `size` afterwards. */
function unitMesh(shape: Shape, segments: number, smooth: boolean): Tri[] {
  const tris: Tri[] = [];
  const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => {
    tris.push({ p: [a, b, c] }, { p: [a, c, d] });
  };
  const h = 0.5;
  switch (shape) {
    case 'box':
      quad([-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h]);       // +Z
      quad([h, -h, -h], [-h, -h, -h], [-h, h, -h], [h, h, -h]);   // -Z
      quad([h, -h, h], [h, -h, -h], [h, h, -h], [h, h, h]);       // +X
      quad([-h, -h, -h], [-h, -h, h], [-h, h, h], [-h, h, -h]);   // -X
      quad([-h, h, h], [h, h, h], [h, h, -h], [-h, h, -h]);       // +Y
      quad([-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]);   // -Y
      break;
    case 'wedge': {
      const A: Vec3 = [-h, -h, h], B: Vec3 = [h, -h, h], C: Vec3 = [h, h, h], D: Vec3 = [-h, h, h];
      const E: Vec3 = [-h, -h, -h], F: Vec3 = [h, -h, -h];
      quad(A, B, C, D);                         // tall +Z face
      quad(F, E, A, B);                         // bottom
      quad(E, F, C, D);                         // slope (E,F low at -Z up to D,C high at +Z)
      tris.push({ p: [B, F, C] });              // +X side triangle
      tris.push({ p: [E, A, D] });              // -X side triangle
      break;
    }
    case 'cylinder':
    case 'cone': {
      const apex = shape === 'cone';
      for (let i = 0; i < segments; i++) {
        const a0 = (i / segments) * Math.PI * 2, a1 = ((i + 1) / segments) * Math.PI * 2;
        const x0 = Math.cos(a0) * h, z0 = Math.sin(a0) * h, x1 = Math.cos(a1) * h, z1 = Math.sin(a1) * h;
        const n0: Vec3 = norm([x0, apex ? 0.5 : 0, z0]), n1: Vec3 = norm([x1, apex ? 0.5 : 0, z1]);
        if (apex) {
          tris.push({ p: [[x0, -h, z0], [0, h, 0], [x1, -h, z1]], n: smooth ? [n0, norm([0, 1, 0]), n1] : undefined });
        } else {
          const a: Vec3 = [x0, -h, z0], b: Vec3 = [x0, h, z0], c: Vec3 = [x1, h, z1], d: Vec3 = [x1, -h, z1];
          tris.push({ p: [a, b, c], n: smooth ? [n0, n0, n1] : undefined }, { p: [a, c, d], n: smooth ? [n0, n1, n1] : undefined });
          tris.push({ p: [[0, h, 0], [x1, h, z1], [x0, h, z0]] });                   // top cap
        }
        tris.push({ p: [[0, -h, 0], [x0, -h, z0], [x1, -h, z1]] });                  // bottom cap
      }
      break;
    }
    case 'sphere': {
      const lat = Math.max(3, Math.round(segments / 2));
      for (let i = 0; i < lat; i++) {
        const t0 = (i / lat) * Math.PI, t1 = ((i + 1) / lat) * Math.PI;
        for (let j = 0; j < segments; j++) {
          const p0 = (j / segments) * Math.PI * 2, p1 = ((j + 1) / segments) * Math.PI * 2;
          const pt = (t: number, p: number): Vec3 => [Math.sin(t) * Math.cos(p) * h, Math.cos(t) * h, Math.sin(t) * Math.sin(p) * h];
          const a = pt(t0, p0), b = pt(t0, p1), c = pt(t1, p1), d = pt(t1, p0);
          const na = norm(a), nb = norm(b), nc = norm(c), nd = norm(d);
          const S = smooth;
          if (i === 0) tris.push({ p: [a, c, d], n: S ? [na, nc, nd] : undefined });
          else if (i === lat - 1) tris.push({ p: [a, b, c], n: S ? [na, nb, nc] : undefined });
          else {
            tris.push({ p: [a, b, c], n: S ? [na, nb, nc] : undefined }, { p: [a, c, d], n: S ? [na, nc, nd] : undefined });
          }
        }
      }
      break;
    }
    default:
      break;
  }
  return tris;
}

/**
 * Surfaces of revolution about Y, built directly at final size: a list of profile rings (radius, y, normal-radial,
 * normal-y) swept round `segments` sectors. `rz` scales the Z extent (elliptical cross-section).
 */
function revolve(profile: { r: number; y: number; nr: number; ny: number }[], segments: number, zScale: number): Tri[] {
  const tris: Tri[] = [];
  const at = (row: number, j: number): { p: Vec3; n: Vec3 } => {
    const q = profile[row];
    const a = (j / segments) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    return { p: [q.r * c, q.y, q.r * s * zScale], n: norm([q.nr * c, q.ny, (q.nr * s) / zScale]) };
  };
  for (let row = 0; row < profile.length - 1; row++) {
    for (let j = 0; j < segments; j++) {
      const a = at(row, j), b = at(row, j + 1), c = at(row + 1, j + 1), d = at(row + 1, j);
      if (profile[row].r > 1e-6) tris.push({ p: [a.p, b.p, c.p], n: [a.n, b.n, c.n] });
      if (profile[row + 1].r > 1e-6) tris.push({ p: [a.p, c.p, d.p], n: [a.n, c.n, d.n] });
    }
  }
  return tris;
}

/** Rounded-ended limb segment: diameter [x, z], total length along Y. */
function capsuleMesh(size: Vec3, segments: number): Tri[] {
  const rx = size[0] / 2;
  const zScale = size[2] / size[0];
  const hl = Math.max(size[1] / 2 - rx, 0);
  const rings = 3;
  const profile: { r: number; y: number; nr: number; ny: number }[] = [];
  for (let a = 0; a <= rings; a++) {                       // top hemisphere: apex down to the equator
    const phi = (Math.PI / 2) * (1 - a / rings);
    profile.push({ r: rx * Math.cos(phi), y: hl + rx * Math.sin(phi), nr: Math.cos(phi), ny: Math.sin(phi) });
  }
  for (let a = 0; a <= rings; a++) {                       // bottom hemisphere: equator down to the apex
    const phi = -(Math.PI / 2) * (a / rings);
    profile.push({ r: rx * Math.cos(phi), y: -hl + rx * Math.sin(phi), nr: Math.cos(phi), ny: Math.sin(phi) });
  }
  return revolve(profile, segments, zScale);
}

/** Tapered cylinder (armour pieces, boots, skirts): [topDiameter, height, bottomDiameter], flat caps. */
function frustumMesh(size: Vec3, segments: number): Tri[] {
  const rt = size[0] / 2, rb = size[2] / 2, hh = size[1] / 2;
  const slope = Math.atan2(rb - rt, size[1]);
  const nr = Math.cos(slope), ny = Math.sin(slope);
  const tris = revolve([{ r: rt, y: hh, nr, ny }, { r: rb, y: -hh, nr, ny }], segments, 1);
  for (let j = 0; j < segments; j++) {
    const a0 = (j / segments) * Math.PI * 2, a1 = ((j + 1) / segments) * Math.PI * 2;
    if (rt > 1e-6) tris.push({ p: [[0, hh, 0], [rt * Math.cos(a1), hh, rt * Math.sin(a1)], [rt * Math.cos(a0), hh, rt * Math.sin(a0)]] });
    if (rb > 1e-6) tris.push({ p: [[0, -hh, 0], [rb * Math.cos(a0), -hh, rb * Math.sin(a0)], [rb * Math.cos(a1), -hh, rb * Math.sin(a1)]] });
  }
  return tris;
}

/** Curved panel: a slice of a tube of arc length size[0], height size[1], thickness size[2]; bulges towards +Z. */
function arcMesh(size: Vec3, segments: number, bend: number): Tri[] {
  const [w, h, t] = size;
  const R = w / bend;
  const z0 = -R;
  const n = Math.max(3, segments);
  const ro = R + t / 2, ri = R - t / 2;
  const P = (phi: number, rad: number, y: number): Vec3 => [rad * Math.sin(phi), y, rad * Math.cos(phi) + z0];
  const N = (phi: number, s: number): Vec3 => [s * Math.sin(phi), 0, s * Math.cos(phi)];
  const tris: Tri[] = [];
  for (let i = 0; i < n; i++) {
    const a0 = -bend / 2 + (bend * i) / n, a1 = -bend / 2 + (bend * (i + 1)) / n;
    tris.push({ p: [P(a0, ro, -h / 2), P(a1, ro, -h / 2), P(a1, ro, h / 2)], n: [N(a0, 1), N(a1, 1), N(a1, 1)] });
    tris.push({ p: [P(a0, ro, -h / 2), P(a1, ro, h / 2), P(a0, ro, h / 2)], n: [N(a0, 1), N(a1, 1), N(a0, 1)] });
    tris.push({ p: [P(a0, ri, -h / 2), P(a1, ri, h / 2), P(a1, ri, -h / 2)], n: [N(a0, -1), N(a1, -1), N(a1, -1)] });
    tris.push({ p: [P(a0, ri, -h / 2), P(a0, ri, h / 2), P(a1, ri, h / 2)], n: [N(a0, -1), N(a0, -1), N(a1, -1)] });
    tris.push({ p: [P(a0, ri, h / 2), P(a0, ro, h / 2), P(a1, ro, h / 2)] });
    tris.push({ p: [P(a0, ri, h / 2), P(a1, ro, h / 2), P(a1, ri, h / 2)] });
    tris.push({ p: [P(a0, ri, -h / 2), P(a1, ro, -h / 2), P(a0, ro, -h / 2)] });
    tris.push({ p: [P(a0, ri, -h / 2), P(a1, ri, -h / 2), P(a1, ro, -h / 2)] });
  }
  const s = -bend / 2, e = bend / 2;
  tris.push({ p: [P(s, ri, -h / 2), P(s, ro, -h / 2), P(s, ro, h / 2)] });
  tris.push({ p: [P(s, ri, -h / 2), P(s, ro, h / 2), P(s, ri, h / 2)] });
  tris.push({ p: [P(e, ri, -h / 2), P(e, ro, h / 2), P(e, ro, -h / 2)] });
  tris.push({ p: [P(e, ri, -h / 2), P(e, ri, h / 2), P(e, ro, h / 2)] });
  return tris;
}

/** Surface of revolution from a [radius, y] profile listed top -> bottom, creased where the profile turns sharply. */
function latheMesh(profile: [number, number][], segments: number, zScale: number): Tri[] {
  const segN: [number, number][] = [];
  for (let i = 0; i < profile.length - 1; i++) {
    const dr = profile[i + 1][0] - profile[i][0], dy = profile[i + 1][1] - profile[i][1];
    const l = Math.hypot(dr, dy) || 1;
    segN.push([-dy / l, dr / l]);
  }
  const vertexN = (i: number, end: boolean): [number, number] => {
    const own = segN[i];
    const nb = segN[end ? i + 1 : i - 1];
    if (!nb || own[0] * nb[0] + own[1] * nb[1] < Math.cos(0.87)) return own;
    const x = own[0] + nb[0], y = own[1] + nb[1], l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  };
  const tris: Tri[] = [];
  for (let i = 0; i < profile.length - 1; i++) {
    const [r0, y0] = profile[i], [r1, y1] = profile[i + 1];
    if (r0 < 1e-6 && r1 < 1e-6) continue;
    const n0 = vertexN(i, false), n1 = vertexN(i, true);
    const at = (r: number, y: number, nn: [number, number], j: number): { p: Vec3; n: Vec3 } => {
      const a = (j / segments) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      return { p: [r * c, y, r * s * zScale], n: norm([nn[0] * c, nn[1], (nn[0] * s) / zScale]) };
    };
    for (let j = 0; j < segments; j++) {
      const a = at(r0, y0, n0, j), b = at(r0, y0, n0, j + 1), c = at(r1, y1, n1, j + 1), d = at(r1, y1, n1, j);
      if (r0 > 1e-6) tris.push({ p: [a.p, b.p, c.p], n: [a.n, b.n, c.n] });
      if (r1 > 1e-6) tris.push({ p: [a.p, c.p, d.p], n: [a.n, c.n, d.n] });
    }
  }
  return tris;
}

/** Box with each face split into a grid (unit cube coordinates, flat normals, counter-clockwise from outside). */
function tessBox(size: Vec3, cell: number): Tri[] {
  // face: normal, tangent, bitangent with tangent x bitangent = normal; tangent/bitangent axis indices for the grid sizes
  const faces: { n: Vec3; t: Vec3; b: Vec3; ta: number; ba: number }[] = [
    { n: [1, 0, 0], t: [0, 1, 0], b: [0, 0, 1], ta: 1, ba: 2 },
    { n: [-1, 0, 0], t: [0, 0, 1], b: [0, 1, 0], ta: 2, ba: 1 },
    { n: [0, 1, 0], t: [0, 0, 1], b: [1, 0, 0], ta: 2, ba: 0 },
    { n: [0, -1, 0], t: [1, 0, 0], b: [0, 0, 1], ta: 0, ba: 2 },
    { n: [0, 0, 1], t: [1, 0, 0], b: [0, 1, 0], ta: 0, ba: 1 },
    { n: [0, 0, -1], t: [0, 1, 0], b: [1, 0, 0], ta: 1, ba: 0 },
  ];
  const tris: Tri[] = [];
  for (const f of faces) {
    const nu = Math.max(1, Math.ceil(size[f.ta] / cell)), nv = Math.max(1, Math.ceil(size[f.ba] / cell));
    const P = (i: number, j: number): Vec3 => {
      const u = i / nu - 0.5, v = j / nv - 0.5;
      return [f.n[0] * 0.5 + f.t[0] * u + f.b[0] * v, f.n[1] * 0.5 + f.t[1] * u + f.b[1] * v, f.n[2] * 0.5 + f.t[2] * u + f.b[2] * v];
    };
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      tris.push({ p: [P(i, j), P(i + 1, j), P(i + 1, j + 1)] });
      tris.push({ p: [P(i, j), P(i + 1, j + 1), P(i, j + 1)] });
    }
  }
  return tris;
}

function meshFor(part: Part): Mesh {
  const seg = part.segments ?? 8;
  if (part.shape === 'box' && part.tess) return { tris: tessBox(part.size, part.tess), scaled: false };
  switch (part.shape) {
    case 'capsule': return { tris: capsuleMesh(part.size, seg), scaled: true };
    case 'frustum': return { tris: frustumMesh(part.size, seg), scaled: true };
    case 'arc': return { tris: arcMesh(part.size, Math.max(seg, 8), part.bend ?? 1.3), scaled: true };
    case 'lathe': return { tris: latheMesh(part.profile ?? [[0.5, 0.5], [0.5, -0.5]], seg, part.size[2] / (part.size[0] || 1)), scaled: true };
    default: {
      const smooth = part.smooth ?? (part.shape === 'sphere');
      return { tris: unitMesh(part.shape, seg, smooth), scaled: false };
    }
  }
}

/** Build GPU-ready mesh + skeleton data from a model description. */
export function buildModel(def: ModelDef): BuiltModel {
  const jointIndex = new Map<string, number>();
  def.joints.forEach((j, i) => jointIndex.set(j.name, i));
  const skeleton = new Float32Array(def.joints.length * 4);
  def.joints.forEach((j, i) => {
    const parent = j.parent === undefined ? -1 : jointIndex.get(j.parent);
    if (parent === undefined) throw new Error(`Model "${def.name}": joint "${j.name}" has unknown parent "${j.parent}"`);
    if (parent >= i) throw new Error(`Model "${def.name}": parent "${j.parent}" must be listed before "${j.name}"`);
    skeleton.set([...j.offset, parent], i * 4);
  });

  type V = { p: Vec3; n: Vec3; rgba: number; packed: number };
  const verts: V[] = [];
  let top = 0;
  const jointRest = (name: string): Vec3 => {
    // world-space rest position of a joint pivot (sum of offsets up the chain)
    let i = jointIndex.get(name)!;
    let x = 0, y = 0, z = 0;
    while (i >= 0) { x += skeleton[i * 4]; y += skeleton[i * 4 + 1]; z += skeleton[i * 4 + 2]; i = skeleton[i * 4 + 3]; }
    return [x, y, z];
  };

  const emit = (part: Part, jointName: string, mirror: boolean) => {
    const ji = jointIndex.get(jointName);
    if (ji === undefined) throw new Error(`Model "${def.name}": part "${part.name}" uses unknown joint "${jointName}"`);
    const R = part.rotMat ?? eulerMatrix(part.rot ?? [0, 0, 0]);
    const rgb = [(part.color >> 16) & 255, (part.color >> 8) & 255, part.color & 255];
    const rgba = (rgb[0]) | (rgb[1] << 8) | (rgb[2] << 16) | ((part.team ? 255 : 0) << 24);
    const rough = Math.round(Math.min(1, Math.max(0, part.rough ?? 0.75)) * 255);
    const metal = Math.round(Math.min(1, Math.max(0, part.metal ?? 0)) * 255);
    const packed = (ji & 255) | (rough << 8) | (metal << 16) | ((PATTERN_ID[part.pattern ?? 'none'] | ((part.variant ?? 0) << 4)) << 24);
    const center: Vec3 = part.pos ?? [0, 0, 0];
    const rest = jointRest(jointName);
    const mesh = meshFor(part);
    const sx = mesh.scaled ? [1, 1, 1] : part.size;
    for (const t of mesh.tris) {
      const ps: Vec3[] = [];
      const ns: Vec3[] = [];
      for (let k = 0; k < 3; k++) {
        const v = t.p[k];
        const s: Vec3 = [v[0] * sx[0], v[1] * sx[1], v[2] * sx[2]];
        const r = mulv(R, s);
        let q: Vec3 = [r[0] + center[0], r[1] + center[1], r[2] + center[2]];
        if (mirror) q = [-q[0], q[1], q[2]];
        ps.push(q);
        if (t.n) {
          // normal transforms by the inverse-transpose of the (non-uniform) scale, then the rotation
          const nu = t.n[k];
          const inv: Vec3 = mesh.scaled ? nu : [nu[0] / sx[0], nu[1] / sx[1], nu[2] / sx[2]];
          let nn = norm(mulv(R, norm(inv)));
          if (mirror) nn = [-nn[0], nn[1], nn[2]];
          ns.push(nn);
        }
      }
      // A mirror flips handedness: reverse the winding so faces still point outwards.
      const order = mirror ? [0, 2, 1] : [0, 1, 2];
      const [a, b, c] = order.map((i) => ps[i]);
      const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const w: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const flat = norm([u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]);
      order.forEach((i) => {
        verts.push({ p: ps[i], n: t.n ? ns[i] : flat, rgba, packed });
        top = Math.max(top, rest[1] + ps[i][1]);
      });
    }
  };

  for (const part of def.parts) {
    emit(part, part.joint, false);
    if (part.mirrorTo) emit(part, part.mirrorTo, true);
  }

  const buf = new ArrayBuffer(verts.length * VERTEX_STRIDE);
  const f = new Float32Array(buf);
  const u32 = new Uint32Array(buf);
  verts.forEach((v, i) => {
    const o = i * 8;
    f[o] = v.p[0]; f[o + 1] = v.p[1]; f[o + 2] = v.p[2];
    f[o + 3] = v.n[0]; f[o + 4] = v.n[1]; f[o + 5] = v.n[2];
    u32[o + 6] = v.rgba >>> 0;
    u32[o + 7] = v.packed >>> 0;
  });
  const indices = new Uint32Array(new ArrayBuffer(verts.length * 4)); // no vertex sharing (flat shading)
  for (let i = 0; i < indices.length; i++) indices[i] = i;

  return {
    name: def.name,
    jointNames: def.joints.map((j) => j.name),
    skeleton,
    vertices: buf,
    indices,
    vertexCount: verts.length,
    indexCount: indices.length,
    height: top,
  };
}

/**
 * The model in its REST POSE as one static mesh: every vertex is moved from its joint's local frame into model space (joint
 * pivots are summed up the chain, joints have no rotation at rest). Soft meshes and the voxelizer work on this.
 */
export function buildRestModel(def: ModelDef): BuiltModel {
  const b = buildModel(def);
  const f = new Float32Array(b.vertices);
  const u = new Uint32Array(b.vertices);
  const rest: Vec3[] = [];
  for (let j = 0; j < b.jointNames.length; j++) {
    let i = j, x = 0, y = 0, z = 0;
    while (i >= 0) { x += b.skeleton[i * 4]; y += b.skeleton[i * 4 + 1]; z += b.skeleton[i * 4 + 2]; i = b.skeleton[i * 4 + 3]; }
    rest.push([x, y, z]);
  }
  for (let v = 0; v < b.vertexCount; v++) {
    const r = rest[u[v * 8 + 7] & 255];
    f[v * 8] += r[0]; f[v * 8 + 1] += r[1]; f[v * 8 + 2] += r[2];
  }
  return b;
}

/** Uniformly scale a built mesh about the origin, then translate it (in place). Normals are unchanged. */
export function transformMesh(b: BuiltModel, scale: number, offset: Vec3, yaw = 0): BuiltModel {
  const f = new Float32Array(b.vertices);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  for (let v = 0; v < b.vertexCount; v++) {
    const x = f[v * 8] * scale, z = f[v * 8 + 2] * scale;
    f[v * 8] = x * c + z * s + offset[0];
    f[v * 8 + 1] = f[v * 8 + 1] * scale + offset[1];
    f[v * 8 + 2] = -x * s + z * c + offset[2];
    if (yaw !== 0) {
      const nx = f[v * 8 + 3], nz = f[v * 8 + 5];
      f[v * 8 + 3] = nx * c + nz * s;
      f[v * 8 + 5] = -nx * s + nz * c;
    }
  }
  return b;
}

/** A copy of the model that keeps only the parts attached to the given joints (the rig is kept whole). */
export function filterModel(def: ModelDef, joints: string[]): ModelDef {
  return { name: def.name, joints: def.joints, parts: def.parts.filter((p) => joints.includes(p.joint) || (p.mirrorTo !== undefined && joints.includes(p.mirrorTo))) };
}
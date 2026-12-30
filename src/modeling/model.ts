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
export type Shape = 'box' | 'cylinder' | 'sphere' | 'cone' | 'wedge' | 'capsule' | 'frustum' | 'arc' | 'lathe' | 'loft' | 'mesh';
export type Pattern = 'none' | 'camo' | 'mail' | 'cloth' | 'leather' | 'wood' | 'emissive' | 'glass' | 'stone' | 'foliage' | 'bark' | 'skin';
/** emissive = lights (glows, ignores shadows); glass = dark glossy panel that is skipped when the camera is inside the cab. */
export const PATTERN_ID: Record<Pattern, number> = { none: 0, camo: 1, mail: 2, cloth: 3, leather: 4, wood: 5, emissive: 6, glass: 7, stone: 8, foliage: 9, bark: 10, skin: 11 };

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
  /** Force smooth (true) or faceted (false) normals. Default: smooth for sphere / capsule / frustum, flat otherwise. For `loft` and `mesh` parts, smooth means smooth GROUPS: normals are averaged across shared vertices except over edges sharper than `creaseAngle`. */
  smooth?: boolean;
  /** mesh: explicit per-vertex normals (local frame; an entry may be undefined = that vertex is flat shaded). A triangle uses them when all three corners have one. */
  normals?: (Vec3 | undefined)[];
  /** mesh: one colour (0xRRGGBB) per vertex, so a face can carry painted detail (see `LowPoly.decal`). Without it the whole part is `color`. */
  colors?: number[];
  /** loft / mesh with `smooth`: edges sharper than this angle (degrees, default 40) stay creased. */
  creaseAngle?: number;
  /**
   * arc: a curved panel (a slice of a tube). size = [arc length, height, thickness]; it bulges towards +Z and is
   * centred on its middle; end is the total angle in radians (default 1.3; 0.3 = nearly flat, 3 = half a tube).
   */
  bend?: number;
  /**
   * lathe: a surface of revolution about Y, built at final size from [radius, y] points listed from one end to the other (top down or bottom up:
   * the faces point OUTWARD either way; set `inside: true` for an inner shell such as the lining of a helmet, whose faces point in). Normals are smoothed across gentle corners and creased across sharp ones. Use size [1, 1, k]
   * for k = depth / width of an elliptical cross-section (1 = round).
   */
  profile?: [number, number][];
  /** lathe: the faces point INWARD, towards the axis (an inner lining). Default false. */
  inside?: boolean;
  /**
   * loft: a closed solid built from RINGS OF EXPLICIT VERTICES (final units, relative to `pos`). Every ring has the same number of points
   * (listed in the same direction, e.g. clockwise seen from above); consecutive rings are stitched with quads and both ends are capped.
   * You place every vertex; the faces follow. Flat shaded unless `smooth`. `size` is ignored (use [1, 1, 1]). See modeling/lowpoly.ts.
   */
  rings?: Vec3[][];
  /**
   * SKINNING (2 to 4 bones per vertex): the part's vertices follow their own `joint` and are pulled towards up to three other joints, so one skin can bend over an
   * elbow, a knee or a neck instead of breaking into rigid pieces. Each entry has a target joint `to` and EITHER `rings: [from, until]` (a loft: ring indices; the
   * weight ramps smoothly from 0 at `from` to 1 at `until`, so a forearm skin starts on the elbow joint's parent and ends fully on the elbow's child) OR `weights`
   * (a mesh: one 0..1 weight per vertex). The weights of all entries are added, the rest stays on `joint` (so at most 3 entries). `mirrorTo` names the target
   * for the mirrored copy of the part (`Part.mirrorTo`). The GPU crowd renderer, the inspector and `meshesFromModel({ nested: true, skinned: true })` bend the skin; the rasteriser, static meshes and the default one-mesh-per-joint rig see the rest pose.
   */
  blend?: Blend[];
  /** loft: intended creases (ring indices and point indices of the FINAL rings): `lintSmoothness` does not call an S next to one a wobble. See `sharpIndices`. */
  creases?: { rings?: number[]; points?: number[] };
  /** loft: cells to leave out, each `[k0, k1, i0, i1]` = rings k0..k1 and ring points i0..i1 (integers; i may wrap past the end). A hole is lined with `LowPoly.opening`. */
  holes?: [number, number, number, number][];
  /** loft: leave the first / last ring open (no cap). Default false. */
  openStart?: boolean;
  openEnd?: boolean;
  /** mesh: free-form vertices (final units, relative to `pos`) and faces as lists of vertex indices (3 = triangle, 4 = quad, more = fan), counter-clockwise seen from outside. */
  verts?: Vec3[];
  faces?: number[][];
  /** Advanced: a row-major 3x3 rotation that replaces rot (set by placeParts). */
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
  /** Two words per vertex: bytes 0-2 of word 0 = the extra joints, bytes 0-2 of word 1 = their weights /255 (the vertex's own joint gets the rest). All zero = rigid. */
  skin?: Uint32Array;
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

export interface Blend {
  to: string;
  mirrorTo?: string;
  /** loft: `[from, until]` ramps the weight 0 -> 1 over those ring indices (smoothstep); `[a, b, c, d]` rises over a..b and falls back to 0 over c..d (a middle segment of a chain). */
  rings?: [number, number] | [number, number, number, number];
  /** mesh: one 0..1 weight per vertex. loft: one per ring point, index = ring * pointsPerRing + point (cloth that moves differently front and back). */
  weights?: number[];
}

export interface Tri {
  p: [Vec3, Vec3, Vec3];
  /** loft: the ring index of each corner (what `Part.blend.rings` ramps over). */
  k?: [number, number, number];
  /** mesh: the vertex index of each corner (what `Part.blend.weights` is indexed by). */
  vi?: [number, number, number];
  /** A cell that was cut out of a loft: kept while the normals are worked out (so the edge of a hole shades as if it were closed), then dropped. */
  hole?: boolean;
  /** Optional per-corner colours (0xRRGGBB); absent = the part's colour. */
  col?: [number, number, number];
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

/** Surface of revolution from a [radius, y] profile, creased where the profile turns sharply. Faces point outward unless `inside`. */
function latheMesh(given: [number, number][], segments: number, zScale: number, inside = false): Tri[] {
  // the winding below is right for a profile that runs clockwise in the (radius, y) half-plane once closed along the axis (top -> down); the signed area says which way this one runs
  const loop: [number, number][] = [...given, [0, given[given.length - 1][1]], [0, given[0][1]]];
  let area = 0;
  for (let i = 0; i < loop.length; i++) { const [x0, y0] = loop[i], [x1, y1] = loop[(i + 1) % loop.length]; area += x0 * y1 - x1 * y0; }
  const profile = (area > 1e-9) !== inside ? [...given].reverse() : given;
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

/** Signed volume of a triangle soup (positive when the faces wind counter-clockwise seen from outside). */
function signedVolume(tris: Tri[]): number {
  let v = 0;
  for (const { p: [a, b, c] } of tris) v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  return v / 6;
}

/** Stitch rings of vertices into quads, cap the ends with fans, and flip the winding when the solid came out inside-out. */
export function loftMesh(rings: Vec3[][], openStart: boolean, openEnd: boolean, holes?: [number, number, number, number][], keepHoles = false): Tri[] {
  const tris: Tri[] = [];
  const n = rings[0]?.length ?? 0;
  for (let k = 0; k < rings.length; k++) if (rings[k].length !== n) throw new Error('loft: every ring needs the same number of points');
  for (let k = 0; k + 1 < rings.length; k++) {
    for (let i = 0; i < n; i++) {
      const cut = !!holes && holes.some((h) => k >= h[0] && k < h[1] && ((((i - h[2]) % n) + n) % n) < h[3] - h[2]);      // a cell cut out of the surface
      if (cut && !keepHoles) continue;
      const j = (i + 1) % n;
      const a = rings[k][i], b = rings[k][j], c = rings[k + 1][j], d = rings[k + 1][i];
      const same = (p: Vec3, q: Vec3) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) < 1e-9;     // a collapsed ring (a cap made of cells) makes one triangle of each quad degenerate
      if (!same(a, b) && !same(b, c) && !same(a, c)) tris.push({ p: [a, b, c], k: [k, k, k + 1], vi: [k * n + i, k * n + j, (k + 1) * n + j], hole: cut || undefined });
      if (!same(a, c) && !same(c, d) && !same(a, d)) tris.push({ p: [a, c, d], k: [k, k + 1, k + 1], vi: [k * n + i, (k + 1) * n + j, (k + 1) * n + i], hole: cut || undefined });
    }
  }
  const centre = (r: Vec3[]): Vec3 => [r.reduce((s, p) => s + p[0], 0) / n, r.reduce((s, p) => s + p[1], 0) / n, r.reduce((s, p) => s + p[2], 0) / n];
  if (!openStart && rings.length) { const c = centre(rings[0]); for (let i = 0; i < n; i++) tris.push({ p: [c, rings[0][(i + 1) % n], rings[0][i]], k: [0, 0, 0], vi: [i, (i + 1) % n, i] }); }
  if (!openEnd && rings.length) { const L = rings[rings.length - 1], c = centre(L); for (let i = 0; i < n; i++) tris.push({ p: [c, L[i], L[(i + 1) % n]], k: [rings.length - 1, rings.length - 1, rings.length - 1], vi: [(rings.length - 1) * n + i, (rings.length - 1) * n + i, (rings.length - 1) * n + (i + 1) % n] }); }
  // which way is out? A closed solid knows from its signed volume; a tube with an open end (a branch, a pipe) has no volume, so its quads vote: they should face away from the ring centres
  let flip: boolean;
  if (openStart || openEnd) {
    let vote = 0;
    for (let k = 0; k + 1 < rings.length; k++) {
      const c = centre(rings[k]);
      for (let i = 0; i < n; i++) {
        const a = rings[k][i], b = rings[k][(i + 1) % n], d = rings[k + 1][i];
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
        const nx = u[1] * w[2] - u[2] * w[1], ny = u[2] * w[0] - u[0] * w[2], nz = u[0] * w[1] - u[1] * w[0];
        vote += nx * (a[0] - c[0]) + ny * (a[1] - c[1]) + nz * (a[2] - c[2]);
      }
    }
    flip = vote < 0;          // raw quads that face the ring centres are inside out: turn them round
  } else flip = signedVolume(tris) < 0;
  if (flip) return tris.map((t) => ({ p: [t.p[0], t.p[2], t.p[1]], hole: t.hole, k: t.k && ([t.k[0], t.k[2], t.k[1]] as [number, number, number]), vi: t.vi && ([t.vi[0], t.vi[2], t.vi[1]] as [number, number, number]) }));
  return tris;
}

/**
 * Smooth groups: give every triangle corner the average normal of the triangles that share its position AND bend away from this triangle by
 * less than `crease` radians. Curved surfaces then shade as curves while real edges (a shoulder line, the lip of a wheel arch) stay sharp.
 */
export function smoothNormals(tris: Tri[], crease: number): Tri[] {
  const key = (p: Vec3) => Math.round(p[0] * 1e4) + ',' + Math.round(p[1] * 1e4) + ',' + Math.round(p[2] * 1e4);
  const cross = (a: Vec3, b: Vec3, c: Vec3): Vec3 => { const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]; return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; };
  const fn = tris.map((tr) => cross(tr.p[0], tr.p[1], tr.p[2]));       // area weighted
  const unit = (v: Vec3): Vec3 => { const l = Math.hypot(v[0], v[1], v[2]); return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 1, 0]; };
  const at = new Map<string, number[]>();
  tris.forEach((tr, i) => tr.p.forEach((p) => { const k = key(p); const l = at.get(k); if (l) l.push(i); else at.set(k, [i]); }));
  const cosC = Math.cos(crease);
  return tris.map((tr, i) => {
    if (tr.n) return tr;                       // explicit normals win
    const ni = unit(fn[i]);
    const n = tr.p.map((p): Vec3 => {
      let sx = 0, sy = 0, sz = 0;
      for (const j of at.get(key(p))!) { const nj = unit(fn[j]); if (ni[0] * nj[0] + ni[1] * nj[1] + ni[2] * nj[2] >= cosC) { sx += fn[j][0]; sy += fn[j][1]; sz += fn[j][2]; } }
      return unit([sx, sy, sz]);
    }) as [Vec3, Vec3, Vec3];
    return { p: tr.p, n, col: tr.col, hole: tr.hole, k: tr.k, vi: tr.vi };
  });
}

export function freeMesh(verts: Vec3[], faces: number[][], colors?: number[], normals?: (Vec3 | undefined)[]): Tri[] {
  const tris: Tri[] = [];
  for (const f of faces) for (let i = 1; i + 1 < f.length; i++) {
    const ns = normals ? [normals[f[0]], normals[f[i]], normals[f[i + 1]]] : undefined;
    tris.push({ p: [verts[f[0]], verts[f[i]], verts[f[i + 1]]], vi: [f[0], f[i], f[i + 1]], col: colors ? [colors[f[0]], colors[f[i]], colors[f[i + 1]]] : undefined, n: ns && ns[0] && ns[1] && ns[2] ? [ns[0], ns[1], ns[2]] : undefined });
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
    case 'loft': case 'mesh': {
      // a loft with holes is smoothed as if it were whole, so the edge of a cut shades like the surface it was cut from (the hinged part fitted in it matches)
      const tris = part.shape === 'loft' ? loftMesh(part.rings ?? [], part.openStart ?? false, part.openEnd ?? false, part.holes, !!part.smooth) : freeMesh(part.verts ?? [], part.faces ?? [], part.colors, part.normals);
      return { tris: part.smooth ? smoothNormals(tris, ((part.creaseAngle ?? 40) * Math.PI) / 180).filter((t) => !t.hole) : tris, scaled: true };
    }
    case 'lathe': return { tris: latheMesh(part.profile ?? [[0.5, 0.5], [0.5, -0.5]], seg, part.size[2] / (part.size[0] || 1), part.inside), scaled: true };
    default: {
      const smooth = part.smooth ?? (part.shape === 'sphere');
      return { tris: unitMesh(part.shape, seg, smooth), scaled: false };
    }
  }
}

const SHAPES: readonly Shape[] = ['box', 'cylinder', 'sphere', 'cone', 'wedge', 'capsule', 'frustum', 'arc', 'lathe', 'loft', 'mesh'];

/** Fail with a message that names the model, the joint or part, what was expected and what was given (a wrong field must never make a silently wrong model). */
function checkModel(def: ModelDef): void {
  const show = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v)?.slice(0, 60) ?? String(v));
  const is3 = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));
  const fail = (what: string): never => { throw new Error(`Model "${def?.name ?? '?'}": ${what}`); };
  if (!def || !Array.isArray(def.joints) || !def.joints.length || !Array.isArray(def.parts)) fail('a model is { name, joints: [at least a root], parts: [] }');
  const names = new Set<string>();
  def.joints.forEach((j, i) => {
    if (typeof j.name !== 'string' || !j.name) fail(`joint ${i} needs a name`);
    if (names.has(j.name)) fail(`two joints are called "${j.name}"`);
    names.add(j.name);
    if (!is3(j.offset)) fail(`joint "${j.name}" needs offset: [x, y, z] (its position relative to the parent joint), got ${show(j.offset)}`);
    if (j.parent !== undefined && typeof j.parent !== 'string') fail(`joint "${j.name}" parent must be the NAME of an earlier joint, got ${show(j.parent)}`);
  });
  def.parts.forEach((p, i) => {
    const at = `part "${p.name ?? i}"`;
    if (!SHAPES.includes(p.shape)) fail(`${at} has shape ${show(p.shape)}; the shapes are ${SHAPES.join(', ')}`);
    if (!names.has(p.joint)) fail(`${at} uses unknown joint ${show(p.joint)}; the joints are ${[...names].join(', ')}`);
    if (p.shape !== 'loft' && p.shape !== 'mesh' && !is3(p.size)) fail(`${at} (${p.shape}) needs size: [x, y, z], got ${show(p.size)}`);
    if (p.pos !== undefined && !is3(p.pos)) fail(`${at} pos must be [x, y, z], got ${show(p.pos)}`);
    if (p.rot !== undefined && !is3(p.rot)) fail(`${at} rot must be [x, y, z] in radians, got ${show(p.rot)}`);
    if (!Number.isFinite(p.color) && !(p.shape === 'mesh' && p.colors?.length)) fail(`${at} needs color: 0xRRGGBB, got ${show(p.color)}`);
    if (p.shape === 'lathe' && p.profile !== undefined && !(Array.isArray(p.profile) && p.profile.length >= 2 && p.profile.every((q) => Array.isArray(q) && q.length === 2 && q.every((n) => Number.isFinite(n)) && q[0] >= 0)))
      fail(`${at} profile must be at least two [radius, y] pairs with radius >= 0, got ${show(p.profile)}`);
    if (p.shape === 'loft' && !(Array.isArray(p.rings) && p.rings.length >= 2)) fail(`${at} (loft) needs rings: at least two rings of [x, y, z] points`);
    if (p.shape === 'mesh' && !(Array.isArray(p.verts) && Array.isArray(p.faces))) fail(`${at} (mesh) needs verts: [[x, y, z]] and faces: [[vertex indices]]`);
  });
}

/** Build GPU-ready mesh + skeleton data from a model description. */
export function buildModel(def: ModelDef, opts: { weld?: boolean } = {}): BuiltModel {
  checkModel(def);
  const jointIndex = new Map<string, number>();
  def.joints.forEach((j, i) => jointIndex.set(j.name, i));
  const skeleton = new Float32Array(def.joints.length * 4);
  def.joints.forEach((j, i) => {
    const parent = j.parent === undefined ? -1 : jointIndex.get(j.parent);
    if (parent === undefined) throw new Error(`Model "${def.name}": joint "${j.name}" has unknown parent "${j.parent}"`);
    if (parent >= i) throw new Error(`Model "${def.name}": parent "${j.parent}" must be listed before "${j.name}"`);
    skeleton.set([...j.offset, parent], i * 4);
  });

  type V = { p: Vec3; n: Vec3; rgba: number; packed: number; skin: [number, number] };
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
    const toRgba = (c: number) => ((c >> 16) & 255) | (((c >> 8) & 255) << 8) | ((c & 255) << 16) | ((part.team ? 255 : 0) << 24);
    const rough = Math.round(Math.min(1, Math.max(0, part.rough ?? 0.75)) * 255);
    const metal = Math.round(Math.min(1, Math.max(0, part.metal ?? 0)) * 255);
    const packed = (ji & 255) | (rough << 8) | (metal << 16) | ((PATTERN_ID[part.pattern ?? 'none'] | ((part.variant ?? 0) << 4)) << 24);
    const center: Vec3 = part.pos ?? [0, 0, 0];
    const rest = jointRest(jointName);
    const mesh = meshFor(part);
    const sx = mesh.scaled ? [1, 1, 1] : part.size;
    // skinning: the extra joints of this part (the mirrored copy uses each entry's mirrorTo) and the weight of each at a corner
    const blends = (part.blend ?? []).slice(0, 3).map((b) => ({ b, ji: jointIndex.get(mirror ? b.mirrorTo ?? b.to : b.to) ?? -1 })).filter((x) => x.ji >= 0);
    const smooth01 = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
    const skinWords = (t: Tri, corner: number): [number, number] => {
      if (!blends.length) return [0, 0];
      let w0 = 0, w1 = 0;
      let total = 0;
      const ws = blends.map(({ b }) => {
        let w = 0;
        if (b.weights && t.vi) w = b.weights[t.vi[corner]] ?? 0;
        else if (b.rings && t.k) {
          const r = b.rings, k = t.k[corner];
          w = smooth01((k - r[0]) / ((r[1] - r[0]) || 1));
          if (r.length === 4) w *= 1 - smooth01((k - r[2]) / ((r[3] - r[2]) || 1));
        }
        total += w;
        return w;
      });
      const scale = total > 1 ? 1 / total : 1;
      blends.forEach(({ ji }, q) => { w0 |= (ji & 255) << (8 * q); w1 |= Math.round(ws[q] * scale * 255) << (8 * q); });
      return [w0 >>> 0, w1 >>> 0];
    };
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
        verts.push({ p: ps[i], n: t.n ? ns[i] : flat, rgba: t.col ? toRgba(t.col[i]) : rgba, packed, skin: skinWords(t, i) });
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
  const skin = new Uint32Array(verts.length * 2);
  verts.forEach((v, i) => { skin[i * 2] = v.skin[0]; skin[i * 2 + 1] = v.skin[1]; });
  // `weld: true` WELDS identical vertices (same position, normal, colour, joint/material word and skin weights, compared bit for bit): smooth surfaces share their corners, so a 50k-triangle model keeps
  // about 25k vertices instead of 150k, and the GPU vertex cache and the skinning shader do a third of the work. Flat (creased) corners keep their separate normals, so nothing changes visually. OFF by default: much older code reads the buffer as 3 vertices per triangle (`indices[i] = i`: the per-joint meshes of a car, the voxelizer, damage, soft meshes), only index-aware consumers (the crowd renderer, the skinned rig) ask for it.
  const total = verts.length, remap = new Uint32Array(total), seen = new Map<string, number>(), keep: number[] = [];
  for (let i = 0; i < total; i++) {
    if (!opts.weld) { remap[i] = i; keep.push(i); continue; }
    const q = i * 8, key = u32[q] + ',' + u32[q + 1] + ',' + u32[q + 2] + ',' + u32[q + 3] + ',' + u32[q + 4] + ',' + u32[q + 5] + ',' + u32[q + 6] + ',' + u32[q + 7] + ',' + skin[i * 2] + ',' + skin[i * 2 + 1];
    let k = seen.get(key);
    if (k === undefined) { k = keep.length; seen.set(key, k); keep.push(i); }
    remap[i] = k;
  }
  const nv = keep.length, wbuf = new ArrayBuffer(nv * VERTEX_STRIDE), wu = new Uint32Array(wbuf), wskin = new Uint32Array(nv * 2);
  for (let k = 0; k < nv; k++) { const i = keep[k]; for (let w = 0; w < 8; w++) wu[k * 8 + w] = u32[i * 8 + w]; wskin[k * 2] = skin[i * 2]; wskin[k * 2 + 1] = skin[i * 2 + 1]; }
  const indices = new Uint32Array(total);
  for (let i = 0; i < total; i++) indices[i] = remap[i];

  return {
    name: def.name,
    jointNames: def.joints.map((j) => j.name),
    skeleton,
    vertices: wbuf,
    skin: wskin,
    indices,
    vertexCount: nv,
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
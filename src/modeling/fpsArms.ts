/**
 * FIRST-PERSON ARMS: one arm from the elbow to the fingertips for a viewmodel (`fpsArm({ side })`; the other arm is the mirror image), modelled on a tactical glove reference: a rolled
 * sleeve, bare forearm, a glove of fabric with a leather palm, seams in the creases of every finger, and a hard knuckle guard with a plate on every finger.
 *
 * The arm lies along +z (the camera looks along +z from behind the elbow), the back of the hand up (+y), the palm down, the thumb on the side of the body (-x for the right arm).
 * Units are the people's (1 = 0.5 m): the forearm is 0.52 long, the hand 0.37 from the wrist to the tip of the middle finger.
 * Its own skeleton, 17 joints: `forearm` (the elbow) -> `wrist` -> for the index, middle, ring and pinky fingers `<name>_0` (the knuckle), `_1`, `_2`, and for the thumb `thumb_0` (the wrist
 * end of its metacarpal), `_1`, `_2`. Every bone bends about x (`rx` > 0 curls it towards the palm); the clips `relaxed`, `fist`, `grip` and `point` are finger poses.
 * Every vertex is weighted to the (up to three) nearest bones, so the fingers bend smoothly and the knuckle guard moves with the hand. Browser or Node. @experimental
 */
import { LowPoly, type PartOptions } from './lowpoly';
import type { JointDef, ModelDef, Part, Vec3 } from './model';
import { capsule, displace, ellipsoid, inflate, intersect, meshSdf, noise3, plane, roundBox, smoothUnion, subtract, unionAll, type Sdf, type V3 } from './sdf';
import { bakeAO, shadeColors } from './bake';

export interface FpsArmOptions {
  /** Which arm (default 'right'). The left arm is the exact mirror image. */
  side?: 'right' | 'left';
  /** Skin colour of the forearm (default a warm tan). */
  skin?: number;
  /** Glove colour (default a dark worn grey). */
  glove?: number;
  /** Sleeve cloth colour. */
  sleeve?: number;
  /** Mesh cell of the glove in units (default 0.0042; the forearm and sleeve use 2.5x that). */
  cell?: number;
  /** Add the velcro wrist strap to the gloved arm (default false: the plain gauntlet reads as more believable). */
  strap?: boolean;
  /** A BARE arm: no sleeve, glove, guard or strap; the skin runs unbroken from the elbow to the fingertips with tendons, knuckles, joint wrinkles, veins, forearm hair and nails. */
  bare?: boolean;
  /** Bake ambient occlusion into the vertex colours (default true). */
  ao?: boolean;
}

const sm = (a: number, b: number, v: number): number => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const mixC = (a: number, b: number, t: number): number => {
  const r = Math.round(((a >> 16) & 255) * (1 - t) + ((b >> 16) & 255) * t), g = Math.round(((a >> 8) & 255) * (1 - t) + ((b >> 8) & 255) * t), bl = Math.round((a & 255) * (1 - t) + (b & 255) * t);
  return (r << 16) | (g << 8) | bl;
};
const norm = (v: V3): V3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/** The forearm's length (elbow to wrist), in units. */
export const FPS_WRIST = 0.52;

interface Bone { name: string; parent: string | null; a: V3; b: V3; sigma: number }

/** The skeleton of an arm as bone segments in the arm's frame (the right arm; `sd` mirrors x). */
function skeleton(sd: number): { bones: Bone[]; joints: JointDef[]; fingers: { name: string; x: number; mcp: V3; pts: V3[]; r: number }[]; thumb: V3[] } {
  const W = FPS_WRIST, P = (x: number, y: number, z: number): V3 => [sd * x, y, z];
  const bones: Bone[] = [{ name: 'forearm', parent: null, a: P(0, 0, 0), b: P(0, 0, W), sigma: 0.05 }, { name: 'wrist', parent: 'forearm', a: P(0, 0, W), b: P(0, -0.004, W + 0.2), sigma: 0.05 }];
  const fingers: { name: string; x: number; mcp: V3; pts: V3[]; r: number }[] = [];
  const defs: [string, number, number, [number, number, number], number][] = [
    ['index', -0.057, 0.207, [0.075, 0.045, 0.036], 0.0178], ['middle', -0.019, 0.216, [0.083, 0.051, 0.04], 0.0185], ['ring', 0.019, 0.208, [0.077, 0.047, 0.038], 0.0178], ['pinky', 0.054, 0.19, [0.06, 0.036, 0.032], 0.0152],
  ];
  for (const [name, x, zo, len, r] of defs) {
    const mcp = P(x, -0.006, W + zo), pip = add(mcp, [0, 0, 1], len[0]), dip = add(pip, [0, 0, 1], len[1]), tip = add(dip, [0, 0, 1], len[2]);
    bones.push({ name: name + '_0', parent: 'wrist', a: mcp, b: pip, sigma: 0.022 }, { name: name + '_1', parent: name + '_0', a: pip, b: dip, sigma: 0.014 }, { name: name + '_2', parent: name + '_1', a: dip, b: tip, sigma: 0.012 });
    fingers.push({ name, x, mcp, pts: [mcp, pip, dip, tip], r });
  }
  const cmc = P(-0.04, -0.02, W + 0.04), d1 = norm([-0.5 * sd, -0.2, 0.85]), d2 = norm([-0.4 * sd, -0.15, 0.9]), d3 = norm([-0.3 * sd, -0.1, 0.95]);
  const mcpT = add(cmc, d1, 0.095), ipT = add(mcpT, d2, 0.075), tipT = add(ipT, d3, 0.062);
  bones.push({ name: 'thumb_0', parent: 'wrist', a: cmc, b: mcpT, sigma: 0.026 }, { name: 'thumb_1', parent: 'thumb_0', a: mcpT, b: ipT, sigma: 0.018 }, { name: 'thumb_2', parent: 'thumb_1', a: ipT, b: tipT, sigma: 0.012 });
  const rest = new Map<string, V3>([['forearm', P(0, 0, 0)]]);
  for (const b of bones) if (b.name !== 'forearm') rest.set(b.name, b.a);
  const joints: JointDef[] = bones.map((b) => ({ name: b.name, parent: b.parent ?? undefined, offset: b.parent ? ([b.a[0] - rest.get(b.parent)![0], b.a[1] - rest.get(b.parent)![1], b.a[2] - rest.get(b.parent)![2]] as Vec3) : ([0, 0, 0] as Vec3) }));
  return { bones, joints, fingers, thumb: [cmc, mcpT, ipT, tipT] };
}

const distSeg = (p: V3, a: V3, b: V3): number => {
  const ab: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ap: V3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / (ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2] || 1)));
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
};

const ARM_CACHE = new Map<string, ModelDef>();
/** A first-person arm model. Building one takes about 5 seconds (it meshes a distance field), so the result is CACHED by its options (the two hands of a second `ViewmodelArms` cost nothing), and a page can build them on a WORKER (`ViewmodelArmsOptions.models`) while the rest of it loads. */
export function fpsArm(o: FpsArmOptions = {}): ModelDef {
  const key = JSON.stringify(o);
  let m = ARM_CACHE.get(key);
  if (!m) { m = buildFpsArm(o); ARM_CACHE.set(key, m); }
  return m;
}
function buildFpsArm(o: FpsArmOptions = {}): ModelDef {
  const sd = o.side === 'left' ? -1 : 1, W = FPS_WRIST, cell = o.cell ?? 0.0042, big = cell * 2.6;
  const SKIN = o.skin ?? 0xc08a6a, GLOVE = o.glove ?? 0x52555a, SLEEVE = o.sleeve ?? 0x4a4c4a;
  const P = (x: number, y: number, z: number): V3 => [sd * x, y, z];
  const sk = skeleton(sd), m = new LowPoly(sk.joints.map((j) => ({ ...j, offset: [...j.offset] as Vec3 })));
  const names = sk.bones.map((b) => b.name);

  // ---- the shapes (all in the arm's frame, mirrored by `sd`)
  const forearm: Sdf = unionAll([
    capsule(P(0, 0, -0.62), P(0, 0, -0.1), 0.088, 0.078), capsule(P(0, 0, -0.1), P(0, 0, W + 0.02), 0.077, 0.047),   // an upper-arm stub behind the elbow: in a viewmodel the elbow end must be off-screen
    ellipsoid(P(0.004, 0.004, 0.13), [0.066, 0.064, 0.19]),                                           // the muscle belly
  ], 0.04);
  const palm = unionAll([
    ellipsoid(P(0, -0.004, W + 0.105), [0.082, 0.027, 0.108]),
    ellipsoid(P(-0.052, -0.022, W + 0.055), [0.04, 0.03, 0.06]),                                       // the thumb's mound
    ellipsoid(P(0, 0, W - 0.01), [0.052, 0.042, 0.06]),                                                // the wrist
  ], 0.03);
  const fingerSdf = (f: { pts: V3[]; r: number }): Sdf => unionAll([capsule(f.pts[0], f.pts[1], f.r, f.r * 0.94), capsule(f.pts[1], f.pts[2], f.r * 0.94, f.r * 0.88), capsule(f.pts[2], f.pts[3], f.r * 0.88, f.r * 0.74)], 0.004);
  const thumbSdf: Sdf = unionAll([capsule(sk.thumb[0], sk.thumb[1], 0.032, 0.0245), capsule(sk.thumb[1], sk.thumb[2], 0.0245, 0.0205), capsule(sk.thumb[2], sk.thumb[3], 0.0205, 0.0168)], 0.004);
  const fingersAll = unionAll([...sk.fingers.map(fingerSdf), thumbSdf], 0.005);
  const hand: Sdf = smoothUnion(palm, fingersAll, 0.012);

  // glove = the hand grown by the cloth, with a gauntlet over the wrist, creases at every finger joint and a few folds in the back
  const gauntlet = capsule(P(0, 0, W - 0.075), P(0, 0, W + 0.03), 0.056, 0.056);
  const gloveBase: Sdf = smoothUnion(inflate(hand, 0.0062), gauntlet, 0.02);
  const creaseAt: [number, number, number][] = [];                                                    // [x, z, strength] of every joint crease
  for (const f of sk.fingers) for (let k = 1; k <= 3; k++) creaseAt.push([f.x * sd * sd, f.pts[k - 1][2] + (k === 1 ? 0 : 0), k === 1 ? 1 : 0.8]);
  const creases = (x: number, _y: number, z: number): number => {
    let c = 0;
    for (const [fx, fz, s] of creaseAt) { const ax = Math.abs(x * sd - fx); if (ax < 0.03) c += s * Math.exp(-(((z - fz) / 0.0048) ** 2)) * Math.exp(-((ax / 0.016) ** 2)); }
    return c;
  };
  const gloveF: Sdf = displace(gloveBase, (x, y, z) => -0.0045 * creases(x, y, z) + 0.0018 * noise3(x * 70, y * 70, z * 70, 5) + 0.0032 * Math.sin(z * 150 + y * 40 + 2 * noise3(x * 20, 0, z * 20, 2)) * (1 - sm(W + 0.0, W + 0.14, z)) * sm(W - 0.035, W + 0.02, z) * (y > 0 ? 1 : 0.4));

  // knuckle guard: a plate on every finger's first phalanx and a row of domes over the knuckles with a bridge across
  const guardShapes: Sdf[] = [];
  for (const f of sk.fingers) {
    guardShapes.push(ellipsoid([f.mcp[0], f.mcp[1] + 0.0215, f.mcp[2] + 0.033], [0.0148, 0.0062, 0.036]));                   // a long flat plate on the first phalanx
    guardShapes.push(ellipsoid([f.mcp[0], f.mcp[1] + 0.0205, f.mcp[2] + 0.103], [0.0128, 0.0048, 0.018]));                   // a small one on the middle phalanx
  }
  guardShapes.push(ellipsoid(P(-0.004, 0.0215, W + 0.178), [0.077, 0.0115, 0.026]));                                              // the broad shell over the knuckles
  guardShapes.push(roundBox(P(-0.004, 0.027, W + 0.176), [0.058, 0.0035, 0.0105], 0.003));                                         // a ridge along it
  for (const f of sk.fingers) guardShapes.push(ellipsoid([f.mcp[0], f.mcp[1] + 0.0285, f.mcp[2] - 0.012], [0.0145, 0.0072, 0.0135]));   // a raised pad over each knuckle
  guardShapes.push(ellipsoid(sk.thumb[1].map((v, i) => (i === 1 ? v + 0.011 : v)) as V3, [0.019, 0.0075, 0.024]));                   // the thumb plate
  const guardF: Sdf = unionAll(guardShapes, 0.007);

  // wrist strap (a band round the gauntlet with a velcro tab) and the pull loop
  const strap: Sdf = subtract(capsule(P(0, 0, W - 0.04), P(0, 0, W + 0.018), 0.0645, 0.0645), capsule(P(0, 0, W - 0.07), P(0, 0, W + 0.05), 0.055, 0.055));
  const tab: Sdf = smoothUnion(roundBox(P(0.004, 0.064, W - 0.012), [0.034, 0.0055, 0.036], 0.003), roundBox(P(0.02, 0.0645, W - 0.004), [0.02, 0.003, 0.022], 0.002), 0.004);
  const strapF: Sdf = unionAll([strap, tab], 0.004);

  // the sleeve: a plain tube with a clean double roll at the hem (two soft tori) and only a faint crumple
  const torus = (z0: number, R: number, r: number): Sdf => (x, y, z) => Math.hypot(Math.hypot(x, y) - R, z - z0) - r;
  const sleeveTube = capsule(P(0, 0, -0.62), P(0, 0, 0.2), 0.092, 0.084);
  const sleeveF: Sdf = displace(smoothUnion(smoothUnion(sleeveTube, torus(0.205, 0.086, 0.03), 0.03), torus(0.258, 0.08, 0.026), 0.02),
    (x, y, z) => 0.0035 * noise3(x * 22, y * 22, z * 22, 9) + 0.0025 * Math.sin(Math.atan2(y, x * sd) * 3 + z * 14) * sm(-0.1, 0.1, z));

  // ---- weights: each vertex follows its two nearest bones (a triangle's three vertices then rarely need more than the four bones one part can skin) (a soft falloff by distance)
  const weightsAt = (x: number, y: number, z: number): number[] => {
    const p: V3 = [x, y, z], d = sk.bones.map((b) => distSeg(p, b.a, b.b)), dm = Math.min(...d);
    const w = d.map((v, i) => Math.exp(-(v - dm) / sk.bones[i].sigma));
    const idx = w.map((_v, i) => i).sort((a, b) => w[b] - w[a]).slice(0, 2), s = idx.reduce((t, i) => t + w[i], 0), out = new Array<number>(names.length).fill(0);
    for (const i of idx) out[i] = w[i] / s;
    return out;
  };

  /** Mesh an SDF and write it as one part per dominant bone, blended to the other bones that influence it. */
  const skinned = (name: string, f: Sdf, box: { min: V3; max: V3 }, c: number, colour: (x: number, y: number, z: number) => number, opt: Record<string, unknown>): Part[] => {
    const mesh = meshSdf(f, { min: box.min, max: box.max, cell: c });
    const nv = mesh.positions.length / 3, W3: number[][] = [], cols: number[] = [], dom: number[] = [];
    for (let i = 0; i < nv; i++) {
      const x = mesh.positions[i * 3], y = mesh.positions[i * 3 + 1], z = mesh.positions[i * 3 + 2], w = weightsAt(x, y, z);
      W3.push(w); cols.push(colour(x, y, z)); let b = 0; for (let k = 1; k < w.length; k++) if (w[k] > w[b]) b = k; dom.push(b);
    }
    // PARTS BY BONE SET: the renderer skins a part with its joint and at most THREE blend targets, so the triangles are grouped by the set of bones their three vertices follow (at most four: any
    // more and the weakest are dropped from that triangle). A vertex then keeps ALL of its weights in every part that uses it and lands in the same place in each: no seams between parts.
    const made: Part[] = [], groups = new Map<string, { bones: number[]; tris: number[][] }>();
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const tri = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]], mean = new Array<number>(names.length).fill(0);
      for (const v of tri) for (let k = 0; k < names.length; k++) mean[k] += W3[v][k];
      let set = names.map((_n, k) => k).filter((k) => tri.some((v) => W3[v][k] > 0));
      if (set.length > 4) set = set.sort((x, y) => mean[y] - mean[x]).slice(0, 4);
      set.sort((x, y) => mean[y] - mean[x]);                                                  // the strongest first = the part's own joint
      const key = [...set].sort((x, y) => x - y).join(',');
      let g = groups.get(key);
      if (!g) { g = { bones: set, tris: [] }; groups.set(key, g); }
      g.tris.push(tri);
    }
    let gi = 0;
    for (const g of groups.values()) {
      const map = new Map<number, number>(), verts: Vec3[] = [], normals: Vec3[] = [], colours: number[] = [], inv: number[] = [], faces: number[][] = [];
      const take = (v: number): number => { let k = map.get(v); if (k === undefined) { k = verts.length; map.set(v, k); inv.push(v); verts.push([mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]]); normals.push([mesh.normals[v * 3], mesh.normals[v * 3 + 1], mesh.normals[v * 3 + 2]]); colours.push(cols[v]); } return k; };
      for (const tri of g.tris) faces.push([take(tri[0]), take(tri[1]), take(tri[2])]);
      const own = g.bones[0], part = m.mesh(name + '.' + names[own] + '.' + gi++, names[own], verts, faces, { ...opt } as unknown as PartOptions, colours);
      part.normals = normals;
      part.blend = g.bones.slice(1).map((tb) => ({ to: names[tb], weights: inv.map((v) => { const sum = g.bones.reduce((q, k) => q + W3[v][k], 0) || 1; return W3[v][tb] / sum; }) }));
    }
    return made;
  };

  const noiseC = (x: number, y: number, z: number, k = 1): number => noise3(x * 60 * k, y * 60 * k, z * 60 * k, 3);
  if (o.bare) {
    // ---- a bare arm: ONE skin shell from the elbow to the fingertips, then the nails
    const arm: Sdf = smoothUnion(forearm, smoothUnion(palm, fingersAll, 0.01), 0.035);
    const tendons = (x: number, y: number, z: number): number => {                                          // the extensor tendons: a ridge along each metacarpal on the back of the hand and wrist, fading into the forearm
      let t = 0;
      const k = sm(W - 0.06, W + 0.02, z) * (1 - sm(W + 0.17, W + 0.215, z)) * sm(-0.0, 0.012, y);
      for (const f of sk.fingers) { const ax = Math.abs(x * sd - f.x); if (ax < 0.02) t += Math.exp(-((ax / 0.0058) ** 2)) * k; }
      const th = sm(W - 0.1, W - 0.01, z) * (1 - sm(W + 0.0, W + 0.04, z)) * sm(0.0, 0.01, y);               // the tendons at the wrist, lifted a little more
      for (const fx of [-0.045, -0.016, 0.014, 0.044]) { const ax = Math.abs(x * sd - fx); if (ax < 0.02) t += 0.7 * Math.exp(-((ax / 0.0055) ** 2)) * th; }
      return t;
    };
    const knuckles = (x: number, y: number, z: number): number => {                                           // the knuckle bumps and the bulges of the finger joints
      let t = 0;
      for (const f of sk.fingers) {
        const dx = (x * sd - f.x) / 0.0175;
        t += 0.0042 * Math.exp(-(dx * dx + ((z - f.pts[0][2]) / 0.016) ** 2)) * sm(-0.005, 0.01, y);          // the knuckle
        t += 0.0016 * Math.exp(-(dx * dx + ((z - f.pts[1][2]) / 0.011) ** 2));                                // the middle joint
        t += 0.0011 * Math.exp(-(dx * dx + ((z - f.pts[2][2]) / 0.009) ** 2));                                // the end joint
      }
      return t;
    };
    const wrinkles = (x: number, _y: number, z: number): number => {                                           // fine lines across the knuckles and the finger joints
      let t = 0;
      for (const f of sk.fingers) {
        const dx = Math.abs(x * sd - f.x);
        if (dx > 0.02) continue;
        for (const [k, a] of [[0, 1], [1, 0.9], [2, 0.7]] as [number, number][]) for (const off of k === 0 ? [-0.011, -0.004, 0.003] : [-0.003, 0.003]) t += a * Math.exp(-(((z - (f.pts[k][2] + off)) / 0.0018) ** 2)) * Math.exp(-((dx / 0.013) ** 2));
      }
      return t;
    };
    const skinF: Sdf = displace(arm, (x, y, z) => 0.0028 * tendons(x, y, z) + knuckles(x, y, z) - 0.0013 * wrinkles(x, y, z) + 0.0006 * noise3(x * 120, y * 120, z * 120, 4));
    // the veins and the skin tone: redder over the knuckles and the finger joints, paler on the palm, a faint blue-green along the back of the hand and the forearm, fine dark hair on the forearm
    const veins = (x: number, y: number, z: number): number => {
      const a = Math.sin((x * sd) * 90 + z * 24) * 0.5 + 0.5, k = sm(0, 0.02, y) * sm(0.05, 0.4, z) * (1 - sm(W + 0.18, W + 0.22, z));
      return Math.pow(Math.max(0, 1 - Math.abs(a - 0.5) * 7), 2) * k * sm(0.55, 0.85, noise3(x * 25, y * 25, z * 12, 8) * 0.5 + 0.5);
    };
    skinned('skin', skinF, { min: [-0.2, -0.14, -0.66], max: [0.2, 0.14, W + 0.44] }, cell * 1.15,
      (x, y, z) => {
        let c = mixC(SKIN, 0xd7a17f, 0.25 * sm(-0.3, 0.3, noiseC(x, y, z, 0.3)));
        let kn = 0; for (const f of sk.fingers) { const dx = (x * sd - f.x) / 0.02; kn = Math.max(kn, Math.exp(-(dx * dx + ((z - f.pts[0][2]) / 0.02) ** 2)) + 0.7 * Math.exp(-(dx * dx + ((z - f.pts[1][2]) / 0.012) ** 2))); }
        c = mixC(c, 0xb0705a, 0.4 * kn * sm(-0.004, 0.01, y));
        c = mixC(c, 0xe8b9a2, 0.55 * sm(-0.006, -0.02, y) * sm(W - 0.02, W + 0.04, z));                       // the palm
        c = mixC(c, 0x8c8f8a, 0.32 * veins(x, y, z));
        c = mixC(c, 0x5a4030, 0.3 * sm(0.6, 0.95, noise3(x * 260, y * 260, z * 260, 6) * 0.5 + 0.5) * sm(0.05, 0.3, z) * (1 - sm(W + 0.0, W + 0.1, z)) * sm(-0.02, 0.02, y));   // the hair
        return c;
      }, { rough: 0.62, metal: 0, smooth: true, pattern: 'skin', creaseAngle: 70 });
    // nails: a thin pale plate on the back of every fingertip and the thumb
    const nails: Sdf = unionAll([...sk.fingers.map((f) => ellipsoid([f.pts[3][0], f.pts[3][1] + f.r * 0.62, f.pts[3][2] - 0.011], [0.0092, 0.0022, 0.0125])), ellipsoid([sk.thumb[3][0], sk.thumb[3][1] + 0.0105, sk.thumb[3][2] - 0.013], [0.0115, 0.0025, 0.0145])], 0.0);
    skinned('nail', nails, { min: [-0.2, -0.05, W + 0.2], max: [0.2, 0.06, W + 0.46] }, cell * 0.7,
      (x, y, z) => mixC(0xe6c3b4, 0xf1dccf, sm(0.4, 0.9, noiseC(x, y, z, 1))), { rough: 0.25, metal: 0, smooth: true, creaseAngle: 60 });
  } else {
  // forearm skin (it shows between the sleeve and the strap)
  skinned('skin', intersect(forearm, plane(P(0, 0, W + 0.025), [0, 0, 1])), { min: [-0.14, -0.14, -0.66], max: [0.14, 0.14, W + 0.04] }, big,
    (x, y, z) => mixC(SKIN, mixC(SKIN, 0x8a5a44, 0.5), 0.35 * sm(0.4, 0.8, noiseC(x, y, z, 0.4)) + 0.12 * sm(0.3, 0.9, -y)), { rough: 0.74, metal: 0, smooth: true, pattern: 'skin', creaseAngle: 70 });
  // the sleeve (cloth, a lighter hem) and the glove (fabric back, darker leather palm and finger pads)
  skinned('sleeve', sleeveF, { min: [-0.17, -0.17, -0.66], max: [0.17, 0.17, 0.32] }, big * 0.8,
    (x, y, z) => mixC(SLEEVE, 0x1c1d1c, 0.35 * sm(0.5, 0.9, noiseC(x, y, z, 0.7))), { rough: 0.97, metal: 0, smooth: true, pattern: 'cloth', creaseAngle: 70 });
  skinned('glove', gloveF, { min: [-0.24, -0.12, W - 0.09], max: [0.24, 0.1, W + 0.44] }, cell,
    (x, y, z) => {
      const palm = sm(-0.006, -0.02, y), dirt = 0.2 * sm(0.4, 0.8, noiseC(x, y, z, 0.5));
      return mixC(mixC(GLOVE, mixC(GLOVE, 0x2a2d30, 0.5), palm), 0x0e0f10, dirt);
    }, { rough: 0.9, metal: 0, smooth: true, pattern: 'cloth', creaseAngle: 55 });
  skinned('guard', guardF, { min: [-0.2, -0.04, W + 0.08], max: [0.2, 0.07, W + 0.4] }, cell * 0.8,
    (x, y, z) => mixC(0x1d1e20, 0x2b2c2e, sm(0.45, 0.95, noiseC(x, y, z, 1.3))), { rough: 0.55, metal: 0.05, smooth: true, creaseAngle: 50 });
  if (o.strap) {
    skinned('strap', strapF, { min: [-0.1, -0.1, W - 0.085], max: [0.1, 0.1, W + 0.04] }, cell,
    (x, y, z) => mixC(0x2a2c2e, 0x4a4c4c, 0.3 * sm(0.5, 0.9, noiseC(x, y, z, 1.8))), { rough: 0.95, metal: 0, smooth: true, pattern: 'cloth', creaseAngle: 50 });
  }

  }
  if (o.ao ?? true) {
    const parts = m.parts.filter((p) => p.shape === 'mesh' && p.colors);
    const worldOf = (p: Part): Vec3[] => { const r = m.rest(p.joint); return (p.verts ?? []).map((v) => [v[0] + r[0], v[1] + r[1], v[2] + r[2]] as Vec3); };
    const ao = bakeAO(parts.map((p) => ({ verts: worldOf(p), faces: p.faces ?? [] })), { rays: 14, distance: 0.04, bias: 0.002 });
    parts.forEach((p, i) => { p.colors = shadeColors(p.colors!, ao[i], 0.6); });
  }
  return { name: 'fps arm ' + (sd > 0 ? 'right' : 'left'), joints: m.joints, parts: m.parts };
}

/** Finger poses for `fpsArm`: bend angles (radians about x) of the knuckle, middle and tip joints of the four fingers and the three joints of the thumb. */
export const FPS_POSES: Record<string, { finger: [number, number, number]; thumb: [number, number, number]; spread?: number }> = {
  open: { finger: [0.05, 0.04, 0.02], thumb: [0.05, 0.05, 0.03] },
  relaxed: { finger: [0.32, 0.5, 0.32], thumb: [0.1, 0.2, 0.18], spread: 0.04 },
  grip: { finger: [0.85, 1.25, 0.7], thumb: [0.35, 0.5, 0.35] },
  fist: { finger: [1.45, 1.6, 1.05], thumb: [0.6, 0.7, 0.5] },
  point: { finger: [0.04, 0.03, 0.02], thumb: [0.4, 0.5, 0.4] },
};

/** A finger pose (`FPS_POSES[name]`, optionally scaled by `amount` 0..1 from open) as joint Euler angles `[rx, ry, rz]` for every finger and thumb joint of `fpsArm`. */
export function fpsPoseAngles(pose: { finger: [number, number, number]; thumb: [number, number, number]; spread?: number }, amount = 1): Record<string, [number, number, number]> {
  const out: Record<string, [number, number, number]> = {};
  ['index', 'middle', 'ring', 'pinky'].forEach((f, i) => { for (let k = 0; k < 3; k++) out[f + '_' + k] = [pose.finger[k] * amount, 0, k === 0 ? (i - 1.5) * (pose.spread ?? 0) : 0]; });
  for (let k = 0; k < 3; k++) out['thumb_' + k] = [pose.thumb[k] * amount, 0, 0];
  return out;
}

import type { GeometryData } from '../render/geometry';
import { generateRock } from '../foliage/scenery';
import { rng } from '../foliage/noise';
import { Batch, type Box } from './buildings';

/**
 * ROADSIDE and VILLAGE PROPS from a seed: wooden fences and dry-stone walls that follow the ground along a polyline, lamp posts, signposts and wells.
 * Each builder returns one `GeometryData` per material kind (`wood`, `stone`, `metal`, `glass` (the lamp lens: make it glow at night), `paint` (sign boards)) plus what a walker or a car
 * bumps into. The line props take WORLD coordinates and a `ground(x, z)` height function; the point props are built around the origin (turn and place them yourself).
 * Node-safe. @experimental
 */
type P2 = [number, number];
export type PropKind = 'fence' | 'wall' | 'lamp' | 'sign' | 'well';
export interface PropModel {
  batches: Partial<Record<'wood' | 'stone' | 'metal' | 'glass' | 'paint', GeometryData>>;
  /** Line obstacles for a walker: [x0, z0, x1, z1] with a half thickness. */
  segs: [number, number, number, number][];
  thickness: number;
  /** Solid boxes in the prop's own frame (point props). */
  solids: Box[];
  /** A circle that roughly covers the prop (a walker's collision, a culling radius). */
  radius: number;
}

const WOOD: [number, number, number] = [128, 98, 68];

/** A post-and-rail fence along the polyline `pts` (a post every vertex, two rails between them, posts sunk 1 cell into the ground). */
export function fenceModel(pts: P2[], ground: (x: number, z: number) => number): PropModel {
  const b = new Batch().color(WOOD), segs: PropModel['segs'] = [];
  for (const [x, z] of pts) { const y = ground(x, z); b.box(x - 0.26, y - 1, z - 0.26, x + 0.26, y + 2.6, z + 0.26); }
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
    for (const h of [1.0, 1.9]) b.beam([x0, ground(x0, z0) + h, z0], [x1, ground(x1, z1) + h, z1], 0.2, 0.32);
    segs.push([x0, z0, x1, z1]);
  }
  return { batches: { wood: b.data() }, segs, thickness: 0.35, solids: [], radius: 0 };
}

/** A dry-stone wall along the polyline: two courses of lumpy blocks about 2 cells high and 1.8 thick, following the ground. */
export function wallModel(pts: P2[], ground: (x: number, z: number) => number, seed = 1): PropModel {
  const r = rng(seed * 5 + 1), b = new Batch(), segs: PropModel['segs'] = [];
  const blocks = [0, 1, 2, 3, 4].map((k) => generateRock(seed * 7 + k, { detail: 0 }));
  const add = (g: ReturnType<typeof generateRock>, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number) => {
    const c = Math.cos(yaw), s = Math.sin(yaw), base = b.p.length / 3;
    for (let i = 0; i < g.positions.length; i += 3) {
      const px = g.positions[i] * sx, py = g.positions[i + 1] * sy, pz = g.positions[i + 2] * sz;
      b.p.push(x + px * c + pz * s, y + py, z - px * s + pz * c);
      const nx = g.normals[i], ny = g.normals[i + 1], nz = g.normals[i + 2];
      b.n.push(nx * c + nz * s, ny, -nx * s + nz * c);
      const k = 0.9 + r() * 0.2;
      b.c.push(Math.min(255, g.colors[i / 3 * 4] * k), Math.min(255, g.colors[i / 3 * 4 + 1] * k), Math.min(255, g.colors[i / 3 * 4 + 2] * k), 255);
    }
    for (const ix of g.indices) b.i.push(base + ix);
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[i + 1], len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.ceil(len / 1.5)), yaw = Math.atan2(x1 - x0, z1 - z0) - Math.PI / 2;
    segs.push([x0, z0, x1, z1]);
    for (let k = 0; k < n; k++) for (let row = 0; row < 2; row++) {
      const t = (k + 0.5 + (row ? 0.5 : 0)) / n; if (t > 1) continue;
      const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t, y = ground(x, z) - 0.35 + row * 1.0;
      add(blocks[Math.floor(r() * 5)], x + (r() - 0.5) * 0.3, y, z + (r() - 0.5) * 0.3, yaw + (r() - 0.5) * 0.3, 1.25 + r() * 0.3, 0.8 + r() * 0.2, 0.9 + r() * 0.2);
    }
  }
  return { batches: { stone: b.data() }, segs, thickness: 0.95, solids: [], radius: 0 };
}

/** A street lamp: a stepped plinth, a tapering eight sided cast post with collars, a curved scroll arm and a framed lantern with a capped roof and a finial (the `glass` batch glows at night). About 8 cells high. */
export function lampModel(): PropModel {
  const m = new Batch().color([40, 43, 48]), g = new Batch().color([255, 224, 170]);
  const trim = { box: (...a: [number, number, number, number, number, number]) => { m.color([74, 70, 62]); m.box(...a); m.color([40, 43, 48]); } };       // brass-grey collars on the same batch
  // an eight sided prism from radius r0 at y0 to r1 at y1 (flat shaded)
  const prism = (bt: Batch, cx: number, cz: number, r0: number, r1: number, y0: number, y1: number, n = 8) => {
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2 + Math.PI / n, a1 = ((i + 1) / n) * Math.PI * 2 + Math.PI / n, am = (a0 + a1) / 2;
      const p = (a: number, r: number, y: number): [number, number, number] => [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r];
      bt.quad(p(a0, r0, y0), p(a1, r0, y0), p(a1, r1, y1), p(a0, r1, y1), [Math.cos(am), 0.08, Math.sin(am)]);
    }
    for (let i = 0; i < n; i++) {                                                                  // the top face
      const a0 = (i / n) * Math.PI * 2 + Math.PI / n, a1 = ((i + 1) / n) * Math.PI * 2 + Math.PI / n;
      bt.tri([cx, y1, cz], [cx + Math.cos(a1) * r1, y1, cz + Math.sin(a1) * r1], [cx + Math.cos(a0) * r1, y1, cz + Math.sin(a0) * r1], [0, 1, 0]);
    }
  };
  // a square rod between two points
  const rod = (bt: Batch, p0: number[], p1: number[], w: number) => {
    const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], l = Math.hypot(d[0], d[1], d[2]) || 1, f = d.map((v) => v / l);
    let s = [f[1] * 0 - f[2] * 1, f[2] * 0 - f[0] * 0, f[0] * 1 - f[1] * 0];                       // side = f x up(0,1,0) ... (fallback below)
    s = [-f[2], 0, f[0]]; const sl = Math.hypot(s[0], s[2]) || 1; s = [s[0] / sl, 0, s[2] / sl];
    const u = [f[1] * s[2] - f[2] * s[1], f[2] * s[0] - f[0] * s[2], f[0] * s[1] - f[1] * s[0]];
    const c = (p: number[], a: number, b: number) => [p[0] + (s[0] * a + u[0] * b) * w, p[1] + (s[1] * a + u[1] * b) * w, p[2] + (s[2] * a + u[2] * b) * w];
    const k = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let i = 0; i < 4; i++) {
      const [a0, b0] = k[i], [a1, b1] = k[(i + 1) % 4], nrm = [s[0] * (a0 + a1) + u[0] * (b0 + b1), s[1] * (a0 + a1) + u[1] * (b0 + b1), s[2] * (a0 + a1) + u[2] * (b0 + b1)];
      bt.quad(c(p0, a0, b0), c(p1, a0, b0), c(p1, a1, b1), c(p0, a1, b1), nrm);
    }
  };
  // plinth, base, collars
  m.box(-0.36, 0, -0.36, 0.36, 0.28, 0.36); m.box(-0.28, 0.28, -0.28, 0.28, 0.5, 0.28);
  prism(m, 0, 0, 0.24, 0.17, 0.5, 1.5);                                                          // the flared foot of the post
  trim.box(-0.23, 1.5, -0.23, 0.23, 1.62, 0.23);
  prism(m, 0, 0, 0.16, 0.115, 1.62, 6.9);                                                        // the tapering post
  trim.box(-0.2, 3.4, -0.2, 0.2, 3.5, 0.2); trim.box(-0.2, 6.55, -0.2, 0.2, 6.7, 0.2);          // collars
  trim.box(-0.26, 6.9, -0.26, 0.26, 7.05, 0.26);                                                 // the capital
  // the scroll arm: a curve up and out, with a small curl under it
  const arm: number[][] = [[0, 7.05, 0], [0, 7.35, 0.3], [0, 7.62, 0.8], [0, 7.7, 1.3], [0, 7.62, 1.8]];
  for (let i = 0; i + 1 < arm.length; i++) rod(m, arm[i], arm[i + 1], 0.07);
  const curl: number[][] = [[0, 7.0, 0.1], [0, 7.1, 0.7], [0, 7.3, 1.1], [0, 7.5, 1.2]];
  for (let i = 0; i + 1 < curl.length; i++) rod(m, curl[i], curl[i + 1], 0.045);
  // the lantern hangs at the arm's end (z 1.8): a plate, four posts, the glass, a pyramid roof and a finial
  const lz = 1.95;
  m.box(-0.07, 7.5, lz - 0.07, 0.07, 7.62, lz + 0.07);                                           // the hanger
  trim.box(-0.42, 7.3, lz - 0.42, 0.42, 7.42, lz + 0.42);                                        // the roof rim
  const ap: number[] = [0, 7.86, lz];
  const cn = [[-0.4, 7.42, lz - 0.4], [0.4, 7.42, lz - 0.4], [0.4, 7.42, lz + 0.4], [-0.4, 7.42, lz + 0.4]];
  for (let i = 0; i < 4; i++) {
    const A = cn[i], B = cn[(i + 1) % 4], mid = [(A[0] + B[0]) / 2 - ap[0], 0.5, (A[2] + B[2]) / 2 - ap[2]];
    m.tri(A, B, ap, mid);
  }
  m.box(-0.06, 7.86, lz - 0.06, 0.06, 8.0, lz + 0.06);                                           // finial
  trim.box(-0.4, 6.78, lz - 0.4, 0.4, 6.9, lz + 0.4);                                            // the base plate
  g.box(-0.33, 6.9, lz - 0.33, 0.33, 7.3, lz + 0.33);                                            // the glass
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) m.box(sx * 0.38 - 0.04, 6.9, lz + sz * 0.38 - 0.04, sx * 0.38 + 0.04, 7.3, lz + sz * 0.38 + 0.04);
  return { batches: { metal: m.data(), glass: g.data() }, segs: [], thickness: 0, solids: [{ x0: -0.3, y0: 0, z0: -0.3, x1: 0.3, y1: 8, z1: 0.3 }], radius: 0.7 };
}

/** A signpost: a post with a board and an arrow end pointing along +x of the prop's frame (green, blue or white). */
export function signModel(seed = 1): PropModel {
  const r = rng(seed * 3 + 7), post = new Batch().color(WOOD), paint = new Batch().color([[40, 110, 70], [40, 80, 140], [200, 200, 190]][Math.floor(r() * 3)] as [number, number, number]), edge = new Batch().color([236, 236, 230]);
  post.box(-0.18, -0.8, -0.18, 0.18, 4.4, 0.18);
  paint.box(-1.6, 3.0, -0.1, 1.2, 4.1, 0.1);
  paint.tri([1.2, 3.0, 0.1], [1.2, 4.1, 0.1], [2.3, 3.55, 0.1], [0, 0, 1]); paint.tri([1.2, 4.1, -0.1], [1.2, 3.0, -0.1], [2.3, 3.55, -0.1], [0, 0, -1]);
  edge.box(-1.5, 3.1, 0.1, 1.1, 3.2, 0.12); edge.box(-1.5, 3.9, 0.1, 1.1, 4.0, 0.12);
  return { batches: { wood: post.data(), paint: paint.data(), stone: edge.data() }, segs: [], thickness: 0, solids: [{ x0: -0.25, y0: 0, z0: -0.25, x1: 0.25, y1: 4.4, z1: 0.25 }], radius: 0.6 };
}

/** A village well: a ring of stone blocks, two posts and a little roof with a bucket. */
export function wellModel(seed = 1): PropModel {
  const r = rng(seed * 11 + 2), stone = new Batch().color([140, 136, 128]), wood = new Batch().color(WOOD), metal = new Batch().color([60, 60, 64]);
  const R = 2.0;
  // the shaft: two courses of dressed stones, the upper one turned half a stone against the lower (running bond), then a ring of coping stones that overhang a little
  const course = (n: number, y0: number, y1: number, phase: number, rad: number, depth: number) => {
    for (let i = 0; i < n; i++) {
      const a = ((i + phase) / n) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), w = (Math.PI * rad / n) * 0.96, d = depth, h = y1 - y0 - 0.04 * r(), k = 0.82 + r() * 0.3;
      stone.color([142 * k, 138 * k, 130 * k * (0.96 + r() * 0.08)]);
      const px = c * rad, pz = s * rad, tx = -s * w, tz = c * w, nx = c * d, nz = s * d, yy = y0 + 0.02;
      const A = [px - tx - nx, yy, pz - tz - nz], B = [px + tx - nx, yy, pz + tz - nz], C = [px + tx + nx, yy, pz + tz + nz], D = [px - tx + nx, yy, pz - tz + nz];
      const up = (p: number[]) => [p[0], yy + h, p[2]];
      stone.quad(up(A), up(B), up(C), up(D), [0, 1, 0]);
      stone.quad(A, B, up(B), up(A), [-c, 0, -s]); stone.quad(C, D, up(D), up(C), [c, 0, s]); stone.quad(B, C, up(C), up(B), [-s, 0, c]); stone.quad(D, A, up(A), up(D), [s, 0, -c]);
    }
  };
  course(14, -0.3, 0.95, 0, R, 0.7); course(14, 0.95, 1.9, 0.5, R, 0.7); course(16, 1.9, 2.3, 0.25, R + 0.02, 0.8);
  metal.color([14, 20, 22]); metal.quad([-1.3, 1.2, 1.3], [1.3, 1.2, 1.3], [1.3, 1.2, -1.3], [-1.3, 1.2, -1.3], [0, 1, 0]);                  // the dark water far down the shaft
  // the frame: two posts with braces, a crossbeam, and the windlass (a drum, a crank and the rope)
  for (const sx of [-1, 1]) {
    wood.box(sx * R - 0.2, 0, -0.2, sx * R + 0.2, 6.4, 0.2);
    wood.beam([sx * R, 3.6, -0.2], [sx * R, 0.3, -1.9], 0.22, 0.22); wood.beam([sx * R, 3.6, 0.2], [sx * R, 0.3, 1.9], 0.22, 0.22);        // diagonal braces to the ground sills
    wood.box(sx * R - 0.18, 0, -2.1, sx * R + 0.18, 0.3, -1.7); wood.box(sx * R - 0.18, 0, 1.7, sx * R + 0.18, 0.3, 2.1);
  }
  wood.box(-R - 0.35, 5.6, -0.16, R + 0.35, 5.95, 0.16);
  const dr = 0.36, dy = 4.7;                                                                                                     // the drum: an octagonal log between the posts
  for (let k = 0; k < 8; k++) { const a0 = (k / 8) * Math.PI * 2, a1 = ((k + 1) / 8) * Math.PI * 2, am = (a0 + a1) / 2; wood.quad([-R + 0.2, dy + Math.sin(a0) * dr, Math.cos(a0) * dr], [R - 0.2, dy + Math.sin(a0) * dr, Math.cos(a0) * dr], [R - 0.2, dy + Math.sin(a1) * dr, Math.cos(a1) * dr], [-R + 0.2, dy + Math.sin(a1) * dr, Math.cos(a1) * dr], [0, Math.sin(am), Math.cos(am)]); }
  metal.color([60, 60, 64]); metal.beam([R + 0.2, dy, 0], [R + 0.9, dy, 0], 0.12, 0.12); metal.beam([R + 0.9, dy, 0], [R + 0.9, dy - 0.9, 0], 0.12, 0.12); wood.box(R + 0.78, dy - 1.0, -0.12, R + 1.1, dy - 0.7, 0.12);   // the crank and its handle
  const bx = -0.3, by0 = 2.7, by1 = 3.65;                                                                                           // the bucket hangs over the shaft: a wooden pail with two iron hoops and a bail
  wood.color([112, 80, 52]); wood.frustum(0, 0, by0, by1, 0.55, 0.75);
  metal.beam([0, by0 + 0.25, -0.4], [0, by0 + 0.25, 0.4], 0.05, 0.05); metal.box(-0.39, by0 + 0.2, -0.39, 0.39, by0 + 0.3, 0.39); metal.box(-0.41, by1 - 0.3, -0.41, 0.41, by1 - 0.2, 0.41);
  metal.beam([-0.35, by1, 0], [0, by1 + 0.55, 0], 0.05, 0.05); metal.beam([0.35, by1, 0], [0, by1 + 0.55, 0], 0.05, 0.05);
  wood.color([176, 156, 118]); wood.beam([0, by1 + 0.55, 0], [0, dy - dr, 0], 0.05, 0.05); void bx;                                  // the rope
  // the roof: boards running down each slope (thick, with gaps), a ridge beam and a boarded gable
  const rc: [number, number, number] = [112, 64, 48];
  const nb = 9, x0 = -R - 0.9, x1 = R + 0.9, bw = (x1 - x0) / nb;
  for (let i = 0; i < nb; i++) { const x = x0 + (i + 0.5) * bw; wood.color([rc[0] * (0.9 + r() * 0.2), rc[1] * (0.9 + r() * 0.2), rc[2] * (0.9 + r() * 0.2)]); for (const sz of [-1, 1]) wood.beam([x, 7.7, 0], [x, 6.0, sz * 2.7], bw * 0.92, 0.22); }
  wood.color([92, 52, 40]); wood.beam([x0 - 0.1, 7.85, 0], [x1 + 0.1, 7.85, 0], 0.3, 0.3);
  for (const sx of [-1, 1]) wood.beam([sx * (R + 0.9), 6.0, -2.7], [sx * (R + 0.9), 7.7, 0], 0.18, 0.18), wood.beam([sx * (R + 0.9), 6.0, 2.7], [sx * (R + 0.9), 7.7, 0], 0.18, 0.18);
  return { batches: { stone: stone.data(), wood: wood.data(), metal: metal.data() }, segs: [], thickness: 0, solids: [], radius: R + 1.3 };
}

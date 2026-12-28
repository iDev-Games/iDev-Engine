import type { JointDef, ModelDef, Vec3 } from './model';
import { LowPoly } from './lowpoly';

/**
 * lowPolyTracedDefender: TRACED from a reference picture by `node tools/idev.mjs trace --axis x` (src/modeling/trace.ts): a TOP view gave the width and a SIDE view the height at every station
 * along the length, and each station is a rounded box (corner exponent P = 4: 2 is an oval, 8 nearly square) between them, lofted into one skin. Numbers are in CELLS (1 cell = 0.5 m);
 * `t` is how far back from the front a station is (0 front, 1 rear); y = 0 is the ground, x = 0 the centre line, +z is forward.
 * This is the BODY SHELL only: wheels, glass, lamps, the roof rack and the doors are for you to add (the labelled sheet and the silhouette score show what is missing).
 * Edit a row to change the shape there; add rows for more detail. Check every change with `npm run ai -- inspect --unit <id> --parts` and `--ref`.
 */
const LENGTH = 9.4;
const P = 4;
export const LOWPOLYTRACEDDEFENDER_JOINTS: JointDef[] = [{ name: 'root', offset: [0, 0, 0] }];

/** [t, xMin, xMax, yMin, yMax] per station from the front: x = across (the top view), y = up from the ground (the side view). */
const BODY: [number, number, number, number, number][] = [
  [0.000, -0.721, 1.296, 1.175, 1.714],
  [0.015, -1.059, 1.628, 1.164, 1.777],
  [0.030, -1.431, 2, 1.113, 2.015],
  [0.045, -1.81, 2, 1.033, 2.265],
  [0.061, -1.871, 2.067, 0.846, 2.537],
  [0.076, -1.912, 2.115, 0.613, 2.645],
  [0.091, -1.973, 2.203, 0.363, 2.685],
  [0.106, -2.02, 2.277, 0.199, 2.702],
  [0.121, -2.054, 2.331, 0.091, 2.714],
  [0.136, -2.061, 2.345, 0.028, 2.725],
  [0.152, -2.061, 2.345, 0, 2.742],
  [0.167, -2.061, 2.345, 0, 2.753],
  [0.182, -2.061, 2.345, 0.023, 2.765],
  [0.197, -2.061, 2.345, 0.068, 2.776],
  [0.212, -2.061, 2.345, 0.147, 2.787],
  [0.227, -2.061, 2.345, 0.272, 2.799],
  [0.242, -2.061, 2.345, 0.426, 2.804],
  [0.258, -2.061, 2.331, 0.624, 2.821],
  [0.273, -2.027, 2.291, 0.76, 2.844],
  [0.288, -1.973, 2.243, 0.845, 2.957],
  [0.303, -1.918, 2.21, 0.84, 3.15],
  [0.318, -1.898, 2.203, 0.84, 3.48],
  [0.333, -1.912, 2.237, 0.84, 3.718],
  [0.348, -1.925, 2.277, 0.857, 3.866],
  [0.364, -1.939, 2.325, 0.862, 3.866],
  [0.379, -1.925, 2.338, 0.868, 3.866],
  [0.394, -1.912, 2.345, 0.868, 3.866],
  [0.409, -1.898, 2.345, 0.868, 3.866],
  [0.424, -1.898, 2.345, 0.868, 3.866],
  [0.439, -1.898, 2.345, 0.868, 3.866],
  [0.455, -1.898, 2.345, 0.868, 3.866],
  [0.470, -1.918, 2.345, 0.868, 3.866],
  [0.485, -1.939, 2.345, 0.868, 3.866],
  [0.500, -1.959, 2.345, 0.868, 3.866],
  [0.515, -1.939, 2.345, 0.868, 3.866],
  [0.530, -1.918, 2.345, 0.868, 3.866],
  [0.545, -1.898, 2.345, 0.868, 3.866],
  [0.561, -1.898, 2.345, 0.868, 3.866],
  [0.576, -1.898, 2.345, 0.862, 3.866],
  [0.591, -1.898, 2.345, 0.851, 3.866],
  [0.606, -1.898, 2.345, 0.834, 3.866],
  [0.621, -1.898, 2.338, 0.828, 3.866],
  [0.636, -1.912, 2.318, 0.828, 3.866],
  [0.652, -1.925, 2.257, 0.828, 3.866],
  [0.667, -1.946, 2.203, 0.692, 3.866],
  [0.682, -1.952, 2.162, 0.499, 3.866],
  [0.697, -1.966, 2.196, 0.272, 3.866],
  [0.712, -2, 2.25, 0.153, 3.866],
  [0.727, -2.034, 2.311, 0.068, 3.866],
  [0.742, -2.061, 2.338, 0.023, 3.866],
  [0.758, -2.061, 2.345, 0, 3.866],
  [0.773, -2.061, 2.345, 0, 3.866],
  [0.788, -2.061, 2.345, 0.028, 3.866],
  [0.803, -2.061, 2.345, 0.085, 3.866],
  [0.818, -2.061, 2.345, 0.187, 3.866],
  [0.833, -2.061, 2.345, 0.352, 3.866],
  [0.848, -2.061, 2.345, 0.625, 3.866],
  [0.864, -2.061, 2.338, 0.869, 3.866],
  [0.879, -2.047, 2.311, 1.033, 3.866],
  [0.894, -1.993, 2.237, 1.073, 3.866],
  [0.909, -1.939, 2.162, 1.113, 3.866],
  [0.924, -1.898, 2.108, 1.283, 3.644],
  [0.939, -1.898, 2.094, 1.448, 3.423],
  [0.955, -1.898, 2.088, 1.595, 3.195],
  [0.970, -1.871, 2.081, 1.601, 3.195],
  [0.985, -1.844, 2.047, 1.601, 3.19],
  [1.000, -1.817, 2.013, 1.601, 3.19],
];

/** The ring of a station: a rounded box (superellipse of exponent P) with `n` points, starting at the top and running towards +x. */
function ring(r: number[], n: number): Vec3[] {
  const z = (0.5 - r[0]) * LENGTH, cx = (r[1] + r[2]) / 2, cy = (r[3] + r[4]) / 2, hx = (r[2] - r[1]) / 2, hy = (r[4] - r[3]) / 2, e = 2 / P;
  return Array.from({ length: n }, (_, i) => {
    const a = ((i + 0.5) / n) * Math.PI * 2, s = Math.sin(a), c = Math.cos(a);
    return [cx + hx * Math.sign(s) * Math.abs(s) ** e, cy + hy * Math.sign(c) * Math.abs(c) ** e, z] as Vec3;
  });
}

export function lowPolyTracedDefender(): ModelDef {
  const m = new LowPoly(LOWPOLYTRACEDDEFENDER_JOINTS.map((j) => ({ ...j, offset: [...j.offset] as [number, number, number] })));
  m.rings('body.hull', 'root', BODY.map((r) => ring(r, 16)), { color: 0x727263, rough: 0.7, metal: 0.1, n: 16 });
  return { name: 'lowPolyTracedDefender', joints: m.joints, parts: m.parts };
}

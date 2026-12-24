import type { JointDef, ModelDef } from './model';
import { LowPoly } from './lowpoly';

/**
 * A worked example of `LowPoly.limb`, `cloth` and `box({ bevel })`: a right arm of an infected in a torn jacket over a dirty undershirt. Copy it for any arm, leg or sleeve.
 *
 *  - `limb` is a tapered tube between two WORLD REST-POSE points with a radius at each end, a bulge (the bicep) and rounded caps (`capFrom`, `capTo`) so the shoulder and elbow do not
 *    show a gap or a flat disc when the arm bends. Bind each limb to the joint that moves it (`armR_u` for the upper arm, `armR_l` for the forearm).
 *  - `cloth` hangs a double-sided sleeve along a path: vertical folds, a ragged hem (`hem.seed` makes it identical every run), a slit down one side (`open`), and layers underneath in
 *    their own colour. One cloth per joint: the upper sleeve and the forearm sleeve bunch at the elbow like a real one.
 *  - `box(..., { bevel })` gives the hand and the watch soft edges with no extra parts.
 *  - Part names start with the material kind (`skin.`, `cloth.`, `metal.`), as `meshesFromModel` expects.
 *
 * Look at it bent: `npm run ai -- inspect --unit lowpoly-infected-arm --clip flex --parts --views right,q1,front`.
 * @experimental
 */
export const ARM_JOINTS: JointDef[] = [
  { name: 'root', offset: [0.7, 3.3, 0] },                     // the shoulder socket
  { name: 'armR_u', parent: 'root', offset: [0, 0, 0] },
  { name: 'armR_l', parent: 'armR_u', offset: [0, -1.5, 0] },  // the elbow
  { name: 'weapon', parent: 'armR_l', offset: [0, -1.35, 0] }, // the hand (same name the people use)
];

export function lowPolyInfectedArm(seed = 4): ModelDef {
  const m = new LowPoly(ARM_JOINTS.map((j) => ({ ...j, offset: [...j.offset] as [number, number, number] })));
  const SKIN = 0x9d9a7a, JACKET = 0x4a5236, UNDER = 0x8c8068, LEATHER = 0x2c2118;
  const sh: [number, number, number] = [0.7, 3.3, 0], el: [number, number, number] = [0.7, 1.8, 0], wr: [number, number, number] = [0.7, 0.45, 0.04];
  m.limb('skin.upperArm', 'armR_u', { from: sh, to: el, r0: 0.23, r1: 0.17, bulge: { at: 0.35, amount: 0.12, width: 0.35 }, capFrom: true, capTo: true, color: SKIN, rough: 0.8, n: 10 });
  m.limb('skin.foreArm', 'armR_l', { from: el, to: wr, r0: 0.17, r1: 0.11, bulge: { at: 0.2, amount: 0.1, width: 0.3 }, flat: 0.9, capFrom: true, color: SKIN, rough: 0.8, n: 10 });
  m.box('skin.hand', 'weapon', [0.7, 0.3, 0.06], [0.1, 0.17, 0.07], { color: SKIN, rough: 0.8, bevel: 0.03 });
  m.box('metal.watch', 'armR_l', [0.7, 0.65, 0.04], [0.135, 0.07, 0.135], { color: 0x1c1d20, rough: 0.35, metal: 0.8, bevel: 0.025 });
  // the jacket: a loose upper sleeve with a slit on the outer side and a dirty undershirt showing through, and a forearm sleeve with a torn hem
  m.cloth('cloth.sleeveUpper', 'armR_u', {
    path: [[0.7, 3.38, 0], [0.7, 2.6, 0.02], [0.7, 1.72, 0.03]], radius: { top: 0.34, bottom: 0.28 }, folds: { count: 7, depth: 0.035 }, hem: { ragged: 0.22, seed },
    open: { width: 0.9, angle: Math.PI / 2 }, color: JACKET, rough: 0.95, layers: [{ color: UNDER, inset: 0.05 }],
  });
  m.cloth('cloth.sleeveLower', 'armR_l', {
    path: [[0.7, 1.82, 0.02], [0.7, 1.3, 0.04], [0.7, 0.95, 0.04]], radius: { top: 0.27, bottom: 0.21 }, folds: { count: 6, depth: 0.03 }, hem: { ragged: 0.3, seed: seed + 3 },
    color: JACKET, rough: 0.95, layers: [{ color: UNDER, inset: 0.045 }],
  });
  m.box('cloth.strap', 'armR_l', [0.7, 0.54, 0.04], [0.165, 0.05, 0.165], { color: LEATHER, rough: 0.7, bevel: 0.02 });
  return { name: 'lowpoly-infected-arm', joints: m.joints, parts: m.parts };
}

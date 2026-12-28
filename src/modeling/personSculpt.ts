import { LowPoly, type PartOptions } from './lowpoly';
import type { ModelDef, Part, Vec3 } from './model';
import { HUMAN_JOINTS } from './humanoid';
import { capsule, curveRelief, displace, ellipsoid, inflate, intersect, meshSdf, mirrorX, noise3, plane, roundBox, smoothUnion, sphere, subtract, unionAll, type Sdf, type V3 } from './sdf';
import { bakeAO, shadeColors } from './bake';
import { PolyMesh } from './polymesh';

/**
 * A SCULPTED PERSON (stylised realistic, a man in boxer shorts, modelled on `tools/fixtures/person-ref.png`) on the shared human skeleton (`HUMAN_JOINTS`, so every clip, the rig animator, IK and
 * the ragdoll pose it): the whole body is ONE blended distance field (a ribcage with pecs and lats, abs, hips and glutes, a neck with trapezius, deltoids, biceps, forearms, quads, hamstrings, knees,
 * calves, a skull with a brow, cheekbones, a nose, a jaw and ears), meshed once with surface nets, then given SMOOTH BONE WEIGHTS (soft per-group weights with ramps over the waist, neck, shoulder,
 * elbow, hip and knee) and cut into one part per joint whose vertices blend into the neighbouring joints (`Part.blend.weights`), so the skin bends at the elbows and knees without a seam in the
 * GPU skinned renderers (the inspector, the crowd, `meshesFromModel({ skinned: true })`) and, with a little overlap between neighbouring parts, hides the cracks in the rigid CPU rig.
 * Hands and feet come from the shared `LowPoly.hand` / `LowPoly.foot` builders. Units are cells (1 cell = 0.5 m); the person is 3.75 cells (1.87 m) tall. @experimental
 */
export interface SculptPersonOptions {
  /** Skin colour (default a light-medium tone). */
  skin?: number;
  /** Underwear colour (`null` for none). */
  shorts?: number | null;
  /** `'underwear'` (default): boxer shorts and bare feet; `'casual'`: a shirt with long sleeves, trousers and shoes (colours below). */
  outfit?: 'underwear' | 'casual';
  shirt?: number; trousers?: number; shoes?: number;
  /** Hair colour (`null` for a shaved head). */
  hair?: number | null;
  /** Add the face joints (`jaw`, `eyeR`, `eyeL`, `lidR`, `lidL`, appended to the skeleton after the human joints) and rig the face to them: the mouth is a slot cut into the face with a dark inside, the jaw rotates the lower face and lip, the eyeballs and the upper lids turn about the eye centres. At `lod: 'low'` the joints exist (so every level of detail shares one skeleton) but nothing is skinned to them. Drive them with `PersonFace` (world/personFace.ts). */
  face?: boolean;
  /** How far the head is lowered into the shoulders (default 0.075): a shorter neck, the shoulders and the shirt stay. 0 = the old long neck. */
  neckDrop?: number;
  /** Facial hair: `'stubble'` (default: a shadow on the jaw, chin, cheeks and upper lip), `'short'` (a short beard and moustache as a mesh shell) or `null` for clean-shaven. */
  beard?: 'stubble' | 'short' | null;
  /** Surface-net cell (cells, default 0.03: about 40k triangles for the body). Smaller is finer and slower (the cost grows with the cube). `lod` multiplies it (and every finer cell: the head, hands, feet, hair, garments). */
  cell?: number;
  /** Level of detail: `'high'` (default), `'medium'` (cells x 1.7, about a third of the triangles) or `'low'` (x 3: for crowds and distance; the ambient occlusion bake is off unless asked for). */
  lod?: 'high' | 'medium' | 'low';
  /** Bake ambient occlusion into the vertex colours (default true). */
  ao?: boolean;
  /** How much a part overlaps its neighbours across a joint, in weight (default 0.3): hides cracks when the rig is not skinned. 0 = none. */
  overlap?: number;
}

const sm = (a: number, b: number, v: number): number => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, t: number): number => {
  const r = Math.round(((a >> 16) & 255) * (1 - t) + ((b >> 16) & 255) * t), g = Math.round(((a >> 8) & 255) * (1 - t) + ((b >> 8) & 255) * t), bl = Math.round((a & 255) * (1 - t) + (b & 255) * t);
  return (r << 16) | (g << 8) | bl;
};

/**
 * The hairline of a short back-and-sides cut: the height where the hair starts, by the angle round the head (0 = the middle of the forehead, pi = the nape): high on the forehead,
 * a dip for the sideburn in front of the ear, above the ear, then down to the nape. Shared by the hair shell and the scalp tint under it.
 */
export function hairline(x: number, z: number): number {
  const a = Math.abs(Math.atan2(x, z + 0.02));
  const K: [number, number][] = [[0, 3.635], [0.55, 3.61], [0.9, 3.53], [1.15, 3.43], [1.32, 3.43], [1.5, 3.47], [1.85, 3.44], [2.4, 3.37], [Math.PI, 3.335]];
  for (let i = 1; i < K.length; i++) if (a <= K[i][0]) { const t = (a - K[i - 1][0]) / (K[i][0] - K[i - 1][0]), u = t * t * (3 - 2 * t); return K[i - 1][1] + (K[i][1] - K[i - 1][1]) * u; }
  return K[K.length - 1][1];
}

/** Where a beard grows: 1 on the jaw, chin and the cheeks below the cheekbone (and a little on the upper lip), 0 on the lips, nose, eyes and forehead; a smooth mask, shared by the stubble tint and the beard shell. */
export function beardMask(x: number, y: number, z: number): number {
  if (z < -0.04 || y > 3.45 || y < 3.19) return 0;
  const ax = Math.abs(x);
  const upper = 3.352 + 0.092 * sm(0.04, 0.15, ax);          // and lower towards the ears, where the sideburn ends                                  // the top edge of the beard: low at the mouth, higher towards the ears
  const lipBand = Math.exp(-(((y - 3.331) / 0.014) ** 2)) * Math.exp(-((ax / 0.05) ** 4));   // the lips themselves stay bare
  return sm(upper, upper - 0.03, y) * (1 - 0.9 * lipBand) * sm(3.19, 3.24, y) * sm(-0.04, 0.03, z);
}

/**
 * The relief of the face: how far each feature pushes the surface out (+) or in (-), a few thousandths to a few hundredths of a cell, as a sum of shaped bumps in (x, y) gated to the front of the
 * head. Symmetric (uses |x|). Every term is one anatomical feature, so it can be tuned alone: the brow arch, the sockets with a lid fold above and a bag below, the nose (bridge that widens
 * to the base, tip, wings, nostrils), the philtrum, the lips with the mouth groove, the chin with the groove above it, the cheekbones and the hollow under them, the forehead.
 */
// line features of the face as brush strokes in the front plane (x = |x|, mirrored): the crease of the upper lid, the smile fold from the nose wing towards the mouth corner, the line between the lips
const lidCrease = curveRelief([[0.034, 3.501, 0], [0.058, 3.513, 0], [0.084, 3.511, 0], [0.102, 3.499, 0]], { amount: -0.003, width: 0.0045, sharp: true, flat: 'xy' });
const smileFold = curveRelief([[0.032, 3.404, 0], [0.05, 3.375, 0], [0.058, 3.345, 0], [0.06, 3.318, 0]], { amount: -0.0035, width: 0.009, flat: 'xy' });
const lipLine = curveRelief([[-0.047, 3.3385, 0], [-0.026, 3.338, 0], [0, 3.3375, 0], [0.026, 3.338, 0], [0.047, 3.3385, 0]], { amount: -0.006, width: 0.0035, sharp: true, taper: 0.5, flat: 'xy' });

export function faceRelief(x: number, y: number, z: number): number {
  if (z < 0.05 || y < 3.2 || y > 3.7) return 0;
  const ax = Math.abs(x), gate = sm(0.05, 0.11, z);
  const G = (cx: number, cy: number, sx: number, sy: number): number => Math.exp(-(((ax - cx) / sx) ** 2 + ((y - cy) / sy) ** 2));
  const flat = (cx: number, cy: number, sx: number, sy: number): number => Math.exp(-(Math.abs((ax - cx) / sx) ** 4 + ((y - cy) / sy) ** 2));      // flat-topped across
  let h = 0;
  h += 0.008 * G(0.06, 3.52 + 0.012 * ax, 0.05, 0.014) - 0.003 * G(0, 3.508, 0.014, 0.012);              // brow: two soft arches with a dip between them (no bar across)
  h -= 0.015 * G(0.066, 3.483, 0.026, 0.0185);                                                                // eye sockets
  h += 0.011 * G(0.066, 3.5, 0.028, 0.0095) + 0.006 * G(0.066, 3.468, 0.026, 0.0075);                      // the upper lid (over the top of the ball) and the lower lid: an almond opening
  const t = Math.max(0, Math.min(1, (3.5 - y) / 0.1));                                                      // 0 at the eyes, 1 at the nose base
  if (y > 3.385 && y < 3.51) h += (0.01 + 0.014 * t) * Math.exp(-((ax / (0.011 + 0.008 * t)) ** 2)) * sm(3.385, 3.41, y) * (1 - sm(3.49, 3.51, y));   // nose ridge: out from between the eyes in a straight line to the tip
  h += 0.021 * G(0, 3.402, 0.02, 0.018);                                                                    // nose tip
  h += 0.012 * G(0.023, 3.392, 0.011, 0.011);                                                                 // wings
  h -= 0.007 * G(0.014, 3.385, 0.006, 0.005);                                                                // nostrils
  h -= 0.005 * G(0, 3.368, 0.008, 0.01);                                                                     // philtrum
  h += 0.015 * flat(0, 3.35, 0.042, 0.0085) + 0.016 * flat(0, 3.322, 0.036, 0.0105);                          // lips
  h += lipLine(x, y, z) + lidCrease(ax, y, z) + smileFold(ax, y, z);                                         // the strokes                                                         // the mouth groove
  h += 0.004 * G(0, 3.262, 0.03, 0.02) - 0.003 * G(0, 3.3, 0.03, 0.006) + 0.008 * G(0, 3.293, 0.034, 0.018);   // chin, the groove above it, and the fill under the lower lip (the landmark check: the groove was 35 mm too deep)                                    // chin and the groove above it
  h += 0.01 * G(0.098, 3.415, 0.04, 0.025) - 0.0025 * G(0.105, 3.347, 0.04, 0.035);                             // cheekbones and the hollow under them
  h += 0.013 * G(0, 3.61, 0.1, 0.05);                                                                         // forehead
  h += 0.007 * G(0.075, 3.405, 0.035, 0.03) + 0.006 * G(0.1, 3.355, 0.04, 0.035);                                                                 // the soft fullness of the cheek under the eye
  return h * gate;
}

/**
 * The LOWER EDGE OF THE JAW in side view (z forward, y up; the points are read off a profile photograph: the flat under the chin, then the border of the jawbone rising steeply to the
 * angle under the ear). Everything of the head below it is cut away, so the jaw has an edge and the throat sits behind it instead of the chin melting into the neck.
 */
export const JAW_EDGE: [number, number][] = [[0.2, 3.237], [0.164, 3.237], [0.086, 3.228], [0.069, 3.271], [0.043, 3.29], [0.017, 3.316], [-0.009, 3.364]];
export function jawEdgeY(z: number): number {
  const E = JAW_EDGE;
  if (z >= E[0][0]) return E[0][1];
  for (let i = 1; i < E.length; i++) if (z >= E[i][0]) { const t = (z - E[i][0]) / (E[i - 1][0] - E[i][0]); return E[i][1] + (E[i - 1][1] - E[i][1]) * t; }
  return E[E.length - 1][1] - 4 * (E[E.length - 1][0] - z);       // behind the angle the skull comes down towards the nape
}

/** The distance fields of the groups of the body (each side in its own group, so the skin weights can tell them apart). */
export function personFields() {
  // ---- the column: ribcage, pecs, lats, trapezius, abdomen with abs, hips, glutes, neck, head
  const chest = smoothUnion(ellipsoid([0, 2.68, -0.005], [0.322, 0.44, 0.248]), mirrorX(unionAll([
    ellipsoid([0.15, 2.77, 0.165], [0.2, 0.105, 0.062]),             // pecs: wide, shallow plates (not round)
    ellipsoid([0.205, 2.74, -0.1], [0.195, 0.25, 0.13]),              // lats and upper back: wide under the arms, the V down to the waist
    ellipsoid([0.17, 3.0, -0.05], [0.22, 0.09, 0.13]),                // trapezius
    ellipsoid([0.165, 2.93, 0.1], [0.14, 0.06, 0.08]),                // the collarbone and the muscle above the pec: fills the hollow under it halfway (it is there, just softer)
  ], 0.06)), 0.09);
  const abdomen = smoothUnion(unionAll([ellipsoid([0, 2.28, 0.02], [0.292, 0.27, 0.205]), ellipsoid([0, 2.08, 0.045], [0.29, 0.16, 0.18])], 0.06), mirrorX(unionAll([
    ellipsoid([0.195, 2.16, 0.0], [0.1, 0.2, 0.15]),                  // obliques
    ellipsoid([0.065, 2.26, -0.12], [0.06, 0.2, 0.06]),             // the long back muscles either side of the spine (a gentle lumbar curve: they made two dimples at the waist)
    ...[0, 1, 2].map((i) => ellipsoid([0.065, 2.4 - i * 0.1, 0.18 - i * 0.02], [0.062 - i * 0.008, 0.046 - i * 0.008, 0.03 - i * 0.008])),   // abs (soft: the ambient occlusion carries the lines)
  ], 0.03)), 0.03);
  const pelvis = smoothUnion(ellipsoid([0, 1.93, 0.005], [0.262, 0.24, 0.2]), mirrorX(unionAll([ellipsoid([0.1, 1.85, -0.11], [0.104, 0.15, 0.125]), ellipsoid([0.08, 1.78, 0.085], [0.1, 0.13, 0.108])], 0.05)), 0.08);
  const neck = capsule([0, 2.98, -0.03], [0, 3.25, -0.035], 0.128, 0.108);
  // the head: a clean generic form (eyes at y 3.50, nose base 3.40, mouth 3.34, chin 3.26);
  // the FEATURES are not blobs but a relief (`faceRelief`) displacing the front of the surface, each one shaped on its own
  const head = unionAll([
    ellipsoid([0, 3.495, 0.004], [0.186, 0.2, 0.178]),               // skull: shorter front to back (the back of the head was too big)
    ellipsoid([0, 3.43, -0.035], [0.148, 0.14, 0.112]),                // the back of the skull (occiput) comes down to the nape (it ends about 0.15 behind the ear line: the dent between head and neck was the occiput sticking out)
    ellipsoid([0, 3.392, 0.035], [0.146, 0.135, 0.145]),              // face
    mirrorX(ellipsoid([0.075, 3.33, 0.03], [0.042, 0.05, 0.07])),      // jaw angle
    ellipsoid([0, 3.258, 0.104], [0.038, 0.036, 0.054]),                // chin: low, a little behind the line of the lips
    mirrorX(capsule([0.135, 3.4, 0.0], [0.036, 3.258, 0.112], 0.034, 0.022)),   // the jaw line from the ear down to the chin
  ], 0.03);
  const headCut: Sdf = intersect(head, (_x, y, z) => (jawEdgeY(z) - y) * 0.85, 0.012);      // the jaw has an edge
  const col: Sdf = displace(smoothUnion(unionAll([chest, abdomen, pelvis, neck], 0.14), headCut, 0.03), faceRelief);   // a tight blend of head and neck: the throat is a real angle under the jaw

  // ---- the right arm (+x) held a little out (A pose) and the right leg
  const arm: Sdf = unionAll([
    ellipsoid([0.455, 2.9, 0.0], [0.13, 0.14, 0.125]),                                         // deltoid
    capsule([0.47, 2.88, 0], [0.575, 2.27, 0.02], 0.115, 0.088),                               // upper arm
    ellipsoid([0.52, 2.6, 0.05], [0.075, 0.15, 0.08]), ellipsoid([0.52, 2.62, -0.05], [0.07, 0.15, 0.07]),   // biceps, triceps
    sphere([0.575, 2.27, 0.02], 0.085),                                                          // elbow
    capsule([0.575, 2.27, 0.02], [0.672, 1.9, 0.06], 0.088, 0.05),                              // forearm
    ellipsoid([0.6, 2.14, 0.04], [0.09, 0.14, 0.09]),                                         // forearm muscle
  ], 0.05);
  const leg: Sdf = unionAll([
    capsule([0.195, 1.8, 0], [0.21, 1.05, 0.03], 0.152, 0.118),                                  // thigh
    ellipsoid([0.208, 1.5, 0.06], [0.136, 0.3, 0.15]), ellipsoid([0.198, 1.45, -0.06], [0.115, 0.28, 0.12]), ellipsoid([0.145, 1.52, 0], [0.11, 0.3, 0.12]),   // quad, hamstring, inner thigh
    ellipsoid([0.21, 1.04, 0.04], [0.085, 0.075, 0.095]), ellipsoid([0.21, 1.03, 0.095], [0.04, 0.04, 0.02]),                                               // knee and cap
    capsule([0.21, 1.04, 0.03], [0.205, 0.26, 0.0], 0.1, 0.07),                                // shin
    ellipsoid([0.205, 0.74, -0.04], [0.124, 0.26, 0.13]),                                     // calf
    ellipsoid([0.205, 0.45, -0.045], [0.06, 0.16, 0.065]),                                     // the Achilles tendon and the back of the ankle
    sphere([0.205, 0.24, 0], 0.068),                                                           // ankle
  ], 0.05);
  const armL: Sdf = (x, y, z) => arm(-x, y, z), legL: Sdf = (x, y, z) => leg(-x, y, z);
  // the arms join the trunk with a BROAD blend over the shoulder (the deltoid flows into the trapezius and the pec) and a tight one in the armpit (no web)
  const skin = smoothUnion(unionAll([col, leg, legL], 0.07), unionAll([arm, armL], 0.05), (_x, y) => 0.04 + 0.1 * sm(2.62, 2.9, y));
  return { col, arm, armL, leg, legL, skin, chest, pelvis, head };
}

/**
 * A RIGHT HAND hanging at the side (palm towards the thigh, thumb forward) in world coordinates, wrist centre at `w`: a palm with a thumb mound, four tapered fingers of three
 * phalanges each, a little curled and with a hair of gap between them (hard unions leave the creases), the thumb, knuckle bumps on the back, and a wrist that joins the forearm.
 * Real proportions: the hand is 0.37 cells from the wrist to the tip of the middle finger and 0.17 wide.
 */
export function handField(w: V3): Sdf {
  const P = (dx: number, dy: number, dz: number): V3 => [w[0] + dx, w[1] + dy, w[2] + dz];
  const palm = ellipsoid(P(0, -0.115, 0), [0.028, 0.1, 0.082]);
  const mound = ellipsoid(P(-0.012, -0.075, 0.055), [0.03, 0.06, 0.04]);
  const finger = (dz: number, len: number, r: number): Sdf => {
    const a = P(0, -0.185, dz), b = P(-0.006, -0.185 - len * 0.42, dz), c = P(-0.02, -0.185 - len * 0.72, dz), d = P(-0.036, -0.185 - len * 0.95, dz);
    return unionAll([capsule(a, b, r, r * 0.92), capsule(b, c, r * 0.92, r * 0.85), capsule(c, d, r * 0.85, r * 0.74)], 0);
  };
  const fingers = unionAll([finger(0.054, 0.165, 0.0175), finger(0.019, 0.185, 0.0185), finger(-0.017, 0.172, 0.0178), finger(-0.052, 0.138, 0.0155)], 0);
  const thumb = unionAll([capsule(P(-0.01, -0.07, 0.07), P(-0.006, -0.12, 0.098), 0.022, 0.019), capsule(P(-0.006, -0.12, 0.098), P(-0.016, -0.168, 0.112), 0.019, 0.016)], 0);
  const wrist = capsule(P(0, 0.05, 0.005), P(0, -0.02, 0.01), 0.056, 0.052);
  return smoothUnion(unionAll([palm, mound, wrist], 0.03), unionAll([fingers, thumb], 0), 0.03);
}

/**
 * A RIGHT FOOT standing on the ground (toes forward, the big toe on the inside), the ankle at (x, 0.22, 0): a heel, an arch, an instep, the ball, five toes of falling length, the ankle.
 * Real proportions: 0.53 cells long and 0.2 wide.
 */
export function footField(x: number): Sdf {
  const heel = ellipsoid([x, 0.075, -0.03], [0.062, 0.075, 0.07]);
  const sole = ellipsoid([x, 0.06, 0.12], [0.07, 0.055, 0.2]);                                  // a flat sole with a low arch
  const slope = capsule([x, 0.215, 0.025], [x, 0.075, 0.21], 0.052, 0.042);                       // the top of the foot: a straight slope from the ankle to the toes
  const ball = ellipsoid([x, 0.05, 0.27], [0.088, 0.045, 0.075]);
  const ankle = capsule([x, 0.32, -0.005], [x, 0.17, 0.0], 0.055, 0.06);
  const toe = (dx: number, len: number, r: number, h: number): Sdf => capsule([x + dx, h, 0.31], [x + dx * 1.05, h - 0.004, 0.31 + len], r, r * 0.86);
  const toes = unionAll([toe(-0.052, 0.12, 0.03, 0.045), toe(-0.016, 0.1, 0.0215, 0.04), toe(0.016, 0.088, 0.02, 0.038), toe(0.044, 0.078, 0.0175, 0.036), toe(0.068, 0.064, 0.0155, 0.034)], 0);
  return smoothUnion(unionAll([heel, sole, slope, ball, ankle], 0.035), toes, 0.012);
}

const JOINTS = ['jaw', 'pelvis', 'spine', 'head', 'armL_u', 'armL_l', 'armR_u', 'armR_l', 'legL_u', 'legL_l', 'legR_u', 'legR_l'] as const;
type JointName = (typeof JOINTS)[number];

/** Part id -> the joint it rides on and the (up to three) joints its vertices may be pulled towards. */
const PARTS: { id: string; joint: JointName; side: 0 | 1 | -1; targets: JointName[] }[] = [
  { id: 'pelvis', joint: 'pelvis', side: 0, targets: ['spine', 'legR_u', 'legL_u'] },
  { id: 'torsoR', joint: 'spine', side: 1, targets: ['pelvis', 'head', 'armR_u'] },
  { id: 'torsoL', joint: 'spine', side: -1, targets: ['pelvis', 'head', 'armL_u'] },
  { id: 'head', joint: 'head', side: 0, targets: ['spine'] },
  { id: 'jaw', joint: 'jaw', side: 0, targets: ['head'] },
  { id: 'armR_u', joint: 'armR_u', side: 0, targets: ['spine', 'armR_l'] }, { id: 'armR_l', joint: 'armR_l', side: 0, targets: ['armR_u'] },
  { id: 'armL_u', joint: 'armL_u', side: 0, targets: ['spine', 'armL_l'] }, { id: 'armL_l', joint: 'armL_l', side: 0, targets: ['armL_u'] },
  { id: 'legR_u', joint: 'legR_u', side: 0, targets: ['pelvis', 'legR_l'] }, { id: 'legR_l', joint: 'legR_l', side: 0, targets: ['legR_u'] },
  { id: 'legL_u', joint: 'legL_u', side: 0, targets: ['pelvis', 'legL_l'] }, { id: 'legL_l', joint: 'legL_l', side: 0, targets: ['legL_u'] },
];

export function sculptPerson(o: SculptPersonOptions = {}): ModelDef {
  const L = o.lod === 'low' ? 3 : o.lod === 'medium' ? 1.7 : 1, SKIN = o.skin ?? 0xd9a78a, cell = (o.cell ?? 0.03) * L, overlap = o.overlap ?? 0.3;
  const m = new LowPoly(HUMAN_JOINTS.map((j) => ({ ...j, offset: [...j.offset] as Vec3 })));
  const F = personFields();
  const rigFace = !!o.face && L < 2.5;                         // the face is skinned to the face joints at medium and high detail
  if (o.face) m.addJoint('jaw', 'head', [0, 3.4, -0.03]);      // the hinge, in front of the ear
  const PARTS_USED = PARTS.filter((p) => (p.id !== 'jaw' || rigFace)).map((p) => (p.id === 'head' && rigFace ? { ...p, targets: ['spine', 'jaw'] as JointName[] } : p));
  /** How much a point of the head follows the jaw (0 = the skull, 1 = the mandible): the lower face and lip below the mouth line, softer at the cheeks, fading into the neck and towards the back. */
  const jawWeight = (x: number, y: number, z: number): number => {
    if (!rigFace || y > 3.41 || y < 3.17 || z < -0.05) return 0;
    const ax = Math.abs(x), yLine = 3.3375 + 0.0625 * sm(0.12, -0.02, z), width = 0.004 + 0.03 * sm(0.04, 0.1, ax);
    return sm(yLine + width, yLine - width, y) * (1 - 0.55 * sm(0.05, 0.13, ax)) * sm(3.17, 3.225, y) * sm(-0.05, -0.015, z);
  };

  // ---- smooth bone weights: soft group weights (which limb or the trunk a point belongs to) times ramps along the body (waist, neck, shoulder, elbow, hip, knee)
  const weightsAt = (x: number, y: number, z: number): Record<JointName, number> => {
    const w = Object.fromEntries(JOINTS.map((j) => [j, 0])) as Record<JointName, number>;
    const d = [F.col(x, y, z), F.arm(x, y, z), F.armL(x, y, z), F.leg(x, y, z), F.legL(x, y, z)], dm = Math.min(...d);
    const g = d.map((v) => Math.exp(-(v - dm) / 0.05)), gs = g.reduce((a, b) => a + b, 0);
    const [gc, gar, gal, glr0, gll0] = g.map((v) => v / gs);
    // a point belongs to the leg on its own side: a limb part may only blend towards its own chain (not the other leg), so mixing the two legs at the crotch tore the cloth when they swung
    const sr = sm(-0.012, 0.012, x), glr = (glr0 + gll0) * sr, gll = (glr0 + gll0) * (1 - sr);
    const pw = 1 - sm(1.98, 2.28, y), hw = sm(3.0, 3.2, y);
    w.pelvis += gc * pw; w.head += gc * hw; w.spine += gc * (1 - pw - hw);
    const es = 1 - sm(2.12, 2.44, y), ss = sm(2.78, 3.02, y) * 0.5;
    w.armR_u += gar * (1 - ss) * (1 - es); w.armR_l += gar * (1 - ss) * es; w.spine += gar * ss;
    w.armL_u += gal * (1 - ss) * (1 - es); w.armL_l += gal * (1 - ss) * es; w.spine += gal * ss;
    const hs = sm(1.6, 1.98, y), ks = 1 - sm(0.9, 1.2, y);
    w.legR_u += glr * (1 - hs) * (1 - ks); w.legR_l += glr * (1 - hs) * ks; w.pelvis += glr * hs;
    w.legL_u += gll * (1 - hs) * (1 - ks); w.legL_l += gll * (1 - hs) * ks; w.pelvis += gll * hs;
    if (rigFace) { const j = jawWeight(x, y, z); if (j > 0) { w.jaw = w.head * j; w.head -= w.jaw; } }
    return w;
  };

  /** Mesh an SDF, weight it and write it as parts (one per joint) with blend weights. `colour(x, y, z)` is the surface colour. */
  const garment = (name: string, f: Sdf, box: { min: V3; max: V3 }, colour: (x: number, y: number, z: number) => number, opt: Record<string, unknown>, c = cell, inset = 0, normalField?: Sdf, normalBelow = Infinity): Part[] => {
    const mesh = meshSdf(f, { min: box.min, max: box.max, cell: c });
    if (normalField) {                                                         // shade with another field's normals below `normalBelow` (the head mesh across the neck overlap: those of the body, so the band shades the same)
      const e = 0.002;
      for (let i = 0; i < mesh.positions.length; i += 3) {
        const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
        if (y > normalBelow) continue;
        const gx = normalField(x + e, y, z) - normalField(x - e, y, z), gy = normalField(x, y + e, z) - normalField(x, y - e, z), gz = normalField(x, y, z + e) - normalField(x, y, z - e), gl = Math.hypot(gx, gy, gz) || 1;
        mesh.normals[i] = gx / gl; mesh.normals[i + 1] = gy / gl; mesh.normals[i + 2] = gz / gl;
      }
    }
    const nv = mesh.positions.length / 3, W: Record<JointName, number>[] = [], base: number[] = [];
    for (let i = 0; i < nv; i++) { const x = mesh.positions[i * 3], y = mesh.positions[i * 3 + 1], z = mesh.positions[i * 3 + 2]; W.push(weightsAt(x - mesh.normals[i * 3] * inset, y - mesh.normals[i * 3 + 1] * inset, z - mesh.normals[i * 3 + 2] * inset)); base.push(colour(x, y, z)); }
    const made: Part[] = [], bakeSrc: { verts: Vec3[]; faces: number[][] }[] = [];
    const cols: number[][] = [];
    for (const P of PARTS_USED) {
      // which faces go in this part: the joint's share of the face is the largest of the joints (or, with overlap, at least `overlap` of it)
      const faces: number[] = [];
      for (let t = 0; t < mesh.indices.length; t += 3) {
        const a = mesh.indices[t], b = mesh.indices[t + 1], cc = mesh.indices[t + 2];
        const share = (j: JointName) => (W[a][j] + W[b][j] + W[cc][j]) / 3;
        const sj = share(P.joint);
        if (P.side !== 0) { const cx = (mesh.positions[a * 3] + mesh.positions[b * 3] + mesh.positions[cc * 3]) / 3; if (cx * P.side < -0.02) continue; }
        let best = 0; for (const j of JOINTS) best = Math.max(best, share(j));
        if (sj >= best - 1e-6 && sj > 0.05 || sj >= overlap) faces.push(t);
      }
      if (!faces.length) continue;
      const map = new Map<number, number>(), verts: Vec3[] = [], idx: number[][] = [], normals: Vec3[] = [], colours: number[] = [];
      const take = (v: number): number => { let k = map.get(v); if (k === undefined) { k = verts.length; map.set(v, k); verts.push([mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]]); normals.push([mesh.normals[v * 3], mesh.normals[v * 3 + 1], mesh.normals[v * 3 + 2]]); colours.push(base[v]); } return k; };
      for (const t of faces) idx.push([take(mesh.indices[t]), take(mesh.indices[t + 1]), take(mesh.indices[t + 2])]);
      const inv = [...map.keys()];
      const weights = P.targets.map((tj) => inv.map((v) => Math.min(1, W[v][tj])));
      const part = m.mesh(name + '.' + P.id, P.joint, verts, idx, { ...opt } as unknown as PartOptions, colours);
      part.normals = normals;
      // vertices own the joint's weight: the rest (to the targets) are the blend; clamp so the sum never exceeds 1
      part.blend = P.targets.map((tj, k) => ({ to: tj, weights: weights[k] }));
      for (let v = 0; v < inv.length; v++) { let s = 0; for (const wk of weights) s += wk[v]; if (s > 1) for (const wk of weights) wk[v] /= s; }
      made.push(part); bakeSrc.push({ verts, faces: idx }); cols.push(colours);
    }
    return made;
  };

  // ---- the skin: a face with pink lips, ears and nose tip, darker nipples, redder knees and elbows
  const lipsC = mix(SKIN, 0xb06a60, 0.8), pink = mix(SKIN, 0xd9807a, 0.5);
  const skinColour = (x: number, y: number, z: number): number => {
    let c = SKIN;
    const ax = Math.abs(x);
    if (o.hair !== null && y > 3.3) { const k = sm(-0.035, 0.005, y - hairline(x, z)); if (k > 0) c = mix(c, mix(o.hair ?? 0x3a2a1c, SKIN, 0.25), 0.85 * k); }   // the scalp under the hair: a short fade below the hairline
    if (o.beard !== null && y < 3.43) { const bm = beardMask(x, y, z); if (bm > 0) c = mix(c, mix(o.hair ?? 0x3a2a1c, 0x1c2128, 0.4), (o.beard === 'short' ? 0.7 : 0.24) * bm * (o.beard === 'short' ? 1 : 1 - 0.6 * sm(0.07, 0.13, ax)) * (0.75 + 0.5 * (noise3(x * 90, y * 90, z * 90, 12) + 0.5))); }   // stubble: a shadow of the hair colour on the jaw (the short beard sits on a dark base)
    if (rigFace && Math.abs(x) < 0.042 && Math.abs(y - 3.3375) < 0.0105 && z > 0.02 && z < 0.178) return 0x2a100e;                            // the inside of the mouth slot
    if (z > 0.13) c = mix(c, lipsC, 0.62 * Math.exp(-(((y - 3.337) / 0.012) ** 2)) * Math.exp(-((ax / 0.04) ** 4)));
    if (ax < 0.03 && y > 3.385 && y < 3.42 && z > 0.19) c = mix(c, pink, 0.5);                                             // nose tip
    if (Math.hypot(ax - 0.155, y - 2.74, z - 0.225) < 0.03) c = mix(c, 0x9a6a58, 0.7);                                    // nipples
    if (Math.hypot(ax - 0.575, y - 2.27, z - 0.02) < 0.11 || Math.hypot(ax - 0.21, y - 1.04, z - 0.07) < 0.12) c = mix(c, pink, 0.25);   // elbows, knees
    if (z > 0.12) {                                                                                                         // eyebrows on the brow ridge: thick at the inner end, rising, then tapering down at the outer end
      const by = 3.536 + 0.006 * sm(0.02, 0.07, ax) - 0.013 * sm(0.09, 0.118, ax), bs = 0.0105 - 0.0045 * sm(0.03, 0.11, ax);
      c = mix(c, mix(o.hair ?? 0x3a2a1c, 0x000000, 0.15), 0.62 * Math.exp(-(((y - by) / bs) ** 2)) * Math.exp(-(((ax - 0.07) / 0.048) ** 4)));
    }
    return c;
  };
  const box: { min: V3; max: V3 } = { min: [-0.78, -0.02, -0.4], max: [0.78, 3.12, 0.42] };
  // clothed: the skin under the shirt and trousers is cut away (flesh poking through a shell that deforms a little differently was the worst artefact, e.g. the inner thigh in a stride); the cuts are closed solids, hidden inside the cloth
  const slabY = (lo: number, hi: number): Sdf => intersect(plane([0, lo, 0], [0, -1, 0]), plane([0, hi, 0], [0, 1, 0]));
  const skinF = o.outfit === 'casual' ? subtract(F.skin, unionAll([slabY(1.97, 2.95), intersect(slabY(2.9, 3.14), (x) => 0.22 - Math.abs(x)), intersect(slabY(0.42, 1.97), roundBox([0, 1.2, 0], [0.46, 1, 1], 0))], 0))
    : o.shorts !== null ? subtract(F.skin, intersect(slabY(1.64, 2.085), roundBox([0, 1.8, 0], [0.46, 0.5, 1], 0))) : F.skin;
  garment('skin', skinF, box, skinColour, { rough: 0.74, metal: 0, smooth: true, pattern: 'skin', creaseAngle: 70 });
  // the head and neck at a much finer cell (the face needs it), overlapping the body mesh across the neck
  // the mouth: with the face rig a thin slot is cut into the face along the lip line (a dark cavity that the jaw opens), meshed at a finer cell so it survives
  const faceField: Sdf = rigFace ? subtract(F.col, ellipsoid([0, 3.3375, 0.16], [0.038, 0.0075, 0.13])) : F.col;
  garment('face', displace(faceField, (_x, y) => 0.0015 - 0.0045 * (1 - sm(3.03, 3.1, y))), { min: [-0.3, 3.03, -0.32], max: [0.27, 3.82, 0.35] }, skinColour, { rough: 0.74, metal: 0, smooth: true, pattern: 'skin', creaseAngle: 70 }, rigFace ? Math.min(cell * 0.3, 0.0115) : cell * (L > 2.5 ? 0.45 : 0.3), 0, F.col, 3.15);

  const EYE_OUT = 0.0028;                                    // how far the iris sits towards the outer corner (about 13 degrees of the ball): the irises were centred on the ball but read as crossed
  // ---- eyes: a white ball, an iris and a pupil, set in the sockets; with the face rig each eye is its own joint (so it can look at things) and an upper lid, a skin cap over the top of the ball, turns about the same centre to blink
  const ball = (name: string, joint: string, cx: number, cyv: number, cz: number, r: number, color: number, rough: number): void => {
    const prof: [number, number][] = [[0, -r], [r * 0.7, -r * 0.7], [r, 0], [r * 0.7, r * 0.7], [0, r]];
    const b = PolyMesh.lathe(prof, { segments: 12 }).warp((q) => [cx + q[0], cyv + q[1], cz + q[2] + (L > 2.5 ? 0.025 : 0)] as Vec3).orient();       // at low detail the coarse face swallows the eyes: bring them forward
    m.mesh(name, joint, b.verts, b.faces, { color, rough, smooth: true, creaseAngle: 70 });
  };
  // the eyeballs sit behind the surface of the head at the eye (found by marching in from the front: the socket and the lids are relief around them)
  const ez = (() => { let zz = 0.3; while (zz > 0 && F.col(0.066, 3.484, zz) > 0) zz -= 0.0005; return zz - 0.0105; })();   // the socket floor: the ball fills the socket, its front a little proud of it
  if (o.face) for (const [sd, side] of [[1, 'R'], [-1, 'L']] as [number, string][]) { m.addJoint('eye' + side, 'head', [sd * 0.066, 3.484, ez]); m.addJoint('lid' + side, 'head', [sd * 0.066, 3.484, ez]); }
  for (const [sd, side] of [[1, 'R'], [-1, 'L']] as [number, string][]) {
    const jn = rigFace ? 'eye' + side : 'head';
    ball('eyeWhite', jn, sd * 0.066, 3.484, ez, 0.0245, 0xd9d1c6, 0.35);
    ball('eyeIris', jn, sd * (0.066 + EYE_OUT), 3.484, ez + 0.0165, 0.0115, 0x4f6a86, 0.25);
    ball('eyePupil', jn, sd * (0.066 + EYE_OUT * 1.1), 3.484, ez + 0.0225, 0.0055, 0x050505, 0.2);
    if (rigFace) {                                                  // the upper lid: a cap of skin round the top of the ball (open: its edge 18 degrees above the front; closed: rotated down about x to cover the pupil)
      const R = 0.0284, alpha = 1.26, prof: [number, number][] = [[0, R]];
      for (let k = 1; k <= 7; k++) { const a = (alpha * k) / 7; prof.push([R * Math.sin(a), R * Math.cos(a)]); }
      let lid = PolyMesh.lathe(prof, { segments: 14 }).warp((q) => [sd * 0.066 + q[0], 3.484 + q[1], ez + q[2]] as Vec3).orient();
      let sum = 0; for (const f of lid.faces) { const a = lid.verts[f[0]], b = lid.verts[f[1]], c = lid.verts[f[2]]; const nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); sum += nx * (a[0] - sd * 0.066) + ny * (a[1] - 3.484) + nz * (a[2] - ez); }
      if (sum < 0) lid = lid.flip();
      m.mesh('skin.lid' + side, 'lid' + side, lid.verts, lid.faces, { color: SKIN, rough: 0.74, smooth: true, pattern: 'skin', creaseAngle: 70 } as unknown as PartOptions);
    }
  }

  // ---- casual clothes: a long-sleeved shirt (untucked, to the hips), trousers with a slight flare at the cuff, and shoes with a dark sole; folds at the elbows, the waist and the knees
  const casual = o.outfit === 'casual';
  if (casual) {
    const SHIRT = o.shirt ?? 0x4f6b8c, TROUSERS = o.trousers ?? 0x4a4943;
    const slab = (lo: number, hi: number): Sdf => intersect(plane([0, lo, 0], [0, -1, 0]), plane([0, hi, 0], [0, 1, 0]));
    const torsoSolid = subtract(unionAll([intersect(F.col, slab(1.95, 3.14)), intersect(F.arm, slab(1.95, 3.14)), intersect(F.armL, slab(1.95, 3.14))], 0.035), capsule([0, 2.9, -0.02], [0, 3.4, -0.02], 0.158), 0.006);   // a crew neck: a round hole with a little skin showing round the neck
    const shirtF = displace(inflate(torsoSolid, 0.026), (x, y, z) => 0.006 * noise3(x * 8, y * 8, z * 8, 7) + 0.005 * Math.sin(y * 52 + Math.abs(x) * 6 + z * 4) * (Math.exp(-(((y - 2.27) / 0.12) ** 2)) * (Math.abs(x) > 0.4 ? 1 : 0) + 0.35 * Math.exp(-(((y - 2.05) / 0.08) ** 2))) + 0.002 * Math.sin(z * 40 + y * 9));
    garment('shirt', shirtF, { min: [-0.85, 1.9, -0.4], max: [0.85, 3.12, 0.42] }, (_x, y) => (y > 3.03 ? mix(SHIRT, 0xffffff, 0.16) : SHIRT), { rough: 0.96, metal: 0, smooth: true, pattern: 'cloth', creaseAngle: 60 }, 0.026 * L, 0.032);
    const legsSolid = subtract(intersect(unionAll([F.pelvis, F.leg, F.legL], 0.06), slab(0.34, 2.12)), roundBox([0, 1.2, 0], [0.016, 0.3, 0.7], 0.004));   // the legs apart below the crotch: no web between the thighs to tear when they swing
    const flare = (y: number) => 0.012 * (1 - sm(0.34, 0.62, y));
    const trousersF = displace(inflate(legsSolid, 0.03), (x, y, z) => flare(y) + 0.006 * noise3(x * 7, y * 7, z * 7, 11) + 0.008 * Math.sin(y * 46) * Math.exp(-(((y - 1.04) / 0.14) ** 2)) + 0.005 * Math.sin(y * 30 + z * 5) * Math.exp(-(((y - 0.5) / 0.2) ** 2)));
    garment('trousers', trousersF, { min: [-0.62, 0.3, -0.4], max: [0.62, 2.2, 0.42] }, (_x, y) => (y > 2.0 ? mix(TROUSERS, 0x222222, 0.4) : TROUSERS), { rough: 0.96, metal: 0, smooth: true, pattern: 'cloth', creaseAngle: 60 }, 0.026 * L, 0.03);
  }

  // ---- boxer shorts: a shell round the hips and the tops of the thighs, with a darker waistband (skinned the same way as the skin)
  if (!casual && o.shorts !== null) {
    const SH = o.shorts ?? 0x6d7073;
    // boxer briefs as in the reference: they hug the body (a thin shell over the real hips and thighs), a thicker darker waistband at 2.01..2.11 and the hem high on the thigh (1.6)
    const under: Sdf = unionAll([F.col, F.leg, F.legL], 0.07);                                  // the whole trunk (the belly is wider than the pelvis at the waistband: no ledge of skin above it)
    const slab = intersect(plane([0, 1.6, 0], [0, -1, 0]), plane([0, 2.11, 0], [0, 1, 0]), 0.012);
    const band = (y: number) => sm(1.995, 2.015, y);
    const cloth = displace(subtract(intersect(inflate(under, 0.014), slab), roundBox([0, 1.2, 0], [0.012, 0.5, 0.7], 0.004)), (x, y, z) => 0.002 * noise3(x * 7, y * 7, z * 7, 5) + 0.006 * band(y) * (1 - sm(2.085, 2.11, y)) + 0.004 * Math.exp(-(((y - 1.615) / 0.012) ** 2)));      // the legs apart below the crotch; a raised waistband and hem
    garment('shorts', cloth, { min: [-0.62, 1.55, -0.4], max: [0.62, 2.16, 0.42] }, (_x: number, y: number) => (y > 2.0 ? mix(SH, 0x2c2e30, 0.5) : SH), { rough: 0.95, metal: 0, smooth: true, creaseAngle: 60, pattern: 'cloth' }, cell * 0.6, 0.014);
  }
  // ---- hair: short and tousled with volume on top and a lifted forelock, a hairline with receding temples, sideburns, the back ending at the nape, the ears and the forehead free; streaky
  // displacement and a vertex colour that is lighter on top and darker underneath (it rides on the head joint)
  if (o.hair !== null) {
    const HC = o.hair ?? 0x3a2a1c;
    // a SHELL over the skull above the hairline: thin on the back and sides (a short fade into the tinted scalp), with volume on top and a lifted forelock
    const thick = (x: number, y: number, z: number): number => {
      const top = sm(3.52, 3.7, y), front = sm(0.0, 0.16, z);
      return 0.007 + 0.024 * top + 0.012 * top * front + 0.012 * Math.exp(-(((x - 0.03) / 0.07) ** 2 + ((y - 3.66) / 0.04) ** 2 + ((z - 0.12) / 0.06) ** 2));
    };
    let hairF: Sdf = (x, y, z) => F.head(x, y, z) - thick(x, y, z) * sm(0, 0.03, y - hairline(x, z));    // the thickness fades to nothing at the hairline
    hairF = intersect(hairF, (x, y, z) => hairline(x, z) + 0.004 - y, 0.004);                                 // and the shell ends there
    hairF = displace(hairF, (x, y, z) => (0.006 * noise3(x * 26, y * 9, z * 26, 9) + 0.003 * noise3(x * 60, y * 18, z * 60, 3)) * sm(0.01, 0.05, y - hairline(x, z)));
    const hm = meshSdf(hairF, { min: [-0.26, 3.3, -0.3], max: [0.26, 3.8, 0.28], cell: 0.016 * Math.min(L, 2.2) });
    const hv: Vec3[] = [], hf: number[][] = [], hc: number[] = [];
    for (let i = 0; i < hm.positions.length; i += 3) {
      const x = hm.positions[i], y = hm.positions[i + 1], z = hm.positions[i + 2];
      hv.push([x, y, z]);
      hc.push(mix(mix(HC, 0x000000, 0.25 * (1 - sm(3.36, 3.55, y))), 0x8a6a45, 0.28 * (noise3(x * 14, y * 14, z * 14, 4) * 0.5 + 0.5) * sm(3.5, 3.72, y)));
    }
    for (let t = 0; t < hm.indices.length; t += 3) hf.push([hm.indices[t], hm.indices[t + 1], hm.indices[t + 2]]);
    const hp = m.mesh('hair', 'head', hv, hf, { rough: 0.8, smooth: true, creaseAngle: 60 } as unknown as PartOptions, hc);
    hp.normals = hv.map((_, i) => [hm.normals[i * 3], hm.normals[i * 3 + 1], hm.normals[i * 3 + 2]] as Vec3);
  }

  // ---- a short beard and moustache: a thin shell over the jaw and cheeks, the same hair colour, skinned like the face so it follows the jaw (only with `beard: 'short'`)
  if (o.beard === 'short') {
    const HB = o.hair ?? 0x3a2a1c;
    const bf: Sdf = displace((x, y, z) => F.col(x, y, z) - 0.013 * sm(0.45, 0.8, beardMask(x, y, z)), (x, y, z) => 0.004 * noise3(x * 50, y * 50, z * 50, 17));
    const bfm: Sdf = intersect(bf, (x, y, z) => (beardMask(x, y, z) > 0.45 ? -1 : 1));
    garment('hair.beard', bfm, { min: [-0.22, 3.17, -0.06], max: [0.22, 3.46, 0.3] }, (x, y, z) => mix(HB, 0x000000, 0.2 * (1 - beardMask(x, y, z))), { rough: 0.85, metal: 0, smooth: true, creaseAngle: 60 }, 0.012 * Math.min(L, 2.2));
  }

  // ---- hands and feet, sculpted at a fine cell (they are small, so it is cheap): the right ones, mirrored by the engine to the left joints; fingertip nails, pink knuckles and soles in the vertex colours
  const rigid = (name: string, joint: string, f: Sdf, box: { min: V3; max: V3 }, c: number, colour: (x: number, y: number, z: number) => number, extra: Record<string, unknown>): void => {
    const mm = meshSdf(f, { min: box.min, max: box.max, cell: c });
    const v: Vec3[] = [], fc: number[][] = [], cols: number[] = [];
    for (let i = 0; i < mm.positions.length; i += 3) { v.push([mm.positions[i], mm.positions[i + 1], mm.positions[i + 2]]); cols.push(colour(mm.positions[i], mm.positions[i + 1], mm.positions[i + 2])); }
    for (let t = 0; t < mm.indices.length; t += 3) fc.push([mm.indices[t], mm.indices[t + 1], mm.indices[t + 2]]);
    const part = m.mesh(name, joint, v, fc, { rough: 0.74, smooth: true, pattern: 'skin', creaseAngle: 70, ...extra } as unknown as PartOptions, cols);
    part.normals = v.map((_, i) => [mm.normals[i * 3], mm.normals[i * 3 + 1], mm.normals[i * 3 + 2]] as Vec3);
  };
  const wristAt: V3 = [0.652, 1.9, 0.06], nailC = mix(SKIN, 0xf0d8cc, 0.7), tipC = mix(SKIN, 0xd9807a, 0.3);
  rigid('hand', 'armR_l', handField(wristAt), { min: [wristAt[0] - 0.1, wristAt[1] - 0.48, wristAt[2] - 0.1], max: [wristAt[0] + 0.07, wristAt[1] + 0.12, wristAt[2] + 0.15] }, 0.008 * L, (x, y, _z) => {
    const dx = x - wristAt[0], dy = y - wristAt[1];
    if (dx > 0.0 && dy < -0.3 && dy > -0.4) return nailC;                       // nails on the back of the last phalanx
    if (dy < -0.3) return tipC;                                                 // fingertips
    return SKIN;
  }, { mirrorTo: 'armL_l' });
  if (!casual) rigid('foot', 'legR_l', footField(0.205), { min: [0.07, -0.01, -0.2], max: [0.34, 0.4, 0.55] }, 0.01 * L, (_x, y, z) => (y < 0.022 ? mix(SKIN, 0xc8836f, 0.5) : (z > 0.38 && y > 0.04 && y < 0.07 ? mix(SKIN, 0xf0d8cc, 0.4) : SKIN)), { mirrorTo: 'legL_l' });

  if (casual) {
    const SH = o.shoes ?? 0x3a2a1e, fc = footField(0.205);
    // a shoe, not a foot: a fat rounded toe box, a heel block, a thick overhanging sole, a padded collar and a tongue ridge over the instep; the toes vanish inside the toe box
    const body = unionAll([inflate(fc, 0.042), ellipsoid([0.205, 0.095, 0.335], [0.1, 0.085, 0.15]), ellipsoid([0.205, 0.1, -0.02], [0.082, 0.1, 0.09])], 0.03);
    const upper = intersect(body, intersect(plane([0, 0.34, 0], [0, 1, 0]), plane([0, -0.012, 0], [0, -1, 0])));
    const shoeF = displace(upper, (x, y, z) => 0.003 * noise3(x * 20, y * 20, z * 20, 2) + 0.016 * Math.exp(-(((y - 0.02) / 0.022) ** 2)) + 0.012 * Math.exp(-(((y - 0.325) / 0.025) ** 2)) + 0.01 * Math.exp(-(((x - 0.205) / 0.03) ** 2) - (((z - 0.14) / 0.07) ** 2)) * (y > 0.1 ? 1 : 0));
    rigid('shoe', 'legR_l', shoeF, { min: [0.05, -0.04, -0.2], max: [0.36, 0.4, 0.6] }, 0.014 * L, (_x, y) => (y < 0.05 ? 0x9b958a : y > 0.31 ? mix(SH, 0x000000, 0.35) : SH), { rough: 0.55, pattern: 'leather', mirrorTo: 'legL_l' });
  }

  // ---- a SHORTER NECK: everything above the collar moves down by NECK_DROP, the neck itself is compressed over the ramp (the shoulders, the shirt and the arms stay where they were)
  {
    const D = o.neckDrop ?? 0.075, warp = (y: number): number => y - D * sm(3.02, 3.22, y);
    const names = m.joints.map((j) => j.name), oldY = new Map(names.map((n) => [n, m.rest(n)[1]])), newY = new Map(names.map((n) => [n, warp(m.rest(n)[1])]));
    for (const p of m.parts) {
      const jy = oldY.get(p.joint) ?? 0, ny = newY.get(p.joint) ?? 0;
      if (p.verts) for (const v of p.verts) v[1] = warp(v[1] + jy) - ny;
      if (p.pos) p.pos[1] = warp(p.pos[1] + jy) - ny;
    }
    for (const j of m.joints) { const ny = newY.get(j.name)!, py = j.parent ? newY.get(j.parent)! : 0; j.offset[1] = ny - py; m.rest(j.name)[1] = ny; }
  }

  // ---- the whole figure gets one ambient occlusion pass (the armpits, under the chin, between the legs)
  if (o.ao ?? L === 1) {
    const parts = m.parts.filter((p) => p.shape === 'mesh' && p.colors);
    const jr = (n: string): Vec3 => m.rest(n);
    const worldOf = (p: Part): Vec3[] => { const r = jr(p.joint); return (p.verts ?? []).map((v) => [v[0] + r[0], v[1] + r[1], v[2] + r[2]] as Vec3); };
    const ao = bakeAO(parts.map((p) => ({ verts: worldOf(p), faces: p.faces ?? [] })), { rays: 16, distance: 0.25, bias: 0.01 });
    parts.forEach((p, i) => { p.colors = shadeColors(p.colors!, ao[i], 0.55); });
  }
  return { name: 'sculpted person', joints: m.joints, parts: m.parts };
}

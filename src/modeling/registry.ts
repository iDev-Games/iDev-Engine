import type { ClipDef } from '../animation/clips';
import { ARCHER, ARCHER_LOW, FOOTMAN, FOOTMAN_LOW, LEGIONARY, LEGIONARY_LOW, RIFLEMAN, RIFLEMAN_LOW } from './humanoid';
import type { ModelDef } from './model';
import { lowPolyBrawler, lowPolyLegionary } from './lowpolyHuman';
import { lowPolyHatchback } from './lowpolyCar';
import { lowPolyDefender } from './lowpolyDefender';
import { lowPolyMannequin } from './lowpolyMannequin';
import { lowPolyFigure } from './lowpolyFigure';
import { lowPolyPerson } from './person';
import { lowPolyTree } from './lowpolyTree';
import { lowPolyRifle } from './lowpolyRifle';
import { lowPolyInfectedArm } from './lowpolyArm';
import { lowPolyMarksman } from './lowpolyMarksman';
import { lowPolyTracedDefender } from './lowpolyTracedDefender';
import { lowPolyCarLab } from './lowpolyCarLab';
import { marksmanHigh } from './marksmanHigh';
import { sculptPerson } from './personSculpt';
import { fpsArm, FPS_POSES } from './fpsArms';
import { ARCHER_CLIPS, FOOTMAN_CLIPS, LEGIONARY_CLIPS, LEGIONARY_CLOTH, RIFLEMAN_CLIPS, withCloth } from '../animation/clips';

/**
 * Every unit the engine ships with. This is the single list used by the crowd demos AND by the documentation
 * generator (`npm run ai -- docs` writes docs/MODELS.md from it), so a unit added here is automatically described
 * in the AI guide. Add new units here.
 */
export interface UnitSpec {
  /** Stable id used in code, URLs and docs. */
  id: string;
  era: 'ancient' | 'medieval' | 'modern';
  /** One-line role description for the docs. */
  role: string;
  /** Detailed model, drawn near the camera. */
  model: ModelDef;
  /** Cheap model on the SAME skeleton, drawn far away (the crowd picks per soldier by distance). */
  lowModel: ModelDef;
  clips: ClipDef[];
  /** Where the model's builder lives, so the live preview can import the edited module fresh (dev server only) and rebuild without reloading the page. */
  hot?: { module: string; make: string };
}

/** The mannequin stands relaxed: arms hanging, no weapon pose (the footman's idle raises the right arm); the other clips are the shared ones. */
const MANNEQUIN_CLIPS: ClipDef[] = [{ name: 'idle', freq: 0.2, joints: { spine: { rx: [0, 0.01, 0] }, head: { ry: [0, 0.03, 0] } } }, ...FOOTMAN_CLIPS.slice(1)];
const PERSON_LP = lowPolyPerson({ seed: 3 }), FIGURE_LP = lowPolyFigure(), MANNEQUIN_LP = lowPolyMannequin(), LEGIONARY_LP = lowPolyLegionary(), BRAWLER_LP = lowPolyBrawler(), HATCHBACK_LP = lowPolyHatchback(), TREE_LP = lowPolyTree(), RIFLE_LP = lowPolyRifle(), ARM_LP = lowPolyInfectedArm(), MARKSMAN_LP = lowPolyMarksman(), TRACED_DEF_LP = lowPolyTracedDefender(), CARLAB_LP = lowPolyCarLab();
let marksmanHiModel: ReturnType<typeof marksmanHigh> | undefined;
const marksmanHiOnce = () => (marksmanHiModel ??= marksmanHigh());
let defenderModel: ReturnType<typeof lowPolyDefender> | undefined;
const defenderOnce = () => (defenderModel ??= lowPolyDefender());
let sculptPersonModel: ReturnType<typeof sculptPerson> | undefined;
const sculptPersonOnce = () => (sculptPersonModel ??= sculptPerson());
let sculptDressedModel: ReturnType<typeof sculptPerson> | undefined;
const sculptDressedOnce = () => (sculptDressedModel ??= sculptPerson({ outfit: 'casual' }));
let sculptLowModel: ReturnType<typeof sculptPerson> | undefined;
const sculptLowOnce = () => (sculptLowModel ??= sculptPerson({ outfit: 'casual', lod: 'low' }));
let sculptBeardModel: ReturnType<typeof sculptPerson> | undefined;
const sculptBeardOnce = () => (sculptBeardModel ??= sculptPerson({ outfit: 'casual', lod: 'medium', ao: false, face: true, beard: 'short', hair: 0x2b2118 }));
let sculptMidModel: ReturnType<typeof sculptPerson> | undefined;
const sculptMidOnce = () => (sculptMidModel ??= sculptPerson({ outfit: 'casual', lod: 'medium', ao: false, face: true }));

let fpsArmModel: ReturnType<typeof fpsArm> | undefined;
const fpsArmOnce = () => (fpsArmModel ??= fpsArm({ side: 'right', ao: false }));
let fpsBareModel: ReturnType<typeof fpsArm> | undefined;
const fpsBareOnce = () => (fpsBareModel ??= fpsArm({ side: 'right', bare: true, ao: false }));
/** The finger poses of the first-person arm as clips (static: one value per joint). */
const fpsArmClips = (): ClipDef[] =>
  Object.entries(FPS_POSES).map(([name, p]) => {
    const joints: Record<string, { rx?: number[]; rz?: number[] }> = {};
    ['index', 'middle', 'ring', 'pinky'].forEach((f, i) => { for (let k = 0; k < 3; k++) joints[f + '_' + k] = { rx: [p.finger[k]], rz: k === 0 ? [(i - 1.5) * (p.spread ?? 0)] : [0] }; });
    for (let k = 0; k < 3; k++) joints['thumb_' + k] = { rx: [p.thumb[k]] };
    return { name, freq: 0.2, joints } as unknown as ClipDef;
  });

/** The first four units are the siege armies (the battle demo builds one crowd for each of them); later ones are extra models. */
export const UNITS: UnitSpec[] = [
  {
    id: 'footman',
    era: 'medieval',
    role: 'Infantry with sword and shield. Attack = overhead chops.',
    model: FOOTMAN,
    lowModel: FOOTMAN_LOW,
    clips: FOOTMAN_CLIPS,
  },
  {
    id: 'rifleman',
    era: 'modern',
    role: 'Infantry with a rifle. Attack = aimed fire with recoil.',
    model: RIFLEMAN,
    lowModel: RIFLEMAN_LOW,
    clips: RIFLEMAN_CLIPS,
  },
  {
    id: 'archer',
    era: 'medieval',
    role: 'Ranged infantry with a longbow. Attack = draw and loose an arrow (defenders on the walls use it).',
    model: ARCHER,
    lowModel: ARCHER_LOW,
    clips: ARCHER_CLIPS,
  },
  {
    id: 'legionary',
    era: 'ancient',
    role: 'Roman legionary: lorica segmentata, scutum and pilum. Attack = overhand pilum stab.',
    model: LEGIONARY,
    lowModel: LEGIONARY_LOW,
    clips: LEGIONARY_CLIPS,
  },
  {
    id: 'lowpoly-legionary',
    era: 'ancient',
    role: 'Roman legionary in the faceted low-poly style, built from placed vertices (modeling/lowpolyHuman.ts): banded plate, shoulder tiers, cape, helmet, curved shield, gladius. Same skeleton and clips as the realistic legionary (no pilum).',
    model: LEGIONARY_LP,
    lowModel: LEGIONARY_LP,
    hot: { module: '/src/modeling/lowpolyHuman.ts', make: 'lowPolyLegionary' },
    clips: withCloth(LEGIONARY_CLIPS, LEGIONARY_CLOTH),
  },
  {
    id: 'lowpoly-brawler',
    era: 'modern',
    role: 'Bare-chested bruiser in shorts and boots, the style reference for the low-poly human (built from placed vertices). Plays the footman clips.',
    model: BRAWLER_LP,
    hot: { module: '/src/modeling/lowpolyHuman.ts', make: 'lowPolyBrawler' },
    lowModel: BRAWLER_LP,
    clips: FOOTMAN_CLIPS,
  },
];

/**
 * Models that are not soldiers (no animation clips): they can be looked at with `npm run ai -- inspect --unit <id>` and used with `buildModel`, but are
 * not crowd units and are not in `UNITS`.
 */
export const EXTRA_MODELS: UnitSpec[] = [
  {
    id: 'lowpoly-person',
    era: 'modern',
    role: 'A whole person from a seed (lowPolyPerson({ seed })): skin tone, hair, coat, trousers and boots from palettes, a generated face, height and build. This entry is seed 3.',
    model: PERSON_LP,
    hot: { module: '/src/modeling/person.ts', make: 'lowPolyPerson' },
    lowModel: PERSON_LP,
    clips: withCloth(MANNEQUIN_CLIPS, LEGIONARY_CLOTH),
  },
  {
    id: 'lowpoly-figure',
    era: 'modern',
    role: 'Faceted low-poly man in matte grey clay modelled from a reference render: angular head without a face, trapezius, pecs, ribcage plate, abdomen, briefs-shaped pelvis, deltoids, flared forearms, fingers, big thighs, kneecaps, calves, wedge feet. Flat shaded, on the shared low-poly human skeleton so the footman clips pose it.',
    model: FIGURE_LP,
    hot: { module: '/src/modeling/lowpolyFigure.ts', make: 'lowPolyFigure' },
    lowModel: FIGURE_LP,
    clips: withCloth(MANNEQUIN_CLIPS, LEGIONARY_CLOTH),
  },
  {
    id: 'lowpoly-mannequin',
    era: 'modern',
    role: 'Articulated art mannequin modelled from a photograph: egg head without a face, chest shell, exposed waist, hip-slotted pelvis, ball joints, double-hinged elbows, open hands with fingers, feet with toes. Matte white plastic, rigid parts on the shared low-poly human skeleton, so the footman clips pose it.',
    model: MANNEQUIN_LP,
    hot: { module: '/src/modeling/lowpolyMannequin.ts', make: 'lowPolyMannequin' },
    lowModel: MANNEQUIN_LP,
    clips: MANNEQUIN_CLIPS,
  },
  {
    id: 'lowpoly-hatchback',
    era: 'modern',
    role: 'Five-door hatchback (Golf proportions) built from placed vertices: rings along the length of the body, glass quads, spinning wheel joints. A prop / vehicle body, no clips.',
    model: HATCHBACK_LP,
    hot: { module: '/src/modeling/lowpolyCar.ts', make: 'lowPolyHatchback' },
    lowModel: HATCHBACK_LP,
    clips: [],
  },
  {
    id: 'lowpoly-tree',
    era: 'ancient',
    role: 'A tree grown from a seed with welded branches and sub-branches (LowPoly.branch) and faceted foliage. A static prop; lowPolyTree({ seed, height, ... }) makes others.',
    model: TREE_LP,
    hot: { module: '/src/modeling/lowpolyTree.ts', make: 'lowPolyTree' },
    lowModel: TREE_LP,
    clips: [],
  },
  {
    id: 'lowpoly-infected-arm',
    era: 'modern',
    role: 'A worked example of LowPoly.limb, cloth and box({ bevel }): a right arm of an infected in a torn jacket over a dirty undershirt. Clip `flex` bends the elbow so the seams can be checked posed.',
    model: ARM_LP,
    hot: { module: '/src/modeling/lowpolyArm.ts', make: 'lowPolyInfectedArm' },
    lowModel: ARM_LP,
    clips: [{ name: 'idle', freq: 0.2, joints: {} }, { name: 'flex', freq: 0.2, joints: { armR_u: { rx: [-0.5] }, armR_l: { rx: [-1.6] } } }],
  },
  {
    id: 'lowpoly-traced-defender',
    era: 'modern',
    role: 'The body shell of an off-road 4x4 TRACED from a reference sheet by `idev trace --axis x` (tools/fixtures/defender-ref.png): rounded-box stations from the top view (width) and side view (height). A starting point: wheels, glass, lamps and the rack are for you to add.',
    model: TRACED_DEF_LP,
    hot: { module: '/src/modeling/lowpolyTracedDefender.ts', make: 'lowPolyTracedDefender' },
    lowModel: TRACED_DEF_LP,
    clips: [],
  },
  {
    id: 'lowpoly-carlab',
    era: 'modern',
    role: 'LAB: the hatchback body cage through PolyMesh (Catmull-Clark with semi-sharp creases) to compare with the 4-point subdivision of lowpoly-hatchback.',
    model: CARLAB_LP,
    hot: { module: '/src/modeling/lowpolyCarLab.ts', make: 'lowPolyCarLab' },
    lowModel: CARLAB_LP,
    clips: [],
  },
  {
    id: 'person-sculpt-beard',
    era: 'modern',
    role: 'The medium sculpted person with a short beard and moustache (beard short: a thin mesh shell; the default person has stubble). Built on demand.',
    get model() { return sculptBeardOnce(); },
    hot: { module: '/src/modeling/personSculpt.ts', make: 'sculptPerson' },
    get lowModel() { return sculptBeardOnce(); },
    clips: [{ name: 'idle', freq: 0.2, joints: { jaw: { rx: [-0.05] } } }, { name: 'talk', freq: 0.5, joints: { jaw: { rx: [0.1, 0.14, 0.75] } } }, { name: 'blink', freq: 0.2, joints: { jaw: { rx: [-0.05] }, lidR: { rx: [0.7, 0.7, 0.75] }, lidL: { rx: [0.7, 0.7, 0.75] } } }, { name: 'look', freq: 0.2, joints: { jaw: { rx: [-0.05] }, eyeR: { ry: [0.35] }, eyeL: { ry: [0.35] }, head: { ry: [0.25] } } }],
  },
  {
    id: 'person-sculpt-mid',
    era: 'modern',
    role: 'The sculpted person in casual clothes at MEDIUM detail (lod medium: about 45k triangles, no ambient occlusion bake): what the world demo uses for every villager within 14 m, and the one to look at in the inspector. Built on demand.',
    get model() { return sculptMidOnce(); },
    hot: { module: '/src/modeling/personSculpt.ts', make: 'sculptPerson' },
    get lowModel() { return sculptLowOnce(); },
    clips: [{ name: 'idle', freq: 0.2, joints: { jaw: { rx: [-0.05] } } }, { name: 'talk', freq: 0.5, joints: { jaw: { rx: [0.1, 0.14, 0.75] } } }, { name: 'blink', freq: 0.2, joints: { jaw: { rx: [-0.05] }, lidR: { rx: [0.7, 0.7, 0.75] }, lidL: { rx: [0.7, 0.7, 0.75] } } }, { name: 'look', freq: 0.2, joints: { jaw: { rx: [-0.05] }, eyeR: { ry: [0.35] }, eyeL: { ry: [0.35] }, head: { ry: [0.25] } } }, { name: 'bend', freq: 0.2, joints: { armR_u: { rz: [-0.9] }, armR_l: { rx: [-1.5] }, legR_u: { rx: [-0.8] }, legR_l: { rx: [1.2] } } }, { name: 'stride', freq: 0.2, joints: { legR_u: { rx: [0.7] }, legR_l: { rx: [-0.2] }, legL_u: { rx: [-0.55] }, legL_l: { rx: [-1.0] }, armR_u: { rx: [-0.4] }, armL_u: { rx: [0.4] } } }],
  },
  {
    id: 'person-sculpt-low',
    era: 'modern',
    role: 'The sculpted person in casual clothes at LOW detail (lod: low: every mesh cell three times larger, no ambient occlusion bake): for crowds and distance. Built on demand.',
    get model() { return sculptLowOnce(); },
    hot: { module: '/src/modeling/personSculpt.ts', make: 'sculptPerson' },
    get lowModel() { return sculptLowOnce(); },
    clips: [{ name: 'idle', freq: 0.2, joints: {} }, { name: 'tpose', freq: 0.2, joints: { armR_u: { rz: [-1.33] }, armL_u: { rz: [1.33] } } }, { name: 'stride', freq: 0.2, joints: { legR_u: { rx: [0.7] }, legR_l: { rx: [-0.2] }, legL_u: { rx: [-0.55] }, legL_l: { rx: [-1.0] }, armR_u: { rx: [-0.4] }, armL_u: { rx: [0.4] } } }, { name: 'bend', freq: 0.2, joints: { armR_u: { rz: [-0.9] }, armR_l: { rx: [-1.5] }, legR_u: { rx: [-0.8] }, legR_l: { rx: [1.2] } } }],
  },
  {
    id: 'person-sculpt-dressed',
    era: 'modern',
    role: 'The sculpted person (src/modeling/personSculpt.ts) in casual clothes: a long-sleeved shirt, trousers and shoes as skinned garments. Same skeleton and clips. Built on demand.',
    get model() { return sculptDressedOnce(); },
    hot: { module: '/src/modeling/personSculpt.ts', make: 'sculptPerson' },
    get lowModel() { return sculptDressedOnce(); },
    clips: [{ name: 'idle', freq: 0.2, joints: {} }, { name: 'tpose', freq: 0.2, joints: { armR_u: { rz: [-1.33] }, armL_u: { rz: [1.33] } } }, { name: 'stride', freq: 0.2, joints: { legR_u: { rx: [0.7] }, legR_l: { rx: [-0.2] }, legL_u: { rx: [-0.55] }, legL_l: { rx: [-1.0] }, armR_u: { rx: [-0.4] }, armL_u: { rx: [0.4] } } }, { name: 'bend', freq: 0.2, joints: { armR_u: { rz: [-0.9] }, armR_l: { rx: [-1.5] }, legR_u: { rx: [-0.8] }, legR_l: { rx: [1.2] } } }],
  },
  {
    id: 'person-sculpt',
    era: 'modern',
    role: 'A SCULPTED person (stylised realistic man in boxer shorts, src/modeling/personSculpt.ts, reference tools/fixtures/person-ref.png): one blended distance-field body meshed with surface nets, smooth bone weights, parts per joint blended into their neighbours so the skin bends; the shared human skeleton and clips. Built on demand.',
    get model() { return sculptPersonOnce(); },
    hot: { module: '/src/modeling/personSculpt.ts', make: 'sculptPerson' },
    get lowModel() { return sculptPersonOnce(); },
    clips: [{ name: 'idle', freq: 0.2, joints: {} }, { name: 'tpose', freq: 0.2, joints: { armR_u: { rz: [-1.33] }, armL_u: { rz: [1.33] } } }, { name: 'stride', freq: 0.2, joints: { legR_u: { rx: [0.7] }, legR_l: { rx: [-0.2] }, legL_u: { rx: [-0.55] }, legL_l: { rx: [-1.0] }, armR_u: { rx: [-0.4] }, armL_u: { rx: [0.4] } } }, { name: 'bend', freq: 0.2, joints: { armR_u: { rz: [-0.9] }, armR_l: { rx: [-1.5] }, legR_u: { rx: [-0.8] }, legR_l: { rx: [1.2] } } }],
  },
  {
    id: 'lowpoly-defender',
    era: 'modern',
    role: 'Defender-style 4x4 (traced from a Series II reference sheet) in expedition trim, HIGH POLY (src/modeling/lowpolyDefender.ts, reference tools/fixtures/discovery-ref.png): one subdivided body with inset glass and boolean wheel wells, flared arches, winch bumper and bull bar, mud tyres with tread blocks, steel wheels, roof rack with gear, snorkel, rear spare. Real scale (tyre 0.84 m). Built on demand.',
    get model() { return defenderOnce(); },
    hot: { module: '/src/modeling/lowpolyDefender.ts', make: 'lowPolyDefender' },
    get lowModel() { return defenderOnce(); },
    clips: [],
  },
  {
    id: 'marksman-high',
    era: 'modern',
    role: 'The Marksman rifle, HIGH POLY (src/modeling/marksmanHigh.ts): the same measurements and joints as lowpoly-marksman, rebuilt with PolyMesh: bevelled receivers, M-LOK pockets cut by boolean, a fluted swept barrel, a lathed muzzle brake with cut ports, baked ambient occlusion and edge wear. Built on demand (the bake takes a couple of seconds).',
    get model() { return marksmanHiOnce(); },
    hot: { module: '/src/modeling/marksmanHigh.ts', make: 'marksmanHigh' },
    get lowModel() { return marksmanHiOnce(); },
    clips: [],
  },
  {
    id: 'lowpoly-marksman',
    era: 'modern',
    role: 'A modern bolt-action chassis rifle (M-LOK handguard, rail, muzzle brake, adjustable stock) traced from a reference sheet (tools/fixtures/marksman-ref.png). Origin at the grip, joints muzzle / bolt / mag / handguard / sight. A static prop.',
    model: MARKSMAN_LP,
    hot: { module: '/src/modeling/lowpolyMarksman.ts', make: 'lowPolyMarksman' },
    lowModel: MARKSMAN_LP,
    clips: [],
  },
  {
    id: 'lowpoly-rifle',
    era: 'modern',
    role: 'A worked example of a small held model: a bolt-action rifle, origin at the grip, joints muzzle / bolt / mag / handguard / sight, material kinds from part-name prefixes. A static prop; copy lowPolyRifle() to make a gun.',
    model: RIFLE_LP,
    hot: { module: '/src/modeling/lowpolyRifle.ts', make: 'lowPolyRifle' },
    lowModel: RIFLE_LP,
    clips: [],
  },
  {
    id: 'fps-arm-right',
    era: 'modern',
    role: 'FIRST-PERSON ARM (`fpsArm`, `src/modeling/fpsArms.ts`): the right arm from the elbow to the fingertips for a viewmodel, lying along +z with the back of the hand up: a rolled sleeve, bare forearm, a velcro wrist strap, a fabric glove with a leather palm and seams at every finger joint, and a hard knuckle guard. Its own 17-joint skeleton (forearm, wrist, index/middle/ring/pinky `_0` `_1` `_2`, thumb `_0` `_1` `_2`); the clips are finger poses (open, relaxed, grip, fist, point). The left arm is `fpsArm({ side: "left" })`.',
    get model() { return fpsArmOnce(); },
    get lowModel() { return fpsArmOnce(); },
    hot: { module: '/src/modeling/fpsArms.ts', make: 'fpsArm' },
    clips: fpsArmClips(),
  },
  {
    id: 'fps-arm-bare-right',
    era: 'modern',
    role: 'The first-person arm BARE (`fpsArm({ bare: true })`): one skin shell from the elbow to the fingertips with tendons on the back of the hand, knuckle bumps, joint wrinkles, veins, fine forearm hair and nails, on the same 17-joint skeleton and finger-pose clips as `fps-arm-right`.',
    get model() { return fpsBareOnce(); },
    get lowModel() { return fpsBareOnce(); },
    hot: { module: '/src/modeling/fpsArms.ts', make: 'fpsArm' },
    clips: fpsArmClips(),
  },
];

/** A unit or an extra model by id. */
export function findUnit(id: string): UnitSpec | undefined {
  return UNITS.find((u) => u.id === id) ?? EXTRA_MODELS.find((u) => u.id === id);
}

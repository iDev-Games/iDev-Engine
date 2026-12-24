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
const PERSON_LP = lowPolyPerson({ seed: 3 }), FIGURE_LP = lowPolyFigure(), MANNEQUIN_LP = lowPolyMannequin(), DEFENDER_LP = lowPolyDefender(), LEGIONARY_LP = lowPolyLegionary(), BRAWLER_LP = lowPolyBrawler(), HATCHBACK_LP = lowPolyHatchback(), TREE_LP = lowPolyTree(), RIFLE_LP = lowPolyRifle(), ARM_LP = lowPolyInfectedArm(), MARKSMAN_LP = lowPolyMarksman();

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
    id: 'lowpoly-defender',
    era: 'modern',
    role: 'Overlanding station wagon (Defender 110 style) built from placed vertices: slab body, flared arches, winch bumper, roof rack with boards and a light bar, snorkel, spare on the rear door, hinged doors and bonnet. A prop / vehicle body, no clips.',
    model: DEFENDER_LP,
    hot: { module: '/src/modeling/lowpolyDefender.ts', make: 'lowPolyDefender' },
    lowModel: DEFENDER_LP,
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
];

/** A unit or an extra model by id. */
export function findUnit(id: string): UnitSpec | undefined {
  return UNITS.find((u) => u.id === id) ?? EXTRA_MODELS.find((u) => u.id === id);
}

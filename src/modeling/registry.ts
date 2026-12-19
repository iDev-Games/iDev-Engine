import type { ClipDef } from '../animation/clips';
import { ARCHER, ARCHER_LOW, FOOTMAN, FOOTMAN_LOW, LEGIONARY, LEGIONARY_LOW, RIFLEMAN, RIFLEMAN_LOW } from './humanoid';
import type { ModelDef } from './model';
import { ARCHER_CLIPS, FOOTMAN_CLIPS, LEGIONARY_CLIPS, RIFLEMAN_CLIPS } from '../animation/clips';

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
}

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
];

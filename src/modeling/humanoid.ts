import { placeParts, type JointDef, type ModelDef, type Part, type Vec3 } from './model';

/**
 * One shared humanoid rig. Units are built on it by listing parts, so every unit (medieval or modern) can use
 * the same animation clips. 1 unit = one physics cell (~0.5 m): a soldier is ~4 units (2 m) tall.
 * Model space: +Y up, +Z forward (the way the soldier faces), the "L" side is -X.
 *
 * Every unit has TWO models on this rig: a detailed one (near the camera) and a cheap `_LOW` one (far away). The
 * crowd renderer picks per soldier by distance.
 */
export const HUMANOID_JOINTS: JointDef[] = [
  { name: 'pelvis', offset: [0, 1.75, 0] },                       // root, at hip height above the feet
  { name: 'spine', parent: 'pelvis', offset: [0, 0.2, 0] },
  { name: 'head', parent: 'spine', offset: [0, 1.15, 0] },
  { name: 'armL_u', parent: 'spine', offset: [-0.62, 1.0, 0] },   // shoulder
  { name: 'armL_l', parent: 'armL_u', offset: [0, -0.72, 0] },    // elbow
  { name: 'armR_u', parent: 'spine', offset: [0.62, 1.0, 0] },
  { name: 'armR_l', parent: 'armR_u', offset: [0, -0.72, 0] },
  { name: 'legL_u', parent: 'pelvis', offset: [-0.28, -0.1, 0] }, // hip
  { name: 'legL_l', parent: 'legL_u', offset: [0, -0.85, 0] },    // knee
  { name: 'legR_u', parent: 'pelvis', offset: [0.28, -0.1, 0] },
  { name: 'legR_l', parent: 'legR_u', offset: [0, -0.85, 0] },
  { name: 'weapon', parent: 'armR_l', offset: [0, -0.66, 0] },    // right hand
  { name: 'offhand', parent: 'armL_l', offset: [0, -0.6, 0] },    // left hand
];

/** The realistic human skeleton shared by every soldier (1.8 m tall; same joint names and hierarchy as HUMANOID_JOINTS so all clips apply). */
export const HUMAN_JOINTS: JointDef[] = [
  { name: 'pelvis', offset: [0, 1.9, 0] },                        // hip level above the soles
  { name: 'spine', parent: 'pelvis', offset: [0, 0.18, 0] },      // waist
  { name: 'head', parent: 'spine', offset: [0, 1.02, 0] },        // base of the skull
  { name: 'armL_u', parent: 'spine', offset: [-0.36, 0.87, 0] },  // shoulder
  { name: 'armL_l', parent: 'armL_u', offset: [0, -0.68, 0] },    // elbow
  { name: 'armR_u', parent: 'spine', offset: [0.36, 0.87, 0] },
  { name: 'armR_l', parent: 'armR_u', offset: [0, -0.68, 0] },
  { name: 'legL_u', parent: 'pelvis', offset: [-0.2, -0.1, 0] },  // hip
  { name: 'legL_l', parent: 'legL_u', offset: [0, -0.78, 0] },    // knee
  { name: 'legR_u', parent: 'pelvis', offset: [0.2, -0.1, 0] },
  { name: 'legR_l', parent: 'legR_u', offset: [0, -0.78, 0] },
  { name: 'weapon', parent: 'armR_l', offset: [0, -0.58, 0] },    // right hand
  { name: 'offhand', parent: 'armL_l', offset: [0, -0.54, 0] },   // left hand
];

const SKIN = 0xd2a07e;
const PI = Math.PI;

// ======================================================================================================
//  LOW detail (distance LOD): the original cheap faceted models, ~400 triangles.
// ======================================================================================================
// ======================================================================================================
//  REALISTIC HUMAN BASE. All four soldiers share the proportions of `HUMAN_JOINTS` (1.8 m tall = 3.6 cells, head ~0.15 of the
//  height, shoulder joints 0.36 m apart, hip joint at half height, knee at 0.28). The helpers below author the parts every
//  human needs (legs, arms, face) in that skeleton; each unit adds its own clothing, armour and weapons.
//  Check any change with: npm run ai -- inspect --unit <id>   (proportion flags + 12-view contact sheet).
// ======================================================================================================

/** Face, neck and bare head (no hair), in the head joint's frame (joint = base of the skull, crown at y = 0.47). */
function humanFace(): Part[] {
  return [
    { name: 'neck', shape: 'capsule', size: [0.17, 0.36, 0.17], pos: [0, 0.1, 0], joint: 'head', color: SKIN, rough: 0.55 },
    { name: 'face', shape: 'sphere', size: [0.3, 0.42, 0.34], pos: [0, 0.24, 0.02], joint: 'head', color: SKIN, rough: 0.55, segments: 14 },
    { name: 'nose', shape: 'box', size: [0.045, 0.09, 0.05], pos: [0, 0.2, 0.17], joint: 'head', color: SKIN, rough: 0.55 },
    { name: 'eyeL', shape: 'sphere', size: [0.05, 0.03, 0.025], segments: 6, pos: [-0.075, 0.27, 0.165], joint: 'head', mirrorTo: 'head', color: 0x1c140e, rough: 0.3 },
    { name: 'browL', shape: 'box', size: [0.1, 0.02, 0.03], pos: [-0.075, 0.305, 0.165], rot: [0, 0, 0.12], joint: 'head', mirrorTo: 'head', color: 0x3a2a1c, rough: 0.8 },
    { name: 'mouth', shape: 'box', size: [0.09, 0.016, 0.02], pos: [0, 0.1, 0.135], joint: 'head', color: 0x7a3b30, rough: 0.6 },
  ];
}

/** Legs and boots, mirrored left/right. `cloth` is the trouser / hose colour and pattern. */
function humanLegs(c: { cloth: number; pattern: Part['pattern']; boot: number; greave?: boolean; kneePad?: boolean }): Part[] {
  const out: Part[] = [
    { name: 'thigh', shape: 'capsule', size: [0.36, 0.94, 0.38], pos: [0, -0.4, 0], joint: 'legL_u', mirrorTo: 'legR_u', color: c.cloth, pattern: c.pattern, rough: 0.85 },
    { name: 'shin', shape: 'capsule', size: [0.25, 0.98, 0.27], pos: [0, -0.46, 0], joint: 'legL_l', mirrorTo: 'legR_l', color: c.cloth, pattern: c.pattern, rough: 0.85 },
    { name: 'bootShaft', shape: 'frustum', size: [0.27, 0.44, 0.31], pos: [0, -0.72, 0], joint: 'legL_l', mirrorTo: 'legR_l', color: c.boot, pattern: 'leather', rough: 0.6 },
    { name: 'bootToe', shape: 'sphere', size: [0.28, 0.17, 0.52], pos: [0, -0.93, 0.1], joint: 'legL_l', mirrorTo: 'legR_l', color: c.boot, pattern: 'leather', rough: 0.6 },
    { name: 'bootSole', shape: 'box', size: [0.29, 0.05, 0.6], pos: [0, -0.995, 0.1], joint: 'legL_l', mirrorTo: 'legR_l', color: 0x15110d, rough: 0.9 },
  ];
  if (c.greave) {
    out.push({ name: 'kneeCop', shape: 'sphere', size: [0.29, 0.25, 0.28], pos: [0, 0.02, 0.07], joint: 'legL_l', mirrorTo: 'legR_l', color: 0xa9b0b8, metal: 0.9, rough: 0.35 });
    out.push({ name: 'greave', shape: 'frustum', size: [0.25, 0.62, 0.3], pos: [0, -0.4, 0.02], joint: 'legL_l', mirrorTo: 'legR_l', color: 0x9aa2ab, metal: 0.9, rough: 0.38 });
  }
  if (c.kneePad) out.push({ name: 'kneePad', shape: 'box', size: [0.25, 0.2, 0.1], pos: [0, 0.02, 0.15], joint: 'legL_l', mirrorTo: 'legR_l', color: 0x23251c, pattern: 'cloth', rough: 0.9 });
  return out;
}

/** Arms with a sleeve colour/pattern and a hand colour (glove or skin). Elbow at -0.68, hand joint at -0.54..-0.58 below it. */
function humanArms(c: { sleeve: number; pattern: Part['pattern']; hand: number; handPattern?: Part['pattern']; forearm?: number; forearmMetal?: number; forearmPattern?: Part['pattern'] }): Part[] {
  return [
    { name: 'upperArm', shape: 'capsule', size: [0.26, 0.8, 0.26], pos: [0, -0.34, 0], joint: 'armL_u', mirrorTo: 'armR_u', color: c.sleeve, pattern: c.pattern, rough: 0.9 },
    { name: 'foreArm', shape: 'capsule', size: [0.2, 0.7, 0.2], pos: [0, -0.28, 0], joint: 'armL_l', mirrorTo: 'armR_l', color: c.forearm ?? c.sleeve, pattern: c.forearmPattern ?? c.pattern, metal: c.forearmMetal, rough: c.forearmMetal ? 0.4 : 0.9 },
    { name: 'hand', shape: 'sphere', size: [0.18, 0.25, 0.16], pos: [0, -0.56, 0], joint: 'armL_l', mirrorTo: 'armR_l', color: c.hand, pattern: c.handPattern, rough: 0.6 },
  ];
}

/** Cheap distance model on the human skeleton (a few boxes). */
function humanLow(c: { torso: number; teamTorso?: boolean; sleeve: number; teamSleeve?: boolean; forearm: number; pants: number; boots: number }): Part[] {
  return [
    { name: 'torso', shape: 'box', size: [0.74, 1.0, 0.46], pos: [0, 0.4, 0], joint: 'spine', color: c.torso, team: c.teamTorso },
    { name: 'hips', shape: 'box', size: [0.68, 0.4, 0.44], pos: [0, 0, 0], joint: 'pelvis', color: c.pants },
    { name: 'head', shape: 'sphere', size: [0.3, 0.42, 0.34], pos: [0, 0.26, 0], joint: 'head', color: SKIN, segments: 6 },
    { name: 'upperArm', shape: 'box', size: [0.26, 0.74, 0.26], pos: [0, -0.32, 0], joint: 'armL_u', mirrorTo: 'armR_u', color: c.sleeve, team: c.teamSleeve },
    { name: 'foreArm', shape: 'box', size: [0.2, 0.62, 0.2], pos: [0, -0.28, 0], joint: 'armL_l', mirrorTo: 'armR_l', color: c.forearm },
    { name: 'thigh', shape: 'box', size: [0.3, 0.88, 0.32], pos: [0, -0.4, 0], joint: 'legL_u', mirrorTo: 'legR_u', color: c.pants },
    { name: 'shin', shape: 'box', size: [0.24, 0.92, 0.26], pos: [0, -0.46, 0], joint: 'legL_l', mirrorTo: 'legR_l', color: c.pants },
    { name: 'boot', shape: 'box', size: [0.26, 0.1, 0.52], pos: [0, -0.96, 0.1], joint: 'legL_l', mirrorTo: 'legR_l', color: c.boots },
  ];
}

const STEEL_H = 0xa9b0b8;      // helmets, plate
const MAILC = 0x8d939b;
const BRASS_H = 0xc2a24a;

// ---------------------------------------------------------------------------------------------------- FOOTMAN
export const FOOTMAN_LOW: ModelDef = {
  name: 'footman_low',
  joints: HUMAN_JOINTS,
  parts: [
    ...humanLow({ torso: 0xb03030, teamTorso: true, sleeve: 0x8a929c, forearm: 0x8a929c, pants: 0x3d3a46, boots: 0x2a2118 }),
    { name: 'helmet', shape: 'cylinder', size: [0.44, 0.3, 0.44], pos: [0, 0.4, 0], joint: 'head', color: 0xa4adb7, segments: 6, metal: 0.8, rough: 0.4 },
    { name: 'blade', shape: 'box', size: [0.08, 1.4, 0.03], pos: [0, 0.9, 0], joint: 'weapon', color: 0xd3d9e0, metal: 1, rough: 0.2 },
    { name: 'shield', shape: 'box', size: [0.06, 1.3, 0.8], pos: [-0.2, 0, 0.05], joint: 'offhand', color: 0xb03030, team: true },
  ],
};

/** Medieval man-at-arms: mail hauberk, tabard in team colours, steel helm with nasal, arming sword, painted kite-ish shield, cloak. */
export const FOOTMAN: ModelDef = {
  name: 'footman',
  joints: HUMAN_JOINTS,
  parts: [
    ...humanLegs({ cloth: 0x3a3640, pattern: 'cloth', boot: 0x35261a, greave: true }),
    ...humanFace(),
    ...humanArms({ sleeve: MAILC, pattern: 'mail', hand: 0x2f2218, handPattern: 'leather', forearm: 0x9aa2ab, forearmMetal: 0.85, forearmPattern: 'none' }),
    // hips, mail skirt (a lathe), tabard skirts
    { name: 'hips', shape: 'sphere', size: [0.76, 0.42, 0.52], pos: [0, 0.04, 0], joint: 'pelvis', color: 0x3a3640, pattern: 'cloth', rough: 0.85 },
    { name: 'mailSkirt', shape: 'lathe', profile: [[0.33, 0.1], [0.38, -0.08], [0.43, -0.42]], size: [1, 1, 0.8], segments: 16, pos: [0, 0, 0], joint: 'pelvis', color: MAILC, pattern: 'mail', metal: 0.8, rough: 0.5 },
    { name: 'tabardSkirtFront', shape: 'box', size: [0.5, 0.74, 0.03], pos: [0, -0.3, 0.37], joint: 'pelvis', color: 0xb03030, team: true, pattern: 'cloth', rough: 0.9 },
    { name: 'tabardSkirtBack', shape: 'box', size: [0.5, 0.74, 0.03], pos: [0, -0.3, -0.37], joint: 'pelvis', color: 0xb03030, team: true, pattern: 'cloth', rough: 0.9 },
    { name: 'belt', shape: 'box', size: [0.74, 0.12, 0.5], pos: [0, -0.04, 0], joint: 'spine', color: 0x3b2a1c, pattern: 'leather', rough: 0.6 },
    { name: 'buckle', shape: 'box', size: [0.1, 0.1, 0.04], pos: [0, -0.04, 0.265], joint: 'spine', color: BRASS_H, metal: 0.9, rough: 0.3 },
    // torso: mail hauberk under a team-colour tabard, cloak behind
    { name: 'chest', shape: 'sphere', size: [0.74, 1.04, 0.5], pos: [0, 0.4, 0], joint: 'spine', color: MAILC, pattern: 'mail', metal: 0.8, rough: 0.5, segments: 12 },
    { name: 'tabardFront', shape: 'box', size: [0.56, 0.86, 0.03], pos: [0, 0.42, 0.265], joint: 'spine', color: 0xb03030, team: true, pattern: 'cloth', rough: 0.9 },
    { name: 'tabardBack', shape: 'box', size: [0.56, 0.86, 0.03], pos: [0, 0.42, -0.265], joint: 'spine', color: 0xb03030, team: true, pattern: 'cloth', rough: 0.9 },
    { name: 'cloak', shape: 'box', size: [0.66, 1.5, 0.04], pos: [0, 0.3, -0.32], joint: 'spine', color: 0x5a2420, pattern: 'cloth', rough: 0.95 },
    { name: 'pauldron', shape: 'sphere', size: [0.34, 0.2, 0.36], pos: [0, 0.04, 0], joint: 'armL_u', mirrorTo: 'armR_u', color: STEEL_H, metal: 0.9, rough: 0.35, segments: 10 },
    // head: mail coif, steel helm with brim and nasal
    { name: 'coif', shape: 'frustum', size: [0.3, 0.3, 0.42], pos: [0, 0.2, -0.01], joint: 'head', color: MAILC, pattern: 'mail', metal: 0.8, rough: 0.5, segments: 12 },
    { name: 'helmDome', shape: 'sphere', size: [0.4, 0.3, 0.44], pos: [0, 0.41, -0.02], joint: 'head', color: STEEL_H, metal: 0.9, rough: 0.32, segments: 12 },
    { name: 'helmBrim', shape: 'frustum', size: [0.4, 0.035, 0.5], pos: [0, 0.31, -0.01], joint: 'head', color: STEEL_H, metal: 0.9, rough: 0.35, segments: 12 },
    { name: 'nasal', shape: 'box', size: [0.035, 0.22, 0.03], pos: [0, 0.2, 0.2], joint: 'head', color: STEEL_H, metal: 0.9, rough: 0.35 },
    // arming sword in the right hand (blade points up from the fist)
    { name: 'grip', shape: 'capsule', size: [0.08, 0.3, 0.08], pos: [0, 0, 0], joint: 'weapon', color: 0x2a1c12, pattern: 'leather', rough: 0.6 },
    { name: 'pommel', shape: 'sphere', size: [0.12, 0.12, 0.12], pos: [0, -0.17, 0], joint: 'weapon', color: BRASS_H, metal: 0.9, rough: 0.3 },
    { name: 'crossguard', shape: 'box', size: [0.42, 0.06, 0.09], pos: [0, 0.19, 0], joint: 'weapon', color: BRASS_H, metal: 0.9, rough: 0.3 },
    { name: 'blade', shape: 'box', size: [0.1, 1.45, 0.025], pos: [0, 0.94, 0], joint: 'weapon', color: 0xdfe4ea, metal: 1, rough: 0.16 },
    { name: 'fuller', shape: 'box', size: [0.03, 1.1, 0.03], pos: [0, 0.88, 0], joint: 'weapon', color: 0x8b9199, metal: 1, rough: 0.3 },
    // painted wooden shield with steel rim and boss on the left forearm
    { name: 'shieldBoard', shape: 'box', size: [0.07, 1.3, 0.8], pos: [-0.2, 0.02, 0.05], joint: 'offhand', color: 0xb03030, team: true, pattern: 'wood', rough: 0.7 },
    { name: 'shieldRimTop', shape: 'box', size: [0.1, 0.05, 0.86], pos: [-0.2, 0.66, 0.05], joint: 'offhand', color: 0x9aa2ab, metal: 0.9, rough: 0.4 },
    { name: 'shieldRimBottom', shape: 'box', size: [0.1, 0.05, 0.86], pos: [-0.2, -0.62, 0.05], joint: 'offhand', color: 0x9aa2ab, metal: 0.9, rough: 0.4 },
    { name: 'shieldRimFront', shape: 'box', size: [0.1, 1.35, 0.05], pos: [-0.2, 0.02, 0.46], joint: 'offhand', color: 0x9aa2ab, metal: 0.9, rough: 0.4 },
    { name: 'shieldRimBack', shape: 'box', size: [0.1, 1.35, 0.05], pos: [-0.2, 0.02, -0.36], joint: 'offhand', color: 0x9aa2ab, metal: 0.9, rough: 0.4 },
    { name: 'shieldBoss', shape: 'sphere', size: [0.16, 0.22, 0.22], pos: [-0.26, 0.02, 0.05], joint: 'offhand', color: 0xb4bbc3, metal: 0.95, rough: 0.3, segments: 10 },
  ],
};

// ---------------------------------------------------------------------------------------------------- RIFLEMAN
export const RIFLEMAN_LOW: ModelDef = {
  name: 'rifleman_low',
  joints: HUMAN_JOINTS,
  parts: [
    ...humanLow({ torso: 0x59683a, sleeve: 0x59683a, forearm: 0x59683a, pants: 0x4f5c34, boots: 0x1d1d1d }),
    { name: 'vest', shape: 'box', size: [0.78, 0.6, 0.5], pos: [0, 0.45, 0.02], joint: 'spine', color: 0x3a4328 },
    { name: 'pack', shape: 'box', size: [0.56, 0.7, 0.3], pos: [0, 0.42, -0.36], joint: 'spine', color: 0x453f2c },
    { name: 'helmet', shape: 'sphere', size: [0.44, 0.36, 0.5], pos: [0, 0.4, -0.02], joint: 'head', color: 0x46522c, segments: 6 },
    { name: 'armband', shape: 'box', size: [0.28, 0.14, 0.28], pos: [0, -0.1, 0], joint: 'armL_u', mirrorTo: 'armR_u', color: 0xb03030, team: true },
    { name: 'rifleBody', shape: 'box', size: [0.09, 0.13, 1.2], pos: [0, 0.04, 0.5], joint: 'weapon', color: 0x25272b },
  ],
};

/** Modern rifleman: camo uniform, plate carrier with pouches, pack, camo-covered helmet with NVG mount, assault rifle. */
export const RIFLEMAN: ModelDef = {
  name: 'rifleman',
  joints: HUMAN_JOINTS,
  parts: [
    ...humanLegs({ cloth: 0x5b6a3b, pattern: 'camo', boot: 0x1d1a16, kneePad: true }),
    ...humanFace(),
    ...humanArms({ sleeve: 0x5b6a3b, pattern: 'camo', hand: 0x1c1c1c, handPattern: 'leather' }),
    { name: 'hips', shape: 'sphere', size: [0.76, 0.42, 0.52], pos: [0, 0.04, 0], joint: 'pelvis', color: 0x5b6a3b, pattern: 'camo', rough: 0.88 },
    { name: 'belt', shape: 'box', size: [0.74, 0.12, 0.5], pos: [0, -0.04, 0], joint: 'spine', color: 0x2c2f22, pattern: 'cloth', rough: 0.85 },
    { name: 'holster', shape: 'box', size: [0.1, 0.3, 0.18], pos: [0.38, -0.12, 0.05], joint: 'spine', color: 0x1f2118, pattern: 'cloth', rough: 0.85 },
    // torso: camo shirt, plate carrier, pouches, radio, pack
    { name: 'chest', shape: 'sphere', size: [0.72, 1.02, 0.48], pos: [0, 0.4, 0], joint: 'spine', color: 0x5b6a3b, pattern: 'camo', rough: 0.88, segments: 12 },
    { name: 'plateCarrier', shape: 'box', size: [0.7, 0.68, 0.44], pos: [0, 0.46, 0.0], joint: 'spine', color: 0x3c4230, pattern: 'cloth', rough: 0.88 },
    { name: 'pouchL', shape: 'box', size: [0.17, 0.22, 0.09], pos: [-0.2, 0.24, 0.245], joint: 'spine', color: 0x2f3326, pattern: 'cloth', rough: 0.9 },
    { name: 'pouchM', shape: 'box', size: [0.17, 0.22, 0.09], pos: [0, 0.24, 0.245], joint: 'spine', color: 0x2f3326, pattern: 'cloth', rough: 0.9 },
    { name: 'pouchR', shape: 'box', size: [0.17, 0.22, 0.09], pos: [0.2, 0.24, 0.245], joint: 'spine', color: 0x2f3326, pattern: 'cloth', rough: 0.9 },
    { name: 'radio', shape: 'box', size: [0.11, 0.24, 0.08], pos: [-0.26, 0.66, 0.245], joint: 'spine', color: 0x1b1c1e, rough: 0.5, metal: 0.4 },
    { name: 'pack', shape: 'box', size: [0.56, 0.7, 0.3], pos: [0, 0.44, -0.36], joint: 'spine', color: 0x4a4531, pattern: 'cloth', rough: 0.9 },
    { name: 'bedroll', shape: 'cylinder', size: [0.17, 0.6, 0.17], pos: [0, 0.86, -0.36], rot: [0, 0, PI / 2], joint: 'spine', color: 0x3b3a2a, pattern: 'cloth', rough: 0.9, smooth: true },
    { name: 'teamPatch', shape: 'box', size: [0.04, 0.16, 0.16], pos: [-0.14, -0.12, 0], joint: 'armL_u', color: 0xb03030, team: true, pattern: 'cloth', rough: 0.9 },
    // head: goggles, camo-covered helmet, team band, NVG mount
    { name: 'goggles', shape: 'box', size: [0.32, 0.08, 0.07], pos: [0, 0.31, 0.155], joint: 'head', color: 0x101214, rough: 0.12, metal: 0.3 },
    { name: 'helmet', shape: 'sphere', size: [0.42, 0.36, 0.5], pos: [0, 0.4, -0.02], joint: 'head', color: 0x5b6a3b, pattern: 'camo', rough: 0.85, segments: 12 },
    { name: 'helmetRim', shape: 'frustum', size: [0.43, 0.05, 0.5], pos: [0, 0.29, -0.02], joint: 'head', color: 0x3c4230, pattern: 'cloth', rough: 0.9, segments: 12 },
    { name: 'helmetBand', shape: 'frustum', size: [0.43, 0.06, 0.46], pos: [0, 0.36, -0.02], joint: 'head', color: 0xb03030, team: true, rough: 0.85, segments: 12 },
    { name: 'nvgMount', shape: 'box', size: [0.11, 0.09, 0.09], pos: [0, 0.5, 0.2], joint: 'head', color: 0x1b1c1e, metal: 0.5, rough: 0.5 },
    // assault rifle (muzzle towards +Z from the right hand)
    { name: 'receiver', shape: 'box', size: [0.1, 0.17, 0.52], pos: [0, 0.04, 0.26], joint: 'weapon', color: 0x202226, metal: 0.6, rough: 0.45 },
    { name: 'handguard', shape: 'box', size: [0.11, 0.12, 0.46], pos: [0, 0.02, 0.74], joint: 'weapon', color: 0x2a2c30, metal: 0.4, rough: 0.55 },
    { name: 'barrel', shape: 'capsule', size: [0.045, 0.5, 0.045], pos: [0, 0.055, 1.18], rot: [PI / 2, 0, 0], joint: 'weapon', color: 0x15161a, metal: 0.85, rough: 0.35 },
    { name: 'muzzle', shape: 'cylinder', size: [0.08, 0.14, 0.08], pos: [0, 0.055, 1.44], rot: [PI / 2, 0, 0], joint: 'weapon', color: 0x101114, metal: 0.8, rough: 0.4, smooth: true },
    { name: 'stock', shape: 'box', size: [0.09, 0.2, 0.4], pos: [0, -0.015, -0.22], joint: 'weapon', color: 0x2a2c30, metal: 0.2, rough: 0.7 },
    { name: 'grip', shape: 'box', size: [0.08, 0.24, 0.1], pos: [0, -0.16, 0.06], rot: [0.3, 0, 0], joint: 'weapon', color: 0x2a2c30, rough: 0.7 },
    { name: 'magazine', shape: 'box', size: [0.08, 0.3, 0.12], pos: [0, -0.19, 0.4], rot: [-0.18, 0, 0], joint: 'weapon', color: 0x1d1e21, metal: 0.4, rough: 0.5 },
    { name: 'opticBody', shape: 'box', size: [0.1, 0.11, 0.27], pos: [0, 0.21, 0.36], joint: 'weapon', color: 0x15161a, metal: 0.6, rough: 0.35 },
    { name: 'opticLens', shape: 'sphere', size: [0.08, 0.08, 0.04], pos: [0, 0.21, 0.51], joint: 'weapon', color: 0x203040, metal: 0.2, rough: 0.05 },
  ],
};

// ---------------------------------------------------------------------------------------------------- ARCHER
export const ARCHER_LOW: ModelDef = {
  name: 'archer_low',
  joints: HUMAN_JOINTS,
  parts: [
    ...humanLow({ torso: 0x8a6f4a, sleeve: 0x8a6f4a, forearm: 0x6b5236, pants: 0x4a4034, boots: 0x2a2118 }),
    { name: 'hood', shape: 'sphere', size: [0.44, 0.4, 0.5], pos: [0, 0.38, -0.03], joint: 'head', color: 0xb03030, team: true, segments: 6 },
    { name: 'sash', shape: 'box', size: [0.74, 0.14, 0.48], pos: [0, 0.2, 0], joint: 'spine', color: 0xb03030, team: true },
    { name: 'quiver', shape: 'box', size: [0.18, 0.7, 0.18], pos: [0.2, 0.6, -0.32], joint: 'spine', color: 0x4a3524 },
    { name: 'bow', shape: 'box', size: [0.06, 0.08, 2.0], pos: [0, -0.1, 0], joint: 'offhand', color: 0x6b4a2a },
  ],
};

/** Medieval archer. The bow is held along the offhand joint's Z axis (vertical when the left arm points forward). */
export const ARCHER: ModelDef = {
  name: 'archer',
  joints: HUMAN_JOINTS,
  parts: [
    ...humanLegs({ cloth: 0x4a4034, pattern: 'cloth', boot: 0x3a2a1a }),
    ...humanFace(),
    ...humanArms({ sleeve: 0x8a6f4a, pattern: 'cloth', hand: 0x2f2218, handPattern: 'leather' }),
    { name: 'hips', shape: 'sphere', size: [0.76, 0.42, 0.52], pos: [0, 0.04, 0], joint: 'pelvis', color: 0x4a4034, pattern: 'cloth', rough: 0.9 },
    { name: 'gambesonSkirt', shape: 'lathe', profile: [[0.32, 0.1], [0.37, -0.06], [0.41, -0.36]], size: [1, 1, 0.8], segments: 14, pos: [0, 0, 0], joint: 'pelvis', color: 0x8a6f4a, pattern: 'cloth', rough: 0.95 },
    { name: 'belt', shape: 'box', size: [0.74, 0.12, 0.5], pos: [0, -0.04, 0], joint: 'spine', color: 0x3b2a1c, pattern: 'leather', rough: 0.6 },
    { name: 'buckle', shape: 'box', size: [0.1, 0.1, 0.04], pos: [0, -0.04, 0.265], joint: 'spine', color: BRASS_H, metal: 0.9, rough: 0.3 },
    { name: 'chest', shape: 'sphere', size: [0.74, 1.04, 0.5], pos: [0, 0.4, 0], joint: 'spine', color: 0x8a6f4a, pattern: 'cloth', rough: 0.95, segments: 12 },
    { name: 'jerkin', shape: 'box', size: [0.62, 0.78, 0.43], pos: [0, 0.44, 0], joint: 'spine', color: 0x5a4028, pattern: 'leather', rough: 0.7 },
    { name: 'sash', shape: 'box', size: [0.74, 0.12, 0.5], pos: [0, 0.22, 0], rot: [0, 0, 0.5], joint: 'spine', color: 0xb03030, team: true, pattern: 'cloth', rough: 0.9 },
    // quiver with fletched arrows on the back
    { name: 'quiver', shape: 'cylinder', size: [0.17, 0.7, 0.17], pos: [0.2, 0.62, -0.33], rot: [0, 0, -0.25], joint: 'spine', color: 0x4a3524, pattern: 'leather', rough: 0.7, smooth: true },
    { name: 'fletching', shape: 'box', size: [0.13, 0.16, 0.1], pos: [0.26, 1.0, -0.33], joint: 'spine', color: 0xe8e0cc, rough: 0.9 },
    { name: 'strap', shape: 'box', size: [0.06, 1.0, 0.5], pos: [0, 0.42, 0], rot: [0, 0, 0.62], joint: 'spine', color: 0x2f2218, pattern: 'leather', rough: 0.6 },
    { name: 'bracer', shape: 'cylinder', size: [0.23, 0.3, 0.23], pos: [0, -0.4, 0], joint: 'armL_l', mirrorTo: 'armR_l', color: 0x3b2a1c, pattern: 'leather', rough: 0.6, smooth: true },
    // team-colour hood
    { name: 'hood', shape: 'sphere', size: [0.38, 0.3, 0.46], pos: [0, 0.43, -0.05], joint: 'head', color: 0xb03030, team: true, pattern: 'cloth', rough: 0.92, segments: 12 },
    { name: 'hoodCowl', shape: 'frustum', size: [0.26, 0.16, 0.36], pos: [0, 0.0, -0.03], joint: 'head', color: 0xb03030, team: true, pattern: 'cloth', rough: 0.92, segments: 12 },
    // longbow: grip, two limbs, string, nocked arrow (in the left hand; Z axis = bow's long axis)
    { name: 'bowGrip', shape: 'cylinder', size: [0.08, 0.22, 0.08], pos: [0, 0, 0], rot: [PI / 2, 0, 0], joint: 'offhand', color: 0x2a1c12, pattern: 'leather', rough: 0.6, smooth: true },
    { name: 'bowLimbU', shape: 'capsule', size: [0.06, 0.95, 0.06], pos: [0, -0.08, 0.58], rot: [PI / 2 + 0.2, 0, 0], joint: 'offhand', color: 0x6b4a2a, pattern: 'wood', rough: 0.55 },
    { name: 'bowLimbL', shape: 'capsule', size: [0.06, 0.95, 0.06], pos: [0, -0.08, -0.58], rot: [PI / 2 - 0.2, 0, 0], joint: 'offhand', color: 0x6b4a2a, pattern: 'wood', rough: 0.55 },
    { name: 'bowString', shape: 'box', size: [0.012, 0.012, 2.0], pos: [0, 0.1, 0], joint: 'offhand', color: 0xe8e0cc, rough: 0.9 },
    { name: 'arrowShaft', shape: 'cylinder', size: [0.025, 1.3, 0.025], pos: [0, -0.3, 0], joint: 'offhand', color: 0x9a7b4f, pattern: 'wood', rough: 0.6, smooth: true },
    { name: 'arrowHead', shape: 'cone', size: [0.06, 0.16, 0.06], pos: [0, -1.0, 0], rot: [PI, 0, 0], joint: 'offhand', color: 0xb4bbc3, metal: 0.9, rough: 0.3 },
  ],
};

// ======================================================================================================
//  LEGIONARY (ancient / Roman): built from a reference photo (docs/ref, turnaround: Imperial Gallic helmet with brow band,
//  flared neck guard and cheek plates; lorica segmentata of overlapping bands + shoulder plate stacks; red tunic and scarf;
//  studded leather apron on the belt; gladius on the right hip; curved scutum with winged emblem; pilum; caligae).
//  It has its OWN skeleton (same joint names and hierarchy as the other humanoids, so the animation clips still apply)
//  with real human proportions, checked with `idev.mjs inspect`: 1.8 m tall (3.6 cells), head ~1/7 of the height,
//  shoulder joints 0.36 m apart, hip joint at half the height, knees at 0.28.
// ======================================================================================================
const BRASS = 0xb8964a;
const STEEL = 0xaeb4ba;
const LEATHER = 0x6b4426;
const RED = 0xb03030; // team-tinted

/** Alias kept for 0.1.x code: the legionary was the first unit on the realistic skeleton. */
export const LEGIONARY_JOINTS = HUMAN_JOINTS;

/** Overlapping steel bands of the cuirass as ONE lathe: each band flares at its lower lip and tucks under the next. */
function loricaProfile(): [number, number][] {
  const out: [number, number][] = [];
  const top = 0.92, bottom = -0.1, bands = 8;
  const h = (top - bottom) / bands;
  const r = (y: number) => 0.31 + 0.055 * ((y - bottom) / (top - bottom));   // wider at the chest, narrower at the waist
  for (let i = 0; i < bands; i++) {
    const y0 = top - i * h, y1 = y0 - h;
    out.push([r(y0) - 0.008, y0], [r(y0) + 0.002, y0 - 0.008], [r(y1) + 0.008, y1 + 0.02], [r(y1) + 0.032, y1 + 0.003]);
  }
  out.push([r(bottom) + 0.008, bottom - 0.008]);
  return out;
}

/** The scutum and everything on it, authored in its own frame (x = width along the curve, y = height, +z = outwards). */
function scutumParts(): Part[] {
  const W = 1.05, H = 1.9, T = 0.06, bend = 1.3, R = W / bend;
  const surf = (x: number) => -(R - Math.sqrt(R * R - x * x));   // how far the curved face drops away from the centre line
  const gold = (name: string, shape: Part['shape'], size: Vec3, pos: Vec3, rot?: Vec3): Part =>
    ({ name, shape, size, pos, rot, joint: 'offhand', color: 0xc9a23a, metal: 0.85, rough: 0.38 });
  const parts: Part[] = [
    { name: 'scutumBoard', shape: 'arc', size: [W, H, T], bend, joint: 'offhand', color: RED, team: true, pattern: 'wood', rough: 0.6 },
    { name: 'rimTop', shape: 'arc', size: [W + 0.02, 0.05, T + 0.03], bend, pos: [0, H / 2 - 0.02, 0], joint: 'offhand', color: BRASS, metal: 0.85, rough: 0.4 },
    { name: 'rimBottom', shape: 'arc', size: [W + 0.02, 0.05, T + 0.03], bend, pos: [0, -H / 2 + 0.02, 0], joint: 'offhand', color: BRASS, metal: 0.85, rough: 0.4 },
  ];
  for (const s of [-1, 1]) {
    const x = s * R * Math.sin(bend / 2), z = surf(x);
    parts.push({ name: s < 0 ? 'rimLeft' : 'rimRight', shape: 'box', size: [0.045, H, T + 0.03], pos: [x, 0, z], rot: [0, s * (bend / 2), 0], joint: 'offhand', color: BRASS, metal: 0.85, rough: 0.4 });
  }
  const zf = T / 2 + 0.01;                                       // decorations sit just proud of the face
  parts.push({ name: 'boss', shape: 'lathe', profile: [[0, 0.11], [0.085, 0.1], [0.15, 0.065], [0.19, 0.0]], size: [1, 1, 1], segments: 14,
    rot: [Math.PI / 2, 0, 0], pos: [0, 0, zf], joint: 'offhand', color: 0xd1ac45, metal: 0.95, rough: 0.28 });
  parts.push(gold('bossRing', 'cylinder', [0.42, 0.02, 0.42], [0, 0, zf + 0.004], [Math.PI / 2, 0, 0]));
  parts[parts.length - 1].segments = 16;
  parts.push(gold('plateBand', 'box', [0.2, 0.06, 0.02], [0, 0, zf + 0.035]));
  // Wings: three feather-ellipsoids fanned out on each side of the boss.
  for (const s of [-1, 1]) for (let k = 0; k < 3; k++) {
    const up = (k - 1);
    const x = s * (0.2 + 0.06 * (1 - Math.abs(up) * 0.3));
    parts.push(gold(`wing${s}_${k}`, 'sphere', [0.3 - 0.03 * Math.abs(up), 0.075, 0.025], [x + s * 0.05, up * 0.14, surf(x) + zf], [0, 0, s * (0.42 * up + 0.12)]));
  }
  // Lightning bolts above and below the boss: a straight shaft with short zig-zag barbs.
  for (const s of [-1, 1]) {
    parts.push(gold(`bolt${s}`, 'box', [0.026, 0.46, 0.02], [0, s * 0.5, zf + 0.008]));
    for (const d of [-1, 1]) parts.push(gold(`barb${s}${d}`, 'box', [0.026, 0.22, 0.02], [d * 0.09, s * 0.55, zf + 0.008], [0, 0, -d * s * 0.7]));
    parts.push(gold(`boltTip${s}`, 'cone', [0.06, 0.12, 0.06], [0, s * 0.78, zf + 0.008], [0, 0, s > 0 ? 0 : Math.PI]));
  }
  return parts;
}

export const LEGIONARY: ModelDef = (() => {
  const parts: Part[] = [];
  // Bare legs and hobnailed sandals (caligae): sole, instep straps, ankle lacing.
  parts.push(
    { name: 'thigh', shape: 'capsule', size: [0.36, 0.94, 0.38], pos: [0, -0.4, 0], joint: 'legL_u', mirrorTo: 'legR_u', color: SKIN, rough: 0.55 },
    { name: 'shin', shape: 'capsule', size: [0.25, 0.98, 0.27], pos: [0, -0.46, 0], joint: 'legL_l', mirrorTo: 'legR_l', color: SKIN, rough: 0.55 },
    { name: 'calf', shape: 'sphere', size: [0.29, 0.5, 0.3], pos: [0, -0.24, -0.04], joint: 'legL_l', mirrorTo: 'legR_l', color: SKIN, rough: 0.55 },
    { name: 'kneecap', shape: 'sphere', size: [0.25, 0.24, 0.24], pos: [0, 0.02, 0.07], joint: 'legL_l', mirrorTo: 'legR_l', color: SKIN, rough: 0.55 },
    { name: 'foot', shape: 'sphere', size: [0.25, 0.15, 0.5], pos: [0, -0.94, 0.1], joint: 'legL_l', mirrorTo: 'legR_l', color: SKIN, rough: 0.55 },
    { name: 'sole', shape: 'box', size: [0.28, 0.05, 0.58], pos: [0, -0.995, 0.1], joint: 'legL_l', mirrorTo: 'legR_l', color: 0x4a3020, pattern: 'leather', rough: 0.85 },
    { name: 'ankleStrap', shape: 'frustum', size: [0.27, 0.08, 0.29], pos: [0, -0.82, 0], joint: 'legL_l', mirrorTo: 'legR_l', color: LEATHER, pattern: 'leather', rough: 0.6 },
    { name: 'shinStrap', shape: 'frustum', size: [0.27, 0.07, 0.29], pos: [0, -0.7, 0], joint: 'legL_l', mirrorTo: 'legR_l', color: LEATHER, pattern: 'leather', rough: 0.6 },
    { name: 'footStrapA', shape: 'box', size: [0.27, 0.035, 0.07], pos: [0, -0.9, 0.02], joint: 'legL_l', mirrorTo: 'legR_l', color: LEATHER, pattern: 'leather', rough: 0.6 },
    { name: 'footStrapB', shape: 'box', size: [0.26, 0.035, 0.07], pos: [0, -0.925, 0.2], joint: 'legL_l', mirrorTo: 'legR_l', color: LEATHER, pattern: 'leather', rough: 0.6 },
  );
  // Tunic skirt (team colour), hips, belt (cingulum) and the studded leather apron.
  parts.push(
    { name: 'tunicSkirt', shape: 'lathe', profile: [[0.33, 0.12], [0.385, -0.02], [0.45, -0.4], [0.49, -0.74]], size: [1, 1, 0.8], segments: 16, pos: [0, 0, 0], joint: 'pelvis', color: RED, team: true, pattern: 'cloth', rough: 0.92 },
    { name: 'hips', shape: 'sphere', size: [0.76, 0.42, 0.52], pos: [0, 0.04, 0], joint: 'pelvis', color: 0x8a2626, team: true, pattern: 'cloth', rough: 0.9 },
    { name: 'belt', shape: 'box', size: [0.74, 0.12, 0.5], pos: [0, -0.04, 0], joint: 'spine', color: LEATHER, pattern: 'leather', rough: 0.55 },
    { name: 'beltPlateL', shape: 'box', size: [0.14, 0.1, 0.04], pos: [-0.2, -0.04, 0.26], joint: 'spine', color: BRASS, metal: 0.9, rough: 0.35 },
    { name: 'beltPlateR', shape: 'box', size: [0.14, 0.1, 0.04], pos: [0.2, -0.04, 0.26], joint: 'spine', color: BRASS, metal: 0.9, rough: 0.35 },
    { name: 'beltBuckle', shape: 'box', size: [0.11, 0.11, 0.045], pos: [0, -0.04, 0.265], joint: 'spine', color: BRASS, metal: 0.95, rough: 0.3 },
  );
  for (let i = 0; i < 5; i++) {                                       // apron: five straps, studs and a brass disc each
    const x = (i - 2) * 0.095;
    const z = 0.335 - Math.abs(i - 2) * 0.02;
    parts.push({ name: `apronStrap${i}`, shape: 'box', size: [0.08, 0.64, 0.03], pos: [x, -0.24, z], rot: [0.06, (i - 2) * -0.05, 0], joint: 'pelvis', color: LEATHER, pattern: 'leather', rough: 0.55 });
    for (let s = 0; s < 3; s++) parts.push({ name: `stud${i}_${s}`, shape: 'sphere', size: [0.05, 0.05, 0.03], segments: 6, pos: [x, -0.05 - s * 0.17, z + 0.02], joint: 'pelvis', color: BRASS, metal: 0.95, rough: 0.3 });
    parts.push({ name: `disc${i}`, shape: 'cylinder', size: [0.075, 0.025, 0.075], segments: 8, pos: [x, -0.56, z + 0.02], rot: [Math.PI / 2 - 0.1, 0, 0], joint: 'pelvis', color: BRASS, metal: 0.95, rough: 0.3 });
  }
  // Torso: red tunic under the lorica segmentata; scarf; collar plates; baldric strap and gladius.
  parts.push(
    { name: 'tunicChest', shape: 'sphere', size: [0.54, 0.9, 0.4], pos: [0, 0.4, 0], joint: 'spine', color: RED, team: true, pattern: 'cloth', rough: 0.92, segments: 12 },
    { name: 'lorica', shape: 'lathe', profile: loricaProfile(), size: [1, 1, 0.8], segments: 18, pos: [0, 0, 0], joint: 'spine', color: STEEL, metal: 0.92, rough: 0.36 },
    { name: 'collarPlate', shape: 'sphere', size: [0.74, 0.14, 0.5], pos: [0, 0.92, 0], joint: 'spine', color: STEEL, metal: 0.92, rough: 0.34, segments: 14 },
    { name: 'scarf', shape: 'frustum', size: [0.26, 0.17, 0.34], pos: [0, 0.97, 0.01], joint: 'spine', color: RED, team: true, pattern: 'cloth', rough: 0.92, segments: 12 },
    { name: 'baldric', shape: 'box', size: [0.07, 1.05, 0.03], pos: [0, 0.42, 0.275], rot: [0, 0, -0.5], joint: 'spine', color: LEATHER, pattern: 'leather', rough: 0.55 },
    { name: 'baldricBuckle', shape: 'box', size: [0.1, 0.07, 0.04], pos: [-0.17, 0.62, 0.285], rot: [0, 0, -0.5], joint: 'spine', color: BRASS, metal: 0.95, rough: 0.3 },
    // gladius on the right hip: scabbard, brass chape, grip and pommel
    { name: 'scabbard', shape: 'box', size: [0.1, 0.72, 0.13], pos: [0.4, -0.2, 0.06], rot: [0.1, 0, 0.08], joint: 'pelvis', color: 0x3a2416, pattern: 'leather', rough: 0.5 },
    { name: 'scabbardBand', shape: 'box', size: [0.12, 0.06, 0.15], pos: [0.4, 0.1, 0.06], rot: [0.1, 0, 0.08], joint: 'pelvis', color: BRASS, metal: 0.9, rough: 0.35 },
    { name: 'chape', shape: 'cone', size: [0.11, 0.13, 0.14], pos: [0.36, -0.6, 0.08], rot: [0.1, 0, 3.22], joint: 'pelvis', color: BRASS, metal: 0.9, rough: 0.35 },
    { name: 'gladiusGrip', shape: 'cylinder', size: [0.06, 0.24, 0.06], pos: [0.43, 0.3, 0.05], rot: [0.1, 0, 0.08], joint: 'pelvis', color: 0xe6dcc4, rough: 0.7, segments: 8, smooth: true },
    { name: 'gladiusPommel', shape: 'sphere', size: [0.1, 0.1, 0.1], pos: [0.44, 0.45, 0.05], joint: 'pelvis', color: 0x3a2416, pattern: 'leather', rough: 0.5, segments: 8 },
  );
  // Arms: short tunic sleeves, bare forearms, shoulder plate stacks with brass studs.
  parts.push(
    { name: 'sleeve', shape: 'capsule', size: [0.31, 0.52, 0.31], pos: [0, -0.15, 0], joint: 'armL_u', mirrorTo: 'armR_u', color: RED, team: true, pattern: 'cloth', rough: 0.92 },
    { name: 'upperArm', shape: 'capsule', size: [0.24, 0.8, 0.24], pos: [0, -0.34, 0], joint: 'armL_u', mirrorTo: 'armR_u', color: SKIN, rough: 0.55 },
    { name: 'foreArm', shape: 'capsule', size: [0.2, 0.7, 0.2], pos: [0, -0.28, 0], joint: 'armL_l', mirrorTo: 'armR_l', color: SKIN, rough: 0.55 },
    { name: 'hand', shape: 'sphere', size: [0.17, 0.24, 0.15], pos: [0, -0.56, 0.0], joint: 'armL_l', mirrorTo: 'armR_l', color: SKIN, rough: 0.55 },
    { name: 'shoulderPlate1', shape: 'sphere', size: [0.44, 0.12, 0.48], pos: [-0.01, 0.08, 0], joint: 'armL_u', mirrorTo: 'armR_u', color: STEEL, metal: 0.92, rough: 0.34, segments: 12 },
    { name: 'shoulderPlate2', shape: 'sphere', size: [0.48, 0.12, 0.5], pos: [-0.03, 0.0, 0], rot: [0, 0, 0.12], joint: 'armL_u', mirrorTo: 'armR_u', color: STEEL, metal: 0.92, rough: 0.34, segments: 12 },
    { name: 'shoulderPlate3', shape: 'sphere', size: [0.52, 0.12, 0.52], pos: [-0.06, -0.09, 0], rot: [0, 0, 0.24], joint: 'armL_u', mirrorTo: 'armR_u', color: STEEL, metal: 0.92, rough: 0.34, segments: 12 },
    { name: 'shoulderStud', shape: 'sphere', size: [0.05, 0.05, 0.05], segments: 6, pos: [-0.03, 0.14, 0.13], joint: 'armL_u', mirrorTo: 'armR_u', color: BRASS, metal: 0.95, rough: 0.3 },
  );
  // Head (face ~0.3 wide, helmet ~0.5 cells wide = 0.25 m): Imperial Gallic helmet with a brass brow band, flared neck
  // guard, cheek plates and an inner shell so the bowl is solid from every side.
  const bowl: [number, number][] = [[0, 0.53], [0.108, 0.522], [0.184, 0.5], [0.238, 0.46], [0.265, 0.4], [0.27, 0.34]];
  const inner: [number, number][] = [...bowl].reverse().map(([r, y]): [number, number] => [r * 0.96, y - 0.006]);
  parts.push(
    { name: 'neck', shape: 'capsule', size: [0.17, 0.36, 0.17], pos: [0, 0.1, 0], joint: 'head', color: SKIN, rough: 0.55 },
    { name: 'face', shape: 'sphere', size: [0.3, 0.42, 0.34], pos: [0, 0.24, 0.02], joint: 'head', color: SKIN, rough: 0.55, segments: 14 },
    { name: 'nose', shape: 'box', size: [0.045, 0.09, 0.05], pos: [0, 0.2, 0.17], joint: 'head', color: SKIN, rough: 0.55 },
    { name: 'eyeL', shape: 'sphere', size: [0.05, 0.03, 0.025], segments: 6, pos: [-0.075, 0.27, 0.165], joint: 'head', mirrorTo: 'head', color: 0x1c140e, rough: 0.3 },
    { name: 'browL', shape: 'box', size: [0.1, 0.02, 0.03], pos: [-0.075, 0.305, 0.165], rot: [0, 0, 0.12], joint: 'head', mirrorTo: 'head', color: 0x3a2a1c, rough: 0.8 },
    { name: 'mouth', shape: 'box', size: [0.09, 0.016, 0.02], pos: [0, 0.1, 0.135], joint: 'head', color: 0x7a3b30, rough: 0.6 },
    { name: 'beard', shape: 'sphere', size: [0.25, 0.13, 0.2], pos: [0, 0.06, 0.07], joint: 'head', color: 0x7a5c44, pattern: 'leather', rough: 0.85, segments: 10 },
    { name: 'helmDome', shape: 'lathe', profile: bowl, size: [1, 1, 1.12], segments: 18, pos: [0, 0, -0.02], joint: 'head', color: STEEL, metal: 0.92, rough: 0.3 },
    { name: 'helmInner', shape: 'lathe', inside: true, profile: inner, size: [1, 1, 1.12], segments: 18, pos: [0, 0, -0.02], joint: 'head', color: 0x4a4e54, metal: 0.7, rough: 0.5 },
    { name: 'browBand', shape: 'lathe', profile: [[0.272, 0.405], [0.279, 0.395], [0.279, 0.335], [0.272, 0.325]], size: [1, 1, 1.12], segments: 18, pos: [0, 0, -0.02], joint: 'head', color: BRASS, metal: 0.92, rough: 0.3 },
    { name: 'helmKnob', shape: 'sphere', size: [0.07, 0.05, 0.07], pos: [0, 0.535, -0.02], joint: 'head', color: BRASS, metal: 0.92, rough: 0.3, segments: 8 },
    { name: 'helmRib', shape: 'arc', size: [0.5, 0.03, 0.02], bend: 2.4, pos: [0, 0.44, -0.02], rot: [-1.2, 1.5708, 0], joint: 'head', color: BRASS, metal: 0.9, rough: 0.35 },
  );
  parts.push(...placeParts([
    { name: 'neckGuard', shape: 'arc', size: [0.5, 0.2, 0.025], bend: 1.7, joint: 'head', color: STEEL, metal: 0.92, rough: 0.32 },
    { name: 'neckGuardRim', shape: 'arc', size: [0.52, 0.03, 0.045], bend: 1.7, pos: [0, -0.1, 0], joint: 'head', color: BRASS, metal: 0.9, rough: 0.35 },
  ], [0, 0.25, -0.17], [-0.55, Math.PI, 0]));
  parts.push(...placeParts([
    { name: 'cheek', shape: 'arc', size: [0.2, 0.28, 0.025], bend: 0.9, joint: 'head', color: STEEL, metal: 0.92, rough: 0.3, mirrorTo: 'head' },
    { name: 'cheekRim', shape: 'arc', size: [0.21, 0.03, 0.045], bend: 0.9, pos: [0, -0.14, 0], joint: 'head', color: BRASS, metal: 0.9, rough: 0.35, mirrorTo: 'head' },
  ], [-0.16, 0.19, 0.04], [0, -Math.PI / 2 + 0.2, 0]));
  // pilum (right hand): wooden shaft, long iron shank, pyramidal head, lead weight, butt spike (about 2.2 m overall)
  parts.push(
    { name: 'pilumShaft', shape: 'cylinder', size: [0.06, 2.9, 0.06], segments: 8, smooth: true, pos: [0, 0.5, 0], joint: 'weapon', color: 0x6a4a2a, pattern: 'wood', rough: 0.6 },
    { name: 'pilumSocket', shape: 'cylinder', size: [0.09, 0.4, 0.09], segments: 8, smooth: true, pos: [0, 1.85, 0], joint: 'weapon', color: 0x5a4a3a, metal: 0.5, rough: 0.5 },
    { name: 'pilumWeight', shape: 'sphere', size: [0.16, 0.16, 0.16], segments: 10, pos: [0, 2.12, 0], joint: 'weapon', color: 0x8d9298, metal: 0.8, rough: 0.4 },
    { name: 'pilumShank', shape: 'cylinder', size: [0.028, 1.0, 0.028], segments: 6, smooth: true, pos: [0, 2.7, 0], joint: 'weapon', color: 0x6d7378, metal: 0.9, rough: 0.35 },
    { name: 'pilumHead', shape: 'cone', size: [0.08, 0.26, 0.08], segments: 4, pos: [0, 3.3, 0], joint: 'weapon', color: 0xc8cdd2, metal: 1, rough: 0.2 },
    { name: 'pilumSpike', shape: 'cone', size: [0.06, 0.24, 0.06], segments: 6, pos: [0, -0.95, 0], rot: [Math.PI, 0, 0], joint: 'weapon', color: 0x8d9298, metal: 0.9, rough: 0.35 },
    { name: 'handWrap', shape: 'cylinder', size: [0.085, 0.24, 0.085], segments: 8, smooth: true, pos: [0, 0.03, 0], joint: 'weapon', color: LEATHER, pattern: 'leather', rough: 0.6 },
  );
  // scutum on the left forearm: authored in its own frame, then turned so that with the forearm held forward the shield
  // stands upright (height along the joint's +Z) and faces -X (outwards).
  parts.push(...placeParts(scutumParts(), [-0.24, -0.08, -0.4], [Math.PI / 2, 0, -Math.PI / 2]));
  return { name: 'legionary', joints: LEGIONARY_JOINTS, parts };
})();

export const LEGIONARY_LOW: ModelDef = {
  name: 'legionary_low',
  joints: LEGIONARY_JOINTS,
  parts: [
    { name: 'torso', shape: 'box', size: [0.74, 1.0, 0.46], pos: [0, 0.4, 0], joint: 'spine', color: 0xaeb4ba },
    { name: 'hips', shape: 'box', size: [0.68, 0.4, 0.44], pos: [0, 0.0, 0], joint: 'pelvis', color: 0xd2a07e },
    { name: 'skirt', shape: 'frustum', size: [0.66, 0.74, 0.86], pos: [0, -0.3, 0], joint: 'pelvis', color: 0xb03030, team: true, segments: 6 },
    { name: 'head', shape: 'sphere', size: [0.3, 0.42, 0.34], pos: [0, 0.26, 0], joint: 'head', color: 0xd2a07e, segments: 6 },
    { name: 'helmet', shape: 'sphere', size: [0.5, 0.36, 0.54], pos: [0, 0.34, 0], joint: 'head', color: 0xaeb4ba, segments: 6, metal: 0.8, rough: 0.4 },
    { name: 'upperArm', shape: 'box', size: [0.26, 0.74, 0.26], pos: [0, -0.32, 0], joint: 'armL_u', mirrorTo: 'armR_u', color: 0xb03030, team: true },
    { name: 'foreArm', shape: 'box', size: [0.2, 0.62, 0.2], pos: [0, -0.28, 0], joint: 'armL_l', mirrorTo: 'armR_l', color: 0xd2a07e },
    { name: 'thigh', shape: 'box', size: [0.3, 0.88, 0.32], pos: [0, -0.4, 0], joint: 'legL_u', mirrorTo: 'legR_u', color: 0xd2a07e },
    { name: 'shin', shape: 'box', size: [0.24, 0.92, 0.26], pos: [0, -0.46, 0], joint: 'legL_l', mirrorTo: 'legR_l', color: 0xd2a07e },
    { name: 'sandal', shape: 'box', size: [0.26, 0.1, 0.52], pos: [0, -0.96, 0.1], joint: 'legL_l', mirrorTo: 'legR_l', color: 0x4a3322 },
    { name: 'pilum', shape: 'box', size: [0.06, 3.6, 0.06], pos: [0, 1.4, 0], joint: 'weapon', color: 0x6a4a2a },
    { name: 'scutum', shape: 'box', size: [0.08, 1.9, 1.0], pos: [-0.24, 0.0, 0.0], joint: 'offhand', color: 0xb03030, team: true },
  ],
};
// ======================================================================================================
//  EQUIPMENT VARIANTS (crowd individuality). A part with `variant: g` is drawn only for some soldiers (see Part.variant):
//  groups 1..7 for g/8 of the army, 8..15 for the complement of group g-7. Each soldier's choice is a hash of its index.
// ======================================================================================================
const setVariant = (parts: Part[], test: (p: Part) => boolean, g: number) => { for (const p of parts) if (test(p)) p.variant = g; };

// Legionary: 87% carry the scutum; 75% carry the pilum, the rest have a gladius drawn instead; 1 in 8 is a centurion (crest +
// cloak); about 4 in 10 wear a feather plume.
setVariant(LEGIONARY.parts, (p) => p.joint === 'offhand', 7);
setVariant(LEGIONARY.parts, (p) => p.name.startsWith('pilum') || p.name === 'handWrap', 6);
LEGIONARY.parts.push(
  { name: 'drawnGrip', shape: 'capsule', size: [0.08, 0.34, 0.08], pos: [0, 0, 0], joint: 'weapon', color: 0x2a1c12, pattern: 'leather', rough: 0.6, variant: 13 },
  { name: 'drawnGuard', shape: 'box', size: [0.34, 0.07, 0.1], pos: [0, 0.19, 0], joint: 'weapon', color: BRASS, metal: 0.9, rough: 0.3, variant: 13 },
  { name: 'drawnPommel', shape: 'sphere', size: [0.13, 0.13, 0.13], pos: [0, -0.18, 0], joint: 'weapon', color: BRASS, metal: 0.9, rough: 0.3, variant: 13 },
  { name: 'drawnBlade', shape: 'box', size: [0.13, 1.1, 0.03], pos: [0, 0.78, 0], joint: 'weapon', color: 0xdfe4ea, metal: 1, rough: 0.16, variant: 13 },
  { name: 'crest', shape: 'box', size: [0.1, 0.4, 0.64], pos: [0, 0.7, -0.02], joint: 'head', color: RED, team: true, pattern: 'cloth', rough: 0.9, variant: 1 },
  { name: 'crestBase', shape: 'box', size: [0.07, 0.08, 0.68], pos: [0, 0.52, -0.02], joint: 'head', color: BRASS, metal: 0.9, rough: 0.3, variant: 1 },
  { name: 'centurionCloak', shape: 'box', size: [0.72, 1.7, 0.05], pos: [0, 0.2, -0.32], joint: 'spine', color: RED, team: true, pattern: 'cloth', rough: 0.95, variant: 1 },
  { name: 'plume', shape: 'cone', size: [0.13, 0.4, 0.13], pos: [0, 0.74, -0.02], joint: 'head', color: 0xe8e2d0, pattern: 'cloth', rough: 0.9, variant: 3 },
);
// Footman: 87% have the shield, a quarter wear a plume.
setVariant(FOOTMAN.parts, (p) => p.joint === 'offhand', 7);
FOOTMAN.parts.push({ name: 'plume', shape: 'cone', size: [0.13, 0.5, 0.13], pos: [0, 0.78, -0.02], joint: 'head', color: RED, team: true, pattern: 'cloth', rough: 0.9, variant: 2 });
// Archer: a third wear a feather in the hood.
ARCHER.parts.push({ name: 'hoodFeather', shape: 'cone', size: [0.06, 0.45, 0.06], pos: [0.1, 0.62, -0.1], rot: [-0.7, 0, 0.35], joint: 'head', color: 0xeae4d0, rough: 0.9, variant: 3 });
// Rifleman: half have a night-vision mount, 5 in 8 carry a radio.
setVariant(RIFLEMAN.parts, (p) => p.name === 'nvgMount', 4);
setVariant(RIFLEMAN.parts, (p) => p.name === 'radio', 5);
/**
 * Procedural animation as data: a clip is a table of oscillator channels per joint.
 *
 *   angle(t) = base + amp * sin(2 pi (harm * cycle + phase))      (radians for rotation, world units for translation)
 *
 * `cycle` is each soldier's own animation phase in cycles (advanced by the crowd update at the clip's frequency).
 * A pose is the blend of two clips, so transitions (walk -> attack -> die) are a single blend weight, and the whole
 * pose evaluation runs on the GPU for every soldier at once (see shaders/crowd_pose.wgsl). Nothing is baked.
 *
 * Rotation convention (model faces +Z, +Y up): rx > 0 swings a hanging limb BACKWARDS (towards -Z) and tilts an
 * upright part (torso) FORWARDS; rz > 0 swings a hanging limb towards +X.
 */
export type Chan = [base: number, amp?: number, phase?: number];

export interface JointAnim {
  rx?: Chan; ry?: Chan; rz?: Chan;
  tx?: Chan; ty?: Chan; tz?: Chan;
  /** Harmonic multiplier for this joint's channels (2 = twice per cycle, e.g. the body bob while walking). */
  harm?: number;
}

export interface ClipDef {
  name: string;
  /** Cycles per second at speed 1 (the crowd scales it with how fast a soldier really moves). */
  freq: number;
  joints: Record<string, JointAnim>;
}

/** Conventional clip slots shared by all humanoid units (the shader selects clips by these ids). */
export const CLIP = { idle: 0, walk: 1, run: 2, attack: 3, die: 4 } as const;
export const MAX_CLIPS = 8;
export const MAX_JOINTS = 16;
const ROWS = 6; // rotBase, rotAmp, rotPhase, tBase, tAmp, tPhase (each a vec4)

/** Pack clips into a flat float table: [(clip * MAX_JOINTS + joint) * ROWS + row] x vec4. Index = clip id. */
export function packClips(
  jointNames: string[],
  clips: ClipDef[],
): { table: Float32Array<ArrayBuffer>; freqs: Float32Array<ArrayBuffer> } {
  if (jointNames.length > MAX_JOINTS) throw new Error(`Too many joints (${jointNames.length} > ${MAX_JOINTS})`);
  if (clips.length > MAX_CLIPS) throw new Error(`Too many clips (${clips.length} > ${MAX_CLIPS})`);
  const table = new Float32Array(MAX_CLIPS * MAX_JOINTS * ROWS * 4);
  const freqs = new Float32Array(MAX_CLIPS).fill(1);
  clips.forEach((clip, c) => {
    freqs[c] = clip.freq;
    for (const [jn, a] of Object.entries(clip.joints)) {
      const j = jointNames.indexOf(jn);
      if (j < 0) throw new Error(`Clip "${clip.name}": unknown joint "${jn}"`);
      const o = (c * MAX_JOINTS + j) * ROWS * 4;
      const rot = [a.rx, a.ry, a.rz];
      const tr = [a.tx, a.ty, a.tz];
      for (let i = 0; i < 3; i++) {
        table[o + 0 * 4 + i] = rot[i]?.[0] ?? 0;   // rot base
        table[o + 1 * 4 + i] = rot[i]?.[1] ?? 0;   // rot amp
        table[o + 2 * 4 + i] = rot[i]?.[2] ?? 0;   // rot phase
        table[o + 3 * 4 + i] = tr[i]?.[0] ?? 0;
        table[o + 4 * 4 + i] = tr[i]?.[1] ?? 0;
        table[o + 5 * 4 + i] = tr[i]?.[2] ?? 0;
      }
      table[o + 3] = a.harm ?? 1; // harmonic multiplier lives in rotBase.w
    }
  });
  return { table, freqs };
}

/** Shared locomotion + idle + death; units differ only in their attack clip (and arm carriage). */
function common(armCarry: { rU: number; rL: number; lU: number; lL: number }): ClipDef[] {
  const walkLegs = (a: number, k: number): Record<string, JointAnim> => ({
    pelvis: { ty: [0, 0.07 * a, 0.0], harm: 2 },
    spine: { ry: [0, 0.1 * a, 0.25], rx: [0.04 * a] },
    legL_u: { rx: [0, 0.6 * a, 0.0] },
    legR_u: { rx: [0, 0.6 * a, 0.5] },
    legL_l: { rx: [0.35 * k, 0.35 * k, 0.2] },
    legR_l: { rx: [0.35 * k, 0.35 * k, 0.7] },
    armL_u: { rx: [armCarry.lU, 0.5 * a, 0.5], rz: [0.06] },
    armR_u: { rx: [armCarry.rU, 0.5 * a, 0.0], rz: [-0.06] },
    armL_l: { rx: [armCarry.lL, 0.15 * a, 0.5] },
    armR_l: { rx: [armCarry.rL, 0.15 * a, 0.0] },
    head: { rx: [0, 0.04 * a, 0.5] },
  });
  return [
    { // idle: ready stance, slow breathing
      name: 'idle', freq: 0.35,
      joints: {
        pelvis: { ty: [0, 0.025, 0] },
        spine: { rx: [0.03, 0.025, 0.2] },
        head: { ry: [0, 0.12, 0.6] },
        armL_u: { rx: [armCarry.lU, 0.03, 0.4], rz: [0.08] },
        armR_u: { rx: [armCarry.rU, 0.03, 0.4], rz: [-0.08] },
        armL_l: { rx: [armCarry.lL] },
        armR_l: { rx: [armCarry.rL] },
        legL_u: { rx: [0.04] }, legR_u: { rx: [-0.04] },
      },
    },
    { name: 'walk', freq: 1.0, joints: walkLegs(1, 1) },
    {
      name: 'run', freq: 1.45,
      joints: {
        ...walkLegs(1.55, 1.7),
        spine: { rx: [0.22, 0.03, 0.0], ry: [0, 0.14, 0.25] },
        pelvis: { ty: [-0.05, 0.12, 0.0], harm: 2 },
      },
    },
    { name: 'attack', freq: 1.0, joints: {} }, // replaced per unit
    { // die: held pose, reached by blending (a falls-back, arms flung out, legs buckle)
      name: 'die', freq: 0.5,
      joints: {
        pelvis: { rx: [-1.52], ty: [-1.5], tz: [-0.3] },
        spine: { rx: [-0.1] },
        head: { rx: [0.3] },
        armL_u: { rx: [0.3], rz: [-1.1] }, armR_u: { rx: [-0.2], rz: [1.2] },
        armL_l: { rx: [0.2] }, armR_l: { rx: [0.1] },
        legL_u: { rx: [0.5], rz: [-0.15] }, legR_u: { rx: [-0.3], rz: [0.2] },
        legL_l: { rx: [0.3] }, legR_l: { rx: [0.6] },
      },
    },
  ];
}

function withAttack(clips: ClipDef[], attack: ClipDef): ClipDef[] {
  const out = clips.slice();
  out[CLIP.attack] = attack;
  return out;
}

/** Footman: sword held low, shield up; attack = overhead chops with a lean into the blow. */
export const FOOTMAN_CLIPS: ClipDef[] = withAttack(
  common({ rU: -0.25, rL: -0.55, lU: -0.5, lL: -0.9 }),
  {
    name: 'attack', freq: 1.1,
    joints: {
      spine: { rx: [0.06, 0.2, 0.0], ry: [0, 0.12, 0.0] },
      armR_u: { rx: [-1.9, 0.95, 0.0] },
      armR_l: { rx: [-0.5, 0.45, 0.0] },
      armL_u: { rx: [-1.15, 0.05, 0.3], rz: [0.1] },
      armL_l: { rx: [-0.9] },
      legL_u: { rx: [-0.25, 0.08, 0.0] }, legR_u: { rx: [0.3, 0.08, 0.0] },
      legL_l: { rx: [0.1] }, legR_l: { rx: [0.15] },
      pelvis: { ty: [-0.05, 0.05, 0.0] },
      head: { rx: [0.05] },
    },
  },
);

/** Rifleman: rifle at the shoulder (both arms forward); attack = aimed fire with a small recoil kick. */
export const RIFLEMAN_CLIPS: ClipDef[] = withAttack(
  common({ rU: -0.7, rL: -0.9, lU: -0.9, lL: -0.8 }),
  {
    name: 'attack', freq: 1.6,
    joints: {
      spine: { rx: [0.04, 0.03, 0.0] },
      armR_u: { rx: [-1.4, 0.07, 0.0], rz: [-0.15] },
      armR_l: { rx: [-0.25, 0.07, 0.0] },
      armL_u: { rx: [-1.35, 0.06, 0.0], rz: [0.55] },
      armL_l: { rx: [-0.2, 0.05, 0.0] },
      head: { rx: [0.04], ry: [-0.12] },
      legL_u: { rx: [-0.2] }, legR_u: { rx: [0.25] },
      legL_l: { rx: [0.12] }, legR_l: { rx: [0.18] },
      pelvis: { ty: [-0.12] },
    },
  },
);

/** Archer: bow in the left hand; attack = draw (right hand to the face) and release, once per cycle. Body turned side-on. */
export const ARCHER_CLIPS: ClipDef[] = withAttack(
  common({ rU: -0.25, rL: -0.55, lU: -0.5, lL: -0.9 }),
  {
    name: 'attack', freq: 1.1,
    joints: {
      spine: { ry: [-0.35] , rx: [0.03] },
      head: { ry: [0.35] },
      armL_u: { rx: [-1.52], rz: [0.12] },
      armL_l: { rx: [-0.08] },
      armR_u: { rx: [-1.35, 0.1, 0.0], rz: [0.55] },
      armR_l: { rx: [-2.1, 0.28, 0.25] },
      legL_u: { rx: [-0.15] }, legR_u: { rx: [0.2] },
      legL_l: { rx: [0.1] }, legR_l: { rx: [0.12] },
      pelvis: { ty: [-0.06] },
    },
  },
);
/** Legionary: pilum held upright in the right hand (arm nearly straight), scutum braced on the left; attack = overhand stab. */
export const LEGIONARY_CLIPS: ClipDef[] = withAttack(
  common({ rU: -0.1, rL: -0.16, lU: -0.45, lL: -1.05 }),
  {
    name: 'attack', freq: 1.0,
    joints: {
      spine: { rx: [0.12, 0.14, 0.0], ry: [-0.25] },
      armR_u: { rx: [-1.55, 0.7, 0.0] },
      armR_l: { rx: [-0.9, 0.5, 0.0] },
      armL_u: { rx: [-0.5, 0.04, 0.3], rz: [0.1] },
      armL_l: { rx: [-1.0] },
      legL_u: { rx: [-0.3, 0.06, 0.0] }, legR_u: { rx: [0.3, 0.06, 0.0] },
      legL_l: { rx: [0.12] }, legR_l: { rx: [0.18] },
      pelvis: { ty: [-0.06, 0.04, 0.0] },
      head: { rx: [0.05] },
    },
  },
);
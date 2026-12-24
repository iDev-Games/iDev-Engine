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

/** A key: `[t, value]`, t in 0..1 over the clip's cycle. A list of keys is a smooth closed curve (cubic through the keys, wrapping round). */
export type Key = [t: number, value: number];

export interface JointAnim {
  rx?: Chan; ry?: Chan; rz?: Chan;
  tx?: Chan; ty?: Chan; tz?: Chan;
  /**
   * KEYFRAMES: poses at times, for movements that are not sine waves (a wind-up, a thrust, a recovery). Each list is a closed cubic curve through its keys over the
   * cycle (the value at t = 1 is the value at t = 0), ADDED to the oscillator channel of the same name (give the channel no amplitude to use keys alone; the
   * `harm` multiplier applies to keys too). Sampled into a 32-step table per channel for the GPU.
   */
  keys?: { rx?: Key[]; ry?: Key[]; rz?: Key[]; tx?: Key[]; ty?: Key[]; tz?: Key[] };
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
export const MAX_JOINTS = 24;
/** Samples per keyed channel in the GPU table. */
export const KEY_STEPS = 32;
const ROWS = 6; // rotBase, rotAmp, rotPhase, tBase, tAmp, tPhase (each a vec4)

/** Pack clips into a flat float table: [(clip * MAX_JOINTS + joint) * ROWS + row] x vec4. Index = clip id. */
/** The value at cycle position `t` (0..1) of the closed cubic (Catmull-Rom, periodic) through `keys`. */
export function sampleKeys(keys: Key[], t: number): number {
  const ks = [...keys].sort((a, b) => a[0] - b[0]), n = ks.length;
  if (n === 0) return 0;
  if (n === 1) return ks[0][1];
  const x = ((t % 1) + 1) % 1;
  // find the segment [i, i+1] (wrapping) that contains x
  let i = n - 1;
  for (let q = 0; q < n; q++) if (x >= ks[q][0] && (q === n - 1 || x < ks[q + 1][0])) { i = q; break; }
  const at = (q: number) => ks[((q % n) + n) % n];
  const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
  const t1 = p1[0], t2 = p2[0] + (i === n - 1 ? 1 : 0), span = t2 - t1 || 1, u = ((x < t1 ? x + 1 : x) - t1) / span;
  // tangents from the neighbours (non-uniform spacing, wrapping)
  const tm1 = p0[0] - (i === 0 ? 1 : 0), tp2 = p3[0] + (i >= n - 2 ? 1 : 0);
  const m1 = (p2[1] - p0[1]) / ((t2 - tm1) || 1) * span, m2 = (p3[1] - p1[1]) / ((tp2 - t1) || 1) * span;
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p1[1] + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * p2[1] + (u3 - u2) * m2;
}

export function packClips(
  jointNames: string[],
  clips: ClipDef[],
): { table: Float32Array<ArrayBuffer>; freqs: Float32Array<ArrayBuffer>; keyTable: Float32Array<ArrayBuffer> } {
  if (jointNames.length > MAX_JOINTS) throw new Error(`Too many joints (${jointNames.length} > ${MAX_JOINTS})`);
  if (clips.length > MAX_CLIPS) throw new Error(`Too many clips (${clips.length} > ${MAX_CLIPS})`);
  const table = new Float32Array(MAX_CLIPS * MAX_JOINTS * ROWS * 4);
  const keyTable = new Float32Array(MAX_CLIPS * MAX_JOINTS * 6 * KEY_STEPS);      // [clip][joint][rx ry rz tx ty tz][step]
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
      if (a.keys) {
        (['rx', 'ry', 'rz', 'tx', 'ty', 'tz'] as const).forEach((ch, ci) => {
          const ks = a.keys![ch];
          if (ks && ks.length) for (let s = 0; s < KEY_STEPS; s++) keyTable[((c * MAX_JOINTS + j) * 6 + ci) * KEY_STEPS + s] = sampleKeys(ks, s / KEY_STEPS);
        });
      }
    }
  });
  return { table, freqs, keyTable };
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
const LEGIONARY_BASE: ClipDef[] = withAttack(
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

/**
 * Legionary clips: the shared five plus 'guard' (slot 5): standing at ease, arms hanging, the shield grounded at the left side with the hand on it. The shield is
 * authored for the combat idle (forearm 86 degrees forward); the `offhand` joint turns it back upright (-1.3 rad = the difference of the two elbow chains).
 */
/**
 * The legionary's attack: a gladius STAB in keyframes (a wind-up that chambers the sword hand at the hip, a fast thrust with a lunge and a twist, a hold, a recovery).
 * Not expressible as a sine: this is what `keys` is for. All times are fractions of the 1 s cycle.
 */
const LEGIONARY_STAB: ClipDef = {
  name: 'attack', freq: 1.0,
  joints: {
    spine: { rx: [0.06], keys: { ry: [[0, 0.0], [0.2, 0.3], [0.36, -0.4], [0.56, -0.34], [0.86, 0.0]], rx: [[0, 0.0], [0.2, -0.05], [0.36, 0.14], [0.56, 0.1], [0.86, 0.0]] } },
    armR_u: { keys: { rx: [[0, -0.8], [0.2, -0.45], [0.36, -1.55], [0.56, -1.5], [0.86, -1.0]], rz: [[0, -0.15], [0.36, -0.04], [0.86, -0.15]] } },
    armR_l: { keys: { rx: [[0, -1.5], [0.2, -2.05], [0.36, -0.3], [0.56, -0.3], [0.86, -1.3]] } },
    armL_u: { rx: [-0.5], rz: [0.1], keys: { rx: [[0, 0.0], [0.28, 0.1], [0.38, -0.14], [0.62, 0.0]] } },
    armL_l: { rx: [-1.0] },
    legL_u: { rx: [-0.2], keys: { rx: [[0, 0.0], [0.3, 0.05], [0.38, -0.28], [0.6, -0.26], [0.9, 0.0]] } },
    legR_u: { rx: [0.25], keys: { rx: [[0, 0.0], [0.38, 0.12], [0.9, 0.0]] } },
    legL_l: { rx: [0.12], keys: { rx: [[0, 0.0], [0.38, 0.2], [0.9, 0.0]] } },
    legR_l: { rx: [0.18] },
    pelvis: { ty: [-0.06], keys: { tz: [[0, 0.0], [0.3, -0.05], [0.38, 0.12], [0.6, 0.1], [0.9, 0.0]], ty: [[0, 0.0], [0.34, -0.04], [0.5, -0.04], [0.9, 0.0]] } },
    head: { rx: [0.05] },
  },
};

export const LEGIONARY_CLIPS: ClipDef[] = [LEGIONARY_BASE[0], LEGIONARY_BASE[1], LEGIONARY_BASE[2], LEGIONARY_STAB, LEGIONARY_BASE[4], {
  name: 'guard', freq: 0.3,
  joints: {
    pelvis: { ty: [0, 0.015, 0] },
    spine: { rx: [0.02, 0.012, 0.2] },
    head: { ry: [0, 0.08, 0.6] },
    armL_u: { rx: [-0.05, 0.015, 0.4], rz: [0.1] },
    armL_l: { rx: [-0.12] },
    offhand: { rx: [-1.3] },
    armR_u: { rx: [0.02, 0.015, 0.4], rz: [-0.09] },
    armR_l: { rx: [-0.12] },
    legL_u: { rx: [0.03], rz: [0.02] }, legR_u: { rx: [-0.03], rz: [-0.02] },
  },
}];

/**
 * SECONDARY MOTION for cloth: extra joints (`capeU`, `capeL` down the cape, `skirtF` / `skirtB` the front and back of the skirt) that swing with the body but late and
 * further: a lag in PHASE (the cape trails the stride), a lean with speed (the cape streams out when running) and a slow flutter. Each cloth joint is just
 * a joint with oscillator channels, so it costs nothing extra on the GPU. Returns the clips with those channels added to the clips named in `table` (by clip name).
 */
export function withCloth(clips: ClipDef[], table: Record<string, Record<string, JointAnim>>): ClipDef[] {
  return clips.map((c) => (table[c.name] ? { ...c, joints: { ...c.joints, ...table[c.name] } } : c));
}

/** Cape and skirt motion for the low-poly legionary (see `LEGIONARY_JOINTS` in modeling/lowpolyHuman.ts). */
export const LEGIONARY_CLOTH: Record<string, Record<string, JointAnim>> = {
  idle:   { capeU: { rx: [0.03, 0.02, 0.1] }, capeL: { rx: [0.05, 0.035, 0.35] }, skirtF: { rx: [0, 0.012, 0.2] }, skirtB: { rx: [0, 0.012, 0.6] } },
  guard:  { capeU: { rx: [0.03, 0.02, 0.1] }, capeL: { rx: [0.05, 0.03, 0.35] }, skirtF: { rx: [0, 0.01, 0.2] }, skirtB: { rx: [0, 0.01, 0.6] } },
  walk:   { capeU: { rx: [0.1, 0.06, 0.25], harm: 2 }, capeL: { rx: [0.18, 0.15, 0.55], harm: 2 }, skirtF: { rx: [-0.05, 0.16, 0.0], harm: 2 }, skirtB: { rx: [0.05, 0.12, 0.5], harm: 2 } },
  run:    { capeU: { rx: [0.45, 0.1, 0.25], harm: 2 }, capeL: { rx: [0.75, 0.2, 0.55], harm: 2 }, skirtF: { rx: [-0.12, 0.3, 0.0], harm: 2 }, skirtB: { rx: [0.14, 0.2, 0.5], harm: 2 } },
  attack: {
    capeU: { keys: { rx: [[0, 0.1], [0.3, 0.05], [0.4, 0.3], [0.6, 0.22], [0.9, 0.1]] } },
    capeL: { keys: { rx: [[0, 0.15], [0.3, 0.1], [0.45, 0.5], [0.65, 0.35], [0.92, 0.15]] } },
    skirtF: { keys: { rx: [[0, 0.0], [0.38, -0.3], [0.6, -0.25], [0.9, 0.0]] } },
    skirtB: { keys: { rx: [[0, 0.0], [0.38, 0.2], [0.9, 0.0]] } },
  },
  die:    { capeU: { rx: [0.1] }, capeL: { rx: [0.2] }, skirtF: { rx: [-0.2] }, skirtB: { rx: [0.2] } },
};

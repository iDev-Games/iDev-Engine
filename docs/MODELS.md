# Model catalogue

> GENERATED FILE - do not edit by hand. Regenerate with `npm run ai -- docs` after changing any model or clip.
> Source of truth: `src/modeling/registry.ts` (units), `src/modeling/humanoid.ts` (models), `src/animation/clips.ts` (clips).

Conventions: 1 unit = one physics cell (about 0.5 m). Model space is +Y up, +Z forward (the way the unit faces), the "L" side is -X.
Rotation channels are radians: `rx > 0` swings a hanging limb backwards and tilts an upright part forwards; `rz > 0` swings a hanging limb towards +X.
A clip channel is `base +-amp @phase`: `angle = base + amp * sin(2 pi (harmonic * cycle + phase))`.

To look at a model: `npm run ai -- shot --query "?demo=models" --hide-hud --out ai-out/models.png` (each unit in every clip, left to right in clip-id order).

| Unit | Era | Role | Triangles | Vertices | Joints | Height |
|---|---|---|---|---|---|---|
| footman | medieval | Infantry with sword and shield. Attack = overhead chops. | 2364 | 7092 | 13 | 4.45 |
| rifleman | modern | Infantry with a rifle. Attack = aimed fire with recoil. | 2096 | 6288 | 13 | 3.99 |
| archer | medieval | Ranged infantry with a longbow. Attack = draw and loose an arrow (defenders on the walls use it). | 2128 | 6384 | 13 | 4.301 |
| legionary | ancient | Roman legionary: lorica segmentata, scutum and pilum. Attack = overhand pilum stab. | 7318 | 21954 | 13 | 5.12 |

## footman (medieval)

Infantry with sword and shield. Attack = overhead chops.

Mesh: 2364 triangles, 7092 vertices, 13 joints, 4.45 units tall.

Low-detail LOD (same skeleton, drawn beyond the crowd's lodDistance): 216 triangles, 648 vertices, 11 parts.

### Skeleton
```
- pelvis  offset [0, 1.75, 0]
  - spine  offset [0, 0.2, 0]
    - head  offset [0, 1.15, 0]
    - armL_u  offset [-0.62, 1, 0]
      - armL_l  offset [0, -0.72, 0]
    - armR_u  offset [0.62, 1, 0]
      - armR_l  offset [0, -0.72, 0]
  - legL_u  offset [-0.28, -0.1, 0]
    - legL_l  offset [0, -0.85, 0]
  - legR_u  offset [0.28, -0.1, 0]
    - legR_l  offset [0, -0.85, 0]
        - weapon  offset [0, -0.66, 0]
        - offhand  offset [0, -0.6, 0]
```

### Parts
| Part | Shape | Size | Joint | Colour | Notes |
|---|---|---|---|---|---|
| thigh | capsule | [0.42, 0.98, 0.42] | legL_u | #3a3640 | mirrored to legR_u |
| shin | capsule | [0.34, 0.96, 0.36] | legL_l | #3a3640 | mirrored to legR_l |
| bootShaft | frustum | [0.34, 0.38, 0.42] | legL_l | #35261a | mirrored to legR_l |
| bootToe | sphere | [0.38, 0.24, 0.58] | legL_l | #35261a | mirrored to legR_l |
| bootSole | box | [0.4, 0.07, 0.72] | legL_l | #15110d | mirrored to legR_l |
| kneeCop | sphere | [0.36, 0.34, 0.38] | legL_l | #a9b0b8 | mirrored to legR_l |
| greave | frustum | [0.32, 0.66, 0.4] | legL_l | #9aa2ab | mirrored to legR_l |
| hips | sphere | [0.9, 0.56, 0.6] | pelvis | #3a3640 | - |
| mailSkirt | frustum | [0.92, 0.66, 1.12] | pelvis | #8d939b | - |
| tabardSkirtFront | box | [0.74, 0.78, 0.05] | pelvis | #b03030 | team-colour |
| tabardSkirtBack | box | [0.74, 0.78, 0.05] | pelvis | #b03030 | team-colour |
| belt | box | [1, 0.14, 0.64] | spine | #3b2a1c | - |
| buckle | box | [0.14, 0.13, 0.05] | spine | #c2a24a | - |
| chest | sphere | [1.04, 1.34, 0.7] | spine | #8d939b | - |
| tabardFront | box | [0.82, 1.06, 0.06] | spine | #b03030 | team-colour |
| tabardBack | box | [0.82, 1.06, 0.06] | spine | #b03030 | team-colour |
| cloak | box | [0.94, 1.5, 0.05] | spine | #5a2420 | - |
| pauldron | sphere | [0.5, 0.36, 0.54] | armL_u | #a9b0b8 | mirrored to armR_u |
| upperArm | capsule | [0.34, 0.84, 0.34] | armL_u | #8d939b | mirrored to armR_u |
| foreArm | capsule | [0.29, 0.78, 0.29] | armL_l | #9aa2ab | mirrored to armR_l |
| gauntlet | sphere | [0.28, 0.34, 0.28] | armL_l | #2f2218 | mirrored to armR_l |
| coif | frustum | [0.52, 0.56, 0.76] | head | #8d939b | - |
| face | sphere | [0.5, 0.58, 0.54] | head | #d2a07e | - |
| nose | box | [0.08, 0.14, 0.1] | head | #d2a07e | - |
| helmDome | sphere | [0.7, 0.66, 0.76] | head | #a9b0b8 | - |
| helmBrim | frustum | [0.76, 0.06, 0.92] | head | #a9b0b8 | - |
| nasal | box | [0.06, 0.36, 0.05] | head | #a9b0b8 | - |
| grip | capsule | [0.1, 0.42, 0.1] | weapon | #2a1c12 | - |
| pommel | sphere | [0.17, 0.17, 0.17] | weapon | #c2a24a | - |
| crossguard | box | [0.64, 0.09, 0.13] | weapon | #c2a24a | - |
| blade | box | [0.14, 1.56, 0.034] | weapon | #dfe4ea | - |
| fuller | box | [0.04, 1.2, 0.04] | weapon | #8b9199 | - |
| shieldBoard | box | [0.1, 1.2, 0.92] | offhand | #b03030 | team-colour |
| shieldRimTop | box | [0.14, 0.07, 0.98] | offhand | #9aa2ab | - |
| shieldRimBottom | box | [0.14, 0.07, 0.98] | offhand | #9aa2ab | - |
| shieldRimFront | box | [0.14, 1.3, 0.07] | offhand | #9aa2ab | - |
| shieldRimBack | box | [0.14, 1.3, 0.07] | offhand | #9aa2ab | - |
| shieldBoss | sphere | [0.24, 0.32, 0.32] | offhand | #b4bbc3 | - |
| plume | cone | [0.2, 0.7, 0.2] | head | #b03030 | team-colour |

### Animation clips

#### clip 0: idle (0.35 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty 0 +-0.025 |
| spine | rx 0.03 +-0.025 @0.2 |
| head | ry 0 +-0.12 @0.6 |
| armL_u | rx -0.5 +-0.03 @0.4, rz 0.08 |
| armR_u | rx -0.25 +-0.03 @0.4, rz -0.08 |
| armL_l | rx -0.9 |
| armR_l | rx -0.55 |
| legL_u | rx 0.04 |
| legR_u | rx -0.04 |

#### clip 1: walk (1 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty 0 +-0.07, harmonic x2 |
| spine | rx 0.04, ry 0 +-0.1 @0.25 |
| legL_u | rx 0 +-0.6 |
| legR_u | rx 0 +-0.6 @0.5 |
| legL_l | rx 0.35 +-0.35 @0.2 |
| legR_l | rx 0.35 +-0.35 @0.7 |
| armL_u | rx -0.5 +-0.5 @0.5, rz 0.06 |
| armR_u | rx -0.25 +-0.5, rz -0.06 |
| armL_l | rx -0.9 +-0.15 @0.5 |
| armR_l | rx -0.55 +-0.15 |
| head | rx 0 +-0.04 @0.5 |

#### clip 2: run (1.45 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty -0.05 +-0.12, harmonic x2 |
| spine | rx 0.22 +-0.03, ry 0 +-0.14 @0.25 |
| legL_u | rx 0 +-0.93 |
| legR_u | rx 0 +-0.93 @0.5 |
| legL_l | rx 0.595 +-0.595 @0.2 |
| legR_l | rx 0.595 +-0.595 @0.7 |
| armL_u | rx -0.5 +-0.775 @0.5, rz 0.06 |
| armR_u | rx -0.25 +-0.775, rz -0.06 |
| armL_l | rx -0.9 +-0.232 @0.5 |
| armR_l | rx -0.55 +-0.232 |
| head | rx 0 +-0.062 @0.5 |

#### clip 3: attack (1.1 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| spine | rx 0.06 +-0.2, ry 0 +-0.12 |
| armR_u | rx -1.9 +-0.95 |
| armR_l | rx -0.5 +-0.45 |
| armL_u | rx -1.15 +-0.05 @0.3, rz 0.1 |
| armL_l | rx -0.9 |
| legL_u | rx -0.25 +-0.08 |
| legR_u | rx 0.3 +-0.08 |
| legL_l | rx 0.1 |
| legR_l | rx 0.15 |
| pelvis | ty -0.05 +-0.05 |
| head | rx 0.05 |

#### clip 4: die (0.5 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | rx -1.52, ty -1.5, tz -0.3 |
| spine | rx -0.1 |
| head | rx 0.3 |
| armL_u | rx 0.3, rz -1.1 |
| armR_u | rx -0.2, rz 1.2 |
| armL_l | rx 0.2 |
| armR_l | rx 0.1 |
| legL_u | rx 0.5, rz -0.15 |
| legR_u | rx -0.3, rz 0.2 |
| legL_l | rx 0.3 |
| legR_l | rx 0.6 |

## rifleman (modern)

Infantry with a rifle. Attack = aimed fire with recoil.

Mesh: 2096 triangles, 6288 vertices, 13 joints, 3.99 units tall.

Low-detail LOD (same skeleton, drawn beyond the crowd's lodDistance): 252 triangles, 756 vertices, 13 parts.

### Skeleton
```
- pelvis  offset [0, 1.75, 0]
  - spine  offset [0, 0.2, 0]
    - head  offset [0, 1.15, 0]
    - armL_u  offset [-0.62, 1, 0]
      - armL_l  offset [0, -0.72, 0]
    - armR_u  offset [0.62, 1, 0]
      - armR_l  offset [0, -0.72, 0]
  - legL_u  offset [-0.28, -0.1, 0]
    - legL_l  offset [0, -0.85, 0]
  - legR_u  offset [0.28, -0.1, 0]
    - legR_l  offset [0, -0.85, 0]
        - weapon  offset [0, -0.66, 0]
        - offhand  offset [0, -0.6, 0]
```

### Parts
| Part | Shape | Size | Joint | Colour | Notes |
|---|---|---|---|---|---|
| thigh | capsule | [0.42, 0.98, 0.42] | legL_u | #5b6a3b | mirrored to legR_u |
| shin | capsule | [0.34, 0.96, 0.36] | legL_l | #5b6a3b | mirrored to legR_l |
| bootShaft | frustum | [0.34, 0.38, 0.42] | legL_l | #1d1a16 | mirrored to legR_l |
| bootToe | sphere | [0.38, 0.24, 0.58] | legL_l | #1d1a16 | mirrored to legR_l |
| bootSole | box | [0.4, 0.07, 0.72] | legL_l | #15110d | mirrored to legR_l |
| kneePad | box | [0.34, 0.3, 0.14] | legL_l | #23251c | mirrored to legR_l |
| hips | sphere | [0.9, 0.56, 0.6] | pelvis | #5b6a3b | - |
| belt | box | [1, 0.16, 0.64] | spine | #2c2f22 | - |
| holster | box | [0.14, 0.4, 0.26] | spine | #1f2118 | - |
| chest | sphere | [1.04, 1.34, 0.7] | spine | #5b6a3b | - |
| plateCarrier | box | [0.98, 0.98, 0.6] | spine | #3c4230 | - |
| pouchL | box | [0.24, 0.32, 0.13] | spine | #2f3326 | - |
| pouchM | box | [0.24, 0.32, 0.13] | spine | #2f3326 | - |
| pouchR | box | [0.24, 0.32, 0.13] | spine | #2f3326 | - |
| radio | box | [0.16, 0.34, 0.12] | spine | #1b1c1e | - |
| pack | box | [0.8, 0.98, 0.44] | spine | #4a4531 | - |
| bedroll | cylinder | [0.26, 0.82, 0.26] | spine | #3b3a2a | - |
| upperArm | capsule | [0.34, 0.84, 0.34] | armL_u | #5b6a3b | mirrored to armR_u |
| teamPatch | box | [0.05, 0.22, 0.22] | armL_u | #b03030 | team-colour |
| foreArm | capsule | [0.29, 0.78, 0.29] | armL_l | #5b6a3b | mirrored to armR_l |
| glove | sphere | [0.28, 0.32, 0.28] | armL_l | #1c1c1c | mirrored to armR_l |
| neck | capsule | [0.26, 0.5, 0.26] | head | #d2a07e | - |
| face | sphere | [0.5, 0.58, 0.54] | head | #d2a07e | - |
| nose | box | [0.08, 0.14, 0.1] | head | #d2a07e | - |
| goggles | box | [0.52, 0.13, 0.1] | head | #101214 | - |
| helmet | sphere | [0.76, 0.66, 0.84] | head | #5b6a3b | - |
| helmetRim | frustum | [0.78, 0.07, 0.86] | head | #3c4230 | - |
| helmetBand | frustum | [0.78, 0.09, 0.8] | head | #b03030 | team-colour |
| nvgMount | box | [0.18, 0.14, 0.14] | head | #1b1c1e | - |
| receiver | box | [0.13, 0.22, 0.66] | weapon | #202226 | - |
| handguard | box | [0.14, 0.15, 0.58] | weapon | #2a2c30 | - |
| barrel | capsule | [0.06, 0.62, 0.06] | weapon | #15161a | - |
| muzzle | cylinder | [0.1, 0.18, 0.1] | weapon | #101114 | - |
| stock | box | [0.11, 0.26, 0.5] | weapon | #2a2c30 | - |
| grip | box | [0.1, 0.3, 0.12] | weapon | #2a2c30 | - |
| magazine | box | [0.1, 0.38, 0.15] | weapon | #1d1e21 | - |
| opticBody | box | [0.12, 0.14, 0.34] | weapon | #15161a | - |
| opticLens | sphere | [0.1, 0.1, 0.05] | weapon | #203040 | - |

### Animation clips

#### clip 0: idle (0.35 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty 0 +-0.025 |
| spine | rx 0.03 +-0.025 @0.2 |
| head | ry 0 +-0.12 @0.6 |
| armL_u | rx -0.9 +-0.03 @0.4, rz 0.08 |
| armR_u | rx -0.7 +-0.03 @0.4, rz -0.08 |
| armL_l | rx -0.8 |
| armR_l | rx -0.9 |
| legL_u | rx 0.04 |
| legR_u | rx -0.04 |

#### clip 1: walk (1 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty 0 +-0.07, harmonic x2 |
| spine | rx 0.04, ry 0 +-0.1 @0.25 |
| legL_u | rx 0 +-0.6 |
| legR_u | rx 0 +-0.6 @0.5 |
| legL_l | rx 0.35 +-0.35 @0.2 |
| legR_l | rx 0.35 +-0.35 @0.7 |
| armL_u | rx -0.9 +-0.5 @0.5, rz 0.06 |
| armR_u | rx -0.7 +-0.5, rz -0.06 |
| armL_l | rx -0.8 +-0.15 @0.5 |
| armR_l | rx -0.9 +-0.15 |
| head | rx 0 +-0.04 @0.5 |

#### clip 2: run (1.45 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty -0.05 +-0.12, harmonic x2 |
| spine | rx 0.22 +-0.03, ry 0 +-0.14 @0.25 |
| legL_u | rx 0 +-0.93 |
| legR_u | rx 0 +-0.93 @0.5 |
| legL_l | rx 0.595 +-0.595 @0.2 |
| legR_l | rx 0.595 +-0.595 @0.7 |
| armL_u | rx -0.9 +-0.775 @0.5, rz 0.06 |
| armR_u | rx -0.7 +-0.775, rz -0.06 |
| armL_l | rx -0.8 +-0.232 @0.5 |
| armR_l | rx -0.9 +-0.232 |
| head | rx 0 +-0.062 @0.5 |

#### clip 3: attack (1.6 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| spine | rx 0.04 +-0.03 |
| armR_u | rx -1.4 +-0.07, rz -0.15 |
| armR_l | rx -0.25 +-0.07 |
| armL_u | rx -1.35 +-0.06, rz 0.55 |
| armL_l | rx -0.2 +-0.05 |
| head | rx 0.04, ry -0.12 |
| legL_u | rx -0.2 |
| legR_u | rx 0.25 |
| legL_l | rx 0.12 |
| legR_l | rx 0.18 |
| pelvis | ty -0.12 |

#### clip 4: die (0.5 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | rx -1.52, ty -1.5, tz -0.3 |
| spine | rx -0.1 |
| head | rx 0.3 |
| armL_u | rx 0.3, rz -1.1 |
| armR_u | rx -0.2, rz 1.2 |
| armL_l | rx 0.2 |
| armR_l | rx 0.1 |
| legL_u | rx 0.5, rz -0.15 |
| legR_u | rx -0.3, rz 0.2 |
| legL_l | rx 0.3 |
| legR_l | rx 0.6 |

## archer (medieval)

Ranged infantry with a longbow. Attack = draw and loose an arrow (defenders on the walls use it).

Mesh: 2128 triangles, 6384 vertices, 13 joints, 4.301 units tall.

Low-detail LOD (same skeleton, drawn beyond the crowd's lodDistance): 228 triangles, 684 vertices, 12 parts.

### Skeleton
```
- pelvis  offset [0, 1.75, 0]
  - spine  offset [0, 0.2, 0]
    - head  offset [0, 1.15, 0]
    - armL_u  offset [-0.62, 1, 0]
      - armL_l  offset [0, -0.72, 0]
    - armR_u  offset [0.62, 1, 0]
      - armR_l  offset [0, -0.72, 0]
  - legL_u  offset [-0.28, -0.1, 0]
    - legL_l  offset [0, -0.85, 0]
  - legR_u  offset [0.28, -0.1, 0]
    - legR_l  offset [0, -0.85, 0]
        - weapon  offset [0, -0.66, 0]
        - offhand  offset [0, -0.6, 0]
```

### Parts
| Part | Shape | Size | Joint | Colour | Notes |
|---|---|---|---|---|---|
| thigh | capsule | [0.42, 0.98, 0.42] | legL_u | #4a4034 | mirrored to legR_u |
| shin | capsule | [0.34, 0.96, 0.36] | legL_l | #4a4034 | mirrored to legR_l |
| bootShaft | frustum | [0.34, 0.38, 0.42] | legL_l | #3a2a1a | mirrored to legR_l |
| bootToe | sphere | [0.38, 0.24, 0.58] | legL_l | #3a2a1a | mirrored to legR_l |
| bootSole | box | [0.4, 0.07, 0.72] | legL_l | #15110d | mirrored to legR_l |
| hips | sphere | [0.9, 0.56, 0.6] | pelvis | #4a4034 | - |
| gambesonSkirt | frustum | [0.9, 0.55, 1.08] | pelvis | #8a6f4a | - |
| belt | box | [1, 0.14, 0.64] | spine | #3b2a1c | - |
| buckle | box | [0.14, 0.13, 0.05] | spine | #c2a24a | - |
| chest | sphere | [1.04, 1.34, 0.7] | spine | #8a6f4a | - |
| jerkin | box | [0.9, 1, 0.62] | spine | #5a4028 | - |
| sash | box | [1, 0.18, 0.7] | spine | #b03030 | team-colour |
| quiver | cylinder | [0.26, 0.95, 0.26] | spine | #4a3524 | - |
| fletching | box | [0.2, 0.22, 0.14] | spine | #e8e0cc | - |
| strap | box | [0.1, 1.3, 0.72] | spine | #2f2218 | - |
| upperArm | capsule | [0.34, 0.84, 0.34] | armL_u | #8a6f4a | mirrored to armR_u |
| foreArm | capsule | [0.29, 0.78, 0.29] | armL_l | #8a6f4a | mirrored to armR_l |
| bracer | cylinder | [0.33, 0.4, 0.33] | armL_l | #3b2a1c | mirrored to armR_l |
| glove | sphere | [0.28, 0.32, 0.28] | armL_l | #2f2218 | mirrored to armR_l |
| neck | capsule | [0.26, 0.5, 0.26] | head | #d2a07e | - |
| face | sphere | [0.5, 0.58, 0.54] | head | #d2a07e | - |
| nose | box | [0.08, 0.14, 0.1] | head | #d2a07e | - |
| hood | sphere | [0.7, 0.66, 0.78] | head | #b03030 | team-colour |
| hoodCowl | frustum | [0.66, 0.34, 0.9] | head | #b03030 | team-colour |
| bowGrip | cylinder | [0.12, 0.3, 0.12] | offhand | #2a1c12 | - |
| bowLimbU | capsule | [0.09, 1, 0.09] | offhand | #6b4a2a | - |
| bowLimbL | capsule | [0.09, 1, 0.09] | offhand | #6b4a2a | - |
| bowString | box | [0.015, 0.015, 2.1] | offhand | #e8e0cc | - |
| arrowShaft | cylinder | [0.035, 1.5, 0.035] | offhand | #9a7b4f | - |
| arrowHead | cone | [0.09, 0.22, 0.09] | offhand | #b4bbc3 | - |
| hoodFeather | cone | [0.1, 0.7, 0.1] | head | #eae4d0 | - |

### Animation clips

#### clip 0: idle (0.35 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty 0 +-0.025 |
| spine | rx 0.03 +-0.025 @0.2 |
| head | ry 0 +-0.12 @0.6 |
| armL_u | rx -0.5 +-0.03 @0.4, rz 0.08 |
| armR_u | rx -0.25 +-0.03 @0.4, rz -0.08 |
| armL_l | rx -0.9 |
| armR_l | rx -0.55 |
| legL_u | rx 0.04 |
| legR_u | rx -0.04 |

#### clip 1: walk (1 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty 0 +-0.07, harmonic x2 |
| spine | rx 0.04, ry 0 +-0.1 @0.25 |
| legL_u | rx 0 +-0.6 |
| legR_u | rx 0 +-0.6 @0.5 |
| legL_l | rx 0.35 +-0.35 @0.2 |
| legR_l | rx 0.35 +-0.35 @0.7 |
| armL_u | rx -0.5 +-0.5 @0.5, rz 0.06 |
| armR_u | rx -0.25 +-0.5, rz -0.06 |
| armL_l | rx -0.9 +-0.15 @0.5 |
| armR_l | rx -0.55 +-0.15 |
| head | rx 0 +-0.04 @0.5 |

#### clip 2: run (1.45 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty -0.05 +-0.12, harmonic x2 |
| spine | rx 0.22 +-0.03, ry 0 +-0.14 @0.25 |
| legL_u | rx 0 +-0.93 |
| legR_u | rx 0 +-0.93 @0.5 |
| legL_l | rx 0.595 +-0.595 @0.2 |
| legR_l | rx 0.595 +-0.595 @0.7 |
| armL_u | rx -0.5 +-0.775 @0.5, rz 0.06 |
| armR_u | rx -0.25 +-0.775, rz -0.06 |
| armL_l | rx -0.9 +-0.232 @0.5 |
| armR_l | rx -0.55 +-0.232 |
| head | rx 0 +-0.062 @0.5 |

#### clip 3: attack (1.1 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| spine | rx 0.03, ry -0.35 |
| head | ry 0.35 |
| armL_u | rx -1.52, rz 0.12 |
| armL_l | rx -0.08 |
| armR_u | rx -1.35 +-0.1, rz 0.55 |
| armR_l | rx -2.1 +-0.28 @0.25 |
| legL_u | rx -0.15 |
| legR_u | rx 0.2 |
| legL_l | rx 0.1 |
| legR_l | rx 0.12 |
| pelvis | ty -0.06 |

#### clip 4: die (0.5 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | rx -1.52, ty -1.5, tz -0.3 |
| spine | rx -0.1 |
| head | rx 0.3 |
| armL_u | rx 0.3, rz -1.1 |
| armR_u | rx -0.2, rz 1.2 |
| armL_l | rx 0.2 |
| armR_l | rx 0.1 |
| legL_u | rx 0.5, rz -0.15 |
| legR_u | rx -0.3, rz 0.2 |
| legL_l | rx 0.3 |
| legR_l | rx 0.6 |

## legionary (ancient)

Roman legionary: lorica segmentata, scutum and pilum. Attack = overhand pilum stab.

Mesh: 7318 triangles, 21954 vertices, 13 joints, 5.12 units tall.

Low-detail LOD (same skeleton, drawn beyond the crowd's lodDistance): 240 triangles, 720 vertices, 12 parts.

### Skeleton
```
- pelvis  offset [0, 1.9, 0]
  - spine  offset [0, 0.18, 0]
    - head  offset [0, 1.02, 0]
    - armL_u  offset [-0.36, 0.87, 0]
      - armL_l  offset [0, -0.68, 0]
    - armR_u  offset [0.36, 0.87, 0]
      - armR_l  offset [0, -0.68, 0]
  - legL_u  offset [-0.2, -0.1, 0]
    - legL_l  offset [0, -0.78, 0]
  - legR_u  offset [0.2, -0.1, 0]
    - legR_l  offset [0, -0.78, 0]
        - weapon  offset [0, -0.58, 0]
        - offhand  offset [0, -0.54, 0]
```

### Parts
| Part | Shape | Size | Joint | Colour | Notes |
|---|---|---|---|---|---|
| thigh | capsule | [0.36, 0.94, 0.38] | legL_u | #d2a07e | mirrored to legR_u |
| shin | capsule | [0.25, 0.98, 0.27] | legL_l | #d2a07e | mirrored to legR_l |
| calf | sphere | [0.29, 0.5, 0.3] | legL_l | #d2a07e | mirrored to legR_l |
| kneecap | sphere | [0.25, 0.24, 0.24] | legL_l | #d2a07e | mirrored to legR_l |
| foot | sphere | [0.25, 0.15, 0.5] | legL_l | #d2a07e | mirrored to legR_l |
| sole | box | [0.28, 0.05, 0.58] | legL_l | #4a3020 | mirrored to legR_l |
| ankleStrap | frustum | [0.27, 0.08, 0.29] | legL_l | #6b4426 | mirrored to legR_l |
| shinStrap | frustum | [0.27, 0.07, 0.29] | legL_l | #6b4426 | mirrored to legR_l |
| footStrapA | box | [0.27, 0.035, 0.07] | legL_l | #6b4426 | mirrored to legR_l |
| footStrapB | box | [0.26, 0.035, 0.07] | legL_l | #6b4426 | mirrored to legR_l |
| tunicSkirt | lathe | [1, 1, 0.8] | pelvis | #b03030 | team-colour |
| hips | sphere | [0.76, 0.42, 0.52] | pelvis | #8a2626 | team-colour |
| belt | box | [0.74, 0.12, 0.5] | spine | #6b4426 | - |
| beltPlateL | box | [0.14, 0.1, 0.04] | spine | #b8964a | - |
| beltPlateR | box | [0.14, 0.1, 0.04] | spine | #b8964a | - |
| beltBuckle | box | [0.11, 0.11, 0.045] | spine | #b8964a | - |
| apronStrap0 | box | [0.08, 0.64, 0.03] | pelvis | #6b4426 | - |
| stud0_0 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| stud0_1 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| stud0_2 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| disc0 | cylinder | [0.075, 0.025, 0.075] | pelvis | #b8964a | - |
| apronStrap1 | box | [0.08, 0.64, 0.03] | pelvis | #6b4426 | - |
| stud1_0 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| stud1_1 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| stud1_2 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| disc1 | cylinder | [0.075, 0.025, 0.075] | pelvis | #b8964a | - |
| apronStrap2 | box | [0.08, 0.64, 0.03] | pelvis | #6b4426 | - |
| stud2_0 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| stud2_1 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| stud2_2 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| disc2 | cylinder | [0.075, 0.025, 0.075] | pelvis | #b8964a | - |
| apronStrap3 | box | [0.08, 0.64, 0.03] | pelvis | #6b4426 | - |
| stud3_0 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| stud3_1 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| stud3_2 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| disc3 | cylinder | [0.075, 0.025, 0.075] | pelvis | #b8964a | - |
| apronStrap4 | box | [0.08, 0.64, 0.03] | pelvis | #6b4426 | - |
| stud4_0 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| stud4_1 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| stud4_2 | sphere | [0.05, 0.05, 0.03] | pelvis | #b8964a | - |
| disc4 | cylinder | [0.075, 0.025, 0.075] | pelvis | #b8964a | - |
| tunicChest | sphere | [0.54, 0.9, 0.4] | spine | #b03030 | team-colour |
| lorica | lathe | [1, 1, 0.8] | spine | #aeb4ba | - |
| collarPlate | sphere | [0.74, 0.14, 0.5] | spine | #aeb4ba | - |
| scarf | frustum | [0.26, 0.17, 0.34] | spine | #b03030 | team-colour |
| baldric | box | [0.07, 1.05, 0.03] | spine | #6b4426 | - |
| baldricBuckle | box | [0.1, 0.07, 0.04] | spine | #b8964a | - |
| scabbard | box | [0.1, 0.72, 0.13] | pelvis | #3a2416 | - |
| scabbardBand | box | [0.12, 0.06, 0.15] | pelvis | #b8964a | - |
| chape | cone | [0.11, 0.13, 0.14] | pelvis | #b8964a | - |
| gladiusGrip | cylinder | [0.06, 0.24, 0.06] | pelvis | #e6dcc4 | - |
| gladiusPommel | sphere | [0.1, 0.1, 0.1] | pelvis | #3a2416 | - |
| sleeve | capsule | [0.31, 0.52, 0.31] | armL_u | #b03030 | team-colour, mirrored to armR_u |
| upperArm | capsule | [0.24, 0.8, 0.24] | armL_u | #d2a07e | mirrored to armR_u |
| foreArm | capsule | [0.2, 0.7, 0.2] | armL_l | #d2a07e | mirrored to armR_l |
| hand | sphere | [0.17, 0.24, 0.15] | armL_l | #d2a07e | mirrored to armR_l |
| shoulderPlate1 | sphere | [0.44, 0.12, 0.48] | armL_u | #aeb4ba | mirrored to armR_u |
| shoulderPlate2 | sphere | [0.48, 0.12, 0.5] | armL_u | #aeb4ba | mirrored to armR_u |
| shoulderPlate3 | sphere | [0.52, 0.12, 0.52] | armL_u | #aeb4ba | mirrored to armR_u |
| shoulderStud | sphere | [0.05, 0.05, 0.05] | armL_u | #b8964a | mirrored to armR_u |
| neck | capsule | [0.17, 0.36, 0.17] | head | #d2a07e | - |
| face | sphere | [0.3, 0.42, 0.34] | head | #d2a07e | - |
| nose | box | [0.045, 0.09, 0.05] | head | #d2a07e | - |
| eyeL | sphere | [0.05, 0.03, 0.025] | head | #1c140e | mirrored to head |
| browL | box | [0.1, 0.02, 0.03] | head | #3a2a1c | mirrored to head |
| mouth | box | [0.09, 0.016, 0.02] | head | #7a3b30 | - |
| beard | sphere | [0.25, 0.13, 0.2] | head | #7a5c44 | - |
| helmDome | lathe | [1, 1, 1.12] | head | #aeb4ba | - |
| helmInner | lathe | [1, 1, 1.12] | head | #4a4e54 | - |
| browBand | lathe | [1, 1, 1.12] | head | #b8964a | - |
| helmKnob | sphere | [0.07, 0.05, 0.07] | head | #b8964a | - |
| helmRib | arc | [0.5, 0.03, 0.02] | head | #b8964a | - |
| neckGuard | arc | [0.5, 0.2, 0.025] | head | #aeb4ba | - |
| neckGuardRim | arc | [0.52, 0.03, 0.045] | head | #b8964a | - |
| cheek | arc | [0.2, 0.28, 0.025] | head | #aeb4ba | mirrored to head |
| cheekRim | arc | [0.21, 0.03, 0.045] | head | #b8964a | mirrored to head |
| pilumShaft | cylinder | [0.06, 2.9, 0.06] | weapon | #6a4a2a | - |
| pilumSocket | cylinder | [0.09, 0.4, 0.09] | weapon | #5a4a3a | - |
| pilumWeight | sphere | [0.16, 0.16, 0.16] | weapon | #8d9298 | - |
| pilumShank | cylinder | [0.028, 1, 0.028] | weapon | #6d7378 | - |
| pilumHead | cone | [0.08, 0.26, 0.08] | weapon | #c8cdd2 | - |
| pilumSpike | cone | [0.06, 0.24, 0.06] | weapon | #8d9298 | - |
| handWrap | cylinder | [0.085, 0.24, 0.085] | weapon | #6b4426 | - |
| scutumBoard | arc | [1.05, 1.9, 0.06] | offhand | #b03030 | team-colour |
| rimTop | arc | [1.07, 0.05, 0.09] | offhand | #b8964a | - |
| rimBottom | arc | [1.07, 0.05, 0.09] | offhand | #b8964a | - |
| rimLeft | box | [0.045, 1.9, 0.09] | offhand | #b8964a | - |
| rimRight | box | [0.045, 1.9, 0.09] | offhand | #b8964a | - |
| boss | lathe | [1, 1, 1] | offhand | #d1ac45 | - |
| bossRing | cylinder | [0.42, 0.02, 0.42] | offhand | #c9a23a | - |
| plateBand | box | [0.2, 0.06, 0.02] | offhand | #c9a23a | - |
| wing-1_0 | sphere | [0.27, 0.075, 0.025] | offhand | #c9a23a | - |
| wing-1_1 | sphere | [0.3, 0.075, 0.025] | offhand | #c9a23a | - |
| wing-1_2 | sphere | [0.27, 0.075, 0.025] | offhand | #c9a23a | - |
| wing1_0 | sphere | [0.27, 0.075, 0.025] | offhand | #c9a23a | - |
| wing1_1 | sphere | [0.3, 0.075, 0.025] | offhand | #c9a23a | - |
| wing1_2 | sphere | [0.27, 0.075, 0.025] | offhand | #c9a23a | - |
| bolt-1 | box | [0.026, 0.46, 0.02] | offhand | #c9a23a | - |
| barb-1-1 | box | [0.026, 0.22, 0.02] | offhand | #c9a23a | - |
| barb-11 | box | [0.026, 0.22, 0.02] | offhand | #c9a23a | - |
| boltTip-1 | cone | [0.06, 0.12, 0.06] | offhand | #c9a23a | - |
| bolt1 | box | [0.026, 0.46, 0.02] | offhand | #c9a23a | - |
| barb1-1 | box | [0.026, 0.22, 0.02] | offhand | #c9a23a | - |
| barb11 | box | [0.026, 0.22, 0.02] | offhand | #c9a23a | - |
| boltTip1 | cone | [0.06, 0.12, 0.06] | offhand | #c9a23a | - |
| drawnGrip | capsule | [0.08, 0.34, 0.08] | weapon | #2a1c12 | - |
| drawnGuard | box | [0.34, 0.07, 0.1] | weapon | #b8964a | - |
| drawnPommel | sphere | [0.13, 0.13, 0.13] | weapon | #b8964a | - |
| drawnBlade | box | [0.13, 1.1, 0.03] | weapon | #dfe4ea | - |
| crest | box | [0.1, 0.4, 0.64] | head | #b03030 | team-colour |
| crestBase | box | [0.07, 0.08, 0.68] | head | #b8964a | - |
| centurionCloak | box | [0.72, 1.7, 0.05] | spine | #b03030 | team-colour |
| plume | cone | [0.13, 0.4, 0.13] | head | #e8e2d0 | - |

### Animation clips

#### clip 0: idle (0.35 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty 0 +-0.025 |
| spine | rx 0.03 +-0.025 @0.2 |
| head | ry 0 +-0.12 @0.6 |
| armL_u | rx -0.45 +-0.03 @0.4, rz 0.08 |
| armR_u | rx -0.1 +-0.03 @0.4, rz -0.08 |
| armL_l | rx -1.05 |
| armR_l | rx -0.16 |
| legL_u | rx 0.04 |
| legR_u | rx -0.04 |

#### clip 1: walk (1 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty 0 +-0.07, harmonic x2 |
| spine | rx 0.04, ry 0 +-0.1 @0.25 |
| legL_u | rx 0 +-0.6 |
| legR_u | rx 0 +-0.6 @0.5 |
| legL_l | rx 0.35 +-0.35 @0.2 |
| legR_l | rx 0.35 +-0.35 @0.7 |
| armL_u | rx -0.45 +-0.5 @0.5, rz 0.06 |
| armR_u | rx -0.1 +-0.5, rz -0.06 |
| armL_l | rx -1.05 +-0.15 @0.5 |
| armR_l | rx -0.16 +-0.15 |
| head | rx 0 +-0.04 @0.5 |

#### clip 2: run (1.45 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty -0.05 +-0.12, harmonic x2 |
| spine | rx 0.22 +-0.03, ry 0 +-0.14 @0.25 |
| legL_u | rx 0 +-0.93 |
| legR_u | rx 0 +-0.93 @0.5 |
| legL_l | rx 0.595 +-0.595 @0.2 |
| legR_l | rx 0.595 +-0.595 @0.7 |
| armL_u | rx -0.45 +-0.775 @0.5, rz 0.06 |
| armR_u | rx -0.1 +-0.775, rz -0.06 |
| armL_l | rx -1.05 +-0.232 @0.5 |
| armR_l | rx -0.16 +-0.232 |
| head | rx 0 +-0.062 @0.5 |

#### clip 3: attack (1 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| spine | rx 0.12 +-0.14, ry -0.25 |
| armR_u | rx -1.55 +-0.7 |
| armR_l | rx -0.9 +-0.5 |
| armL_u | rx -0.5 +-0.04 @0.3, rz 0.1 |
| armL_l | rx -1 |
| legL_u | rx -0.3 +-0.06 |
| legR_u | rx 0.3 +-0.06 |
| legL_l | rx 0.12 |
| legR_l | rx 0.18 |
| pelvis | ty -0.06 +-0.04 |
| head | rx 0.05 |

#### clip 4: die (0.5 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | rx -1.52, ty -1.5, tz -0.3 |
| spine | rx -0.1 |
| head | rx 0.3 |
| armL_u | rx 0.3, rz -1.1 |
| armR_u | rx -0.2, rz 1.2 |
| armL_l | rx 0.2 |
| armR_l | rx 0.1 |
| legL_u | rx 0.5, rz -0.15 |
| legR_u | rx -0.3, rz 0.2 |
| legL_l | rx 0.3 |
| legR_l | rx 0.6 |

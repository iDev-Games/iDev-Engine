# Model catalogue

> GENERATED FILE - do not edit by hand. Regenerate with `npm run ai -- docs` after changing any model or clip.
> Source of truth: `src/modeling/registry.ts` (units), `src/modeling/humanoid.ts` (models), `src/animation/clips.ts` (clips).

Conventions: 1 unit = one physics cell (about 0.5 m). Model space is +Y up, +Z forward (the way the unit faces), the "L" side is -X.
Rotation channels are radians: `rx > 0` swings a hanging limb backwards and tilts an upright part forwards; `rz > 0` swings a hanging limb towards +X.
A clip channel is `base +-amp @phase`: `angle = base + amp * sin(2 pi (harmonic * cycle + phase))`.

To look at a model: `npm run ai -- shot --query "?demo=models" --hide-hud --out ai-out/models.png` (each unit in every clip, left to right in clip-id order).

| Unit | Era | Role | Triangles | Vertices | Joints | Height |
|---|---|---|---|---|---|---|
| footman | medieval | Infantry with sword and shield. Attack = overhead chops. | 2608 | 7824 | 13 | 4.13 |
| rifleman | modern | Infantry with a rifle. Attack = aimed fire with recoil. | 2228 | 6684 | 13 | 3.68 |
| archer | medieval | Ranged infantry with a longbow. Attack = draw and loose an arrow (defenders on the walls use it). | 2268 | 6804 | 13 | 3.882 |
| legionary | ancient | Roman legionary: lorica segmentata, scutum and pilum. Attack = overhand pilum stab. | 7318 | 21954 | 13 | 5.12 |
| lowpoly-legionary | ancient | Roman legionary in the faceted low-poly style, built from placed vertices (modeling/lowpolyHuman.ts): banded plate, shoulder tiers, cape, helmet, curved shield, gladius. Same skeleton and clips as the realistic legionary (no pilum). | 4828 | 14484 | 17 | 3.757 |
| lowpoly-brawler | modern | Bare-chested bruiser in shorts and boots, the style reference for the low-poly human (built from placed vertices). Plays the footman clips. | 1844 | 5532 | 13 | 3.684 |

## footman (medieval)

Infantry with sword and shield. Attack = overhead chops.

Mesh: 2608 triangles, 7824 vertices, 13 joints, 4.13 units tall.

Low-detail LOD (same skeleton, drawn beyond the crowd's lodDistance): 216 triangles, 648 vertices, 11 parts.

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
| thigh | capsule | [0.36, 0.94, 0.38] | legL_u | #3a3640 | mirrored to legR_u |
| shin | capsule | [0.25, 0.98, 0.27] | legL_l | #3a3640 | mirrored to legR_l |
| bootShaft | frustum | [0.27, 0.44, 0.31] | legL_l | #35261a | mirrored to legR_l |
| bootToe | sphere | [0.28, 0.17, 0.52] | legL_l | #35261a | mirrored to legR_l |
| bootSole | box | [0.29, 0.05, 0.6] | legL_l | #15110d | mirrored to legR_l |
| kneeCop | sphere | [0.29, 0.25, 0.28] | legL_l | #a9b0b8 | mirrored to legR_l |
| greave | frustum | [0.25, 0.62, 0.3] | legL_l | #9aa2ab | mirrored to legR_l |
| neck | capsule | [0.17, 0.36, 0.17] | head | #d2a07e | - |
| face | sphere | [0.3, 0.42, 0.34] | head | #d2a07e | - |
| nose | box | [0.045, 0.09, 0.05] | head | #d2a07e | - |
| eyeL | sphere | [0.05, 0.03, 0.025] | head | #1c140e | mirrored to head |
| browL | box | [0.1, 0.02, 0.03] | head | #3a2a1c | mirrored to head |
| mouth | box | [0.09, 0.016, 0.02] | head | #7a3b30 | - |
| upperArm | capsule | [0.26, 0.8, 0.26] | armL_u | #8d939b | mirrored to armR_u |
| foreArm | capsule | [0.2, 0.7, 0.2] | armL_l | #9aa2ab | mirrored to armR_l |
| hand | sphere | [0.18, 0.25, 0.16] | armL_l | #2f2218 | mirrored to armR_l |
| hips | sphere | [0.76, 0.42, 0.52] | pelvis | #3a3640 | - |
| mailSkirt | lathe | [1, 1, 0.8] | pelvis | #8d939b | - |
| tabardSkirtFront | box | [0.5, 0.74, 0.03] | pelvis | #b03030 | team-colour |
| tabardSkirtBack | box | [0.5, 0.74, 0.03] | pelvis | #b03030 | team-colour |
| belt | box | [0.74, 0.12, 0.5] | spine | #3b2a1c | - |
| buckle | box | [0.1, 0.1, 0.04] | spine | #c2a24a | - |
| chest | sphere | [0.74, 1.04, 0.5] | spine | #8d939b | - |
| tabardFront | box | [0.56, 0.86, 0.03] | spine | #b03030 | team-colour |
| tabardBack | box | [0.56, 0.86, 0.03] | spine | #b03030 | team-colour |
| cloak | box | [0.66, 1.5, 0.04] | spine | #5a2420 | - |
| pauldron | sphere | [0.34, 0.2, 0.36] | armL_u | #a9b0b8 | mirrored to armR_u |
| coif | frustum | [0.3, 0.3, 0.42] | head | #8d939b | - |
| helmDome | sphere | [0.4, 0.3, 0.44] | head | #a9b0b8 | - |
| helmBrim | frustum | [0.4, 0.035, 0.5] | head | #a9b0b8 | - |
| nasal | box | [0.035, 0.22, 0.03] | head | #a9b0b8 | - |
| grip | capsule | [0.08, 0.3, 0.08] | weapon | #2a1c12 | - |
| pommel | sphere | [0.12, 0.12, 0.12] | weapon | #c2a24a | - |
| crossguard | box | [0.42, 0.06, 0.09] | weapon | #c2a24a | - |
| blade | box | [0.1, 1.45, 0.025] | weapon | #dfe4ea | - |
| fuller | box | [0.03, 1.1, 0.03] | weapon | #8b9199 | - |
| shieldBoard | box | [0.07, 1.3, 0.8] | offhand | #b03030 | team-colour |
| shieldRimTop | box | [0.1, 0.05, 0.86] | offhand | #9aa2ab | - |
| shieldRimBottom | box | [0.1, 0.05, 0.86] | offhand | #9aa2ab | - |
| shieldRimFront | box | [0.1, 1.35, 0.05] | offhand | #9aa2ab | - |
| shieldRimBack | box | [0.1, 1.35, 0.05] | offhand | #9aa2ab | - |
| shieldBoss | sphere | [0.16, 0.22, 0.22] | offhand | #b4bbc3 | - |
| plume | cone | [0.13, 0.5, 0.13] | head | #b03030 | team-colour |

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

Mesh: 2228 triangles, 6684 vertices, 13 joints, 3.68 units tall.

Low-detail LOD (same skeleton, drawn beyond the crowd's lodDistance): 252 triangles, 756 vertices, 13 parts.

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
| thigh | capsule | [0.36, 0.94, 0.38] | legL_u | #5b6a3b | mirrored to legR_u |
| shin | capsule | [0.25, 0.98, 0.27] | legL_l | #5b6a3b | mirrored to legR_l |
| bootShaft | frustum | [0.27, 0.44, 0.31] | legL_l | #1d1a16 | mirrored to legR_l |
| bootToe | sphere | [0.28, 0.17, 0.52] | legL_l | #1d1a16 | mirrored to legR_l |
| bootSole | box | [0.29, 0.05, 0.6] | legL_l | #15110d | mirrored to legR_l |
| kneePad | box | [0.25, 0.2, 0.1] | legL_l | #23251c | mirrored to legR_l |
| neck | capsule | [0.17, 0.36, 0.17] | head | #d2a07e | - |
| face | sphere | [0.3, 0.42, 0.34] | head | #d2a07e | - |
| nose | box | [0.045, 0.09, 0.05] | head | #d2a07e | - |
| eyeL | sphere | [0.05, 0.03, 0.025] | head | #1c140e | mirrored to head |
| browL | box | [0.1, 0.02, 0.03] | head | #3a2a1c | mirrored to head |
| mouth | box | [0.09, 0.016, 0.02] | head | #7a3b30 | - |
| upperArm | capsule | [0.26, 0.8, 0.26] | armL_u | #5b6a3b | mirrored to armR_u |
| foreArm | capsule | [0.2, 0.7, 0.2] | armL_l | #5b6a3b | mirrored to armR_l |
| hand | sphere | [0.18, 0.25, 0.16] | armL_l | #1c1c1c | mirrored to armR_l |
| hips | sphere | [0.76, 0.42, 0.52] | pelvis | #5b6a3b | - |
| belt | box | [0.74, 0.12, 0.5] | spine | #2c2f22 | - |
| holster | box | [0.1, 0.3, 0.18] | spine | #1f2118 | - |
| chest | sphere | [0.72, 1.02, 0.48] | spine | #5b6a3b | - |
| plateCarrier | box | [0.7, 0.68, 0.44] | spine | #3c4230 | - |
| pouchL | box | [0.17, 0.22, 0.09] | spine | #2f3326 | - |
| pouchM | box | [0.17, 0.22, 0.09] | spine | #2f3326 | - |
| pouchR | box | [0.17, 0.22, 0.09] | spine | #2f3326 | - |
| radio | box | [0.11, 0.24, 0.08] | spine | #1b1c1e | - |
| pack | box | [0.56, 0.7, 0.3] | spine | #4a4531 | - |
| bedroll | cylinder | [0.17, 0.6, 0.17] | spine | #3b3a2a | - |
| teamPatch | box | [0.04, 0.16, 0.16] | armL_u | #b03030 | team-colour |
| goggles | box | [0.32, 0.08, 0.07] | head | #101214 | - |
| helmet | sphere | [0.42, 0.36, 0.5] | head | #5b6a3b | - |
| helmetRim | frustum | [0.43, 0.05, 0.5] | head | #3c4230 | - |
| helmetBand | frustum | [0.43, 0.06, 0.46] | head | #b03030 | team-colour |
| nvgMount | box | [0.11, 0.09, 0.09] | head | #1b1c1e | - |
| receiver | box | [0.1, 0.17, 0.52] | weapon | #202226 | - |
| handguard | box | [0.11, 0.12, 0.46] | weapon | #2a2c30 | - |
| barrel | capsule | [0.045, 0.5, 0.045] | weapon | #15161a | - |
| muzzle | cylinder | [0.08, 0.14, 0.08] | weapon | #101114 | - |
| stock | box | [0.09, 0.2, 0.4] | weapon | #2a2c30 | - |
| grip | box | [0.08, 0.24, 0.1] | weapon | #2a2c30 | - |
| magazine | box | [0.08, 0.3, 0.12] | weapon | #1d1e21 | - |
| opticBody | box | [0.1, 0.11, 0.27] | weapon | #15161a | - |
| opticLens | sphere | [0.08, 0.08, 0.04] | weapon | #203040 | - |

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

Mesh: 2268 triangles, 6804 vertices, 13 joints, 3.882 units tall.

Low-detail LOD (same skeleton, drawn beyond the crowd's lodDistance): 228 triangles, 684 vertices, 12 parts.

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
| thigh | capsule | [0.36, 0.94, 0.38] | legL_u | #4a4034 | mirrored to legR_u |
| shin | capsule | [0.25, 0.98, 0.27] | legL_l | #4a4034 | mirrored to legR_l |
| bootShaft | frustum | [0.27, 0.44, 0.31] | legL_l | #3a2a1a | mirrored to legR_l |
| bootToe | sphere | [0.28, 0.17, 0.52] | legL_l | #3a2a1a | mirrored to legR_l |
| bootSole | box | [0.29, 0.05, 0.6] | legL_l | #15110d | mirrored to legR_l |
| neck | capsule | [0.17, 0.36, 0.17] | head | #d2a07e | - |
| face | sphere | [0.3, 0.42, 0.34] | head | #d2a07e | - |
| nose | box | [0.045, 0.09, 0.05] | head | #d2a07e | - |
| eyeL | sphere | [0.05, 0.03, 0.025] | head | #1c140e | mirrored to head |
| browL | box | [0.1, 0.02, 0.03] | head | #3a2a1c | mirrored to head |
| mouth | box | [0.09, 0.016, 0.02] | head | #7a3b30 | - |
| upperArm | capsule | [0.26, 0.8, 0.26] | armL_u | #8a6f4a | mirrored to armR_u |
| foreArm | capsule | [0.2, 0.7, 0.2] | armL_l | #8a6f4a | mirrored to armR_l |
| hand | sphere | [0.18, 0.25, 0.16] | armL_l | #2f2218 | mirrored to armR_l |
| hips | sphere | [0.76, 0.42, 0.52] | pelvis | #4a4034 | - |
| gambesonSkirt | lathe | [1, 1, 0.8] | pelvis | #8a6f4a | - |
| belt | box | [0.74, 0.12, 0.5] | spine | #3b2a1c | - |
| buckle | box | [0.1, 0.1, 0.04] | spine | #c2a24a | - |
| chest | sphere | [0.74, 1.04, 0.5] | spine | #8a6f4a | - |
| jerkin | box | [0.62, 0.78, 0.43] | spine | #5a4028 | - |
| sash | box | [0.74, 0.12, 0.5] | spine | #b03030 | team-colour |
| quiver | cylinder | [0.17, 0.7, 0.17] | spine | #4a3524 | - |
| fletching | box | [0.13, 0.16, 0.1] | spine | #e8e0cc | - |
| strap | box | [0.06, 1, 0.5] | spine | #2f2218 | - |
| bracer | cylinder | [0.23, 0.3, 0.23] | armL_l | #3b2a1c | mirrored to armR_l |
| hood | sphere | [0.38, 0.3, 0.46] | head | #b03030 | team-colour |
| hoodCowl | frustum | [0.26, 0.16, 0.36] | head | #b03030 | team-colour |
| bowGrip | cylinder | [0.08, 0.22, 0.08] | offhand | #2a1c12 | - |
| bowLimbU | capsule | [0.06, 0.95, 0.06] | offhand | #6b4a2a | - |
| bowLimbL | capsule | [0.06, 0.95, 0.06] | offhand | #6b4a2a | - |
| bowString | box | [0.012, 0.012, 2] | offhand | #e8e0cc | - |
| arrowShaft | cylinder | [0.025, 1.3, 0.025] | offhand | #9a7b4f | - |
| arrowHead | cone | [0.06, 0.16, 0.06] | offhand | #b4bbc3 | - |
| hoodFeather | cone | [0.06, 0.45, 0.06] | head | #eae4d0 | - |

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
| spine | rx 0.06 |
| armR_u | - |
| armR_l | - |
| armL_u | rx -0.5, rz 0.1 |
| armL_l | rx -1 |
| legL_u | rx -0.2 |
| legR_u | rx 0.25 |
| legL_l | rx 0.12 |
| legR_l | rx 0.18 |
| pelvis | ty -0.06 |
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

#### clip 5: guard (0.3 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty 0 +-0.015 |
| spine | rx 0.02 +-0.012 @0.2 |
| head | ry 0 +-0.08 @0.6 |
| armL_u | rx -0.05 +-0.015 @0.4, rz 0.1 |
| armL_l | rx -0.12 |
| offhand | rx -1.3 |
| armR_u | rx 0.02 +-0.015 @0.4, rz -0.09 |
| armR_l | rx -0.12 |
| legL_u | rx 0.03, rz 0.02 |
| legR_u | rx -0.03, rz -0.02 |

## lowpoly-legionary (ancient)

Roman legionary in the faceted low-poly style, built from placed vertices (modeling/lowpolyHuman.ts): banded plate, shoulder tiers, cape, helmet, curved shield, gladius. Same skeleton and clips as the realistic legionary (no pilum).

Mesh: 4828 triangles, 14484 vertices, 17 joints, 3.757 units tall.

Low-detail LOD (same skeleton, drawn beyond the crowd's lodDistance): 4828 triangles, 14484 vertices, 70 parts.

### Skeleton
```
- pelvis  offset [0, 1.9, 0]
  - spine  offset [0, 0.18, 0]
    - head  offset [0, 1.02, 0]
    - armL_u  offset [-0.46, 0.87, 0]
      - armL_l  offset [0, -0.68, 0]
    - armR_u  offset [0.46, 0.87, 0]
      - armR_l  offset [0, -0.68, 0]
  - legL_u  offset [-0.22, -0.1, 0]
    - legL_l  offset [0, -0.78, 0]
  - legR_u  offset [0.22, -0.1, 0]
    - legR_l  offset [0, -0.78, 0]
        - weapon  offset [0, -0.58, 0]
        - offhand  offset [0, -0.54, 0]
    - capeU  offset [0, 0.92, -0.26]
      - capeL  offset [0, -0.9, -0.1]
  - skirtF  offset [0, 0.22, 0.2]
  - skirtB  offset [0, 0.22, -0.2]
```

### Parts
| Part | Shape | Size | Joint | Colour | Notes |
|---|---|---|---|---|---|
| torso | loft | [1, 1, 1] | spine | #d2a07e | - |
| neck | loft | [1, 1, 1] | head | #d2a07e | - |
| head | loft | [1, 1, 1] | head | #d2a07e | - |
| nose | loft | [1, 1, 1] | head | #d2a07e | - |
| eyes | loft | [1, 1, 1] | head | #2a1a14 | mirrored to head |
| mouth | loft | [1, 1, 1] | head | #8a4a38 | - |
| ear | loft | [1, 1, 1] | head | #d2a07e | mirrored to head |
| upperArm | loft | [1, 1, 1] | armR_u | #d2a07e | mirrored to armL_u |
| foreArm | loft | [1, 1, 1] | armR_l | #d2a07e | mirrored to armL_l |
| fist | loft | [1, 1, 1] | armR_l | #d2a07e | mirrored to armL_l |
| thigh | loft | [1, 1, 1] | legR_u | #d2a07e | mirrored to legL_u |
| knee | loft | [1, 1, 1] | legR_l | #d2a07e | mirrored to legL_l |
| calf | loft | [1, 1, 1] | legR_l | #d2a07e | mirrored to legL_l |
| skirt | loft | [1, 1, 1] | pelvis | #b3282a | team-colour |
| sleeve | loft | [1, 1, 1] | armR_u | #b3282a | team-colour, mirrored to armL_u |
| tunicWaist | loft | [1, 1, 1] | spine | #b3282a | team-colour |
| plate0 | loft | [1, 1, 1] | spine | #aab1b9 | - |
| plate1 | loft | [1, 1, 1] | spine | #9aa1aa | - |
| plate2 | loft | [1, 1, 1] | spine | #aab1b9 | - |
| plate3 | loft | [1, 1, 1] | spine | #9aa1aa | - |
| plate4 | loft | [1, 1, 1] | spine | #aab1b9 | - |
| plate5 | loft | [1, 1, 1] | spine | #9aa1aa | - |
| plate6 | loft | [1, 1, 1] | spine | #aab1b9 | - |
| collarPlate | loft | [1, 1, 1] | spine | #aab1b9 | - |
| guard0 | loft | [1, 1, 1] | armR_u | #aab1b9 | mirrored to armL_u |
| guard1 | loft | [1, 1, 1] | armR_u | #9aa1aa | mirrored to armL_u |
| guard2 | loft | [1, 1, 1] | armR_u | #aab1b9 | mirrored to armL_u |
| belt | loft | [1, 1, 1] | pelvis | #5b3a22 | - |
| buckle | loft | [1, 1, 1] | pelvis | #c9a24a | - |
| strap0 | loft | [1, 1, 1] | skirtF | #5b3a22 | mirrored to skirtF |
| stud00 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| stud01 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| stud02 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| tip0 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| strap1 | loft | [1, 1, 1] | skirtF | #5b3a22 | mirrored to skirtF |
| stud10 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| stud11 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| stud12 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| tip1 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| strap2 | loft | [1, 1, 1] | skirtF | #5b3a22 | mirrored to skirtF |
| stud20 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| stud21 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| stud22 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| tip2 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| strap3 | loft | [1, 1, 1] | skirtF | #5b3a22 | mirrored to skirtF |
| stud30 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| stud31 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| stud32 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| tip3 | loft | [1, 1, 1] | skirtF | #c9a24a | mirrored to skirtF |
| cowl | loft | [1, 1, 1] | spine | #9b2a26 | team-colour |
| cape | loft | [1, 1, 1] | spine | #8a1f1c | team-colour |
| helmet | loft | [1, 1, 1] | head | #aab1b9 | - |
| browBand | loft | [1, 1, 1] | head | #c9a24a | - |
| cheekGuard | loft | [1, 1, 1] | head | #aab1b9 | mirrored to head |
| neckGuard | loft | [1, 1, 1] | head | #aab1b9 | - |
| shield | loft | [1, 1, 1] | offhand | #b3282a | team-colour |
| shieldTop | loft | [1, 1, 1] | offhand | #c9a24a | - |
| shieldBottom | loft | [1, 1, 1] | offhand | #c9a24a | - |
| boss | loft | [1, 1, 1] | offhand | #c9a24a | - |
| shieldBar | loft | [1, 1, 1] | offhand | #c9a24a | - |
| decal.shieldCrest | mesh | [1, 1, 1] | offhand | #c9a24a | - |
| scabbard | loft | [1, 1, 1] | pelvis | #5b3a22 | - |
| pugio | loft | [1, 1, 1] | pelvis | #5b3a22 | - |
| pugioHilt | loft | [1, 1, 1] | pelvis | #c9a24a | - |
| hilt | loft | [1, 1, 1] | pelvis | #c9a24a | - |
| sock | loft | [1, 1, 1] | legR_l | #cdbf9f | mirrored to legL_l |
| foot | loft | [1, 1, 1] | legR_l | #d2a07e | mirrored to legL_l |
| sole | loft | [1, 1, 1] | legR_l | #6a4528 | mirrored to legL_l |
| ankleStrap | loft | [1, 1, 1] | legR_l | #6a4528 | mirrored to legL_l |
| footStrap | loft | [1, 1, 1] | legR_l | #6a4528 | mirrored to legL_l |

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
| capeU | rx 0.03 +-0.02 @0.1 |
| capeL | rx 0.05 +-0.035 @0.35 |
| skirtF | rx 0 +-0.012 @0.2 |
| skirtB | rx 0 +-0.012 @0.6 |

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
| capeU | rx 0.1 +-0.06 @0.25, harmonic x2 |
| capeL | rx 0.18 +-0.15 @0.55, harmonic x2 |
| skirtF | rx -0.05 +-0.16, harmonic x2 |
| skirtB | rx 0.05 +-0.12 @0.5, harmonic x2 |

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
| capeU | rx 0.45 +-0.1 @0.25, harmonic x2 |
| capeL | rx 0.75 +-0.2 @0.55, harmonic x2 |
| skirtF | rx -0.12 +-0.3, harmonic x2 |
| skirtB | rx 0.14 +-0.2 @0.5, harmonic x2 |

#### clip 3: attack (1 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| spine | rx 0.06 |
| armR_u | - |
| armR_l | - |
| armL_u | rx -0.5, rz 0.1 |
| armL_l | rx -1 |
| legL_u | rx -0.2 |
| legR_u | rx 0.25 |
| legL_l | rx 0.12 |
| legR_l | rx 0.18 |
| pelvis | ty -0.06 |
| head | rx 0.05 |
| capeU | - |
| capeL | - |
| skirtF | - |
| skirtB | - |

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
| capeU | rx 0.1 |
| capeL | rx 0.2 |
| skirtF | rx -0.2 |
| skirtB | rx 0.2 |

#### clip 5: guard (0.3 cycles/s at speed 1)
| Joint | Channels |
|---|---|
| pelvis | ty 0 +-0.015 |
| spine | rx 0.02 +-0.012 @0.2 |
| head | ry 0 +-0.08 @0.6 |
| armL_u | rx -0.05 +-0.015 @0.4, rz 0.1 |
| armL_l | rx -0.12 |
| offhand | rx -1.3 |
| armR_u | rx 0.02 +-0.015 @0.4, rz -0.09 |
| armR_l | rx -0.12 |
| legL_u | rx 0.03, rz 0.02 |
| legR_u | rx -0.03, rz -0.02 |
| capeU | rx 0.03 +-0.02 @0.1 |
| capeL | rx 0.05 +-0.03 @0.35 |
| skirtF | rx 0 +-0.01 @0.2 |
| skirtB | rx 0 +-0.01 @0.6 |

## lowpoly-brawler (modern)

Bare-chested bruiser in shorts and boots, the style reference for the low-poly human (built from placed vertices). Plays the footman clips.

Mesh: 1844 triangles, 5532 vertices, 13 joints, 3.684 units tall.

Low-detail LOD (same skeleton, drawn beyond the crowd's lodDistance): 1844 triangles, 5532 vertices, 19 parts.

### Skeleton
```
- pelvis  offset [0, 1.9, 0]
  - spine  offset [0, 0.18, 0]
    - head  offset [0, 1.02, 0]
    - armL_u  offset [-0.46, 0.87, 0]
      - armL_l  offset [0, -0.68, 0]
    - armR_u  offset [0.46, 0.87, 0]
      - armR_l  offset [0, -0.68, 0]
  - legL_u  offset [-0.22, -0.1, 0]
    - legL_l  offset [0, -0.78, 0]
  - legR_u  offset [0.22, -0.1, 0]
    - legR_l  offset [0, -0.78, 0]
        - weapon  offset [0, -0.58, 0]
        - offhand  offset [0, -0.54, 0]
```

### Parts
| Part | Shape | Size | Joint | Colour | Notes |
|---|---|---|---|---|---|
| torso | loft | [1, 1, 1] | spine | #d98e5a | - |
| neck | loft | [1, 1, 1] | head | #d98e5a | - |
| head | loft | [1, 1, 1] | head | #d98e5a | - |
| nose | loft | [1, 1, 1] | head | #d98e5a | - |
| eyes | loft | [1, 1, 1] | head | #2a1a14 | mirrored to head |
| mouth | loft | [1, 1, 1] | head | #8a4a38 | - |
| ear | loft | [1, 1, 1] | head | #d98e5a | mirrored to head |
| upperArm | loft | [1, 1, 1] | armR_u | #d98e5a | mirrored to armL_u |
| foreArm | loft | [1, 1, 1] | armR_l | #d98e5a | mirrored to armL_l |
| fist | loft | [1, 1, 1] | armR_l | #d98e5a | mirrored to armL_l |
| thigh | loft | [1, 1, 1] | legR_u | #d98e5a | mirrored to legL_u |
| knee | loft | [1, 1, 1] | legR_l | #d98e5a | mirrored to legL_l |
| calf | loft | [1, 1, 1] | legR_l | #d98e5a | mirrored to legL_l |
| wristband | loft | [1, 1, 1] | armR_l | #eeeeee | mirrored to armL_l |
| waist | loft | [1, 1, 1] | pelvis | #1d1d20 | - |
| shortsLeg | loft | [1, 1, 1] | legR_u | #1d1d20 | mirrored to legL_u |
| waistband | loft | [1, 1, 1] | pelvis | #0e0e10 | - |
| boot | loft | [1, 1, 1] | legR_l | #17171a | mirrored to legL_l |
| sole | loft | [1, 1, 1] | legR_l | #0a0a0c | mirrored to legL_l |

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

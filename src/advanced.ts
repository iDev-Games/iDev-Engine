/**
 * `import { ... } from 'idev-engine/advanced'` - everything that is public but carries NO stability promise: the renderer classes
 * (use `engine.renderer` unless you build your own frame loop), the demo classes the examples are made of, extra models, helpers.
 * Names and signatures here can change in any release. Anything that proves itself is promoted to the main entry point.
 */

// ---- renderer internals ------------------------------------------------------------------------------
export { SceneRenderer, type CustomDraw } from './render/fluidRenderer';
export { ParticleRenderer } from './render/renderer';
export { GpuTimer } from './core/timer';
export { Boat } from './physics/boat';
export { packClips } from './animation/clips';

// ---- demo classes (the heavy demos on app.html are made of these) -----------------------------------------
export { Inspector } from './demos/inspect';
export { VehicleRig } from './vehicle/rig';

// ---- extra models and generated docs ---------------------------------------------------------------
export { HUMAN_JOINTS, LEGIONARY_JOINTS, HUMANOID_JOINTS } from './modeling/humanoid';
export { castleModel } from './modeling/castle';
export { DUMMY, DUMMY_JOINTS, buildDummy } from './modeling/dummy';
export { describeModels } from './modeling/describe';
export { buildRestModel, transformMesh } from './modeling/model';

// ---- demo content and internals that used to be in the main entry (0.11) ------------------------------
export { EXTRA_MODELS } from './modeling/registry';
export { lowPolyDefender, DEFENDER_JOINTS, DEFENDER_VEHICLE } from './modeling/lowpolyDefender';
export { marksmanHigh } from './modeling/marksmanHigh';
export { lowPolyCarLab } from './modeling/lowpolyCarLab';
export { lowPolyHatchback, CAR_JOINTS, CAR_VEHICLE, CAR_PARAMS, CAR_DEFAULTS, type CarParams } from './modeling/lowpolyCar';
export { FOOTMAN, FOOTMAN_LOW, RIFLEMAN, RIFLEMAN_LOW, ARCHER, ARCHER_LOW, LEGIONARY, LEGIONARY_LOW } from './modeling/humanoid';
export { lowPolyRifle, RIFLE_JOINTS } from './modeling/lowpolyRifle';
export { lowPolyInfectedArm, ARM_JOINTS } from './modeling/lowpolyArm';
export { lowPolyTracedDefender, LOWPOLYTRACEDDEFENDER_JOINTS } from './modeling/lowpolyTracedDefender';
export { lowPolyMarksman, MARKSMAN_JOINTS, MARKSMAN_VIEW, MARKSMAN_MUZZLE } from './modeling/lowpolyMarksman';
export { lowPolyMannequin } from './modeling/lowpolyMannequin';
export { lowPolyFigure, type LowPolyFigureOptions } from './modeling/lowpolyFigure';
export { loadLog, loadLongTasks } from './core/loading';
export { splatAtlas, SPLAT_TILE, SPLAT_PAD, SPLAT_ATLAS, ALBEDO_MEAN } from './render/splatTextures';
export { lowPolyBrawler, lowPolyLegionary, LOWPOLY_JOINTS, type LowPolyHumanOptions } from './modeling/lowpolyHuman';
export { substepsFor } from './physics/particles';
export { ArticulatedWorld, Body, qmul, qconj, qnorm, qrot, qaxis, qfromto, qlog, type Joint, type Sphere, type Contact, type V3, type Q } from './physics/articulated';
export { SoftMesh, type SkinBinding, type SoftBuffers } from './render/softMesh';
export { Siege, type SiegeConfig, type Era } from './battle/siege';
export { GpuInstancePlacer, CandidateBuffer } from './foliage/gpuInstances';
export { ImpostorAtlas, ImpostorBatch, octEncode, octDecode } from './foliage/impostor';

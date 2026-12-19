/**
 * `import { ... } from 'idev-engine/advanced'` - everything that is public but carries NO stability promise: the renderer classes
 * (use `engine.renderer` unless you build your own frame loop), the demo classes the examples are made of, extra models, helpers.
 * Names and signatures here can change in any release. Anything that proves itself is promoted to the main entry point.
 */

// ---- renderer internals ------------------------------------------------------------------------------
export { FluidRenderer } from './render/fluidRenderer';
export { ParticleRenderer } from './render/renderer';
export { GpuTimer } from './core/timer';
export { Boat } from './physics/boat';
export { packClips } from './animation/clips';

// ---- demo classes (the heavy demos on app.html are made of these) -----------------------------------------
export { Inspector } from './demos/inspect';
export { Forest } from './demos/forest';
export { Felling } from './demos/felling';
export { VehicleRig } from './vehicle/rig';

// ---- extra models and generated docs ---------------------------------------------------------------
export { HUMAN_JOINTS, LEGIONARY_JOINTS, HUMANOID_JOINTS } from './modeling/humanoid';
export { CONIFER, CONIFER_LOW, OAK, OAK_LOW, TREE_CLIPS } from './modeling/trees';
export { truckModel, wheelModel } from './modeling/vehicles';
export { castleModel } from './modeling/castle';
export { DUMMY, DUMMY_JOINTS, buildDummy } from './modeling/dummy';
export { describeModels } from './modeling/describe';
export { buildRestModel, transformMesh } from './modeling/model';

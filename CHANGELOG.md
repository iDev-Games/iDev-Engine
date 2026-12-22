# Changelog

## 0.6.0

- **Post-processing: depth of field and temporal anti-aliasing.** `renderer.dof = { focus, aperture, range }` blurs the scene away from a focus distance (sharp subject, soft foreground and background); `renderer.taa = true` jitters and accumulates the opaque scene for much smoother edges on crowds, wires and foliage (it pauses itself in water scenes).
- **3D sound:** effects take a world position and pan and fade with distance; the listener follows the camera.
- **UI and text: `engine.ui`.** An HTML overlay for HUD text, bars, buttons, menus, toasts and crosshairs, plus world-anchored `label`, `floatText` and `makeTextMesh` signs. The vehicle demo has a speedometer.
- **Audio: `engine.audio`.** The procedural `Sfx` is public with new `impact`, `splash` and `setEngine`; blasts and rigid-body contacts make sound automatically (after the first user gesture; no warnings before it).
- **Terrain painting:** `terrain.paint`, `paintPath`, `clearPaint` for roads, fields and mud on top of the automatic colouring.
- **Demo shell:** all demos share one caption card and a clean view (the developer HUD is hidden unless `?hud=1`; `H` hides the text for recording), the HUD title no longer says "particle prototype", tool bar moved so it does not cover the caption, closer opening cameras for the crowd, physics and terrain demos.
- **Loading splash:** the demo pages show the iDev face (wobbling) on a dark gradient until the first frame instead of a blank page; `hideLoading()` is called by the engine.
- **Effects: `engine.effects`.** Fire, smoke, sparks, dust and splash sprites (`explosion`, `smoke`, `sparks`, `dust`, `splash`, `fire`, `emit`, `burst`), lit and fogged like everything else, built on instanced meshes. The vehicle and dam demos use it on click.
- **Branding:** the iDev face as favicon on every page, in the README header and on a new 1200 x 630 social share card (`tools/social-card.html`). Fix: demo pages no longer 404 on `favicon.ico`.
- **Crowd level of detail: a third, far mesh.** Beyond `Crowd.farDistance` (default 120 cells) soldiers draw a roughly 112 triangle mesh (the cheap model cut to torso, hips, head, upper arms, thighs and shins) and cast no shadow; between `lodDistance` and `farDistance` they keep the 240 triangle model. A scene of 100,000 standing soldiers went from 13.3 to 8.5 ms of GPU time (scene pass 7.4 to 5.6 ms, shadow pass 5.1 to 2.2 ms). New `tools/pass-profile.js` measures GPU time per pass. `Crowd.visibleCounts()` now returns `lod2` too.
- **`npm run gpu-report`**: a repeatable one-minute hardware report (GPU, limits, four static scenes) to paste into issues, and a smoke check for the combined worst case (1M particles + 50k soldiers + blast).
- **Website on phones:** the nav wraps, the hero buttons stack, wide tables and code blocks scroll inside themselves instead of widening the page, docs have side padding, the example captions shrink. `OrbitCamera` now works with touch (one finger orbits, two fingers pinch to zoom; `touch-action: none` on the canvas).
- **Rigid bodies and the GPU world now interact.** `pushParticles: true` makes a body (the `Vehicle` does) push GPU water, sand and debris aside (up to 16 moving spheres across all bodies; collider kernels in `sim.wgsl`, `pbf_delta.wgsl`, `rigid_member.wgsl`); in water and mixed worlds every rigid body floats and is carried along by the flood (`WaterField`, `engine.buoyancy`, `PhysicsWorld.waterLevel / waterFlow / waterDensity / waterDrag`). The dam demo has floating crates and a car you drive through the flood.
- **One explosion for the whole world: `engine.explode()`** hits the GPU world (bonds, debris) and every rigid body (crates, vehicles) in range; `PhysicsWorld.blast()` is the rigid-body half. First step towards the two physics systems interacting.

## 0.5.1

- **Fix: vehicle wheels no longer splay at odd angles.** Suspension arms and knuckles are heavier, vehicle hinges pull their axes into line harder (`HingeJoint.alignBeta`), and a vehicle raises the solver to 16 iterations. Camber stays under 4 degrees in a slalom (was up to 25).
- Docs: demos first in the README; "Built for AI" reworded as code-first and AI-ready; the GPU used for measurements named (RTX 4070); American spelling throughout the README.
- **Vehicle suspension.** Wheels hang from sprung trailing arms (new `HingeJoint.spring` torsion spring, a soft constraint) with bump stops; `suspension: false` keeps rigid axles. The steering knuckle was also made heavier and given hard limits so wheels no longer splay when turning, and steering lock shrinks with speed.
- **Demo: the dam break** (`examples/dam.ts`): an arch dam holds back 200,000 water particles above a village; click to blast it and the flood pours through. New `world.mixedScene = 'dam'`. Fix: `Engine` now renders the water surface for `'water'` and `'mixed'` worlds (it only drew solids before).
- **Adaptive quality: `engine.budget`.** Steps resolution, far crowd detail, animation and shadow update rate, water substeps and bloom down when frames run long and back up when there is room; new `engine.renderScale`, `Crowd.poseEvery`, `renderer.shadowInterval`. Measured so far: no gain in the two scenes tried (particle-bound and 100,000 standing soldiers), so it is experimental until crowd animation gets distance-based level of detail (see the AI guide).
- **Physics: `Vehicle`.** A drivable car built from ordinary rigid bodies: chassis, four sphere wheels on hinge motors, steering knuckles, brakes. `new Vehicle(engine.physics!, engine.scene, { position })`, `car.drive(throttle, steer, brake)`, `car.speed`. New `examples/vehicle.ts` (terrain, a ramp, a wall of crates, chase camera).
- **Physics: hinge limits and motors.** `HingeJoint.limits = [min, max]` (radians) stops a door or flap; `hinge.motor = { speed, maxTorque }` drives a wheel, paddle or servo and stalls when the load exceeds the torque; `hinge.angle` reads the unwrapped angle. `examples/physics.ts` has a limited door and a motor-driven paddle.

## 0.5.0

**Highlights:** a much more general engine. Heightfield **terrain** you can reshape live (crowds, ragdolls, voxels and rigid bodies collide with it), **rigid-body physics** for ordinary objects (boxes, spheres, capsules, compound shapes, joints, a character controller, terrain ground), **image-based lighting**, bloom, **point and spot light shadows**, **morph targets**, **meshopt-compressed glTF**, jump and crouch in first person, engine lifecycle (`dispose`, `status`, device loss), self-describing docs, and fixes for a **swapped sun / studio uniform (0.4.0 lit every scene wrongly)**, terrain banding from SSAO, Firefox / Naga shader compilation and several GPU readback leaks. Upgrade from 0.4.0 if you use `renderer.sun`. API changes: none that break 0.4 code except the `FpsController` constructor taking an optional 4th argument (additive).

- **Fix (important, affects 0.4.0): the sun and studio values were swapped in the camera uniform.** `renderer.sun` therefore did not reach the shaders (they read the studio colour as the sun), and any sun direction with x > 0.5 switched the whole scene into studio mode (grey ground, flat magenta sky). The lighting of every scene also used a wrong, dim sun. Fixed; a smoke check now pins the layout (sun at float 64, studio at 68).
- **Fix: `sim.wgsl` failed to compile in Firefox** ("Pipeline constant error: HLSL: ValidationError ... ExpressionAlreadyInScope"): Firefox / wgpu compile WGSL with Naga, which rejected the terrain floor code in the particle kernel (a `let` constant, `lo.y`, used after a function call). Chrome (Tint) accepted it, so our tests missed it. Fixed, and `node tools/naga-check.mjs` now runs every engine shader through Naga (override processing, validation, HLSL) so this cannot ship unnoticed.
- **Fix: the balancing ragdoll no longer falls over by itself.** Left alone it stood for about 70 seconds and then its arms buzzed, its tilt oscillated with growing amplitude and it fell. Muscle damping in `ArticulatedWorld` now conserves angular momentum (it used to spin the torso with every arm wobble), the dummy's arm and head damping was raised to realistic values, and planted feet slide back under the body while it stands. It now stands for 20+ simulated minutes and recovers from shoves up to about 150 in any direction. The crash-test dummy's head lost the white marker block that z-fought with its visor.
- **Physics: compound shapes, continuous collision, character controller:** bodies made of several primitives (centre of mass and inertia computed), no tunnelling for fast spheres against static bodies, and `CharacterController` (walls, steps, slopes, jump, platforms, pushing crates, terrain) usable by `FpsController` through `fps.character`. The smoke runner retries a page once when the headless dev server was not up in time.
- **Compressed glTF:** `EXT_meshopt_compression` (all modes and filters, a verified port of the meshoptimizer reference decoder) and `KHR_mesh_quantization` load; Draco throws a clear error, KTX2 / Basis textures are skipped with a warning; `KHR_materials_emissive_strength` is honoured; `GltfResult.asset`. `npm run test:meshopt`, `THIRD_PARTY_NOTICES.md`.
- **Rigid-body physics:** `engine.enablePhysics()`, `PhysicsWorld`, `RigidBody`, `addMesh`, box / sphere / capsule colliders, sequential-impulse solver with friction, restitution and warm starting, island sleeping, terrain ground, ray casts, ball / hinge / distance / fixed joints, kinematic bodies, `pushOutCapsule` for characters. New `examples/physics.ts`.
- **Morph targets (blend shapes):** glTF morph targets and `weights` animations load and play (up to 8 targets per mesh, with skinning too); `Mesh.morphWeights` / `setMorph(name, w)`, `Geometry` `morphTargets`, GPU blending in the mesh and shadow shaders, picking follows the blended shape.
- **Point and spot light shadows:** `light.castShadow = true` (spot: 1 depth map, point: 6, at most 16 layers; `meshPass.lightShadowSize`). Meshes, instanced meshes and terrain chunks cast; only meshes receive (the lights only light meshes). About 2.6 ms for four shadow lights in a 414-mesh scene on the dev GPU.
- **First person:** `FpsController` gains **jump** (Space) and **crouch** (hold C), falls off ledges, and can start disabled (`{ enabled: false }`, `enable()`, `disable()`, `dispose()`). Fix: the terrain example said clicks edit the terrain but the controller grabbed every click and went first person; it is now toggled with F.
- **Terrain level of detail and detail textures:** chunks switch to every 2nd / 4th height sample with distance (skirts hide the seams; `terrain.updateLOD(eye)`, done for you by `engine.addTerrain`), and `addTerrain` adds a generated tiling grain + normal map for close-ups (`detail: false` to skip). A 1024 x 1024 terrain: 2.23 M triangles -> 0.40 M.
- **Terrain:** `Terrain`, `engine.addTerrain()`, `Terrain.generate / fromHeights / fromHeightmap`, `heightAt`, `normalAt`, `raise`, `flatten`, `refresh`; chunked meshes with the normal lighting, shadows, culling and picking. New `examples/terrain.ts`. `Geometry.dispose()` frees a geometry's GPU buffers. Crowds march over it and GPU ragdolls rest on its slopes (`engine.useTerrain`, `Crowd.setTerrain`, `Terrain.onChange`); voxel solids, debris, grains and rigid chunks collide with it too (`world.setTerrain`, heights as an r32float texture). Still flat: walled-box water, vehicle wheels, `world.pick`.
- **Environment rotation and sun sync:** `env.rotation` (radians about Y), `env.sunDirection()` / `sunStrength` (the brightest light found in the image) and `engine.renderer.matchSunToEnvironment()`.
- **Lifecycle:** `engine.dispose()` (frees GPU memory, camera listeners), `engine.stop()` cancels the pending animation frame (no duplicate loops after start/stop/start), `engine.onDeviceLost(cb)`, `engine.status()` (plain-data health snapshot incl. last GPU errors), `Engine.isSupported()`, `shadowSize` option, `OrbitCamera.dispose()`.
- **Fix:** all GPU readbacks now go through one helper that destroys its staging buffers even when mapping fails (no leaks on device loss); the GPU timer no longer throws when the device is destroyed mid-read.
- **Docs:** a self-describing "What iDev Engine is" section (README, docs page, `llms.txt`, AI guide) with a which-class-for-which-job table and recipes.
- **Image-based lighting:** `Environment` (`gradient`, `fromHDR`, `fromImage`, `fromEquirect`, `parseHDR`) and `engine.renderer.environment = env`: ambient light from 9 spherical-harmonic coefficients, GGX-prefiltered cube-map reflections, the environment shown as the sky. Works on terrain, voxels, crowds, soft meshes and your own meshes.
- **Bloom:** `engine.renderer.bloom = { strength, threshold, knee }` (default 0.25 / 1.0 / 0.6; strength 0 = off): a 5-level dual-filter pyramid over the HDR scene colour, added before fog and tone mapping. Emissive materials, fire and sun glints now glow.
- **Fix:** straight horizontal bands across flat terrain (and an overall too-dark scene). The screen-space ambient occlusion counted ground neighbours as occluders and its tap count crossed depth thresholds; it now only counts taps above the pixel's tangent plane (normal rebuilt from the depth buffer), so flat ground never darkens itself and objects look brighter and cleaner.
- **SpotLight:** a cone light (angle, penumbra, direction follows its parent group) for meshes.

## 0.4.0

- **Scene graph:** `Object3D`, `Group`; objects have parents and children, world matrices refresh every frame. `engine.scene.add(x)` adds x's whole hierarchy.
- **Picking:** `Raycaster`, `engine.raycast()`, `engine.pickMesh(px, py)`: triangle accurate, instance aware.
- **Frustum culling** of single meshes; **transparency** (`Material.opacity` / `transparent`, blended, sorted back to front, no shadow).
- **More material maps:** `normalMap` (+ `normalScale`), `metalnessRoughnessMap`, `emissiveMap`, `aoMap`.
- **Configurable sun:** `engine.renderer.sun = { direction, intensity }` drives lighting, shadows, the sky's sun disc and the fog glow for everything.
- **Skinned meshes and animation:** `Skeleton`, `AnimationClip`, `AnimationMixer` (`engine.mixers`), skinned shadow and colour pipelines.
- **glTF:** now loads the node hierarchy, skins, node animations and all five texture maps, and blended materials. **Changed:** `loadGLTF` returns `{ root, meshes, animations, ... }`; `meshes` are now children of the node hierarchy and `engine.scene.add(...result.meshes)` adds the whole model (add `result.root` directly instead).
- Smoke: new checks for hierarchy, ray casts, culling and skinning; `npm publish` now only runs the package import checks (`smoke --lib`) so a GPU hiccup cannot block a release; the smoke test reports crashed pages instead of throwing.

## 0.3.0

- **General rendering layer (experimental):** your own meshes in the same world as the crowds and the voxels. `Geometry` (+ `boxGeometry`, `planeGeometry`, `sphereGeometry`, `cylinderGeometry`, `torusGeometry`, `geometryFromModel`), `Material` (PBR colour / roughness / metalness / emissive / texture / alpha cut-out), `Texture` (images or pixels, mipmaps), `Mesh`, `InstancedMesh`, `PointLight` (up to 8, meshes only), `engine.scene`.
- **glTF import:** `loadGLTF(device, urlOrBytes)` (GLB and .gltf; node hierarchy, PBR factors, base-colour textures, vertex colours, cut-out alpha; unsupported features are reported in `warnings`).
- Meshes get the world's sun shadows, SSAO and fog. 100k instanced boxes cost about 1.8 ms per frame on the dev GPU.
- **Breaking:** the physics material type is exported as `PhysicsMaterial` (it was `Material`), so that `Material` is the new render class.
- New example `examples/scene.ts`; smoke test asserts it.

## 0.2.1

- **Push a single brick:** `world.pushBrick(origin, dir, speed)` and `world.knock(x, y, z, radius, velocity)` (a directional mode in the explode kernel): free one cell (or a few) and fling it, without a blast.
- **Player vs rubble:** new `PlayerCollider` (experimental): walls and tall rubble block the first-person player, low rubble can be climbed. `FpsController` gained `ground` (floor height) and `eyeY`; `world.readPositions()` added.
- The tower example uses both (F pushes the brick you aim at). New smoke checks for the brick push, wall blocking and step climbing.

## 0.2.0

- **GPU ragdolls for crowds:** `crowd.blast(center, radius)`, `crowd.knock(i, v)`, `crowd.ragdollStats()`. Thousands of soldiers become articulated ragdolls solved on the GPU (one thread per ragdoll); soldiers killed by flying debris or by a collapsing wall ragdoll automatically (`crowd.autoRagdoll`). 4,000 at once cost about 2 ms per frame. The crowd example now explodes where you click.
- **Re-modelled footman, rifleman and archer** to realistic human proportions on the shared `HUMAN_JOINTS` skeleton (all four soldiers now pass the inspector's proportion checks).
- **API tiers (breaking, pre-1.0):** the main entry point is now the supported surface (37 exports); renderer classes, `GpuTimer`, `Boat`, `packClips`, demo classes (`Inspector`, `Forest`, `Felling`, `VehicleRig`) and extra models moved to `idev-engine/advanced`. New: `engine.renderer` (`engine.fluid` kept as a deprecated alias), `Ragdoll.create(engine)`, `Crowd.create(..., { ragdollSlots })`.
- `Engine` now logs GPU validation errors and device loss to the console.
- **New example:** `examples/tower.ts`, a destructible voxel tower you can walk around and blast, using only the public API (`initEmptySolid`, `addBody`, `pick`, `explode`, `promoteChunks`, `FpsController`).
- **Docs:** CDN usage (`.min.js` URLs) (jsDelivr; `jsdelivr` / `unpkg` fields in package.json; `public/cdn-example.html`), a verified "controlling the physics world" recipe, and an explicit "what it is and is not" section.

## 0.1.1

- **Fixed:** `FpsController` strafing was mirrored (D moved left, A moved right). `FpsController.right` now matches the camera's right-hand side. `npm run smoke` now asserts this on every run. Affects the forest demo and anything built on `FpsController` (found by a first-person tower demo built with the npm package).
- Install docs: recent TypeScript already includes the WebGPU types; `@webgpu/types` is only needed on older versions (installing both causes duplicate-identifier errors).
- Repository, homepage and bugs URLs added to the package; GitHub Pages deploy workflow.

## 0.1.0 - first public preview

- **Library:** `idev-engine` npm package (ES module, no runtime dependencies, `.d.ts` types). `Engine` facade: GPU device, physics world, renderer, camera, frame loop, `addCrowd`.
- **GPU physics:** destructible bonded solids, grains, water, mixed flooding; sparse hashed grid; sleeping; rigid chunk promotion; soft-body truck with wheels.
- **Crowds:** GPU-culled two-LOD skinned soldiers with variation and equipment variants; footman, rifleman, archer, legionary.
- **Procedural modelling:** nine shapes, procedural patterns, `voxelizeModel`; the legionary was rebuilt from a reference with realistic proportions.
- **Active ragdoll:** XPBD articulated solver, muscles, capture-point balance, stepping, bracing, falls.
- **Soft meshes:** skinned render meshes on physics nodes with per-edge tearing (stretch, crush and sliver tests) so fractures stay clean.
- **Demos:** castle siege, units and clips, army march, forest of choppable trees, ragdoll, model inspector, water, grains, truck crash.
- **Tooling:** headless GPU loop (`npm run ai`), model inspector (contact sheets, proportion report, reference silhouette comparison), `npm run smoke`.
- **Docs and site:** `docs/AI_GUIDE.md`, generated `docs/MODELS.md`, `llms.txt`, static website in `public/`.
- Removed: the demolition game layer (levels, shop) and the `@idevgames/state-js` dependency. The destruction and siege features remain as demos.

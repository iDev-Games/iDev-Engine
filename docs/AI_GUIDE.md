# AI guide: running, looking at and measuring the engine

Written for AI agents (and humans) using or working on iDev Engine (`npm i idev-engine`). Everything here was used for real while building it.

**Using the engine from your own code?** Jump to "Using the library" below. The rest of this file is the development loop (headless GPU browser, screenshots, benchmarks) and how each subsystem works.

## The loop

```
npm run ai -- shot  --query "?mat=solid&n=200000" --wait 6000 --hide-hud --out ai-out/x.png
npm run ai -- eval  "window.__engine.solidStats()" --query "?mat=solid&n=200000" --wait 3000
npm run ai -- bench --n 1048576 --query "?mat=water&view=particles"          # --fn suite|profile|quality
```

`tools/idev.mjs` starts Vite and a headless Edge/Chrome with WebGPU, waits for the app, runs the command, prints
**one JSON object** (`result`, `hud`, `errors`, `pageError`, `screenshot`) and stops what it started. Always check
`errors` and `pageError` first. Look at the screenshot with an image viewer tool; do not guess.
Options: `--page <html>` (default `app.html`), `--pre "<js>"` (run before waiting, e.g. move the camera), `--eval "<js>"` (shot only), `--size 1280x720`,
`--url` (use a running server), `--browser <path>`.

Tips that cost time to learn:
- Benchmarks are noisy (+-10%) between runs and **wrong if anything else uses the GPU** (including your own open tab).
  Compare A/B back to back; take best-of-3 (the `suite` bench already does).
- A BOM-prefixed `package.json` (PowerShell `Set-Content -Encoding utf8`) breaks Vite. Write files without BOM.
- Never kill all browser processes; the tool only kills what it spawned.

## Using the library (npm)

```ts
import { Engine, STATE } from 'idev-engine';
const engine = await Engine.create(document.querySelector('canvas')!);   // WebGPU device + physics world + PBR renderer + orbit camera
const legion = await engine.addCrowd('legionary', 2000);                 // animated, GPU-culled, 2 LODs (ids: footman rifleman archer legionary)
legion.spawn([{ x: 60, z: 40, heading: 0, team: 0, state: STATE.march, tx: 60, tz: 120 }]);
engine.camera.target = [64, 2, 60];
engine.onFrame((dt, t) => { /* your per-frame code */ });
engine.start();
```

- `Engine` (`src/engine.ts`) owns the fixed 60 Hz tick, GPU physics world, crowds and rendering. Everything it wraps is public:
  `engine.device`, `.world` (ParticleWorld), `.renderer` (FluidRenderer: `shadowFocus`, `softMeshes`, `crowds`; `.fluid` is the deprecated alias), `.camera`, `.crowds`.
- Examples that use ONLY the public API: `examples/crowd.ts` (30 lines), `examples/ragdoll.ts` (10 lines). The heavy demos
  (castle, forest, inspector...) are wired in `src/main.ts` and open from `app.html`.
- Procedural modelling: `buildModel(def)`, `placeParts`, `filterModel`, `voxelizeModel` (turn any model into destructible physics
  voxels), the ready-made units in `docs/MODELS.md`. Physics: `ParticleWorld` (destructible solids/grains/water on the GPU),
  `ArticulatedWorld` (CPU ragdoll solver). All exports: `src/index.ts`.
- Needs a WebGPU browser (recent Chrome/Edge, Safari 26+) on https or localhost. Types: recent TypeScript includes WebGPU types; older versions need `@webgpu/types` (installing it on a new TypeScript gives "Duplicate identifier GPUBufferUsage"). Verified by installing the packed tarball into an empty project (Node import + strict type-check).
- **First person:** `new FpsController(canvas, engine.camera, collide)`, then `fps.update(dt)` every frame (it takes over `camera.override`). Yaw 0 looks along +Z and the camera's right-hand side is -X, so `fps.right = (-cos yaw, sin yaw)` (0.1.0 had this mirrored: D strafed left). `fps.ray()` is the crosshair ray (use `engine.world.pick` / `explode` for destruction); `collide(x, z)` returns a corrected position.
- URL tuning knobs (`?ts=`, `?sub=`, `?bk=`...) are OFF in the library (an app's own query parameters must never change the
  engine); only `app.html` turns them on with `window.__IDEV_URL_PARAMS__ = true` (`src/core/query.ts`).
- Build/test: `npm run build` (site + examples into dist/), `npm run build:lib` (dist-lib/ ES module + .d.ts), `npm run smoke`
  (opens every demo/example headlessly, fails on any page/console/GPU error, and checks the library imports in Node).

### Your own meshes, materials, lights, scene graph, animation and glTF (0.4, `examples/scene.ts`)

- **Files**: `render/geometry.ts` (Geometry + primitives + `geometryFromModel`; optional `joints`/`weights`), `render/material.ts` (Material, Texture with mip generation), `render/sceneMesh.ts` (Object3D, Group, Mesh, InstancedMesh, PointLight, Skeleton, Scene, **MeshPass**), `render/raycaster.ts`, `render/animation.ts` (AnimationClip, AnimationMixer), `render/gltf.ts`, `shaders/mesh.wgsl` + `mesh_shadow.wgsl`.
- **How it plugs in**: `Engine` owns `engine.scene` and sets `renderer.meshPass = new MeshPass(device, scene)`. `FluidRenderer.render` calls `meshPass.prepare(viewProj, eye)` in its cull stage (updates every world matrix, frustum-culls single meshes, sorts transparent ones far to near, collects shadow casters), `drawShadow` in the sun-shadow pass, `draw` in the opaque scene pass (same colour + linear depth + depth buffer as crowds and soft meshes, so SSAO, fog, shadows and occlusion against voxels and soldiers just work) and `drawTransparent` last (blended, no depth write, depth target masked).
- **GPU data**: vertices interleaved 36 B (pos3, normal3, uv2, rgba8) plus a 24 B skin buffer (joints u16x4, weights f32x4) for skinned geometry. One mesh = one uniform (world matrix, its normal matrix, colour/opacity, emissive, params, map flags: 208 B) + an instance storage buffer of TWO mat4 per instance (model, normal matrix; identity for a plain Mesh, uploaded once; InstancedMesh uploads when `dirty`). Final model matrix = `mu.world * instance`. Skinned meshes use separate pipelines/entry points (`vsSkin`): joint matrices (joint world x inverse bind, recomputed each frame in `Skeleton.computeMatrices`) in a storage buffer; the mesh's own transform is ignored (glTF rule). **A skinned vertex shader does not read the instance buffer, so its auto layout has no binding 1; bind groups must match exactly what each entry point uses** (the engine's GPU error log catches mismatches).
- **Lighting**: `pbrLight` (sun + hemisphere + sky reflection) plus up to 8 `PointLight`s (GGX + Lambert, smooth range falloff) for meshes only. Normal maps use a screen-space tangent frame (no tangent attribute), so any UV-mapped mesh works. **The sun is now configurable**: `engine.renderer.sun = { direction, intensity }` is written into the camera uniform (`cam.sun`, xyz direction, w intensity) and read by every pass (pbr, shadow, scene, composite fog glow, sky disc, crowd foliage glow) and by the shadow map fit. Sky colour / ambient do not follow it.
- **Colour**: `Material.color` and glTF base colours are sRGB hex on the API (glTF linear factors are converted); vertex colours are sRGB bytes; base-colour and emissive textures are `rgba8unorm-srgb`, normal / metal-rough / occlusion maps linear (`Texture.fromImage(..., { srgb: false })`; the glTF loader picks per slot and caches per colour space).
- **Scene graph**: `parent.add(child)`; `engine.scene.add(x)` adds the TOP of x's hierarchy (so `scene.add(...gltf.meshes)` keeps a model together). World matrices refresh every frame in `prepare`; after changing transforms and before reading `getWorldPosition` / casting rays call `updateWorldMatrix()` (`Raycaster` does it for you).
- **Picking**: `engine.pickMesh(px, py)`, `engine.raycast(o, d)`, `Raycaster.intersect/first(scene | objects, o, d)`: world-sphere test per mesh / instance, then Moller-Trumbore on the local triangles (ray transformed by the inverse affine, direction left unnormalised so distances stay in world units). Returns mesh, instanceId, distance, point, face normal, face index. CPU brute force.
- **glTF**: `loadGLTF(device, urlOrBytes, {scale = 2, position, quaternion})` -> `{ root, meshes, materials, textures, animations, warnings }`. Builds one Object3D per node under `root` (carrying the scale / position), meshes as their children, skins as `Skeleton`s (up to 4 influences), animation channels (translation / rotation / scale; LINEAR and STEP, cubic-spline read as linear) as `AnimationClip`s. Not supported (in `warnings`): morph targets, sparse accessors, texture transforms, second UV sets, Draco / meshopt / KTX2 compression, cameras, lights. `AnimationMixer.play(clip, {loop, speed, weight})`; blends weighted actions; `engine.mixers.push(mixer)` updates it each frame. `examples/scene.ts` builds a textured GLB and a skinned, animated GLB in memory and loads them (the verified round trips).
- **Measured** (dev GPU, headless): 100k instanced boxes (1.2M triangles) 1.8 ms/frame, 250k boxes 3.4 ms, 20k spheres (15M triangles) 3.3 ms; base scene 0.7 ms.
- **Gotchas**: a physics `Material` type exists too (`'solid' | 'water' | ...`): the root entry exports it as `PhysicsMaterial`. Instanced meshes are not frustum culled. Skinned meshes are not culled either. Transparent meshes do not cast shadows and do not write depth (sorted by object centre, so large intersecting glass can mis-sort).
- **Smoke** (`npm run smoke`): 14 meshes in the scene, a loaded textured GLB with no warnings, instanced normal matrix, culling count, hierarchy world position, ray casts incl. instance ids, and a skinning check (the joint matrices of the animated GLB put a vertex where hand maths says: error < 1e-3).

### Building something destructible (verified in `examples/tower.ts`)

1. `engine.world.initEmptySolid(maxParticles)` (<= the `maxParticles` you gave `Engine.create`), then **`engine.world.rigid.enabled = true`**: `initEmptySolid` switches chunk promotion off and nothing switches it back on.
2. `world.addBody({ x, y, z: Int32Array, count }, { asleep: true, vel? })`: integer lattice cells, any coordinates (sparse unbounded grid); bonds form between face / edge neighbours. `asleep` keeps it standing until hit. Returns `{ first, count }` or `null` when full.
3. Aim with `await world.pick(origin, dir)` (`kind`: particle | floor | none, `point`) and detonate with `world.explode(x, y, z, radius, impulse = 80)` (severs bonds inside `radius`, shock to 1.5 x radius, applied next frame). To push ONE brick use `await world.pushBrick(origin, dir, speed = 12)` (pick + free the cell just inside the surface + fling it along the ray); `world.knock(x, y, z, radius, [vx, vy, vz])` is the primitive: frees every cell within `radius` (0.9 = exactly one cell; measured on the tower: 2 particles freed, 18 bonds cut) and gives them that velocity, no shock zone (`explode.wgsl` knock mode: `blast.s.w = 1`). Only ONE blast / knock is applied per frame (the last call wins).
4. `setInterval(() => world.promoteChunks(), 400)`: detached clusters become rigid bodies only once they have stopped moving, so promotion lags a blast by a few seconds (measured: 0 bodies at 4 s in one run, 3 bodies / 386 particles a few seconds later). `world.rigid.stats()` shows the bodies.
5. `world.queuePromotion([{ ids, center }], grip)` makes particle groups YOU added into rigid bodies (trees, props).
6. The player: `new FpsController(canvas, camera, collide)`; `collide(x, z)` returns the allowed position, `fps.ground(x, z)` the floor height (eye = floor + 3.4, smoothed). **`PlayerCollider`** (`src/physics/playerCollider.ts`) provides both from the voxel world: every 200 ms it reads the positions of all solid particles back (`world.readPositions()`, 16 bytes each), maps a 29x29 column window around the player (floor = top of the highest cell whose bottom is within `stepHeight` of the feet, ceiling = lowest cell above it) and `collide` blocks columns where the step is too high or head room < `height`. Verified: the player crosses a 1-cell step and is stopped by a 3-cell block and by the tower wall (`npm run smoke`). Single player only; moving debris blocks while it sits in the player's column. Wire it: `fps.ground = pc.ground; engine.onFrame(dt => { fps.update(dt); pc.update(fps.x, fps.z); })`.
7. Check destruction with `await world.solidStats()` (`brokenPct`, `freeParticles`); `npm run smoke` runs this recipe headlessly.
8. From a CDN: `import { Engine } from 'https://cdn.jsdelivr.net/npm/idev-engine@0.4/dist-lib/idev-engine.min.js'` (see `public/cdn-example.html`; verified loading from jsDelivr in the headless browser). jsDelivr generates `.min.js` for any file on the fly (entry 113 kB vs 154 kB; the shared model chunk `dummy-*.js` is imported relatively and served unminified); the bare `idev-engine@0.4` URL resolves to the minified entry via the `jsdelivr` field. `package.json` has `jsdelivr` / `unpkg` fields so the bare package URL resolves to the entry.

## API stability (before 1.0)

Two entry points. `import ... from 'idev-engine'` is the supported surface; `'idev-engine/advanced'` has no promise.

| Tier | Where | What | Promise |
|---|---|---|---|
| **Stable** | `idev-engine` | `Engine`, `Crowd`, `STATE`, `CLIP`, `UNITS`, the unit models and clips, `buildModel` / `placeParts` / `filterModel` / `voxelizeModel` and the model types, `Ragdoll`, `FpsController` | changes only with a deprecation period and a CHANGELOG entry |
| **Experimental** | `idev-engine` (marked `@experimental` in the types) | `ParticleWorld`, `ArticulatedWorld` + quaternion helpers, `SoftMesh`, `OrbitCamera`, `Siege` | may break in any minor version |
| **Advanced** | `idev-engine/advanced` | `FluidRenderer`, `ParticleRenderer`, `GpuTimer`, `Boat`, demo classes (`Inspector`, `Forest`, `Felling`, `VehicleRig`), tree / truck / castle / dummy models, `describeModels` | none |

Renamed in 0.2: `engine.fluid` -> `engine.renderer` (alias kept), `Ragdoll.create(engine)` shorthand. Moved to `/advanced` in 0.2 (they were exported from the root in 0.1.x): the renderer classes, `GpuTimer`, `Boat`, `packClips`, the demo classes and the extra models.

## Running the demos (app.html)

`app.html` is the demo runner (the old siege game was removed for the release; its destruction, army and castle features live on as
demos). **No query = the castle siege showcase** (`?demo=battle`: legionaries storm a destructible castle; click with the
explosive/cannonball/cutter tools at the bottom). `?demo=models|army|battle|forest|ragdoll|inspect` pick an engine demo; any
`?mat=water|grains|solid|mixed` opens the raw physics sandbox with all the old keys. `?bombard=14` makes enemy artillery shell the wall
every 14 s. The AI loop opens `app.html` by default; use `--page examples/crowd.html` for an example.

Sound is procedural Web Audio (`src/audio/sfx.ts`, no files). Hooks: `__engine.sfx`, `.meter()` (GPU destruction meter), `.detonate(i)`
(preset charges), `.bombard()`.

## Modeler / animator / crowd

Author a model in `src/modeling/humanoid.ts` (joints + parts as plain data), its animation in `src/animation/clips.ts`
(oscillator channels per joint), then look at it:

```
npm run ai -- shot --query "?demo=models&yaw=0.2&pitch=0.1&dist=19" --pre "window.__engine.camera.target=[53,3,58]" --hide-hud --out ai-out/m.png
npm run ai -- shot --query "?demo=army&n=24000&cn=150000&dist=330&yaw=0.8&pitch=0.38" --wait 5500 --hide-hud --out ai-out/army.png
```
`?demo=models` shows footman (red, back row nearest the camera is rifleman/blue) x clips idle, walk, run, attack, die (left to
right). `?demo=army` marches `n` soldiers (half footmen, half riflemen) on a castle of `cn` voxels; blast it with
`__engine.detonate(4)` (wall centre) to kill soldiers with debris. Hooks: `__engine.crowds` (one Crowd per model),
`__engine.census()` -> `[{total, marching, fighting, dead}, ...]`. Rotation sign convention for clips is documented at
the top of `src/animation/clips.ts` (rx > 0 swings a hanging limb back, tilts an upright part forward).
WGSL gotcha: `meta` is a reserved word.

### Modeler material system and crowd LOD

- `ModelDef` parts: shapes `box|cylinder|sphere|cone|wedge|capsule|frustum`, smooth normals, per part `rough`, `metal`
  and `pattern` (`none|camo|mail|cloth|leather|wood`, evaluated procedurally in `crowd_mesh.wgsl`, faded out with
  pixel footprint so distant soldiers do not shimmer). Colour alpha > 0.5 = team-tinted part (red attackers, blue
  defenders). `mirrorTo` duplicates a part to the other side. Vertex = 32 B (see `model.ts`).
- Every `UnitSpec` has `model` (detailed) AND `lowModel` (same skeleton, cheap). Add both in `src/modeling/registry.ts`.
- Crowd rendering is GPU driven: `crowd_cull.wgsl` frustum-culls and picks the LOD per soldier (`lodDistance` 75,
  `maxDistance` 1200, `cullMargin` 30 keeps off-screen shadow casters) and bumps indirect-draw instance counts, so the
  CPU never knows how many are drawn. Check with `await Promise.all(__engine.crowds.map(c => c.visibleCounts()))`
  -> `[{lod0, lod1}, ...]`. Shadows are cast by both LODs.
- GOTCHA: WebGPU forbids `copyBufferToBuffer` inside one buffer (invalidates the whole command buffer and nothing
  renders); bump such counters in the shader instead.
- Measured: 100k soldiers + 100k-voxel destructible castle, all far LOD: ~14 ms/frame.
- Look at detailed soldiers: `shot --query "?demo=models&yaw=0.25&pitch=0.1&dist=21" --pre "(()=>{window.__engine.camera.target=[54,3.2,62]})()" --hide-hud`.

### Modeler v2: curved plates, revolved parts, grouped assemblies (used by the legionary)

The first soldiers looked toy-like for two reasons: the modeler only had boxes/capsules/spheres/frustums, and there was no
reference. Both are fixed by adding shapes and by building from a reference photo (give the AI a reference image of a unit:
it can then match proportions, armour layout and colours; without one it invents generic shapes).
- `shape: 'arc'` - a curved panel (slice of a tube): `size [arc length, height, thickness]`, `bend` radians (default 1.3),
  bulges towards +Z. Shields, cheek plates, neck guards, hull plates, car body panels.
- `shape: 'lathe'` - surface of revolution about Y from `profile: [[radius, y], ...]` listed TOP -> bottom (a turned part);
  normals are smoothed across gentle corners and creased across sharp ones (> ~50 degrees); `size: [1, 1, k]` makes an
  ellipse (k = depth/width). Helmets, bosses, cuirass bands (one lathe with stepped overlapping bands), skirts, wheels, barrels.
- `placeParts(parts, pos, rot)` (exported from `model.ts`) places a whole sub-assembly in one go: author a shield with its
  rim, boss and emblem in its own frame, then orient it on the joint. `Part.rotMat` is the 3x3 result (replaces `rot`).
- Tips that worked: model the plates as overlapping lathe bands over a coloured under-layer (the red tunic shows in the
  gaps, like the photo); use `mirrorTo: 'head'` to mirror a part on the same joint (eyes, cheek plates); pick the carry
  pose FIRST (clips) because the joint frames rotate with it - the scutum was authored so it stands upright when the left
  forearm is held forward (height along the joint's +Z), and the pilum needs a clip where the right forearm hangs
  nearly straight (`LEGIONARY_CLIPS`) or it points backwards.
- `legionary` (era `ancient`): 7,012 triangles near, a cheap LOD model for distance. Use as attackers with
  `?demo=battle&au=legionary` (`au=` / `du=` pick attacker / defender unit ids).
- Look: `shot --query "?demo=models&yaw=-0.7&pitch=0.05&dist=8.5" --pre "(()=>{window.__engine.camera.target=[46,2.1,82]})()" --hide-hud`
  (the legionary row is z = 82; x = 46 idle, 54 walk, 62 run, 70 attack, 78 die).

## Soft bodies: plastic bonds and the crash-test truck (BeamNG-style prototype)

The same bonded-particle lattice that makes brittle masonry can make DEFORMABLE bodies: set a yield strain and bonds flow
instead of snapping. Prototype: `?mat=solid&scene=crash` (engine sandbox; `R` relaunches).
- **Plastic bonds (`sim.wgsl`):** a bond slot is now `partner id (low 20 bits) | signed rest-length offset (high 12 bits)`;
  0 offset = nominal, so all existing worlds are unchanged. With `params.mixed.z = yield strain > 0`
  (`ParticleWorld.plasticYield`), a bond whose strain `r / rest - 1` exceeds the yield value moves its REST length so the strain
  stays at the yield value: permanent deformation in tension and compression (rest scale clamped to 0.42..1.58 of nominal).
  Both ends of a bond hold identical copies and apply the identical update. Breaking is measured against the NOMINAL length
  (`breakStretch`, 1.7 in the crash scene vs 1.03 for masonry), so metal tears only at large strain.
  Other readers of bonds mask the id: `explode.wgsl`, `rigid.ts` (`raw & 0xfffff`); `meter` and stats only test `!= NONE`.
- **Scene (`crashScene()` in `structures.ts`):** a 15 m-class truck built from thin SHELLS (floor pan, doors with window openings,
  roof, hood, bumper, firewall) with a solid engine block and four wheel discs, launched at 55 cells/s (`cv=`) into a static
  concrete barrier (ids ordered barrier, body, wheels; the barrier starts asleep, so it is immovable). Floor friction is low
  (`fric=`, default 0.25) so the truck coasts. Rigid-chunk promotion is switched OFF in this scene (the truck is one awake
  moving cluster and must not become a rigid body). URL: `yield=` (default 0.04), `cv=`, `fric=`, `bs=`.
- **Paint:** `Cam.misc.w` = first vehicle particle id, `Cam.veh.x` = first wheel id; `fluid_solid.wgsl` paints those red metal /
  black rubber instead of stone (and skips the "fast debris dust" tint).
- **Measured:** the truck shortens from 30 to ~25-27 cells, the cabin and hood fold, kinetic energy goes to 0 and it stops;
  100% of bonds survive (all deformation is plastic), no NaNs; yield 0.02/0.04/0.10 all stable. Castles (plasticYield = 0)
  behave exactly as before (28% broken by the same two charges).
- **Look:** `shot --query "?mat=solid&scene=crash&manual=1&noball=1&frame=0&dist=48&yaw=2.1&pitch=0.22" --pre "(()=>{window.__engine.camera.target=[64,6,84]})()" --wait 9000 --hide-hud`.
  Slow motion for the impact itself: add `ts=0.12` (the crash is over within ~1 s at normal speed; headless screenshots land after it).
- **What is NOT BeamNG yet:** no rolling wheels / suspension / drivetrain (the wheels are fixed discs, the truck just coasts),
  one material per scene (no separate glass / rubber / steel yield and break strengths), 0.5 m cells (a real car's panels are
  thinner than one cell), no damage-driven behaviour (steering, engine), no instability from buckling beyond what the lattice gives.
  Natural next steps: wheels as rigid bodies (the rigid-chunk system) with motor torque and spring-damper bonds to the chassis,
  per-id material tables (yield / break / density), a smaller cell scale for vehicle worlds (gravity in cells/s^2 scales with it).
- **Gotcha:** WGSL reserved words keep biting: `target`, `meta`, `ref`.

### Driveable truck: wheels as rigid bodies on suspension joints (`&drive=1`)

`?mat=solid&scene=crash&drive=1` starts the same truck AT REST with working wheels. Hold **W / Up** to drive (`X` + W = reverse),
**S / Down** to brake; add `&auto=1` for permanent throttle (useful for headless tests). Orbit / zoom as usual, `R` restarts.
- **Wheels:** each wheel disc is its own group: never bonded to the chassis, promoted to a rigid body on the first frame
  (`RigidChunks.promoteGroups`, ids -> bodies 0..3) and given a `grip` (default 120, `?grip=`): the member contact kernel multiplies
  its ground slip friction by it, which is what gives traction; tyres are also 6x harder to shatter than masonry.
- **Suspension (`shaders/rigid_wheel.wgsl`, one thread per wheel, between the member contacts and the body integration):**
  spring-damper from the wheel centre to (average of 16 chassis particles near the axle + rest offset): stiff horizontally
  (kh 60000), soft vertically (kv 14000, damped), force capped at `tune.fmax` (30000) so a stalled chassis is not shredded.
  The equal and opposite load goes into the 16 anchor particles as velocity change (capped at 4 cells/s per substep).
  Axle kept parallel to world X by an alignment torque (spin about it is free); motor torque about the axle (`tune.motor` 18000,
  max wheel spin 40 rad/s); brake = damping of the axle spin (`tune.brake`). `__engine.world.rigid.tune` is live-editable.
- **Hooks:** `__engine.world.driveMode`, `__engine.world.rigid.setDrive(throttle, brake)`, `rigidStats()` (wheel bodies, spin).
- **Measured:** idle truck settles on its suspension and sits still (mean speed 0.0); with throttle it accelerates from rest
  (3.7 -> 12 -> 20 cells/s) with all 4 wheels alive and spinning, hits the barrier and crumples 3-4 cells, 0% bonds broken, no NaNs.
  Hold W for ~3 s at `ts=0.25` -> 6-10 cells/s.
- **Bug worth remembering:** anything that mixes `idMap` with `pos`/`vel` before the first physics step reads garbage: those
  buffers are still in SPAWN order while `idMap` already refers to SORTED order. `encodeFrame` therefore sorts once and copies
  `sortedPos/sortedVel` back into `pos/vel` before promoting the wheels (without it the suspension kicked the truck to 30 cells/s).
- **Known limits:** no steering (axle is fixed to world X, so the truck only drives along Z), the motor reaction torque is not
  applied to the chassis (no squat), brakes are traction-limited and weak (`grip=` helps), the truck is ~15 m at 0.5 m cells, one
  yield/break strength for the whole vehicle. Next: steering (rotate the axle target about Y), per-id material table, a
  chassis frame for the joint (today the anchor offsets are in world axes, fine until the truck yaws a lot).

### Physics nodes vs the visible mesh (BeamNG-style soft meshes), first person, ground friction

The particles are PHYSICS NODES; what you see in the vehicle scenes is a real mesh skinned onto them (`?mesh=0` shows the old cubes).
- **Authoring:** `modeling/vehicles.ts` builds the truck (`truckModel`) and a wheel (`wheelModel`: lathe tyre + rim + hub + lugs) with
  the normal modeler (`arc` fenders, `lathe` tyres, capsule bumpers, emissive lights, `glass`). Parts use new patterns:
  `emissive` (lights) and `glass` (skipped when the camera is inside); pattern `camo` is reused as METALLIC CAR PAINT (flake,
  orange peel, clear-coat highlight) by `softmesh_draw.wgsl`. Detail is NOT limited by the 0.5 m lattice.
- **Skinning (`render/softMesh.ts`, `shaders/softmesh_skin.wgsl`):** `SoftMesh.create(device, world.softBuffers, model, binding)`.
  Binding `skin` = each vertex follows its 4 nearest particles (position = sum w * (particle + rest offset); one compute
  thread per triangle; each vertex normal is rotated by the rest-face-normal -> current-face-normal rotation so smooth shading
  survives folding). Binding `rigid` = exact body transform (wheels, `body` index). Draw = vertex pulling, both faces, PBR +
  sun shadows (also a depth caster). `fluid.softMeshes` are skinned before the shadow pass; while any exist the vehicle's
  physics cubes are hidden (`Cam.veh.y`), `fluid.showNodes` (key **N**, `?nodes=1`) shows them too, like BeamNG's node view.
- **Cameras (`vehicle/rig.ts`):** `Tab` cycles orbit -> chase -> cockpit (first person, drag = look around, glass hidden),
  `?cam=chase|cockpit`. The vehicle pose comes from a GPU gather of 4 roof particles (`PoseProbe`, 3-slot staging ring,
  async map) that is a few frames old and extrapolated with the measured velocity. `OrbitCamera.override` carries the pose.
- **Ground friction:** the floor is now COULOMB friction for bonded worlds (`sim.wgsl`: removes at most mu x the normal speed
  just taken away; mu = `settings.friction`, 0.75; `?fric=`), so rubble and debris stop in a realistic distance instead of
  sliding like on ice; rigid chunks use the same law at each contact point (`rigid_member.wgsl`), tyres mu 1.5.
- **Measured:** frame cost of the 2 soft meshes is negligible (compute per triangle); all modes + both truck scenes clean.
- **Honest limits:** the skinning is translation-only (offsets do not rotate), fine for the local crumple but a part far from its
  nodes (mirrors) swings wrongly under big rotations; physics shapes are still HAND-BUILT voxels (`crashScene`), only the
  visible mesh is authored in the modeler. The general path is `mesh -> voxelise into nodes -> skin the same mesh`
  (that `voxelizeModel` step now exists: see the next section).
  Truck shadows still come from the physics cubes; glass is opaque from outside; lighting and materials are not yet photoreal
  (see the glass pass and rest-space patterns for what exists).

### Any model -> physics: `voxelizeModel` (the general path; no more hand-built voxel shapes)

`modeling/voxelize.ts`: `voxelizeModel(def, { scale, origin, thickness, bounds })` samples every triangle of every PHYSICAL part
densely (0.4 cell) and turns the touched cells plus the cells just inside the surface (`thickness`, default 1 -> a 2-cell shell)
into particles. Parts with `physics: false` (trim, lights, glass, mirrors, interior, fenders) are drawn but add no nodes. Then
`SoftMesh` skins the SAME model onto those nodes. So anything the modeler can make is a deformable / destructible body.
- **Truck:** `crashScene()` now voxelises `truckModel` (2,940 body nodes) instead of hand-placed cells; `?hand=1` restores the
  old hand-built hull for comparison. Driving, suspension and crashing all work on the generated hull (accelerates 2.6 -> 14.7
  cells/s, 0% bonds broken, settles).
- **Model scene:** `?mat=solid&scene=model&unit=legionary&scale=4&manual=1&noball=1` voxelises ANY registered unit (`unit=` footman,
  rifleman, archer, legionary) at `scale` onto a stone plinth; the detailed mesh (rest pose) is skinned onto the nodes; it starts
  ASLEEP (a statue) and the plinth never bonds to it. Click with the tools (Z explosive, X cannonball, `bv=38` for a gentle hit,
  `yield=0.08` for a softer body) and it falls / deforms / tears. `nodes=1` shows the physics shell next to the mesh.
- **Tearing:** a skinned triangle collapses (softmesh_skin.wgsl) when any EDGE is stretched past 1.45 x its rest length (+0.35 cells), crushed below 0.4 x, or the triangle becomes a needle (area < 12% of rest). Edge-wise rest lengths come from the rest positions in statV.rest. The first version tested only the longest edge with 2.2 x + 1.6 slack and left needle fins along fractures and grey shards poking through roofs after blasts (found by the user's review; verify with `shot --query "?demo=battle&n=200&def=0&dist=70&pitch=0.25" --eval "(async()=>{for(let i=0;i<4;i++){__engine.detonate(i);await new Promise(s=>setTimeout(s,400))}})()" --wait 14000`). So a torn mesh
  disappears instead of smearing across the scene; nodes that break free are drawn as chunks again (`fluid_solid.wgsl` hides only
  BONDED vehicle / model nodes). Without this an explosion produced screen-wide coloured streaks.
- **Helpers:** `buildRestModel(def)` (rest-pose mesh with joint pivots applied), `transformMesh(mesh, scale, offset)`,
  `Part.physics`. Voxel coordinates must be 0..255 and y >= 0 (the lattice key packing).
- **Glass:** parts with pattern `glass` are drawn in a separate alpha-blended pass after all opaque geometry (`SoftMesh.drawGlass`,\n  `fsGlass` in `softmesh_draw.wgsl`): Fresnel reflection of the procedural sky over a faint dark tint, no depth write; skipped\n  from inside the cab (cockpit camera). So the truck's interior (seat, dash) is visible through the windows.\n- **Limits:** the shell is as coarse as the lattice (a scale-4 soldier has ~1-2 cell limbs, so the pilum is one column of nodes
  and thin parts snap easily); no interior fill (`thickness` only); one material (yield / break) per scene; skinning is translation
  only; a full-speed cannonball (110 cells/s) vaporises a thin shell - use `bv=` for a gentler hit.

### The castle is an authored mesh now (skinned onto its physics nodes)

`modeling/castle.ts` `castleModel(layout)` authors the castle from the same dimensions as the physics lattice (`world.castleLayout`):
four tessellated curtain walls, four towers (slightly proud so faces never z-fight), merlon rows on every wall and tower top,
conical tower roofs, arrow slits, a string course. `main.ts setupCastleMesh()` builds it after EVERY `resetWorld` (solid castles only;
`?mesh=0` turns it off): `SoftMesh.create(..., { kind: 'skin', ids: all castle nodes })`, then `fluid.hideBondedNodes = true` so every
BONDED cube is hidden while freed rubble still draws as cubes. Press **N** (sandbox) to show the nodes. Old meshes are `destroy()`ed.
- **Needed for it:** `Part.tess` (box faces split into a grid, `tessBox` in `model.ts`) so a wall deforms locally instead of through
  two huge triangles (anything big and untessellated shows up as a grey sliver across a breach: that happened to the string course);
  pattern `stone` (id 8): running-bond courses + mortar + weathering, evaluated in REST space (`SoftMesh` now stores a rest position
  and rest normal per vertex, 64 B), so it stays glued to the surface as it deforms. Weathering = large stains, rain streaks, ground
  grime so it does not average to flat grey at distance.
- **Measured:** the mesh is ~80k vertices skinned each frame (one thread per triangle) with no visible cost; CPU build takes ~1 s at level
  load (the cubes show until it is ready). The battle demo and the sandbox use it.
- **Look:** `shot --query "?mat=solid&n=150000&manual=1&noball=1&frame=0" --pre "(()=>{const c=__engine.camera;c.target=[64,20,64];c.distance=135;c.yaw=0.85;c.pitch=0.3})()" --wait 9000 --hide-hud`
  (`dist=` / `yaw=` are NOT read for the plain sandbox: set the camera in `--pre`). Breach: add `__engine.detonate(4)` in `--pre`.
- **Known artifacts / limits:** faint fan-shaped shading seams on very large wall faces (not yet explained: not shadow bias); torn walls
  drape the mesh over the rubble like cloth (the mesh follows nodes that are still bonded to something); the soldiers' defending
  positions ignore the merlons (they stand mid-wall); no gate, arches or interior buildings; physics shape is still the plain ring.

### Crowd individuality (no more clones)

Every soldier differs, with no extra memory (all derived from hashes of the soldier index, evaluated on the GPU):
- **Gait / posture (`crowd_pose.wgsl`):** stride and swing amplitude 0.82..1.18x, a forward/back lean, shoulder droop, and head glances
  (a slow sinusoidal look-around plus a fixed yaw offset). The fallen keep their death pose. Joint numbers are the shared humanoid rig
  (1 spine, 2 head, 3 / 5 upper arms).
- **Colour / wear (`crowd_mesh.wgsl`, vertex stage):** team cloth gets a per-soldier dye lot; skin-coloured parts (detected by colour,
  non-metal) get a skin-tone range; steel gets bright / dull / dented variation plus extra roughness; other materials get wear; every
  soldier gets mud splashed on the feet and shins. Applies to both LODs.
- **Formations (`battle/siege.ts`):** ragged ranks (+-0.28 cell jitter in x and z), heading jitter, build 0.92..1.08 (6% tall men at
  1.06x), pace 0.93..1.07 with ~4% slow stragglers; defenders get position, facing and height jitter too.
- **Cost:** 100k soldiers + a 100k-voxel castle ~15-19 ms/frame in the headless benchmark (noisy +-4 ms); the variation is a few extra
  hash evaluations per soldier.
- **Equipment variants (Part.variant 0..15, packed in the high nibble of the vertex pattern byte; no extra memory):** a part with\n  variant g is drawn only for some soldiers, chosen by a hash of the soldier index (ariantVisible in crowd_mesh.wgsl and\n  crowd_shadow.wgsl, so shadows match). Groups 1..7 are visible for g/8 of soldiers; groups 8..15 are the COMPLEMENT of group g-7\n  (same hash) so alternatives never overlap; different group numbers are independent. Assigned at the end of humanoid.ts:\n  legionary: shield 87% (group 7), pilum 75% (6) else a drawn gladius (13), centurion 12.5% with crest + red cloak (1), feather plume\n  (3); footman: shield 87%, plume 25%; archer: hood feather 37%; rifleman: night-vision mount 50%, radio 62%. Add your own with\n  ariant: on any part (low LODs have none). SoftMesh masks the nibble off (& 15).\n- **Ideas not done yet:** standard bearers / officers with their own weapons, per-soldier weapon states, formation behaviours (testudo),\n  blood and wounds, individual idle fidgets with real clips.

## Demos (the engine is the product; each demo is a different kind of game)

The castle siege, the truck, the model drop, the forest and the ragdoll are DEMOS of engine capabilities, not one game. Pick the URL (all on `app.html`):
`(no query)` or `?demo=battle` castle siege | `?mat=solid&scene=crash[&drive=1]` truck | `?mat=solid&scene=model&unit=legionary` model-to-physics | `?demo=forest` forest | `?demo=ragdoll` ragdoll | `?demo=inspect` model inspector.

### Forest (`?demo=forest&trees=30000&half=750`) - first person, scale, chop every tree
- **Controls:** click the canvas to capture the mouse, WASD walk, Shift run, mouse (or Q / E, arrows) to look, left click swings the
  axe at the tree under the crosshair (2 + ceil(2 x scale) blows). `trees=` count, `half=` half-size of the square forest in cells
  (0.5 m each; 100,000 trees on 2.8 km x 2.8 km is fine).
- **Trees (`modeling/trees.ts`):** two procedurally authored species, conifer (stacked needle tiers) and oak (limbs + lumpy crown), on
  a 5-joint rig (`root` = stump, `t1..t4`). They are INSTANCED CROWDS in `preview` state (`demos/forest.ts`): GPU frustum culling,
  2 LODs, shadow casting, wind sway = an animation clip (`TREE_CLIPS`) whose phase is a function of position so gusts roll across
  the forest. New patterns `foliage` (clumps, speckle, radial frond streaks, light shining through leaves) and `bark` (furrows) in
  `crowd_mesh.wgsl`; the per-soldier variation code gives every tree its own shade and lean. `crowd.cullMargin` was raised to 30
  because trees are tall.
- **Measured:** 100,000 trees ~4 ms/frame (244 fps headless), 30,000 trees ~3 ms; only ~30k are drawn after culling, almost all at LOD 1.
- **Felling (`demos/felling.ts`):** the target is the nearest standing tree within 4.2 cells of its surface in the view cone. On the
  last blow the tree becomes physics: the standing instance is hidden (`Crowd.setScale(i, 0)`), the stump (joint `root`) is voxelised
  into static sleeping nodes, everything above (trunk, limbs, foliage) is voxelised into a bonded body, promoted to a RIGID BODY
  (`queuePromotion`, grip 1.2 = tough but normal friction) with a shove away from the player, and its mesh is the same detailed tree
  rigidly bound to that body; the stump mesh is skinned to the stump nodes and the triangles across the cut tear. Measured: the
  trunk comes to rest ~10.7 cells from the stump (half its length) in under 2 s; 12 felled trees = 3,238 physics nodes, 12 bodies,
  no NaNs, 300 fps.
- **New engine APIs this needed (all general):**
  - `world.initEmptySolid(maxParticles)` + `world.addBody(voxels, { asleep, vel })`: append a bonded body to the RUNNING physics
    world at any coordinates (bonds between neighbouring cells, sleep state, initial velocity); returns the new ids.
  - `world.queuePromotion(groups, grip)`: turn added particles into rigid bodies at the start of the next frame (it sorts once and
    copies the sorted arrays back first, see the idMap lesson above); `RigidChunks.promoteGroups(groups, grip, base)`, `allocBodies`.
  - `voxelizeModel(..., { yaw })`, `transformMesh(mesh, scale, offset, yaw)`, `filterModel(def, joints)` (split a model by rig
    joint: stump vs trunk), `FpsController` (`game/fps.ts`), `OrbitCamera.inputEnabled`, `Sfx.axeChop()` / `Sfx.treeFall()`.
  - Lattice coordinates for the VOXELIZER must be 0..255: voxelise in a local frame near (64, 0, 64) and shift the cells by whole numbers.
- **Limits:** flat ground (no terrain heightfield yet), no axe model in hand, no wood chips / leaves, felled trees stay as physics
  bodies forever (a settled body could be converted to static sleeping nodes to allow thousands), foliage is solid blobs / cones (no
  alpha-cut leaves), one tree falls at a time per click, shadows only within 140 cells of the player.
- **Ideas:** terrain with hills (a shared height function for render + physics floor), grass and undergrowth instancing, birds, fog
  and god rays, branches that can be chopped individually, logs you can carry, a river.
- **Look:** `shot --query "?demo=forest&trees=60000&half=1000" --pre "(()=>{const f=__engine.forest();f.fps.x=-320;f.fps.z=-100;f.fps.yaw=-2.2;f.fps.pitch=0.12})()" --wait 5000 --hide-hud`.
  Hooks: `__engine.forest()` -> `{ trees, fps, felling, crowds }`. Walk in tests by setting `fps.x / z / yaw`; call `forest.felling.swing()`.

## Unbounded world (sparse hashed grid)

Solid worlds (`?mat=solid`, `?demo=battle`) have NO walls: debris flies anywhere (only the ground at y=0
stops it). The sort grid is a TRUE SPARSE table (`Params.wrap.x = 2`, `ParticleWorld.gridMode`); only occupied space costs
anything and the table size follows the PARTICLE count, never the world size. Water, grains and flood (`mixed`) keep the
walled dense box because they need walls. `?grid=torus` selects the older mode (cell coords wrapped modulo the grid dims,
`wrap.x = 1`) for A/B tests.
- **Layout:** space is cut into REGIONS of 4x4x4 cells. A region is found by an open-addressing hash table (`count.wgsl`
  inserts with `atomicCompareExchangeWeak`; keys live in the TAIL of the `offsets` buffer, `offsets[wrap.w + region]`, so no
  kernel needs a 9th storage buffer; cleared every substep). Each region owns 64 consecutive sub-cells (16 bricks of 4 cells
  along x), so the existing count -> prefix scan -> scatter pipeline runs unchanged on sub-cell counters, and a 3-cell row is
  still one contiguous run (two when it straddles a brick). Regions ~ N/32, so 147k particles -> 8192 regions = 524k entries
  (half the dense 1M).
- **Neighbour access:** `shaders/grid_neighbors.wgsl`. Prepend it to any kernel that declares `offsets`, call
  `beginNeighbours(ci)` once per particle (looks up the <= 8 regions the 3x3x3 block touches, independent probes), then loop
  the nine `neighbourRuns(ci, dy, dz)` rows (up to 2 ranges each). Used by `sim.wgsl`, `crowd_update.wgsl`, `rigid_member.wgsl`,
  `pick.wgsl`. Never index `offsets` yourself.
- **Safety:** a key is a 31-bit hash; if two regions ever collide or the probe runs out they just share a slot, which is
  harmless because every neighbour loop tests true distances. So aliasing can only cost speed, never correctness.
- **The lesson that made it fast:** a plain random hash was 2x slower in the sim kernel (neighbour particles scattered across the
  sorted arrays -> cache misses), not because of hashing or probing. Bigger regions (4x4x4 contiguous) fixed it: sparse sim
  is within ~8% of the dense torus (3.9 vs 3.6 ms), the sort is cheaper, total frame 5.6 vs 5.5 ms (147k castle).
- **What it enables:** the grid dims now only bound where a castle is BUILT. Sparse worlds build castles of > 260k voxels on a
  192x96x192 site: `?mat=solid&n=650000` -> 543,296 particles (was capped at ~300k), asleep, no NaNs, 15.5 ms/frame idle;
  a blast on it settles (44% broken, KE 0.001). Loose debris and the army hit test work anywhere.
- Loose (unbonded) chunks get quadratic air drag (k = 0.004) in unbounded worlds so debris arcs ~100 m, not 600 m.
- Limits: the table is sized once per reset (`regions` doubles until >= N/32). Heavy scatter (more occupied regions than
  slots, e.g. ~100k scattered grains) degrades speed gracefully via shared slots; a re-size on overflow is future work.
  The renderer's floor/terrain, shadow focus and camera defaults still assume the castle area.
- Hooks: `__engine.world.gridMode` (0 walls, 1 torus, 2 sparse), `__engine.world.sparseSlots` (regions).
- Bench recipe (headless): `__bench.suspend = true`, wait ~6 s for the GPU queue to drain, then `__bench.run('all'|'sort'|'sim', 40)`.
  Do not time anything while the page's own frame loop is submitting: the backlog is several seconds.
## Sleeping solids (rigid castle)

In pure solid worlds (`?mat=solid`) the castle starts ASLEEP: no sag, no jitter. Per-id counter in `sleepBuf` (binding 8 of `sim.wgsl`); a bonded particle that moves < 0.04 cells/s for 24 substeps sleeps (pinned, skips the contact scan and spring maths). It wakes on: explosion impulse, any bond partner off its rest length by > 1.2% or moving, the wrecking ball within radius+2.5. Wakes spread one bond per substep. Debris (no bonds) never sleeps. Bonded particles no longer bounce on the floor. Mixed/flood worlds keep sleeping OFF (buoyancy would not wake sleepers).
- Hooks: `await __engine.sleepCount()`; URL `sleep=0` disables it (A/B tests).
- Measured (147k castle): idle sim kernel 3.47 -> 2.46 ms per 16 substeps (-29%); idle meanKE 1.14 -> 0. After a blast the wreck settles in ~18 s with ~109k of 147k asleep; no gain once settled because sleepers still read bonds and the grid sort covers everyone. Next win would be a static grid for sleepers.
- Gotcha: calm is measured from actual position change (not velocity) because floor contact makes velocity noisy.

## Battles: defenders, ranged weapons, the siege

The default page opens the medieval siege (`?demo=battle`); `?demo=battle&era=modern` is the modern assault.
Code: `src/battle/` (`siege.ts` coordinator, `gun.ts` projectile system, `placement.ts` battlement posts),
`shaders/battle_fire.wgsl` (fire + landing kernels), `shaders/battle_proj.wgsl` (streak renderer).

- **Units:** footman (attackers), archer (defenders, longbow, `ARCHER` in `humanoid.ts`), rifleman (modern, both sides).
  Soldier state `hold` (=4) = stand on a post facing `heading`, play the attack clip for 0.9 s after each shot
  (`hitTime` of a LIVING soldier = time of its last shot). `SoldierInit.y` sets the feet height (wall tops).
- **Support:** any soldier with y > 0 is tested each tick against the particle grid; no masonry within 1.2 cells under
  the feet = they fall and die (dead soldiers also drop until they land on something). So blowing a wall kills its defenders.
- **Guns:** `Gun.create(device, shooterCrowd, [enemyCrowdA, enemyCrowdB?], cfg)`. Each shooter rolls `rate * dt`, samples 6
  enemies, takes the nearest in range, leads marchers, adds scatter (`scatter * (1 + 0.03 * range)`), spawns a ballistic
  projectile (analytic path, gravity 20 cells/s^2). On landing it kills the first living soldier within `killRadius` among
  the 9 soldiers around the intended target index, so misses are real. Configs: `ARROW_GUN`, `RIFLE_GUN` (defenders),
  `RIFLE_ASSAULT_GUN` (attackers, fire only in state fight). Pool = ring buffer (4096). Drawn as camera-facing streaks
  into the scene pass (`fluid.guns`). Debug: `await __engine.siege().guns[0].shotsFired()`.
- **Siege:** `Siege.create(device, world, {era, attackers, defenders})`, `.start()` places both armies on the current
  castle (`world.castleLayout` from `structures.ts`), `.counts()` = living per side (readback; poll <= 2 Hz), `.update()`.
- **Enemy artillery:** `?bombard=14` (seconds between shots) or `__engine.bombard()` fires a cannonball at a random wall spot.
- **Look at it:**
  `npm run ai -- shot --query "?demo=battle&noball=1" --wait 6000 --hide-hud --out ai-out/battle.png`
  (params: `era=medieval|modern`, `n` attackers, `def` defenders, `cn` castle voxels, `dist/yaw/pitch`; the eye is on the
  -Z side, yaw ~ PI + 0.4). Wall-top view: add `--pre` setting `camera.target` to `[cx, H, minZ]`, pitch 0.95.
- **Measured:** 3,000 attackers + 320 defenders ~6.4 ms/frame; 20,000 + 400 ~7 ms (display-bound, 144 fps headless).
  Medieval balance (320 archers vs 3,000): ~100 attackers die per second under fire early on; modern defenders are
  thinned from 214 to ~40 in 24 s.
- **Gotchas:** one buffer cannot be bound twice read_write in a pass (absent enemy crowd = a dummy buffer); a GPU
  validation error invalidates the whole frame so ALWAYS check `errors`; infantry at the wall do not yet damage it
  (no melee/ladders) - only cannonballs and the player's charges breach.

## Model inspector ("eyes" for modelling) - `?demo=inspect`

Use this whenever you create or change a unit/model: one command gives a contact sheet of 12 views on a neutral studio backdrop, a proportions report against typical human ranges, and an optional silhouette comparison with a reference image. Always LOOK at the sheet; do not judge a model from one screenshot.

- **Sheet**: `node tools/idev.mjs inspect --unit legionary [--clip idle] [--phase 0.1] --out sheet.png` (units = ids in `src/modeling/registry.ts`). Default views: front, back, left, right, 3/4 front L/R, 3/4 back, top, head, torso, legs/feet, weapon side (`--views q1,head,...` to choose, `--cols 4 --tile 420`). Prints JSON; the picture is `--out`.
- **Isolate parts**: `--hide helmet,shield` or `--only torso,armL_u` (part names OR joint names) - fix one thing at a time.
- **Proportions**: written to `<out>.proportions.json` (full per-part table: centre height, width/height/depth in metres) and summarised in the output with `<-- CHECK` flags: body height, head size vs body, shoulder/hip spacing, joint heights as fractions of height, arm length. Every part is measured from its own built mesh. Typical ranges are for a real adult; the first run on the legionary found head 1.7x too big, shoulders 1.7x too wide, legs too short.
- **Reference comparison**: `--ref front.png` (plain/white or flat background; front view, figure roughly upright). Renders the model in key mode (flat backdrop), masks both, scales to equal height and writes `<out>.ref.png` (reference | model | overlay: red = model only, cyan = reference only) plus `silhouetteIoU` and `widthBands` (16 height bands, ratio = model width / reference width; >1 = too wide). Use `--refview q1` for another angle.
- **In page**: `__engine.inspect()` -> `setup({unit, clip, phase, hide, only, lod})`, `view(name)`, `setView({yaw,pitch,dist,ty})`, `studio(0|1|2, [r,g,b])` (0 world, 1 studio, 2 key/silhouette), `proportions()`, `parts()`, `pose(clip, phase)`, `bounds`, `views`. `fluid.studio` drives the shader flag `cam.studio`.
- **Gotchas**: model vertices are stored relative to their joint pivot (add the joint's rest position to get model space); held items (joints weapon/offhand/prop) and ornaments (names with crest/plume/knob/spike/...) are excluded from body height; the headless window is ~640x490 so tiles keep that aspect.
- **Disk**: each headless run makes a temp browser profile (~30 MB+); the tool now deletes it on exit. If C: ever fills up (ENOSPC), delete `%TEMP%\idev-browser-*` (it had grown to 14 GB).
- **Workflow for a new unit**: reference image -> `inspect` sheet -> list the 3 biggest differences (use `--ref` bands and CHECK flags) -> fix -> repeat until the flags are gone and the overlay is mostly white.
- **Close-ups**: the inspector uses an override camera with near = 0.04 (the normal orbit camera clips at 1 cell, which made faces look hollow). `--refcrop x0,y0,x1,y1` (fractions) picks one figure out of a turnaround sheet. `--only/--hide` still frame the whole unit.
- **Lathe shells are single-sided**: add an inner shell (profile reversed, radii x0.96) for anything seen from inside (helmets).
- **Case study (legionary)**: first inspector run found head 1.7x, shoulders 1.7x, short legs, see-through helmet. Fixed by giving the legionary its OWN skeleton (`LEGIONARY_JOINTS` in humanoid.ts: same joint names/hierarchy so every clip still works, real human proportions: 1.8 m, head 0.15 of height, shoulders 0.36 m apart, hip at 0.5, knee 0.28) and re-authoring every part to it. All checks pass; reference width bands within ~10-20%. A model may use its own `joints` as long as names/hierarchy match (the crowd poses with the detailed model's skeleton, so the LOW model must use the same joints).
- **All four soldiers are on the realistic skeleton** (0.2): `HUMAN_JOINTS` (`LEGIONARY_JOINTS` is an alias) is shared by footman, rifleman, archer and legionary; `humanFace()`, `humanLegs()`, `humanArms()`, `humanLow()` in `humanoid.ts` author the common parts. Every unit passes the inspector's proportion checks (archer: head 0.166 / 0.27 m, marginally over for the hood). The old `HUMANOID_JOINTS` rig and the CPU ragdoll dummy are still chunky (the dummy is a stylised crash-test dummy on purpose).

## GPU ragdolls for crowds (`crowd.blast()`, `examples/crowd.ts`)

Thousands of soldiers can become articulated ragdolls at once. These are the *passive* (limp) kind: a death animation made of physics. The
*active* balancing ragdoll below stays a CPU solver for hero characters.
- **What triggers one**: (1) `crowd.blast(center, radius, strength = 14, up = 7)` (explosion API; strength = knock speed in cells/s at the centre, linear falloff);
  (2) `crowd.knock(index, [vx, vy, vz])`; (3) automatically (`crowd.autoRagdoll = true`): a soldier killed by flying debris is knocked along the debris velocity
  (x0.55, capped 24 cells/s), and one standing on a wall that loses its masonry falls as a ragdoll. Arrow / bullet kills still play the "die" clip.
- **How**: `src/crowd/ragdolls.ts` (`CrowdRagdolls`, created by `Crowd` when the skeleton is `HUMAN_JOINTS`; trees get none) +
  `shaders/crowd_ragdoll.wgsl` with four kernels: `blast` (mark soldiers), `spawn` (allocate a slot, initialise the 11 bodies from last frame's animated pose, so a
  running soldier keeps running momentum), `step` (ONE THREAD PER RAGDOLL runs the whole XPBD substep loop at ~300 Hz on private arrays: gravity, joint position
  constraints, hinge / cone limits, ground-plane sphere contacts with Coulomb friction, joint damping), `emit` (writes bone matrices into the crowd's `jointMats`, so
  the normal crowd mesh draws it, weapon and shield stay in the hand). Physical spec (masses, spheres, limits): `modeling/ragdollSpec.ts`.
- **Soldier record markers** (state stays 2 = dead so guns, census and fall logic need no change): `clipA = 100` pending, `101` active (slot index in the bits of `speed`);
  knock velocity of a pending one rides in `tx` (x), `speedMul` (y), `tz` (z). The pose pass skips ragdolls.
- **Sleep**: a ragdoll below 0.25 cells/s for 0.8 s sleeps; `emit` writes its final pose once and then skips it, so settled battlefields cost almost nothing.
- **Slots**: `Crowd.create(..., { ragdollSlots })` (default 4096, 750 bytes each; `engine.addCrowd(unit, cap, { ragdollSlots })`). When full, extra deaths play the die clip.
- **Measured** (dev GPU, headless): 4,000 soldiers blasted at once: about +2 ms/frame while moving, +1.4 ms with all asleep; 2,095 attackers + 214 defenders ragdolled in a castle blast.
- **Limits**: ground plane only (no collision with rubble or other ragdolls, so piles overlap), passive only (no balance, no getting up), 11 bodies (hands follow the forearms), no gun-kill hook yet.
- **Look / test**: `shot --page examples/crowd.html --eval "(async()=>{const e=__example;await new Promise(s=>setTimeout(s,3000));e.legion.blast([64,0,-30],10,16,8);await new Promise(s=>setTimeout(s,1500));return JSON.stringify(await e.legion.ragdollStats())})()"` (add `e.engine.camera.override={eye:[96,13,-8],target:[64,1.5,-30],fov:0.9}` to frame it). `npm run smoke` asserts that a blast allocates ragdolls.
- **Gotchas learned**: a readback from a buffer without `COPY_SRC` fails silently (GPU validation errors are invisible unless the page listens: `Engine` now logs them); the headless GPU queue lags by seconds, so time-based screenshots of fast events show the end state.

## Active ragdoll / procedural animation (`?demo=ragdoll`, `examples/ragdoll.ts`)

A Euphoria-style dummy: nothing is animated, the motion comes from muscles + a controller + contacts.
- **Solver** `src/physics/articulated.ts`: CPU XPBD articulated rigid bodies (13 bodies, 12 substeps at a fixed 480 Hz, well under 1 ms per frame). Joints are ball (cone limit) or hinge (angle limits); every joint is also a *muscle* (target relative orientation, stiffness = 1/compliance, damping, per-joint `gain`). Ground = sphere contacts + Coulomb friction. `world.root` is an optional absolute-orientation stabiliser for body 0.
- **Rig** `src/modeling/dummy.ts`: yellow crash dummy (ModelDef `DUMMY`), masses and collision spheres (`SPECS`), `buildDummy()`. Units are lattice cells (0.5 m); total mass 77.8 units.
- **Controller** `src/demos/ragdoll.ts`: capture-point balance (com + v/omega0, low-passed), 2-bone leg IK, stance legs commanded to full length at a limited rate (this holds the pelvis up without catapulting it), swing-foot stepping with lift, re-centring steps once settled, a clamped pelvis assist force + root stabiliser, arm spread, a 0.9 s startup grace period, fall detection -> limp with arms bracing towards the fall.
- **Rendering**: SoftMesh `{kind:'bones', base}` binding; vertex joint index is `u[vi*8+7]&255`; bone transforms are written every frame into slots `BONE_BASE (1500) + body` of the rigid-body buffer (pivot position + quaternion).
- **Use it**: `const r = await Ragdoll.create(engine); engine.onFrame((dt) => r.update(dt));`
- **Controls**: click = shove (impulse along the view ray at the hit body), Shift+click = hard, Space = go limp / recover, R = reset, drag/wheel = camera. API: `.info`, `.state`, `.steps`, `.shove(body, dir, impulse)`, `.reset()`, `.w.bodies`.
- **Measured**: stands indefinitely (60 s runs at 144/90/60/40 fps all stable, tilt < 3 deg); impulse 100 is absorbed, 150 (~1 m/s) -> one step and recovery, 300 falls, braces and lies down - identical at 30/60/144 fps because the controller and solver run on a fixed internal step fed by an accumulator. Test at any frame rate with `__engine.ragdoll().update(dt)` in a loop.
- **Gotchas learned**: (1) hinge muscles must be given a pure hinge-axis target (compute the angle), anything off-axis fights the hinge constraint and explodes; (2) a pelvis with three stiff constraints pitches unless the root stabiliser is on; (3) do not re-latch planted foot targets to the actual foot every frame; (4) IK to the actual hip only gives a crouch - command the stance leg length; (5) body speeds are clamped (30 / 40) as a safety net; (6) stiff muscles on light bodies (feet) make the whole figure chatter - keep foot k ~3000; (7) tune on the fixed step: tuning at 2 ms frames hid instabilities that appeared at 16 ms; (8) pelvis assist PD gains matter (kp 15, kd 8 per mass): too stiff gives a slow limit cycle that topples it after ~10 s.
- **Next**: walking gait, getting up, grabbing, a balancing controller on the GPU (the crowd ragdolls above are passive), ragdoll-vs-ragdoll and rubble collision.

## Rendering pipeline (realism)

Scene pass writes HDR colour + linear depth; composite adds FXAA-lite, 12-tap SSAO, exponential fog, ACES tonemap.
Lighting is PBR (GGX, hemisphere ambient, sky reflection; `pbr.wgsl`) with a procedural daylight sky and procedural
terrain/masonry (`noise.wgsl`, no texture files). Sun shadows: one 4096^2 depth map, 5x5 PCF, casters are solid cubes
and crowds, `fluid.shadowFocus` sets what it covers. `fluid.showFrame` toggles the debug frame (off in the demos).
Derivatives (`fwidth`) must be computed before any branch in fragment shaders.

Time scale: default is 2x for everything and substeps follow it automatically (`substepsFor`), so any speed is stable.

## URL parameters (all optional)

| Param | Meaning |
|---|---|
| `mat=water|grains|solid|mixed` | solver: PBF water, soft-sphere grains, bonded destructible castle, or `mixed` = castle in a pool of water ("flood") |
| `demo=` | `battle` (default), `models`, `army`, `forest`, `ragdoll`, `inspect` (see "Running the demos") |
| `bombard=` | battle: seconds between enemy cannonballs (0 = off) |
| `n=` | particle count (solid: castle of about this many voxels, max ~300k; mixed: total, ~55% castle / 45% water) |
| `manual=1` | solid/flood: do not fire the automatic first ball |
| `wd=`, `sd=` | flood: water drag on submerged solids, solid density relative to water (default 6 / 2.4) |
| `view=particles` | show raw particles instead of the water surface |
| `ts=`, `sub=`, `iter=` | time scale, substeps per frame, PBF iterations |
| `bk= bd= bs=` | solid: bond stiffness, bond damping, break stretch (default 12000 / 40 / 1.03) |
| `bv=`, `br=`, `noball=1` | solid: ball speed, explosive radius, disable the automatic ball |
| `xsph=`, `fr=`, `wg=`, `noboat=1` | viscosity, splat radius, workgroup size, compile out boat collision |

## In-page hooks (call with `eval`)

- `window.__engine.stats()` -> mean/max speed, mean height, `meanKE`, overlap %, `nonFinite` (NaN check).
- `window.__engine.solidStats()` -> `bondsInitial/bondsAlive/brokenPct/freeParticles/maxY`.
- `window.__engine.useTool('charge'|'ball'|'cutter', px, py)` -> exactly what a click does (canvas CSS pixels); returns the pick hit.
- `window.__engine.pick(px, py)` -> `{kind: 'particle'|'floor'|'none', point}` under a pixel (GPU ray march through the particle grid).
- `window.__engine.detonate(i)` / `fireBall()` -> preset charge `i` (0-7, base of towers/walls) / fixed wrecking-ball shot.
- `window.__engine.camera`, `.boat`, `.world`, `.fluid` -> live objects (camera: `target`, `distance`, `pitch`, `yaw`).
- `window.__bench.suite(n)` / `.profile(n)` / `.quality(n)` -> timing (ms/frame), per-kernel timing, quality stats.
- `window.__started` is `true` once the app booted; `#hud` and `#err` hold the HUD text and fatal errors.

## Keys (for humans)

`1-5` particle count, `M` water/grains/solid/flood, `V` lit scene / raw dots, `R` reset, `Space` pause, `T` speed,
`[ ]` substeps, `- =` iterations, `WASD/arrows` boat (water/grains), `B` boat on/off, `H` hide HUD.
Solid/flood worlds: **left-click uses the selected tool** (`Z` explosive, `X` cannonball, `C` cutter; toolbar at the
bottom), left-drag orbits, right-drag pans, wheel zooms. `F` / `E` = preset ball / charge.

## Repo map

```
src/core/      math, GPU timer
src/physics/   particles.ts (sort + solvers), structures.ts (procedural voxels), boat.ts
src/render/    camera, particle renderer, fluid (screen-space) renderer
src/shaders/   WGSL: scan/sort, sim (grains+bonds), pbf_* (water), explode, boat SDF, fluid_* (render)
src/index.ts    the npm entry point   src/engine.ts  the Engine facade
app.html, examples/   demo runner and library examples   public/   the website
tools/idev.mjs the AI loop (shot|eval|bench|docs|inspect)   tools/smoke.mjs  smoke test
```

## Solver facts worth knowing before changing things

- **Mixed world ("flood"):** one particle buffer; ids below `params.mixed.x` are bonded solids/debris, the rest are water.
  Everything shares one grid sort. Solids use the explicit bonded kernel (water neighbours only give buoyancy + drag);
  water uses PBF with solids counted as immovable boundary in its density. 8 substeps x 1 PBF iteration per frame.
  Particle ids in `pos.w` must be preserved by every kernel that writes `pos`.

- Everything is a uniform grid (1 cell = 1 particle diameter) re-sorted every substep; solvers read sorted arrays.
- Grains/solids are explicit: keep `omega_max * dt < 2` (omega_max^2 ~ 36 * bondK per 18-bond node). Stiffer bonds need more substeps.
- Solids: particle ids live in `pos.w` (raw u32 bits); `idMap` (id -> sorted index) is rebuilt by every scatter; `bonds[id*18+k]`.
- PBF: never clamp the predicted position (breaks the velocity update); the viscosity sum is gathered in the last delta pass.
- Things measured and rejected: re-sorting less often (fake drag), interleaving pos/vel, row culling for grains, a neighbour list for PBF.

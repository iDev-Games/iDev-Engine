# Changelog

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

# The road to a fixed API (internal planning, never published)

**Status: agreed 2027-01-02.** Renames, moves, host migration and the API check are all done in 0.11; `tools/api-tiers.json` is now the list that counts. Decided since the draft: the core of the particle world and of UI must be stable by 1.0 (the tables below still show them as experimental), multiplayer too after host migration. Generated from `src/index.ts` at 0.10.0.

## The rule for each tier

- **Stable:** what an ordinary game needs, in a shape we expect to keep. After 1.0 it only changes in 2.0.
- **Experimental:** useful and public, but young or likely to change shape. It can be promoted later; promotion never breaks anyone.
- **Tools:** for checking models and sounds while building, not for shipping in a game.
- **Advanced:** internals and demo content.

When in doubt a name goes to experimental: promoting is free, demoting breaks games.

**Nothing breaks in 0.11 for a moved name:** `idev-engine` keeps re-exporting it, marked deprecated, and drops it in 0.12 (done 2027-01-02).

## Counts

| Tier | Values | Types |
|---|---|---|
| stable | 85 | 60 |
| experimental | 173 | 132 |
| tools | 36 | 21 |
| advanced | 60 | 12 |

Today 297 values and 180 types sit under the "STABLE" banner in `src/index.ts`, including groups its own comments call experimental.

## Members of `Engine`

`Engine` is stable, but some of what hangs off it is not. These are marked experimental on the class: `world`, `entities`, `ui`,
`budget`, `addCloth`, `autoplay`, `onCompute`, `keepRunning`. Their types are experimental, so the promise cannot be wider than that.

## Renames and fixes to make before the freeze (these DO break code)

| Now | Proposed | Why |
|---|---|---|
| `FpsController.fov` in degrees | radians | every other field of view is radians |
| vehicle sound `speed` in m/s | cells per second | every other speed is cells per second |
| `engine.fluid` (deprecated alias) | remove | old name of `engine.renderer` |
| `engine.renderer` typed `FluidRenderer` | `SceneRenderer` | a stable member cannot have an advanced, misnamed type |
| `engine.boat`, `engine.timer` | make internal | a demo boat and a GPU timer on every engine |
| `Canvas` (decal painter) | `PixelCanvas` | reads as the HTML canvas |
| `State`, `Spec` (entities) | `EntityState`, `WorldSpec` | too general to claim |
| `EngineOptions.material` | `particleMaterial` | `Material` already means a mesh surface |
| player ids in `NetSession` | ids that survive a new host | needed by host migration, and changes the API |

`audio.setEngine` and `audio.vehicle()` are two car sounds: keep `vehicle()`, deprecate `setEngine`.

## How the promise is enforced

A check (`npm run api`) writes every stable name with its signature (from the built `.d.ts`, class members included) to a file kept in git.
It fails when one is removed or changed, and lists additions. Run in CI and before publishing.
Stable also covers what is not an export: `Engine` members, URL-free behaviour of units and axes, and the saved-game and network formats (versioned).

## Order of work

1. Agree this list.
2. Renames, then moves, with the deprecated re-exports.
3. Host migration (settles the `NetSession` shape).
4. The API check, and stability tiers rewritten in the AI guide.
5. In-game text input: additive, so it may also follow in 0.12.

## The list

### Stable: promised from 1.0

| Area | Exports | Types |
|---|---|---|
| Audio | `Sfx`, `MusicPlayer`, `songStep`, `SampleSound` | `Song`, `SongTrack`, `Instrument`, `SampleOptions` |
| Characters | `blendPoses`, `eulerQuat`, `RigAnimator`, `solveTwoBone`, `Ragdoll` | `AnimLayer` |
| Crowds | `Crowd`, `STATE`, `CLIP`, `UNITS`, `findUnit`, `FOOTMAN_CLIPS`, `RIFLEMAN_CLIPS`, `ARCHER_CLIPS`, `LEGIONARY_CLIPS`, `LEGIONARY_CLOTH`, `withCloth`, `sampleKeys`, `MAX_JOINTS`, `FlowField`, `HUMAN_JOINTS` | `SoldierInit`, `ClipDef`, `JointAnim`, `UnitSpec`, `Key` |
| Engine | `Engine` | `EngineOptions`, `EngineStatus` |
| Game kit | `hideLoading`, `loadStep`, `Input`, `Clock`, `Scenes`, `saveGame`, `loadGame`, `listSaves`, `deleteSave`, `FpsController`, `FollowCamera` | `GameScene`, `Handle`, `Ease`, `FollowCameraOptions` |
| Modelling | `buildModel`, `placeParts`, `filterModel`, `voxelizeModel`, `smoothNormals` | `ModelDef`, `Part`, `JointDef`, `BuiltModel`, `Shape`, `Pattern`, `Vec3`, `VoxelSet`, `VoxelizeOptions`, `Blend` |
| Physics | `meshCollider`, `CharacterController`, `PhysicsWorld`, `RigidBody`, `BallJoint`, `ConeJoint`, `HingeJoint`, `DistanceJoint`, `FixedJoint` | `MeshColliderOptions`, `MeshColliderResult`, `CharacterOptions`, `ShapeDef`, `SimpleShape`, `CompoundChild`, `BodyOptions`, `RayBodyHit`, `GroundSurface` |
| Rendering | `Geometry`, `boxGeometry`, `planeGeometry`, `sphereGeometry`, `cylinderGeometry`, `torusGeometry`, `geometryFromModel`, `Material`, `Texture`, `proceduralMaterial`, `Object3D`, `Group`, `Mesh`, `InstancedMesh`, `PointLight`, `SpotLight`, `Scene`, `Skeleton`, `meshesFromModel`, `meshesByKind`, `AnimationClip`, `AnimationMixer`, `AnimationAction`, `loadGLTF`, `Raycaster`, `Effects`, `Terrain`, `Environment`, `brightestDirection`, `parseHDR`, `gradientEquirect`, `Decals`, `decalPixels`, `OrbitCamera` | `GeometryData`, `MaterialOptions`, `SurfaceKind`, `SurfaceOptions`, `Merged`, `MergeOptions`, `ModelMeshes`, `ModelMeshesOptions`, `AnimationTrack`, `GltfOptions`, `GltfResult`, `RayHit`, `EffectStyle`, `BurstOptions`, `Emitter`, `TerrainOptions`, `TerrainPalette`, `TerrainLayer`, `EquirectImage`, `GradientOptions`, `EnvironmentOptions`, `DecalKind`, `DecalOptions` |
| World | `WorldQuery` | `WorldHit`, `RaySource` |

### Experimental: stays in `idev-engine`, marked, may change in a minor version

| Area | Exports | Types |
|---|---|---|
| Audio | `Ambience`, `layoutSpeech`, `VehicleSound`, `synthVehicle` | `AmbienceState`, `Syllable`, `VehicleSoundOptions`, `VehicleState`, `VehicleEvent` |
| Characters | `recolor`, `dressPerson`, `socket`, `modelSockets`, `useSockets`, `PERSON_SOCKETS`, `RigRagdoll`, `PERSON_BONES`, `QUADRUPED_BONES` | `SocketTable`, `RigBone`, `RigRagdollOptions` |
| Cloth | `Cloth`, `ClothSim` | `ClothAnchor`, `Collider`, `ClothOptions`, `RopeOptions`, `RibbonOptions`, `SheetOptions`, `SkirtOptions`, `HairOptions`, `SimSphere`, `SimCapsule` |
| First person | `fpsArm`, `fpsPoseAngles`, `FPS_POSES`, `FPS_WRIST`, `Viewmodel`, `ViewmodelArms`, `IDLE_CLIPS` | `FpsArmOptions`, `ViewState`, `ArmHold`, `ViewmodelArmsOptions` |
| Foliage | `generateTree`, `leafTexture`, `TREE_SPECIES`, `grassTuft`, `generateRock`, `generateBush`, `flowerPatch`, `reedClump`, `lilyPad`, `mushroomCluster`, `fallenLog`, `barkTextures`, `FoliageField`, `fbm`, `valueNoise`, `hash2`, `rng` | `TreeSpecies`, `TreeLevel`, `TreeOptions`, `TreeGeometry`, `GrassOptions`, `RockOptions`, `BushOptions`, `BushGeometry`, `SceneryGeometry`, `BarkKind`, `Ground`, `FoliagePart`, `FoliageVariant`, `FoliageOptions` |
| Game kit (text input is coming) | `Inventory`, `Locks`, `Lock`, `LockPick`, `UI`, `Widget`, `Bar`, `Label`, `makeTextMesh` | `LockOptions`, `UseResult`, `TextOptions`, `Anchor` |
| Modelling | `PolyMesh`, `ModelStage`, `bakeAO`, `bakeCurvature`, `wearColors`, `shadeColors`, `vertexNormals`, `LowPoly`, `ringPoints`, `ringZ`, `ringX`, `rounded`, `kOf`, `iNear`, `sharpIndices`, `subdivideRings`, `capRings`, `insertRings`, `cellsInPolygon`, `polygonBounds`, `carveRings`, `csg`, `Canvas`, `CLEAR`, `textWidth`, `plateTexture`, `plateRes`, `slatTexture`, `meshTexture`, `roundelTexture`, `lampTexture`, `wingsTexture`, `sdf` | `PolyData`, `FinishOptions`, `BakeMesh`, `AOOptions`, `Section`, `PartOptions`, `SubdivideOptions`, `Cutter`, `CsgOp`, `CsgPolygon`, `DecalTexture`, `Texel` |
| Multiplayer and saves (new in 0.10) | `Entities`, `NetSession`, `mix`, `connect`, `PUBLIC_MATCHMAKER`, `loopback`, `webSocketTransport`, `p2pHost`, `p2pTransport`, `joinCode`, `STUN`, `nostrTransport`, `DEFAULT_RELAYS` | `EntityKind`, `EntityInfo`, `Spec`, `SpecEntity`, `FieldBlend`, `State`, `NetOptions`, `NetStats`, `ConnectOptions`, `Transport`, `Loopback`, `LoopbackOptions`, `P2POptions`, `P2PHost`, `Invite`, `Joining`, `RoomOptions` |
| Particle world | `ParticleWorld`, `packParticleColor`, `OccupancyGrid`, `ParticleOwnership`, `Owner`, `boxSlots`, `MAX_OWNERS`, `MAX_OWNER_PARTS`, `MAX_TOTAL_PARTS`, `PlayerCollider` | `PhysicsMaterial`, `OwnerOptions`, `ClaimOptions`, `ReleaseOptions`, `TransferOptions`, `OwnershipArea`, `PlayerColliderOptions` |
| People and animals | `sculptPerson`, `personFields`, `lowPolyPerson`, `personLook`, `scaleModel`, `addFace`, `faceTexture`, `faceStyle`, `lowPolyVillager`, `lowPolyDeer`, `lowPolyRabbit`, `lowPolyBird`, `lowPolyDuck`, `DEER_JOINTS`, `RABBIT_JOINTS`, `BIRD_JOINTS`, `DUCK_JOINTS` | `SculptPersonOptions`, `PersonOptions`, `FaceOptions`, `VillagerOptions` |
| Ready-made models | `lowPolyTree`, `TREE_JOINTS` | `TreeParams` |
| Rendering | `RenderView` | `RenderViewOptions`, `MotionBlur` |
| Strategy | `StrategyCamera`, `Selection`, `formation`, `GroundMarkers`, `GroundMarker` | `StrategyCameraOptions`, `SelectionOptions`, `GroundMarkersOptions`, `MarkerStyle` |
| Testing | `Budget` | `BudgetLevel`, `BudgetStatus`, `AutoplayOptions`, `AutoplayResult` |
| Vehicles | `Vehicle`, `CarDamage`, `SoftBody`, `Gearbox` | `VehicleOptions`, `CarDamageOptions`, `SoftBodyOptions`, `GearboxOptions`, `GearState` |
| World | `Batch`, `DayNight`, `PersonAnimator`, `PersonFace`, `makeRig`, `spawnAnimal`, `makePersona`, `villageName`, `greeting`, `answer`, `compassWord`, `TOPICS`, `Npc`, `Animal`, `poseVillager`, `poseDeer`, `poseRabbit`, `poseBird`, `poseDuck`, `fenceModel`, `wallModel`, `lampModel`, `signModel`, `wellModel`, `WorldGen`, `lakeGeometry`, `lakeRadius`, `buildingMaterials`, `buildRuin`, `Ruin`, `planBuilding`, `buildBuilding`, `Building`, `flowPath`, `carveRiver`, `planRiver`, `channelHeight`, `planRoute`, `roadNetwork` | `Box`, `DayNightOptions`, `SkyTarget`, `BodyInput`, `FaceInput`, `FacePose`, `Rig`, `MakeRigOptions`, `SpawnAnimalOptions`, `AnimalActor`, `Persona`, `Job`, `DialogueCtx`, `NpcEnv`, `AnimalEnv`, `Species`, `Pose`, `Euler`, `PropModel`, `PropKind`, `WorldGenOptions`, `BuildingSite`, `RuinSite`, `LakeSite`, `PropSite`, `RuinModel`, `BuildingPlan`, `BuildingModel`, `BuildingKind`, `RiverPlan`, `River`, `RiverOptions`, `FlowPathOptions`, `RouteGround`, `RouteOptions`, `NetworkOptions` |

### Tools: move to a new `idev-engine/tools` entry

| Area | Exports | Types |
|---|---|---|
| Model checking | `edgeMapFromGray`, `edgeMapFromRGBA`, `edgeF1`, `fitModel`, `traceTube`, `traceHull`, `silhouetteCurves`, `maskFromRGBA`, `skinMask`, `components`, `rowRuns`, `modelProfile`, `faceLandmarks`, `findLandmarks`, `compareLandmarks`, `lintModel`, `lintSurfaces`, `lintSmoothness`, `rasterize`, `maskIoU`, `normalizeMask`, `normalizeGray` | `FitParam`, `FitTarget`, `FitResult`, `Mask`, `TraceOptions`, `TraceResult`, `Profile`, `Landmark`, `LandmarkSpec`, `LandmarkDiff`, `LintIssue`, `SurfaceIssue`, `SmoothIssue`, `RasterResult` |
| Sound lab | `soundMetrics`, `spectrogram`, `soundLint`, `compareSounds`, `thirdOctave`, `encodeWav`, `decodeWav`, `fft`, `SOUND_CATALOG`, `soundNames`, `fitRecipe`, `refineRecipe`, `recipeToCode`, `bandEdges` | `SoundMetrics`, `LintTarget`, `SoundLintIssue`, `SoundSpec`, `SoundRecipe`, `RecipeLayer`, `FitOptions` |

### Advanced: move to `idev-engine/advanced`, no promise

| Area | Exports | Types |
|---|---|---|
| Demo content | `EXTRA_MODELS`, `lowPolyDefender`, `DEFENDER_JOINTS`, `DEFENDER_VEHICLE`, `marksmanHigh`, `lowPolyCarLab`, `lowPolyHatchback`, `CAR_JOINTS`, `CAR_VEHICLE`, `CAR_PARAMS`, `CAR_DEFAULTS`, `FOOTMAN`, `FOOTMAN_LOW`, `RIFLEMAN`, `RIFLEMAN_LOW`, `ARCHER`, `ARCHER_LOW`, `LEGIONARY`, `LEGIONARY_LOW`, `lowPolyRifle`, `RIFLE_JOINTS`, `lowPolyInfectedArm`, `ARM_JOINTS`, `lowPolyTracedDefender`, `LOWPOLYTRACEDDEFENDER_JOINTS`, `lowPolyMarksman`, `MARKSMAN_JOINTS`, `MARKSMAN_VIEW`, `MARKSMAN_MUZZLE`, `lowPolyMannequin`, `lowPolyFigure`, `lowPolyBrawler`, `lowPolyLegionary`, `LOWPOLY_JOINTS`, `Siege` | `CarParams`, `LowPolyFigureOptions`, `LowPolyHumanOptions`, `SiegeConfig`, `Era` |
| Internals | `packClips`, `loadLog`, `loadLongTasks`, `splatAtlas`, `SPLAT_TILE`, `SPLAT_PAD`, `SPLAT_ATLAS`, `ALBEDO_MEAN`, `substepsFor`, `ArticulatedWorld`, `Body`, `qmul`, `qconj`, `qnorm`, `qrot`, `qaxis`, `qfromto`, `qlog`, `SoftMesh`, `GpuInstancePlacer`, `CandidateBuffer`, `ImpostorAtlas`, `ImpostorBatch`, `octEncode`, `octDecode` | `Joint`, `Sphere`, `Contact`, `V3`, `Q`, `SkinBinding`, `SoftBuffers` |

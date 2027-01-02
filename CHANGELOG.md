# Changelog

## 0.12.0

**Breaking changes:**

- The names that moved in 0.11 are no longer re-exported by `idev-engine`: import them from `idev-engine/tools` (model checking, sound lab) or `idev-engine/advanced` (demo models, siege, internals). The stable API is unchanged.

**Fixed:**

- Docs, found by building a new game from the installed package: how to get the WebGPU types on TypeScript 5.9; the quickstart now names the `tools` and `advanced` entries and shows how to make a character, a point light and the day clock.
- `idev-engine fit`, `trace` and `landmarks` now work from an installed package (they looked for the engine's source, which is not in it).
- `idev-engine sound --from` writes its recipe with the right import, and the CLI pages resolve `idev-engine/tools`.

## 0.11.0

Making the API ready to be fixed for 1.0.

**Breaking changes:**

- `FpsController.fov` is in radians, like every other field of view. A value above pi is taken as degrees and warns once.
- Vehicle sound: `speed` and `slip` are in cells a second (they were metres a second: double your numbers). Nothing warns about this one.
- `Engine.create(canvas, { material })` is now `{ particleMaterial }`.
- `engine.fluid` is gone (use `engine.renderer`), and the class `FluidRenderer` is now `SceneRenderer`.
- `engine.boat` and `engine.timer` are private.
- Types `State` and `Spec` (entities) are now `EntityState` and `WorldSpec`.
- The decal painter `Canvas` is now `PixelCanvas`.

`audio.setEngine` is deprecated in favour of `audio.vehicle()`.

**New:**

- Host migration: give `NetSession` a `reconnect` function and the game survives its host leaving. Players keep their id, character and score.
- Two new entries: `idev-engine/tools` (model checking, the sound lab) and `idev-engine/advanced` now also holds the demo models and internals. The old imports from `idev-engine` work until 0.12.
- API tiers (`tools/api-tiers.json`) and a check that fails when a stable signature changes (`npm run api`).
- `idev-engine net --host-leaves`.
- The example `net.ts` carries on when its host leaves.

**Fixed:**

- `webSocketTransport` waited for ever if the connection closed before the server's welcome (also in 0.10.0).
- The relay drops connections that stop answering, and gives a room to a new host if the old one has gone silent.

## 0.10.0

Multiplayer and saved games, and nothing else. Other things once planned for this release (the UI toolkit with text input, navmesh and AI behaviours, plane and boat, understorey and biomes, mobile tiers measured on a real device, flowing water and the API freeze) are not in it; they move to 0.11 or later.

- `engine.entities`: game things as plain data, with `snapshot()` / `restore()` for save files.
- `NetSession`: one host owns the truth; players move at once and are corrected, others are blended; events and world facts; `interest` filtering.
- Three setups with the same game code: direct between browsers (WebRTC; `connect()`, invite codes, public relays or your own Cloudflare matchmaker), through a relay (`idev-engine relay`), or a dedicated Node server (`startGameServer` from `idev-engine/server`, with sign-in and saving).
- `engine.keepRunning()`: the game goes on in a hidden tab (a host needs it).
- `idev-engine net`: plays a multiplayer game with itself through pretend delay and loss and measures it.
- A new example, `examples/net.ts`.

## 0.9.1

- `renderer.background = 0x000000`: no ground, no sky and no haze, just a colour, and the pass that drew them is skipped.

## 0.9.0

Characters and towns: what games had to write for themselves.

- Cloth, hair and rope: `Cloth.rope`, `.ribbon`, `.sheet`, `.skirt`, `.hair` and `engine.addCloth()`. Pins follow any scene node, capsules and balls keep them out of bodies, wind moves them. The solver (`ClothSim`) also runs in Node.
- A new example, `examples/cloth.ts`.

Rooms, lamps and scale:

- `environment.box`: reflections that take the size of the room into account.
- `renderer.lightShadowSize`: the shadow size of point and spot lights (default 512).
- `leather` has a finer default grain (`tile` 0.2; pass `tile: 0.5` for the old look). The AI guide has real-world sizes for every material preset.
- The quickstart says how to turn on anti-aliasing.

Many separate objects, without merging by hand:

- Meshes that share a geometry and a material are now drawn together automatically (5,000 separate boxes: 47 ms a frame before, 8 ms now). `scene.autoBatch` / `mesh.autoBatch` turn it off.
- `scene.merge(group)`: static meshes with different shapes become one mesh per material and area, still picked one by one.
- `mesh.drawn` and `mesh.pickable`.
- Fixed: a mirrored mesh (negative scale) was lit from the inside.

## 0.8.92

From a game with a street band, dancers and a lot of hair:

- A mesh that moves its own vertices is much cheaper: `geometry.touch()` repacks into a kept buffer (about 23 times faster at 40,000 vertices) and `touch(first, count)` sends only what changed.
- Fixed: such a mesh could be culled by the shape it started with.
- Fixed: `camera.rayFromPixel` (and so `engine.pickMesh`) ignored `camera.override.fov`, so rays missed what was under the pointer when a game camera set its own field of view.
- Render distance is adjustable: `engine.camera.far` (cells, default 4000 = 2 km as before), `camera.override.far` and `addView({ far })`.
- `engine.audio.playSamples()`: your own samples as a sound you can loop, place and move, read the time of, and keep in step with `follow(t)`.
- `engine.audio.output()`: the audio context and bus, for anything else.

## 0.8.91

Two faults found in the driving game:

- Effects (fire, smoke, dust, sparks) uploaded and drew all 1,500 places of every particle mesh each frame, used or not: about 1.5 MB per style per frame. Only live particles are sent now.
- Temporal anti-aliasing dragged a moving thing's colour over the ground it had just uncovered (a red smear behind a red car). History now keeps its depth and what has moved away is dropped.
- If you patched either one in your game, remove the patch.
- 0.8.9 credited the car sound to the wrong game: it was written for Blackpine Rally.

## 0.8.9

The picture, asked for after building a driving game:

- Motion vectors for moving meshes (rigid, instanced, skinned, soft-body). Temporal anti-aliasing uses them, so moving things ghost much less.
- Motion blur: `renderer.motionBlur.strength`, the same at any frame rate; wheels and rotors blur along their arc.
- Colour grading: `renderer.grade` (exposure, contrast, saturation, temperature, shadow and highlight tints).
- Mirrors and screens: `renderer.addView()` draws a second camera into a texture; `view.reflect()` is a true flat mirror.
- Conifers: `generateTree(..., { fronds: true })` with `leafTexture('frond')` (far cheaper, fuller close up) and `Material.translucency` (light through leaves).
- A new example, `examples/camera.ts`.
- A vehicle sound, `engine.audio.vehicle()`: a synthesised turbo car (engine, gear whine, bangs, tyres, wind, knocks), written for Blackpine Rally.

## 0.8.8

A strategy kit, asked for after building a strategy game by hand:

- `StrategyCamera`: the top-down camera (keys, stick, wheel, screen edges, touch), with ray-to-ground and world-to-screen.
- `Selection` and `formation()`: click and box select, orders, control groups; the same calls work from code.
- `GroundMarkers`: rings, discs, rectangles, order lines with arrows and your own pictures, draped over the terrain.
- Crowds take orders: `crowd.order()`, `crowd.arrive = 'hold'`, `await crowd.read()`.
- `mesh.renderOrder` for transparent meshes; `engine.menuOpen`.
- A second example game, `examples/rovers.ts` ("Ore Run").
- Fixed in the test tool (`--script`): a right or middle press was reported as a left one held, so the page got no `pointerdown`.

## 0.8.7

From a strategy game built on the engine:

- Fixed: far trees (impostors) ignored the material's `color`.
- Fixed: `cylinderGeometry` was lit inside out (side triangles wound backwards). Cylinders and cones look brighter on their sunlit side.
- `crowd.dispose()` / `engine.removeCrowd(crowd)`: remove an army and free its memory, so one engine serves every battle.
- `FoliageField.clearing`: hide plants round a point or along a line (keep trees out of the camera's way) without removing them.
- `TerrainOptions.sandLevel`: how much of the low ground is sand (0 = none).
- `RigRagdoll` ragdolls for four-legged rigs: `QUADRUPED_BONES`; `RigBone` takes `from` / `end` for any shape.
- `HUMAN_JOINTS` is exported from the main package (it was only in `idev-engine/advanced`).
- Console warnings for silent traps: far trees without TAA, ragdolls on a skeleton without them, particles that do not fit.

## 0.8.6

Fixes and requests from the second outside game:

- Fixed: `inOrder` owners could get stuck part-full after their capacity was raised or blocks released. They now fill the lowest free slot.
- Fixed: black pixels on grazing surfaces (a `pow` of a value rounding below zero was NaN).
- Held blocks turn with their part, shadows included.
- A colour per slot: `ownership.create({ colors })`, `owner.setColors`. A block is repainted as it takes the slot.
- Up to 64 parts per owner (was 32), 1280 over all owners.
- `engine.onCompute(cb)`: your own GPU passes at a fixed place in the simulation, also under `step` / `autoplay`. `world.gpuBuffers()`: the particle buffers with documented layouts.
- A larger example game, `examples/snake.ts`: a 3D snake that grows out of the blocks it eats.
- `ui.menuOpen` stays true for the frame in which a key or pad closed the menu.
- Docs: `FpsController` is driven by bots once `fps.input = engine.input` (the 0.8.5 guide said it could not be). The quickstart game now sets it.

## 0.8.5

Game basics the second outside game had to build itself:

- Test mode: `engine.autoplay({ bot, probe, check, seed })` plays the game in fixed steps without a human, records a state trace and stops at the first exception, NaN, failed check or GPU error. Virtual input: `input.hold`, `input.setAxis`, `input.releaseAll`.
- Music from patterns: `engine.audio.playSong(song)` with chords, 16th-note pattern tracks and layers that follow `intensity`. No audio files; renders offline for `idev sound`.
- Volumes: `audio.setVolume('master' | 'sfx' | 'music', v)`.
- `FollowCamera`: third person, look input, settles behind the target, does not go through walls.
- `ui.menu` works with keyboard and gamepad (`onBack`, `ui.menuOpen`). Note: the newest menu now takes arrows, W/S, Enter, Space, Escape and the pad.

## 0.8.4

Particle ownership, the most asked-for feature of the second outside game:

- `world.ownership`: owners are slot tables on up to 32 moving parts; `claim` tears loose blocks into them, `transfer` moves blocks between owners, `release` turns them back into debris, `adopt` takes blocks you made, `destroy` lets go. All on the GPU. Held blocks keep their true position, are drawn and shadowed by the engine, and are solid to others (or ghosts). `boxSlots()` makes a simple slot table.
- `world.queryBox(min, max)` and `world.readSolids(occupancyGrid)`: what is in an area, for CPU characters, cameras and aiming.
- Fixed: a sleeping block whose neighbours were all removed could stay hanging in the air; removing now wakes its neighbours.

## 0.8.3

Modelling and hooks, from the second outside game:

- A `lathe` part's profile can be listed from either end (it used to build inside out, silently, when listed bottom up). Use `inside: true` for inward faces. If you listed a profile bottom up ON PURPOSE to face inward, add it.
- Model mistakes throw errors that name the model, joint or part and say what was expected.
- `idev-engine inspect --views ortho`: front, side and top to one scale with dimensions.
- `voxelizeModel` returns each cell's `color` and takes `solid: true`, so a model goes straight into the particle world with `world.addBody(cells, { color: cells.color })`.
- `import { sdf } from 'idev-engine'`: the signed-distance modelling tools.
- `renderer.customDraws` entries can have `compute(encoder)` and `drawShadow(pass, light)`.
- QUICKSTART: a "Modelling: the conventions people get wrong" section.

## 0.8.2

From the second report of the first outside game (a voxel game that used the particle world for debris):

- Fixed: a solid world of more than 262,144 particles raised a GPU error every frame (the sparse grid's buffers were 64 KB short above that; the game had capped itself at 200,000). `initEmptySolid` also clamps to the world capacity.
- `await world.remove(ids)`: remove particles from a running solid world (bonds cut, parked, skipped by solver, renderer and shadows, ids freed). `world.liveCount`, `world.freeCount`; `addBody(vox, { reuse: true })` fills the freed ids and returns `ids`.
- Per-particle colour: `addBody(vox, { color })`, `world.setColors`, `world.setColor`, `packParticleColor(hex, ao)`. A colour replaces the procedural stone look and can carry baked ambient occlusion.
- Static blocks for the solver: `world.setOccupancy(new OccupancyGrid(size, origin))`. Debris, rubble and grains collide with real unit blocks (caves, floors, under roofs), not only the heightfield.
- The two seams the game had to find in the bundle are now public and documented: `engine.renderer.customDraws` (your own drawing in the scene pass, with a compute `prepare`) and `engine.renderer.drawParticleSolids` (draw none of the particle world's cubes).
- Smoke tests "capacity: ..." and "particle world editing: ...".
- The modeller and sound tools now work from the npm package: `npx idev-engine inspect --model my-model.mjs` (a contact sheet and proportions of YOUR model), `sound` (measure, lint, spectrogram, recording to code), `fit`, `trace`, `landmarks`, on prebuilt pages (`dist-tools`). Your model module may `import ... from 'idev-engine'`.
- The examples ship in the package as `docs/examples/` with their imports pointing at `idev-engine` (copy a page and a script into a Vite project), with an index.
- QUICKSTART: field of view units (radians everywhere, degrees only in `FpsController.fov`).

## 0.8.1

From the first outside game built on the package (an AI coding session that had to write its own harness and grep a 389 KB guide):

- `npx idev-engine shot|eval|perf|doctor <url | project folder | page.html>`: the headless GPU-browser loop now ships in the package (`bin/idev-engine.mjs`, plus `tools/script.mjs` for `--script`). Prints one JSON object with `errors` and saves a screenshot; starts and stops your Vite project for you. `ws` is now a dependency.
- `docs/QUICKSTART.md` (shipped): units and conventions in one table, a first game with no particle world (`examples/quickstart.html`), a task table, gotchas. The shipped guide is `docs/guide/` (one short file per topic with an index, lines wrapped; built from `docs/AI_GUIDE.md` by `tools/guide-split.mjs` on `npm pack`), instead of one 389 KB file.
- `llms.txt` no longer contradicts itself (it said 0.6, and light caps of 8 and 16/32: it is `scene.maxLights`, default 16, at most 32); `docs:check` now fails when the docs disagree about the light cap or carry an old version heading.
- `Engine.create(canvas, { particles: false })`: a game without the GPU particle world (tiny stub world, no particle work).
- `InstancedMesh.setColorAt(i, color)`: a colour per instance (multiplies the material; kept by `setMatrixAt` / `setTRSAt`).
- `makeRig(def, options)` and `spawnAnimal(species, x, z, options)`: a jointed model with `place` / `pose`, and a living deer, rabbit, bird or duck, in one call each.
- Smoke tests: "example: quickstart", "rigs:", "cli: idev-engine eval".

## 0.8.0

- Gun feel and voices, from playing it: the rifle has a THUD (and a casing that drops with a dull fud; `gunshot(at, { close })`, `casing`), the bullet's crack, little reverb, reflections instead of one tin-can echo, and air that darkens far shots; the muzzle flash starts at the barrel (`Viewmodel.muzzle`, `muzzleWorld()`, `MARKSMAN_MUZZLE`); a speaker's new sentence cuts off their old one (`speak(..., { voice })`, `stopSpeaking`); the voice is less robotic (a 12 dB/octave glottal source, pitch that wanders, vowels that run into each other, uneven syllable lengths).
- SOUND you can look at: `idev sound [name]` renders any sound offline (`Sfx.render`: seeded, repeatable, with timed events for engines and winds), measures it (`soundMetrics`: peak, K-weighted loudness, attack, a Schroeder decay time, brightness, six band shares, stereo width), draws it (a waveform, a spectrogram and the band energy, as a picture), lints it against what that kind of sound looks like (`soundLint`, `SOUND_CATALOG`: 40 sounds with target ranges), compares it with a recording (`--ref real.wav`, `compareSounds`) and writes the wav. The catalogue as one table is the mix at a glance (`idev sound`), a scene is `--events`. All of it is public (`audio/analyze.ts`, `audio/catalog.ts`).
- A real LOADER: `loadStep(text, fraction)` shows the stage and a progress bar and lets the browser paint between stages, so the tab no longer freezes ("Page unresponsive") while the world loads; the world demo's start was one 21 s block (the first-person arms alone took 20 s), now stages of at most about 2.5 s: arms and the Defender are built on workers (`examples/modelWorker.ts`), `fpsArm` is cached, `ViewmodelArmsOptions.models`.
- Breathing: the first-person hands and weapon rise and fall subtly while you stand still (`Viewmodel.breath`).
- ABANDONED BUILDINGS for FPV drone videos: `buildRuin(seed)` / `Ruin` / `gen.ruins()` place derelict concrete frames (fallen floors, snapped columns with rebar, a free-standing stair, rusted girders, graffiti, a brick chimney) in the world, with a guaranteed clear flight line through each; the walker, the drone and the car collide with them; a new `concrete` surface.
- Buildings and textures clean-up (started): new surfaces `tiles` (clay roof tiles), `planks` (floorboards), `limewash` (interior walls), a smoother `plaster` and a finer `cloth`; houses have a separate interior wall surface (`batches.inner`), skirting boards, ceiling beams, a ridge cap, fascia boards and a chimney; `buildingMaterials(device)` is the shared set; a weak warm daytime fill light in the room you stand in, soft cushions (`Batch.soft`), shutters, curtains, a stone stoop and a rug, board-and-batten barns with a hayloft hatch, vertical-board doors and barn walls (`timber`, `batches.boards`), calmer plaster, textured fences, signs and lamps and a rebuilt well (windlass, crank, rope and bucket, stone courses), calmer wood grain; `examples/houses.html` shows one house (`?seed=&kind=&view=out|in|up`).
- SOUND TO CODE: `node tools/idev.mjs sound --from recording.wav --name coin` fits a synth recipe to a recording (`fitRecipe`, `refineRecipe`, `recipeToCode`, `SoundRecipe`) and writes plain TypeScript (`export const coin: SoundRecipe = {...}`) that `engine.audio.recipe(coin, at?)` plays: no audio file in the game. It checks itself against the recording (spectral distance, envelope correlation) and writes pictures and a wav of both. The gunshot also got the bullet's own crack, less reverb, and a far shot no longer sends its reverb at full level.
- Every sound re-built, measured against its target: layered one-shots (gunshot, explosion, cannon, axe, tree fall, impact, splash, six footsteps, exhaust pop), a firing-rate engine, stereo wind with gusts that brightens with the level, rain as a drop texture, a fluttering drone, birds with harmonics, crickets, a soft click and arpeggios; two shared reverbs generated in code (open land, small room) that start dark; a soft-clipping master instead of a compressor (the compressor swelled blasts). The exponential attack that clicked is linear now.
- `Sfx.speak(text | layout, { pitch, mood, muffled, at })`: a formant-synthesised mumble for talking characters (vowels glide from syllable to syllable, noise for the consonants, a muffle for a wall), driven by the same syllables as the lips (`layoutSpeech`; `PersonFace.say` returns the layout). The world demo voices every villager line, pitched by the person and moody by their temper.
- Flying fast no longer stutters (measured with the drone at full speed: median frame 20.7 to about 13 ms, p99 186 to 35 ms, worst frame 673 to 65-80 ms): the GPU candidate lists of GPU-placed foliage are compacted on the GPU instead of re-uploaded (`ImpostorBatch.compact`, `CandidateBuffer.compact`, `killRanges`), packs are small and frequent, cells are built into a reused buffer (no garbage), `FoliageOptions.cellReady` and `FoliageField.queueBoost`, `FoliageField.timing`; `Terrain` samples the next scroll's strip ahead of time, meshes the changed chunks over the next frames (`follow`; `scroll(dx, dz, defer)`) and reports `scrollMs`; the world demo makes its regions further ahead (`gen.prepare` ring 4), keeps them (`prune` 5), scrolls one chunk at a time and finishes villagers only when you are slow and near.
- Touch screens: the world demo shows touch buttons for use, rifle, drone, lights and the drone's controls, the drone reads the shared input (keyboard, gamepad, touch stick and look pad).
- Release summary: a forest to the horizon (impostors, GPU placement), first-person hands and a stunt drone in a first-person-only world demo, sculpted people with faces, volumetric fog, and a much faster frame while moving. The gloved arm has no wrist strap by default (`strap: true` brings it back), the hands' idle animations are flex, wrist roll, drum, shift, sway and flip. "Land Rover" is now just "4x4" in the descriptions.
- GPU-driven mesh instances (`FoliageOptions.gpu`, `InstancedMesh.gpu`, indirect draw): the world demo's grass is culled, levelled and counted by a compute pass.
- Villagers: shorter neck (`neckDrop`: the head comes down, the shoulders stay), straight eyes, fainter skin pores (no grain), the beard reaches the sideburns; spruce boughs keep a visible minimum thickness; Defender tail lamps smaller. Near trees: impostors placed by the compute pass too (`impostor.gpu` on fields with meshes).
- World demo: first person only (the free camera is a tool: `?cam=free`), and a first-person stunt DRONE on `F` (mouse pitches without limit and rolls for loops, flips and barrel rolls, a banked drone turns, WASD along the view, left/right click up/down; height-aware collision incl. trees and houses; three gears on Q / E; crashes (tumble, static, back to first person); a headlamp at night; `Sfx.setDrone` motor whine and wind, `Sfx.setStatic`). `Camera.override.up`. `ViewmodelArms` idle animations (`IDLE_CLIPS`), trigger finger, `Viewmodel.sprintTurn`.
- `ViewmodelArms`: bare (or gloved) arms in the first-person weapon view, world demo (gloved by default, `?arms=bare|0`); your hands are visible all the time when walking, the rifle swaps them.
- `fpsArm` (first-person arm, gloved or `bare: true`, own skeleton and finger poses; units `fps-arm-right`, `fps-arm-bare-right`), inspector `hand*` close-up views.
- Tools: `idev eval --profile N` (CPU profile with callers of writeBuffer). Renderer: unchanged uniforms and unused instance capacity are no longer uploaded, one joint buffer per skeleton, pooled cull uniforms.
- Optimisation: villagers and animals no longer hitch the frame when they spawn (worker / queued builds), the GPU forest uploads incrementally, far impostors read one view instead of four, `WorldGen.ready`, `FoliageOptions.impostor.tier2` / `fadeWidth`.
- GPU-placed impostors (`ImpostorBatch.enableGpu`, `impostor.gpu`, compute culling + indirect draw) and wind sway on impostors.
- Forest to the horizon: impostor-only far `FoliageField`s sharing the near atlases (`impostor.only`, `atlases`, `capacityShare`), seamless hand-over with new `FoliageOptions.edgeFade` / `innerFade` / `qualityRadius`.
- Octahedral IMPOSTORS (`ImpostorAtlas`, `ImpostorBatch`, `FoliageOptions.impostor`): far trees are one quad baked from the full tree from 64 directions over the whole sphere, so they are right from the side and from above (flying vehicles), lit by the real sun and shadows, and dissolve in from the last mesh LOD. The world demo draws 72% fewer tree triangles in a fixed view with them.

- Trees no longer pop between levels of detail: plants dissolve from one LOD into the other with a dither cross-fade (also in the shadows), the LOD follows a tree's apparent size (`FoliageField.lodBias`), and the cheaper LODs keep the canopy (more leaf area, the same height) with fewer triangles (a fixed view of the world demo draws 21% fewer tree triangles).

- Volumetric fog and sun shafts (`renderer.volumetricFog`): the air is raymarched in the composite pass and lit through the sun shadow map, so trees and walls cut shafts of light out of the mist (0.34 ms). On in the world demo (`?fog=0` off).

- `Material.subsurface` (a cheap subsurface scattering model: skin glows at the edge of the light and where it is thin; on by default for the procedural `skin`), specular anti-aliasing in the scene and crowd shaders (no more sparkle on bumpy cloth), and the world demo runs temporal anti-aliasing (`?taa=0` to turn it off).

- Sculpted person: the jaw follows a traced profile (`JAW_EDGE`): a defined lower jaw line from the chin to under the ear and a real throat angle instead of a chin melting into the neck.

- The 4x4 is now called the Defender, at half the triangles (about 56k instead of 120k, looking the same: one subdivision level on the body, fewer tyre and bolt segments; `levels: 2` for the old detail). The first, 30k-triangle Defender was removed: `lowPolyDefender`, `DEFENDER_JOINTS`, `DEFENDER_VEHICLE` are the new model, the unit is `lowpoly-defender`, the world demo has `?car=hatchback|lab` as alternatives. Fixed: the tyres were closed across the bore by a flat disc that hid the wheels (`PolyMesh.lathe` got a `caps: false` option); the wheels are painted steel with bright bolts. Villager waves were cut.

- Villager reactions: `PersonAnimator.trigger('flinch'|'cower')`, `Npc.alert`. A gunshot stops and turns everyone within 45 m (cowering when close) and a racing car or runner turns heads.

- `PersonAnimator`: breathing, weight shifts, a walk with hip drop and counter-rotation, leaning into starts, stops and turns, talking gestures and nods. World demo villagers use it with `PersonFace`.

- Face rig for the sculpted person (`face: true`): a jaw that opens a cut mouth, eyes that look, upper lids that blink; `PersonFace` drives them (gaze with darts, blinks, speech timed from the text). The world demo villagers look at you, blink and move their mouths when they talk.

- Sculpted person: `beard` option (stubble by default, `'short'` shell, clean-shaven), flatter pecs, narrower hips, no hidden foot under shoes and a lighter shoe mesh (medium model 52k to 40k triangles). World villagers request their medium model at spawn and show it from 45 m.

- `buildModel(def, { weld: true })` welds shared vertices (a third of the vertex memory and skinning work for smooth models); used by the crowd renderer and the skinned rig.

- Model viewer: an info panel (triangles, vertices, parts, joints, size in metres, memory, heaviest parts) and a wireframe overlay (`W`, `Crowd.wireframe`, `inspect --wire 1`). New unit `person-sculpt-mid`. World demo villagers use the medium model as the detailed tier (the 7 s high build is gone) with the eyes fixed on it, and calmer materials (matte skin, cloth without specular sparkle).

- Sculpted person materials: a `skin` surface pattern in the crowd/inspector shader (pores, blush, satin), matte woven cloth and leather on the person parts, softer eye sockets (no more dark boxes), a broader chest-to-shoulder blend, a rolled waistband. World demo villagers now use procedural skin, cloth, leather and hair materials instead of one shared plain material.

- Landmark check: `node tools/idev.mjs landmarks` compares a model's face profile with a reference sheet feature by feature (brow, nose root, nose tip, under the nose, lips, chin groove, chin) in millimetres; API `modelProfile`, `faceLandmarks`, `findLandmarks`, `compareLandmarks`. Used on the sculpted person: nose tip lower with a straight ridge, fuller lips, the groove under the lower lip filled, the chin set back, a fuller forehead.

- Sculpted person measured against its reference sheet and reshaped (V-shaped trunk, deeper chest and hips, slimmer thigh tops and knees, tight boxer briefs, a short back-and-sides haircut, a softer face, no seam at the neck). New: `smoothUnion`/`unionAll` accept a blend width that varies with position (`BlendWidth`), brush strokes along curves (`curveRelief`), a solid from traced outlines (`silhouetteSolid`, `curveAt`) and `silhouetteCurves` to read those outlines off a reference sheet, inspector views `headFront`/`headSide`, `tpose` clip on the person units.

- World demo villagers are now the sculpted person with three detail tiers (low, medium within 14 m, high within 4.5 m or in conversation) built in a Web Worker on demand, sharing one skeleton. Fixed in the clothed person: skin poking through trousers at the inner thigh in a stride (the skin under clothes is cut away, garments take bone weights from the body under them, legs weight only to their own side), and shoes that read as bare feet (toe box, heel block, thick sole). New `stride` clip on the person units. `?people=old` keeps the old box people.

- **Sculpted person (first step):** `sculptPerson` (unit `person-sculpt`): a stylised realistic man built as one blended distance field, skinned with smooth weights into per-joint parts on the shared human skeleton, with shorts, hair and eyes. Sculpted hands with fingers and feet with toes, a styled hairstyle, and a casual outfit (shirt, trousers, shoes) as skinned garments (`outfit: 'casual'`). The face is still plain. `lod: 'low' | 'medium'` builds the person with coarser meshes (13.5k triangles at low).
- **Fixed (`Vehicle`):** with a `cabin` the chassis is a compound body whose centre of mass is not the chassis centre (the body position IS the centre of mass), but the wheels' hinge anchors were computed as if it were: the wheels were held that far (0.3 cells back, 0.6 up for a tall cabin) from where the model draws them, so the car body sat forward on its wheels. Anchors are now moved by `comShift`. The Discovery's `rideHeight` is tuned so its wheels rest where the model has them.
- **Fixed:** the engine's first animation-frame time step could be NEGATIVE (the frame timestamp is older than the time a long synchronous build took), which ran timers backwards: a fire-rate cooldown started at 5 seconds in the world demo. The step is now clamped at 0. The world demo's car is now the Discovery and its rifle the high-poly one (`?car=defender`, `?gun=lo` for the old ones).
- **4x4 Defender, high poly (named Discovery during development):** `lowPolyDefender` (unit `lowpoly-defender`, `DEFENDER_VEHICLE`, the default car of `examples/world.html`): one subdivided body with inset glass and boolean wheel wells, flared arches, tread-block mud tyres, winch bumper, bull bar, roof rack with gear, snorkel and rear spare, from a reference sheet. `ModelStage` (the stage, bake and write pattern) is now a tool.
- **Marksman, high poly:** `marksmanHigh` (unit `marksman-high`) rebuilds the rifle with PolyMesh: bevelled receivers, boolean-cut M-LOK pockets, a fluted swept barrel, a lathed muzzle brake with cut ports, a curved grooved magazine, baked occlusion and edge wear. The model inspector now orbits the middle of a model's bounds, so long objects whose origin is at one end are framed.
- **PolyMesh and baking (hard-surface tools):** `PolyMesh` (Catmull-Clark with semi-sharp creases, `insetRegion`, `inset`, `extrude`, `mirrorX`, `roundedBox`, `prism`, face tags with `part(tag)`) and `bakeAO` / `shadeColors` (a deterministic BVH ambient occlusion bake into vertex colours). Worked example `lowPolyCarLab`: a hatchback with one-skin paint, recessed glass, shut lines, modelled lamps, grille and intake, and baked occlusion; try it in the world demo with `?car=lab`. Also `boolean` (union / subtract / intersect with local cuts), `PolyMesh.sweep`, `PolyMesh.lathe`, `bevel` (constant width, segments, profile, mixed corners), `loopCut`, `shrinkwrap`, `pull` (proportional edit), `bakeCurvature` and `wearColors`.
- **Image to model:** `node tools/idev.mjs trace --ref sheet.png --height 3.4 --bones ... --out file.ts` traces a front and a side silhouette into a smooth, editable loft builder (width from the front, depth from the side, joints from `--bones`, colour from the picture; fingers or legs that split off become thin tubes, touching fingers become a tapered mitten). `traceTube`, `maskFromRGBA`, `components`, `rowRuns` are exported; `--axis x` traces a car-like object lying down (a TOP and a SIDE view become a loft of rounded boxes: `traceHull`); `lowPolyTracedDefender` is the example (body shell, side silhouette overlap 0.78 with the sheet).

## 0.7.2

- **Locks and keys:** `Inventory`, `Locks` (keys, lockpicking that takes time and can snap, force with noise, save and load) in `game/locks.ts`; in the world demo every shed is locked and its key lies nearby (E to pick up, E at the door).
- **Weathering:** `Material.weather` (own tone per object, stains, rain streaks, a dirty foot, moss on roofs) for buildings, fences and walls; on in the world demo (`?wear=0` for the plain look).
- **Ragdoll joint limits:** `ConeJoint` (a ball joint with swing and twist limits); `RigRagdoll` uses it for the spine, neck, hips and shoulders, so shot ragdolls no longer fold double or twist their skin into mush (a free ragdoll folded to 3 rad; limited, the spine stays under 0.7).
- **Bring your own sounds:** a loaded sound named like a built-in replaces it (`audio.loadAll({ gunshot: 'shot.ogg', 'footstep:wood': 'wood.ogg', 'gunshot.2': ... })`), so a game written against the synthesised sounds plays real recordings with no code change; `method:kind` names and numbered variants; `overrideFor`, `unload`, `loadAll`.
- **Terrain splatting:** `Terrain.addSplat(device)` / `engine.addTerrain({ splat: true })` (on in the world demo, `?splat=0` to compare): grass, dirt, rock and sand layers generated in code, blended per pixel with a height blend, each with its own normal map, tinted by the terrain's colours. Roads, bogs and painted ground are dirt, steep ground rock, low ground sand. No new texture bindings (one atlas in the existing slots).

## 0.7.1

- **Leaning fix and low ready:** the weapon's hold point now rolls about the eye together with the camera when leaning, so the sights stay on the line (before, only the weapon turned about its grip and the rear and front sights drifted apart). The resting pose is lower and further back, at the waist.
- **Aiming:** look sway is nearly off while aiming down the sights, so turning the view keeps the sights aligned; the Marksman sits a little closer to the player in the hip and aim poses.
- **The Marksman:** `lowPolyMarksman()` (id `lowpoly-marksman`), a bolt-action chassis rifle traced from a reference sheet (89 parts, joints muzzle / bolt / mag / handguard / sight, iron sights on the eye line, `MARKSMAN_VIEW` for the first-person offsets); the world demo's rifle. Silhouette match with the sheet: left 0.82, right 0.80, top 0.87. Reviewed by eye: the gap under the stock neck is filled (a trigger housing and a chassis arm join receiver, grip and stock) and the muzzle brake is a clean block with flush ports. `tools/fixtures/marksman-sheet.py` shows how to prepare a reference sheet for `inspect --refs`.
- **Sprint pose:** the rifle's sprint pose now swings the muzzle across the body to the left (it pointed the other way, outwards).
- **Leaning:** `FpsController.canLean` (Q / E lean while true; the world demo enables it while aiming): the eye moves sideways out of walls' way, the view rolls (`camera.override.roll`), the weapon leans with it. Fixed: the aimed rifle looked hollow (a part was cut by the near plane: the aim pose now keeps it all ahead of it), and the viewmodel's right was the camera's left (the rifle sits at the right of the screen now; the bolt handle moved to the right side).
- **First person fixes:** a left click now fires while the right mouse button is held (aiming down the sights): `FpsController.clicks` listens to `mousedown`, the browser sends no `pointerdown` for a second button. `FpsController.fov` (degrees) lets a game zoom when aiming; the viewmodel's aim pose sits a little further from the eye.
- **Combat demo:** in the world demo press G for a rifle in your hands (`Viewmodel`), click to shoot (`WorldQuery` ray, bullet and blood `Decals`, `Effects`, `Sfx.gunshot`), and a villager you hit falls as a `RigRagdoll`. New: `WorldQuery.addCapsules` (people as hit targets), `Sfx.gunshot`; `RigRagdoll` now works on a rig that sits in a moved and turned group.
- **Modeller shapes:** `LowPoly.limb` (a tapered tube between two points with a bulge and rounded caps), `LowPoly.cloth` (loose double-sided cloth along a path with folds, a seeded ragged hem, a slit, and layers in their own colours), `box({ bevel })` (soft edges), and the worked example `lowPolyInfectedArm()`.
- **Sockets for any model:** `useSockets(rig.nodes, def)` / `modelSockets(def)` give guns, vehicles and other models named attach points (every joint, plus `top`, `front`, `back`, `left`, `right`, and for cars `driver`, `passenger`, `roof`, `hood`, `trunk`), used with the same `socket()` call as people.
- **Decals:** `Decals` puts bullet holes, scorch marks, blood and mud splats (or your own picture) on whatever a ray hit: one instanced draw per kind, the oldest replaced first, optional `life` fade.
- **First person:** Q and E no longer turn the player (pressing E to open a door or get in the car kept nudging the view). `FpsController.qeTurn = true` restores it.
- **First-person weapon:** `Viewmodel` (bob, sway, recoil, aim, sprint pose) drawn in a new scene OVERLAY (`scene.addOverlay`): a last pass with a cleared depth buffer, so the gun never clips into walls.
- **Labelled part sheet:** `inspect --parts` tints every part a different colour and adds a legend (part name, joint) to the contact sheet, so "the sleeve is too thick" is something you can act on. The guide now has the whole model loop (worked model, look with names, measure, compare with a reference, change one thing, fit) as numbered steps.
- **A worked small model:** `lowPolyRifle()` (id `lowpoly-rifle`), a bolt-action rifle with named joints for the muzzle, bolt, magazine, handguard and sight, written to be copied (guide: the model loop, step 1).
- **Docs check:** `npm run docs:check` fails when the guide, `llms.txt` or README name an API or flag that is not in the code. Fixed the three stale names it found.
- **More lights:** `scene.maxLights` (default 16, up to 32, was a fixed 8). With more lights than that the ones outside the view are dropped and the nearest to the camera win, instead of the first 8 added. `PhysicsWorld.update` no longer can leave its time accumulator negative (a stall seen in the world demo).
- **Rig ragdoll:** `new RigRagdoll(engine.physics, rig.nodes, { velocity })` turns a CPU rig (a person) into 11 capsule bodies with ball joints and hinges that only bend the right way at knees and elbows; `rag.sync()` each frame copies them onto the joints; `rag.impulse(v, 'spine')` for a shot, `rag.settled`, `rag.dispose()`. It lands on terrain, trees and cars like any rigid body.
- **Rig animation:** `RigAnimator` (crossfades between pose functions, masked overlay layers such as aiming over a walk), `blendPoses`, `solveTwoBone` (two-bone IK to a world point with a pole and a weight), for CPU rigs.
- **Rig tools:** `dressPerson` / `recolor` change a skinned person's clothes in place (no 20 ms rebuild), `socket(rig.nodes, 'handR' | 'back' | ...)` hangs held items and packs on a rig, `Geometry.touch()` re-uploads edited vertex data.
- **Scripted input for the AI loop:** `idev shot|eval --script "wait 3000; hold W 2000; click 640 360; shot a.png; check ..."` sends real key and mouse events with timing, takes screenshots mid-play and checks game state (`tools/script.mjs`).
- **World queries and stepping:** `WorldQuery` (`cast`, `visible`: one ray against terrain, rigid bodies and trees, building walls and closed doors, and your own sources; line of sight and bullets that stop at walls), `engine.step(dt, count)` (deterministic frames without the animation loop), `engine.seed(n)` / `engine.random()`. The AI guide now has a "what a game needs, and where it already is" map, with an honest list of what is missing.
- **Also in 0.7.1:** `meshesByKind(def, materials)` (a static model as one Mesh per material kind; `geometryFromModel` merges everything into one material), `Batch` and `Box` exported, `scripts` step `step <frames> [dt]` calls `engine.step` from `idev --script`, the guide's repo map lists `src/game/kit.ts`, and the stale "no sound files / music yet" lines are corrected (`engine.audio.load` / `playMusic` exist).

## 0.7.0

- **Examples trimmed:** the low-poly characters page and the units and animation clips card are no longer public examples (the world shows both); `examples/lowpoly` is now a test fixture in `tools/fixtures/`, `?demo=models` still exists for the tools. The sun shadow map snaps to its texel grid (no crawling shadow edges), LOD switches are further out, the 4x4's suspension is softer and it no longer tips in fast corners (`steerSpeed`, `steerPower`, `antiRoll`). Foliage placing is about 30% cheaper and `FoliageField.buildMs` can be changed per frame.

- **MudRunner-style bogs:** `WorldGen.bogAt`, deeper wheel ruts with berms, `Terrain.refresh(notify, maxChunks)` + `pendingChunks`. Car headlights and tail lights (`L`). Bushes sway in the wind. Car camera views on `C` (chase, low chase, bonnet). `VehicleOptions.rideHeight` and `cabin` (the 4x4 rides higher and does not drag in the mud; a rolled car rests on its roof; `cabin` gives a car roof height when it rolls). More detailed street lamps. The world example no longer offers terrain tools.

**Highlights.** A 4x4 that is a BeamNG-style SOFT BODY (a lattice of nodes and beams skinned on the GPU: dents spread, ring and stay), with gears, exhaust smoke and mud; an endless, walkable world (streaming terrain, rivers, lakes, villages, buildings with floors, stairs and furniture, day and night, weather); people from a seed (`lowPolyPerson`, faces, skinned rigs) living in it, with wildlife; the modeller's character tools (`shell`, `hand`, `foot`, `addFace`, `bend` and per-vertex welds); a detailed, damageable 4x4; procedural ambient sound; and foliage that fills in nearest-first.

- SOFT BODY CAR: `SoftBody` (a node and beam lattice with plastic beams, anchors, held boundaries and node rotations) and `CarDamage` skinning every mesh of the car to it on the GPU; a crash leaves a permanent, lit dent that spreads through the neighbouring metal and rings; `CarDamage(..., { soft: false })` is the old CPU dent. THE TRUCK CRASH DEMO IS REMOVED (`?scene=crash`, `&drive=1`, `truckModel`, `crashScene`, the chase and cockpit cameras of `VehicleRig`): the world's car replaces it; the model-drop scene (`?scene=model`) keeps the plastic-bond particle soft body.
- DRIVING: `Gearbox` (five gears; a gear change is heard as the engine pitch falling or flaring, no extra sound), exhaust smoke that follows revs and throttle, `WorldGen.mudAt` (river and lake banks are mud: less grip, spinning wheels throw mud and dig ruts), `Terrain.refresh(notify = true)`, `Sfx.exhaustPop`; people on foot cannot walk through the car.
- FOLIAGE: cells that are missing are made NEAREST FIRST and a little ahead of where the camera is going, in a time slice (`FoliageOptions.buildMs`, default 3 ms, 2.5x for a long queue) instead of a fixed number per frame; flying to a new place fills the grass in a second or two (it took about 17 s at the old 40 cells every 50 ms; a cell costs 0.04 ms). The expensive re-placing of the plants is still limited by `minInterval`.
- DOCS AND SITE: README, site and docs say 0.7; every picture (`public/img`) is a fresh clean shot from the live demos made by `tools/site-images.mjs`.

- SOUND: `Sfx.setWind / setRain / setTyres / chirp / cricket / footstep` and `Ambience` (birds, crickets, wind, rain, footsteps), used in the world; the Sfx now resumes on every click and key press (the car engine could stay silent). Books are real bound books on a leather material; doorways are no longer blocked by a wall that ended in them; doors less shiny.

- Defender: the front doors reach the sill, the rear side doors lose their seam lines. Houses: the foot of the stair has a 3.6 cell landing (it touched the front wall, so you could not climb it).

- The Defender's wheels: block-tread mud tyres with sidewall lettering, silver six-spoke rims with wheel nuts, bead-lock bolts, hub cap and a brake disc; the spare matches.

- The world's villagers are now `lowPolyPerson`s on the skinned CPU rig (faces, fingers, bending elbows, knees, waist and neck); `lowPolyFigure` / `lowPolyPerson` take `hat`, `hatColor`, `apron`, `beard`.

- `meshesFromModel({ nested: true, skinned: true })`: a skinned CPU rig (joint nodes plus one skinned mesh per material), so welded characters bend in the scene graph; `examples/lowpoly.html?people=1`.

- The figure's neck and waist are welded (skin weights that add up to one across the seam).

- The figure's hips and shoulders are welded (per-vertex skin weights): the jacket hem follows the legs, the thigh no longer passes through it.

- Welding: `bend` on `LowPoly.loft` / `shell` makes a whole arm or leg one skin that bends over the elbow or knee (no seams); the figure uses it.

- `lowPolyPerson({ seed })`: a whole person from a seed (skin, hair, clothes, face, height, build); `personLook`, `scaleModel`.

- Face generation (`addFace`, `faceTexture`, `faceStyle`): a seeded, centred face decal; `LowPoly.hand` gets `palm: 'in'`; `lowPolyFigure({ seed, skin })`.

- Modeller character tools: `LowPoly.shell` (clothing that follows a body loft), `LowPoly.hand`, `LowPoly.foot`.

- `lowPolyFigure()`: a faceted low-poly man (`lowpoly-figure`).

- `lowPolyMannequin()`: a white articulated art mannequin (egg head, chest shell, hip slots, ball joints, hands, feet) modelled from a photo, registered as `lowpoly-mannequin`.

- LIFE: villagers with names, jobs and routines you can talk to (`makePersona`, `Npc`, `answer`, a conversation panel on E), wildlife (deer, rabbits, birds, ducks: `Animal`), `lowPolyVillager` / `lowPolyDeer` / `lowPolyRabbit` / `lowPolyBird` / `lowPolyDuck`, `meshesFromModel({ nested: true })`. REAL FURNITURE (`src/world/furniture.ts`), panel doors, no more flicker on floors and frames, buildings keep off the road, shadows follow the player.

- PONDS AND LAKES (`WorldGen.lakes`, `lakeAt`, `lakeGeometry`; the walker wades and swims; negative `Material.water.ripple` = world-space waves), ROADSIDE PROPS (`fenceModel`, `wallModel`, `lampModel`, `signModel`, `wellModel`; fences, stone walls, lamp posts, signposts, wells that BREAK when a car hits them, lamps and signs at least 10 m apart), more scenery (`reedClump`, `lilyPad`, `mushroomCluster`, `fallenLog`, `generateRock` `stretch`: reeds, lilies, logs, mushrooms, dead trees, rock faces).

- Two-floor houses with a climbable stair (`Building.floorAt`, `collide(..., feetY)`, `FpsController.feetY`), fenced yards that follow the land, buildings raised 0.35 cells with a deep foundation (the floors no longer show the ground through them), `buildBuilding(plan, ground)`. SCENERY: `generateRock` / `generateBush` / `flowerPatch`, rock, boulder (solid), bush and flower fields in the world, stumps after chopping.

- BUILDINGS: `planBuilding` / `buildBuilding` / `Building` (houses, sheds and barns you can walk into: rooms, doorways, doors that open, windows, furniture; collision for walkers), villages round the towns of `WorldGen` (`gen.buildings()`, levelled pads that keep plants off), lit windows and room lamps at night, E opens doors in the world example.

- Endless world: a coarse HORIZON terrain follows you (land runs on to the fog); foliage `minInterval` / `cellBudget` (driving fast went from 13 to about 55 fps); `tools/world-drive.js` (autopilot long drive across region borders); `?perf=1` frame timing in the world example.

- AI tooling: `idev timelapse` (the day on one sheet with brightness checks), `idev tour` (fixed camera places on one sheet, deterministic, with a saved baseline and a red diff sheet), `idev budget` (frame time against `tools/budgets.json`, exit code 3 when over).

- ENDLESS WORLD: `WorldGen` (the land, roads and rivers as a function of the seed, decided per 1024-cell region, generated ahead of you), `Terrain.streaming` + `terrain.follow` / `scroll` (a window that scrolls by whole chunks, keeps your edits), `Terrain` options `sample`, `range`, `tint`, colours in world coordinates; `planRiver` / `channelHeight` split out of `carveRiver`.
- DAY AND NIGHT: `DayNight` drives `engine.renderer.sun` and the new `engine.renderer.atmosphere` (sky, light and ambient colours, fog, clouds, stars, rain). World example: a day cycle, weather keys, endless driving.

- Foliage cost: far trees are about 5x cheaper (LOD 2 without twig tubes, LOD 3 blobs of 36 triangles); the world view pushes further out for the same frame time. 4x4: bigger wheels (radius 1.0).

- Rivers: `flowPath` (downhill path), `carveRiver` (channel cut into the terrain, falling water level, flowing ripple ribbon), `Material.water`; the world example has a river, a `river` tool, fords and a drag on the car. World view distance pushed out (trees to 900 cells, grass to 240) with lower LOD detail.
- 4x4: wider doors, taller wheel arches (the full-circle wheel wells that poked spikes below the body are now half rings), body raised on the wheels.

- `CarDamage`: crashes dent the body (geometry rebuilt with crumple, scuffed paint, new normals), doors and the bonnet hang open and tear off as rigid bodies; `repair()`. Used by the world example.
- Tree bark: the grain no longer turns sideways on the root flare (texture coordinates follow the surface length). 4x4: wheels lower in the arches, higher window sills.

- World: standing trees are solid (trunk colliders for the car and walker, `FoliageField.near`); chopped trees fall and become logs. 4x4: deeper bonnet, smaller windscreen, side windows confined to the doors, a rear window, open wheel wells (no off-centre disc).

- **`engine.budget` is measured and works.** With GPU timestamps the new ladder (crowd detail first, resolution last) takes 100,000 standing soldiers from 8.8 ms of GPU time per frame to 5.2, 4.0, 3.9 and 3.4 ms. Earlier "it does not help" readings were an artifact: headless frame intervals quantize to 5 ms steps (documented in the AI guide).
- **Mesh colliders: `meshCollider(geometry)` and `addMesh(mesh, { shape: 'mesh' })`.** Any mesh, convex or concave (a torus with its hole, a bowl, stairs), becomes a compound of a few boxes by voxelizing it and merging the voxels, so it collides, stacks and sleeps like the other shapes.
- **glTF: a hook for Draco.** `loadGLTF(..., { draco })` takes your decoder (the engine bundles none, to stay dependency-free); without it a Draco file gets a clear error that names the way out (meshopt loads natively).
- **Smoke retries harness flakes once** (connection refused, server not up, page watchdog) and labels a pass after a retry.
- **Materials applied to the examples:** wood crates, rust and paint in the physics demo; a painted car on rubber tyres, a stone ramp and wooden crates in the vehicle demo; bark, leaf and plaster in the terrain demo; wooden crates in the dam. `VehicleOptions.materials` for your own car materials. Three more surfaces: `rubber`, `paint`, `leaf`.
- **Triplanar textures stick to the object.** `Material.triplanarSpace` (default `'object'`) anchors the projection to the mesh, so a ball or crate carries its texture as it moves, spins and tumbles (the first version projected from world positions, so textures slid over moving things); `'world'` keeps the old behaviour for static surfaces.
- **A 4x4 (Defender 110 style) model** (`lowPolyDefender`, unit `lowpoly-defender`, `DEFENDER_VEHICLE`): hinged doors and bonnet, flared arches, winch bumper, roof rack with boards and light bar, snorkel, spare; it is the car in the world example now.
- **Natural roads:** `planRoute` (A* round hills, along valleys, with a meander and extra-cost areas) and `roadNetwork` (sites, spanning tree, loops) in `src/world/routes.ts`; the world builds 9 roads between 8 sites and has a `route` tool. More LOD range for trees and grass. The terrain demo is now a test fixture (`tools/fixtures/terrain.html`), no longer a public example.
- **One world (`examples/world.ts`), replacing the forest and vehicle demos:** terrain tools (raise, dig, flatten), roads (`buildRoad`: graded, painted, keep plants off), chopping (`FoliageField.remove` + rigid-body trees), first person and a drivable car in the same hills of procedural forest. The `?demo=forest` demo, `Forest`, `Felling`, `modeling/trees.ts` (`CONIFER`, `OAK`, ...) and `examples/vehicle.html` are removed (breaking, pre-1.0); the vehicle / explosion / effects / UI / input smoke tests now run on the world page.
- **Meadow pass 2:** procedural cloud layers in the sky, bark textures + normal maps (`barkTextures`), blob far-forest LOD (`generateTree(..., { lod: 3 })`, `FoliageOptions.innerRadius`), 2 km hills; **fix: `FpsController` random view jumps** (raw mouse input, spike filter).
- **Foliage generators (`src/foliage/`, `examples/meadow.ts`):** `generateTree` (oak, birch, spruce, pine from a seed; tubes plus alpha-cut leaf cards, crown shading, 3 LODs), `leafTexture`, `grassTuft`, `FoliageField` (camera-following, cell-hashed, any ground, terraform-aware); engine: `Material.wind`, `Material.keepNormals`, alpha-tested shadows for scene meshes, `InstancedMesh.visibleCount`.
- **Animation: keyframed channels and cloth.** `JointAnim.keys` (closed cubic keyframes added to the oscillators, GPU table), `MAX_JOINTS` 24, `LEGIONARY_JOINTS` with cape and skirt joints, `withCloth` / `LEGIONARY_CLOTH` (secondary motion), per-point skin weights on lofts, rise-and-fall skin ramps, a keyed gladius stab.
- **Legionary rework from a 4-view reference:** a cape that curves round the back and folds (closed thin shell, sine folds), a bunched scarf, seven plate bands, tiered shoulder guards that no longer z-fight, a four-strap studded apron with brass tips, a pugio, the shield stands out from the leg; new `guard` clip; film-strip inspector (`--strip`).
- **The low-poly humans bend as one skin** at the elbows, knees and neck (`Part.blend`).
- **Heavy-duty modeller tools:** caps as cells (`capRings`), `insertRings` (a ring exactly at a coordinate), polygon cuts (`opening({ polygon })`), `carveRings` (cylinder/sphere/box), solid booleans (`LowPoly.boolean`, `csg`), 2-4 bone skinning (`Part.blend`, `BuiltModel.skin`, crowd shaders), multi-parameter fit moves.
- **Tool set, last gaps:** `LowPoly.detachPair` (mirrored hinged panels), `sharpIndices` / `PartOptions.creases` (the smoothness lint knows intended creases), live preview rebuilds in place after ANY edit under `src/modeling/` (Vite plugin `idev-fresh-chain`).
- **The fit loop scores edges** (`--edge-weight`, `--no-edges`): masks carry the photo's edge map; the hatchback defaults are the new fit (nose no longer pulled down).
- **`lintSmoothness`:** reports S-shaped wobbles in loft lines (`inspect` prints `smoothness`).
- **Hatchback front end and rear details:** taller nose (one smooth `noseY` fade, no lump in the wing line), swept headlamps on the grille band, wide intake, rear badge, tailgate crease, thin sill, tail lamps as wedge decals.
- **Surface lint and edge comparison.** `lintSurfaces` (z-fighting parts, inside-out shading, degenerate triangles; `inspect` prints `surfaces`), and `inspect --ref` now also compares EDGE maps with the photo (recall, precision, F1, worst cells, an overlay picture). Fixed with it: patch lifts below 0.01 touched the surface.
- **Live preview session (`tools/live.mjs`, `npm run live`):** one long-lived Vite + GPU browser; `look` / `eval` / `shot`; model edits rebuild in place (`Inspector.hotReload`, `UnitSpec.hot`) so a look costs 2-3 s instead of 10+. Fixed: inspector front/back views of long models put the camera inside the nose.
- **Modeller: free-form patches and cell predicates.** `LowPoly.patch` (smooth glass/lamp pieces with corners anywhere on the surface), `cut` predicate on `opening`/`detach`, `Canvas.polygon`, `iNear`. Hatchback: trapezoid windows, one swept headlamp (no wrap strips), fixed a one-sided dent along door edges.
- **Hatchback rebuilt from the Golf reference sheet:** one subdivided body loft with the greenhouse in the ring profile, a cut windscreen and tail lamps, four hinged doors, bonnet and tailgate (`detach` gained `cellColors` and `gap`), decal faces. Fixed: `loftMesh` dropped the cut-cell flag when flipping winding, so holes in smooth lofts were not cut.
- **A drivable hatchback.** `meshesFromModel` (a model as a mesh hierarchy: body, centred wheels, hinged children), `LowPoly.detach` (a hinged bonnet), `VehicleOptions.visual / track / axleZ`, `CAR_VEHICLE`; the vehicle demo now drives the hatchback (`H` lifts the bonnet, `?box=1` for the old car). Fixed: the rig's arm and knuckle bodies lifted any wheel smaller than 0.8 off the ground; a hinged part's mirror copy landed on the wrong joint; the cut edge of a hinged panel shaded differently from the body.
- **Car: annotated-reference pass.** Two side windows instead of three, a wide windscreen and rear window with thin pillars, bumpers that curve up and tuck under, headlamps that wrap onto the wing, a rear roof spoiler with end caps, a high brake light and an antenna (all from the user circling the differences on the reference sheet).
- **Branches.** `LowPoly.branch` grows a loft out of a cut block of another loft's surface with an exact weld (the hole's border is the child's first ring); `lowPolyTree` grows seeded trees with branches, twigs and foliage clusters; `lowpoly-tree` in `EXTRA_MODELS`; `?tree=1` in the low-poly example.
- **Openings.** `LowPoly.opening` cuts cells out of a loft (`Part.holes`) and lines the hole with walls and a recessed floor: windows with real frame depth, recessed tail lamps and handles on the hatchback (separate side windows with B and C pillars).
- **Procedural decals.** `LowPoly.decal` lays a texture function on a surface as merged pixel quads with per-vertex colours (`Part.colors`), `Canvas` (shapes + a 5x7 font) and ready-made plate, slat, mesh, roundel, lamp and crest textures. The hatchback got number plates with letters, a slatted grille with a badge, projector lamp lenses and a gridded intake; the legionary's shield got a gold crest.
- **Car front and rear faces.** The hatchback's nose and tail are now flat faces with lamps (housing, lens, eye), a grille with chrome bars and a badge, plate, gridded intake, fog lights, hood shut lines and rounded plan corners; rear lamps wrap onto the tail.
- **Clear coat and a perspective camera for fitting.** `Material.clearcoat` (paint defaults to 1) in the mesh shader; `rasterize` takes a `fov`, `inspect --fov`, `fit --fov` solves for it; mean IoU on the car 0.780 -> 0.813.
- **Fit loop.** `fitModel` (coordinate descent over named model parameters against CPU-rasterised silhouettes), `normalizeMask`, `inspect --dump-masks`, `idev fit --model car`, and a parametric hatchback (`CarParams`, `CAR_PARAMS`) whose defaults are the fitted values; mirrors now sit on stalks that reach the door.
- **Modeller toolkit.** `subdivideRings` (interpolating subdivision with creases), `smooth` groups with a crease angle on loft / mesh parts, `LowPoly.panel` (windows, lamps and trim laid exactly on a surface), `rasterize` / `maskIoU` (a CPU renderer for exact silhouettes, Node-safe), and `inspect --refs` (several views of a reference sheet at once, a photo | model | blend picture per view, silhouette IoU per view). The hatchback was rebuilt with them: wheel arches, a shoulder crease, conforming glass and lamps, smooth shading, alloy wheels.
- **A low-poly hatchback and a better inspector.** `lowPolyHatchback()` (rings along the car's length, `ringZ` / `ringX`, glass quads, four wheel joints), `EXTRA_MODELS` / `findUnit` for non-soldier models, the inspector frames wide models properly, hides the caption in shots, and the reference comparison (`--ref`) now fits the larger side so cars work.
- **Model lint, held items and registered low-poly units.** `lintModel` reports join defects (partly buried end rings, cracks) as data and is printed by `inspect`; `held` binds a part in a joint frame so shields follow the clips; `rounded()` squares up rings; `lowpoly-legionary` and `lowpoly-brawler` are in `UNITS` (the first four stay the siege armies).
- **Low-poly models from placed vertices.** New part shapes `loft` (rings of explicit vertices, stitched and capped, auto-wound) and `mesh` (free vertices and faces), the `LowPoly` authoring helper and two characters in the faceted PS2 style (`lowPolyBrawler`, `lowPolyLegionary`). New `examples/lowpoly.ts`.
- **Sculpted legionary rebuilt from a reference sheet** (proportions, shoulder tiers, cape, gladius, socks), `SculptPart.bias`, and a `roughness` option on `proceduralMaterial`.
- **Castle stone.** The voxel masonry shader now chisels a bevel into every block joint, gives each block its own warm or cool stone, adds hairline cracks, pits, rain streaks and damp growth near the ground.
- **Procedural materials and triplanar mapping.** `proceduralMaterial(device, kind)` makes cloth, leather, steel, gold, rust, stone, brick, wood, bark, skin, sand and plaster surfaces from noise (albedo, normal, roughness, metalness, AO, all tiling), and `Material.triplanar` maps any texture by world position so meshes without UVs texture correctly. New `examples/materials.ts`.
- **Sculpted models (experimental).** `modeling/sdf.ts`: signed-distance-field primitives, smooth blends, shells, mirrors, noise displacement, a surface-nets mesher and automatic skin weights; `examples/sculpt.ts` compares a sculpted legionary with the primitive-built one (not better yet; see the AI guide).
- **Water pressure on solids.** In mixed worlds the water now loads the walls it touches with its hydrostatic pressure (`world.settings.waterPressure`, 1 = physical, default 0.25; surface heights per column from a new `water_top.wgsl`). The dam has a thicker, gravity-arch profile with an anchored foundation (`world.damOptions`) so it holds the full load until it is blasted; without the foundation it slides. Pinned solids (`Voxels.pinned`) are a new general feature of mixed worlds.
- **Navigation: `FlowField` and `crowd.setFlowField`.** Pathfinding around walls, cliffs and buildings for crowds of any size: block cells (`blockRect`, `blockCircle`, `blockFromTerrain`), set goals, `solve()`; soldiers follow the field on the GPU at no per-soldier cost. The terrain demo re-routes the legion when you raise a hill.
- **Game kit.** `engine.clock` (timers and tweens with easing), `engine.scenes` (menu / level / game over with enter, update, exit), `saveGame` / `loadGame` / `listSaves` / `deleteSave` (localStorage with a memory fallback, versioned), and sound files and music on `engine.audio` (`load`, `play`, `playMusic`, `stopMusic`).
- **Input: `engine.input`.** One system for keyboard, mouse, gamepad and on-screen touch controls behind named actions and axes (`axis('move.y')`, `down('jump')`, `pressed`, `released`, `lookDelta`, rebindable). Touch controls appear by themselves on touch screens. `FpsController.input` adds gamepad and touch to first-person walking; the vehicle demo drives with it.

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

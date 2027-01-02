# iDev Games Engine - Brief

Status: draft v1 (2026-12-19). Owner: iDev Games. This is the direction document; keep it short and change it deliberately.

## 1. Vision

An **AI-first game engine for the web** (and Electron for desktop). The test of success: an AI agent, given a game
idea in plain language, produces a *playable, good-looking, performant* game in one shot - and can then keep
improving it by itself, because the engine lets it **see, measure and verify** what it built.

Engine reveal: **Engine.iDev.Games**. First commercial game: sold on **iDev.Games**, partially playable for free,
with in-game shop purchases. The game is the proof of the engine; the engine is built for that game first.

## 2. Principles

1. **Code is the only asset format.** Models, animations, materials, audio and levels are *programs* (parametric,
   deterministic, diffable, reviewable by an AI). No texture/model files required. Importers (glTF, images, audio)
   exist as an escape hatch, never as the default path.
2. **Instant start, tiny download.** No loading screen: everything is generated on the GPU or synthesised at startup.
3. **GPU-resident by default.** Simulation, animation skinning, particles, fluids, destruction and rendering stay on
   the GPU; the CPU orchestrates and reads back only what gameplay needs (async, small).
4. **Small, declarative, typed API.** One obvious way to do each thing. An AI should rarely need to read engine source.
   Errors are written for an AI reader: say what was wrong, what is valid, and show a fix.
5. **Closed feedback loop.** The engine can run headless, take screenshots, record metrics (frame time per pass, GPU
   memory), assert on game state and replay deterministic input. Verification is a first-class feature, not a test
   bolt-on. (The prototype already works this way: headless Edge + timestamp queries + stats hooks.)
6. **Deterministic where it matters.** Seeded randomness, fixed timestep, replayable runs. Enables AI debugging,
   automated balance testing and anti-cheat on the server.
7. **Measure before optimising.** Every performance claim comes with a benchmark that can be re-run.

## 3. What would make it a generational leap

Not "another engine with a nicer API". The bets, in priority order:

| Bet | Why traditional engines don't have it | State today |
|---|---|---|
| **AI verification loop** (headless run, screenshot, assert, bench, replay) | Editors are GUI-first; AI can't see or test | Prototype loop exists, ad hoc |
| **Procedural everything in one language** (modeler + animator + materials + audio as code) | Asset pipelines are file/DCC based | Only the SDF boat so far |
| **GPU-native physics/fluids/destruction at multi-million scale in a browser** | Web engines use CPU/WASM rigid bodies | Done: 1M-particle PBF water, 5M grains |
| **Zero-asset instant start + a tiny bundle** | Content-heavy by design | Done for the prototype (~68 kB JS) |
| **Spec-driven games** (a game is a typed spec + systems; AI edits the spec) | Scenes/prefabs are editor artifacts | Not started |

## 4. Architecture (target layers; lower layers never import higher ones)

```
 games/            the commercial game, samples                      (uses everything below)
 ai/               CLI + MCP server: build, run-headless, screenshot, assert, bench, replay, docs-for-AI
 commerce/         entitlements, shop, purchases, save-sync          (client SDK + tiny server)
 framework/        game loop, ECS-lite, state, input, audio, UI/HUD, camera, save/load, scenes-as-spec
 modeling/         procedural modeler (SDF + parametric meshes) -> GPU render form, collision form
 animation/        procedural animator (skeletons, IK, procedural gaits, keyframes-as-code, blending)
 physics/          particles/PBF fluid, grains, SDF colliders, rigid bodies (next), coupling
 render/           frame graph, scene pass, SSFR fluids, materials, lighting, post
 core/             WebGPU device/limits, buffers, shader modules (WGSL composition), timers, deterministic RNG
```

Today's prototype code is `core/` + `physics/` + `render/` fused in `src/engine/`. Milestone 1 splits it along these lines.

## 5. Modeler and animator (for AI, via code)

- **Modeler:** shapes are signed-distance functions combined with booleans/smooth blends, plus parametric
  extrusion/lathe/sweep for hard-surface and plants. One definition yields: a render form (ray-marched or
  meshed for rasterisation), a collision SDF for physics, and bounds. The procedural boat is the first example.
- **Animator:** skeleton described in code; procedural motion (gaits, springs, IK, look-at), keyframes as arrays in
  code, blend trees. Skinning on GPU. AI can preview by rendering contact sheets / turntables headlessly.
- **Human-readable ids and parameters everywhere** (`boat.hull.beam`, `walk.stride`) so an AI can tweak and re-render.
- Open question: SDF-only characters are hard; likely need a hybrid (SDF/implicit blobs + skinned parametric meshes).

## 6. Commercial game path (partial playability + shop)

- Free partial game (a demo/first chapter) plus purchases in an in-game shop on iDev.Games.
- Purchases and entitlements must be **server-validated** (a small backend: accounts/guest id, entitlement store,
  payment provider webhook). Never trust the client for ownership.
- The shop UI needs real HUD/UI primitives (text, buttons, layout, accessibility) - the demo's "no UI" claim does not
  apply to us. Plan a minimal GPU-friendly UI layer in `framework/`.
- Procedural **audio** (WebAudio synthesis) is needed for a sellable game.
- Electron build is a packaging target of the same code, not a separate product.

## 6b. Proving game: destruction sandbox (decided 2026-12-19)

A sandbox where the player builds and destroys. It shows off exactly what the engine is uniquely good at: millions
of GPU particles, fluids, grains and breakable structures, with no asset files. Working shape:

- **Toolbox:** wrecking ball, cannon, explosives, flood, bulldozer, builder blocks; materials such as water, sand,
  wood, concrete, glass.
- **Free partial play:** a small sandbox and a few tools at a modest particle budget.
- **Paid (in-game shop):** bigger worlds (multi-million particles), extra tools, materials, maps, cosmetics.
- **Look:** stylised voxel/particle aesthetic, which is native to the tech and to procedural art.
- **Key new engineering:** breakable solids. Plan = *bonded particles*: each solid particle holds a few bonds
  (stable ids, rest length, strength) that snap above a stress threshold; broken chunks become debris that the
  existing grain/fluid solver already handles. Needs persistent particle ids + an id->index map, because the grid
  sort reorders particles every step. Risk to retire first with a spike (tower + wrecking ball at ~200k particles).

## 6a. Flagship game: BATTLE SIEGE SIMULATOR (decided 2026-12-20, supersedes 6b as the main product)

Gigantic armies assaulting fully destructible fortifications, in both **medieval** (swords, shields, trebuchets,
catapults, siege towers, castles) and **modern** (rifles, tanks, artillery, helicopters, concrete bunkers, buildings)
settings. It is the ultimate showcase of the engine's two strengths at once: tens/hundreds of thousands of animated
units, and structures that really break (bonded particles) with water, debris and crowds interacting.
The demolition sandbox (6b) stays as the first playable proof and as the "build/destroy" half of the siege game.

**Therefore the modeler and animator come first** (everything in the game - soldiers, siege engines, vehicles,
weapons, banners, props - is a model + animation made in code):
- **Modeler** (`src/modeling/`): a model = named joint tree + primitive parts (box, cylinder, sphere, cone, wedge),
  each part rigidly attached to one joint, hex colours, optional team-colour tint and left/right mirroring.
  `buildModel()` produces GPU-ready flat-shaded meshes. Rigid single-joint skinning keeps rendering to one matrix fetch
  per vertex. One shared humanoid rig drives the medieval Footman and the modern Rifleman (parts differ, clips are shared).
- **Animator** (`src/animation/clips.ts`): a clip is a table of oscillator channels per joint
  (`angle = base + amp * sin(2 pi (harm * cycle + phase))`), blendable between two clips; the whole pose of every
  soldier is evaluated on the GPU each frame (`crowd_pose.wgsl`), nothing baked, nothing per-soldier on the CPU.
  Clips: idle, walk, run, attack (per unit), die.
- **Crowd** (`src/crowd/`): per-army GPU buffers; `crowd_update.wgsl` marches soldiers in formation, makes them fight at
  the wall, and **kills any soldier struck by fast flying debris** by querying the same particle grid the destruction
  physics just sorted - so collapses really crush armies. `crowd_mesh.wgsl` draws instanced meshes into the lit scene.
- **Measured (2026-12-20):** footman 1116 verts / 372 tris, rifleman 1368 / 456; 20k soldiers 3.0 ms/frame, 50k 6.4 ms,
  100k 12.7 ms (79 fps), 200k 23.7 ms (42 fps) on the dev GPU - roughly linear, no LOD/culling yet.
- **Preview scenes** for AI/human inspection: `?demo=models` (every unit x every clip) and `?demo=army&n=20000&cn=150000`.

Next for the siege game: LOD + frustum culling for 500k+ armies; more units (archer, knight, cavalry, siege tower,
trebuchet/catapult/cannon, tank, helicopter, bunker) and defenders on the walls; weapon fire and projectiles; soldiers
that interact with terrain/obstacles and each other; a second structure language (modern: concrete, glass, steel
frames, floors/rooms) for buildings; commander-level controls (order armies, place siege engines); AI-authored
"modeler contact sheet" tooling and animation editing by code with turntable previews.

Status (siege sim): PBR + sun shadows + AO + fog + procedural terrain/masonry done; detailed soldiers (mail, camo, tabards,
kit) with GPU frustum culling and 2 LODs done (100k soldiers + 100k-voxel castle ~14 ms). Castle sleeping done (rigid at rest, -29% sim kernel idle). Castle is an authored mesh skinned onto the nodes (battlements, towers, stone courses, tears with the physics). voxelizeModel done (any modeler mesh -> physics nodes -> skinned render mesh). Soft meshes done (render mesh skinned to invisible physics nodes, first-person / chase cameras, Coulomb ground friction). Soft-body prototype done (plastic bonds + crash-test truck: permanent crumpling, 100% bonds intact), now driveable (rigid wheels, suspension joints, motor, W/S controls). Unbounded solid world done, now on a TRUE SPARSE hashed grid (table follows particle count, not world size; castles up to ~540k particles; frame cost within ~8% of the dense grid). Modeler v2 done (arc + lathe shapes, grouped assemblies, reference-driven legionary); rigid-chunk promotion done (detached slabs move as single rigid bodies, shatter on hard impact; +~1 ms/frame on a 147k wreck). (The sparse table was built right after; see AI_GUIDE.) Battle v0 done (2026-12-20): archers + defenders on the walls,
GPU projectiles (arrows, rifle tracers), enemy cannon, army counts in the HUD, siege levels 1 and 4 in game mode. Next: melee damage /
ladders / battering rams, dust/smoke/fire FX, more units (knight, cavalry, tank, siege engines), commander controls, bloom/TAA, shadow cascades.

## 6c. UI: build on the iDev libraries (decided 2026-12-19)

HUD, menus and the shop are **HTML/CSS overlays** driven by State.js (data -> CSS variables, declarative HUD logic,
procedural UI sounds, persist, events), Motion.js (CSS time engine, 4.7 kB) and Cursor.js (menu/card hover effects).
Rules: the engine writes UI state to `data-*` attributes at a throttled rate (<= ~20 Hz, never per particle);
UI never owns ownership/entitlements (server-validated); in-world labels and damage numbers stay in the renderer;
the headless screenshot loop captures the DOM overlay too.

### Spike result (2026-12-19): bonded particles WORK

A castle of ~200k particles (1.65M bonds; up to ~300k / 2.56M bonds tried) stands still for 18+ s, then one explosive
at the base of a corner tower brings down the tower and the front wall: tumbling connected chunks plus a rubble field
of free grains, no NaNs. Cost ~3 ms/frame at 200k (8 substeps), ~4.3 ms at 300k. Key findings:
1. Explicit stability limit `omega_max*dt < 2` forces stiffer bonds to use more substeps (k = 12000 at 8 substeps).
2. Soft lattices buckle under their own weight (k = 3000 collapsed a 54-tall wall unaided).
3. Strength-to-weight decides everything: at 30% break stretch nothing ever failed; 3% gives believable collapse.
4. A ball only "punches a tunnel" (it breaks ~0.2-1% of bonds) unless faster than the lattice wave speed; explosives
   are the demolition tool. 5. Kinematic ball/sphere gives no recoil; real tools need two-way coupling.
### Follow-up (2026-12-19, same day): playable tools + water coupled
- Mouse tools: GPU ray-pick (`pick.wgsl`), explosive / cannonball / cutter, orbit-pan-zoom camera with click detection.
- Solids and grains render lit, in the same scene as the water (sky, floor, tank), so water refracts debris.
- **Mixed world works:** castle standing in a pool; a charge at the base floods the courtyard, walls collapse into the
  water and debris sinks, ~300k particles (161k solid + 142k water), ~5 ms calm, up to ~19 ms at the blast peak, no NaNs.
  Coupling is deliberately simple: water pushes on solids via buoyancy + drag, solids push water as PBF boundary.
Still open: rigid-chunk promotion for speed, per-material bond strengths, true two-way force from water on solids
(pressure), lighting/shadows.

### Game layer v0 (2026-12-19): a playable vertical slice skeleton
Two levels (The Moat = flood level, free; Dry Fortress = locked behind the shop), limited explosive/cannonball ammo,
a GPU destruction meter, win/lose, 1-3 stars and score. HUD is declarative HTML on State.js (CSS-variable bars, text
templates, class conditions) - this validated the "use the iDev libraries for UI" decision (bundle incl. State.js is
42 kB gzipped). Procedural Web Audio sound (explosion, cannon, rumble that follows the breaking rate, win/lose jingles).
Shop skeleton: items (level unlock, +2 charges, +3 cannonballs), modal UI, `EntitlementProvider` interface with a
DEV-ONLY local stub. **Before launch:** a real server-validated provider (payment webhook -> entitlement store),
accounts or guest ids, receipts, and never trusting the client.
Balance (measured): one charge at a wall base ~6-8% of bonds, three well-placed charges ~23-25%; goals 18% / 20%.

## 7. Roadmap (each milestone has an exit test)

| # | Milestone | Exit test |
|---|---|---|
| 0 | **Direction + repo shape** (this doc, package split, lint/build, docs-for-AI) | Fresh checkout builds; an AI reads `docs/` and can add a sample |
| 1 | **AI loop v1:** `idev run --headless`, screenshot, metrics JSON, asserts, replay | An AI changes a sample and proves it works without a human |
| 2 | **Framework core:** game loop, ECS-lite, input, camera, scenes-as-spec, save | A 3-file game (spec + 2 systems) runs, tested headlessly |
| 3 | **Modeler v1 + animator v1** with turntable/contact-sheet previews | AI builds and animates a creature from a text brief |
| 0-1 | DONE: AI loop v1 (`tools/idev.mjs`, `docs/AI_GUIDE.md`), repo split into core/physics/render | An AI can shoot, eval and bench headlessly |
| 3b | **DONE (except water coupling):** bonded particles + ball + explosive | 200k castle collapses at ~3 ms/frame; debris-into-water still open |
| 4 | **Physics v2:** rigid bodies, two-way boat buoyancy, SDF colliders from modeler | Floating boat in waves; stacking boxes; one SDF shared by render+physics |
| 5 | **UI + audio + shop primitives, entitlement server (stub)** | Demo-gated content unlockable by a test purchase |
| 6 | **Proving game** vertical slice | Playable, ~60 fps on a mid-range GPU, 5 min of fun |
| 7 | Launch game on iDev.Games, then reveal Engine.iDev.Games | - |

## 8. Risks and honest constraints

- **Scope.** A full engine + modeler + animator + game + shop is years of work for one team. The mitigation is the
  order above: the game drives priorities; build only what the game and the AI loop need.
- **Reach.** WebGPU is good on desktop Chrome/Edge/Safari 26+, patchy on mobile and Firefox. We need a clear support
  matrix and a graceful "not supported" page (already in place). A WebGL2 fallback is *not* planned for physics.
- **GPU performance varies a lot.** Quality tiers (particle counts, solver iterations) must be adaptive.
- **Procedural art ceiling.** Stylised/abstract looks are natural; realistic characters are hard. Pick the game's art
  direction to fit what code-made assets do best.
- **Commerce/legal.** Payments, taxes, age ratings, privacy, refunds: use a payment provider; get proper advice.
- **Open-source decision (undecided).** Options: fully open (MIT/Apache); open core (engine open, AI toolchain/commerce
  paid); source-available. Recommendation: keep the code structured so any option stays open, decide after the game
  ships. Secure the name, domain and trademark early either way.

## 9. Open decisions

1. ~~The proving game's genre/concept~~ -> destruction sandbox (see 6b); still needs a name and a first-level design.
2. Open source or not, and which licence model (see above).
3. Target hardware floor (e.g. integrated GPUs yes/no) and whether mobile is in scope for the commercial game.
4. Payments provider and backend hosting.

## Engine-first direction (owner, 2026-12-20)

The engine must make many kinds of game possible (Teardown-style voxel destruction, BeamNG-style soft-body vehicles, siege sims), not just the siege game. Prefer general mechanisms over game-specific ones: a true sparse spatial table (worth doing for world size/density), plastic/soft bonds for deformable vehicles, a generic rigid-body and destruction coupling API, and a modeler that works from reference images (the first soldiers were not Steam quality because the modeler lacked curved/revolved shapes AND had no reference - always use a reference photo for new units).

## Demo strategy (owner, 2026-12-20)

Treat everything built so far as DEMOS of engine capabilities, not one game; add more demos instead of polishing one. Done: siege, truck / crash, model drop, forest (first person, 100k instanced trees, every tree choppable into a real physics body). Next candidates: Euphoria-style procedural animation (active ragdolls: needs an articulated joint solver with motors on top of the rigid-body system), terrain heightfield, destructible city, vehicles on terrain.

- **Ragdoll demo (done)**: CPU XPBD articulated bodies + muscles + capture-point balance/stepping/falls (`?demo=ragdoll`, see AI_GUIDE). Next: walking, get-up, GPU-batched ragdoll crowds.

- **Ragdoll demo (done)**: CPU XPBD articulated bodies + muscles + capture-point balance/stepping/falls (`?demo=ragdoll`, see AI_GUIDE). Next: walking, get-up, GPU-batched ragdoll crowds.

- **Model inspector (done)**: `idev.mjs inspect` contact sheets, proportions report, reference silhouette comparison (see AI_GUIDE). Next: GPU ragdoll port, fix legionary proportions/helmet using the inspector, release prep.

- **Legionary re-modelled** from the user reference with its own human-proportion skeleton (inspector-verified). Footman/rifleman/archer still to do.

## Release preparation (done 2026-12-20): v0.1.0 preview
- The siege game layer (levels, rules, shop, State.js HUD) was removed; its features live on as demos. `app.html` is the demo runner (no query = castle siege).
- New: `src/engine.ts` (`Engine` facade) + `src/index.ts` (public API) -> `npm run build:lib` (dist-lib ES module + .d.ts, 367 kB tarball), `examples/` (crowd, ragdoll use only the public API), static website in `public/` (landing, examples, docs; screenshots in `public/img`), `llms.txt`, README, LICENSE (MIT), CHANGELOG, `tools/smoke.mjs` (every page must load without errors + library imports in Node).
- Library hygiene: URL tuning knobs are opt-in (`src/core/query.ts`); no top-level DOM access.
- Still to do before/after publishing: choose the real repository URL / homepage for package.json, publish to npm (name `idev-engine` was free on the registry), host `dist/`, re-model footman/rifleman/archer with the inspector, GPU ragdoll port, hit-triggered ragdoll for crowd soldiers.

## 0.2.0 (2026-12-20)
- Done: API tiers (main / advanced entry points), all four soldiers re-modelled on HUMAN_JOINTS, GPU crowd ragdolls with debris / blast / wall-collapse triggers (passive, ground only, sleeping).
- Next: ragdoll-vs-ragdoll and rubble collision, gun-kill hook, GPU balancing controller (active ragdolls for crowds), re-model the CPU dummy, publish 0.2.0.

## Direction: GENERAL engine, not a specialist (owner, 2026-12-20)

The owner does not want iDev Engine positioned as a specialist. Goal: a general-purpose web engine that also has the unique GPU
physics/crowds. Public docs stay honest about what exists today (see the comparison table in README/docs); this is the plan to close it.

Gap list vs three.js/Babylon, in the order that unblocks the most users:
1. **Reach:** WebGL2 fallback is impractical (WGSL/compute core); instead ship a clear capability message + `Engine.isSupported()`. Interop: accept an existing GPUDevice, render into a texture.
2. **Everyday rendering:** environment maps / IBL (procedural sky cubemap, HDR load), spot lights + point/spot shadows, post-processing chain (bloom, tonemap, FXAA/TAA, DOF), morph targets, mesh LOD, instanced culling, MSAA.
3. **Assets:** Draco/meshopt/KTX2, glTF extensions (KHR_materials_*, lights, cameras, texture transform), cubic-spline animation, sparse accessors, animation blending/state machine, image formats.
4. **General scene/game layer:** cameras (perspective/ortho, controls), rigid-body physics for ordinary meshes (colliders, joints, character controller), audio, input, UI/text/sprites, particles, decals, 2D.
4b. **Terrain (phase 1 done 2026-12-20: `Terrain` heightfield meshes, edit + query + walk; phase 3 done (chunk LOD with skirts, generated detail textures); phase 2 done for crowds, ragdolls, solids / grains / debris and rigid chunks (2026-12-20); still open: walled-box PBF water, vehicle wheels, world.pick on hills, LOD or clipmaps, texture splatting, vegetation).** Before: the ground was a procedural fragment-shader plane (no geometry, no height, no collision). Needs a real heightfield (GPU-generated or from a heightmap), LOD/clipmap, splat materials, vegetation, and physics collision with the particle world and player.
4c. **Rigid bodies (done 2026-12-20 v1; hinge limits/motors and a drivable `Vehicle` added after):** CPU sequential-impulse world for boxes / spheres / capsules, joints, sleeping, terrain ground. Done after: compound shapes, sphere ccd, character controller. Open: convex hulls and triangle-mesh colliders, ccd for boxes, vehicles (wheel joints exist only in the GPU voxel world), optional GPU broad phase.
3b. **Compressed glTF (2026-12-20):** meshopt + quantization done; Draco (needs a WASM decoder or a from-scratch edgebreaker port) and KTX2 / Basis (transcoder) are open.
5. **Developer experience:** scene editor/inspector, `npm create` template, StackBlitz starter, API docs, benchmark page vs three.js, stable 1.0 API.


## 0.7.0 so far

- 2026-12-24: first outside feedback (a DayZ-style game built on 0.7): the engine had most of the game kit but the guide hid it. Added WorldQuery (rays/line of sight over terrain, bodies, building walls), engine.step/seed, and a "what a game needs" map. Done after it: `--script` (real key/mouse playback in idev shot). Also done: runtime recolour + sockets (`rigTools`). Also done: RigAnimator + two-bone IK. Also done: RigRagdoll (CPU rigs fall as 11 capsule bodies in the physics world). Also done: lights up to 32 (nearest win), labelled part sheet, docs check, lowPolyRifle, Viewmodel + overlay pass, Decals, sockets for any model, limb / cloth / bevel. Also done: combat wiring in the world demo (G), the Marksman rifle traced from a reference sheet (silhouette IoU .82 / .79 / .87). Measured the WorldGen hitch: 14-34 ms per region, one region per frame at most, boundary every tens of seconds: a worker is NOT worth it yet (revisit if a game shows hitches). Next: locks and keys. Next, in order: decals + first-person layer, worker for WorldGen. 2D stays out of scope.

- 2026-12-24: BUILDINGS (houses, sheds, barns you can walk into, villages in the endless world, lit at night) done. Next: a second floor and stairs, soft-body car damage, voxel destruction in the open world, characters and combat, the game kit.

- 2026-12-23: ENDLESS WORLD (WorldGen + streaming terrain window, edits kept, roads/rivers per region) and DAY/NIGHT + WEATHER (DayNight, renderer atmosphere) done. Next on the way to DayZ / GTA / No Man's Sky / Teardown / BeamNG: enterable buildings, soft-body car damage, voxel destruction in the open world, characters and combat, the game kit. Measured: world main pass 5.2 ms, region 15-20 ms, scroll 30 ms.
Input system with gamepad and touch, game kit (clock, tweens, scenes, saves, sound files and music), flow-field pathfinding for crowds, hydrostatic water pressure on solids (dam with pinned foundation), mesh colliders (voxelized to boxes), Draco decoder hook, smoke retries, budget ladder measured with GPU timestamps (headless frame intervals quantize to 5 ms: use pass-profile). Open: models and demo polish (archer first), texture splatting, water over terrain, KTX2, network layer, state machines and IK for characters.

## 0.6.0 status (2026-12)
Shipped in 0.6.0: the two physics worlds interact (engine.explode, rigid bodies push GPU water and debris, buoyancy and flow), hinge limits/motors/springs, drivable Vehicle with suspension, dam-break demo, effects (fire/smoke/sparks), UI and text overlay, procedural audio hooks, terrain painting, crowd far LOD (-36% GPU on 100k soldiers), per-pass GPU profiler, `npm run gpu-report`, loading splash, brand mark and social card, phone-friendly site and touch camera, demo shell. Not done / next: depth of field and TAA, water pressure on solids, terrain texture splatting proper, 3D positional audio, engine.budget still unproven (measurements on the dev machine drift 2x between runs; needs a quiet GPU), more GPUs via gpu-report, a real playable game on top of the dam demo, model polish (archer first).

## One world status

Done: 4x4 model driving in the world, natural road networks (A* routes, spanning tree and loops), terrain demo retired to a test fixture, terrain tools, roads with grade and plant masks, chopping into rigid bodies, walk/drive in one page, the forest and vehicle demos retired. Next: 4x4 model, car damage (panels off, dents, then soft body), rivers (channel + flowing surface, buoyancy; particle water window at fords), retire the terrain and BeamNG-style crash demos when covered.

## Foliage status

Done: tree generator (4 species, 3 LODs), grass tufts, camera-following cell-hashed fields, wind, alpha-tested shadows, terraform refresh. Open: frustum/chunk culling, far impostors, understorey, interaction (wind from blasts and the player), biomes by altitude and moisture, planets (a spherical ground with `heightAt` per face), seasons.

## Animation status

Done: oscillator channels, keyframed channels (closed cubics, GPU table), cloth as extra joints with phase-lagged oscillators and keys, film-strip viewer. Open: real cloth/spring simulation (state per soldier, wind, reaction to turning and hits), foot IK / planting, root-motion-aware attacks, more than 8 clips, ragdolls for models with more than 13 joints, a clip preview with a play button for humans.

## Modeller wishlist (things I could not do while remodelling the Golf; each is a missing feature)

Written by the AI that drove the modelling work. Ranked by how much time each cost.

1. **Panels that span lofts / caps.** `detach`, `opening` and `panel` work on one loft's cells only; flat end caps cannot be part of a hinged panel (the tailgate cannot include the vertical rear face, the front face needs decals). Fix: allow caps as cells, or a `detach` that takes cells from several parts.
2. **Non-rectangular openings and panels.** PARTLY DONE: `LowPoly.patch` (free-form surface pieces) and the `cut` cell predicate now give trapezoid glass without steps. Still missing: a true polygon CUT (a recessed non-rectangular opening with depth).
3. **Position-based addressing.** Openings and doors only land on existing rings; I insert stations by hand and hunt for point indices. Fix: `ringAt(z)` auto-insertion and `iOf(worldPoint)` / named profile landmarks.
4. **Real shut lines and cell-level creases.** Panel gaps are faked by `gap`; no per-edge crease control inside a smooth group.
5. **Booleans between lofts.** Wheel arches are profile hacks; there is no cut/union between two parts.
6. **Decal limits.** No gradients or alpha, cost grows with area x resolution; no UVs or baking.
7. **Interior edge comparison.** PARTLY DONE (`tools/edgecompare.mjs`, `lintSurfaces`): `inspect --ref` reports edge recall/precision/F1 and the worst cells with an overlay picture, and the surface lint finds z-fighting. Edge score now feeds the fit loop (`--edge-weight`); still missing: moving more than one parameter at a time, edges from part boundaries instead of shading, and ignoring what the photo shows through the glass. Original note: **Interior edge comparison.** The fit loop only sees outlines (silhouette IoU) and moves one parameter at a time. Window lines, lamp shapes and shut lines need edge-map comparison and an automatic per-view diagnosis.
8. **Live preview.** DONE (`tools/live.mjs`): a look costs 2-3 s. Still missing: hot rebuild when a HELPER module (lowpoly.ts) changes, and a tiny CPU-only silhouette check with no GPU at all.
9. **Mirrored `detach`** DONE (`detachPair`); 2-4 bone skinning still open. Original: **Mirrored `detach`** for left/right pairs (I build four doors by hand) and **2-4 bone skinning** in the crowd renderer.
10. **Bug class found:** flags on triangles (`hole`) were silently dropped by the winding flip in `loftMesh`, so the body was not cut and z-fought with the doors. Models need a validator that reports coincident surfaces (z-fight candidates).

**Update:** items 1 (caps: `capRings`), 2 (polygon cuts, approximated by cells), 3 (`insertRings`), 5 (`carveRings`, `LowPoly.boolean`), 9 (2-4 bone skinning) and the fit loop's single-parameter limit are now implemented (see the AI guide, "Heavy-duty shape tools"). Still open: exact (non-stepped) polygon cuts, booleans on large meshes (BSP is slow above a few thousand triangles), UV-less decal cost.


## Characters (status)

The modeller has character tools (`shell`, `hand`, `foot`, `bend` welds, per-vertex weights, `addFace`), `lowPolyFigure` / `lowPolyPerson` (a person from a seed), and a skinned CPU rig (`meshesFromModel({ skinned: true })`). The world's villagers use them (about 4300 triangles each, world budget unchanged within noise). Open: a woman's and a child's silhouette, hair styles, more clothes, ears and a solid nose, the hem slits, a skinned rig for the animals, and moving the crowd's soldiers onto the same body.


## World demo (status)

The world demo is complete as a showcase: streaming terrain, day/night and weather, rivers and lakes, buildings with floors, stairs, furniture and doors, props that break, villagers (generated people on the skinned rig) and wildlife, a driveable Defender with damage, and ambient sound (wind, rain, birds, crickets, footsteps, the car). Open: tune the audio by ear, sounds for doors and animals, destructible buildings, NPC pathfinding round houses.

The world's 4x4 is a BeamNG-style soft body (a node and beam lattice skinned on the GPU, plastic beams) with a five-gear engine, exhaust smoke and mud; the truck crash demo was retired for it. Open: beam suspension and tyres that carry load, a bent wheel changing the handling, parts that break free besides the doors and the bonnet, a lattice that collides with the world.

- 2026-12-25: 0.7.1 published. 0.7.2 in progress: DONE terrain splatting (Terrain.addSplat) and the sound override (loaded file named like a built-in replaces it; looping sounds and models/textures still to do: they need asset slots). Also done: locks and keys (game/locks.ts), weathering (Material.weather) for buildings and props, ragdoll joint limits. Next in order: ragdoll cleanup (limbs fold into the torso: joint limits and some body collision), per-instance variation on fences/trees/props, locks and keys. Release checklist for 0.7.2: bump package.json, README + site (index, docs, examples) 'New in 0.7.2' and the 'not built' lines about splatting, full smoke, pack dry run.

- 2026-12-25: 0.7.2 published (118/118 smoke). 0.8.0 in progress: hard-surface tools (PolyMesh Catmull-Clark + creases, insetRegion, tags, prism, roundedBox, bakeAO) with the lab car as proof (direction: models must be AAA-capable and beat what an AI gets from Blender; kits are optional examples, the engine ships tools); image to model v1 (idev trace: a long object from a front and a side silhouette; Defender car from top + side views via --axis x, side overlap 0.78; the arm test was dropped). Next for it: wheels/glass/rack on traced vehicles, characters from a skeleton (medial axis into tapered limbs), detected fingers. Other open: limb vs torso ragdoll collision, asset slots for models and textures, near-camera terrain displacement (option 1 of the tessellation answer).
- 2026-12-28: DRONE-SPEED STUTTER fixed before the 0.8.0 release (user wants to film the drone). Full-speed flight (gear 3, ~115 m/s): median 20.7 -> 14.7 ms, p99 186 -> 45 ms, worst 673 -> 60-80 ms. Causes and fixes are in AI_GUIDE (optimisation pass, item 5): world regions made inside far-forest cells (now `cellReady` + prepare ring 4), grass GPU list re-upload (now GPU compaction), garbage from `makeCell`, terrain scroll sampling (prefetched), villager rigs. Left: scroll meshes/listeners, region building, houses coming into range. Also planned: docs/PLAN_0.9.md (scene spec, save, networking, sound measurement).
- 2026-12-28: SOUND LAB moved into 0.8.0 (the user asked): `Sfx.render` (offline, seeded), `idev sound` (metrics, lint against per-kind targets, spectrogram picture, wav, `--ref` compare, `--events` scenes), `audio/analyze.ts`, `audio/catalog.ts` (40 sounds), every sound rebuilt (layers, two generated reverbs, soft-clip master, firing-rate engine, stereo wind, rain texture) and `Sfx.speak` for villagers (formant mumble following the lips). Lessons: a master compressor hides loudness and swells transients; an exponential attack from 0.0001 clicks; a white-noise reverb start is fizz. Open: the user could not be shown a way to hear it; levels are measured, not heard; `idev mix` (a running scene at fixed moments) is still 0.9.
- 2026-12-28: BUILDINGS AND TEXTURES CLEAN-UP + RUINS in 0.8.0: new surfaces (tiles, planks, limewash, timber, concrete), an interior wall surface, skirting, beams, shutters, curtains, stoops, barn boards, textured props and a rebuilt well; `world/ruins.ts` abandoned concrete frames for FPV drone videos (placed by WorldGen, guaranteed flight line). Full smoke to be re-run on the final code.
- 2026-12-28: 0.8.0 committed. FIRST OUTSIDE USER (an AI session building a game on the npm package) reported: the AI loop (`npm run ai`, tools/) is not in the package so they wrote a puppeteer harness; AI_GUIDE.md (389 KB, lines to 10 KB) unreadable; llms.txt contradicts itself (0.6, light cap 8 vs 16/32); units not in one place; no way to skip the GPU particle world; `InstancedMesh` no per-instance colour; animals and rigs need reading the bundle. 0.8.1 answers all of it: `npx idev-engine` (shot|eval|perf|doctor on any URL, Vite folder or html), docs/QUICKSTART.md + generated docs/guide/ split, llms.txt fixed and `docs:check` guards the cross-doc facts, `particles: false`, `setColorAt`, `makeRig` / `spawnAnimal`. Lesson: the package is what outsiders see, so check what `npm pack` ships against what the docs tell them to run; a first game is the best test of the docs. Open: the richer tools (inspect, sound lab, tour) still need a clone; a template (`npm create idev-engine`) would be the next step.
- 2026-12-29: 0.8.2 (second report of the outside voxel game): fixed capacity above 262,144 particles (sparse grid buffers 64 KB short); added `world.remove` (dead particles + id reuse, no compaction), per-particle colour and baked AO, `OccupancyGrid` static blocks for the solver (27 cube checks per awake particle), `renderer.customDraws` and `drawParticleSolids`. Their reasons for keeping terrain on the CPU stand (millions of cells vs a few hundred thousand particles): the engine now lets the particle world be the DEBRIS world of a voxel game. Open: rigid chunks ignore occupancy; no id compaction; per-block light is baked into the colour, not computed; a ready-made chunk mesher for the blocks is not in the engine.
- 2026-12-29: 0.8.2 also ships the tools: `npx idev-engine inspect|sound|fit|trace|landmarks` on prebuilt pages (`vite.tools.config.ts` -> `dist-tools`, `idev.mjs --static --pkg`, `inspect --model file.mjs` registers the user's ModelDef as `user-model`), and the examples as `docs/examples/` with imports rewritten. Third report from the outside game asked for these plus the FOV units (now in QUICKSTART). Still repo-only: tour, timelapse, budget, live sessions (they need the demo pages); TypeScript model files need compiling first (a `.mjs` loads directly).
- 2026-12-30: second outside game (UNFINISHED, D:\code\gameDev\unfinished; an iDev.Games release). Its wishes stay UNDER 0.8 (0.9 keeps the multiplayer plan in PLAN_0.9). 0.8.3 = modelling fixes (lathe either way, model errors, ortho sheet, voxel colours and solid, sdf export) + compute / shadow hooks. 0.8.4 = particle OWNERSHIP API: its `matter.ts` is the reference (claim / release / transfer / blast ops, slot tables, cursor fill, area read-back of solid cells, all run by reaching into world.pos / vel / bonds / colors and marking owned blocks dead). 0.8.5+ = music patterns / layers and volume buses, follow camera, gamepad menu navigation, seeded test mode with state traces, a larger example game.
- 2026-12-30: 0.8.4 built: `world.ownership` (claim / transfer / release / adopt / destroy, 32 owners x 32 parts, held blocks keep true position with vel.w -3 / -4, drawn by the engine), `queryBox`, `readSolids`. Cost not measurable at 200k particles. Open: held cubes do not rotate with the part in the built-in renderer; owners need solid worlds; held blocks ignore `explode` and occupancy; no example page yet (the larger example game is 0.8.5+).
- 2026-12-30: 0.8.5: `engine.autoplay` test mode + virtual input, `playSong` pattern music with intensity layers, `setVolume` buses, `FollowCamera`, keyboard / gamepad menus. Left from the second game's list: the larger example game and documented buffer layouts for custom compute passes (0.8.6); FpsController does not read engine.input, so autoplay cannot drive it (candidate fix).
- 2026-12-31: 0.8.9: from the driving game (motion vectors + motion blur with arc blur for spinners, grading, addView mirrors, frond conifers, translucency), example examples/camera. Its car synthesiser (dsp.js) is in as audio.vehicle() / synthVehicle; crowds and particles have no motion vectors.
- 2026-12-30: 0.8.8: strategy kit (StrategyCamera, Selection, GroundMarkers, crowd.order / read) and the example Ore Run. Still open from that feedback: the guide rewritten as short task recipes (planned before 0.9).
- 2026-12-30: 0.8.7: from the strategy game (material colour on far trees, inside-out cylinders, crowd.dispose, tree clearing, sandLevel, quadruped ragdolls, console warnings). Asked and not built: a strategy kit (top-down camera, unit selection, ground markers, draped decals) as 0.8.8, and the guide rewritten as task recipes.
- 2026-12-30: 0.8.6: `engine.onCompute` + `world.gpuBuffers()`; fixes and asks from the second game (inOrder stuck, NaN black pixels, held blocks turn with parts, colour per slot, 64 parts). The larger example is `examples/snake.ts`; the user rejected a golem-builds-monuments demo as too close to the outside game: examples must be their own game, not a copy of a user's. Rule learned: gameplay GPU passes must not live in a render hook. Owner asked for is DONE; 0.9 next is the multiplayer plan.
- 2026-12-31: 0.8.91: two bugs from Blackpine Rally (D:\code\RallyGame): effects drew every empty particle slot; TAA smeared uncovered ground (fixed with depth in the history alpha). The car sound of 0.8.9 is that game's (it was credited to UNFINISHED by mistake). Asked and not built: cascaded sun shadows with far maps refreshed less often (today one map, redrawn every frame).
- 2027-01-01: 0.8.92: from Padstow (D:\code\placeTest): partial/allocation-free geometry updates, bounds follow touched meshes, `audio.playSamples` + `audio.output`, `rayFromPixel` uses override.fov, adjustable `camera.far`. **Roadmap changed: 0.9 = automatic batching/merging + cloth, hair and rope (PLAN_0.9); multiplayer and save/load = 0.10 (PLAN_0.10); freeze = 0.11.**
- 2027-01-01: 0.9 part A done (not released): automatic batching of meshes sharing geometry+material, `scene.merge`, mirrored-mesh lighting fixed. 5,000 separate boxes 47 -> 8 ms a frame; a 3,000-shape town 40 -> 8 ms merged (960x540, this PC). Next: part B, cloth/hair/rope.
- 2027-01-02: 0.10.0 is multiplayer and saved games ONLY; the rest once bundled with it (the UI toolkit with text input, navmesh and AI behaviours, plane and boat, understorey and biomes, mobile tiers measured on a real device, flowing water and the API freeze) is 0.11 or later.
- 2027-01-02: 0.11.0 built: renames for a fixed API, host migration (tested through a relay only), `idev-engine/tools`, API tiers with `npm run api`. 1.0 waits on real use: other GPUs, Firefox, Safari, phones, real networks. Full smoke on 0.11.0: 166/166 (car damage passed on its retry).
- 2027-01-02: 0.9.1 published (161/161 smoke). 0.10.0 built: multiplayer in three setups (WebRTC direct, relay, dedicated Node server) over `Entities` + `NetSession`, `idev net` measurement, sample `net.html`. Full smoke suite 165/165. Not yet tried between real networks; matchmaker not deployed.
- 2027-01-01: 0.9.0 complete: part B, cloth/hair/rope (CPU Verlet, about 1 ms per 1,000 points per frame). Release with the FULL smoke suite run. Next: 0.10 multiplayer, save/load (PLAN_0.10).
- 2027-01-02: 0.12.0: old import paths removed; `idev-engine fit|trace|landmarks` fixed for installed packages (never worked there). New game built from the packed package, takeover ok. NOT a full smoke run: 35 passed in a stopped run, then the remaining affected tests 3/3. Plan to 1.0: PLAN_1.0.md, DEVICE_CHECKLIST.md.

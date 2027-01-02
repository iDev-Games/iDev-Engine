# iDev Engine quickstart

For an AI assistant (or a person) starting a game with `npm i idev-engine`. Read this first (about 5 minutes), then look things up in
[guide/INDEX.md](guide/INDEX.md), which is the full guide, one topic per file. The engine draws with WebGPU: it needs a recent Chrome or Edge
(Safari 26+) on `https://` or `http://localhost`.

## 1. Units and conventions (all in one place)

| Thing | Convention |
|---|---|
| Length | **1 unit = 0.5 m** (the engine calls it a "cell"). A person's eye is 3.4 high, a car is about 9 long. Models, terrain, physics and the camera all use it. |
| Axes | **Y is up**, right-handed. Yaw 0 looks along **+Z**; the camera's right-hand side is then **-X**. `heading` of an animal or crowd member: radians about Y, 0 faces +Z. |
| Angles | Radians. Rotations are quaternions `[x, y, z, w]`; `Object3D.setEuler(x, y, z)` and `eulerQuat(x, y, z)` turn Euler angles (X then Y then Z) into one. |
| **Field of view** | **Radians everywhere.** `engine.camera.fov` (`OrbitCamera`, default 50 degrees = `50 * Math.PI / 180`), `camera.override = { eye, target, fov }`, `perspective(fovY, ...)`, `rasterize(def, { fov })` (0 = orthographic) and every `angle` of a light or joint are RADIANS. `FpsController.fov` too (default 72 degrees = `72 * Math.PI / 180`; before 0.11 it took degrees). Vertical field of view in all cases. |
| Matrices | Column-major 4x4 (`Float32Array(16)`, translation in 12..14), like WebGL / glTF. |
| Time | Seconds. `engine.onFrame((dt, t) => ...)`: `dt` is capped at 0.1 s. Physics runs on a fixed 1/60 s tick. |
| Gravity | -19.62 units/s^2 in the rigid-body world (= 9.81 m/s^2). The first-person controller uses 38 for a snappier jump. |
| Speeds | Walking 7 units/s (3.5 m/s), running 15. |
| Colours | `0xRRGGBB` **sRGB hex** everywhere on the API (`Material.color`, `emissive`, `setColorAt`, vertex colours as sRGB bytes). Lighting is done in linear space for you. |
| Textures | Base-colour and emissive maps are sRGB; normal, metal-rough and AO maps are linear (`Texture.fromImage(device, url, { srgb: false })`). Or skip files: `proceduralMaterial(device, 'wood' / 'rust' / 'concrete' / ..., { color })`. |
| Lights | The sun and sky are the world's (`engine.renderer.sun`, `DayNight`). `PointLight` / `SpotLight` light MESHES only: up to `scene.maxLights` per frame (default 16, at most 32); with more, the nearest to the camera win. |
| Ground | The world has an endless flat ground at y = 0. `engine.addTerrain()` adds a hill heightfield (`terrain.heightAt(x, z)`, `terrain.ground`); crowds, GPU ragdolls and rigid bodies follow the hills. |
| Browser only | `engine.ui`, `engine.input`, `engine.audio`, `Engine` itself. Models, `WorldGen`, `Animal`, `WorldQuery`, `Inventory` and the modelling tools also run in plain Node (the library imports there). |

**Jagged edges?** Temporal anti-aliasing is off until you ask: `engine.renderer.taa = true`. Most games want it (it also calms foliage and far trees, which need it). It switches itself off while a water surface is drawn.

## 2. A first game with no particle physics

The engine's headline is a GPU particle world (destruction, sand, water). A normal game does not need it: pass `particles: false` and
you get meshes, terrain, rigid bodies, crowds, effects, UI, input and sound without it (the world becomes a 16 x 8 x 16 stub with room for
64 particles, so there is no particle work per frame and much less GPU memory). This is `examples/quickstart.ts` (runs as
`examples/quickstart.html`):

```ts
import { Engine, FpsController, InstancedMesh, Material, boxGeometry, spawnAnimal } from 'idev-engine';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const engine = await Engine.create(canvas, { particles: false });
const terrain = engine.addTerrain({ size: 400, resolution: 401, height: 14 });

// 40 cubes in ONE draw call, each with its own colour (the colour multiplies the material, so the material is white)
const N = 40, cubes = new InstancedMesh(boxGeometry(2, 2, 2), new Material({ color: 0xffffff, roughness: 0.4 }), N);
for (let i = 0; i < N; i++) {
  const a = i * 2.4, r = 20 + i * 3, x = 200 + Math.cos(a) * r, z = 200 + Math.sin(a) * r;
  cubes.setTRSAt(i, [x, terrain.heightAt(x, z) + 1, z], [0, 0, 0, 1], [1, 1, 1]);
  cubes.setColorAt(i, [0xff5a3c, 0xffc83c, 0x5ad2ff, 0x9a6bff][i % 4]);
}
engine.scene.add(cubes);

// an animal in one call: model, joints, behaviour and walk cycle
const deer = spawnAnimal('deer', 230, 215, { scene: engine.scene, seed: 3 });
const env = { ground: (x: number, z: number) => terrain.heightAt(x, z), water: () => 0, threats: [] as { x: number; z: number; speed: number }[], hour: 12 };

const fps = new FpsController(canvas, engine.camera, (x, z) => [x, z]);   // WASD + mouse; the last argument keeps you out of walls
fps.ground = terrain.ground; fps.x = 200; fps.z = 200;
fps.input = engine.input;                                                 // gamepad, touch, and autoplay bots drive it too
const score = engine.ui.text('Cubes: 0', { anchor: 'top-left' });

engine.onFrame((dt) => {
  fps.update(dt);
  env.threats[0] = { x: fps.x, z: fps.z, speed: 0 };                      // the deer runs from you
  deer.update(dt, env);
});
engine.start();
```

(The real file also hides each cube you walk into and counts them.) The loop, in words: `Engine.create` -> add things to `engine.scene` ->
`engine.onFrame(...)` for your logic -> `engine.start()`. Anything you add to the scene that is a `Mesh`, `InstancedMesh`, `Group`, `PointLight`
or `Terrain` is drawn, shadowed and picked (`engine.pickMesh(x, y)`, `engine.raycast(o, d)`).

## Modelling: the conventions people get wrong

- A model is `{ name, joints: [{ name, parent?, offset: [x, y, z] }], parts: [{ name, joint, shape, size, pos?, rot?, color }] }`. Parents come before children; `offset` is relative to the parent joint. A wrong field throws an error that names it.
- `size` is the FULL size in cells (a sphere of `size: [2, 2, 2]` has radius 1). Cylinders, cones and capsules stand along **Y**.
- `shape: 'lathe'` spins `profile: [[radius, y], ...]` round **Y**, listed from either end; faces point outward (`inside: true` for a lining). `PolyMesh.lathe` takes the same pairs.
- `torusGeometry` already lies **flat** (in the XZ plane): do not rotate it to make a ring on the floor.
- **Check the shape before you look at it in the game:** `npx idev-engine inspect --model my-model.mjs --views ortho` draws front, side and top to one scale with the dimensions.
- **Model to blocks:** `const c = voxelizeModel(model, { scale: 4, origin: [x, y, z], solid: true }); world.addBody(c, { color: c.color });` (cells must be 0 to 255; `solid` fills the inside).
- Smooth sculpted shapes: the `sdf` export (`sdf.sphere`, `sdf.capsule`, `sdf.smoothUnion`, ... then `new Geometry(sdf.meshSdf(shape, { min, max, cell }))`).

## 3. The pieces you will want

| I want | Use |
|---|---|
| Boxes, spheres, my own geometry | `new Mesh(boxGeometry(w, h, d) \| sphereGeometry(r) \| ..., new Material({ color, roughness, metalness, emissive }))`; `new Geometry({ positions, normals, indices })` for your own. |
| Thousands of the same thing | `InstancedMesh(geometry, material, count)`: `setTRSAt(i, pos, quat, scale)` / `setMatrixAt(i, m)`, and **`setColorAt(i, 0xff8800 \| [r, g, b])`** for a colour per instance (multiplies the material; a white material shows it as given). `visibleCount` draws only the first n. |
| Real materials without files | `proceduralMaterial(engine.device, 'wood' \| 'plaster' \| 'concrete' \| 'rust' \| ..., { color })` (20 kinds, `examples/materials.html`). |
| Rigid bodies (crates, joints, vehicles) | `const physics = engine.enablePhysics()`; `physics.addMesh(mesh, { mass })`. Meshes follow the bodies. |
| Walk around | `FpsController` (first person), `new CharacterController(physics, { position })` (physics character: `.move(vx, vz, dt, jump)` every frame), `Vehicle`. Input: `engine.input.axis('move.y')`, `.pressed('jump')`. |
| Lamps and the time of day | `new PointLight([x, y, z], colour, intensity, range)`; `const day = new DayNight(engine.renderer, { time: 19, dayLength: 600 })`, then `day.update(dt)` each frame. |
| A person / animal | `spawnAnimal('deer' \| 'rabbit' \| 'bird' \| 'duck', x, z, { scene, seed })` then `actor.update(dt, env)`; `makeRig(lowPolyPerson({ seed }), { scene, skinned: true })` or any `ModelDef` then `rig.place(x, y, z, heading)` and `rig.pose({ head: [0.2, 0, 0] })`. Poses come from `poseVillager`, `poseDeer`, ... or your own `{ joint: [rx, ry, rz] }`. |
| Blocks that belong to something | `world.ownership`: `create({ slots: boxSlots(5, 6, 3) })`, `claim`, `transfer`, `release`, `owner.setPart`; `world.queryBox` / `readSolids` for what is around you (guide: "PARTICLE OWNERSHIP"). |
| A crowd of 100 000 | `await engine.addCrowd('legionary', 5000)` (GPU animated, culled, 3 levels of detail). |
| Third-person camera | `new FollowCamera(engine.camera, { blocked })`; `follow.look(x, y)`, `follow.update(dt, feet, heading)`. |
| Music and volumes | `engine.audio.playSong({ bpm, root, scale, chords, tracks: [{ voice, pattern, from }] })`; `.intensity`; `audio.setVolume('music', 0.5)`. |
| **Does my game break?** | `await engine.autoplay({ seconds: 60, bot, probe, check, seed })`: fixed steps, state trace, stops at the first exception / NaN / failed check. Read input through `engine.input` so a bot can press it. |
| A whole small game to copy from | [examples/snake.ts](examples/snake.ts): ownership, follow camera, music, menus, saves, autoplay bot. |
| HUD, menus | `engine.ui.text(...)`, `.button(label, onClick)`, `.menu(title, items)`, `.label(position, text)` for world-anchored labels. |
| Sound with no files | `engine.audio` (`Sfx`): `explosion`, `impact`, `click`, `speak`; `new Sfx().render(play)` makes a sound offline into samples; in the repository `idev sound` draws one so you can look at it. |
| A world | `new WorldGen({ seed })` for terrain, rivers, roads, villages, ruins; `examples/world.html` is the full demo. |
| Timers, scenes, saves | `engine.clock.after(3, fn)`, `engine.scenes.add('menu', {...})`, `engine.step(1 / 60, 120)` for deterministic tests, `engine.seed(n)`. |
| Is it healthy? | `engine.status()` returns plain data: `deviceLost`, `gpuErrors`, `scene`, `budget`. `engine.budget.enable({ targetFps: 60 })` lowers detail when frames run long. |

## 4. Let the AI see its own work: `npx idev-engine`

An AI cannot judge a game from code. This package ships a small headless-browser tool (Chrome or Edge with WebGPU, nothing to install but the
package itself; Node 22+, or Node 18+ with the `ws` package that comes with the engine):

```
npx idev-engine doctor                                   # found a browser? (it prints the path)
npx idev-engine shot . --page index.html --out shot.png  # start the Vite project in this folder, open index.html, wait, save a screenshot
npx idev-engine shot http://localhost:5173/ --wait 4000 --out a.png
npx idev-engine eval http://localhost:5173/ "window.__game.score"
npx idev-engine perf http://localhost:5173/ --seconds 5  # frame pacing: avg / p50 / p95 / worst ms and fps
npx idev-engine shot . --script "wait 2000; hold W 1500; shot walked.png; check window.__game.score > 0"
```

Every command prints ONE JSON object: `ready`, `webgpu`, `errors` (page exceptions, `console.error`, GPU errors: read these first), and a result. Then
**look at the screenshot**. Targets: a URL, a folder (a Vite project: its dev server is started and stopped for you), or a built `.html` file.
`--script` sends real key and mouse events with timing (`down`, `up`, `press`, `hold`, `type`, `move`, `click`, `drag`, `wheel`, `step <frames>`
to advance the engine deterministically, `shot`, `eval`, `check`; see [guide/INDEX.md](guide/INDEX.md), "Scripted input"). Expose what you want to
check on `window` (for example `window.__game = { engine, score }`). The engine needs several seconds to compile its pipelines at start-up, so tell the tool when
your game is ready instead of guessing a delay: `--ready "!!window.__game"` (it waits for that, then `--wait` more milliseconds, default 3000). `perf` runs at the display's refresh rate, so 60 fps is its ceiling: it
tells you the game keeps up, not how much headroom it has; for that read `engine.status()` or GPU timings in an `eval`.

The MODELLER and SOUND tools run from the package too, on prebuilt pages (nothing to clone):

```
npx idev-engine inspect --model my-model.mjs --views front,q1,head --out sheet.png   # contact sheet + proportions of YOUR model
npx idev-engine inspect --unit lowpoly-deer                                          # or a built-in unit (ids in docs/MODELS.md)
npx idev-engine sound --list                                                         # the sound catalogue
npx idev-engine sound gunshot --out gunshot.png                                      # metrics, lint, a spectrogram picture and a wav
npx idev-engine sound --play "s => s.explosion()" --out boom.png                     # any sound you can write
npx idev-engine sound --from recording.wav --name coin                               # turn a recording into synth code
```

`my-model.mjs` is an ES module whose default export is a `ModelDef`, a function returning one, or `{ model, lowModel?, clips? }`; it may
`import { lowPolyPerson, LowPoly } from 'idev-engine'` (the command maps that name to the package). Plain JavaScript only (compile TypeScript first, or
write it as `.mjs`). The inspector's proportion checks compare against a human body, so for an animal or a prop read the pictures and ignore the CHECK flags.
Everything prints one JSON object and writes its pictures next to where you run it: look at them. `inspect`, `sound`, `fit`, `trace` and `landmarks` are
available; the tools that drive the repository's demo pages (`tour`, `timelapse`, `budget`, live sessions) still need a clone of https://github.com/iDev-Games/iDev-Engine.
Runnable examples are in `docs/examples/` (see its INDEX.md): copy a page and its script into a Vite project.

## Multiplayer

`engine.entities.define(kind, { spawn, despawn, get, set, control })`, then `new NetSession(engine.entities, await connect({ app, room, host }), { host })`; each frame `net.control(myEntity, keys, dt); net.update(dt)`. No server needed. The host calls `engine.keepRunning()`. Pass `reconnect` so the game survives the host leaving. Read docs/guide ("Multiplayer and saved games") first, and copy `docs/examples/net.ts`.

## 5. Gotchas that cost time

- `Engine.create` throws a readable error without WebGPU; use `Engine.isSupported()` first and show a message.
- One `Engine` per canvas. `engine.dispose()` destroys the GPU device: make a new engine afterwards.
- Audio starts on the first click or key press (browser rule); `engine.audio.muted = true` silences it.
- `InstancedMesh` and skinned meshes are not frustum culled; `visibleCount` and your own `visible` flags are the way to cull.
- A `Material` has no per-instance colour of its own: use `InstancedMesh.setColorAt`. Instances placed by the GPU placers (`FoliageField`) are untinted.
- Transparent meshes are sorted by their centre and cast no shadow.
- **"Cannot find name 'GPUDevice'":** TypeScript 7 has the WebGPU types built in. TypeScript 5.9 does not: `npm i -D @webgpu/types` AND put `"types": ["@webgpu/types"]` in your tsconfig (installing it alone changes nothing). Do not add it on 7: it clashes with the built-in ones.
- URL knobs such as `?budget=0` are off in the library: your page's query string never changes the engine.
- Heavy `lowPoly*` models take milliseconds to seconds to build: build them before the first frame, in a `Worker`, or spread over frames (see "loader" in the guide: `loadStep`).

## 6. What to read next

[guide/INDEX.md](guide/INDEX.md) lists every topic file with what it covers. Good first ones: "Using the library" (meshes, materials, lights, glTF, rigid bodies,
input, UI, audio, terrain), "Life" (people and animals), "Buildings you can walk into", "Foliage", "Endless world and day/night", and
[examples/INDEX.md](examples/INDEX.md) for runnable programs and [MODELS.md](MODELS.md) for the ready-made units, parts, joints and animation clips. Games import from `idev-engine`. Model checking and the sound lab are in `idev-engine/tools` (`lintModel`, `rasterize`, `soundMetrics`...); demo models, the siege demo and renderer internals are in `idev-engine/advanced`.

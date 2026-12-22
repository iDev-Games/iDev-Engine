import { OrbitCamera } from './render/camera';
import { hideLoading } from './core/loading';
import { Sfx } from './audio/sfx';
import { Crowd, STATE, type SoldierInit } from './crowd/crowd';
import { UNITS } from './modeling/registry';
import { describeModels } from './modeling/describe';
import { CLIP } from './animation/clips';
import { ParticleWorld, substepsFor, type Material } from './physics/particles';
import { ParticleRenderer } from './render/renderer';
import { FluidRenderer } from './render/fluidRenderer';
import { Boat } from './physics/boat';
import { GpuTimer } from './core/timer';
import { Siege } from './battle/siege';
import { VehicleRig } from './vehicle/rig';
import { Forest } from './demos/forest';
import { Felling } from './demos/felling';
import { Ragdoll } from './demos/ragdoll';
import { Inspector } from './demos/inspect';
import { SoftMesh } from './render/softMesh';
import { castleModel } from './modeling/castle';

const MAX_GRID: [number, number, number] = [256, 128, 256]; // 8.4M cells; smaller tiers are picked per count
const MAX_PARTICLES = 5_000_000;
const PRESETS = [65_536, 262_144, 1_048_576, 2_097_152, 5_000_000];
const FRAME_DT = 1 / 60;

const hud = document.getElementById('hud')!;
const errEl = document.getElementById('err')!;
function fail(msg: string) {
  hideLoading();
  errEl.style.display = 'grid';
  errEl.textContent = msg;
  console.error(msg);
}

async function main() {
  (window as unknown as { __started: boolean }).__started = true;
  if (!navigator.gpu) {
    return fail(
      'WebGPU is not available.\n\nUse a recent Chrome or Edge (or Safari 26+), and note that WebGPU only works ' +
        'on https:// pages or http://localhost - a plain http:// site will not work.',
    );
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return fail('No suitable GPU adapter found.');
  const device = await adapter.requestDevice({
    requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [],
    requiredLimits: {
      maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, 1 << 28),
      maxBufferSize: Math.min(adapter.limits.maxBufferSize, 1 << 28),
    },
  });
  device.lost.then((i) => fail(`GPU device lost: ${i.message}`));
  device.addEventListener('uncapturederror', (e) => fail(`GPU error: ${(e as GPUUncapturedErrorEvent).error.message}`));

  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const context = canvas.getContext('webgpu')!;
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  // URL options: ?n=5000000 (particle count)  &mat=water|grains
  const query = new URLSearchParams(location.search);
  // No parameters: the castle siege showcase (?demo=battle). ?mat=water|grains|solid|mixed opens the raw physics sandbox.
  // ?demo=models|army|battle|forest|ragdoll|inspect are the engine demos (see docs/AI_GUIDE.md).
  const matParam = query.get('mat');
  const demo = query.get('demo') ?? (matParam === null && !query.has('scene') ? 'battle' : null);
  const startMat: Material = demo === 'army' || demo === 'battle' || demo === 'forest' || demo === 'ragdoll' || demo === 'inspect' ? 'solid' : demo === 'models' ? 'grains'
    : matParam === 'grains' || matParam === 'solid' || matParam === 'mixed' ? matParam : 'water';
  // Demo caption (same card as the example pages) and the developer HUD: demos show the caption and hide the HUD (?hud=1 or the physics
  // sandbox, ?mat=..., show it); H hides everything for recording.
  const DEMO_INFO: Record<string, { title: string; text: string; controls: string }> = {
    battle: { title: 'The siege', text: 'An army storms a voxel castle. Stone, rubble, soldiers and ragdolls are all simulated on the GPU.', controls: '<b>Click</b> to use the selected weapon (<b>Z</b> explosive, <b>X</b> cannonball, <b>C</b> cutter). Drag to orbit, wheel to zoom, <b>H</b> hides this text.' },
    models: { title: 'Unit line-up', text: 'Every soldier type playing every animation clip, built entirely from code.', controls: 'Drag to orbit, wheel to zoom, <b>H</b> hides this text.' },
    army: { title: 'Army march', text: 'A large army marches on the castle; flying debris kills the soldiers it hits.', controls: 'Drag to orbit, wheel to zoom, <b>H</b> hides this text.' },
    forest: { title: 'The forest', text: '100,000 procedural trees, each swaying in the wind, with first-person walking and an axe.', controls: '<b>Click</b> to capture the mouse, <b>WASD</b> walk, <b>Shift</b> run, <b>left-click</b> swings the axe at a tree, <b>H</b> hides this text.' },
    ragdoll: { title: 'Active ragdoll', text: 'Nothing is animated: muscles and a balance controller keep the dummy on its feet.', controls: '<b>Click</b> the dummy to shove it, <b>Shift+click</b> hard, <b>Space</b> go limp / recover, <b>R</b> reset, <b>H</b> hides this text.' },
    inspect: { title: 'Model inspector', text: 'A studio view for checking a unit from every angle.', controls: 'Drag to orbit, wheel to zoom, <b>H</b> hides this text.' },
    crash: { title: 'Truck crash', text: 'A truck built from bonded particles hits a concrete barrier and crumples plastically.', controls: '<b>Z X C</b> choose a tool, <b>click</b> to use it, drag to orbit, <b>H</b> hides this text.' },
  };
  {
    const key = demo ?? (query.get('scene') === 'crash' ? 'crash' : null);
    const info = key ? DEMO_INFO[key] : undefined;
    const cap = document.getElementById('caption')!;
    if (info) { cap.innerHTML = `<b>${info.title}</b> - ${info.text}<br><span>${info.controls}</span>`; cap.style.display = 'block'; }
    if (key !== null && query.get('hud') !== '1') document.getElementById('hud')!.style.display = 'none';
  }
  const world = await ParticleWorld.create(device, MAX_GRID, MAX_PARTICLES, startMat);
  const renderer = await ParticleRenderer.create(device, context, format, world);
  const camera = new OrbitCamera(canvas);
  const fluid = await FluidRenderer.create(device, context, format, world);
  // 0 sort, 1 sim, 2 particle render, 3-7 fluid passes (scene, depth, thickness, blur, shade)
  const timer = new GpuTimer(device, 8);
  // 'surface' = the lit scene renderer (water surface, or lit solids/grains); 'particles' = raw debug dots.
  let view: 'surface' | 'particles' = query.get('view') === 'particles' ? 'particles' : 'surface';

  const boat = new Boat();
  const crowds: Crowd[] = [];
  fluid.crowds = crowds;
  fluid.showFrame = !demo && query.get('frame') !== '0'; // the tank outline is an engine debug aid

  const sfx = new Sfx();
  const toastNode = document.getElementById('toast')!;
  let toastTimerId = 0;
  const showToast = (msg: string) => {
    toastNode.textContent = msg;
    toastNode.style.opacity = '1';
    clearTimeout(toastTimerId);
    toastTimerId = window.setTimeout(() => (toastNode.style.opacity = '0'), 1600);
  };

  let particleCount = Math.min(
    MAX_PARTICLES,
    Math.max(1024, (demo === 'army' || demo === 'battle' ? Number(query.get('cn')) : Number(query.get('n'))) || (demo === 'army' || demo === 'battle' ? 150000 : PRESETS[1])),
  );
  let paused = false;
  let simTime = 0;

  // Wrecking ball for the destruction sandbox: a kinematic sphere on a (nearly) straight shot.
  const ball = { active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 7 };
  let ballFired = false;
  /** Fire the ball. With `aim` it flies along that ray (entering the tank); without it, a fixed side-on shot. */
  function fireBall(aim?: { origin: [number, number, number]; dir: [number, number, number] }) {
    const [gx, gy, gz] = world.grid;
    // Must be faster than the lattice's stress-wave speed (~100 u/s) to fracture it instead of denting it.
    const speed = Number(query.get('bv')) || 110;
    ball.active = true;
    ball.r = ((aim ? 6 : 7) * gx) / 128;
    if (aim) {
      // Start where the ray enters the tank box (slab method), a little before it.
      const lo = [0, 0, 0], hi = [gx, gy, gz];
      let tEnter = 0, tExit = 1e9;
      for (let i = 0; i < 3; i++) {
        const inv = 1 / (Math.abs(aim.dir[i]) < 1e-6 ? 1e-6 : aim.dir[i]);
        const t1 = (lo[i] - aim.origin[i]) * inv, t2 = (hi[i] - aim.origin[i]) * inv;
        tEnter = Math.max(tEnter, Math.min(t1, t2));
        tExit = Math.min(tExit, Math.max(t1, t2));
      }
      const t0 = tExit > tEnter ? Math.max(0, tEnter - ball.r - 2) : 0;
      ball.x = aim.origin[0] + aim.dir[0] * t0;
      ball.y = aim.origin[1] + aim.dir[1] * t0;
      ball.z = aim.origin[2] + aim.dir[2] * t0;
      ball.vx = aim.dir[0] * speed;
      ball.vy = aim.dir[1] * speed;
      ball.vz = aim.dir[2] * speed;
    } else {
      ball.x = 3;
      ball.y = gy * 0.3;
      ball.z = gz / 2;
      ball.vx = speed;
      ball.vy = 2;
      ball.vz = 0;
    }
  }

  // Explosive charges (key E) go off at the castle base, cycling through the corner towers and wall centres.
  let nextBlast = 0;
  function detonate(index?: number) {
    const spots = world.blastSpots;
    if (!world.isDestructible || spots.length === 0) return;
    const i = index ?? nextBlast++ % spots.length;
    const [x, y, z] = spots[i];
    world.explode(x, y, z, ((Number(query.get('br')) || 16) * world.grid[0]) / 128, 90);
  }

  // ---- mouse tools (destruction sandbox) ----
  type Tool = 'charge' | 'ball' | 'cutter';
  let tool: Tool = 'charge';
  const toolsEl = document.getElementById('tools')!;
  const toastEl = document.getElementById('toast')!;
  let toastTimer = 0;
  function toast(msg: string) {
    toastEl.textContent = msg;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toastEl.style.opacity = '0'), 1400);
  }
  function selectTool(t: Tool) {
    tool = t;
    toolsEl.querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.dataset.active = String(b.dataset.tool === t)));
  }
  toolsEl.querySelectorAll<HTMLButtonElement>('button').forEach((b) =>
    b.addEventListener('click', () => selectTool(b.dataset.tool as Tool)),
  );

  /** Use a tool at a canvas pixel. Same path as a real click, so the AI loop can drive it too. */
  async function useTool(t: Tool, px: number, py: number) {
    if (!world.isDestructible) return null;
    const { origin, dir } = camera.rayFromPixel(px, py);
    if (t === 'ball') {
      fireBall({ origin, dir });
      sfx.cannon();
      toast('cannonball');
      return { tool: t };
    }
    const hit = await world.pick(origin, dir);
    if (hit.kind === 'none') { toast('nothing there'); return { tool: t, hit }; }
    const s = world.grid[0] / 128;
    // Aim a little *into* the material so the crater bites into the surface.
    const depth = 2.5 * s;
    const [x, y, z] = [hit.point[0] + dir[0] * depth, hit.point[1] + dir[1] * depth, hit.point[2] + dir[2] * depth];
    if (t === 'charge') {
      world.explode(x, y, z, (Number(query.get('br')) || 14) * s, 90);
      sfx.explosion();
      toast('boom');
    } else {
      world.explode(x, y, z, 4.5 * s, 14);
    }
    return { tool: t, hit };
  }
  camera.onClick = (x, y) => void useTool(tool, x, y);

  /** (Re)spawn the world for the current material and frame the camera on the active domain. */
  // The castle is an authored mesh (battlements, towers, stone courses) skinned onto its physics nodes; built after every reset.
  let castleMesh: SoftMesh | null = null;
  let castleToken = 0;
  async function setupCastleMesh() {
    const token = ++castleToken;
    if (castleMesh) {
      fluid.softMeshes = fluid.softMeshes.filter((s) => s !== castleMesh);
      castleMesh.destroy();
      castleMesh = null;
    }
    fluid.hideBondedNodes = false;
    const v = world.castleVox, lay = world.castleLayout;
    if (query.get('mesh') === '0' || demo === 'models' || demo === 'forest' || demo === 'ragdoll' || demo === 'inspect' || world.settings.material !== 'solid' || world.crashVox || !v || !lay) return;
    const ids: number[] = [];
    for (let i = 0; i < v.count; i++) ids.push(i);
    const mesh = await SoftMesh.create(device, world.softBuffers, castleModel(lay), { kind: 'skin', ids, rest: (id) => [v.x[id] + 0.5, v.y[id] + 0.5, v.z[id] + 0.5] }, 'castle');
    if (token !== castleToken) { mesh.destroy(); return; }
    castleMesh = mesh;
    fluid.softMeshes.push(mesh);
    fluid.hideBondedNodes = true;
  }
  window.addEventListener('keydown', (e) => {
    if ((e.key === 'n' || e.key === 'N') && castleMesh) { fluid.showNodes = !fluid.showNodes; showToast(fluid.showNodes ? 'Physics nodes shown' : 'Physics nodes hidden'); }
  });

  function resetWorld(n: number) {
    particleCount = n;
    world.reset(n);
    simTime = 0;
    const [gx, gy, gz] = world.grid;
    camera.target = [gx / 2, gy * 0.22, gz / 2];
    camera.distance = (210 * gx) / 128;
    const solid = world.isDestructible;
    boat.enabled = !solid;
    boat.place(world.grid, world.restDepth);
    ball.active = false;
    // ?noball=1 or ?manual=1: no automatic first cannonball.
    ballFired = query.get('noball') === '1' || query.get('manual') === '1';
    toolsEl.style.display = solid ? 'flex' : 'none';
    void setupCastleMesh();
    if (solid) camera.yaw = 0.95;
    if (world.dropInfo) {   // model-drop scene: frame the model on its plinth
      camera.target = [64, 9, 64];
      camera.distance = Number(query.get('dist')) || 62;
      camera.target = [64, 12, 64];
      camera.yaw = Number(query.get('yaw') ?? 0.5);
      camera.pitch = Number(query.get('pitch') ?? 0.2);
    } else if (world.crash) {   // crash scene: frame the truck and the barrier
      camera.target = [64, 7, 76];
      camera.distance = Number(query.get('dist')) || 80;
      camera.yaw = Number(query.get('yaw') ?? 2.3);   // eye on the +X / -Z side: the truck's flank and front, barrier behind
      camera.pitch = Number(query.get('pitch') ?? 0.2);
    }
  }

  // ---- battles: an army, defenders on the walls and their weapons (battle/siege.ts) ----
  let siege: Siege | null = null;
  let siegeKey = '';
  let siegeToken = 0;
  let nextBombard = 0;
  const bombardEvery = Number(query.get('bombard')) || 0;   // ?bombard=14: enemy artillery shells the wall every 14 s
  /** (Re)build the armies for the castle the world holds right now. Crowds are cached per era/size. */
  async function setupSiege(cfg: { era: 'medieval' | 'modern'; attackers: number; defenders: number; attackerUnit?: string; defenderUnit?: string }) {
    const token = ++siegeToken;
    const key = `${cfg.era}/${cfg.attackers}/${cfg.defenders}/${cfg.attackerUnit ?? ""}/${cfg.defenderUnit ?? ""}`;
    if (!siege || siegeKey !== key) {
      const made = await Siege.create(device, world, cfg);
      if (token !== siegeToken) return; // another level was started meanwhile
      siege = made;
      siegeKey = key;
    }
    crowds.length = 0;
    crowds.push(...siege.crowds);
    fluid.guns.length = 0;
    fluid.guns.push(...siege.guns);
    siege.start();
    nextBombard = simTime + bombardEvery * 0.6;
  }
  /** Enemy artillery: a cannonball aimed at a random spot on the front wall. */
  function bombard() {
    const cb = world.castleBounds, lay = world.castleLayout;
    if (!cb || !lay) return;
    const tx = lay.cx + (Math.random() - 0.5) * lay.L * 1.3;
    const ty = lay.H * (0.35 + 0.4 * Math.random());
    const target: [number, number, number] = [tx, ty, cb.minZ];
    const origin: [number, number, number] = [tx + (Math.random() - 0.5) * 30, 8, cb.minZ - 110];
    const d = [target[0] - origin[0], target[1] - origin[1] + 4, target[2] - origin[2]];
    const l = Math.hypot(d[0], d[1], d[2]);
    fireBall({ origin, dir: [d[0] / l, d[1] / l, d[2] / l] });
  }

  // ---- engine demos for the modeler / animator / crowd ----
  /** ?demo=models: every unit x every animation clip in a line (to check models & animation by eye).
   *  ?demo=army&n=20000: an army marches on the castle; flying debris kills soldiers. */
  let forest: Forest | null = null;
  let ragdoll: Ragdoll | null = null;
  let inspector: Inspector | null = null;
  async function setupDemo(kind: string) {
    if (kind === 'inspect') {
      // ?demo=inspect&unit=legionary : the model inspector (studio backdrop + camera presets), driven by 'idev.mjs inspect'
      world.clearParticles();
      boat.enabled = false;
      toolsEl.style.display = 'none';
      inspector = await Inspector.create(device, world, fluid, camera, query);
      return;
    }
    if (kind === 'ragdoll') {
      // ?demo=ragdoll : an active ragdoll that balances, steps, braces and falls (see demos/ragdoll.ts)
      world.clearParticles();
      boat.enabled = false;
      toolsEl.style.display = 'none';
      ragdoll = await Ragdoll.create(device, world, fluid, camera);
      return;
    }
    if (kind === 'forest') {
      // ?demo=forest&trees=30000&half=750 : first-person forest (WASD, Shift, mouse after a click, Q/E or arrows to turn)
      world.clearParticles();
      boat.enabled = false;
      toolsEl.style.display = 'none';
      forest = await Forest.create(device, world, fluid, camera, canvas, Number(query.get('trees')) || 30000, Number(query.get('half')) || 750);
      crowds.push(...forest.crowds);
      world.initEmptySolid(160000);                 // chopped trees are appended to the physics world at runtime
      forest.felling = new Felling(device, world, fluid, forest, sfx);
      forest.fps.clicks.push(() => forest!.felling!.swing());
      return;
    }
    if (kind === 'battle') {
      // ?demo=battle&era=medieval|modern&n=attackers&def=defenders&cn=castle voxels
      const era = query.get('era') === 'modern' ? 'modern' : 'medieval';
      boat.enabled = false;
      await setupSiege({ era, attackers: Number(query.get('n')) || 3000, defenders: Number(query.get('def')) || 320, attackerUnit: query.get('au') ?? undefined, defenderUnit: query.get('du') ?? undefined });
      const cb = world.castleBounds;
      if (cb) {
        camera.target = [(cb.minX + cb.maxX) / 2, 10, cb.minZ - 18];
        camera.distance = Number(query.get('dist')) || 135;
        camera.yaw = Number(query.get('yaw') ?? Math.PI + 0.4);
        camera.pitch = Number(query.get('pitch') ?? 0.3);
      }
      return;
    }
    const cap = Math.max(256, Number(query.get('n')) || (kind === 'army' ? 20000 : 64));
    const [footmen, riflemen, archers, legionaries] = await Promise.all(UNITS.map((u) => Crowd.create(device, world, u.model, u.lowModel, u.clips, cap)));
    crowds.push(footmen, riflemen, archers, legionaries);
    boat.enabled = false;
    if (kind === 'models') {
      world.clearParticles();
      const row = (z: number, team: number): SoldierInit[] =>
        [CLIP.idle, CLIP.walk, CLIP.run, CLIP.attack, CLIP.die].map((c, i) => ({
          x: 46 + i * 8, z, heading: 0, team, state: STATE.preview, clip: c, phase: 0.1,
        }));
      footmen.spawn(row(58, 0));
      riflemen.spawn(row(66, 1));
      archers.spawn(row(74, 1));
      legionaries.spawn(row(82, 0));
      camera.target = [64, 3.2, 62];
      camera.distance = Number(query.get('dist')) || 40;
      camera.yaw = Number(query.get('yaw') ?? 0.28);
      camera.pitch = Number(query.get('pitch') ?? 0.12);
    } else {
      const cb = world.castleBounds;
      if (!cb) return;
      const spacing = 1.55;
      const cols = Math.max(8, Math.floor((cb.maxX - cb.minX + 220) / spacing));
      const x0 = (cb.minX + cb.maxX) / 2 - (cols * spacing) / 2;
      const startZ = cb.minZ - 85; // a long approach so the march is visible
      const D = cb.minZ - 3.5 - startZ; // the front rank stops 3.5 cells short of the wall; the others stop behind it
      const fl: SoldierInit[] = [], rl: SoldierInit[] = [];
      const total = Math.min(cap, Number(query.get('n')) || 20000);
      for (let i = 0; i < total; i++) {
        const col = i % cols, rowIdx = Math.floor(i / cols);
        const x = x0 + col * spacing, z = startZ - rowIdx * spacing;
        const s: SoldierInit = {
          x, z, heading: 0, team: 0, tx: x, tz: z + D, state: STATE.march, clip: CLIP.walk,
          speedMul: 0.97 + 0.06 * Math.random(), phase: Math.random(),
        };
        (col % 2 === 0 ? fl : rl).push(s);
      }
      for (const [c, list] of [[footmen, fl], [riflemen, rl]] as const) {
        c.castle = [cb.minX, cb.maxX, cb.minZ, cb.maxZ];
        c.spawn(list);
      }
      camera.target = [(cb.minX + cb.maxX) / 2, 6, cb.minZ - 40];
      camera.distance = Number(query.get('dist')) || 300;
      camera.yaw = Number(query.get('yaw') ?? 0.55);
      camera.pitch = Number(query.get('pitch') ?? 0.4);
    }
  }

  // Vehicle controls (?scene=crash&drive=1): W / Up = throttle, S / Down = brake, hold. Reverse with X + W.
  const driveKeys = new Set<string>();
  window.addEventListener('keydown', (e) => driveKeys.add(e.key.toLowerCase()));
  window.addEventListener('keyup', (e) => driveKeys.delete(e.key.toLowerCase()));
  const driveAuto = query.get('drive') === '1' && query.get('auto') === '1';
  const driveInput = () => {
    const fwd = driveAuto || driveKeys.has('w') || driveKeys.has('arrowup');
    const rev = driveKeys.has('x') ? -1 : 1;
    return { throttle: fwd ? rev : 0, brake: driveKeys.has('s') || driveKeys.has('arrowdown') ? 1 : 0 };
  };

  // The visible vehicle (crash / drive scenes): a skinned mesh over the invisible physics nodes + chase / cockpit cameras.
  //   Tab = cycle camera (orbit -> chase -> cockpit), N = show / hide the physics nodes (cubes). URL: ?cam=chase|cockpit&nodes=1
  let rig: VehicleRig | null = null;
  async function setupRig() {
    if (!world.crashVox || query.get('mesh') === '0') return;
    rig = await VehicleRig.create(device, world, fluid, camera);
    const cm = query.get('cam');
    if (rig && (cm === 'chase' || cm === 'cockpit')) rig.setMode(cm);
    if (rig && query.get('nodes') === '1') rig.toggleNodes();
    window.addEventListener('keydown', (e) => {
      if (!rig) return;
      if (e.key === 'Tab') { e.preventDefault(); rig.cycle(); showToast('Camera: ' + rig.mode); }
      else if (e.key === 'n' || e.key === 'N') showToast(rig.toggleNodes() ? 'Physics nodes shown' : 'Physics nodes hidden');
    });
  }

  // Rigid chunks: look for detached clusters a couple of times a second (cheap BFS over awake particles only).
  setInterval(() => {
    if (!paused && world.settings.material === 'solid' && world.count > 0) void world.promoteChunks();
  }, 500);

  resetWorld(particleCount);
  await setupRig();
  if (demo) await setupDemo(demo);

  window.addEventListener('keydown', (e) => {
    if (e.key >= '1' && e.key <= '5') {
      resetWorld(PRESETS[Number(e.key) - 1]);
    } else if (e.key === 'r' || e.key === 'R') {
      resetWorld(particleCount);
    } else if (e.key === 'm' || e.key === 'M') {
      const order: Material[] = ['water', 'grains', 'solid', 'mixed'];
      world.setMaterial(order[(order.indexOf(world.settings.material) + 1) % order.length]);
      resetWorld(particleCount);
    } else if (e.key === 'z' || e.key === 'Z') {
      selectTool('charge');
    } else if (e.key === 'x' || e.key === 'X') {
      selectTool('ball');
    } else if ((e.key === 'c' || e.key === 'C') && !forest) {          // in the forest demo C is crouch
      selectTool('cutter');
    } else if (e.key === 'f' || e.key === 'F') {
      fireBall();
    } else if (e.key === 'e' || e.key === 'E') {
      detonate();
    } else if (e.key === 'b' || e.key === 'B') {
      boat.enabled = !boat.enabled;
    } else if (e.key === 'v' || e.key === 'V') {
      view = view === 'surface' ? 'particles' : 'surface';
    } else if (e.key === 'h' || e.key === 'H') {
      if (demo !== null || query.has('scene')) document.body.classList.toggle('clean');      // demos: hide the caption and back link for recording
      else hud.style.display = hud.style.display === 'none' ? '' : 'none';                  // the physics sandbox: toggle the developer HUD
    } else if (e.key === 't' || e.key === 'T') {
      const steps = [1, 1.5, 2, 3, 4];
      const i = steps.indexOf(world.settings.timeScale);
      world.settings.timeScale = steps[(i + 1) % steps.length];
      // Keep the per-substep time step (and so stability) constant: more speed = more substeps.
      world.settings.substeps = substepsFor(world.settings.material, world.settings.timeScale);
    } else if (e.key === '-') {
      world.settings.iterations = Math.max(1, world.settings.iterations - 1);
    } else if (e.key === '=' || e.key === '+') {
      world.settings.iterations = Math.min(8, world.settings.iterations + 1);
    } else if (e.key === ' ' && !forest) {                              // in the forest demo Space is jump
      paused = !paused;
      e.preventDefault();
    } else if (e.key === '[') {
      world.settings.substeps = Math.max(1, world.settings.substeps - 1);
    } else if (e.key === ']') {
      world.settings.substeps = Math.min(8, world.settings.substeps + 1);
    }
  });

  // Debug hook for validating the sim from the console / automated checks.
  (window as unknown as Record<string, unknown>).__engine = {
    world,
    camera,
    fluid,
    boat,
    fireBall,
    detonate,
    useTool,
    sfx,
    meter: () => world.meter(),
    pick: (px: number, py: number) => {
      const r = camera.rayFromPixel(px, py);
      return world.pick(r.origin, r.dir);
    },
    solidStats: () => world.solidStats(),
    sleepCount: () => world.sleepCount(),
    promote: () => world.promoteChunks(),
    rigidStats: () => world.rigid.stats(),
    describeModels,
    crowds,
    census: () => Promise.all(crowds.map((c) => c.census())),
    siege: () => siege,
    forest: () => forest,
    ragdoll: () => ragdoll,
    inspect: () => inspector,
    bombard,
    async stats() {
      const { pos, vel } = await world.readback();
      let sy = 0, maxV = 0, maxY = 0, bad = 0;
      for (let i = 0; i < world.count; i++) {
        const y = pos[i * 4 + 1];
        if (!Number.isFinite(y) || !Number.isFinite(vel[i * 4])) { bad++; continue; }
        sy += y;
        maxY = Math.max(maxY, y);
        maxV = Math.max(maxV, Math.hypot(vel[i * 4], vel[i * 4 + 1], vel[i * 4 + 2]));
      }
      // Quality metric: share of particles with a neighbour closer than 0.7 diameters,
      // plus mean kinetic energy (settling quality).
      const cell = new Map<number, number[]>();
      const key = (x: number, y: number, z: number) => (x * 512 + y) * 512 + z;
      for (let i = 0; i < world.count; i++) {
        const k = key(Math.floor(pos[i * 4]), Math.floor(pos[i * 4 + 1]), Math.floor(pos[i * 4 + 2]));
        (cell.get(k) ?? cell.set(k, []).get(k)!).push(i);
      }
      let deep = 0, ke = 0;
      for (let i = 0; i < world.count; i++) {
        const x = pos[i * 4], y = pos[i * 4 + 1], z = pos[i * 4 + 2];
        ke += vel[i * 4] ** 2 + vel[i * 4 + 1] ** 2 + vel[i * 4 + 2] ** 2;
        const cx = Math.floor(x), cy = Math.floor(y), cz = Math.floor(z);
        let hit = false;
        for (let dx = -1; dx <= 1 && !hit; dx++)
          for (let dy = -1; dy <= 1 && !hit; dy++)
            for (let dz = -1; dz <= 1 && !hit; dz++) {
              const l = cell.get(key(cx + dx, cy + dy, cz + dz));
              if (!l) continue;
              for (const j of l) {
                if (j === i) continue;
                const d2 = (pos[j * 4] - x) ** 2 + (pos[j * 4 + 1] - y) ** 2 + (pos[j * 4 + 2] - z) ** 2;
                if (d2 < 0.49) { hit = true; break; }
              }
            }
        if (hit) deep++;
      }
      return {
        count: world.count, meanY: +(sy / world.count).toFixed(3), maxY: +maxY.toFixed(2),
        maxSpeed: +maxV.toFixed(2), nonFinite: bad,
        deepOverlapPct: +((100 * deep) / world.count).toFixed(2), meanKE: +(ke / world.count).toFixed(3),
      };
    },
  };

  // Uncapped benchmark: back-to-back physics frames, wall-clock per frame (all substeps).
  const bench = {
    suspend: false,
    async run(mode: 'all' | 'sort' | 'sim', frames = 100) {
      const sphere: [number, number, number, number] = [100, 12, 64, 9];
      world.writeParams((FRAME_DT * world.settings.timeScale) / world.settings.substeps, sphere, [0, 0, 0]);
      const t0 = performance.now();
      for (let f = 0; f < frames; f += 10) {
        const enc = device.createCommandEncoder();
        for (let k = 0; k < 10; k++) world.encodeFrame(enc, undefined, 0, 1, mode);
        device.queue.submit([enc.finish()]);
        await device.queue.onSubmittedWorkDone();
      }
      return (performance.now() - t0) / (Math.ceil(frames / 10) * 10);
    },
    /** Per-kernel GPU times (median ms) for one water substep. */
    async profile(n: number) {
      bench.suspend = true;
      world.reset(n);
      await bench.run('all', 300); // settle into a realistic steady state
      const names = ['predict', 'count', 'scan', 'scatter', 'lambda', 'delta', 'deltaLast', 'final'];
      const samples: number[][] = names.map(() => []);
      const prof = new GpuTimer(device, 8);
      for (let f = 0; f < 40; f++) {
        const enc = device.createCommandEncoder();
        world.encodeProfile(enc, prof);
        prof.encodeResolve(enc);
        device.queue.submit([enc.finish()]);
        await prof.afterSubmit();
        prof.ms.forEach((v, i) => f >= 5 && samples[i].push(v));
      }
      const med = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];
      const out: Record<string, number> = {};
      names.forEach((nm, i) => (out[nm] = +med(samples[i]).toFixed(3)));
      bench.suspend = false;
      return out;
    },
    /** Deterministic quality run: N sim frames with a parked sphere, then stats. */
    async quality(n: number, frames = 600) {
      bench.suspend = true;
      world.reset(n);
      await bench.run('all', frames);
      const s = await (window as any).__engine.stats();
      bench.suspend = false;
      return s;
    },
    async suite(n: number) {
      bench.suspend = true;
      world.reset(n);
      await bench.run('all', 300); // let the block collapse so neighbour counts are realistic
      const r = { n, substeps: world.settings.substeps, all: 0, sort: 0, sim: 0 };
      // Best of 3 to reject GPU clock/power jitter.
      const best = async (m: 'all' | 'sort' | 'sim') =>
        Math.min(await bench.run(m, 60), await bench.run(m, 60), await bench.run(m, 60));
      r.all = await best('all');
      r.sort = await best('sort');
      r.sim = world.settings.material === 'water' ? 0 : await best('sim'); // sim-only is meaningless for PBF
      bench.suspend = false;
      return r;
    },
  };
  (window as unknown as Record<string, unknown>).__bench = bench;

  // ?selftest: run headless-friendly, report stats into the DOM after a few seconds.
  if (location.search.includes('selftest')) {
    const out = document.createElement('pre');
    out.id = 'selftest';
    document.body.append(out);
    const before = await (window as any).__engine.stats();
    setTimeout(async () => {
      const after = await (window as any).__engine.stats();
      out.textContent = 'SELFTEST ' + JSON.stringify({ before, after, gpuMs: timer.ms });
    }, 6000);
  }

  // Frame loop.
  let last = performance.now();
  let acc = 0;
  let frames = 0;
  let hudT = last;
  let fps = 0;
  let frameMs = 0;

  let loadingHidden = false;
  function frame(now: number) {
    const dtReal = Math.min((now - last) / 1000, 0.1);
    last = now;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    if (bench.suspend) {
      requestAnimationFrame(frame);
      return;
    }
    const encoder = device.createCommandEncoder();

    // Fixed 60 Hz sim ticks, decoupled from display refresh (max 2 catch-up ticks).
    if (!paused) acc += dtReal;
    let ticks = 0;
    while (acc >= FRAME_DT && ticks < 2) {
      acc -= FRAME_DT;
      ticks++;
      const simDt = FRAME_DT * world.settings.timeScale;
      simTime += simDt;
      const [gx, gy, gz] = world.grid;
      let c: [number, number, number, number];
      let sv: [number, number, number];
      if (world.isDestructible) {
        // Destruction sandbox: fire the wrecking ball once automatically, then on F.
        if (!ballFired && simTime > 1.5) { ballFired = true; if (query.get('noball') !== '1') fireBall(); }
        if (ball.active) {
          ball.vy -= 6 * simDt;
          ball.x += ball.vx * simDt;
          ball.y += ball.vy * simDt;
          ball.z += ball.vz * simDt;
          if (ball.x > gx + 30 || ball.y < -20) ball.active = false;
        }
        c = [ball.x, ball.y, ball.z, ball.active ? ball.r : 0];
        sv = [ball.vx, ball.vy, ball.vz];
      } else {
        // Kinematic sphere sweeping through the pool (replaced by the boat while the boat is enabled).
        const a = simTime * 0.6;
        const R = 0.28 * gx;
        c = [gx / 2 + R * Math.cos(a), gy * 0.19, gz / 2 + R * Math.sin(a), boat.enabled || demo ? 0 : (9 * gx) / 128];
        sv = [-R * 0.6 * Math.sin(a), 0, R * 0.6 * Math.cos(a)];
      }
      sphereState = c;
      boat.update(simDt, world.grid);
      world.writeParams(simDt / world.settings.substeps, c, sv, boat);
      world.encodeFrame(encoder, timer, 0, 1);
      if (world.driveMode && world.rigid.wheelCount > 0) { const d = driveInput(); world.rigid.setDrive(d.throttle, d.brake); }
      if (siege) siege.update(encoder, simDt, simTime);
      else for (const cr of crowds) cr.update(encoder, simDt, simTime);
      if (siege && bombardEvery > 0 && !ball.active && simTime >= nextBombard) {
        bombard();
        nextBombard = simTime + bombardEvery;
      }
    }
    if (acc > FRAME_DT * 2) acc = 0;
    for (const cr of crowds) cr.pose(encoder);

    const isWater = world.settings.material === 'water';
    rig?.update();
    forest?.update(dtReal);
    ragdoll?.update(dtReal);
    if (view === 'surface') fluid.render(encoder, camera, sphereState, simTime, timer, boat, { water: isWater || world.settings.material === 'mixed', solids: !isWater });
    else renderer.render(encoder, camera, sphereState, timer, 2);
    timer.encodeResolve(encoder);
    rig?.probe?.encode(encoder);
    device.queue.submit([encoder.finish()]);
    rig?.probe?.afterSubmit();
    void timer.afterSubmit();
    if (!loadingHidden) { loadingHidden = true; hideLoading(); }

    frames++;
    if (now - hudT > 500) {
      fps = (frames * 1000) / (now - hudT);
      frameMs = (now - hudT) / frames;
      frames = 0;
      hudT = now;
      const sub = world.settings.substeps;
      const t = timer.ms;
      hud.textContent =
        `iDev Engine  -  physics sandbox\n` +
        `material   ${world.settings.material}${world.settings.material === 'water' ? `   iterations ${world.settings.iterations}` : ''}   view ${view}   speed x${world.settings.timeScale}\n` +
        `particles  ${world.count.toLocaleString()}   grid ${world.grid.join('x')}   substeps ${sub}\n` +
        `fps        ${fps.toFixed(0)}  (${frameMs.toFixed(1)} ms/frame)\n` +
        (timer.enabled
          ? `gpu sort   ${t[0].toFixed(2)} ms x${sub} = ${(t[0] * sub).toFixed(2)}\n` +
            `gpu sim    ${t[1].toFixed(2)} ms x${sub} = ${(t[1] * sub).toFixed(2)}\n` +
            (view === 'surface'
              ? `gpu render ${(t[3] + t[4] + t[5] + t[6] + t[7]).toFixed(2)} ms  (scene ${t[3].toFixed(2)}  depth ${t[4].toFixed(2)}  thick ${t[5].toFixed(2)}  blur ${t[6].toFixed(2)}  shade ${t[7].toFixed(2)})\n`
              : `gpu render ${t[2].toFixed(2)} ms\n`)
          : `gpu timing unavailable (no timestamp-query)\n`) +
        `\n1-5 = 65k / 262k / 1M / 2M / 5M   M water/grains/solid/flood   F ball / E charge, click = tool (solid/flood)   V surface<->particles   R reset   Space pause\nWASD / arrows drive the boat   B boat on/off\n[ ] substeps   - = solver iterations   T time scale   H hide HUD   drag/wheel camera   (URL: ?n=5000000&mat=grains)`;
    }
    requestAnimationFrame(frame);
  }
  let sphereState: [number, number, number, number] = [64 + 36, 12, 64, 9];
  requestAnimationFrame(frame);
}

main().catch((e) => fail(String(e?.stack ?? e)));

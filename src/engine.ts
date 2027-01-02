import type { Cloth } from './physics/cloth';
import { Boat } from './physics/boat';
import { ParticleWorld, MAX_BODY_COLLIDERS, type Material } from './physics/particles';
import { FluidRenderer } from './render/fluidRenderer';
import { OrbitCamera } from './render/camera';
import { Crowd } from './crowd/crowd';
import { UNITS, type UnitSpec } from './modeling/registry';
import { GpuTimer } from './core/timer';
import { Budget, type BudgetStatus } from './core/budget';
import { MeshPass, Scene } from './render/sceneMesh';
import { Raycaster, type RayHit } from './render/raycaster';
import { rng } from './foliage/noise';
import { Terrain, type TerrainOptions } from './render/terrain';
import { PhysicsWorld } from './physics/bodies';
import { WaterField } from './physics/waterField';
import { Effects } from './render/effects';
import { UI } from './ui/ui';
import { Input } from './input/input';
import { Clock, Scenes } from './game/kit';
import { autoplay, type AutoplayOptions, type AutoplayResult } from './game/testmode';
import { Sfx } from './audio/sfx';
import { hideLoading } from './core/loading';
import { Entities } from './net/entities';
import type { AnimationMixer } from './render/animation';

export interface EngineOptions {
  /** Voxel / particle domain (cells; 1 cell = 0.5 m). Default [128, 64, 128]. Bigger = more GPU memory. */
  grid?: [number, number, number];
  /** Particle capacity of the physics world (soldiers, crowds and ragdolls need none). Default 65 536. */
  maxParticles?: number;
  /**
   * `false` = a game with no particle fluid or sand (meshes, rigid bodies, crowds, terrain, effects): the GPU particle world is made as a tiny 16 x 8 x 16 stub with room for 64 particles instead of
   * the default 128 x 64 x 128 and 65 536 (a few tens of MiB less GPU memory, no per-frame particle work). `engine.world` still exists because crowds and the renderer share it, but do not spawn particles into it.
   * Default true. Overridden by an explicit `grid` / `maxParticles`.
   */
  particles?: boolean;
  /** Initial material of the physics world. Default 'solid'. */
  material?: Material;
  /** Fixed physics tick in seconds (default 1/60). */
  tick?: number;
  /** Sun shadow map resolution (square, default 4096 = 64 MiB; use 2048 or 1024 for low-end GPUs). Clamped to the device limit. */
  shadowSize?: number;
}

/** Machine-readable snapshot of the engine's health: `engine.status()`. Built for AI tooling: every field is plain data. */
export interface EngineStatus {
  running: boolean;
  disposed: boolean;
  /** Set when the GPU device was lost (driver reset, tab backgrounded too long, GPU removed): rendering has stopped. */
  deviceLost: { reason: string; message: string } | null;
  /** The last GPU validation / out-of-memory errors (newest last, at most 20). */
  gpuErrors: string[];
  time: number;
  frames: number;
  canvas: [number, number];
  scene: { meshes: number; lights: number };
  crowds: { count: number; capacity: number }[];
  world: { material: string; particles: number; capacity: number; grid: [number, number, number] };
  /** Adaptive quality controller (see `engine.budget`). */
  budget: BudgetStatus;
  /** Canvas resolution multiplier currently applied (1 = full). */
  renderScale: number;
  adapter: string;
}

/**
 * The one object most programs need: a WebGPU device, a GPU physics world, the PBR renderer, an orbit camera and the frame loop.
 *
 * ```ts
 * const engine = await Engine.create(document.querySelector('canvas')!);
 * const legions = await engine.addCrowd('legionary', 2000);
 * legions.spawn([{ x: 60, z: 40, heading: 0, state: STATE.march, tx: 60, tz: 120 }]);
 * engine.camera.target = [64, 2, 64];
 * engine.start();
 * ```
 * Everything underneath (`engine.world`, `engine.fluid`, `engine.device`) is public for programs that need more control.
 */
export class Engine {
  readonly crowds: Crowd[] = [];
  readonly boat = new Boat();
  readonly timer: GpuTimer;
  /** Meshes and point lights you add yourself: `engine.scene.add(new Mesh(boxGeometry(), new Material({ color: 0xff8800 })))`. */
  readonly scene = new Scene();
  /** Game things as plain data: `define` kinds, `spawn` them, `snapshot()` them into a save file or hand them to a `NetSession` for multiplayer. @experimental */
  readonly entities = new Entities();
  /** Animation mixers updated every frame before your `onFrame` callbacks: `engine.mixers.push(mixer)`. */
  readonly mixers: AnimationMixer[] = [];
  /** The rigid-body world made by `enablePhysics`, if any. */
  physics: PhysicsWorld | null = null;
  /** The terrain made by `addTerrain`, if any. */
  terrain: Terrain | null = null;
  /** Adaptive quality: `engine.budget.enable({ targetFps: 60 })` turns detail down when frames run long and back up when there is room. @experimental */
  readonly budget: Budget = new Budget(this);
  /** Canvas resolution multiplier (default 1; `engine.budget` changes it; 0.5 = a quarter of the pixels). */
  renderScale = 1;
  private sfx: Sfx | null = null;
  private lastImpact = 0;
  /**
   * Procedural sound (Web Audio, no files; starts on the first click or key press because browsers require a gesture). Made on first use,
   * and then automatic: `engine.explode` plays an explosion and new rigid-body contacts thud with their strength. Browser only.
   * `engine.audio.muted = true` silences it. @experimental
   */
  get audio(): Sfx { if (!this.sfx) { this.sfx = new Sfx(); this.wireAudio(); } return this.sfx; }
  private wireAudio() {
    const p = this.physics, a = this.sfx;
    if (!p || !a || (p as { __audio?: boolean }).__audio) return;
    (p as { __audio?: boolean }).__audio = true;
    const prev = p.onContact;
    p.onContact = (x, y, pt, speed) => {
      prev?.(x, y, pt, speed);
      const now = performance.now();
      if (speed > 5 && now - this.lastImpact > 70) { this.lastImpact = now; const m = Math.max(x.invMass > 0 ? 1 / x.invMass : 0, y.invMass > 0 ? 1 / y.invMass : 0); a.impact(speed, m || 5, pt); }
    };
  }
  /** Timers and tweens (`engine.clock.after(3, fn)`, `engine.clock.tween(obj, { x: 5 }, 1)`), advanced every frame. @experimental */
  readonly clock = new Clock();
  /** Scenes (menu, level, game over): `engine.scenes.add('menu', { enter, update, exit })`, `engine.scenes.go('menu')`. @experimental */
  readonly scenes = new Scenes();
  private inputInst: Input | null = null;
  /** Keyboard, mouse, gamepad and on-screen touch controls behind named actions and axes (made on first use, browser only): `engine.input.axis('move.y')`, `engine.input.pressed('jump')`. @experimental */
  get input(): Input { return this.inputInst ??= new Input(this); }
  private uiInst: UI | null = null;
  /** HUD, menus and world-anchored labels as an HTML overlay (made on first use, browser only): `engine.ui.text('Score 0', { anchor: 'top-right' })`. @experimental */
  get ui(): UI { return this.uiInst ??= new UI(this); }
  /** Is a menu open (without making the UI when there is none)? */
  get menuOpen(): boolean { return this.uiInst?.menuOpen ?? false; }
  private effectsInst: Effects | null = null;
  /** Fire, smoke, sparks, dust and splashes as camera-facing sprites (made on first use): `engine.effects.explosion([x, y, z], 6)`. @experimental */
  get effects(): Effects { return this.effectsInst ??= new Effects(this); }
  /** Rigid bodies float in the GPU world's water (`engine.physics` + a water or mixed world; default true). */
  buoyancy = true;
  private waterField: WaterField | null = null;
  /** Simulation time in seconds. */
  time = 0;
  paused = false;
  private listeners: ((dt: number, time: number) => void)[] = [];
  private running = false;
  private raf = 0;
  private disposed = false;
  private frames = 0;
  private lostInfo: { reason: string; message: string } | null = null;
  private errors: string[] = [];
  private lostListeners: ((info: { reason: string; message: string }) => void)[] = [];
  adapterInfo = '';
  private acc = 0;
  private last = 0;
  private sphere: [number, number, number, number] = [0, 0, 0, 0];

  private constructor(
    readonly device: GPUDevice,
    readonly canvas: HTMLCanvasElement,
    readonly world: ParticleWorld,
    /** @deprecated old name of `renderer`; kept as an alias until 1.0. */
    readonly fluid: FluidRenderer,
    readonly camera: OrbitCamera,
    private tick: number,
  ) {
    this.timer = new GpuTimer(device, 8);
    this.boat.enabled = false;
    fluid.crowds = this.crowds;
    fluid.showFrame = false;
    fluid.meshPass = new MeshPass(device, this.scene);
  }

  /**
   * Create the rigid-body physics world for ordinary objects (boxes, spheres, capsules, joints; see `PhysicsWorld`) and step it every
   * frame with a fixed time step. Bodies rest on the flat ground or on the terrain (also when you add one later). Call
   * `engine.physics.addMesh(mesh, { mass })` to make a mesh a simulated body. Safe to call twice. @experimental
   */
  enablePhysics(opts: { gravity?: [number, number, number] } = {}): PhysicsWorld {
    if (this.physics) return this.physics;
    const w = new PhysicsWorld();
    if (opts.gravity) w.gravity = opts.gravity;
    if (this.terrain) w.setTerrain(this.terrain);
    this.physics = w;
    this.wireAudio();
    this.onFrame((dt) => { if (!this.paused) w.update(dt); });
    return w;
  }

  /**
   * Add a heightfield terrain (procedural by default, or pass `Terrain.fromHeightmap(...)` / `Terrain.fromHeights(...)` yourself with
   * `engine.scene.add(t)`). Heights fade to the engine's endless ground plane at the border. Walk on it with
   * `fps.ground = engine.terrain.ground`. The GPU particle world, crowds and GPU ragdolls still use the flat plane y = 0. @experimental
   */
  addTerrain(opts: TerrainOptions = {}): Terrain {
    if (this.terrain) this.scene.remove(this.terrain);
    this.terrainOff?.();
    const t = Terrain.generate(opts);
    if (opts.splat) t.addSplat(this.device);
    else if (opts.detail !== false) t.addDetail(this.device);
    this.terrain = t;
    this.scene.add(t);
    this.useTerrain(t);
    return t;
  }

  private terrainOff: (() => void) | null = null;
  private lodOff: (() => void) | null = null;
  /**
   * Make an existing `Terrain` (from `Terrain.fromHeights` / `fromHeightmap`) the ground of the engine's crowds and GPU ragdolls too
   * (the engine keeps them in sync with `terrain.refresh()`). `addTerrain` already does this. @experimental
   */
  useTerrain(t: Terrain | null) {
    this.terrainOff?.();
    this.terrainOff = null;
    this.lodOff?.();
    this.lodOff = null;
    this.terrain = t;
    if (t) this.lodOff = this.onFrame(() => t.updateLOD(this.camera.matrices(this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight)).eye));
    const apply = () => { if (this.world.setTerrain(t)) for (const c of this.crowds) c.terrainBuffersReplaced(); this.physics?.setTerrain(t); };
    apply();
    if (t) { const a = t.onChange(apply), b = t.onScroll(apply); this.terrainOff = () => { a(); b(); }; }
  }

  /**
   * Put a `Cloth` (rope, ribbon, sheet, skirt or hair) in the world: adds its mesh to the scene and simulates it every frame. Returns the same object; call the returned
   * `remove` to take it out again. @experimental
   */
  addCloth(cloth: Cloth): Cloth & { remove(): void } {
    this.scene.add(cloth.mesh);
    const off = this.onFrame((dt) => {
      const m = this.camera.matrices(this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight));
      cloth.update(dt, m.eye);
    });
    return Object.assign(cloth, { remove: () => { off(); this.scene.remove(cloth.mesh); cloth.mesh.geometry.dispose(); } });
  }

  /** Cast a ray (world space) against the meshes in `engine.scene`: all hits, nearest first. */
  raycast(origin: [number, number, number], direction: [number, number, number], maxDistance = Infinity): RayHit[] {
    return Raycaster.intersect(this.scene, origin, direction, maxDistance);
  }
  /** The nearest mesh under a canvas pixel (CSS pixels, e.g. from `camera.onClick`), or null. */
  pickMesh(px: number, py: number): RayHit | null {
    const r = this.camera.rayFromPixel(px, py);
    return Raycaster.first(this.scene, r.origin, r.dir);
  }

  /** The scene renderer: PBR, sun shadows, SSAO, crowds, soft meshes. `shadowFocus` sets what the sun shadow covers. */
  get renderer(): FluidRenderer { return this.fluid; }

  /** True when this browser can run the engine (WebGPU present). Does not request an adapter. */
  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.gpu;
  }

  /** Request a GPU, configure the canvas and build the world + renderer. Throws a readable Error if WebGPU is unavailable. */
  static async create(canvas: HTMLCanvasElement, opts: EngineOptions = {}): Promise<Engine> {
    if (!navigator.gpu) {
      throw new Error('WebGPU is not available. Use a recent Chrome or Edge (or Safari 26+); WebGPU needs https:// or http://localhost.');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No suitable GPU adapter found.');
    const device = await adapter.requestDevice({
      requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [],
      requiredLimits: {
        maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, 1 << 28),
        maxBufferSize: Math.min(adapter.limits.maxBufferSize, 1 << 28),
      },
    });
    // GPU validation / out-of-memory problems are otherwise silent: surface them in the console
    let engineRef: Engine | null = null;
    device.addEventListener('uncapturederror', (e) => {
      const m = (e as GPUUncapturedErrorEvent).error.message;
      console.error('[idev-engine] GPU error:', m);
      if (engineRef) { engineRef.errors.push(m); if (engineRef.errors.length > 20) engineRef.errors.shift(); }
    });
    void device.lost.then((i) => {
      if (i.reason === 'destroyed') return;       // our own dispose()
      console.error('[idev-engine] GPU device lost:', i.message);
      if (engineRef) engineRef.handleLost({ reason: i.reason, message: i.message });
    });
    const context = canvas.getContext('webgpu')!;
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    const world = await ParticleWorld.create(device, opts.grid ?? (opts.particles === false ? [16, 8, 16] : [128, 64, 128]), opts.maxParticles ?? (opts.particles === false ? 64 : 65_536), opts.material ?? 'solid');
    const fluid = await FluidRenderer.create(device, context, format, world, opts.shadowSize ?? 4096);
    const camera = new OrbitCamera(canvas);
    const engine = new Engine(device, canvas, world, fluid, camera, opts.tick ?? 1 / 60);
    engineRef = engine;
    engine.adapterInfo = [adapter.info?.vendor, adapter.info?.architecture, adapter.info?.description].filter(Boolean).join(' ');
    if (opts.particles !== false) world.reset(1024);   // the stub world has no room for the starter castle
    world.clearParticles();
    return engine;
  }

  /** Create a crowd of up to `capacity` animated soldiers of a built-in unit (see UNITS / docs/MODELS.md) or of your own UnitSpec. */
  async addCrowd(unit: string | UnitSpec, capacity = 1024, opts: { ragdollSlots?: number } = {}): Promise<Crowd> {
    const spec = typeof unit === 'string' ? UNITS.find((u) => u.id === unit) : unit;
    if (!spec) throw new Error(`Unknown unit "${unit}". Available: ${UNITS.map((u) => u.id).join(', ')}`);
    const crowd = await Crowd.create(this.device, this.world, spec.model, spec.lowModel, spec.clips, capacity, opts);
    this.crowds.push(crowd);
    crowd.onDispose = () => { const i = this.crowds.indexOf(crowd); if (i >= 0) this.crowds.splice(i, 1); };     // (the renderer shares this array)
    return crowd;
  }

  /** Remove a crowd made with `addCrowd` and free its memory (`crowd.dispose()`): what a game with one engine and many battles needs between them. */
  removeCrowd(crowd: Crowd): void { crowd.dispose(); }

  private computes: ((encoder: GPUCommandEncoder, dt: number, time: number) => void)[] = [];
  /**
   * YOUR OWN GPU PASSES in the simulation: `cb(encoder, dt, time)` is called in every frame that advanced the simulation, AFTER the particle world's solver and BEFORE your
   * `onFrame` callbacks and drawing, also under `step` and `autoplay` (which do not draw every step). `dt` is the simulated time of this frame. Get the particle buffers from
   * `engine.world.gpuBuffers()`; write uniforms with `device.queue.writeBuffer` inside the callback. Not called while paused. Returns an unsubscribe function. @experimental
   */
  onCompute(cb: (encoder: GPUCommandEncoder, dt: number, time: number) => void): () => void {
    this.computes.push(cb);
    return () => { this.computes = this.computes.filter((c) => c !== cb); };
  }

  /** Call `cb(dtSeconds, simTime)` every rendered frame (before drawing). Returns an unsubscribe function. */
  onFrame(cb: (dt: number, time: number) => void): () => void {
    this.listeners.push(cb);
    return () => { this.listeners = this.listeners.filter((l) => l !== cb); };
  }

  start() {
    if (this.running || this.disposed || this.lostInfo) return;
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }
  /** Stop the frame loop (cancels the pending animation frame, so start/stop/start never runs two loops). */
  stop() {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private ticker: Worker | null = null;
  /**
   * Keep the game running while the tab is hidden (browsers stop the frame loop there). A multiplayer HOST needs this, or everyone freezes when they switch tabs:
   * simulation, `onFrame`, clock and mixers go on about 30 times a second, without drawing. `keepRunning(false)` undoes it. Browser only. @experimental
   */
  keepRunning(on = true) {
    if (!on) { this.ticker?.terminate(); this.ticker = null; return; }
    if (this.ticker || this.disposed) return;
    // a worker's timer is not slowed down in a hidden tab, as the page's own timers are
    const url = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 33)'], { type: 'text/javascript' }));
    this.ticker = new Worker(url);
    URL.revokeObjectURL(url);
    this.ticker.onmessage = () => { if (document.hidden) this.hiddenFrame(); };
  }

  /** One step of the loop while hidden (also what tests call). */
  private hiddenFrame() {
    if (!this.running || this.disposed || this.lostInfo) return;
    const now = performance.now();
    const dt = Math.max(0, Math.min((now - this.last) / 1000, 0.1));
    this.last = now;
    this.runFrame(dt, false);
  }

  /** Be told when the GPU device is lost (rendering has already stopped). Returns an unsubscribe function. */
  onDeviceLost(cb: (info: { reason: string; message: string }) => void): () => void {
    this.lostListeners.push(cb);
    if (this.lostInfo) cb(this.lostInfo);
    return () => { this.lostListeners = this.lostListeners.filter((l) => l !== cb); };
  }

  private handleLost(info: { reason: string; message: string }) {
    this.lostInfo = info;
    this.stop();
    for (const l of this.lostListeners) l(info);
  }

  /**
   * Stop the loop, remove the camera's event listeners and destroy the GPU device, which frees every buffer and texture the
   * engine, world, crowds and meshes created. The engine cannot be used afterwards: create a new one. Safe to call twice.
   */
  dispose() {
    if (this.disposed) return;
    this.stop();
    this.keepRunning(false);
    this.disposed = true;
    this.listeners = [];
    this.lostListeners = [];
    this.camera.dispose();
    this.uiInst?.dispose();
    this.inputInst?.dispose();
    this.device.destroy();
  }

  /**
   * One explosion for the whole world: severs bonds and throws debris in the GPU world (`world.explode`) AND shoves every rigid body of
   * `engine.physics` (crates, vehicles, characters' props) in range (`physics.blast`). `impulse` is the GPU world's strength (default 80);
   * rigid bodies receive about a third of it as a speed change. Returns how many rigid bodies were hit. @experimental
   */
  explode(x: number, y: number, z: number, radius: number, impulse = 80): number {
    this.world.explode(x, y, z, radius, impulse);
    this.sfx?.explosion([x, y, z]);
    return this.physics ? this.physics.blast(x, y, z, radius, impulse * 0.35) : 0;
  }

  /** Plain-data health snapshot (see EngineStatus): what AI tooling should read first when something looks wrong. */
  status(): EngineStatus {
    return {
      running: this.running,
      disposed: this.disposed,
      deviceLost: this.lostInfo,
      gpuErrors: [...this.errors],
      time: this.time,
      frames: this.frames,
      canvas: [this.canvas.width, this.canvas.height],
      scene: { meshes: this.scene.meshes.length, lights: this.scene.lights.length },
      crowds: this.crowds.map((c) => ({ count: c.count, capacity: c.capacity })),
      world: { material: this.world.settings.material, particles: this.world.count, capacity: this.world.capacity, grid: [...this.world.grid] as [number, number, number] },
      budget: this.budget.status(),
      renderScale: this.renderScale,
      adapter: this.adapterInfo,
    };
  }

  private frame = (now: number) => {
    if (!this.running || this.disposed) return;
    this.budget.update((now - this.last) / 1000, this.time);
    const dt = Math.max(0, Math.min((now - this.last) / 1000, 0.1));      // never negative: the first animation-frame timestamp can be OLDER than the time `start()` took (a long synchronous build in between), and a negative dt would run timers backwards (a fire-rate cooldown of 5 s)
    this.last = now;
    this.runFrame(dt, true);
    this.raf = requestAnimationFrame(this.frame);
  };

  /**
   * Advance the engine by exactly `dt` seconds, `count` times, without the animation-frame loop: physics, crowds, clock, scenes, mixers and
   * your `onFrame` callbacks all run with that `dt` (deterministic: same inputs and `seed`, same result), and the scene is drawn once at the
   * end. For tests and tools: call `engine.stop()` first (or never `start()`), then `engine.step(1 / 60, 120)` plays two seconds.
   * Particle fluids and GPU crowds use their own fixed tick (`world.settings`), which `step` feeds with the same `dt`. @experimental
   */
  step(dt = 1 / 60, count = 1) {
    if (this.disposed || this.lostInfo) return;
    for (let i = 0; i < count; i++) this.runFrame(dt, i === count - 1);
  }

  /**
   * TEST MODE: play without a human in fixed steps. `bot` presses buttons (`engine.input.hold` / `setAxis`), `probe` records state, `check` stops the run when something is
   * wrong; exceptions, NaN in the probe and GPU errors stop it too. The frame loop is stopped while it runs and restarted after. CPU game logic repeats for the same `seed` if it
   * uses `engine.random()` (not `Math.random`); the GPU simulation and read-backs are not guaranteed bit for bit. Returns plain data (`idev-engine eval` prints it). @experimental
   */
  async autoplay(o: AutoplayOptions = {}): Promise<AutoplayResult> {
    const was = this.running;
    this.stop();
    void this.input;
    try {
      return await autoplay({
        step: (dt, render) => { if (this.disposed || this.lostInfo) throw new Error(this.lostInfo ? 'GPU device lost: ' + this.lostInfo.message : 'the engine was disposed'); this.runFrame(dt, render); },
        wait: async (gpu) => {
          if (gpu) await this.device.queue.onSubmittedWorkDone();
          await new Promise<void>((r) => { const m = new MessageChannel(); m.port1.onmessage = () => { m.port1.close(); r(); }; m.port2.postMessage(0); });   // a task, without setTimeout's 4 ms
        },
        seed: (n) => this.seed(n),
        errors: () => this.errors,
        releaseInput: () => this.inputInst?.releaseAll(),
      }, o);
    } finally {
      if (was) this.start();
    }
  }

  private seeded: (() => number) | null = null;
  /** The engine's random numbers, 0..1 (`Math.random` until you call `seed`). Use it in game code so a run can be replayed. */
  random = (): number => (this.seeded ? this.seeded() : Math.random());
  /** Make `engine.random()` a repeatable stream: the same seed always gives the same numbers. */
  seed(n: number) { this.seeded = rng(n); }

  private runFrame(dt: number, render: boolean) {
    this.frames++;
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * this.renderScale;
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }

    const encoder = this.device.createCommandEncoder();
    if (this.physics) {
      this.world.setBodyColliders(this.physics.gpuSpheres(MAX_BODY_COLLIDERS));
      const m = this.world.settings.material, wet = m === 'water' || m === 'mixed';
      if (wet && !this.waterField && this.buoyancy) { this.waterField = new WaterField(this.world); this.physics.waterLevel = (x, z) => this.waterField!.level(x, z); this.physics.waterFlow = (x, z) => this.waterField!.flow(x, z); }
      if (this.waterField && (!wet || !this.buoyancy)) { this.waterField = null; this.physics.waterLevel = null; this.physics.waterFlow = null; }
      this.waterField?.tick(dt);
    }
    if (this.sfx) { const m = this.camera.matrices(w / h); this.sfx.setListener(m.eye, m.forward, m.up); }
    if (!this.paused) this.acc += dt;
    let ticks = 0;
    while (this.acc >= this.tick && ticks < 2) {
      this.acc -= this.tick;
      ticks++;
      const simDt = this.tick * this.world.settings.timeScale;
      this.time += simDt;
      this.world.writeParams(simDt / this.world.settings.substeps, this.sphere, [0, 0, 0], this.boat);
      if (this.world.count > 0) this.world.encodeFrame(encoder, this.timer, 0, 1);   // an empty world (crowd-only scenes) costs nothing
      for (const c of this.crowds) c.update(encoder, simDt, this.time);
    }
    if (this.acc > this.tick * 2) this.acc = 0;
    if (ticks) for (const c of this.computes) c(encoder, ticks * this.tick * this.world.settings.timeScale, this.time);
    for (const c of this.crowds) c.pose(encoder);
    this.inputInst?.update();
    this.clock.update(dt);
    this.scenes.update(dt);
    for (const m of this.mixers) m.update(dt);
    for (const l of this.listeners) l(dt, this.time);
    this.fluid.frameTime += dt;
    if (render) {
      this.fluid.render(encoder, this.camera, this.sphere, this.time, this.timer, this.boat, { water: this.world.settings.material === 'water' || this.world.settings.material === 'mixed', solids: this.fluid.drawParticleSolids ?? this.world.settings.material !== 'water' });
      this.timer.encodeResolve(encoder);
      this.fluid.frameTime = 0;
    }
    this.device.queue.submit([encoder.finish()]);
    if (render) void this.timer.afterSubmit();
    if (this.frames === 1) hideLoading();
  }
}

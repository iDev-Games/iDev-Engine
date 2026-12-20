import { Boat } from './physics/boat';
import { ParticleWorld, type Material } from './physics/particles';
import { FluidRenderer } from './render/fluidRenderer';
import { OrbitCamera } from './render/camera';
import { Crowd } from './crowd/crowd';
import { UNITS, type UnitSpec } from './modeling/registry';
import { GpuTimer } from './core/timer';
import { MeshPass, Scene } from './render/sceneMesh';
import { Raycaster, type RayHit } from './render/raycaster';
import type { AnimationMixer } from './render/animation';

export interface EngineOptions {
  /** Voxel / particle domain (cells; 1 cell = 0.5 m). Default [128, 64, 128]. Bigger = more GPU memory. */
  grid?: [number, number, number];
  /** Particle capacity of the physics world (soldiers, crowds and ragdolls need none). Default 65 536. */
  maxParticles?: number;
  /** Initial material of the physics world. Default 'solid'. */
  material?: Material;
  /** Fixed physics tick in seconds (default 1/60). */
  tick?: number;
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
  /** Animation mixers updated every frame before your `onFrame` callbacks: `engine.mixers.push(mixer)`. */
  readonly mixers: AnimationMixer[] = [];
  /** Simulation time in seconds. */
  time = 0;
  paused = false;
  private listeners: ((dt: number, time: number) => void)[] = [];
  private running = false;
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
    device.addEventListener('uncapturederror', (e) => console.error('[idev-engine] GPU error:', (e as GPUUncapturedErrorEvent).error.message));
    void device.lost.then((i) => console.error('[idev-engine] GPU device lost:', i.message));
    const context = canvas.getContext('webgpu')!;
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    const world = await ParticleWorld.create(device, opts.grid ?? [128, 64, 128], opts.maxParticles ?? 65_536, opts.material ?? 'solid');
    const fluid = await FluidRenderer.create(device, context, format, world);
    const camera = new OrbitCamera(canvas);
    const engine = new Engine(device, canvas, world, fluid, camera, opts.tick ?? 1 / 60);
    world.reset(1024);
    world.clearParticles();
    return engine;
  }

  /** Create a crowd of up to `capacity` animated soldiers of a built-in unit (see UNITS / docs/MODELS.md) or of your own UnitSpec. */
  async addCrowd(unit: string | UnitSpec, capacity = 1024, opts: { ragdollSlots?: number } = {}): Promise<Crowd> {
    const spec = typeof unit === 'string' ? UNITS.find((u) => u.id === unit) : unit;
    if (!spec) throw new Error(`Unknown unit "${unit}". Available: ${UNITS.map((u) => u.id).join(', ')}`);
    const crowd = await Crowd.create(this.device, this.world, spec.model, spec.lowModel, spec.clips, capacity, opts);
    this.crowds.push(crowd);
    return crowd;
  }

  /** Call `cb(dtSeconds, simTime)` every rendered frame (before drawing). Returns an unsubscribe function. */
  onFrame(cb: (dt: number, time: number) => void): () => void {
    this.listeners.push(cb);
    return () => { this.listeners = this.listeners.filter((l) => l !== cb); };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }
  stop() { this.running = false; }

  private frame = (now: number) => {
    if (!this.running) return;
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }

    const encoder = this.device.createCommandEncoder();
    if (!this.paused) this.acc += dt;
    let ticks = 0;
    while (this.acc >= this.tick && ticks < 2) {
      this.acc -= this.tick;
      ticks++;
      const simDt = this.tick * this.world.settings.timeScale;
      this.time += simDt;
      this.world.writeParams(simDt / this.world.settings.substeps, this.sphere, [0, 0, 0], this.boat);
      this.world.encodeFrame(encoder, this.timer, 0, 1);
      for (const c of this.crowds) c.update(encoder, simDt, this.time);
    }
    if (this.acc > this.tick * 2) this.acc = 0;
    for (const c of this.crowds) c.pose(encoder);
    for (const m of this.mixers) m.update(dt);
    for (const l of this.listeners) l(dt, this.time);
    this.fluid.render(encoder, this.camera, this.sphere, this.time, this.timer, this.boat, { water: false, solids: true });
    this.timer.encodeResolve(encoder);
    this.device.queue.submit([encoder.finish()]);
    void this.timer.afterSubmit();
    requestAnimationFrame(this.frame);
  };
}

import { warnOnce } from '../core/warn';
import commonWgsl from '../shaders/common.wgsl?raw';
import { readBuffer, readBuffers } from '../core/readback';
import pbfCommonWgsl from '../shaders/pbf_common.wgsl?raw';
import countWgsl from '../shaders/count.wgsl?raw';
import scanWgsl from '../shaders/scan.wgsl?raw';
import scanSumsWgsl from '../shaders/scan_sums.wgsl?raw';
import scanAddWgsl from '../shaders/scan_add.wgsl?raw';
import scatterWgsl from '../shaders/scatter.wgsl?raw';
import simWgsl from '../shaders/sim.wgsl?raw';
import waterTopWgsl from '../shaders/water_top.wgsl?raw';
import terrainHeightWgsl from '../shaders/terrain_height.wgsl?raw';
import { TerrainGpu } from './terrainGpu';
import { OccupancyGpu, type OccupancyGrid } from './occupancy';
import { ParticleOwnership, MAX_TOTAL_PARTS } from './ownership';
import { packParticleColor } from './particleColor';
export { packParticleColor };
import particleQueryWgsl from '../shaders/particle_query.wgsl?raw';
import particleEditWgsl from '../shaders/particle_edit.wgsl?raw';
import type { Terrain } from '../render/terrain';

/** The terrain-height snippet with its two bindings moved to 9 / 10 (the sim and rigid-member kernels already use 0-8). */
const TERRAIN_WGSL_9 = terrainHeightWgsl.replace('@binding(7)', '@binding(9)').replace('@binding(8)', '@binding(10)');
import neighboursWgsl from '../shaders/grid_neighbors.wgsl?raw';
import { RigidChunks } from './rigid';
import pbfPredictWgsl from '../shaders/pbf_predict.wgsl?raw';
import pbfLambdaWgsl from '../shaders/pbf_lambda.wgsl?raw';
import pbfDeltaWgsl from '../shaders/pbf_delta.wgsl?raw';
import pbfFinalWgsl from '../shaders/pbf_final.wgsl?raw';
import boatWgsl from '../shaders/boat.wgsl?raw';
import { castle, damScene, modelScene } from './structures';
import { UNITS } from '../modeling/registry';
import explodeWgsl from '../shaders/explode.wgsl?raw';
import pickWgsl from '../shaders/pick.wgsl?raw';
import meterWgsl from '../shaders/meter.wgsl?raw';
import type { BoatState } from './boat';
import type { GpuTimer } from '../core/timer';
import { urlParams } from '../core/query';

/** grains = soft-sphere DEM (sand-like); water = position-based fluid (incompressible). */
export type Material = 'grains' | 'water' | 'solid' | 'mixed';

/** Bonds per particle: 6 face + 12 edge-diagonal lattice neighbours. Must match BOND_SLOTS in sim.wgsl. */
export const BOND_SLOTS = 18;
const BOND_NONE = 0xffffffff;
/** Lattice offsets in slot order: slots 0-5 faces (rest length 1), slots 6-17 edge diagonals (rest sqrt 2). */
const BOND_OFFSETS: [number, number, number][] = (() => {
  const faces: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const edges: [number, number, number][] = [];
  for (const a of [-1, 1]) for (const b of [-1, 1]) { edges.push([a, b, 0], [a, 0, b], [0, a, b]); }
  return [...faces, ...edges];
})();
/** Particle budget for bonded solids (bond buffer = 72 B per particle). */
const BOND_MAX_PARTICLES = 700_000;

/** Must match SLEEP_FRAMES in sim.wgsl: consecutive calm substeps before a bonded particle falls asleep. */
const SLEEP_FRAMES = 24;

export interface SimSettings {
  material: Material;
  gravity: number;
  maxSpeed: number;
  substeps: number;
  // grains
  stiffness: number;
  damping: number;
  viscosity: number;
  restitution: number;
  friction: number;
  // water (PBF)
  iterations: number;
  relaxation: number;
  tensileK: number;
  xsph: number;
  /**
   * Simulated seconds per real second. The domain is ~128 particle diameters wide, so 1x looks like
   * slow motion; raising this lengthens the time step per frame (same GPU cost, coarser time).
   */
  timeScale: number;
  // solid (bonded particles)
  bondK: number;
  bondDamp: number;
  /** A bond snaps when it is stretched beyond this multiple of its rest length. */
  breakStretch: number;
  // mixed (solids + water in one world)
  /** How strongly water drags a submerged solid along with its own velocity. */
  waterDrag: number;
  /** Density of the solid relative to water (2.4 = stone): sets how buoyant debris is. */
  solidDensity: number;
  /** Hydrostatic pressure of the water on solids as a fraction of the real value (0 = none, 1 = physical; default 0.25): a wall holding back water is pushed away from it with force proportional to the depth of the water. */
  waterPressure: number;
}

const params = urlParams;

/**
 * Largest stable simulated time per substep, per solver (sim seconds). Water (PBF) tolerates 1/60 s; the explicit
 * grains/bond solvers need much smaller steps (omega_max * dt < 2). The substep count follows the time scale so
 * that ANY time scale stays stable - a faster game costs GPU time instead of blowing the castle up.
 */
const STEP_DT: Record<Material, number> = { water: 1 / 60, grains: 1 / 240, solid: 1 / 480, mixed: 1 / 480 };

/** Substeps needed per 60 Hz frame at a given time scale. */
export function substepsFor(material: Material, timeScale: number): number {
  return Math.min(32, Math.max(1, Math.round((timeScale / 60) / STEP_DT[material])));
}

/** Default simulation speed: 2x real time looks like real-world physics at our scale (1 cell ~ 25-50 cm). */
const DEFAULT_TIME_SCALE = 2;

export function settingsFor(material: Material): SimSettings {
  const timeScale = Number(params.get('ts')) || DEFAULT_TIME_SCALE;
  return {
    material,
    gravity: 12,
    maxSpeed: material === 'solid' ? 140 : material === 'mixed' ? 80 : 40, // solids need headroom for impact shocks
    substeps: Number(params.get('sub')) || substepsFor(material, timeScale),
    stiffness: 2200,
    damping: 14,
    viscosity: 6,
    restitution: 0.1,
    friction: material === 'solid' || material === 'mixed' ? 0.75 : 4,   // bonded worlds: Coulomb mu; grains: viscous rate
    // Mixed worlds run many small steps (bond stability) with a single PBF iteration each.
    iterations: Number(params.get('iter')) || (material === 'mixed' ? 1 : 3),
    relaxation: 0.5,
    tensileK: 0.02,
    xsph: params.has('xsph') ? Number(params.get('xsph')) : 0.02,
    // Explicit grains need the small step for stability; PBF tolerates a larger one.
    timeScale,
    // Explicit stability: omega_max^2 ~ 36 k per 18-bond node, need omega_max * dt < 2.
    // k = 12000 is stiff enough that tall thin walls do not buckle under their own weight.
    bondK: Number(params.get('bk')) || 12000,
    bondDamp: Number(params.get('bd')) || 40,
    // Strength-to-weight matters more than raw strength: at 1.3 a hanging tower never fails (the bonds
    // are ~100x stronger than the load); 3% makes overhangs and undercut walls actually collapse.
    breakStretch: Number(params.get('bs')) || 1.03,
    waterDrag: Number(params.get('wd')) || 6,
    solidDensity: Number(params.get('sd')) || 2.4,
    waterPressure: params.has('wp') ? Number(params.get('wp')) : 0.25,
  };
}

const WG = Number(params.get('wg')) || 128;
const SCAN_WG = 256;
/** Most rigid bodies of the CPU physics world the GPU particles collide with at once (see `setBodyColliders`). */
export const MAX_BODY_COLLIDERS = 16;
const PARAM_BYTES = 192 + 16 + 2 * 16 * MAX_BODY_COLLIDERS; // 12 x vec4 + nx + xs[16] + xv[16]: see Params in shaders/common.wgsl


/** Rest density of a unit-spacing cubic lattice under the poly6 kernel (h = 2, mass = 1). */
function latticeRestDensity(): number {
  const h2 = 4;
  const c = 315 / (64 * Math.PI * 512);
  let sum = 0;
  for (let i = -2; i <= 2; i++)
    for (let j = -2; j <= 2; j++)
      for (let k = -2; k <= 2; k++) {
        const r2 = i * i + j * j + k * k;
        if (r2 < h2) sum += c * (h2 - r2) ** 3;
      }
  return sum;
}

/**
 * GPU particle world. Particles live in two buffers (pos/vel). Every substep first
 * sorts particles into a uniform grid (count -> scan -> scatter), then runs a solver
 * over the cell-sorted arrays so neighbour reads are coherent:
 *   grains: one soft-sphere force + integrate kernel
 *   water : predict -> sort -> K x (lambda, delta) -> velocity update   (PBF)
 * Everything stays on the GPU; the CPU only uploads one small uniform per frame.
 */
export class ParticleWorld {
  readonly pos: GPUBuffer;
  readonly vel: GPUBuffer;
  count = 0;
  settings: SimSettings;

  private params: GPUBuffer;
  private paramData = new ArrayBuffer(PARAM_BYTES);
  private sortedPos: GPUBuffer;
  private sortedPosB: GPUBuffer; // PBF ping-pong partner of sortedPos
  private sortedVel: GPUBuffer;
  private lambda: GPUBuffer;
  private cellRank: GPUBuffer;
  private counts: GPUBuffer;
  private offsets: GPUBuffer;
  private blockSums: GPUBuffer;
  /** Per-particle colour by permanent id (packed, see `packParticleColor`; 0 = the procedural stone / rubble / sand). Read by the solid renderer. */
  readonly colors: GPUBuffer;
  /** Per particle id, who holds it (`world.ownership`): x owner and slot, y part + 1, z slot colour. The renderer turns held cubes with their part (`heldParts`). */
  readonly held: GPUBuffer;
  /** The owners' part transforms (3 x 4 matrices). */
  readonly heldParts: GPUBuffer;
  private numCells: number;
  private restDensity = latticeRestDensity();
  /** Depth the pool would have if it lay flat across the tank (used to float the boat at rest level). */
  get restDepth(): number {
    const spacing = this.settings.material === 'water' ? 1.0 : 0.95;
    return (this.count * spacing ** 3) / ((this.grid[0] - 2) * (this.grid[2] - 2));
  }

  /** Active domain in cells (1 cell = 1 particle diameter). Chosen per particle count in reset(). */
  grid: [number, number, number];

  /** Smallest preset domain that holds `n` particles (keeps the per-cell scan cheap). */
  private gridFor(n: number, spacing: number): [number, number, number] {
    const tiers: [number, number, number][] = [
      [128, 64, 128],
      [192, 96, 192],
      [256, 128, 256],
    ];
    for (const t of tiers) {
      const fits = t[0] <= this.maxGrid[0] && t[1] <= this.maxGrid[1] && t[2] <= this.maxGrid[2];
      if (fits && n * spacing ** 3 <= t[0] * t[1] * t[2] * 0.85) return t;
    }
    return this.maxGrid;
  }

  private pCount!: GPUComputePipeline;
  private pScanBlocks!: GPUComputePipeline;
  private pScanSums!: GPUComputePipeline;
  private pScanAdd!: GPUComputePipeline;
  private pScatter!: GPUComputePipeline;
  private pScatterPbf!: GPUComputePipeline;
  private pScatterSolid!: GPUComputePipeline; // also fills idMap
  private pSim!: GPUComputePipeline;
  private pSimSolid!: GPUComputePipeline;      // sim + bonds
  private pSimMixed!: GPUComputePipeline;      // sim + bonds, solids only, water as buoyancy/drag
  private pClearTop!: GPUComputePipeline;      // water surface height per column (see water_top.wgsl)
  private pRecordTop!: GPUComputePipeline;
  private waterTop!: GPUBuffer;
  private bgClearTop!: GPUBindGroup;
  private bgRecordTop!: GPUBindGroup;
  private pScatterMixed!: GPUComputePipeline;
  private pPredict!: GPUComputePipeline;
  private pLambda!: GPUComputePipeline;
  private pDelta!: GPUComputePipeline;
  private pDeltaLast!: GPUComputePipeline; // also accumulates XSPH viscosity
  private pFinal!: GPUComputePipeline;
  /** Bind groups indexed by which buffer holds the current iterate: 0 = sortedPos, 1 = sortedPosB. */
  private bgLambda!: GPUBindGroup[];
  private bgDelta!: GPUBindGroup[];
  private bgDeltaLast!: GPUBindGroup[];
  private bgFinal!: GPUBindGroup[];
  private xsphAcc: GPUBuffer;
  private bgCount!: GPUBindGroup;
  private bgScanBlocks!: GPUBindGroup;
  private bgScanSums!: GPUBindGroup;
  private bgScanAdd!: GPUBindGroup;
  private bgScatter!: GPUBindGroup;
  private bgScatterPbf!: GPUBindGroup;
  private bgScatterSolid!: GPUBindGroup;
  private bgSim!: GPUBindGroup;
  private bgSimSolid!: GPUBindGroup;
  private bgSimMixed!: GPUBindGroup;
  private bgScatterMixed!: GPUBindGroup;
  /**
   * Particles with id below this are solid (bonded) / debris; the rest are water. Equals count for
   * solid and grain worlds (everything is a solid-style particle) and 0 for pure water.
   */
  solidCount = 0;
  private bgPredict!: GPUBindGroup;
  /** Solid bonds, indexed by permanent particle id: bonds[id * BOND_SLOTS + k] = partner id or BOND_NONE. */
  private bonds: GPUBuffer;
  /** Permanent particle id -> index in the current sorted order (rebuilt by every scatter). */
  private idMap: GPUBuffer;
  /** Sleep counter per solid id: >= SLEEP_FRAMES means asleep (pinned, no contact scan). See sim.wgsl. */
  private sleepBuf: GPUBuffer;
  /** Number of bonds the current solid started with (for "how much broke" stats). */
  initialBonds = 0;
  /** Charge positions along the castle's base (set when a solid is spawned): corner towers and wall centres. */
  blastSpots: [number, number, number][] = [];
  /**
   * Soft-body mode: bonds yield plastically past this strain (0 = off, brittle masonry). Used by the model-drop scene
   * (?scene=model): any model voxelised into a deformable body. See sim.wgsl (bond plasticity).
   */
  plasticYield = 0;
  /** First particle id of the model / of its wheels in the model-drop scene (0 = none); the renderer paints them. */
  vehicleStart = 0;
  wheelStart = 0;
  /** Model-drop scene info for cameras and tests. */
  crash: { x0: number; x1: number; z0: number; z1: number } | null = null;
  /** The crash scene's voxel description (rest positions per id, wheel specs): what soft meshes bind to. */
  crashVox: ReturnType<typeof modelScene> | null = null;
  /** Model-drop scene: the model, scale and origin the soft mesh must use (see VehicleRig / main.ts). */
  dropInfo: { def: import('../modeling/model').ModelDef; scale: number; origin: [number, number, number] } | null = null;
  /** The castle's voxels (id = index) for the castle render mesh; null in other scenes. */
  castleVox: { x: Int32Array; y: Int32Array; z: Int32Array; count: number } | null = null;
  /** GPU buffers a soft (skinned) render mesh reads: id map, positions, velocities, rigid bodies. */
  get softBuffers() {
    return { idMap: this.idMap, pos: this.pos, vel: this.vel, bodies: this.rigid.bodies };
  }
  /** Rigid chunks (detached clusters simulated as single bodies). See physics/rigid.ts. */
  rigid!: RigidChunks;
  private pExplode!: GPUComputePipeline;
  private bgExplode!: GPUBindGroup;
  private blastBuf: GPUBuffer;
  private blastPending = false;

  private pMeter!: GPUComputePipeline;
  private bgMeter!: GPUBindGroup;
  private meterOut: GPUBuffer;
  private meterInfo: GPUBuffer;
  private meterBusy = false;
  private pPick!: GPUComputePipeline;
  private bgPick!: GPUBindGroup;
  private rayBuf: GPUBuffer;
  private pickOut: GPUBuffer;

  /**
   * Destruction meter (GPU reduction, cheap enough to poll a few times a second).
   * bondsAlive counts intact bonds; free is the number of solid particles with no bonds left.
   * Returns null if a previous reading is still in flight.
   */
  async meter(): Promise<{ bondsAlive: number; free: number } | null> {
    if (this.meterBusy || !this.isDestructible || this.solidCount === 0) return null;
    this.meterBusy = true;
    try {
      this.device.queue.writeBuffer(this.meterOut, 0, new Uint32Array(4));
      this.device.queue.writeBuffer(this.meterInfo, 0, new Uint32Array([this.solidCount, 0, 0, 0]));
      const enc = this.device.createCommandEncoder();
      const pass = enc.beginComputePass({ label: 'meter' });
      pass.setPipeline(this.pMeter);
      pass.setBindGroup(0, this.bgMeter);
      pass.dispatchWorkgroups(Math.ceil(this.solidCount / WG));
      pass.end();
      this.device.queue.submit([enc.finish()]);
      const r = new Uint32Array(await readBuffer(this.device, this.meterOut, 16));
      return { bondsAlive: r[0] / 2, free: Math.max(0, r[1] - this.freeIds.length - (this.own?.heldCount ?? 0)) };   // dead (removed) particles have no bonds either: not debris
    } finally {
      this.meterBusy = false;
    }
  }

  /**
   * What does this world-space ray hit first? Uses the particle grid from the last sort, so it
   * works for any material. kind: 'particle' | 'floor' | 'none'. Runs on demand (e.g. on a click).
   */
  async pick(
    origin: [number, number, number],
    dir: [number, number, number],
    maxDist = 1500,
  ): Promise<{ kind: 'particle' | 'floor' | 'none'; point: [number, number, number] }> {
    this.device.queue.writeBuffer(this.rayBuf, 0, new Float32Array([...origin, maxDist, ...dir, 0]));
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass({ label: 'pick' });
    pass.setPipeline(this.pPick);
    pass.setBindGroup(0, this.bgPick);
    pass.dispatchWorkgroups(1);
    pass.end();
    this.device.queue.submit([enc.finish()]);
    const r = new Float32Array(await readBuffer(this.device, this.pickOut, 16));
    return { kind: r[3] === 1 ? 'particle' : r[3] === 2 ? 'floor' : 'none', point: [r[0], r[1], r[2]] };
  }

  /** True for worlds with bonded solids (castle): solid or mixed. */
  get isDestructible(): boolean {
    return this.settings.material === 'solid' || this.settings.material === 'mixed';
  }

  /** Buffers describing the particle grid from the last sort (the crowd reads them for hit tests). */
  get gridBuffers() {
    return { params: this.params, offsets: this.offsets, sortedPos: this.sortedPos, sortedVel: this.sortedVel };
  }

  /** Footprint of the current structure (lattice cells, end exclusive); null if there is none. */
  castleBounds: { minX: number; maxX: number; minZ: number; maxZ: number } | null = null;
  /** Dimensions of the current castle (see structures.ts), null outside solid worlds. */
  castleLayout: import('./structures').Voxels['layout'] | null = null;

  /** Remove all particles (used by model/animation preview scenes that only show crowds). */
  clearParticles() {
    this.own?.reset();
    this.count = 0;
    this.freeIds = [];
    this.idMapStale = true;
    const ec = this.device.createCommandEncoder({ label: 'clearColors' });
    ec.clearBuffer(this.colors);
    this.device.queue.submit([ec.finish()]);
    this.solidCount = 0;
    this.nSolidMixed = 0;
    this.castleBounds = null;
    this.castleLayout = null;
  }

  /** Detonate a charge: severs bonds within `radius` and throws a shock out to 1.5x radius. Runs next frame. */
  explode(x: number, y: number, z: number, radius: number, impulse = 80) {
    this.device.queue.writeBuffer(this.blastBuf, 0, new Float32Array([x, y, z, radius, impulse, 0, 0, 0]));
    this.blastPending = true;
  }

  /**
   * Free every cell within `radius` of a point (their bonds are cut) and give them this velocity (cells/s): a directional push, the
   * single-brick counterpart of `explode`. A radius of about 0.9 frees exactly the one cell around the point; 1.5 to 2.5 knocks out a
   * few. Cells outside the radius are untouched. Runs next frame; one blast or knock per frame (the last call wins).
   */
  knock(x: number, y: number, z: number, radius: number, velocity: [number, number, number]) {
    this.device.queue.writeBuffer(this.blastBuf, 0, new Float32Array([x, y, z, radius, velocity[0], velocity[1], velocity[2], 1]));
    this.blastPending = true;
  }

  /**
   * Push the single brick (cell) a ray hits: picks along the ray, then knocks the cell just inside the surface away along the ray at
   * `speed` cells/s (with a little lift). Returns what the ray hit, so callers can tell a miss.
   */
  async pushBrick(origin: [number, number, number], dir: [number, number, number], speed = 12) {
    const hit = await this.pick(origin, dir);
    if (hit.kind === 'particle') {
      const p = hit.point;
      this.knock(p[0] + dir[0] * 0.5, p[1] + dir[1] * 0.5, p[2] + dir[2] * 0.5, 0.9, [dir[0] * speed, dir[1] * speed + speed * 0.3, dir[2] * speed]);
    }
    return hit;
  }

  private constructor(
    private device: GPUDevice,
    readonly maxGrid: [number, number, number],
    readonly capacity: number,
    material: Material,
  ) {
    this.settings = settingsFor(material);
    this.grid = maxGrid;
    // The sparse grid (the default for solid worlds) needs regions * 64 cell counters PLUS regions hash keys in the same buffers, with regions the power of two at or above capacity / 32:
    // above 262 144 particles that is 16 384 * 65 cells, more than the default 128 x 64 x 128 grid volume (the old size was 64 KB short: a GPU error every frame).
    let sparseRegions = 256;
    while (sparseRegions < capacity / 32) sparseRegions *= 2;
    const maxCells = Math.max(maxGrid[0] * maxGrid[1] * maxGrid[2], sparseRegions * 65);
    this.numCells = maxCells;
    const S = GPUBufferUsage.STORAGE;
    const mk = (size: number, extra = 0, label = '') =>
      device.createBuffer({ size, usage: S | extra, label });
    const vec4s = capacity * 16;
    this.pos = mk(vec4s, GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'pos');
    this.vel = mk(vec4s, GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'vel');
    this.sortedPos = mk(vec4s, GPUBufferUsage.COPY_SRC, 'sortedPos');
    this.sortedPosB = mk(vec4s, 0, 'sortedPosB');
    this.sortedVel = mk(vec4s, GPUBufferUsage.COPY_SRC, 'sortedVel');
    this.lambda = mk(capacity * 4, 0, 'lambda');
    this.xsphAcc = mk(vec4s, 0, 'xsphAcc');
    this.idMap = mk(capacity * 4, 0, 'idMap');
    this.colors = mk(capacity * 4, GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'colors');
    this.held = mk(capacity * 16, GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'held');
    this.heldParts = device.createBuffer({ size: MAX_TOTAL_PARTS * 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'heldParts' });
    this.sleepBuf = mk(Math.min(capacity, BOND_MAX_PARTICLES) * 4, GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'sleep');
    this.rayBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'ray' });
    this.pickOut = mk(16, GPUBufferUsage.COPY_SRC, 'pickOut');
    this.meterOut = mk(16, GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST, 'meterOut');
    this.meterInfo = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'meterInfo' });
    this.blastBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'blast' });
    this.bonds = mk(Math.min(capacity, BOND_MAX_PARTICLES) * BOND_SLOTS * 4, GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, 'bonds');
    this.cellRank = mk(capacity * 8, 0, 'cellRank');
    this.counts = mk(maxCells * 4, GPUBufferUsage.COPY_DST, 'counts');
    this.offsets = mk(maxCells * 4, GPUBufferUsage.COPY_DST, 'offsets'); // COPY_DST: the sparse grid clears its key table here
    this.blockSums = mk(Math.ceil(maxCells / SCAN_WG) * 4, 0, 'blockSums');
    this.params = device.createBuffer({
      size: PARAM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      label: 'params',
    });
  }

  static async create(
    device: GPUDevice,
    grid: [number, number, number],
    capacity: number,
    material: Material = 'grains',
  ) {
    const w = new ParticleWorld(device, grid, capacity, material);
    await w.buildPipelines();
    return w;
  }

  /** Switch solver. Call reset() afterwards (spawn spacing and defaults differ). */
  /**
   * Grid mode (Params.wrap.x in common.wgsl): 0 = walled box (water, grains, flood), 1 = torus (hash = coordinates wrapped
   * modulo the grid dims; ?grid=torus), 2 = SPARSE (default for solid worlds): a hash table of occupied 4-cell bricks whose
   * size follows the particle count, not the world. Both unbounded modes let debris fly anywhere.
   */
  get gridMode(): 0 | 1 | 2 {
    if (this.settings.material !== 'solid') return 0;
    return params.get('grid') === 'torus' ? 1 : 2;
  }
  get unbounded(): boolean { return this.gridMode !== 0; }
  /** Regions of the sparse grid table (power of two, ~N/32); each region = 64 sub-cells (4x4x4 cells). */
  private sparseSlots = 1024;

  setMaterial(material: Material) {
    this.settings = settingsFor(material);
  }

  /** The terrain heights on the GPU, shared with crowds and rigid chunks (flat floor until `setTerrain`). */
  terrainGpu!: TerrainGpu;

  /**
   * Make solids, debris and grains collide with a terrain instead of the flat floor y = 0 (water inside a walled box keeps its flat floor).
   * Returns true when the GPU buffer was re-allocated, in which case the bind groups here were rebuilt (crowds must rebuild theirs).
   * `engine.useTerrain` does all of this for you. @experimental
   */
  setTerrain(t: Terrain | null): boolean {
    const replaced = this.terrainGpu.set(t);
    if (replaced) { this.makeSimBindGroups(); this.rigid.rebuildBindGroups(); }
    return replaced;
  }

  /**
   * The particle buffers, for your own compute or draw passes (`engine.onCompute`, `renderer.customDraws`). The layouts are part of the API:
   *
   * - `pos`: `array<vec4<f32>>`, `xyz` position in cells, **`w` = the particle's permanent ID as raw bits** (`bitcast<u32>(p.w)`; every writer must keep it).
   * - `vel`: `array<vec4<f32>>`, `xyz` velocity (cells/s), `w` = state: 0 loose grain, 1 free debris, 1..2 bonded (1 + unbroken bonds / 18), >= 3 rigid-chunk member,
   *   -2 removed, -3 held and solid, -4 held and pass-through. Only move particles with `0 <= w <= 1` (loose); the others belong to someone.
   * - Both are RE-SORTED every substep: the index is not the id. Everything below is indexed by ID.
   * - `bonds`: `array<u32>`, 18 per id (partner id in the low 20 bits, `0xffffffff` = none). `sleep`: `array<u32>`, calm counter per id (set 0 to wake a particle you push).
   * - `colors`: `array<u32>` per id, bytes R, G, B, A (A = 0: procedural; else 1 + 254 x ambient occlusion).
   * - `count` particles are in use (`array` length is the capacity). @experimental
   */
  gpuBuffers(): { pos: GPUBuffer; vel: GPUBuffer; bonds: GPUBuffer; sleep: GPUBuffer; colors: GPUBuffer; count: number; capacity: number } {
    return { pos: this.pos, vel: this.vel, bonds: this.bonds, sleep: this.sleepBuf, colors: this.colors, count: this.count, capacity: this.capacity };
  }

  private own: ParticleOwnership | null = null;
  /**
   * PARTICLE OWNERSHIP: claim loose blocks into bodies and blueprints, move them on the GPU, hand them over and let them go (see `ParticleOwnership`). Made on first use;
   * solid worlds only (`initEmptySolid`). @experimental
   */
  get ownership(): ParticleOwnership {
    if (this.settings.material !== 'solid') throw new Error(`world.ownership works in a solid world (this one is '${this.settings.material}'): create the engine with the default material and call world.initEmptySolid()`);
    if (!this.own) {
      const world = this;
      this.own = new ParticleOwnership({
        device: this.device, capacity: this.capacity,
        get count() { return world.count; },
        buffers: () => ({ pos: this.pos, vel: this.vel, bonds: this.bonds, sleep: this.sleepBuf, colors: this.colors, held: this.held, parts: this.heldParts }),
      });
    }
    return this.own;
  }
  /** Seconds of simulated time in the current frame (all substeps), for the ownership pass. */
  private frameDt = 1 / 60;

  private queryPipe: GPUComputePipeline | null = null;
  /**
   * The particles inside a box (world cells, `min` included, `max` not): their ids and positions (4 numbers each: x, y, z, unused). `solid: true` keeps only solid, settled matter
   * (bonded blocks, rubble at rest, held blocks of solid owners). `total` is how many there are; at most `max` (default 65 536) are returned. A GPU pass plus a read-back:
   * a few times a second, not every frame. @experimental
   */
  async queryBox(min: [number, number, number], max: [number, number, number], o: { solid?: boolean; max?: number } = {}): Promise<{ total: number; ids: Uint32Array; positions: Float32Array }> {
    const limit = Math.max(1, Math.min(o.max ?? 65_536, this.capacity)), d = this.device;
    if (this.count === 0) return { total: 0, ids: new Uint32Array(0), positions: new Float32Array(0) };
    this.queryPipe ??= d.createComputePipeline({ label: 'query', layout: 'auto', compute: { module: d.createShaderModule({ label: 'query', code: particleQueryWgsl.replaceAll('@workgroup_size(64)', `@workgroup_size(${WG})`) }), entryPoint: 'main' } });
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const u = d.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const found = d.createBuffer({ size: limit * 16, usage: S });
    const total = d.createBuffer({ size: 16, usage: S });
    const data = new ArrayBuffer(48);
    new Float32Array(data).set([...min, o.solid ? 1 : 0, ...max, 0]);
    new Uint32Array(data).set([this.count, limit, 0, 0], 8);
    d.queue.writeBuffer(u, 0, data);
    const enc = d.createCommandEncoder({ label: 'query' });
    const pass = enc.beginComputePass();
    pass.setPipeline(this.queryPipe);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.queryPipe.getBindGroupLayout(0), entries: [u, this.pos, this.vel, found, total].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(Math.ceil(this.count / WG));
    pass.end();
    d.queue.submit([enc.finish()]);
    const [t, f] = await readBuffers(d, [[total, 16], [found, limit * 16]]);
    u.destroy(); found.destroy(); total.destroy();
    const all = new Uint32Array(t)[0], n = Math.min(all, limit);
    return { total: all, ids: Uint32Array.from({ length: n }, (_, i) => new Uint32Array(f)[i * 4 + 3]), positions: new Float32Array(f, 0, n * 4) };
  }

  /**
   * Fill an `OccupancyGrid` with the cells that hold solid particle matter now: what a CPU character or camera needs to stand on and collide with blocks that have moved
   * (`grid.get(x, y, z)`). Replaces the grid's contents; answers a frame or two later. @experimental
   */
  async readSolids(grid: OccupancyGrid): Promise<void> {
    const [sx, sy, sz] = grid.size, [ox, oy, oz] = grid.origin;
    const r = await this.queryBox([ox, oy, oz], [ox + sx, oy + sy, oz + sz], { solid: true, max: this.capacity });
    grid.clear();
    for (let i = 0; i < r.ids.length; i++) grid.set(r.positions[i * 4], r.positions[i * 4 + 1], r.positions[i * 4 + 2]);
  }

  /** Static blocks on the GPU (`setOccupancy`). */
  occupancyGpu!: OccupancyGpu;

  /**
   * Make solids, debris and grains collide with a grid of static unit blocks (`OccupancyGrid`) as well as the ground: blocks knocked out from under a wall or roof land on real
   * blocks, in caves and on floors, not only on the heightfield. Pass null to remove it. The grid covers a window of the world (`grid.origin`, `grid.size`); update it with
   * `grid.set` / `grid.fillBox` and `grid.flush()` whenever the blocks change. Rigid chunks (clusters promoted to rigid bodies) still use only the ground. @experimental
   */
  setOccupancy(g: OccupancyGrid | null) {
    const replaced = this.occupancyGpu.set(g);
    if (replaced) this.makeSimBindGroups();
  }

  private makeSimBindGroups() {
    const bg = (p: GPUComputePipeline, bufs: GPUBuffer[]) =>
      this.device.createBindGroup({
        layout: p.getBindGroupLayout(0),
        entries: [
          ...[this.params, ...bufs, this.terrainGpu.uniform].map((buffer, binding) => ({ binding, resource: { buffer } })),
          { binding: 10, resource: this.terrainGpu.view },
          { binding: 11, resource: { buffer: this.waterTop } },
          { binding: 12, resource: { buffer: this.occupancyGpu.uniform } },
          { binding: 13, resource: this.occupancyGpu.view },
        ],
      });
    const simBufs = [this.sortedPos, this.sortedVel, this.offsets, this.pos, this.vel, this.bonds, this.idMap, this.sleepBuf];
    this.bgSim = bg(this.pSim, simBufs);
    this.bgSimSolid = bg(this.pSimSolid, simBufs);
    this.bgSimMixed = bg(this.pSimMixed, simBufs);
    this.bgClearTop = this.device.createBindGroup({ layout: this.pClearTop.getBindGroupLayout(0), entries: [{ binding: 2, resource: { buffer: this.waterTop } }] });
    this.bgRecordTop = this.device.createBindGroup({
      layout: this.pRecordTop.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.params } }, { binding: 1, resource: { buffer: this.sortedPos } }, { binding: 2, resource: { buffer: this.waterTop } }],
    });
  }

  private async buildPipelines() {
    this.terrainGpu = new TerrainGpu(this.device);
    this.occupancyGpu = new OccupancyGpu(this.device);
    this.waterTop = this.device.createBuffer({ size: 4096 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'waterTop' });
    const mkPipe = (
      code: string,
      entryPoint: string,
      label: string,
      opts: { pbf?: boolean; constants?: Record<string, number> } = {},
    ) =>
      this.device.createComputePipelineAsync({
        label,
        layout: 'auto',
        compute: {
          module: this.device.createShaderModule({
            label,
            code: (commonWgsl + '\n' + boatWgsl + '\n' + (opts.pbf ? pbfCommonWgsl + '\n' : '') + code).replaceAll(
              '@workgroup_size(64)',
              `@workgroup_size(${WG})`,
            ),
          }),
          entryPoint,
          constants: { ...opts.constants, ...(params.get('noboat') === '1' ? { BOAT_ENABLED: 0 } : {}) },
        },
      });
    [
      this.pCount, this.pScanBlocks, this.pScanSums, this.pScanAdd, this.pScatter, this.pScatterPbf,
      this.pScatterSolid, this.pScatterMixed, this.pSim, this.pSimSolid, this.pSimMixed, this.pPredict, this.pLambda, this.pDelta,
      this.pDeltaLast, this.pFinal, this.pClearTop, this.pRecordTop,
    ] = await Promise.all([
      mkPipe(countWgsl, 'main', 'count'),
      mkPipe(scanWgsl, 'scanBlocks', 'scanBlocks'),
      mkPipe(scanSumsWgsl, 'main', 'scanSums'),
      mkPipe(scanAddWgsl, 'main', 'scanAdd'),
      mkPipe(scatterWgsl, 'main', 'scatter'),
      mkPipe(scatterWgsl, 'main', 'scatterPbf', { constants: { PBF: 1 } }),
      mkPipe(scatterWgsl, 'main', 'scatterSolid', { constants: { IDMAP: 1 } }),
      mkPipe(scatterWgsl, 'main', 'scatterMixed', { constants: { PBF: 1, IDMAP: 1, MIXED: 1 } }),
      mkPipe(neighboursWgsl + '\n' + TERRAIN_WGSL_9 + '\n' + simWgsl, 'main', 'sim'),
      mkPipe(neighboursWgsl + '\n' + TERRAIN_WGSL_9 + '\n' + simWgsl, 'main', 'simSolid', { constants: { BONDS: 1, SLEEP: params.get('sleep') === '0' ? 0 : 1 } }),
      mkPipe(neighboursWgsl + '\n' + TERRAIN_WGSL_9 + '\n' + simWgsl, 'main', 'simMixed', { constants: { BONDS: 1, MIXED: 1 } }),
      mkPipe(pbfPredictWgsl, 'main', 'pbfPredict'),
      mkPipe(pbfLambdaWgsl, 'main', 'pbfLambda', { pbf: true }),
      mkPipe(pbfDeltaWgsl, 'main', 'pbfDelta', { pbf: true }),
      mkPipe(pbfDeltaWgsl, 'main', 'pbfDeltaLast', { pbf: true, constants: { LAST: 1 } }),
      mkPipe(pbfFinalWgsl, 'main', 'pbfFinal', { pbf: true }),
      mkPipe(waterTopWgsl, 'clearTop', 'waterTopClear'),
      mkPipe(waterTopWgsl, 'recordTop', 'waterTopRecord'),
    ]);

    const bg = (p: GPUComputePipeline, bufs: GPUBuffer[]) =>
      this.device.createBindGroup({
        layout: p.getBindGroupLayout(0),
        entries: [this.params, ...bufs].map((buffer, binding) => ({ binding, resource: { buffer } })),
      });
    const A = this.sortedPos;
    const B = this.sortedPosB;
    this.bgCount = bg(this.pCount, [this.pos, this.counts, this.cellRank, this.offsets]);
    this.bgScanBlocks = bg(this.pScanBlocks, [this.counts, this.offsets, this.blockSums]);
    this.bgScanSums = bg(this.pScanSums, [this.blockSums]);
    this.bgScanAdd = bg(this.pScanAdd, [this.offsets, this.blockSums]);
    const scatterBufs = [this.pos, this.vel, this.cellRank, this.offsets, A, this.sortedVel, this.idMap];
    this.bgScatter = bg(this.pScatter, scatterBufs);
    this.bgScatterPbf = bg(this.pScatterPbf, scatterBufs);
    this.bgScatterSolid = bg(this.pScatterSolid, scatterBufs);
    this.bgScatterMixed = bg(this.pScatterMixed, scatterBufs);
    this.makeSimBindGroups();
    this.pExplode = await mkPipe(explodeWgsl, 'main', 'explode');
    this.rigid = new RigidChunks({
      device: this.device, maxIds: Math.min(this.capacity, BOND_MAX_PARTICLES), wg: WG, params: this.params,
      sortedPos: A, sortedVel: this.sortedVel, offsets: this.offsets, pos: this.pos, vel: this.vel,
      idMap: this.idMap, bonds: this.bonds, sleepBuf: this.sleepBuf, terrain: this.terrainGpu,
    });
    await this.rigid.build();
    this.bgExplode = bg(this.pExplode, [this.blastBuf, this.pos, this.vel, this.bonds, this.rigid.bodies, this.rigid.acc]);
    this.pMeter = await mkPipe(meterWgsl, 'main', 'meter');
    // The meter has its own uniform and does not use the shared params (binding 0), so build its group by hand.
    this.bgMeter = this.device.createBindGroup({
      layout: this.pMeter.getBindGroupLayout(0),
      entries: [this.bonds, this.meterOut, this.meterInfo].map((buffer, i) => ({ binding: i + 1, resource: { buffer } })),
    });
    this.pPick = await mkPipe(neighboursWgsl + '\n' + pickWgsl, 'main', 'pick');
    this.bgPick = bg(this.pPick, [this.rayBuf, this.offsets, A, this.pickOut]);
    this.bgPredict = bg(this.pPredict, [this.pos, this.vel]);
    this.bgLambda = [A, B].map((cur) => bg(this.pLambda, [cur, this.offsets, this.lambda]));
    const deltaBg = (p: GPUComputePipeline) => [
      bg(p, [A, this.lambda, this.offsets, B, this.sortedVel, this.xsphAcc]),
      bg(p, [B, this.lambda, this.offsets, A, this.sortedVel, this.xsphAcc]),
    ];
    this.bgDelta = deltaBg(this.pDelta);
    this.bgDeltaLast = deltaBg(this.pDeltaLast);
    this.bgFinal = [A, B].map((cur) =>
      bg(this.pFinal, [cur, this.sortedVel, this.xsphAcc, this.pos, this.vel]),
    );
  }

  /** Spawn the initial state for the current material (dam-break block, or a bonded castle for solids). */
  reset(n: number) {
    const m = this.settings.material;
    this.rigid?.reset();
    if (m === 'solid') this.resetSolid(n);
    else if (m === 'mixed') this.resetMixed(n);
    else this.resetFluid(n);
    // Which particle ids use the solid-style path (renderer + water kernels read this).
    if (m === 'water') this.solidCount = 0;
    else if (m === 'mixed') this.solidCount = this.nSolidMixed;
    else this.solidCount = this.count;
  }

  /** Number of solid particles in the current mixed world (ids below this are solid, the rest water). */
  private nSolidMixed = 0;

  /** Which scene a `'mixed'` world builds on `reset()`: the walled castle in a pool of water (default) or an arch dam with a village below (`'dam'`, see `damScene`). */
  mixedScene: 'castle' | 'dam' = 'castle';
  /** Options of the `'dam'` scene: `pinned: false` removes the anchored foundation (the dam can then slide), `thickness: [foot, crest]` in cells (default [12, 5]). Set before `reset()`. */
  damOptions: { pinned?: boolean; thickness?: [number, number] } = {};

  /** A castle with a dry courtyard, standing in a pool of water (total ~n particles). */
  private resetMixed(n: number) {
    this.resetSolid(n, true);
  }

  /**
   * Build a bonded castle of ~n voxels: one particle per lattice cell, tied to its lattice neighbours.
   * With withWater, n is the TOTAL: ~55% castle, the rest water filling the ground around it.
   */
  private resetSolid(n: number, withWater = false) {
    // Sparse grid: the grid dims only bound where the castle is BUILT (the simulation is unbounded), so big castles get a bigger site.
    const big = this.gridMode === 2 && !withWater && n > 260_000 && this.maxGrid[0] >= 192;
    this.grid = big ? [192, 96, 192] : this.maxGrid[0] >= 128 ? [128, 64, 128] : this.maxGrid;
    this.numCells = this.grid[0] * this.grid[1] * this.grid[2];
    // Soft-body scene: model (any registered unit voxelised into a deformable body: ?scene=model&unit=legionary&scale=3).
    const isDrop = params.get('scene') === 'model' && !withWater;
    const isCrash = isDrop;
    const dropUnit = UNITS.find((u) => u.id === (params.get('unit') ?? 'legionary')) ?? UNITS[0];
    const crashVox = isDrop ? modelScene(dropUnit.model, Number(params.get('scale')) || 4) : null;
    this.dropInfo = isDrop && crashVox && 'origin' in crashVox ? { def: dropUnit.model, scale: Number(params.get('scale')) || 4, origin: (crashVox as { origin: [number, number, number] }).origin } : null;
    const vox = crashVox ?? (withWater && this.mixedScene === 'dam' ? damScene(this.grid, this.damOptions) : null) ?? castle(withWater ? Math.round(n * 0.55) : n, this.grid, Math.min(this.capacity, BOND_MAX_PARTICLES));
    const count = vox.count; // solid particles
    this.plasticYield = isCrash ? Number(params.get('yield')) || 0.04 : 0;
    this.vehicleStart = crashVox ? crashVox.barrier : 0;
    this.wheelStart = crashVox ? crashVox.barrier + crashVox.body : 0;
    this.crash = crashVox ? crashVox.vehicle : null;
    this.crashVox = crashVox;
    if (isCrash) {
      if (params.has('fric')) this.settings.friction = Number(params.get('fric'));   // ground friction coefficient mu (default 0.75)
      this.settings.breakStretch = Number(params.get('bs')) || 1.7;  // measured against the NOMINAL length (see sim.wgsl)
    }
    this.rigid.enabled = this.rigid.urlEnabled && !isCrash;
    // Drive mode: every wheel is its own group, never bonded to the chassis (they are joined by suspension instead).
    let groupOf: Int16Array | null = null;
    if (crashVox && isDrop) {
      groupOf = new Int16Array(count);                      // the plinth never bonds to the model standing on it
      for (let i = 0; i < crashVox.barrier; i++) groupOf[i] = 1;
    }
    if (!withWater && this.gridMode === 2) {
      // Sparse grid: table sized by particle count (regions ~ N/32), independent of the world.
      let regions = 256;
      while (regions < count / 32) regions *= 2;
      this.sparseSlots = regions;
      this.numCells = regions * 64;
    }
    let total = count;

    const index = new Map<number, number>();
    for (let i = 0; i < count; i++) index.set((vox.x[i] * 256 + vox.y[i]) * 256 + vox.z[i], i);

    // Water: whole lattice layers from the floor up, skipping the castle and its courtyard.
    let water: number[] = [];
    if (withWater && vox.water) {
      water = vox.water.length / 3 > this.capacity - count ? vox.water.slice(0, (this.capacity - count) * 3) : vox.water;
      total = count + water.length / 3;
    } else if (withWater) {
      const want = Math.min(n, this.capacity) - count;
      const [gx, , gz] = this.grid;
      const inn = vox.inner;
      for (let y = 0; y < this.grid[1] - 2 && water.length / 3 < want; y++) {
        for (let x = 0; x < gx; x++) {
          for (let z = 0; z < gz; z++) {
            if (index.has((x * 256 + y) * 256 + z)) continue;
            if (x >= inn.x0 && x < inn.x1 && z >= inn.z0 && z < inn.z1) continue;
            water.push(x, y, z);
          }
        }
      }
      total = Math.min(this.capacity, count + water.length / 3);
    }
    this.count = total;
    this.nSolidMixed = withWater ? count : 0;

    const data = new Float32Array(total * 4);
    const ids = new Uint32Array(data.buffer);
    const bonds = new Uint32Array(count * BOND_SLOTS).fill(BOND_NONE);
    for (let k = 0; k < total - count; k++) {
      const i = count + k;
      data[i * 4] = water[k * 3] + 0.5;
      data[i * 4 + 1] = water[k * 3 + 1] + 0.5;
      data[i * 4 + 2] = water[k * 3 + 2] + 0.5;
      ids[i * 4 + 3] = i;
    }
    let nBonds = 0;
    for (let i = 0; i < count; i++) {
      const x = vox.x[i], y = vox.y[i], z = vox.z[i];
      data[i * 4] = x + 0.5;
      data[i * 4 + 1] = y + 0.5;
      data[i * 4 + 2] = z + 0.5;
      ids[i * 4 + 3] = i; // permanent id, stored as raw bits in pos.w
      for (let k = 0; k < BOND_SLOTS; k++) {
        const o = BOND_OFFSETS[k];
        const j = index.get(((x + o[0]) * 256 + (y + o[1])) * 256 + (z + o[2]));
        if (j !== undefined && (!groupOf || groupOf[i] === groupOf[j])) { bonds[i * BOND_SLOTS + k] = j; nBonds++; }
      }
    }
    this.initialBonds = nBonds / 2; // every bond is stored at both ends

    // Charge positions at the base of the structure: four corner towers, then four wall centres.
    let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
    for (let i = 0; i < count; i++) {
      minX = Math.min(minX, vox.x[i]); maxX = Math.max(maxX, vox.x[i]);
      minZ = Math.min(minZ, vox.z[i]); maxZ = Math.max(maxZ, vox.z[i]);
    }
    const mx = (minX + maxX) / 2, mz = (minZ + maxZ) / 2;
    this.castleLayout = isCrash ? null : vox.layout;
    this.castleVox = isCrash || withWater ? null : { x: vox.x, y: vox.y, z: vox.z, count: vox.count };
    this.castleBounds = { minX, maxX: maxX + 1, minZ, maxZ: maxZ + 1 };
    this.blastSpots = [
      [minX + 4, 3, minZ + 4], [maxX - 4, 3, minZ + 4], [maxX - 4, 3, maxZ - 4], [minX + 4, 3, maxZ - 4],
      [mx, 3, minZ + 2], [maxX - 2, 3, mz], [mx, 3, maxZ - 2], [minX + 2, 3, mz],
    ];
    this.device.queue.writeBuffer(this.pos, 0, data);
    const vel0 = new Float32Array(total * 4);
    if (crashVox) {                                              // launch the truck at the barrier
      const speed = params.has('cv') ? Number(params.get('cv')) : 0;
      for (let i = crashVox.barrier; i < count; i++) vel0[i * 4 + 2] = speed;
    }
    this.device.queue.writeBuffer(this.vel, 0, vel0);
    this.device.queue.writeBuffer(this.bonds, 0, bonds);
    // Pure solid world: the castle starts asleep (rigid, no sag). Mixed worlds keep everything awake (buoyancy).
    const sleep0 = new Uint32Array(count).fill(withWater ? 0 : SLEEP_FRAMES);
    if (withWater && vox.pinned) for (let i = 0; i < count; i++) if (vox.pinned[i]) sleep0[i] = 0xffffffff;   // pinned foundation (see sim.wgsl)
    if (crashVox && !isDrop) sleep0.fill(0, crashVox.barrier);    // the barrier starts asleep (static); the truck is awake (a dropped model starts asleep too: a statue until hit)
    this.device.queue.writeBuffer(this.sleepBuf, 0, sleep0);
  }

  /**
   * Read back bond statistics (debug/validation; slow). `alive` bonds are counted per particle end,
   * so alive/2 is the number of intact bonds.
   */
  /** Look for detached chunks and promote them to rigid bodies (call a few times a second in solid worlds). */
  async promoteChunks() {
    if (this.settings.material !== 'solid') return null;
    return this.rigid.scan(this.count, this.count);
  }

  /** Prepare an EMPTY unbounded solid world for runtime spawning (`addBody`): sizes the sparse grid for up to `maxParticles`. */
  initEmptySolid(maxParticles: number) {
    this.clearParticles();
    this.rigid.reset();
    this.rigid.enabled = false;
    this.plasticYield = 0;
    this.vehicleStart = 0;
    this.wheelStart = 0;
    this.crashVox = null;
    this.castleVox = null;
    this.initialBonds = 0;
    this.pendingBodies = [];
    let regions = 256;
    while (regions < Math.min(maxParticles, this.capacity) / 32) regions *= 2;   // never more than the buffers were sized for
    this.sparseSlots = regions;
    this.numCells = regions * 64;
  }

  /**
   * Add a bonded body (integer lattice cells, any coordinates) to the running world: positions, bonds between neighbouring
   * cells, sleep state, colour and initial velocity are uploaded and the particle count grows. Returns the new particle ids
   * (`ids`; `first` .. `first + count - 1` unless `reuse` filled free ids), or null when the world is full. Combine with `queuePromotion` to make it a rigid body.
   *
   * `opts.color`: a colour for the particles (see `packParticleColor`): one value for all (`0xff8800` or a packed colour), an array with one packed colour per cell, or a function of the
   * cell `(x, y, z, i) => hex | packed`. Without it they use the procedural stone / rubble / sand look.
   * `opts.reuse`: first fill the ids freed by `remove` (the new particles then do NOT have consecutive ids: use `ids`), so a world that adds and removes blocks does not run out of ids.
   */
  addBody(
    vox: { x: Int32Array; y: Int32Array; z: Int32Array; count: number },
    opts: { asleep?: boolean; vel?: (x: number, y: number, z: number) => [number, number, number]; color?: number | ArrayLike<number> | ((x: number, y: number, z: number, i: number) => number); reuse?: boolean } = {},
  ): { first: number; count: number; ids: Uint32Array } | null {
    const n = vox.count;
    const limit = Math.min(this.capacity, BOND_MAX_PARTICLES);
    const nReuse = opts.reuse ? Math.min(this.freeIds.length, n) : 0;
    const first = this.count;
    if (n === 0 || first + (n - nReuse) > limit) {
      if (n > 0) warnOnce('particles-full', `addBody did nothing: ${n} particles do not fit (room for ${limit}, ${first} used). Raise maxParticles in Engine.create${limit <= 64 ? ' (particles: false gives a world with room for only 64)' : ''}.`);
      return null;
    }
    if (nReuse > 0) this.syncIdMap();
    const idList = new Uint32Array(n);
    for (let i = 0; i < n; i++) idList[i] = i < nReuse ? this.freeIds[this.freeIds.length - 1 - i] : first + (i - nReuse);
    const data = new Float32Array(n * 4);
    const dataIds = new Uint32Array(data.buffer);
    const vel = new Float32Array(n * 4);
    const key = (x: number, y: number, z: number) => ((x + 4096) * 8192 + (y + 4096)) * 8192 + (z + 4096);
    const index = new Map<number, number>();
    const colors = new Uint32Array(n);
    const c = opts.color;
    for (let i = 0; i < n; i++) {
      data[i * 4] = vox.x[i] + 0.5; data[i * 4 + 1] = vox.y[i] + 0.5; data[i * 4 + 2] = vox.z[i] + 0.5;
      dataIds[i * 4 + 3] = idList[i];
      index.set(key(vox.x[i], vox.y[i], vox.z[i]), i);
      if (opts.vel) { const v = opts.vel(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]); vel[i * 4] = v[0]; vel[i * 4 + 1] = v[1]; vel[i * 4 + 2] = v[2]; }
      if (c !== undefined) {
        const v = typeof c === 'number' ? c : typeof c === 'function' ? c(vox.x[i], vox.y[i], vox.z[i], i) : c[i];
        colors[i] = v <= 0xffffff ? packParticleColor(v) : v >>> 0;
      }
    }
    const bonds = new Uint32Array(n * BOND_SLOTS).fill(BOND_NONE);
    let nBonds = 0;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < BOND_SLOTS; k++) {
        const o = BOND_OFFSETS[k];
        const j = index.get(key(vox.x[i] + o[0], vox.y[i] + o[1], vox.z[i] + o[2]));
        if (j !== undefined) { bonds[i * BOND_SLOTS + k] = idList[j]; nBonds++; }
      }
    }
    const q = this.device.queue;
    const sleepV = opts.asleep ? SLEEP_FRAMES : 0;
    const nApp = n - nReuse;
    if (nApp > 0) {
      q.writeBuffer(this.pos, first * 16, data, nReuse * 4, nApp * 4);
      q.writeBuffer(this.vel, first * 16, vel, nReuse * 4, nApp * 4);
      q.writeBuffer(this.bonds, first * BOND_SLOTS * 4, bonds, nReuse * BOND_SLOTS, nApp * BOND_SLOTS);
      q.writeBuffer(this.sleepBuf, first * 4, new Uint32Array(nApp).fill(sleepV));
      q.writeBuffer(this.colors, first * 4, colors, nReuse, nApp);
      this.idMapStale = true;
    }
    if (nReuse > 0) {
      // the reused ids are DEAD slots: a kernel writes the new particles into them (the CPU does not know where in `pos` they live)
      const stride = 32, st = new Uint32Array(nReuse * stride), stf = new Float32Array(st.buffer);
      for (let k = 0; k < nReuse; k++) {
        const b = k * stride;
        st[b] = idList[k];
        for (let e = 0; e < 4; e++) { stf[b + 1 + e] = data[k * 4 + e]; stf[b + 5 + e] = vel[k * 4 + e]; }
        st[b + 4] = dataIds[k * 4 + 3];
        st[b + 9] = colors[k]; st[b + 10] = sleepV;
        for (let sl = 0; sl < BOND_SLOTS; sl++) st[b + 11 + sl] = bonds[k * BOND_SLOTS + sl];
      }
      this.freeIds.length -= nReuse;
      this.runEdit('place', st, nReuse);
    }
    this.count += nApp;
    this.solidCount = this.count;
    this.initialBonds += nBonds / 2;
    return { first: nReuse > 0 ? idList[0] : first, count: n, ids: idList };
  }

  // ---------------------------------------------------------------------------------------------------------------- removing and recolouring particles
  /** Ids freed by `remove` that `addBody(..., { reuse: true })` fills first. */
  private freeIds: number[] = [];
  /** True while the id map (id -> index in `pos`) may not match `pos` (particles were added or the world was reset since the last sort). */
  private idMapStale = true;
  private editBGL: GPUBindGroupLayout | null = null;
  private pEdit: { removeA: GPUComputePipeline; removeB: GPUComputePipeline; place: GPUComputePipeline } | null = null;

  /** Particles that are alive: `count` minus the dead ones waiting for reuse. */
  get liveCount(): number { return this.count - this.freeIds.length; }
  /** How many removed particles' ids are waiting for `addBody(..., { reuse: true })`. */
  get freeCount(): number { return this.freeIds.length; }

  /** Sort once so the id map matches `pos`, and bring `pos` / `vel` into the sorted order (what the frame loop does anyway, needed when particles were just added). */
  private syncIdMap() {
    if (!this.idMapStale || this.count === 0) { this.idMapStale = false; return; }
    const groups = Math.ceil(this.count / WG), cellGroups = Math.ceil(this.numCells / SCAN_WG);
    const e1 = this.device.createCommandEncoder({ label: 'syncIdMap' });
    this.encodeSort(e1, undefined, -1, groups, cellGroups);
    e1.copyBufferToBuffer(this.sortedPos, 0, this.pos, 0, this.count * 16);
    e1.copyBufferToBuffer(this.sortedVel, 0, this.vel, 0, this.count * 16);
    this.device.queue.submit([e1.finish()]);
    this.idMapStale = false;
  }

  private editPipelines() {
    if (this.pEdit) return this.pEdit;
    const mod = this.device.createShaderModule({ label: 'particleEdit', code: particleEditWgsl.replaceAll('@workgroup_size(64)', `@workgroup_size(${WG})`) });
    // one explicit layout for all three entry points (each uses a different subset of the bindings, which 'auto' layouts would not share)
    const C = GPUShaderStage.COMPUTE;
    this.editBGL = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: C, buffer: { type: 'uniform' } },
        { binding: 1, visibility: C, buffer: { type: 'storage' } }, { binding: 2, visibility: C, buffer: { type: 'storage' } }, { binding: 3, visibility: C, buffer: { type: 'storage' } },
        { binding: 4, visibility: C, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: C, buffer: { type: 'storage' } }, { binding: 6, visibility: C, buffer: { type: 'storage' } }, { binding: 7, visibility: C, buffer: { type: 'storage' } },
      ],
    });
    const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.editBGL] });
    const mk = (entryPoint: string) => this.device.createComputePipeline({ label: entryPoint, layout, compute: { module: mod, entryPoint } });
    this.pEdit = { removeA: mk('removeA'), removeB: mk('removeB'), place: mk('place') };
    return this.pEdit;
  }

  /** Run the edit kernels over `entries` staged entries; returns the (still mapped-able) stage buffer so a caller can read verdicts back. */
  private runEdit(kind: 'remove' | 'place', stage: Uint32Array, entries: number): GPUBuffer {
    const pe = this.editPipelines(), d = this.device;
    const buf = d.createBuffer({ size: Math.max(16, stage.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST, label: 'editStage' });
    d.queue.writeBuffer(buf, 0, stage as unknown as GPUAllowSharedBufferSource);
    const u = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'editU' });
    d.queue.writeBuffer(u, 0, new Uint32Array([entries, this.count, Math.min(this.capacity, BOND_MAX_PARTICLES), 0]));
    const bg = d.createBindGroup({
      layout: this.editBGL!,
      entries: [u, this.pos, this.vel, this.bonds, this.idMap, this.sleepBuf, this.colors, buf].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    const bgFor = (_p: GPUComputePipeline) => bg;
    const enc = d.createCommandEncoder({ label: 'particleEdit' });
    const pass = enc.beginComputePass({ label: kind });
    const groups = Math.ceil(entries / WG);
    for (const p of kind === 'remove' ? [pe.removeA, pe.removeB] : [pe.place]) { pass.setPipeline(p); pass.setBindGroup(0, bgFor(p)); pass.dispatchWorkgroups(groups); }
    pass.end();
    d.queue.submit([enc.finish()]);
    return buf;
  }

  /**
   * REMOVE particles from the running world: each becomes dead (its bonds are cut at both ends, it is parked out of the way, skipped by the solver, the renderer and the shadow
   * pass) and its id is kept for `addBody(vox, { reuse: true })`. The returned promise resolves with the ids that WERE removed; an id is skipped when it is not a solid particle, is
   * already dead, or belongs to a rigid chunk (a promoted cluster: wait for the chunk to break, or do not promote it). Works on solid worlds (`world.initEmptySolid`); water particles
   * cannot be removed. Dead particles still sit in `count` and cost a little in the sort (not in the solver): `liveCount` is what is alive. @experimental
   */
  async remove(ids: ArrayLike<number>): Promise<number[]> {
    const n = ids.length;
    if (n === 0 || !this.isDestructible) return [];
    this.syncIdMap();
    const st = new Uint32Array(n * 2);
    for (let i = 0; i < n; i++) st[i] = ids[i] < this.solidCount ? ids[i] >>> 0 : 0xffffffff;   // water ids (mixed worlds) are not removable
    const buf = this.runEdit('remove', st, n);
    const back = new Uint32Array(await readBuffer(this.device, buf, n * 8));
    buf.destroy();
    const removed: number[] = [], seen = new Set<number>();
    for (let i = 0; i < n; i++) if (back[n + i] === 1 && !seen.has(st[i])) { seen.add(st[i]); removed.push(st[i]); }
    for (const id of removed) this.freeIds.push(id);
    return removed;
  }

  /** Set the colour of `colors.length` consecutive particle ids starting at `first` (packed with `packParticleColor`, or 0 for the procedural look). */
  setColors(first: number, colors: ArrayLike<number>): void {
    const a = new Uint32Array(colors.length);
    for (let i = 0; i < a.length; i++) { const v = colors[i]; a[i] = v <= 0xffffff && v !== 0 ? packParticleColor(v) : v >>> 0; }
    this.device.queue.writeBuffer(this.colors, first * 4, a);
  }
  /** Set one particle's colour (`0xRRGGBB`, or a packed colour; 0 restores the procedural look). */
  setColor(id: number, color: number): void { this.setColors(id, [color]); }

  /**
   * Turn groups of particles (already added with `addBody`) into rigid bodies at the start of the next frame (the id map must
   * be rebuilt first). Returns the first body index; group i becomes body `base + i`.
   */
  queuePromotion(groups: { ids: number[]; center: [number, number, number] }[], grip = 1): number {
    const base = this.rigid.allocBodies(groups.length);
    this.pendingBodies.push({ groups, grip, base });
    return base;
  }
  private pendingBodies: { groups: { ids: number[]; center: [number, number, number] }[]; grip: number; base: number }[] = [];

  /** Number of solid particles currently asleep (debug; slow readback). */
  async sleepCount(): Promise<number> {
    const nSolid = this.settings.material === 'mixed' ? this.nSolidMixed : this.count;
    const bytes = nSolid * 4;
    const s = new Uint32Array(await readBuffer(this.device, this.sleepBuf, bytes));
    let n = 0;
    for (let i = 0; i < nSolid; i++) if (s[i] >= SLEEP_FRAMES) n++;
    return n;
  }

  async solidStats(): Promise<{ bondsInitial: number; bondsAlive: number; brokenPct: number; freeParticles: number; maxY: number; particles: number }> {
    const nSolid = this.settings.material === 'mixed' ? this.nSolidMixed : this.count;
    const bytes = nSolid * BOND_SLOTS * 4;
    const b = new Uint32Array(await readBuffer(this.device, this.bonds, bytes));
    let ends = 0;
    let free = 0;
    for (let i = 0; i < nSolid; i++) {
      let a = 0;
      for (let k = 0; k < BOND_SLOTS; k++) if (b[i * BOND_SLOTS + k] !== BOND_NONE) a++;
      ends += a;
      if (a === 0) free++;
    }
    const { pos } = await this.readback();
    let maxY = 0;
    for (let i = 0; i < nSolid; i++) maxY = Math.max(maxY, pos[i * 4 + 1]);
    const alive = ends / 2;
    return {
      bondsInitial: this.initialBonds, bondsAlive: alive,
      brokenPct: +(100 * (1 - alive / Math.max(1, this.initialBonds))).toFixed(2),
      freeParticles: Math.max(0, free - this.freeIds.length - (this.own?.heldCount ?? 0)), maxY: +maxY.toFixed(2), particles: nSolid,
    };
  }

  /** Fill a dam-break block of `n` particles and zero velocities. */
  private resetFluid(n: number) {
    n = Math.min(n, this.capacity);
    this.count = n;
    // Water must start at its rest spacing (1 cell); grains are spawned slightly overlapped.
    const spacing = this.settings.material === 'water' ? 1.0 : 0.95;
    this.grid = this.gridFor(n, spacing);
    this.numCells = this.grid[0] * this.grid[1] * this.grid[2];
    const [gx, , gz] = this.grid;
    const footZ = gz - 2;
    const volume = n * spacing ** 3;
    const targetH = 40;
    const width = Math.min(gx - 2, Math.max(8, volume / (footZ * targetH)));
    const nx = Math.max(1, Math.floor(width / spacing));
    const nz = Math.max(1, Math.floor(footZ / spacing));
    const data = new Float32Array(n * 4);
    const ids = new Uint32Array(data.buffer);
    let seed = 1337;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5) * 0.04;
    for (let i = 0; i < n; i++) {
      const ix = i % nx;
      const iz = Math.floor(i / nx) % nz;
      const iy = Math.floor(i / (nx * nz));
      data[i * 4] = 1 + (ix + 0.5) * spacing + rnd();
      data[i * 4 + 1] = 1 + (iy + 0.5) * spacing + rnd();
      data[i * 4 + 2] = 1 + (iz + 0.5) * spacing + rnd();
      ids[i * 4 + 3] = i; // permanent id (used by bonded solids)
    }
    this.device.queue.writeBuffer(this.pos, 0, data);
    this.device.queue.writeBuffer(this.vel, 0, new Float32Array(n * 4));
  }

  /** Upload per-frame uniforms. Call once before encodeFrame. */
  /** Moving spheres from rigid bodies: 8 floats each (x, y, z, radius, vx, vy, vz, unused), at most MAX_BODY_COLLIDERS. */
  private bodyColliders: Float32Array = new Float32Array(0);
  /** The rigid bodies that water, grains and debris collide with this frame (`engine.enablePhysics` feeds this from bodies with `pushParticles`). */
  setBodyColliders(spheres: Float32Array) { this.bodyColliders = spheres; }

  writeParams(
    dt: number,
    sphere: [number, number, number, number],
    sphereVel: [number, number, number],
    boat?: BoatState & { velocity: [number, number, number] },
  ) {
    this.frameDt = dt * this.settings.substeps;
    const s = this.settings;
    const u = new Uint32Array(this.paramData);
    const f = new Float32Array(this.paramData);
    u[0] = this.grid[0];
    u[1] = this.grid[1];
    u[2] = this.grid[2];
    u[3] = this.count;
    f.set([dt, s.gravity, s.stiffness, s.damping], 4);
    f.set([s.viscosity, s.restitution, s.friction, s.maxSpeed], 8);
    f.set(sphere, 12);
    f.set([...sphereVel, 0], 16);
    f.set([this.restDensity, s.relaxation, s.tensileK, s.xsph], 20);
    const on = boat?.enabled === true;
    f.set(on ? [boat.x, boat.y, boat.z, boat.yaw] : [0, 0, 0, 0], 24);
    f.set(on ? boat.dim : [0, 0, 0, 0], 28); // dim.x <= 0 disables the boat in the shaders
    f.set(on ? [...boat.velocity, 0] : [0, 0, 0, 0], 32);
    f.set([s.bondK, s.bondDamp, s.breakStretch, s.waterDrag], 36);
    f.set([this.solidCount, s.solidDensity, this.plasticYield, s.waterPressure], 40);
    u[44] = this.gridMode;
    u[45] = this.rigid.active ? this.rigid.bodyHigh : 0;
    u[46] = this.sparseSlots - 1;
    u[47] = this.sparseSlots * 64;
    const nx = Math.min(MAX_BODY_COLLIDERS, this.bodyColliders.length / 8);
    u[48] = nx;
    for (let k = 0; k < nx; k++) {
      for (let c = 0; c < 4; c++) f[52 + k * 4 + c] = this.bodyColliders[k * 8 + c];                                  // centre + radius
      for (let c = 0; c < 3; c++) f[52 + MAX_BODY_COLLIDERS * 4 + k * 4 + c] = this.bodyColliders[k * 8 + 4 + c];    // velocity
    }
    this.device.queue.writeBuffer(this.params, 0, this.paramData);
  }

  /**
   * Encode all substeps for one frame. Timer slots: `sortSlot` and `simSlot` are
   * attached to the first substep only (multiply by substeps for frame cost).
   */
  encodeFrame(
    encoder: GPUCommandEncoder,
    timer?: GpuTimer,
    sortSlot = 0,
    simSlot = 1,
    mode: 'all' | 'sort' | 'sim' = 'all',
  ) {
    const groups = Math.ceil(this.count / WG);
    const cellGroups = Math.ceil(this.numCells / SCAN_WG);
    this.occupancyGpu.sync();
    if (mode !== 'sim') this.own?.encode(encoder, this.frameDt);
    if (this.pendingBodies.length > 0) {
      // Runtime bodies: sort once so the id map knows the new particles, bring pos / vel into that order, then promote.
      const list = this.pendingBodies;
      this.pendingBodies = [];
      const e1 = this.device.createCommandEncoder({ label: 'bodyInit' });
      this.encodeSort(e1, undefined, -1, groups, cellGroups);
      e1.copyBufferToBuffer(this.sortedPos, 0, this.pos, 0, this.count * 16);
      e1.copyBufferToBuffer(this.sortedVel, 0, this.vel, 0, this.count * 16);
      this.device.queue.submit([e1.finish()]);
      for (const b of list) this.rigid.promoteGroups(b.groups, b.grip, b.base);
      this.idMapStale = false;
    }
    if (this.blastPending && this.isDestructible) {
      this.blastPending = false;
      const p = encoder.beginComputePass({ label: 'explode' });
      p.setPipeline(this.pExplode);
      p.setBindGroup(0, this.bgExplode);
      p.dispatchWorkgroups(groups);
      p.end();
    }
    for (let s = 0; s < this.settings.substeps; s++) {
      if (mode !== 'sim') this.encodeSort(encoder, timer, s === 0 ? sortSlot : -1, groups, cellGroups);
      if (mode !== 'sort') this.encodeSim(encoder, timer, s === 0 ? simSlot : -1, groups);
    }
    if (mode !== 'sim') this.idMapStale = false;   // every substep sorted: the id map matches `pos` again
  }

  private encodeSim(encoder: GPUCommandEncoder, timer: GpuTimer | undefined, slot: number, groups: number) {
    const pass = encoder.beginComputePass({
      label: 'sim',
      timestampWrites: slot >= 0 ? timer?.writes(slot) : undefined,
    });
    const mat = this.settings.material;
    if (mat === 'water' || mat === 'mixed') {
      if (mat === 'mixed') {
        // Water surface height per column (for the hydrostatic pressure on solids), then the solids.
        if (this.settings.waterPressure > 0) {
          pass.setPipeline(this.pClearTop); pass.setBindGroup(0, this.bgClearTop); pass.dispatchWorkgroups(64);
          pass.setPipeline(this.pRecordTop); pass.setBindGroup(0, this.bgRecordTop); pass.dispatchWorkgroups(groups);
        }
        // Solids: explicit bonded solver (water neighbours give buoyancy, drag and pressure).
        pass.setPipeline(this.pSimMixed);
        pass.setBindGroup(0, this.bgSimMixed);
        pass.dispatchWorkgroups(groups);
      }
      // Jacobi iterations ping-pong sortedPos <-> sortedPosB; `cur` is the latest iterate.
      // The last delta pass also gathers the XSPH viscosity sum (no extra neighbour pass).
      const iters = this.settings.iterations;
      let cur = 0;
      for (let it = 0; it < iters; it++) {
        const last = it === iters - 1;
        pass.setPipeline(this.pLambda);
        pass.setBindGroup(0, this.bgLambda[cur]);
        pass.dispatchWorkgroups(groups);
        pass.setPipeline(last ? this.pDeltaLast : this.pDelta);
        pass.setBindGroup(0, (last ? this.bgDeltaLast : this.bgDelta)[cur]);
        pass.dispatchWorkgroups(groups);
        cur ^= 1;
      }
      pass.setPipeline(this.pFinal);
      pass.setBindGroup(0, this.bgFinal[cur]);
      pass.dispatchWorkgroups(groups);
    } else {
      const solid = this.settings.material === 'solid';
      pass.setPipeline(solid ? this.pSimSolid : this.pSim);
      pass.setBindGroup(0, solid ? this.bgSimSolid : this.bgSim);
      pass.dispatchWorkgroups(groups);
      if (solid && this.rigid.active) this.rigid.encode(pass, groups);
    }
    pass.end();
  }

  private encodeSort(
    encoder: GPUCommandEncoder,
    timer: GpuTimer | undefined,
    slot: number,
    groups: number,
    cellGroups: number,
  ) {
    const mat = this.settings.material;
    const water = mat === 'water' || mat === 'mixed'; // runs the PBF predict step
    encoder.clearBuffer(this.counts, 0, this.numCells * 4); // active domain only
    if (this.gridMode === 2) encoder.clearBuffer(this.offsets, this.numCells * 4, this.sparseSlots * 4); // hash table keys

    const sort = encoder.beginComputePass({
      label: 'sort',
      timestampWrites: slot >= 0 ? timer?.writes(slot) : undefined,
    });
    if (water) {
      // Gravity + prediction first, so the grid is built from predicted positions x*.
      sort.setPipeline(this.pPredict);
      sort.setBindGroup(0, this.bgPredict);
      sort.dispatchWorkgroups(groups);
    }
    sort.setPipeline(this.pCount);
    sort.setBindGroup(0, this.bgCount);
    sort.dispatchWorkgroups(groups);
    sort.setPipeline(this.pScanBlocks);
    sort.setBindGroup(0, this.bgScanBlocks);
    sort.dispatchWorkgroups(cellGroups);
    sort.setPipeline(this.pScanSums);
    sort.setBindGroup(0, this.bgScanSums);
    sort.dispatchWorkgroups(1);
    sort.setPipeline(this.pScanAdd);
    sort.setBindGroup(0, this.bgScanAdd);
    sort.dispatchWorkgroups(cellGroups);
    const mixed = mat === 'mixed';
    const solid = mat === 'solid';
    sort.setPipeline(mixed ? this.pScatterMixed : water ? this.pScatterPbf : solid ? this.pScatterSolid : this.pScatter);
    sort.setBindGroup(0, mixed ? this.bgScatterMixed : water ? this.bgScatterPbf : solid ? this.bgScatterSolid : this.bgScatter);
    sort.dispatchWorkgroups(groups);
    sort.end();
  }

  /**
   * Profiling aid: one water substep with every kernel in its own timed pass.
   * Slots: 0 predict, 1 count, 2 scan, 3 scatter, 4 lambda, 5 delta, 6 delta (last, +XSPH), 7 final.
   */
  encodeProfile(encoder: GPUCommandEncoder, timer: GpuTimer) {
    const groups = Math.ceil(this.count / WG);
    const cellGroups = Math.ceil(this.numCells / SCAN_WG);
    encoder.clearBuffer(this.counts, 0, this.numCells * 4);
    const run = (slot: number, fn: (p: GPUComputePassEncoder) => void) => {
      const p = encoder.beginComputePass({ timestampWrites: timer.writes(slot) });
      fn(p);
      p.end();
    };
    const one = (p: GPUComputePassEncoder, pipe: GPUComputePipeline, bg: GPUBindGroup, n: number) => {
      p.setPipeline(pipe);
      p.setBindGroup(0, bg);
      p.dispatchWorkgroups(n);
    };
    run(0, (p) => one(p, this.pPredict, this.bgPredict, groups));
    run(1, (p) => one(p, this.pCount, this.bgCount, groups));
    run(2, (p) => {
      one(p, this.pScanBlocks, this.bgScanBlocks, cellGroups);
      one(p, this.pScanSums, this.bgScanSums, 1);
      one(p, this.pScanAdd, this.bgScanAdd, cellGroups);
    });
    run(3, (p) => one(p, this.pScatterPbf, this.bgScatterPbf, groups));
    run(4, (p) => one(p, this.pLambda, this.bgLambda[0], groups));
    run(5, (p) => one(p, this.pDelta, this.bgDelta[0], groups));
    run(6, (p) => one(p, this.pDeltaLast, this.bgDeltaLast[0], groups));
    run(7, (p) => one(p, this.pFinal, this.bgFinal[1], groups));
  }

  /** Debug/validation: read back positions + velocities (slow, not for the hot path). */
  /** Positions of all particles (x, y, z, id bits) as read back from the GPU: 16 bytes per particle, so poll sparingly. */
  async readPositions(): Promise<Float32Array> {
    return new Float32Array(await readBuffer(this.device, this.pos, Math.max(16, this.count * 16)));
  }

  async readback(): Promise<{ pos: Float32Array; vel: Float32Array }> {
    const bytes = this.count * 16;
    const [p, v] = await readBuffers(this.device, [[this.pos, bytes], [this.vel, bytes]]);
    return { pos: new Float32Array(p), vel: new Float32Array(v) };
  }
}

import { Crowd, STATE, type SoldierInit } from '../crowd/crowd';
import { CONIFER, CONIFER_LOW, OAK, OAK_LOW, TREE_CLIPS } from '../modeling/trees';
import { FpsController } from '../game/fps';
import type { ParticleWorld } from '../physics/particles';
import type { FluidRenderer } from '../render/fluidRenderer';
import type { OrbitCamera } from '../render/camera';
import type { Felling } from './felling';

export interface Tree {
  x: number; z: number; scale: number; heading: number;
  species: 0 | 1;
  /** index into that species' crowd */
  slot: number;
  hits: number;
  felled: boolean;
}

const hash2 = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** Smooth value noise on a lattice of spacing `s` cells. */
const vnoise = (x: number, z: number, s: number) => {
  const gx = x / s, gz = z / s;
  const ix = Math.floor(gx), iz = Math.floor(gz);
  const fx = gx - ix, fz = gz - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
};

/**
 * The forest demo: tens of thousands of procedural trees as two instanced, skinned, LOD-culled crowds (wind sway is just an
 * animation clip with a phase that rolls across the forest), a first-person walker with tree collision, and a shadow map that
 * follows the player. Chopping (see felling.ts) turns individual trees into physics bodies.
 */
export class Forest {
  trees: Tree[] = [];
  crowds: Crowd[] = [];
  fps!: FpsController;
  felling?: Felling;
  private hudMsg!: HTMLDivElement;
  /** Half-size of the square forest, in cells. */
  half = 0;
  private cellHash = new Map<number, number[]>();
  private readonly CELL = 12;

  private constructor(private fluid: FluidRenderer) {}

  static async create(device: GPUDevice, world: ParticleWorld, fluid: FluidRenderer, camera: OrbitCamera, canvas: HTMLCanvasElement, n: number, half: number): Promise<Forest> {
    const f = new Forest(fluid);
    f.half = half;
    // ---- placement: jittered grid, patchy species, clearings, a clear spawn glade ----
    const g = (2 * half) / Math.sqrt(n);
    const lists: SoldierInit[][] = [[], []];
    for (let gx = 0; gx * g < 2 * half; gx++) for (let gz = 0; gz * g < 2 * half; gz++) {
      const x = -half + (gx + 0.5 + (hash2(gx, gz) - 0.5) * 0.9) * g;
      const z = -half + (gz + 0.5 + (hash2(gz + 91, gx + 17) - 0.5) * 0.9) * g;
      if (Math.hypot(x, z) < 22) continue;                                   // spawn glade
      const density = vnoise(x, z, 160) * 0.6 + vnoise(x, z, 45) * 0.4;
      if (density < 0.30 && hash2(gx * 7, gz * 3) < 0.9) continue;            // clearings
      const species = (vnoise(x + 500, z - 300, 220) > 0.5 ? 0 : 1) as 0 | 1;
      const r = hash2(gx + 5, gz + 11);
      const scale = (species === 0 ? 0.72 : 0.62) + r * r * (species === 0 ? 0.7 : 0.55) + hash2(gx, gz + 77) * 0.12;
      const heading = hash2(gz, gx) * Math.PI * 2;
      const t: Tree = { x, z, scale, heading, species, slot: lists[species].length, hits: 0, felled: false };
      f.trees.push(t);
      lists[species].push({
        x, z, heading, scale, state: STATE.preview, clip: 0,
        phase: (x * 0.0045 + z * 0.0031 + hash2(gx, gz) * 0.05) % 1,           // gusts roll across the forest
      });
    }
    const models: [typeof CONIFER, typeof CONIFER_LOW][] = [[CONIFER, CONIFER_LOW], [OAK, OAK_LOW]];
    for (let s = 0; s < 2; s++) {
      const crowd = await Crowd.create(device, world, models[s][0], models[s][1], TREE_CLIPS, Math.max(256, lists[s].length));
      crowd.lodDistance = 110;
      crowd.maxDistance = 1800;
      crowd.cullMargin = 30;               // trees are tall: the frustum test is against a sphere this much bigger than a soldier
      crowd.spawn(lists[s]);
      f.crowds.push(crowd);
    }
    // ---- spatial hash of trunks for collision and chopping ----
    f.trees.forEach((t, i) => {
      const k = f.key(Math.floor(t.x / f.CELL), Math.floor(t.z / f.CELL));
      let l = f.cellHash.get(k);
      if (!l) f.cellHash.set(k, (l = []));
      l.push(i);
    });
    f.fps = new FpsController(canvas, camera, (x, z) => f.collide(x, z));
    // crosshair + chop counter + help line (plain DOM, no game framework)
    const mk = (css: string, text = '') => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;pointer-events:none;font:13px system-ui,sans-serif;color:#fff;text-shadow:0 1px 3px #000;' + css; d.textContent = text; document.body.appendChild(d); return d; };
    mk('left:50%;top:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border:2px solid rgba(255,255,255,.7);border-radius:50%;box-sizing:border-box');
    f.hudMsg = mk('left:50%;top:56%;transform:translateX(-50%);font-size:16px;font-weight:600');
    mk('left:14px;bottom:12px;opacity:.8', 'Click to capture mouse  -  WASD walk, Shift run, mouse / Q E look  -  left click: swing the axe at a tree');
    f.fps.x = 0; f.fps.z = -half * 0.05; f.fps.yaw = 0.3;
    return f;
  }

  private key(cx: number, cz: number) { return (cx + 4096) * 8192 + (cz + 4096); }

  /** Trunk radius of a standing tree (cells), including a margin for the player's body. */
  trunkRadius(t: Tree) { return 1.25 * t.scale + 0.9; }

  nearbyTrees(x: number, z: number, reach: number): number[] {
    const out: number[] = [];
    const c0x = Math.floor((x - reach) / this.CELL), c1x = Math.floor((x + reach) / this.CELL);
    const c0z = Math.floor((z - reach) / this.CELL), c1z = Math.floor((z + reach) / this.CELL);
    for (let cx = c0x; cx <= c1x; cx++) for (let cz = c0z; cz <= c1z; cz++) {
      const l = this.cellHash.get(this.key(cx, cz));
      if (l) out.push(...l);
    }
    return out;
  }

  collide(x: number, z: number): [number, number] {
    for (const i of this.nearbyTrees(x, z, 6)) {
      const t = this.trees[i];
      if (t.felled) continue;
      const dx = x - t.x, dz = z - t.z, d = Math.hypot(dx, dz), r = this.trunkRadius(t);
      if (d < r) { const k = r / Math.max(d, 1e-4); x = t.x + dx * k; z = t.z + dz * k; }
    }
    return [x, z];
  }

  /** Per-frame: walk, and keep the shadow map around the player (the sun shadow covers ~140 cells). */
  update(dt: number) {
    this.fps.update(dt);
    this.hudMsg.textContent = this.felling ? (this.felling.message || (this.felling.felled ? ('Felled: ' + this.felling.felled) : '')) : '';
    this.fluid.shadowFocus = { center: [this.fps.x, 6, this.fps.z], radius: 140 };
  }
}
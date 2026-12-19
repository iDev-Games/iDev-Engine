import { CONIFER, OAK } from '../modeling/trees';
import { buildRestModel, filterModel, transformMesh, type Vec3 } from '../modeling/model';
import { voxelizeModel } from '../modeling/voxelize';
import { SoftMesh } from '../render/softMesh';
import type { Sfx } from '../audio/sfx';
import type { ParticleWorld } from '../physics/particles';
import type { FluidRenderer } from '../render/fluidRenderer';
import type { Forest, Tree } from './forest';

/**
 * Chopping. The player swings at the tree in front of them; after a few blows it falls as a REAL physics body:
 *  - the standing instance is hidden (its crowd scale -> 0),
 *  - the stump (rig joint `root`) is voxelised into static, sleeping nodes and rendered as a skinned mesh,
 *  - everything above the cut (joints t1..t4: trunk, limbs, foliage) is voxelised into a bonded body that is promoted to a
 *    rigid body with a shove away from the player, and rendered by the same detailed mesh rigidly bound to that body.
 * Triangles that straddle the cut tear apart as the trunk leaves the stump.
 */
export class Felling {
  felled = 0;
  /** Blows needed to fell the tree currently being hit (UI). */
  message = '';
  private busy = new Set<number>();

  constructor(
    private device: GPUDevice,
    private world: ParticleWorld,
    private fluid: FluidRenderer,
    private forest: Forest,
    private sfx: Sfx,
  ) {}

  private needed(t: Tree) { return 2 + Math.ceil(t.scale * 2); }

  /** The standing tree the crosshair is on, if the player is within reach. */
  target(): Tree | null {
    const p = this.forest.fps;
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
    let best: Tree | null = null, bestD = 1e9;
    for (const i of this.forest.nearbyTrees(p.x, p.z, 14)) {
      const t = this.forest.trees[i];
      if (t.felled || this.busy.has(i)) continue;
      const dx = t.x - p.x, dz = t.z - p.z, d = Math.hypot(dx, dz);
      const surface = d - 1.25 * t.scale;
      if (surface > 4.2 || d < 1e-3) continue;
      if ((dx * fx + dz * fz) / d < 0.93) continue;                      // must be roughly where the player looks
      if (surface < bestD) { bestD = surface; best = t; }
    }
    return best;
  }

  swing() {
    const t = this.target();
    if (!t) { this.message = ''; return; }
    this.sfx.axeChop();
    t.hits++;
    const need = this.needed(t);
    this.message = t.hits >= need ? '' : `Chop ${t.hits} / ${need}`;
    if (t.hits >= need) void this.fell(t);
  }

  private async fell(t: Tree) {
    const idx = this.forest.trees.indexOf(t);
    if (this.busy.has(idx)) return;
    this.busy.add(idx);
    const def = t.species === 0 ? CONIFER : OAK;
    const upperDef = filterModel(def, ['t1', 't2', 't3', 't4']);
    const stumpDef = filterModel(def, ['root']);
    // Voxelise in a small local frame (the lattice key packing is 0..255) and shift into place with whole-cell offsets.
    const sx = Math.round(t.x) - 64, sz = Math.round(t.z) - 64;
    const place = (v: { x: Int32Array; z: Int32Array; count: number }) => { for (let i = 0; i < v.count; i++) { v.x[i] += sx; v.z[i] += sz; } return v as typeof v & { y: Int32Array };
    };
    const opts = { scale: t.scale, origin: [64, 0, 64] as Vec3, yaw: t.heading };
    const stumpV = place(voxelizeModel(stumpDef, opts) as never) as never as { x: Int32Array; y: Int32Array; z: Int32Array; count: number };
    const upperV = place(voxelizeModel(upperDef, opts) as never) as never as { x: Int32Array; y: Int32Array; z: Int32Array; count: number };
    const p = this.forest.fps;
    let dx = t.x - p.x, dz = t.z - p.z;
    const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
    const cutY = 4 * t.scale, H = 30 * t.scale;
    const stump = this.world.addBody(stumpV, { asleep: true });
    const upper = this.world.addBody(upperV, {
      vel: (_x, y) => { const k = 1.4 + 4.6 * Math.max(0, (y - cutY) / H); return [dx * k, 0, dz * k]; },
    });
    if (!stump || !upper) { this.busy.delete(idx); return; }
    // body group: all upper nodes, centre = their mean
    const ids: number[] = [];
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < upper.count; i++) { ids.push(upper.first + i); cx += upperV.x[i] + 0.5; cy += upperV.y[i] + 0.5; cz += upperV.z[i] + 0.5; }
    const center: Vec3 = [cx / upper.count, cy / upper.count, cz / upper.count];
    const body = this.world.queuePromotion([{ ids, center }], 1.2);
    // render meshes (same rest-pose geometry, placed where the tree stood)
    const bufs = this.world.softBuffers;
    const mesh = (d: typeof upperDef) => transformMesh(buildRestModel(d), t.scale, [t.x, 0, t.z], t.heading);
    const upperMesh = await SoftMesh.create(this.device, bufs, mesh(upperDef), { kind: 'rigid', body, center }, `treeUpper${idx}`);
    const stumpIds: number[] = [];
    for (let i = 0; i < stump.count; i++) stumpIds.push(stump.first + i);
    const stumpMesh = await SoftMesh.create(this.device, bufs, mesh(stumpDef), {
      kind: 'skin', ids: stumpIds, rest: (id) => { const i = id - stump.first; return [stumpV.x[i] + 0.5, stumpV.y[i] + 0.5, stumpV.z[i] + 0.5]; },
    }, `treeStump${idx}`);
    this.fluid.softMeshes.push(upperMesh, stumpMesh);
    this.fluid.hideBondedNodes = true;
    this.forest.crowds[t.species].setScale(t.slot, 0);
    t.felled = true;
    this.busy.delete(idx);
    this.felled++;
    this.sfx.treeFall(1.6);
  }
}
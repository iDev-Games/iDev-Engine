/**
 * AUTOMATIC BATCHING: meshes that share a geometry and a material are drawn together in one instanced call, without the game doing anything. Each group is an ordinary
 * `InstancedMesh` that is never added to the scene: the scene graph, picking and raycasts still see the separate objects. Groups are also split by where they stand (a cell
 * of `CELL` x `CELL`), so that a group can still be culled when it is off screen.
 */
import { InstancedMesh, Mesh, normalMatrixOf } from './sceneMesh';
import type { Geometry } from './geometry';
import type { Material } from './material';

type V3 = [number, number, number];

/** Fewer than this in a group are drawn one by one. */
export const BATCH_MIN = 4;
const CELL = 64;

export interface Batch {
  key: string;
  mesh: InstancedMesh | null;
  members: Mesh[];
  /** Sphere around all members (world), for culling. */
  centre: V3;
  radius: number;
  count: number;
  version: number;
  frame: number;
}

interface Slot { geometry: Geometry; material: Material; flags: number; x: number; z: number; batch: Batch }

export class Batcher {
  private slots = new WeakMap<Mesh, Slot>();
  private batches = new Map<string, Batch>();
  private ids = new WeakMap<object, number>();
  private nextId = 1;
  private frame = 0;
  /** The meshes that are drawn as part of a group this frame. */
  readonly batched = new Set<Mesh>();

  constructor(private release: (m: InstancedMesh) => void) {}

  static eligible(m: Mesh): boolean {
    return m.autoBatch && !(m instanceof InstancedMesh) && !m.skeleton && !m.geometry.hasMorph && !m.material.isTransparent
      && !(m.material.weather && (m.material.weather.strength ?? 0) > 0);                   // (weathering takes each object's own tone from its own transform)
  }

  private id(o: object): number {
    let n = this.ids.get(o);
    if (n === undefined) this.ids.set(o, n = this.nextId++);
    return n;
  }

  /** Sort `meshes` into groups. Returns the ones drawn on their own and the groups, filled and ready. `sphere` is a mesh's bounding sphere in the world. */
  group(meshes: Mesh[], sphere: (m: Mesh) => { c: V3; r: number }): { singles: Mesh[]; groups: Batch[] } {
    this.frame++;
    this.batched.clear();
    const singles: Mesh[] = [], used: Batch[] = [];
    for (const m of meshes) {
      if (!Batcher.eligible(m)) { singles.push(m); continue; }
      const w = m.worldMatrix, x = Math.floor(w[12] / CELL), z = Math.floor(w[14] / CELL), flags = (m.castShadow ? 1 : 0) | (m.frustumCulled ? 2 : 0);
      let s = this.slots.get(m);
      if (!s || s.geometry !== m.geometry || s.material !== m.material || s.flags !== flags || s.x !== x || s.z !== z || !this.batches.has(s.batch.key)) {
        const key = `${this.id(m.geometry)},${this.id(m.material)},${flags},${x},${z}`;
        let batch = this.batches.get(key);
        if (!batch) this.batches.set(key, batch = { key, mesh: null, members: [], centre: [0, 0, 0], radius: 0, count: 0, version: -1, frame: 0 });
        this.slots.set(m, s = { geometry: m.geometry, material: m.material, flags, x, z, batch });
      }
      const b = s.batch;
      if (b.frame !== this.frame) { b.frame = this.frame; b.members.length = 0; used.push(b); }
      b.members.push(m);
    }
    const groups: Batch[] = [];
    for (const b of used) {
      if (b.members.length < BATCH_MIN) { for (const m of b.members) singles.push(m); continue; }
      this.fill(b, sphere);
      groups.push(b);
    }
    // let go of groups nobody has been in for a while
    if (this.frame % 120 === 0) for (const [key, b] of this.batches) if (this.frame - b.frame > 120) { if (b.mesh) this.release(b.mesh); this.batches.delete(key); }
    return { singles, groups };
  }

  private fill(b: Batch, sphere: (m: Mesh) => { c: V3; r: number }): void {
    const first = b.members[0], n = b.members.length;
    let mesh = b.mesh, changed = false;
    if (!mesh || mesh.count < n) {
      if (mesh) this.release(mesh);
      mesh = b.mesh = new InstancedMesh(first.geometry, first.material, 2 ** Math.ceil(Math.log2(n)));
      mesh.castShadow = first.castShadow;
      changed = true;
    }
    mesh.geometry = first.geometry;
    const a = mesh.matrices;
    for (let i = 0; i < n; i++) {
      const m = b.members[i], w = m.worldMatrix, o = i * 32;
      this.batched.add(m);
      let same = true;
      for (let k = 0; k < 16; k++) if (a[o + k] !== w[k]) { same = false; break; }
      if (same) continue;                                      // nothing moved: nothing to upload
      a.set(w, o);
      normalMatrixOf(w, a, o + 16);
      changed = true;
    }
    if (changed || b.count !== n) mesh.dirty = true;
    mesh.visibleCount = n;
    if (changed || b.count !== n || b.version !== first.geometry.version) {
      const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
      for (const m of b.members) {
        const { c, r } = sphere(m);
        for (let k = 0; k < 3; k++) { if (c[k] - r < lo[k]) lo[k] = c[k] - r; if (c[k] + r > hi[k]) hi[k] = c[k] + r; }
      }
      b.centre = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
      b.radius = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
      b.count = n;
      b.version = first.geometry.version;
    }
  }
}

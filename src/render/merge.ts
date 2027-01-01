/**
 * MERGING: many static meshes with DIFFERENT shapes (the walls, roofs and sills of a town) baked into one mesh per material and patch of ground, by one call: `scene.merge(group)`.
 * The originals stay in the scene, still picked and raycast one by one; they are just no longer drawn.
 */
import { Geometry } from './geometry';
import { Group, Mesh, InstancedMesh, normalMatrixOf, type Object3D } from './sceneMesh';

export interface MergeOptions {
  /** Merged meshes are split by where things stand, in squares of this many cells, so that what is off screen can still be skipped (default 64). */
  cell?: number;
}

/** What `scene.merge` made. */
export interface Merged {
  /** Holds the merged meshes (already in the scene). */
  readonly group: Group;
  /** How many objects went in, and how many meshes came out. */
  readonly objects: number;
  readonly meshes: number;
  /** Undo: remove the merged meshes, free them and draw the originals again (to move or change something, then merge again). */
  release(): void;
}

/** Why a mesh is left as it is, or null if it can be merged. */
function unmergeable(m: Mesh): boolean {
  const t = m.material;
  return m instanceof InstancedMesh || !m.drawn || !!m.skeleton || m.geometry.hasMorph || m.geometry.isSkinned || t.isTransparent
    || t.windStrength > 0 || (t.triplanar > 0 && t.triplanarSpace !== 'world') || (t.weather?.strength ?? 0) > 0;          // these read the object's own space
}

export function mergeInto(root: Object3D, add: (g: Group) => void, remove: (g: Group) => void, options: MergeOptions = {}): Merged {
  const cell = options.cell ?? 64;
  let top = root;
  while (top.parent) top = top.parent;
  top.updateWorldMatrix();
  const buckets = new Map<string, Mesh[]>(), ids = new Map<object, number>(), taken: Mesh[] = [];
  root.traverse((o) => {
    if (!(o instanceof Mesh) || !o.worldVisible || unmergeable(o)) return;
    let id = ids.get(o.material);
    if (id === undefined) ids.set(o.material, id = ids.size);
    const w = o.worldMatrix, key = `${id},${o.castShadow ? 1 : 0},${Math.floor(w[12] / cell)},${Math.floor(w[14] / cell)}`;
    let list = buckets.get(key);
    if (!list) buckets.set(key, list = []);
    list.push(o);
  });
  const group = new Group(), geometries: Geometry[] = [];
  for (const list of buckets.values()) {
    if (list.length < 2) continue;                                      // nothing to gain
    let nv = 0, ni = 0, colored = false;
    for (const m of list) { nv += m.geometry.vertexCount; ni += m.geometry.indexCount; if (m.geometry.colors) colored = true; }
    const positions = new Float32Array(nv * 3), normals = new Float32Array(nv * 3), uvs = new Float32Array(nv * 2), indices = new Uint32Array(ni);
    const colors = colored ? new Uint8Array(nv * 4).fill(255) : undefined, nm = new Float32Array(16);
    let v = 0, k = 0;
    for (const m of list) {
      const g = m.geometry, w = m.worldMatrix, p = g.positions, n = g.normals;
      normalMatrixOf(w, nm, 0);
      for (let i = 0; i < g.vertexCount; i++) {
        const s = i * 3, d = (v + i) * 3, x = p[s], y = p[s + 1], z = p[s + 2], a = n[s], b = n[s + 1], c = n[s + 2];
        positions[d] = w[0] * x + w[4] * y + w[8] * z + w[12];
        positions[d + 1] = w[1] * x + w[5] * y + w[9] * z + w[13];
        positions[d + 2] = w[2] * x + w[6] * y + w[10] * z + w[14];
        const nx = nm[0] * a + nm[4] * b + nm[8] * c, ny = nm[1] * a + nm[5] * b + nm[9] * c, nz = nm[2] * a + nm[6] * b + nm[10] * c, l = Math.hypot(nx, ny, nz) || 1;
        normals[d] = nx / l; normals[d + 1] = ny / l; normals[d + 2] = nz / l;
      }
      uvs.set(g.uvs.subarray(0, g.vertexCount * 2), v * 2);
      if (colors && g.colors) colors.set(g.colors.subarray(0, g.vertexCount * 4), v * 4);
      // a mirrored object turns its triangles inside out: turn them back
      const flip = w[0] * (w[5] * w[10] - w[6] * w[9]) - w[4] * (w[1] * w[10] - w[2] * w[9]) + w[8] * (w[1] * w[6] - w[2] * w[5]) < 0;
      const ix = g.indices;
      for (let t = 0; t + 2 < g.indexCount; t += 3) {
        indices[k++] = v + ix[t];
        indices[k++] = v + ix[flip ? t + 2 : t + 1];
        indices[k++] = v + ix[flip ? t + 1 : t + 2];
      }
      v += g.vertexCount;
      taken.push(m);
    }
    const geometry = new Geometry({ positions, normals, uvs, indices, colors });
    const mesh = new Mesh(geometry, list[0].material);
    mesh.castShadow = list[0].castShadow;
    mesh.pickable = false;                                              // rays hit the originals, which know what they are
    mesh.autoBatch = false;
    mesh.name = 'merged';
    geometries.push(geometry);
    group.add(mesh);
  }
  for (const m of taken) m.drawn = false;
  add(group);
  let done = false;
  return {
    group,
    objects: taken.length,
    meshes: geometries.length,
    release() {
      if (done) return;
      done = true;
      remove(group);
      for (const g of geometries) g.dispose();
      for (const m of taken) m.drawn = true;
    },
  };
}

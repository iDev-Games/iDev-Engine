import { InstancedMesh, Mesh, Object3D, Scene, multiplyMatrices } from './sceneMesh';

type V3 = [number, number, number];

export interface RayHit {
  mesh: Mesh;
  /** Which instance of an InstancedMesh was hit (0 for a plain Mesh). */
  instanceId: number;
  /** Distance along the ray (the ray direction is normalised first). */
  distance: number;
  point: V3;
  /** World-space face normal, flipped to face the ray origin. */
  normal: V3;
  /** Triangle index within the geometry. */
  faceIndex: number;
}

/** Inverse of a column-major affine 4x4 (rotation / scale / translation only). */
function invertAffine(m: ArrayLike<number>): Float32Array {
  const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
  const c00 = e * i - f * h, c01 = f * g - d * i, c02 = d * h - e * g;
  const det = a * c00 + b * c01 + c * c02;
  const k = Math.abs(det) < 1e-18 ? 0 : 1 / det;
  const o = new Float32Array(16);
  o[0] = c00 * k; o[4] = (c * h - b * i) * k; o[8] = (b * f - c * e) * k;
  o[1] = c01 * k; o[5] = (a * i - c * g) * k; o[9] = (c * d - a * f) * k;
  o[2] = c02 * k; o[6] = (b * g - a * h) * k; o[10] = (a * e - b * d) * k;
  o[12] = -(o[0] * m[12] + o[4] * m[13] + o[8] * m[14]);
  o[13] = -(o[1] * m[12] + o[5] * m[13] + o[9] * m[14]);
  o[14] = -(o[2] * m[12] + o[6] * m[13] + o[10] * m[14]);
  o[15] = 1;
  return o;
}

const xform = (m: ArrayLike<number>, p: ArrayLike<number>): V3 => [
  m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
const xdir = (m: ArrayLike<number>, d: ArrayLike<number>): V3 => [
  m[0] * d[0] + m[4] * d[1] + m[8] * d[2], m[1] * d[0] + m[5] * d[1] + m[9] * d[2], m[2] * d[0] + m[6] * d[1] + m[10] * d[2]];

/**
 * CPU ray casting against meshes (triangle accurate, two-sided), for picking and line-of-sight: click a mesh, hover, shoot.
 * Instanced meshes report which instance was hit. Cost is linear in triangles, with a bounding-sphere test first, so it suits
 * clicks and a handful of rays per frame, not thousands.
 * @experimental
 */
export class Raycaster {
  /** All hits along the ray, nearest first. `objects` can be the Scene, a Group / Mesh, or a list of them. Only visible meshes count. */
  static intersect(objects: Scene | Object3D | Object3D[], origin: ArrayLike<number>, direction: ArrayLike<number>, maxDistance = Infinity): RayHit[] {
    const meshes: Mesh[] = [];
    const roots = objects instanceof Scene ? objects.roots : Array.isArray(objects) ? objects : [objects];
    if (objects instanceof Scene) objects.update();
    for (const r of roots) {
      if (!(objects instanceof Scene)) { let top: Object3D = r; while (top.parent) top = top.parent; top.updateWorldMatrix(); }
      r.traverse((o) => { if (o instanceof Mesh && o.worldVisible && o.pickable) meshes.push(o); });
    }
    const dl = Math.hypot(direction[0], direction[1], direction[2]) || 1;
    const dir: V3 = [direction[0] / dl, direction[1] / dl, direction[2] / dl];
    const o: V3 = [origin[0], origin[1], origin[2]];
    const hits: RayHit[] = [];
    for (const mesh of meshes) Raycaster.testMesh(mesh, o, dir, maxDistance, hits);
    return hits.sort((a, b) => a.distance - b.distance);
  }

  /** The nearest hit, or null. */
  static first(objects: Scene | Object3D | Object3D[], origin: ArrayLike<number>, direction: ArrayLike<number>, maxDistance = Infinity): RayHit | null {
    return Raycaster.intersect(objects, origin, direction, maxDistance)[0] ?? null;
  }

  private static testMesh(mesh: Mesh, o: V3, dir: V3, maxDist: number, out: RayHit[]) {
    const g = mesh.geometry, pos = mesh.currentPositions(), idx = g.indices;      // currentPositions: includes blend shapes
    // local bounding sphere
    const { min, max } = g.bounds();
    const bc: V3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    const br = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2;
    const n = mesh.instanceCount;
    const full = new Float32Array(16);
    const inst = mesh instanceof InstancedMesh ? mesh : null;
    for (let ii = 0; ii < n; ii++) {
      if (inst) multiplyMatrices(mesh.worldMatrix, inst.matrices.subarray(ii * 32, ii * 32 + 16), full); else full.set(mesh.worldMatrix);
      // world-space sphere test first (cheap rejection, important for thousands of instances)
      const c = xform(full, bc);
      const sc = Math.max(Math.hypot(full[0], full[1], full[2]), Math.hypot(full[4], full[5], full[6]), Math.hypot(full[8], full[9], full[10]));
      const rr = br * sc;
      const ocx = c[0] - o[0], ocy = c[1] - o[1], ocz = c[2] - o[2];
      const tca = ocx * dir[0] + ocy * dir[1] + ocz * dir[2];
      const d2 = ocx * ocx + ocy * ocy + ocz * ocz - tca * tca;
      if (d2 > rr * rr || tca + rr < 0 || tca - rr > maxDist) continue;
      // triangles in local space (ray transformed by the inverse, direction left unnormalised so distances stay in world units)
      const inv = invertAffine(full);
      const lo = xform(inv, o), ld = xdir(inv, dir);
      let best = Infinity, bestTri = -1;
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const a = idx[t] * 3, b = idx[t + 1] * 3, cc = idx[t + 2] * 3;
        const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2];
        const e2x = pos[cc] - pos[a], e2y = pos[cc + 1] - pos[a + 1], e2z = pos[cc + 2] - pos[a + 2];
        const px = ld[1] * e2z - ld[2] * e2y, py = ld[2] * e2x - ld[0] * e2z, pz = ld[0] * e2y - ld[1] * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv_det = 1 / det;
        const tx = lo[0] - pos[a], ty = lo[1] - pos[a + 1], tz = lo[2] - pos[a + 2];
        const u = (tx * px + ty * py + tz * pz) * inv_det;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
        const v = (ld[0] * qx + ld[1] * qy + ld[2] * qz) * inv_det;
        if (v < 0 || u + v > 1) continue;
        const dist = (e2x * qx + e2y * qy + e2z * qz) * inv_det;
        if (dist > 1e-6 && dist < best && dist <= maxDist) { best = dist; bestTri = t / 3; }
      }
      if (bestTri < 0) continue;
      const t = bestTri * 3, ia = idx[t] * 3, ib = idx[t + 1] * 3, ic = idx[t + 2] * 3;
      const wa = xform(full, [pos[ia], pos[ia + 1], pos[ia + 2]]), wb = xform(full, [pos[ib], pos[ib + 1], pos[ib + 2]]), wc = xform(full, [pos[ic], pos[ic + 1], pos[ic + 2]]);
      const ux = wb[0] - wa[0], uy = wb[1] - wa[1], uz = wb[2] - wa[2], vx = wc[0] - wa[0], vy = wc[1] - wa[1], vz = wc[2] - wa[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      if (nx * dir[0] + ny * dir[1] + nz * dir[2] > 0) { nx = -nx; ny = -ny; nz = -nz; }
      out.push({ mesh, instanceId: ii, distance: best, point: [o[0] + dir[0] * best, o[1] + dir[1] * best, o[2] + dir[2] * best], normal: [nx, ny, nz], faceIndex: bestTri });
    }
  }
}

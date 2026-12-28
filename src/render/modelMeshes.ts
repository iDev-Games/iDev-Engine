import { buildModel, type ModelDef, type Vec3 } from '../modeling/model';
import { Geometry, geometryFromModel, geometryFromModelJoint } from './geometry';
import type { Material } from './material';
import { Mesh, Skeleton } from './sceneMesh';

/**
 * A model as a HIERARCHY of meshes, one per joint: the root joint is the body (its mesh is offset by minus `origin`, so the body's centre is the mesh's origin, ready
 * to hang on a physics body), every other joint that carries parts is a child mesh at its pivot (a wheel, a door, a bonnet: rotate its `quaternion` to open it), and
 * each joint's parts are split by MATERIAL KIND (the part name's first word: `glass`, `tyre`, `rim`, ... anything unlisted uses `fallback`) into one mesh per kind with
 * the part colours as vertex colours. This is how a procedural car becomes a drivable `Vehicle` (see `VehicleOptions.visual`) and a bonnet you can swing.
 */
export interface ModelMeshesOptions {
  /** A material per kind of part (the first word of the part name before the dot). */
  materials: Record<string, Material>;
  /** Kind used when a part's name has no entry in `materials` (default 'paint'). */
  fallback?: string;
  /** Model point that becomes the body's origin (the chassis centre). */
  origin?: Vec3;
  /** Joints that are wheels, in the order a `Vehicle` wants: front +X, front -X, rear +X, rear -X (default the car's `wheelFR, wheelFL, wheelRR, wheelRL`). */
  wheelJoints?: string[];
  /**
   * NESTED: every joint's mesh is a child of its parent joint's mesh at the joint's local offset (a character or an animal: turn a thigh and the shin follows). `root` names the
   * root joint (default 'root'); the result has no wheels and `nodes` holds every joint's mesh by name.
   */
  nested?: boolean;
  root?: string;
  /**
   * With `nested`: SKINNED instead of one rigid mesh per joint. The joints are plain nodes (still in `nodes`, rotate their `quaternion`) and every material kind is ONE skinned mesh whose vertices
   * follow up to four joints by the part weights (`Part.blend`, `LowPoly.loft({ bend })`), so an elbow, a knee, a waist or a neck bends without a seam. The renderer skins on the GPU; the cost
   * is the same as a rigid rig. `nodes[name]` are empty meshes (they only carry the transform); the skinned meshes are children of the root node and ignore their own transform.
   */
  skinned?: boolean;
}

export interface ModelMeshes {
  /** The body mesh (children: the other materials of the root joint, and the hinged parts). */
  body: Mesh;
  /** The wheels, in `wheelJoints` order; each is centred on its own pivot. */
  wheels: Mesh[];
  /** Every other joint's mesh by joint name (bonnet, doors...), already attached to the body at its pivot. Rotate `.quaternion` to open. */
  parts: Record<string, Mesh>;
  /** With `nested`: every joint's mesh by name (the root is `body`). */
  nodes?: Record<string, Mesh>;
}

/**
 * A static model as one Mesh per material kind, with NO joints (a prop, a weapon, an item): `geometryFromModel` merges every part into one geometry and so one material; this splits by
 * the first word of the part name (`glass.pane`, `metal.barrel`; unlisted names use `fallback`, default 'paint'), colours stay vertex colours. Add them all to a `Group`, or to a `socket`.
 */
export function meshesByKind(def: ModelDef, materials: Record<string, Material>, fallback = 'paint'): Mesh[] {
  const kindOf = (name: string) => { const k = name.split('.')[0]; return k in materials ? k : fallback; };
  const out: Mesh[] = [];
  for (const kind of new Set(def.parts.map((p) => kindOf(p.name)))) {
    const g = geometryFromModel({ ...def, parts: def.parts.filter((p) => kindOf(p.name) === kind) });
    const m = new Mesh(g, materials[kind]); m.name = kind; out.push(m);
  }
  return out;
}

export function meshesFromModel(def: ModelDef, o: ModelMeshesOptions): ModelMeshes {
  const origin = o.origin ?? [0, 0, 0], fallback = o.fallback ?? 'paint', wheelJoints = o.wheelJoints ?? ['wheelFR', 'wheelFL', 'wheelRR', 'wheelRL'];
  const rest = new Map<string, Vec3>();
  for (const j of def.joints) { const p = j.parent ? rest.get(j.parent)! : [0, 0, 0]; rest.set(j.name, [p[0] + j.offset[0], p[1] + j.offset[1], p[2] + j.offset[2]]); }
  const kindOf = (name: string) => { const k = name.split('.')[0]; return k in o.materials ? k : fallback; };
  const empty = () => new Mesh(new Geometry({ positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(0) }), o.materials[fallback]);
  const build = (joint: string, offset: Vec3): Mesh | null => {
    // a joint's parts are those bound to it, plus the ones whose mirror copy is bound to it; geometryFromModelJoint keeps only the triangles on this joint
    const mine = def.parts.filter((p) => p.joint === joint || p.mirrorTo === joint);
    let root: Mesh | null = null;
    for (const kind of new Set(mine.map((p) => kindOf(p.name)))) {
      const geo = geometryFromModelJoint({ ...def, parts: mine.filter((p) => kindOf(p.name) === kind) }, joint, offset);
      if (!geo) continue;
      const mesh = new Mesh(geo, o.materials[kind]);
      if (root) root.add(mesh); else root = mesh;
    }
    return root;
  };
  if (o.nested) {
    const nodes: Record<string, Mesh> = {}, rootName = o.root ?? 'root';
    for (const j of def.joints) {
      const m = (o.skinned ? null : build(j.name, [0, 0, 0])) ?? empty();
      m.name = j.name;
      nodes[j.name] = m;
      if (j.name === rootName || !j.parent) m.position = [rest.get(j.name)![0], rest.get(j.name)![1], rest.get(j.name)![2]];
      else { m.position = [j.offset[0], j.offset[1], j.offset[2]]; nodes[j.parent]?.add(m); }
    }
    if (o.skinned) {
      const nj = def.joints.length, ibm = new Float32Array(nj * 16), skel = new Skeleton(def.joints.map((j) => nodes[j.name]), ibm), ji = new Map(def.joints.map((j, i) => [j.name, i]));
      def.joints.forEach((j, k) => { const r = rest.get(j.name)!; ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -r[0], -r[1], -r[2], 1], k * 16); });   // bind pose: joint k sits at its rest position
      void ji;
      for (const kind of new Set(def.parts.map((p) => kindOf(p.name)))) {
        const b = buildModel({ ...def, parts: def.parts.filter((p) => kindOf(p.name) === kind) }, { weld: true });
        const n = b.vertexCount, f32 = new Float32Array(b.vertices), u8 = new Uint8Array(b.vertices), u32 = new Uint32Array(b.vertices);
        const positions = new Float32Array(n * 3), normals = new Float32Array(n * 3), colors = new Uint8Array(n * 4), joints = new Uint16Array(n * 4), weights = new Float32Array(n * 4);
        for (let v = 0; v < n; v++) {
          const own = u32[v * 8 + 7] & 255, r = rest.get(def.joints[own].name)!;                          // vertices are in their joint's frame: add the pivot to get the bind position
          positions[v * 3] = f32[v * 8] + r[0]; positions[v * 3 + 1] = f32[v * 8 + 1] + r[1]; positions[v * 3 + 2] = f32[v * 8 + 2] + r[2];
          normals.set(f32.subarray(v * 8 + 3, v * 8 + 6), v * 3);
          colors[v * 4] = u8[v * 32 + 24]; colors[v * 4 + 1] = u8[v * 32 + 25]; colors[v * 4 + 2] = u8[v * 32 + 26]; colors[v * 4 + 3] = 255;
          const w0 = b.skin ? b.skin[v * 2] : 0, w1 = b.skin ? b.skin[v * 2 + 1] : 0;
          let sum = 0;
          joints[v * 4] = own;
          for (let q = 0; q < 3; q++) { const wq = ((w1 >>> (8 * q)) & 255) / 255; joints[v * 4 + 1 + q] = wq > 0 ? (w0 >>> (8 * q)) & 255 : own; weights[v * 4 + 1 + q] = wq; sum += wq; }
          weights[v * 4] = Math.max(0, 1 - sum);
        }
        const mesh = new Mesh(new Geometry({ positions, normals, colors, joints, weights, indices: b.indices }), o.materials[kind]);
        mesh.skeleton = skel; mesh.frustumCulled = false;
        nodes[rootName].add(mesh);
      }
    }
    return { body: nodes[rootName], wheels: [], parts: nodes, nodes };
  }
  const body = build('root', [-origin[0], -origin[1], -origin[2]]) ?? empty();
  const wheels = wheelJoints.map((w) => build(w, [0, 0, 0]) ?? empty());
  const parts: Record<string, Mesh> = {};
  for (const j of def.joints) {
    if (j.name === 'root' || wheelJoints.includes(j.name)) continue;
    const m = build(j.name, [0, 0, 0]);
    if (!m) continue;
    const r = rest.get(j.name)!;
    m.position = [r[0] - origin[0], r[1] - origin[1], r[2] - origin[2]];
    body.add(m);
    parts[j.name] = m;
  }
  return { body, wheels, parts };
}

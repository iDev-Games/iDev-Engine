import { Geometry } from './geometry';
import { Material, Texture } from './material';
import { Mesh, composeMatrix } from './sceneMesh';

export interface GltfOptions {
  /** glTF is in metres, the engine in 0.5 m cells: 2 cells per metre by default. Multiply to resize the whole model. */
  scale?: number;
  position?: [number, number, number];
  quaternion?: [number, number, number, number];
  /** Where relative buffer / image URIs resolve from (set automatically when you pass a URL). */
  baseUrl?: string;
}

export interface GltfResult {
  /** One Mesh per mesh primitive of every node in the default scene, already placed (node transforms baked in). */
  meshes: Mesh[];
  materials: Material[];
  textures: Texture[];
  /** Things in the file this loader does not support (skins, animations, blend modes, sparse accessors...). */
  warnings: string[];
}

const COMPONENT: Record<number, { size: number; read: (dv: DataView, o: number) => number; max: number }> = {
  5120: { size: 1, read: (d, o) => d.getInt8(o), max: 127 },
  5121: { size: 1, read: (d, o) => d.getUint8(o), max: 255 },
  5122: { size: 2, read: (d, o) => d.getInt16(o, true), max: 32767 },
  5123: { size: 2, read: (d, o) => d.getUint16(o, true), max: 65535 },
  5125: { size: 4, read: (d, o) => d.getUint32(o, true), max: 4294967295 },
  5126: { size: 4, read: (d, o) => d.getFloat32(o, true), max: 1 },
};
const TYPE_N: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

const toSrgbByte = (lin: number) => Math.round(255 * Math.pow(Math.min(1, Math.max(0, lin)), 1 / 2.2));
const toSrgbHex = (c: ArrayLike<number>) => (toSrgbByte(c[0]) << 16) | (toSrgbByte(c[1]) << 8) | toSrgbByte(c[2]);

function mat4Mul(a: ArrayLike<number>, b: ArrayLike<number>): Float32Array {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}

async function bytesOf(uri: string, baseUrl: string): Promise<ArrayBuffer> {
  if (uri.startsWith('data:')) {
    const comma = uri.indexOf(',');
    const bin = atob(uri.slice(comma + 1));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  return (await fetch(new URL(uri, baseUrl || location.href).href)).arrayBuffer();
}

/**
 * Load a glTF 2.0 file (.glb or .gltf) as static meshes: node hierarchy, PBR factors (base colour, roughness, metalness, emissive),
 * base-colour textures, vertex colours, cut-out alpha. NOT supported (reported in `warnings`): skinning, animation, morph targets,
 * blended transparency, normal / occlusion / metallic-roughness textures, sparse accessors, cameras, lights.
 * `source` is a URL or the file's bytes. Add the result with `engine.scene.add(...result.meshes)`.
 * @experimental
 */
export async function loadGLTF(device: GPUDevice, source: string | ArrayBuffer, opts: GltfOptions = {}): Promise<GltfResult> {
  const warnings: string[] = [];
  let baseUrl = opts.baseUrl ?? '';
  let data: ArrayBuffer;
  if (typeof source === 'string') {
    data = await bytesOf(source, '');
    if (!opts.baseUrl) baseUrl = new URL(source, location.href).href;
  } else data = source;

  // ---- container: GLB or plain JSON
  let json: any, glbBin: ArrayBuffer | null = null;
  const head = new DataView(data);
  if (data.byteLength > 12 && head.getUint32(0, true) === 0x46546c67) {
    let o = 12;
    while (o + 8 <= data.byteLength) {
      const len = head.getUint32(o, true), type = head.getUint32(o + 4, true);
      const chunk = data.slice(o + 8, o + 8 + len);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
      else if (type === 0x004e4942 && !glbBin) glbBin = chunk;
      o += 8 + len + ((4 - (len % 4)) % 4);
    }
  } else json = JSON.parse(new TextDecoder().decode(data));
  if (!json || !json.asset) throw new Error('loadGLTF: not a glTF file');

  const buffers: ArrayBuffer[] = [];
  for (let i = 0; i < (json.buffers?.length ?? 0); i++) {
    const b = json.buffers[i];
    buffers.push(b.uri ? await bytesOf(b.uri, baseUrl) : glbBin ?? new ArrayBuffer(0));
  }

  const readAccessor = (idx: number): { data: Float32Array | Uint32Array; n: number; count: number } => {
    const a = json.accessors[idx];
    if (a.sparse) warnings.push('sparse accessors are not supported');
    const comp = COMPONENT[a.componentType], n = TYPE_N[a.type];
    const count: number = a.count;
    const isFloatOut = a.componentType !== 5125 || a.normalized;
    const out = isFloatOut ? new Float32Array(count * n) : new Uint32Array(count * n);
    if (a.bufferView === undefined) return { data: out, n, count };
    const bv = json.bufferViews[a.bufferView];
    const dv = new DataView(buffers[bv.buffer]);
    const stride: number = bv.byteStride || comp.size * n;
    const base: number = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    for (let i = 0; i < count; i++) for (let k = 0; k < n; k++) {
      let v = comp.read(dv, base + i * stride + k * comp.size);
      if (a.normalized && a.componentType !== 5126) v = Math.max(v / comp.max, -1);
      out[i * n + k] = v;
    }
    return { data: out, n, count };
  };

  // ---- textures (base colour only)
  const textures: Texture[] = [];
  const texCache = new Map<number, Texture>();
  const getTexture = async (texIndex: number): Promise<Texture | null> => {
    const t = json.textures?.[texIndex];
    if (!t || t.source === undefined) return null;
    if (texCache.has(t.source)) return texCache.get(t.source)!;
    const img = json.images[t.source];
    let blob: Blob;
    if (img.bufferView !== undefined) {
      const bv = json.bufferViews[img.bufferView];
      blob = new Blob([new Uint8Array(buffers[bv.buffer], bv.byteOffset ?? 0, bv.byteLength)], { type: img.mimeType ?? 'image/png' });
    } else blob = new Blob([await bytesOf(img.uri, baseUrl)], { type: img.mimeType ?? 'image/png' });
    const tex = await Texture.fromImage(device, blob);
    texCache.set(t.source, tex); textures.push(tex);
    return tex;
  };

  // ---- materials
  const materials: Material[] = [];
  const matCache = new Map<number, Material>();
  const defaultMat = new Material({ color: 0xffffff, roughness: 1, metalness: 1 });
  const getMaterial = async (idx: number | undefined): Promise<Material> => {
    if (idx === undefined) return defaultMat;
    if (matCache.has(idx)) return matCache.get(idx)!;
    const m = json.materials[idx], pbr = m.pbrMetallicRoughness ?? {};
    const mat = new Material({
      color: toSrgbHex(pbr.baseColorFactor ?? [1, 1, 1, 1]),
      roughness: pbr.roughnessFactor ?? 1,
      metalness: pbr.metallicFactor ?? 1,
      emissive: m.emissiveFactor ? toSrgbHex(m.emissiveFactor) : 0,
      alphaCutoff: m.alphaMode === 'MASK' ? (m.alphaCutoff ?? 0.5) : 0,
    });
    if (pbr.baseColorTexture) mat.map = await getTexture(pbr.baseColorTexture.index);
    if (m.alphaMode === 'BLEND') warnings.push(`material ${m.name ?? idx}: blended transparency is drawn opaque`);
    if (m.normalTexture || m.occlusionTexture || pbr.metallicRoughnessTexture) warnings.push(`material ${m.name ?? idx}: normal / occlusion / metallic-roughness textures are ignored`);
    matCache.set(idx, mat); materials.push(mat);
    return mat;
  };

  // ---- geometry per primitive (shared by every node that uses the mesh)
  const geoCache = new Map<string, Geometry>();
  const getGeometry = (meshIdx: number, primIdx: number): Geometry | null => {
    const key = meshIdx + ':' + primIdx;
    if (geoCache.has(key)) return geoCache.get(key)!;
    const p = json.meshes[meshIdx].primitives[primIdx];
    if ((p.mode ?? 4) !== 4) { warnings.push(`mesh ${meshIdx}: only triangle lists are supported (mode ${p.mode})`); return null; }
    if (p.attributes.POSITION === undefined) return null;
    if (p.attributes.JOINTS_0 !== undefined) warnings.push(`mesh ${meshIdx}: skinning is not supported (drawn in its bind pose)`);
    if (p.targets) warnings.push(`mesh ${meshIdx}: morph targets are not supported`);
    const pos = readAccessor(p.attributes.POSITION).data as Float32Array;
    const nrm = p.attributes.NORMAL !== undefined ? (readAccessor(p.attributes.NORMAL).data as Float32Array) : undefined;
    const uv = p.attributes.TEXCOORD_0 !== undefined ? (readAccessor(p.attributes.TEXCOORD_0).data as Float32Array) : undefined;
    let colors: Uint8Array | undefined;
    if (p.attributes.COLOR_0 !== undefined) {
      const c = readAccessor(p.attributes.COLOR_0);
      colors = new Uint8Array(c.count * 4);
      for (let i = 0; i < c.count; i++) {
        for (let k = 0; k < 3; k++) colors[i * 4 + k] = toSrgbByte((c.data as Float32Array)[i * c.n + k]);   // glTF vertex colours are linear
        colors[i * 4 + 3] = 255;
      }
    }
    const idx = p.indices !== undefined ? Uint32Array.from(readAccessor(p.indices).data) : undefined;
    const g = new Geometry({ positions: pos, normals: nrm, uvs: uv, colors, indices: idx });
    geoCache.set(key, g);
    return g;
  };

  // ---- walk the default scene
  const s = opts.scale ?? 2;
  const root = composeMatrix(opts.position ?? [0, 0, 0], opts.quaternion ?? [0, 0, 0, 1], [s, s, s]);
  const meshes: Mesh[] = [];
  if (json.animations?.length) warnings.push('animations are not supported');
  const visit = async (ni: number, parent: Float32Array) => {
    const node = json.nodes[ni];
    const local = node.matrix
      ? Float32Array.from(node.matrix)
      : composeMatrix(node.translation ?? [0, 0, 0], node.rotation ?? [0, 0, 0, 1], node.scale ?? [1, 1, 1]);
    const world = mat4Mul(parent, local);
    if (node.mesh !== undefined) {
      const prims = json.meshes[node.mesh].primitives;
      for (let pi = 0; pi < prims.length; pi++) {
        const geo = getGeometry(node.mesh, pi);
        if (!geo) continue;
        const mesh = new Mesh(geo, await getMaterial(prims[pi].material));
        mesh.name = node.name ?? json.meshes[node.mesh].name ?? '';
        mesh.setMatrix(world);
        meshes.push(mesh);
      }
    }
    for (const c of node.children ?? []) await visit(c, world);
  };
  const sceneNodes: number[] = json.scenes?.[json.scene ?? 0]?.nodes ?? (json.nodes ? json.nodes.map((_: unknown, i: number) => i) : []);
  for (const n of sceneNodes) await visit(n, root);
  return { meshes, materials, textures, warnings: [...new Set(warnings)] };
}

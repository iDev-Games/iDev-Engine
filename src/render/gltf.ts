import { AnimationClip, type AnimationTrack } from './animation';
import { decodeMeshoptBuffer } from './meshopt';
import { Geometry } from './geometry';
import { Material, Texture } from './material';
import { Group, Mesh, Object3D, Skeleton } from './sceneMesh';

export interface GltfOptions {
  /** glTF is in metres, the engine in 0.5 m cells: 2 cells per metre by default. Multiply to resize the whole model. */
  scale?: number;
  position?: [number, number, number];
  quaternion?: [number, number, number, number];
  /** Where relative buffer / image URIs resolve from (set automatically when you pass a URL). */
  baseUrl?: string;
  /**
   * A Draco decoder for `KHR_draco_mesh_compression` files. The engine ships none (the decoder is a 300 KB WASM module, and the engine has no
   * dependencies): plug in Google's `draco3d` or `DRACOLoader` decoder and adapt it to this callback. It receives the compressed bytes and the
   * attribute ids (`{ POSITION: 0, NORMAL: 1, ... }`) and returns the indices and each attribute as floats with its item size. Without it a Draco file
   * is refused with a message that says how to convert it (meshopt, which loads natively, compresses just as well).
   */
  draco?: (compressed: Uint8Array, attributeIds: Record<string, number>) => Promise<{ indices: Uint32Array | Uint16Array; attributes: Record<string, { data: Float32Array; itemSize: number }> }>;
}

export interface GltfResult {
  /** The whole model as one hierarchy (nodes, meshes, skeleton joints). `engine.scene.add(result.root)`; move or scale it to place the model. */
  root: Group;
  /** Every mesh primitive in the model, children of the nodes in `root` (handy for changing materials). Adding one to a scene adds the whole hierarchy. */
  meshes: Mesh[];
  materials: Material[];
  textures: Texture[];
  /** Keyframe animations of the file. Play with an `AnimationMixer` (`mixer.play(result.animations[0])`). */
  animations: AnimationClip[];
  /** The file's `asset` block (generator, copyright, extras). */
  asset: Record<string, unknown>;
  /** Things in the file this loader does not support (morph targets, sparse accessors, texture transforms...). */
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
 * Load a glTF 2.0 file (.glb or .gltf): the node hierarchy, meshes with PBR materials (base-colour, normal, metallic-roughness, emissive
 * and occlusion textures, vertex colours, cut-out and blended alpha), skins (skeletal animation) and keyframe animations of node
 * translation / rotation / scale. NOT supported (reported in `warnings`): morph targets, sparse accessors, texture transforms, second UV
 * sets, cubic-spline interpolation (read as linear), cameras, lights. `source` is a URL or the file's bytes.
 * Place it with `engine.scene.add(result.root)`; animate it with an `AnimationMixer`.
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

  // ---- extensions: refuse what we cannot decode (with the way out), warn about what we ignore
  const required: string[] = json.extensionsRequired ?? [];
  if (required.includes('KHR_draco_mesh_compression') && !opts.draco) throw new Error('loadGLTF: this file is Draco-compressed (KHR_draco_mesh_compression), which iDev Engine does not bundle a decoder for. Either pass your own as the `draco` option of loadGLTF (see GltfOptions), or re-export the file uncompressed or with meshopt (gltfpack -i in.glb -o out.glb -cc), which loads natively.');
  if (required.includes('KHR_texture_basisu')) warnings.push('KTX2 / Basis textures (KHR_texture_basisu) are not supported: those textures are skipped; re-export with PNG or JPEG textures');
  const unknownRequired = required.filter((e) => !['EXT_meshopt_compression', 'KHR_draco_mesh_compression', 'KHR_mesh_quantization', 'KHR_texture_transform', 'KHR_materials_emissive_strength', 'KHR_texture_basisu'].includes(e));
  if (unknownRequired.length) warnings.push('required extensions not supported: ' + unknownRequired.join(', '));

  const buffers: ArrayBuffer[] = [];
  for (let i = 0; i < (json.buffers?.length ?? 0); i++) {
    const b = json.buffers[i];
    buffers.push(b.uri ? await bytesOf(b.uri, baseUrl) : glbBin ?? new ArrayBuffer(0));
  }

  // EXT_meshopt_compression: a compressed buffer view is decoded once into plain bytes that stand in for the view
  const decodedViews = new Map<number, ArrayBuffer>();
  const viewBytes = (bvIdx: number): { buf: ArrayBuffer; offset: number; stride: number | undefined } => {
    const bv = json.bufferViews[bvIdx];
    const ext = bv.extensions?.EXT_meshopt_compression;
    if (!ext) return { buf: buffers[bv.buffer], offset: bv.byteOffset ?? 0, stride: bv.byteStride };
    let d = decodedViews.get(bvIdx);
    if (!d) {
      const src = new Uint8Array(buffers[ext.buffer], ext.byteOffset ?? 0, ext.byteLength);
      const out = decodeMeshoptBuffer(ext.count, ext.byteStride, src, ext.mode, ext.filter ?? 'NONE');
      d = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
      decodedViews.set(bvIdx, d);
    }
    return { buf: d, offset: 0, stride: ext.mode === 'ATTRIBUTES' ? ext.byteStride : undefined };
  };

  const readAccessor = (idx: number): { data: Float32Array | Uint32Array; n: number; count: number } => {
    const a = json.accessors[idx];
    if (a.sparse) warnings.push('sparse accessors are not supported');
    const comp = COMPONENT[a.componentType], n = TYPE_N[a.type];
    const count: number = a.count;
    const isFloatOut = a.componentType !== 5125 || a.normalized;
    const out = isFloatOut ? new Float32Array(count * n) : new Uint32Array(count * n);
    if (a.bufferView === undefined) return { data: out, n, count };
    const view = viewBytes(a.bufferView);
    const dv = new DataView(view.buf);
    const stride: number = view.stride || comp.size * n;
    const base: number = view.offset + (a.byteOffset ?? 0);
    for (let i = 0; i < count; i++) for (let k = 0; k < n; k++) {
      let v = comp.read(dv, base + i * stride + k * comp.size);
      if (a.normalized && a.componentType !== 5126) v = Math.max(v / comp.max, -1);
      out[i * n + k] = v;
    }
    return { data: out, n, count };
  };

  // ---- textures (the same image can be colour data in one slot and linear data in another)
  const textures: Texture[] = [];
  const texCache = new Map<string, Texture>();
  const getTexture = async (texIndex: number, srgb: boolean): Promise<Texture | null> => {
    const t = json.textures?.[texIndex];
    if (!t || t.source === undefined) return null;
    const ckey = t.source + (srgb ? ':srgb' : ':linear');
    if (texCache.has(ckey)) return texCache.get(ckey)!;
    const img = json.images[t.source];
    let blob: Blob;
    if (img.bufferView !== undefined) {
      const bv = json.bufferViews[img.bufferView];
      blob = new Blob([new Uint8Array(buffers[bv.buffer], bv.byteOffset ?? 0, bv.byteLength)], { type: img.mimeType ?? 'image/png' });
    } else blob = new Blob([await bytesOf(img.uri, baseUrl)], { type: img.mimeType ?? 'image/png' });
    const tex = await Texture.fromImage(device, blob, { srgb });
    texCache.set(ckey, tex); textures.push(tex);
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
      emissiveIntensity: m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1,
      alphaCutoff: m.alphaMode === 'MASK' ? (m.alphaCutoff ?? 0.5) : 0,
    });
    if (pbr.baseColorTexture) mat.map = await getTexture(pbr.baseColorTexture.index, true);
    if (m.normalTexture) { mat.normalMap = await getTexture(m.normalTexture.index, false); mat.normalScale = m.normalTexture.scale ?? 1; }
    if (pbr.metallicRoughnessTexture) mat.metalnessRoughnessMap = await getTexture(pbr.metallicRoughnessTexture.index, false);
    if (m.emissiveTexture) mat.emissiveMap = await getTexture(m.emissiveTexture.index, true);
    if (m.occlusionTexture) mat.aoMap = await getTexture(m.occlusionTexture.index, false);
    if (m.alphaMode === 'BLEND') { mat.transparent = true; mat.opacity = pbr.baseColorFactor?.[3] ?? 1; }
    for (const slot of [pbr.baseColorTexture, pbr.metallicRoughnessTexture, m.normalTexture, m.emissiveTexture, m.occlusionTexture]) {
      if (slot && (slot.texCoord ?? 0) !== 0) warnings.push(`material ${m.name ?? idx}: only TEXCOORD_0 is supported`);
      if (slot?.extensions?.KHR_texture_transform) warnings.push(`material ${m.name ?? idx}: KHR_texture_transform is ignored`);
    }
    matCache.set(idx, mat); materials.push(mat);
    return mat;
  };

  // ---- geometry per primitive (shared by every node that uses the mesh)
  // Draco: decode every compressed primitive up front (the decoder is async), keyed like the geometry cache
  const dracoOut = new Map<string, { indices: Uint32Array; attrs: Record<string, { data: Float32Array; itemSize: number }> }>();
  if (opts.draco) {
    for (let mi = 0; mi < (json.meshes?.length ?? 0); mi++) for (let pi = 0; pi < json.meshes[mi].primitives.length; pi++) {
      const ext = json.meshes[mi].primitives[pi].extensions?.KHR_draco_mesh_compression;
      if (!ext) continue;
      const bv = json.bufferViews[ext.bufferView];
      const out = await opts.draco(new Uint8Array(buffers[bv.buffer], bv.byteOffset ?? 0, bv.byteLength), ext.attributes);
      dracoOut.set(mi + ':' + pi, { indices: Uint32Array.from(out.indices), attrs: out.attributes });
    }
  }
  const geoCache = new Map<string, Geometry>();
  const getGeometry = (meshIdx: number, primIdx: number): Geometry | null => {
    const key = meshIdx + ':' + primIdx;
    if (geoCache.has(key)) return geoCache.get(key)!;
    const p = json.meshes[meshIdx].primitives[primIdx];
    if ((p.mode ?? 4) !== 4) { warnings.push(`mesh ${meshIdx}: only triangle lists are supported (mode ${p.mode})`); return null; }
    if (p.attributes.POSITION === undefined) return null;
    const dr = dracoOut.get(key);
    const acc = (sem: string): { data: Float32Array | Uint32Array; n: number; count: number } => {
      if (dr) { const a = dr.attrs[sem]; return { data: a.data, n: a.itemSize, count: a.data.length / a.itemSize }; }
      return readAccessor(p.attributes[sem]);
    };
    const pos = acc('POSITION').data as Float32Array;
    const nrm = p.attributes.NORMAL !== undefined ? (acc('NORMAL').data as Float32Array) : undefined;
    const uv = p.attributes.TEXCOORD_0 !== undefined ? (acc('TEXCOORD_0').data as Float32Array) : undefined;
    let colors: Uint8Array | undefined;
    if (p.attributes.COLOR_0 !== undefined) {
      const c = acc('COLOR_0');
      colors = new Uint8Array(c.count * 4);
      for (let i = 0; i < c.count; i++) {
        for (let k = 0; k < 3; k++) colors[i * 4 + k] = toSrgbByte((c.data as Float32Array)[i * c.n + k]);   // glTF vertex colours are linear
        colors[i * 4 + 3] = 255;
      }
    }
    let joints: Uint16Array | undefined, weights: Float32Array | undefined;
    if (p.attributes.JOINTS_0 !== undefined && p.attributes.WEIGHTS_0 !== undefined) {
      joints = Uint16Array.from(acc('JOINTS_0').data);
      weights = Float32Array.from(acc('WEIGHTS_0').data);
      if (p.attributes.JOINTS_1 !== undefined) warnings.push(`mesh ${meshIdx}: only 4 joint influences per vertex are used`);
    }
    const idx = dr ? dr.indices : p.indices !== undefined ? Uint32Array.from(readAccessor(p.indices).data) : undefined;
    // morph targets (blend shapes): position and normal offsets per target, names from mesh.extras.targetNames
    let morphTargets: { positions: Float32Array; normals?: Float32Array; name?: string }[] | undefined;
    if (p.targets?.length) {
      const names: string[] | undefined = json.meshes[meshIdx].extras?.targetNames;
      morphTargets = [];
      for (let ti = 0; ti < p.targets.length; ti++) {
        const tg = p.targets[ti];
        if (ti >= 8) { warnings.push(`mesh ${meshIdx}: only the first 8 morph targets are used`); break; }
        if (tg.POSITION === undefined) { morphTargets.push({ positions: new Float32Array(pos.length) }); continue; }
        morphTargets.push({
          positions: Float32Array.from(readAccessor(tg.POSITION).data as Float32Array),
          normals: tg.NORMAL !== undefined && nrm ? Float32Array.from(readAccessor(tg.NORMAL).data as Float32Array) : undefined,
          name: names?.[ti],
        });
      }
    }
    const g = new Geometry({ positions: pos, normals: nrm, uvs: uv, colors, indices: idx, joints, weights, morphTargets });
    geoCache.set(key, g);
    return g;
  };

  // ---- the node hierarchy: one Object3D per node, meshes as their children
  const root = new Group();
  const s = opts.scale ?? 2;
  root.name = 'gltf';
  root.position = opts.position ?? [0, 0, 0];
  root.quaternion = opts.quaternion ?? [0, 0, 0, 1];
  root.scale = [s, s, s];
  const nodes: Object3D[] = (json.nodes ?? []).map((n: any) => {
    const o = new Group();
    o.name = n.name ?? '';
    if (n.matrix) o.setMatrix(n.matrix);
    else { o.position = n.translation ?? [0, 0, 0]; o.quaternion = n.rotation ?? [0, 0, 0, 1]; o.scale = n.scale ?? [1, 1, 1]; }
    return o;
  });
  (json.nodes ?? []).forEach((n: any, i: number) => { for (const c of n.children ?? []) nodes[i].add(nodes[c]); });
  const sceneNodes: number[] = json.scenes?.[json.scene ?? 0]?.nodes ?? (json.nodes ? json.nodes.map((_: unknown, i: number) => i) : []);
  const hasParent = new Set<number>();
  (json.nodes ?? []).forEach((n: any) => (n.children ?? []).forEach((c: number) => hasParent.add(c)));
  for (const i of sceneNodes) if (!hasParent.has(i)) root.add(nodes[i]);

  // skins
  const skelCache = new Map<number, Skeleton>();
  const getSkeleton = (skinIdx: number): Skeleton => {
    let sk = skelCache.get(skinIdx);
    if (!sk) {
      const skin = json.skins[skinIdx];
      const n = skin.joints.length;
      const ibm = skin.inverseBindMatrices !== undefined ? Float32Array.from(readAccessor(skin.inverseBindMatrices).data) : new Float32Array(n * 16);
      if (skin.inverseBindMatrices === undefined) for (let k = 0; k < n; k++) { ibm[k * 16] = ibm[k * 16 + 5] = ibm[k * 16 + 10] = ibm[k * 16 + 15] = 1; }
      sk = new Skeleton(skin.joints.map((j: number) => nodes[j]), ibm);
      skelCache.set(skinIdx, sk);
    }
    return sk;
  };

  const meshes: Mesh[] = [];
  for (let ni = 0; ni < (json.nodes ?? []).length; ni++) {
    const node = json.nodes[ni];
    if (node.mesh === undefined) continue;
    const prims = json.meshes[node.mesh].primitives;
    for (let pi = 0; pi < prims.length; pi++) {
      const geo = getGeometry(node.mesh, pi);
      if (!geo) continue;
      const mesh = new Mesh(geo, await getMaterial(prims[pi].material));
      mesh.name = node.name ?? json.meshes[node.mesh].name ?? '';
      if (node.skin !== undefined && geo.isSkinned) mesh.skeleton = getSkeleton(node.skin);
      const w0: number[] | undefined = node.weights ?? json.meshes[node.mesh].weights;     // initial blend-shape weights
      if (w0) for (let i = 0; i < mesh.morphWeights.length; i++) mesh.morphWeights[i] = w0[i] ?? 0;
      nodes[ni].add(mesh);
      meshes.push(mesh);
    }
  }
  root.updateWorldMatrix();

  // ---- animations
  const animations: AnimationClip[] = [];
  for (let ai = 0; ai < (json.animations?.length ?? 0); ai++) {
    const an = json.animations[ai];
    const tracks: AnimationTrack[] = [];
    for (const ch of an.channels ?? []) {
      const target = nodes[ch.target?.node];
      const path = ch.target?.path;
      if (!target) continue;
      if (path !== 'translation' && path !== 'rotation' && path !== 'scale' && path !== 'weights') { warnings.push(`animation "${an.name ?? ai}": "${path}" tracks are not supported`); continue; }
      const sampler = an.samplers[ch.sampler];
      const times = readAccessor(sampler.input).data as Float32Array;
      let values = readAccessor(sampler.output).data as Float32Array;
      // a weights track holds one value per morph target per key (the number of targets of the node's mesh)
      const nTargets = path === 'weights' ? Math.max(1, Math.round(values.length / (times.length * (sampler.interpolation === 'CUBICSPLINE' ? 3 : 1)))) : 0;
      const stride = path === 'weights' ? nTargets : path === 'rotation' ? 4 : 3;
      if (sampler.interpolation === 'CUBICSPLINE') {          // keys are (in-tangent, value, out-tangent): keep the values, read as linear
        const v = new Float32Array(times.length * stride);
        for (let k = 0; k < times.length; k++) for (let c = 0; c < stride; c++) v[k * stride + c] = values[(k * 3 + 1) * stride + c];
        values = v;
        warnings.push('cubic-spline animation is read as linear');
      }
      tracks.push({ target, path, times, values, interpolation: sampler.interpolation === 'STEP' ? 'STEP' : 'LINEAR', stride: path === 'weights' ? nTargets : undefined });
    }
    animations.push(new AnimationClip(an.name ?? 'clip' + ai, tracks));
  }
  return { root, meshes, materials, textures, animations, asset: json.asset, warnings: [...new Set(warnings)] };
}

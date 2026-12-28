// Depth-only shadow caster for scene meshes (see mesh.wgsl). Reads only the world matrix out of the shared mesh uniform.
struct Light { vp: mat4x4<f32>, params: vec4<f32> };
struct MeshW {
  world: mat4x4<f32>, worldN: mat4x4<f32>, color: vec4<f32>, emissive: vec4<f32>, params: vec4<f32>, maps: vec4<f32>, extra: vec4<f32>,
  morphW: array<vec4<f32>, 2>, morph: vec4<f32>, wind: vec4<f32>, windT: vec4<f32>,           // same layout as MeshU in mesh.wgsl
};
@group(0) @binding(0) var<uniform> light: Light;
@group(0) @binding(1) var<storage, read> mats: array<mat4x4<f32>>;
@group(0) @binding(2) var<uniform> mw: MeshW;
@group(0) @binding(3) var<storage, read> jointMats: array<mat4x4<f32>>;   // skinned meshes only (entry point vsSkin)
@group(0) @binding(4) var<storage, read> morphD: array<vec4<f32>>;          // blend-shape offsets (dummy when none)
@group(0) @binding(5) var baseTex: texture_2d<f32>;                          // rigid meshes with an alpha cutoff: the shadow of a leaf card is the leaf, not the card
@group(0) @binding(6) var baseSamp: sampler;
struct ShadowVS { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32>, @location(1) @interpolate(flat) fade: vec2<f32> };

fn morphedPos(p: vec3<f32>, vid: u32) -> vec3<f32> {
  var pm = p;
  let mcount = u32(mw.morph.x);
  for (var t = 0u; t < mcount; t++) {
    let w = mw.morphW[t >> 2u][t & 3u];
    if (w != 0.0) { pm += morphD[(t * u32(mw.morph.y) + vid) * 2u].xyz * w; }
  }
  return pm;
}

/// The same wind as mesh.wgsl, so the shadow sways with the leaves.
fn windOffset(origin: vec3<f32>, local: vec3<f32>, world: vec3<f32>) -> vec3<f32> {
  if (mw.wind.x <= 0.0) { return vec3<f32>(0.0); }
  let h = clamp(local.y / mw.wind.w, 0.0, 1.0);
  let w = h * h;
  let t = mw.windT.x * mw.wind.z;
  let k = mw.wind.y;
  let wave = sin(t + dot(origin.xz, vec2<f32>(0.71, 0.42)) * k) + 0.5 * sin(t * 1.73 + dot(origin.xz, vec2<f32>(-0.33, 0.94)) * k * 1.9 + local.y * 0.4);
  let gust = 0.65 + 0.35 * sin(t * 0.21 + dot(origin.xz, vec2<f32>(0.1, 0.07)) * k);
  let s = mw.wind.x * w * gust;
  return vec3<f32>(wave * 0.85 * s, -abs(wave) * 0.12 * s, wave * 0.4 * s + 0.3 * s * sin(t * 2.3 + world.x * 0.9));
}

@vertex
fn vs(@location(0) p: vec3<f32>, @location(2) uv: vec2<f32>, @builtin(instance_index) inst: u32, @builtin(vertex_index) vid: u32) -> ShadowVS {
  let m = mw.world * mats[inst * 2u];
  let lp = morphedPos(p, vid);
  var wp = (m * vec4<f32>(lp, 1.0)).xyz;
  wp += windOffset(m[3].xyz, lp, wp);
  var o: ShadowVS;
  o.pos = light.vp * vec4<f32>(wp, 1.0);
  o.uv = uv;
  let nmm = mats[inst * 2u + 1u];                      // LOD cross-fade, as in mesh.wgsl: the unused w components of the instance's normal matrix
  o.fade = vec2<f32>(nmm[0].w, nmm[1].w);
  return o;
}

@fragment
fn fsShadow(in: ShadowVS) {
  if (in.fade.y > 0.0) {
    // a shadow does not dither (the shadow map is not temporally averaged, so a dithered shadow shows as a hatched patch on the ground): the level that is more than half visible casts it whole
    if (in.fade.y - in.fade.x < 0.5) { discard; }
  }
  if (mw.emissive.w > 0.0 && mw.params.z > 0.5) {
    let a = textureSampleLevel(baseTex, baseSamp, in.uv, 1.0).a * mw.color.a;
    if (a < mw.emissive.w) { discard; }
  }
}

@vertex
fn vsSkin(@location(0) p: vec3<f32>, @location(4) j: vec4<u32>, @location(5) w: vec4<f32>, @builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let sk = jointMats[j.x] * w.x + jointMats[j.y] * w.y + jointMats[j.z] * w.z + jointMats[j.w] * w.w;
  return light.vp * sk * vec4<f32>(morphedPos(p, vid), 1.0);
}

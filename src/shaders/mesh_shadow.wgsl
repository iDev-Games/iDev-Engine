// Depth-only shadow caster for scene meshes (see mesh.wgsl). Reads only the world matrix out of the shared mesh uniform.
struct Light { vp: mat4x4<f32>, params: vec4<f32> };
struct MeshW {
  world: mat4x4<f32>, worldN: mat4x4<f32>, color: vec4<f32>, emissive: vec4<f32>, params: vec4<f32>, maps: vec4<f32>, extra: vec4<f32>,
  morphW: array<vec4<f32>, 2>, morph: vec4<f32>,           // same layout as MeshU in mesh.wgsl
};
@group(0) @binding(0) var<uniform> light: Light;
@group(0) @binding(1) var<storage, read> mats: array<mat4x4<f32>>;
@group(0) @binding(2) var<uniform> mw: MeshW;
@group(0) @binding(3) var<storage, read> jointMats: array<mat4x4<f32>>;   // skinned meshes only (entry point vsSkin)
@group(0) @binding(4) var<storage, read> morphD: array<vec4<f32>>;          // blend-shape offsets (dummy when none)

fn morphedPos(p: vec3<f32>, vid: u32) -> vec3<f32> {
  var pm = p;
  let mcount = u32(mw.morph.x);
  for (var t = 0u; t < mcount; t++) {
    let w = mw.morphW[t >> 2u][t & 3u];
    if (w != 0.0) { pm += morphD[(t * u32(mw.morph.y) + vid) * 2u].xyz * w; }
  }
  return pm;
}

@vertex
fn vs(@location(0) p: vec3<f32>, @builtin(instance_index) inst: u32, @builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  return light.vp * mw.world * mats[inst * 2u] * vec4<f32>(morphedPos(p, vid), 1.0);
}

@vertex
fn vsSkin(@location(0) p: vec3<f32>, @location(4) j: vec4<u32>, @location(5) w: vec4<f32>, @builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let sk = jointMats[j.x] * w.x + jointMats[j.y] * w.y + jointMats[j.z] * w.z + jointMats[j.w] * w.w;
  return light.vp * sk * vec4<f32>(morphedPos(p, vid), 1.0);
}

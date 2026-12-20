// Depth-only shadow caster for scene meshes (see mesh.wgsl). Reads only the world matrix out of the shared mesh uniform.
struct Light { vp: mat4x4<f32>, params: vec4<f32> };
struct MeshW { world: mat4x4<f32> };
@group(0) @binding(0) var<uniform> light: Light;
@group(0) @binding(1) var<storage, read> mats: array<mat4x4<f32>>;
@group(0) @binding(2) var<uniform> mw: MeshW;
@group(0) @binding(3) var<storage, read> jointMats: array<mat4x4<f32>>;   // skinned meshes only (entry point vsSkin)

@vertex
fn vs(@location(0) p: vec3<f32>, @builtin(instance_index) inst: u32) -> @builtin(position) vec4<f32> {
  return light.vp * mw.world * mats[inst * 2u] * vec4<f32>(p, 1.0);
}

@vertex
fn vsSkin(@location(0) p: vec3<f32>, @location(4) j: vec4<u32>, @location(5) w: vec4<f32>) -> @builtin(position) vec4<f32> {
  let sk = jointMats[j.x] * w.x + jointMats[j.y] * w.y + jointMats[j.z] * w.z + jointMats[j.w] * w.w;
  return light.vp * sk * vec4<f32>(p, 1.0);
}

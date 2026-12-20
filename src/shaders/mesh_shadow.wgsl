// Depth-only shadow caster for scene meshes (see mesh.wgsl).
struct Light { vp: mat4x4<f32>, params: vec4<f32> };
@group(0) @binding(0) var<uniform> light: Light;
@group(0) @binding(1) var<storage, read> mats: array<mat4x4<f32>>;

@vertex
fn vs(@location(0) p: vec3<f32>, @builtin(instance_index) inst: u32) -> @builtin(position) vec4<f32> {
  return light.vp * mats[inst * 2u] * vec4<f32>(p, 1.0);
}

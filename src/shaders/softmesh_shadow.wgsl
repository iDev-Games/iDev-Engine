// Depth-only caster for soft meshes (vertex pulling from the skinned positions).
struct Light { vp: mat4x4<f32>, params: vec4<f32> };
@group(0) @binding(0) var<uniform> light: Light;
@group(0) @binding(1) var<storage, read> outPos: array<vec4<f32>>;

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
  return light.vp * vec4<f32>(outPos[vi].xyz, 1.0);
}
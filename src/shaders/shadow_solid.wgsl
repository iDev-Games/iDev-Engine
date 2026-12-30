// Shadow CASTER for solid / grain particles: depth-only cubes from the sun's point of view.
struct Light {
  vp: mat4x4<f32>,
  params: vec4<f32>,   // w = solid particle count (higher ids are water, which casts no shadow)
};
@group(0) @binding(0) var<uniform> light: Light;
@group(0) @binding(1) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> held: array<vec4<u32>>;
struct Part { r0: vec4<f32>, r1: vec4<f32>, r2: vec4<f32> };
@group(0) @binding(4) var<uniform> heldParts: array<Part, 1280>;

const FN = array<vec3<f32>, 6>(
  vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(-1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0),
  vec3<f32>(0.0, -1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 0.0, -1.0));
const FT = array<vec3<f32>, 6>(
  vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 0.0, 1.0),
  vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0));
const FB = array<vec3<f32>, 6>(
  vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0),
  vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0));
const QUAD = array<vec2<f32>, 6>(
  vec2<f32>(-0.5, -0.5), vec2<f32>(0.5, -0.5), vec2<f32>(-0.5, 0.5),
  vec2<f32>(-0.5, 0.5), vec2<f32>(0.5, -0.5), vec2<f32>(0.5, 0.5));

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> @builtin(position) vec4<f32> {
  let p = pos[ii];
  if (bitcast<u32>(p.w) >= u32(light.params.w) || (vel[ii].w < -1.5 && vel[ii].w > -2.5)) { return vec4<f32>(2.0, 2.0, 2.0, 1.0); }   // water, or a dead particle
  let face = vi / 6u;
  let uv = QUAD[vi % 6u];
  // Axis-aligned for every particle: close enough for a shadow silhouette, and cheap.
  let size = select(0.8, 1.0, vel[ii].w > 1.15);
  var local = (FN[face] * 0.5 + FT[face] * uv.x + FB[face] * uv.y) * size;
  if (vel[ii].w < -2.5) {                                  // held: turned with its part
    let part = held[bitcast<u32>(p.w)].y;
    if (part > 0u) {
      let m = heldParts[part - 1u];
      local = vec3<f32>(dot(m.r0.xyz, local), dot(m.r1.xyz, local), dot(m.r2.xyz, local));
    }
  }
  let world = p.xyz + local;
  return light.vp * vec4<f32>(world, 1.0);
}

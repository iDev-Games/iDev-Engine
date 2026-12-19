// Shadow CASTER for crowds: skin each visible soldier exactly like the main pass, but only write depth from the sun.
struct Light {
  vp: mat4x4<f32>,
  params: vec4<f32>,
};
override JOINTS: u32 = 13u;

@group(0) @binding(0) var<uniform> light: Light;
@group(0) @binding(1) var<storage, read> jointMats: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> visible: array<u32>;

fn variantVisible(group: u32, sid: u32) -> bool {
  if (group == 0u) { return true; }
  let key = select(group, group - 7u, group >= 8u);
  let h = fract(sin(f32(sid) * (12.9898 + f32(key) * 7.13) + f32(key) * 3.1) * 43758.5453);
  let p = f32(key) / 8.0;
  let lo = h < p;
  let hi = h >= p;
  return select(lo, hi, group >= 8u);
}

@vertex
fn vs(@location(0) p: vec3<f32>, @location(3) packed: u32, @builtin(instance_index) inst: u32) -> @builtin(position) vec4<f32> {
  let sid = visible[inst];
  let base = (sid * JOINTS + (packed & 255u)) * 3u;
  let r0 = jointMats[base]; let r1 = jointMats[base + 1u]; let r2 = jointMats[base + 2u];
  let wp = vec3<f32>(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
  if (!variantVisible(packed >> 28u, sid)) { return vec4<f32>(2.0, 2.0, 2.0, 1.0); }
  return light.vp * vec4<f32>(wp, 1.0);
}

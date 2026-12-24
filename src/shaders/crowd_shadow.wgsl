// Shadow CASTER for crowds: skin each visible soldier exactly like the main pass, but only write depth from the sun.
struct Light {
  vp: mat4x4<f32>,
  params: vec4<f32>,
};
override JOINTS: u32 = 13u;

@group(0) @binding(0) var<uniform> light: Light;
@group(0) @binding(1) var<storage, read> jointMats: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> visible: array<u32>;
@group(0) @binding(3) var<storage, read> pivots: array<vec4<f32>>;

fn jointPos(sid: u32, j: u32, p: vec3<f32>) -> vec3<f32> {
  let b = (sid * JOINTS + j) * 3u;
  let r0 = jointMats[b]; let r1 = jointMats[b + 1u]; let r2 = jointMats[b + 2u];
  return vec3<f32>(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
}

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
fn vs(@location(0) p: vec3<f32>, @location(3) packed: u32, @location(4) skin: vec2<u32>, @builtin(instance_index) inst: u32) -> @builtin(position) vec4<f32> {
  let sid = visible[inst];
  let joint = packed & 255u;
  let sw = vec3<f32>(f32(skin.y & 255u), f32((skin.y >> 8u) & 255u), f32((skin.y >> 16u) & 255u)) / 255.0;
  var wp = jointPos(sid, joint, p) * max(0.0, 1.0 - sw.x - sw.y - sw.z);
  let pv = pivots[joint].xyz;
  if (sw.x > 0.0) { let j = skin.x & 255u; wp += jointPos(sid, j, p + pv - pivots[j].xyz) * sw.x; }
  if (sw.y > 0.0) { let j = (skin.x >> 8u) & 255u; wp += jointPos(sid, j, p + pv - pivots[j].xyz) * sw.y; }
  if (sw.z > 0.0) { let j = (skin.x >> 16u) & 255u; wp += jointPos(sid, j, p + pv - pivots[j].xyz) * sw.z; }
  if (!variantVisible(packed >> 28u, sid)) { return vec4<f32>(2.0, 2.0, 2.0, 1.0); }
  return light.vp * vec4<f32>(wp, 1.0);
}

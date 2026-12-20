// Shadow RECEIVER: sample the sun shadow map (bound as group 1). Include in any fragment shader that needs it.
struct ShadowU {
  vp: mat4x4<f32>,
  params: vec4<f32>,   // x = depth bias, y = 1 / map size, z = enabled, w = solid particle count
};
@group(1) @binding(0) var<uniform> shadowU: ShadowU;
@group(1) @binding(1) var shadowTex: texture_depth_2d;
@group(1) @binding(2) var shadowSamp: sampler_comparison;

/** Fraction of sunlight reaching `wp` (1 = fully lit). Soft 5x5 PCF with a normal-offset bias against acne. */
fn sunVisibility(wp: vec3<f32>, n: vec3<f32>) -> f32 {
  if (shadowU.params.z < 0.5) { return 1.0; }
  let ndl = max(dot(n, normalize(cam.sun.xyz)), 0.0);
  let lp = shadowU.vp * vec4<f32>(wp + n * (0.12 + 0.25 * (1.0 - ndl)), 1.0);
  let uv = vec2<f32>(lp.x * 0.5 + 0.5, 0.5 - lp.y * 0.5);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || lp.z > 1.0) { return 1.0; }
  let texel = shadowU.params.y;
  var sum = 0.0;
  for (var j = -2; j <= 2; j++) {
    for (var i = -2; i <= 2; i++) {
      sum += textureSampleCompareLevel(shadowTex, shadowSamp, uv + vec2<f32>(f32(i), f32(j)) * texel, lp.z - shadowU.params.x);
    }
  }
  return sum / 25.0;
}

// Shadow RECEIVER: sample the sun shadow map (bound as group 1). Include in any fragment shader that needs it.
struct ShadowU {
  vp: mat4x4<f32>,
  params: vec4<f32>,   // x = depth bias, y = 1 / map size, z = enabled, w = solid particle count
  env: vec4<f32>,      // x = environment on, y = intensity, z = mip count, w = show as background
  rot: vec4<f32>,      // x = cos(yaw), y = sin(yaw) of the environment's rotation about the up axis
  sh: array<vec4<f32>, 9>,   // diffuse spherical harmonics of the environment (see render/environment.ts)
  boxMin: vec4<f32>,         // Environment.box: the room reflections are projected onto (w = 1 when set)
  boxMax: vec4<f32>,
  boxAt: vec4<f32>,          // where the environment was taken from
};
@group(1) @binding(0) var<uniform> shadowU: ShadowU;
@group(1) @binding(1) var shadowTex: texture_depth_2d;
@group(1) @binding(2) var shadowSamp: sampler_comparison;
@group(1) @binding(3) var envTex: texture_cube<f32>;
@group(1) @binding(4) var envSamp: sampler;

/// Statically uses every group-1 binding so an auto-generated layout always contains all five (callers: sunVisibility, pbrLight).
fn shadowTouch() {
  if (shadowU.env.x < -1.0) {
    _ = textureSampleLevel(envTex, envSamp, vec3<f32>(0.0, 1.0, 0.0), 0.0);
    _ = textureSampleCompareLevel(shadowTex, shadowSamp, vec2<f32>(0.0), 0.0);
  }
}

fn envOn() -> bool { return shadowU.env.x > 0.5; }
/// World direction -> environment space (the environment is rotated by +yaw about Y, so directions rotate by -yaw).
fn envDir(d: vec3<f32>) -> vec3<f32> {
  let c = shadowU.rot.x; let s = shadowU.rot.y;
  return vec3<f32>(c * d.x - s * d.z, d.y, s * d.x + c * d.z);
}
/// Pre-filtered environment radiance (lod 0 = mirror, higher = rougher), scaled by the environment intensity.
// where the surface being shaded is: set by sunVisibility (every lit shader asks for the sun before it works out reflections)
var<private> surfaceAt: vec3<f32>;
var<private> surfaceKnown: bool = false;
/// A room of finite size (Environment.box): look up where the reflected ray meets its walls, as seen from where the environment was taken.
fn roomDir(dir: vec3<f32>) -> vec3<f32> {
  if (shadowU.boxMin.w < 0.5 || !surfaceKnown) { return dir; }
  let p = surfaceAt;
  if (any(p < shadowU.boxMin.xyz - vec3<f32>(0.05)) || any(p > shadowU.boxMax.xyz + vec3<f32>(0.05))) { return dir; }
  let safe = select(dir, vec3<f32>(1.0e-5), abs(dir) < vec3<f32>(1.0e-5));
  let far = max((shadowU.boxMax.xyz - p) / safe, (shadowU.boxMin.xyz - p) / safe);
  let t = max(min(far.x, min(far.y, far.z)), 0.0);
  return normalize(p + dir * t - shadowU.boxAt.xyz);
}
fn envRadiance(dir: vec3<f32>, lod: f32) -> vec3<f32> { return textureSampleLevel(envTex, envSamp, envDir(roomDir(dir)), lod).rgb * shadowU.env.y; }
/// Diffuse ambient from the environment (cosine-convolved spherical harmonics, already divided by PI).
fn envIrradiance(nw: vec3<f32>) -> vec3<f32> {
  let n = envDir(nw);
  let s = shadowU.sh;
  let e = s[0].rgb + s[1].rgb * n.y + s[2].rgb * n.z + s[3].rgb * n.x + s[4].rgb * (n.x * n.y) + s[5].rgb * (n.y * n.z)
        + s[6].rgb * (3.0 * n.z * n.z - 1.0) + s[7].rgb * (n.x * n.z) + s[8].rgb * (n.x * n.x - n.y * n.y);
  return max(e, vec3<f32>(0.0)) * shadowU.env.y;
}

/** Fraction of sunlight reaching `wp` (1 = fully lit). Soft 5x5 PCF with a normal-offset bias against acne. */
fn sunVisibility(wp: vec3<f32>, n: vec3<f32>) -> f32 {
  shadowTouch();
  surfaceAt = wp;
  surfaceKnown = true;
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

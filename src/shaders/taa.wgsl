// Temporal anti-aliasing for the opaque scene: the camera is jittered by a sub-pixel amount every frame (see FluidRenderer), and this pass
// blends the new frame into the reprojected history. History is clamped to the colour range of the 3x3 neighbourhood of the new frame, which
// removes most ghosting behind moving things (crowds, debris), and thrown away where it reprojects off screen.
// Needs fluid_common.wgsl first (Cam, pixelNdc, camRay).
struct TaaU {
  prevVP: mat4x4<f32>,   // the previous frame's UNJITTERED view-projection
  p: vec4<f32>,          // x = weight of the new frame (0.1), y = 1 when the history is valid
};
@group(0) @binding(1) var<uniform> taa: TaaU;
@group(0) @binding(2) var curTex: texture_2d<f32>;
@group(0) @binding(3) var histTex: texture_2d<f32>;
@group(0) @binding(4) var depthTex: texture_2d<f32>;
@group(0) @binding(5) var samp: sampler;

fn squash(c: vec3<f32>) -> vec3<f32> { return c / (1.0 + c); }
fn unsquash(c: vec3<f32>) -> vec3<f32> { return c / max(vec3<f32>(1.0e-4), vec3<f32>(1.0) - c); }

@fragment
fn fs(@builtin(position) frag: vec4<f32>) -> @location(0) vec4<f32> {
  let p = vec2<i32>(frag.xy);
  let dims = vec2<i32>(textureDimensions(curTex));
  let cur = textureLoad(curTex, p, 0).rgb;
  if (taa.p.y < 0.5) { return vec4<f32>(cur, 1.0); }
  var lo = vec3<f32>(1.0e9);
  var hi = vec3<f32>(-1.0e9);
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let q = clamp(p + vec2<i32>(dx, dy), vec2<i32>(0), dims - vec2<i32>(1));
      let c = squash(textureLoad(curTex, q, 0).rgb);
      lo = min(lo, c);
      hi = max(hi, c);
    }
  }
  var sd = textureLoad(depthTex, p, 0).r;
  sd = min(sd, 4000.0);                                   // the sky reprojects as a point at infinity
  let world = cam.eye.xyz + camRay(pixelNdc(frag.xy)) * sd;
  let pc = taa.prevVP * vec4<f32>(world, 1.0);
  if (pc.w <= 0.0) { return vec4<f32>(cur, 1.0); }
  let ndc = pc.xy / pc.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  if (any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0))) { return vec4<f32>(cur, 1.0); }
  let hist = squash(textureSampleLevel(histTex, samp, uv, 0.0).rgb);
  let clipped = clamp(hist, lo, hi);
  let out = mix(clipped, squash(cur), taa.p.x);
  return vec4<f32>(unsquash(out), 1.0);
}

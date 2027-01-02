// Temporal anti-aliasing for the opaque scene: the camera is jittered by a sub-pixel amount every frame (see SceneRenderer), and this pass
// blends the new frame into the reprojected history. History is clamped to the colour range of the 3x3 neighbourhood of the new frame, which
// removes most ghosting behind moving things (crowds, debris), and thrown away where it reprojects off screen.
// The history's ALPHA holds each frame's depth, for UNCOVERED pixels: ground that something has just moved off would find that thing's colour
// in the history (a red car dragging a red smear over noisy gravel, which the colour clamp lets through). History that was much NEARER than
// anything around the pixel now belonged to something that has gone, and is dropped.
// Needs fluid_common.wgsl first (vs_full).
struct TaaU {
  p: vec4<f32>,          // x = weight of the new frame (0.1), y = 1 when the history is valid
};
@group(0) @binding(1) var<uniform> taa: TaaU;
@group(0) @binding(2) var curTex: texture_2d<f32>;
@group(0) @binding(3) var histTex: texture_2d<f32>;
@group(0) @binding(4) var velTex: texture_2d<f32>;       // motion vectors (velocity.wgsl): the camera's motion and that of moving meshes
@group(0) @binding(5) var samp: sampler;
@group(0) @binding(6) var depthTex: texture_2d<f32>;       // linear depth of the new frame

fn squash(c: vec3<f32>) -> vec3<f32> { return c / (1.0 + c); }
fn unsquash(c: vec3<f32>) -> vec3<f32> { return c / max(vec3<f32>(1.0e-4), vec3<f32>(1.0) - c); }

@fragment
fn fs(@builtin(position) frag: vec4<f32>) -> @location(0) vec4<f32> {
  let p = vec2<i32>(frag.xy);
  let dims = vec2<i32>(textureDimensions(curTex));
  let cur = textureLoad(curTex, p, 0).rgb;
  let depth = min(textureLoad(depthTex, p, 0).r, 60000.0);                    // (60000 fits the history's half float: the sky)
  if (taa.p.y < 0.5) { return vec4<f32>(cur, depth); }
  var lo = vec3<f32>(1.0e9);
  var hi = vec3<f32>(-1.0e9);
  var nearest = depth;
  var nearestAt = p;
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let q = clamp(p + vec2<i32>(dx, dy), vec2<i32>(0), dims - vec2<i32>(1));
      let c = squash(textureLoad(curTex, q, 0).rgb);
      lo = min(lo, c);
      hi = max(hi, c);
      let qd = textureLoad(depthTex, q, 0).r;
      if (qd < nearest) { nearest = qd; nearestAt = q; }
    }
  }
  let vel = textureLoad(velTex, p, 0).xy;
  // an edge pixel is given the benefit of the doubt (jitter moves it between near and far) only while both sides move together
  if (length((textureLoad(velTex, nearestAt, 0).xy - vel) * vec2<f32>(dims)) > 1.5) { nearest = depth; }
  let uv = frag.xy / vec2<f32>(dims) - vel;
  if (any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0))) { return vec4<f32>(cur, depth); }
  let was = textureLoad(histTex, clamp(vec2<i32>(uv * vec2<f32>(dims)), vec2<i32>(0), dims - vec2<i32>(1)), 0).a;
  if (was < nearest * 0.9 - 0.3) {                                            // uncovered: a small blur of the new frame instead
    var sum = vec3<f32>(0.0);
    var n = 0.0;
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        let q = clamp(p + vec2<i32>(dx, dy), vec2<i32>(0), dims - vec2<i32>(1));
        if (textureLoad(depthTex, q, 0).r < depth * 0.9 - 0.3) { continue; }  // not the thing that has just gone past
        sum += squash(textureLoad(curTex, q, 0).rgb);
        n += 1.0;
      }
    }
    return vec4<f32>(unsquash(sum / n), depth);
  }
  let past = squash(textureSampleLevel(histTex, samp, uv, 0.0).rgb);
  let clipped = clamp(past, lo, hi);
  let out = mix(clipped, squash(cur), taa.p.x);
  return vec4<f32>(unsquash(out), depth);
}

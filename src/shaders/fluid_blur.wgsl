// Separable, depth-aware (bilateral) blur of the fluid depth. The kernel radius is fixed in
// *world* units, so far-away water is smoothed over fewer pixels than near water.
struct BlurParams {
  dir: vec2<i32>,
  rWorld: f32,   // kernel radius in world units
  sigmaR: f32,   // depth range sigma (world units): preserves silhouettes and wave edges
  focal: f32,    // pixels per world unit at depth 1
  maxR: f32,
  pad0: f32,
  pad1: f32,
};

@group(0) @binding(0) var<uniform> bp: BlurParams;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = vec2<i32>(textureDimensions(src));
  let p = vec2<i32>(gid.xy);
  if (p.x >= dims.x || p.y >= dims.y) { return; }

  let dc = textureLoad(src, p, 0).r;
  if (dc <= 0.0) {
    textureStore(dst, p, vec4<f32>(0.0));
    return;
  }

  let rpx = clamp(bp.rWorld * bp.focal / dc, 1.0, bp.maxR);
  let R = i32(ceil(rpx));
  let inv2s = 1.0 / (2.0 * rpx * rpx * 0.25);
  let inv2r = 1.0 / (2.0 * bp.sigmaR * bp.sigmaR);

  var sum = 0.0;
  var wsum = 0.0;
  for (var k = -R; k <= R; k++) {
    let q = p + bp.dir * k;
    if (q.x < 0 || q.y < 0 || q.x >= dims.x || q.y >= dims.y) { continue; }
    let d = textureLoad(src, q, 0).r;
    if (d <= 0.0) { continue; }
    let dd = d - dc;
    let w = exp(-f32(k * k) * inv2s - dd * dd * inv2r);
    sum += d * w;
    wsum += w;
  }
  textureStore(dst, p, vec4<f32>(sum / max(wsum, 1e-6), 0.0, 0.0, 0.0));
}

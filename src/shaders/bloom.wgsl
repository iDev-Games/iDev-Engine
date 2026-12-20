// Bloom: a dual-filter blur pyramid over the HDR scene colour. Prefilter (soft threshold) -> downsample chain -> additive upsample chain.
// The result is added to the scene before fog and tone mapping in fluid_composite.wgsl.
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> bu: vec4<f32>;     // x threshold, y knee, z strength

struct VO { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VO {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VO;
  o.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2<f32>(p.x, 1.0 - p.y);
  return o;
}

fn texel() -> vec2<f32> { return 1.0 / vec2<f32>(textureDimensions(src)); }

fn box4(uv: vec2<f32>, t: vec2<f32>) -> vec3<f32> {
  return (textureSampleLevel(src, samp, uv + vec2<f32>(-t.x, -t.y), 0.0).rgb + textureSampleLevel(src, samp, uv + vec2<f32>(t.x, -t.y), 0.0).rgb
        + textureSampleLevel(src, samp, uv + vec2<f32>(-t.x, t.y), 0.0).rgb + textureSampleLevel(src, samp, uv + vec2<f32>(t.x, t.y), 0.0).rgb) * 0.25;
}

/// Keep only what is brighter than the threshold (soft knee), scaled by the strength.
@fragment
fn fsPre(in: VO) -> @location(0) vec4<f32> {
  let t = texel();
  var c = box4(in.uv, t);
  c = min(c, vec3<f32>(32.0));                              // clamp fireflies from specular glints
  let br = max(c.r, max(c.g, c.b));
  let knee = max(bu.y, 1e-4);
  let soft = clamp(br - bu.x + knee, 0.0, 2.0 * knee);
  let w = max(soft * soft / (4.0 * knee), br - bu.x) / max(br, 1e-4);
  return vec4<f32>(c * max(w, 0.0) * bu.z, 1.0);
}

@fragment
fn fsDown(in: VO) -> @location(0) vec4<f32> {
  let t = texel();
  return vec4<f32>(box4(in.uv, t * 0.5) * 0.5 + box4(in.uv, t * 1.5) * 0.5, 1.0);
}

/// 3x3 tent filter of the smaller level; the pipeline blends it additively onto the larger one.
@fragment
fn fsUp(in: VO) -> @location(0) vec4<f32> {
  let t = texel();
  var s = vec3<f32>(0.0);
  s += textureSampleLevel(src, samp, in.uv + vec2<f32>(-t.x, -t.y), 0.0).rgb;
  s += textureSampleLevel(src, samp, in.uv + vec2<f32>(0.0, -t.y), 0.0).rgb * 2.0;
  s += textureSampleLevel(src, samp, in.uv + vec2<f32>(t.x, -t.y), 0.0).rgb;
  s += textureSampleLevel(src, samp, in.uv + vec2<f32>(-t.x, 0.0), 0.0).rgb * 2.0;
  s += textureSampleLevel(src, samp, in.uv, 0.0).rgb * 4.0;
  s += textureSampleLevel(src, samp, in.uv + vec2<f32>(t.x, 0.0), 0.0).rgb * 2.0;
  s += textureSampleLevel(src, samp, in.uv + vec2<f32>(-t.x, t.y), 0.0).rgb;
  s += textureSampleLevel(src, samp, in.uv + vec2<f32>(0.0, t.y), 0.0).rgb * 2.0;
  s += textureSampleLevel(src, samp, in.uv + vec2<f32>(t.x, t.y), 0.0).rgb;
  return vec4<f32>(s / 16.0 * 0.85, 1.0);
}

// Bakes one view of a plant into a tile of an IMPOSTOR ATLAS (see foliage/impostor.ts): orthographic, unlit.
//   target 0 (rgba8unorm-srgb): the surface colour (vertex colour x texture), alpha 1 where something is drawn
//   target 1 (rgba8unorm):      rg = the object-space normal, octahedral encoded; b = depth 0 (nearest) .. 1 (furthest) across the bounding sphere
struct Bake {
  vp: mat4x4<f32>,
  params: vec4<f32>,       // x = alpha cutoff, y = 1 when a texture is bound
  color: vec4<f32>,        // the material colour (linear): multiplies the surface colour, as the mesh shader does
};
@group(0) @binding(0) var<uniform> U: Bake;
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) col: vec3<f32>,
  @location(2) n: vec3<f32>,
  @location(3) depth: f32,
};

@vertex
fn vs(@location(0) p: vec3<f32>, @location(1) n: vec3<f32>, @location(2) uv: vec2<f32>, @location(3) c: vec4<f32>) -> VSOut {
  var o: VSOut;
  o.pos = U.vp * vec4<f32>(p, 1.0);
  o.uv = uv;
  o.col = pow(c.rgb, vec3<f32>(2.2));
  o.n = n;
  o.depth = o.pos.z;
  return o;
}

fn octEnc(n: vec3<f32>) -> vec2<f32> {
  let s = abs(n.x) + abs(n.y) + abs(n.z);
  var p = vec2<f32>(n.x, n.z) / s;
  if (n.y < 0.0) { p = (vec2<f32>(1.0) - abs(vec2<f32>(p.y, p.x))) * select(vec2<f32>(-1.0), vec2<f32>(1.0), p >= vec2<f32>(0.0)); }
  return p * 0.5 + vec2<f32>(0.5);
}

struct FOut { @location(0) albedo: vec4<f32>, @location(1) nd: vec4<f32> };

@fragment
fn fs(in: VSOut) -> FOut {
  var a = in.col * U.color.rgb;
  if (U.params.y > 0.5) {
    let t = textureSampleLevel(tex, samp, in.uv, 0.0);
    if (t.a < U.params.x) { discard; }
    a = a * t.rgb;
  }
  var o: FOut;
  o.albedo = vec4<f32>(a, 1.0);
  o.nd = vec4<f32>(octEnc(normalize(in.n)), clamp(in.depth, 0.0, 1.0), 1.0);
  return o;
}

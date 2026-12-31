// MOTION BLUR (render/motion.ts), on the HDR scene, after temporal anti-aliasing.
// fsTile: the longest motion in each 20 x 20 pixel tile, so that a blurred thing also smears OUTSIDE its own outline.
// fsBlur: gathers along the longest motion nearby, weighted by who really moved across this pixel and who is in front
// (McGuire et al. 2012). Meshes that rotate fast (wheels, rotors) are blurred along their ARC instead: the surface point is turned
// back and forth about the mesh's axis and looked up where it was.
struct Spin { c: vec4<f32>, a: vec4<f32>, m: vec4<f32> };   // centre + angle per frame | unit axis | the centre's motion on screen (uv)
struct BlurU {
  viewProj: mat4x4<f32>,
  eye: vec4<f32>,
  fwd: vec4<f32>,
  right: vec4<f32>,
  up: vec4<f32>,
  proj: vec4<f32>,      // tan(fov/2), aspect, width, height
  p: vec4<f32>,         // x = shutter (share of the frame time the exposure lasts), y = longest blur in pixels, z = samples, w = frame number
  spins: array<Spin, 16>,
};
@group(0) @binding(0) var<uniform> mb: BlurU;
@group(0) @binding(1) var colTex: texture_2d<f32>;
@group(0) @binding(2) var velTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_2d<f32>;
@group(0) @binding(4) var tileTex: texture_2d<f32>;
@group(0) @binding(5) var samp: sampler;

const TILE = 20;

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
  let x = f32((vi << 1u) & 2u);
  let y = f32(vi & 2u);
  return vec4<f32>(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0, 1.0);
}

/** Motion during the exposure, in pixels, no longer than the limit. */
fn pixelMotion(v: vec2<f32>) -> vec2<f32> {
  let m = v * mb.proj.zw * mb.p.x;
  let l = length(m);
  return m * min(1.0, mb.p.y / max(l, 1.0e-5));
}

@fragment
fn fsTile(@builtin(position) frag: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(velTex));
  let base = vec2<i32>(frag.xy) * TILE;
  var best = vec2<f32>(0.0);
  var bl = 0.0;
  for (var y = 0; y < TILE; y += 2) {
    for (var x = 0; x < TILE; x += 2) {
      let m = pixelMotion(textureLoad(velTex, min(base + vec2<i32>(x, y), dims - vec2<i32>(1)), 0).xy);
      let l = dot(m, m);
      if (l > bl) { bl = l; best = m; }
    }
  }
  return vec4<f32>(best, 0.0, 1.0);
}

fn ign(p: vec2<f32>) -> f32 { return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715)))); }

fn rotateAbout(v: vec3<f32>, k: vec3<f32>, a: f32) -> vec3<f32> {
  return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a));
}

fn spinBlur(p: vec2<i32>, index: u32, base: vec3<f32>, jitter: f32) -> vec3<f32> {
  let s = mb.spins[index];
  let res = mb.proj.zw;
  let uv = (vec2<f32>(p) + vec2<f32>(0.5)) / res;
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let ray = mb.fwd.xyz + mb.right.xyz * (ndc.x * mb.proj.x * mb.proj.y) + mb.up.xyz * (ndc.y * mb.proj.x);
  let rel = mb.eye.xyz + ray * textureLoad(depthTex, p, 0).r - s.c.xyz;
  let dims = vec2<i32>(textureDimensions(velTex));
  var acc = base;
  var w = 1.0;
  let n = i32(mb.p.z) + 4;
  for (var i = 0; i < n; i++) {
    let t = (f32(i) + jitter) / f32(n) - 0.5;
    let c = mb.viewProj * vec4<f32>(s.c.xyz + rotateAbout(rel, s.a.xyz, s.c.w * mb.p.x * t), 1.0);
    if (c.w <= 0.01) { continue; }
    let ndcq = c.xy / c.w;
    let q = vec2<f32>(ndcq.x * 0.5 + 0.5, 0.5 - ndcq.y * 0.5) + s.m.xy * mb.p.x * t;
    let other = textureLoad(velTex, clamp(vec2<i32>(q * res), vec2<i32>(0), dims - vec2<i32>(1)), 0).z;
    let k = select(0.3, 1.0, other > 0.5);                 // mostly the spinning thing itself: the road behind a tyre must not be dragged round it
    acc += textureSampleLevel(colTex, samp, q, 0.0).rgb * k;
    w += k;
  }
  return acc / w;
}

fn cone(d: f32, len: f32) -> f32 { return clamp(1.0 - d / max(len, 1.0e-3), 0.0, 1.0); }
fn cylinder(d: f32, len: f32) -> f32 { return 1.0 - smoothstep(0.95 * len, 1.05 * len + 1.0e-3, d); }
/** 1 when `a` is in front of (or about level with) `b`. */
fn inFront(a: f32, b: f32) -> f32 { return clamp(1.0 - (a - b) / (0.02 * b + 0.3), 0.0, 1.0); }

@fragment
fn fsBlur(@builtin(position) frag: vec4<f32>) -> @location(0) vec4<f32> {
  let p = vec2<i32>(frag.xy);
  let centre = textureLoad(colTex, p, 0).rgb;
  let here = textureLoad(velTex, p, 0);
  let jitter = fract(ign(frag.xy) + mb.p.w * 0.618034);
  if (here.z > 0.5) { return vec4<f32>(spinBlur(p, u32(here.z + 0.5) - 1u, centre, jitter), 1.0); }
  // the longest motion among the neighbouring tiles
  let tdims = vec2<i32>(textureDimensions(tileTex));
  var vn = vec2<f32>(0.0);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let m = textureLoad(tileTex, clamp(p / TILE + vec2<i32>(x, y), vec2<i32>(0), tdims - vec2<i32>(1)), 0).xy;
      if (dot(m, m) > dot(vn, vn)) { vn = m; }
    }
  }
  if (length(vn) < 1.0) { return vec4<f32>(centre, 1.0); }
  let dims = vec2<i32>(textureDimensions(colTex));
  let zc = textureLoad(depthTex, p, 0).r;
  let lc = max(length(pixelMotion(here.xy)) * 0.5, 0.5);       // half of the path lies on each side of the pixel
  var weight = 1.0 / lc;
  var acc = centre * weight;
  let n = i32(mb.p.z);
  for (var i = 0; i < n; i++) {
    let t = (f32(i) + jitter) / f32(n) - 0.5;
    let off = vn * t;
    let q = clamp(p + vec2<i32>(round(off)), vec2<i32>(0), dims - vec2<i32>(1));
    let vq = textureLoad(velTex, q, 0);
    let ls = max(length(pixelMotion(vq.xy)) * 0.5, 0.5);
    let zs = textureLoad(depthTex, q, 0).r;
    let d = length(off);
    let w = inFront(zs, zc) * cone(d, ls) + inFront(zc, zs) * cone(d, lc) + cylinder(d, ls) * cylinder(d, lc) * 2.0;
    acc += textureLoad(colTex, q, 0).rgb * w;
    weight += w;
  }
  return vec4<f32>(acc / weight, 1.0);
}

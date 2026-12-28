// OCTAHEDRAL IMPOSTORS (see foliage/impostor.ts): a plant far away is ONE camera-facing quad that shows the right baked view.
// The atlas holds N x N views of the plant from directions spread over the WHOLE sphere (an octahedral map), so it is right from the side, from above and from below:
// the view direction in the plant's own frame picks the nearest views (chosen stochastically with the bilinear weights, so temporal anti-aliasing blends them),
// the quad's pixel is re-projected into that view, and the stored normal and depth let the sun light it and the terrain occlude it.
// Needs fluid_common.wgsl (cam), noise.wgsl, pbr.wgsl and shadow.wgsl.
struct ImpU {
  centre: vec4<f32>,       // xyz = bounding sphere centre in the plant's own space, w = its radius
  info: vec4<f32>,         // x = views per side (N), y = 1 / N, z = the tile size in pixels
};
@group(0) @binding(1) var<storage, read> inst: array<vec4<f32>>;      // 4 vec4 per plant: the model matrix columns (xyz) with the cross-fade window in the w of the first two
@group(0) @binding(2) var atlasA: texture_2d<f32>;
@group(0) @binding(3) var atlasN: texture_2d<f32>;
@group(0) @binding(4) var atlasS: sampler;
@group(0) @binding(5) var<uniform> imp: ImpU;

fn octEnc(n: vec3<f32>) -> vec2<f32> {
  let s = abs(n.x) + abs(n.y) + abs(n.z);
  var p = vec2<f32>(n.x, n.z) / s;
  if (n.y < 0.0) { p = (vec2<f32>(1.0) - abs(vec2<f32>(p.y, p.x))) * select(vec2<f32>(-1.0), vec2<f32>(1.0), p >= vec2<f32>(0.0)); }
  return p * 0.5 + vec2<f32>(0.5);
}
fn octDec(e: vec2<f32>) -> vec3<f32> {
  let f = e * 2.0 - vec2<f32>(1.0);
  var n = vec3<f32>(f.x, 1.0 - abs(f.x) - abs(f.y), f.y);
  let t = clamp(-n.y, 0.0, 1.0);
  let sx = select(t, -t, n.x >= 0.0); let sz = select(t, -t, n.z >= 0.0);
  n = vec3<f32>(n.x + sx, n.y, n.z + sz);
  return normalize(n);
}
/// The right axis of the baked view from direction d (object space, towards the camera): the same function the baker uses (the up axis is cross(d, right)).
fn viewRight(d: vec3<f32>) -> vec3<f32> {
  if (abs(d.y) > 0.999) { return vec3<f32>(1.0, 0.0, 0.0); }
  return normalize(cross(vec3<f32>(0.0, 1.0, 0.0), d));
}
fn ign(p: vec2<f32>) -> f32 { return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715)))); }

// beyond this distance (m) a pixel reads ONE baked view (stochastic) instead of blending the four neighbours
const BLEND_RANGE: f32 = 260.0;

struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) q: vec2<f32>,                                  // the quad coordinate -1..1
  @location(1) @interpolate(flat) c: vec3<f32>,               // the sphere centre in the world
  @location(2) @interpolate(flat) ax: vec3<f32>,              // the plant's unit axes in the world
  @location(3) @interpolate(flat) ay: vec3<f32>,
  @location(4) @interpolate(flat) az: vec3<f32>,
  @location(5) @interpolate(flat) misc: vec3<f32>,            // x = sphere radius in the world, y, z = the cross-fade window
};

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  let m0 = inst[ii * 4u]; let m1 = inst[ii * 4u + 1u]; let m2 = inst[ii * 4u + 2u]; let m3 = inst[ii * 4u + 3u];
  let c0 = m0.xyz; let c1 = m1.xyz; let c2 = m2.xyz;
  let s0 = length(c0); let s1 = length(c1); let s2 = length(c2);
  let sc = (s0 + s1 + s2) / 3.0;
  let c = c0 * imp.centre.x + c1 * imp.centre.y + c2 * imp.centre.z + m3.xyz;
  let rad = imp.centre.w * sc;
  var corner = array<vec2<f32>, 6>(vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0));
  let q = corner[vi];
  let wp = c + cam.right.xyz * (q.x * rad) + cam.up.xyz * (q.y * rad);
  var o: VSOut;
  o.clip = cam.viewProj * vec4<f32>(wp, 1.0);
  o.q = q;
  o.c = c;
  o.ax = c0 / max(s0, 1.0e-6); o.ay = c1 / max(s1, 1.0e-6); o.az = c2 / max(s2, 1.0e-6);
  o.misc = vec3<f32>(rad, m0.w, m1.w);
  return o;
}

struct Out {
  @location(0) color: vec4<f32>,
  @location(1) depth: f32,
  @builtin(frag_depth) fd: f32,
};

// One baked view, sampled for this pixel: colour + alpha, the world normal and the baked depth.
struct ViewSample { rgb: vec3<f32>, a: f32, n: vec3<f32>, b: f32 };

fn sampleView(fiv: vec2<f32>, off: vec3<f32>, rad: f32, ax: vec3<f32>, ay: vec3<f32>, az: vec3<f32>) -> ViewSample {
  var r: ViewSample;
  r.rgb = vec3<f32>(0.0); r.a = 0.0; r.n = vec3<f32>(0.0, 1.0, 0.0); r.b = 0.5;
  let N = imp.info.x;
  let dk = octDec(fiv / (N - 1.0));                                                    // that view's direction (object space)
  let Ro = viewRight(dk);
  let Uo = cross(dk, Ro);
  let Rw = ax * Ro.x + ay * Ro.y + az * Ro.z;
  let Uw = ax * Uo.x + ay * Uo.y + az * Uo.z;
  let uv = vec2<f32>(dot(off, Rw), -dot(off, Uw)) / (2.0 * rad) + vec2<f32>(0.5);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return r; }
  let ts = imp.info.y;
  let margin = ts * (0.6 / imp.info.z);
  let auv = fiv * ts + clamp(uv * ts, vec2<f32>(margin), vec2<f32>(ts - margin));
  let c = textureSampleLevel(atlasA, atlasS, auv, 0.0);
  let nd = textureSampleLevel(atlasN, atlasS, auv, 0.0);
  let no = octDec(nd.rg);
  r.rgb = c.rgb; r.a = c.a; r.n = ax * no.x + ay * no.y + az * no.z; r.b = nd.b;
  return r;
}

@fragment
fn fs(in: VSOut) -> Out {
  // LOD cross-fade with the mesh LOD this impostor takes over from (the same complementary dither as mesh.wgsl)
  // the noise moves every frame (a golden-ratio step in time): a pattern fixed on the screen would stay a pattern, a moving one is averaged away by temporal anti-aliasing
  let tn = fract(cam.misc.z * 37.08);
  let nz = fract(ign(in.clip.xy) + tn);
  if (in.misc.z > 0.0 && (nz < in.misc.y || nz >= in.misc.z)) { discard; }
  let rad = in.misc.x;
  let dirW = normalize(cam.eye.xyz - in.c);
  let vo = vec3<f32>(dot(dirW, in.ax), dot(dirW, in.ay), dot(dirW, in.az));          // the view direction in the plant's own frame
  let N = imp.info.x;
  let g = octEnc(vo) * (N - 1.0);
  let i0 = floor(g); let fr = g - i0;
  let off = cam.right.xyz * (in.q.x * rad) + cam.up.xyz * (in.q.y * rad);             // this pixel's offset from the centre, in the quad's plane
  // WIND SWAY: the picture is sampled shifted sideways, more the higher up the plant (crown moves, base stays), each plant out of step with its neighbours (two slow sines + a position phase)
  let hf = clamp(in.q.y * 0.5 + 0.5, 0.0, 1.0);
  let ph = dot(in.c.xz, vec2<f32>(0.37, 0.53));
  let tt = cam.misc.z;
  let sway = rad * 0.03 * hf * hf * (sin(tt * 1.4 + ph) + 0.45 * sin(tt * 2.9 + ph * 1.7));
  let offS = off - cam.right.xyz * sway;
  // the four neighbouring baked views, blended with the bilinear weights AND their coverage: the views disagree a little about where a trunk is (they are baked from different directions),
  // and the 0.5 cut-off on the BLENDED coverage drops a trunk that only one view has instead of drawing it as a halo (a stochastic pick of one view per pixel drew all of them, dithered)
  var albedo = vec3<f32>(0.0);
  var n = vec3<f32>(0.0, 1.0, 0.0);
  var bd = 0.5;
  if (distance(cam.eye.xyz, in.c) < BLEND_RANGE) {
    let hi = vec2<f32>(N - 1.0);
    let s00 = sampleView(i0, offS, rad, in.ax, in.ay, in.az);
    let s10 = sampleView(min(i0 + vec2<f32>(1.0, 0.0), hi), offS, rad, in.ax, in.ay, in.az);
    let s01 = sampleView(min(i0 + vec2<f32>(0.0, 1.0), hi), offS, rad, in.ax, in.ay, in.az);
    let s11 = sampleView(min(i0 + vec2<f32>(1.0, 1.0), hi), offS, rad, in.ax, in.ay, in.az);
    let w00 = (1.0 - fr.x) * (1.0 - fr.y); let w10 = fr.x * (1.0 - fr.y); let w01 = (1.0 - fr.x) * fr.y; let w11 = fr.x * fr.y;
    let ca = w00 * s00.a + w10 * s10.a + w01 * s01.a + w11 * s11.a;                    // blended coverage
    if (ca < 0.5) { discard; }
    let k00 = w00 * s00.a; let k10 = w10 * s10.a; let k01 = w01 * s01.a; let k11 = w11 * s11.a;
    let ksum = k00 + k10 + k01 + k11;
    albedo = (s00.rgb * k00 + s10.rgb * k10 + s01.rgb * k01 + s11.rgb * k11) / ksum;
    n = normalize((s00.n * k00 + s10.n * k10 + s01.n * k01 + s11.n * k11) / ksum);
    bd = (s00.b * k00 + s10.b * k10 + s01.b * k01 + s11.b * k11) / ksum;
  } else {
    // far away (a few pixels of ghost are invisible and the blend costs four views): ONE view per pixel, chosen with the bilinear weights; temporal anti-aliasing resolves the noise
    let n1 = fract(ign(in.clip.xy + vec2<f32>(17.0, 3.0)) + tn); let n2 = fract(ign(in.clip.xy + vec2<f32>(5.0, 29.0)) + tn * 1.7);
    let fi = min(i0 + vec2<f32>(select(0.0, 1.0, n1 < fr.x), select(0.0, 1.0, n2 < fr.y)), vec2<f32>(N - 1.0));
    let sv = sampleView(fi, offS, rad, in.ax, in.ay, in.az);
    if (sv.a < 0.5) { discard; }
    albedo = sv.rgb; n = normalize(sv.n); bd = sv.b;
  }
  // the surface point: out of the quad's plane towards the camera by how near the baked depth says it is
  let wp = in.c + off + dirW * ((0.5 - bd) * 2.0 * rad);
  let v = normalize(cam.eye.xyz - wp);
  let vis = sunVisibility(wp, n);
  let col = pbrLight(albedo, n, v, 0.92, 0.0, vis, 1.0);
  let c = cam.viewProj * vec4<f32>(wp, 1.0);
  var o: Out;
  o.color = vec4<f32>(col, 1.0);
  o.depth = dot(wp - cam.eye.xyz, cam.fwd.xyz);
  o.fd = c.z / c.w;
  return o;
}

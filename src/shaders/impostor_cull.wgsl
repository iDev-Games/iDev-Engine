// GPU PLACEMENT of far impostors (see ImpostorBatch.enableGpu in foliage/impostor.ts): every candidate plant of a far field is tested here, every frame, instead of in a CPU loop:
// distance band (hand-over radius in, edge out), the scale fade at both edges, thinning by quality and the view frustum; the ones that stay are appended to the instance list that
// the draw reads (`impostor.wgsl`), and the draw call itself takes its instance count from `args` (drawIndirect), so the CPU never touches a visible plant.
struct Cull {
  eye: vec4<f32>,                    // x, y = the camera's x and z; z = radius of the clearing (0 = none)
  planes: array<vec4<f32>, 6>,       // the view frustum planes (inside = positive)
  a: vec4<f32>,                      // x = inner radius, y = outer radius, z = edge fade fraction, w = inner fade fraction
  b: vec4<f32>,                      // x = variant, y = candidate count, z = bounding radius of a plant at scale 1 (m), w = quality 0..1
  c: vec4<f32>,                      // x = mode (0 = a far field of impostors only, 1 = the impostor level of a field that also has meshes, 2 = a MESH level: 32-float instances), y = the mesh -> impostor switch size (mode 2: the switch from the level below, 0 = none), z = half-width of the cross-fade (fraction) (mode 2: the switch to the level above, 0 = none), w = lodBias (mode 2: half-width of the cross-fade)
  d: vec4<f32>,                      // mode 1: x = smallest apparent distance drawn here, y = the largest (a second tier takes over); mode 2: y = capacity
  e: vec4<f32>,                      // the clearing: a line from (x, y) to (z, w) on the ground, nothing drawn within eye.z of it
};
@group(0) @binding(0) var<uniform> U: Cull;
@group(0) @binding(1) var<storage, read> cand: array<vec4<f32>>;               // 4 vec4 per candidate: (pos, variant) (a axis, width) (up axis, height) (b axis, 0)
@group(0) @binding(2) var<storage, read_write> inst: array<vec4<f32>>;         // 4 vec4 per visible plant: the layout impostor.wgsl reads
@group(0) @binding(3) var<storage, read_write> args: array<atomic<u32>, 4>;    // drawIndirect: vertex count, instance count (counted here), 0, 0

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= u32(U.b.y)) { return; }
  let c0 = cand[i * 4u];
  if (c0.w != U.b.x) { return; }
  let c1 = cand[i * 4u + 1u];
  let c2 = cand[i * 4u + 2u];
  let c3 = cand[i * 4u + 3u];
  let d = vec2<f32>(c0.x - U.eye.x, c0.z - U.eye.y);
  let dist = length(d);
  let R = U.a.y;
  let inner = U.a.x;
  if (dist > R || dist < inner) { return; }
  // scale fades: shrink over the last `edge` fraction of the radius, grow in over `innerFade` of the inner radius (0 = none)
  var s = 1.0;
  if (U.a.z > 0.0 && dist > R * (1.0 - U.a.z)) {
    let f = 1.0 - (dist - R * (1.0 - U.a.z)) / (R * U.a.z);
    s = f * f * (3.0 - 2.0 * f);
  }
  if (inner > 0.0 && U.a.w > 0.0) {
    let g = clamp((dist - inner) / (inner * U.a.w), 0.0, 1.0);
    s = s * g * g * (3.0 - 2.0 * g);
  }
  if (U.eye.z > 0.0) {
    let ab = U.e.zw - U.e.xy;
    let ap = c0.xz - U.e.xy;
    let t = clamp(dot(ap, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
    let g = clamp((length(ap - ab * t) - U.eye.z) / (U.eye.z * 0.25), 0.0, 1.0);
    s = s * g * g * (3.0 - 2.0 * g);
  }
  if (s < 0.03) { return; }
  // mode 1 (a field with meshes): the same LOD rule as the CPU placement: the APPARENT distance (taller trees keep detail further out) picks the level, and around the switch the mesh and the impostor
  // are both drawn in complementary dither windows (the mesh gets [0, 1 - t), this gets [1 - t, 1))
  var lo = 0.0;
  var hi = 1.0;
  if (U.c.x > 0.5 && U.c.x < 1.5) {
    let eff = dist / (U.c.w * clamp(c2.w, 0.65, 1.5));
    if (eff < U.d.x || eff >= U.d.y) { return; }
    let th = U.c.y; let fw = U.c.z;
    if (fw > 0.0 && eff < th * (1.0 + fw)) {
      let u = clamp((eff - th * (1.0 - fw)) / (th * 2.0 * fw), 0.0, 1.0);
      lo = 1.0 - u * u * (3.0 - 2.0 * u);
    }
  }
  // quality thinning: a fixed pseudo-random subset of the plants
  if (U.b.w < 1.0 && fract(sin(dot(c0.xz, vec2<f32>(12.9898, 78.233))) * 43758.5453) > U.b.w) { return; }
  let rad = U.b.z * max(c1.w, c2.w);
  let p = vec3<f32>(c0.x, c0.y + rad * 0.8, c0.z);
  for (var k = 0u; k < 6u; k = k + 1u) {
    let pl = U.planes[k];
    if (dot(pl.xyz, p) + pl.w < -rad) { return; }
  }
  if (U.c.x > 1.5) {
    // a mesh level (instances of 32 floats: the model matrix, then the normal matrix whose w components carry the cross-fade window): drawn between the switch from the level below and the switch to the level above
    let eff = dist / (U.d.x * clamp(c2.w, 0.65, 1.5));
    let below = U.c.y; let above = U.c.z; let fw = U.c.w;
    if (below > 0.0 && eff < below * (1.0 - fw)) { return; }
    if (above > 0.0 && eff >= above * (1.0 + fw)) { return; }
    if (below > 0.0 && eff < below * (1.0 + fw)) { let u = clamp((eff - below * (1.0 - fw)) / (below * 2.0 * fw), 0.0, 1.0); lo = 1.0 - u * u * (3.0 - 2.0 * u); }
    if (above > 0.0 && eff >= above * (1.0 - fw)) { let u = clamp((eff - above * (1.0 - fw)) / (above * 2.0 * fw), 0.0, 1.0); hi = 1.0 - u * u * (3.0 - 2.0 * u); }
    if (U.b.w < 1.0 && fract(sin(dot(c0.xz, vec2<f32>(12.9898, 78.233))) * 43758.5453) > U.b.w) { return; }
    let radm = U.b.z * max(c1.w, c2.w);
    let pm = vec3<f32>(c0.x, c0.y + radm * 0.8, c0.z);
    for (var k = 0u; k < 6u; k = k + 1u) {
      let pl = U.planes[k];
      if (dot(pl.xyz, pm) + pl.w < -radm) { return; }
    }
    let sl = atomicAdd(&args[1], 1u);
    if (sl >= u32(U.d.y)) { atomicSub(&args[1], 1u); return; }
    let iw = 1.0 / (c1.w * s); let ih = 1.0 / (c2.w * s);
    let om = sl * 8u;
    inst[om] = vec4<f32>(c1.xyz * (c1.w * s), 0.0);
    inst[om + 1u] = vec4<f32>(c2.xyz * (c2.w * s), 0.0);
    inst[om + 2u] = vec4<f32>(c3.xyz * (c1.w * s), 0.0);
    inst[om + 3u] = vec4<f32>(c0.xyz, 1.0);
    inst[om + 4u] = vec4<f32>(c1.xyz * iw, lo);
    inst[om + 5u] = vec4<f32>(c2.xyz * ih, hi);
    inst[om + 6u] = vec4<f32>(c3.xyz * iw, 0.0);
    inst[om + 7u] = vec4<f32>(0.0, 0.0, 0.0, 1.0);
    return;
  }
  let slot = atomicAdd(&args[1], 1u);
  let o = slot * 4u;
  inst[o] = vec4<f32>(c1.xyz * (c1.w * s), lo);
  inst[o + 1u] = vec4<f32>(c2.xyz * (c2.w * s), hi);
  inst[o + 2u] = vec4<f32>(c3.xyz * (c1.w * s), 0.0);
  inst[o + 3u] = vec4<f32>(c0.xyz, 1.0);
}

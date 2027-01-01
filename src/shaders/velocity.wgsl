// MOTION VECTORS (render/motion.ts). Writes, for every pixel, how far what it shows moved on screen since the previous frame:
//   xy = uv now - uv before, z = 1 + index into the motion blur's spin list (0 = not spinning fast), w = 1.
// First a full-screen pass gives every pixel the CAMERA's motion (from the scene depth), then only the meshes that MOVED are drawn
// again on top, keeping the pixels where they are the visible surface (their distance equals the scene depth).
struct VelU {
  curVP: mat4x4<f32>,    // this frame, not jittered
  prevVP: mat4x4<f32>,   // the previous frame, not jittered
  jitVP: mat4x4<f32>,    // this frame as the scene was drawn (jittered under TAA): rasterises the same pixels
  eye: vec4<f32>,
  fwd: vec4<f32>,
  right: vec4<f32>,
  up: vec4<f32>,
  proj: vec4<f32>,       // tan(fov/2), aspect, width, height
};
@group(0) @binding(0) var<uniform> vu: VelU;
@group(0) @binding(1) var depthTex: texture_2d<f32>;

struct ObjU {
  world: mat4x4<f32>,
  prevWorld: mat4x4<f32>,
  morphW: array<vec4<f32>, 2>,
  morph: vec4<f32>,      // x = number of targets, y = vertex count
  info: vec4<f32>,       // x = 1 + spin index (0 = none)
};
@group(1) @binding(0) var<uniform> ob: ObjU;
@group(1) @binding(1) var<storage, read> inst: array<mat4x4<f32>>;
@group(1) @binding(2) var<storage, read> prevInst: array<mat4x4<f32>>;
@group(1) @binding(3) var<storage, read> morphD: array<vec4<f32>>;
@group(1) @binding(4) var<storage, read> joints: array<mat4x4<f32>>;
@group(1) @binding(5) var<storage, read> prevJoints: array<mat4x4<f32>>;
@group(1) @binding(6) var<storage, read> softPos: array<vec4<f32>>;
@group(1) @binding(7) var<storage, read> softPrev: array<vec4<f32>>;

fn uvOf(c: vec4<f32>) -> vec2<f32> { let n = c.xy / c.w; return vec2<f32>(n.x * 0.5 + 0.5, 0.5 - n.y * 0.5); }
fn motionOf(now: vec3<f32>, before: vec3<f32>) -> vec2<f32> {
  let a = vu.curVP * vec4<f32>(now, 1.0);
  let b = vu.prevVP * vec4<f32>(before, 1.0);
  if (a.w <= 0.01 || b.w <= 0.01) { return vec2<f32>(0.0); }
  return uvOf(a) - uvOf(b);
}

@vertex
fn vsFull(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
  let x = f32((vi << 1u) & 2u);
  let y = f32(vi & 2u);
  return vec4<f32>(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fsCamera(@builtin(position) frag: vec4<f32>) -> @location(0) vec4<f32> {
  let sd = min(textureLoad(depthTex, vec2<i32>(frag.xy), 0).r, 60000.0);        // the sky moves like a point at infinity
  let uv = frag.xy / vu.proj.zw;
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let ray = vu.fwd.xyz + vu.right.xyz * (ndc.x * vu.proj.x * vu.proj.y) + vu.up.xyz * (ndc.y * vu.proj.x);
  let world = vu.eye.xyz + ray * sd;
  let b = vu.prevVP * vec4<f32>(world, 1.0);
  if (b.w <= 0.01) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
  return vec4<f32>(uv - uvOf(b), 0.0, 1.0);
}

struct V {
  @builtin(position) clip: vec4<f32>,
  @location(0) now: vec3<f32>,
  @location(1) before: vec3<f32>,
};

fn morphedPos(p: vec3<f32>, vid: u32) -> vec3<f32> {
  var pm = p;
  let n = u32(ob.morph.x);
  for (var t = 0u; t < n; t++) {
    let w = ob.morphW[t >> 2u][t & 3u];
    if (w != 0.0) { pm += morphD[(t * u32(ob.morph.y) + vid) * 2u].xyz * w; }
  }
  return pm;
}

fn out(now: vec3<f32>, before: vec3<f32>) -> V {
  var o: V;
  o.clip = vu.jitVP * vec4<f32>(now, 1.0);
  o.now = now;
  o.before = before;
  return o;
}

@vertex
fn vsRigid(@location(0) p0: vec3<f32>, @builtin(instance_index) i: u32, @builtin(vertex_index) vid: u32) -> V {
  let p = vec4<f32>(morphedPos(p0, vid), 1.0);
  let now = (ob.world * inst[i * 2u] * p).xyz;
  var before = (ob.prevWorld * prevInst[i * 2u] * p).xyz;
  if (distance(now, before) > 12.0) { before = now; }          // a jump (teleport, an instance slot reused): not motion
  return out(now, before);
}

@vertex
fn vsSkin(@location(0) p0: vec3<f32>, @location(4) j: vec4<u32>, @location(5) w: vec4<f32>, @builtin(vertex_index) vid: u32) -> V {
  let p = vec4<f32>(morphedPos(p0, vid), 1.0);
  let now = ((joints[j.x] * w.x + joints[j.y] * w.y + joints[j.z] * w.z + joints[j.w] * w.w) * p).xyz;
  var before = ((prevJoints[j.x] * w.x + prevJoints[j.y] * w.y + prevJoints[j.z] * w.z + prevJoints[j.w] * w.w) * p).xyz;
  if (distance(now, before) > 12.0) { before = now; }
  return out(now, before);
}

@vertex
fn vsSoft(@builtin(vertex_index) vi: u32) -> V {
  let now = softPos[vi].xyz;
  var before = softPrev[vi].xyz;
  if (distance(now, before) > 12.0) { before = now; }
  return out(now, before);
}

@fragment
fn fsMoved(in: V) -> @location(0) vec4<f32> {
  let sd = textureLoad(depthTex, vec2<i32>(in.clip.xy), 0).r;
  let d = dot(in.now - vu.eye.xyz, vu.fwd.xyz);
  if (abs(sd - d) > 0.03 + 0.002 * d) { discard; }            // something else is in front (or this pixel was cut out)
  return vec4<f32>(motionOf(in.now, in.before), ob.info.x, 1.0);
}

// GPU culling + level-of-detail selection for one army, one thread per soldier. Surviving soldiers are appended to the
// visible list of their LOD, and the same atomic bumps the instance count of that LOD's indirect draw, so the CPU
// never learns how many soldiers are drawn. List 0 = detailed mesh (near), list 1 = cheap mesh, list 2 = very cheap mesh (far).
struct Soldier {
  pos: vec3<f32>, heading: f32,
  speed: f32, phase: f32, state: u32, team: u32,
  blend: f32, clipA: u32, clipB: u32, scale: f32,
  tx: f32, tz: f32, speedMul: f32, hitTime: f32,
};
struct CullU {
  planes: array<vec4<f32>, 6>,   // frustum planes, normals pointing inwards
  eye: vec4<f32>,                // xyz, w = extra margin (keeps just-off-screen soldiers so their shadows stay)
  lod: vec4<f32>,                // x = max distance of LOD 0, y = max draw distance, z = list capacity, w = count
  far: vec4<f32>,                // x = distance beyond which the very cheap third mesh is used (list 2)
};

@group(0) @binding(0) var<uniform> u: CullU;
@group(0) @binding(1) var<storage, read> soldiers: array<Soldier>;
@group(0) @binding(2) var<storage, read_write> visible: array<u32>;
@group(0) @binding(3) var<storage, read_write> args: array<atomic<u32>>;   // 3 x drawIndexedIndirect (5 u32 each)

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= u32(u.lod.w)) { return; }
  let s = soldiers[i];
  let c = s.pos + vec3<f32>(0.0, 2.0 * s.scale, 0.0);
  let radius = 3.4 * s.scale + u.eye.w;
  for (var k = 0u; k < 6u; k++) {
    if (dot(u.planes[k].xyz, c) + u.planes[k].w < -radius) { return; }
  }
  let d = length(c - u.eye.xyz);
  if (d > u.lod.y) { return; }
  var l = 0u;
  if (d >= u.lod.x) { l = 1u; }
  if (d >= u.far.x) { l = 2u; }
  let slot = atomicAdd(&args[l * 5u + 1u], 1u);
  visible[l * u32(u.lod.z) + slot] = i;
  if (l == 0u) { atomicAdd(&args[16], 1u); }   // draw 3 (shadows) renders list 0 with the cheap mesh: same count
}

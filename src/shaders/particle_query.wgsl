// `world.queryBox`: the particles inside a box, appended to a list (dead ones left out).
struct Q { lo: vec4<f32>, hi: vec4<f32>, n: vec4<u32> };   // lo.w = 1: only solid, settled matter. n: x particles, y list capacity
@group(0) @binding(0) var<uniform> q: Q;
@group(0) @binding(1) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> found: array<vec4<f32>>;   // xyz, w = id bits
@group(0) @binding(4) var<storage, read_write> total: array<atomic<u32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= q.n.x) { return; }
  let p = pos[i];
  if (any(p.xyz < q.lo.xyz) || any(p.xyz >= q.hi.xyz)) { return; }
  let v = vel[i];
  if (v.w < -1.5 && v.w > -2.5) { return; }
  if (q.lo.w > 0.5) {
    // solid = bonded masonry or settled rubble (slow), or a held block of a solid owner; not loose sand, not anything in flight
    let still = dot(v.xyz, v.xyz) < 9.0;
    if (!(still && v.w > 0.5) && !(v.w < -2.5 && v.w > -3.5)) { return; }
  }
  let k = atomicAdd(&total[0], 1u);
  if (k < q.n.y) { found[k] = p; }
}

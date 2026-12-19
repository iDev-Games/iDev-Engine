// Turns clusters chosen by the CPU into rigid bodies, using the CURRENT particle state (the CPU only picks members).
// Runs as one compute pass: sums -> com -> inertia -> finalize -> mark. Entries: promo[e] = (particle id, body index).
// Per-body fixed-point sums in `pacc` (16 i32 per body): 0 count | 1..3 sum(p-refP)*1024 | 4..6 sum(v)*256 |
// 7..12 inertia Ixx Iyy Izz Ixy Ixz Iyz *64 | 13..15 angular momentum *16.
struct Info { counts: vec4<u32> };   // x = entries, y = body slots to scan
@group(0) @binding(1) var<storage, read> promo: array<vec4<u32>>;
@group(0) @binding(2) var<storage, read> idMap: array<u32>;
@group(0) @binding(3) var<storage, read_write> pos: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> vel: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> local: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> bodies: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> pacc: array<atomic<i32>>;
@group(0) @binding(8) var<uniform> info: Info;

@compute @workgroup_size(64)
fn sums(@builtin(global_invocation_id) gid: vec3<u32>) {
  let e = gid.x;
  if (e >= info.counts.x) { return; }
  let en = promo[e];
  let i = idMap[en.x];
  let b = en.y;
  let refP = bodies[b * 9u + 7u].xyz;
  let p = pos[i].xyz - refP;
  let v = vel[i].xyz;
  let a = b * 16u;
  atomicAdd(&pacc[a], 1);
  atomicAdd(&pacc[a + 1u], i32(p.x * 1024.0));
  atomicAdd(&pacc[a + 2u], i32(p.y * 1024.0));
  atomicAdd(&pacc[a + 3u], i32(p.z * 1024.0));
  atomicAdd(&pacc[a + 4u], i32(v.x * 256.0));
  atomicAdd(&pacc[a + 5u], i32(v.y * 256.0));
  atomicAdd(&pacc[a + 6u], i32(v.z * 256.0));
}

@compute @workgroup_size(64)
fn com(@builtin(global_invocation_id) gid: vec3<u32>) {
  let b = gid.x;
  if (b >= info.counts.y) { return; }
  let a = b * 16u;
  let cnt = f32(atomicLoad(&pacc[a]));
  if (cnt < 0.5) { return; }
  let base = b * 9u;
  let refP = bodies[base + 7u].xyz;
  let sp = vec3<f32>(f32(atomicLoad(&pacc[a + 1u])), f32(atomicLoad(&pacc[a + 2u])), f32(atomicLoad(&pacc[a + 3u])));
  let sv = vec3<f32>(f32(atomicLoad(&pacc[a + 4u])), f32(atomicLoad(&pacc[a + 5u])), f32(atomicLoad(&pacc[a + 6u])));
  bodies[base] = vec4<f32>(refP + sp / (1024.0 * cnt), cnt);
  bodies[base + 1u] = vec4<f32>(sv / (256.0 * cnt), 0.0);
  bodies[base + 2u] = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  bodies[base + 3u] = vec4<f32>(0.0);
}

@compute @workgroup_size(64)
fn inertia(@builtin(global_invocation_id) gid: vec3<u32>) {
  let e = gid.x;
  if (e >= info.counts.x) { return; }
  let en = promo[e];
  let i = idMap[en.x];
  let b = en.y;
  let c = bodies[b * 9u].xyz;
  let r = pos[i].xyz - c;
  let v = vel[i].xyz;
  let a = b * 16u;
  let r2 = dot(r, r);
  // Unit-mass point plus a small sphere term (0.1 = 2/5 * 0.5^2) so thin chunks stay invertible.
  atomicAdd(&pacc[a + 7u], i32((r2 - r.x * r.x + 0.1) * 64.0));
  atomicAdd(&pacc[a + 8u], i32((r2 - r.y * r.y + 0.1) * 64.0));
  atomicAdd(&pacc[a + 9u], i32((r2 - r.z * r.z + 0.1) * 64.0));
  atomicAdd(&pacc[a + 10u], i32(-r.x * r.y * 64.0));
  atomicAdd(&pacc[a + 11u], i32(-r.x * r.z * 64.0));
  atomicAdd(&pacc[a + 12u], i32(-r.y * r.z * 64.0));
  let L = cross(r, v);
  atomicAdd(&pacc[a + 13u], i32(L.x * 16.0));
  atomicAdd(&pacc[a + 14u], i32(L.y * 16.0));
  atomicAdd(&pacc[a + 15u], i32(L.z * 16.0));
}

@compute @workgroup_size(64)
fn finalize(@builtin(global_invocation_id) gid: vec3<u32>) {
  let b = gid.x;
  if (b >= info.counts.y) { return; }
  let a = b * 16u;
  if (atomicLoad(&pacc[a]) == 0) { return; }
  let base = b * 9u;
  let xx = f32(atomicLoad(&pacc[a + 7u])) / 64.0;
  let yy = f32(atomicLoad(&pacc[a + 8u])) / 64.0;
  let zz = f32(atomicLoad(&pacc[a + 9u])) / 64.0;
  let xy = f32(atomicLoad(&pacc[a + 10u])) / 64.0;
  let xz = f32(atomicLoad(&pacc[a + 11u])) / 64.0;
  let yz = f32(atomicLoad(&pacc[a + 12u])) / 64.0;
  let L = vec3<f32>(f32(atomicLoad(&pacc[a + 13u])), f32(atomicLoad(&pacc[a + 14u])), f32(atomicLoad(&pacc[a + 15u]))) / 16.0;
  // Symmetric 3x3 inverse by cofactors.
  let c00 = yy * zz - yz * yz;
  let c01 = xz * yz - xy * zz;
  let c02 = xy * yz - xz * yy;
  let det = xx * c00 + xy * c01 + xz * c02;
  let id = select(1000.0, 1.0 / det, abs(det) > 1e-3);
  let r0 = vec3<f32>(c00, c01, c02) * id;
  let r1 = vec3<f32>(c01, xx * zz - xz * xz, xy * xz - xx * yz) * id;
  let r2 = vec3<f32>(c02, xy * xz - xx * yz, xx * yy - xy * xy) * id;
  bodies[base + 4u] = vec4<f32>(r0, 0.0);
  bodies[base + 5u] = vec4<f32>(r1, 0.0);
  bodies[base + 6u] = vec4<f32>(r2, 0.0);
  bodies[base + 3u] = vec4<f32>(dot(r0, L), dot(r1, L), dot(r2, L), 0.0);
  bodies[base + 8u] = vec4<f32>(1.0, 0.0, 0.0, 0.0);
}

@compute @workgroup_size(64)
fn mark(@builtin(global_invocation_id) gid: vec3<u32>) {
  let e = gid.x;
  if (e >= info.counts.x) { return; }
  let en = promo[e];
  let i = idMap[en.x];
  let b = en.y;
  local[en.x] = vec4<f32>(pos[i].xyz - bodies[b * 9u].xyz, 0.0);
  vel[i].w = 3.0 + f32(b);
}
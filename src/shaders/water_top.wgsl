// Water surface height per column, for hydrostatic pressure on solids (mixed worlds).
// `top` holds 64 x 64 columns of 2 x 2 cells (a 128 x 128 domain): the highest water particle in each, as u32(height * 16). It is cleared
// and refilled every substep from the sorted (predicted) positions, then sim.wgsl reads it as a uniform to know how deep any water
// particle next to a solid is (pressure = gravity x depth).
// Needs common.wgsl first (params, isSolidId).
@group(0) @binding(1) var<storage, read> sortedPos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> top: array<atomic<u32>>;

@compute @workgroup_size(64)
fn clearTop(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x < 4096u) { atomicStore(&top[gid.x], 0u); }
}

@compute @workgroup_size(64)
fn recordTop(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.grid.w) { return; }
  let p = sortedPos[i];
  if (isSolidId(bitcast<u32>(p.w))) { return; }           // only water counts
  let ix = clamp(i32(p.x * 0.5), 0, 63);
  let iz = clamp(i32(p.z * 0.5), 0, 63);
  atomicMax(&top[u32(iz * 64 + ix)], u32(max(p.y + 0.5, 0.0) * 16.0));
}

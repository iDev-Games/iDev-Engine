// Apply gravity and advance to the predicted position x* (in place, unsorted order).
// Solids (mixed worlds) are integrated by the DEM kernel instead, so they are left alone here.
@group(0) @binding(1) var<storage, read_write> pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec4<f32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.grid.w) { return; }
  let p0 = pos[i];
  if (isSolidId(bitcast<u32>(p0.w))) { return; }
  let dt = params.sim.x;
  var v = vel[i].xyz;
  v.y -= params.sim.y * dt;
  // No clamping here: the velocity update (v + (x - x*) / dt) relies on x* = x + v dt, so wall
  // and floor contacts are resolved by the position projection in pbf_delta, which then also
  // removes the normal velocity component naturally.
  let p = p0.xyz + v * dt;
  pos[i] = vec4<f32>(p, p0.w);   // keep the permanent id in w
  vel[i] = vec4<f32>(v, 0.0);
}

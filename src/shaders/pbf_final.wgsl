// Velocity update from the position change, write back to the live buffers.
// sortedU holds u = v - x*/dt (see scatter), so v_new = u + x_final/dt = v + (x_final - x*)/dt.
// XSPH viscosity was already accumulated by the last pbf_delta pass (xsphAcc).
// Solids (mixed worlds) are written by the DEM kernel, not here.
@group(0) @binding(1) var<storage, read> posIn: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> sortedU: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> xsphAcc: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> pos: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> vel: array<vec4<f32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.grid.w) { return; }
  let pw = posIn[i];
  if (isSolidId(bitcast<u32>(pw.w))) { return; }
  let p = pw.xyz;
  var v = sortedU[i].xyz + p / params.sim.x + params.pbf.w * xsphAcc[i].xyz;
  let sp = length(v);
  let maxSpeed = params.sim2.w;
  if (sp > maxSpeed) { v *= maxSpeed / sp; }
  pos[i] = vec4<f32>(p, pw.w);   // keep the permanent id
  vel[i] = vec4<f32>(v, 0.0);
}

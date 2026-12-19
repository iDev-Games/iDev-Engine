// Vehicle pose gather: average position / velocity of a few reference particles (roof corners), one thread. The CPU reads it
// back each frame (3-slot ring, a few frames old) and extrapolates with the velocity to place chase / cockpit cameras.
@group(0) @binding(3) var<storage, read> idMap: array<u32>;
@group(0) @binding(4) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(9) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(10) var<uniform> refs: vec4<u32>;                 // 4 reference particle ids
@group(0) @binding(11) var<storage, read_write> outPose: array<vec4<f32>>;   // 4 positions, then mean velocity

@compute @workgroup_size(1)
fn pose() {
  let ids = array<u32, 4>(refs.x, refs.y, refs.z, refs.w);
  var v = vec3<f32>(0.0);
  for (var k = 0u; k < 4u; k++) {
    let i = idMap[ids[k]];
    outPose[k] = vec4<f32>(pos[i].xyz, 1.0);
    v += vel[i].xyz * 0.25;
  }
  outPose[4] = vec4<f32>(v, 0.0);
}
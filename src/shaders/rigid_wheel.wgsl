// Wheel joints: connect a rigid WHEEL body to a soft chassis lattice. One thread per wheel, run each substep between the
// member contact pass and the body integration (rigid_member.wgsl), adding forces/torques into the same accumulators.
//  * suspension: a spring-damper from the wheel centre to (average position of the chassis anchor particles + rest offset),
//    stiff horizontally (the wheel follows the chassis and pushes it) and soft vertically (springs and dampers)
//  * the equal and opposite load is spread over the anchor particles (velocity change), so the lattice is loaded, not punched
//  * the axle is kept parallel to world X by an alignment torque; spin about it is free
//  * motor: torque about the axle (positive = rolls towards +Z); brake: damping of the axle spin
struct Joint {
  body: u32, n: u32, p0: u32, p1: u32,
  anchors: array<u32, 16>,
  rest: vec4<f32>,          // wheel centre minus the anchor average at rest
};
struct Ctl {
  drive: vec4<f32>,         // throttle (-1..1), brake (0..1), motor torque, brake gain
  spring: vec4<f32>,        // kh, kv, ch, cv
  align: vec4<f32>,         // kAlign, cAlign, max joint force
  counts: vec4<u32>,        // x = wheel count
};
@group(0) @binding(1) var<storage, read> joints: array<Joint>;
@group(0) @binding(2) var<storage, read> idMap: array<u32>;
@group(0) @binding(3) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> vel: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> bodies: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> acc: array<atomic<i32>>;
@group(0) @binding(7) var<uniform> ctl: Ctl;

const S_F: f32 = 16.0;
const S_T: f32 = 2.0;

fn qrot(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

@compute @workgroup_size(64)
fn joint(@builtin(global_invocation_id) gid: vec3<u32>) {
  let w = gid.x;
  if (w >= ctl.counts.x) { return; }
  let J = joints[w];
  let n = f32(J.n);
  var ap = vec3<f32>(0.0);
  var av = vec3<f32>(0.0);
  for (var i = 0u; i < J.n; i++) {
    let idx = idMap[J.anchors[i]];
    ap += pos[idx].xyz;
    av += vel[idx].xyz;
  }
  ap /= n;
  av /= n;
  let base = J.body * 9u;
  if (bodies[base + 8u].x < 0.5 || bodies[base + 8u].x > 1.5) { return; }      // wheel not alive (shattered): joint released
  let com = bodies[base].xyz;
  let bv = bodies[base + 1u].xyz;
  let q = bodies[base + 2u];
  let om = bodies[base + 3u].xyz;
  let dt = params.sim.x;

  let dx = ap + J.rest.xyz - com;
  let dv = av - bv;
  var F = vec3<f32>(ctl.spring.x * dx.x + ctl.spring.z * dv.x,
                    ctl.spring.y * dx.y + ctl.spring.w * dv.y,
                    ctl.spring.x * dx.z + ctl.spring.z * dv.z);
  // The joint can only carry so much (a real axle or mount fails): cap it, so a stalled chassis is not shredded by wheels
  // that keep pushing.
  let fl = length(F);
  if (fl > ctl.align.z) { F *= ctl.align.z / fl; }
  let a = J.body * 16u;
  atomicAdd(&acc[a], i32(F.x * S_F));
  atomicAdd(&acc[a + 1u], i32(F.y * S_F));
  atomicAdd(&acc[a + 2u], i32(F.z * S_F));
  // Reaction on the chassis: spread over the anchors (unit mass each).
  var dvA = -F * dt / n;
  let dl = length(dvA);
  if (dl > 4.0) { dvA *= 4.0 / dl; }
  for (var i = 0u; i < J.n; i++) {
    let idx = idMap[J.anchors[i]];
    vel[idx] = vec4<f32>(vel[idx].xyz + dvA, vel[idx].w);
  }
  // Axle torque: align with X, damp the other spins, motor and brake about the axle.
  let axle = qrot(q, vec3<f32>(1.0, 0.0, 0.0));
  let spin = dot(om, axle);
  let perp = om - spin * axle;
  var tq = ctl.align.x * cross(axle, vec3<f32>(1.0, 0.0, 0.0)) - ctl.align.y * perp;
  tq += axle * (ctl.drive.x * ctl.drive.z) - axle * (ctl.drive.y * ctl.drive.w * spin);
  atomicAdd(&acc[a + 3u], i32(tq.x * S_T));
  atomicAdd(&acc[a + 4u], i32(tq.y * S_T));
  atomicAdd(&acc[a + 5u], i32(tq.z * S_T));
}
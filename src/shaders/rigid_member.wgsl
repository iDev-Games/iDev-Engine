// Rigid chunks. A cluster of bonded particles that has broken free of the structure is promoted to ONE rigid body:
// its members stop running bond springs and instead follow the body's transform. Each member still senses contacts
// (neighbour particles, ground, ball) and adds that force and torque to its body with fixed-point atomics; the body
// integrates once per substep.  Marker: a member particle has vel.w = 3 + body index (set by rigid_init.wgsl).
// Bodies live in `bodies` (9 vec4 each):
//   0 com.xyz, mass | 1 vel | 2 quaternion xyzw | 3 angular velocity | 4..6 inverse inertia rows (body frame)
//   7 spare | 8.x state (0 free, 1 active, 2 releasing members back to the bond solver)
// Accumulators `acc` (16 i32 per body): 0..2 force*16, 3..5 torque*2, 6 max single-particle force, 7..9 impulse*16,
// 10..12 angular impulse*2.
@group(0) @binding(1) var<storage, read> sortedPos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> sortedVel: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> offsets: array<u32>;
@group(0) @binding(4) var<storage, read_write> pos: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> vel: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read> local: array<vec4<f32>>;          // member offset from the body centre, by particle id
@group(0) @binding(7) var<storage, read_write> bodies: array<vec4<f32>>;
@group(0) @binding(8) var<storage, read_write> acc: array<atomic<i32>>;

override BREAK_FORCE: f32 = 2200.0;   // one member feeling more than this (cells/s^2 of a unit mass) shatters the chunk
const S_F: f32 = 16.0;
const S_T: f32 = 2.0;
const F_MAX: f32 = 3000.0;

fn qrot(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
fn qconj(q: vec4<f32>) -> vec4<f32> { return vec4<f32>(-q.xyz, q.w); }
fn qmul(a: vec4<f32>, b: vec4<f32>) -> vec4<f32> {
  return vec4<f32>(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz));
}

@compute @workgroup_size(64)
fn members(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.grid.w) { return; }
  let v0 = sortedVel[i];
  if (v0.w < 3.0) { return; }
  let b = u32(v0.w - 2.5);
  let base = b * 9u;
  let bstate = bodies[base + 8u];
  let pw = sortedPos[i];
  let id = bitcast<u32>(pw.w);
  let com = bodies[base].xyz;
  let mass = bodies[base].w;
  let bv = bodies[base + 1u].xyz;
  let q = bodies[base + 2u];
  let om = bodies[base + 3u].xyz;
  let rw = qrot(q, local[id].xyz);
  let pn = com + rw;
  let vn = bv + cross(om, rw);

  // Contact forces on this member. Same soft-sphere model as sim.wgsl; damping grows with the chunk size
  // (a heavier body needs more damping per contact to stay as calm as a single grain).
  let k = params.sim.z;
  let damp = params.sim.w * pow(mass, 0.1667);
  let visc = params.sim2.x;
  let p = pw.xyz;
  var f = vec3<f32>(0.0);
  let ci = pointCell(p);
  beginNeighbours(ci);
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      let runs = neighbourRuns(ci, dy, dz);
      for (var run = 0u; run < 2u; run++) {
        let s = select(runs.x, runs.z, run == 1u);
        let e = select(runs.y, runs.w, run == 1u);
        for (var j = s; j < e; j++) {
          if (j == i) { continue; }
          let d = p - sortedPos[j].xyz;
          let r2 = dot(d, d);
          if (r2 >= 1.0 || r2 < 1e-10) { continue; }
          if (sortedVel[j].w < -3.5) { continue; }   // a held block that is not solid
          let vj = sortedVel[j];
          if (vj.w == v0.w) { continue; }                      // same chunk: rigid, no internal contact
          let r = sqrt(r2);
          let n = d / r;
          let vr = v0.xyz - vj.xyz;
          let vnr = dot(vr, n);
          let overlap = 1.0 - r;
          f += n * max(k * overlap - damp * vnr, 0.0) - (vr - n * vnr) * (visc * overlap);
        }
      }
    }
  }
  // Wrecking ball (kinematic sphere).
  if (params.sphere.w > 0.0) {
    let sr = params.sphere.w + 0.5;
    let ds = p - params.sphere.xyz;
    let dl = length(ds);
    if (dl < sr) {
      let nn = ds / max(dl, 1e-5);
      let vrel = dot(v0.xyz - params.sphereVel.xyz, nn);
      f += nn * max(4.0 * k * (sr - dl) - 2.0 * damp * vrel, 0.0);
    }
  }
  for (var xi = 0u; xi < params.nx.x; xi++) {
    let xc = params.xs[xi];
    let xr = xc.w + 0.5;
    let dx = p - xc.xyz;
    let dxl = length(dx);
    if (dxl < xr) {
      let nn = dx / max(dxl, 1e-5);
      let vrel = dot(v0.xyz - params.xv[xi].xyz, nn);
      f += nn * max(4.0 * k * (xr - dxl) - 2.0 * damp * vrel, 0.0);
    }
  }
  // Ground: the terrain surface (or the plane y = 0.5 without one).
  let gnd = terrainHeight(p.x, p.z);
  let gn = terrainNormal(p.x, p.z);
  let pen = 0.5 - dot(p - vec3<f32>(p.x, gnd, p.z), gn);
  if (pen > 0.0) {
    let fy = max(k * pen - damp * dot(v0.xyz, gn), 0.0);
    f += gn * fy;
    // Coulomb friction at the contact point (v0 includes the body's spin): at most mu x normal force, never more than
    // what stops the slip this step. Tyres (grip body, bodies[7].w > 1.5) are rubber: mu 1.5.
    let mu = select(params.sim2.z, 1.5, bodies[base + 7u].w > 1.5);
    let vt = v0.xyz - gn * dot(v0.xyz, gn);
    let sp = length(vt);
    if (sp > 1e-4) {
      let ft = min(mu * fy, sp / params.sim.x);
      f -= vt / sp * ft;
    }
  }
  let fl = length(f);
  if (fl > F_MAX) { f *= F_MAX / fl; }

  var wOut = v0.w;
  if (bstate.x > 1.5) {
    // The chunk is shattering: members go back to the bond solver. Those that just took a hard hit lose their bonds.
    wOut = select(2.0, -1.0, fl > 0.5 * BREAK_FORCE);   // (explosions still shatter tyres: they push acc[6] past any threshold)
  } else {
    let r = p - com;
    let tq = cross(r, f);
    let a = b * 16u;
    atomicAdd(&acc[a], i32(f.x * S_F));
    atomicAdd(&acc[a + 1u], i32(f.y * S_F));
    atomicAdd(&acc[a + 2u], i32(f.z * S_F));
    atomicAdd(&acc[a + 3u], i32(tq.x * S_T));
    atomicAdd(&acc[a + 4u], i32(tq.y * S_T));
    atomicAdd(&acc[a + 5u], i32(tq.z * S_T));
    atomicMax(&acc[a + 6u], i32(fl));
  }
  pos[i] = vec4<f32>(pn, pw.w);
  vel[i] = vec4<f32>(vn, wOut);
}

@compute @workgroup_size(64)
fn integrate(@builtin(global_invocation_id) gid: vec3<u32>) {
  let b = gid.x;
  if (b >= params.wrap.y) { return; }
  let base = b * 9u;
  let st = bodies[base + 8u].x;
  if (st < 0.5) { return; }
  if (st > 1.5) { bodies[base + 8u].x = 0.0; return; }          // members were handed back last substep: free the slot
  let a = b * 16u;
  let F = vec3<f32>(f32(atomicExchange(&acc[a], 0)), f32(atomicExchange(&acc[a + 1u], 0)), f32(atomicExchange(&acc[a + 2u], 0))) / S_F;
  let T = vec3<f32>(f32(atomicExchange(&acc[a + 3u], 0)), f32(atomicExchange(&acc[a + 4u], 0)), f32(atomicExchange(&acc[a + 5u], 0))) / S_T;
  let maxF = f32(atomicExchange(&acc[a + 6u], 0));
  let J = vec3<f32>(f32(atomicExchange(&acc[a + 7u], 0)), f32(atomicExchange(&acc[a + 8u], 0)), f32(atomicExchange(&acc[a + 9u], 0))) / S_F;
  let JT = vec3<f32>(f32(atomicExchange(&acc[a + 10u], 0)), f32(atomicExchange(&acc[a + 11u], 0)), f32(atomicExchange(&acc[a + 12u], 0))) / S_T;
  // Tyres (grip body, bodies[7].w > 1) carry the vehicle's weight through a few contact particles and are rubber: 6x tougher.
  let tough = select(1.0, 6.0, bodies[base + 7u].w > 1.05);
  if (maxF > BREAK_FORCE * tough) { bodies[base + 8u].x = 2.0; return; }

  let dt = params.sim.x;
  var com = bodies[base].xyz;
  let mass = bodies[base].w;
  var v = bodies[base + 1u].xyz;
  var q = bodies[base + 2u];
  var om = bodies[base + 3u].xyz;
  let i0 = bodies[base + 4u].xyz;
  let i1 = bodies[base + 5u].xyz;
  let i2 = bodies[base + 6u].xyz;

  v += (F / mass + vec3<f32>(0.0, -params.sim.y, 0.0)) * dt + J / mass;
  // Angular: world torque -> body frame, apply the inverse inertia, back to world.
  let tb = qrot(qconj(q), T * dt + JT);
  let ab = vec3<f32>(dot(i0, tb), dot(i1, tb), dot(i2, tb));
  om += qrot(q, ab);
  let sp = length(v);
  if (sp > params.sim2.w) { v *= params.sim2.w / sp; }
  let ws = length(om);
  if (ws > 40.0) { om *= 40.0 / ws; }
  com += v * dt;
  q = normalize(q + 0.5 * dt * qmul(vec4<f32>(om, 0.0), q));

  bodies[base] = vec4<f32>(com, mass);
  bodies[base + 1u] = vec4<f32>(v, 0.0);
  bodies[base + 2u] = q;
  bodies[base + 3u] = vec4<f32>(om, 0.0);
}
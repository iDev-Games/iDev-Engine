// GPU ragdolls for crowd soldiers. A soldier that is blasted, hit by flying debris or loses the masonry under its feet turns into an
// articulated body: 11 rigid bodies, 10 joints (ball with cone limit / hinge with angle limits), solved with XPBD (small steps,
// position constraints, velocities from positions) - the same maths as src/physics/articulated.ts in limp mode, run for thousands
// of soldiers at once: ONE THREAD PER RAGDOLL does the whole substep loop on private arrays.
//
// Entry points (all share one bind group):
//   blast : (API) every living soldier within a radius becomes "pending" with a radial knock velocity
//   spawn : every pending soldier gets a ragdoll slot, initialised from its current animated pose (previous frame's jointMats)
//   step  : advance all awake ragdolls one sim tick (fixed ~300 Hz substeps), sleep them when they come to rest
//   emit  : write each ragdoll's body transforms into the crowd's jointMats (3 rows per joint) so the normal crowd mesh draws it
//
// Marker on the soldier (state stays 2 = dead so guns, census and fall logic keep working): clipA = 100 pending, 101 active
// (the slot index lives in the bits of `speed`). Pending knock velocity is carried in tx (x), speedMul (y), tz (z).
struct Soldier {
  pos: vec3<f32>, heading: f32,
  speed: f32, phase: f32, state: u32, team: u32,
  blend: f32, clipA: u32, clipB: u32, scale: f32,
  tx: f32, tz: f32, speedMul: f32, hitTime: f32,
};
struct BodySpec { invM: f32, nSph: u32, p0: u32, p1: u32, invI: vec4<f32>, pivot: vec4<f32>, sph: array<vec4<f32>, 4> };
struct JointSpec { a: u32, b: u32, kind: u32, p: u32, ra: vec4<f32>, rb: vec4<f32>, lim: vec4<f32>, pad: vec4<f32> };
struct Params {
  counts: vec4<u32>,       // x = soldiers, y = skeleton joints, z = ragdoll capacity, w = unused
  sim: vec4<f32>,          // x = simDt, y = time, z = gravity, w = friction
  blastC: vec4<f32>,       // xyz = centre, w = radius (0 = no blast this tick)
  blastP: vec4<f32>,       // x = strength, y = extra upward speed
  hands: vec4<f32>,        // x = weapon joint offset below the right forearm pivot, y = offhand offset below the left one
};
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> soldiers: array<Soldier>;
@group(0) @binding(2) var<storage, read_write> jointMats: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> bodySpec: array<BodySpec>;
@group(0) @binding(4) var<storage, read> jointSpec: array<JointSpec>;
@group(0) @binding(5) var<storage, read_write> rag: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> ctl: array<atomic<u32>>;   // [0] = ragdolls allocated so far

const NB = 11u;
const NJ = 10u;
const STRIDE = 47u;            // vec4 per ragdoll: 3 header + 11 bodies * (x, q, v, w)
const SUBHZ = 300.0;           // substeps per simulated second
const SLEEP_AFTER = 0.8;       // seconds below the rest speed
const REST_SPEED = 0.25;       // cells/s

// ---------------------------------------------------------------------------------------------- quaternion helpers (x, y, z, w)
fn qmul(a: vec4<f32>, b: vec4<f32>) -> vec4<f32> {
  return vec4<f32>(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz));
}
fn qconj(q: vec4<f32>) -> vec4<f32> { return vec4<f32>(-q.xyz, q.w); }
fn qrot(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
fn qlogV(q: vec4<f32>) -> vec3<f32> {              // rotation vector (axis * angle, shortest way round)
  var v = q.xyz; var w = q.w;
  if (w < 0.0) { v = -v; w = -w; }
  let s = length(v);
  if (s < 1e-9) { return vec3<f32>(0.0); }
  return v / s * (2.0 * atan2(s, w));
}
fn quatFromRows(r0: vec3<f32>, r1: vec3<f32>, r2: vec3<f32>) -> vec4<f32> {
  let tr = r0.x + r1.y + r2.z;
  var q: vec4<f32>;
  if (tr > 0.0) {
    let s = sqrt(tr + 1.0) * 2.0;
    q = vec4<f32>((r2.y - r1.z) / s, (r0.z - r2.x) / s, (r1.x - r0.y) / s, 0.25 * s);
  } else if (r0.x > r1.y && r0.x > r2.z) {
    let s = sqrt(1.0 + r0.x - r1.y - r2.z) * 2.0;
    q = vec4<f32>(0.25 * s, (r0.y + r1.x) / s, (r0.z + r2.x) / s, (r2.y - r1.z) / s);
  } else if (r1.y > r2.z) {
    let s = sqrt(1.0 + r1.y - r0.x - r2.z) * 2.0;
    q = vec4<f32>((r0.y + r1.x) / s, 0.25 * s, (r1.z + r2.y) / s, (r0.z - r2.x) / s);
  } else {
    let s = sqrt(1.0 + r2.z - r0.x - r1.y) * 2.0;
    q = vec4<f32>((r0.z + r2.x) / s, (r1.z + r2.y) / s, 0.25 * s, (r1.x - r0.y) / s);
  }
  return normalize(q);
}
fn rowsOf(q: vec4<f32>, scale: f32) -> array<vec3<f32>, 3> {
  let x = q.x; let y = q.y; let z = q.z; let w = q.w;
  return array<vec3<f32>, 3>(
    scale * vec3<f32>(1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w), 2.0 * (x * z + y * w)),
    scale * vec3<f32>(2.0 * (x * y + z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w)),
    scale * vec3<f32>(2.0 * (x * z - y * w), 2.0 * (y * z + x * w), 1.0 - 2.0 * (x * x + y * y)),
  );
}
fn hash1(x: u32) -> f32 {
  var h = x * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  return f32(((h >> 22u) ^ h) & 0xffffffu) / 16777216.0;
}

// ---------------------------------------------------------------------------------------------- blast (API)
@compute @workgroup_size(64)
fn blast(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= P.counts.x || P.blastC.w <= 0.0) { return; }
  var s = soldiers[i];
  if (s.state == 2u || s.state == 3u || s.scale <= 0.0) { return; }
  let d = (s.pos + vec3<f32>(0.0, 1.8, 0.0)) - P.blastC.xyz;
  let dist = length(d);
  if (dist >= P.blastC.w) { return; }
  let f = 1.0 - dist / P.blastC.w;
  var dir = vec3<f32>(0.0, 1.0, 0.0);
  if (dist > 0.05) { dir = d / dist; }
  var k = dir * P.blastP.x * f;
  k.y += P.blastP.y * f + 2.0;
  s.state = 2u; s.clipA = 100u; s.clipB = 4u; s.blend = 0.0; s.hitTime = P.sim.y; s.speed = 0.0;
  s.tx = k.x; s.speedMul = k.y; s.tz = k.z;
  soldiers[i] = s;
}

// ---------------------------------------------------------------------------------------------- spawn
@compute @workgroup_size(64)
fn spawn(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= P.counts.x) { return; }
  var s = soldiers[i];
  if (!(s.state == 2u && s.clipA == 100u)) { return; }
  let slot = atomicAdd(&ctl[0], 1u);
  if (slot >= P.counts.z) { s.clipA = 0u; soldiers[i] = s; return; }     // out of slots: plain "die" animation
  let J = P.counts.y;
  let base = slot * STRIDE;
  let knock = vec3<f32>(s.tx, s.speedMul, s.tz);
  // bodies from the pose of the previous frame
  var q6 = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  var q4 = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  for (var j = 0u; j < NB; j++) {
    let m = (i * J + j) * 3u;
    let a = jointMats[m]; let b = jointMats[m + 1u]; let c = jointMats[m + 2u];
    let sc = max(length(a.xyz), 1e-4);
    let q = quatFromRows(a.xyz / sc, b.xyz / sc, c.xyz / sc);
    let piv = vec3<f32>(a.w, b.w, c.w);
    let x = piv - qrot(q, bodySpec[j].pivot.xyz * sc);
    let o = base + 3u + j * 4u;
    let tumble = vec3<f32>(hash1(i * 13u + j * 7u), hash1(i * 17u + j * 3u + 1u), hash1(i * 19u + j * 5u + 2u)) - vec3<f32>(0.5);
    rag[o] = vec4<f32>(x, 0.0);
    rag[o + 1u] = q;
    rag[o + 2u] = vec4<f32>(knock * (0.85 + 0.3 * hash1(i * 5u + j)), 0.0);
    rag[o + 3u] = vec4<f32>(tumble * 3.0 + cross(vec3<f32>(0.0, 1.0, 0.0), knock) * 0.08, 0.0);
    if (j == 6u) { q6 = q; }
    if (j == 4u) { q4 = q; }
  }
  // the hands keep their pose relative to the forearms (a pilum stays in the fist, a shield on the arm)
  var wRel = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  var oRel = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  if (J > 12u) {
    let mw = (i * J + 11u) * 3u; let mo = (i * J + 12u) * 3u;
    let aw = jointMats[mw]; let bw = jointMats[mw + 1u]; let cw = jointMats[mw + 2u];
    let ao = jointMats[mo]; let bo = jointMats[mo + 1u]; let co = jointMats[mo + 2u];
    let sw = max(length(aw.xyz), 1e-4); let so = max(length(ao.xyz), 1e-4);
    wRel = qmul(qconj(q6), quatFromRows(aw.xyz / sw, bw.xyz / sw, cw.xyz / sw));
    oRel = qmul(qconj(q4), quatFromRows(ao.xyz / so, bo.xyz / so, co.xyz / so));
  }
  rag[base] = vec4<f32>(bitcast<f32>(i), 0.0, 0.0, s.scale);
  rag[base + 1u] = wRel;
  rag[base + 2u] = oRel;
  s.clipA = 101u;
  s.speed = bitcast<f32>(slot);
  soldiers[i] = s;
}

// ---------------------------------------------------------------------------------------------- step (one thread per ragdoll)
var<private> X: array<vec3<f32>, 11>;
var<private> XP: array<vec3<f32>, 11>;
var<private> Q: array<vec4<f32>, 11>;
var<private> QP: array<vec4<f32>, 11>;
var<private> V: array<vec3<f32>, 11>;
var<private> W: array<vec3<f32>, 11>;
var<private> LAM: array<f32, 44>;
var<private> RC: array<vec3<f32>, 44>;
var<private> NC: array<vec3<f32>, 44>;      // contact normals (the terrain surface normal)

fn invIw(i: u32, v: vec3<f32>) -> vec3<f32> {
  let l = qrot(qconj(Q[i]), v);
  return qrot(Q[i], l * bodySpec[i].invI.xyz);
}
fn rotateB(i: u32, d: vec3<f32>) {
  let dq = qmul(vec4<f32>(d * 0.5, 0.0), Q[i]);
  Q[i] = normalize(Q[i] + dq);
}
fn applyCorr(a: u32, b: u32, theta: vec3<f32>) {
  let c = length(theta);
  if (c < 1e-9) { return; }
  let n = theta / c;
  let wa = dot(n, invIw(a, n));
  let wb = dot(n, invIw(b, n));
  let dl = c / (wa + wb);
  rotateB(b, invIw(b, n) * dl);
  rotateB(a, invIw(a, n) * (-dl));
}

fn substep(h: f32) {
  let g = P.sim.z;
  for (var i = 0u; i < NB; i++) {
    XP[i] = X[i]; QP[i] = Q[i];
    V[i] = V[i] + vec3<f32>(0.0, -g, 0.0) * h;
    X[i] = X[i] + V[i] * h;
    Q[i] = normalize(Q[i] + qmul(vec4<f32>(W[i] * h * 0.5, 0.0), Q[i]));
  }
  for (var k = 0u; k < NJ; k++) {
    let js = jointSpec[k];
    let a = js.a; let b = js.b;
    let ima = bodySpec[a].invM; let imb = bodySpec[b].invM;
    // the two attachment points must coincide
    let r1 = qrot(Q[a], js.ra.xyz);
    let r2 = qrot(Q[b], js.rb.xyz);
    let d = (X[b] + r2) - (X[a] + r1);
    let c = length(d);
    if (c > 1e-9) {
      let nn = d / c;
      let w1 = ima + dot(cross(r1, nn), invIw(a, cross(r1, nn)));
      let w2 = imb + dot(cross(r2, nn), invIw(b, cross(r2, nn)));
      let dl = c / (w1 + w2);
      X[a] = X[a] + nn * (dl * ima);
      X[b] = X[b] - nn * (dl * imb);
      rotateB(a, invIw(a, cross(r1, nn * dl)));
      rotateB(b, invIw(b, cross(r2, nn * (-dl))));
    }
    if (js.kind == 1u) {                          // hinge about local +X
      let ap = qrot(Q[a], vec3<f32>(1.0, 0.0, 0.0));
      let ac = qrot(Q[b], vec3<f32>(1.0, 0.0, 0.0));
      applyCorr(a, b, cross(ac, ap));
      let u = qrot(Q[a], vec3<f32>(0.0, 0.0, 1.0));
      let v = qrot(Q[b], vec3<f32>(0.0, 0.0, 1.0));
      let axis = qrot(Q[a], vec3<f32>(1.0, 0.0, 0.0));
      let phi = atan2(dot(axis, cross(u, v)), dot(u, v));
      let cl = min(js.lim.z, max(js.lim.y, phi));
      if (cl != phi) { applyCorr(a, b, axis * (cl - phi)); }
    } else {                                      // ball: cone limit around the rest relative orientation
      let rel = qmul(qconj(Q[a]), Q[b]);
      let dev = qlogV(rel);
      let ang = length(dev);
      if (ang > js.lim.x) {
        let axisW = qrot(Q[a], dev / ang);
        applyCorr(a, b, axisW * (-(ang - js.lim.x)));
      }
    }
  }
  // ground contacts (the terrain surface, or the plane y = 0 without a terrain)
  for (var i = 0u; i < NB; i++) {
    let spec = bodySpec[i];
    for (var s = 0u; s < 4u; s++) {
      let idx = i * 4u + s;
      LAM[idx] = 0.0;
      if (s >= spec.nSph) { continue; }
      let sp = spec.sph[s];
      let r = qrot(Q[i], sp.xyz);
      let p = X[i] + r;
      let gy = terrainHeight(p.x, p.z);
      let nn = terrainNormal(p.x, p.z);
      let pen = sp.w - dot(p - vec3<f32>(p.x, gy, p.z), nn);
      if (pen <= 0.0) { continue; }
      let cr = cross(r, nn);
      let w = spec.invM + dot(cr, invIw(i, cr));
      let dl = pen / w;
      X[i] = X[i] + nn * (dl * spec.invM);
      rotateB(i, invIw(i, cross(r, nn * dl)));
      LAM[idx] = dl;
      RC[idx] = r;
      NC[idx] = nn;
    }
  }
  // velocities from positions
  for (var i = 0u; i < NB; i++) {
    var v = (X[i] - XP[i]) / h;
    let dq = qmul(Q[i], qconj(QP[i]));
    let sgn = select(1.0, -1.0, dq.w < 0.0);
    var w = dq.xyz * (2.0 * sgn / h);
    v = v * (1.0 - 0.02 * h);
    w = w * (1.0 - 0.6 * h);
    let sv = length(v); if (sv > 40.0) { v = v * (40.0 / sv); }
    let sw = length(w); if (sw > 40.0) { w = w * (40.0 / sw); }
    V[i] = v; W[i] = w;
  }
  // joint damping: remove part of the relative angular velocity (keeps the limbs from whipping)
  for (var k = 0u; k < NJ; k++) {
    let js = jointSpec[k];
    let rel = W[js.b] - W[js.a];
    let f = min(0.5, js.lim.w * h);
    W[js.b] = W[js.b] - rel * f;
    W[js.a] = W[js.a] + rel * (f * 0.5);
  }
  // Coulomb friction at the contacts
  for (var i = 0u; i < NB; i++) {
    let spec = bodySpec[i];
    for (var s = 0u; s < 4u; s++) {
      let idx = i * 4u + s;
      if (LAM[idx] <= 0.0) { continue; }
      let r = RC[idx];
      let vp = V[i] + cross(W[i], r);
      let nc = NC[idx];
      let vt = vp - nc * dot(vp, nc);
      let sp = length(vt);
      if (sp < 1e-9) { continue; }
      let t = vt / sp;
      let ct = cross(r, t);
      let wt = spec.invM + dot(ct, invIw(i, ct));
      let jn = LAM[idx] / h;
      let jt = min(sp / wt, P.sim.w * jn);
      V[i] = V[i] - t * (jt * spec.invM);
      W[i] = W[i] - invIw(i, cross(r, t * jt));
    }
  }
}

@compute @workgroup_size(64)
fn step(@builtin(global_invocation_id) gid: vec3<u32>) {
  let r = gid.x;
  if (r >= min(atomicLoad(&ctl[0]), P.counts.z)) { return; }
  let base = r * STRIDE;
  var hdr = rag[base];
  if (hdr.z >= SLEEP_AFTER) { return; }                      // asleep
  for (var j = 0u; j < NB; j++) {
    let o = base + 3u + j * 4u;
    X[j] = rag[o].xyz; Q[j] = rag[o + 1u]; V[j] = rag[o + 2u].xyz; W[j] = rag[o + 3u].xyz;
  }
  let dt = P.sim.x;
  let n = clamp(u32(ceil(dt * SUBHZ)), 1u, 16u);
  let h = dt / f32(n);
  for (var s = 0u; s < n; s++) { substep(h); }
  var fastest = 0.0;
  var ok = true;
  for (var j = 0u; j < NB; j++) {
    let o = base + 3u + j * 4u;
    if (!(abs(X[j].x) < 1.0e6 && abs(X[j].y) < 1.0e6 && abs(X[j].z) < 1.0e6)) { ok = false; }
    rag[o] = vec4<f32>(X[j], 0.0); rag[o + 1u] = Q[j]; rag[o + 2u] = vec4<f32>(V[j], 0.0); rag[o + 3u] = vec4<f32>(W[j], 0.0);
    fastest = max(fastest, length(V[j]));
  }
  hdr.y += dt;
  if (!ok) { hdr.z = SLEEP_AFTER + 1.0; }
  else if (fastest < REST_SPEED) { hdr.z += dt; } else { hdr.z = 0.0; }
  rag[base] = hdr;
  // keep the soldier record near its body (the culling pass and the "dead" logic read it)
  let owner = bitcast<u32>(hdr.x);
  soldiers[owner].pos = vec3<f32>(X[0].x, terrainHeight(X[0].x, X[0].z), X[0].z);
}

// ---------------------------------------------------------------------------------------------- emit (one thread per ragdoll)
@compute @workgroup_size(64)
fn emit(@builtin(global_invocation_id) gid: vec3<u32>) {
  let r = gid.x;
  if (r >= min(atomicLoad(&ctl[0]), P.counts.z)) { return; }
  let base = r * STRIDE;
  var hdr = rag[base];
  if (hdr.z >= SLEEP_AFTER + 1.0) { return; }                 // asleep and already written: the pose pass leaves these bones alone
  let owner = bitcast<u32>(hdr.x);
  let J = P.counts.y;
  let sc = hdr.w;
  var pr = array<vec3<f32>, 11>();
  var qs = array<vec4<f32>, 11>();
  for (var j = 0u; j < NB; j++) {
    let o = base + 3u + j * 4u;
    let x = rag[o].xyz;
    let q = rag[o + 1u];
    qs[j] = q;
    let p = x + qrot(q, bodySpec[j].pivot.xyz * sc);
    pr[j] = p;
    let rows = rowsOf(q, sc);
    let m = (owner * J + j) * 3u;
    jointMats[m] = vec4<f32>(rows[0], p.x);
    jointMats[m + 1u] = vec4<f32>(rows[1], p.y);
    jointMats[m + 2u] = vec4<f32>(rows[2], p.z);
  }
  if (J > 12u) {
    // weapon (right hand, below armR_l = body 6) and offhand (left hand, below armL_l = body 4)
    for (var k = 0u; k < 2u; k++) {
      let parent = select(4u, 6u, k == 0u);
      let rel = rag[base + 1u + k];
      let off = select(P.hands.y, P.hands.x, k == 0u);
      let q = qmul(qs[parent], rel);
      let p = pr[parent] + qrot(qs[parent], vec3<f32>(0.0, off * sc, 0.0));
      let rows = rowsOf(q, sc);
      let m = (owner * J + 11u + k) * 3u;
      jointMats[m] = vec4<f32>(rows[0], p.x);
      jointMats[m + 1u] = vec4<f32>(rows[1], p.y);
      jointMats[m + 2u] = vec4<f32>(rows[2], p.z);
    }
  }
  if (hdr.z >= SLEEP_AFTER) { hdr.z = SLEEP_AFTER + 1.0; rag[base] = hdr; }   // final pose written; skip this ragdoll from now on
}

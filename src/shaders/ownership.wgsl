// PARTICLE OWNERSHIP (`world.ownership`, physics/ownership.ts). Every particle has at most one owner. An owner is a table of slots (local position + part index) carried by
// up to 32 moving parts; a held block flies to its slot and stays in it. Runs once per frame BEFORE the sort and the solver.
//
// A held particle keeps its TRUE position in `pos` (so renderers and queries need nothing special) and marks itself in vel.w: -3 = held and solid (others collide with it),
// -4 = held, others pass through. sim.wgsl copies both through untouched. Per id: held[id] = x: ((owner + 1) << 24) | slot (0 = free), y: its part in `parts` + 1 (the
// renderer turns the cube with it), z: the slot's colour (0 = keep), painted onto the block by ownership_paint.wgsl.

struct OwnerU { a: vec4<u32>, b: vec4<f32>, c: vec4<u32> };   // a: x first slot, y capacity (slots in use), z slot count of the table, w flags (1 fill in order, 2 solid, 4 stealable, 8 releasing)
                                                               // b: x flight speed, y snap rate, z, w: velocity given when released by `destroy`.  c: x first part, y part count
struct Op {
  c: vec4<f32>,   // centre, radius
  v: vec4<f32>,   // velocity xyz, w = outward speed from the centre
  k: vec4<u32>,   // x type (1 claim, 3 release, 4 transfer), y owner a, z owner b, w max particles
  p: vec4<f32>,   // x chance per particle, y random spread speed, z chance to steal from a stealable owner
};
struct U { n: vec4<u32>, t: vec4<f32>, owners: array<OwnerU, 32>, ops: array<Op, 32> };   // n: particles, frame, ops; t.x = frame dt
struct Part { r0: vec4<f32>, r1: vec4<f32>, r2: vec4<f32> };                              // rows of a 3 x 4 matrix

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> parts: array<Part, 1280>;     // shared by all owners, each has a range of them
@group(0) @binding(2) var<uniform> before: array<Part, 1280>;    // last frame's parts
@group(0) @binding(3) var<storage, read_write> pos: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> vel: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> bonds: array<u32>;
@group(0) @binding(6) var<storage, read_write> sleepBuf: array<u32>;
@group(0) @binding(7) var<storage, read_write> held: array<vec4<u32>>;
@group(0) @binding(8) var<storage, read_write> taken: array<atomic<u32>>;   // by slot: particle id + 1
@group(0) @binding(9) var<storage, read> slots: array<vec4<u32>>;           // two per slot: (local xyz as float bits, part), (colour, 0, 0, 0)
@group(0) @binding(10) var<storage, read_write> cnt: array<atomic<u32>>;    // [owner] held, [32 + owner] settled, [64 + owner] fill cursor, [96 + op] budget used

const NONE = 0xffffffffu;
const BOND_SLOTS = 18u;
const ID_MASK = 0xfffffu;

fn rnd(v: u32) -> f32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return f32(((w >> 22u) ^ w) & 0xffffffu) / 16777216.0;
}
fn cutBonds(id: u32) {
  if (id * BOND_SLOTS + BOND_SLOTS > arrayLength(&bonds)) { return; }
  for (var k = 0u; k < BOND_SLOTS; k++) {
    let raw = bonds[id * BOND_SLOTS + k];
    if (raw == NONE) { continue; }
    let other = raw & ID_MASK;
    for (var t = 0u; t < BOND_SLOTS; t++) {
      let back = bonds[other * BOND_SLOTS + t];
      if (back != NONE && (back & ID_MASK) == id) { bonds[other * BOND_SLOTS + t] = NONE; }
    }
    sleepBuf[other] = 0u;   // a sleeping neighbour must notice that its support has gone
    bonds[id * BOND_SLOTS + k] = NONE;
  }
}
// take a free slot of owner a for particle id; NONE when it is full
fn take(a: u32, id: u32, tries: u32) -> u32 {
  let A = u.owners[a].a;
  if (A.y == 0u || (A.w & 8u) != 0u) { return NONE; }
  if ((A.w & 1u) != 0u) {                              // IN ORDER: the lowest free slot. The cursor starts again every frame, so holes and a raised capacity refill
    loop {
      let s = atomicAdd(&cnt[64u + a], 1u);
      if (s >= A.y) { return NONE; }
      var r = atomicCompareExchangeWeak(&taken[A.x + s], 0u, id + 1u);
      while (!r.exchanged && r.old_value == 0u) { r = atomicCompareExchangeWeak(&taken[A.x + s], 0u, id + 1u); }   // a weak exchange may fail for no reason
      if (r.exchanged) { return s; }
    }
  }
  var s = u32(rnd(id * 31u + u.n.y * 7919u) * f32(A.y)) % A.y;
  for (var t = 0u; t < tries; t++) {
    let r = atomicCompareExchangeWeak(&taken[A.x + s], 0u, id + 1u);
    if (r.exchanged) { return s; }
    s = (s + 1u + t * 7u) % A.y;
  }
  return NONE;
}
fn vacate(o: u32) { atomicStore(&taken[u.owners[(o >> 24u) - 1u].a.x + (o & 0xffffffu)], 0u); }
fn budget(q: u32, limit: u32) -> bool { return atomicAdd(&cnt[96u + q], 1u) < limit; }

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= u.n.x) { return; }
  let dt = u.t.x;
  let pw = pos[i];
  let id = bitcast<u32>(pw.w);
  let v4 = vel[i];
  var o = held[id].x;
  if (v4.w >= 3.0) { return; }                        // member of a rigid chunk
  if (v4.w < -1.5 && v4.w > -2.5) { return; }         // removed (dead)
  var P = pw.xyz;
  var V = v4.xyz;
  var released = false;
  let h = id * 1973u + u.n.y * 9277u;

  for (var q = 0u; q < u.n.z; q++) {
    let op = u.ops[q];
    let d = P - op.c.xyz;
    let r = length(d);
    if (r > op.c.w) { continue; }
    let roll = rnd(h + q * 131u);
    let out = (d / max(r, 0.05)) * op.v.w;
    if (op.k.x == 1u) {                                // CLAIM: loose matter (and stealable owners) -> owner a
      var ok = false;
      if (o == 0u) { ok = roll < op.p.x; }
      else { let other = (o >> 24u) - 1u; ok = other != op.k.y && (u.owners[other].a.w & 4u) != 0u && roll < op.p.z; }
      if (ok && budget(q, op.k.w)) {
        let s = take(op.k.y, id, 10u);
        if (s != NONE) {
          if (o != 0u) { vacate(o); }
          o = ((op.k.y + 1u) << 24u) | s;
          V = V * 0.3 + normalize(d + vec3<f32>(0.0, 0.01, 0.0)) * 6.0 + vec3<f32>(0.0, 7.0, 0.0);
          released = false;
        }
      }
    } else if (op.k.x == 3u) {                         // RELEASE from owner a
      if (o != 0u && (o >> 24u) - 1u == op.k.y && roll < op.p.x && budget(q, op.k.w)) {
        vacate(o); o = 0u; released = true;
        V = op.v.xyz + out + (vec3<f32>(rnd(h + 1u), rnd(h + 2u), rnd(h + 3u)) - 0.5) * op.p.y;
      }
    } else if (op.k.x == 4u) {                         // TRANSFER owner a -> owner b
      if (o != 0u && (o >> 24u) - 1u == op.k.y && roll < op.p.x && budget(q, op.k.w)) {
        let s = take(op.k.z, id, 10u);
        if (s != NONE) { vacate(o); o = ((op.k.z + 1u) << 24u) | s; V += op.v.xyz; }
      }
    }
  }

  if (o != 0u) {                                        // a destroyed owner lets everything go
    let a = (o >> 24u) - 1u;
    if ((u.owners[a].a.w & 8u) != 0u) {
      vacate(o); o = 0u; released = true;
      V = vec3<f32>(0.0, u.owners[a].b.w, 0.0) + (vec3<f32>(rnd(h + 4u), rnd(h + 5u), rnd(h + 6u)) - 0.5) * 2.0 * u.owners[a].b.z;
    }
  }

  if (o == 0u) {
    held[id] = vec4<u32>(0u);
    if (released || v4.w < -2.5) {                      // free again: ordinary debris, awake
      vel[i] = vec4<f32>(clamp(V, vec3<f32>(-60.0), vec3<f32>(60.0)), 1.0);
      sleepBuf[id] = 0u;
    }
    return;
  }

  // ---- held: fly to the slot, then stay in it
  if (v4.w > -2.5) { cutBonds(id); sleepBuf[id] = 0u; }   // just taken
  let a = (o >> 24u) - 1u;
  let A = u.owners[a];
  var s = o & 0xffffffu;
  if ((A.a.w & 1u) == 0u && s >= A.a.y && A.a.y > 0u) {   // the capacity shrank: move from the tail into a hole
    let ns = take(a, id, 6u);
    if (ns != NONE) { atomicStore(&taken[A.a.x + s], 0u); s = ns; o = ((a + 1u) << 24u) | s; }
  }
  let at = (A.a.x + s) * 2u;
  let sl = slots[at];
  let pi = A.c.x + min(sl.w, A.c.y - 1u);
  let L = vec4<f32>(bitcast<vec3<f32>>(sl.xyz), 1.0);
  let pt = parts[pi];
  let pb = before[pi];
  let T = vec3<f32>(dot(pt.r0, L), dot(pt.r1, L), dot(pt.r2, L));
  let Tb = vec3<f32>(dot(pb.r0, L), dot(pb.r1, L), dot(pb.r2, L));
  let P0 = P;
  // carried by its part: whatever the part did since last frame, a block in or near its slot does too, so a body holds together at any speed
  P += clamp(T - Tb, vec3<f32>(-6.0), vec3<f32>(6.0)) * smoothstep(9.0, 2.5, distance(P, Tb));
  let to = T - P;
  let dist = length(to);
  if (dist < 1.6) {
    P = P + to * (1.0 - exp(-A.b.y * dt));
    V = clamp((P - P0) / max(dt, 1e-3), vec3<f32>(-70.0), vec3<f32>(70.0));
    atomicAdd(&cnt[32u + a], 1u);
  } else {
    let want = to / dist * min(A.b.x * (0.75 + 0.5 * rnd(id)), 6.0 + dist * 7.0);
    V = mix(V, want, 1.0 - exp(-7.0 * dt));
    let chase = to * (1.0 - exp(-14.0 * dt)) * smoothstep(9.0, 3.0, dist);
    let mv = V * dt + chase;
    P += select(mv, to, length(mv) > dist);
  }
  atomicAdd(&cnt[a], 1u);
  held[id] = vec4<u32>(o, pi + 1u, slots[at + 1u].x, 0u);
  pos[i] = vec4<f32>(P, pw.w);
  // only a block that has arrived is solid to others: one in flight must not plough through the scenery
  vel[i] = vec4<f32>(V, select(-4.0, -3.0, (A.a.w & 2u) != 0u && dist < 1.6));
}

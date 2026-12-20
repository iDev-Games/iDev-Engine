// Explosive charge for bonded solids (and "knock": a directional push of the few cells around a point).
//  - inside the blast radius: every bond is severed (both ends), leaving free debris
//  - out to 1.5x the radius: a radial velocity impulse (the shock wave) that tears the
//    material just outside the crater and throws debris
struct Blast {
  c: vec4<f32>,   // centre xyz, radius
  s: vec4<f32>,   // radial blast: x = impulse speed at the centre. knock (w = 1): xyz = the velocity every cell inside the radius gets
};
@group(0) @binding(1) var<uniform> blast: Blast;
@group(0) @binding(2) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> vel: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> bonds: array<u32>;
// Rigid chunks (see rigid_member.wgsl): a member particle (vel.w >= 3) passes the shock to its body as an impulse.
@group(0) @binding(5) var<storage, read> bodies: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> acc: array<atomic<i32>>;

const BOND_SLOTS = 18u;
const NONE = 0xffffffffu;

// Slot of the same bond as seen from the partner (see BOND_OFFSETS in physics/particles.ts).
fn oppositeSlot(k: u32) -> u32 {
  if (k < 6u) { return k ^ 1u; }
  let e = k - 6u;
  return 6u + 3u * (3u - e / 3u) + e % 3u;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.grid.w) { return; }
  let p = pos[i];
  let d = p.xyz - blast.c.xyz;
  let r = length(d);
  let R = blast.c.w;
  let knock = blast.s.w > 0.5;
  if (r > select(R * 1.5, R, knock)) { return; }       // a knock only touches what is inside the radius (no shock zone)

  var impulse = blast.s.xyz;
  if (!knock) {
    let fall = 1.0 - r / (R * 1.5);
    impulse = (d / max(r, 1e-3)) * blast.s.x * fall * fall;
  }
  let wv = vel[i].w;
  if (wv >= 3.0) {
    let b = u32(wv - 2.5);
    let a = b * 16u;
    let tq = cross(p.xyz - bodies[b * 9u].xyz, impulse);
    atomicAdd(&acc[a + 7u], i32(impulse.x * 16.0));
    atomicAdd(&acc[a + 8u], i32(impulse.y * 16.0));
    atomicAdd(&acc[a + 9u], i32(impulse.z * 16.0));
    atomicAdd(&acc[a + 10u], i32(tq.x * 2.0));
    atomicAdd(&acc[a + 11u], i32(tq.y * 2.0));
    atomicAdd(&acc[a + 12u], i32(tq.z * 2.0));
    if (r < R) { atomicMax(&acc[a + 6u], 2000000); }   // inside the crater: shatter the chunk
  } else {
    vel[i] = vec4<f32>(vel[i].xyz + impulse, wv);
  }

  let id = bitcast<u32>(p.w);
  if (r < R && isSolidId(id)) {   // water has no bonds (its ids are beyond the bond buffer)
    for (var k = 0u; k < BOND_SLOTS; k++) {
      let raw = bonds[id * BOND_SLOTS + k];
      if (raw != NONE) {
        let nid = raw & 0xfffffu;
        bonds[nid * BOND_SLOTS + oppositeSlot(k)] = NONE;
        bonds[id * BOND_SLOTS + k] = NONE;
      }
    }
  }
}

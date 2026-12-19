// Destruction meter: cheaply counts how much of the bonded structure is still intact.
// out[0] = surviving bond ends (each bond is stored at both particles), out[1] = particles with no bonds left.
// The solid count comes from this kernel's OWN uniform (not the shared params), so a reading can never
// depend on whether the frame loop has already uploaded parameters.
@group(0) @binding(1) var<storage, read> bonds: array<u32>;
@group(0) @binding(2) var<storage, read_write> out: array<atomic<u32>>;
@group(0) @binding(3) var<uniform> info: vec4<u32>;   // x = number of solid particles

const BOND_SLOTS = 18u;
const NONE = 0xffffffffu;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let id = gid.x;
  if (id >= info.x) { return; }
  var alive = 0u;
  for (var k = 0u; k < BOND_SLOTS; k++) {
    if (bonds[id * BOND_SLOTS + k] != NONE) { alive++; }
  }
  atomicAdd(&out[0], alive);
  if (alive == 0u) { atomicAdd(&out[1], 1u); }
}

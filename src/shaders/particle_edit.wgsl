// Editing the particle world while it runs: REMOVE particles (they become dead: parked far away, no bonds, skipped by the solver and the renderer, their id free to be
// reused) and PLACE new particles onto free (dead) ids. Both address a particle by its permanent id: the id map from the last sort gives the index in `pos` / `vel`.
//
//   removeA: validates each requested id (a solid, alive, not a rigid-chunk member, id map up to date) and records the verdict
//   removeB: for each valid id: cut its bonds at both ends, park it, mark vel.w = DEAD
//   place:   for each staged entry: overwrite the dead particle's slot with the new particle (position, velocity, colour, sleep state and bonds)
//
// `stage` is one storage buffer so the module stays inside the 8 storage buffers per stage the particle kernels use:
//   remove: stage[k] = id, stage[n + k] = verdict (written by removeA)
//   place:  stage[k * 32 ..]: 0 = id, 1..4 = pos (w = id bits), 5..8 = vel, 9 = packed colour, 10 = sleep counter, 11..28 = 18 bond slots, 31 = verdict
@group(0) @binding(0) var<uniform> U: vec4<u32>;   // x = entries, y = particle count, z = ids that have bond / sleep storage
@group(0) @binding(1) var<storage, read_write> pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> bonds: array<u32>;
@group(0) @binding(4) var<storage, read> idMap: array<u32>;
@group(0) @binding(5) var<storage, read_write> sleepBuf: array<u32>;
@group(0) @binding(6) var<storage, read_write> colors: array<u32>;
@group(0) @binding(7) var<storage, read_write> stage: array<u32>;

const BOND_SLOTS = 18u;
const NONE = 0xffffffffu;
const ID_MASK = 0xfffffu;
const DEAD = -2.0;

fn aliveAt(id: u32) -> bool {
  if (id >= U.y || id >= U.z) { return false; }
  let idx = idMap[id];
  if (idx >= U.y) { return false; }
  if (bitcast<u32>(pos[idx].w) != id) { return false; }     // the id map is stale (particles were added since the last sort)
  let w = vel[idx].w;
  return w > -1.5 && w < 3.0;                                // not dead, not a member of a rigid chunk
}

@compute @workgroup_size(64)
fn removeA(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= U.x) { return; }
  stage[U.x + k] = select(0u, 1u, aliveAt(stage[k]));
}

@compute @workgroup_size(64)
fn removeB(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= U.x || stage[U.x + k] == 0u) { return; }
  let id = stage[k];
  let idx = idMap[id];
  let base = id * BOND_SLOTS;
  for (var s = 0u; s < BOND_SLOTS; s++) {
    let raw = bonds[base + s];
    if (raw == NONE) { continue; }
    let pid = raw & ID_MASK;
    for (var t = 0u; t < BOND_SLOTS; t++) {
      if ((bonds[pid * BOND_SLOTS + t] & ID_MASK) == id && bonds[pid * BOND_SLOTS + t] != NONE) { bonds[pid * BOND_SLOTS + t] = NONE; }
    }
    bonds[base + s] = NONE;
    sleepBuf[pid] = 0u;
  }
  pos[idx] = vec4<f32>(-1.0e6, -1.0e6, -1.0e6, pos[idx].w);
  vel[idx] = vec4<f32>(0.0, 0.0, 0.0, DEAD);
  sleepBuf[id] = 0u;
  colors[id] = 0u;
}

@compute @workgroup_size(64)
fn place(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= U.x) { return; }
  let b = k * 32u;
  let id = stage[b];
  stage[b + 31u] = 0u;
  if (id >= U.y || id >= U.z) { return; }
  let idx = idMap[id];
  if (idx >= U.y || bitcast<u32>(pos[idx].w) != id || vel[idx].w > -1.5) { return; }   // only a dead slot can be reused
  pos[idx] = vec4<f32>(bitcast<f32>(stage[b + 1u]), bitcast<f32>(stage[b + 2u]), bitcast<f32>(stage[b + 3u]), bitcast<f32>(stage[b + 4u]));
  vel[idx] = vec4<f32>(bitcast<f32>(stage[b + 5u]), bitcast<f32>(stage[b + 6u]), bitcast<f32>(stage[b + 7u]), bitcast<f32>(stage[b + 8u]));
  colors[id] = stage[b + 9u];
  sleepBuf[id] = stage[b + 10u];
  for (var s = 0u; s < BOND_SLOTS; s++) { bonds[id * BOND_SLOTS + s] = stage[b + 11u + s]; }
  stage[b + 31u] = 1u;
}

@group(0) @binding(1) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> counts: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> cellRank: array<vec2<u32>>;
// Sparse grid: the hash table keys are the tail of the offsets buffer, offsets[params.wrap.w + slot].
@group(0) @binding(4) var<storage, read_write> keys: array<atomic<u32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.grid.w) { return; }
  let p = pos[i].xyz;
  var c: u32;
  if (params.wrap.x == 2u) {
    // Insert this particle's region (4 x 4 x 4 cells) into the open-addressing table. If the probe runs out the
    // particle shares a region with another one: harmless, every neighbour loop tests true distances anyway.
    let ci = vec3<i32>(floor(p));
    let h = brickHash(ci.x >> 2u, ci.y >> 2u, ci.z >> 2u);
    let key = brickKey(h);
    var slot = brickSlot0(h);
    for (var t = 0u; t < 96u; t++) {
      let r = atomicCompareExchangeWeak(&keys[params.wrap.w + slot], 0u, key);
      if (r.exchanged || r.old_value == key) { break; }
      if (r.old_value != 0u) { slot = (slot + 1u) & params.wrap.z; }
    }
    c = slot * 64u + u32((ci.y & 3) + 4 * (ci.z & 3)) * 4u + u32(ci.x & 3);
  } else {
    c = cellIndex(cellCoord(p));
  }
  let rank = atomicAdd(&counts[c], 1u);
  cellRank[i] = vec2<u32>(c, rank);
}
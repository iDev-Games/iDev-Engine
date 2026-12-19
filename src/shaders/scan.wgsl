// Three-kernel exclusive prefix sum over the cell counts.
//   scanBlocks : each 256-thread workgroup scans 256 cells, emits its block total
//   scanSums   : one workgroup scans all block totals (<= 4096 for a 1M-cell grid)
//   addOffsets : adds each block's scanned base to its cells

var<workgroup> tmp: array<u32, 256>;

fn blockScan(lid: u32, v: u32) -> u32 {
  tmp[lid] = v;
  workgroupBarrier();
  for (var off = 1u; off < 256u; off = off << 1u) {
    var a = 0u;
    if (lid >= off) { a = tmp[lid - off]; }
    workgroupBarrier();
    tmp[lid] = tmp[lid] + a;
    workgroupBarrier();
  }
  return tmp[lid]; // inclusive
}

// ---- kernel 1 ----
@group(0) @binding(1) var<storage, read> counts: array<u32>;
@group(0) @binding(2) var<storage, read_write> offsets: array<u32>;
@group(0) @binding(3) var<storage, read_write> blockSums: array<u32>;

@compute @workgroup_size(256)
fn scanBlocks(@builtin(global_invocation_id) gid: vec3<u32>,
              @builtin(local_invocation_id) lid3: vec3<u32>,
              @builtin(workgroup_id) wid: vec3<u32>) {
  let n = numCells();
  var v = 0u;
  if (gid.x < n) { v = counts[gid.x]; }
  let incl = blockScan(lid3.x, v);
  if (gid.x < n) { offsets[gid.x] = incl - v; }
  if (lid3.x == 255u) { blockSums[wid.x] = incl; }
}

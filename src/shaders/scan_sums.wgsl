var<workgroup> tmp: array<u32, 256>;

@group(0) @binding(1) var<storage, read_write> blockSums: array<u32>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid3: vec3<u32>) {
  let lid = lid3.x;
  let numBlocks = (numCells() + 255u) / 256u;
  let per = (numBlocks + 255u) / 256u;
  let start = lid * per;
  let end = min(start + per, numBlocks);

  var s = 0u;
  for (var k = start; k < end; k++) { s += blockSums[k]; }

  tmp[lid] = s;
  workgroupBarrier();
  for (var off = 1u; off < 256u; off = off << 1u) {
    var a = 0u;
    if (lid >= off) { a = tmp[lid - off]; }
    workgroupBarrier();
    tmp[lid] = tmp[lid] + a;
    workgroupBarrier();
  }

  var running = tmp[lid] - s;
  for (var k = start; k < end; k++) {
    let v = blockSums[k];
    blockSums[k] = running;
    running += v;
  }
}

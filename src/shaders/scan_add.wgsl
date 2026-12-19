@group(0) @binding(1) var<storage, read_write> offsets: array<u32>;
@group(0) @binding(2) var<storage, read> blockSums: array<u32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= numCells()) { return; }
  offsets[gid.x] = offsets[gid.x] + blockSums[gid.x / 256u];
}

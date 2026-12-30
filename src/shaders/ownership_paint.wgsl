// Repaint held blocks with their slot's colour (ownership.wgsl leaves it in held[id].z). A pass of its own: the main kernel already uses all 8 storage buffers.
@group(0) @binding(0) var<storage, read> held: array<vec4<u32>>;
@group(0) @binding(1) var<storage, read_write> colors: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let id = gid.x;
  if (id >= arrayLength(&held)) { return; }
  let h = held[id];
  if (h.x != 0u && h.z != 0u) { colors[id] = h.z; }
}

// PBF stores u = v - x*/dt instead of v, so the final velocity update needs no extra buffer.
override PBF: bool = false;
// Solids: pos.w carries a permanent particle id (as raw u32 bits). After sorting, idMap tells
// bond partners where a given id currently lives in the sorted arrays.
override IDMAP: bool = false;
// Mixed worlds: only WATER particles (id >= params.mixed.x) use the u form; solids keep a real velocity.
override MIXED: bool = false;

@group(0) @binding(1) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> cellRank: array<vec2<u32>>;
@group(0) @binding(4) var<storage, read> offsets: array<u32>;
@group(0) @binding(5) var<storage, read_write> sortedPos: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> sortedVel: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> idMap: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.grid.w) { return; }
  let cr = cellRank[i];
  let dst = offsets[cr.x] + cr.y;
  let p = pos[i];
  let id = bitcast<u32>(p.w);
  sortedPos[dst] = p;
  if (IDMAP) { idMap[id] = dst; }
  var uForm = PBF;
  if (MIXED && isSolidId(id)) { uForm = false; }
  if (uForm) {
    sortedVel[dst] = vec4<f32>(vel[i].xyz - p.xyz / params.sim.x, 0.0);
  } else {
    sortedVel[dst] = vel[i];
  }
}

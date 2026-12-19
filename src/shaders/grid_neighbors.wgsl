// Neighbour-cell ranges of the sorted particle arrays, shared by every kernel that scans the 27 cells around a point.
// Needs `params` (common.wgsl) and a module-scope `offsets: array<u32>` (first sorted index of each cell) declared by
// the including shader. Cells are x-fastest, so the 3 cells of a row are ONE contiguous run, except in the unbounded
// (wrapped) world where a row straddling the table seam is two runs. Callers loop 9 rows x up to 2 runs.

/// Integer lattice cell containing `p`: clamped into the box for walled worlds, unwrapped for the unbounded world.
fn pointCell(p: vec3<f32>) -> vec3<i32> {
  if (params.wrap.x != 0u) { return vec3<i32>(floor(p)); }
  return vec3<i32>(cellCoord(p));
}

fn runRange(row: u32, xs: u32, xe: u32) -> vec2<u32> {
  let a = offsets[row + xs];
  let ce = row + xe + 1u;
  var b = params.grid.w;
  if (ce < numCells()) { b = offsets[ce]; }
  return vec2<u32>(a, b);
}

const NO_SLOT = 0xffffffffu;

/// Sparse grid: table region holding the 4x4x4 cells (bx*4.., my*4.., mz*4..), or NO_SLOT if nothing is there.
fn findRegion(bx: i32, my: i32, mz: i32) -> u32 {
  let h = brickHash(bx, my, mz);
  let key = brickKey(h);
  var slot = brickSlot0(h);
  for (var t = 0u; t < 64u; t++) {
    let k = offsets[params.wrap.w + slot];
    if (k == key) { return slot; }
    if (k == 0u) { return NO_SLOT; }
    slot = (slot + 1u) & params.wrap.z;
  }
  return NO_SLOT;
}

/// Particles of sub-cells sa..sb (inclusive, 0..3) of brick `brick` (0..3) in `region`: contiguous in the sorted arrays.
fn brickRun(region: u32, brick: u32, sa: u32, sb: u32) -> vec2<u32> {
  let i = region * 64u + brick * 4u;
  let a = offsets[i + sa];
  let e = i + sb + 1u;
  var b = params.grid.w;
  if (e < numCells()) { b = offsets[e]; }
  return vec2<u32>(a, b);
}
// Sparse grid: the 3x3x3 cells around a particle touch at most 2 (x bricks) x 2 (y) x 2 (z) = 8 table regions. They are
// looked up ONCE per particle by beginNeighbours() (independent probes, so the memory latency overlaps) and reused by
// the nine neighbourRuns() calls. Call beginNeighbours(ci) with the particle's cell before looping over rows.
var<private> nbReg: array<u32, 8>;
var<private> nbM0: vec2<i32>;

fn beginNeighbours(ci: vec3<i32>) {
  if (params.wrap.x != 2u) { return; }
  let ba = (ci.x - 1) >> 2u;
  let bc = (ci.x + 1) >> 2u;
  let m0 = vec2<i32>((ci.y - 1) >> 2u, (ci.z - 1) >> 2u);
  let m1 = vec2<i32>((ci.y + 1) >> 2u, (ci.z + 1) >> 2u);
  nbM0 = m0;
  nbReg[0] = findRegion(ba, m0.x, m0.y);
  nbReg[1] = findRegion(ba, m1.x, m0.y);
  nbReg[2] = findRegion(ba, m0.x, m1.y);
  nbReg[3] = findRegion(ba, m1.x, m1.y);
  if (bc == ba) {
    for (var k = 0u; k < 4u; k++) { nbReg[4u + k] = nbReg[k]; }
  } else {
    nbReg[4] = findRegion(bc, m0.x, m0.y);
    nbReg[5] = findRegion(bc, m1.x, m0.y);
    nbReg[6] = findRegion(bc, m0.x, m1.y);
    nbReg[7] = findRegion(bc, m1.x, m1.y);
  }
}

/// The row (dy, dz) around cell `ci` as two sorted-array ranges (s0, e0, s1, e1); an empty range has s == e.
fn neighbourRuns(ci: vec3<i32>, dy: i32, dz: i32) -> vec4<u32> {
  let dim = vec3<i32>(params.grid.xyz);
  if (params.wrap.x == 2u) {
    // Sparse: the 3 cells of the row fall into at most 2 bricks; each is one table lookup + one contiguous run.
    let cy = ci.y + dy;
    let cz = ci.z + dz;
    let xa = ci.x - 1;
    let xc = ci.x + 1;
    let ba = xa >> 2u;
    let bc = xc >> 2u;
    let sa = u32(xa & 3);
    let sc = u32(xc & 3);
    let my = cy >> 2u;
    let mz = cz >> 2u;
    let brick = u32((cy & 3) + 4 * (cz & 3));
    let ri = u32(my != nbM0.x) + 2u * u32(mz != nbM0.y);   // which of the 4 cached regions (see beginNeighbours)
    let s0 = nbReg[ri];
    if (ba == bc) {
      if (s0 == NO_SLOT) { return vec4<u32>(0u); }
      let r = brickRun(s0, brick, sa, sc);
      return vec4<u32>(r.x, r.y, 0u, 0u);
    }
    var out = vec4<u32>(0u);
    if (s0 != NO_SLOT) { let r = brickRun(s0, brick, sa, 3u); out.x = r.x; out.y = r.y; }
    let s1 = nbReg[4u + ri];
    if (s1 != NO_SLOT) { let r = brickRun(s1, brick, 0u, sc); out.z = r.x; out.w = r.y; }
    return out;
  }
  if (params.wrap.x == 1u) {
    let y = wrapAxis(ci.y + dy, dim.y);
    let z = wrapAxis(ci.z + dz, dim.z);
    let row = params.grid.x * (y + params.grid.y * z);
    let xa = wrapAxis(ci.x - 1, dim.x);
    let last = xa + 2u;
    if (last < params.grid.x) {
      let r = runRange(row, xa, last);
      return vec4<u32>(r.x, r.y, 0u, 0u);
    }
    let r0 = runRange(row, xa, params.grid.x - 1u);
    let r1 = runRange(row, 0u, last - params.grid.x);
    return vec4<u32>(r0.x, r0.y, r1.x, r1.y);
  }
  let y = ci.y + dy;
  let z = ci.z + dz;
  if (y < 0 || z < 0 || y >= dim.y || z >= dim.z) { return vec4<u32>(0u); }
  let row = params.grid.x * (u32(y) + params.grid.y * u32(z));
  let r = runRange(row, u32(max(ci.x, 1) - 1), u32(min(ci.x + 1, dim.x - 1)));
  return vec4<u32>(r.x, r.y, 0u, 0u);
}
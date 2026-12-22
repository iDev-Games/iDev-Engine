struct Params {
  grid: vec4<u32>,       // xyz = grid dims (1 cell = 1 particle diameter), w = particle count
  sim: vec4<f32>,        // dt, gravity, stiffness, damping
  sim2: vec4<f32>,       // tangential viscosity, restitution, floor friction, max speed
  sphere: vec4<f32>,     // collider centre xyz, radius
  sphereVel: vec4<f32>,  // collider velocity xyz
  pbf: vec4<f32>,        // rest density, constraint relaxation (eps), tensile k, xsph viscosity
  boatPos: vec4<f32>,    // boat deck-centre xyz, heading (yaw)
  boatDim: vec4<f32>,    // half length, half beam, hull depth, cabin height (x <= 0: no boat)
  boatVel: vec4<f32>,    // boat velocity xyz
  bond: vec4<f32>,       // solids: bond stiffness, bond damping, break stretch, water drag
  mixed: vec4<f32>,      // x = number of solid particles (ids below this are solid, the rest water),
                         // y = solid density relative to water (buoyancy)
  wrap: vec4<u32>,       // x = 2: SPARSE unbounded world (see grid_neighbors.wgsl): z = region table mask (regions - 1),
                         //        w = number of sub-cells (64 per region); the region keys live in offsets[w ..].
                         // y = number of rigid-chunk body slots in use (rigid_member.wgsl).
                         // x = 1: UNBOUNDED world. The grid becomes a hash table: cell coords wrap modulo the grid dims
                         // (a torus), so particles may fly anywhere; far-apart cells that alias are told apart by the
                         // distance tests every neighbour loop already does. 0: walled box (water, grains, flood).
  nx: vec4<u32>,         // x = number of extra moving sphere colliders (rigid bodies of the CPU physics world), max 16
  xs: array<vec4<f32>, 16>,  // extra colliders: centre xyz, radius
  xv: array<vec4<f32>, 16>,  // extra colliders: velocity xyz
};
@group(0) @binding(0) var<uniform> params: Params;

fn numCells() -> u32 {
  if (params.wrap.x == 2u) { return params.wrap.w; }
  return params.grid.x * params.grid.y * params.grid.z;
}

// ---- sparse grid hashing (shared by count.wgsl and grid_neighbors.wgsl) ----
fn mix32(x: u32) -> u32 {
  var h = x;
  h ^= h >> 16u; h *= 0x7feb352du;
  h ^= h >> 15u; h *= 0x846ca68bu;
  h ^= h >> 16u;
  return h;
}
/** Hash of a REGION = 4x4x4 cells (cell >> 2 on every axis). A region owns 16 bricks (rows of 4 cells along x) = 64 consecutive
 *  table entries, and its particles are contiguous in the sorted arrays, so a 3x3x3 neighbourhood touches few, large streams. */
fn brickHash(bx: i32, my: i32, mz: i32) -> u32 {
  return mix32((u32(bx) * 73856093u) ^ (u32(my) * 19349663u) ^ (u32(mz) * 83492791u));
}
/** Non-zero key stored in the table (0 = empty slot). */
fn brickKey(h: u32) -> u32 { return (h & 0x7fffffffu) + 1u; }
fn brickSlot0(h: u32) -> u32 {
  var s = h * 0x9e3779b1u;
  s ^= s >> 15u;
  return s & params.wrap.z;
}

/** Particle ids below `mixed.x` are bonded solids / debris; the rest are water (PBF). */
fn isSolidId(id: u32) -> bool {
  return id < u32(params.mixed.x);
}

fn cellIndex(c: vec3<u32>) -> u32 {
  return c.x + params.grid.x * (c.y + params.grid.y * c.z);
}

/** Positive modulo: lattice coordinate -> table coordinate. */
fn wrapAxis(i: i32, d: i32) -> u32 {
  return u32(((i % d) + d) % d);
}

fn cellCoord(p: vec3<f32>) -> vec3<u32> {
  if (params.wrap.x == 1u) {
    let d = vec3<i32>(params.grid.xyz);
    let ci = vec3<i32>(floor(p));
    return vec3<u32>(wrapAxis(ci.x, d.x), wrapAxis(ci.y, d.y), wrapAxis(ci.z, d.z));
  }
  let maxC = vec3<f32>(params.grid.xyz) - vec3<f32>(1.0);
  return vec3<u32>(clamp(floor(p), vec3<f32>(0.0), maxC));
}

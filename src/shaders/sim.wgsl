// Soft-sphere (DEM-style) particle solver over the cell-sorted particle arrays.
// Cells are x-fastest, so the 3 cells of a neighbour row are one contiguous range
// of the sorted arrays: 9 ranges per particle instead of 27 cell visits.

@group(0) @binding(1) var<storage, read> sortedPos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> sortedVel: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> offsets: array<u32>;
@group(0) @binding(4) var<storage, read_write> pos: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> vel: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> bonds: array<u32>;   // [id * BOND_SLOTS + k] = partner id | NONE
@group(0) @binding(7) var<storage, read> idMap: array<u32>;          // particle id -> current sorted index
@group(0) @binding(8) var<storage, read_write> sleepBuf: array<u32>;  // per solid id: calm-substep counter, >= SLEEP_FRAMES = asleep
// STATIC BLOCKS (`world.setOccupancy`): a 3D texture of occupied unit cells (r8uint, non-zero = solid) that solids, debris and grains collide with like cubes, so
// blocks knocked out from under a wall or roof land on real blocks instead of only the heightfield. occ.on.x = 1 when a grid is set; occ.origin = the cell of texel (0,0,0).
struct OccU { origin: vec4<i32>, size: vec4<i32>, on: vec4<f32> };
@group(0) @binding(12) var<uniform> occ: OccU;
@group(0) @binding(13) var occTex: texture_3d<u32>;
fn occAt(c: vec3<i32>) -> bool {
  let l = c - occ.origin.xyz;
  if (any(l < vec3<i32>(0)) || any(l >= occ.size.xyz)) { return false; }
  return textureLoad(occTex, vec3<u32>(l), 0).r != 0u;
}
// Water surface height per 2 x 2 cell column, u32(height * 16): 64 x 64 columns, written by water_top.wgsl (mixed worlds).
@group(0) @binding(11) var<uniform> wtop: array<vec4<u32>, 1024>;
fn waterTopAt(x: f32, z: f32) -> f32 {
  let c = u32(clamp(i32(z * 0.5), 0, 63) * 64 + clamp(i32(x * 0.5), 0, 63));
  return f32(wtop[c >> 2u][c & 3u]) * 0.0625;
}

// Breakable solids: particles in a lattice are tied to up to 18 lattice neighbours
// (6 faces at rest length 1, 12 edge diagonals at rest length sqrt 2) by damped springs.
// A bond whose stretch exceeds breakStretch snaps for good; particles with no bonds left
// are ordinary grains, so debris needs no extra code.
override BONDS: bool = false;
// Mixed world: ids >= params.mixed.x are water. This kernel then only moves the solids, and uses water
// neighbours for buoyancy + drag instead of contact.
override MIXED: bool = false;
// Sleeping (pure solid worlds): a bonded particle that stays calm for SLEEP_FRAMES substeps is pinned and skips the
// contact scan and spring maths. It wakes when it is pushed (velocity from an explosion), when any bond partner has
// moved off its rest distance or is moving, or when the wrecking ball comes close. Wakes spread one bond per substep.
override SLEEP: bool = false;
const SLEEP_FRAMES = 24u;
const BOND_SLOTS = 18u;
const NONE = 0xffffffffu;

// A bond slot holds the partner id in its low 20 bits and a signed 12-bit REST-LENGTH offset in the high 12 bits (plastic
// deformation: 0 = nominal, the lattice's own bonds are all 0). Both ends of a bond keep identical copies.
const ID_MASK = 0xfffffu;
const PLASTIC_STEPS = 3500.0;
fn bondScale(raw: u32) -> f32 {
  let q = (i32(raw >> 20u) + 2048) & 4095;
  return 1.0 + f32(q - 2048) / PLASTIC_STEPS;
}

fn bondRest(k: u32) -> f32 {
  return select(1.0, 1.41421356, k >= 6u);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  let n = params.grid.w;
  if (i >= n) { return; }

  let dt = params.sim.x;
  let gravity = params.sim.y;
  let k = params.sim.z;
  let damp = params.sim.w;
  let visc = params.sim2.x;
  let rest = params.sim2.y;
  let fric = params.sim2.z;
  let maxSpeed = params.sim2.w;

  if (sortedVel[i].w < -1.5) {   // a DEAD particle (`world.remove`): parked, skipped by everything
    pos[i] = sortedPos[i];
    vel[i] = sortedVel[i];
    return;
  }
  let pw0 = sortedPos[i];
  if (MIXED && !isSolidId(bitcast<u32>(pw0.w))) { return; }   // water: moved by the PBF kernels
  // Pinned solids (the foundation of a dam, set with `Voxels.pinned`): sleepBuf holds 0xffffffff, the particle never moves.
  if (MIXED && sleepBuf[bitcast<u32>(pw0.w)] == 0xffffffffu) {
    pos[i] = pw0;
    vel[i] = vec4<f32>(0.0, 0.0, 0.0, sortedVel[i].w);
    return;
  }
  var p = pw0.xyz;
  var v = sortedVel[i].xyz;
  if (BONDS && sortedVel[i].w >= 3.0) {   // member of a rigid chunk: rigid_member.wgsl moves it
    pos[i] = sortedPos[i];
    vel[i] = sortedVel[i];
    return;
  }
  let myId = bitcast<u32>(pw0.w);
  var calm = 0u;
  if (SLEEP && BONDS && !MIXED) {
    calm = sleepBuf[myId];
    if (calm >= SLEEP_FRAMES) {
      var wake = dot(v, v) > 0.0025;
      if (params.sphere.w > 0.0) {
        let ds = p - params.sphere.xyz;
        let lim = params.sphere.w + 2.5;
        if (dot(ds, ds) < lim * lim) { wake = true; }
      }
      for (var xi = 0u; xi < params.nx.x; xi++) {
        let dx = p - params.xs[xi].xyz;
        let limx = params.xs[xi].w + 2.5;
        if (dot(dx, dx) < limx * limx) { wake = true; }
      }
      var aliveS = 0u;
      let baseS = myId * BOND_SLOTS;
      for (var b = 0u; b < BOND_SLOTS && !wake; b++) {
        let rawS = bonds[baseS + b];
        if (rawS == NONE) { continue; }
        aliveS++;
        let jj = idMap[rawS & ID_MASK];
        let rl = bondRest(b) * bondScale(rawS);
        let r = length(sortedPos[jj].xyz - p);
        let vj = sortedVel[jj].xyz;
        if (abs(r - rl) > 0.012 * rl || dot(vj, vj) > 0.0025) { wake = true; }
      }
      if (!wake) {
        pos[i] = vec4<f32>(p, pw0.w);
        vel[i] = vec4<f32>(0.0, 0.0, 0.0, 1.0 + f32(aliveS) / f32(BOND_SLOTS));
        return;
      }
      calm = 0u;
    }
  }

  let ci = pointCell(p);
  beginNeighbours(ci);

  var acc = vec3<f32>(0.0, -gravity, 0.0);
  var waterCount = 0.0;          // water neighbours within 1.5 (how submerged this particle is)
  var waterVel = vec3<f32>(0.0);
  var press = vec3<f32>(0.0);    // sum of (direction away from each water neighbour) x (its depth below the surface) x kernel weight

  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      let runs = neighbourRuns(ci, dy, dz);
      for (var run = 0u; run < 2u; run++) {
      let s = select(runs.x, runs.z, run == 1u);
      let e = select(runs.y, runs.w, run == 1u);
      for (var j = s; j < e; j++) {
        if (j == i) { continue; }
        let d = p - sortedPos[j].xyz;
        let r2 = dot(d, d);
        if (MIXED) {
          let pj = sortedPos[j];
          if (!isSolidId(bitcast<u32>(pj.w))) {
            if (r2 < 2.25) {
              waterCount += 1.0;
              waterVel += sortedVel[j].xyz + pj.xyz / dt;   // water stores u = v - x*/dt
              let rw = sqrt(max(r2, 1e-6));
              let depth = max(waterTopAt(pj.x, pj.z) - pj.y, 0.0);
              press += (d / rw) * (clamp(1.0 - rw / 1.5, 0.0, 1.0) * depth);
            }
            continue;
          }
        }
        if (r2 >= 1.0 || r2 < 1e-10) { continue; }
        if (sortedVel[j].w < -3.5) { continue; }   // a held block that is not solid (ownership.wgsl)
        let r = sqrt(r2);
        let n = d / r;
        let vr = v - sortedVel[j].xyz;
        let vn = dot(vr, n);
        let overlap = 1.0 - r;
        let f = max(k * overlap - damp * vn, 0.0);
        acc += n * f - (vr - n * vn) * (visc * overlap);
      }
      }
    }
  }

  // Bonds. Each particle only ever writes its OWN slots; a partner evaluates the identical stretch
  // from the same snapshot, so both ends of a bond break in the same step.
  // Submerged solids: buoyancy cuts the effective weight (gravity * (1 - phi / relative density)) and
  // the surrounding water drags them along with its own velocity.
  if (MIXED) {
    let phi = clamp(waterCount / 14.0, 0.0, 1.0);
    acc.y += gravity * phi / max(params.mixed.y, 1.0);
    let vw = waterVel / max(waterCount, 1.0);
    acc -= (v - vw) * (params.bond.w * phi);
    // Hydrostatic pressure: every water neighbour pushes the solid away from itself in proportion to its depth below the surface; on a wall
    // face the kernel-weighted directions add up to about 0.5, hence the division (a unit-density solid face then feels g x depth).
    acc += press * (gravity * params.mixed.w / (0.5 * max(params.mixed.y, 1.0)));
  }

  var status = 0.0;
  if (BONDS) {
    let bondK = params.bond.x;
    let bondDamp = params.bond.y;
    let breakStretch = params.bond.z;
    let base = bitcast<u32>(sortedPos[i].w) * BOND_SLOTS;
    var alive = 0u;
    for (var b = 0u; b < BOND_SLOTS; b++) {
      let raw = bonds[base + b];
      if (raw == NONE) { continue; }
      let jj = idMap[raw & ID_MASK];
      let d = sortedPos[jj].xyz - p;
      let r = length(d);
      let nom = bondRest(b);
      var rl = nom * bondScale(raw);
      // A chunk that shattered marks its hard-hit members with vel.w = -1: bonds touching them are cut at both ends.
      // Brittle masonry breaks at 3% over its rest length. With plasticity on (params.mixed.z = yield strain) the break limit is
      // measured against the NOMINAL length, and a bond strained past the yield point flows: its rest length moves so the strain
      // stays at the yield value (permanent deformation: crumpled metal, bent frames).
      if (r > nom * breakStretch || sortedVel[i].w < 0.0 || sortedVel[jj].w < 0.0) { bonds[base + b] = NONE; continue; }
      let yieldStrain = params.mixed.z;
      if (yieldStrain > 0.0) {
        let strain = r / rl - 1.0;
        if (abs(strain) > yieldStrain) {
          let restNew = r / (1.0 + select(-yieldStrain, yieldStrain, strain > 0.0));
          let qn = clamp(i32(round((restNew / nom - 1.0) * PLASTIC_STEPS)), -2048, 2047);
          bonds[base + b] = (raw & ID_MASK) | (u32(qn & 4095) << 20u);
          rl = nom * (1.0 + f32(qn) / PLASTIC_STEPS);
        }
      }
      alive++;
      let dir = d / max(r, 1e-5);
      let vrel = sortedVel[jj].xyz - v;
      acc += dir * (bondK * (r - rl) + bondDamp * dot(vrel, dir));
    }
    status = 1.0 + f32(alive) / f32(BOND_SLOTS);   // 1 = free debris, up to 2 = fully bonded
    // Loose chunks in an unbounded world feel quadratic air drag (terminal speed ~ sqrt(g / k)), so debris arcs a sensible
    // distance instead of flying forever. Bonded masonry is unaffected.
    if (alive == 0u && params.wrap.x != 0u) { acc -= v * length(v) * 0.004; }
  }

  v += acc * dt;
  let sp = length(v);
  if (sp > maxSpeed) { v *= maxSpeed / sp; }
  p += v * dt;

  // Sphere collider (kinematic, moving).
  if (params.sphere.w > 0.0) {
    let sc = params.sphere.xyz;
    let sr = params.sphere.w + 0.5;
    let ds = p - sc;
    let dl = length(ds);
    if (dl < sr) {
      let nn = ds / max(dl, 1e-5);
      p = sc + nn * sr;
      let vn = dot(v - params.sphereVel.xyz, nn);
      if (vn < 0.0) { v -= nn * vn * (1.0 + rest); }
    }
  }

  // Rigid bodies of the CPU physics world (wheels, chassis parts, crates) as moving spheres.
  for (var xi = 0u; xi < params.nx.x; xi++) {
    let xc = params.xs[xi];
    let xr = xc.w + 0.5;
    let dx = p - xc.xyz;
    let dxl = length(dx);
    if (dxl < xr) {
      let nn = dx / max(dxl, 1e-5);
      p = xc.xyz + nn * xr;
      let vn = dot(v - params.xv[xi].xyz, nn);
      if (vn < 0.0) { v -= nn * vn * (1.0 + rest); }
    }
  }

  // Procedural boat hull: push out along the distance-field gradient and bounce off its velocity.
  let pb = boatPushOut(p, params.boatPos.xyz, params.boatPos.w, params.boatDim, 0.5);
  let moved = pb - p;
  if (dot(moved, moved) > 1e-10) {
    let nb = normalize(moved);
    let vnb = dot(v - params.boatVel.xyz, nb);
    if (vnb < 0.0) { v -= nb * vnb * (1.0 + rest); }
    p = pb;
  }

  // Domain box (walled worlds) / just the ground (unbounded world: debris may fly anywhere).
  let lo = vec3<f32>(0.5);
  let hi = vec3<f32>(params.grid.xyz) - vec3<f32>(0.5);
  if (params.wrap.x == 0u) {
    if (p.x < lo.x) { p.x = lo.x; v.x = abs(v.x) * rest; }
    if (p.x > hi.x) { p.x = hi.x; v.x = -abs(v.x) * rest; }
    if (p.z < lo.z) { p.z = lo.z; v.z = abs(v.z) * rest; }
    if (p.z > hi.z) { p.z = hi.z; v.z = -abs(v.z) * rest; }
    if (p.y > hi.y) { p.y = hi.y; v.y = -abs(v.y) * rest; }
  }
  // Static blocks: push the particle (a sphere of radius 0.5) out of every occupied unit cell around it, like a cube collider.
  if (occ.on.x > 0.5) {
    let c0 = vec3<i32>(floor(p));
    for (var oz = -1; oz <= 1; oz++) {
      for (var oy = -1; oy <= 1; oy++) {
        for (var ox = -1; ox <= 1; ox++) {
          let c = c0 + vec3<i32>(ox, oy, oz);
          if (!occAt(c)) { continue; }
          let lo = vec3<f32>(c);
          let q = clamp(p, lo, lo + vec3<f32>(1.0));
          let dq = p - q;
          let d2 = dot(dq, dq);
          if (d2 >= 0.25) { continue; }
          var nn: vec3<f32>;
          var pen: f32;
          if (d2 > 1e-8) {
            let dl = sqrt(d2);
            nn = dq / dl;
            pen = 0.5 - dl;
          } else {   // the centre is inside the cell: leave through the nearest face
            let toLo = p - lo;
            let toHi = lo + vec3<f32>(1.0) - p;
            let m = min(min(min(toLo.x, toLo.y), min(toLo.z, toHi.x)), min(toHi.y, toHi.z));
            nn = vec3<f32>(0.0);
            if (m == toLo.x) { nn.x = -1.0; } else if (m == toHi.x) { nn.x = 1.0; } else if (m == toLo.y) { nn.y = -1.0; } else if (m == toHi.y) { nn.y = 1.0; } else if (m == toLo.z) { nn.z = -1.0; } else { nn.z = 1.0; }
            pen = m + 0.5;
          }
          p += nn * pen;
          let vn = dot(v, nn);
          if (vn < 0.0) {
            v -= nn * vn * (1.0 + select(rest, 0.0, status > 1.0));
            let vt = v - nn * dot(v, nn);
            let spt = length(vt);
            let dmax = fric * (-vn);
            if (spt <= dmax) { v -= vt; } else { v -= vt / spt * dmax; }
          }
        }
      }
    }
  }
  // Ground: the terrain surface (height + slope), or the plane y = 0.5 above the floor without a terrain.
  let gnd = terrainHeight(p.x, p.z) + 0.5;
  if (p.y < gnd) {
    let nn = terrainNormal(p.x, p.z);
    let vnIn = dot(v, nn);
    p.y = gnd;
    if (vnIn < 0.0) {
      // remove the normal speed (bonded masonry settles on the ground instead of bouncing)
      v -= nn * vnIn * (1.0 + select(rest, 0.0, status > 1.0));
    }
    if (BONDS) {
      // Coulomb friction: the ground can remove at most mu x (the normal speed it just took away) of sliding speed per step.
      // A resting particle gets g*dt of normal speed every step, so rubble stops in a realistic distance (v^2 / 2 mu g).
      let vt = v - nn * dot(v, nn);
      let sp = length(vt);
      let dmax = fric * max(-vnIn, 0.0);
      if (sp <= dmax) { v -= vt; }
      else { v -= vt / sp * dmax; }
    } else {
      let f = 1.0 - min(fric * dt, 1.0);
      let vn = nn * dot(v, nn);
      v = vn + (v - vn) * f;
    }
  }

  if (SLEEP && BONDS && !MIXED) {
    // Calm = barely moved this substep and still bonded to something. The counter lives per id so it survives re-sorting.
    let mv = (p - pw0.xyz) / dt;
    if (dot(mv, mv) < 0.0016 && status > 1.0) { calm = min(calm + 1u, SLEEP_FRAMES); } else { calm = 0u; }
    sleepBuf[myId] = calm;
  }

  pos[i] = vec4<f32>(p, sortedPos[i].w);   // keep the permanent id
  vel[i] = vec4<f32>(v, status);           // status > 0.5 marks a solid-mode particle (for rendering)
}

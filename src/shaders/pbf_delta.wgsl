// Position correction delta_p_i from the constraint multipliers, plus collisions.
// On the last iteration (LAST) it also accumulates the XSPH viscosity sum into xsphAcc,
// using the iterate's positions as a (second-order accurate) stand-in for the final ones.
// Mixed worlds: solid particles are boundary - they push fluid away but are never moved here.
@group(0) @binding(1) var<storage, read> posIn: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> lambda: array<f32>;
@group(0) @binding(3) var<storage, read> offsets: array<u32>;
@group(0) @binding(4) var<storage, read_write> posOut: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> sortedU: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> xsphAcc: array<vec4<f32>>;

struct Pair {
  dp: vec3<f32>,   // position correction contribution
  vs: vec3<f32>,   // XSPH velocity-difference contribution (LAST only)
};

fn pair(p: vec3<f32>, vi: vec3<f32>, li: f32, j: u32, kCorr: f32, invDt: f32) -> Pair {
  var o: Pair;
  o.dp = vec3<f32>(0.0);
  o.vs = vec3<f32>(0.0);
  let pjw = posIn[j];
  let pj = pjw.xyz;
  let d = p - pj;
  let r2 = dot(d, d);
  if (r2 >= 4.0 || r2 < 1e-10) { return o; }
  let jSolid = isSolidId(bitcast<u32>(pjw.w));
  let r = sqrt(r2);
  let w = poly6(r2);
  // Artificial pressure: counters particle clumping (tensile instability).
  let ratio = w * WDQ_INV;
  let ratio2 = ratio * ratio;
  let scorr = -kCorr * ratio2 * ratio2;
  // A solid neighbour has no multiplier of its own (lambda = 0): it only pushes, it is not pushed.
  var lj = 0.0;
  if (!jSolid) { lj = lambda[j]; }
  o.dp = (li + lj + scorr) * spikyGrad(d, r);
  if (LAST) {
    // sortedU holds u = v - x*/dt for water but the real velocity for solids.
    var vj = sortedU[j].xyz;
    if (!jSolid) { vj += pj * invDt; }
    o.vs = (vj - vi) * w;
  }
  return o;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  let n = params.grid.w;
  if (i >= n) { return; }
  let cells = numCells();
  let rho0 = params.pbf.x;
  let kCorr = params.pbf.z;
  let invDt = 1.0 / params.sim.x;

  let pw = posIn[i];
  if (isSolidId(bitcast<u32>(pw.w))) {
    posOut[i] = pw;
    if (LAST) { xsphAcc[i] = vec4<f32>(0.0); }
    return;
  }
  var p = pw.xyz;
  let li = lambda[i];
  var vi = vec3<f32>(0.0);
  if (LAST) { vi = sortedU[i].xyz + p * invDt; }
  let cu = cellCoord(p);
  let c = vec3<i32>(cu);
  let f = p - vec3<f32>(cu);
  let dim = vec3<i32>(params.grid.xyz);

  var dp = vec3<f32>(0.0);
  var vs = vec3<f32>(0.0);

  for (var dz = -2; dz <= 2; dz++) {
    let z = c.z + dz;
    if (z < 0 || z >= dim.z) { continue; }
    let gz = gap(dz, f.z);
    for (var dy = -2; dy <= 2; dy++) {
      let y = c.y + dy;
      if (y < 0 || y >= dim.y) { continue; }
      let gy = gap(dy, f.y);
      let g2 = gy * gy + gz * gz;
      if (g2 >= 4.0) { continue; }
      // Only the x-cells that can actually reach within h of this row.
      let rx = sqrt(4.0 - g2);
      let x0 = max(i32(floor(p.x - rx)), 0);
      let x1 = min(i32(floor(p.x + rx)), dim.x - 1);
      let row = u32(dim.x * (y + dim.y * z));
      let s = offsets[row + u32(x0)];
      let ce = row + u32(x1) + 1u;
      var e = n;
      if (ce < cells) { e = offsets[ce]; }
      for (var j = s; j < e; j++) {
        if (j == i) { continue; }
        let t = pair(p, vi, li, j, kCorr, invDt);
        dp += t.dp;
        vs += t.vs;
      }
    }
  }
  p += dp / rho0;
  if (LAST) { xsphAcc[i] = vec4<f32>(vs, 0.0); }

  // Kinematic sphere collider: project out of it.
  if (params.sphere.w > 0.0) {
    let sc = params.sphere.xyz;
    let sr = params.sphere.w + 0.5;
    let ds = p - sc;
    let dl = length(ds);
    if (dl < sr) { p = sc + ds * (sr / max(dl, 1e-5)); }
  }

  // Rigid bodies of the CPU physics world: push water out of them.
  for (var xi = 0u; xi < params.nx.x; xi++) {
    let xc = params.xs[xi];
    let xr = xc.w + 0.5;
    let dx = p - xc.xyz;
    let dxl = length(dx);
    if (dxl < xr) { p = xc.xyz + dx * (xr / max(dxl, 1e-5)); }
  }

  // Procedural boat hull (signed distance field): push particles out of it.
  p = boatPushOut(p, params.boatPos.xyz, params.boatPos.w, params.boatDim, 0.5);

  // Domain box.
  p = clamp(p, vec3<f32>(0.5), vec3<f32>(params.grid.xyz) - vec3<f32>(0.5));
  posOut[i] = vec4<f32>(p, pw.w);
}

// Density constraint multiplier lambda_i for every particle (Jacobi, reads current iterate).
@group(0) @binding(1) var<storage, read> posIn: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> offsets: array<u32>;
@group(0) @binding(3) var<storage, read_write> lambda: array<f32>;

// xyz = grad C_j contribution of the neighbour at offset d, w = poly6 density contribution.
fn pairTerm(d: vec3<f32>, rho0: f32) -> vec4<f32> {
  let r2 = dot(d, d);
  if (r2 >= 4.0 || r2 < 1e-10) { return vec4<f32>(0.0); }
  return vec4<f32>(spikyGrad(d, sqrt(r2)) / rho0, poly6(r2));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  let n = params.grid.w;
  if (i >= n) { return; }
  let cells = numCells();
  let rho0 = params.pbf.x;
  let eps = params.pbf.y;

  let pw = posIn[i];
  if (isSolidId(bitcast<u32>(pw.w))) { lambda[i] = 0.0; return; }   // solids are boundary, not fluid
  let p = pw.xyz;
  let cu = cellCoord(p);
  let c = vec3<i32>(cu);
  let f = p - vec3<f32>(cu);
  let dim = vec3<i32>(params.grid.xyz);

  var rho = poly6(0.0);
  var gradI = vec3<f32>(0.0);
  var sumGrad2 = 0.0;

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
        let t = pairTerm(p - posIn[j].xyz, rho0);
        rho += t.w;
        gradI += t.xyz;
        sumGrad2 += dot(t.xyz, t.xyz);
      }
    }
  }

  // One-sided constraint: only resist compression (no tensile clumping at the surface).
  let C = max(rho / rho0 - 1.0, 0.0);
  lambda[i] = -C / (sumGrad2 + dot(gradI, gradI) + eps);
}

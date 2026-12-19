// Position-Based Fluids (Macklin & Mueller 2013).
// Units: one grid cell = one rest particle spacing, kernel radius h = 2 cells.

const PI = 3.14159265;
const H = 2.0;
const POLY6 = 315.0 / (64.0 * PI * 512.0);        // 315 / (64 pi h^9)
const SPIKY = -45.0 / (PI * 64.0);                // -45 / (pi h^6)
const WDQ_INV = 1.0 / (POLY6 * 56.623104);        // 1 / W(0.2 h); (4 - 0.16)^3 = 56.623104

// True for the last solver iteration: pbf_delta then also accumulates the XSPH viscosity sum
// while it is already visiting every neighbour (saves a whole extra neighbour pass).
override LAST: bool = false;

fn poly6(r2: f32) -> f32 {
  let t = H * H - r2;
  return POLY6 * t * t * t;                        // caller guarantees r2 < h^2
}

fn spikyGrad(d: vec3<f32>, r: f32) -> vec3<f32> {
  let t = H - r;
  return d * (SPIKY * t * t / r);
}

// Distance from a point (fractional position f inside its cell) to the near face of the
// cell d steps away along one axis. Used to skip whole neighbour rows that cannot reach.
fn gap(d: i32, f: f32) -> f32 {
  if (d == 0) { return 0.0; }
  if (d < 0) { return f + f32(-d - 1); }
  return f32(d) - f;
}

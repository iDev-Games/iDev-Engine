// Mouse picking: march one ray through the sorted particle grid and report the first particle (or
// the floor) it touches. Runs as a single thread on demand (a click), not every frame.
struct Ray {
  o: vec4<f32>,   // origin xyz, max distance
  d: vec4<f32>,   // direction xyz
};
@group(0) @binding(1) var<uniform> ray: Ray;
@group(0) @binding(2) var<storage, read> offsets: array<u32>;
@group(0) @binding(3) var<storage, read> sortedPos: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> result: vec4<f32>;   // xyz hit point, w = 0 none / 1 particle / 2 floor

@compute @workgroup_size(1)
fn main() {
  let n = params.grid.w;
  let cells = numCells();
  let dim = vec3<f32>(params.grid.xyz);
  let o = ray.o.xyz;
  let dir = normalize(ray.d.xyz);
  let maxT = ray.o.w;

  var out = vec4<f32>(0.0);
  var t = 0.0;
  for (var s = 0; s < 6000; s++) {
    if (t > maxT) { break; }
    let p = o + dir * t;
    if (p.y < 0.0 && dir.y < 0.0) {
      let tf = -o.y / dir.y;
      let f = o + dir * tf;
      out = vec4<f32>(f.x, 0.0, f.z, 2.0);
      break;
    }
    if (params.wrap.x != 0u || (p.x >= 0.0 && p.y >= 0.0 && p.z >= 0.0 && p.x < dim.x && p.y < dim.y && p.z < dim.z)) {
      var hit = false;
      if (params.wrap.x == 2u) {
        let pc = pointCell(p);
        beginNeighbours(pc);
        let runs = neighbourRuns(pc, 0, 0);   // the 3 cells around p along x (tested by true distance below)
        for (var run = 0u; run < 2u && !hit; run++) {
          let a = select(runs.x, runs.z, run == 1u);
          let b = select(runs.y, runs.w, run == 1u);
          for (var j = a; j < b; j++) {
            let d = p - sortedPos[j].xyz;
            if (dot(d, d) < 0.36) { hit = true; break; }
          }
        }
      } else {
        let ci = cellIndex(cellCoord(p));
        let a = offsets[ci];
        var b = n;
        if (ci + 1u < cells) { b = offsets[ci + 1u]; }
        for (var j = a; j < b; j++) {
          let d = p - sortedPos[j].xyz;
          if (dot(d, d) < 0.36) { hit = true; break; }
        }
      }
      if (hit) { out = vec4<f32>(p, 1.0); break; }
    }
    t += 0.35;
  }
  result = out;
}

// Particle splats for screen-space fluid rendering: view depth + thickness.
@group(0) @binding(1) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> vel: array<vec4<f32>>;

struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) center: vec3<f32>,
  @location(2) @interpolate(flat) speed: f32,
};

const CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
  vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
);

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  let pw = pos[ii];
  let c = pw.xyz;
  var o: VSOut;
  if (bitcast<u32>(pw.w) < u32(cam.misc.x)) {   // solid particle: drawn by the solid pass, not as water
    o.clip = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    o.uv = vec2<f32>(0.0);
    o.center = c;
    o.speed = 0.0;
    return o;
  }
  let q = CORNERS[vi];
  let R = cam.info.x;
  let world = c + (cam.right.xyz * q.x + cam.up.xyz * q.y) * R;
  o.clip = cam.viewProj * vec4<f32>(world, 1.0);
  o.uv = q;
  o.center = c;
  o.speed = clamp(length(vel[ii].xyz) / 20.0, 0.0, 1.0);
  return o;
}

struct DepthOut {
  @location(0) depth: f32,
  @builtin(frag_depth) fd: f32,
};

@fragment
fn fs_depth(in: VSOut) -> DepthOut {
  let r2 = dot(in.uv, in.uv);
  if (r2 > 1.0) { discard; }
  let nz = sqrt(1.0 - r2);
  let R = cam.info.x;
  let surf = in.center + (cam.right.xyz * in.uv.x + cam.up.xyz * in.uv.y - cam.fwd.xyz * nz) * R;
  let c = cam.viewProj * vec4<f32>(surf, 1.0);
  var o: DepthOut;
  o.fd = c.z / c.w;
  o.depth = dot(surf - cam.eye.xyz, cam.fwd.xyz);
  return o;
}

// x = accumulated chord length, y = chord length weighted by speed (foam indicator).
@fragment
fn fs_thick(in: VSOut) -> @location(0) vec2<f32> {
  let r2 = dot(in.uv, in.uv);
  if (r2 > 1.0) { discard; }
  let chord = 2.0 * cam.info.x * sqrt(1.0 - r2);
  return vec2<f32>(chord, chord * in.speed);
}

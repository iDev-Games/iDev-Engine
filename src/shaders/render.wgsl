struct Cam {
  viewProj: mat4x4<f32>,
  right: vec4<f32>,
  up: vec4<f32>,
  info: vec4<f32>,    // x = particle radius (world), y = particle count
  sphere: vec4<f32>,  // collider centre xyz, radius
};

@group(0) @binding(0) var<uniform> cam: Cam;
@group(0) @binding(1) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> vel: array<vec4<f32>>;

struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) shine: f32,
};

const CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
  vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
);

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  let count = u32(cam.info.y);
  var center: vec3<f32>;
  var radius: f32;
  var col: vec3<f32>;
  var shine = 0.35;
  if (ii >= count) {
    center = cam.sphere.xyz;
    radius = cam.sphere.w;
    col = vec3<f32>(0.85, 0.35, 0.25);
    shine = 0.9;
  } else {
    center = pos[ii].xyz;
    radius = cam.info.x;
    let s = clamp(length(vel[ii].xyz) / 18.0, 0.0, 1.0);
    let slow = vec3<f32>(0.08, 0.28, 0.85);
    let mid = vec3<f32>(0.10, 0.80, 0.90);
    let fast = vec3<f32>(1.0, 1.0, 1.0);
    col = mix(slow, mid, smoothstep(0.0, 0.5, s));
    col = mix(col, fast, smoothstep(0.5, 1.0, s));
    let status = vel[ii].w;
    if (status > 0.5) {
      // Solid mode: stone while bonded, pale dusty debris once free. A stable per-particle
      // brightness variation (from the permanent id) gives it a brick/stone texture.
      let id = bitcast<u32>(pos[ii].w);
      let hsh = fract(sin(f32(id) * 12.9898) * 43758.5453);
      let intact = smoothstep(1.02, 1.30, status);
      let stone = vec3<f32>(0.50, 0.46, 0.42) * (0.82 + 0.30 * hsh);
      let dust = vec3<f32>(0.86, 0.68, 0.42) * (0.85 + 0.25 * hsh);
      col = mix(dust, stone, intact);
      col = mix(col, vec3<f32>(1.0, 0.95, 0.85), 0.55 * smoothstep(8.0, 30.0, length(vel[ii].xyz)));
    }
  }
  let q = CORNERS[vi];
  let world = center + (cam.right.xyz * q.x + cam.up.xyz * q.y) * radius;
  var o: VSOut;
  o.clip = cam.viewProj * vec4<f32>(world, 1.0);
  o.uv = q;
  o.color = col;
  o.shine = shine;
  return o;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4<f32> {
  let r2 = dot(in.uv, in.uv);
  if (r2 > 1.0) { discard; }
  let n = vec3<f32>(in.uv, sqrt(1.0 - r2));
  let l = normalize(vec3<f32>(0.45, 0.75, 0.55));
  let diff = max(dot(n, l), 0.0);
  let h = normalize(l + vec3<f32>(0.0, 0.0, 1.0));
  let spec = pow(max(dot(n, h), 0.0), 48.0) * in.shine;
  let rim = pow(1.0 - n.z, 3.0) * 0.25;
  let c = in.color * (0.22 + 0.85 * diff) + vec3<f32>(spec) + in.color * rim;
  return vec4<f32>(c, 1.0);
}

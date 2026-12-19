// Draws a gun's projectiles as thin camera-facing streaks (arrows: shaft + steel head + fletching; tracers: hot glow).
// One instance per pool slot; free or landed slots collapse to nothing. Position is analytic (see battle_fire.wgsl).
struct Proj {
  p0: vec4<f32>,
  v: vec4<f32>,
  tg: vec4<u32>,
};
@group(0) @binding(1) var<storage, read> projs: array<Proj>;
@group(0) @binding(2) var<uniform> look: vec4<f32>;   // x length, y width, z emissive tracer strength (0 = arrow), w unused

const GRAV = 20.0;

struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) world: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> VSOut {
  var o: VSOut;
  o.clip = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  let p = projs[inst];
  let age = cam.misc.z - p.p0.w;
  if (p.v.w <= 0.0 || age < 0.0 || age >= p.v.w) { return o; }
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0));
  let c = corners[vi];
  let head = p.p0.xyz + p.v.xyz * age - vec3<f32>(0.0, 0.5 * GRAV * age * age, 0.0);
  let vel = p.v.xyz - vec3<f32>(0.0, GRAV * age, 0.0);
  let dir = normalize(vel);
  let tail = head - dir * look.x;
  let toEye = cam.eye.xyz - head;
  let side = normalize(cross(dir, toEye));
  let dist = length(toEye);
  let w = max(look.y, dist * 0.0028);                    // never thinner than ~1.5 px
  let pos = mix(tail, head, c.x) + side * (c.y * w * 0.5);
  o.clip = cam.viewProj * vec4<f32>(pos, 1.0);
  o.uv = vec2<f32>(c.x, c.y);
  o.world = pos;
  return o;
}

struct Out {
  @location(0) color: vec4<f32>,
  @location(1) depth: f32,
};

@fragment
fn fs(in: VSOut) -> Out {
  var col: vec3<f32>;
  if (look.z > 0.0) {
    let glow = mix(0.12, 1.0, in.uv.x * in.uv.x);
    col = vec3<f32>(1.0, 0.55, 0.16) * look.z * glow;
  } else if (in.uv.x > 0.93) {
    col = vec3<f32>(0.62, 0.65, 0.7);                     // steel head
  } else if (in.uv.x < 0.14) {
    col = vec3<f32>(0.85, 0.83, 0.74);                    // fletching
  } else {
    col = vec3<f32>(0.34, 0.23, 0.12);                    // wooden shaft
  }
  if (look.z <= 0.0) { col *= 1.15; }
  var o: Out;
  o.color = vec4<f32>(col, 1.0);
  o.depth = dot(in.world - cam.eye.xyz, cam.fwd.xyz);
  return o;
}
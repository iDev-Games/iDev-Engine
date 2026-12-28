struct Cam {
  viewProj: mat4x4<f32>,
  right: vec4<f32>,
  up: vec4<f32>,
  fwd: vec4<f32>,
  eye: vec4<f32>,
  proj: vec4<f32>,    // tan(fov/2), aspect, width px, height px
  info: vec4<f32>,    // particle radius, particle count, thickness scale, time
  sphere: vec4<f32>,  // collider centre xyz, radius
  box: vec4<f32>,     // domain size xyz, w = tank margin m: glass spans [-m, size + m]
  boat: vec4<f32>,    // boat deck-centre xyz, yaw
  boatDim: vec4<f32>, // half length, half beam, hull depth, cabin height (x <= 0: no boat)
  misc: vec4<f32>,    // x = number of solid particle ids (ids below it are solid, the rest are water),
                      // y = 1 to draw the engine debug frame (tank outline + grid), z = time (s),
                      // w = first VEHICLE particle id (0 = none): ids from here are painted metal instead of stone
  veh: vec4<f32>,     // x = first WHEEL (tyre) particle id, y = hide VEHICLE nodes, z = camera inside cab, w = hide ALL bonded nodes (castle mesh)
  sun: vec4<f32>,     // xyz = direction TOWARDS the sun (any length), w = sun light intensity multiplier (1 = default)
  studio: vec4<f32>,  // x = 0 normal world, 1 = studio (neutral ground + flat backdrop), 2 = key (flat backdrop only, for silhouettes); yzw = backdrop colour
  dof: vec4<f32>,     // depth of field: x = focus distance in cells (0 = off), y = largest blur radius in pixels, z = half-width of the sharp zone in cells
  atmos: vec4<f32>,   // x = night 0..1 (stars), y = overcast 0..1, z = fog density multiplier, w = rain 0..1
  skyTop: vec4<f32>,  // sky colour overhead
  skyHor: vec4<f32>,  // sky colour at the horizon (the fog takes it)
  sunCol: vec4<f32>,  // colour of the light from the sun (or moon) direction, already scaled (day: 1, 0.9, 0.74 x 3.1)
  amb: vec4<f32>,     // xyz = tint of the sky-hemisphere ambient light, w = its strength
  cloud: vec4<f32>,   // xyz = colour multiplier of the clouds, w = how much more of the sky they cover (0 = default)
  fog: vec4<f32>,     // VOLUMETRIC FOG: x = density per cell (0 = off; times atmos.z), y = height falloff per cell, z = sun shafts strength, w = range in cells
};
@group(0) @binding(0) var<uniform> cam: Cam;

fn pixelNdc(p: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(p.x / cam.proj.z * 2.0 - 1.0, 1.0 - p.y / cam.proj.w * 2.0);
}

// Unnormalised camera ray whose component along `fwd` is exactly 1,
// so a ray parameter t is also the linear view depth.
fn camRay(ndc: vec2<f32>) -> vec3<f32> {
  let th = cam.proj.x;
  return cam.fwd.xyz + cam.right.xyz * (ndc.x * th * cam.proj.y) + cam.up.xyz * (ndc.y * th);
}

const SUN = vec3<f32>(0.5, 0.69, 0.44);  // roughly unit length

fn sky(d: vec3<f32>) -> vec3<f32> {
  // Clear daylight: pale haze at the horizon deepening to blue overhead, a hard sun disc and a soft glow.
  let sun = normalize(cam.sun.xyz);
  let h = clamp(d.y, -1.0, 1.0);
  let t = pow(clamp(h, 0.0, 1.0), 0.42);
  var c = mix(cam.skyHor.xyz, cam.skyTop.xyz, t);
  // stars: little cells of the direction, a few lit, fading in with the night and out towards the horizon
  if (cam.atmos.x > 0.01 && h > 0.0) {
    let sc = floor(d * 420.0);
    let hs = fract(sin(dot(sc, vec3<f32>(12.9898, 78.233, 37.719))) * 43758.5453);
    c += vec3<f32>(0.9, 0.95, 1.0) * step(0.9988, hs) * (0.35 + 0.65 * fract(hs * 91.7)) * cam.atmos.x * smoothstep(0.0, 0.2, h) * (1.0 - cam.atmos.y);
  }
  c = mix(c, cam.skyHor.xyz * vec3<f32>(0.40, 0.36, 0.30), 1.0 - smoothstep(-0.10, 0.0, h));   // below the horizon: haze / ground
  let s = max(dot(d, sun), 0.0);
  let disc = cam.sunCol.xyz * (1.0 / 3.1) * vec3<f32>(1.0, 0.93, 0.78) * min(1.0, cam.sun.w * 3.0 + 0.25) * (1.0 - 0.85 * cam.atmos.y);
  c += disc * (pow(s, 1200.0) * 60.0 + pow(s, 14.0) * 0.30 + pow(s, 3.0) * 0.07);
  return c;
}
fn tonemap(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51; let b = 0.03; let c = 2.43; let d = 0.59; let e = 0.14;
  let y = clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
  return pow(y, vec3<f32>(1.0 / 2.2));
}

struct FullOut {
  @builtin(position) clip: vec4<f32>,
};

@vertex
fn vs_full(@builtin(vertex_index) vi: u32) -> FullOut {
  // One oversized triangle covering the screen.
  let x = f32((vi << 1u) & 2u);
  let y = f32(vi & 2u);
  var o: FullOut;
  o.clip = vec4<f32>(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0, 1.0);
  return o;
}

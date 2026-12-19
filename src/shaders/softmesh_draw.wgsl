// Draws a soft mesh (see softmesh_skin.wgsl) into the opaque scene by vertex pulling. Materials ride in the vertex attributes
// like the crowd models: roughness, metalness, pattern. Vehicle paint (pattern "camo" here) = metallic flake + clear coat.
// Both faces are drawn (the cab interior is visible from the cockpit); "glass" is skipped when the camera is inside.
struct StatV { n: vec4<f32>, fn0: vec4<f32>, attr: vec4<u32>, rest: vec4<f32> };
@group(0) @binding(1) var<storage, read> outPos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> outNrm: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> statV: array<StatV>;

struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) albedo: vec3<f32>,
  @location(3) @interpolate(flat) mat: vec3<f32>,
  @location(4) @interpolate(flat) pattern: u32,
  @location(5) lp: vec3<f32>,                        // REST-pose position: procedural patterns stay glued to the surface as it deforms
  @location(6) @interpolate(flat) rn: vec3<f32>,    // rest normal (picks the stone-course axis)
};

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VSOut {
  let a = statV[vi].attr;
  let rgba = a.x;
  let packed = a.y;
  var o: VSOut;
  let wp = outPos[vi].xyz;
  o.clip = cam.viewProj * vec4<f32>(wp, 1.0);
  o.worldPos = wp;
  o.normal = outNrm[vi].xyz;
  let c = vec3<f32>(f32(rgba & 255u), f32((rgba >> 8u) & 255u), f32((rgba >> 16u) & 255u)) / 255.0;
  o.albedo = pow(c, vec3<f32>(2.2));
  o.mat = vec3<f32>(f32((packed >> 8u) & 255u) / 255.0, f32((packed >> 16u) & 255u) / 255.0, 0.0);
  o.pattern = (packed >> 24u) & 15u;
  o.lp = statV[vi].rest.xyz;
  o.rn = statV[vi].n.xyz;
  return o;
}

struct Out {
  @location(0) color: vec4<f32>,
  @location(1) depth: f32,
  @builtin(frag_depth) fd: f32,
};

@fragment
fn fs(in: VSOut, @builtin(front_facing) front: bool) -> Out {
  let fwv = fwidth(in.lp);                                         // derivatives before any branch / discard
  let fw = max(fwv.x, max(fwv.y, fwv.z));
  if (in.pattern == 7u) { discard; }                               // glass is drawn by fsGlass in its own blended pass
  var n = normalize(in.normal);
  if (!front) { n = -n; }
  var albedo = in.albedo;
  var rough = in.mat.x;
  var metal = in.mat.y;
  let wp = in.worldPos;
  var emissive = vec3<f32>(0.0);
  if (in.pattern == 1u) {                                          // metallic car paint: fine flake + slight orange peel
    let flake = vnoise3(wp * 22.0);
    let peel = fbm3(wp * 1.7);
    albedo *= 0.86 + 0.26 * peel;
    albedo += vec3<f32>(0.10) * smoothstep(0.78, 1.0, flake);
    n = normalize(n + 0.05 * (vec3<f32>(vnoise3(wp * 9.0), vnoise3(wp * 9.0 + 3.1), vnoise3(wp * 9.0 + 7.7)) - 0.5));
  } else if (in.pattern == 4u) {
    albedo *= 0.75 + 0.5 * fbm3(wp * 12.0);
  } else if (in.pattern == 6u) {
    emissive = albedo * 2.6;
  } else if (in.pattern == 8u) {                                   // dressed stone in running bond (2 courses per cell), mortar, grain
    let a = abs(in.rn);
    var uv = vec2<f32>(in.lp.x, in.lp.y);
    var axis = 2.0;
    if (a.x > a.y && a.x > a.z) { uv = vec2<f32>(in.lp.z, in.lp.y); axis = 0.0; }
    else if (a.y >= a.x && a.y > a.z) { uv = vec2<f32>(in.lp.x, in.lp.z); axis = 1.0; }
    let dMortar = 1.0 - smoothstep(0.10, 0.28, fw);
    let rv = uv.y * 2.0;
    let row = floor(rv);
    let ru = uv.x + 0.5 * (row - 2.0 * floor(row * 0.5));
    let col = floor(ru);
    let fu = fract(ru);
    let fv = fract(rv);
    let mm = min(min(fu, 1.0 - fu), min(fv, 1.0 - fv));
    let mortar = (1.0 - smoothstep(0.025, 0.065, mm)) * dMortar;
    let bh = hash13(vec3<f32>(col, row, axis * 7.0));
    let grain = fbm3(in.lp * 2.6);
    let brick = mix(vec3<f32>(0.255, 0.225, 0.19), vec3<f32>(0.38, 0.33, 0.265), bh) * (0.7 + 0.6 * mix(0.5, grain, dMortar));
    albedo = mix(brick, vec3<f32>(0.30, 0.285, 0.26) * (0.8 + 0.4 * grain), mortar);
    albedo = mix(vec3<f32>(0.31, 0.275, 0.225), albedo, 0.35 + 0.65 * dMortar);
    // weathering that survives distance: large soft stains, vertical rain streaks, grime near the ground
    let stain = smoothstep(0.50, 0.80, fbm3(in.lp * vec3<f32>(0.32, 0.07, 0.32)));
    let streak = smoothstep(0.55, 0.85, fbm3(vec3<f32>(in.lp.x * 1.4 + in.lp.z * 1.4, in.lp.y * 0.05, 3.7)));
    albedo *= (1.0 - 0.38 * stain) * (1.0 - 0.22 * streak) * mix(0.62, 1.0, smoothstep(0.0, 7.0, in.lp.y)) * (0.9 + 0.2 * fbm3(in.lp * 0.6));
    rough = 0.93;
  }
  let v = normalize(cam.eye.xyz - wp);
  let vis = sunVisibility(wp, n);
  let ao = 0.6 + 0.4 * smoothstep(0.0, 2.0, wp.y);
  var col = pbrLight(albedo, n, v, rough, metal, vis, ao) + emissive;
  if (in.pattern == 1u) {                                          // clear coat: a second, sharper sky/sun highlight
    let h = normalize(v + normalize(vec3<f32>(0.5, 0.69, 0.44)));
    col += vec3<f32>(1.0, 0.95, 0.85) * pow(max(dot(n, h), 0.0), 140.0) * 0.9 * vis;
  }
  let c = cam.viewProj * vec4<f32>(wp, 1.0);
  var o: Out;
  o.color = vec4<f32>(col, 1.0);
  o.depth = dot(wp - cam.eye.xyz, cam.fwd.xyz);
  o.fd = c.z / c.w;
  return o;
}
struct GOut {
  @location(0) color: vec4<f32>,
  @location(1) depth: f32,   // not written (the pipeline masks this target)
};

// Glass: alpha-blended over the opaque scene (drawn after it, no depth write). Mostly transparent head-on, mirror-like at
// grazing angles (Fresnel), reflecting the procedural sky; a faint dark tint. Skipped from inside the cab.
@fragment
fn fsGlass(in: VSOut, @builtin(front_facing) front: bool) -> GOut {
  if (in.pattern != 7u || cam.veh.z > 0.5) { discard; }
  var n = normalize(in.normal);
  if (!front) { n = -n; }
  let v = normalize(cam.eye.xyz - in.worldPos);
  let fres = 0.04 + 0.96 * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
  let refl = sky(reflect(-v, n));
  let tint = vec3<f32>(0.015, 0.03, 0.04);
  var o: GOut;
  o.color = vec4<f32>(refl * fres * 1.4 + tint, clamp(0.22 + 0.75 * fres, 0.0, 0.95));
  o.depth = 0.0;
  return o;
}
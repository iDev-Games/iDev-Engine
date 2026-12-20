// General-purpose lit mesh: any triangle geometry with a PBR material, drawn into the same opaque scene pass as crowds, soft meshes and
// the voxel world (so depth, sun shadows, SSAO and fog all just work). Instances come from a storage buffer holding TWO mat4 per
// instance: [model, normal matrix]; the mesh's own world transform (scene graph) is applied on top from the uniform.
// Point lights (up to 8) light meshes only; the sun, sky and ambient are the world's.
// Two fragment entry points: fs (opaque, writes depth) and fsBlend (alpha blended, drawn after everything opaque, no depth write).
struct MeshU {
  world: mat4x4<f32>,
  worldN: mat4x4<f32>,
  color: vec4<f32>,       // linear base colour, a = opacity
  emissive: vec4<f32>,    // rgb = linear emissive * intensity, a = alpha cutoff (0 = off)
  params: vec4<f32>,      // x = roughness, y = metalness, z = 1 when a base-colour texture is bound, w = 1 when the vertex colours count
  maps: vec4<f32>,        // x = normal map, y = metal/rough map, z = emissive map, w = occlusion map  (1 when bound)
  extra: vec4<f32>,       // x = normal scale
  morphW: array<vec4<f32>, 2>,   // blend-shape weights of targets 0..7
  morph: vec4<f32>,       // x = number of targets, y = vertex count
};
struct LightItem { pos: vec4<f32>, col: vec4<f32>, dir: vec4<f32>, sh: vec4<f32> };   // sh: x = first shadow layer (-1 = no shadow), y = 1 for a point light (6 cube faces), z = depth bias   // xyz position, w range | rgb colour * intensity, w cos(inner) | xyz spot direction, w cos(outer) (-2 = point light)
struct Lights { n: vec4<u32>, items: array<LightItem, 8> };

@group(0) @binding(1) var<storage, read> mats: array<mat4x4<f32>>;
@group(0) @binding(2) var<uniform> mu: MeshU;
@group(0) @binding(3) var<uniform> lights: Lights;
// Shadows of point / spot lights: one depth layer per spot light, six per point light (cube faces +X -X +Y -Y +Z -Z), rendered by MeshPass.renderLightShadows.
struct LightShadowU { vp: array<mat4x4<f32>, 16>, info: vec4<f32> };      // info.x = 1 / map size
@group(0) @binding(11) var lsTex: texture_depth_2d_array;
@group(0) @binding(12) var lsSamp: sampler_comparison;
@group(0) @binding(13) var<uniform> lsu: LightShadowU;

/// 1 = lit, 0 = in this light's shadow (3x3 PCF, normal-offset bias that grows with distance).
fn lightShadow(item: LightItem, wp: vec3<f32>, n: vec3<f32>) -> f32 {
  if (item.sh.x < -0.5) { return 1.0; }
  let toL = wp - item.pos.xyz;
  let d = length(toL);
  let wo = wp + n * (0.06 + 0.012 * d);
  var layer = i32(item.sh.x);
  if (item.sh.y > 0.5) {
    let a = abs(toL);
    if (a.x >= a.y && a.x >= a.z) { layer += select(1, 0, toL.x > 0.0); }
    else if (a.y >= a.z) { layer += select(3, 2, toL.y > 0.0); }
    else { layer += select(5, 4, toL.z > 0.0); }
  }
  let lp = lsu.vp[layer] * vec4<f32>(wo, 1.0);
  if (lp.w <= 0.0) { return 1.0; }
  let ndc = lp.xyz / lp.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || ndc.z > 1.0 || ndc.z < 0.0) { return 1.0; }
  let t = lsu.info.x;
  var sum = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      sum += textureSampleCompareLevel(lsTex, lsSamp, uv + vec2<f32>(f32(i), f32(j)) * t, layer, ndc.z - item.sh.z);
    }
  }
  return sum / 9.0;
}
@group(0) @binding(4) var baseTex: texture_2d<f32>;
@group(0) @binding(5) var baseSamp: sampler;
@group(0) @binding(6) var normalTex: texture_2d<f32>;
@group(0) @binding(7) var mrTex: texture_2d<f32>;
@group(0) @binding(8) var emissiveTex: texture_2d<f32>;
@group(0) @binding(9) var aoTex: texture_2d<f32>;
@group(0) @binding(10) var<storage, read> jointMats: array<mat4x4<f32>>;   // skinned meshes only (entry point vsSkin): joint world x inverse bind
@group(0) @binding(14) var<storage, read> morphD: array<vec4<f32>>;        // blend-shape offsets (a 32 byte dummy when the mesh has none)

/// Blend shapes: offsets of up to 8 targets weighted by mu.morphW (target t, vertex v at (t * vertexCount + v) * 2: position offset, normal offset).
fn morphed(p: vec3<f32>, n: vec3<f32>, vid: u32) -> array<vec3<f32>, 2> {
  var pm = p; var nm = n;
  let mcount = u32(mu.morph.x);
  for (var t = 0u; t < mcount; t++) {
    let w = mu.morphW[t >> 2u][t & 3u];
    if (w != 0.0) {
      let o = (t * u32(mu.morph.y) + vid) * 2u;
      pm += morphD[o].xyz * w;
      nm += morphD[o + 1u].xyz * w;
    }
  }
  return array<vec3<f32>, 2>(pm, nm);
}


struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) vcol: vec3<f32>,
};

@vertex
fn vs(@location(0) p0: vec3<f32>, @location(1) n0: vec3<f32>, @location(2) uv: vec2<f32>, @location(3) col: vec4<f32>,
      @builtin(instance_index) inst: u32, @builtin(vertex_index) vid: u32) -> VSOut {
  let pn = morphed(p0, n0, vid);
  let p = pn[0]; let n = pn[1];
  let m = mu.world * mats[inst * 2u];
  let nm = mu.worldN * mats[inst * 2u + 1u];
  let wp = (m * vec4<f32>(p, 1.0)).xyz;
  var o: VSOut;
  o.clip = cam.viewProj * vec4<f32>(wp, 1.0);
  o.worldPos = wp;
  o.normal = normalize((nm * vec4<f32>(n, 0.0)).xyz);
  o.uv = uv;
  o.vcol = pow(col.rgb, vec3<f32>(2.2));
  return o;
}

/// Skinned variant: the vertex is blended between up to 4 joint matrices, which already include the joints' world transforms
/// (so the mesh's own world matrix is not applied, as the glTF spec says).
@vertex
fn vsSkin(@location(0) p0: vec3<f32>, @location(1) n0: vec3<f32>, @location(2) uv: vec2<f32>, @location(3) col: vec4<f32>,
          @location(4) j: vec4<u32>, @location(5) w: vec4<f32>, @builtin(vertex_index) vid: u32) -> VSOut {
  let pn = morphed(p0, n0, vid);
  let p = pn[0]; let n = pn[1];
  let sk = jointMats[j.x] * w.x + jointMats[j.y] * w.y + jointMats[j.z] * w.z + jointMats[j.w] * w.w;
  let wp = (sk * vec4<f32>(p, 1.0)).xyz;
  var o: VSOut;
  o.clip = cam.viewProj * vec4<f32>(wp, 1.0);
  o.worldPos = wp;
  o.normal = normalize((sk * vec4<f32>(n, 0.0)).xyz);
  o.uv = uv;
  o.vcol = pow(col.rgb, vec3<f32>(2.2));
  return o;
}

struct Out {
  @location(0) color: vec4<f32>,
  @location(1) depth: f32,
  @builtin(frag_depth) fd: f32,
};
struct OutBlend {
  @location(0) color: vec4<f32>,
  @location(1) depth: f32,
};

/// Direct light from one point light: GGX specular + Lambert diffuse, smooth range falloff.
fn pointLight(albedo: vec3<f32>, n: vec3<f32>, v: vec3<f32>, rough: f32, metal: f32, wp: vec3<f32>, item: LightItem) -> vec3<f32> {
  let toL = item.pos.xyz - wp;
  let d = length(toL);
  let range = max(item.pos.w, 0.001);
  if (d >= range) { return vec3<f32>(0.0); }
  let l = toL / d;
  let h = normalize(l + v);
  let NdotL = max(dot(n, l), 0.0);
  let NdotV = max(dot(n, v), 0.001);
  let NdotH = max(dot(n, h), 0.0);
  let VdotH = max(dot(v, h), 0.0);
  let r = clamp(rough, 0.04, 1.0);
  let a = r * r;
  let k = (r + 1.0) * (r + 1.0) / 8.0;
  let F0 = mix(vec3<f32>(0.04), albedo, metal);
  let F = F0 + (vec3<f32>(1.0) - F0) * pow(1.0 - VdotH, 5.0);
  let spec = distGGX(NdotH, a) * geomSchlick(NdotV, k) * geomSchlick(NdotL, k) * F / max(4.0 * NdotV * NdotL, 0.001);
  let kd = (vec3<f32>(1.0) - F) * (1.0 - metal);
  let w = clamp(1.0 - pow(d / range, 4.0), 0.0, 1.0);
  var att = w * w / (d * d + 1.0);
  if (item.dir.w > -1.5) {
    att *= smoothstep(item.dir.w, max(item.col.w, item.dir.w + 0.001), dot(-l, item.dir.xyz));
  }
  return (kd * albedo / PI + spec) * item.col.rgb * att * NdotL * lightShadow(item, wp, n);
}

/// Tangent frame from screen-space derivatives (no tangent attribute needed): bends n by a tangent-space normal-map sample.
fn perturbNormal(n: vec3<f32>, wp: vec3<f32>, uv: vec2<f32>, tn: vec3<f32>) -> vec3<f32> {
  let dp1 = dpdx(wp); let dp2 = dpdy(wp);
  let duv1 = dpdx(uv); let duv2 = dpdy(uv);
  let dp2perp = cross(dp2, n);
  let dp1perp = cross(n, dp1);
  let T = dp2perp * duv1.x + dp1perp * duv2.x;
  let B = dp2perp * duv1.y + dp1perp * duv2.y;
  let invmax = inverseSqrt(max(max(dot(T, T), dot(B, B)), 1e-12));
  return normalize(T * invmax * tn.x + B * invmax * tn.y + n * tn.z);
}

struct Shaded { rgb: vec3<f32>, alpha: f32, keep: bool };

fn shade(in: VSOut, front: bool) -> Shaded {
  // every texture is sampled up front, in uniform control flow (derivatives and sampling must not sit behind a branch)
  let texel = textureSample(baseTex, baseSamp, in.uv);
  let ntex = textureSample(normalTex, baseSamp, in.uv);
  let mrtex = textureSample(mrTex, baseSamp, in.uv);
  let etex = textureSample(emissiveTex, baseSamp, in.uv);
  let atex = textureSample(aoTex, baseSamp, in.uv);

  var albedo = mu.color.rgb;
  var alpha = mu.color.a;
  if (mu.params.z > 0.5) { albedo *= texel.rgb; alpha *= texel.a; }
  if (mu.params.w > 0.5) { albedo *= in.vcol; }
  var rough = mu.params.x;
  var metal = mu.params.y;
  if (mu.maps.y > 0.5) { rough *= mrtex.g; metal *= mrtex.b; }

  var n = normalize(in.normal);
  if (!front) { n = -n; }
  if (mu.maps.x > 0.5) {
    var tn = ntex.xyz * 2.0 - 1.0;
    tn = vec3<f32>(tn.xy * mu.extra.x, tn.z);
    n = perturbNormal(n, in.worldPos, in.uv, normalize(tn));
  }
  let v = normalize(cam.eye.xyz - in.worldPos);
  let vis = sunVisibility(in.worldPos, n);
  var ao = 1.0;
  if (mu.maps.w > 0.5) { ao = atex.r; }
  var col = pbrLight(albedo, n, v, rough, metal, vis, ao);
  for (var i = 0u; i < lights.n.x; i++) {
    col += pointLight(albedo, n, v, rough, metal, in.worldPos, lights.items[i]);
  }
  var em = mu.emissive.rgb;
  if (mu.maps.z > 0.5) { em *= etex.rgb; }
  col += em;
  var s: Shaded;
  s.rgb = col; s.alpha = alpha;
  s.keep = !(mu.emissive.a > 0.0 && alpha < mu.emissive.a);
  return s;
}

@fragment
fn fs(in: VSOut, @builtin(front_facing) front: bool) -> Out {
  let s = shade(in, front);
  if (!s.keep) { discard; }
  let c = cam.viewProj * vec4<f32>(in.worldPos, 1.0);
  var o: Out;
  o.color = vec4<f32>(s.rgb, 1.0);
  o.depth = dot(in.worldPos - cam.eye.xyz, cam.fwd.xyz);
  o.fd = c.z / c.w;
  return o;
}

@fragment
fn fsBlend(in: VSOut, @builtin(front_facing) front: bool) -> OutBlend {
  let s = shade(in, front);
  if (!s.keep) { discard; }
  var o: OutBlend;
  o.color = vec4<f32>(s.rgb, s.alpha);
  o.depth = dot(in.worldPos - cam.eye.xyz, cam.fwd.xyz);
  return o;
}

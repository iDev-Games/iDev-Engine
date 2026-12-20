// General-purpose lit mesh: any triangle geometry with a PBR material, drawn into the same opaque scene pass as crowds, soft meshes and
// the voxel world (so depth, sun shadows, SSAO and fog all just work). Instances come from a storage buffer holding TWO mat4 per
// instance: [model, normal matrix]. Point lights (up to 8) light meshes only; the sun, sky and ambient are the world's.
struct MeshU {
  color: vec4<f32>,       // linear base colour
  emissive: vec4<f32>,    // rgb = linear emissive * intensity, a = alpha cutoff (0 = off)
  params: vec4<f32>,      // x = roughness, y = metalness, z = 1 when a base-colour texture is bound, w = 1 when the vertex colours count
};
struct LightItem { pos: vec4<f32>, col: vec4<f32> };      // xyz position, w range | rgb colour * intensity
struct Lights { n: vec4<u32>, items: array<LightItem, 8> };

@group(0) @binding(1) var<storage, read> mats: array<mat4x4<f32>>;
@group(0) @binding(2) var<uniform> mu: MeshU;
@group(0) @binding(3) var<uniform> lights: Lights;
@group(0) @binding(4) var baseTex: texture_2d<f32>;
@group(0) @binding(5) var baseSamp: sampler;

struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) vcol: vec3<f32>,
};

@vertex
fn vs(@location(0) p: vec3<f32>, @location(1) n: vec3<f32>, @location(2) uv: vec2<f32>, @location(3) col: vec4<f32>,
      @builtin(instance_index) inst: u32) -> VSOut {
  let m = mats[inst * 2u];
  let nm = mats[inst * 2u + 1u];
  let wp = (m * vec4<f32>(p, 1.0)).xyz;
  var o: VSOut;
  o.clip = cam.viewProj * vec4<f32>(wp, 1.0);
  o.worldPos = wp;
  o.normal = normalize((nm * vec4<f32>(n, 0.0)).xyz);
  o.uv = uv;
  o.vcol = pow(col.rgb, vec3<f32>(2.2));
  return o;
}

struct Out {
  @location(0) color: vec4<f32>,
  @location(1) depth: f32,
  @builtin(frag_depth) fd: f32,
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
  let att = w * w / (d * d + 1.0);
  return (kd * albedo / PI + spec) * item.col.rgb * att * NdotL;
}

@fragment
fn fs(in: VSOut, @builtin(front_facing) front: bool) -> Out {
  var albedo = mu.color.rgb;
  var alpha = 1.0;
  let texel = textureSample(baseTex, baseSamp, in.uv);      // sampled in uniform control flow, used below
  if (mu.params.z > 0.5) { albedo *= texel.rgb; alpha = texel.a; }
  if (mu.params.w > 0.5) { albedo *= in.vcol; }
  if (mu.emissive.a > 0.0 && alpha < mu.emissive.a) { discard; }

  var n = normalize(in.normal);
  if (!front) { n = -n; }
  let v = normalize(cam.eye.xyz - in.worldPos);
  let vis = sunVisibility(in.worldPos, n);
  var col = pbrLight(albedo, n, v, mu.params.x, mu.params.y, vis, 1.0);
  for (var i = 0u; i < lights.n.x; i++) {
    col += pointLight(albedo, n, v, mu.params.x, mu.params.y, in.worldPos, lights.items[i]);
  }
  col += mu.emissive.rgb;

  let c = cam.viewProj * vec4<f32>(in.worldPos, 1.0);
  var o: Out;
  o.color = vec4<f32>(col, 1.0);
  o.depth = dot(in.worldPos - cam.eye.xyz, cam.fwd.xyz);
  o.fd = c.z / c.w;
  return o;
}

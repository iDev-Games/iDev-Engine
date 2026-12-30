// Physically based lighting shared by every opaque material: Cook-Torrance GGX for the sun, a sky-hemisphere
// ambient with ambient occlusion, and an environment reflection from the analytic sky. Needs fluid_common.wgsl.
const PI = 3.14159265;

fn hemiAmbient(n: vec3<f32>) -> vec3<f32> {
  let k = n.y * 0.5 + 0.5;
  return mix(vec3<f32>(0.13, 0.115, 0.095), vec3<f32>(0.30, 0.40, 0.60), k) * cam.amb.xyz * cam.amb.w;
}

fn distGGX(NdotH: f32, a: f32) -> f32 {
  let a2 = a * a;
  let d = NdotH * NdotH * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d);
}

fn geomSchlick(NdotX: f32, k: f32) -> f32 {
  return NdotX / (NdotX * (1.0 - k) + k);
}

/** Lit colour of a surface point. sunVis = 0..1 shadow visibility, ao = 0..1 ambient occlusion. */
fn pbrLight(albedo: vec3<f32>, n: vec3<f32>, v: vec3<f32>, rough: f32, metal: f32, sunVis: f32, ao: f32) -> vec3<f32> {
  let l = normalize(cam.sun.xyz);
  let h = normalize(l + v);
  let NdotL = max(dot(n, l), 0.0);
  let NdotV = clamp(dot(n, v), 0.001, 1.0);
  let NdotH = max(dot(n, h), 0.0);
  let VdotH = clamp(dot(v, h), 0.0, 1.0);   // can round to just over 1: pow(1 - x, 5) is then NaN
  let r = clamp(rough, 0.04, 1.0);
  let a = r * r;
  let k = (r + 1.0) * (r + 1.0) / 8.0;
  let F0 = mix(vec3<f32>(0.04), albedo, metal);
  let F = F0 + (vec3<f32>(1.0) - F0) * pow(1.0 - VdotH, 5.0);
  let spec = distGGX(NdotH, a) * geomSchlick(NdotV, k) * geomSchlick(NdotL, k) * F / max(4.0 * NdotV * NdotL, 0.001);
  let kd = (vec3<f32>(1.0) - F) * (1.0 - metal);
  let direct = (kd * albedo / PI + spec) * cam.sunCol.xyz * cam.sun.w * NdotL * sunVis;

  // Ambient: hemisphere diffuse + a rough-blurred sky reflection (Fresnel-weighted), both occluded by ao.
  let refl = reflect(-v, n);
  let envF = F0 + (max(vec3<f32>(1.0 - r), F0) - F0) * pow(1.0 - NdotV, 5.0);
  let env = mix(sky(refl), hemiAmbient(refl) * 2.0, r * r) * envF * (1.0 - 0.5 * r);
  var ambient = hemiAmbient(n) * albedo * (1.0 - metal) * ao + env * ao;
  shadowTouch();
  if (envOn()) {
    // image-based lighting: SH diffuse + GGX-prefiltered specular (mip = roughness)
    ambient = envIrradiance(n) * albedo * (1.0 - metal) * ao + envRadiance(refl, r * (shadowU.env.z - 1.0)) * envF * ao;
  }
  return direct + ambient;
}

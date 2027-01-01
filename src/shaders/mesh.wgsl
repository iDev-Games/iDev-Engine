// General-purpose lit mesh: any triangle geometry with a PBR material, drawn into the same opaque scene pass as crowds, soft meshes and
// the voxel world (so depth, sun shadows, SSAO and fog all just work). Instances come from a storage buffer holding TWO mat4 per
// instance: [model, normal matrix]; the mesh's own world transform (scene graph) is applied on top from the uniform.
// Point lights (up to 32, `Scene.maxLights`) light meshes only; the sun, sky and ambient are the world's.
// Two fragment entry points: fs (opaque, writes depth) and fsBlend (alpha blended, drawn after everything opaque, no depth write).
struct MeshU {
  world: mat4x4<f32>,
  worldN: mat4x4<f32>,
  color: vec4<f32>,       // linear base colour, a = opacity
  emissive: vec4<f32>,    // rgb = linear emissive * intensity, a = alpha cutoff (0 = off)
  params: vec4<f32>,      // x = roughness, y = metalness, z = 1 when a base-colour texture is bound, w = 1 when the vertex colours count
  maps: vec4<f32>,        // x = normal map, y = metal/rough map, z = emissive map, w = occlusion map  (1 when bound)
  extra: vec4<f32>,       // w = clear coat strength (0 none .. 1 full); x = normal scale, y = triplanar tile size in cells (0 = use the mesh UVs), z = 1 to project in WORLD space (default 0: in the mesh's own space, so the texture moves with the object)
  morphW: array<vec4<f32>, 2>,   // blend-shape weights of targets 0..7
  morph: vec4<f32>,       // x = number of targets, y = vertex count
  wind: vec4<f32>,        // x = strength (cells at the sway height), y = gusts per cell, z = speed (rad/s), w = sway height (local y)
  windT: vec4<f32>,       // x = time (s), y = 1 to keep the vertex normal on back faces (leaf cards, grass blades), z = water flow speed (0 = not water), w = water ripple strength
  splat: vec4<f32>,       // x = 1 for TERRAIN SPLATTING (the base-colour / normal textures are the 2 x 2 ground atlas of render/splatTextures.ts, the UVs carry the rock and dirt weights, the vertex alpha the sand weight), y = cells per tile, z = strength of the large-scale layer
  weather: vec4<f32>,     // WEATHERING (Material.weather): x = strength (0 = off), y = cells per stain, z = height of the dirt splash at the foot of the object (cells, 0 = none), w = moss on upward faces
  sss: vec4<f32>,         // SUBSURFACE (Material.subsurface): rgb = scatter colour (linear), w = strength (0 = off)
  leaf: vec4<f32>,        // x = translucency (Material.translucency): sunlight coming through foliage
};

/// Wind: a vertex moves with the square of its height, in broad rolling gusts that differ with where the instance stands.
fn windOffset(origin: vec3<f32>, local: vec3<f32>, world: vec3<f32>) -> vec3<f32> {
  if (mu.wind.x <= 0.0) { return vec3<f32>(0.0); }
  let h = clamp(local.y / mu.wind.w, 0.0, 1.0);
  let w = h * h;
  let t = mu.windT.x * mu.wind.z;
  let k = mu.wind.y;
  let wave = sin(t + dot(origin.xz, vec2<f32>(0.71, 0.42)) * k) + 0.5 * sin(t * 1.73 + dot(origin.xz, vec2<f32>(-0.33, 0.94)) * k * 1.9 + local.y * 0.4);
  let gust = 0.65 + 0.35 * sin(t * 0.21 + dot(origin.xz, vec2<f32>(0.1, 0.07)) * k);
  let s = mu.wind.x * w * gust;
  return vec3<f32>(wave * 0.85 * s, -abs(wave) * 0.12 * s, wave * 0.4 * s + 0.3 * s * sin(t * 2.3 + world.x * 0.9));
}
struct LightItem { pos: vec4<f32>, col: vec4<f32>, dir: vec4<f32>, sh: vec4<f32> };   // sh: x = first shadow layer (-1 = no shadow), y = 1 for a point light (6 cube faces), z = depth bias   // xyz position, w range | rgb colour * intensity, w cos(inner) | xyz spot direction, w cos(outer) (-2 = point light)
struct Lights { n: vec4<u32>, items: array<LightItem, 32> };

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
  @location(4) lpos: vec3<f32>,                       // object-space position and normal (triplanar mapping that sticks to the object)
  @location(5) lnrm: vec3<f32>,
  @location(6) @interpolate(flat) r0: vec3<f32>,      // the normal matrix (object normal -> world normal), per instance
  @location(7) @interpolate(flat) r1: vec3<f32>,
  @location(8) @interpolate(flat) r2: vec3<f32>,
  @location(9) vsand: f32,                            // terrain splatting: the sand weight (the vertex alpha is 1 - weight, so ordinary meshes read 0)
  @location(11) @interpolate(flat) tint: vec3<f32>,   // per-instance colour (InstancedMesh.setColorAt): 1 + the instance normal matrix's unused last column xyz (0 = untinted)
  @location(10) @interpolate(flat) fade: vec2<f32>,   // LOD CROSS-FADE: keep the pixels whose noise lies in [x, y) (y = 0: no fade); read from the instance's normal matrix (its unused w column components)
};

@vertex
fn vs(@location(0) p0: vec3<f32>, @location(1) n0: vec3<f32>, @location(2) uv: vec2<f32>, @location(3) col: vec4<f32>,
      @builtin(instance_index) inst: u32, @builtin(vertex_index) vid: u32) -> VSOut {
  let pn = morphed(p0, n0, vid);
  let p = pn[0]; let n = pn[1];
  let m = mu.world * mats[inst * 2u];
  let nm = mu.worldN * mats[inst * 2u + 1u];
  var wp = (m * vec4<f32>(p, 1.0)).xyz;
  wp += windOffset(m[3].xyz, p, wp);
  var o: VSOut;
  o.clip = cam.viewProj * vec4<f32>(wp, 1.0);
  o.worldPos = wp;
  o.normal = normalize((nm * vec4<f32>(n, 0.0)).xyz);
  o.uv = uv;
  o.vcol = pow(col.rgb, vec3<f32>(2.2));
  o.vsand = 1.0 - col.a;
  o.lpos = p; o.lnrm = n;
  o.r0 = nm[0].xyz; o.r1 = nm[1].xyz; o.r2 = nm[2].xyz;
  o.fade = vec2<f32>(nm[0].w, nm[1].w);
  o.tint = vec3<f32>(1.0) + mats[inst * 2u + 1u][3].xyz;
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
  o.vsand = 0.0;
  o.lpos = p; o.lnrm = n;
  o.r0 = sk[0].xyz; o.r1 = sk[1].xyz; o.r2 = sk[2].xyz;
  o.tint = vec3<f32>(1.0);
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
  let NdotV = clamp(dot(n, v), 0.001, 1.0);
  let NdotH = max(dot(n, h), 0.0);
  let VdotH = clamp(dot(v, h), 0.0, 1.0);   // two normalised vectors can dot to just over 1: pow(1 - x, 5) is then NaN, a black pixel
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

fn wxHash(p: vec3<f32>) -> f32 { return fract(sin(dot(p, vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453); }
fn wxNoise(p: vec3<f32>) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  let a = mix(mix(wxHash(i), wxHash(i + vec3<f32>(1.0, 0.0, 0.0)), u.x), mix(wxHash(i + vec3<f32>(0.0, 1.0, 0.0)), wxHash(i + vec3<f32>(1.0, 1.0, 0.0)), u.x), u.y);
  let b = mix(mix(wxHash(i + vec3<f32>(0.0, 0.0, 1.0)), wxHash(i + vec3<f32>(1.0, 0.0, 1.0)), u.x), mix(wxHash(i + vec3<f32>(0.0, 1.0, 1.0)), wxHash(i + vec3<f32>(1.0, 1.0, 1.0)), u.x), u.y);
  return mix(a, b, u.z);
}
/// Weathering of a building, a fence, a wall: a tint of its own per object, broad stains, rain streaks down the walls, a dirty splash at the foot and moss on the faces that look up.
fn weathered(albedo: vec3<f32>, wp: vec3<f32>, lp: vec3<f32>, ng: vec3<f32>) -> vec3<f32> {
  let k = mu.weather.x;
  let sc = 1.0 / max(mu.weather.y, 0.5);
  let own = wxHash(floor(mu.world[3].xyz * 0.5));                               // where the object stands: its own tone
  var a = albedo * (1.0 + (own - 0.5) * 0.22 * k);
  let broad = wxNoise(wp * sc) * 0.6 + wxNoise(wp * sc * 2.7 + vec3<f32>(11.0)) * 0.4;
  a = a * (1.0 + (broad - 0.5) * 0.95 * k) * mix(vec3<f32>(1.0), vec3<f32>(1.05, 1.0, 0.93), clamp(broad * 2.0 - 0.6, 0.0, 1.0) * k);
  let vertical = 1.0 - smoothstep(0.35, 0.8, abs(ng.y));
  let streak = wxNoise(vec3<f32>(wp.x * 1.4 + wp.z * 1.2, wp.y * 0.07, wp.z * 1.1 - wp.x * 0.9));       // stretched along y: runs down the wall
  a = a * (1.0 - 0.3 * k * smoothstep(0.55, 0.85, streak) * vertical);
  if (mu.weather.z > 0.0) {
    let band = mu.weather.z * (0.55 + 0.9 * wxNoise(vec3<f32>(wp.x * 1.7, 3.0, wp.z * 1.7)));
    let splash = 1.0 - smoothstep(0.0, band, lp.y);
    a = mix(a, a * vec3<f32>(0.5, 0.42, 0.33), splash * k * 1.1 * vertical);
  }
  let up = smoothstep(0.55, 0.8, ng.y);
  a = mix(a, a * vec3<f32>(0.6, 0.84, 0.42), mu.weather.w * up * smoothstep(0.45, 0.75, wxNoise(wp * sc * 1.9 + vec3<f32>(5.0))));
  return a;
}

struct Shaded { rgb: vec3<f32>, alpha: f32, keep: bool };

fn shade(in: VSOut, front: bool) -> Shaded {
  // a MIRRORED mesh (negative scale) turns every triangle round: its fronts arrive as backs (the normal matrix has a negative determinant exactly then)
  let facing = front != (dot(cross(in.r0, in.r1), in.r2) < 0.0);
  // every texture is sampled up front, in uniform control flow (derivatives and sampling must not sit behind a branch; the triplanar switch
  // comes from the material uniform, which is uniform)
  var texel = vec4<f32>(0.0);
  var ntex = vec4<f32>(0.5, 0.5, 1.0, 1.0);
  var mrtex = vec4<f32>(0.0);
  var etex = vec4<f32>(0.0);
  var atex = vec4<f32>(0.0);
  var triN = vec3<f32>(0.0);     // the triplanar normal, when used (replaces the UV normal map)
  var useTriN = false;
  var nuv = in.uv;              // the coordinates the normal map is read with (the splat path replaces the UVs, which carry weights)
  if (mu.extra.y > 0.0) {
    let objSpace = mu.extra.z < 0.5;
    let nn = normalize(select(in.normal, in.lnrm, objSpace));          // object space: the texture is attached to the object and moves, spins and scales with it
    let tp = select(in.worldPos, in.lpos, objSpace);
    var w = pow(abs(nn), vec3<f32>(4.0));
    w = w / (w.x + w.y + w.z);
    let s = 1.0 / mu.extra.y;
    let uvx = tp.zy * s;
    let uvy = tp.xz * s;
    let uvz = tp.xy * s;
    texel = textureSample(baseTex, baseSamp, uvx) * w.x + textureSample(baseTex, baseSamp, uvy) * w.y + textureSample(baseTex, baseSamp, uvz) * w.z;
    mrtex = textureSample(mrTex, baseSamp, uvx) * w.x + textureSample(mrTex, baseSamp, uvy) * w.y + textureSample(mrTex, baseSamp, uvz) * w.z;
    etex = textureSample(emissiveTex, baseSamp, uvx) * w.x + textureSample(emissiveTex, baseSamp, uvy) * w.y + textureSample(emissiveTex, baseSamp, uvz) * w.z;
    atex = textureSample(aoTex, baseSamp, uvx) * w.x + textureSample(aoTex, baseSamp, uvy) * w.y + textureSample(aoTex, baseSamp, uvz) * w.z;
    if (mu.maps.x > 0.5) {
      // whiteout blend of the three tangent-space normal maps
      var tx = textureSample(normalTex, baseSamp, uvx).xyz * 2.0 - 1.0;
      var ty = textureSample(normalTex, baseSamp, uvy).xyz * 2.0 - 1.0;
      var tz = textureSample(normalTex, baseSamp, uvz).xyz * 2.0 - 1.0;
      tx = vec3<f32>(tx.xy * mu.extra.x + nn.zy, abs(tx.z) * nn.x);
      ty = vec3<f32>(ty.xy * mu.extra.x + nn.xz, abs(ty.z) * nn.y);
      tz = vec3<f32>(tz.xy * mu.extra.x + nn.xy, abs(tz.z) * nn.z);
      triN = normalize(tx.zyx * w.x + ty.xzy * w.y + tz.xyz * w.z);
      if (objSpace) { triN = normalize(in.r0 * triN.x + in.r1 * triN.y + in.r2 * triN.z); }     // back to world space
      useTriN = true;
    }
  } else if (mu.splat.x > 0.5) {
    // TERRAIN SPLATTING. Four ground layers (grass, dirt, rock, sand) live in a 2 x 2 atlas with a wrapped gutter round every tile. The weights come from the mesh (uv = rock, dirt;
    // vsand = sand; grass is the rest), then a HEIGHT BLEND (each layer's height is in the atlas alpha) makes the transitions follow the texture's own structure, not a smooth fade.
    let tileCells = max(mu.splat.y, 0.5);
    let sp = in.worldPos.xz / tileCells;
    nuv = sp;
    let wr = clamp(in.uv.x, 0.0, 1.0);
    let wd = clamp(in.uv.y, 0.0, 1.0) * (1.0 - wr);
    let ws = clamp(in.vsand, 0.0, 1.0) * (1.0 - wr) * (1.0 - wd);
    let wg = max(1.0 - wr - wd - ws, 0.0);
    let dpx = dpdx(sp); let dpy = dpdy(sp);
    let texels = max(max(length(dpx), length(dpy)) * 256.0, 1.0);      // atlas texels of one tile covered by a screen pixel
    let lodF = log2(texels);
    let lod = clamp(lodF, 0.0, 3.0);                                    // no further: the gutter is 16 texels, higher mips would read the neighbour tile
    let fade = smoothstep(0.6, 3.0, lodF);                             // starts early: beyond the capped mip level the texture would only alias                              // far away the detail fades to its average (the terrain's own colour)
    let f = fract(sp);
    let inner = (vec2<f32>(16.0) + f * 256.0) / 288.0;
    let uvG = inner * 0.5;
    let uvD = uvG + vec2<f32>(0.5, 0.0);
    let uvR = uvG + vec2<f32>(0.0, 0.5);
    let uvS = uvG + vec2<f32>(0.5, 0.5);
    let tg = textureSampleLevel(baseTex, baseSamp, uvG, lod);
    let td = textureSampleLevel(baseTex, baseSamp, uvD, lod);
    let tr = textureSampleLevel(baseTex, baseSamp, uvR, lod);
    let ts = textureSampleLevel(baseTex, baseSamp, uvS, lod);
    let w4 = vec4<f32>(wg, wd, wr, ws);
    let hb = w4 + (vec4<f32>(tg.a, td.a, tr.a, ts.a) - 0.5) * 0.5 * smoothstep(vec4<f32>(0.0), vec4<f32>(0.3), w4);
    let m = max(max(hb.x, hb.y), max(hb.z, hb.w)) - 0.22;
    var wb = max(hb - vec4<f32>(m), vec4<f32>(0.0));
    wb = wb / max(wb.x + wb.y + wb.z + wb.w, 1e-4);
    // MACRO layer: the same four layers again, about 9 times larger and turned, with no height blend and its own (much later) fade: the fine detail is gone beyond a few dozen cells,
    // this is what keeps the far ground from going flat. Strength mu.splat.z (0 = off).
    let cr = cos(0.52); let sr = sin(0.52);
    let spM = vec2<f32>(sp.x * cr - sp.y * sr, sp.x * sr + sp.y * cr) / 9.3;
    let texelsM = max(max(length(dpx), length(dpy)) / 9.3 * 256.0, 1.0);
    let lodM = clamp(log2(texelsM), 0.0, 3.0);
    let fadeM = smoothstep(2.4, 5.0, log2(texelsM));
    let innerM = (vec2<f32>(16.0) + fract(spM) * 256.0) / 288.0;
    let uvMG = innerM * 0.5;
    let broad = textureSampleLevel(baseTex, baseSamp, uvMG, lodM).rgb * w4.x + textureSampleLevel(baseTex, baseSamp, uvMG + vec2<f32>(0.5, 0.0), lodM).rgb * w4.y
              + textureSampleLevel(baseTex, baseSamp, uvMG + vec2<f32>(0.0, 0.5), lodM).rgb * w4.z + textureSampleLevel(baseTex, baseSamp, uvMG + vec2<f32>(0.5, 0.5), lodM).rgb * w4.w;
    let macroMul = mix(vec3<f32>(1.0) + (broad / vec3<f32>(0.82) - vec3<f32>(1.0)) * mu.splat.z, vec3<f32>(1.0), fadeM);
    texel = vec4<f32>(mix(tg.rgb * wb.x + td.rgb * wb.y + tr.rgb * wb.z + ts.rgb * wb.w, vec3<f32>(0.82), fade) * macroMul, 1.0);
    let ng = textureSampleLevel(normalTex, baseSamp, uvG, lod);
    let nd = textureSampleLevel(normalTex, baseSamp, uvD, lod);
    let nr = textureSampleLevel(normalTex, baseSamp, uvR, lod);
    let ns = textureSampleLevel(normalTex, baseSamp, uvS, lod);
    ntex = mix(ng * wb.x + nd * wb.y + nr * wb.z + ns * wb.w, vec4<f32>(0.5, 0.5, 1.0, 1.0), fade);
  } else {
    texel = textureSample(baseTex, baseSamp, in.uv);
    ntex = textureSample(normalTex, baseSamp, in.uv);
    mrtex = textureSample(mrTex, baseSamp, in.uv);
    etex = textureSample(emissiveTex, baseSamp, in.uv);
    atex = textureSample(aoTex, baseSamp, in.uv);
  }

  var albedo = mu.color.rgb;
  var alpha = mu.color.a;
  if (mu.params.z > 0.5) { albedo *= texel.rgb; alpha *= texel.a; }
  if (mu.params.w > 0.5) { albedo *= in.vcol; }
  albedo *= in.tint;
  if (mu.weather.x > 0.0) { albedo = weathered(albedo, in.worldPos, in.lpos, normalize(in.normal)); }
  var rough = mu.params.x;
  var metal = mu.params.y;
  if (mu.maps.y > 0.5) { rough *= mrtex.g; metal *= mrtex.b; }

  var n = normalize(in.normal);
  let flipBack = mu.windT.y < 0.5;                       // foliage keeps its authored (sky-leaning / crown-outward) normal on the back of a card
  if (!facing && flipBack) { n = -n; }
  if (useTriN) {
    n = triN;
    if (!facing && flipBack) { n = -n; }
  } else if (mu.maps.x > 0.5) {
    var tn = ntex.xyz * 2.0 - 1.0;
    tn = vec3<f32>(tn.xy * mu.extra.x, tn.z);
    n = perturbNormal(n, in.worldPos, nuv, normalize(tn));
  }
  if (mu.windT.z > 0.0) {
    // WATER: small waves that travel along the ribbon's v axis, a normal tilted by them, foam towards the banks (u near 0 or 1)
    let tw = mu.windT.x * mu.windT.z;
    // a negative ripple strength = waves that follow the WORLD position (a lake) instead of the ribbon's UVs (a river)
    let worldWaves = mu.windT.w < 0.0;
    let p = select(vec2<f32>(in.uv.x * 7.0, in.uv.y * 1.6 - tw), vec2<f32>(in.worldPos.x * 0.38 + tw * 0.5, in.worldPos.z * 0.38 + tw), worldWaves);
    let a1 = p.x * 1.3 + p.y * 0.7;
    let a2 = p.x * 2.9 - p.y * 1.9;
    let a3 = p.x * 5.3 + p.y * 3.1 + 1.7;
    let g = vec2<f32>(1.3, 0.7) * cos(a1) * 0.5 + vec2<f32>(2.9, -1.9) * cos(a2) * 0.25 + vec2<f32>(5.3, 3.1) * cos(a3) * 0.12;
    let tnw = normalize(vec3<f32>(g * abs(mu.windT.w) * 0.35, 1.0));
    n = perturbNormal(n, in.worldPos, in.uv, tnw);
    let edgeW = abs(in.uv.x * 2.0 - 1.0);
    let foam = clamp(smoothstep(0.76, 1.0, edgeW) * (0.55 + 0.45 * sin(a2 * 1.7 + a3)), 0.0, 1.0);
    albedo = mix(albedo, vec3<f32>(0.85, 0.9, 0.92), foam * 0.7);
    alpha = mix(alpha, 0.97, foam);
  }
  // SPECULAR ANTI-ALIASING: where the shading normal changes quickly from pixel to pixel (a fine bump, a weave, a distant normal map) the highlight sparkles; widen the lobe by the variance of the normal
  let dnx = dpdx(n); let dny = dpdy(n);
  rough = sqrt(min(1.0, rough * rough + min(0.5 * (dot(dnx, dnx) + dot(dny, dny)), 0.18)));
  let v = normalize(cam.eye.xyz - in.worldPos);
  let vis = sunVisibility(in.worldPos, n);
  var ao = 1.0;
  if (mu.maps.w > 0.5) { ao = atex.r; }
  var col = pbrLight(albedo, n, v, rough, metal, vis, ao);
  if (mu.sss.w > 0.0) {
    // SUBSURFACE: a wrapped diffuse (light reaches past the terminator, tinted by the scatter colour: the red edge of skin in sunlight) and a little light shining through where the surface is lit from behind
    let L = normalize(cam.sun.xyz);
    let ndl = dot(n, L);
    let wrapped = clamp((ndl + 0.55) / 1.55, 0.0, 1.0);
    let bleed = max(wrapped * wrapped - max(ndl, 0.0), 0.0);
    let thru = pow(clamp(dot(v, -L) * 0.5 + 0.5, 0.0, 1.0), 5.0) * (1.0 - max(ndl, 0.0));
    col += albedo * mu.sss.rgb * (bleed * 0.55 + thru * 0.3) * cam.sunCol.xyz * cam.sun.w * vis * mu.sss.w * ao;
  }
  if (mu.leaf.x > 0.0) {
    // LIGHT THROUGH FOLIAGE: yellow-green, strongest looking into the sun. Half of it ignores the shadow map: a backlit crown shadows itself, and would never glow.
    let L = normalize(cam.sun.xyz);
    let away = max(-dot(n, L), 0.0);
    let into = pow(max(dot(-v, L), 0.0), 5.0);
    col += albedo * vec3<f32>(1.25, 1.2, 0.55) * cam.sunCol.xyz * cam.sun.w * (away * 0.3 + into * 1.5) * mix(vis, 1.0, 0.45) * mu.leaf.x * ao;
  }
  if (mu.extra.w > 0.0) {
    // Clear coat: a smooth dielectric layer (F0 0.04, roughness 0.1) over the paint. It follows the SURFACE normal, not the paint's bump, so it adds a
    // sharp sun glint and a crisp sky reflection that grow towards grazing angles, and the paint below is dimmed by what the coat reflects.
    let ng = normalize(in.normal);
    let lc = normalize(cam.sun.xyz);
    let hc = normalize(lc + v);
    let nv = max(dot(ng, v), 0.001);
    let nl = max(dot(ng, lc), 0.0);
    let nh = max(dot(ng, hc), 0.0);
    let vh = max(dot(v, hc), 0.0);
    let fc = 0.04 + 0.96 * pow(clamp(1.0 - vh, 0.0, 1.0), 5.0);
    let fe = 0.04 + 0.96 * pow(clamp(1.0 - nv, 0.0, 1.0), 5.0);
    let kc = 1.1 * 1.1 / 8.0;
    let coatSpec = distGGX(nh, 0.01) * geomSchlick(nv, kc) * geomSchlick(nl, kc) * fc / max(4.0 * nv * nl, 0.001) * cam.sunCol.xyz * cam.sun.w * nl * vis;
    let rc = reflect(-v, ng);
    var coatEnv = sky(rc);
    if (envOn()) { coatEnv = envRadiance(rc, 0.0); }
    col = col * (1.0 - mu.extra.w * fe) + mu.extra.w * (coatSpec + coatEnv * fe * ao);
  }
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

/// Interleaved gradient noise (Jimenez): a well spread dither value 0..1 per pixel.
fn ign(p: vec2<f32>) -> f32 { return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715)))); }
/// LOD cross-fade: an instance fading OUT keeps the pixels with noise in [0, 1 - t), the one fading IN the complementary [1 - t, 1), so the two never both cover (nor both miss) a pixel.
fn fadeKeep(in: VSOut) -> bool {
  if (in.fade.y <= 0.0) { return true; }
  let nz = fract(ign(in.clip.xy) + fract(cam.misc.z * 37.08));       // moving noise: temporal anti-aliasing averages it into a smooth dissolve
  return nz >= in.fade.x && nz < in.fade.y;
}

@fragment
fn fs(in: VSOut, @builtin(front_facing) front: bool) -> Out {
  let s = shade(in, front);
  if (!s.keep || !fadeKeep(in)) { discard; }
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

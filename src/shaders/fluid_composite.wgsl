// Final shading of the smoothed fluid surface over the opaque scene.
@group(0) @binding(1) var depthTex: texture_2d<f32>;
@group(0) @binding(2) var thickTex: texture_2d<f32>;
@group(0) @binding(3) var sceneTex: texture_2d<f32>;
@group(0) @binding(4) var sceneDepthTex: texture_2d<f32>;
@group(0) @binding(5) var bloomTex: texture_2d<f32>;
@group(0) @binding(6) var bloomSamp: sampler;
// COLOUR GRADING (renderer.grade): a = exposure, contrast, saturation, temperature; shadows / highlights = colour offsets (0 = neutral)
struct Grade { a: vec4<f32>, shadows: vec4<f32>, highlights: vec4<f32> };
@group(0) @binding(7) var<uniform> gr: Grade;

/** Exposure, tone mapping, then the grade on the finished picture. With the defaults it is exactly `tonemap`. */
fn finish(hdr: vec3<f32>) -> vec4<f32> {
  var c = tonemap(hdr * gr.a.x);
  c *= vec3<f32>(1.0 + 0.12 * gr.a.w, 1.0 + 0.01 * gr.a.w, 1.0 - 0.14 * gr.a.w);
  c = mix(vec3<f32>(dot(c, vec3<f32>(0.299, 0.587, 0.114))), c, gr.a.z);
  c = (c - vec3<f32>(0.5)) * gr.a.y + vec3<f32>(0.5);
  let l = clamp(dot(c, vec3<f32>(0.299, 0.587, 0.114)), 0.0, 1.0);
  c += gr.shadows.xyz * ((1.0 - l) * (1.0 - l)) + gr.highlights.xyz * (l * l);
  return vec4<f32>(clamp(c, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}

fn viewPos(p: vec2<i32>, depth: f32) -> vec3<f32> {
  let ndc = pixelNdc(vec2<f32>(p) + vec2<f32>(0.5));
  let th = cam.proj.x;
  return vec3<f32>(ndc.x * th * cam.proj.y * depth, ndc.y * th * depth, depth);
}

// ---------- post-processing on the opaque scene: anti-aliasing, ambient occlusion, atmosphere ----------
fn lumaOf(c: vec3<f32>) -> f32 { return dot(c, vec3<f32>(0.299, 0.587, 0.114)); }

/** Edge-aware smoothing of jagged geometry edges (FXAA-style, on the HDR scene). */
fn fxaaScene(p: vec2<i32>, dims: vec2<i32>) -> vec3<f32> {
  let mx = dims - vec2<i32>(1);
  let c = textureLoad(sceneTex, p, 0).rgb;
  let n = textureLoad(sceneTex, clamp(p + vec2<i32>(0, -1), vec2<i32>(0), mx), 0).rgb;
  let s = textureLoad(sceneTex, clamp(p + vec2<i32>(0, 1), vec2<i32>(0), mx), 0).rgb;
  let e = textureLoad(sceneTex, clamp(p + vec2<i32>(1, 0), vec2<i32>(0), mx), 0).rgb;
  let w = textureLoad(sceneTex, clamp(p + vec2<i32>(-1, 0), vec2<i32>(0), mx), 0).rgb;
  // Compare in a tone-compressed space so bright highlights do not dominate.
  let lc = lumaOf(c / (1.0 + c)); let ln = lumaOf(n / (1.0 + n)); let ls = lumaOf(s / (1.0 + s));
  let le = lumaOf(e / (1.0 + e)); let lw = lumaOf(w / (1.0 + w));
  let lmax = max(max(max(ln, ls), max(le, lw)), lc);
  let lmin = min(min(min(ln, ls), min(le, lw)), lc);
  let range = lmax - lmin;
  if (range < max(0.04, lmax * 0.12)) { return c; }
  let avg = (n + s + e + w) * 0.25;
  return mix(c, avg, clamp((range - 0.04) * 4.0, 0.0, 0.55));
}

/** Circle of confusion in pixels for a pixel at linear depth `d` (cells): 0 inside the sharp zone, growing to `cam.dof.y` far from the focus. */
fn cocOf(d: f32) -> f32 {
  let F = cam.dof.x;
  let dd = min(d, 3000.0);
  return cam.dof.y * clamp((abs(dd - F) - cam.dof.z) / (0.5 * (dd + F)), 0.0, 1.0);
}

/**
 * Depth of field: a 28-tap spiral gather over the HDR scene. A neighbour contributes when its own blur disc reaches this pixel, and
 * pixels behind a closer neighbour do not take its colour unless they are themselves blurred that far, which keeps sharp subjects crisp
 * against a blurred background and lets blurred foreground bleed over a sharp one.
 */
fn dofScene(p: vec2<i32>, base: vec3<f32>, sd: f32, dims: vec2<i32>) -> vec3<f32> {
  if (cam.dof.x <= 0.0) { return base; }
  let c0 = cocOf(sd);
  var acc = base;
  var wsum = 1.0;
  let maxR = cam.dof.y;
  for (var i = 0; i < 28; i++) {
    let a = f32(i) * 2.39996323;
    let r = sqrt((f32(i) + 0.5) / 28.0) * maxR;
    let q = clamp(p + vec2<i32>(i32(round(cos(a) * r)), i32(round(sin(a) * r))), vec2<i32>(0), dims - vec2<i32>(1));
    let sdq = textureLoad(sceneDepthTex, q, 0).r;
    let cq = cocOf(sdq);
    var w = clamp(cq - r + 1.0, 0.0, 1.0);
    if (sdq > sd) { w = min(w, clamp(c0 - r + 1.0, 0.0, 1.0)); }
    acc += textureLoad(sceneTex, q, 0).rgb * w;
    wsum += w;
  }
  return acc / wsum;
}

/**
 * Screen-space ambient occlusion from the linear scene depth (12 fixed taps, spiral pattern). A tap only occludes when its view-space
 * position is ABOVE the tangent plane of the pixel (normal rebuilt from the depth neighbours): flat ground therefore never darkens
 * itself, which used to leave straight horizontal bands across the terrain where the tap count crossed a depth threshold.
 */
fn sceneAO(p: vec2<i32>, sd: f32, dims: vec2<i32>) -> f32 {
  if (sd > 1.0e8) { return 1.0; }
  let focal = cam.proj.w * 0.5 / cam.proj.x;
  let R = 1.7;                                             // world-space radius
  let rpx = clamp(R * focal / sd, 3.0, 56.0);
  let P = viewPos(p, sd);
  // view-space normal from the smaller one-sided depth differences (stable at silhouettes)
  let pl = clamp(p - vec2<i32>(1, 0), vec2<i32>(0), dims - vec2<i32>(1));
  let pr = clamp(p + vec2<i32>(1, 0), vec2<i32>(0), dims - vec2<i32>(1));
  let pu = clamp(p - vec2<i32>(0, 1), vec2<i32>(0), dims - vec2<i32>(1));
  let pd = clamp(p + vec2<i32>(0, 1), vec2<i32>(0), dims - vec2<i32>(1));
  var dl = textureLoad(sceneDepthTex, pl, 0).r; if (dl > 1.0e8) { dl = sd; }
  var dr = textureLoad(sceneDepthTex, pr, 0).r; if (dr > 1.0e8) { dr = sd; }
  var du = textureLoad(sceneDepthTex, pu, 0).r; if (du > 1.0e8) { du = sd; }
  var dd = textureLoad(sceneDepthTex, pd, 0).r; if (dd > 1.0e8) { dd = sd; }
  var ex = viewPos(pr, dr) - P;
  if (abs(dl - sd) < abs(dr - sd)) { ex = P - viewPos(pl, dl); }
  var ey = viewPos(pd, dd) - P;
  if (abs(du - sd) < abs(dd - sd)) { ey = P - viewPos(pu, du); }
  var nv = normalize(cross(ex, ey));
  if (dot(nv, P) > 0.0) { nv = -nv; }                      // face the camera
  var occ = 0.0;
  for (var i = 0; i < 12; i++) {
    let t = (f32(i) + 0.5) / 12.0;
    let a = f32(i) * 2.39996;
    let off = vec2<i32>(vec2<f32>(cos(a), sin(a)) * (t * t * 0.9 + 0.1) * rpx);
    let q = clamp(p + off, vec2<i32>(0), dims - vec2<i32>(1));
    let dq = textureLoad(sceneDepthTex, q, 0).r;
    if (dq > 1.0e8) { continue; }
    let v = viewPos(q, dq) - P;
    let dist = length(v);
    if (dist < 1.0e-4 || dist > R * 2.5) { continue; }
    let above = dot(nv, v) / dist;                         // 1 = straight above the surface, 0 = in its plane
    if (above > 0.2) { occ += (1.0 - dist / (R * 2.5)) * smoothstep(0.2, 0.45, above); }
  }
  return 1.0 - clamp(occ / 12.0 * 1.25, 0.0, 0.6);
}

/** Aerial perspective: distant things fade into the sky colour, warmer towards the sun. */
fn applyFog(col: vec3<f32>, dist: f32, rdn: vec3<f32>) -> vec3<f32> {
  if (dist > 1.0e8) { return col; }                        // the sky already carries its own haze
  let f = min(1.0 - exp(-dist * 0.00042 * cam.atmos.z), 0.7 + 0.25 * cam.atmos.y);
  let sunAmt = pow(max(dot(rdn, normalize(cam.sun.xyz)), 0.0), 6.0);
  let fogCol = mix(cam.skyHor.xyz * 0.92, cam.sunCol.xyz * (1.0 / 3.1) * vec3<f32>(1.0, 0.95, 0.84), sunAmt * 0.65 * min(1.0, cam.sun.w * 2.0) * (1.0 - cam.atmos.y));
  return mix(col, fogCol, f);
}

/** Henyey-Greenstein phase function (forward scattering for g > 0), scaled so the isotropic value is about 1/(4 pi) * 4 pi. */
fn hgPhase(c: f32, g: f32) -> f32 { return (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * c, 1.0e-3), 1.5); }

/** Sunlight reaching a point in the air (one tap of the shadow map: the haze is soft anyway); 1 outside the map. */
fn fogSun(p: vec3<f32>) -> f32 {
  shadowTouch();
  if (shadowU.params.z < 0.5) { return 1.0; }
  let lp = shadowU.vp * vec4<f32>(p, 1.0);
  let uv = vec2<f32>(lp.x * 0.5 + 0.5, 0.5 - lp.y * 0.5);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || lp.z > 1.0) { return 1.0; }
  return textureSampleCompareLevel(shadowTex, shadowSamp, uv, lp.z - shadowU.params.x * 1.5);
}

/**
 * VOLUMETRIC FOG with SUN SHAFTS: a march from the camera to the surface (or the range), 14 jittered steps. The air's density is `cam.fog.x * cam.atmos.z` per cell, thinning with height
 * above the camera (`cam.fog.y`); each step adds sunlight that reached it through the shadow map (forward-scattering phase function) plus a sky-coloured ambient glow, and the light
 * from behind is dimmed by what lies between (Beer-Lambert). Looking towards a low sun through trees this is what makes the shafts.
 */
fn volumetricFog(col: vec3<f32>, frag: vec2<f32>, dist: f32) -> vec3<f32> {
  let dens = cam.fog.x * cam.atmos.z;
  if (dens <= 0.0) { return col; }
  let ray = camRay(pixelNdc(frag));
  let maxT = min(dist, cam.fog.w);
  let steps = 14;
  let dt = maxT / f32(steps);
  let jit = fract(52.9829189 * fract(dot(frag, vec2<f32>(0.06711056, 0.00583715)) + fract(cam.misc.z * 7.13)));
  let L = normalize(cam.sun.xyz);
  let rl = length(ray);
  let phase = hgPhase(dot(ray / rl, L), 0.55);
  let sunE = cam.sunCol.xyz * cam.sun.w * (1.0 - 0.85 * cam.atmos.y) * cam.fog.z * 0.045;
  let amb = cam.skyHor.xyz * 0.06;
  var T = 1.0;
  var S = vec3<f32>(0.0);
  for (var i = 0; i < steps; i++) {
    let t = (f32(i) + jit) * dt;
    let P = cam.eye.xyz + ray * t;
    let sigma = dens * exp(-max(P.y - (cam.eye.y - 8.0), 0.0) * cam.fog.y) * dt;
    S += T * sigma * (fogSun(P) * phase * sunE + amb);
    T *= exp(-sigma);
  }
  return col * T + S;
}

/** Everything the air does to the scene: aerial perspective, then the volumetric fog and shafts. */
fn atmosphereFx(col: vec3<f32>, frag: vec2<f32>, dist: f32, rdn: vec3<f32>) -> vec3<f32> {
  return volumetricFog(applyFog(col, dist, rdn), frag, dist);
}

/** Rain: streaks falling in screen space (three layers, nearer = bigger and brighter), brighter in front of dark things, only when it rains. */
fn rainFx(col: vec3<f32>, frag: vec2<f32>, dist: f32) -> vec3<f32> {
  let rain = cam.atmos.w;
  if (rain <= 0.0) { return col; }
  var acc = 0.0;
  for (var k = 0; k < 3; k++) {
    let sc = 150.0 + f32(k) * 110.0;
    let x = frag.x / cam.proj.w * sc;
    let id = floor(x);
    let h = fract(sin(id * 12.9898 + f32(k) * 37.1) * 43758.5453);
    let y = fract(frag.y / cam.proj.w * (1.2 + f32(k) * 0.6) + cam.misc.z * (1.4 + h * 0.8 + f32(k) * 0.5) + h * 11.0);
    let line = 1.0 - smoothstep(0.05, 0.13, abs(fract(x) - 0.5));
    let streak = smoothstep(0.0, 0.03, y) * (1.0 - smoothstep(0.03, 0.2, y));
    let gate = step(1.0 - rain * 0.9, fract(h * 7.3));
    acc += line * streak * gate * (0.55 - 0.12 * f32(k));
  }
  let near = 1.0 - smoothstep(60.0, 700.0, min(dist, 1.0e5));
  return col + vec3<f32>(0.62, 0.68, 0.78) * acc * rain * (0.18 + 0.4 * near) * (1.0 - 0.6 * cam.atmos.x);
}

@fragment
fn fs(@builtin(position) frag: vec4<f32>) -> @location(0) vec4<f32> {
  let p = vec2<i32>(frag.xy);
  let dims = vec2<i32>(textureDimensions(depthTex));
  let sd = textureLoad(sceneDepthTex, p, 0).r;
  let rdn = normalize(camRay(pixelNdc(frag.xy)));
  let scene = dofScene(p, fxaaScene(p, dims), sd, dims) * sceneAO(p, sd, dims)
    + textureSampleLevel(bloomTex, bloomSamp, (vec2<f32>(p) + vec2<f32>(0.5)) / vec2<f32>(dims), 0.0).rgb;
  if (cam.info.w > 0.5) { return finish(rainFx(atmosphereFx(scene, frag.xy, sd, rdn), frag.xy, sd)); }   // no fluid this frame
  let d = textureLoad(depthTex, p, 0).r;
  if (d <= 0.0 || sd < d) { return finish(rainFx(atmosphereFx(scene, frag.xy, sd, rdn), frag.xy, sd)); }
  // Normal from the smoothed depth (pick the smaller one-sided difference at edges).
  // Stencil width ~ one particle spacing in pixels, so lattice-scale depth lumps average out
  // instead of turning into noisy normals (and sparkly glints).
  let focal = cam.proj.w * 0.5 / cam.proj.x;
  let s = clamp(i32(round(focal / d * 1.2)), 1, 6);
  let pl = clamp(p + vec2<i32>(-s, 0), vec2<i32>(0), dims - vec2<i32>(1));
  let pr = clamp(p + vec2<i32>(s, 0), vec2<i32>(0), dims - vec2<i32>(1));
  let pu = clamp(p + vec2<i32>(0, -s), vec2<i32>(0), dims - vec2<i32>(1));
  let pd = clamp(p + vec2<i32>(0, s), vec2<i32>(0), dims - vec2<i32>(1));
  var dl = textureLoad(depthTex, pl, 0).r; if (dl <= 0.0) { dl = d; }
  var dr = textureLoad(depthTex, pr, 0).r; if (dr <= 0.0) { dr = d; }
  var du = textureLoad(depthTex, pu, 0).r; if (du <= 0.0) { du = d; }
  var dd = textureLoad(depthTex, pd, 0).r; if (dd <= 0.0) { dd = d; }
  let P0 = viewPos(p, d);
  var ddx = P0 - viewPos(pl, dl);
  if (abs(dr - d) < abs(d - dl)) { ddx = viewPos(pr, dr) - P0; }
  var ddy = P0 - viewPos(pd, dd);          // +y is up on screen
  if (abs(du - d) < abs(d - dd)) { ddy = viewPos(pu, du) - P0; }
  var nc = -normalize(cross(ddx, ddy));    // camera space, faces the camera (-z)
  // Depth discontinuity (droplet in front of a wave face, silhouettes): the slope is
  // meaningless there and gives streaky refraction / glints, so fall back to a flat normal.
  let jump = max(max(abs(dl - d), abs(dr - d)), max(abs(du - d), abs(dd - d)));
  let edge = smoothstep(3.0, 7.0, jump);
  nc = normalize(mix(nc, vec3<f32>(0.0, 0.0, -1.0), edge));
  let N =normalize(cam.right.xyz * nc.x + cam.up.xyz * nc.y + cam.fwd.xyz * nc.z);

  let rd = camRay(pixelNdc(frag.xy));
  let V = -normalize(rd);
  let NdotV = clamp(dot(N, V), 0.0, 1.0);
  let sun = normalize(cam.sun.xyz);

  let th = textureLoad(thickTex, p, 0).rg;
  let t = th.x * cam.info.z;                       // thickness in world units
  let speedAvg = th.y / max(th.x, 1e-4);

  // Refraction: bend the lookup by the surface slope, scaled by thickness.
  let off = vec2<i32>(vec2<f32>(nc.x, -nc.y) * clamp(t * 1.5, 0.0, 28.0));
  var q = clamp(p + off, vec2<i32>(0), dims - vec2<i32>(1));
  if (textureLoad(sceneDepthTex, q, 0).r < d) { q = p; }
  let behind = textureLoad(sceneTex, q, 0).rgb;

  // Beer-Lambert absorption + in-scattered body colour.
  let T = exp(-vec3<f32>(0.20, 0.070, 0.028) * t);
  let lit = 0.35 + 0.65 * clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
  var body = vec3<f32>(0.010, 0.120, 0.220) * lit * (1.0 - T);
  // Light scattering through thin or backlit water (glowing crests).
  let back = pow(clamp(dot(-V, sun) * 0.5 + 0.5, 0.0, 1.0), 4.0);
  let thin = exp(-t * 0.12) * (1.0 - exp(-t * 0.9));
  body += vec3<f32>(0.10, 0.62, 0.55) * back * thin * 0.9;
  var col = behind * T + body;

  // Fresnel reflection of the sky + sun glint.
  // Normals from a 1-2 pixel droplet are noise, so fade mirror terms in with thickness.
  let resolved = smoothstep(0.8, 4.0, t);
  let F = (0.02 + 0.98 * pow(clamp(1.0 - NdotV, 0.0, 1.0), 5.0)) * (0.3 + 0.7 * resolved);
  let R = reflect(-V, N);
  col = mix(col, sky(R), clamp(F, 0.0, 1.0));
  let H = normalize(sun + V);
  col += vec3<f32>(1.0, 0.92, 0.8) * pow(max(dot(N, H), 0.0), 220.0) * 1.6 * resolved;

  // Foam: fast water goes white. Thin water (droplets, sheets) scatters light and reads as
  // milky spray instead of a dark glass shell.
  let foam = smoothstep(0.62, 0.98, speedAvg) * (1.0 - 0.5 * smoothstep(8.0, 30.0, t));
  // Thin sheets are shown white only where they are wide enough to resolve; single-pixel
  // droplets stay subtle so they don't shimmer as noise.
  let spray = (1.0 - smoothstep(0.3, 3.0, t)) * 0.4;
  let white = vec3<f32>(0.85, 0.92, 1.0) * (0.5 + 0.5 * lit);
  col = mix(col, white, max(foam * 0.6, spray));

  // Very thin spray is translucent.
  let alpha = smoothstep(0.0, 1.6, t);
  return finish(rainFx(atmosphereFx(mix(scene, col, alpha), frag.xy, d, rdn), frag.xy, d));
}

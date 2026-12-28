// Draws one LOD of an army as an instanced skinned mesh into the opaque scene (colour + linear depth).
// Instances come from a per-LOD list of VISIBLE soldier indices written by crowd_cull.wgsl (frustum culled and
// distance-sorted into LODs on the GPU). Each vertex belongs to ONE joint: world position = that joint's affine
// matrix * local position. Materials (roughness / metalness / procedural pattern) ride in the vertex data.
struct Soldier {
  pos: vec3<f32>, heading: f32,
  speed: f32, phase: f32, state: u32, team: u32,
  blend: f32, clipA: u32, clipB: u32, scale: f32,
  tx: f32, tz: f32, speedMul: f32, hitTime: f32,
};

override JOINTS: u32 = 13u;

@group(0) @binding(1) var<storage, read> soldiers: array<Soldier>;
@group(0) @binding(2) var<storage, read> jointMats: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> visible: array<u32>;
@group(0) @binding(4) var<storage, read> pivots: array<vec4<f32>>;      // rest-pose world position of every joint (skinning: a vertex stored relative to its own joint is moved into the other joints' frames)

fn jointPos(sid: u32, j: u32, p: vec3<f32>) -> vec3<f32> {
  let b = (sid * JOINTS + j) * 3u;
  let r0 = jointMats[b]; let r1 = jointMats[b + 1u]; let r2 = jointMats[b + 2u];
  return vec3<f32>(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
}
fn jointDir(sid: u32, j: u32, n: vec3<f32>) -> vec3<f32> {
  let b = (sid * JOINTS + j) * 3u;
  return vec3<f32>(dot(jointMats[b].xyz, n), dot(jointMats[b + 1u].xyz, n), dot(jointMats[b + 2u].xyz, n));
}

struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) albedo: vec3<f32>,
  @location(3) lp: vec3<f32>,                         // model-space position (stable under animation) for patterns
  @location(4) @interpolate(flat) mat: vec3<f32>,     // roughness, metalness, soldier hash
  @location(5) @interpolate(flat) pattern: u32,
};

fn srgbToLinear(c: vec3<f32>) -> vec3<f32> { return pow(c, vec3<f32>(2.2)); }

/// Equipment variants (see Part.variant): groups 1..7 visible for g/8 of soldiers, 8..15 are the complement of group g-7.
fn variantVisible(group: u32, sid: u32) -> bool {
  if (group == 0u) { return true; }
  let key = select(group, group - 7u, group >= 8u);
  let h = fract(sin(f32(sid) * (12.9898 + f32(key) * 7.13) + f32(key) * 3.1) * 43758.5453);
  let p = f32(key) / 8.0;
  let lo = h < p;
  let hi = h >= p;
  return select(lo, hi, group >= 8u);
}

@vertex
fn vs(@location(0) p: vec3<f32>, @location(1) n: vec3<f32>, @location(2) col: vec4<f32>,
      @location(3) packed: u32, @location(4) skin: vec2<u32>, @builtin(instance_index) inst: u32) -> VSOut {
  let sid = visible[inst];
  let joint = packed & 255u;
  let rough = f32((packed >> 8u) & 255u) / 255.0;
  let metal = f32((packed >> 16u) & 255u) / 255.0;
  let pattern = (packed >> 24u) & 15u;
  let variant = packed >> 28u;

  // up to 4 bones: the vertex's own joint takes the weight the extra joints leave (all zero = rigid, the old path)
  let sw = vec3<f32>(f32(skin.y & 255u), f32((skin.y >> 8u) & 255u), f32((skin.y >> 16u) & 255u)) / 255.0;
  let w0 = max(0.0, 1.0 - sw.x - sw.y - sw.z);
  var wp = jointPos(sid, joint, p) * w0;
  var wnv = jointDir(sid, joint, n) * w0;
  let pv = pivots[joint].xyz;
  if (sw.x > 0.0) { let j = skin.x & 255u; wp += jointPos(sid, j, p + pv - pivots[j].xyz) * sw.x; wnv += jointDir(sid, j, n) * sw.x; }
  if (sw.y > 0.0) { let j = (skin.x >> 8u) & 255u; wp += jointPos(sid, j, p + pv - pivots[j].xyz) * sw.y; wnv += jointDir(sid, j, n) * sw.y; }
  if (sw.z > 0.0) { let j = (skin.x >> 16u) & 255u; wp += jointPos(sid, j, p + pv - pivots[j].xyz) * sw.z; wnv += jointDir(sid, j, n) * sw.z; }
  let wn = normalize(wnv);

  let s = soldiers[sid];
  let h2 = fract(sin(f32(sid) * 78.233 + 1.7) * 12345.678);
  let h3 = fract(sin(f32(sid) * 39.346 + 5.3) * 24634.634);
  var rgb = srgbToLinear(col.rgb);
  var roughOut = rough;
  if (pattern == 9u) { rgb *= vec3<f32>(0.82 + 0.36 * h2, 0.88 + 0.24 * h3, 0.72 + 0.5 * h2); }   // every tree its own shade of green
  if (col.a > 0.5) {
    // Team-coloured part: attackers red, defenders blue, keeping the part's own brightness variation.
    var team = vec3<f32>(0.56, 0.07, 0.05);
    if (s.team == 1u) { team = vec3<f32>(0.06, 0.15, 0.55); }
    rgb = team * (0.55 + 0.9 * dot(rgb, vec3<f32>(0.33)));
    rgb *= vec3<f32>(0.78 + 0.44 * h2, 0.85 + 0.30 * h3, 0.85 + 0.30 * h2);   // dye lots differ, cloth fades unevenly
  } else if (metal < 0.3 && distance(col.rgb, vec3<f32>(0.824, 0.627, 0.494)) < 0.07) {
    rgb *= mix(vec3<f32>(0.62, 0.50, 0.44), vec3<f32>(1.12, 1.02, 0.95), h2);                       // skin tones
  } else if (metal > 0.5) {
    rgb *= 0.70 + 0.40 * h3;                                                                         // steel: bright, dull, dented
    roughOut = clamp(rough + 0.30 * (1.0 - h3) * h2, 0.0, 1.0);
  } else {
    rgb *= 0.82 + 0.30 * h3;                                                                         // everything else: wear
  }
  if (s.state == 2u) { rgb *= 0.55; }   // the fallen are darker

  var o: VSOut;
  o.clip = cam.viewProj * vec4<f32>(wp, 1.0);
  if (!variantVisible(variant, sid)) { o.clip = vec4<f32>(2.0, 2.0, 2.0, 1.0); }   // this soldier does not carry it
  o.worldPos = wp;
  o.normal = wn;
  o.albedo = rgb;
  o.lp = p;
  o.mat = vec3<f32>(roughOut, metal, fract(sin(f32(sid) * 12.9898) * 43758.5453));
  o.pattern = pattern;
  return o;
}

struct Out {
  @location(0) color: vec4<f32>,
  @location(1) depth: f32,
  @builtin(frag_depth) fd: f32,
};

@fragment
fn fs(in: VSOut) -> Out {
  var n = normalize(in.normal);
  var albedo = in.albedo;
  var rough = in.mat.x;
  let metal = in.mat.y;
  let hsh = in.mat.z;
  // Pixel footprint in model units: fade fine procedural detail out with distance so far soldiers do not shimmer.
  // (Derivatives must be taken in uniform control flow, before any branch.)
  let fwv = fwidth(in.lp);
  let fw = max(fwv.x, max(fwv.y, fwv.z));
  let dFine = 1.0 - smoothstep(0.015, 0.06, fw);
  let dMid = 1.0 - smoothstep(0.05, 0.2, fw);
  let q = in.lp + vec3<f32>(hsh * 13.7, hsh * 5.3, hsh * 9.1);

  if (in.pattern == 1u) {                // camouflage: three-tone blotches over the base colour
    let c1 = fbm3(q * 2.3);
    let c2 = fbm3(q * 3.1 + vec3<f32>(7.3, 1.9, 4.4));
    var camo = albedo;
    if (c1 > 0.55) { camo = albedo * 0.50; }
    else if (c2 > 0.58) { camo = mix(albedo, vec3<f32>(0.36, 0.28, 0.14), 0.75); }
    albedo = mix(albedo, camo, dMid);
  } else if (in.pattern == 2u) {         // chainmail: small interlocking rings
    let g = q * 22.0;
    let ring = abs(sin(g.x) * sin(g.y)) + abs(sin(g.y + 1.3) * sin(g.z)) + abs(sin(g.z + 2.1) * sin(g.x + 0.7));
    let rr = smoothstep(0.35, 1.2, ring);
    albedo *= mix(1.0, 0.55 + 0.7 * rr, dFine);
    rough = mix(rough, 0.35 + 0.3 * (1.0 - rr), dFine);
  } else if (in.pattern == 3u) {         // woven cloth with wear
    let weave = 0.5 + 0.5 * sin(q.x * 90.0) * sin(q.y * 90.0 + q.z * 20.0);
    albedo *= (0.84 + 0.32 * fbm3(q * 7.0)) * mix(1.0, 0.92 + 0.08 * weave, dFine);
  } else if (in.pattern == 4u) {         // leather: mottled, slightly glossy where worn
    let m = fbm3(q * 12.0);
    albedo *= 0.72 + 0.55 * m;
    rough = 0.45 + 0.3 * m;
  } else if (in.pattern == 9u) {         // foliage: leaf clumps and speckle, darker inside the canopy
    let clump = fbm3(in.lp * 0.55 + vec3<f32>(hsh * 9.0, 0.0, hsh * 4.0));
    let speck = vnoise3(in.lp * 8.0 + vec3<f32>(hsh * 20.0));
    let ang = atan2(in.lp.x, in.lp.z);                                        // needles / fronds radiate from the trunk axis
    let fronds = 0.5 + 0.5 * sin(ang * 34.0 + fbm3(in.lp * 1.3) * 7.0);
    albedo *= mix(0.55, 1.35, clump) * (0.78 + 0.45 * speck) * mix(0.62, 1.18, fronds);
    n = normalize(n + 0.22 * vec3<f32>(vnoise3(in.lp * 5.0 + 1.3) - 0.5, vnoise3(in.lp * 5.0 + 7.1) - 0.5, vnoise3(in.lp * 5.0 + 3.7) - 0.5));
    rough = 0.82;
  } else if (in.pattern == 10u) {        // bark: deep vertical furrows
    let furrow = fbm3(vec3<f32>(in.lp.x * 6.5, in.lp.y * 0.55, in.lp.z * 6.5) + vec3<f32>(hsh * 5.0));
    albedo *= 0.45 + 1.0 * smoothstep(0.25, 0.75, furrow);
    rough = 0.96;
  } else if (in.pattern == 11u) {        // skin: fine pores, soft mottling that blushes towards red, a satin (not plastic) sheen that fades with distance
    let mott = fbm3(q * 9.0);
    let pores = vnoise3(q * 170.0);
    albedo *= (0.94 + 0.12 * mott) * (1.0 - 0.07 * dFine * pores);
    albedo = mix(albedo, albedo * vec3<f32>(1.07, 0.91, 0.88), 0.45 * smoothstep(0.35, 0.75, mott));
    n = normalize(n + 0.05 * dFine * vec3<f32>(vnoise3(q * 150.0 + 1.3) - 0.5, vnoise3(q * 150.0 + 7.1) - 0.5, vnoise3(q * 150.0 + 3.7) - 0.5));
    rough = clamp(rough + 0.08 * dFine * (pores - 0.5), 0.55, 0.9);
  } else if (in.pattern == 5u) {         // painted wood: grain shows through the paint
    let grain = 0.5 + 0.5 * sin(q.y * 38.0 + fbm3(q * 3.0) * 9.0);
    albedo *= 0.78 + 0.34 * mix(0.5, grain, dMid);
  }

  let v = normalize(cam.eye.xyz - in.worldPos);
  let vis = sunVisibility(in.worldPos, n);
  let ao = 0.55 + 0.45 * smoothstep(0.0, 2.4, in.worldPos.y);   // feet and lower body: occluded by the ground
  albedo = mix(albedo, vec3<f32>(0.10, 0.075, 0.05), 0.55 * (1.0 - smoothstep(0.0, 1.5, in.worldPos.y)) * (0.35 + 0.65 * hsh));   // mud splash on feet and shins
  let dnx = dpdx(n); let dny = dpdy(n);
  rough = sqrt(min(1.0, rough * rough + min(0.5 * (dot(dnx, dnx) + dot(dny, dny)), 0.18)));      // specular anti-aliasing
  var col = pbrLight(albedo, n, v, rough, metal, vis, ao);
  if (in.pattern == 11u) {                  // skin: light wraps round the terminator in red and shows through where it is lit from behind
    let L = normalize(cam.sun.xyz);
    let ndl = dot(n, L);
    let wrapped = clamp((ndl + 0.55) / 1.55, 0.0, 1.0);
    let bleed = max(wrapped * wrapped - max(ndl, 0.0), 0.0);
    let thru = pow(clamp(dot(v, -L) * 0.5 + 0.5, 0.0, 1.0), 5.0) * (1.0 - max(ndl, 0.0));
    col += albedo * vec3<f32>(0.72, 0.34, 0.25) * (bleed * 0.55 + thru * 0.3) * cam.sunCol.xyz * cam.sun.w * vis * 0.7 * ao;
  }
  if (in.pattern == 9u) {                  // leaves let sunlight through: glow when looking towards the sun
    let sunD = normalize(cam.sun.xyz);
    col += albedo * pow(max(dot(-v, sunD), 0.0), 2.5) * 0.55 * vis * vec3<f32>(1.0, 1.0, 0.55);
  }

  let c = cam.viewProj * vec4<f32>(in.worldPos, 1.0);
  var o: Out;
  o.color = vec4<f32>(col, 1.0);
  o.depth = dot(in.worldPos - cam.eye.xyz, cam.fwd.xyz);
  o.fd = c.z / c.w;
  return o;
}

/// Wireframe overlay (line-list draw over the shaded mesh): one flat colour, nudged towards the camera so it wins the depth test against its own surface.
@fragment
fn fsWire(in: VSOut) -> Out {
  let c = cam.viewProj * vec4<f32>(in.worldPos, 1.0);
  var o: Out;
  o.color = vec4<f32>(0.35, 1.0, 0.55, 1.0);
  o.depth = dot(in.worldPos - cam.eye.xyz, cam.fwd.xyz);
  o.fd = c.z / c.w - 0.00008;
  return o;
}

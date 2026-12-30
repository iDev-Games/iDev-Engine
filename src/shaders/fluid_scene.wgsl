// Opaque scene: sky, procedural terrain, the collider ball, the boat and (debug) tank edges.
// Writes colour + linear view depth (consumed by the fluid composite).

struct SceneOut {
  @location(0) color: vec4<f32>,
  @location(1) depth: f32,
};

@fragment
fn fs_scene(@builtin(position) frag: vec4<f32>) -> SceneOut {
  let rd = camRay(pixelNdc(frag.xy));
  let rdn = normalize(rd);
  let eye = cam.eye.xyz;

  // Floor plane y = 0. Derivatives are taken before any branching (uniform control flow).
  let m = cam.box.w;
  var tf = 1e9;
  if (rd.y < -1e-5) { tf = -(eye.y + m) / rd.y; }
  let P = eye + rd * min(tf, 4000.0);
  let g1 = P.xz / 8.0;
  let g2 = P.xz / 32.0;
  let w1 = max(fwidth(g1), vec2<f32>(1e-4));
  let w2 = max(fwidth(g2), vec2<f32>(1e-4));
  let l1 = abs(fract(g1 - 0.5) - 0.5) / w1;
  let l2 = abs(fract(g2 - 0.5) - 0.5) / w2;
  let line1 = 1.0 - clamp(min(l1.x, l1.y), 0.0, 1.0);
  let line2 = 1.0 - clamp(min(l2.x, l2.y), 0.0, 1.0);
  let fwp = fwidth(P.xz);                                   // pixel footprint on the ground (uniform control flow)
  let fwg = max(fwp.x, fwp.y);

  // Sphere collider (ray t is view depth because rd has unit forward component).
  var ts = 1e9;
  let sc = cam.sphere.xyz;
  let sr = cam.sphere.w;
  let oc = eye - sc;
  let a = dot(rd, rd);
  let b = dot(oc, rd);
  let cc = dot(oc, oc) - sr * sr;
  let disc = b * b - a * cc;
  if (sr > 0.0 && disc > 0.0) {
    let t = (-b - sqrt(disc)) / a;
    if (t > 0.0) { ts = t; }
  }

  // Procedural boat: sphere-trace its signed distance field (inside a bounding sphere).
  var tb = 1e9;
  var boatCol = vec3<f32>(0.0);
  let bd = cam.boatDim;
  let bpos = cam.boat.xyz;
  let byaw = cam.boat.w;
  if (bd.x > 0.0) {
    let br = boatBoundRadius(bd);
    let ocb = eye - bpos;
    let bb = dot(ocb, rdn);
    let dsc = bb * bb - (dot(ocb, ocb) - br * br);
    if (dsc > 0.0) {
      var s = max(-bb - sqrt(dsc), 0.0);
      let sEnd = -bb + sqrt(dsc);
      var hit = false;
      for (var i = 0; i < 80; i++) {
        let dist = boatSdf(eye + rdn * s, bpos, byaw, bd);
        if (dist < 0.02) { hit = true; break; }
        s += max(dist * 0.9, 0.01);
        if (s > sEnd) { break; }
      }
      if (hit) {
        let pp = eye + rdn * s;
        tb = dot(pp - eye, cam.fwd.xyz);
        let n = boatNormal(pp, bpos, byaw, bd);
        let q = boatToLocal(pp, bpos, byaw);
        let mat = boatSdfLocal(q, bd).y;
        let nl = boatToLocal(bpos + n, bpos, byaw);   // normal in the boat's own frame
        var albedo = vec3<f32>(0.62, 0.09, 0.07);      // red hull
        if (q.y > -bd.z * 0.28) { albedo = vec3<f32>(0.93, 0.91, 0.84); }   // cream stripe near the deck
        if (mat > 0.5 && mat < 1.5) {                  // deck planks
          albedo = vec3<f32>(0.56, 0.39, 0.21) * (0.85 + 0.15 * sin(q.z * 9.0));
        }
        var glossy = 0.25;
        if (mat > 1.5) {                               // cabin
          albedo = vec3<f32>(0.90, 0.92, 0.95);
          let win = q.y > bd.w * 0.30 && q.y < bd.w * 0.78 && (abs(nl.z) > 0.7 || nl.x > 0.7);
          if (win) { albedo = vec3<f32>(0.03, 0.06, 0.10); glossy = 1.0; }
        }
        let sun = normalize(cam.sun.xyz);
        let diff = max(dot(n, sun), 0.0);
        let v = -rdn;
        let rr = reflect(-v, n);
        let fres = 0.04 + 0.96 * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
        let amb = mix(vec3<f32>(0.05, 0.06, 0.08), vec3<f32>(0.10, 0.16, 0.26), clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
        boatCol = albedo * (amb + 0.95 * diff) + sky(rr) * fres * glossy;
        boatCol += vec3<f32>(1.0, 0.9, 0.75) * pow(max(dot(rr, sun), 0.0), 60.0) * 0.5 * glossy;
      }
    }
  }

  var out: SceneOut;
  if (tb < ts && tb < tf) {
    out.color = vec4<f32>(boatCol, 1.0);
    out.depth = tb;
  } else if (ts < tf && ts < 1e8) {
    let hit = eye + rd * ts;
    let n = normalize(hit - sc);
    let col = pbrLight(vec3<f32>(0.045, 0.045, 0.05), n, -rdn, 0.38, 0.9, sunVisibility(hit, n), 1.0);   // cast iron
    out.color = vec4<f32>(col, 1.0);
    out.depth = ts;
  } else if (tf < 1e8 && cam.studio.x < 1.5) {
    // Procedural battlefield ground: grass with worn dirt patches, bump-mapped and PBR-lit. No texture files.
    let wp = P.xz;
    let dFine = 1.0 - smoothstep(0.08, 0.30, fwg);   // blade/pebble detail fades with distance
    let big = fbm2(wp * 0.035);
    let mid = fbm2(wp * 0.22 + vec2<f32>(31.7, 12.3));
    let fine = vnoise2(wp * 3.1);
    let fine2 = vnoise2(wp * 11.0);
    let grass = mix(vec3<f32>(0.055, 0.110, 0.028), vec3<f32>(0.130, 0.180, 0.048), mid) * (0.72 + 0.56 * mix(0.5, fine2, dFine));
    let dirt = mix(vec3<f32>(0.150, 0.105, 0.066), vec3<f32>(0.235, 0.172, 0.112), mid) * (0.76 + 0.48 * fine);
    let wear = smoothstep(0.50, 0.66, big + 0.18 * (mid - 0.5));
    let albedo = mix(grass, dirt, wear);
    let e = 0.35;
    let hC = fbm2(wp * 1.7);
    let hX = fbm2((wp + vec2<f32>(e, 0.0)) * 1.7);
    let hZ = fbm2((wp + vec2<f32>(0.0, e)) * 1.7);
    let nrm = normalize(vec3<f32>(-(hX - hC) * 3.2 * dFine, 1.0, -(hZ - hC) * 3.2 * dFine));
    var col = pbrLight(select(albedo, vec3<f32>(0.30, 0.30, 0.32), cam.studio.x > 0.5), select(nrm, vec3<f32>(0.0, 1.0, 0.0), cam.studio.x > 0.5), -rdn, 0.94, 0.0, sunVisibility(P, vec3<f32>(0.0, 1.0, 0.0)), 1.0);
    // Soft contact shadow of the demo ball.
    let sd = length(P.xz - sc.xz);
    col *= 1.0 - 0.45 * (1.0 - smoothstep(sr * 0.6, sr * 2.6, sd)) * clamp(1.0 - sc.y / 80.0, 0.0, 1.0);
    // Engine debug frame: faint grid.
    if (cam.misc.y > 0.5) {
      col += vec3<f32>(0.10, 0.16, 0.26) * (line1 * 0.12 + line2 * 0.22) * exp(-tf * 0.004);
    }
    out.color = vec4<f32>(col, 1.0);
    out.depth = tf;
  } else {
    var bg = sky(rdn);
    if (envOn() && shadowU.env.w > 0.5) { bg = envRadiance(rdn, 0.0); }
    else { bg = withClouds(bg, cam.eye.xyz, rdn); }
    out.color = vec4<f32>(select(bg, cam.studio.yzw, cam.studio.x > 0.5), 1.0);
    out.depth = 1e9;
  }  return out;
}

// ---- clouds: layers of procedural cloud on planes high above the camera (they move with the camera's parallax, drift in the wind, and are lit by the sun: the side
// facing the sun is bright with a silver rim, the side away is grey-blue, found by looking a step towards the sun through the same noise).
fn cloudLayer(eye: vec3<f32>, d: vec3<f32>, sun: vec3<f32>, alt: f32, scale: f32, cover: f32, soft: f32, drift: f32, stretch: vec2<f32>, puff: f32) -> vec4<f32> {
  if (d.y < 0.012 || eye.y >= alt) { return vec4<f32>(0.0); }
  let t = (alt - eye.y) / d.y;
  let p = eye.xz + d.xz * t;
  let tm = cam.misc.z * drift;
  let uv = (p + vec2<f32>(tm, tm * 0.35)) * scale * stretch;
  // billowy shape: a coarse domain warp, then fbm with the high octaves sharpened
  let warp = vec2<f32>(vnoise2(uv * 1.7 + vec2<f32>(3.1, 7.7)), vnoise2(uv * 1.7 + vec2<f32>(9.2, 1.3))) - 0.5;
  let q = uv + warp * 0.55;
  let n = fbm2(q);
  let cv = cover - cam.cloud.w;
  let dens = smoothstep(cv, cv + soft, n);
  if (dens <= 0.001) { return vec4<f32>(0.0); }
  // self shadow: the same noise a short step towards the sun; denser there = this part is in shade
  let toSun = normalize(vec2<f32>(sun.x, sun.z) + vec2<f32>(0.0001)) * scale * stretch * (900.0 * puff);
  let ns = fbm2(q + toSun);
  let shade = clamp((ns - n) * 3.2 + 0.25, 0.0, 1.0);
  let edge = 1.0 - dens;                                           // thin edges let the light through
  let lit = clamp(1.0 - shade * (0.75 - 0.35 * edge), 0.0, 1.0);
  let base = mix(vec3<f32>(0.40, 0.47, 0.62), vec3<f32>(1.0, 0.99, 0.96), lit);
  let glow = pow(max(dot(d, sun), 0.0), 6.0);
  var col = base + vec3<f32>(1.0, 0.92, 0.78) * glow * (0.25 + 0.5 * edge);
  col = mix(col, cam.skyHor.xyz * 1.1, clamp(1.0 - d.y * 1.6, 0.0, 0.6));     // far clouds fade into the haze
  col *= cam.cloud.xyz;
  let fadeH = smoothstep(0.012, 0.16, d.y);
  return vec4<f32>(col, dens * fadeH * 0.96);
}

fn withClouds(sky0: vec3<f32>, eye: vec3<f32>, d: vec3<f32>) -> vec3<f32> {
  let sun = normalize(cam.sun.xyz);
  var c = sky0;
  // high thin streaks (cirrus), then big puffy cumulus below them
  let hi = cloudLayer(eye, d, sun, 5200.0, 1.0 / 7000.0, 0.56, 0.3, 1.4, vec2<f32>(0.22, 1.0), 0.6);
  c = mix(c, hi.rgb, hi.a * 0.4);
  let lo = cloudLayer(eye, d, sun, 2300.0, 1.0 / 3400.0, 0.585, 0.12, 0.9, vec2<f32>(1.0, 1.0), 1.0);
  c = mix(c, lo.rgb, lo.a);
  return c;
}

// ---- tank edges ----
@vertex
fn vs_lines(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
  var edges = array<vec2<u32>, 12>(
    vec2<u32>(0u, 1u), vec2<u32>(2u, 3u), vec2<u32>(4u, 5u), vec2<u32>(6u, 7u),
    vec2<u32>(0u, 2u), vec2<u32>(1u, 3u), vec2<u32>(4u, 6u), vec2<u32>(5u, 7u),
    vec2<u32>(0u, 4u), vec2<u32>(1u, 5u), vec2<u32>(2u, 6u), vec2<u32>(3u, 7u),
  );
  let e = edges[vi / 2u];
  let k = select(e.x, e.y, (vi & 1u) == 1u);
  let m = cam.box.w;
  let lo = vec3<f32>(-m);
  let hi = cam.box.xyz + vec3<f32>(m);
  let corner = mix(lo, hi, vec3<f32>(f32(k & 1u), f32((k >> 1u) & 1u), f32((k >> 2u) & 1u)));
  return cam.viewProj * vec4<f32>(corner, 1.0);
}

@fragment
fn fs_lines() -> SceneOut {
  var out: SceneOut;
  out.color = vec4<f32>(0.30, 0.45, 0.75, 1.0) * 0.28;
  out.depth = 1e9;
  return out;
}

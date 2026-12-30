// Solid / grain particles drawn as lit CUBES into the opaque scene (colour + linear view depth).
//  * bonded (intact) particles = masonry: a running-bond brick pattern with mortar, per-brick colour variation and bump
//  * freed particles (rubble) = rough tumbling rock chunks
//  * loose grains = sand
// Everything is procedural; PBR-lit; shares sky / depth / water refraction with the rest of the scene.
@group(0) @binding(1) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> vel: array<vec4<f32>>;
// Per-particle colour by permanent id (`world.setColors`, `addBody(..., { color })`): bytes R, G, B and A, where A = 0 means "no colour: the procedural stone / rubble / sand"
// and A = 1 + 254 x ambient occlusion otherwise (255 = unoccluded). The colour is sRGB.
@group(0) @binding(3) var<storage, read> colors: array<u32>;
// Held blocks (`world.ownership`) turn with the part that carries them.
@group(0) @binding(4) var<storage, read> held: array<vec4<u32>>;
struct Part { r0: vec4<f32>, r1: vec4<f32>, r2: vec4<f32> };
@group(0) @binding(5) var<uniform> heldParts: array<Part, 1280>;

struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,                       // face coordinates, -0.5 .. 0.5
  @location(3) @interpolate(flat) idHash: f32,
  @location(4) @interpolate(flat) status: f32,
  @location(5) @interpolate(flat) face: u32,
  @location(6) @interpolate(flat) speed: f32,
  @location(7) @interpolate(flat) cls: f32,           // 0 stone, 1 vehicle body paint, 2 tyre
  @location(8) @interpolate(flat) tint: vec4<f32>,    // custom colour (linear) in rgb, ambient occlusion in w; w = -1 when the particle has none
};

// Cube face basis: n = outward normal, t x b = n (so triangles wind counter-clockwise seen from outside).
const FN = array<vec3<f32>, 6>(
  vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(-1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0),
  vec3<f32>(0.0, -1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 0.0, -1.0));
const FT = array<vec3<f32>, 6>(
  vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 0.0, 1.0),
  vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0));
const FB = array<vec3<f32>, 6>(
  vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0),
  vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0));
const QUAD = array<vec2<f32>, 6>(
  vec2<f32>(-0.5, -0.5), vec2<f32>(0.5, -0.5), vec2<f32>(-0.5, 0.5),
  vec2<f32>(-0.5, 0.5), vec2<f32>(0.5, -0.5), vec2<f32>(0.5, 0.5));

fn rotFromHash(h: f32) -> mat3x3<f32> {
  // A fixed pseudo-random orientation per particle (rubble keeps its tumble angle).
  let a = h * 6.2831853;
  let b = fract(h * 7.31) * 6.2831853;
  let c = fract(h * 13.7) * 6.2831853;
  let cx = cos(a); let sx = sin(a); let cy = cos(b); let sy = sin(b); let cz = cos(c); let sz = sin(c);
  let rx = mat3x3<f32>(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, cx, sx), vec3<f32>(0.0, -sx, cx));
  let ry = mat3x3<f32>(vec3<f32>(cy, 0.0, -sy), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(sy, 0.0, cy));
  let rz = mat3x3<f32>(vec3<f32>(cz, sz, 0.0), vec3<f32>(-sz, cz, 0.0), vec3<f32>(0.0, 0.0, 1.0));
  return rz * ry * rx;
}

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  let p = pos[ii];
  let v = vel[ii];
  var o: VSOut;
  if (bitcast<u32>(p.w) >= u32(cam.misc.x)) {   // water particle: drawn by the fluid passes
    o.clip = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    o.worldPos = p.xyz; o.normal = vec3<f32>(0.0, 1.0, 0.0); o.uv = vec2<f32>(0.0);
    o.idHash = 0.0; o.status = 0.0; o.face = 0u; o.speed = 0.0; o.cls = 0.0; o.tint = vec4<f32>(0.0, 0.0, 0.0, -1.0);
    return o;
  }
  if (v.w < -1.5 && v.w > -2.5) {                // a dead particle (`world.remove`)
    o.clip = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    o.worldPos = p.xyz; o.normal = vec3<f32>(0.0, 1.0, 0.0); o.uv = vec2<f32>(0.0);
    o.idHash = 0.0; o.status = 0.0; o.face = 0u; o.speed = 0.0; o.cls = 0.0; o.tint = vec4<f32>(0.0, 0.0, 0.0, -1.0);
    return o;
  }
  let face = vi / 6u;
  let k = vi % 6u;
  let h = fract(sin(f32(bitcast<u32>(p.w)) * 12.9898) * 43758.5453);
  let intact = v.w > 1.15;          // bonded masonry stays axis-aligned and full size so walls are seamless
  var size = 1.0;
  let isHeld = v.w < -2.5;          // owned (`world.ownership`): a neat cube on the lattice axes
  var rot = mat3x3<f32>(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0));
  if (isHeld) {
    size = 0.94;
    let part = held[bitcast<u32>(p.w)].y;
    if (part > 0u) {
      let m = heldParts[part - 1u];
      rot = transpose(mat3x3<f32>(m.r0.xyz, m.r1.xyz, m.r2.xyz));
    }
  } else if (!intact) {
    rot = rotFromHash(h);
    size = select(0.62, 0.86, v.w > 0.5);   // sand grains smaller than rubble chunks
  }
  let uv = QUAD[k];
  let local = (FN[face] * 0.5 + FT[face] * uv.x + FB[face] * uv.y) * size;
  let world = p.xyz + rot * local;
  o.clip = cam.viewProj * vec4<f32>(world, 1.0);
  o.worldPos = world;
  o.normal = rot * FN[face];
  o.uv = uv;
  o.idHash = h;
  o.status = select(v.w, 1.0, isHeld);
  o.face = face;
  o.speed = length(v.xyz);
  let pid = bitcast<u32>(p.w);
  let cp = colors[pid];
  let ca = cp >> 24u;
  o.tint = vec4<f32>(-1.0);
  if (ca > 0u) {
    let srgb = vec3<f32>(f32(cp & 255u), f32((cp >> 8u) & 255u), f32((cp >> 16u) & 255u)) / 255.0;
    o.tint = vec4<f32>(pow(srgb, vec3<f32>(2.2)), f32(ca - 1u) / 254.0);
  }
  o.cls = 0.0;
  if (cam.veh.w > 0.5 && v.w > 1.15) { o.clip = vec4<f32>(2.0, 2.0, 2.0, 1.0); }   // a skinned mesh (castle) stands in for every BONDED node
  if (cam.misc.w > 0.5 && pid >= u32(cam.misc.w)) {
    o.cls = select(1.0, 2.0, pid >= u32(cam.veh.x));
    // The skinned render mesh stands in for BONDED nodes; nodes that broke free are drawn as chunks (their mesh has torn away).
    if (cam.veh.y > 0.5 && v.w > 1.15) { o.clip = vec4<f32>(2.0, 2.0, 2.0, 1.0); }
  }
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
  let wp = in.worldPos;
  var albedo: vec3<f32>;
  var rough = 0.92;
  var ao = 1.0;
  var metal = 0.0;

  // World-space size of one pixel here. Derivatives must be taken in uniform control flow (before any branch).
  let fwv = fwidth(wp);
  let fw = max(fwv.x, max(fwv.y, fwv.z));
  let dMortar = 1.0 - smoothstep(0.10, 0.28, fw);   // brick pattern fades out when a brick is only a few pixels wide
  let dSpeck = 1.0 - smoothstep(0.03, 0.10, fw);    // fine grain fades first
  let dBump = 1.0 - smoothstep(0.05, 0.16, fw);
  let edge = min(0.5 - abs(in.uv.x), 0.5 - abs(in.uv.y));     // distance to the cube face edge
  // Chiselled block profile (running bond), computed before any branch so its screen derivatives are legal: a bevelled edge, a rounded face.
  let buv = in.uv + vec2<f32>(0.5);
  let brv = buv.y * 2.0;
  let brow = floor(brv);
  let bru = buv.x + 0.5 * (brow - 2.0 * floor(brow * 0.5));
  let bm = min(min(fract(bru), 1.0 - fract(bru)), min(fract(brv), 1.0 - fract(brv)));
  let bh0 = smoothstep(0.0, 0.07, bm) * 0.035 + smoothstep(0.07, 0.35, bm) * 0.02;      // height in cells
  let dhx = dpdx(bh0);
  let dhy = dpdy(bh0);
  let pdx = dpdx(wp);
  let pdy = dpdy(wp);
  if (in.cls > 0.5 && in.status > 0.5) {
    // ---- vehicle: glossy red paint over steel, dark rubber tyres. Particles keep their cube faces so crumpled metal reads as
    // folded panels; the edge darkening gives the panel-gap look.
    let paintN = fbm3(wp * 1.8);
    if (in.cls > 1.5) {
      albedo = vec3<f32>(0.022, 0.022, 0.024) * (0.8 + 0.4 * paintN);
      rough = 0.82;
    } else {
      albedo = vec3<f32>(0.46, 0.028, 0.022) * (0.92 + 0.16 * paintN) * (0.85 + 0.3 * in.idHash);
      rough = 0.28;
      metal = 0.35;
    }
    ao = 0.55 + 0.45 * smoothstep(0.0, 0.12, edge);
  } else if (in.status > 1.15) {
    // ---- masonry: dressed-stone blocks in running bond (2 courses per cell, offset by half a block), chiselled, cracked, weathered ----
    let row = brow;
    let col = floor(bru);
    let m = bm;
    let mortar = (1.0 - smoothstep(0.025, 0.065, m)) * dMortar;
    let bh = hash13(vec3<f32>(col, row, in.idHash * 91.0 + f32(in.face)));
    let bh2 = hash13(vec3<f32>(row, col, in.idHash * 17.0 + 3.0));
    let grain = fbm3(wp * 2.6);
    let speck = vnoise3(wp * 14.0);
    // each block its own stone: warm sandstone to cool grey, with a darker or lighter cast
    let tone = mix(vec3<f32>(0.20, 0.185, 0.17), vec3<f32>(0.46, 0.385, 0.29), bh * bh * 0.5 + bh * 0.5);
    let cool = mix(vec3<f32>(1.0), vec3<f32>(0.88, 0.94, 1.04), step(0.72, bh2));
    var brick = tone * cool * (0.6 + 0.8 * mix(0.5, grain, dMortar)) * (0.86 + 0.28 * mix(0.5, speck, dSpeck));
    // hairline cracks (thin dark veins per block) and pits
    let crack = 1.0 - smoothstep(0.0, 0.035, abs(vnoise3(wp * 3.1 + vec3<f32>(bh * 23.0)) - 0.5)) * 1.0;
    let pit = smoothstep(0.78, 0.9, vnoise3(wp * 22.0 + vec3<f32>(bh2 * 9.0)));
    brick = brick * (1.0 - 0.45 * crack * dSpeck * step(0.55, bh2)) * (1.0 - 0.3 * pit * dSpeck);
    // weathering: rain streaks run down the wall, damp green-black growth collects near the ground and in the joints
    let streak = fbm3(vec3<f32>(wp.x * 4.0 + wp.z * 4.0, wp.y * 0.35, 7.0));
    brick = brick * (0.7 + 0.5 * streak);
    let damp = (1.0 - smoothstep(0.4, 5.0, wp.y)) * smoothstep(0.35, 0.8, fbm3(wp * 1.3 + vec3<f32>(11.0)));
    brick = mix(brick, vec3<f32>(0.10, 0.14, 0.06) * (0.8 + 0.5 * grain), 0.55 * damp * dMortar);
    albedo = mix(brick, vec3<f32>(0.26, 0.25, 0.23) * (0.8 + 0.4 * grain), mortar);
    albedo = mix(vec3<f32>(0.29, 0.26, 0.215), albedo, 0.45 + 0.55 * dMortar);   // distant walls: average stone tone
    // bump: the chiselled block profile (a bevel into each joint) plus fine grain
    let r1 = cross(pdy, n);
    let r2 = cross(n, pdx);
    let det = dot(pdx, r1);
    let grad = sign(det) * (dhx * r1 + dhy * r2);
    n = normalize(abs(det) * n - 2.2 * dBump * grad);
    let e = 0.06;
    let g = vec3<f32>(fbm3(wp * 5.0 + vec3<f32>(e, 0.0, 0.0)) - fbm3(wp * 5.0 - vec3<f32>(e, 0.0, 0.0)),
                      fbm3(wp * 5.0 + vec3<f32>(0.0, e, 0.0)) - fbm3(wp * 5.0 - vec3<f32>(0.0, e, 0.0)),
                      fbm3(wp * 5.0 + vec3<f32>(0.0, 0.0, e)) - fbm3(wp * 5.0 - vec3<f32>(0.0, 0.0, e)));
    n = normalize(n - 0.55 * dBump * (g - n * dot(g, n)));
    ao = (0.72 + 0.28 * smoothstep(0.0, 0.10, edge)) * (0.62 + 0.38 * smoothstep(0.0, 0.09, m)) * (1.0 - 0.2 * damp);
    rough = mix(0.93, 0.8, damp * 0.6);
  } else if (in.status > 0.5) {
    // ---- rubble: broken rock, lighter dusty faces ----
    let grain = fbm3(wp * 3.4 + in.idHash * 40.0);
    albedo = mix(vec3<f32>(0.27, 0.235, 0.195), vec3<f32>(0.46, 0.40, 0.32), grain) * (0.78 + 0.44 * in.idHash);
    let e = 0.07;
    let g = vec3<f32>(fbm3(wp * 6.0 + vec3<f32>(e, 0.0, 0.0)) - fbm3(wp * 6.0 - vec3<f32>(e, 0.0, 0.0)),
                      fbm3(wp * 6.0 + vec3<f32>(0.0, e, 0.0)) - fbm3(wp * 6.0 - vec3<f32>(0.0, e, 0.0)),
                      fbm3(wp * 6.0 + vec3<f32>(0.0, 0.0, e)) - fbm3(wp * 6.0 - vec3<f32>(0.0, 0.0, e)));
    n = normalize(n - 0.9 * dBump * (g - n * dot(g, n)));
    ao = 0.65 + 0.35 * smoothstep(0.0, 0.14, edge);
    rough = 0.95;
  } else {
    // ---- sand ----
    albedo = mix(vec3<f32>(0.52, 0.41, 0.24), vec3<f32>(0.66, 0.54, 0.32), in.idHash) * (0.9 + 0.2 * vnoise3(wp * 9.0));
    ao = 0.75 + 0.25 * smoothstep(0.0, 0.2, edge);
    rough = 0.98;
  }
  // A custom per-particle colour replaces the stone / rock / sand tone (the block bevel, joint and edge darkening in `ao` still shape it) and brings its own ambient occlusion.
  if (in.tint.w >= 0.0) {
    albedo = in.tint.rgb * (0.93 + 0.14 * in.idHash);
    ao *= in.tint.w;
  }
  // Fast-moving debris is dusted with pale powder.
  albedo = mix(albedo, vec3<f32>(0.60, 0.56, 0.50), 0.30 * smoothstep(10.0, 35.0, in.speed) * select(1.0, 0.0, in.cls > 0.5));
  // Low-lying material is darker (contact occlusion with the ground and neighbours).
  ao *= 0.60 + 0.40 * smoothstep(0.0, 3.0, wp.y);

  let v = normalize(cam.eye.xyz - wp);
  let col = pbrLight(albedo, n, v, rough, metal, sunVisibility(wp, normalize(in.normal)), ao);

  let c = cam.viewProj * vec4<f32>(wp, 1.0);
  var o: Out;
  o.color = vec4<f32>(col, 1.0);
  o.depth = dot(wp - cam.eye.xyz, cam.fwd.xyz);
  o.fd = c.z / c.w;
  return o;
}

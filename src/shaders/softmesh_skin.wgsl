// Soft-body skinning: a render mesh (triangle soup) follows the physics. Each vertex is bound either to 4 physics particles
// (position = sum w * (particle + rest offset), so the mesh stretches, folds and crumples with the lattice) or to one RIGID
// body (a wheel: position = body centre + rotated local offset, exact). One thread per TRIANGLE: skin its 3 vertices, then
// rotate each vertex's rest normal by the rotation that carries the triangle's rest face normal to its current face normal,
// so smooth shading survives deformation.
struct SkinV { ids: vec4<u32>, w: vec4<f32>, d0: vec4<f32>, d1: vec4<f32>, d2: vec4<f32>, d3: vec4<f32> };
struct StatV { n: vec4<f32>, fn0: vec4<f32>, attr: vec4<u32>, rest: vec4<f32> };
@group(0) @binding(1) var<storage, read> skinV: array<SkinV>;
@group(0) @binding(2) var<storage, read> statV: array<StatV>;
@group(0) @binding(3) var<storage, read> idMap: array<u32>;
@group(0) @binding(4) var<storage, read> pos: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> bodies: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> outPos: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> outNrm: array<vec4<f32>>;
@group(0) @binding(8) var<uniform> info: vec4<u32>;                 // x = triangle count

fn qrot(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

fn isRigid(v: SkinV) -> bool { return (v.ids.x & 0x80000000u) != 0u; }

fn skinPos(v: SkinV) -> vec3<f32> {
  if (isRigid(v)) {
    let base = (v.ids.x & 0xffffu) * 9u;
    return bodies[base].xyz + qrot(bodies[base + 2u], v.d0.xyz);
  }
  let ids = array<u32, 4>(v.ids.x, v.ids.y, v.ids.z, v.ids.w);
  let ds = array<vec3<f32>, 4>(v.d0.xyz, v.d1.xyz, v.d2.xyz, v.d3.xyz);
  let ws = array<f32, 4>(v.w.x, v.w.y, v.w.z, v.w.w);
  var p = vec3<f32>(0.0);
  for (var k = 0u; k < 4u; k++) {
    p += ws[k] * (pos[idMap[ids[k]]].xyz + ds[k]);
  }
  return p;
}

fn rotFromTo(a: vec3<f32>, b: vec3<f32>, v: vec3<f32>) -> vec3<f32> {
  let c = dot(a, b);
  let ax = cross(a, b);
  let s = length(ax);
  if (s < 1e-5) { return select(-v, v, c > 0.0); }
  let k = ax / s;
  return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c);
}

@compute @workgroup_size(64)
fn skin(@builtin(global_invocation_id) gid: vec3<u32>) {
  let t = gid.x;
  if (t >= info.x) { return; }
  let i0 = t * 3u;
  let v0 = skinV[i0]; let v1 = skinV[i0 + 1u]; let v2 = skinV[i0 + 2u];
  let p0 = skinPos(v0); let p1 = skinPos(v1); let p2 = skinPos(v2);
  // Torn / crushed triangles collapse to a point instead of smearing across the scene or poking through neighbours. Judged per EDGE
  // against the rest-pose edge (rest positions ride in statV.rest): stretched past 1.45x (+0.35 cells), crushed below 0.4x, or
  // squashed into a needle (area under 12% of its rest area, which also catches a vertex flung out along a fracture).
  if (!isRigid(v0)) {
    let r0 = statV[i0].rest.xyz; let r1 = statV[i0 + 1u].rest.xyz; let r2 = statV[i0 + 2u].rest.xyz;
    let rl = vec3<f32>(length(r1 - r0), length(r2 - r1), length(r0 - r2));
    let cl = vec3<f32>(length(p1 - p0), length(p2 - p1), length(p0 - p2));
    let stretched = any(cl > rl * 1.45 + vec3<f32>(0.35));
    let crushed = any((cl < rl * 0.4 - vec3<f32>(0.1)) & (rl > vec3<f32>(0.6)));
    let restArea = length(cross(r1 - r0, r2 - r0));
    let curArea = length(cross(p1 - p0, p2 - p0));
    let needle = restArea > 1e-4 && curArea < restArea * 0.12;
    if (stretched || crushed || needle) {
      outPos[i0] = vec4<f32>(p0, 1.0); outPos[i0 + 1u] = vec4<f32>(p0, 1.0); outPos[i0 + 2u] = vec4<f32>(p0, 1.0);
      outNrm[i0] = vec4<f32>(0.0, 1.0, 0.0, 0.0); outNrm[i0 + 1u] = outNrm[i0]; outNrm[i0 + 2u] = outNrm[i0];
      return;
    }
  }
  outPos[i0] = vec4<f32>(p0, 1.0); outPos[i0 + 1u] = vec4<f32>(p1, 1.0); outPos[i0 + 2u] = vec4<f32>(p2, 1.0);
  if (isRigid(v0)) {
    let q = bodies[(v0.ids.x & 0xffffu) * 9u + 2u];
    for (var k = 0u; k < 3u; k++) { outNrm[i0 + k] = vec4<f32>(qrot(q, statV[i0 + k].n.xyz), 0.0); }
    return;
  }
  let nf = normalize(cross(p1 - p0, p2 - p0));
  let nr = statV[i0].fn0.xyz;
  for (var k = 0u; k < 3u; k++) {
    outNrm[i0 + k] = vec4<f32>(normalize(rotFromTo(nr, nf, statV[i0 + k].n.xyz)), 0.0);
  }
}
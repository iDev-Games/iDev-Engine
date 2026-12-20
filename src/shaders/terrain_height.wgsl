// Terrain height for GPU kernels (crowds, ragdolls, particles, rigid chunks). Append to a compute module whose group 0 has the free
// bindings 7 and 8 (moved by string replace where those are taken). The heights are an r32float TEXTURE, not a storage buffer: the
// particle kernels already use all 8 storage buffers a stage is guaranteed.
// enabled = 0 gives the flat floor y = 0 (the default world), so kernels behave exactly as before without a terrain.
struct TerrainU {
  info: vec4<f32>,   // x = origin x, y = origin z, z = 1 / cell size, w = samples per side
  on: vec4<f32>,     // x = 1 when a terrain is set, y = cell size
};
@group(0) @binding(7) var<uniform> terr: TerrainU;
@group(0) @binding(8) var terrH: texture_2d<f32>;

fn terrainHeight(x: f32, z: f32) -> f32 {
  if (terr.on.x < 0.5) { return 0.0; }
  let r = terr.info.w;
  let gx = clamp((x - terr.info.x) * terr.info.z, 0.0, r - 1.0001);
  let gz = clamp((z - terr.info.y) * terr.info.z, 0.0, r - 1.0001);
  let x0 = u32(floor(gx)); let z0 = u32(floor(gz));
  let fx = gx - floor(gx); let fz = gz - floor(gz);
  let a = textureLoad(terrH, vec2<u32>(x0, z0), 0).r; let b = textureLoad(terrH, vec2<u32>(x0 + 1u, z0), 0).r;
  let d = textureLoad(terrH, vec2<u32>(x0, z0 + 1u), 0).r; let e = textureLoad(terrH, vec2<u32>(x0 + 1u, z0 + 1u), 0).r;
  return a + (b - a) * fx + (d - a) * fz + (a - b - d + e) * fx * fz;
}

/// Unit surface normal of the terrain (0,1,0 when there is none).
fn terrainNormal(x: f32, z: f32) -> vec3<f32> {
  if (terr.on.x < 0.5) { return vec3<f32>(0.0, 1.0, 0.0); }
  let e = terr.on.y;
  let dx = terrainHeight(x + e, z) - terrainHeight(x - e, z);
  let dz = terrainHeight(x, z + e) - terrainHeight(x, z - e);
  return normalize(vec3<f32>(-dx / (2.0 * e), 1.0, -dz / (2.0 * e)));
}

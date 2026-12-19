// Ranged combat on the GPU. A "gun" is one shooter crowd (e.g. archers on the walls) with up to two enemy crowds.
//  fire: each shooter (state hold, or fight when enabled) rolls a shot chance per tick, samples a few enemies, picks the
//        nearest in range, leads a marching target, adds range-dependent scatter and spawns a ballistic projectile.
//  step: projectiles that reach their landing time test the soldiers around the intended target; a hit kills (state dead).
// Projectile position is analytic from (p0, v, t0): p = p0 + v*age - (0, G/2*age^2, 0), so drawing needs no integration.
struct Soldier {
  pos: vec3<f32>, heading: f32,
  speed: f32, phase: f32, state: u32, team: u32,
  blend: f32, clipA: u32, clipB: u32, scale: f32,
  tx: f32, tz: f32, speedMul: f32, hitTime: f32,
};
struct Proj {
  p0: vec4<f32>,        // xyz = launch point, w = launch time
  v: vec4<f32>,         // xyz = launch velocity, w = flight time (<= 0: free slot)
  tg: vec4<u32>,        // x = enemy crowd (0 / 1), y = intended soldier index in it
};
struct G {
  a: vec4<f32>,         // time, simDt, shots per second per shooter, max range
  b: vec4<f32>,         // projectile speed, scatter (cells at 1 cell range), kill radius, min range
  c: vec4<u32>,         // shooter count, enemy A count, enemy B count, seed
  d: vec4<u32>,         // projectile capacity, fightShoots (1: soldiers in state fight also shoot)
};
const GRAV = 20.0;
const DIE = 4u;

@group(0) @binding(0) var<uniform> g: G;
@group(0) @binding(1) var<storage, read_write> shooters: array<Soldier>;
@group(0) @binding(2) var<storage, read_write> enemyA: array<Soldier>;
@group(0) @binding(3) var<storage, read_write> enemyB: array<Soldier>;
@group(0) @binding(4) var<storage, read_write> projs: array<Proj>;
@group(0) @binding(5) var<storage, read_write> counter: array<atomic<u32>>;

fn hash(x: u32) -> u32 {
  var h = x * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  return (h >> 22u) ^ h;
}
fn hash01(x: u32) -> f32 { return f32(hash(x) & 0xffffffu) / 16777216.0; }

fn loadEnemy(crowd: u32, idx: u32) -> Soldier {
  if (crowd == 0u) { return enemyA[idx]; }
  return enemyB[idx];
}

@compute @workgroup_size(64)
fn fire(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= g.c.x) { return; }
  let s = shooters[i];
  if (!(s.state == 4u || (g.d.y == 1u && s.state == 1u))) { return; }
  let seed = g.c.w;
  if (hash01(i * 2654435761u + seed) > g.a.z * g.a.y) { return; }
  let total = g.c.y + g.c.z;
  if (total == 0u) { return; }

  var bestD = 1e9;
  var bestCrowd = 0u;
  var bestIdx = 0u;
  var found = false;
  for (var k = 0u; k < 6u; k++) {
    let pick = hash(i * 7919u + k * 104729u + seed * 31u) % total;
    var crowd = 0u;
    var local = pick;
    if (pick >= g.c.y) { crowd = 1u; local = pick - g.c.y; }
    let e = loadEnemy(crowd, local);
    if (e.state == 2u) { continue; }
    let d = length(e.pos.xz - s.pos.xz);
    if (d > g.a.w || d < g.b.w) { continue; }
    if (d < bestD) { bestD = d; bestCrowd = crowd; bestIdx = local; found = true; }
  }
  if (!found) { return; }

  let e = loadEnemy(bestCrowd, bestIdx);
  var tp = e.pos + vec3<f32>(0.0, 1.9 * e.scale, 0.0);
  if (e.state == 0u) {                                   // marching: lead the target
    let t0 = bestD / g.b.x;
    tp += vec3<f32>(sin(e.heading), 0.0, cos(e.heading)) * (e.speed * t0);
  }
  let sigma = g.b.y * (1.0 + bestD * 0.03);
  let r1 = hash01(i * 31u + seed * 17u + 1u) - 0.5;
  let r2 = hash01(i * 37u + seed * 19u + 2u) - 0.5;
  let r3 = hash01(i * 41u + seed * 23u + 3u) - 0.5;
  tp += vec3<f32>(r1, r3 * 0.6, r2) * (2.0 * sigma);

  let o = s.pos + vec3<f32>(sin(s.heading) * 0.8, 3.0 * s.scale, cos(s.heading) * 0.8);
  let delta = tp - o;
  let dh = length(delta.xz);
  let T = max(dh / g.b.x, 0.12);
  var v = vec3<f32>(delta.x / T, delta.y / T + 0.5 * GRAV * T, delta.z / T);

  let slot = atomicAdd(&counter[0], 1u) % g.d.x;
  projs[slot] = Proj(vec4<f32>(o, g.a.x), vec4<f32>(v, T), vec4<u32>(bestCrowd, bestIdx, 0u, 0u));
  shooters[i].hitTime = g.a.x;
  shooters[i].heading = atan2(delta.x, delta.z);
}

@compute @workgroup_size(64)
fn step(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= g.d.x) { return; }
  let p = projs[i];
  if (p.v.w <= 0.0) { return; }
  let T = p.v.w;
  if (g.a.x - p.p0.w < T) { return; }                    // still in the air
  projs[i].v.w = -1.0;
  var land = p.p0.xyz + p.v.xyz * T;
  land.y -= 0.5 * GRAV * T * T;
  let crowd = p.tg.x;
  var n = g.c.y;
  if (crowd == 1u) { n = g.c.z; }
  let base = i32(p.tg.y);
  let r = g.b.z;
  for (var j = -4; j <= 4; j++) {
    let idx = base + j;
    if (idx < 0 || idx >= i32(n)) { continue; }
    let e = loadEnemy(crowd, u32(idx));
    if (e.state == 2u) { continue; }
    if (length(land - (e.pos + vec3<f32>(0.0, 1.8 * e.scale, 0.0))) < r) {
      if (crowd == 0u) {
        enemyA[idx].state = 2u; enemyA[idx].clipB = DIE; enemyA[idx].blend = 0.0; enemyA[idx].hitTime = g.a.x; enemyA[idx].speed = 0.0;
      } else {
        enemyB[idx].state = 2u; enemyB[idx].clipB = DIE; enemyB[idx].blend = 0.0; enemyB[idx].hitTime = g.a.x; enemyB[idx].speed = 0.0;
      }
      break;
    }
  }
}
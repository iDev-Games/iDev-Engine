// Crowd behaviour, one thread per soldier: march to a target, stop and fight, hold a post and shoot, and DIE when struck
// by fast flying debris from the destructible world (the crowd reads the same particle grid the physics just sorted).
// Soldiers standing on the structure (y > 0) fall and die when the masonry under them is destroyed.
struct Soldier {
  pos: vec3<f32>, heading: f32,
  speed: f32, phase: f32, state: u32, team: u32,
  blend: f32, clipA: u32, clipB: u32, scale: f32,
  tx: f32, tz: f32, speedMul: f32, hitTime: f32,
};
// A dead soldier with clipA >= 100 is a RAGDOLL (100 pending, 101 active; see crowd_ragdoll.wgsl): its own kernels move it.
// state: 0 march, 1 fight, 2 dead, 3 preview (animate in place, never move or die), 4 hold (stand on a post, face
// `heading`, play the attack clip for 0.9 s after each shot; `hitTime` of a living soldier = time of its last shot)
struct U {
  simDt: f32, time: f32, count: u32, hitSpeed: f32,
  castle: vec4<f32>,     // x0, x1, z0, z1 of the structure (soldiers in "fight" face its centre)
  tuning: vec4<f32>,     // walk speed, run speed, run distance, hit radius
  hitEnabled: vec4<u32>, // x = 1 when the particle grid is valid, y = 1 when deaths by debris / falling become ragdolls, z = 1 when arrivals stand (hold) instead of fighting
};

@group(0) @binding(1) var<storage, read_write> soldiers: array<Soldier>;
@group(0) @binding(2) var<storage, read> offsets: array<u32>;
@group(0) @binding(3) var<storage, read> sortedPos: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> sortedVel: array<vec4<f32>>;
@group(0) @binding(5) var<uniform> u: U;
@group(0) @binding(6) var<storage, read> clipFreq: array<f32>;

// Navigation flow field (see crowd/navigation.ts): per grid cell the unit direction of the shortest route to the goal. info.w = cells per side (0 = off).
struct FlowU { info: vec4<f32> };   // x, y = world origin, z = 1 / cell size, w = cells per side
@group(0) @binding(9) var<uniform> flowU: FlowU;
@group(0) @binding(10) var flowTex: texture_2d<f32>;
fn loadFlow(q: vec2<i32>) -> vec2<f32> {
  let n = i32(flowU.info.w);
  return textureLoad(flowTex, clamp(q, vec2<i32>(0), vec2<i32>(n - 1)), 0).xy;
}
fn flowDir(p: vec2<f32>) -> vec2<f32> {
  if (flowU.info.w < 1.0) { return vec2<f32>(0.0); }
  let g = (p - flowU.info.xy) * flowU.info.z - vec2<f32>(0.5);
  let i0 = vec2<i32>(floor(g));
  let f = g - floor(g);
  let a = loadFlow(i0); let b = loadFlow(i0 + vec2<i32>(1, 0)); let c = loadFlow(i0 + vec2<i32>(0, 1)); let d = loadFlow(i0 + vec2<i32>(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

const IDLE = 0u; const WALK = 1u; const RUN = 2u; const ATTACK = 3u; const DIE = 4u;
const FALL_G = 40.0;

fn angleLerp(a: f32, b: f32, t: f32) -> f32 {
  var d = b - a;
  d = d - 6.28318530718 * floor((d + 3.14159265359) / 6.28318530718);
  return a + d * t;
}

/// Is there a solid particle within sqrt(r2) of `probe` that moves faster than sqrt(minSpeed2)?
/// (minSpeed2 = 0 asks "is there any masonry here" = support test.) Water never counts.
fn solidHit(probe: vec3<f32>, r2: f32, minSpeed2: f32) -> vec4<f32> {
  if (params.wrap.x == 0u && !(all(probe >= vec3<f32>(1.0)) && all(probe < vec3<f32>(params.grid.xyz) - vec3<f32>(1.0)))) { return vec4<f32>(0.0); }
  let ci = pointCell(probe);
  beginNeighbours(ci);
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      let runs = neighbourRuns(ci, dy, dz);
      for (var run = 0u; run < 2u; run++) {
        let a = select(runs.x, runs.z, run == 1u);
        let b = select(runs.y, runs.w, run == 1u);
        for (var j = a; j < b; j++) {
          let pj = sortedPos[j];
          if (!isSolidId(bitcast<u32>(pj.w))) { continue; }
          let d = probe - pj.xyz;
          if (dot(d, d) < r2) {
            let v = sortedVel[j].xyz;
            if (dot(v, v) >= minSpeed2) { return vec4<f32>(v, 1.0); }
          }
        }
      }
    }
  }
  return vec4<f32>(0.0);
}
fn solidNear(probe: vec3<f32>, r2: f32, minSpeed2: f32) -> bool { return solidHit(probe, r2, minSpeed2).w > 0.5; }
/// Kill a soldier. With ragdolls enabled it is marked "pending ragdoll" and knocked along `vel` (the debris that hit it).
fn kill(s: ptr<function, Soldier>, vel: vec3<f32>) {
  (*s).state = 2u;
  (*s).clipB = DIE;
  (*s).blend = 0.0;
  (*s).hitTime = u.time;
  (*s).speed = 0.0;
  if (u.hitEnabled.y == 1u) {
    var k = vel * 0.55;
    let l = length(k);
    if (l > 24.0) { k = k * (24.0 / l); }
    (*s).clipA = 100u;
    (*s).tx = k.x; (*s).tz = k.z; (*s).speedMul = k.y + 3.0;
  }
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= u.count) { return; }
  var s = soldiers[i];
  let dt = u.simDt;
  let gy0 = terrainHeight(s.pos.x, s.pos.z);             // ground under the soldier (0 without a terrain)

  if (s.state == 3u) {                                   // preview: only advance the animation
    s.phase += dt * clipFreq[s.clipA];
    soldiers[i] = s;
    return;
  }
  if (s.state == 2u) {                                   // dead: finish the fall (and drop if the floor under it is gone)
    if (s.clipA >= 100u) { return; }                     // ragdoll: crowd_ragdoll.wgsl moves it
    s.blend = min(1.0, s.blend + dt * 2.4);
    if (s.pos.y > gy0 + 0.05 && u.hitEnabled.x == 1u && !solidNear(s.pos + vec3<f32>(0.0, -0.5, 0.0), 1.44, 0.0)) {
      s.speed += FALL_G * dt;                            // while dead, `speed` is the fall speed
      s.pos.y = max(gy0, s.pos.y - s.speed * dt);
    } else {
      s.speed = 0.0;
    }
    soldiers[i] = s;
    return;
  }

  if (u.hitEnabled.x == 1u) {
    // Hit test: a fast solid particle (flying debris) near the body kills the soldier.
    let probe = vec3<f32>(s.pos.x, s.pos.y + 1.9 * s.scale, s.pos.z);
    let hit = solidHit(probe, u.tuning.w * u.tuning.w, u.hitSpeed * u.hitSpeed);
    if (hit.w > 0.5) {
      kill(&s, hit.xyz);
      soldiers[i] = s;
      return;
    }
    // Support test for anyone standing on the structure: no masonry under the feet means they fall.
    if (s.pos.y > gy0 + 0.05 && !solidNear(s.pos + vec3<f32>(0.0, -0.5, 0.0), 1.44, 0.0)) {
      kill(&s, vec3<f32>(0.0));
      soldiers[i] = s;
      return;
    }
  }

  if (s.state == 0u) {
    let to = vec2<f32>(s.tx - s.pos.x, s.tz - s.pos.z);
    let dist = length(to);
    if (dist < 0.5) {
      s.state = select(1u, 4u, u.hitEnabled.z == 1u);
      if (s.state == 4u) { s.hitTime = 0.0; s.speed = 0.0; }
    } else {
      var sp = u.tuning.x;                               // walk
      var clip = WALK;
      if (dist > u.tuning.z) { sp = u.tuning.y; clip = RUN; }
      sp *= s.speedMul;
      var dir = to / dist;
      let fd = flowDir(s.pos.xz);
      let fl = length(fd);
      if (fl > 0.05 && dist > 3.0) { dir = fd / fl; }              // route around obstacles; near the target walk straight to it
      let step = min(dist, sp * dt);
      s.pos.x += dir.x * step;
      s.pos.z += dir.y * step;
      s.heading = angleLerp(s.heading, atan2(dir.x, dir.y), min(1.0, dt * 8.0));
      s.speed = sp;
      s.clipA = clip;
      s.clipB = clip;
      s.blend = 0.0;
      let refSpeed = select(u.tuning.x, u.tuning.y, clip == RUN);
      s.phase += dt * clipFreq[clip] * (sp / refSpeed);
    }
  }
  if (s.state == 1u) {                                   // fight: face the structure and swing
    let c = vec2<f32>((u.castle.x + u.castle.y) * 0.5, (u.castle.z + u.castle.w) * 0.5);
    let to = c - vec2<f32>(s.pos.x, s.pos.z);
    s.heading = angleLerp(s.heading, atan2(to.x, to.y), min(1.0, dt * 6.0));
    s.speed = 0.0;
    s.clipA = ATTACK;
    s.clipB = ATTACK;
    s.blend = 0.0;
    s.phase += dt * clipFreq[ATTACK] * (0.85 + 0.3 * fract(s.speedMul * 7.31));
  }
  if (s.state == 4u) {                                   // hold: stand on the post, loose on command of the gun kernel
    s.speed = 0.0;
    s.blend = 0.0;
    let since = u.time - s.hitTime;
    if (since < 0.9 && s.hitTime > 0.0) {
      s.clipA = ATTACK;
      s.clipB = ATTACK;
      s.phase = since * clipFreq[ATTACK];                // restart the draw-and-release cycle at the shot
    } else {
      s.clipA = IDLE;
      s.clipB = IDLE;
      s.phase += dt * clipFreq[IDLE];
    }
  }
  // stay on the terrain: anyone within 0.6 cells of the ground (not up on the masonry) follows its height
  let gy = terrainHeight(s.pos.x, s.pos.z);
  if (s.pos.y <= gy + 0.6) { s.pos.y = gy; }
  soldiers[i] = s;
}
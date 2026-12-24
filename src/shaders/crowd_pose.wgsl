// Crowd pose evaluation: one thread per soldier computes the world transform of every joint from the animation
// clip tables (procedural oscillator channels, blended between two clips). Nothing is baked or uploaded per frame.
struct Soldier {
  pos: vec3<f32>, heading: f32,
  speed: f32, phase: f32, state: u32, team: u32,
  blend: f32, clipA: u32, clipB: u32, scale: f32,
  tx: f32, tz: f32, speedMul: f32, hitTime: f32,
};
struct Meta { count: u32, joints: u32, pad0: u32, pad1: u32 };

@group(0) @binding(0) var<uniform> poseInfo: Meta;
@group(0) @binding(1) var<storage, read> soldiers: array<Soldier>;
@group(0) @binding(2) var<storage, read> clips: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> skeleton: array<vec4<f32>>;        // xyz = pivot offset, w = parent index
@group(0) @binding(4) var<storage, read_write> jointMats: array<vec4<f32>>;  // 3 rows (vec4) per joint per soldier
@group(0) @binding(5) var<storage, read> keyLut: array<f32>;                  // keyframed channels: [clip][joint][rx ry rz tx ty tz][32 samples over the cycle]

const TAU = 6.28318530718;
const ROWS = 6u;
const MAXJ = 24u;
const KSTEPS = 32u;

var<private> rotJ: array<mat3x3<f32>, 24>;
var<private> posJ: array<vec3<f32>, 24>;

fn rotXYZ(e: vec3<f32>) -> mat3x3<f32> {
  let cx = cos(e.x); let sx = sin(e.x);
  let cy = cos(e.y); let sy = sin(e.y);
  let cz = cos(e.z); let sz = sin(e.z);
  let rx = mat3x3<f32>(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, cx, sx), vec3<f32>(0.0, -sx, cx));
  let ry = mat3x3<f32>(vec3<f32>(cy, 0.0, -sy), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(sy, 0.0, cy));
  let rz = mat3x3<f32>(vec3<f32>(cz, sz, 0.0), vec3<f32>(-sz, cz, 0.0), vec3<f32>(0.0, 0.0, 1.0));
  return rz * ry * rx;
}

struct Chan { rot: vec3<f32>, trans: vec3<f32> };

fn hashU(x: u32) -> f32 {
  var h = x * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  return f32(((h >> 22u) ^ h) & 0xffffffu) / 16777216.0;
}

fn keyAt(clip: u32, j: u32, ch: u32, x: f32) -> f32 {
  let base = ((clip * MAXJ + j) * 6u + ch) * KSTEPS;
  let f = fract(x) * f32(KSTEPS);
  let i0 = u32(f) % KSTEPS;
  let i1 = (i0 + 1u) % KSTEPS;
  return mix(keyLut[base + i0], keyLut[base + i1], fract(f));
}

fn evalChan(clip: u32, j: u32, phase: f32, k: f32) -> Chan {
  let o = (clip * MAXJ + j) * ROWS;
  let rb = clips[o];
  let harm = max(rb.w, 1.0);
  let ra = clips[o + 1u].xyz;
  let rp = clips[o + 2u].xyz;
  let tb = clips[o + 3u].xyz;
  let ta = clips[o + 4u].xyz;
  let tp = clips[o + 5u].xyz;
  var c: Chan;
  c.rot = rb.xyz + ra * k * sin(TAU * (harm * phase + rp));
  c.trans = tb + ta * sin(TAU * (harm * phase + tp));
  // keyframed channels add on (zero where a joint has none)
  let hp = harm * phase;
  c.rot += vec3<f32>(keyAt(clip, j, 0u, hp), keyAt(clip, j, 1u, hp), keyAt(clip, j, 2u, hp));
  c.trans += vec3<f32>(keyAt(clip, j, 3u, hp), keyAt(clip, j, 4u, hp), keyAt(clip, j, 5u, hp));
  return c;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= poseInfo.count) { return; }
  let s = soldiers[i];
  if (s.state == 2u && s.clipA >= 100u) { return; }      // ragdoll: crowd_ragdoll.wgsl writes these bones

  let ch = cos(s.heading); let sh = sin(s.heading);
  // Ry(heading) maps local +Z to (sin h, 0, cos h)
  let rootRot = mat3x3<f32>(vec3<f32>(ch, 0.0, -sh), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(sh, 0.0, ch)) * s.scale;

  // Individuality: every soldier moves a little differently (a stable hash of the soldier index, nothing stored).
  let g1 = hashU(i * 3u + 1u);
  let g2 = hashU(i * 5u + 7u);
  let g3 = hashU(i * 11u + 3u);
  let g4 = hashU(i * 13u + 5u);
  let amp = 0.82 + 0.36 * g1;                   // stride / swing amplitude
  let lean = (g2 - 0.5) * 0.14;                 // posture: leaning forward or back
  let droop = (g3 - 0.5) * 0.16;                // shoulders
  let glance = 0.22 * sin(TAU * (0.31 * s.phase + g4)) + (g3 - 0.5) * 0.35;   // looking about

  for (var j = 0u; j < poseInfo.joints; j++) {
    let sk = skeleton[j];
    let a = evalChan(s.clipA, j, s.phase, amp);
    let b = evalChan(s.clipB, j, s.phase, amp);
    var rot = mix(a.rot, b.rot, s.blend);
    if (s.state != 2u) {                           // the fallen keep their pose
      if (j == 1u) { rot.x += lean; }
      if (j == 2u) { rot.y += glance; rot.x += (g4 - 0.5) * 0.12; }
      if (j == 3u) { rot.z += droop; }
      if (j == 5u) { rot.z -= droop; }
    }
    let tr = mix(a.trans, b.trans, s.blend);
    let local = rotXYZ(rot);
    let off = sk.xyz + tr;
    let parent = i32(sk.w);
    if (parent < 0) {
      rotJ[j] = rootRot * local;
      posJ[j] = rootRot * off + s.pos;
    } else {
      let p = u32(parent);
      rotJ[j] = rotJ[p] * local;
      posJ[j] = rotJ[p] * off + posJ[p];
    }
    let R = rotJ[j];
    let P = posJ[j];
    let base = (i * poseInfo.joints + j) * 3u;
    // rows of the 3x4 affine matrix (mat3 is column-major: R[c][r])
    jointMats[base] = vec4<f32>(R[0][0], R[1][0], R[2][0], P.x);
    jointMats[base + 1u] = vec4<f32>(R[0][1], R[1][1], R[2][1], P.y);
    jointMats[base + 2u] = vec4<f32>(R[0][2], R[1][2], R[2][2], P.z);
  }
}

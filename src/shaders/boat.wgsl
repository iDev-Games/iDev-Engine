// Procedural boat: a signed-distance field, no mesh or file needed.
// One definition is shared by the physics (collision push-out) and the renderer (ray-marching).
//
// Pose: position `pos` (deck-centre), heading `yaw` about +Y, forward = (cos yaw, 0, -sin yaw).
// dim: x = half length, y = half beam, z = hull depth below deck, w = cabin height above deck.
// Local frame: +x bow, +y up, deck at y = 0.

fn boatToLocal(p: vec3<f32>, pos: vec3<f32>, yaw: f32) -> vec3<f32> {
  let d = p - pos;
  let cs = cos(yaw);
  let sn = sin(yaw);
  return vec3<f32>(cs * d.x - sn * d.z, d.y, sn * d.x + cs * d.z);
}

fn boatToWorldDir(v: vec3<f32>, yaw: f32) -> vec3<f32> {
  let cs = cos(yaw);
  let sn = sin(yaw);
  return vec3<f32>(cs * v.x + sn * v.z, v.y, -sn * v.x + cs * v.z);
}

// Returns (distance, material). material: 0 hull, 1 deck, 2 cabin.
fn boatSdfLocal(q: vec3<f32>, dim: vec4<f32>) -> vec2<f32> {
  let a = dim.x;
  let c = dim.y;
  let D = dim.z;
  let h = dim.w;

  // Hull: half-ellipsoid below the deck, beam narrowing towards the bow.
  let t = clamp(q.x / a, -1.0, 1.0);
  let beam = c * (1.0 - 0.62 * smoothstep(-0.1, 1.0, t));
  let r = vec3<f32>(a, D, beam);
  let k0 = length(q / r);
  let k1 = length(q / (r * r));
  var hull = k0 * (k0 - 1.0) / max(k1, 1e-4);   // first-order ellipsoid distance estimate
  hull = max(hull, q.y);                         // cut flat at the deck

  // Cabin: box on the deck, set back from the bow.
  let cp = q - vec3<f32>(-0.25 * a, 0.5 * h, 0.0);
  let cb = abs(cp) - vec3<f32>(0.30 * a, 0.5 * h, 0.55 * c);
  let cabin = length(max(cb, vec3<f32>(0.0))) + min(max(cb.x, max(cb.y, cb.z)), 0.0);

  if (cabin < hull) { return vec2<f32>(cabin, 2.0); }
  var mat = 0.0;
  if (q.y > -0.25) { mat = 1.0; }
  return vec2<f32>(hull, mat);
}

fn boatSdf(p: vec3<f32>, pos: vec3<f32>, yaw: f32, dim: vec4<f32>) -> f32 {
  return boatSdfLocal(boatToLocal(p, pos, yaw), dim).x;
}

fn boatBoundRadius(dim: vec4<f32>) -> f32 {
  return dim.x + dim.z + dim.w;
}

fn boatNormal(p: vec3<f32>, pos: vec3<f32>, yaw: f32, dim: vec4<f32>) -> vec3<f32> {
  let e = 0.08;
  let n = vec3<f32>(
    boatSdf(p + vec3<f32>(e, 0.0, 0.0), pos, yaw, dim) - boatSdf(p - vec3<f32>(e, 0.0, 0.0), pos, yaw, dim),
    boatSdf(p + vec3<f32>(0.0, e, 0.0), pos, yaw, dim) - boatSdf(p - vec3<f32>(0.0, e, 0.0), pos, yaw, dim),
    boatSdf(p + vec3<f32>(0.0, 0.0, e), pos, yaw, dim) - boatSdf(p - vec3<f32>(0.0, 0.0, e), pos, yaw, dim),
  );
  return normalize(n + vec3<f32>(1e-6));
}

// Collision: if particle `p` (radius `margin`) is inside the boat, move it out along the gradient.
// Returns the corrected position (unchanged when outside or when dim.x <= 0, i.e. no boat).
override BOAT_ENABLED: bool = true;   // false compiles the collision out (profiling / no-boat builds)

fn boatPushOut(p: vec3<f32>, pos: vec3<f32>, yaw: f32, dim: vec4<f32>, margin: f32) -> vec3<f32> {
  if (!BOAT_ENABLED || dim.x <= 0.0) { return p; }
  let off = p - pos;
  let br = boatBoundRadius(dim) + margin;
  if (dot(off, off) > br * br) { return p; }
  let s = boatSdf(p, pos, yaw, dim) - margin;
  if (s >= 0.0) { return p; }
  return p - boatNormal(p, pos, yaw, dim) * s;
}

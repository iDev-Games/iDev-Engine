import { Group, type Object3D, type Scene } from '../render/sceneMesh';
import { qaxis, qmul, type Q, type V3 } from '../physics/articulated';

/**
 * The first-person weapon (a "viewmodel"): a Group in the scene's OVERLAY (drawn last with a cleared depth buffer, so it never pokes into a wall), kept in front of the camera with
 * walking bob, look sway, recoil, aiming down the sights and a lowered sprint pose.
 *
 * ```ts
 * const vm = new Viewmodel(engine.scene, rifle.body);     // the model's origin is the grip, the barrel points down +Z (see lowPolyRifle)
 * engine.onFrame((dt) => vm.update(dt, { eye: [fps.x, fps.eyeY, fps.z], yaw: fps.yaw, pitch: fps.pitch, speed }));
 * onFire: vm.fire();      right mouse: vm.aiming = true;      shift: vm.sprinting = true
 * ```
 * Hands and arms are part of what you pass in (a `Group` of the weapon and two arm meshes, e.g. `lowPolyPerson` arms posed with `solveTwoBone` onto the weapon's sockets).
 * The overlay uses the normal camera, so the weapon must be farther than the camera's near plane (0.25 cells in first person): the default offsets keep it 0.7 cells ahead.
 * @experimental
 */
export interface ViewState {
  /** The eye, world. */
  eye: V3;
  yaw: number;
  pitch: number;
  /** Horizontal speed in cells / s (drives the bob). */
  speed?: number;
  /** Roll of the view in radians (`fps.lean * fps.leanRoll`): the weapon tilts with the head. */
  roll?: number;
  /** Feet on the ground (no bob in the air). Default true. */
  grounded?: boolean;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export class Viewmodel {
  /** Put the weapon (and hands) inside this group; its origin is the grip and +Z is forward. */
  readonly root = new Group();
  /** Hold position relative to the eye in cells: right (screen right), up (negative = down), forward. */
  offset: V3 = [0.3, -0.32, 0.75];
  /** The same while aiming down the sights: put the rear sight on the eye line (for `lowPolyRifle` the default does); keep EVERY part of the weapon farther than the camera's near plane (0.25 cells in first person, so the grip at least 0.25 + the stock's length ahead of the eye): a part cut by the near plane shows its inside, and a hollow box looks see-through. */
  aimOffset: V3 = [0, -0.285, 1.0];
  /** Sprint pose: lowered and turned. */
  sprintOffset: V3 = [0.2, -0.5, 0.65];
  /** How much the sprint pose TURNS the weapon (1 = the weapon tilts and swings 30 degrees, 0 = it only lowers: hands without a weapon). */
  sprintTurn = 1;
  /** Bob size (cells) at a run; 0 turns it off. */
  bob = 0.03;
  /** BREATHING: how strongly the held weapon and the hands rise and fall with the chest while you stand still (1 = about 1 cm up and down and a third of a degree of tilt, every 4 s, 0 = off). It fades out while you move and is much weaker while aiming. */
  breath = 1;
  /** How far the weapon lags behind a turn (0 = glued to the camera). */
  sway = 1;
  /** Recoil: backwards (cells) and upwards (radians) per unit of `fire(kick)`. */
  kickBack = 0.09; kickUp = 0.05;
  /** Random sideways kick per shot (radians). `random` is yours to make it deterministic (`engine.random`). */
  kickSide = 0.012;
  random: () => number = Math.random;
  aiming = false;
  sprinting = false;
  /** 0..1 how far into the aim and sprint poses it is (smoothed). */
  aimT = 0; sprintT = 0;
  private phase = 0; private breathT = 0; private breathK = 1;
  private kick = 0; private kickV = 0; private side = 0;
  private swayYaw = 0; private swayPitch = 0;
  private lastYaw: number | null = null; private lastPitch = 0;

  constructor(readonly scene: Scene, weapon?: Object3D) {
    if (weapon) this.root.add(weapon);
    scene.addOverlay(this.root);
  }

  /** The muzzle in the weapon's own frame (cells: right, up, forward from the grip): `MARKSMAN_MUZZLE` for the Marksman. */
  muzzle: V3 = [0, 0.2, 1.5];
  /** Where the muzzle is in the world right now and which way it points: put a muzzle flash, a tracer or an ejected casing there, not at the middle of the screen. */
  muzzleWorld(): { position: V3; forward: V3 } {
    this.root.updateWorldMatrix();
    const m = this.root.worldMatrix, p = this.muzzle, fl = Math.hypot(m[8], m[9], m[10]) || 1;
    return { position: [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]], forward: [m[8] / fl, m[9] / fl, m[10] / fl] };
  }

  /** One shot: a kick back and up that settles by itself. */
  fire(kick = 1) { this.kickV += kick * 54; this.side += (this.random() - 0.5) * 2 * this.kickSide * kick; }

  /** Show or hide the weapon (a reload animation, driving a car). */
  set visible(v: boolean) { this.root.visible = v; }
  get visible() { return this.root.visible; }

  /** Take the weapon out of the scene (it stays alive; `scene.addOverlay(vm.root)` puts it back). */
  dispose() { this.scene.removeOverlay(this.root); }

  /** Once a frame: place the weapon from the eye and the look direction. */
  update(dt: number, v: ViewState) {
    dt = Math.min(Math.max(dt, 0), 0.1);
    const k = (rate: number) => 1 - Math.exp(-rate * dt);
    this.aimT = lerp(this.aimT, this.aiming ? 1 : 0, k(14));
    this.sprintT = lerp(this.sprintT, this.sprinting && !this.aiming ? 1 : 0, k(9));
    // recoil: a critically damped spring (omega 20): a shot gives it a push of 54, it peaks near 1 after about 0.05 s and settles in half a second
    for (let n = Math.ceil(dt / 0.006), h = dt / n; n > 0; n--) { this.kickV += (-this.kick * 400 - this.kickV * 40) * h; this.kick += this.kickV * h; }   // sub-steps: a slow frame must not blow the spring up
    this.side *= Math.exp(-9 * dt);
    // look sway: how much the view turned since the last frame, smoothed back to zero
    if (this.lastYaw !== null) {
      let dy = v.yaw - this.lastYaw; if (dy > Math.PI) dy -= 2 * Math.PI; else if (dy < -Math.PI) dy += 2 * Math.PI;
      this.swayYaw = Math.max(-0.12, Math.min(0.12, this.swayYaw - dy * 0.6 * this.sway));
      this.swayPitch = Math.max(-0.1, Math.min(0.1, this.swayPitch - (v.pitch - this.lastPitch) * 0.6 * this.sway));
    }
    this.lastYaw = v.yaw; this.lastPitch = v.pitch;
    this.swayYaw *= Math.exp(-9 * dt); this.swayPitch *= Math.exp(-9 * dt);
    const speed = (v.grounded === false ? 0 : v.speed ?? 0);
    this.phase += speed * dt * 0.62;
    const run = Math.min(1, speed / 12), still = 1 - this.aimT * 0.8;
    // breathing: a slow rise and fall (a sine of about 4 s with a softer fall than rise), faded out by walking, much weaker on the sights; the arms are children of this node, so hands and weapon breathe together
    this.breathK = lerp(this.breathK, Math.max(0, 1 - speed / 3) * (1 - this.aimT * 0.75) * (1 - this.sprintT), k(5));
    this.breathT += dt * 1.55;
    const bw = (Math.sin(this.breathT) + 0.25 * Math.sin(2 * this.breathT - 0.6)) * this.breath * this.breathK;
    const bx = Math.sin(this.phase) * this.bob * run * still, by = -Math.abs(Math.cos(this.phase)) * this.bob * 0.8 * run * still;
    // the hold point: normal -> aim, then toward the sprint pose
    const o: V3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) o[i] = lerp(lerp(this.offset[i], this.aimOffset[i], this.aimT), this.sprintOffset[i], this.sprintT);
    // look sway moves and turns the weapon: nearly off while aiming, or turning the view pulls the sights off the line
    const sw = 1 - this.aimT * 0.95, swayYaw = this.swayYaw * sw, swayPitch = this.swayPitch * sw;
    o[0] += bx + swayYaw * 0.35; o[1] += by + swayPitch * 0.3 + bw * 0.02; o[2] -= this.kick * this.kickBack + bw * 0.006;
    // camera basis from yaw / pitch (forward = sin y cos p, sin p, cos y cos p)
    const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), cp = Math.cos(v.pitch), sp = Math.sin(v.pitch);
    const f: V3 = [sy * cp, sp, cy * cp], r: V3 = [-cy, 0, sy], u: V3 = [-sy * sp, cp, -cy * sp];
    // the camera rolls about the EYE when leaning, so the hold point rolls with it (right and up tilt about the view axis); only turning the weapon about its own grip would pull the sights off the line
    const rc = Math.cos(v.roll ?? 0), rs = Math.sin(v.roll ?? 0);
    const rr: V3 = [r[0] * rc - u[0] * rs, r[1] * rc - u[1] * rs, r[2] * rc - u[2] * rs], uu: V3 = [u[0] * rc + r[0] * rs, u[1] * rc + r[1] * rs, u[2] * rc + r[2] * rs];
    this.root.position = [v.eye[0] + rr[0] * o[0] + uu[0] * o[1] + f[0] * o[2], v.eye[1] + rr[1] * o[0] + uu[1] * o[1] + f[1] * o[2], v.eye[2] + rr[2] * o[0] + uu[2] * o[1] + f[2] * o[2]];
    // orientation: the camera's, plus muzzle climb, sprint tilt and sway
    const local = qmul(qaxis([1, 0, 0], bw * 0.006 + this.kick * this.kickUp * (1 - this.aimT * 0.5) + this.sprintT * 0.45 * this.sprintTurn + swayPitch * 0.5), qmul(qaxis([0, 1, 0], this.side + swayYaw * 0.6 + this.sprintT * 0.5 * this.sprintTurn), qaxis([0, 0, 1], this.sprintT * 0.25 * this.sprintTurn)));
    const cam: Q = qmul(qaxis([0, 1, 0], v.yaw), qmul(qaxis([1, 0, 0], -v.pitch), qaxis([0, 0, 1], v.roll ?? 0)));
    this.root.quaternion = qmul(cam, local);
  }
}

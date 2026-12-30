import type { OrbitCamera } from '../render/camera';

type V3 = [number, number, number];

export interface FollowCameraOptions {
  /** Cells behind the target (default 14). */
  distance?: number;
  /** The point looked at, cells above the target's position (default 2.5: a person's chest). */
  height?: number;
  /** Start angle above the horizon, radians (default 0.3). */
  pitch?: number;
  minPitch?: number;
  maxPitch?: number;
  /** How quickly it catches up, 1/s (default 10). */
  stiffness?: number;
  /** Seconds without look input after which it swings round behind the target's heading (default 2; 0 = never). */
  recentre?: number;
  /** Is this point inside something solid? The camera pulls in instead of going through it (`(x, y, z) => grid.get(x, y, z)`, `y < terrain.heightAt(x, z)`). */
  blocked?: (x: number, y: number, z: number) => boolean;
  /** Vertical field of view in RADIANS (default the camera's). */
  fov?: number;
}

/**
 * A third-person camera that follows a target, turns with `look` input, settles behind the way the target faces and does not go through walls.
 *
 * ```ts
 * const follow = new FollowCamera(engine.camera, { blocked: (x, y, z) => y < terrain.heightAt(x, z) });
 * engine.onFrame((dt) => {
 *   const l = engine.input.lookDelta(dt), m = engine.input.consumeLook();
 *   follow.look(l.x + m.x * 0.0025, l.y + m.y * 0.0025);
 *   follow.update(dt, player.position, player.heading);
 *   // walk relative to the view: forward = follow.forward, right = follow.right
 * });
 * ```
 * @experimental
 */
export class FollowCamera {
  /** 0 looks along +Z (the engine's convention). */
  yaw = 0;
  pitch: number;
  distance: number;
  height: number;
  private idle = 1e9;
  private focus: V3 | null = null;
  private dist: number;

  constructor(private camera: OrbitCamera, private o: FollowCameraOptions = {}) {
    this.distance = this.dist = o.distance ?? 14;
    this.height = o.height ?? 2.5;
    this.pitch = o.pitch ?? 0.3;
  }

  /** Turn by these radians (x: right positive, y: down positive, as `input.lookDelta` gives). */
  look(x: number, y: number): void {
    if (Math.abs(x) + Math.abs(y) < 1e-5) return;
    this.yaw -= x;
    this.pitch = Math.max(this.o.minPitch ?? -0.4, Math.min(this.o.maxPitch ?? 1.3, this.pitch + y));
    this.idle = 0;
  }

  /** The way the view faces on the ground (for walking relative to the camera). */
  get forward(): [number, number] { return [Math.sin(this.yaw), Math.cos(this.yaw)]; }
  /** The right-hand side of the view on the ground. */
  get right(): [number, number] { return [-Math.cos(this.yaw), Math.sin(this.yaw)]; }

  /** Jump straight to the target next update (a teleport, a new level). */
  snap(): void { this.focus = null; this.dist = this.distance; }

  /** Call every frame with the target's position (its feet) and, to have the camera settle behind it, its heading (radians, 0 = +Z). */
  update(dt: number, target: V3, heading?: number): void {
    const k = 1 - Math.exp(-(this.o.stiffness ?? 10) * dt), want: V3 = [target[0], target[1] + this.height, target[2]];
    if (!this.focus || Math.hypot(want[0] - this.focus[0], want[1] - this.focus[1], want[2] - this.focus[2]) > 40) this.focus = want;
    else for (let a = 0; a < 3; a++) this.focus[a] += (want[a] - this.focus[a]) * k;
    this.idle += dt;
    const after = this.o.recentre ?? 2;
    if (heading !== undefined && after > 0 && this.idle > after) {
      const d = Math.atan2(Math.sin(heading - this.yaw), Math.cos(heading - this.yaw));
      if (Math.abs(d) < 2.6) this.yaw += d * (1 - Math.exp(-1.8 * dt));       // walking TOWARDS the camera does not swing it round
    }
    const cp = Math.cos(this.pitch), back: V3 = [-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp];
    let free = this.distance;
    if (this.o.blocked) for (let s = 0.5; s <= this.distance; s += 0.5) {
      if (this.o.blocked(this.focus[0] + back[0] * s, this.focus[1] + back[1] * s, this.focus[2] + back[2] * s)) { free = Math.max(1, s - 0.8); break; }
    }
    // in at once (never show the inside of a wall), out gently
    this.dist = free < this.dist ? free : this.dist + (free - this.dist) * (1 - Math.exp(-4 * dt));
    const eye: V3 = [this.focus[0] + back[0] * this.dist, this.focus[1] + back[1] * this.dist, this.focus[2] + back[2] * this.dist];
    this.camera.override = { eye, target: [...this.focus] as V3, fov: this.o.fov, near: 0.25 };
  }

  /** Give the camera back to the orbit controls. */
  release(): void { this.camera.override = null; }
}

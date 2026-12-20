import type { OrbitCamera } from '../render/camera';

/**
 * First-person controller: WASD / arrows to walk, Shift to run, mouse to look (click the canvas to capture the mouse; Esc releases
 * it), Q / E or the arrow keys also turn, which keeps it usable without a mouse. Walks on flat ground and slides around obstacles
 * given by `collide` (return the corrected position).
 */
export class FpsController {
  x = 0;
  z = 0;
  yaw = 0;
  pitch = 0;
  eyeHeight = 3.4;      // cells (0.5 m): a 1.7 m person
  /** Height of the floor under a point (cells). Set it (e.g. `playerCollider.ground`) to walk over rubble and stairs; default flat ground at 0. */
  ground: ((x: number, z: number) => number) | null = null;
  /** Where the eyes are right now (floor + eyeHeight, smoothed). Used by `ray()`. */
  eyeY = 3.4;
  private floorY = 0;
  walk = 7;             // cells / s
  run = 15;
  clicks: (() => void)[] = [];
  private keys = new Set<string>();
  private bob = 0;

  constructor(canvas: HTMLCanvasElement, private camera: OrbitCamera, private collide: (x: number, z: number) => [number, number]) {
    camera.inputEnabled = false;
    window.addEventListener('keydown', (e) => this.keys.add(e.key.toLowerCase()));
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    canvas.addEventListener('click', () => {
      if (document.pointerLockElement !== canvas) void canvas.requestPointerLock?.();
    });
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 0 && document.pointerLockElement === canvas) this.clicks.forEach((f) => f());
    });
    window.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== canvas) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - e.movementY * 0.0022));
    });
  }

  /** Forward and right unit vectors on the ground plane. Yaw 0 looks along +Z, where the camera's RIGHT-hand side is -X (checked against the camera in smoke.mjs). */
  get forward(): [number, number] { return [Math.sin(this.yaw), Math.cos(this.yaw)]; }
  get right(): [number, number] { return [-Math.cos(this.yaw), Math.sin(this.yaw)]; }

  update(dt: number) {
    const k = this.keys;
    if (k.has('arrowleft') || k.has('q')) this.yaw += 1.8 * dt;
    if (k.has('arrowright') || k.has('e')) this.yaw -= 1.8 * dt;
    if (k.has('pageup')) this.pitch = Math.min(1.45, this.pitch + 1.2 * dt);
    if (k.has('pagedown')) this.pitch = Math.max(-1.45, this.pitch - 1.2 * dt);
    let mx = 0, mz = 0;
    if (k.has('w') || k.has('arrowup')) mz += 1;
    if (k.has('s') || k.has('arrowdown')) mz -= 1;
    if (k.has('d')) mx += 1;
    if (k.has('a')) mx -= 1;
    const moving = mx !== 0 || mz !== 0;
    if (moving) {
      const l = Math.hypot(mx, mz);
      const sp = (k.has('shift') ? this.run : this.walk) * dt / l;
      const f = this.forward, r = this.right;
      const nx = this.x + (f[0] * mz + r[0] * mx) * sp;
      const nz = this.z + (f[1] * mz + r[1] * mx) * sp;
      [this.x, this.z] = this.collide(nx, nz);
      this.bob += dt * (k.has('shift') ? 11 : 7.5);
    }
    const want = this.ground ? this.ground(this.x, this.z) : 0;
    this.floorY += (want - this.floorY) * Math.min(1, dt * 14);   // smooth steps up and down
    this.eyeY = this.floorY + this.eyeHeight;
    const y = this.eyeY + (moving ? Math.sin(this.bob) * 0.1 : 0);
    const cp = Math.cos(this.pitch);
    const dir: [number, number, number] = [Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp];
    const eye: [number, number, number] = [this.x, y, this.z];
    this.camera.override = { eye, target: [eye[0] + dir[0] * 10, eye[1] + dir[1] * 10, eye[2] + dir[2] * 10], fov: (72 * Math.PI) / 180, near: 0.25 };
  }

  /** World-space ray of the crosshair. */
  ray(): { origin: [number, number, number]; dir: [number, number, number] } {
    const cp = Math.cos(this.pitch);
    return { origin: [this.x, this.eyeY, this.z], dir: [Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp] };
  }
}
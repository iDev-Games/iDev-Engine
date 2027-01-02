import type { OrbitCamera } from '../render/camera';

export interface FpsOptions {
  /** Start active (default true: grabs the camera and captures the mouse on click). With false the controller does nothing until `enable()`. */
  enabled?: boolean;
}

/**
 * First-person controller: WASD / arrows to walk, Shift to run, Space to jump, C (hold) to crouch, mouse to look (click the canvas to
 * capture the mouse; Esc releases it), the arrow keys also turn (Q / E too with `qeTurn = true`), which keeps it usable without a mouse. Walks on flat ground
 * or on whatever `ground` returns, and slides around obstacles given by `collide` (return the corrected position).
 *
 * Jumping and crouching are vertical only: the eye rises with a ballistic jump (`jumpSpeed`, `gravity`) and drops to `crouchEyeHeight`
 * while C is held (slower, no running). Walking off a ledge higher than 0.6 cells turns the drop into a fall instead of a smooth step.
 */
export class FpsController {
  x = 0;
  z = 0;
  yaw = 0;
  pitch = 0;
  /** Q and E turn the view (default false: E opens doors and picks things up, and must not also turn you; the arrow keys always turn). */
  qeTurn = false;
  /**
   * Lean round corners: while `canLean` is true Q leans left and E leans right (the eye moves sideways by `leanDistance` cells, kept out of walls by `collide`, and the view rolls by `leanRoll`
   * radians). Default false, because E usually means "use": a game turns it on while aiming (`fps.canLean = vm.aiming`). `lean` is the smoothed amount, -1..1.
   */
  canLean = false;
  lean = 0;
  leanDistance = 0.9;
  leanRoll = 0.16;
  /** Where the eye is on the ground plane (the leaned position; equals x, z when not leaning). */
  eyeX = 0; eyeZ = 0;
  /** Vertical field of view in RADIANS like every other camera (default 72 degrees). Aiming zoom: `fps.fov = (72 - 20 * viewmodel.aimT) * Math.PI / 180`. */
  fov = (72 * Math.PI) / 180;
  private warnedFov = false;
  /** No field of view exceeds pi radians, so a larger number is degrees from before 0.11: convert it and say so. */
  private fovRadians(): number {
    if (this.fov <= Math.PI) return this.fov;
    if (!this.warnedFov) { this.warnedFov = true; console.warn(`idev-engine: FpsController.fov is in radians since 0.11; ${this.fov} looks like degrees.`); }
    return (this.fov * Math.PI) / 180;
  }
  eyeHeight = 3.4;      // cells (0.5 m): a 1.7 m person
  /** Eye height while crouching (cells). */
  crouchEyeHeight = 2.0;
  /** Height of the floor under a point (cells). Set it (e.g. `playerCollider.ground` or `terrain.ground`) to walk over rubble, stairs and hills; default flat ground at 0. */
  ground: ((x: number, z: number) => number) | null = null;
  /** Height of the feet now (the floor under you plus any jump): what a building needs to know which storey you are on. */
  get feetY(): number { return this.floorY + this.air; }
  /** Where the eyes are right now (floor + eye height + jump, smoothed). Used by `ray()`. */
  eyeY = 3.4;
  private floorY = 0;
  walk = 7;             // cells / s
  run = 15;
  /** Speed while crouching (cells / s). */
  crouchWalk = 3.5;
  /** Upward speed of a jump (cells / s). 9.5 with gravity 38 is a jump about 1.2 cells (0.6 m) high. */
  jumpSpeed = 9.5;
  /** Downward acceleration while airborne (cells / s^2). */
  gravity = 38;
  /** Height above the floor (cells): 0 when standing on the ground. */
  air = 0;
  /** Vertical speed while airborne (cells / s). */
  vy = 0;
  /**
   * A physics character (`CharacterController`): when set, it does the walking (collisions with bodies and terrain, steps, slopes, jumping,
   * moving platforms) instead of this controller's own simple movement; `collide` and `ground` are then ignored.
   */
  character: { position: [number, number, number]; grounded: boolean; move(wishX: number, wishZ: number, dt: number, jump?: boolean): void } | null = null;
  clicks: (() => void)[] = [];
  /** Optional shared input (`engine.input`): adds gamepad and on-screen touch control (left stick walks, right pad / stick looks, jump, crouch, sprint) to the keyboard and mouse. */
  input: import('../input/input').Input | null = null;
  private keys = new Set<string>();
  private bob = 0;
  private crouchT = 0;            // 0 standing .. 1 fully crouched (smoothed)
  private active: boolean;
  private abort = new AbortController();

  constructor(private canvas: HTMLCanvasElement, private camera: OrbitCamera, private collide: (x: number, z: number) => [number, number], opts: FpsOptions = {}) {
    this.active = opts.enabled !== false;
    if (this.active) camera.inputEnabled = false;
    const sig = { signal: this.abort.signal };
    // Raw mouse input: the browser's pointer acceleration and (on some systems) a glitch that delivers one enormous bogus movement right after the lock or at random
    // are both avoided by asking for unadjusted movement; browsers that do not know the option get the plain lock. This wraps the canvas's own method, so a demo that
    // calls canvas.requestPointerLock() itself gets it too.
    const plainLock = canvas.requestPointerLock?.bind(canvas);
    if (plainLock) {
      canvas.requestPointerLock = ((opts?: PointerLockOptions) => {
        try {
          const p = (plainLock as (o?: PointerLockOptions) => unknown)({ unadjustedMovement: true, ...opts });
          if (p && typeof (p as Promise<void>).catch === 'function') return (p as Promise<void>).catch(() => plainLock());
          return p as Promise<void>;
        } catch { return plainLock(opts) as unknown as Promise<void>; }
      }) as typeof canvas.requestPointerLock;
    }
    window.addEventListener('keydown', (e) => {
      if (!this.active) return;
      const k = e.key.toLowerCase();
      if (k === ' ' && document.pointerLockElement === canvas) e.preventDefault();        // no page scroll while playing
      this.keys.add(k);
    }, sig);
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()), sig);
    window.addEventListener('blur', () => this.keys.clear(), sig);
    canvas.addEventListener('click', () => {
      if (this.active && document.pointerLockElement !== canvas) void canvas.requestPointerLock?.();
    }, sig);
    // `mousedown`, not `pointerdown`: a left click while the right button is held (aiming down the sights) sends no pointerdown, only a pointermove
    canvas.addEventListener('mousedown', (e) => {
      if (this.active && e.button === 0 && document.pointerLockElement === canvas) this.clicks.forEach((f) => f());
    }, sig);
    let settle = 0;                                    // the first mouse events after a lock are untrusted
    document.addEventListener('pointerlockchange', () => { settle = 3; }, sig);
    window.addEventListener('mousemove', (e) => {
      if (!this.active || document.pointerLockElement !== canvas) return;
      if (settle > 0) { settle--; return; }
      if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;     // a spike no hand makes in one event: drop it (the 'random jump of rotation')
      this.yaw -= e.movementX * 0.0022;
      this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - e.movementY * 0.0022));
    }, sig);
  }

  /** True while the controller owns the camera. */
  get enabled(): boolean { return this.active; }
  /** True while C is held (or the eye is still sinking / rising). */
  get crouching(): boolean { return this.crouchT > 0.5; }
  /** True when standing on the floor (not jumping or falling). */
  get grounded(): boolean { return this.air <= 0.02; }

  /** Take over the camera (first person). Call `canvas.requestPointerLock()` from a click or key handler to capture the mouse. */
  enable() {
    this.active = true;
    this.camera.inputEnabled = false;
    this.air = 0; this.vy = 0;
    this.floorY = this.ground ? this.ground(this.x, this.z) : 0;
  }

  /** Give the camera back to the orbit controls and release the mouse. */
  disable() {
    this.active = false;
    this.keys.clear();
    this.camera.override = null;
    this.camera.inputEnabled = true;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  /** Remove every event listener this controller added (call before discarding it). */
  dispose() { this.disable(); this.abort.abort(); }

  /** Forward and right unit vectors on the ground plane. Yaw 0 looks along +Z, where the camera's RIGHT-hand side is -X (checked against the camera in smoke.mjs). */
  get forward(): [number, number] { return [Math.sin(this.yaw), Math.cos(this.yaw)]; }
  get right(): [number, number] { return [-Math.cos(this.yaw), Math.sin(this.yaw)]; }

  update(dt: number) {
    if (!this.active) return;
    dt = Math.min(dt, 0.1);
    const k = this.keys;
    const inp = this.input;
    if (inp) { const l = inp.lookDelta(dt); this.yaw -= l.x; this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - l.y)); }
    if (k.has('arrowleft') || (this.qeTurn && k.has('q'))) this.yaw += 1.8 * dt;
    if (k.has('arrowright') || (this.qeTurn && k.has('e'))) this.yaw -= 1.8 * dt;
    this.lean += (((this.canLean ? (k.has('e') ? 1 : 0) - (k.has('q') ? 1 : 0) : 0) - this.lean)) * Math.min(1, dt * 10);
    if (k.has('pageup')) this.pitch = Math.min(1.45, this.pitch + 1.2 * dt);
    if (k.has('pagedown')) this.pitch = Math.max(-1.45, this.pitch - 1.2 * dt);
    // crouch: hold C; the eye eases down / up
    this.crouchT += (((k.has('c') || inp?.down('crouch')) ? 1 : 0) - this.crouchT) * Math.min(1, dt * 12);
    const crouched = this.crouchT > 0.5;
    let mx = 0, mz = 0;
    if (k.has('w') || k.has('arrowup')) mz += 1;
    if (k.has('s') || k.has('arrowdown')) mz -= 1;
    if (k.has('d')) mx += 1;
    if (k.has('a')) mx -= 1;
    if (inp && mx === 0 && mz === 0) { mx = inp.axis('move.x'); mz = inp.axis('move.y'); }   // analog: a half-tilted stick walks at half speed
    const moving = Math.abs(mx) > 0.05 || Math.abs(mz) > 0.05;
    const running = (k.has('shift') || !!inp?.down('sprint')) && !crouched;
    if (this.character) {
      const ch = this.character;
      const f = this.forward, r = this.right, l = moving ? Math.max(1, Math.hypot(mx, mz)) : 1;
      const sp = crouched ? this.crouchWalk : running ? this.run : this.walk;
      ch.move((f[0] * mz + r[0] * mx) / l * sp * (moving ? 1 : 0), (f[1] * mz + r[1] * mx) / l * sp * (moving ? 1 : 0), dt, (k.has(' ') || !!inp?.down('jump')));
      this.x = ch.position[0]; this.z = ch.position[2];
      this.floorY += (ch.position[1] - this.floorY) * Math.min(1, dt * 18);        // smooth the camera over steps
      this.air = 0; this.vy = 0;
      if (moving && ch.grounded) this.bob += dt * (crouched ? 5 : running ? 11 : 7.5);
      const eyeC = this.eyeHeight + (this.crouchEyeHeight - this.eyeHeight) * this.crouchT;
      this.eyeY = this.floorY + eyeC;
      const yc = this.eyeY + (moving && ch.grounded ? Math.sin(this.bob) * 0.1 : 0);
      const cpc = Math.cos(this.pitch);
      const dirc: [number, number, number] = [Math.sin(this.yaw) * cpc, Math.sin(this.pitch), Math.cos(this.yaw) * cpc];
      const [lx, lz] = this.leaned();
      const eyec: [number, number, number] = [lx, yc, lz];
      this.camera.override = { eye: eyec, target: [eyec[0] + dirc[0] * 10, eyec[1] + dirc[1] * 10, eyec[2] + dirc[2] * 10], fov: this.fovRadians(), near: 0.25, roll: this.lean * this.leanRoll };
      return;
    }
    if (moving) {
      const l = Math.max(1, Math.hypot(mx, mz));
      const sp = (crouched ? this.crouchWalk : running ? this.run : this.walk) * dt / l;
      const f = this.forward, r = this.right;
      const nx = this.x + (f[0] * mz + r[0] * mx) * sp;
      const nz = this.z + (f[1] * mz + r[1] * mx) * sp;
      [this.x, this.z] = this.collide(nx, nz);
      if (this.grounded) this.bob += dt * (crouched ? 5 : running ? 11 : 7.5);
    }
    // floor under the feet: smooth small steps; a drop of more than 0.6 cells becomes a fall
    const want = this.ground ? this.ground(this.x, this.z) : 0;
    const drop = this.floorY - want;
    if (drop > 0.6) { this.air += drop; this.floorY = want; }
    else this.floorY += (want - this.floorY) * Math.min(1, dt * 14);
    // jump and gravity
    if ((k.has(' ') || !!inp?.down('jump')) && this.grounded) { this.vy = this.jumpSpeed; this.air = 0.03; }
    if (this.air > 0.02 || this.vy > 0) {
      this.vy -= this.gravity * dt;
      this.air += this.vy * dt;
      if (this.air <= 0) { this.air = 0; this.vy = 0; }
    }
    const eyeNow = this.eyeHeight + (this.crouchEyeHeight - this.eyeHeight) * this.crouchT;
    this.eyeY = this.floorY + this.air + eyeNow;
    const y = this.eyeY + (moving && this.grounded ? Math.sin(this.bob) * 0.1 : 0);
    const cp = Math.cos(this.pitch);
    const dir: [number, number, number] = [Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp];
    const [lx, lz] = this.leaned();
    const eye: [number, number, number] = [lx, y, lz];
    this.camera.override = { eye, target: [eye[0] + dir[0] * 10, eye[1] + dir[1] * 10, eye[2] + dir[2] * 10], fov: this.fovRadians(), near: 0.25, roll: this.lean * this.leanRoll };
  }

  /** The eye's ground position with the lean applied (and kept out of walls); also stored in `eyeX` / `eyeZ`. */
  private leaned(): [number, number] {
    let p: [number, number] = [this.x, this.z];
    if (Math.abs(this.lean) > 1e-3) { const r = this.right; p = this.collide(this.x + r[0] * this.lean * this.leanDistance, this.z + r[1] * this.lean * this.leanDistance); }
    this.eyeX = p[0]; this.eyeZ = p[1];
    return p;
  }

  /** World-space ray of the crosshair. */
  ray(): { origin: [number, number, number]; dir: [number, number, number] } {
    const cp = Math.cos(this.pitch);
    const lean = Math.abs(this.lean) > 1e-3;
    return { origin: [lean ? this.eyeX : this.x, this.eyeY, lean ? this.eyeZ : this.z], dir: [Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp] };
  }
}

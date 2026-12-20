import type { PhysicsWorld, RigidBody, ShapeView } from './bodies';

type V3 = [number, number, number];

export interface CharacterOptions {
  /** Feet position (default [0, 0, 0]). */
  position?: V3;
  /** Capsule radius in cells (default 0.45). */
  radius?: number;
  /** Total height in cells (default 3.4: a 1.7 m person). */
  height?: number;
  /** The highest ledge it walks up without jumping, in cells (default 1.0). */
  stepHeight?: number;
  /** Steepest walkable slope in degrees (default 50). Steeper surfaces act as walls. */
  maxSlope?: number;
  /** Mass used when pushing dynamic bodies (default 70). */
  mass?: number;
  /** Upward speed of a jump in cells/s (default 7.5: about 1.4 cells = 0.7 m under the default gravity of 19.62). */
  jumpSpeed?: number;
  /** How quickly horizontal velocity follows the wish while airborne, per second (default 2.5; on the ground it follows at once). */
  airControl?: number;
}

/**
 * A walking character for a `PhysicsWorld`: a vertical capsule that slides along walls, steps up ledges, climbs walkable slopes,
 * sticks to the ground going down, jumps, rides moving platforms and pushes crates. It is moved by `move`, never by forces, so it is
 * stable and predictable (a kinematic controller). Works on the flat ground, on terrain and on top of rigid bodies. Hand it to a
 * first-person controller with `fps.character = character`. @experimental
 *
 * ```ts
 * const hero = new CharacterController(engine.physics!, { position: [50, 0, 50] });
 * engine.onFrame((dt) => hero.move(wishX, wishZ, dt, jumpPressed));      // wish = horizontal velocity in cells/s
 * ```
 */
export class CharacterController {
  /** Feet position. */
  position: V3;
  /** Vertical speed (cells/s). */
  vy = 0;
  /** Horizontal velocity (cells/s), after air control. */
  vx = 0;
  vz = 0;
  grounded = false;
  /** Surface normal under the feet (when grounded). */
  groundNormal: V3 = [0, 1, 0];
  /** The body the character stands on (null = the ground / terrain, or in the air). */
  groundBody: RigidBody | null = null;
  readonly radius: number;
  readonly height: number;
  stepHeight: number;
  jumpSpeed: number;
  airControl: number;
  mass: number;
  private walkableCos: number;
  private view: ShapeView;

  constructor(private world: PhysicsWorld, o: CharacterOptions = {}) {
    this.position = [...(o.position ?? [0, 0, 0])] as V3;
    this.radius = o.radius ?? 0.45;
    this.height = o.height ?? 3.4;
    this.stepHeight = o.stepHeight ?? 1.0;
    this.walkableCos = Math.cos(((o.maxSlope ?? 50) * Math.PI) / 180);
    this.mass = o.mass ?? 70;
    this.jumpSpeed = o.jumpSpeed ?? 7.5;
    this.airControl = o.airControl ?? 2.5;
    const hh = Math.max(0, (this.height - 2 * this.radius) / 2);
    this.view = { shape: { type: 'capsule', radius: this.radius, halfHeight: hh }, position: [0, 0, 0], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], aabbMin: [0, 0, 0], aabbMax: [0, 0, 0] };
    this.syncView();
  }

  private syncView() {
    const v = this.view, h = this.height / 2;
    v.position = [this.position[0], this.position[1] + h, this.position[2]];
    for (let k = 0; k < 3; k++) { v.aabbMin[k] = v.position[k] - (k === 1 ? h : this.radius); v.aabbMax[k] = v.position[k] + (k === 1 ? h : this.radius); }
  }

  /** Teleport the feet to a position (clears velocity). */
  teleport(p: V3) { this.position = [...p] as V3; this.vx = this.vz = this.vy = 0; this.grounded = false; this.syncView(); }

  /**
   * Walk for `dt` seconds with the horizontal velocity `wishX`, `wishZ` (cells/s, world axes; e.g. forward x speed). `jump` starts a jump
   * when standing. Returns nothing; read `position`, `grounded`, `vy` afterwards.
   */
  move(wishX: number, wishZ: number, dt: number, jump = false) {
    dt = Math.min(dt, 0.05);
    const was = this.grounded;
    if (was) { this.vx = wishX; this.vz = wishZ; }
    else { const k = Math.min(1, this.airControl * dt); this.vx += (wishX - this.vx) * k; this.vz += (wishZ - this.vz) * k; }
    if (was && this.vy <= 0) this.vy = 0; else this.vy += this.world.gravity[1] * dt;
    if (jump && was) { this.vy = this.jumpSpeed; }
    // ride the thing we stand on
    const gb = this.groundBody;
    let px = 0, py = 0, pz = 0;
    if (was && gb && (gb.kinematic || gb.invMass > 0)) { px = gb.velocity[0] * dt; py = Math.max(0, gb.velocity[1] * dt); pz = gb.velocity[2] * dt; }
    this.position = [this.position[0] + px, this.position[1] + py, this.position[2] + pz];
    this.grounded = false; this.groundBody = null;
    this.moveHorizontal(this.vx * dt, this.vz * dt, was);
    // vertical
    this.position[1] += this.vy * dt;
    const info = this.resolve();
    if (info.ceiling && this.vy > 0) this.vy = 0;
    if (info.ground) { if (this.vy <= 0) this.vy = 0; this.grounded = true; }
    else if (was && this.vy <= 0) this.snapDown(this.stepHeight + 0.3);   // walking down a slope or a step keeps the feet on the floor
  }

  /** Push the capsule out of everything it overlaps; reports whether it found walkable ground, a ceiling or a wall. */
  private resolve(): { ground: boolean; ceiling: boolean; wall: boolean } {
    let ground = false, ceiling = false, wall = false;
    for (let it = 0; it < 6; it++) {
      this.syncView();
      const cs = this.world.queryContacts(this.view);
      let moved = false;
      for (const c of cs) {
        if (c.depth < 1e-4) continue;
        // the capsule's rounded foot over the top edge of a ledge: ride up and over it like a flat-footed step
        if (c.body && c.lift !== undefined && c.lift > 0 && c.liftDir && c.lift <= this.stepHeight + 0.2) {
          const ld: V3 = c.liftDir[1] >= 0 ? c.liftDir : [-c.liftDir[0], -c.liftDir[1], -c.liftDir[2]];
          if (ld[1] > 0.7) {
            ground = true; this.groundNormal = [0, 1, 0]; this.groundBody = c.body;
            this.position = [this.position[0], this.position[1] + c.lift * 0.95 + 0.001, this.position[2]];
            this.syncView();
            moved = true;
            continue;
          }
        }
        // direction to move the capsule out of the contact
        let d: V3 = c.body ? [-c.n[0], -c.n[1], -c.n[2]] : [c.n[0], c.n[1], c.n[2]];
        const walkable = d[1] >= this.walkableCos;
        if (walkable) { ground = true; this.groundNormal = d; this.groundBody = c.body; }
        else if (d[1] < -0.5) ceiling = true;
        else {
          wall = true;
          if (d[1] > 0) { d = [d[0], 0, d[2]]; const l = Math.hypot(d[0], d[2]) || 1; d = [d[0] / l, 0, d[2] / l]; }   // steep slopes block, they do not lift
          if (c.body && c.body.invMass > 0) this.pushBody(c.body, d);
        }
        const dep = Math.min(c.depth, 1.5) * 0.95 + 0.001;
        this.position = [this.position[0] + d[0] * dep, this.position[1] + d[1] * dep, this.position[2] + d[2] * dep];
        this.syncView();
        moved = true;
      }
      if (!moved) break;
    }
    return { ground, ceiling, wall };
  }

  private pushBody(b: RigidBody, away: V3) {
    // the body is pushed along the direction the character is moving into it, as hard as a walking person can
    const dir: V3 = [-away[0], 0, -away[2]];
    const sp = Math.hypot(this.vx, this.vz);
    if (sp < 0.1) return;
    const target = sp * (this.mass / (this.mass + 1 / b.invMass));
    const cur = b.velocity[0] * dir[0] + b.velocity[2] * dir[2];
    if (cur < target) { b.velocity = [b.velocity[0] + dir[0] * (target - cur), b.velocity[1], b.velocity[2] + dir[2] * (target - cur)]; b.wake(); }
  }

  private moveHorizontal(dx: number, dz: number, wasGrounded: boolean) {
    const want = Math.hypot(dx, dz);
    if (want < 1e-9) { const i = this.resolve(); if (i.ground) this.grounded = true; return; }
    const start: V3 = [...this.position] as V3;
    // on a walkable slope the movement follows the surface (same horizontal speed, up or down the incline)
    const gn = this.groundNormal;
    const dy = wasGrounded && gn[1] > 0.2 && gn[1] < 0.999 ? -(gn[0] * dx + gn[2] * dz) / gn[1] : 0;
    this.position = [start[0] + dx, start[1] + dy, start[2] + dz];
    const first = this.resolve();
    const moved1 = Math.hypot(this.position[0] - start[0], this.position[2] - start[2]);
    if (!(wasGrounded && first.wall && moved1 < want * 0.85)) { if (first.ground) this.grounded = true; return; }
    // blocked while standing: try stepping up onto the obstacle
    const blocked: V3 = [...this.position] as V3;
    this.position = [start[0], start[1] + this.stepHeight, start[2]];
    const up = this.resolve();
    if (up.ceiling) { this.position = blocked; return; }                         // no head room
    this.position = [this.position[0] + dx, this.position[1], this.position[2] + dz];
    this.resolve();
    // lower in small steps until something is touched: dropping straight down and pushing out would shove the capsule back off the ledge
    const landed = this.lowerUntilContact(this.stepHeight + 0.02);
    const down = landed ? this.resolve() : { ground: false };
    const moved2 = Math.hypot(this.position[0] - start[0], this.position[2] - start[2]);
    if (down.ground && moved2 > moved1 * 1.05 && this.position[1] - start[1] <= this.stepHeight + 0.05) { this.grounded = true; return; }
    this.position = blocked;
    this.syncView();
  }

  /** Lower the capsule in 5 cm steps until it touches something (true) or `maxDist` is used up (false, the position stays lowered). */
  private lowerUntilContact(maxDist: number): boolean {
    for (let d = 0; d <= maxDist; d += 0.05) {
      this.position[1] -= 0.05;
      this.syncView();
      if (this.world.queryContacts(this.view).some((c) => c.depth > 0.0005)) return true;
    }
    return false;
  }

  private snapDown(dist: number) {
    const keep: V3 = [...this.position] as V3;
    if (this.lowerUntilContact(dist)) {
      const info = this.resolve();
      if (info.ground && this.position[1] <= keep[1] + 0.01) { this.grounded = true; this.vy = 0; this.syncView(); return; }
    }
    this.position = keep;
    this.syncView();
  }
}

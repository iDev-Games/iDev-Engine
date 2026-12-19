/**
 * Procedural boat: pose + driving. The hull shape itself is a signed-distance field in
 * shaders/boat.wgsl (used for both collision and rendering); this is only the CPU-side state.
 *
 * The boat is kinematic for now: it pushes the water but is not pushed back (no buoyancy yet).
 */
export interface BoatState {
  enabled: boolean;
  x: number;
  y: number; // deck height
  z: number;
  yaw: number; // heading, radians; forward = (cos yaw, 0, -sin yaw)
  speed: number;
  /** half length, half beam, hull depth below deck, cabin height above deck */
  dim: [number, number, number, number];
}

export class Boat implements BoatState {
  enabled = true;
  x = 0;
  y = 0;
  z = 0;
  yaw = 0;
  speed = 0;
  dim: [number, number, number, number] = [11, 4.4, 3.2, 3.6];
  /** Cruise slowly in a circle until the player first touches the controls. */
  autopilot = true;

  private keys = new Set<string>();

  constructor() {
    const map: Record<string, string> = {
      w: 'fwd', arrowup: 'fwd', s: 'back', arrowdown: 'back', a: 'left', arrowleft: 'left', d: 'right', arrowright: 'right',
    };
    window.addEventListener('keydown', (e) => {
      const k = map[e.key.toLowerCase()];
      if (!k) return;
      this.keys.add(k);
      this.autopilot = false;
      if (e.key.startsWith('Arrow')) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      const k = map[e.key.toLowerCase()];
      if (k) this.keys.delete(k);
    });
  }

  /** Put the boat in the middle of the far side of the tank, deck just above the resting water. */
  place(grid: [number, number, number], restWaterDepth: number) {
    const s = grid[0] / 128; // keep proportions when the domain grows with particle count
    this.dim = [11 * s, 4.4 * s, 3.2 * s, 3.6 * s];
    this.x = grid[0] * 0.72;
    this.z = grid[2] * 0.5;
    this.y = restWaterDepth + 0.9 * s;
    this.yaw = Math.PI / 2;
    this.speed = 0;
    this.autopilot = true;
  }

  get velocity(): [number, number, number] {
    return [this.speed * Math.cos(this.yaw), 0, -this.speed * Math.sin(this.yaw)];
  }

  update(dt: number, grid: [number, number, number]) {
    const s = grid[0] / 128;
    if (this.autopilot) {
      this.speed += (7 * s - this.speed) * Math.min(1, dt * 1.5);
      this.yaw += 0.22 * dt;
    } else {
      const throttle = (this.keys.has('fwd') ? 1 : 0) - (this.keys.has('back') ? 1 : 0);
      const steer = (this.keys.has('left') ? 1 : 0) - (this.keys.has('right') ? 1 : 0);
      const maxSpeed = 30 * s;
      this.speed += throttle * 24 * s * dt;
      this.speed *= Math.exp(-(throttle === 0 ? 0.5 : 0.12) * dt); // water drag
      this.speed = Math.max(-maxSpeed * 0.4, Math.min(maxSpeed, this.speed));
      // Steering authority grows with speed (rudder), so you can't spin on the spot.
      this.yaw += steer * 1.1 * Math.min(1, Math.abs(this.speed) / (8 * s)) * Math.sign(this.speed || 1) * dt;
    }
    this.x += this.speed * Math.cos(this.yaw) * dt;
    this.z -= this.speed * Math.sin(this.yaw) * dt;

    // Keep the whole hull inside the tank; lose speed when it touches a wall.
    const margin = this.dim[0] + 1.5;
    const cx = Math.min(grid[0] - margin, Math.max(margin, this.x));
    const cz = Math.min(grid[2] - margin, Math.max(margin, this.z));
    if (cx !== this.x || cz !== this.z) this.speed *= 0.9;
    this.x = cx;
    this.z = cz;
  }
}

export interface GearboxOptions {
  /** The speed (cells / s) at which each gear reaches the redline: the first gear is short, the last long (default five gears up to 48). */
  gears?: number[];
  /** Revs when the engine idles, 0..1 (default 0.18). */
  idle?: number;
  /** Shift up above this much of the revs when you are on the throttle, down below this much (defaults 0.9 and 0.33). */
  upshift?: number;
  downshift?: number;
  /** Seconds a shift takes: the throttle is cut and the revs fall or flare (default 0.28 up, 0.18 down). */
  shiftTime?: number;
}

export interface GearState {
  /** 1 .. number of gears (0 = reverse is not modelled: the revs follow the speed in first gear). */
  gear: number;
  /** Engine revs 0 (stopped) .. 1 (redline). */
  rpm: number;
  /** How hard the engine is working 0..1: the throttle, cut while a gear changes. */
  load: number;
  /** True for the one frame a gear changed, and which way. */
  shifted: 'up' | 'down' | null;
}

/**
 * A GEARBOX for the sound and the smoke of a car (it does not drive the car): give it the speed and the throttle every frame and it picks a gear, the revs follow the speed in that gear, and
 * a shift cuts the throttle and drops (up) or flares (down) the revs, so an engine sound built on `rpm` rises and falls through the gears like a real one. Wheelspin raises the revs
 * (pass the speed the wheels turn at as `wheelSpeed`); standing still, the throttle revs the engine against the clutch.
 */
export class Gearbox {
  gear = 0;
  rpm = 0.18;
  private shifting = 0;
  private readonly o: Required<GearboxOptions>;
  constructor(o: GearboxOptions = {}) {
    this.o = { gears: o.gears ?? [11, 19, 28, 38, 48], idle: o.idle ?? 0.18, upshift: o.upshift ?? 0.9, downshift: o.downshift ?? 0.33, shiftTime: o.shiftTime ?? 0.28 };
  }

  update(dt: number, speed: number, throttle: number, wheelSpeed = speed): GearState {
    const o = this.o, g = o.gears;
    let shifted: GearState['shifted'] = null;
    const v = Math.max(Math.abs(speed), Math.abs(wheelSpeed)), t = Math.min(1, Math.max(0, throttle));
    const target = (gear: number) => o.idle + (1 - o.idle) * Math.min(1.05, v / g[gear]);
    if (this.shifting > 0) this.shifting -= dt;
    else {
      if (this.gear < g.length - 1 && this.rpm > o.upshift && t > 0.3) { this.gear++; this.shifting = o.shiftTime; this.rpm *= 0.74; shifted = 'up'; }
      else if (this.gear > 0 && this.rpm < o.downshift && (t < 0.6 || v < g[this.gear - 1] * 0.6)) { this.gear--; this.shifting = o.shiftTime * 0.65; this.rpm = Math.min(1, this.rpm * 1.3 + 0.08); shifted = 'down'; }
    }
    let goal = target(this.gear);
    if (this.gear === 0 && v < 4) goal = Math.max(goal, o.idle + t * 0.6);          // the clutch slips: the throttle revs the engine while the car crawls
    if (this.shifting > 0) goal = Math.min(goal, o.idle + 0.25);
    const k = goal > this.rpm ? 7 : 3.5;
    this.rpm += (goal - this.rpm) * Math.min(1, dt * k);
    return { gear: this.gear + 1, rpm: Math.min(1, this.rpm), load: this.shifting > 0 ? 0.05 : t, shifted };
  }

  /** Back to first gear, idling. */
  reset(): void { this.gear = 0; this.rpm = this.o.idle; this.shifting = 0; }
}

import type { Engine } from '../engine';

type V3 = [number, number, number];

export interface StrategyCameraOptions {
  /** Ground height at (x, z), e.g. `terrain.ground`. Default flat at 0. */
  ground?: (x: number, z: number) => number;
  /** The looked-at point stays inside [minX, minZ, maxX, maxZ]. */
  bounds?: [number, number, number, number];
  /** Point looked at first (x, z). */
  target?: [number, number];
  /** Heading, radians: 0 looks along +Z. */
  yaw?: number;
  /** Angle below the horizon, radians (default 0.95, about 55 degrees). */
  pitch?: number;
  /** Cells from the looked-at point (default 45) and how far the zoom goes (default [14, 130]). */
  distance?: number;
  zoomRange?: [number, number];
  /** Panning speed in camera distances per second (default 0.9). */
  panSpeed?: number;
  /** Pan when the mouse is within this many pixels of the window's edge (default 14; 0 = off). */
  edgeScroll?: number;
}

/**
 * The top-down camera of a strategy game. WASD / arrows / left stick pan, Q / E (LB / RB) turn, the wheel or + / - (RT / LT) zoom, middle-drag or the mouse at the window's
 * edge pans; on touch screens one finger drags and two fingers pinch. It takes the engine camera over (`camera.override`) and updates itself every frame.
 *
 * ```ts
 * const cam = new StrategyCamera(engine, { ground: terrain.ground, bounds: [10, 10, 246, 246], target: [128, 128] });
 * const p = cam.groundPoint(mouseX, mouseY);        // where on the ground a canvas pixel is (CSS pixels)
 * const s = cam.project(unit.x, unit.y, unit.z);    // and where a world point is on screen, or null behind the camera
 * ```
 * @experimental
 */
export class StrategyCamera {
  readonly target: [number, number];
  yaw: number;
  pitch: number;
  distance: number;
  private focusY: number;
  private pointer: [number, number] | null = null;
  private abort = new AbortController();
  private off: () => void;
  private wasInput: boolean;

  constructor(private engine: Engine, private o: StrategyCameraOptions = {}) {
    this.target = [o.target?.[0] ?? 0, o.target?.[1] ?? 0];
    this.yaw = o.yaw ?? 0;
    this.pitch = o.pitch ?? 0.95;
    this.distance = o.distance ?? 45;
    this.focusY = this.height(this.target[0], this.target[1]);
    this.wasInput = engine.camera.inputEnabled;
    engine.camera.inputEnabled = false;
    const input = engine.input;
    input.bindAxis('cam.turn', { neg: ['q', 'pad:lb'], pos: ['e', 'pad:rb'] });
    input.bindAxis('cam.zoom', { neg: ['+', '=', 'pad:rt'], pos: ['-', 'pad:lt'] });

    const sig = { signal: this.abort.signal }, canvas = engine.canvas;
    canvas.style.touchAction = 'none';
    const touches = new Map<number, [number, number]>();
    let pinch = 0, middle = false;
    const span = () => { const [a, b] = [...touches.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') { touches.set(e.pointerId, [e.clientX, e.clientY]); if (touches.size === 2) pinch = span(); }
      else if (e.button === 1) { middle = true; e.preventDefault(); canvas.setPointerCapture(e.pointerId); }
    }, sig);
    const lift = (e: PointerEvent) => { touches.delete(e.pointerId); if (e.button === 1) middle = false; };
    window.addEventListener('pointerup', lift, sig);
    window.addEventListener('pointercancel', lift, sig);
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse') {
        this.pointer = [e.clientX, e.clientY];
        if (middle) this.drag(e.movementX, e.movementY);
        return;
      }
      const at = touches.get(e.pointerId);
      if (!at) return;
      const dx = e.clientX - at[0], dy = e.clientY - at[1];
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      if (touches.size === 1) this.drag(dx, dy);
      else if (touches.size === 2) { const s = span(); if (pinch > 0 && s > 0) this.zoom(pinch / s); pinch = s; }
    }, sig);
    document.addEventListener('mouseleave', () => { this.pointer = null; }, sig);
    window.addEventListener('blur', () => { this.pointer = null; middle = false; touches.clear(); }, sig);
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.001)); }, { passive: false, signal: this.abort.signal });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), sig);

    this.off = engine.onFrame((dt) => this.update(dt));
    this.apply();
  }

  private height(x: number, z: number): number { return this.o.ground ? this.o.ground(x, z) : 0; }

  private zoom(factor: number): void {
    const [lo, hi] = this.o.zoomRange ?? [14, 130];
    this.distance = Math.min(hi, Math.max(lo, this.distance * factor));
  }

  /** Move the view by screen pixels, so the ground follows the pointer. */
  private drag(dx: number, dy: number): void {
    const k = (this.distance * 2 * Math.tan(this.engine.camera.fov / 2)) / Math.max(1, this.engine.canvas.clientHeight);
    this.pan(-dx * k, dy * k / Math.max(0.4, Math.sin(this.pitch)));
  }

  /** Move the looked-at point, in cells to the view's right and forward. */
  pan(right: number, forward: number): void {
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    this.focus(this.target[0] - c * right + s * forward, this.target[1] + s * right + c * forward);
  }

  /** Look at (x, z), kept inside `bounds`. */
  focus(x: number, z: number): void {
    const b = this.o.bounds;
    this.target[0] = b ? Math.min(b[2], Math.max(b[0], x)) : x;
    this.target[1] = b ? Math.min(b[3], Math.max(b[1], z)) : z;
  }

  update(dt: number): void {
    const input = this.engine.input;
    if (!this.engine.menuOpen) {
      let mx = input.axis('move.x'), my = input.axis('move.y');
      const edge = this.o.edgeScroll ?? 14;
      if (edge > 0 && this.pointer && document.hasFocus()) {
        const [px, py] = this.pointer;
        if (px <= edge) mx = -1; else if (px >= window.innerWidth - edge) mx = 1;
        if (py <= edge) my = 1; else if (py >= window.innerHeight - edge) my = -1;
      }
      const v = this.distance * (this.o.panSpeed ?? 0.9) * dt;
      if (mx || my) this.pan(mx * v, my * v);
      this.yaw += (input.axis('cam.turn') + input.axis('look.x')) * 1.8 * dt;
      const z = input.axis('cam.zoom');
      if (z) this.zoom(Math.exp(z * 1.4 * dt));
    }
    this.focusY += (this.height(this.target[0], this.target[1]) - this.focusY) * (1 - Math.exp(-6 * dt));
    this.apply();
  }

  private apply(): void {
    const [x, z] = this.target, y = this.focusY, cp = Math.cos(this.pitch) * this.distance;
    const eye: V3 = [x - Math.sin(this.yaw) * cp, y + Math.sin(this.pitch) * this.distance, z - Math.cos(this.yaw) * cp];
    eye[1] = Math.max(eye[1], this.height(eye[0], eye[2]) + 3);
    this.engine.camera.override = { eye, target: [x, y, z], near: 1 };
  }

  /** Where the ray through canvas pixel (px, py) (CSS pixels, from the canvas' top left) meets the ground, or null (the sky). */
  groundPoint(px: number, py: number): V3 | null {
    const { origin, dir } = this.engine.camera.rayFromPixel(px, py);
    const above = (t: number) => origin[1] + dir[1] * t - this.height(origin[0] + dir[0] * t, origin[2] + dir[2] * t);
    let lo = 0, t = 0;
    for (let i = 0; i < 400 && t < 3000; i++) {
      const h = above(t);
      if (h <= 0) {
        let hi = t;
        for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2; if (above(m) > 0) lo = m; else hi = m; }
        return [origin[0] + dir[0] * hi, origin[1] + dir[1] * hi, origin[2] + dir[2] * hi];
      }
      lo = t;
      t += Math.max(0.4, h * 0.45);
    }
    return null;
  }

  /** The canvas pixel (CSS pixels) a world point is drawn at, or null when it is behind the camera. */
  project(x: number, y: number, z: number): [number, number] | null {
    const w = this.engine.canvas.clientWidth, h = this.engine.canvas.clientHeight, m = this.engine.camera.matrices(w / Math.max(1, h)).viewProj;
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 1e-4) return null;
    return [((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw + 1) / 2 * w, (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw) / 2 * h];
  }

  /** Give the camera back. */
  dispose(): void {
    this.off();
    this.abort.abort();
    this.engine.camera.override = null;
    this.engine.camera.inputEnabled = this.wasInput;
  }
}

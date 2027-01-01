import { lookAt, mul, perspective, type Vec3 } from '../core/math';

/**
 * Orbit camera. Left-drag rotates, right-drag (or middle-drag) pans, wheel zooms.
 * A left press that barely moves is a *click*, reported through `onClick` so tools can use it
 * without fighting the orbit control.
 */
export class OrbitCamera {
  yaw = 0.7;
  pitch = 0.32;
  distance = 210;
  target: Vec3 = [64, 14, 64];
  fov = (50 * Math.PI) / 180;
  /** How far the camera draws, in cells (default 4000 = 2 km): nothing beyond it is seen. `override.far` wins when set. Distant things also fade into haze: `renderer.atmosphere.fog`. */
  far = 4000;
  /** When set (vehicle chase / cockpit cameras) the orbit parameters are ignored; dragging then turns the head. */
  override: { eye: Vec3; target: Vec3; fov?: number; near?: number; far?: number; /** Roll about the view direction in radians (positive tilts the head to the right: leaning round a corner). */ roll?: number; /** The camera's up vector (unit, at right angles to the view): for a view that can turn upside down (a flip, a loop). Replaces `roll`. */ up?: Vec3 } | null = null;
  /** false while something else (the first-person controller) owns the mouse. */
  inputEnabled = true;
  /** Near plane of the orbit camera (the model inspector uses a tiny one for close-ups) and the closest the wheel zooms. */
  nearPlane = 1;
  minDistance = 30;
  lookYaw = 0;
  lookPitch = 0;
  /** Called with CSS-pixel coordinates relative to the canvas when the user clicks (not drags). */
  onClick?: (x: number, y: number) => void;

  private abort = new AbortController();

  constructor(private canvas: HTMLElement) {
    const sig = { signal: this.abort.signal };
    let mode: 'none' | 'orbit' | 'pan' = 'none';
    let moved = 0;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), sig);
    canvas.style.touchAction = 'none';                            // touch drags orbit the camera instead of scrolling the page
    const touches = new Map<number, { x: number; y: number }>();   // pointers currently down, for two-finger pinch zoom
    let pinch = 0;
    const span = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.inputEnabled) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) { pinch = span(); mode = 'none'; return; }
      mode = e.button === 0 ? 'orbit' : 'pan';
      moved = 0;
      canvas.setPointerCapture(e.pointerId);
    }, sig);
    canvas.addEventListener('pointerup', (e) => {
      if (!this.inputEnabled) return;
      const wasPinch = touches.size >= 2;
      touches.delete(e.pointerId);
      if (wasPinch) { mode = 'none'; return; }
      if (mode === 'orbit' && moved < 5) {
        const r = canvas.getBoundingClientRect();
        this.onClick?.(e.clientX - r.left, e.clientY - r.top);
      }
      mode = 'none';
    }, sig);
    canvas.addEventListener('pointercancel', (e) => { touches.delete(e.pointerId); mode = 'none'; }, sig);
    canvas.addEventListener('pointermove', (e) => {
      if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        const s = span();
        if (pinch > 0 && s > 0) this.distance = Math.min(1500, Math.max(this.minDistance, this.distance * (pinch / s)));
        pinch = s;
        return;
      }
      if (mode === 'none') return;
      moved += Math.abs(e.movementX) + Math.abs(e.movementY);
      if (mode === 'orbit' && this.override) {
        this.lookYaw -= e.movementX * 0.004;
        this.lookPitch = Math.min(1.2, Math.max(-1.0, this.lookPitch - e.movementY * 0.004));
      } else if (mode === 'orbit') {
        this.yaw -= e.movementX * 0.005;
        this.pitch = Math.min(1.5, Math.max(-0.1, this.pitch + e.movementY * 0.005));
      } else {
        // Pan along the camera's right/up axes, scaled so the scene follows the cursor.
        const { right, up } = this.matrices(1);
        const k = (this.distance * Math.tan(this.fov / 2) * 2) / canvas.clientHeight;
        for (let i = 0; i < 3; i++) this.target[i] += (-e.movementX * right[i] + e.movementY * up[i]) * k;
      }
    }, sig);
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (!this.inputEnabled) return;
        this.distance = Math.min(1500, Math.max(this.minDistance, this.distance * Math.exp(e.deltaY * 0.001)));
      },
      { passive: false, signal: this.abort.signal },
    );
  }

  /** Remove every event listener this camera added to the canvas. */
  dispose() { this.abort.abort(); }

  matrices(aspect: number) {
    const o = this.override;
    if (o) {
      let upv: Vec3 = o.up ?? [0, 1, 0];
      if (o.roll && !o.up) {                                                  // tilt the up vector towards the camera's right
        const f: Vec3 = [o.target[0] - o.eye[0], o.target[1] - o.eye[1], o.target[2] - o.eye[2]], r: Vec3 = [-f[2], 0, f[0]], rl = Math.hypot(r[0], r[2]) || 1, c = Math.cos(o.roll), s = Math.sin(o.roll);
        upv = [r[0] / rl * s, c, r[2] / rl * s];
      }
      const { view, right, up, forward } = lookAt(o.eye, o.target, upv);
      const proj = perspective(o.fov ?? this.fov, aspect, o.near ?? 0.3, o.far ?? this.far);
      return { viewProj: mul(proj, view), right, up, forward, eye: o.eye };
    }
    const cp = Math.cos(this.pitch);
    const eye: Vec3 = [
      this.target[0] + this.distance * cp * Math.sin(this.yaw),
      this.target[1] + this.distance * Math.sin(this.pitch),
      this.target[2] + this.distance * cp * Math.cos(this.yaw),
    ];
    const { view, right, up, forward } = lookAt(eye, this.target, [0, 1, 0]);
    const proj = perspective(this.fov, aspect, this.nearPlane, this.far);
    return { viewProj: mul(proj, view), right, up, forward, eye };
  }

  /** World-space ray through a canvas pixel (CSS pixels). */
  rayFromPixel(px: number, py: number): { origin: Vec3; dir: Vec3 } {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const { right, up, forward, eye } = this.matrices(w / h);
    const ndcX = (px / w) * 2 - 1;
    const ndcY = 1 - (py / h) * 2;
    const t = Math.tan((this.override?.fov ?? this.fov) / 2);          // the field of view the picture is drawn with
    const d: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) d[i] = forward[i] + right[i] * ndcX * t * (w / h) + up[i] * ndcY * t;
    const l = Math.hypot(d[0], d[1], d[2]);
    return { origin: eye, dir: [d[0] / l, d[1] / l, d[2] / l] };
  }
}

import type { Engine } from '../engine';

/**
 * One input system for keyboard, mouse, gamepad and touch. Games read named actions and axes instead of keys, so the same code runs with
 * WASD, a controller or an on-screen stick:
 *
 * ```ts
 * const input = engine.input;
 * engine.onFrame(() => {
 *   car.drive(input.axis('move.y'), input.axis('move.x'), input.down('brake') ? 1 : 0);
 *   if (input.pressed('jump')) hero.jump();
 * });
 * input.bind('brake', ' ', 'pad:b', 'touch:b');        // buttons: any of these sources
 * input.bindAxis('zoom', { neg: ['q'], pos: ['e'], pad: 'rs.y' });
 * ```
 * Sources: keys by `KeyboardEvent.key` in lower case (`'w'`, `' '`, `'shift'`, `'arrowup'`), `'mouse0'` `'mouse1'` `'mouse2'`, gamepad buttons
 * `'pad:a' 'pad:b' 'pad:x' 'pad:y' 'pad:lb' 'pad:rb' 'pad:lt' 'pad:rt' 'pad:start' 'pad:select' 'pad:up' 'pad:down' 'pad:left' 'pad:right'`, and
 * touch buttons `'touch:a' 'touch:b' 'touch:fire'`. Gamepad axes: `'ls.x' 'ls.y' 'rs.x' 'rs.y' 'lt' 'rt'`; touch axes: `'stick.x' 'stick.y' 'look.x' 'look.y'`.
 * Default actions: axes `move.x` (right +), `move.y` (forward +), `look.x`, `look.y` (the gamepad right stick; use `lookDelta` for a ready-made camera turn that also includes touch dragging); buttons `jump`, `crouch`, `fire`, `sprint`, `brake`.
 * Touch controls (a left stick, a right look pad, three buttons) appear by themselves on touch screens; `input.touch = true` forces them.
 * Browser only. @experimental
 */
export class Input {
  private keys = new Set<string>();
  private mouse = new Set<number>();
  private touchBtn = new Set<string>();
  private touchAxis = { sx: 0, sy: 0 };
  private touchLook = { x: 0, y: 0 };      // pixels dragged on the look pad since the last `lookDelta`
  private buttons = new Map<string, string[]>();
  private axes = new Map<string, { neg: string[]; pos: string[]; pad?: string; touch?: string; invert?: boolean }>();
  private now = new Map<string, boolean>();
  private prev = new Map<string, boolean>();
  private axisNow = new Map<string, number>();
  private lookAccum = { x: 0, y: 0 };
  private overlay: HTMLDivElement | null = null;
  private abort = new AbortController();
  /** Dead zone for gamepad sticks (default 0.15). */
  deadZone = 0.15;
  private _touch: boolean | 'auto' = 'auto';

  constructor(private engine: Engine) {
    const sig = { signal: this.abort.signal };
    window.addEventListener('keydown', (e) => { this.keys.add(e.key.toLowerCase()); }, sig);
    window.addEventListener('keyup', (e) => { this.keys.delete(e.key.toLowerCase()); }, sig);
    window.addEventListener('blur', () => { this.keys.clear(); this.mouse.clear(); }, sig);
    engine.canvas.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') this.mouse.add(e.button); }, sig);
    window.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') this.mouse.delete(e.button); }, sig);
    window.addEventListener('mousemove', (e) => { if (document.pointerLockElement === engine.canvas) { this.lookAccum.x += e.movementX; this.lookAccum.y += e.movementY; } }, sig);
    // defaults
    this.bindAxis('move.x', { neg: ['a', 'arrowleft'], pos: ['d', 'arrowright'], pad: 'ls.x', touch: 'stick.x' });
    this.bindAxis('move.y', { neg: ['s', 'arrowdown'], pos: ['w', 'arrowup'], pad: 'ls.y', touch: 'stick.y', invert: true });
    this.bindAxis('look.x', { neg: [], pos: [], pad: 'rs.x' });
    this.bindAxis('look.y', { neg: [], pos: [], pad: 'rs.y' });
    this.bind('jump', ' ', 'pad:a', 'touch:a');
    this.bind('crouch', 'c', 'control', 'pad:b', 'touch:b');
    this.bind('fire', 'mouse0', 'pad:rt', 'touch:fire');
    this.bind('sprint', 'shift', 'pad:ls');
    this.bind('brake', ' ', 'pad:x');
    this.bind('ui.up', 'arrowup', 'w', 'pad:up');
    this.bind('ui.down', 'arrowdown', 's', 'pad:down');
    this.bind('ui.ok', 'enter', ' ', 'pad:a', 'touch:a');
    this.bind('ui.back', 'escape', 'pad:b', 'touch:b');
    this.touch = 'auto';
  }

  /** Make `name` a button pressed by any of these sources (replaces earlier bindings of that name). */
  bind(name: string, ...sources: string[]): this { this.buttons.set(name, sources.map((s) => s.toLowerCase())); return this; }

  /** Make `name` an axis from -1 to 1: `neg` and `pos` button sources, a gamepad axis (`pad`) and a touch axis (`touch`); the largest magnitude wins. */
  bindAxis(name: string, o: { neg?: string[]; pos?: string[]; pad?: string; touch?: string; invert?: boolean }): this {
    this.axes.set(name, { neg: (o.neg ?? []).map((s) => s.toLowerCase()), pos: (o.pos ?? []).map((s) => s.toLowerCase()), pad: o.pad, touch: o.touch, invert: o.invert });
    return this;
  }

  private virtual = new Map<string, boolean>();
  private virtualAxis = new Map<string, number>();
  /** Press or let go of a button by name from code (a bot, a test, a cutscene): it reads as `down` / `pressed` on the following frames until you let go. */
  hold(name: string, down = true): void { if (down) this.virtual.set(name, true); else this.virtual.delete(name); }
  /** Set an axis from code, -1..1; 0 lets go. A real device pushing harder wins. */
  setAxis(name: string, value: number): void { if (value) this.virtualAxis.set(name, value); else this.virtualAxis.delete(name); }
  /** Let go of everything held from code. */
  releaseAll(): void { this.virtual.clear(); this.virtualAxis.clear(); }

  /** Is the button held this frame? */
  down(name: string): boolean { return this.now.get(name) ?? false; }
  /** Did it go down this frame? */
  pressed(name: string): boolean { return (this.now.get(name) ?? false) && !(this.prev.get(name) ?? false); }
  /** Did it come up this frame? */
  released(name: string): boolean { return !(this.now.get(name) ?? false) && (this.prev.get(name) ?? false); }
  /** The axis value, -1..1. */
  axis(name: string): number { return this.axisNow.get(name) ?? 0; }
  /**
   * How far to turn the camera this frame, in radians (x: right +, y: down +): the gamepad right stick (2.4 rad/s at full tilt) plus dragging
   * on the touch look pad. Mouse look is separate (`consumeLook`, or the pointer-locked `FpsController`).
   */
  lookDelta(dt: number): { x: number; y: number } {
    const x = this.axis('look.x') * 2.4 * dt + this.touchLook.x * 0.0055, y = this.axis('look.y') * 2.4 * dt + this.touchLook.y * 0.0055;
    this.touchLook.x = 0; this.touchLook.y = 0;
    return { x, y };
  }
  /** Mouse movement since the last call while the pointer is locked (pixels). */
  consumeLook(): { x: number; y: number } { const l = { ...this.lookAccum }; this.lookAccum = { x: 0, y: 0 }; return l; }
  /** Is a gamepad connected? */
  get gamepad(): boolean { return this.pad() !== null; }

  /** Touch controls: 'auto' (default) shows them on touch screens only, true always, false never. */
  get touch(): boolean | 'auto' { return this._touch; }
  set touch(v: boolean | 'auto') {
    this._touch = v;
    const on = v === 'auto' ? (typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches) : v;
    if (on && !this.overlay) this.buildTouch();
    else if (!on && this.overlay) { this.overlay.remove(); this.overlay = null; this.touchBtn.clear(); this.touchAxis = { sx: 0, sy: 0 }; this.touchLook = { x: 0, y: 0 }; }
  }

  private pad(): Gamepad | null {
    const list = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of list) if (p && p.connected) return p;
    return null;
  }

  private source(s: string, pad: Gamepad | null): boolean {
    if (s.startsWith('mouse')) return this.mouse.has(Number(s.slice(5)));
    if (s.startsWith('touch:')) return this.touchBtn.has(s.slice(6));
    if (s.startsWith('pad:')) {
      if (!pad) return false;
      const MAP: Record<string, number> = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, select: 8, start: 9, ls: 10, rs: 11, up: 12, down: 13, left: 14, right: 15 };
      const i = MAP[s.slice(4)];
      return i !== undefined && !!pad.buttons[i] && (pad.buttons[i].pressed || pad.buttons[i].value > 0.5);
    }
    return this.keys.has(s);
  }

  private padAxis(name: string, pad: Gamepad | null): number {
    if (!pad) return 0;
    const v = name === 'ls.x' ? pad.axes[0] : name === 'ls.y' ? pad.axes[1] : name === 'rs.x' ? pad.axes[2] : name === 'rs.y' ? pad.axes[3]
      : name === 'lt' ? pad.buttons[6]?.value : name === 'rt' ? pad.buttons[7]?.value : 0;
    const x = v ?? 0;
    return Math.abs(x) < this.deadZone ? 0 : x;
  }

  /** Read the devices (the engine calls this once per frame before your `onFrame` callbacks). */
  update() {
    this.prev = this.now; this.now = new Map();
    const pad = this.pad();
    for (const [name, srcs] of this.buttons) this.now.set(name, this.virtual.has(name) || srcs.some((s) => this.source(s, pad)));
    for (const name of this.virtual.keys()) this.now.set(name, true);
    for (const [name, a] of this.axes) {
      let v = (a.pos.some((s) => this.source(s, pad)) ? 1 : 0) - (a.neg.some((s) => this.source(s, pad)) ? 1 : 0);
      const cand = [v];
      if (a.pad) cand.push((a.invert ? -1 : 1) * this.padAxis(a.pad, pad));
      if (a.touch) cand.push(a.touch === 'stick.x' ? this.touchAxis.sx : a.touch === 'stick.y' ? -this.touchAxis.sy : 0);
      cand.push(this.virtualAxis.get(name) ?? 0);
      v = cand.reduce((m, c) => (Math.abs(c) > Math.abs(m) ? c : m), 0);
      this.axisNow.set(name, Math.max(-1, Math.min(1, v)));
    }
  }

  /** The on-screen controls: a stick on the left, a look pad on the right half, buttons bottom right. */
  private buildTouch() {
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:6;touch-action:none;user-select:none;-webkit-user-select:none';
    const mk = (css: string, text = '') => { const d = document.createElement('div'); d.style.cssText = 'position:absolute;pointer-events:auto;touch-action:none;' + css; d.textContent = text; root.appendChild(d); return d; };
    const R = 62;
    const base = mk(`left:26px;bottom:26px;width:${R * 2}px;height:${R * 2}px;border-radius:50%;background:rgba(255,255,255,.10);border:2px solid rgba(255,255,255,.28)`);
    const knob = document.createElement('div');
    knob.style.cssText = 'position:absolute;left:50%;top:50%;width:54px;height:54px;margin:-27px 0 0 -27px;border-radius:50%;background:rgba(255,255,255,.35);pointer-events:none';
    base.appendChild(knob);
    let stickId = -1;
    const setStick = (e: PointerEvent) => {
      const r = base.getBoundingClientRect(); let dx = (e.clientX - (r.left + R)) / R, dy = (e.clientY - (r.top + R)) / R; const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
      this.touchAxis.sx = dx; this.touchAxis.sy = dy; knob.style.transform = `translate(${dx * R * 0.6}px,${dy * R * 0.6}px)`;
    };
    base.addEventListener('pointerdown', (e) => { stickId = e.pointerId; try { base.setPointerCapture(e.pointerId); } catch { /* synthetic or already released pointer */ }; setStick(e); });
    base.addEventListener('pointermove', (e) => { if (e.pointerId === stickId) setStick(e); });
    const endStick = (e: PointerEvent) => { if (e.pointerId === stickId) { stickId = -1; this.touchAxis.sx = 0; this.touchAxis.sy = 0; knob.style.transform = ''; } };
    base.addEventListener('pointerup', endStick); base.addEventListener('pointercancel', endStick);
    // look pad: the right half of the screen above the buttons
    const look = mk('right:0;top:0;width:50%;bottom:190px');
    let lookId = -1, lx = 0, ly = 0;
    look.addEventListener('pointerdown', (e) => { lookId = e.pointerId; try { look.setPointerCapture(e.pointerId); } catch { /* synthetic or already released pointer */ }; lx = e.clientX; ly = e.clientY; });
    look.addEventListener('pointermove', (e) => { if (e.pointerId !== lookId) return; this.touchLook.x += e.clientX - lx; this.touchLook.y += e.clientY - ly; lx = e.clientX; ly = e.clientY; });
    const endLook = (e: PointerEvent) => { if (e.pointerId === lookId) lookId = -1; };
    look.addEventListener('pointerup', endLook); look.addEventListener('pointercancel', endLook);
    const btn = (name: string, label: string, css: string) => {
      const b = mk(css + ';width:64px;height:64px;border-radius:50%;background:rgba(255,255,255,.16);border:2px solid rgba(255,255,255,.34);color:#fff;font:700 15px system-ui,sans-serif;display:flex;align-items:center;justify-content:center', label);
      b.addEventListener('pointerdown', (e) => { try { b.setPointerCapture(e.pointerId); } catch { /* synthetic or already released pointer */ }; this.touchBtn.add(name); b.style.background = 'rgba(255,255,255,.4)'; });
      const up = () => { this.touchBtn.delete(name); b.style.background = 'rgba(255,255,255,.16)'; };
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
    };
    btn('fire', 'FIRE', 'right:26px;bottom:26px');
    btn('a', 'A', 'right:104px;bottom:60px');
    btn('b', 'B', 'right:26px;bottom:104px');
    (this.engine.canvas.parentElement ?? document.body).appendChild(root);
    this.overlay = root;
  }

  /** Remove every listener and the touch overlay. */
  dispose() { this.abort.abort(); this.overlay?.remove(); this.overlay = null; }
}

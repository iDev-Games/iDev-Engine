import type { Engine } from '../engine';
import { Geometry, planeGeometry } from '../render/geometry';
import { Material, Texture } from '../render/material';
import { Mesh } from '../render/sceneMesh';

type V3 = [number, number, number];

export type Anchor = 'top-left' | 'top' | 'top-right' | 'left' | 'center' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right';

export interface TextOptions {
  /** Where on the screen it sticks (default 'top-left'). */
  anchor?: Anchor;
  /** Distance from that edge in pixels (default 16, 16). */
  x?: number;
  y?: number;
  /** Font size in pixels (default 20). */
  size?: number;
  /** CSS colour (default white). */
  color?: string;
  bold?: boolean;
  /** Extra CSS for anything else (`'letter-spacing: .1em'`). */
  css?: string;
}

/** A piece of HUD: change it, hide it, remove it. */
export class Widget {
  constructor(readonly el: HTMLElement, private onRemove: () => void) {}
  set(text: string): this { this.el.textContent = text; return this; }
  show(): this { this.el.style.display = ''; return this; }
  hide(): this { this.el.style.display = 'none'; return this; }
  remove(): void { this.el.remove(); this.onRemove(); }
}

/** A filled bar (health, progress, charge). `value` runs 0..1. */
export class Bar extends Widget {
  private fill: HTMLElement;
  constructor(el: HTMLElement, fill: HTMLElement, onRemove: () => void) { super(el, onRemove); this.fill = fill; }
  get value(): number { return this._v; }
  set value(v: number) { this._v = Math.max(0, Math.min(1, v)); this.fill.style.width = this._v * 100 + '%'; }
  private _v = 1;
}

/** A label that follows a point in the world (a name above a soldier, a marker on a building). */
export class Label extends Widget {
  /** The world position, or a function returning it each frame. */
  target: V3 | (() => V3);
  /** Hide when farther than this many cells from the camera (default 400). */
  maxDistance = 400;
  constructor(el: HTMLElement, target: V3 | (() => V3), onRemove: () => void) { super(el, onRemove); this.target = target; }
}

const CSS = `
.idev-ui { position: absolute; inset: 0; pointer-events: none; overflow: hidden; font-family: system-ui, "Segoe UI", Roboto, sans-serif; color: #fff; z-index: 5; user-select: none; }
.idev-ui > * { position: absolute; }
.idev-ui .t { text-shadow: 0 1px 3px rgba(0,0,0,.85), 0 0 10px rgba(0,0,0,.5); white-space: pre; line-height: 1.25; }
.idev-ui .bar { background: rgba(8,12,18,.7); border: 1px solid rgba(255,255,255,.28); border-radius: 6px; overflow: hidden; }
.idev-ui .bar > div { height: 100%; width: 100%; transition: width .12s; }
.idev-ui .btn { pointer-events: auto; cursor: pointer; font: 600 16px system-ui, sans-serif; color: #fff; background: rgba(20,32,46,.88); border: 1px solid #36506b; border-radius: 9px; padding: 10px 18px; }
.idev-ui .btn:hover { border-color: #6aa5d6; background: rgba(32,52,74,.92); }
.idev-ui .btn.sel { border-color: #ffd66b; background: rgba(62,78,52,.95); box-shadow: 0 0 0 2px rgba(255,214,107,.45); }
.idev-ui .panel { pointer-events: auto; background: rgba(8,12,18,.82); border: 1px solid #28384b; border-radius: 14px; padding: 18px 22px; display: flex; flex-direction: column; gap: 10px; min-width: 220px; backdrop-filter: blur(6px); }
.idev-ui .panel h2 { margin: 0 0 4px; font-size: 22px; }
.idev-ui .toast { left: 50%; transform: translateX(-50%); background: rgba(8,12,18,.84); border: 1px solid #36506b; border-radius: 10px; padding: 10px 18px; font-weight: 600; transition: opacity .4s, transform .4s; }
.idev-ui .lbl { transform: translate(-50%, -100%); font-size: 14px; font-weight: 600; }
.idev-ui .float { transform: translate(-50%, -50%); font-weight: 800; }
.idev-ui .cross { left: 50%; top: 50%; width: 22px; height: 22px; transform: translate(-50%, -50%); }
.idev-ui .cross::before, .idev-ui .cross::after { content: ""; position: absolute; background: rgba(255,255,255,.85); box-shadow: 0 0 3px #000; }
.idev-ui .cross::before { left: 10px; top: 0; width: 2px; height: 22px; }
.idev-ui .cross::after { top: 10px; left: 0; height: 2px; width: 22px; }
`;

function place(el: HTMLElement, anchor: Anchor, x: number, y: number) {
  const s = el.style;
  s.left = s.right = s.top = s.bottom = s.transform = '';
  const [v, h] = anchor.includes('-') ? anchor.split('-') : anchor === 'top' || anchor === 'bottom' ? [anchor, 'center'] : anchor === 'left' || anchor === 'right' ? ['middle', anchor] : ['middle', 'center'];
  const tx: string[] = [];
  if (h === 'left') s.left = x + 'px'; else if (h === 'right') s.right = x + 'px'; else { s.left = `calc(50% + ${x}px)`; tx.push('translateX(-50%)'); }
  if (v === 'top') s.top = y + 'px'; else if (v === 'bottom') s.bottom = y + 'px'; else { s.top = `calc(50% + ${y}px)`; tx.push('translateY(-50%)'); }
  s.transform = tx.join(' ');
}

/**
 * HUD, menus and world-anchored text, drawn as an HTML overlay on top of the canvas (crisp at any resolution, real fonts, normal
 * pointer events, selectable accessibility). Made on first use: `engine.ui.text('Score 0', { anchor: 'top-right' })`. Browser only.
 * @experimental
 */
export class UI {
  readonly root: HTMLDivElement;
  private labels = new Set<Label>();
  private floats: { el: HTMLElement; pos: V3; vy: number; age: number; life: number }[] = [];

  private menus: { buttons: HTMLButtonElement[]; index: number; onBack?: () => void; fresh: boolean; stick: number }[] = [];
  /** Is a menu on screen? Ignore game input (jump, fire) while this is true: the same buttons drive the menu. */
  get menuOpen(): boolean { return this.menus.length > 0 || this.closedNow; }
  private closedNow = false;   // the press that closed a menu belongs to the menu: still "open" for the rest of that frame

  constructor(private engine: Engine) {
    if (!document.getElementById('idev-ui-style')) {
      const st = document.createElement('style'); st.id = 'idev-ui-style'; st.textContent = CSS; document.head.appendChild(st);
    }
    const parent = engine.canvas.parentElement ?? document.body;
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    this.root = document.createElement('div'); this.root.className = 'idev-ui';
    // fixed to the canvas box: pages usually make the canvas fill the window
    const r = engine.canvas.getBoundingClientRect();
    if (parent === document.body && r.width >= window.innerWidth - 2) { this.root.style.position = 'fixed'; }
    parent.appendChild(this.root);
    engine.onFrame((dt) => this.update(dt));
  }

  private add(tag: string, cls: string, css = ''): HTMLElement {
    const el = document.createElement(tag); el.className = cls; if (css) el.style.cssText = css; this.root.appendChild(el); return el;
  }

  /** Text on the screen. `ui.text('Score: 0', { anchor: 'top-right' }).set('Score: 10')`. */
  text(text: string, o: TextOptions = {}): Widget {
    const el = this.add('div', 't', `font-size:${o.size ?? 20}px;color:${o.color ?? '#fff'};font-weight:${o.bold ? 800 : 500};${o.css ?? ''}`);
    el.textContent = text; place(el, o.anchor ?? 'top-left', o.x ?? 16, o.y ?? 16);
    return new Widget(el, () => {});
  }

  /** A progress or health bar (`bar.value = 0.4`). */
  bar(o: { anchor?: Anchor; x?: number; y?: number; width?: number; height?: number; color?: string; value?: number } = {}): Bar {
    const el = this.add('div', 'bar', `width:${o.width ?? 220}px;height:${o.height ?? 16}px`);
    const fill = document.createElement('div'); fill.style.background = o.color ?? '#6fd16f'; el.appendChild(fill);
    place(el, o.anchor ?? 'top-left', o.x ?? 16, o.y ?? 48);
    const b = new Bar(el, fill, () => {}); b.value = o.value ?? 1; return b;
  }

  /** A clickable button (the overlay lets clicks through everywhere else). */
  button(label: string, onClick: () => void, o: { anchor?: Anchor; x?: number; y?: number } = {}): Widget {
    const el = this.add('button', 'btn'); el.textContent = label; el.addEventListener('click', onClick);
    place(el, o.anchor ?? 'bottom', o.x ?? 0, o.y ?? 24);
    return new Widget(el, () => {});
  }

  /**
   * A menu: a title and a column of buttons in the middle of the screen. Remove it with `.remove()`. The newest menu is driven by the mouse, the keyboard (arrows or W/S, Enter or
   * Space, Escape) and a gamepad (d-pad or left stick, A, B): Escape / B call `onBack`.
   */
  menu(title: string, items: { label: string; onClick: () => void }[], o: { anchor?: Anchor; x?: number; y?: number; onBack?: () => void } = {}): Widget {
    void this.engine.input;   // made now, so it is read every frame from the next one
    const el = this.add('div', 'panel'); const h = document.createElement('h2'); h.textContent = title; el.appendChild(h);
    const entry = { buttons: [] as HTMLButtonElement[], index: 0, onBack: o.onBack, fresh: true, stick: 0 };
    for (const it of items) {
      const b = document.createElement('button'); b.className = 'btn'; b.textContent = it.label;
      b.addEventListener('click', () => { b.blur(); it.onClick(); });   // blur: or Space would click the focused button a second time
      b.addEventListener('pointerenter', () => this.select(entry, entry.buttons.indexOf(b)));
      entry.buttons.push(b); el.appendChild(b);
    }
    place(el, o.anchor ?? 'center', o.x ?? 0, o.y ?? 0);
    this.menus.push(entry);
    this.select(entry, 0);
    return new Widget(el, () => { this.menus = this.menus.filter((m) => m !== entry); });
  }

  private select(m: { buttons: HTMLButtonElement[]; index: number }, i: number) {
    m.index = (i + m.buttons.length) % Math.max(1, m.buttons.length);
    m.buttons.forEach((b, k) => b.classList.toggle('sel', k === m.index));
  }

  private driveMenu() {
    this.closedNow = false;
    const m = this.menus[this.menus.length - 1];
    if (!m) return;
    if (m.fresh) { m.fresh = false; return; }          // the press that opened it must not also choose
    const input = this.engine.input, y = input.axis('move.y'), stick = y > 0.6 ? 1 : y < -0.6 ? -1 : 0;
    const moved = stick !== m.stick ? stick : 0;
    m.stick = stick;
    if (input.pressed('ui.up') || (moved === 1 && !input.down('ui.up'))) this.select(m, m.index - 1);
    else if (input.pressed('ui.down') || (moved === -1 && !input.down('ui.down'))) this.select(m, m.index + 1);
    const before = this.menus.length;
    if (input.pressed('ui.ok')) m.buttons[m.index]?.click();
    else if (input.pressed('ui.back')) m.onBack?.();
    if (this.menus.length < before && this.menus.length === 0) this.closedNow = true;
  }

  /** A message that fades after `ms` (default 2500). */
  toast(text: string, ms = 2500): void {
    const el = this.add('div', 'toast', 'top:64px;opacity:0'); el.textContent = text;
    requestAnimationFrame(() => { el.style.opacity = '1'; });
    setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 450); }, ms);
  }

  /** A crosshair in the middle of the screen. */
  crosshair(): Widget { return new Widget(this.add('div', 'cross'), () => {}); }

  /** Text that sticks to a point in the world: `ui.label([x, y, z], 'Village')`, or pass a function to follow something. */
  label(target: V3 | (() => V3), text: string, o: { size?: number; color?: string; maxDistance?: number } = {}): Label {
    const el = this.add('div', 't lbl', `font-size:${o.size ?? 14}px;color:${o.color ?? '#fff'}`); el.textContent = text;
    const l = new Label(el, target, () => this.labels.delete(l)); if (o.maxDistance) l.maxDistance = o.maxDistance;
    this.labels.add(l); return l;
  }

  /** A number or word that pops up at a world point, drifts upwards and fades: damage, score, pickups. */
  floatText(pos: V3, text: string, o: { color?: string; size?: number; life?: number; rise?: number } = {}): void {
    const el = this.add('div', 't float', `font-size:${o.size ?? 22}px;color:${o.color ?? '#ffd66b'}`); el.textContent = text;
    this.floats.push({ el, pos: [...pos] as V3, vy: o.rise ?? 3, age: 0, life: o.life ?? 1.2 });
  }

  /** Project a world point to canvas pixels; null when it is behind the camera. */
  project(p: V3): { x: number; y: number; depth: number } | null {
    const w = this.engine.canvas.clientWidth, h = Math.max(1, this.engine.canvas.clientHeight);
    const m = this.engine.camera.matrices(w / h).viewProj;
    const cw = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    if (cw <= 0.001) return null;
    const cx = (m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / cw, cy = (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / cw;
    return { x: (cx * 0.5 + 0.5) * w, y: (0.5 - cy * 0.5) * h, depth: cw };
  }

  /** Remove everything this UI added. */
  dispose() { this.root.remove(); this.labels.clear(); this.floats = []; this.menus = []; }

  private update(dt: number) {
    this.driveMenu();
    if (this.labels.size === 0 && this.floats.length === 0) return;
    const eye = this.engine.camera.matrices(this.engine.canvas.clientWidth / Math.max(1, this.engine.canvas.clientHeight)).eye;
    for (const l of this.labels) {
      const p = typeof l.target === 'function' ? l.target() : l.target;
      const s = this.project(p);
      const d = Math.hypot(p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]);
      if (!s || d > l.maxDistance) { l.el.style.visibility = 'hidden'; continue; }
      l.el.style.visibility = ''; l.el.style.left = s.x + 'px'; l.el.style.top = s.y + 'px';
    }
    for (let i = this.floats.length - 1; i >= 0; i--) {
      const f = this.floats[i];
      f.age += dt; f.pos[1] += f.vy * dt;
      const s = this.project(f.pos);
      if (f.age >= f.life) { f.el.remove(); this.floats.splice(i, 1); continue; }
      if (!s) { f.el.style.visibility = 'hidden'; continue; }
      f.el.style.visibility = ''; f.el.style.left = s.x + 'px'; f.el.style.top = s.y + 'px'; f.el.style.opacity = String(Math.min(1, (1 - f.age / f.life) * 1.6));
    }
  }
}

/**
 * Text drawn into a texture, for signs, banners and screens inside the 3D world: `makeTextMesh(engine.device, 'DANGER', { size: 8 })`
 * returns a flat mesh (facing +Z, `size` cells tall) to add to the scene. Browser only. @experimental
 */
export function makeTextMesh(device: GPUDevice, text: string, o: { size?: number; color?: string; background?: string; font?: string; bold?: boolean } = {}): Mesh {
  const px = 96, font = `${o.bold === false ? 500 : 800} ${px}px ${o.font ?? 'system-ui, "Segoe UI", sans-serif'}`;
  const probe = document.createElement('canvas').getContext('2d')!; probe.font = font;
  const w = Math.max(64, Math.ceil(probe.measureText(text).width) + 48), h = px + 40;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  if (o.background) { g.fillStyle = o.background; g.fillRect(0, 0, w, h); }
  g.font = font; g.textBaseline = 'middle'; g.textAlign = 'center'; g.fillStyle = o.color ?? '#ffffff'; g.fillText(text, w / 2, h / 2 + 4);
  const tex = Texture.fromPixels(device, w, h, g.getImageData(0, 0, w, h).data);
  const cells = o.size ?? 4;
  const geo: Geometry = planeGeometry(cells * (w / h), cells);
  // the plane lies flat (normal +Y); stand it up so it faces +Z, with the text upright
  const pos = geo.positions, nor = geo.normals;
  for (let i = 0; i < geo.vertexCount; i++) {
    const x = pos[i * 3], z = pos[i * 3 + 2];
    pos[i * 3] = x; pos[i * 3 + 1] = -z; pos[i * 3 + 2] = 0;
    nor[i * 3] = 0; nor[i * 3 + 1] = 0; nor[i * 3 + 2] = 1;
  }
  const mesh = new Mesh(geo, new Material({ color: 0xffffff, map: tex, transparent: !o.background, roughness: 1, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.7 }));
  mesh.castShadow = false;
  return mesh;
}

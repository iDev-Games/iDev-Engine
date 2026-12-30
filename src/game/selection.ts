import type { Engine } from '../engine';
import type { StrategyCamera } from './strategyCamera';

type V3 = [number, number, number];

export interface SelectionOptions<T> {
  camera: StrategyCamera;
  /** Everything that can be selected, now (dead units left out). */
  items: () => readonly T[];
  /** Where an item is (a point about its middle). */
  position: (item: T) => ArrayLike<number>;
  /** A click this many pixels from an item picks it (default 26). */
  pickRadius?: number;
  /** Right click (or a tap on the ground on a touch screen) with something selected: `point` is on the ground, `queue` is true with Shift held. */
  onOrder?: (selected: T[], point: V3, queue: boolean) => void;
  onChange?: (selected: T[]) => void;
}

/**
 * Picking units: left click selects one, left drag draws a box, Shift adds or removes, right click gives an order. Shift + 1..9 stores the selection as a group and 1..9 recalls it
 * (browsers keep Ctrl + digit for their tabs). The same calls work from code (`clickAt`, `boxAt`, `orderAt`) for a gamepad cursor or a bot.
 *
 * ```ts
 * const sel = new Selection(engine, { camera, items: () => units, position: (u) => [u.x, u.y + 1, u.z],
 *   onOrder: (chosen, point) => chosen.forEach((u, i) => u.goTo(point[0] + i, point[2])) });
 * ```
 * Items can be anything: your own objects, or soldier numbers of a GPU crowd with positions from `await crowd.read()`.
 * @experimental
 */
export class Selection<T> {
  private chosen = new Set<T>();
  private groups: T[][] = [];
  private box: HTMLDivElement;
  private abort = new AbortController();

  constructor(engine: Engine, private o: SelectionOptions<T>) {
    const canvas = engine.canvas, sig = { signal: this.abort.signal };
    this.box = document.createElement('div');
    this.box.style.cssText = 'position:fixed;display:none;pointer-events:none;z-index:4;border:1px solid #9fe8ff;background:rgba(90,200,255,.14)';
    document.body.appendChild(this.box);
    const at = (e: PointerEvent): [number, number] => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    let start: { id: number; button: number; x: number; y: number; cx: number; cy: number; moved: boolean; touch: boolean } | null = null;
    let fingers = 0;
    const cancel = () => { start = null; this.box.style.display = 'none'; };
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' && ++fingers > 1) return cancel();          // a pinch is the camera's
      if (engine.menuOpen || e.button === 1) return;
      const [x, y] = at(e);
      start = { id: e.pointerId, button: e.button, x, y, cx: e.clientX, cy: e.clientY, moved: false, touch: e.pointerType === 'touch' };
    }, sig);
    window.addEventListener('pointermove', (e) => {
      if (!start || e.pointerId !== start.id) return;
      if (Math.hypot(e.clientX - start.cx, e.clientY - start.cy) > (start.touch ? 12 : 5)) start.moved = true;
      if (!start.moved || start.button !== 0 || start.touch) return;             // a finger drag pans the camera
      Object.assign(this.box.style, { display: 'block', left: Math.min(e.clientX, start.cx) + 'px', top: Math.min(e.clientY, start.cy) + 'px', width: Math.abs(e.clientX - start.cx) + 'px', height: Math.abs(e.clientY - start.cy) + 'px' });
    }, sig);
    window.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'touch') fingers = Math.max(0, fingers - 1);
      const s = start;
      if (!s || e.pointerId !== s.id) return;
      cancel();
      const [x, y] = at(e);
      if (s.touch) { if (!s.moved && !this.clickAt(x, y, false, true)) this.orderAt(x, y); }
      else if (s.button === 2) { if (!s.moved) this.orderAt(x, y, e.shiftKey); }
      else if (s.moved) this.boxAt(s.x, s.y, x, y, e.shiftKey);
      else this.clickAt(x, y, e.shiftKey);
    }, sig);
    window.addEventListener('pointercancel', (e) => { if (e.pointerType === 'touch') fingers = Math.max(0, fingers - 1); cancel(); }, sig);
    window.addEventListener('keydown', (e) => {
      const m = /^Digit([1-9])$/.exec(e.code);
      if (!m || e.ctrlKey || e.metaKey || e.altKey || engine.menuOpen) return;
      const n = Number(m[1]);
      if (e.shiftKey) this.groups[n] = this.selected;
      else if (this.groups[n]?.length) this.select(this.groups[n]);
    }, sig);
  }

  /** The selected items that still exist. */
  get selected(): T[] {
    const alive = this.o.items();
    return alive.filter((i) => this.chosen.has(i));
  }
  has(item: T): boolean { return this.chosen.has(item); }

  /** Select these (replacing the selection, or adding to it). */
  select(items: readonly T[], add = false): void {
    if (!add) this.chosen.clear();
    for (const i of items) this.chosen.add(i);
    this.o.onChange?.(this.selected);
  }
  clear(): void { this.select([]); }

  private screen(item: T): [number, number] | null {
    const p = this.o.position(item);
    return this.o.camera.project(p[0], p[1], p[2]);
  }

  /** Click at a canvas pixel. Returns false when nothing was there (`keep` = then leave the selection alone). */
  clickAt(px: number, py: number, add = false, keep = false): boolean {
    let best: T | undefined, bd = this.o.pickRadius ?? 26;
    for (const i of this.o.items()) { const s = this.screen(i); if (!s) continue; const d = Math.hypot(s[0] - px, s[1] - py); if (d < bd) { bd = d; best = i; } }
    if (best === undefined) { if (!add && !keep) this.clear(); return false; }
    if (add && this.chosen.has(best)) { this.chosen.delete(best); this.o.onChange?.(this.selected); }
    else this.select([best], add);
    return true;
  }

  /** Select everything drawn inside a box of canvas pixels. */
  boxAt(x0: number, y0: number, x1: number, y1: number, add = false): void {
    const l = Math.min(x0, x1), r = Math.max(x0, x1), t = Math.min(y0, y1), b = Math.max(y0, y1);
    this.select(this.o.items().filter((i) => { const s = this.screen(i); return !!s && s[0] >= l && s[0] <= r && s[1] >= t && s[1] <= b; }), add);
  }

  /** Give the order for the ground under a canvas pixel. */
  orderAt(px: number, py: number, queue = false): void {
    const chosen = this.selected, p = chosen.length ? this.o.camera.groundPoint(px, py) : null;
    if (p) this.o.onOrder?.(chosen, p, queue);
  }

  dispose(): void { this.abort.abort(); this.box.remove(); }
}

/** Places for `n` units round (x, z), `spacing` cells apart, so a group ordered to one point does not stand in one spot: rows of about the square root of `n`, facing `yaw`. */
export function formation(n: number, x: number, z: number, spacing = 3, yaw = 0): [number, number][] {
  const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols), s = Math.sin(yaw), c = Math.cos(yaw), out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols), inRow = Math.min(cols, n - row * cols);
    const a = ((i % cols) - (inRow - 1) / 2) * spacing, b = ((rows - 1) / 2 - row) * spacing;
    out.push([x - c * a + s * b, z + s * a + c * b]);
  }
  return out;
}

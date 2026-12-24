/**
 * The small things every game needs and every engine ends up writing: timers, tweens, scenes (menu, level, game over) and saved games.
 * All of it works in Node as well as the browser (saved games fall back to memory without `localStorage`).
 *
 * ```ts
 * engine.clock.after(3, () => ui.toast('Reinforcements!'));            // once, in 3 seconds
 * const t = engine.clock.every(0.5, () => spawnCrate());                 // repeatedly; t.cancel() stops it
 * engine.clock.tween(light, { intensity: 0 }, 1.5, { ease: 'inOut' });   // animate any numeric properties
 * engine.scenes.add('menu', { enter() { ... }, update(dt) { ... }, exit() { ... } });
 * engine.scenes.go('menu');
 * saveGame('slot1', { level: 3, score: 1200 });  const s = loadGame('slot1', { level: 1, score: 0 });
 * ```
 * @experimental
 */

export type Ease = 'linear' | 'in' | 'out' | 'inOut' | 'back' | 'bounce' | ((t: number) => number);

const EASE: Record<string, (t: number) => number> = {
  linear: (t) => t,
  in: (t) => t * t * t,
  out: (t) => 1 - (1 - t) ** 3,
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  back: (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2; },
  bounce: (t) => {
    const n = 7.5625, d = 2.75;
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) { t -= 1.5 / d; return n * t * t + 0.75; }
    if (t < 2.5 / d) { t -= 2.25 / d; return n * t * t + 0.9375; }
    t -= 2.625 / d; return n * t * t + 0.984375;
  },
};

/** A scheduled callback or tween: `cancel()` stops it. */
export interface Handle { cancel(): void; readonly active: boolean }

interface Job { at: number; period: number; fn: () => void; done: boolean }
interface Tween { obj: Record<string, number>; from: Record<string, number>; to: Record<string, number>; t: number; dur: number; ease: (t: number) => number; delay: number; onUpdate?: (k: number) => void; onDone?: () => void; done: boolean }

/** Timers and tweens, advanced by `update(dt)` (the engine calls it every frame with the real frame time, scaled by `timeScale`). */
export class Clock {
  /** Multiplies the time that timers and tweens see (0 pauses them, 0.5 is slow motion). */
  timeScale = 1;
  private time = 0;
  private jobs: Job[] = [];
  private tweens: Tween[] = [];

  /** Run `fn` once after `seconds`. */
  after(seconds: number, fn: () => void): Handle { return this.add(seconds, 0, fn); }
  /** Run `fn` every `seconds` until cancelled (the first call is after one period). */
  every(seconds: number, fn: () => void): Handle { return this.add(seconds, Math.max(1e-3, seconds), fn); }

  private add(delay: number, period: number, fn: () => void): Handle {
    const j: Job = { at: this.time + delay, period, fn, done: false };
    this.jobs.push(j);
    return { cancel: () => { j.done = true; }, get active() { return !j.done; } };
  }

  /**
   * Animate numeric properties of `obj` to the target values over `seconds`: `tween(sprite, { x: 10, opacity: 0 }, 2, { ease: 'out' })`.
   * `ease` is `linear in out inOut back bounce` or your own function of 0..1. `delay` waits first; `onUpdate(progress)` and `onDone()` call back.
   */
  tween<T extends object>(obj: T, to: Partial<Record<keyof T, number>>, seconds: number, o: { ease?: Ease; delay?: number; onUpdate?: (k: number) => void; onDone?: () => void } = {}): Handle {
    const target = obj as Record<string, number>, from: Record<string, number> = {}, dest: Record<string, number> = {};
    for (const k of Object.keys(to)) { from[k] = target[k]; dest[k] = (to as Record<string, number>)[k]; }
    const e = typeof o.ease === 'function' ? o.ease : EASE[o.ease ?? 'inOut'];
    const tw: Tween = { obj: target, from, to: dest, t: 0, dur: Math.max(1e-4, seconds), ease: e, delay: o.delay ?? 0, onUpdate: o.onUpdate, onDone: o.onDone, done: false };
    this.tweens.push(tw);
    return { cancel: () => { tw.done = true; }, get active() { return !tw.done; } };
  }

  /** Advance by `dt` real seconds. */
  update(dt: number) {
    dt *= this.timeScale;
    if (dt <= 0) return;
    this.time += dt;
    for (const j of this.jobs.slice()) {
      if (j.done) continue;
      while (!j.done && this.time >= j.at) {
        j.fn();
        if (j.period > 0) j.at += j.period; else j.done = true;
      }
    }
    this.jobs = this.jobs.filter((j) => !j.done);
    for (const tw of this.tweens.slice()) {
      if (tw.done) continue;
      if (tw.delay > 0) { tw.delay -= dt; if (tw.delay > 0) continue; }
      tw.t += dt;
      const k = Math.min(1, tw.t / tw.dur), e = tw.ease(k);
      for (const key of Object.keys(tw.to)) tw.obj[key] = tw.from[key] + (tw.to[key] - tw.from[key]) * e;
      tw.onUpdate?.(k);
      if (k >= 1) { tw.done = true; tw.onDone?.(); }
    }
    this.tweens = this.tweens.filter((t) => !t.done);
  }

  /** Cancel everything pending. */
  clear() { this.jobs = []; this.tweens = []; }
  /** How many timers and tweens are pending. */
  get pending(): number { return this.jobs.filter((j) => !j.done).length + this.tweens.filter((t) => !t.done).length; }
}

/** One screen or level of a game. */
export interface GameScene {
  /** Called when the scene becomes current; `data` is whatever was passed to `go`. */
  enter?(data?: unknown): void;
  /** Called every frame while it is current. */
  update?(dt: number): void;
  /** Called when another scene replaces it. */
  exit?(): void;
}

/** A tiny scene manager: menu, level 1, game over. `go` runs the old scene's `exit`, then the new one's `enter`. */
export class Scenes {
  private map = new Map<string, GameScene>();
  private cur: string | null = null;
  /** Called after every change: `(name, previous)`. */
  onChange: ((name: string, previous: string | null) => void) | null = null;

  add(name: string, scene: GameScene): this { this.map.set(name, scene); return this; }
  get current(): string | null { return this.cur; }
  /** Switch to a scene by name. Throws for an unknown name. */
  go(name: string, data?: unknown): void {
    const next = this.map.get(name);
    if (!next) throw new Error(`Scenes: no scene called "${name}" (added: ${[...this.map.keys()].join(', ') || 'none'})`);
    const prev = this.cur;
    if (prev) this.map.get(prev)?.exit?.();
    this.cur = name;
    next.enter?.(data);
    this.onChange?.(name, prev);
  }
  /** Advance the current scene (the engine calls this every frame). */
  update(dt: number) { if (this.cur) this.map.get(this.cur)?.update?.(dt); }
}

// ---------------------------------------------------------------- saved games
const memory = new Map<string, string>();
const PREFIX = 'idev-save:';
function store(): { get(k: string): string | null; set(k: string, v: string): void; del(k: string): void; keys(): string[] } {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (ls) {
      ls.setItem(PREFIX + '__probe', '1'); ls.removeItem(PREFIX + '__probe');
      return { get: (k) => ls.getItem(PREFIX + k), set: (k, v) => ls.setItem(PREFIX + k, v), del: (k) => ls.removeItem(PREFIX + k), keys: () => Object.keys(ls).filter((k) => k.startsWith(PREFIX)).map((k) => k.slice(PREFIX.length)) };
    }
  } catch { /* storage blocked (private mode, sandboxed iframe): use memory */ }
  return { get: (k) => memory.get(k) ?? null, set: (k, v) => void memory.set(k, v), del: (k) => void memory.delete(k), keys: () => [...memory.keys()] };
}

/** Save any JSON-friendly data under a slot name (browser `localStorage`, or memory where that is unavailable). Returns false if it could not be stored. */
export function saveGame(slot: string, data: unknown, version = 1): boolean {
  try { store().set(slot, JSON.stringify({ v: version, t: Date.now(), data })); return true; } catch { return false; }
}
/** Load a slot, or `fallback` when it is empty, damaged or from another version (pass the version you saved with). */
export function loadGame<T>(slot: string, fallback: T, version = 1): T {
  try {
    const raw = store().get(slot);
    if (!raw) return fallback;
    const o = JSON.parse(raw) as { v: number; data: T };
    return o.v === version ? o.data : fallback;
  } catch { return fallback; }
}
/** Names of the saved slots, newest first, with their save time (ms since 1970). */
export function listSaves(): { slot: string; time: number }[] {
  const s = store();
  return s.keys().map((slot) => { try { return { slot, time: (JSON.parse(s.get(slot) ?? '{}') as { t?: number }).t ?? 0 }; } catch { return { slot, time: 0 }; } }).sort((a, b) => b.time - a.time);
}
/** Delete a slot. */
export function deleteSave(slot: string): void { store().del(slot); }

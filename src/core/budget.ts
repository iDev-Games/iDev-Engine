import type { Engine } from '../engine';

/** The knobs one quality level sets, as plain data (see `Budget.levels`). */
export interface BudgetLevel {
  /** Canvas resolution multiplier (1 = full device-pixel resolution). */
  renderScale: number;
  /** Multiplier on every crowd's detailed-mesh distance and draw distance. */
  crowdDistance: number;
  /** Re-pose crowd skeletons every N frames (2 = half-rate animation, one frame of lag). */
  poseEvery: number;
  /** Re-render the sun shadow map every N frames. */
  shadowEvery: number;
  /** Multiplier on the particle world's substeps (water and grains only: solids need theirs to stay stable). */
  substeps: number;
  /** Bloom on or off. */
  bloom: boolean;
}

/** Plain-data snapshot of the controller (also inside `engine.status().budget`). */
export interface BudgetStatus {
  enabled: boolean;
  targetFps: number;
  /** Smoothed frame time in milliseconds. */
  frameMs: number;
  level: number;
  maxLevel: number;
  applied: BudgetLevel;
  /** How many times the level changed since `enable()`. */
  changes: number;
}

/**
 * Adaptive quality: watches the real frame time and, when it misses `targetFps`, turns down the things that cost the most for the least
 * visible loss (resolution, far-away crowd detail, animation and shadow update rate, water sub-steps, bloom); once the frame time has
 * been comfortably inside the target for a while it turns them back up. It never touches gameplay-visible simulation of solids.
 * ```ts
 * engine.budget.enable({ targetFps: 60 });
 * console.log(engine.status().budget);   // level, frameMs, what is applied
 * ```
 * @experimental
 */
export class Budget {
  /** The ladder, from full quality (index 0) down; edit it to suit a game. Each entry is absolute, not cumulative. */
  levels: BudgetLevel[] = [
    { renderScale: 1, crowdDistance: 1, poseEvery: 1, shadowEvery: 1, substeps: 1, bloom: true },
    { renderScale: 0.85, crowdDistance: 1, poseEvery: 1, shadowEvery: 1, substeps: 1, bloom: true },
    { renderScale: 0.85, crowdDistance: 0.6, poseEvery: 2, shadowEvery: 1, substeps: 1, bloom: true },
    { renderScale: 0.7, crowdDistance: 0.6, poseEvery: 2, shadowEvery: 2, substeps: 1, bloom: true },
    { renderScale: 0.6, crowdDistance: 0.4, poseEvery: 2, shadowEvery: 2, substeps: 0.75, bloom: false },
  ];
  /** Called after every level change (use it to cut your own work too: fewer particles, effects, spawns). */
  onChange: ((level: number, status: BudgetStatus) => void) | null = null;
  enabled = false;
  targetFps = 60;
  level = 0;
  /** Smoothed frame time (ms). */
  frameMs = 0;
  changes = 0;
  private lastChange = -1e9;
  private upAfter = 5;
  private calm = 0;
  private sinceCheck = 0;
  private base = new WeakMap<object, { lod: number; max: number; far: number }>();
  private saved: { material: string; value: number } | null = null;
  private baseBloom = 0;

  constructor(private engine: Engine) {}

  get maxLevel() { return this.levels.length - 1; }

  /** Start adapting. `targetFps` defaults to 60. Safe to call twice. */
  enable(opts: { targetFps?: number; level?: number } = {}) {
    if (opts.targetFps) this.targetFps = opts.targetFps;
    if (!this.enabled) { this.enabled = true; this.calm = 0; this.upAfter = 5; this.changes = 0; this.frameMs = 0; }
    if (opts.level !== undefined) this.setLevel(opts.level);
  }

  /** Stop adapting and restore full quality. */
  disable() { this.enabled = false; this.setLevel(0); }

  /** Force a level (0 = full quality). Works with the controller off too. */
  setLevel(n: number) {
    n = Math.max(0, Math.min(this.maxLevel, Math.round(n)));
    this.level = n;
    this.apply(this.levels[n]);
  }

  status(): BudgetStatus {
    return { enabled: this.enabled, targetFps: this.targetFps, frameMs: +this.frameMs.toFixed(2), level: this.level, maxLevel: this.maxLevel, applied: { ...this.levels[this.level] }, changes: this.changes };
  }

  /** Called by the engine every frame with the real frame time in seconds. */
  update(dt: number, time: number) {
    if (!this.enabled || dt <= 0 || dt > 0.25) return;           // ignore a hidden tab / a stall
    const ms = dt * 1000;
    this.frameMs = this.frameMs === 0 ? ms : this.frameMs * 0.92 + ms * 0.08;
    this.sinceCheck += dt;
    if (this.sinceCheck < 0.5) return;
    this.sinceCheck = 0;
    const target = 1000 / this.targetFps;
    const now = time;
    if (this.frameMs > target * 1.2 && this.level < this.maxLevel && this.sinceChange(now) > 1) {
      // an upgrade that immediately fails makes the next upgrade wait longer
      if (this.sinceChange(now) < 8) this.upAfter = Math.min(60, this.upAfter * 2);
      this.step(+1, now);
      this.calm = 0;
    } else if (this.frameMs < target * 1.08) {
      this.calm += 0.5;
      if (this.calm >= this.upAfter && this.level > 0) { this.step(-1, now); this.calm = 0; }
    } else this.calm = 0;
  }

  private sinceChange(now: number) { return now - this.lastChange; }
  private step(d: number, now: number) { this.lastChange = now; this.changes++; this.setLevel(this.level + d); this.onChange?.(this.level, this.status()); }

  private apply(l: BudgetLevel) {
    const e = this.engine;
    e.renderScale = l.renderScale;
    for (const c of e.crowds) {
      let b = this.base.get(c);
      if (!b) { b = { lod: c.lodDistance, max: c.maxDistance, far: c.farDistance }; this.base.set(c, b); }
      c.lodDistance = b.lod * l.crowdDistance;
      c.farDistance = b.far * l.crowdDistance;
      c.maxDistance = b.max * l.crowdDistance;
      c.poseEvery = l.poseEvery;
    }
    e.renderer.shadowInterval = l.shadowEvery;
    if (!this.baseBloom) this.baseBloom = e.renderer.bloom.strength || 0.25;
    e.renderer.bloom.strength = l.bloom ? this.baseBloom : 0;
    const s = e.world.settings;
    if (this.saved && this.saved.material !== s.material) this.saved = null;   // the world was rebuilt with another material
    const dynamic = s.material === 'water' || s.material === 'grains';
    if (dynamic && l.substeps < 1) {
      if (!this.saved) this.saved = { material: s.material, value: s.substeps };
      s.substeps = Math.max(4, Math.round(this.saved.value * l.substeps));
    } else if (this.saved) { s.substeps = this.saved.value; this.saved = null; }
  }
}

/**
 * Locks, keys and loot: the small rules a survival or adventure game needs, with no rendering and no browser (runs in Node).
 *
 * ```ts
 * const inv = new Inventory();                                  // what the player carries
 * const locks = new Locks();                                    // every lock in the world, by id
 * locks.add('shed-12', { key: 'shed key', difficulty: 2 });     // a locked door that a key opens, or a lockpick (difficulty 1 easy .. 5 hard)
 * inv.add('shed key');
 * const r = locks.use('shed-12', inv);                          // { opened: true, reason: 'unlocked' } (the door may open now)
 * ```
 * - `Locks.use(id, inv)`: the player uses a door or container: opens when it is not locked, unlocks with the right key (the key stays in the inventory), else says what is needed.
 * - Lockpicking takes TIME and can fail: `const pick = locks.startPick(id, inv, { skill })`, then `pick.update(dt)` every frame while the player holds the button; `pick.progress` 0..1,
 *   `pick.done` unlocks it, `pick.broken` means the pick snapped (one `lockpick` item is used up). Higher `difficulty` is slower and snaps more; `skill` (default 1) divides both.
 * - `Locks.force(id, strength)`: break it open with a weapon, a crowbar or an axe; returns `noise` (0..1) for AI to hear.
 * - Everything is deterministic given `random` (pass `engine.random`) and saves with `locks.toJSON()` / `inv.toJSON()`.
 * @experimental
 */

/** What the player (or a chest) carries: counts of named items. */
export class Inventory {
  private items = new Map<string, number>();
  add(id: string, n = 1): this { this.items.set(id, (this.items.get(id) ?? 0) + n); return this; }
  /** Remove `n` of an item; false (and nothing removed) when there are not enough. */
  take(id: string, n = 1): boolean {
    const have = this.items.get(id) ?? 0;
    if (have < n) return false;
    if (have === n) this.items.delete(id); else this.items.set(id, have - n);
    return true;
  }
  has(id: string, n = 1): boolean { return (this.items.get(id) ?? 0) >= n; }
  count(id: string): number { return this.items.get(id) ?? 0; }
  list(): [string, number][] { return [...this.items]; }
  clear(): this { this.items.clear(); return this; }
  toJSON(): Record<string, number> { return Object.fromEntries(this.items); }
  static from(json: Record<string, number>): Inventory { const inv = new Inventory(); for (const [k, v] of Object.entries(json)) inv.add(k, v); return inv; }
}

export interface LockOptions {
  /** The inventory item that opens it (default none: only a lockpick or force opens it). */
  key?: string;
  /** Start locked (default true). */
  locked?: boolean;
  /** Lockpicking: 1 easy .. 5 hard; 0 = cannot be picked. Default 2. */
  difficulty?: number;
  /** Force needed to break it open (any unit you like: a bullet 1, a crowbar 3, an axe 4); 0 = cannot be forced. Default 3. */
  strength?: number;
  /** What the player reads ("the shed", "a safe"). */
  name?: string;
}

export class Lock {
  locked: boolean;
  key: string | null;
  difficulty: number;
  strength: number;
  name: string;
  constructor(readonly id: string, o: LockOptions = {}) {
    this.locked = o.locked ?? true; this.key = o.key ?? null; this.difficulty = o.difficulty ?? 2; this.strength = o.strength ?? 3; this.name = o.name ?? id;
  }
}

export interface UseResult {
  /** True when the door or container may be opened now. */
  opened: boolean;
  /** 'open' (it was not locked), 'unlocked' (the key was used), 'locked' (it stays shut). */
  reason: 'open' | 'unlocked' | 'locked';
  /** When it stays locked and a key is the way: the item that would open it (to show "needs the shed key"). */
  need?: string;
  name: string;
}

/** An attempt to pick a lock, advanced by `update(dt)` while the player keeps at it. */
export class LockPick {
  /** 0..1; at 1 the lock is open. */
  progress = 0;
  done = false;
  /** The pick snapped (a `lockpick` item was used up); start a new attempt to try again. */
  broken = false;
  constructor(private lock: Lock, private inv: Inventory, private skill: number, private random: () => number) {}
  /** Seconds a full attempt takes with no accident. */
  get seconds(): number { return 2.5 * this.lock.difficulty / this.skill; }
  update(dt: number): this {
    if (this.done || this.broken) return this;
    this.progress = Math.min(1, this.progress + dt / this.seconds);
    // the pick can snap: more likely on a hard lock, less with skill (a rate per second, so frame rate does not matter)
    const rate = 0.045 * this.lock.difficulty / this.skill;
    if (this.random() < 1 - Math.exp(-rate * dt)) { this.broken = true; this.inv.take('lockpick'); return this; }
    if (this.progress >= 1) { this.done = true; this.lock.locked = false; }
    return this;
  }
}

/** Every lock in the world, by id. */
export class Locks {
  readonly locks = new Map<string, Lock>();
  add(id: string, o: LockOptions = {}): Lock { const l = new Lock(id, o); this.locks.set(id, l); return l; }
  get(id: string): Lock | undefined { return this.locks.get(id); }
  remove(id: string): boolean { return this.locks.delete(id); }
  /** Is there a lock with this id and is it locked? (No lock = not locked.) */
  isLocked(id: string): boolean { return this.locks.get(id)?.locked ?? false; }
  lock(id: string): boolean { const l = this.locks.get(id); if (!l) return false; l.locked = true; return true; }
  unlock(id: string): boolean { const l = this.locks.get(id); if (!l) return false; l.locked = false; return true; }

  /** The player uses it: opens when it is not locked, unlocks with the right key (kept), else stays shut and says what is needed. */
  use(id: string, inv: Inventory): UseResult {
    const l = this.locks.get(id);
    if (!l) return { opened: true, reason: 'open', name: id };
    if (!l.locked) return { opened: true, reason: 'open', name: l.name };
    if (l.key && inv.has(l.key)) { l.locked = false; return { opened: true, reason: 'unlocked', name: l.name }; }
    return { opened: false, reason: 'locked', need: l.key ?? undefined, name: l.name };
  }

  /** Start picking a lock: null when there is none, it is already open, it cannot be picked (`difficulty` 0) or the player has no `lockpick` item. */
  startPick(id: string, inv: Inventory, o: { skill?: number; random?: () => number } = {}): LockPick | null {
    const l = this.locks.get(id);
    if (!l || !l.locked || l.difficulty <= 0 || !inv.has('lockpick')) return null;
    return new LockPick(l, inv, Math.max(0.1, o.skill ?? 1), o.random ?? Math.random);
  }

  /** Break it open with `strength` (a bullet 1, a crowbar 3...). Succeeds when the strength beats the lock's (which varies a little each try). `noise` 0..1 is how loud it was. */
  force(id: string, strength: number, random: () => number = Math.random): { opened: boolean; noise: number } {
    const l = this.locks.get(id);
    if (!l || !l.locked) return { opened: !!l && !l.locked, noise: 0 };
    if (l.strength <= 0) return { opened: false, noise: 0.5 };
    if (strength >= l.strength * (0.6 + 0.8 * random())) { l.locked = false; return { opened: true, noise: 1 }; }
    return { opened: false, noise: 0.6 };
  }

  /** The locked state of every lock, for a saved game (the rules come from your code: call `add` again, then `load`). */
  toJSON(): Record<string, boolean> { return Object.fromEntries([...this.locks].map(([k, l]) => [k, l.locked])); }
  load(state: Record<string, boolean>): void { for (const [k, locked] of Object.entries(state)) { const l = this.locks.get(k); if (l) l.locked = locked; } }
}

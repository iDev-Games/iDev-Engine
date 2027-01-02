/**
 * Things in a game as plain data: a registry of KINDS (how to make one, read it, write it) and the live ENTITIES of those kinds, each with a stable string id. `snapshot()` is a
 * JSON-able description of the whole game that `restore()` puts back, which is what a save file is and what a joining player is sent. World changes that are not entities
 * (a felled tree, an opened door) are FACTS: a key and a JSON value.
 *
 * ```ts
 * engine.entities.define<Crate, { p: number[] }>('crate', {
 *   spawn: (s) => makeCrate(s.p), despawn: (c) => c.remove(),
 *   get: (c) => ({ p: [...c.body.position] }), set: (c, s) => c.body.setTransform(s.p as [number, number, number]),
 * });
 * engine.entities.spawn('crate', { p: [4, 1, 8] }, { id: 'crate:1' });
 * engine.entities.setFact('tree:12,40', 'felled');
 * saveGame('slot1', engine.entities.snapshot());
 * ```
 * @experimental
 */

/** How a field is drawn between two network updates: `lerp` numbers and arrays of numbers (default), `angle` radians by the short way, `quat` a quaternion, `step` no blending. */
export type FieldBlend = 'lerp' | 'angle' | 'quat' | 'step';

export type EntityState = Record<string, unknown>;

export interface EntityKind<T = unknown, S extends object = EntityState, I = unknown> {
  /** Make the object (meshes, bodies) for this state. */
  spawn(state: S, id: string): T;
  /** Remove what `spawn` made. */
  despawn?(obj: T, id: string): void;
  /** The object's current state as plain JSON data. */
  get(obj: T): S;
  /** Put the object into this state. */
  set(obj: T, state: S): void;
  /** How fields blend between network updates (numbers and number arrays default to `lerp`, everything else to `step`). */
  blend?: Partial<Record<keyof S & string, FieldBlend>>;
  /** Fields written to saves and `snapshot()` (default: all). */
  save?: readonly (keyof S & string)[];
  /** Apply one frame of a player's controls: what the host does with them, and what the player's own screen does at once. */
  control?(obj: T, input: I, dt: number): void;
  /**
   * Who simulates an entity a player owns. `host` (default): the player sends controls, the host runs `control`, the player predicts and is corrected; `control` must move the
   * object completely by itself (a `CharacterController`, a drone). `owner`: the player simulates it and sends its state; for things the physics world steps (a `Vehicle`).
   */
  authority?: 'host' | 'owner';
}

export interface EntityInfo<T = unknown> { id: string; kind: string; owner: string | null; obj: T }
export interface SpecEntity { id: string; kind: string; owner?: string; state: EntityState }
/** A whole game as data. `v` is the format version. */
export interface WorldSpec { v: 1; entities: SpecEntity[]; facts: Record<string, unknown> }

export class Entities {
  private kinds = new Map<string, EntityKind<unknown, EntityState, unknown>>();
  private live = new Map<string, EntityInfo>();
  /** Entries of kinds this program does not know: kept so that saving again does not lose them. */
  private unknown = new Map<string, SpecEntity>();
  private facts = new Map<string, unknown>();
  private serial = 0;
  private spawnSubs: ((e: EntityInfo) => void)[] = [];
  private despawnSubs: ((id: string) => void)[] = [];
  private factSubs: ((key: string, value: unknown) => void)[] = [];

  /** Register how a kind of thing is made, read and written. */
  define<T, S extends object = EntityState, I = unknown>(name: string, kind: EntityKind<T, S, I>): this {
    this.kinds.set(name, kind as unknown as EntityKind<unknown, EntityState, unknown>);
    return this;
  }

  kind(name: string): EntityKind<unknown, EntityState, unknown> {
    const k = this.kinds.get(name);
    if (!k) throw new Error(`Entities: no kind called "${name}" (defined: ${[...this.kinds.keys()].join(', ') || 'none'})`);
    return k;
  }

  /** Make an entity. Give an `id` that means the same thing on every machine and in every save (`'player:1'`), or get `kind:n`. */
  spawn<T = unknown>(kind: string, state: object, o: { id?: string; owner?: string | null } = {}): T {
    const k = this.kind(kind);
    let id = o.id;
    if (id === undefined) do id = `${kind}:${++this.serial}`; while (this.live.has(id) || this.unknown.has(id));
    if (this.live.has(id)) throw new Error(`Entities: "${id}" already exists`);
    const obj = k.spawn(state as EntityState, id);
    const e: EntityInfo = { id, kind, owner: o.owner ?? null, obj };
    this.live.set(id, e);
    this.unknown.delete(id);
    for (const f of this.spawnSubs) f(e);
    return obj as T;
  }

  despawn(id: string): boolean {
    const e = this.live.get(id);
    if (!e) return this.unknown.delete(id);
    this.live.delete(id);
    this.kind(e.kind).despawn?.(e.obj, id);
    for (const f of this.despawnSubs) f(id);
    return true;
  }

  get<T = unknown>(id: string): T | null { return (this.live.get(id)?.obj as T | undefined) ?? null; }
  info(id: string): EntityInfo | null { return this.live.get(id) ?? null; }
  /** Every entity, or those of one kind. */
  list<T = unknown>(kind?: string): EntityInfo<T>[] {
    const all = [...this.live.values()] as EntityInfo<T>[];
    return kind === undefined ? all : all.filter((e) => e.kind === kind);
  }
  /** The current state of an entity as data. */
  read<S extends object = EntityState>(id: string): S | null {
    const e = this.live.get(id);
    return e ? (this.kind(e.kind).get(e.obj) as S) : null;
  }
  write(id: string, state: object): boolean {
    const e = this.live.get(id);
    if (!e) return false;
    this.kind(e.kind).set(e.obj, state as EntityState);
    return true;
  }

  /** Record a change to the world that is not an entity (`setFact('tree:12,40', 'felled')`); `undefined` removes it. */
  setFact(key: string, value: unknown): void {
    if (value === undefined) { if (!this.facts.delete(key)) return; } else this.facts.set(key, value);
    for (const f of this.factSubs) f(key, value);
  }
  fact<V = unknown>(key: string): V | undefined { return this.facts.get(key) as V | undefined; }
  allFacts(): [string, unknown][] { return [...this.facts]; }

  /** Called for every spawn, despawn and changed fact (also those made by `restore` and by the network). Each returns an unsubscribe function. */
  onSpawn(f: (e: EntityInfo) => void): () => void { this.spawnSubs.push(f); return () => { this.spawnSubs = this.spawnSubs.filter((x) => x !== f); }; }
  onDespawn(f: (id: string) => void): () => void { this.despawnSubs.push(f); return () => { this.despawnSubs = this.despawnSubs.filter((x) => x !== f); }; }
  onFact(f: (key: string, value: unknown) => void): () => void { this.factSubs.push(f); return () => { this.factSubs = this.factSubs.filter((x) => x !== f); }; }

  /** The whole game as JSON-able data. `all` includes the fields a kind leaves out of saves (the network uses it). */
  snapshot(o: { all?: boolean } = {}): WorldSpec {
    const entities: SpecEntity[] = [];
    for (const e of this.live.values()) {
      const k = this.kind(e.kind);
      let state = k.get(e.obj);
      if (!o.all && k.save) state = Object.fromEntries(k.save.map((f) => [f, state[f]]));
      entities.push({ id: e.id, kind: e.kind, ...(e.owner === null ? {} : { owner: e.owner }), state });
    }
    entities.push(...this.unknown.values());
    return JSON.parse(JSON.stringify({ v: 1, entities, facts: Object.fromEntries(this.facts) })) as WorldSpec;
  }

  /** Replace everything with what a snapshot describes. Entities of unknown kinds are kept aside and written out again by the next `snapshot`. */
  restore(spec: WorldSpec): void {
    if (!spec || spec.v !== 1) throw new Error(`Entities.restore: not a version 1 snapshot (v = ${(spec as { v?: unknown } | null)?.v})`);
    this.clear();
    for (const [k, v] of Object.entries(spec.facts ?? {})) this.setFact(k, v);
    for (const s of spec.entities) {
      if (!this.kinds.has(s.kind)) { this.unknown.set(s.id, s); continue; }
      this.spawn(s.kind, s.state, { id: s.id, owner: s.owner ?? null });
    }
  }

  /** Despawn every entity and forget every fact. */
  clear(): void {
    for (const id of [...this.live.keys()]) this.despawn(id);
    this.unknown.clear();
    for (const k of [...this.facts.keys()]) this.setFact(k, undefined);
  }
}

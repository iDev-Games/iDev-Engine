/**
 * Multiplayer over `Entities`: one end is the HOST and owns the truth; clients are sent what exists, then updates at `rate` per second, and draw other things `delay` seconds
 * in the past so they move smoothly. A player's own entity answers at once: controls are applied locally and checked against the host (`authority: 'host'`, replayed after a
 * correction), or the player simulates it and tells the host (`authority: 'owner'`). GPU effects are not sent: send an EVENT and let each machine make its own explosion.
 *
 * ```ts
 * const net = new NetSession(engine.entities, await webSocketTransport('ws://localhost:8787', { room, host }), { host });
 * net.onJoin = (id) => engine.entities.spawn('player', { p: [0, 0, 0] }, { id: 'player:' + id, owner: id });
 * net.onLeave = (id) => engine.entities.despawn('player:' + id);
 * engine.onFrame((dt) => { net.control('player:' + net.id, controls(), dt); net.update(dt); });
 * net.on('boom', (p) => engine.explode(...p));   net.emit('boom', [4, 1, 9, 3]);
 * ```
 * @experimental
 */
import type { FieldBlend, Entities, EntityInfo, Spec, State } from './entities';
import type { Transport } from './transport';

export interface NetOptions {
  /** This end owns the truth. */
  host?: boolean;
  /** Updates per second each way (default 20). */
  rate?: number;
  /** How far in the past other things are drawn, seconds (default 0.1; at least two updates). */
  delay?: number;
  /**
   * Host: what each player is told about (default: everything). Called for every player and entity at each update; entities a player owns are always sent. With many players this
   * is what keeps the traffic down: `interest: (id, e, s) => near(engine.entities.read('player:' + id), s, 120)`. Facts and events are not filtered.
   */
  interest?: (player: string, entity: EntityInfo, state: State) => boolean;
}

export interface NetStats {
  players: number;
  /** Characters of message text sent and received. */
  sent: number;
  received: number;
  /** Seconds between sending a control frame and seeing the host's answer (clients). */
  roundTrip: number;
  /** How far the host last moved this player's predicted entity, in units of the first numeric field. */
  correction: number;
}

type Frame = [seq: number, dt: number, input: unknown];
interface Sample { t: number; s: State }

type Message =
  | { k: 'hi'; t: number; spec: Spec }
  | { k: 's'; t: number; ack: number; e: [string, State][] }
  | { k: 'spawn'; id: string; kind: string; owner: string | null; state: State }
  | { k: 'despawn'; id: string }
  | { k: 'fact'; key: string; value?: unknown }
  | { k: 'ev'; name: string; data: unknown }
  | { k: 'in'; t: number; f: [string, Frame[]][]; own: [string, State][] };

const STEP = 1 / 60;       // a predicting player's controls are applied in steps of this, whatever the frame rate
const FULL_EVERY = 2;      // seconds between updates that carry everything
const BUDGET = 1;          // seconds of control frames a client may have saved up (a stalled link delivers them all at once)
const COAST = 0.25;        // seconds a remote thing keeps moving when its next update is late

// states are rounded to 0.001; controls are sent exactly, or the host would move a player by slightly more or less than they predicted
const rounded = (_k: string, v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v);
const encode = (m: Message) => JSON.stringify(m, m.k === 'in' ? undefined : rounded);

export class NetSession {
  /** Host: a player arrived (spawn their things here) or left. Client: the host went away. */
  onJoin: ((id: string) => void) | null = null;
  onLeave: ((id: string) => void) | null = null;
  onDisconnect: ((reason: string) => void) | null = null;
  /** Client: the host's world has arrived. */
  onReady: (() => void) | null = null;
  readonly host: boolean;
  readonly stats: NetStats = { players: 0, sent: 0, received: 0, roundTrip: 0, correction: 0 };
  /** Client: true once the host's world has arrived. */
  ready: boolean;

  private rate: number;
  private delay: number;
  private time = 0;
  private sendAcc = 0;
  private fullAt = 0;
  private offset: number | null = null;
  private peers = new Set<string>();
  /** Host, with `interest`: the entities each player currently has. */
  private known = new Map<string, Set<string>>();
  private interest: NetOptions['interest'];
  /** Host: events for a player whose world has not been sent yet. */
  private joining = new Map<string, Message[]>();
  private lastSent = new Map<string, string>();
  private buffers = new Map<string, Sample[]>();
  private handlers = new Map<string, ((data: never, from: string) => void)[]>();
  private unsubscribe: (() => void)[] = [];
  /** Client: control frames the host has not answered yet, per entity. */
  private pending = new Map<string, { seq: number; dt: number; input: unknown; at: number }[]>();
  private unsent = new Map<string, Frame[]>();
  /** Client: time not yet stepped, and buttons pressed since the last step. */
  private held = new Map<string, { acc: number; pressed: Record<string, true> }>();
  private seq = 0;
  /** Host: per player, the last frame applied and how much time they may still spend. */
  private acked = new Map<string, number>();
  private budget = new Map<string, number>();
  private applying = false;

  constructor(readonly entities: Entities, readonly transport: Transport, o: NetOptions = {}) {
    this.host = !!o.host;
    this.ready = this.host;
    this.rate = o.rate ?? 20;
    this.delay = o.delay ?? Math.max(0.1, 2 / this.rate);
    this.interest = o.interest;
    transport.onMessage = (from, text) => this.receive(from, text);
    transport.onPeer = (id, joined) => this.peer(id, joined);
    transport.onClose = (reason) => { this.ready = false; this.onDisconnect?.(reason); };
    if (this.host) {
      this.unsubscribe = [
        entities.onSpawn((e) => {
          const state = entities.kind(e.kind).get(e.obj);
          if (!this.interest) this.broadcast({ k: 'spawn', id: e.id, kind: e.kind, owner: e.owner, state });
          else for (const p of this.peers) if (this.sees(p, e, state)) this.introduce(p, e, state);
        }),
        entities.onDespawn((id) => {
          this.lastSent.delete(id);
          this.buffers.delete(id);
          if (!this.interest) this.broadcast({ k: 'despawn', id });
          else for (const [p, k] of this.known) if (k.delete(id)) this.send(p, { k: 'despawn', id });
        }),
        entities.onFact((key, value) => this.broadcast({ k: 'fact', key, value })),
      ];
    }
  }

  /** This end's id: `'host'`, or what the transport gave. */
  get id(): string { return this.transport.id; }
  get players(): string[] { return [...this.peers]; }

  /**
   * Apply one frame of controls to an entity this player owns, now; and tell the other side. A predicting player's controls run in fixed 60 Hz steps (so a 240 Hz screen
   * sends no more than a 60 Hz one); a `true` field of `input` (a button just pressed) is held until a step has seen it.
   */
  control(entity: string, input: unknown, dt: number): void {
    const e = this.entities.info(entity);
    if (!e || e.owner !== this.id) return;
    const k = this.entities.kind(e.kind);
    if (this.host || (k.authority ?? 'host') === 'owner') { k.control?.(e.obj, input, dt); return; }
    let h = this.held.get(entity);
    if (!h) this.held.set(entity, h = { acc: 0, pressed: {} });
    const fields = typeof input === 'object' && input !== null && !Array.isArray(input) ? input as Record<string, unknown> : null;
    if (fields) for (const [name, v] of Object.entries(fields)) if (v === true) h.pressed[name] = true;
    h.acc = Math.min(h.acc + dt, 0.25);
    while (h.acc >= STEP - 1e-9) {
      h.acc -= STEP;
      this.step(e, entity, fields ? { ...fields, ...h.pressed } : input);
      h.pressed = {};
    }
  }

  private step(e: EntityInfo, entity: string, input: unknown): void {
    const dt = STEP;
    this.entities.kind(e.kind).control?.(e.obj, input, dt);
    const seq = ++this.seq;
    let p = this.pending.get(entity);
    if (!p) this.pending.set(entity, p = []);
    p.push({ seq, dt, input, at: this.time });
    if (p.length > 240) p.shift();
    let u = this.unsent.get(entity);
    if (!u) this.unsent.set(entity, u = []);
    u.push([seq, dt, input]);
  }

  /** Listen for an event by name; returns an unsubscribe function. */
  on<D = unknown>(name: string, fn: (data: D, from: string) => void): () => void {
    const list = this.handlers.get(name) ?? [];
    list.push(fn as (data: never, from: string) => void);
    this.handlers.set(name, list);
    return () => { this.handlers.set(name, (this.handlers.get(name) ?? []).filter((f) => f !== fn)); };
  }

  /** Something that happened. From the host it reaches every player and the host itself (or only `to`); from a client it reaches the host, which decides what to do. */
  emit(name: string, data?: unknown, to?: string): void {
    if (this.host && to !== undefined) {
      if (this.peers.has(to)) this.send(to, { k: 'ev', name, data });
      else this.joining.get(to)?.push({ k: 'ev', name, data });
    }
    else if (this.host) { this.broadcast({ k: 'ev', name, data }); this.dispatch(name, data, this.id); }
    else this.send('host', { k: 'ev', name, data });
  }

  /** Call every frame after `control`: applies what arrived, moves remote things and sends updates. */
  update(dt: number): void {
    this.time += dt;
    for (const [id, b] of this.budget) this.budget.set(id, Math.min(BUDGET, b + dt));
    this.interpolate();
    this.sendAcc += dt;
    const step = 1 / this.rate;
    if (this.sendAcc + 1e-9 < step) return;
    this.sendAcc = Math.min(this.sendAcc - step, step);
    if (this.host) this.sendState(); else if (this.ready) this.sendControls();
    this.stats.players = this.peers.size;
  }

  /** Stop listening and close the connection. */
  close(): void {
    for (const u of this.unsubscribe) u();
    this.unsubscribe = [];
    this.transport.onMessage = this.transport.onPeer = this.transport.onClose = null;
    this.transport.close();
    this.ready = false;
  }

  private send(to: string | null, m: Message): void {
    const text = encode(m.k === 'in' ? { ...m, own: JSON.parse(JSON.stringify(m.own, rounded)) as [string, State][] } : m);
    this.stats.sent += text.length * (to === null ? this.peers.size : 1);
    this.transport.send(to, text);
  }
  private broadcast(m: Message): void { if (this.peers.size) this.send(null, m); }

  private peer(id: string, joined: boolean): void {
    if (!this.host) return;
    if (joined) {
      // the world first, then `peers`: what `onJoin` spawns is sent as ordinary spawns
      const early: Message[] = [];
      this.joining.set(id, early);
      this.onJoin?.(id);
      this.joining.delete(id);
      const spec = this.entities.snapshot({ all: true });
      if (this.interest) {
        spec.entities = spec.entities.filter((s) => { const e = this.entities.info(s.id); return !!e && this.sees(id, e, s.state); });
        this.known.set(id, new Set(spec.entities.map((s) => s.id)));
      }
      this.send(id, { k: 'hi', t: this.time, spec });
      this.peers.add(id);
      this.budget.set(id, BUDGET);
      for (const m of early) this.send(id, m);
    } else if (this.peers.delete(id)) {
      this.budget.delete(id);
      this.known.delete(id);
      this.acked.delete(id);
      this.onLeave?.(id);
    }
  }

  private sees(player: string, e: EntityInfo, s: State): boolean { return e.owner === player || this.interest!(player, e, s); }
  private introduce(player: string, e: EntityInfo, state: State): void {
    this.known.get(player)?.add(e.id);
    this.send(player, { k: 'spawn', id: e.id, kind: e.kind, owner: e.owner, state });
  }

  private dispatch(name: string, data: unknown, from: string): void {
    for (const f of this.handlers.get(name) ?? []) (f as (d: unknown, from: string) => void)(data, from);
  }

  private receive(from: string, text: string): void {
    this.stats.received += text.length;
    let m: Message;
    try { m = JSON.parse(text) as Message; } catch { return; }
    if (this.host) {
      if (!this.peers.has(from)) return;
      if (m.k === 'in') {
        for (const [id, f] of m.f) this.hostControls(from, id, f);
        if (m.own.length) {
          const offset = this.clockFor(from, m.t);
          for (const [id, s] of m.own) {
            const e = this.entities.info(id);
            if (e && e.owner === from && this.entities.kind(e.kind).authority === 'owner') this.push(id, m.t + offset, s);
          }
        }
      } else if (m.k === 'ev') this.dispatch(m.name, m.data, from);
      return;
    }
    if (m.k === 'hi') {
      this.offset = this.time - m.t;
      this.buffers.clear();
      this.entities.restore(m.spec);
      this.ready = true;
      this.onReady?.();
    } else if (m.k === 's') this.clientState(m.t, m.ack, m.e);
    else if (m.k === 'spawn') { if (!this.entities.info(m.id)) this.entities.spawn(m.kind, m.state, { id: m.id, owner: m.owner }); }
    else if (m.k === 'despawn') { this.entities.despawn(m.id); this.buffers.delete(m.id); this.pending.delete(m.id); this.unsent.delete(m.id); this.held.delete(m.id); }
    else if (m.k === 'fact') this.entities.setFact(m.key, m.value);
    else if (m.k === 'ev') this.dispatch(m.name, m.data, from);
  }

  /** Host: the difference between this clock and a client's, for ordering that client's states. The smallest seen is the one least delayed. */
  private clientOffsets = new Map<string, number>();
  private clockFor(from: string, t: number): number {
    const o = this.time - t, best = this.clientOffsets.get(from);
    const v = best === undefined || o < best ? o : best + (o - best) * 0.02;
    this.clientOffsets.set(from, v);
    return v;
  }

  private hostControls(from: string, id: string, frames: Frame[]): void {
    const e = this.entities.info(id);
    if (!e || e.owner !== from) return;
    const k = this.entities.kind(e.kind);
    if ((k.authority ?? 'host') !== 'host') return;
    for (const [seq, dt, input] of frames) {
      if (!(dt > 0 && dt <= 0.1)) continue;
      const have = this.budget.get(from) ?? 0;
      if (have < dt) break;          // more time than has passed: a fast clock, or a cheat
      this.budget.set(from, have - dt);
      k.control?.(e.obj, input, dt);
      this.acked.set(from, seq);
    }
  }

  private sendState(): void {
    const full = this.time >= this.fullAt;
    if (full) this.fullAt = this.time + FULL_EVERY;
    const changed: [string, State][] = [];
    for (const e of this.entities.list()) {
      const s = this.entities.kind(e.kind).get(e.obj), key = encode({ k: 's', t: 0, ack: 0, e: [[e.id, s]] });
      if (!full && this.lastSent.get(e.id) === key) continue;
      this.lastSent.set(e.id, key);
      changed.push([e.id, s]);
    }
    for (const p of this.peers) {
      let list = changed;
      if (this.interest) {
        const known = this.known.get(p)!;
        for (const e of this.entities.list()) {
          const s = this.entities.kind(e.kind).get(e.obj), want = this.sees(p, e, s);
          if (want && !known.has(e.id)) this.introduce(p, e, s);
          else if (!want && known.delete(e.id)) this.send(p, { k: 'despawn', id: e.id });
        }
        list = changed.filter(([id]) => known.has(id));
      }
      this.send(p, { k: 's', t: this.time, ack: this.acked.get(p) ?? 0, e: list });
    }
  }

  private sendControls(): void {
    const f: [string, Frame[]][] = [], own: [string, State][] = [];
    for (const [id, frames] of this.unsent) if (frames.length) { f.push([id, frames]); this.unsent.set(id, []); }
    for (const e of this.entities.list()) if (e.owner === this.id && this.entities.kind(e.kind).authority === 'owner') own.push([e.id, this.entities.kind(e.kind).get(e.obj)]);
    if (f.length || own.length) this.send('host', { k: 'in', t: this.time, f, own });
  }

  private mine(e: EntityInfo): boolean { return e.owner === this.id; }

  private clientState(t: number, ack: number, list: [string, State][]): void {
    const o = this.time - t;
    this.offset = this.offset === null || o < this.offset ? o : this.offset + (o - this.offset) * 0.02;
    const seen = new Set<string>();
    for (const [id, s] of list) {
      seen.add(id);
      const e = this.entities.info(id);
      if (!e) continue;
      if (!this.mine(e)) this.push(id, t, s);
      else if ((this.entities.kind(e.kind).authority ?? 'host') === 'host') this.reconcile(e, s, ack);
    }
    // not in the update = unchanged: say so, or its next move would be blended from long ago
    for (const [id, b] of this.buffers) if (!seen.has(id) && b.length) this.push(id, t, b[b.length - 1].s);
  }

  /** Client: take the host's word for our own entity, then apply the controls it has not seen yet. */
  private reconcile(e: EntityInfo, s: State, ack: number): void {
    const k = this.entities.kind(e.kind);
    const p = this.pending.get(e.id) ?? [];
    while (p.length && p[0].seq <= ack) this.stats.roundTrip = this.time - p.shift()!.at;
    const before = k.get(e.obj);
    k.set(e.obj, s);
    for (const f of p) k.control?.(e.obj, f.input, f.dt);
    this.stats.correction = distance(before, k.get(e.obj));
  }

  private push(id: string, t: number, s: State): void {
    let b = this.buffers.get(id);
    if (!b) this.buffers.set(id, b = []);
    if (b.length && t <= b[b.length - 1].t) return;
    b.push({ t, s });
    if (b.length > 40) b.shift();
  }

  private interpolate(): void {
    if (this.applying) return;
    this.applying = true;
    const at = this.host ? this.time - this.delay : this.offset === null ? null : this.time - this.offset - this.delay;
    if (at !== null) for (const [id, b] of this.buffers) {
      const e = this.entities.info(id);
      if (!e || !b.length) continue;
      while (b.length > 2 && b[1].t <= at) b.shift();
      const a = b[0], c = b[1];
      if (!c || at <= a.t) this.entities.write(id, a.s);
      else this.entities.write(id, mix(a.s, c.s, Math.min(at - a.t, c.t - a.t + COAST) / (c.t - a.t), this.entities.kind(e.kind).blend));
    }
    this.applying = false;
  }
}

/** FieldBlend two states field by field. */
export function mix(a: State, b: State, k: number, blend: Partial<Record<string, FieldBlend>> = {}): State {
  const out: State = {};
  for (const f of Object.keys(b)) {
    const x = a[f], y = b[f], how = blend[f] ?? 'lerp';
    if (how === 'step' || x === undefined) out[f] = k < 1 ? x ?? y : y;
    else if (how === 'angle' && typeof x === 'number' && typeof y === 'number') out[f] = x + Math.atan2(Math.sin(y - x), Math.cos(y - x)) * k;
    else if (how === 'quat' && Array.isArray(x) && Array.isArray(y)) {
      const s = x.reduce((n: number, v: number, i: number) => n + v * (y[i] as number), 0) < 0 ? -1 : 1;
      const q = x.map((v: number, i: number) => v + ((y[i] as number) * s - v) * k);
      const l = Math.hypot(...q) || 1;
      out[f] = q.map((v: number) => v / l);
    } else if (typeof x === 'number' && typeof y === 'number') out[f] = x + (y - x) * k;
    else if (Array.isArray(x) && Array.isArray(y) && x.length === y.length && y.every((v) => typeof v === 'number')) out[f] = x.map((v: number, i: number) => v + ((y[i] as number) - v) * k);
    else out[f] = k < 1 ? x : y;
  }
  return out;
}

/** Distance between the first numeric-array fields of two states (positions, by convention). */
function distance(a: State, b: State): number {
  for (const f of Object.keys(a)) {
    const x = a[f], y = b[f];
    if (Array.isArray(x) && Array.isArray(y) && typeof x[0] === 'number') return Math.hypot(...x.map((v: number, i: number) => v - (y[i] as number)));
  }
  return 0;
}

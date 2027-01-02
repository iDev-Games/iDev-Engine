/**
 * How messages get between players. A `Transport` is one end: it has an id, sends text to one peer or to all, and reports peers coming and going. The host's id is always `'host'`;
 * clients only ever talk to the host. `webSocketTransport` connects through the relay (`idev-engine relay`); `loopback` joins several ends inside one page or test, with
 * simulated delay and loss. Both deliver reliably and in order, as a WebSocket does.
 * @experimental
 */
export interface Transport {
  /** This end's id (`''` until connected). */
  readonly id: string;
  onMessage: ((from: string, message: string) => void) | null;
  onPeer: ((id: string, joined: boolean) => void) | null;
  onClose: ((reason: string) => void) | null;
  /** `to` null = everyone (from a client that is the host). */
  send(to: string | null, message: string): void;
  close(): void;
}

export interface LoopbackOptions {
  /** One-way delay in seconds. */
  latency?: number;
  /** Extra random one-way delay up to this many seconds. */
  jitter?: number;
  /** Share of packets "lost", 0..1. As over TCP, a lost packet arrives one retransmission later and holds back those behind it. */
  loss?: number;
  random?: () => number;
}

export interface Loopback {
  host: Transport;
  /** A new client end (its join reaches the host after the delay). */
  connect(): Transport;
  /** Advance the pretend network by `dt` seconds, delivering what is due. */
  update(dt: number): void;
  /** Bytes sent so far, by the sender's id. */
  sent: Map<string, number>;
}

/** A host and any number of clients in one program: tests, split screen, and measuring what a slow network does to a game. */
export function loopback(o: LoopbackOptions = {}): Loopback {
  const latency = o.latency ?? 0, jitter = o.jitter ?? 0, loss = o.loss ?? 0, random = o.random ?? Math.random;
  let now = 0, serial = 0, order = 0;
  const ends = new Map<string, Transport>();
  const queue: { at: number; order: number; run: () => void }[] = [];
  const last = new Map<string, number>();
  const sent = new Map<string, number>();
  const later = (channel: string, run: () => void) => {
    let at = now + latency + random() * jitter;
    if (loss > 0 && random() < loss) at += 2 * latency + 0.05;
    at = Math.max(at, last.get(channel) ?? 0);          // in order
    last.set(channel, at);
    queue.push({ at, order: order++, run });
  };
  const make = (id: string): Transport => {
    const t: Transport = {
      id, onMessage: null, onPeer: null, onClose: null,
      send(to, message) {
        if (!ends.has(id)) return;
        const targets = id !== 'host' ? ['host'] : to === null ? [...ends.keys()].filter((k) => k !== 'host') : [to];
        for (const target of targets) {
          sent.set(id, (sent.get(id) ?? 0) + message.length);
          later(`${id}>${target}`, () => ends.get(target)?.onMessage?.(id, message));
        }
      },
      close() {
        if (!ends.delete(id)) return;
        if (id === 'host') for (const [k, e] of ends) later(`host>${k}`, () => e.onClose?.('the host left'));
        else later(`${id}>host`, () => ends.get('host')?.onPeer?.(id, false));
      },
    };
    ends.set(id, t);
    return t;
  };
  const host = make('host');
  return {
    host, sent,
    connect() {
      const id = `p${++serial}`;
      const t = make(id);
      later(`${id}>host`, () => ends.get('host')?.onPeer?.(id, true));
      return t;
    },
    update(dt) {
      const end = now + dt;
      for (;;) {
        let best = -1;
        for (let i = 0; i < queue.length; i++) {
          const q = queue[i];
          if (q.at <= end && (best < 0 || q.at < queue[best].at || (q.at === queue[best].at && q.order < queue[best].order))) best = i;
        }
        if (best < 0) break;
        const q = queue.splice(best, 1)[0];
        now = Math.max(now, q.at);
        q.run();
      }
      now = end;
    },
  };
}

/** Connect through a relay: `webSocketTransport('ws://localhost:8787', { room: 'abc', host: true })`. Resolves once the relay has given this end its id. */
export function webSocketTransport(url: string, o: { room?: string; host?: boolean; token?: string } = {}): Promise<Transport> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    u.searchParams.set('room', o.room ?? 'lobby');
    u.searchParams.set('role', o.host ? 'host' : 'join');
    if (o.token) u.searchParams.set('token', o.token);
    const ws = new WebSocket(u);
    let id = '', closed = false;
    const t: Transport = {
      get id() { return id; },
      onMessage: null, onPeer: null, onClose: null,
      send(to, message) { if (ws.readyState === 1) ws.send(o.host ? `${to ?? '*'}\n${message}` : message); },
      close() { closed = true; ws.close(); },
    };
    // relay frames: "+id" welcome, ">id" a player joined, "<id" left, "!reason" refused; anything else is "from\nmessage"
    const early: (() => void)[] = [];
    let listening = false;
    const deliver = (f: () => void) => { if (listening) f(); else early.push(f); };
    ws.onmessage = (ev) => {
      const s = String(ev.data);
      if (s[0] === '+') {
        id = s.slice(1);
        resolve(t);
        queueMicrotask(() => queueMicrotask(() => { listening = true; for (const f of early.splice(0)) f(); }));
      } else if (s[0] === '>') deliver(() => t.onPeer?.(s.slice(1), true));
      else if (s[0] === '<') deliver(() => t.onPeer?.(s.slice(1), false));
      else if (s[0] === '!') { closed = true; reject(new Error(`relay: ${s.slice(1)}`)); ws.close(); }
      else { const i = s.indexOf('\n'); deliver(() => t.onMessage?.(s.slice(0, i), s.slice(i + 1))); }
    };
    ws.onerror = () => { if (!id) reject(new Error(`could not reach the relay at ${url} (start one with: npx idev-engine relay)`)); };
    ws.onclose = (ev) => {
      // closed before the welcome: without this the caller would wait for ever
      if (!id) reject(new Error(ev.reason ? `relay: ${ev.reason}` : `the relay at ${url} closed the connection`));
      else if (!closed) t.onClose?.(ev.reason || 'connection lost');
    };
  });
}

/**
 * Finding each other by room name with no server of your own: `nostrTransport` passes small messages through several public Nostr relays at once (free, run by strangers, no
 * guarantee). It is a `Transport`, meant for the introductions of `p2pTransport`, not for game data: the relays limit how much may be sent. Messages are encrypted with a key
 * made from the game's id, the room and the password, so the relays cannot read them; anyone who knows all three can.
 * @experimental
 */
import { hex, publicKey, sha256, sign } from './schnorr';
import type { Transport } from './transport';

export const DEFAULT_RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://nostr.mom', 'wss://relay.snort.social'];
const KIND = 21474;        // 20000-29999: relays pass these on and do not store them

export interface RoomOptions {
  /** A name that is yours, so that other games' rooms of the same name are not yours. */
  app: string;
  room: string;
  password?: string;
  host?: boolean;
  /** Public relays to use (all at once). */
  relays?: readonly string[];
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function nostrTransport(o: RoomOptions): Promise<Transport> {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const pub = hex(publicKey(secret));
  const id = o.host ? 'host' : 'p' + hex(crypto.getRandomValues(new Uint8Array(6)));
  const topic = hex(await sha256(`idev:${o.app}:${o.room}`)).slice(0, 32);
  const key = await crypto.subtle.importKey('raw', (await sha256(`idev-key:${o.app}:${o.room}:${o.password ?? ''}`)) as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);

  const sockets: WebSocket[] = [];
  const seen = new Set<string>();
  const peers = new Set<string>();
  let closed = false, out = Promise.resolve();

  const t: Transport = {
    id, onMessage: null, onPeer: null, onClose: null,
    send(to, message) {
      out = out.then(() => post(to ?? '*', message)).catch(() => {});
    },
    close() { closed = true; for (const s of sockets) s.close(); },
  };

  async function post(to: string, d: string) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify({ to, from: id, d }))));
    const e = { pubkey: pub, created_at: Math.floor(Date.now() / 1000), kind: KIND, tags: [['t', topic]], content: b64(Uint8Array.from([...iv, ...sealed])) };
    const hash = await sha256(JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content]));
    const text = JSON.stringify(['EVENT', { ...e, id: hex(hash), sig: hex(await sign(hash, secret)) }]);
    for (const s of sockets) if (s.readyState === 1) s.send(text);
  }

  async function receive(raw: string) {
    let m: unknown;
    try { m = JSON.parse(raw); } catch { return; }
    if (!Array.isArray(m) || m[0] !== 'EVENT') return;
    const e = m[2] as { id: string; content: string };
    if (seen.has(e.id)) return;              // every relay delivers its own copy
    seen.add(e.id);
    let body: { to: string; from: string; d: string };
    try {
      const data = unb64(e.content);
      body = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, key, data.slice(12)))) as typeof body;
    } catch { return; }                      // someone else's room, or the wrong password
    if (body.from === id || (body.to !== id && body.to !== '*')) return;
    if (o.host && !peers.has(body.from)) { peers.add(body.from); t.onPeer?.(body.from, true); }
    t.onMessage?.(body.from, body.d);
  }

  const relays = o.relays ?? DEFAULT_RELAYS;
  await new Promise<void>((resolve, reject) => {
    let open = 0, failed = 0;
    const timer = setTimeout(() => (open ? resolve() : reject(new Error('no public relay answered: check the connection, or use invite codes'))), 5000);
    for (const url of relays) {
      let s: WebSocket;
      try { s = new WebSocket(url); } catch { failed++; continue; }
      sockets.push(s);
      let opened = false;
      s.onopen = () => {
        opened = true;
        s.send(JSON.stringify(['REQ', 'r', { kinds: [KIND], '#t': [topic], since: Math.floor(Date.now() / 1000) - 30 }]));
        if (++open === Math.min(2, relays.length)) { clearTimeout(timer); resolve(); }
      };
      s.onmessage = (ev) => void receive(String(ev.data));
      s.onerror = () => {};
      s.onclose = () => {
        if (!opened && ++failed === relays.length) { clearTimeout(timer); reject(new Error('no public relay could be reached: use invite codes')); }
        else if (opened && --open === 0 && !closed) t.onClose?.('lost every public relay');
      };
    }
  });
  return t;
}

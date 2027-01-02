/**
 * Direct player-to-player connections (WebRTC). Game data goes straight between browsers; something only has to carry one short message each way to introduce them:
 *
 * - invite codes, nothing else needed: the host `invite()`s and sends the code; the friend `joinCode`s it and sends back the reply; the host `accept`s it.
 * - any `Transport` as the introducer: `p2pTransport(await nostrTransport({ app, room, host }))` (no server of yours) or `p2pTransport(await webSocketTransport(url, ...))` (your relay,
 *   with `fallback: true` passing game data through it for players who cannot connect directly).
 *
 * Some pairs of networks cannot connect directly at all (strict mobile and office NATs). Only a TURN server (`iceServers`) or a relay fallback fixes that.
 * @experimental
 */
import type { Transport } from './transport';

export const STUN: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];

export interface P2POptions {
  host?: boolean;
  /** STUN (and your TURN) servers. */
  iceServers?: RTCIceServer[];
  /** Seconds to wait for a direct connection (default 10). */
  timeout?: number;
  /** When no direct connection can be made, send the game data through the introducer. Only with your own relay. */
  fallback?: boolean;
}

const PIECE = 16000;       // a data channel message every browser accepts

/** One data channel as text in, text out, cutting long messages into pieces. */
function framed(ch: RTCDataChannel, receive: (s: string) => void, welcome?: (id: string) => void): (s: string) => void {
  let half = '';
  ch.onmessage = (ev) => {
    const s = String(ev.data);
    if (s[0] === '#') welcome?.(s.slice(1));
    else if (s[0] === '+') half += s.slice(1);
    else { const all = half + s.slice(1); half = ''; receive(all); }
  };
  return (s) => {
    if (ch.readyState !== 'open') return;
    let i = 0;
    for (; s.length - i > PIECE; i += PIECE) ch.send('+' + s.slice(i, i + PIECE));
    ch.send('.' + s.slice(i));
  };
}

// ---- codes: a connection description, compressed, as text that can be pasted into a chat
async function pack(d: RTCSessionDescriptionInit): Promise<string> {
  const stream = new Blob([JSON.stringify([d.type, d.sdp])]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return btoa(String.fromCharCode(...new Uint8Array(await new Response(stream).arrayBuffer()))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function unpack(code: string): Promise<RTCSessionDescriptionInit> {
  try {
    const data = Uint8Array.from(atob(code.trim().replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const [type, sdp] = JSON.parse(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text()) as [RTCSdpType, string];
    return { type, sdp };
  } catch { throw new Error('that is not a whole invite code'); }
}
/** The description once the browser has found its addresses (so that one message carries them all). */
async function gathered(pc: RTCPeerConnection): Promise<string> {
  if (pc.iceGatheringState !== 'complete') await new Promise<void>((resolve) => {
    const done = () => { if (pc.iceGatheringState === 'complete') resolve(); };
    pc.addEventListener('icegatheringstatechange', done);
    setTimeout(resolve, 2500);
  });
  return pack(pc.localDescription!);
}

export interface Invite {
  /** Send this to one friend. */
  code: string;
  /** Give it the reply they send back. */
  accept(reply: string): Promise<void>;
  cancel(): void;
}

export interface P2PHost extends Transport {
  /** A code for one more player (host only). */
  invite(): Promise<Invite>;
}

interface Link { send: (s: string) => void; close: () => void }

/** The host end: players arrive through `invite()` or through an introducer. */
export function p2pHost(o: P2POptions = {}): P2PHost & { attach(id: string, link: Link): void; detach(id: string): void; has(id: string): boolean } {
  const links = new Map<string, Link>();
  let serial = 0;
  const t = {
    id: 'host',
    onMessage: null as Transport['onMessage'], onPeer: null as Transport['onPeer'], onClose: null as Transport['onClose'],
    send(to: string | null, message: string) {
      if (to === null) for (const l of links.values()) l.send(message);
      else links.get(to)?.send(message);
    },
    close() { for (const l of [...links.values()]) l.close(); links.clear(); },
    has: (id: string) => links.has(id),
    attach(id: string, link: Link) { links.set(id, link); t.onPeer?.(id, true); },
    detach(id: string) { if (links.delete(id)) t.onPeer?.(id, false); },
    async invite(id = `p${++serial}`): Promise<Invite> {
      const pc = new RTCPeerConnection({ iceServers: o.iceServers ?? STUN });
      const ch = pc.createDataChannel('game');            // reliable and in order, as the session expects
      const send = framed(ch, (s) => t.onMessage?.(id, s));
      const link: Link = { send, close: () => pc.close() };
      const drop = () => { pc.close(); if (links.get(id) === link) t.detach(id); };
      ch.onopen = () => { ch.send('#' + id); t.attach(id, link); };
      ch.onclose = drop;
      pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') drop(); };
      await pc.setLocalDescription(await pc.createOffer());
      return {
        code: await gathered(pc),
        accept: async (reply) => { await pc.setRemoteDescription(await unpack(reply)); },
        cancel: () => pc.close(),
      };
    },
  };
  return t;
}

export interface Joining {
  /** Send this back to the host. */
  reply: string;
  /** Resolves when the direct connection opens. */
  connected: Promise<Transport>;
}

/** The friend's end of an invite code. */
export async function joinCode(code: string, o: P2POptions = {}): Promise<Joining> {
  const pc = new RTCPeerConnection({ iceServers: o.iceServers ?? STUN });
  let send: (s: string) => void = () => {};
  let listener: Transport['onMessage'] = null;
  const early: string[] = [];
  let closed = false;
  const t: Transport = {
    id: '',
    get onMessage() { return listener; },
    set onMessage(f) { listener = f; if (f) for (const s of early.splice(0)) f('host', s); },
    onPeer: null, onClose: null,
    send: (_to, message) => send(message),
    close: () => { closed = true; pc.close(); },
  };
  const connected = new Promise<Transport>((resolve, reject) => {
    const lost = () => {
      if (closed) return;
      closed = true;
      pc.close();
      t.onClose?.('connection lost');
      reject(new Error('could not connect directly to the host (a strict network on one side needs a TURN server or a relay)'));
    };
    pc.ondatachannel = (ev) => {
      const ch = ev.channel;
      send = framed(ch, (s) => (listener ? listener('host', s) : early.push(s)), (id) => { (t as { id: string }).id = id; resolve(t); });
      ch.onclose = lost;
    };
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') lost(); };
  });
  connected.catch(() => {});
  await pc.setRemoteDescription(await unpack(code));
  await pc.setLocalDescription(await pc.createAnswer());
  return { reply: await gathered(pc), connected };
}

type Intro = { p: 'hello' } | { p: 'offer' | 'answer'; code: string } | { p: 'relay' } | { p: 'm'; d: string };

/** A direct connection introduced over another transport. `o.host` must match the introducer's. */
export async function p2pTransport(introducer: Transport | readonly Transport[], o: P2POptions = {}): Promise<Transport> {
  const vias = ([] as Transport[]).concat(introducer as Transport[]);
  const via = vias[0];
  const say = (to: string, m: Intro, on = via) => on.send(to, JSON.stringify(m));
  const timeout = (o.timeout ?? 10) * 1000;

  if (o.host) {
    const host = p2pHost(o);
    const invites = new Map<string, Invite>();
    const relayed = new Set<string>();
    vias.forEach((v, n) => {
      const tag = vias.length > 1 ? `${n}.` : '';                 // two introducers may both call someone "p1"
      v.onMessage = (from, text) => {
        const id = tag + from;
        const m = JSON.parse(text) as Intro;
        if (m.p === 'hello' && !invites.has(id)) {
          invites.set(id, null as unknown as Invite);             // one is being made
          void (host.invite as (id: string) => Promise<Invite>)(id).then((i) => { invites.set(id, i); say(from, { p: 'offer', code: i.code }, v); });
        } else if (m.p === 'hello') { const i = invites.get(id); if (i) say(from, { p: 'offer', code: i.code }, v); }
        else if (m.p === 'answer') void invites.get(id)?.accept(m.code).catch(() => {});
        else if (m.p === 'relay' && o.fallback) { invites.get(id)?.cancel(); relayed.add(id); host.attach(id, { send: (d) => say(from, { p: 'm', d }, v), close: () => {} }); }
        else if (m.p === 'm' && relayed.has(id)) host.onMessage?.(id, m.d);
      };
      // leaving the introducer is normal once connected directly: only players who never got that far, or whose data goes through it, are gone
      v.onPeer = (from, joined) => {
        if (joined) return;
        const id = tag + from;
        if (relayed.delete(id)) host.detach(id);
        else if (!host.has(id)) invites.get(id)?.cancel();
        invites.delete(id);
      };
    });
    const close = host.close.bind(host);
    host.close = () => { close(); for (const v of vias) v.close(); };
    return host;
  }

  return new Promise<Transport>((resolve, reject) => {
    let done = false, answering = false;
    const hello = setInterval(() => { if (!answering) say('host', { p: 'hello' }); }, 2000);
    const stop = () => { done = true; clearInterval(hello); clearTimeout(timer); };
    const giveUp = () => {
      if (done) return;
      stop();
      if (!o.fallback) { via.close(); reject(new Error(answering ? 'found the host but could not connect directly (strict network: add a TURN server or a relay)' : 'no host found in that room')); return; }
      const t: Transport = {
        id: via.id, onMessage: null, onPeer: null, onClose: null,
        send: (_to, d) => say('host', { p: 'm', d }),
        close: () => via.close(),
      };
      via.onMessage = (_from, text) => { const m = JSON.parse(text) as Intro; if (m.p === 'm') t.onMessage?.('host', m.d); };
      via.onClose = (r) => t.onClose?.(r);
      resolve(t);
      setTimeout(() => say('host', { p: 'relay' }), 0);       // after the caller has attached its listeners
    };
    const timer = setTimeout(giveUp, timeout);
    via.onMessage = (_from, text) => {
      const m = JSON.parse(text) as Intro;
      if (m.p !== 'offer' || answering || done) return;
      answering = true;
      void joinCode(m.code, o).then(async (j) => {
        say('host', { p: 'answer', code: j.reply });
        const direct = await j.connected;
        if (done) { direct.close(); return; }
        stop();
        const t = direct;
        via.onMessage = via.onClose = null;
        via.close();
        resolve(t);
      }).catch(giveUp);
    };
    say('host', { p: 'hello' });
  });
}

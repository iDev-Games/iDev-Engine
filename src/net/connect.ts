/**
 * One call for the usual ways of getting players together:
 *
 * ```ts
 * const transport = await connect({ app: 'my-game', room: 'abc', host: true });                          // no server: players connect directly
 * const transport = await connect({ app: 'my-game', room: 'abc', relay: 'wss://my.server' });            // everything through your relay or game server
 * const transport = await connect({ app: 'my-game', room: 'abc', relay: 'wss://my.server', direct: true }); // direct when possible, your relay when not
 * ```
 * @experimental
 */
import { p2pTransport } from './p2p';
import { nostrTransport } from './signal';
import { webSocketTransport, type Transport } from './transport';

/** A hosted introducer shared by every game (`tools/matchmaker`), tried before the public relays. Empty until one is deployed. */
export const PUBLIC_MATCHMAKER = '';

export interface ConnectOptions {
  /** A name that is yours: rooms of other games with the same room name are not yours. */
  app: string;
  room: string;
  host?: boolean;
  /** Direct connections only: both sides must give the same. */
  password?: string;
  /** Your relay or game server. Without it, players connect directly to the host and nothing of yours is needed. */
  relay?: string;
  /** With `relay`: connect directly when possible and use the relay for the players who cannot. */
  direct?: boolean;
  /** Sign-in token for a game server's `authenticate`. */
  token?: string;
  /** An introducer for direct connections (a deployed `tools/matchmaker`); `''` = only the public relays. */
  matchmaker?: string;
  /** Public Nostr relays to introduce through; `false` = none. */
  publicRelays?: readonly string[] | false;
  /** Your STUN / TURN servers. */
  iceServers?: RTCIceServer[];
  /** Seconds to wait for a connection (default 10). */
  timeout?: number;
}

export async function connect(o: ConnectOptions): Promise<Transport> {
  const room = `${o.app}:${o.room}`.slice(0, 64);
  const p2p = { host: o.host, iceServers: o.iceServers, timeout: o.timeout };
  if (o.relay) {
    const via = await webSocketTransport(o.relay, { room, host: o.host, token: o.token });
    return o.direct ? p2pTransport(via, { ...p2p, fallback: true }) : via;
  }
  const ways: (() => Promise<Transport>)[] = [];
  const matchmaker = o.matchmaker ?? PUBLIC_MATCHMAKER;
  if (matchmaker) ways.push(() => webSocketTransport(matchmaker, { room, host: o.host }));
  if (o.publicRelays !== false) ways.push(() => nostrTransport({ app: o.app, room: o.room, password: o.password, host: o.host, relays: o.publicRelays || undefined }));
  if (!ways.length) throw new Error('connect: no way to find each other (give a relay, a matchmaker or public relays)');

  let failure: unknown;
  if (o.host) {
    // listen everywhere at once, so a player can come by whichever way works for them
    const open: Transport[] = [];
    for (const r of await Promise.allSettled(ways.map((w) => w()))) if (r.status === 'fulfilled') open.push(r.value); else failure = r.reason;
    if (!open.length) throw failure;
    return p2pTransport(open, p2p);
  }
  for (const way of ways) {
    try {
      const via = await way();
      try { return await p2pTransport(via, p2p); }
      catch (e) { via.close(); throw e; }
    } catch (e) { failure = e; }
  }
  throw failure;
}

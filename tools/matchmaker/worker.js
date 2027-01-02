/**
 * The free introducer for iDev Engine games, as a Cloudflare Worker: players meet here by room name, swap one short message each way, and then connect to each other directly.
 * It speaks the relay's protocol, so `webSocketTransport` and `p2pTransport` work with it unchanged, but it is NOT a relay: messages are small and few, so game data cannot be
 * sent through it. One Durable Object per room; the sockets hibernate, so an idle room costs nothing. Deploy: `npx wrangler deploy` in this folder.
 */
const MAX_PLAYERS = 32;
const MAX_MESSAGE = 8000;          // characters: a connection description is about 1,000
const PER_MINUTE = 60;             // messages a player may send; the host may send this per player in the room

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('iDev Engine matchmaker: connect with a WebSocket, ?room=NAME&role=host|join');
    // ALLOWED_ORIGINS (wrangler.toml [vars]) limits it to your own sites. A browser cannot fake its origin, so other people's web games are kept out; other programs can.
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (allowed.length && !allowed.includes(request.headers.get('Origin'))) return new Response('this matchmaker is private', { status: 403 });
    const room = (url.searchParams.get('room') || 'lobby').slice(0, 64);
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(request);
  },
};

export class Room {
  constructor(state) { this.state = state; }

  sockets(tag) { return this.state.getWebSockets(tag).filter((w) => w.readyState === 1); }

  async fetch(request) {
    const host = new URL(request.url).searchParams.get('role') === 'host';
    const [client, server] = Object.values(new WebSocketPair());
    const refuse = (why) => {
      server.accept();
      server.send(`!${why}`);
      server.close(1008, why);
      return new Response(null, { status: 101, webSocket: client });
    };
    const owner = this.sockets('host')[0];
    if (host && owner) return refuse('that room already has a host');
    if (!host && !owner) return refuse('no host in that room yet');
    if (!host && this.state.getWebSockets().length >= MAX_PLAYERS) return refuse('that room is full');
    const id = host ? 'host' : 'p' + [...crypto.getRandomValues(new Uint8Array(6))].map((v) => v.toString(16).padStart(2, '0')).join('');
    this.state.acceptWebSocket(server, [id]);
    server.serializeAttachment({ id, since: Date.now(), sent: 0 });
    server.send(`+${id}`);
    if (!host) owner.send(`>${id}`);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, data) {
    const a = ws.deserializeAttachment();
    const now = Date.now();
    if (now - a.since > 60_000) { a.since = now; a.sent = 0; }
    const limit = a.id === 'host' ? PER_MINUTE * Math.max(1, this.state.getWebSockets().length - 1) : PER_MINUTE;
    if (typeof data !== 'string' || data.length > MAX_MESSAGE || ++a.sent > limit) { ws.close(1008, 'introductions only: too much was sent'); return; }
    ws.serializeAttachment(a);
    if (a.id !== 'host') { this.sockets('host')[0]?.send(`${a.id}\n${data}`); return; }
    const i = data.indexOf('\n');
    if (i < 0) return;
    const to = data.slice(0, i), text = `host\n${data.slice(i + 1)}`;
    if (to === '*') { for (const w of this.sockets()) if (w !== ws) w.send(text); }
    else if (to !== 'host') this.sockets(to)[0]?.send(text);
  }

  webSocketClose(ws) {
    const a = ws.deserializeAttachment();
    if (a.id !== 'host') { this.sockets('host')[0]?.send(`<${a.id}`); return; }
    for (const w of this.state.getWebSockets()) if (w !== ws) try { w.close(1001, 'the host left'); } catch { /* already gone */ }
  }

  webSocketError(ws) { this.webSocketClose(ws); }
}

#!/usr/bin/env node
/**
 * The server for multiplayer games, two ways:
 *   RELAY (default): a player's tab is the host; this only passes messages between the players of a room. It holds no game state.
 *   DEDICATED (`game` option): the game runs HERE, in Node, for MMO-like games: always on, one world per room, players cannot be the host. See `startGameServer`.
 *
 *   node tools/netserver.mjs [--port 8787]          (installed package: npx idev-engine relay)
 *
 * Connect with ?room=NAME&role=host|join (`webSocketTransport` does). Behind a TLS proxy it serves wss:// for pages on https://.
 * Frames to a client: "+id" welcome, ">id" joined, "<id" left, "!reason" refused, else "from\nmessage". From the host: "to\nmessage" ("*" = everyone).
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

/** Start a relay. Resolves when listening: `{ port, rooms(), close() }`. `port: 0` picks a free one. */
export function startRelay({ port = 8787, maxPlayers = 16, maxRooms = 200, maxMessage = 256 * 1024, log = () => {}, game = null, authenticate = null, latency = 0, loss = 0 } = {}) {
  const { WebSocketServer } = require('ws');
  const rooms = new Map();          // name -> { host, clients: Map(id -> socket), serial }
  const server = new WebSocketServer({ port, maxPayload: maxMessage });
  // a connection that stops answering pings is gone even if nothing ever said so (a pulled cable, a dead phone)
  const beat = setInterval(() => { for (const c of server.clients) { if (c.silent) c.terminate(); else { c.silent = true; c.ping(); } } }, 5000);
  beat.unref?.();
  const send = (ws, text) => {
    if (ws.readyState !== 1) return;
    if (ws.bufferedAmount > 4 * 1024 * 1024) { ws.close(1013, 'too slow'); return; }     // a reader that never catches up would hold the relay's memory
    if (!latency && !loss) { ws.send(text); return; }
    // for tests (`idev-engine net`): every message waits, a "lost" one waits for a resend, and none overtakes another, as over TCP
    const now = Date.now();
    ws.due = Math.max(ws.due ?? 0, now + latency + (Math.random() < loss ? 2 * latency + 50 : 0));
    setTimeout(() => { if (ws.readyState === 1) ws.send(text); }, ws.due - now);
  };
  // a room whose host is this program: the transport the game's NetSession is given
  const makeGameRoom = (name) => {
    const room = { host: null, clients: new Map(), serial: 0, transport: null };
    room.transport = {
      id: 'host', onMessage: null, onPeer: null, onClose: null,
      send(to, message) {
        const text = `host\n${message}`;
        if (to === null) for (const c of room.clients.values()) send(c, text);
        else { const c = room.clients.get(to); if (c) send(c, text); }
      },
      close() { rooms.delete(name); for (const c of room.clients.values()) c.close(1001, 'room closed'); },
    };
    rooms.set(name, room);
    game(name, room.transport);
    log(`room ${name}: started`);
    return room;
  };
  server.on('connection', async (ws, req) => {
    ws.on('pong', () => { ws.silent = false; });
    const q = new URL(req.url, 'ws://relay').searchParams;
    const name = (q.get('room') || 'lobby').slice(0, 64), host = q.get('role') === 'host';
    const refuse = (why) => { send(ws, `!${why}`); ws.close(1008, why); };
    ws.on('error', () => {});
    let user = null;
    const held = [];
    if (authenticate && !host) {
      const hold = (d) => held.push(d);
      ws.on('message', hold);
      try { user = await authenticate(q.get('token') || '', name); } catch (e) { log(`sign-in failed: ${e.message}`); }
      ws.off('message', hold);
      if (typeof user !== 'string' || !/^[\w.:@-]{1,64}$/.test(user) || user === 'host') return refuse('sign-in refused');
      if (ws.readyState !== 1) return;
    }
    let room = rooms.get(name);
    if (game) {
      if (host) return refuse('this server runs the game itself: join, do not host');
      if (!room) { if (rooms.size >= maxRooms) return refuse('the server is full'); room = makeGameRoom(name); }
    }
    if (host) {
      // a host that had players and has said nothing for 3 s is frozen (a suspended tab stays connected): the next in line may have the room
      if (room?.served && Date.now() - room.said > 3000) {
        const old = room;
        rooms.delete(name);
        for (const c of old.clients.values()) c.close(1001, 'the host left');
        old.host.close(1001, 'replaced');
        room = undefined;
        log(`room ${name}: the silent host was replaced`);
      }
      if (room) return refuse(`room "${name}" already has a host`);
      if (rooms.size >= maxRooms) return refuse('the relay is full');
      room = { host: ws, clients: new Map(), serial: 0, served: false, said: Date.now() };
      const mine = room;
      rooms.set(name, room);
      send(ws, '+host');
      log(`room ${name}: hosted`);
      ws.on('message', (data) => {
        mine.said = Date.now();
        const s = data.toString(), i = s.indexOf('\n');
        if (i < 0) return;
        const to = s.slice(0, i), text = `host\n${s.slice(i + 1)}`;
        if (to === '*') for (const c of room.clients.values()) send(c, text);
        else { const c = room.clients.get(to); if (c) send(c, text); }
      });
      ws.on('close', () => {
        if (rooms.get(name) !== mine) return;
        rooms.delete(name);
        for (const c of room.clients.values()) c.close(1001, 'the host left');
        log(`room ${name}: closed`);
      });
      return;
    }
    if (!room) return refuse(`no host in room "${name}" yet`);
    if (room.clients.size >= (game ? maxPlayers : maxPlayers - 1) && !(user && room.clients.has(user))) return refuse(`room "${name}" is full`);
    // a signed-in player keeps their name as their id, so what they own is theirs again next time
    const id = user ?? `p${++room.serial}`;
    const joined = (yes) => { if (room.transport) room.transport.onPeer?.(id, yes); else send(room.host, `${yes ? '>' : '<'}${id}`); };
    const old = room.clients.get(id);
    if (old) { room.clients.delete(id); old.close(1008, 'signed in again elsewhere'); joined(false); }
    room.clients.set(id, ws);
    room.served = true;
    send(ws, `+${id}`);
    joined(true);
    log(`room ${name}: ${id} joined`);
    const pass = (data) => {
      if (room.clients.get(id) !== ws) return;
      if (room.transport) room.transport.onMessage?.(id, data.toString()); else send(room.host, `${id}\n${data.toString()}`);
    };
    ws.on('message', pass);
    for (const d of held) pass(d);
    ws.on('close', () => {
      if (room.clients.get(id) !== ws) return;
      room.clients.delete(id);
      joined(false);
      log(`room ${name}: ${id} left`);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', () => resolve({
      port: server.address().port,
      rooms: () => [...rooms].map(([name, r]) => ({ name, players: r.clients.size + 1 })),
      close: () => new Promise((done) => { clearInterval(beat); for (const c of server.clients) c.terminate(); server.close(() => done()); }),
    }));
  });
}

/**
 * A dedicated game server. `game(room, transport)` is called the first time someone joins a room: make your entities and a host `NetSession` there, drive it with a timer, and
 * the rest is the same game code as in the browser. `authenticate(token, room)` returns the player's own stable id (or null to refuse).
 *
 *   startGameServer({ port: 8787, game: (room, transport) => { const world = new Entities(); ...; new NetSession(world, transport, { host: true }); } });
 */
export function startGameServer(options) {
  if (typeof options?.game !== 'function') throw new Error('startGameServer: give a `game(room, transport)` function');
  return startRelay({ maxPlayers: 200, ...options });
}

/** Keep JSON on disk: `load()` returns what was saved (or `fallback`), `save(value)` replaces it without ever leaving half a file. */
export function fileStore(path) {
  const fs = require('node:fs');
  return {
    load(fallback = null) {
      try { return JSON.parse(fs.readFileSync(path, 'utf8')); }
      catch (e) { if (e.code === 'ENOENT') return fallback; throw new Error(`fileStore: ${path} cannot be read (${e.message}); not starting over it`); }
    },
    save(value) { fs.mkdirSync(require('node:path').dirname(path), { recursive: true }); fs.writeFileSync(`${path}.tmp`, JSON.stringify(value)); fs.renameSync(`${path}.tmp`, path); },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--port');
  const r = await startRelay({ port: i > 0 ? Number(process.argv[i + 1]) : Number(process.env.PORT) || 8787, log: (s) => console.log(s) });
  console.log(`relay listening on ws://localhost:${r.port}`);
}

import { createRequire } from 'node:module';
import { Entities } from '../../src/net/entities';
import { loopback, type Loopback, type Transport } from '../../src/net/transport';
import { NetSession } from '../../src/net/session';

let failed = 0;
const check = (name: string, ok: boolean, info: unknown = '') => { if (!ok) failed++; console.log(ok ? 'PASS' : 'FAIL', name, typeof info === 'string' ? info : JSON.stringify(info)); };

interface Walker { p: number[]; score: number }
const game = () => {
  const en = new Entities();
  en.define<Walker, Walker, { x: number }>('walker', {
    spawn: (s) => ({ p: [...s.p], score: s.score }), get: (o) => ({ p: [...o.p], score: o.score }), set: (o, s) => { o.p = [...s.p]; o.score = s.score; },
    control: (o, i, dt) => { o.p[0] += i.x * 10 * dt; },
  });
  return en;
};

// a stand-in for a relay room: one host at a time
let room: Loopback | null = null;
const reconnect = async (host: boolean): Promise<Transport> => {
  if (host) { if (room) throw new Error('already hosted'); room = loopback({ latency: 0.03 }); return room.host; }
  if (!room) throw new Error('no host');
  return room.connect();
};
const o = { reconnect, hostWait: 0.3, retry: 0.02, grace: 1, hostTimeout: 2 };

const worlds = [game(), game(), game()];
const nets: NetSession[] = [];
const left: string[] = [], joined: string[] = [];
const referee = (i: number) => {
  const w = worlds[i], n = nets[i];
  n.onJoin = (id) => { joined.push(id); w.spawn('walker', { p: [0, 0, 0], score: 0 }, { id: 'player:' + id, owner: id }); };
  n.onLeave = (id) => { left.push(id); w.despawn('player:' + id); };
};
const alive = new Set<number>();
const step = async (seconds: number) => {
  for (let i = 0; i < seconds * 60; i++) {
    room?.update(1 / 60);
    for (const k of alive) { const n = nets[k]; n.control('player:' + n.id, { x: 1 }, 1 / 60); n.update(1 / 60); }
    if (i % 6 === 0) await new Promise((r) => setTimeout(r, 5));
  }
};

nets[0] = new NetSession(worlds[0], await reconnect(true), { ...o, host: true });
alive.add(0);
referee(0);
worlds[0].spawn('walker', { p: [0, 0, 0], score: 0 }, { id: 'player:' + nets[0].id, owner: nets[0].id });
let promoted = 0;
for (const i of [1, 2]) {
  nets[i] = new NetSession(worlds[i], await reconnect(false), o);
  nets[i].onPromoted = () => { promoted = i; referee(i); };
  alive.add(i);
  await step(1);
}
worlds[0].write('player:' + nets[2].id, { p: [50, 0, 0], score: 7 });
worlds[0].setFact('door', 'open');
await step(1);
const ids = nets.map((n) => n.id);
check('everyone has a lasting id', new Set(ids).size === 3 && ids.every((i) => i !== 'host'), ids);

// the host goes
const leave = async (i: number, next: () => boolean) => {
  alive.delete(i);
  const gone = room!;
  nets[i].close();
  room = null;
  for (let k = 0; k < 40 && !next(); k++) { gone.update(0.1); await step(0.2); }
};
joined.length = 0;
await leave(0, () => nets[1].host && nets[2].ready);
await step(2);
check('the longest-joined player becomes host', promoted === 1 && nets[1].host && !nets[2].host, { promoted });
check('the other rejoins with the same id', nets[2].ready && nets[2].id === ids[2] && nets[1].players.includes(ids[2]), nets[1].players);
check('they are not joined twice', joined.length === 0, joined);
const mine = worlds[1].get<Walker>('player:' + ids[2]);
check('score and facts survive', mine?.score === 7 && worlds[2].fact('door') === 'open', mine);
check("the old host's character is removed", !worlds[1].get('player:' + ids[0]) && !worlds[2].get('player:' + ids[0]) && left.includes(ids[0]), left);
const before = worlds[1].get<Walker>('player:' + ids[2])!.p[0];
await step(1);
const other = (en: Entities) => en.get<Walker>('player:' + ids[1])!.p[0];
check('play carries on', worlds[1].get<Walker>('player:' + ids[2])!.p[0] > before + 5 && Math.abs(other(worlds[2]) - other(worlds[1])) < 3, { moved: worlds[1].get<Walker>('player:' + ids[2])!.p[0] - before, seenBy2: other(worlds[2]), at: other(worlds[1]) });

// and again: the last player is left alone
await leave(1, () => nets[2].host);
await step(1.5);
check('a second migration works', nets[2].host && worlds[2].get<Walker>('player:' + ids[2])!.score === 7 && !worlds[2].get('player:' + ids[1]), nets[2].players);
nets[2].close();

// ---- the same through a real relay: the room must be free for the next host
{
  (globalThis as { WebSocket?: unknown }).WebSocket ??= createRequire(process.cwd() + '/package.json')('ws');
  const { startRelay } = await import(process.argv[2]);
  const { webSocketTransport } = await import('../../src/net/transport');
  const relay = await startRelay({ port: 0 });
  const join = (host: boolean) => webSocketTransport(`ws://localhost:${relay.port}`, { room: 'm', host });
  const w = [game(), game()], n: NetSession[] = [];
  n[0] = new NetSession(w[0], await join(true), { host: true, reconnect: join, hostWait: 0.3, retry: 0.05 });
  n[0].onJoin = (id) => w[0].spawn('walker', { p: [0, 0, 0], score: 3 }, { id: 'player:' + id, owner: id });
  n[1] = new NetSession(w[1], await join(false), { reconnect: join, hostWait: 0.3, retry: 0.05 });
  const run = async (which: number[], ms: number) => { for (let t = 0; t < ms; t += 16) { for (const k of which) n[k].update(0.016); await new Promise((r) => setTimeout(r, 16)); } };
  await run([0, 1], 600);
  const id = n[1].id;
  n[0].close();
  await run([1], 1500);
  check('through a relay: the player takes over the room', n[1].host && n[1].id === id && w[1].get<Walker>('player:' + id)?.score === 3, { host: n[1].host, rooms: relay.rooms() });
  n[1].close();

  // a host that freezes but stays connected: the relay hands the room on
  const f = [game(), game()], s: NetSession[] = [];
  const again = (host: boolean) => webSocketTransport(`ws://localhost:${relay.port}`, { room: 'frozen', host });
  s[0] = new NetSession(f[0], await again(true), { host: true, reconnect: again, hostWait: 0.3, retry: 0.1, hostTimeout: 4 });
  s[1] = new NetSession(f[1], await again(false), { reconnect: again, hostWait: 0.3, retry: 0.1, hostTimeout: 4 });
  const play = async (which: number[], ms: number) => { const end = Date.now() + ms; let last = Date.now(); while (Date.now() < end) { await new Promise((r) => setTimeout(r, 16)); const now = Date.now(); for (const k of which) s[k].update((now - last) / 1000); last = now; } };
  await play([0, 1], 600);
  await play([1], 7000);                  // the host says nothing more
  check('a frozen host is replaced', s[1].host && s[1].ready, { host: s[1].host, ready: s[1].ready });
  s[0].close();
  s[1].close();
  await relay.close();
}
console.log(failed ? `${failed} FAILED` : 'all passed');
if (failed) process.exitCode = 1;

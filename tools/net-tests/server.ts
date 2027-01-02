import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
(globalThis as { crypto?: unknown }).crypto ??= webcrypto;
(globalThis as { WebSocket?: unknown }).WebSocket ??= createRequire(process.cwd() + '/package.json')('ws');
import { rmSync } from 'node:fs';
import { Entities } from '../../src/net/entities';
import { webSocketTransport, loopback } from '../../src/net/transport';
import { NetSession } from '../../src/net/session';
const { startGameServer, fileStore } = await import(process.argv[2]);
const dir = process.argv[3] ?? (await import('node:os')).tmpdir();
let failed = 0;
const check = (name: string, ok: boolean, info: unknown = '') => { if (!ok) failed++; console.log(ok ? 'PASS' : 'FAIL', name, typeof info === 'string' ? info : JSON.stringify(info)); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Dot = { p: number[] };
const game = () => new Entities().define<Dot, Dot, number>('dot', { spawn: (s) => ({ p: [...s.p] }), get: (o) => ({ p: [...o.p] }), set: (o, s) => { o.p = [...s.p]; }, control: (o, v, dt) => { o.p[0] += v * dt; } });

// ---- interest: a player is only told about what is near
{
  const link = loopback();
  const h = game(), c = game();
  const host = new NetSession(h, link.host, { host: true, interest: (id, _e, s) => Math.abs((s as unknown as Dot).p[0] - h.get<Dot>('me:' + id)!.p[0]) < 10 });
  host.onJoin = (id) => h.spawn('dot', { p: [0] }, { id: 'me:' + id, owner: id });
  h.spawn('dot', { p: [3] }, { id: 'near' });
  h.spawn('dot', { p: [500] }, { id: 'far' });
  const client = new NetSession(c, link.connect());
  const run = (n: number) => { for (let i = 0; i < n; i++) { link.update(1 / 60); host.update(1 / 60); client.update(1 / 60); } };
  run(30);
  check('only near things are sent', !!c.get('near') && !c.get('far') && !!c.get('me:p1'), c.list().map((e) => e.id));
  h.get<Dot>('far')!.p[0] = 4; h.get<Dot>('near')!.p[0] = 300; run(30);
  check('they appear and disappear as they move', !c.get('near') && !!c.get('far'), c.list().map((e) => e.id));
  let mine = ''; client.on<string>('note', (d) => (mine = d)); host.emit('note', 'psst', 'p1'); run(10);
  check('an event can go to one player', mine === 'psst');
}

// ---- a dedicated server with sign-in and saving
const store = fileStore(`${dir}/world.json`);
const tokens: Record<string, string> = { 'secret-a': 'alice', 'secret-b': 'bob' };
const boot = async () => {
  const world = game();
  const saved = store.load({ facts: {}, players: {} }) as { facts: Record<string, unknown>; players: Record<string, Dot> };
  let timer: ReturnType<typeof setInterval> | undefined;
  const server = await startGameServer({
    port: 0, authenticate: (t: string) => tokens[t] ?? null,
    game: (_room: string, transport: any) => {
      for (const [k, v] of Object.entries(saved.facts)) world.setFact(k, v);
      const session = new NetSession(world, transport, { host: true });
      session.onJoin = (id) => world.spawn('dot', saved.players[id] ?? { p: [0] }, { id: 'me:' + id, owner: id });
      session.onLeave = (id) => { saved.players[id] = world.read<Dot>('me:' + id)!; world.despawn('me:' + id); store.save({ facts: Object.fromEntries(world.allFacts()), players: saved.players }); };
      timer = setInterval(() => session.update(1 / 60), 16);
    },
  });
  return { world, url: `ws://localhost:${server.port}`, stop: async () => { clearInterval(timer); await server.close(); } };
};
const play = async (url: string, token: string, goal: number, frames: number) => {
  const en = game();
  const net = new NetSession(en, await webSocketTransport(url, { token }));
  for (let i = 0; i < frames; i++) {
    await sleep(16);
    const me = en.get<Dot>('me:' + net.id);
    if (me && me.p[0] < goal - 1e-9) net.control('me:' + net.id, 10, 1 / 60);
    net.update(1 / 60);
  }
  return { en, net };
};
let s = await boot();
const bad = await webSocketTransport(s.url, { token: 'nonsense' }).then(() => '', (e: Error) => e.message);
check('a wrong token is refused', bad.includes('sign-in refused'), bad);
const hostile = await webSocketTransport(s.url, { token: 'secret-a', host: true }).then(() => '', (e: Error) => e.message);
check('nobody can take over as host', hostile.includes('runs the game itself'), hostile);
const a = await play(s.url, 'secret-a', 5, 90);
const where = s.world.get<Dot>('me:alice')?.p[0] ?? -1;
check('signed-in player is known by name and can move', a.net.id === 'alice' && where >= 4.9, { id: a.net.id, where });
s.world.setFact('chest:1', 'open');
const again = await play(s.url, 'secret-a', 0, 30);
check('signing in twice keeps one copy', s.world.list('dot').length === 1, s.world.list('dot').map((e) => e.id));
again.net.close(); a.net.close();
await sleep(150);
await s.stop();
s = await boot();
const back = await play(s.url, 'secret-a', 0, 30);
check('after a server restart the player and the world are as left', Math.abs((back.en.get<Dot>('me:alice')?.p[0] ?? -1) - where) < 0.01 && back.en.fact('chest:1') === 'open', { was: where, now: back.en.get('me:alice'), facts: back.en.allFacts() });
back.net.close();
await sleep(100);
await s.stop();
rmSync(`${dir}/world.json`, { force: true });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);

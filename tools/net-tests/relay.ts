import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
(globalThis as { crypto?: unknown }).crypto ??= webcrypto;
(globalThis as { WebSocket?: unknown }).WebSocket ??= createRequire(process.cwd() + '/package.json')('ws');
import { Entities } from '../../src/net/entities';
import { webSocketTransport } from '../../src/net/transport';
import { NetSession } from '../../src/net/session';

const { startRelay } = await import(process.argv[2]);
const relay = await startRelay({ port: 0, maxPlayers: 3 });
const url = `ws://localhost:${relay.port}`;
let failed = 0;
const check = (name: string, ok: boolean, info: unknown = '') => { if (!ok) failed++; console.log(ok ? 'PASS' : 'FAIL', name, typeof info === 'string' ? info : JSON.stringify(info)); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const game = () => new Entities().define<{ x: number }, { x: number }, number>('dot', { spawn: (s) => ({ ...s }), get: (o) => ({ x: o.x }), set: (o, s) => { o.x = s.x; }, control: (o, v, dt) => { o.x += v * dt; } });

const early = await webSocketTransport(url, { room: 'r' }).then(() => '', (e: Error) => e.message);
check('joining an empty room is refused', early.includes('no host'), early);

const h = game(), c = game();
const host = new NetSession(h, await webSocketTransport(url, { room: 'r', host: true }), { host: true });
host.onJoin = (id) => h.spawn('dot', { x: 0 }, { id: 'dot:' + id, owner: id });
host.onLeave = (id) => h.despawn('dot:' + id);
h.setFact('a', 1);
const client = new NetSession(c, await webSocketTransport(url, { room: 'r' }));
const second = await webSocketTransport(url, { room: 'r', host: true }).then(() => '', (e: Error) => e.message);
check('a second host is refused', second.includes('already has a host'), second);
let driven = 0;
for (let i = 0; i < 60; i++) {
  await sleep(16);
  if (c.get('dot:p1') && i < 40) { client.control('dot:p1', 10, 1 / 60); driven += 10 / 60; }
  host.update(1 / 60); client.update(1 / 60);
}
check('the client got the world', client.ready && c.fact('a') === 1 && !!c.get('dot:p1'), c.snapshot());
check('its controls moved it on the host', Math.abs(h.get<{ x: number }>('dot:p1')!.x - driven) < 0.01, { host: h.get<{ x: number }>('dot:p1')!.x, driven });
const third = await webSocketTransport(url, { room: 'r' });
const fourth = await webSocketTransport(url, { room: 'r' }).then(() => '', (e: Error) => e.message);
check('a full room is refused', fourth.includes('full'), fourth);
third.close();
client.close();
await sleep(150);
check('leaving reaches the host', h.list('dot').length === 0 && host.players.length === 0, host.players);
let gone = '';
const again = new NetSession(game(), await webSocketTransport(url, { room: 'r' }));
again.onDisconnect = (r) => (gone = r);
await sleep(100);
host.close();
await sleep(150);
check('the host leaving reaches the clients', gone === 'the host left', gone);
check('the room is forgotten', relay.rooms().length === 0, relay.rooms());
await relay.close();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);

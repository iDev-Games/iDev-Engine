import { Entities } from '../../src/net/entities';
import { loopback } from '../../src/net/transport';
import { NetSession } from '../../src/net/session';

let failed = 0;
const check = (name: string, ok: boolean, info: unknown = '') => { if (!ok) failed++; console.log(ok ? 'PASS' : 'FAIL', name, typeof info === 'string' ? info : JSON.stringify(info)); };
const rng = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

interface Walker { p: number[]; yaw: number }
interface Keys { x: number; z: number }
const game = () => {
  const en = new Entities();
  for (const [name, authority] of [['walker', 'host'], ['car', 'owner']] as const) {
    en.define<Walker, Walker, Keys>(name, {
      spawn: (s) => ({ p: [...s.p], yaw: s.yaw }), get: (o) => ({ p: [...o.p], yaw: o.yaw }), set: (o, s) => { o.p = [...s.p]; o.yaw = s.yaw; },
      blend: { yaw: 'angle' }, authority, control: (o, i, dt) => { o.p[0] += i.x * 10 * dt; o.p[2] += i.z * 10 * dt; },
    });
  }
  return en;
};

// ---- save and restore
{
  const a = game();
  a.spawn('walker', { p: [1, 0, 2], yaw: 0.5 }, { id: 'w' });
  a.spawn('car', { p: [5, 0, 5], yaw: 1 });
  a.setFact('tree:3,4', 'felled');
  const s = a.snapshot();
  s.entities.push({ id: 'x:1', kind: 'mystery', state: { a: 1 } });
  const b = game();
  b.restore(JSON.parse(JSON.stringify(s)));
  check('snapshot round trip', JSON.stringify(b.snapshot()) === JSON.stringify(s), b.snapshot());
  b.clear();
  check('clear empties', b.snapshot().entities.length === 0 && b.allFacts().length === 0);
}

// ---- a host and two clients on a bad network
for (const net of [{ latency: 0, loss: 0 }, { latency: 0.08, loss: 0.02 }, { latency: 0.15, loss: 0.05 }]) {
  const link = loopback({ ...net, jitter: net.latency / 4, random: rng(7) });
  const h = game(), c1 = game(), c2 = game();
  const host = new NetSession(h, link.host, { host: true });
  h.spawn('walker', { p: [0, 0, 0], yaw: 0 }, { id: 'npc' });
  h.setFact('door:1', 'open');
  host.onJoin = (id) => { h.spawn('walker', { p: [0, 0, 0], yaw: 0 }, { id: 'player:' + id, owner: id }); h.spawn('car', { p: [0, 0, 20], yaw: 0 }, { id: 'car:' + id, owner: id }); };
  host.onLeave = (id) => { h.despawn('player:' + id); h.despawn('car:' + id); };
  const a = new NetSession(c1, link.connect()), b = new NetSession(c2, link.connect());
  const events: string[] = [];
  b.on<string>('boom', (d) => events.push(d));
  host.on<string>('fire', (d) => host.emit('boom', d));
  const dt = 1 / 60;
  let t = 0, err: number[] = [], jumps: number[] = [], prev: number | null = null, corr = 0, own: number[] = [];
  let driven = 0;
  const step = (n: number, moving: boolean) => {
    for (let i = 0; i < n; i++) {
      t += dt;
      link.update(dt);
      const npc = h.get<Walker>('npc')!;
      if (moving) npc.p[0] = t * 5;
      const keys = { x: moving ? 1 : 0, z: moving ? 0.5 : 0 };
      if (moving && c1.get('player:p1')) driven += dt;
      a.control('player:p1', keys, dt);
      a.control('car:p1', keys, dt);
      host.update(dt); a.update(dt); b.update(dt);
      corr = Math.max(corr, a.stats.correction);
      const seen = c2.get<Walker>('npc');
      if (seen && moving && t > 2) { if (prev !== null) jumps.push(seen.p[0] - prev); prev = seen.p[0]; err.push(npc.p[0] - seen.p[0]); }
    }
  };
  step(60 * 6, true);
  a.emit('fire', 'bang');
  step(60 * 3, false);
  const pos = (en: Entities, id: string) => en.get<Walker>(id)?.p.map((v) => +v.toFixed(2));
  const name = `latency ${net.latency * 1000} ms, loss ${net.loss * 100}%`;
  const same = (id: string) => [h, c1, c2].every((e) => e.get(id) && Math.abs(e.get<Walker>(id)!.p[0] - h.get<Walker>(id)!.p[0]) < 0.02 && Math.abs(e.get<Walker>(id)!.p[2] - h.get<Walker>(id)!.p[2]) < 0.02);
  check(`${name}: everyone ends up agreeing`, ['npc', 'player:p1', 'car:p1', 'player:p2'].every(same), { host: pos(h, 'player:p1'), c1: pos(c1, 'player:p1'), c2: pos(c2, 'player:p1'), car: [pos(h, 'car:p1'), pos(c2, 'car:p1')] });
  check(`${name}: player moved exactly as far as they steered`, Math.abs(h.get<Walker>('player:p1')!.p[0] - driven * 10) < 0.2, { host: pos(h, 'player:p1'), steered: +(driven * 10).toFixed(2) });
  const mean = jumps.reduce((s, v) => s + v, 0) / jumps.length, worst = Math.max(...jumps.map((v) => Math.abs(v - mean)));
  check(`${name}: remote motion is smooth`, worst < (net.loss ? 2 : 0.05), { meanPerFrame: +mean.toFixed(4), worstOff: +worst.toFixed(4), behind: +(err.reduce((s, v) => s + v, 0) / err.length / 5).toFixed(3) + ' s' });
  check(`${name}: own entity corrections are small`, corr < 0.05, { corr, roundTrip: +a.stats.roundTrip.toFixed(3) });
  check(`${name}: fact and event arrive`, c2.fact('door:1') === 'open' && events[0] === 'bang', events);
  console.log('     host sent', Math.round(host.stats.sent / t / 2), 'B/s per client; client sent', Math.round(a.stats.sent / t), 'B/s');
  a.close();
  step(60, false);
  check(`${name}: leaving removes the player`, !h.get('player:p1') && !c2.get('player:p1') && !c2.get('car:p1'));
}
console.log(failed ? `${failed} FAILED` : 'all passed');

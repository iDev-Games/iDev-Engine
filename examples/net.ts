import {
  CharacterController, connect, Engine, Entities, Group, loopback, Material, Mesh, NetSession, PhysicsWorld, boxGeometry, cylinderGeometry, proceduralMaterial, sphereGeometry, torusGeometry, type Transport,
} from '../src/index';

// Multiplayer: grab the gold rings before the others do. One player's tab is the HOST (it owns the truth), everyone moves at once on their own screen and is corrected by it.
//   ?host&room=abc            host a room (no server: players connect directly)       ?join&room=abc     join it
//   &relay=ws://localhost:8787   go through a relay instead (npx idev-engine relay); add &direct to connect directly when possible
//   ?local                    a second player inside this page, over a pretend slow network (try the netcode alone)
//   If the host leaves, the longest-joined player takes over and the scores carry on.
//   &bot                      walk by itself (tests and `npm run ai -- net`)
const query = new URLSearchParams(location.search);
const CENTRE = 64;

interface PlayerState { p: number[]; v: number[]; g: boolean; yaw: number; score: number; colour: number }
interface Pad { x: number; z: number; j: boolean }
interface Player { body: CharacterController; mesh: Group | null; yaw: number; score: number; colour: number }

const COLOURS = [0x3f7be0, 0xd8483c, 0x49a84f, 0xe0b53a, 0x9a5bd0, 0x35b6b0, 0xe07a2e, 0xd05a95];

/** The game's rules as entity kinds: the same code on every machine. `engine` draws them; without it they are data and collision only. */
function rules(entities: Entities, physics: PhysicsWorld, engine: Engine | null) {
  entities.define<Player, PlayerState, Pad>('player', {
    spawn: (s) => {
      let mesh: Group | null = null;
      if (engine) {
        mesh = new Group();
        const cloth = new Material({ color: s.colour, roughness: 0.7 }), skin = new Material({ color: 0xe8b894, roughness: 0.8 });
        const body = new Mesh(cylinderGeometry(0.45, 0.55, 2.4, 20), cloth); body.position = [0, 1.3, 0];
        const head = new Mesh(sphereGeometry(0.5, 20, 14), skin); head.position = [0, 2.95, 0];
        const nose = new Mesh(boxGeometry(0.16, 0.16, 0.3), skin); nose.position = [0, 2.95, 0.55];
        mesh.add(body, head, nose);
        engine.scene.add(mesh);
      }
      const player: Player = { body: new CharacterController(physics, { position: s.p as [number, number, number] }), mesh, yaw: s.yaw, score: s.score, colour: s.colour };
      place(player);
      return player;
    },
    despawn: (p) => { if (p.mesh) engine!.scene.remove(p.mesh); },
    get: (p) => ({ p: [...p.body.position], v: [p.body.vx, p.body.vy, p.body.vz], g: p.body.grounded, yaw: p.yaw, score: p.score, colour: p.colour }),
    set: (p, s) => {
      p.body.teleport(s.p as [number, number, number]);
      [p.body.vx, p.body.vy, p.body.vz] = s.v;
      p.body.grounded = s.g;
      p.yaw = s.yaw; p.score = s.score;
      place(p);
    },
    blend: { yaw: 'angle' },
    // one frame of one player's keys: run by the host, and at once by that player's own screen
    control: (p, pad, dt) => {
      const l = Math.hypot(pad.x, pad.z);
      const k = l > 1 ? 9 / l : 9;
      p.body.move(pad.x * k, pad.z * k, dt, pad.j);
      if (l > 0.1) p.yaw = Math.atan2(pad.x, pad.z);
      place(p);
    },
  });
  entities.define<Mesh | null, { p: number[] }>('ring', {
    spawn: (s) => {
      if (!engine) return null;
      const m = new Mesh(torusGeometry(0.8, 0.22, 24, 12), new Material({ color: 0xffc94a, metalness: 1, roughness: 0.25 }));
      m.position = [s.p[0], s.p[1], s.p[2]];
      m.quaternion = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
      engine.scene.add(m);
      return m;
    },
    despawn: (m) => { if (m) engine!.scene.remove(m); },
    get: (m) => ({ p: m ? [...m.position] : [0, 0, 0] }),
    set: () => {},
  });
}

function place(p: Player) {
  if (!p.mesh) return;
  p.mesh.position = [...p.body.position];
  p.mesh.quaternion = [0, Math.sin(p.yaw / 2), 0, Math.cos(p.yaw / 2)];
}

/** Solid things to run around, the same on every machine (not entities: they never change). */
function level(physics: PhysicsWorld, engine: Engine | null) {
  const stone = engine ? proceduralMaterial(engine.device, 'stone', { color: 0xb4aca0 }) : null;
  for (let i = 0; i < 14; i++) {
    const a = i * 2.4, r = 8 + (i % 5) * 3.5, h = 1 + (i % 3);
    const at: [number, number, number] = [CENTRE + Math.cos(a) * r, h / 2, CENTRE + Math.sin(a) * r];
    physics.addBody({ shape: { type: 'box', half: [1.2, h / 2, 1.2] }, position: at, mass: 0 });
    if (engine) { const m = new Mesh(boxGeometry(2.4, h, 2.4), stone!); m.position = at; engine.scene.add(m); }
  }
}

/** What only the host does: players arrive and leave, rings are collected and put back. */
function referee(entities: Entities, net: NetSession, random: () => number) {
  let players = entities.list('player').length;      // not 0 when taking over from a host that left
  const join = (id: string) => {
    const n = players++;
    entities.spawn('player', { p: [CENTRE + Math.cos(n * 1.9) * 4, 0, CENTRE + Math.sin(n * 1.9) * 4], v: [0, 0, 0], g: false, yaw: 0, score: 0, colour: COLOURS[n % COLOURS.length] }, { id: `player:${id}`, owner: id });
  };
  const ring = () => {
    const a = random() * Math.PI * 2, r = 3 + random() * 18;
    entities.spawn('ring', { p: [CENTRE + Math.cos(a) * r, 1.2, CENTRE + Math.sin(a) * r] });
  };
  net.onJoin = join;
  net.onLeave = (id) => entities.despawn(`player:${id}`);
  if (!entities.get(`player:${net.id}`)) join(net.id);
  for (let i = entities.list('ring').length; i < 12; i++) ring();
  return () => {
    for (const r of entities.list('ring')) {
      const at = entities.read<{ p: number[] }>(r.id)!.p;
      for (const e of entities.list<Player>('player')) {
        const p = e.obj.body.position;
        if (Math.hypot(p[0] - at[0], p[2] - at[2]) < 1.5 && Math.abs(p[1] + 1.2 - at[1]) < 2.5) {
          e.obj.score++;
          entities.despawn(r.id);
          ring();
          net.emit('got', at);
          break;
        }
      }
    }
  };
}

async function main() {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas, { particles: false });
  const physics = engine.enablePhysics();
  const entities = engine.entities;
  rules(entities, physics, engine);
  level(physics, engine);
  engine.camera.target = [CENTRE, 1, CENTRE];
  engine.camera.distance = 26;
  engine.camera.pitch = 0.75;
  engine.start();

  const local = query.has('local'), joining = query.has('join');
  if (!local && !joining && !query.has('host')) return menu(engine);

  const room = query.get('room') ?? 'lobby', relay = query.get('relay') ?? undefined;
  const open = (host: boolean) => connect({ app: 'idev-rings', room, host, relay, direct: query.has('direct') });
  let transport: Transport, pretend: ReturnType<typeof loopback> | null = null;
  if (local) { pretend = loopback({ latency: 0.08, jitter: 0.02, loss: 0.02 }); transport = pretend.host; }
  else transport = await open(!joining);
  // `reconnect` is host migration: if the host leaves, someone else opens the same room
  const net = new NetSession(entities, transport, { host: !joining, reconnect: local ? undefined : open });
  let rings: (() => void) | null = null;
  const takeOver = () => {
    rings = referee(entities, net, engine.random);
    engine.keepRunning();                      // switching tabs must not freeze everyone else
  };
  if (!joining) takeOver();
  net.onPromoted = takeOver;
  net.on<number[]>('got', (at) => engine.effects.sparks(at as [number, number, number], 30));
  let gone = '';
  net.onDisconnect = (why) => { gone = why; };

  // ?local: a second player living in this page, with its own copy of the world, as another machine would have
  let other: { net: NetSession; entities: Entities } | null = null;
  if (pretend) {
    const theirs = new Entities(), world = new PhysicsWorld();
    rules(theirs, world, null);
    level(world, null);
    other = { entities: theirs, net: new NetSession(theirs, pretend.connect()) };
  }

  const hud = engine.ui.text('', { anchor: 'top-left' });
  const bot = query.has('bot');
  let t = 0, shown = 0;
  engine.onFrame((dt) => {
    t += dt;
    pretend?.update(dt);
    const me = `player:${net.id}`;
    let pad: Pad;
    if (bot) {
      const phase = t * 0.7 + (net.id === 'host' ? 0 : 2.5);
      pad = { x: Math.cos(phase), z: Math.sin(phase), j: false };
    } else {
      // keys are relative to where the camera looks
      const f = engine.camera.matrices(canvas.clientWidth / Math.max(1, canvas.clientHeight)).forward;
      const l = Math.hypot(f[0], f[2]) || 1, fx = f[0] / l, fz = f[2] / l;
      const x = engine.input.axis('move.x'), y = engine.input.axis('move.y');
      pad = { x: fx * y - fz * x, z: fz * y + fx * x, j: engine.input.pressed('jump') };
    }
    net.control(me, pad, dt);
    net.update(dt);
    rings?.();
    if (other) {
      other.net.control(`player:${other.net.id}`, { x: -Math.sin(t * 0.8), z: Math.cos(t * 0.8), j: false }, dt);
      other.net.update(dt);
    }
    const mine = entities.get<Player>(me);
    if (mine) { const p = mine.body.position; engine.camera.target = [p[0], p[1] + 1.5, p[2]]; }
    if ((shown -= dt) <= 0) {
      shown = 0.25;
      const scores = entities.list<Player>('player').map((e) => `${e.owner === net.id ? 'You' : `Player ${COLOURS.indexOf(e.obj.colour) + 1}`}: ${e.obj.score}`).join('   ');
      hud.set(gone ? `Disconnected: ${gone}` : net.migrating ? 'The host left: finding a new one...' : net.ready ? scores : 'Waiting for the host...');
    }
  });
  Object.assign(window, { __example: { engine, net, entities, other }, __net: net, __started: true });
}

/** No address parameters: ask what to do, then reload with them (so the address can be shared). */
function menu(engine: Engine) {
  const go = (kind: string, room: string) => { location.search = `?${kind}&room=${encodeURIComponent(room)}`; };
  const code = Math.random().toString(36).slice(2, 7);
  engine.ui.menu('Gold rings', [
    { label: `Host a game (room ${code})`, onClick: () => go('host', code) },
    { label: 'Join a game...', onClick: () => { const room = prompt('Room name from the host:'); if (room) go('join', room.trim()); } },
    { label: 'Try it alone (pretend second player)', onClick: () => { location.search = '?local'; } },
  ]);
  Object.assign(window, { __example: { engine }, __started: true });
}

main().catch((e) => {
  const box = document.getElementById('err')!;
  box.style.display = 'grid';
  box.textContent = String(e.message ?? e);
  document.getElementById('idev-loading')?.remove();
});

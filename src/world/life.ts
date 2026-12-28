import type { VillagerOptions } from '../modeling/lowpolyLife';

/**
 * LIFE in the open world: villagers with names, jobs and daily routines you can talk to, and wild animals (deer, rabbits, birds, ducks) that graze, hop, circle, swim and run
 * from you. Pure logic and procedural text (Node-safe): it decides where things are and what they say; the world example draws them (`meshesFromModel(..., { nested: true })`) and
 * poses their joints with the `pose*` functions here. @experimental
 */
const hash = (a: number, b = 0) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };
const rng = (seed: number) => { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const pick = <T,>(a: readonly T[], r: () => number): T => a[Math.floor(r() * a.length) % a.length];
const wrap = (a: number) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };

// ------------------------------------------------------------------------------------------------------------------------------------ people
export type Job = 'farmer' | 'smith' | 'innkeeper' | 'hunter' | 'trader' | 'priest' | 'shepherd' | 'baker' | 'woodcutter';
export interface Persona {
  seed: number; name: string; job: Job; temper: 'cheerful' | 'gruff' | 'shy' | 'wry' | 'chatty';
  age: 'young' | 'adult' | 'old'; look: VillagerOptions;
  /** How far from home they wander, in cells. */
  roam: number;
}
const FIRST = ['Aldric', 'Bryn', 'Cedric', 'Dara', 'Edda', 'Fenn', 'Gwen', 'Hale', 'Isolde', 'Jory', 'Kael', 'Lysa', 'Maren', 'Nolan', 'Orla', 'Perrin', 'Quill', 'Rowan', 'Sela', 'Tamsin', 'Ulric', 'Vesna', 'Wystan', 'Yara', 'Anselm', 'Brenna', 'Corwin', 'Delia', 'Eamon', 'Fiona', 'Garrick', 'Hester', 'Ivo', 'Joan', 'Kit', 'Lena', 'Merek', 'Nessa', 'Osric', 'Petra'];
const LAST = ['Ashby', 'Brook', 'Carter', 'Dunmore', 'Elder', 'Fletcher', 'Greaves', 'Hollis', 'Ironside', 'Kettle', 'Lark', 'Marlow', 'Nettle', 'Oakes', 'Penn', 'Quarry', 'Rook', 'Stone', 'Thatcher', 'Underhill', 'Vane', 'Wren', 'Yarrow'];
const JOBS: Job[] = ['farmer', 'farmer', 'smith', 'innkeeper', 'hunter', 'trader', 'priest', 'shepherd', 'baker', 'woodcutter'];
const TEMPERS: Persona['temper'][] = ['cheerful', 'gruff', 'shy', 'wry', 'chatty'];
const SHIRTS = [0x8a7a5a, 0x5a6e8a, 0x7a4a3e, 0x6a7a4a, 0x9a8a62, 0x6a5a7a, 0x4a6a62, 0xa07048], TROUSERS = [0x4a4036, 0x3a3a44, 0x5a4a38, 0x3e4a3a], HAIRS = [0x2a1e14, 0x4a3322, 0x7a5a30, 0xa87c3c, 0x8a8a88, 0x1a1a1c, 0x6a3a22], SKINS = [0xe0b090, 0xd9a07c, 0xc68a62, 0xa8704c, 0x8a5a3c];

/** A villager from a seed: name, job, temper, age and clothes (the job decides the hat, apron, beard). */
export function makePersona(seed: number, forceJob?: Job): Persona {
  const r = rng(seed * 31 + 7), job = forceJob ?? pick(JOBS, r), temper = pick(TEMPERS, r), age = r() < 0.2 ? 'old' : r() < 0.25 ? 'young' : 'adult';
  const female = r() < 0.5, first = pick(FIRST, r), name = first + ' ' + pick(LAST, r);
  const look: VillagerOptions = { skin: pick(SKINS, r), shirt: pick(SHIRTS, r), trousers: pick(TROUSERS, r), hair: age === 'old' ? 0x9a9a98 : pick(HAIRS, r), hat: 'none', scale: age === 'young' ? 0.88 : 1 };
  if (job === 'farmer' || job === 'shepherd') { look.hat = 'straw'; look.hatColor = 0xc8a85a; }
  if (job === 'hunter') { look.hat = 'hood'; look.hatColor = 0x4a5a3a; look.shirt = 0x5a6a44; }
  if (job === 'woodcutter') { look.hat = 'cap'; look.hatColor = 0x7a3a2a; look.shirt = 0x8a3a30; }
  if (job === 'smith' || job === 'baker' || job === 'innkeeper') look.apron = job === 'smith' ? 0x3a3430 : 0xe8e0d0;
  if (job === 'priest') { look.shirt = 0x2a2a30; look.trousers = 0x2a2a30; look.hat = 'none'; }
  if (job === 'trader') { look.hat = 'cap'; look.hatColor = 0x3a4a6a; }
  look.beard = !female && (age === 'old' || r() < 0.3) && job !== 'priest';
  void female;
  const roam = job === 'hunter' ? 130 : job === 'shepherd' ? 100 : job === 'farmer' ? 70 : job === 'woodcutter' ? 90 : 35;
  return { seed, name, job, temper, age, look, roam };
}

const SYL_A = ['Ash', 'Brook', 'Cold', 'Dun', 'Elm', 'Fair', 'Gray', 'Hollow', 'Iron', 'King', 'Long', 'Mill', 'Oak', 'Red', 'Stone', 'Thorn', 'Wick', 'Wolf', 'Rain', 'Moss'];
const SYL_B = ['ford', 'ton', 'ham', 'wick', 'by', 'stead', 'mere', 'dale', 'field', 'bury', 'haven', 'combe'];
/** The name of a village from its site's seed. */
export function villageName(seed: number): string { const r = rng(Math.floor(seed) * 17 + 3); return pick(SYL_A, r) + pick(SYL_B, r); }

export interface DialogueCtx {
  hour: number; weather: number;
  village: string;
  /** The nearest other village and the nearest water, as compass words and distances in metres (or null). */
  otherVillage: { name: string; dir: string; metres: number } | null;
  water: { dir: string; metres: number; kind: string } | null;
  /** How many buildings stand in this village. */
  houses: number;
}
const compass = (dx: number, dz: number) => { const a = Math.atan2(dx, -dz); const names = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west']; return names[((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8]; };
/** A compass word for the direction from (x0, z0) to (x1, z1) (north is -z). */
export function compassWord(x0: number, z0: number, x1: number, z1: number): string { return compass(x1 - x0, z1 - z0); }

export interface Topic { id: string; label: string }
export const TOPICS: Topic[] = [
  { id: 'who', label: 'Who are you?' }, { id: 'place', label: 'Where am I?' }, { id: 'news', label: 'Any news?' }, { id: 'work', label: 'Tell me about your work.' }, { id: 'way', label: 'Which way to the next village?' }, { id: 'weather', label: 'What do you make of the weather?' }, { id: 'bye', label: 'Goodbye.' },
];
const timeWord = (h: number) => (h < 5 ? 'in the dead of night' : h < 11 ? 'this morning' : h < 14 ? 'at midday' : h < 18 ? 'this afternoon' : h < 22 ? 'this evening' : 'tonight');

/** What a villager says to open the conversation: greeting by the time of day and their temper. */
export function greeting(p: Persona, c: DialogueCtx): string {
  const r = rng(p.seed * 5 + Math.floor(c.hour)), day = c.hour >= 5 && c.hour < 12 ? 'Good morning' : c.hour < 18 ? 'Good day' : c.hour < 22 ? 'Good evening' : 'Late to be wandering';
  const by: Record<Persona['temper'], string[]> = {
    cheerful: [`${day}, friend! Fine company is rare ${timeWord(c.hour)}.`, `Well met! ${day} to you.`],
    gruff: [`${day}. What do you want?`, `Hm. A stranger. ${day}.`],
    shy: [`Oh! ${day}... I did not see you there.`, `Um... ${day}. Can I help you?`],
    wry: [`${day}. You look like someone who is lost, or about to be.`, `Ah, a traveller. ${day}, and mind the roads.`],
    chatty: [`${day}! Come, come, you must tell me where you have been, I have so much to tell you!`, `${day}, ${day}! Sit a moment, talk to me!`],
  };
  return pick(by[p.temper], r);
}

/** The answer to a topic, built from who they are and what is around them. */
export function answer(p: Persona, topic: string, c: DialogueCtx): string {
  const r = rng(p.seed * 13 + topic.length * 7 + Math.floor(c.hour));
  const job: Record<Job, string> = { farmer: 'I farm what the hills allow: oats, barley, a few stubborn turnips', smith: 'I work the forge: horseshoes, hinges, the odd blade when someone pays well', innkeeper: 'I keep the inn and the gossip, and the gossip pays better', hunter: 'I hunt the deer and the rabbit in the woods and bring in what the village needs', trader: 'I carry goods from village to village, wherever the road leads', priest: 'I keep the shrine and sit with the sick and the dying', shepherd: 'I watch the flocks on the high ground, rain or shine', baker: 'I bake before dawn so the village has bread by breakfast', woodcutter: 'I fell the oaks and the spruce, and haul the logs to whoever needs a roof' };
  switch (topic) {
    case 'who': return `${p.name}. ${job[p.job].charAt(0).toUpperCase() + job[p.job].slice(1)}. ${p.age === 'old' ? 'Been here longer than most of the trees.' : p.age === 'young' ? 'Not been at it long, but I am learning.' : 'Born in these parts and likely to die in them.'}`;
    case 'place': return `This is ${c.village}, ${c.houses > 7 ? 'a good-sized village' : 'a small place'}, ${c.houses} roofs by my count. ${c.water ? `There is ${c.water.kind} ${c.water.metres} paces to the ${c.water.dir}.` : 'Mostly woods and meadow round here.'}`;
    case 'news': {
      const items = [
        c.weather > 0.5 ? 'The rain has not let up, and the river is rising.' : 'The weather has been kind this week, which makes me suspicious.',
        c.otherVillage ? `A trader came through from ${c.otherVillage.name}, to the ${c.otherVillage.dir}. Said the road is clear.` : 'Nobody has come through for days.',
        c.water ? `The ${c.water.kind} to the ${c.water.dir} has been full of fish this season.` : 'The deer have been bold this year, grazing right up to the fences.',
        'Someone left a lamp burning by the road last night. We still do not know who.',
        'There was a fox in the henhouse at dawn. Well, we think a fox.',
      ];
      return pick(items, r);
    }
    case 'work': return `${job[p.job].charAt(0).toUpperCase() + job[p.job].slice(1)}. ${p.temper === 'gruff' ? 'It is honest, and it is tiring, and that is all there is to say.' : p.temper === 'cheerful' ? 'And I would not trade it for a king\'s crown!' : p.temper === 'wry' ? 'The pay is poor but the company, as you see, is excellent.' : 'It keeps me busy from first light to dusk.'}`;
    case 'way': return c.otherVillage ? `${c.otherVillage.name} lies to the ${c.otherVillage.dir}, about ${c.otherVillage.metres} paces. Keep to the road and you cannot miss it.` : 'I do not know of another village near. Follow the road and see where it takes you.';
    case 'weather': return c.weather > 0.8 ? 'A storm, and a bad one. Find a roof, friend.' : c.weather > 0.5 ? 'Rain, and more coming. My knees told me yesterday.' : c.weather > 0.2 ? 'Clouds gathering. Could go either way.' : c.hour >= 19 || c.hour < 6 ? 'Clear skies and cold. Good for stars, bad for toes.' : 'Fine and fair. Make the most of it.';
    default: return p.temper === 'gruff' ? 'Mm. Off you go, then.' : p.temper === 'cheerful' ? 'Safe travels, friend! Come back and tell me everything!' : p.temper === 'shy' ? 'Oh. Yes. Goodbye... take care.' : p.temper === 'wry' ? 'Try not to fall in anything.' : 'Goodbye, goodbye! And come again, do!';
  }
}

export interface NpcEnv {
  ground(x: number, z: number): number;
  water(x: number, z: number): number;
  collide(x: number, z: number): [number, number];
  hour: number; weather: number;
  /** The player's position (for turning to face them while they talk). */
  player: [number, number];
  /** Open or close the home door (called when walking through it). */
  door(open: boolean): void;
}
export type NpcState = 'idle' | 'walk' | 'enter' | 'inside' | 'exit' | 'talk';
/**
 * A villager going about the day: from 7 to 19 they wander near home (a few steps, a pause, another few), in the evening or when it rains they walk to their door, open it,
 * go in and are gone (hidden) until morning, then come out again. While you talk they stop and face you. Everything is deterministic from the seed and the clock.
 */
export class Npc {
  x: number; z: number; y = 0; heading: number;
  state: NpcState = 'idle';
  /** Walk cycle phase (cycles) and 0..1 how fast they are going (for the pose). */
  cycle = 0; speed01 = 0;
  /** True while they are inside the building (not drawn). */
  get hidden() { return this.state === 'inside'; }
  private target: [number, number] | null = null;
  private timer = 1;
  private stuck = 0;
  private lastD = Infinity;
  private r: () => number;
  constructor(readonly persona: Persona, readonly home: [number, number], /** Just outside the door. */ readonly doorOut: [number, number], /** Just inside the door. */ readonly doorIn: [number, number], start?: [number, number]) {
    this.x = start?.[0] ?? doorOut[0]; this.z = start?.[1] ?? doorOut[1]; this.heading = hash(persona.seed, 3) * Math.PI * 2;
    this.r = rng(persona.seed * 77 + 5);
  }
  private wantHome(env: NpcEnv) { return env.hour >= 19.5 || env.hour < 6.5 || env.weather > 0.65; }
  private alertAt: [number, number] | null = null; private alertT = 0;
  /** True while they are stopped and turned to something that startled them. */
  get alerted(): boolean { return this.alertT > 0; }
  /** Stop and turn to face a point for a few seconds (a gunshot, a car racing past), then carry on with whatever they were doing. Not while inside or in conversation. */
  alert(x: number, z: number, seconds: number) { if (this.state === 'inside' || this.state === 'talk' || this.state === 'enter' || this.state === 'exit') return; this.alertAt = [x, z]; this.alertT = Math.max(this.alertT, seconds); }
  talk(on: boolean) { if (on) { if (this.state !== 'inside') this.state = 'talk'; } else if (this.state === 'talk') { this.state = 'idle'; this.timer = 4; } }
  update(dt: number, env: NpcEnv) {
    const home = this.wantHome(env);
    if (this.alertT > 0 && this.alertAt && this.state !== 'talk' && this.state !== 'inside') {            // startled: stop, face it, then go on
      this.alertT -= dt; this.face(this.alertAt[0], this.alertAt[1], dt, 7); this.speed01 = 0; this.y = env.ground(this.x, this.z);
      if (this.alertT <= 0) this.alertAt = null;
      return;
    }
    if (this.state === 'talk') { this.face(env.player[0], env.player[1], dt, 4); this.speed01 = 0; this.y = env.ground(this.x, this.z); return; }
    if (this.state === 'inside') { if (!home) { this.state = 'exit'; this.x = this.doorIn[0]; this.z = this.doorIn[1]; env.door(true); this.target = this.doorOut; } return; }
    if (this.state === 'exit') { if (this.go(dt, env, 3.2)) { this.state = 'idle'; this.timer = 2 + this.r() * 4; env.door(false); } return this.settle(env); }
    if (this.state === 'enter') {
      if (this.go(dt, env, 3.2)) { this.state = 'inside'; env.door(false); } return this.settle(env);
    }
    if (home) {                                                                             // time to go home
      const away = Math.hypot(this.x - this.doorOut[0], this.z - this.doorOut[1]);
      if (away < 3.5) { this.state = 'enter'; this.target = this.doorIn; env.door(true); } else { this.state = 'walk'; this.target = this.doorOut; }
    }
    if (this.state === 'idle') {
      this.speed01 = 0; this.timer -= dt;
      if (this.timer <= 0 && !home) {                                                       // pick somewhere to go
        const a = this.r() * Math.PI * 2, d = 8 + this.r() * this.persona.roam, x = this.home[0] + Math.cos(a) * d, z = this.home[1] + Math.sin(a) * d;
        if (env.water(x, z) < 0.4) { this.target = [x, z]; this.state = 'walk'; this.stuck = 0; this.lastD = Infinity; } else this.timer = 1;
      } else this.heading += Math.sin(this.cycle * 0.4 + this.persona.seed) * dt * 0.15;       // a little looking about
    }
    if (this.state === 'walk') {
      if (!this.target) { this.state = 'idle'; return; }
      const arrived = this.go(dt, env, 3.4);
      if (arrived) { if (home && Math.hypot(this.x - this.doorOut[0], this.z - this.doorOut[1]) < 3.5) { this.state = 'enter'; this.target = this.doorIn; env.door(true); } else { this.state = 'idle'; this.timer = 3 + this.r() * 9; } }
    }
    this.settle(env);
  }
  private settle(env: NpcEnv) { this.y = env.ground(this.x, this.z); }
  private face(tx: number, tz: number, dt: number, rate: number) { const want = Math.atan2(tx - this.x, tz - this.z); this.heading += wrap(want - this.heading) * Math.min(1, dt * rate); }
  /** Walk towards the target; returns true on arrival. */
  private go(dt: number, env: NpcEnv, speed: number): boolean {
    const t = this.target; if (!t) return true;
    const dx = t[0] - this.x, dz = t[1] - this.z, d = Math.hypot(dx, dz);
    if (d < 1.2) { this.speed01 = 0; return true; }
    this.face(t[0], t[1], dt, 6);
    const step = Math.min(d, speed * dt), nx = this.x + Math.sin(this.heading) * step, nz = this.z + Math.cos(this.heading) * step;
    const [cx, cz] = this.state === 'idle' || this.state === 'walk' ? env.collide(nx, nz) : [nx, nz];
    if (env.water(cx, cz) > 0.9 && this.state === 'walk') { this.target = null; this.speed01 = 0; return true; }       // not into the water
    this.x = cx; this.z = cz; this.speed01 = Math.min(1, speed / 4); this.cycle += dt * (speed / 3.2) * 0.9;
    this.stuck = d < this.lastD - 0.02 * speed * dt ? 0 : this.stuck + dt; this.lastD = d;
    if (this.stuck > 2.5) { this.stuck = 0; this.lastD = Infinity; return this.state === 'walk'; }                // blocked: give up this walk
    return false;
  }
}

// ------------------------------------------------------------------------------------------------------------------------------------ animals
export type Species = 'deer' | 'rabbit' | 'bird' | 'duck';
export interface AnimalEnv {
  ground(x: number, z: number): number;
  water(x: number, z: number): number;
  /** Things that frighten: the player, a fast car (position and speed in cells/s). */
  threats: { x: number; z: number; speed: number }[];
  hour: number;
}
export type AnimalState = 'graze' | 'walk' | 'flee' | 'hop' | 'rest' | 'fly' | 'swim';
/**
 * A wild animal. Deer graze in herds, wander slowly and bolt when something comes within 40 cells (or a fast car within 70); rabbits nibble and hop and bolt at 22; birds circle
 * high over a centre, flapping; ducks paddle about a lake and swim off when something nears. \`pose*\` functions turn the joints from \`cycle\` and \`speed01\`.
 */
export class Animal {
  x: number; z: number; y = 0; heading: number;
  state: AnimalState;
  cycle = 0; speed01 = 0;
  /** Birds: height above the ground. Ducks: the water level. */
  alt = 0;
  private timer = 2; private target: [number, number] | null = null; private r: () => number; private fleeT = 0; private hopT = 0;
  constructor(readonly species: Species, readonly seed: number, x: number, z: number, /** A herd's leader (followed loosely), a bird flock's centre, a duck's lake centre and radius. */ readonly anchor: { x: number; z: number; r?: number } | null = null, readonly leader: Animal | null = null) {
    this.x = x; this.z = z; this.r = rng(seed * 91 + 11); this.heading = this.r() * Math.PI * 2;
    this.state = species === 'bird' ? 'fly' : species === 'duck' ? 'swim' : 'graze';
    if (species === 'bird') this.alt = 28 + this.r() * 30;
  }
  private threat(env: AnimalEnv, range: number) {
    let best: { x: number; z: number; d: number } | null = null;
    for (const t of env.threats) { const d = Math.hypot(t.x - this.x, t.z - this.z), reach = t.speed > 8 ? range * 1.7 : range; if (d < reach && (!best || d < best.d)) best = { x: t.x, z: t.z, d }; }
    return best;
  }
  update(dt: number, env: AnimalEnv) {
    const sp = this.species;
    if (sp === 'bird') {                                                                        // circle the flock centre
      const c = this.anchor!, a0 = Math.atan2(this.x - c.x, this.z - c.z), w = 0.18 + hash(this.seed) * 0.06, rad = (c.r ?? 40) + hash(this.seed, 2) * 15;
      const a = a0 + w * dt;
      this.x = c.x + Math.sin(a) * rad; this.z = c.z + Math.cos(a) * rad; this.heading = a + Math.PI / 2; this.cycle += dt * (2.4 + hash(this.seed, 5));
      this.y = env.ground(this.x, this.z) + this.alt + Math.sin(this.cycle * 0.3 + this.seed) * 1.5; this.speed01 = 1; return;
    }
    if (sp === 'duck') {
      const c = this.anchor!, th = this.threat(env, 14);
      this.timer -= dt;
      if (th) { const away = Math.atan2(this.x - th.x, this.z - th.z); this.heading += wrap(away - this.heading) * Math.min(1, dt * 4); this.speed01 = 1; this.cycle += dt * 3; this.step(dt, 3.2, env, c); return this.floatY(env); }
      if (this.timer <= 0 || !this.target) { const a = this.r() * Math.PI * 2, d = this.r() * (c.r ?? 20) * 0.7; this.target = [c.x + Math.cos(a) * d, c.z + Math.sin(a) * d]; this.timer = 3 + this.r() * 6; }
      const dx = this.target[0] - this.x, dz = this.target[1] - this.z, dd = Math.hypot(dx, dz);
      if (dd > 1.5) { this.heading += wrap(Math.atan2(dx, dz) - this.heading) * Math.min(1, dt * 2.5); this.step(dt, 1.1, env, c); this.speed01 = 0.4; this.cycle += dt; } else this.speed01 = 0;
      return this.floatY(env);
    }
    // land animals
    const fear = sp === 'deer' ? 40 : 22, th = this.threat(env, fear);
    if (th) { this.state = 'flee'; this.fleeT = 5 + this.r() * 3; const away = Math.atan2(this.x - th.x, this.z - th.z) + (this.r() - 0.5) * 0.6; this.heading += wrap(away - this.heading) * Math.min(1, dt * 6); }
    if (this.state === 'flee') {
      this.fleeT -= dt; if (this.fleeT <= 0) { this.state = 'walk'; this.timer = 3; return; }
      const v = sp === 'deer' ? 13 : 12; this.step(dt, v, env, null); this.speed01 = 1; this.cycle += dt * (sp === 'deer' ? 3.2 : 2.6); return this.settle(env);
    }
    this.timer -= dt;
    if (this.state === 'graze' || this.state === 'rest') {
      this.speed01 = 0;
      if (this.timer <= 0) { const a = this.r() * Math.PI * 2, d = (sp === 'deer' ? 6 : 3) + this.r() * (sp === 'deer' ? 16 : 8); const lead = this.leader ?? this; this.target = [(sp === 'deer' && this.leader ? lead.x : this.x) + Math.cos(a) * d, (sp === 'deer' && this.leader ? lead.z : this.z) + Math.sin(a) * d]; this.state = sp === 'rabbit' ? 'hop' : 'walk'; this.timer = 4 + this.r() * 5; }
    } else if (this.target) {
      const dx = this.target[0] - this.x, dz = this.target[1] - this.z, dd = Math.hypot(dx, dz);
      if (dd < 1.5 || this.timer <= 0) { this.state = 'graze'; this.timer = (sp === 'deer' ? 5 : 3) + this.r() * 8; this.target = null; this.speed01 = 0; }
      else {
        this.heading += wrap(Math.atan2(dx, dz) - this.heading) * Math.min(1, dt * 3);
        if (sp === 'rabbit') { this.hopT += dt; const phase = (this.hopT % 0.7) / 0.7; this.step(dt, phase < 0.5 ? 6 : 0.5, env, null); this.cycle = this.hopT / 0.7; this.speed01 = 0.6; }
        else { this.step(dt, 2.6, env, null); this.speed01 = 0.35; this.cycle += dt * 1.3; }
      }
    }
    this.settle(env);
  }
  private floatY(env: AnimalEnv) { this.y = this.alt + Math.sin(this.cycle * 2 + this.seed) * 0.02; void env; }
  private settle(env: AnimalEnv) { this.y = env.ground(this.x, this.z); }
  private step(dt: number, speed: number, env: AnimalEnv, lake: { x: number; z: number; r?: number } | null) {
    const nx = this.x + Math.sin(this.heading) * speed * dt, nz = this.z + Math.cos(this.heading) * speed * dt;
    if (lake) { if (Math.hypot(nx - lake.x, nz - lake.z) < (lake.r ?? 20) * 0.9) { this.x = nx; this.z = nz; } else this.heading += 1.2 * dt * 3; return; }
    if (env.water(nx, nz) > 0.6) { this.heading += Math.PI * 0.6; return; }                       // not into the water
    this.x = nx; this.z = nz;
  }
}

// ------------------------------------------------------------------------------------------------------------------------------------ poses
export type Euler = [number, number, number];
export type Pose = Record<string, Euler>;
const S = (c: number, phase = 0) => Math.sin((c + phase) * Math.PI * 2);

/** Joint angles for a villager: a walk or idle. Rotation convention: rx > 0 swings a hanging limb backwards (towards -z). */
export function poseVillager(cycle: number, speed01: number, talking = false, t = 0): Pose {
  const a = speed01;
  const arm = (side: number) => [0.9 * a * S(cycle, side * 0.5) * side * -1 * -1 + (talking ? 0 : 0), 0, side * (0.06 + 0.04 * Math.sin(t * 1.2))] as Euler;
  return {
    spine: [0.04 * a + 0.02 * Math.sin(t * 0.9), 0.08 * a * S(cycle), 0],
    head: [-0.03 + 0.05 * Math.sin(t * 0.7) * (1 - a), talking ? 0.15 * Math.sin(t * 1.3) : 0.1 * Math.sin(t * 0.4) * (1 - a), 0],
    legL_u: [-0.75 * a * S(cycle), 0, 0], legR_u: [0.75 * a * S(cycle), 0, 0],
    legL_l: [Math.max(0, 0.9 * a * S(cycle, 0.25)), 0, 0], legR_l: [Math.max(0, -0.9 * a * S(cycle, 0.25)), 0, 0],
    armL_u: [0.7 * a * S(cycle) + (talking ? 0.2 * Math.sin(t * 1.6) : 0), 0, -0.06], armR_u: [-0.7 * a * S(cycle) + (talking ? -0.45 - 0.3 * Math.sin(t * 2.1) : 0), 0, 0.06],
    armL_l: [-0.15 - 0.3 * a, 0, 0], armR_l: [-0.15 - 0.3 * a + (talking ? -0.5 : 0), 0, 0],
    pelvis: [0, 0.06 * a * S(cycle), 0],
    _bob: [0.05 * a * Math.abs(S(cycle)), 0, 0], _arm: arm(1),
  };
}

/** Deer: a walk (diagonal legs in pairs), a bolt (a bounding gallop), and grazing (the head down). */
export function poseDeer(cycle: number, speed01: number, state: AnimalState, t = 0): Pose {
  const run = state === 'flee', a = speed01, amp = run ? 0.95 : 0.5 * a, c = cycle;
  const graze = state === 'graze' ? 1 : 0;
  const leg = (ph: number, back: number): [Euler, Euler] => {
    const s = S(c, ph);
    return [[amp * s * (back ? -1 : 1) * (run ? 1 : 0.9), 0, 0], [Math.max(0, (run ? 1.3 : 0.9) * a * S(c, ph + 0.25)) * (back ? -1 : 1) * -1 * -1, 0, 0]];
  };
  const fl = leg(0, 0), br = leg(0, 1), fr = leg(0.5, 0), bl = leg(0.5, 1);
  return {
    body: [run ? 0.08 * S(c * 1) : 0.02 * a * S(c * 2), 0, 0],
    neck: [graze ? -0.95 + 0.06 * Math.sin(t * 1.3) : run ? 0.25 : -0.1 + 0.04 * Math.sin(t * 0.6), 0, 0], head: [graze ? 0.4 : 0, 0.08 * Math.sin(t * 0.5) * (1 - a), 0], tail: [0.3 * Math.sin(t * 3) * (1 - a), 0, 0],
    legFL_u: fl[0], legFL_l: fl[1], legBR_u: br[0], legBR_l: br[1], legFR_u: fr[0], legFR_l: fr[1], legBL_u: bl[0], legBL_l: bl[1],
  };
}

/** Rabbit: hops (the body arcs, the hind legs fold and kick), nibbling when still. */
export function poseRabbit(cycle: number, speed01: number, state: AnimalState, t = 0): Pose {
  const hop = state === 'flee' || state === 'hop' ? 1 : 0, ph = (cycle % 1), arc = hop && speed01 > 0.1 ? Math.sin(ph * Math.PI) : 0;
  return {
    body: [hop ? -0.4 * arc + 0.1 : 0.02, 0, 0], head: [hop ? 0.25 * arc : 0.15 * Math.sin(t * 9) * (state === 'graze' ? 1 : 0) - 0.05, 0, 0],
    legB: [hop ? 0.9 * arc - 0.3 : 0, 0, 0], legF: [hop ? -0.5 * arc : 0, 0, 0], earL: [0.1 * Math.sin(t * 1.5), 0, 0.15], earR: [0.1 * Math.sin(t * 1.7), 0, -0.15], tail: [0, 0, 0],
    _y: [hop ? arc * 1.4 : 0, 0, 0],
  };
}

/** Bird: wings flapping about the shoulders, the tips lagging, a slight roll into the turn. */
export function poseBird(cycle: number, _speed01: number, _state: AnimalState, t = 0): Pose {
  const f = S(cycle);
  return { body: [0.05 * S(cycle, 0.25), 0, 0.12], wingL: [0, 0, 0.6 * f], wingL_t: [0, 0, 0.35 * S(cycle, 0.12)], wingR: [0, 0, -0.6 * f], wingR_t: [0, 0, -0.35 * S(cycle, 0.12)], tail: [0.1 * Math.sin(t * 2), 0, 0], head: [0, 0.2 * Math.sin(t * 1.2), 0] };
}

/** Duck: rides the water, the head turning and dipping. */
export function poseDuck(cycle: number, speed01: number, _state: AnimalState, t = 0): Pose {
  return { body: [0.03 * Math.sin(cycle * 4), 0, 0.04 * Math.sin(cycle * 3)], neck: [0.15 * Math.sin(t * 0.8) - 0.05 + speed01 * 0.1, 0.3 * Math.sin(t * 0.4), 0], head: [0.1 * Math.sin(t * 1.1), 0, 0], tail: [0.1, 0, 0] };
}

import { Crowd, STATE, type SoldierInit } from '../crowd/crowd';
import { CLIP } from '../animation/clips';
import { UNITS } from '../modeling/registry';
import type { ParticleWorld } from '../physics/particles';
import { ARROW_GUN, RIFLE_ASSAULT_GUN, RIFLE_GUN, Gun } from './gun';
import { battlementPosts } from './placement';

export type Era = 'medieval' | 'modern';

export interface SiegeConfig {
  era: Era;
  attackers: number;
  defenders: number;
  /** Unit ids from modeling/registry.ts; default footman (medieval) / rifleman (modern) attackers. */
  attackerUnit?: string;
  defenderUnit?: string;
}

const unit = (id: string) => {
  const u = UNITS.find((x) => x.id === id);
  if (!u) throw new Error('unknown unit ' + id);
  return u;
};

/**
 * One battle: an attacking army marching on the castle, defenders holding its battlements, and the weapons that
 * connect them. Medieval = footmen vs archers (arrows). Modern = riflemen vs riflemen (tracers, both sides shoot).
 * Everything lives on the GPU; this class only builds the crowds/guns, places soldiers and counts survivors.
 */
export class Siege {
  attackers!: Crowd;
  defenders!: Crowd;
  guns: Gun[] = [];
  /** All crowds, for the renderer (fluid.crowds) and the per-frame update. */
  get crowds(): Crowd[] { return [this.attackers, this.defenders]; }

  private constructor(private world: ParticleWorld, readonly cfg: SiegeConfig) {}

  static async create(device: GPUDevice, world: ParticleWorld, cfg: SiegeConfig): Promise<Siege> {
    const s = new Siege(world, cfg);
    const a = unit(cfg.attackerUnit ?? (cfg.era === 'medieval' ? 'footman' : 'rifleman'));
    const d = unit(cfg.defenderUnit ?? (cfg.era === 'medieval' ? 'archer' : 'rifleman'));
    [s.attackers, s.defenders] = await Promise.all([
      Crowd.create(device, world, a.model, a.lowModel, a.clips, Math.max(256, cfg.attackers)),
      Crowd.create(device, world, d.model, d.lowModel, d.clips, Math.max(256, cfg.defenders)),
    ]);
    s.guns.push(await Gun.create(device, s.defenders, [s.attackers], cfg.era === 'medieval' ? ARROW_GUN : RIFLE_GUN));
    if (cfg.era === 'modern') s.guns.push(await Gun.create(device, s.attackers, [s.defenders], RIFLE_ASSAULT_GUN));
    return s;
  }

  /** Place both armies around the castle that `world` currently holds. */
  start() {
    const cb = this.world.castleBounds;
    const lay = this.world.castleLayout;
    if (!cb || !lay) return;
    for (const g of this.guns) g.clear();

    // Attackers: a wide block, ranks stacked back from the front wall, marching to stop just short of it.
    const spacing = 1.6;
    const width = (cb.maxX - cb.minX) * 0.9;
    const cols = Math.max(8, Math.floor(width / spacing));
    const x0 = (cb.minX + cb.maxX) / 2 - (cols * spacing) / 2;
    const startZ = cb.minZ - 70;
    const stopZ = cb.minZ - 3.5;
    const att: SoldierInit[] = [];
    for (let i = 0; i < this.attackers.capacity; i++) {
      const col = i % cols, row = Math.floor(i / cols);
      // An army is not a parade ground: ragged ranks, individual build and pace, a few stragglers and tall men.
      const x = x0 + col * spacing + (row % 2) * 0.4 + (Math.random() - 0.5) * 0.55;
      const z = startZ - row * spacing + (Math.random() - 0.5) * 0.55;
      const tall = Math.random() < 0.06 ? 1.06 : 1;
      att.push({
        x, z, heading: (Math.random() - 0.5) * 0.14, team: 0, tx: x + (Math.random() - 0.5) * 0.4, tz: z + (stopZ - startZ) + (Math.random() - 0.5) * 0.8,
        scale: (0.92 + 0.16 * Math.random()) * tall,
        state: STATE.march, clip: CLIP.walk, speedMul: Math.random() < 0.04 ? 0.8 + 0.1 * Math.random() : 0.93 + 0.14 * Math.random(), phase: Math.random(),
      });
    }
    this.attackers.castle = [cb.minX, cb.maxX, cb.minZ, cb.maxZ];
    this.attackers.spawn(att);

    // Defenders: on the wall tops and tower roofs, facing out.
    const posts = battlementPosts(lay, this.defenders.capacity);
    this.defenders.castle = [cb.minX, cb.maxX, cb.minZ, cb.maxZ];
    this.defenders.spawn(posts.map((p) => ({
      x: p.x + (Math.random() - 0.5) * 0.5, y: p.y, z: p.z + (Math.random() - 0.5) * 0.4, heading: p.heading + (Math.random() - 0.5) * 0.35,
      team: 1, scale: 0.94 + 0.12 * Math.random(), state: STATE.hold, clip: CLIP.idle, phase: Math.random(),
    })));
  }

  /** Per-frame: weapons first (they stamp the shooters' last-shot time), then crowd behaviour. */
  update(encoder: GPUCommandEncoder, simDt: number, time: number) {
    for (const g of this.guns) g.update(encoder, simDt, time);
    for (const c of this.crowds) c.update(encoder, simDt, time);
  }

  /** Living soldiers per side (readback; call a few times a second at most). */
  async counts(): Promise<{ attackers: number; defenders: number }> {
    const [a, d] = await Promise.all([this.attackers.census(), this.defenders.census()]);
    return { attackers: a.total - a.dead, defenders: d.total - d.dead };
  }
}
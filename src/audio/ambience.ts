import type { Sfx } from './sfx';

type V3 = [number, number, number];

/** What the ambience needs to know each frame. */
export interface AmbienceState {
  /** Hour of the day 0..24 (birds sing from dawn to dusk, crickets at night). */
  hour: number;
  /** Weather 0 (clear) .. 1 (storm): wind and rain follow it, birds go quiet. */
  weather: number;
  /** Where you are (the ears), in world cells. */
  listener: V3;
  /** Indoors: everything outside is muffled to a fraction. */
  inside?: boolean;
  /** 0..1: how many trees are round you (more birds). Default 0.6. */
  woods?: number;
  /** 0..1: how windy it is on top of the weather (a hill top or a car at speed). Default 0. */
  exposure?: number;
}

/**
 * THE SOUND OF THE PLACE, made from the procedural `Sfx`: wind (louder in bad weather, softer indoors), rain, birds that sing from dawn to dusk (more at dawn and in the evening, none in a storm; each call
 * comes from a random place round you, in 3D) and crickets at night, plus `step()` for footsteps. Call `update(dt, state)` every frame; nothing plays before the first click or key press (browsers).
 */
export class Ambience {
  /** Master level of the whole ambience, 0..1. */
  volume = 1;
  private birdT = 2;
  private cricketT = 1;
  private stepDist = 0;
  private last: V3 | null = null;
  constructor(readonly sfx: Sfx) {}

  /** How lively the birds are at this hour (0 at night, peaks at dawn and in the evening). */
  static birdActivity(hour: number): number {
    const bump = (c: number, w: number) => Math.exp(-(((hour - c) / w) ** 2));
    const day = hour > 5 && hour < 20.5 ? 0.35 : 0;
    return Math.min(1, day + 0.75 * bump(6.5, 1.6) + 0.55 * bump(18.3, 1.5));
  }

  update(dt: number, s: AmbienceState): void {
    const sfx = this.sfx, v = this.volume, inside = s.inside ? 0.22 : 1, storm = s.weather;
    sfx.setWind(v * inside * (0.1 + 0.55 * storm * storm + 0.35 * (s.exposure ?? 0)));
    sfx.setRain(v * inside * Math.max(0, Math.min(1, (storm - 0.55) / 0.35)));
    const night = s.hour >= 20.5 || s.hour < 5, woods = s.woods ?? 0.6;
    // birds
    this.birdT -= dt;
    if (this.birdT <= 0) {
      const act = Ambience.birdActivity(s.hour) * (1 - Math.min(1, storm * 1.4)) * (0.35 + woods);
      this.birdT = act > 0.02 ? (0.8 + Math.random() * 3.2) / act : 4;
      if (act > 0.02 && !night) {
        const a = Math.random() * Math.PI * 2, r = 25 + Math.random() * 70, at: V3 = [s.listener[0] + Math.cos(a) * r, s.listener[1] + 4 + Math.random() * 12, s.listener[2] + Math.sin(a) * r];
        const k = Math.random(), kind = k < 0.4 ? 'tweet' : k < 0.62 ? 'trill' : k < 0.8 ? 'chirp' : k < 0.93 ? 'coo' : 'caw';
        sfx.chirp(kind, { at, volume: v * inside * (0.6 + Math.random() * 0.6), pitch: 0.85 + Math.random() * 0.4 });
      }
    }
    // crickets
    this.cricketT -= dt;
    if (this.cricketT <= 0) {
      this.cricketT = night && storm < 0.5 ? 0.25 + Math.random() * 0.9 : 3;
      if (night && storm < 0.5) { const a = Math.random() * Math.PI * 2, r = 8 + Math.random() * 40; sfx.cricket([s.listener[0] + Math.cos(a) * r, s.listener[1] - 1, s.listener[2] + Math.sin(a) * r], v * inside * 0.9); }
    }
  }

  /**
   * Footsteps from movement: call every frame with where the feet are and whether they are on the ground; a step plays every `stride` cells travelled (about 3.2 walking, 4.4 running: 7 and 15 cells a second).
   * `surface` is what is underfoot. Returns true when a step played.
   */
  step(dt: number, feet: V3, grounded: boolean, surface: 'grass' | 'dirt' | 'gravel' | 'wood' | 'stone' | 'water', stride = 3.2): boolean {
    const l = this.last;
    this.last = feet;
    if (!l || !grounded) return false;
    const d = Math.hypot(feet[0] - l[0], feet[2] - l[2]);
    if (d > 3 || dt <= 0) return false;                     // a teleport
    this.stepDist += d;
    if (this.stepDist < stride) return false;
    this.stepDist = 0;
    const speed = d / dt, strength = Math.min(1.2, 0.4 + speed / 14);
    this.sfx.footstep(surface, strength * this.volume);
    return true;
  }
}

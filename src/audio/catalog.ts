/**
 * THE SOUNDS, BY NAME, with what each should look like: the catalogue `idev sound` renders and lints. A `SoundSpec` says how to play one (`play` and timed `events` for the
 * ones that follow a value, like an engine's revs), how long to render, how much of the start to skip (a looping bed fades in) and a `target`: the ranges (peak, brightness, attack,
 * decay, balance) a sound of that kind has in real life. A sound outside its target is not necessarily wrong, but it is where to listen first. Targets are measured with `soundMetrics`.
 */
import type { Sfx } from './sfx';
import type { LintTarget } from './analyze';

export interface SoundSpec {
  /** What it is, in a line. */
  about: string;
  /** Seconds to render. */
  seconds: number;
  /** Seconds at the start to leave out of the measurement (a looping bed eases in). */
  skip?: number;
  play?: (s: Sfx) => void;
  events?: { t: number; run: (s: Sfx) => void }[];
  target: LintTarget;
}

const hold = (t: number, run: (s: Sfx) => void) => ({ t, run });
const FOOT = (surface: 'grass' | 'dirt' | 'gravel' | 'wood' | 'stone' | 'water', target: LintTarget, about: string): SoundSpec => ({ about, seconds: 0.7, play: (s) => s.footstep(surface, 0.7), target });

export const SOUND_CATALOG: Record<string, SoundSpec> = {
  explosion: { about: 'a big blast: a crack, a deep thump and a rolling debris tail', seconds: 4, play: (s) => s.explosion(), target: { peakDb: [-6, -0.5], centroidHz: [90, 900], attackMs: 25, decay60Ms: [900, 3500], bandShare: [['sub', 'low', 'lowMid'], 0.6] } },
  gunshot: { about: 'a rifle shot heard in the open: a sharp crack, a thud, reflections off the trees and a tail', seconds: 2, play: (s) => s.gunshot(), target: { peakDb: [-10, -0.5], centroidHz: [800, 4500], attackMs: 3, decay60Ms: [250, 2000], bandShare: [['sub', 'low', 'lowMid'], 0.15] } },
  'gunshot:close': { about: 'your own rifle: more thud, a short tail, a dull casing knock on the ground a moment later', seconds: 2, play: (s) => s.gunshot(undefined, { close: true }), target: { peakDb: [-10, -0.5], centroidHz: [400, 4000], attackMs: 3, decay60Ms: [150, 1500], bandShare: [['sub', 'low', 'lowMid'], 0.25] } },
  'gunshot:far': { about: 'a rifle shot 150 m (300 cells) away: the air has taken the highs, a dull boom and the tail', seconds: 2.5, play: (s) => s.gunshot([300, 0, 40]), target: { peakDb: [-36, -12], centroidHz: [150, 1800], decay60Ms: [250, 3200] } },
  casing: { about: 'a spent brass casing dropping on the ground: a dull knock (a fud), two bounces, no ring', seconds: 0.8, play: (s) => s.casing(undefined, 0.02), target: { peakDb: [-40, -10], centroidHz: [300, 2500] } },
  cannon: { about: 'a cannon: a deep boom with a hard front', seconds: 3, play: (s) => s.cannon(), target: { peakDb: [-11, -0.5], centroidHz: [80, 800], attackMs: 10, decay60Ms: [500, 2500], bandShare: [['sub', 'low', 'lowMid'], 0.6] } },
  axeChop: { about: 'an axe blow on wood: a hard thock and a knock', seconds: 0.8, play: (s) => s.axeChop(), target: { peakDb: [-14, -3], centroidHz: [250, 2400], attackMs: 6, decay60Ms: [60, 600] } },
  treeFall: { about: 'a tree coming down: splintering cracks and then a crash', seconds: 4, play: (s) => s.treeFall(1.5), target: { peakDb: [-12, -1], centroidHz: [150, 2500], decay60Ms: [800, 3500] } },
  'impact:light': { about: 'a small thing hitting the ground', seconds: 0.6, play: (s) => s.impact(10, 0.5), target: { peakDb: [-34, -14], centroidHz: [150, 2500], attackMs: 6, decay60Ms: [40, 500] } },
  'impact:heavy': { about: 'a heavy thing hitting the ground', seconds: 1.2, play: (s) => s.impact(40, 6), target: { peakDb: [-18, -3], centroidHz: [60, 1200], attackMs: 8, decay60Ms: [100, 900] } },
  splash: { about: 'something dropped in water', seconds: 1, play: (s) => s.splash(1), target: { peakDb: [-26, -8], centroidHz: [700, 4500], decay60Ms: [200, 1800] } },
  'footstep:grass': FOOT('grass', { peakDb: [-32, -14], centroidHz: [250, 2400], attackMs: 25, decay60Ms: [60, 400] }, 'a step on grass: a soft swish'),
  'footstep:dirt': FOOT('dirt', { peakDb: [-30, -12], centroidHz: [200, 1800], attackMs: 20, decay60Ms: [50, 350] }, 'a step on dirt: a dull scuff'),
  'footstep:gravel': FOOT('gravel', { peakDb: [-30, -12], centroidHz: [1200, 5500], decay60Ms: [60, 450] }, 'a step on gravel: a crunch of many small stones'),
  'footstep:wood': FOOT('wood', { peakDb: [-28, -10], centroidHz: [250, 2200], attackMs: 8, decay60Ms: [80, 500] }, 'a step on boards: a knock with a little creak'),
  'footstep:stone': FOOT('stone', { peakDb: [-30, -12], centroidHz: [1200, 5500], attackMs: 5, decay60Ms: [40, 400] }, 'a step on stone: a hard tick'),
  'footstep:water': FOOT('water', { peakDb: [-30, -10], centroidHz: [600, 3800], decay60Ms: [120, 800] }, 'a step in shallow water: a splashy slap'),
  'chirp:tweet': { about: 'a small bird: three quick rising notes', seconds: 0.8, play: (s) => s.chirp('tweet'), target: { peakDb: [-38, -16], centroidHz: [1800, 6500] } },
  'chirp:trill': { about: 'a bird: a run of fast up and down notes', seconds: 1, play: (s) => s.chirp('trill'), target: { peakDb: [-38, -16], centroidHz: [1800, 6500] } },
  'chirp:coo': { about: 'a dove: two soft low notes', seconds: 1.4, play: (s) => s.chirp('coo'), target: { peakDb: [-38, -16], centroidHz: [250, 1100], tonal: true } },
  'chirp:chirp': { about: 'a sparrow: one sharp note', seconds: 0.4, play: (s) => s.chirp('chirp'), target: { peakDb: [-38, -16], centroidHz: [2500, 7500] } },
  'chirp:caw': { about: 'a crow: a rough low bark', seconds: 1.5, play: (s) => s.chirp('caw'), target: { peakDb: [-38, -14], centroidHz: [250, 1800] } },
  cricket: { about: 'a cricket: a short run of high pulses', seconds: 1,   play: (s) => s.cricket(), target: { peakDb: [-44, -18], centroidHz: [3500, 5500] } },
  exhaustPop: { about: 'a pop from the exhaust', seconds: 0.5, play: (s) => s.exhaustPop(undefined, 1), target: { peakDb: [-30, -8], centroidHz: [200, 2200], attackMs: 8, decay60Ms: [30, 300] } },
  click: { about: 'a light UI tick', seconds: 0.3, play: (s) => s.click(), target: { peakDb: [-30, -12], centroidHz: [600, 3500], decay60Ms: [20, 200] } },
  win: { about: 'a rising arpeggio', seconds: 1.4, play: (s) => s.win(), target: { peakDb: [-18, -3] } },
  lose: { about: 'a falling arpeggio', seconds: 1.6, play: (s) => s.lose(), target: { peakDb: [-24, -6] } },
  // speech: a voice that is not words (the same layout drives the lips: PersonFace.say)
  'speech:calm': { about: 'a villager talking, calmly (a mumble of vowels, no words)', seconds: 6.5, play: (s) => { s.speak('Good morning, traveller. The road to the river is long, mind the mud.', { pitch: 120 }); }, target: { peakDb: [-34, -8], centroidHz: [250, 2200], startsLate: true } },
  'speech:excited': { about: 'a villager talking, excited and high', seconds: 4, play: (s) => { s.speak('Did you see that? Wolves by the mill, run!', { pitch: 200, mood: 'excited' }); }, target: { peakDb: [-34, -8], startsLate: true, centroidHz: [300, 2600] } },
  'speech:angry': { about: 'a villager talking, angry and rough', seconds: 4, play: (s) => { s.speak('Get off my land. I will not say it again.', { pitch: 105, mood: 'angry' }); }, target: { peakDb: [-34, -8], startsLate: true, centroidHz: [200, 2200] } },
  'speech:behind-wall': { about: 'a voice heard through a wall: very muffled', seconds: 6.5, play: (s) => { s.speak('Good morning, traveller. The road to the river is long, mind the mud.', { pitch: 135, muffled: 1 }); }, target: { peakDb: [-40, -12], centroidHz: [150, 900], startsLate: true } },
  // continuous beds: rendered after they ease in
  'engine:idle': { about: 'the 4x4 engine idling', seconds: 4, skip: 1, events: [hold(0, (s) => s.setEngine(0, 0.1))], target: { lufs: [-48, -26], centroidHz: [70, 700], tonal: true, loop: true } },
  'engine:cruise': { about: 'the engine at cruising revs under light load', seconds: 4, skip: 1, events: [hold(0, (s) => s.setEngine(0.5, 0.4))], target: { lufs: [-46, -22], centroidHz: [100, 900], loop: true } },
  'engine:redline': { about: 'the engine at full revs and full throttle', seconds: 4, skip: 1, events: [hold(0, (s) => s.setEngine(1, 1))], target: { lufs: [-44, -20], centroidHz: [150, 1400], tonal: true, loop: true } },
  'engine:rev': { about: 'the revs sweep up from idle to the limit and back', seconds: 6, events: [hold(0, (s) => s.setEngine(0, 0)), hold(0.5, (s) => s.setEngine(0.3, 0.8)), hold(1.5, (s) => s.setEngine(0.7, 1)), hold(2.5, (s) => s.setEngine(1, 1)), hold(3.5, (s) => s.setEngine(0.4, 0)), hold(5, (s) => s.setEngine(0, 0))], target: { lufs: [-48, -20], loop: true } },
  'drone:hover': { about: 'the drone hovering: four motors', seconds: 4, skip: 1, events: [hold(0, (s) => s.setDrone(0.3, 0))], target: { lufs: [-46, -24], centroidHz: [300, 3500], tonal: true, loop: true } },
  'drone:fast': { about: 'the drone at full revs and speed: motors and wind', seconds: 4, skip: 1, events: [hold(0, (s) => s.setDrone(1, 1))], target: { lufs: [-42, -18], centroidHz: [800, 6000], loop: true } },
  'wind:breeze': { about: 'a light breeze', seconds: 6, skip: 2, events: [hold(0, (s) => s.setWind(0.15))], target: { lufs: [-62, -34], centroidHz: [100, 1500], tonal: false, loop: true } },
  'wind:gale': { about: 'a gale', seconds: 6, skip: 2, events: [hold(0, (s) => s.setWind(0.9))], target: { lufs: [-48, -22], centroidHz: [400, 3000], tonal: false, loop: true } },
  rain: { about: 'steady rain', seconds: 5, skip: 2, events: [hold(0, (s) => s.setRain(0.8))], target: { lufs: [-52, -26], centroidHz: [2500, 9000], tonal: false, loop: true } },
  'tyres:tarmac': { about: 'tyres rolling fast on tarmac', seconds: 4, skip: 1, events: [hold(0, (s) => s.setTyres(0.8, 0.1))], target: { lufs: [-58, -30], centroidHz: [300, 3000], tonal: false, loop: true } },
  'tyres:gravel': { about: 'tyres rolling fast on gravel', seconds: 4, skip: 1, events: [hold(0, (s) => s.setTyres(0.8, 0.9))], target: { lufs: [-52, -26], centroidHz: [300, 3000], tonal: false, loop: true } },
  'car:idle': { about: 'the synthesised turbo car ticking over', seconds: 4, skip: 1, play: (s) => s.vehicleClip(4, () => ({ rpm: 1200 })), target: { lufs: [-40, -20], centroidHz: [60, 700], loop: true } },
  'car:flatOut': { about: 'the car at full throttle and speed on gravel, trees going past', seconds: 4, skip: 1, play: (s) => s.vehicleClip(4, () => ({ rpm: 6500, load: 1, boost: 1, speed: 38, loose: 1, whine: 1900, treeL: 0.6, treeR: 0.3 })), target: { lufs: [-28, -10], centroidHz: [150, 2000], loop: true } },
  'car:liftOff': { about: 'full throttle, then off: the turbo chatters and the exhaust bangs', seconds: 3, play: (s) => s.vehicleClip(3, (t) => ({ rpm: t < 1.5 ? 5800 : 4200, load: t < 1.5 ? 1 : 0, boost: t < 1.6 ? 1 : 0.2, speed: 25 }), [{ t: 1.75, kind: 'pop', v: 1 }, { t: 1.95, kind: 'pop', v: 0.6 }, { t: 2.3, kind: 'pop', v: 0.8 }]), target: { peakDb: [-14, -1], centroidHz: [100, 1800], loop: true } },
  static: { about: 'TV static', seconds: 3, skip: 0.5, events: [hold(0, (s) => s.setStatic(1))], target: { lufs: [-46, -20], centroidHz: [5000, 13000], tonal: false, loop: true } },
  rumble: { about: 'crumbling stone', seconds: 4, skip: 1, events: [hold(0, (s) => s.setRumble(0.8))], target: { lufs: [-46, -20], centroidHz: [40, 500], tonal: false, loop: true } },
};

/** The catalogue names, in a stable order. */
export function soundNames(): string[] { return Object.keys(SOUND_CATALOG); }

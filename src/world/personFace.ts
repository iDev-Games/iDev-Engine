/**
 * A FACE DRIVER for the sculpted person with the face rig (`sculptPerson({ face: true })`, units `person-sculpt-mid` and `person-sculpt-beard`): the joints `jaw`, `eyeR`, `eyeL`, `lidR`,
 * `lidL` are turned every frame so the person is alive instead of a doll:
 *  - the EYES look at a target (the head takes a share of the turn, the eyes the rest), with small darting movements (saccades) now and then;
 *  - the upper LIDS blink at random intervals (about every 2.5 to 6 s, a closing in 0.07 s, a quick open) and follow the eyes up and down (looking down lowers the lid);
 *  - the JAW rests slightly closed (the lips touch) and opens in time with speech: `say(text)` turns a sentence into a schedule of syllables (vowel groups, longer pauses at commas
 *    and full stops, wide vowels open wider), or `talking: true` gives a loose rhythm when you have no text.
 * Pure code (numbers in, a `Pose` out; no GPU): `update(dt, input)` returns the face joints as Euler angles plus the head turn the caller should ADD to the body pose, e.g.
 * ```ts
 * const f = face.update(dt, { lookYaw: yawToPlayer, lookWeight: 0.8, talking });
 * pose.head[0] += f.headPitch; pose.head[1] += f.headYaw; Object.assign(pose, f.pose);
 * applyPose(rig, pose);
 * ```
 * Rotation convention of the joints: `rx > 0` on a lid closes it, on the jaw opens the mouth; `ry` on an eye turns it towards +x (the person's left), `rx > 0` looks down. @experimental
 */
import { layoutSpeech, type Syllable } from '../audio/speech';
export type FacePose = Record<string, [number, number, number]>;

export interface FaceInput {
  /** Where to look, relative to the way the body faces: yaw (radians, + towards +x) and pitch (+ down). */
  lookYaw?: number; lookPitch?: number;
  /** 0 = look ahead and wander (idle eyes), 1 = look straight at the target. */
  lookWeight?: number;
  /** Talking without a `say` schedule: a loose syllable rhythm. */
  talking?: boolean;
}

interface Beat { t0: number; dur: number; amp: number }


const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
const damp = (cur: number, target: number, rate: number, dt: number): number => cur + (target - cur) * (1 - Math.exp(-rate * dt));

export class PersonFace {
  private t = 0;
  private rng: () => number;
  private nextBlink: number; private blinkT = -1;
  private nextDart = 0; private dartYaw = 0; private dartPitch = 0;
  private yaw = 0; private pitch = 0; private headYaw = 0; private headPitch = 0;
  private jaw = -0.05;
  private schedule: Beat[] = []; private cursor = 0;
  private breath = 0;

  constructor(seed = 1) {
    let a = (seed * 2654435761) >>> 0 || 1;
    this.rng = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    this.nextBlink = 1 + this.rng() * 3;
  }

  /** True while a `say` schedule still has syllables to come. */
  get speaking(): boolean { return this.cursor < this.schedule.length; }

  /**
   * Start speaking a sentence now: its syllables are laid out at about 4.8 per second (a vowel group is a syllable, a silent final e is not), a little longer between words, a pause at
   * commas and a longer one at full stops; the vowels a, o and u open the jaw wider than e and i. The previous sentence is dropped. Returns the layout (`Syllable[]`) so a voice can follow the same timing (`Sfx.speak`).
   */
  say(text: string, speed = 1): Syllable[] {
    const lay = layoutSpeech(text, speed, () => this.rng()), base = this.t;
    this.schedule = lay.map((s) => ({ t0: base + s.t0, dur: s.dur, amp: s.amp })); this.cursor = 0;
    return lay;                                           // the same layout drives the voice: `Sfx.speak(lay, { pitch })`
  }

  /** Stop talking (drops the schedule). */
  shush(): void { this.schedule = []; this.cursor = 0; }

  /** The mouth opening 0..1 now: the bumps of the syllables around this moment, or a loose rhythm for `talking`. */
  private envelope(talking: boolean): number {
    const s = this.schedule;
    while (this.cursor < s.length && this.t > s[this.cursor].t0 + s[this.cursor].dur) this.cursor++;
    let e = 0;
    for (let i = Math.max(0, this.cursor - 1); i < Math.min(s.length, this.cursor + 2); i++) {
      const k = (this.t - s[i].t0) / s[i].dur;
      if (k > 0 && k < 1) e = Math.max(e, s[i].amp * Math.pow(Math.sin(Math.PI * k), 0.8));
    }
    if (!e && talking && !s.length) {
      const w = Math.sin(this.t * 5.1) * Math.sin(this.t * 1.7 + 1), x = Math.abs(Math.sin(this.t * 9.4)) * clamp(0.5 + 0.9 * w, 0, 1);
      e = x * 0.8;
    }
    return e;
  }

  update(dt: number, i: FaceInput = {}): { pose: FacePose; headYaw: number; headPitch: number; jaw: number; blink: number } {
    dt = Math.min(dt, 0.1);
    this.t += dt;
    const talking = !!i.talking || this.speaking, w = clamp(i.lookWeight ?? 0, 0, 1);

    // gaze: the head takes part of the turn, the eyes the rest, plus darts
    if (this.t >= this.nextDart) {
      const calm = w > 0.5 ? 0.35 : 1;
      this.dartYaw = (this.rng() - 0.5) * 0.14 * calm; this.dartPitch = (this.rng() - 0.5) * 0.08 * calm;
      this.nextDart = this.t + 0.6 + this.rng() * 2.4;
    }
    const wantYaw = (i.lookYaw ?? 0) * w, wantPitch = (i.lookPitch ?? 0) * w;
    const headYawT = clamp(wantYaw * 0.6, -0.9, 0.9), headPitchT = clamp(wantPitch * 0.5, -0.3, 0.3);
    this.headYaw = damp(this.headYaw, headYawT, 3.2, dt); this.headPitch = damp(this.headPitch, headPitchT, 3.2, dt);
    const eyeYawT = clamp(wantYaw - this.headYaw + this.dartYaw, -0.55, 0.55), eyePitchT = clamp(wantPitch - this.headPitch + this.dartPitch, -0.35, 0.35);
    this.yaw = damp(this.yaw, eyeYawT, 14, dt); this.pitch = damp(this.pitch, eyePitchT, 14, dt);

    // blink: close in 0.07 s, hold 0.03, open in 0.12 (people blink more while talking)
    let blink = 0;
    if (this.blinkT < 0 && this.t >= this.nextBlink) this.blinkT = 0;
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      const b = this.blinkT;
      blink = b < 0.07 ? b / 0.07 : b < 0.1 ? 1 : b < 0.22 ? 1 - (b - 0.1) / 0.12 : 0;
      if (b >= 0.22) { this.blinkT = -1; this.nextBlink = this.t + (talking ? 1.8 : 2.5) + this.rng() * (talking ? 2.5 : 3.5); if (this.rng() < 0.15) this.nextBlink = this.t + 0.25; }   // now and then a double blink
    }
    // lids: closed by the blink, lowered when the eyes look down, a touch lazy at rest, lifted when looking up
    const lid = clamp(blink * 1.5 + 0.1 + 0.55 * this.pitch + 0.04 * Math.sin(this.t * 0.5), 0, 1.5);

    // jaw: a slightly closed rest (the lips touch), speech opens it; a small breathing movement
    this.breath += dt;
    const open = this.envelope(talking);
    const jawT = -0.05 + 0.2 * open + 0.004 * Math.sin(this.breath * 1.6);
    this.jaw = damp(this.jaw, jawT, 28, dt);

    const pose: FacePose = {
      eyeR: [this.pitch, this.yaw, 0], eyeL: [this.pitch, this.yaw, 0],
      lidR: [lid, 0, 0], lidL: [lid, 0, 0],
      jaw: [this.jaw, 0, 0],
    };
    return { pose, headYaw: this.headYaw, headPitch: this.headPitch, jaw: this.jaw, blink };
  }
}

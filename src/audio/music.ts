/**
 * MUSIC FROM PATTERNS: a song is plain data (tempo, key, chords and tracks of 16th-note strings), played by synthesised instruments with no audio files. Tracks come in as
 * `intensity` rises, so one song covers walking about and a boss fight. `engine.audio.playSong(song)`.
 */
export type Instrument = 'pad' | 'bass' | 'pluck' | 'bell' | 'square' | 'kick' | 'snare' | 'hat';

export interface SongTrack {
  voice: Instrument;
  /**
   * One character per 16th note, 16 to a bar; spaces and `|` are ignored and the string loops. `.` rest; `x` the chord's root; `1`..`9` that step of the scale counted
   * from the chord's root (1 root, 3 third, 5 fifth, 8 octave); `c` the whole chord; `-` holds the note before. For `kick`, `snare`, `hat` anything but `.` is a hit.
   */
  pattern: string;
  /** Octaves up (+) or down (-) from the instrument's natural register. */
  octave?: number;
  /** 0..1, default 1. */
  volume?: number;
  /** The track is heard only when the player's `intensity` is at least this (0..1, default 0: always). It fades in and out. */
  from?: number;
}

export interface Song {
  bpm: number;
  /** The key's lowest note as a MIDI number (60 = middle C, 57 = the A below it). */
  root: number;
  /** `'major'`, `'minor'`, `'dorian'`, `'pentatonic'` or your own semitone steps within one octave. */
  scale: 'major' | 'minor' | 'dorian' | 'pentatonic' | number[];
  /** One chord per bar, as the scale step its root is on (0 = the key note, 3 = the fourth, 4 = the fifth...). Loops. */
  chords: number[];
  tracks: SongTrack[];
  /** Delay of every second 16th, as a fraction of a 16th (0..0.5). */
  swing?: number;
}

const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10], pentatonic: [0, 2, 4, 7, 9] };
/** Semitones above MIDI `root` where each instrument plays. */
const REGISTER: Record<Instrument, number> = { pad: 0, bass: -24, pluck: 12, bell: 24, square: 12, kick: 0, snare: 0, hat: 0 };

/** The notes a song plays in one 16th step, as data: which track, MIDI notes (empty for drums) and how many 16ths they last. Pure, so it can be tested. */
export function songStep(song: Song, step: number): { track: number; notes: number[]; length: number }[] {
  const scale = typeof song.scale === 'string' ? SCALES[song.scale] : song.scale, n = scale.length;
  const degree = (d: number) => song.root + 12 * Math.floor(d / n) + scale[((d % n) + n) % n];
  const chord = song.chords[Math.floor(step / 16) % song.chords.length] ?? 0;
  const out: { track: number; notes: number[]; length: number }[] = [];
  song.tracks.forEach((t, track) => {
    const p = t.pattern.replace(/[\s|]/g, '');
    if (!p.length) return;
    const ch = p[step % p.length];
    if (ch === '.' || ch === '-') return;
    let length = 1;
    while (length < p.length && p[(step + length) % p.length] === '-') length++;
    if (t.voice === 'kick' || t.voice === 'snare' || t.voice === 'hat') { out.push({ track, notes: [], length }); return; }
    const shift = REGISTER[t.voice] + 12 * (t.octave ?? 0);
    const steps = ch === 'c' ? [0, 2, 4] : ch === 'x' ? [0] : /[1-9]/.test(ch) ? [Number(ch) - 1] : [];
    if (steps.length) out.push({ track, notes: steps.map((s) => degree(chord + s) + shift), length });
  });
  return out;
}

/** What the player needs from the audio system. */
export interface MusicOutput { ctx: BaseAudioContext; bus: AudioNode; noise: AudioBuffer; offline: boolean; }

/** A playing song. Change `intensity` to bring layers in and out. @experimental */
export class MusicPlayer {
  private level = 0;
  private gains: GainNode[] = [];
  private out: GainNode | null = null;
  private step = 0;
  private at = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(readonly song: Song, private source: () => MusicOutput | null, private volume = 0.6, private fade = 1) {
    if (!song.tracks?.length || !song.chords?.length || !(song.bpm > 0)) throw new Error('playSong: a song needs bpm > 0, chords: [scale steps] and tracks: [{ voice, pattern }]');
    this.pump();
    if (!this.source()?.offline) this.timer = setInterval(() => this.pump(), 30);
  }

  /** How much is going on, 0..1: tracks whose `from` is at or below it are heard. */
  get intensity(): number { return this.level; }
  set intensity(v: number) {
    this.level = Math.max(0, Math.min(1, v));
    const o = this.source();
    if (o) this.gains.forEach((g, i) => g.gain.setTargetAtTime(this.trackLevel(i), o.ctx.currentTime, 0.4));
  }
  get playing(): boolean { return !this.stopped; }

  /** Fade out over `fade` seconds and stop. */
  stop(fade = this.fade): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    const o = this.source(), g = this.out;
    if (o && g) { g.gain.setTargetAtTime(0.0001, o.ctx.currentTime, Math.max(0.01, fade / 3)); setTimeout(() => g.disconnect(), fade * 1000 + 300); }
  }

  private trackLevel(i: number): number { const t = this.song.tracks[i]; return this.level + 1e-9 >= (t.from ?? 0) ? t.volume ?? 1 : 0; }

  /** Schedule the notes of the next fraction of a second (the whole render when offline). */
  private pump(): void {
    const o = this.source();
    if (!o || this.stopped) return;           // no audio yet (before the first click or key): it starts when there is
    const { ctx } = o;
    if (!this.out) {
      this.out = ctx.createGain();
      this.out.gain.value = o.offline ? this.volume : 0.0001;
      if (!o.offline) this.out.gain.setTargetAtTime(this.volume, ctx.currentTime, Math.max(0.01, this.fade / 3));
      this.out.connect(o.bus);
      this.gains = this.song.tracks.map((_, i) => { const g = ctx.createGain(); g.gain.value = this.trackLevel(i); g.connect(this.out!); return g; });
      this.at = ctx.currentTime + 0.05;
    }
    const six = 60 / this.song.bpm / 4;
    const until = o.offline ? (ctx as OfflineAudioContext).length / ctx.sampleRate : ctx.currentTime + 0.2;
    if (!o.offline && this.at < ctx.currentTime) this.at = ctx.currentTime + 0.02;   // the tab slept: skip, do not play a burst
    while (this.at < until) {
      const when = this.at + (this.step & 1 ? (this.song.swing ?? 0) * six : 0);
      for (const n of songStep(this.song, this.step)) if (this.trackLevel(n.track) > 0) this.play(o, this.song.tracks[n.track].voice, this.gains[n.track], n.notes, when, n.length * six);
      this.at += six;
      this.step++;
    }
  }

  private play(o: MusicOutput, voice: Instrument, dst: AudioNode, notes: number[], at: number, dur: number): void {
    const c = o.ctx, hz = (m: number) => 440 * 2 ** ((m - 69) / 12);
    const tone = (type: OscillatorType, f: number, d: number, peak: number, attack: number, cut: number, f1?: number) => {
      const x = c.createOscillator(), lp = c.createBiquadFilter(), g = c.createGain();
      x.type = type; x.frequency.setValueAtTime(f, at);
      if (f1) x.frequency.exponentialRampToValueAtTime(f1, at + d * 0.6);
      lp.type = 'lowpass'; lp.frequency.value = cut; lp.Q.value = 0.7;
      g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(peak, at + attack); g.gain.exponentialRampToValueAtTime(0.0001, at + d);
      x.connect(lp).connect(g).connect(dst); x.start(at); x.stop(at + d + 0.05);
    };
    const hit = (type: BiquadFilterType, f: number, peak: number, d: number) => {
      const n = c.createBufferSource(), fl = c.createBiquadFilter(), g = c.createGain();
      n.buffer = o.noise; n.loop = true; fl.type = type; fl.frequency.value = f;
      g.gain.setValueAtTime(peak, at); g.gain.exponentialRampToValueAtTime(0.0001, at + d);
      n.connect(fl).connect(g).connect(dst); n.start(at, (at * 7.31) % 1.5); n.stop(at + d + 0.02);
    };
    if (voice === 'kick') tone('sine', 120, 0.24, 0.5, 0.002, 1200, 42);
    else if (voice === 'snare') { hit('bandpass', 1900, 0.22, 0.15); tone('triangle', 200, 0.11, 0.14, 0.002, 2000, 140); }
    else if (voice === 'hat') hit('highpass', 7500, 0.07, 0.04);
    else for (const m of notes) {
      const f = hz(m);
      if (voice === 'pad') { tone('sawtooth', f * 0.997, dur * 1.15, 0.035, Math.min(0.4, dur * 0.3), 1400); tone('sawtooth', f * 1.003, dur * 1.15, 0.035, Math.min(0.4, dur * 0.3), 1400); }
      else if (voice === 'bass') tone('triangle', f, Math.max(0.12, dur * 1.1), 0.28, 0.006, 900);
      else if (voice === 'pluck') tone('sawtooth', f, Math.max(0.25, dur), 0.09, 0.003, 2800);
      else if (voice === 'bell') { tone('sine', f, Math.max(0.8, dur * 1.6), 0.12, 0.003, 9000); tone('sine', f * 2.76, 0.35, 0.03, 0.002, 9000); }
      else tone('square', f, Math.max(0.12, dur), 0.05, 0.005, 2400);
    }
  }
}

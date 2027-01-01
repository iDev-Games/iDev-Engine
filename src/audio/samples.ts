/**
 * YOUR OWN SAMPLES, played as a sound you can hold on to: a band in a street, a radio, a voice line, a song rendered in a worker. It can loop, sit at a place in the world and move,
 * tell you where it is (`time`) and be kept in step with something on screen (`follow`). Made by `engine.audio.playSamples(...)`.
 */
type V3 = [number, number, number];

export interface SampleOptions {
  /** Samples per second of the arrays you pass (default 44100). Not used for an `AudioBuffer` or a loaded sound. */
  sampleRate?: number;
  loop?: boolean;
  /** Where to start, in seconds of the samples (default 0). */
  offset?: number;
  /** Playback speed and pitch (default 1). */
  rate?: number;
  /** 0..1, more boosts (default 1). */
  volume?: number;
  /** A place in the world, in cells: it pans, fades with distance and loses its highs far off. Without it the sound is not positioned. */
  at?: V3;
  /** With `at`: how near you can be before it stops getting louder, in cells (default 25). Bigger carries further. */
  range?: number;
  /** Which volume control it is under (default `'sfx'`). */
  bus?: 'sfx' | 'music';
}

/** What a sample sound needs from the audio system. */
export interface SampleOutput { ctx: BaseAudioContext; bus: AudioNode; listener: () => V3 }

const mod = (a: number, b: number) => ((a % b) + b) % b;

/** A playing (or waiting) sample sound. Times are seconds of the SAMPLES, not of the clock. @experimental */
export class SampleSound {
  /** Length of the samples in seconds. */
  readonly duration: number;
  private src: AudioBufferSourceNode | null = null;
  private buffer: AudioBuffer | null = null;
  private gain: GainNode | null = null;
  private air: BiquadFilterNode | null = null;
  private panner: PannerNode | null = null;
  private pos: number;                 // position in the samples at clock time `since`
  private since = 0;
  private speed: number;
  private level: number;
  private place: V3 | undefined;
  private over = false;                // stop() was called
  private done = false;                // a sound that does not loop reached its end

  constructor(
    private data: Float32Array[] | AudioBuffer, private o: SampleOptions, private source: () => SampleOutput | null, private gone: (s: SampleSound) => void,
  ) {
    const rate = o.sampleRate ?? 44100;
    this.duration = Array.isArray(data) ? data[0].length / rate : data.duration;
    if (!(this.duration > 0)) throw new Error('playSamples: no samples');
    this.pos = this.wrap(o.offset ?? 0);
    this.speed = o.rate ?? 1;
    this.level = o.volume ?? 1;
    this.place = o.at;
    this.start();
  }

  private wrap(t: number): number { return this.o.loop ? mod(t, this.duration) : Math.max(0, Math.min(this.duration, t)); }

  /** Seconds into the samples now. (The speakers are a few tens of milliseconds behind.) While it waits for the first click it stays where it will start. */
  get time(): number {
    const out = this.source();
    return this.src && out ? this.wrap(this.pos + (out.ctx.currentTime - this.since) * this.speed) : this.pos;
  }
  /** False once it has been stopped, or (without `loop`) has reached its end. A sound still waiting for the first click counts as playing. */
  get playing(): boolean { return !this.over && !this.done; }

  get rate(): number { return this.speed; }
  set rate(v: number) {
    if (!(v > 0) || v === this.speed) return;
    const out = this.source();
    if (this.src && out) { this.pos = this.time; this.since = out.ctx.currentTime; this.src.playbackRate.setValueAtTime(v, this.since); }
    this.speed = v;
  }
  get volume(): number { return this.level; }
  set volume(v: number) {
    this.level = Math.max(0, v);
    const out = this.source();
    if (this.gain && out) this.gain.gain.setTargetAtTime(this.level, out.ctx.currentTime, 0.03);
  }
  /** Where it is in the world. Set it every frame for a source that moves. */
  get at(): V3 | undefined { return this.place; }
  set at(p: V3 | undefined) {
    const rewire = !p !== !this.place;
    this.place = p;
    if (rewire) this.wire(); else this.refresh();
  }

  /** Jump to `t` seconds (restarts a finished sound; does nothing after `stop()`). */
  seek(t: number): void {
    if (this.over) return;
    this.cut();
    this.done = !this.o.loop && t >= this.duration;
    this.pos = this.wrap(t);
    if (!this.done) this.start();
  }

  /**
   * KEEP IN STEP: call every frame with where the sound SHOULD be (`t` seconds) and how fast that time runs (`speed`, default 1). A small error is closed by playing up to
   * 1.2% faster or slower, too gently to hear; more than 0.4 s jumps. So dancers, a game clock or a paused and resumed scene can lead, and the music follows.
   */
  follow(t: number, speed = 1): void {
    if (this.over) return;
    if (!this.o.loop && (t < 0 || t >= this.duration)) { this.cut(); this.done = true; this.pos = this.wrap(t); return; }
    if (this.done || !this.src) { this.speed = speed; this.seek(t); return; }
    let off = this.wrap(t) - this.time;
    if (this.o.loop && off > this.duration / 2) off -= this.duration;
    if (this.o.loop && off < -this.duration / 2) off += this.duration;
    if (Math.abs(off) > 0.4) { this.speed = speed; this.seek(t); return; }
    const r = speed * (1 + Math.max(-0.012, Math.min(0.012, off * 0.06)));
    if (Math.abs(r - this.speed) > 0.002 * speed) this.rate = r;
  }

  /** Fade out over `fade` seconds and stop for good. */
  stop(fade = 0.05): void {
    if (this.over) return;
    this.over = true;
    const out = this.source(), src = this.src, gain = this.gain;
    if (src && gain && out) {
      this.pos = this.time;
      gain.gain.setTargetAtTime(0.0001, out.ctx.currentTime, Math.max(0.005, fade / 3));
      src.onended = null;
      src.stop(out.ctx.currentTime + fade);
      this.src = null;
    }
    this.gone(this);
  }

  /** Internal: begin if the audio system is there (it is not before the first click or key press). */
  start(): void {
    const out = this.source();
    if (!out || this.over || this.done || this.src) return;
    const { ctx } = out;
    if (!this.buffer) {
      const d = this.data;
      if (Array.isArray(d)) {
        this.buffer = ctx.createBuffer(d.length, d[0].length, this.o.sampleRate ?? 44100);
        d.forEach((channel, i) => this.buffer!.getChannelData(i).set(channel));
      } else this.buffer = d;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.loop = this.o.loop ?? false;
    src.playbackRate.value = this.speed;
    if (!this.gain) { this.gain = ctx.createGain(); this.gain.gain.value = this.level; this.wire(); }
    src.connect(this.gain);
    src.onended = () => { if (this.src === src) { this.src = null; this.done = true; this.pos = this.duration; } };
    this.src = src;
    this.since = ctx.currentTime;
    src.start(0, Math.min(this.pos, this.duration - 1 / this.buffer.sampleRate));
  }

  private cut(): void {
    if (!this.src) return;
    this.src.onended = null;
    this.src.stop();
    this.src.disconnect();
    this.src = null;
  }

  private wire(): void {
    const out = this.source(), gain = this.gain;
    if (!out || !gain) return;
    gain.disconnect(); this.air?.disconnect(); this.panner?.disconnect();
    this.air = this.panner = null;
    if (!this.place) { gain.connect(out.bus); return; }
    const p = out.ctx.createPanner(), lp = out.ctx.createBiquadFilter();
    p.panningModel = 'equalpower'; p.distanceModel = 'inverse'; p.refDistance = this.o.range ?? 25; p.maxDistance = 2000; p.rolloffFactor = 1.1;
    lp.type = 'lowpass'; lp.Q.value = 0.5;
    gain.connect(lp).connect(p).connect(out.bus);
    this.air = lp; this.panner = p;
    this.refresh();
  }

  /** Internal: move the panner and darken with distance (also called when the listener moves). */
  refresh(): void {
    const out = this.source(), at = this.place, p = this.panner, lp = this.air;
    if (!out || !at || !p || !lp) return;
    if (p.positionX) { p.positionX.value = at[0]; p.positionY.value = at[1]; p.positionZ.value = at[2]; } else p.setPosition(at[0], at[1], at[2]);
    const l = out.listener(), d = Math.hypot(at[0] - l[0], at[1] - l[1], at[2] - l[2]);
    lp.frequency.value = Math.max(900, 16000 / (1 + d / 60));
  }
}

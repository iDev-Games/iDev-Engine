/**
 * Procedural sound effects: everything is synthesised with Web Audio at runtime - no audio files, nothing to
 * download. The AudioContext can only start after a user gesture, so it is created lazily on the first one.
 */
import { MusicPlayer, type Song } from './music';
import { SampleSound, type SampleOptions, type SampleOutput } from './samples';
import { layoutSpeech, type Syllable } from './speech';
import type { SoundRecipe } from './recipe';
import { VehicleSound, synthVehicle, type VehicleSoundOptions, type VehicleState, type VehicleEvent } from './vehicle';
type V3 = [number, number, number];

/** Meters-free units: the engine's cells. Sounds closer than this play at full volume; beyond it they fall off. */
const REF_DISTANCE = 25;

export class Sfx {
  private ctx?: AudioContext;
  private master?: GainNode;
  private noise?: AudioBuffer;
  /** The vehicle engine hum (see `setEngine`). */
  private motor?: { osc: OscillatorNode; sub: OscillatorNode; harm: OscillatorNode; lp: BiquadFilterNode; gain: GainNode; noise: GainNode };
  /** Looping rumble whose loudness follows how fast the structure is breaking. */
  private rumble?: { gain: GainNode; src: AudioBufferSourceNode };
  muted = false;
  /** Sounds loaded from files (see `load`) and the music that is playing, or waiting for the first user gesture. */
  private bank = new Map<string, AudioBuffer>();
  private musicNode: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private pendingMusic: { name: string; volume: number; fade: number; loop: boolean } | null = null;
  /** True after the first click or key press: before that browsers forbid audio, so nothing is created (no console warning, no sound). */
  private gesture = false;

  constructor() {
    this.wrapOverridable();
    // every click and key press (not only the first) tries to start or resume the context: a context made while the tab had no activation stays suspended until a later gesture
    const unlock = () => { this.gesture = true; this.ensure(); };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
  }

  private listenerPose: { p: V3; f: V3; u: V3 } = { p: [0, 0, 0], f: [0, 0, -1], u: [0, 1, 0] };

  /**
   * Where the listener is (the engine sets this from the camera every frame): position, forward and up vectors in world cells. Sounds
   * played with a position (`explosion([x, y, z])`) pan left and right and get quieter with distance (inverse falloff from 25 cells).
   */
  setListener(position: V3, forward: V3, up: V3 = [0, 1, 0]) {
    this.listenerPose = { p: position, f: forward, u: up };
    for (const s of this.samples) s.refresh();
    const c = this.ctx;
    if (!c) return;
    const l = c.listener;
    if (l.positionX) {
      const t = c.currentTime;
      l.positionX.setValueAtTime(position[0], t); l.positionY.setValueAtTime(position[1], t); l.positionZ.setValueAtTime(position[2], t);
      l.forwardX.setValueAtTime(forward[0], t); l.forwardY.setValueAtTime(forward[1], t); l.forwardZ.setValueAtTime(forward[2], t);
      l.upX.setValueAtTime(up[0], t); l.upY.setValueAtTime(up[1], t); l.upZ.setValueAtTime(up[2], t);
    } else {
      l.setPosition(position[0], position[1], position[2]); l.setOrientation(forward[0], forward[1], forward[2], up[0], up[1], up[2]);
    }
  }

  /** Where an effect connects: the master output, or a panner at world position `at` (3D sound). */
  private dest(at?: V3): AudioNode {
    if (!at || !this.ctx) return this.master!;
    const p = this.ctx.createPanner();
    p.panningModel = 'equalpower'; p.distanceModel = 'inverse'; p.refDistance = REF_DISTANCE; p.maxDistance = 2000; p.rolloffFactor = 1.1;
    if (p.positionX) { p.positionX.value = at[0]; p.positionY.value = at[1]; p.positionZ.value = at[2]; } else p.setPosition(at[0], at[1], at[2]);
    p.connect(this.master!);
    // AIR TAKES THE HIGHS: the further away, the darker (a shot across a field is a boom, not a crack)
    const l = this.listenerPose.p, dist = Math.hypot(at[0] - l[0], at[1] - l[1], at[2] - l[2]);
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.max(1800, 16000 / (1 + dist / 45)); lp.Q.value = 0.5;
    const lp2 = this.ctx.createBiquadFilter(); lp2.type = 'lowpass'; lp2.frequency.value = lp.frequency.value * 1.2; lp2.Q.value = 0.5;       // two stages: air is a steep roll-off, not a tone control
    lp.connect(lp2); lp2.connect(p);
    return lp;
  }

  /** 2 s of white noise, reused by every effect. */
  private static makeNoise(ctx: BaseAudioContext, rnd: () => number): AudioBuffer {
    const len = ctx.sampleRate * 2, b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = rnd() * 2 - 1;
    return b;
  }
  /** True while `render` is making the sound (the context is an offline one: nothing may resume or suspend it). */
  private offline = false;

  /**
   * The master bus: a level and a SOFT CLIPPER, so a pile of loud sounds rounds off instead of clipping hard. It has no attack and release (a compressor squashed the first
   * milliseconds of every blast and swelled the sound after it): nothing below 0.6 of full scale is touched, above it the curve bends towards 0.95.
   */
  private static buildMaster(c: BaseAudioContext): GainNode {
    const g = c.createGain(); g.gain.value = 0.8;
    const w = c.createWaveShaper(), n = 4096, curve = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x); curve[i] = Math.sign(x) * (a <= 0.6 ? a : 0.6 + 0.35 * Math.tanh((a - 0.6) / 0.35)); }
    w.curve = curve; w.oversample = '2x';
    g.connect(w); w.connect(c.destination);
    return g;
  }

  // ------------------------------------------------------------------------------------------------------------------ building blocks of the sounds
  /** Shared reverbs, made when first used: 'room' (a short, dark space: indoors, a forest) and 'land' (a long, open one: the echo of a shot across fields). */
  private fx?: { room?: ConvolverNode; land?: ConvolverNode };
  private shapers?: Map<number, Float32Array<ArrayBuffer>>;
  /** The sentence each speaker is saying now (see `speak`): a way to cut it off. */
  private talk?: Map<unknown, () => void>;
  private reverbIR(c: BaseAudioContext, rt60: number, dark: number, bright: number): AudioBuffer {
    const sr = c.sampleRate, len = Math.floor(sr * rt60 * 1.1), b = c.createBuffer(2, len, sr), pre = Math.floor(sr * 0.012);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch); let lp = 0;
      for (let i = pre; i < len; i++) {
        const t = (i - pre) / sr, k = Math.max(0.04, bright * (1 - dark * t / rt60 * 1.4));   // dark from the first millisecond (a white start sounds like digital fizz), and the highs die first: the filter closes as the tail goes on
        lp += (Math.random() * 2 - 1 - lp) * k;
        d[i] = lp * Math.exp(-6.9 * t / rt60) * (i < pre + sr * 0.02 ? 0.6 : 1);
      }
    }
    return b;
  }
  private fxIn(c: BaseAudioContext, space: 'room' | 'land'): AudioNode {
    this.fx ??= {};
    if (!this.fx[space]) {
      const conv = c.createConvolver(); conv.buffer = space === 'land' ? this.reverbIR(c, 2.6, 0.7, 0.55) : this.reverbIR(c, 0.55, 0.9, 0.3);
      conv.connect(this.flt(c, 'highpass', space === 'land' ? 150 : 120, 0.5)).connect(this.master!);          // the low end of a room is mud: the return has none
      this.fx[space] = conv;
    }
    return this.fx[space]!;
  }
  /** Where a sound's nodes connect: the place in the world (`at`), plus `wet` of it sent to a shared reverb, at `level` (the sound's place in the mix: a blast near full scale, a footstep far below). */
  private voice(c: BaseAudioContext, at: V3 | undefined, wet = 0, space: 'room' | 'land' = 'land', level = 1): GainNode {
    const bus = c.createGain(); bus.gain.value = level; bus.connect(this.dest(at));
    if (wet > 0) {
      const s = c.createGain(); s.gain.value = wet; bus.connect(s);
      if (at) { const l = this.listenerPose.p, d = Math.hypot(at[0] - l[0], at[1] - l[1], at[2] - l[2]); s.gain.value = wet * REF_DISTANCE / (REF_DISTANCE + 1.1 * Math.max(0, d - REF_DISTANCE)); const a1 = this.flt(c, 'lowpass', Math.max(1800, 16000 / (1 + d / 45)), 0.5); s.connect(a1); a1.connect(this.fxIn(c, space)); }          // the room's answer to a far sound is dark too
      else s.connect(this.fxIn(c, space));
    }
    return bus;
  }
  /** A looping noise source that plays from `t` for `dur` seconds, starting at a random place in the noise. */
  private nz(c: BaseAudioContext, t: number, dur: number): AudioBufferSourceNode {
    const n = c.createBufferSource(); n.buffer = this.noise!; n.loop = true; n.start(t, Math.random() * 1.8); n.stop(t + dur);
    return n;
  }
  private flt(c: BaseAudioContext, type: BiquadFilterType, f: number, q = 0.7): BiquadFilterNode {
    const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q;
    return b;
  }
  /** A gain that rises to `peak` over `attack` seconds at `t` (linearly) and dies away exponentially over `decay`. */
  private env(c: BaseAudioContext, t: number, peak: number, attack: number, decay: number): GainNode {
    // a LINEAR attack: an exponential rise from 0.0001 spends all of its climb in the last fraction of a millisecond, which is a click (a thin line up to 10 kHz after every step)
    const g = c.createGain(), at = Math.max(0.0008, attack); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), t + at); g.gain.exponentialRampToValueAtTime(0.0001, t + at + decay);
    return g;
  }
  /** A tanh waveshaper (`drive` 1 = gentle .. 6 = hard): the punch and grit of loud sounds. A new node each time (only the curve is shared). */
  private shaper(c: BaseAudioContext, drive: number): WaveShaperNode {
    this.shapers ??= new Map();
    let curve = this.shapers.get(drive);
    if (!curve) {
      const n = 2048; curve = new Float32Array(n);
      for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(x * drive) / Math.tanh(drive); }
      this.shapers.set(drive, curve);
    }
    const w = c.createWaveShaper(); w.curve = curve; w.oversample = '2x';
    return w;
  }
  /** One sine (or other) tone that glides from `f0` to `f1`, with an envelope. */
  private tone(c: BaseAudioContext, dst: AudioNode, t: number, f0: number, f1: number, glide: number, peak: number, attack: number, decay: number, type: OscillatorType = 'sine'): OscillatorNode {
    const o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(5, f1), t + glide);
    o.connect(this.env(c, t, peak, attack, decay)).connect(dst); o.start(t); o.stop(t + attack + decay + 0.05);
    return o;
  }
  /** A burst of filtered noise with an envelope. */
  private puff(c: BaseAudioContext, dst: AudioNode, t: number, type: BiquadFilterType, f: number, q: number, peak: number, attack: number, decay: number, f1?: number): void {
    const n = this.nz(c, t, attack + decay + 0.03), fl = this.flt(c, type, f, q);
    if (f1) { fl.frequency.setValueAtTime(f, t); fl.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + attack + decay); }
    n.connect(fl).connect(this.env(c, t, peak, attack, decay)).connect(dst);
  }

  // ------------------------------------------------------------------------------------------------------------------ vehicles
  /**
   * A CAR'S SOUND that follows what you tell it: `const car = audio.vehicle(); car.set({ rpm, load, boost, speed, slip, loose })` every frame, `car.event('pop')`,
   * `car.stop()`. Synthesised engine (turbo, gear whine, anti-lag bangs), tyres, wind and knocks; runs in an AudioWorklet. See `VehicleState`. @experimental
   */
  vehicle(options: VehicleSoundOptions = {}): VehicleSound {
    return new VehicleSound(() => {
      if (this.offline) return null;
      const c = this.ensure();
      return c && this.master ? { ctx: c as AudioContext, out: this.master, muted: this.muted } : null;
    }, options);
  }
  /** A fixed stretch of the vehicle sound, played once: for `render` / `idev sound`, or a cut scene. `state(t)` gives the car at `t` seconds. */
  vehicleClip(seconds: number, state: (t: number) => VehicleState, events: { t: number; kind: VehicleEvent; v?: number }[] = [], options: VehicleSoundOptions = {}): void {
    const c = this.ensure();
    if (!c || !this.master) return;
    const s = synthVehicle(seconds, c.sampleRate, state, events, options), b = c.createBuffer(2, s.left.length, c.sampleRate);
    b.getChannelData(0).set(s.left); b.getChannelData(1).set(s.right);
    const src = c.createBufferSource(), g = c.createGain();
    g.gain.value = options.volume ?? 0.55;
    src.buffer = b; src.connect(g).connect(this.master); src.start();
  }

  // ------------------------------------------------------------------------------------------------------------------ volumes and songs
  private levels = { master: 1, sfx: 1, music: 1 };
  private main?: GainNode;
  private musicBus?: GainNode;
  /** `master` (the effects bus: what every sound connects to) and `musicBus` both go through `main` into the soft clipper. */
  private buildBuses(c: BaseAudioContext) {
    const out = Sfx.buildMaster(c);
    this.main = c.createGain(); this.main.gain.value = this.levels.master; this.main.connect(out);
    this.master = c.createGain(); this.master.gain.value = this.levels.sfx; this.master.connect(this.main);
    this.musicBus = c.createGain(); this.musicBus.gain.value = this.levels.music; this.musicBus.connect(this.main);
  }
  /** Set a volume, 0..1 (more boosts): `'master'` everything, `'sfx'` effects and voices, `'music'` songs and music files. Kept until changed, also before audio has started. */
  setVolume(which: 'master' | 'sfx' | 'music', value: number): void {
    const v = Math.max(0, Math.min(2, Number.isFinite(value) ? value : 1));
    this.levels[which] = v;
    const node = which === 'master' ? this.main : which === 'sfx' ? this.master : this.musicBus;
    if (node && this.ctx) node.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03);
  }
  getVolume(which: 'master' | 'sfx' | 'music'): number { return this.levels[which]; }

  /**
   * Play a song made of patterns (see `Song` in `music.ts`): no files, tracks come in as the returned player's `intensity` rises. Before the first click or key press it waits and
   * starts by itself. `volume` is this song's own level (the `'music'` volume applies on top). Offline (`render`, `idev sound --play`) it fills the whole render. @experimental
   */
  playSong(song: Song, o: { volume?: number; fade?: number; intensity?: number } = {}): MusicPlayer {
    const offline = this.offline, mine = offline ? { ctx: this.ctx!, bus: this.master!, noise: this.noise!, offline: true } : null;
    const player = new MusicPlayer(offline && o.intensity !== undefined ? { ...song, tracks: song.tracks.filter((t) => (t.from ?? 0) <= o.intensity!).map((t) => ({ ...t, from: 0 })) } : song,
      () => mine ?? (this.ctx && this.musicBus && this.noise && !this.offline ? { ctx: this.ctx, bus: this.musicBus, noise: this.noise, offline: false } : null), o.volume ?? 0.6, o.fade ?? 1);
    if (o.intensity !== undefined && !offline) player.intensity = o.intensity;
    this.ensure();
    return player;
  }

  private samples = new Set<SampleSound>();
  /**
   * Play YOUR OWN samples (mono `Float32Array`, `[left, right]`, an `AudioBuffer`, or the name of a loaded sound) as a sound you can hold: loop it, put it `at` a place and move it,
   * read `time`, change `rate` and `volume`, `seek`, `follow(t)` to keep it in step with something on screen, `stop()`. Before the first click or key press it waits. @experimental
   */
  playSamples(source: Float32Array | Float32Array[] | AudioBuffer | string, o: SampleOptions = {}): SampleSound {
    const data = typeof source === 'string' ? this.bank.get(source) : source instanceof Float32Array ? [source] : source;
    if (!data) throw new Error(`playSamples: no sound loaded as "${source as string}"`);
    const offline = this.offline, mine = offline ? { ctx: this.ctx!, bus: this.master!, listener: () => this.listenerPose.p } : null;
    const out = (): SampleOutput | null => {
      if (mine) return mine;
      const bus = o.bus === 'music' ? this.musicBus : this.master;
      return this.ctx && bus && !this.offline ? { ctx: this.ctx, bus, listener: () => this.listenerPose.p } : null;
    };
    const sound = new SampleSound(data, o, out, (s) => this.samples.delete(s));
    if (!offline) { this.samples.add(sound); this.ensure(); }
    return sound;
  }

  /**
   * The Web Audio graph, for what the engine has no call for: the context and the node to connect into (`'sfx'` or `'music'`, so the volume controls apply). Null before the first
   * click or key press. @experimental
   */
  output(bus: 'sfx' | 'music' = 'sfx'): { context: BaseAudioContext; input: AudioNode } | null {
    const c = this.ensure() ?? this.ctx, input = bus === 'music' ? this.musicBus : this.master;
    return c && input ? { context: c, input } : null;
  }

  private ensure(): AudioContext | undefined {
    if (this.muted || !this.gesture) return undefined;
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return undefined;
      this.ctx = new AC();
      this.buildBuses(this.ctx);
      queueMicrotask(() => this.setListener(this.listenerPose.p, this.listenerPose.f, this.listenerPose.u));
      this.noise = Sfx.makeNoise(this.ctx, Math.random);
    }
    if (this.ctx.state === 'suspended' && !this.offline) void this.ctx.resume();
    if (this.pendingMusic) { const m = this.pendingMusic; this.pendingMusic = null; queueMicrotask(() => this.playMusic(m.name, m)); }
    if (this.samples.size) queueMicrotask(() => { for (const s of this.samples) s.start(); });
    return this.ctx;
  }

  /**
   * Load a sound file (wav, mp3, ogg...) under a name: `await sfx.load('coin', '/sounds/coin.ogg')`. `source` is a URL, a Blob or the bytes. Decoding
   * does not need a user gesture, so you can load everything at start-up.
   */
  async load(name: string, source: string | Blob | ArrayBuffer): Promise<void> {
    const bytes = typeof source === 'string' ? await (await fetch(source)).arrayBuffer() : source instanceof Blob ? await source.arrayBuffer() : source;
    const OAC = window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    this.bank.set(name, await new OAC(2, 1, 44100).decodeAudioData(bytes.slice(0)));
  }
  /** Has a sound been loaded under this name? */
  has(name: string): boolean { return this.bank.has(name); }
  /** Forget a loaded sound (the built-in synthesised one, if there is one, plays again). */
  unload(name: string): boolean { return this.bank.delete(name); }
  /** Load several sounds at once: `await audio.loadAll({ gunshot: 'a.ogg', 'footstep:grass': 'g.ogg', 'gunshot.2': b })`. */
  async loadAll(files: Record<string, string | Blob | ArrayBuffer>): Promise<void> {
    await Promise.all(Object.entries(files).map(([name, src]) => this.load(name, src)));
  }

  /**
   * BRING YOUR OWN SOUNDS: a loaded sound named like a built-in one REPLACES it, so a game written against the synthesised sounds (`audio.gunshot(at)`, `audio.footstep('grass')`) plays
   * your recordings with no change to its code. Names: the method (`gunshot`, `explosion`, `axeChop`, `treeFall`, `cannon`, `impact`, `splash`, `chirp`, `cricket`, `footstep`, `exhaustPop`,
   * `click`, `win`, `lose`), optionally `method:kind` for the ones with a kind (`footstep:grass`, `footstep:wood`, `chirp:caw`), and `.1`, `.2`... for variants chosen at random
   * (`gunshot.1`, `gunshot.2`; `footstep:grass.1`). A more specific name wins (`footstep:grass` over `footstep`). Looping sounds (engine, wind, rain, tyres, rumble) stay synthesised.
   */
  static readonly OVERRIDABLE = ['explosion', 'axeChop', 'treeFall', 'cannon', 'gunshot', 'impact', 'splash', 'chirp', 'cricket', 'footstep', 'exhaustPop', 'click', 'win', 'lose'] as const;
  /** Which loaded sound would play for `method` (and `kind`), or null when the synthesised one plays. */
  overrideFor(method: string, kind?: string): string | null {
    const names = [...this.bank.keys()];
    const group = (base: string) => names.filter((n) => n === base || (n.startsWith(base + '.') && /^\d+$/.test(n.slice(base.length + 1))));
    for (const base of kind ? [`${method}:${kind}`, method] : [method]) {
      const g = group(base);
      if (g.length) return g[Math.floor(Math.random() * g.length)];
    }
    return null;
  }
  private wrapOverridable() {
    // per method: which argument is the kind, where the position is, how loud and how late (all optional)
    const spec: Record<string, (a: unknown[]) => { kind?: string; at?: V3; volume?: number; rate?: number; delay?: number }> = {
      explosion: (a) => ({ at: a[0] as V3 }), axeChop: (a) => ({ at: a[0] as V3 }), cannon: (a) => ({ at: a[0] as V3 }), gunshot: (a) => ({ at: a[0] as V3 }),
      treeFall: (a) => ({ delay: (a[0] as number | undefined) ?? 1.8, at: a[1] as V3 }),
      impact: (a) => ({ at: a[2] as V3, volume: Math.min(1, ((a[0] as number) || 0) / 30), rate: 1.3 / Math.sqrt(Math.max(0.5, (a[1] as number | undefined) ?? 1)) }),
      splash: (a) => ({ at: a[1] as V3, volume: Math.min(1, 0.4 + 0.3 * ((a[0] as number | undefined) ?? 1)) }),
      chirp: (a) => ({ kind: (a[0] as string | undefined) ?? 'tweet', at: (a[1] as { at?: V3 } | undefined)?.at, volume: (a[1] as { volume?: number } | undefined)?.volume, rate: (a[1] as { pitch?: number } | undefined)?.pitch }),
      cricket: (a) => ({ at: a[0] as V3, volume: (a[1] as number | undefined) ?? 1 }),
      footstep: (a) => ({ kind: (a[0] as string | undefined) ?? 'grass', volume: Math.min(1, 0.35 + ((a[1] as number | undefined) ?? 0.6)), at: a[2] as V3 }),
      exhaustPop: (a) => ({ at: a[0] as V3, volume: Math.min(1, 0.4 + 0.4 * ((a[1] as number | undefined) ?? 1)) }),
      click: () => ({}), win: () => ({}), lose: () => ({}),
    };
    const self = this as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const name of Sfx.OVERRIDABLE) {
      const synth = self[name].bind(this) as (...a: unknown[]) => unknown, f = spec[name];
      self[name] = (...args: unknown[]) => {
        if (this.bank.size) {
          const o = f(args), key = this.overrideFor(name, o.kind);
          if (key) {
            const play = () => this.play(key, { volume: o.volume, rate: (o.rate ?? 1) * (0.96 + Math.random() * 0.08), at: o.at });
            if (o.delay) setTimeout(play, o.delay * 1000); else play();
            return undefined;
          }
        }
        return synth(...args);
      };
    }
  }

  /** Play a loaded sound: `volume` 0..1 (default 1), `rate` playback speed (pitch, default 1), `at` a world position for 3D sound, `loop`. Returns the node (`.stop()`), or null before the first user gesture. */
  play(name: string, o: { volume?: number; rate?: number; at?: V3; loop?: boolean } = {}): AudioBufferSourceNode | null {
    const buf = this.bank.get(name), c = this.ensure();
    if (!buf || !c || !this.master) return null;
    const src = c.createBufferSource(); src.buffer = buf; src.loop = o.loop ?? false; src.playbackRate.value = o.rate ?? 1;
    const g = c.createGain(); g.gain.value = o.volume ?? 1;
    src.connect(g).connect(this.dest(o.at)); src.start();
    return src;
  }

  /**
   * Start background music from a loaded sound (looping, fading in over `fade` seconds; the previous track fades out). Before the first user
   * gesture the request waits and starts by itself on it.
   */
  playMusic(name: string, o: { volume?: number; fade?: number; loop?: boolean } = {}): void {
    const volume = o.volume ?? 0.4, fade = o.fade ?? 1.2, loop = o.loop ?? true;
    const c = this.ensure();
    if (!c || !this.master) { this.pendingMusic = { name, volume, fade, loop }; return; }
    const buf = this.bank.get(name);
    if (!buf) return;
    this.stopMusic(fade);
    const src = c.createBufferSource(); src.buffer = buf; src.loop = loop;
    const gain = c.createGain(); gain.gain.value = 0.0001;
    src.connect(gain).connect(this.musicBus ?? this.master); src.start();
    gain.gain.setTargetAtTime(volume, c.currentTime, Math.max(0.01, fade / 3));
    this.musicNode = { src, gain };
  }

  /** Fade the music out over `fade` seconds (default 1.2) and stop it. */
  stopMusic(fade = 1.2): void {
    this.pendingMusic = null;
    const m = this.musicNode, c = this.ctx;
    if (!m || !c) return;
    this.musicNode = null;
    m.gain.gain.setTargetAtTime(0.0001, c.currentTime, Math.max(0.01, fade / 3));
    setTimeout(() => { try { m.src.stop(); } catch { /* already stopped */ } }, fade * 1000 + 100);
  }
  /** Is music playing (or waiting for the first gesture)? */
  get musicPlaying(): boolean { return this.musicNode !== null || this.pendingMusic !== null; }

  // ------------------------------------------------------------------------------------------------------------------ rendering to samples (so a sound can be measured)
  private static readonly STATE_KEYS = ['ctx', 'master', 'noise', 'motor', 'rumble', 'windBed', 'rainBed', 'tyreBed', 'staticBed', 'droneVoice', 'gesture', 'muted', 'offline', 'musicNode', 'fx', 'shapers', 'talk', 'main', 'musicBus'] as const;
  private swapState(next: Record<string, unknown>): Record<string, unknown> {
    const me = this as unknown as Record<string, unknown>, prev: Record<string, unknown> = {};
    for (const k of Sfx.STATE_KEYS) { prev[k] = me[k]; me[k] = next[k]; }
    return prev;
  }
  /**
   * RENDER a sound to samples instead of playing it, with no speaker and no user gesture: the same synthesis, run in an `OfflineAudioContext`, and repeatable (`Math.random` is seeded, so
   * `seed` 1 always gives the same footstep). `play` makes the sound (`s => s.gunshot()`); `events` are more calls at a time (`{ t: 2, run: s => s.setEngine(0.8, 1) }`, for the looping sounds that follow a
   * value). Returns left and right samples; hand them to `soundMetrics`, `spectrogram`, `soundLint`, `compareSounds` and `encodeWav` (`analyze.ts`), or run `idev sound <name>`.
   */
  async render(play: ((s: Sfx) => void) | null, o: { seconds?: number; sampleRate?: number; seed?: number; events?: { t: number; run: (s: Sfx) => void }[] } = {}): Promise<{ left: Float32Array; right: Float32Array; sampleRate: number }> {
    const sr = o.sampleRate ?? 44100, seconds = o.seconds ?? 3;
    const OAC = window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    const off = new OAC(2, Math.ceil(seconds * sr), sr);
    let seed = (o.seed ?? 1) >>> 0 || 1;
    const rnd = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const master = Sfx.buildMaster(off);
    const mine: Record<string, unknown> = { ctx: off, master, noise: Sfx.makeNoise(off, rnd), gesture: true, muted: false, offline: true };
    const run = (f: (s: Sfx) => void) => {
      const prev = this.swapState(mine), realRandom = Math.random;
      Math.random = rnd;
      try { this.setListener(this.listenerPose.p, this.listenerPose.f, this.listenerPose.u); f(this); }
      finally { Math.random = realRandom; for (const k of Sfx.STATE_KEYS) mine[k] = (this as unknown as Record<string, unknown>)[k]; this.swapState(prev); }
    };
    const used = new Set<number>();
    for (const ev of [...(o.events ?? [])].sort((a, b) => a.t - b.t)) {
      if (ev.t <= 0) { run(ev.run); continue; }
      let q = Math.max(128, Math.round(ev.t * sr / 128) * 128);                      // a suspend can only be at a multiple of 128 frames, one per frame
      while (used.has(q)) q += 128;
      if (q >= off.length) continue;                                                // after the end of the render
      used.add(q);
      void off.suspend(q / sr).then(() => { run(ev.run); void off.resume(); });
    }
    if (play) run(play);
    const buf = await off.startRendering();
    return { left: buf.getChannelData(0).slice(), right: buf.getChannelData(1).slice(), sampleRate: sr };
  }

  get state(): string {
    return this.ctx ? this.ctx.state : 'not-started';
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.muted) {
      this.setRumble(0);
      void this.ctx?.suspend();
    } else void this.ctx?.resume();
    return this.muted;
  }

  /**
   * A BIG EXPLOSION, in layers: a bright crack, a fireball (noise through a filter that closes from 5 kHz to 140 Hz), a sub-bass boom, the rolling clatter of debris and a low rumble, all of it
   * sent to a long open-air reverb. `at` places it in 3D.
   */
  explosion(at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const t = c.currentTime + 0.005, bus = this.voice(c, at, 0.45, 'land', 0.38), R = Math.random;
    this.puff(c, bus, t, 'highpass', 1500, 0.7, 1.5, 0.0006, 0.07);
    this.puff(c, bus, t, 'bandpass', 2200, 0.6, 2.4, 0.0006, 0.04);
    const sat = this.shaper(c, 2.2); sat.connect(bus);                                              // the fireball and the boom are pushed into a saturator: thick, not clean
    this.puff(c, sat, t, 'lowpass', 5500, 0.7, 0.75, 0.004, 2.1, 140);
    this.tone(c, sat, t, 80, 22, 1.5, 1.05, 0.004, 2.0);
    this.tone(c, bus, t, 150, 46, 0.9, 0.5, 0.004, 0.7, 'triangle');
    this.puff(c, bus, t, 'lowpass', 130, 0.7, 0.5, 0.25, 3.0);
    for (let i = 0; i < 18; i++) {                                                                      // debris landing, further apart and softer as it goes on
      const dt = 0.2 + i * 0.15 * (0.7 + R() * 0.9), a = 0.3 * Math.exp(-dt * 0.8) * (0.5 + R() * 0.5);
      this.puff(c, bus, t + dt, 'bandpass', 250 + R() * 1800, 1.2, a, 0.002, 0.05 + R() * 0.1);
    }
  }

  /** One axe blow on wood: a sharp transient, the 'thock' of the blade, a few damped resonances of the log and a low knock. */
  axeChop(at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const t = c.currentTime + 0.003, bus = this.voice(c, at, 0.14, 'room', 0.3), R = Math.random, j = 0.92 + R() * 0.16;
    this.puff(c, bus, t, 'highpass', 2500, 0.7, 1.1, 0.0003, 0.009);
    this.puff(c, bus, t, 'bandpass', 1100 * j, 1.2, 3.0, 0.0008, 0.05);
    [170, 330, 590, 880].forEach((f, i) => this.tone(c, bus, t, f * j, f * j * 0.97, 0.12, 0.24 / (i + 1), 0.0008, 0.1 + 0.05 * (3 - i) / 3));
    this.tone(c, bus, t, 120 * j, 62, 0.07, 0.3, 0.0008, 0.12);
  }

  /** A TREE COMING DOWN: a creak, splintering cracks, the swish of the crown through other branches, then (after `delay` seconds) a crash with debris. */
  treeFall(delay = 1.8, pos?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const t = c.currentTime + 0.003, bus = this.voice(c, pos, 0.4, 'land', 0.35), R = Math.random;
    this.puff(c, bus, t, 'bandpass', 720, 7, 0.16, 0.35, Math.max(0.3, delay * 0.6), 430);
    for (let i = 0; i < 7; i++) {
      const at = t + 0.05 + i * (delay * 0.12) + R() * 0.05, a = 0.35 + i * 0.07;
      this.puff(c, bus, at, 'highpass', 1400, 0.7, a, 0.0005, 0.06 + R() * 0.04);
      this.puff(c, bus, at, 'bandpass', 480 + R() * 300, 2.2, a * 0.7, 0.001, 0.08);
    }
    this.puff(c, bus, t + delay * 0.3, 'bandpass', 3000, 0.5, 0.16, Math.max(0.2, delay * 0.55), 0.35);
    const at = t + delay;
    this.puff(c, bus, at, 'lowpass', 1100, 0.7, 0.95, 0.004, 1.9, 80);
    this.tone(c, bus, at, 68, 22, 0.9, 1.15, 0.004, 1.7);
    this.puff(c, bus, at, 'highpass', 1600, 0.7, 0.4, 0.001, 0.12);
    for (let i = 0; i < 9; i++) this.puff(c, bus, at + 0.06 + i * 0.09 * (0.6 + R()), 'bandpass', 350 + R() * 2200, 1.1, 0.3 * Math.exp(-i * 0.25), 0.002, 0.05 + R() * 0.09);
  }

  /**
   * A RIFLE SHOT, in layers: a one-millisecond click and the crack (the bullet's shock wave), the blast of the muzzle (noise through a closing filter), a THUD (a falling sine at 150 Hz and a deeper one
   * under it through a saturator: the punch you feel in the chest) and a short bark at 450 Hz, then the report coming back as a few soft, dark reflections off trees and ground (several, not one echo: one
   * echo sounds like a tin can) over an open-air tail. `at` places it in 3D and the air takes the highs of a far one. `{ close: true }` is YOUR OWN rifle: more thud, a short tail, and a spent
   * casing that drops with a dull fud a moment later (`casing`).
   */
  gunshot(at?: V3, o: { close?: boolean } = {}) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const close = o.close ?? false, R = Math.random, t = c.currentTime + 0.003, bus = this.voice(c, at, close ? 0.04 : 0.07, 'land', 0.3);
    this.puff(c, bus, t, 'highpass', 3500, 0.7, 1.4, 0.0004, 0.006);
    // the CRACK of the bullet's own shock wave: a sharp snap of air, a very short noise sweep falling from 7 kHz to 2 kHz (the sound of a whip)
    this.puff(c, bus, t, 'bandpass', 7000, 1.4, 2.2, 0.0003, 0.012, 2000);
    this.puff(c, bus, t + 0.002, 'highpass', 5000, 0.7, 0.8, 0.0003, 0.02);
    this.puff(c, bus, t, 'bandpass', 2700, 0.5, 6.0, 0.0005, 0.05);
    this.puff(c, bus, t, 'lowpass', 2400, 0.7, 2.4, 0.001, 0.15, 260);
    this.puff(c, bus, t, 'bandpass', 450, 0.8, 2.6, 0.001, 0.09);
    const sat = this.shaper(c, 3); sat.connect(bus);
    this.tone(c, sat, t, 150, 52, 0.1, close ? 0.9 : 0.16, 0.001, 0.13);
    this.tone(c, sat, t, 74, 38, 0.2, close ? 0.7 : 0.08, 0.002, 0.2);
    for (let i = 0; i < 4; i++) this.puff(c, bus, t + 0.09 + i * 0.07 + R() * 0.06, 'lowpass', 1600 - i * 250, 0.7, (close ? 0.2 : 0.3) * (0.8 - i * 0.18), 0.004, 0.06 + i * 0.03);
    if (close) this.casing(undefined, 0.32 + R() * 0.2);
  }

  /**
   * PLAY A RECIPE: a sound written as data (`SoundRecipe`: layers of band-passed noise and gliding sines), what `idev sound --from recording.wav` makes from a recording, so a real sound lives in your
   * code as a few lines and no audio file. `at` places it in 3D; `o.level` scales it.
   */
  recipe(r: SoundRecipe, at?: V3, o: { level?: number } = {}) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const t = c.currentTime + 0.003, bus = this.voice(c, at, r.wet ?? 0, r.space ?? 'room', (r.level ?? 0.5) * (o.level ?? 1));
    for (const l of r.layers) {
      if (l.k === 'tone') this.tone(c, bus, t + l.at, l.f, l.f1 ?? l.f, Math.max(0.01, l.decay * 0.6), l.peak, l.attack, l.decay);
      else {                                                            // two band-pass stages in a row: one has skirts of only 6 dB per octave, and a loud low layer leaks into every band above it
        const tt = t + l.at, n = this.nz(c, tt, l.attack + l.decay + 0.03), q = (l.q ?? 3) * 1.5, f1 = this.flt(c, 'bandpass', l.f, q), f2 = this.flt(c, 'bandpass', l.f, q);
        if (l.f1) for (const f of [f1, f2]) { f.frequency.setValueAtTime(l.f, tt); f.frequency.exponentialRampToValueAtTime(Math.max(20, l.f1), tt + l.attack + l.decay); }
        n.connect(f1).connect(f2).connect(this.env(c, tt, l.peak, l.attack, l.decay)).connect(bus);
      }
    }
  }

  /** A spent brass CASING hitting the ground: a dull knock (a short low drop, no ring) and a second, smaller bounce. `delay` seconds from now. */
  casing(at?: V3, delay = 0.3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const R = Math.random, t = c.currentTime + delay, bus = this.voice(c, at, 0.04, 'room', 0.55), f = 520 + R() * 120;
    for (const [i, k] of [[0, 1], [0.11 + R() * 0.04, 0.45]]) {
      const tt = t + i;
      this.puff(c, bus, tt, 'lowpass', 1500, 0.7, 0.6 * k, 0.0005, 0.035);          // the dull knock of brass on dirt: soft, no ring
      this.tone(c, bus, tt, f, f * 0.55, 0.03, 0.55 * k, 0.0006, 0.07);              // the fud: a short low drop
      this.tone(c, bus, tt, f * 2.4, f * 2.2, 0.02, 0.08 * k, 0.0006, 0.04);         // a trace of metal on top
    }
  }

  /** A CANNON: a hard front, a deep boom that falls in pitch, the blast (noise through a closing filter) and a long low tail. */
  cannon(at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const t = c.currentTime + 0.003, bus = this.voice(c, at, 0.55, 'land', 0.3);
    this.puff(c, bus, t, 'bandpass', 1800, 0.6, 0.7, 0.0005, 0.03);
    this.tone(c, bus, t, 96, 28, 0.5, 1.2, 0.002, 1.0);
    this.tone(c, bus, t, 190, 62, 0.3, 0.55, 0.002, 0.35, 'triangle');
    this.puff(c, bus, t, 'lowpass', 1500, 0.7, 0.9, 0.002, 0.8, 90);
    this.puff(c, bus, t + 0.05, 'lowpass', 120, 0.7, 0.4, 0.1, 1.6);
  }

  /** A thud: `speed` is the closing speed in cells/s (louder and sharper when fast), `mass` makes it deeper. Rate-limit it yourself for piles. */
  impact(speed: number, mass = 1, at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const v = Math.min(1, speed / 40), t = c.currentTime + 0.002, bus = this.voice(c, at, 0.1, 'room', 0.35), f = Math.max(45, 160 / Math.cbrt(Math.max(0.2, mass)));
    this.puff(c, bus, t, 'highpass', 1800, 0.7, 0.12 + 0.9 * v, 0.0004, 0.014);
    this.puff(c, bus, t, 'lowpass', 600 + 2500 * v, 0.8, 0.12 + 0.8 * v, 0.001, 0.16, 140);
    this.tone(c, bus, t, f, 40, 0.12, 0.06 + 0.45 * v, 0.001, 0.14 + 0.05 * v);
  }

  /** A SPLASH: a bright burst of water, a body of low noise and a few bubbles popping. `size` scales loudness and length. */
  splash(size = 1, at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const t = c.currentTime + 0.002, len = 0.5 + 0.4 * Math.min(2, size), bus = this.voice(c, at, 0.15, 'room', 0.5), R = Math.random, k = Math.min(2, 0.5 + size);
    this.puff(c, bus, t, 'bandpass', 2400, 0.8, 0.45 * k, 0.015, len, 700);
    this.puff(c, bus, t, 'lowpass', 420, 0.7, 0.18 * k, 0.01, 0.3);
    for (let i = 0; i < 5 + Math.floor(4 * size); i++) { const f = 650 + R() * 1300; this.tone(c, bus, t + 0.03 + R() * len, f, f * (1.6 + R() * 0.6), 0.05, 0.04 * k, 0.003, 0.05); }
  }

  /**
   * A vehicle engine: call every frame with `rpm` 0..1 (idle .. redline: the revs from a `Gearbox`, or just the speed) and `load` 0..1 (throttle). It is built the way an engine sounds: a
   * pulse train at the FIRING rate (a four-cylinder fires twice a revolution) with an octave above and below, through the resonances of an exhaust, a slow wobble in the idle, and an intake hiss
   * that opens with the throttle. The pitch follows the revs, the level and the brightness follow the load. Pass `null` to switch it off.
   */
  /** @deprecated use `audio.vehicle()`, the fuller car sound. */
  setEngine(speed: number | null, load = 0) {
    if (speed === null) { if (this.motor) this.motor.gain.gain.setTargetAtTime(0, this.ctx!.currentTime, 0.1); return; }
    const c = this.ensure();
    if (!c || !this.master) return;
    if (!this.motor) {
      const osc = c.createOscillator(); osc.type = 'sawtooth';
      const sub = c.createOscillator(); sub.type = 'square';
      const harm = c.createOscillator(); harm.type = 'sawtooth';
      const mix = (o: OscillatorNode, v: number) => { const g = c.createGain(); g.gain.value = v; o.connect(g); return g; };
      const lp = this.flt(c, 'lowpass', 500, 1.1), pk1 = this.flt(c, 'peaking', 170, 1.6), pk2 = this.flt(c, 'peaking', 430, 2);
      pk1.gain.value = 7; pk2.gain.value = 4;
      mix(osc, 0.5).connect(lp); mix(sub, 0.34).connect(lp); mix(harm, 0.16).connect(lp);
      const gain = c.createGain(); gain.gain.value = 0;
      lp.connect(pk1).connect(pk2).connect(gain).connect(this.master);
      const lope = c.createOscillator(), lg = c.createGain(); lope.frequency.value = 0.8; lg.gain.value = 0.7; lope.connect(lg).connect(osc.frequency); lope.start();     // the uneven idle
      const ns = c.createBufferSource(); ns.buffer = this.noise ?? null; ns.loop = true;
      const nf = this.flt(c, 'bandpass', 750, 0.8), ng = c.createGain(); ng.gain.value = 0;
      ns.connect(nf).connect(ng).connect(gain); ns.start(0, Math.random() * 1.5);
      osc.start(); sub.start(); harm.start();
      this.motor = { osc, sub, harm, lp, gain, noise: ng };
    }
    const m = this.motor, s = Math.min(1, Math.max(0, speed)), f = 24 + s * 130 + load * 12, t = c.currentTime;
    m.osc.frequency.setTargetAtTime(f, t, 0.045); m.sub.frequency.setTargetAtTime(f * 0.5, t, 0.045); m.harm.frequency.setTargetAtTime(f * 2, t, 0.045);
    m.lp.frequency.setTargetAtTime(330 + s * 900 + load * 1500, t, 0.08);
    m.gain.gain.setTargetAtTime(0.035 + 0.075 * load + 0.03 * s, t, 0.1);
    m.noise.gain.setTargetAtTime(0.05 * load * (0.4 + s), t, 0.1);
  }

  // ------------------------------------------------------------------------------------------------------------------ ambience (wind, rain, birds, crickets, footsteps, tyres)
  private windBed?: { gain: GainNode; bp: BiquadFilterNode };
  private rainBed?: { gain: GainNode };
  private tyreBed?: { gain: GainNode; bp: BiquadFilterNode };

  /** A looping bed of noise: `kind` shapes it. Made once, then only its gain and filter move. */
  private bed(freq: number, q: number, type: BiquadFilterType, extra?: (c: AudioContext, bp: BiquadFilterNode) => void): { gain: GainNode; bp: BiquadFilterNode } | undefined {
    const c = this.ctx;
    if (!c || !this.master || !this.noise) return undefined;
    const src = c.createBufferSource(); src.buffer = this.noise; src.loop = true;
    const bp = c.createBiquadFilter(); bp.type = type; bp.frequency.value = freq; bp.Q.value = q;
    const gain = c.createGain(); gain.gain.value = 0;
    src.connect(bp).connect(gain).connect(this.master); src.start(0, Math.random() * 1.5);
    extra?.(c, bp);
    return { gain, bp };
  }

  /**
   * WIND: a soft band of noise whose pitch drifts slowly (two low oscillators move the filter) and whose loudness follows `level` 0..1 (0 = off; 0.15 a breeze, 0.6 a gale).
   * Call it every frame with the level you want; it eases there.
   */
  setWind(level: number) {
    if (!this.ensure()) return;
    const c = this.ctx!;
    if (!this.windBed) {
      const out = c.createGain(); out.gain.value = 0;
      const bright = this.flt(c, 'lowpass', 600, 0.5); out.connect(bright).connect(this.master!);                // a gale is brighter than a breeze: this opens with the level
      let first: BiquadFilterNode | undefined;
      // one strand: noise, a band whose pitch wanders (`lfoHz`, `depth`), gusts (its loudness follows a slow oscillator), placed left or right
      const strand = (pan: number, f: number, q: number, lfoHz: number, depth: number, gustHz: number, v: number) => {
        const src = c.createBufferSource(); src.buffer = this.noise ?? null; src.loop = true; src.start(0, Math.random() * 1.5);
        const bp = this.flt(c, 'bandpass', f, q), lp = this.flt(c, 'lowpass', f * 3, 0.5);
        const fl = c.createOscillator(), fg = c.createGain(); fl.frequency.value = lfoHz; fg.gain.value = depth; fl.connect(fg).connect(bp.frequency); fl.start();
        const gust = c.createGain(); gust.gain.value = v * 0.7; const al = c.createOscillator(), ag = c.createGain(); al.frequency.value = gustHz; ag.gain.value = v * 0.3; al.connect(ag).connect(gust.gain); al.start();
        const pn = c.createStereoPanner(); pn.pan.value = pan;
        src.connect(bp).connect(lp).connect(gust).connect(pn).connect(out);
        first ??= bp;
      };
      strand(-0.7, 330, 0.7, 0.11, 140, 0.13, 1.3); strand(0.7, 270, 0.7, 0.17, 110, 0.19, 1.3); strand(0, 120, 0.9, 0.07, 45, 0.09, 1.0);
      const whistle = c.createBufferSource(); whistle.buffer = this.noise ?? null; whistle.loop = true; whistle.start(0, Math.random() * 1.5);
      const wb = this.flt(c, 'bandpass', 1150, 11), wl = c.createOscillator(), wg = c.createGain(), wo = c.createGain(); wl.frequency.value = 0.05; wg.gain.value = 320; wo.gain.value = 0.35; wl.connect(wg).connect(wb.frequency); wl.start();
      whistle.connect(wb).connect(wo).connect(out);
      this.windBed = { gain: out, bp: bright };
      void first;
    }
    const lv = Math.min(1, Math.max(0, level));
    this.windBed.gain.gain.setTargetAtTime(lv * 0.7, c.currentTime, 0.6);
    this.windBed.bp.frequency.setTargetAtTime(500 + 3500 * lv, c.currentTime, 0.6);
  }

  private staticBed?: { gain: GainNode; bp: BiquadFilterNode };
  /** TV STATIC: a harsh hiss, `level` 0..1 (0 = off). Call it every frame while the picture is breaking up. */
  setStatic(level: number) {
    if (!this.ensure()) return;
    this.staticBed ??= this.bed(2600, 0.25, 'highpass');
    if (this.staticBed) this.staticBed.gain.gain.setTargetAtTime(Math.min(1, Math.max(0, level)) * 0.1, this.ctx!.currentTime, 0.03);
  }
  private droneVoice?: { osc: OscillatorNode[]; base: number[]; gain: GainNode; lp: BiquadFilterNode; wind: { gain: GainNode; bp: BiquadFilterNode } | undefined };
  /**
   * A QUADCOPTER DRONE: four slightly detuned motors (a buzzing whine that rises with `rpm` 0..1) and the wind of its own speed (a hiss that gets louder and higher with `speed` 0..1).
   * Call it every frame while flying; `null` fades it out.
   */
  setDrone(rpm: number | null, speed = 0) {
    if (rpm === null) {
      if (this.droneVoice && this.ctx) { const t = this.ctx.currentTime; this.droneVoice.gain.gain.setTargetAtTime(0, t, 0.12); this.droneVoice.wind?.gain.gain.setTargetAtTime(0, t, 0.2); }
      return;
    }
    const c = this.ensure();
    if (!c || !this.master) return;
    if (!this.droneVoice) {
      const gain = c.createGain(); gain.gain.value = 0;
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800; lp.Q.value = 1.4;
      const base = [1, 1.012, 0.991, 1.027], osc = base.map((k) => { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 400 * k; const g = c.createGain(); g.gain.value = 0.25; o.connect(g).connect(lp); o.start(); const fl = c.createOscillator(), fg = c.createGain(); fl.frequency.value = 9 + 2.9 * base.indexOf(k); fg.gain.value = 0.09; fl.connect(fg).connect(g.gain); fl.start(); return o; });
      lp.connect(gain).connect(this.master);
      this.droneVoice = { osc, base, gain, lp, wind: this.bed(1800, 0.7, 'bandpass') };
    }
    const v = this.droneVoice, t = c.currentTime, r = Math.min(1, Math.max(0, rpm)), s = Math.min(1, Math.max(0, speed));
    v.osc.forEach((o, i) => o.frequency.setTargetAtTime((260 + 1350 * r) * v.base[i], t, 0.08));
    v.gain.gain.setTargetAtTime(0.02 + 0.04 * r, t, 0.1);
    v.lp.frequency.setTargetAtTime(1200 + 3600 * r, t, 0.1);
    if (v.wind) { v.wind.gain.gain.setTargetAtTime(0.2 * s * s, t, 0.15); v.wind.bp.frequency.setTargetAtTime(700 + 2400 * s, t, 0.15); }
  }

  /** RAIN: a steady fall of single drops over a soft hiss, wide in stereo, brighter and louder with `level` 0..1. */
  setRain(level: number) {
    if (!this.ensure()) return;
    const c = this.ctx!;
    if (!this.rainBed) {
      const sr = c.sampleRate, len = sr * 4, buf = c.createBuffer(2, len, sr);
      for (let ch = 0; ch < 2; ch++) {
        const d = buf.getChannelData(ch); let prev = 0;
        for (let i = 0; i < len; i++) { const x = Math.random() * 2 - 1; d[i] = (x - prev * 0.85) * 0.05; prev = x; }             // the hiss, tilted bright
        for (let k = 0; k < 4 * 150; k++) {                                                                                  // single drops, wrapping round the loop
          const pos = Math.floor(Math.random() * len), dur = Math.floor(sr * (0.002 + Math.random() * 0.007)), amp = 0.04 + Math.random() ** 3 * 0.5; let pv = 0;
          for (let i = 0; i < dur; i++) { const x = Math.random() * 2 - 1; d[(pos + i) % len] += (x - pv * 0.6) * amp * Math.exp(-i / (dur * 0.3)); pv = x; }
        }
      }
      const src = c.createBufferSource(); src.buffer = buf; src.loop = true; src.start(0, Math.random() * 3);
      const hp = this.flt(c, 'highpass', 1200, 0.5), lp = this.flt(c, 'lowpass', 9500, 0.5), gain = c.createGain(); gain.gain.value = 0;
      src.connect(hp).connect(lp).connect(gain).connect(this.master!);
      this.rainBed = { gain };
    }
    this.rainBed.gain.gain.setTargetAtTime(Math.min(1, Math.max(0, level)) * 0.5, c.currentTime, 0.5);
  }

  /** TYRES on the ground: a rolling roar that follows `speed` 0..1 and the ground (`rough` 0 tarmac .. 1 gravel and mud, which is lower and louder). */
  setTyres(speed: number, rough = 0.5) {
    if (!this.ensure()) return;
    this.tyreBed ??= this.bed(900, 0.7, 'bandpass');
    if (!this.tyreBed || !this.ctx) return;
    const t = this.ctx.currentTime, s = Math.min(1, Math.max(0, speed));
    this.tyreBed.bp.frequency.setTargetAtTime(500 + 900 * s - 300 * rough, t, 0.15);
    this.tyreBed.gain.gain.setTargetAtTime(Math.min(1, s * (0.35 + 0.65 * rough)) * 0.22, t, 0.12);
  }

  /**
   * A BIRD CALL, synthesised: 'tweet' (three quick notes), 'trill' (a run of fast up-down notes), 'coo' (two soft low notes, a dove), 'chirp' (one sharp note, a sparrow), 'caw' (a rough low bark, a crow).
   * `pitch` scales every frequency (1 = typical), `volume` 0..1, `at` a world position for 3D sound.
   */
  chirp(kind: 'tweet' | 'trill' | 'coo' | 'chirp' | 'caw' = 'tweet', o: { at?: V3; volume?: number; pitch?: number } = {}) {
    const c = this.ensure();
    if (!c || !this.master) return;
    const dst = this.voice(c, o.at, 0.25, 'land'), vol = (o.volume ?? 1) * 0.09, p = o.pitch ?? 1, t0 = c.currentTime + 0.01;
    const note = (t: number, f0: number, f1: number, dur: number, v: number, type: OscillatorType = 'sine', vib = 0) => {
      // a fundamental and a quieter octave above it (a real syrinx is not a pure sine); a rough call (sawtooth) also gets a soft octave below
      const part = (mul: number, amp: number, ty: OscillatorType) => {
        const os = c.createOscillator(); os.type = ty;
        os.frequency.setValueAtTime(f0 * p * mul, t); os.frequency.exponentialRampToValueAtTime(Math.max(40, f1 * p * mul), t + dur);
        if (vib) { const l = c.createOscillator(), lg = c.createGain(); l.frequency.value = 38; lg.gain.value = vib * p * mul; l.connect(lg).connect(os.frequency); l.start(t); l.stop(t + dur + 0.02); }
        const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v * vol * amp, t + dur * 0.2); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        os.connect(g).connect(dst); os.start(t); os.stop(t + dur + 0.03);
      };
      part(1, 1, type); part(2, 0.2, 'sine'); if (type === 'sawtooth') part(0.5, 0.35, 'triangle');
    };
    const r = () => 0.85 + Math.random() * 0.3;
    if (kind === 'tweet') { const f = 2600 * r(); for (let i = 0; i < 3; i++) note(t0 + i * 0.13, f * (1 + i * 0.12), f * (1.5 + i * 0.1), 0.09, 1, 'sine', 60); }
    else if (kind === 'trill') { const f = 3000 * r(), n = 7 + Math.floor(Math.random() * 6); for (let i = 0; i < n; i++) note(t0 + i * 0.05, f, f * (i % 2 ? 0.8 : 1.25), 0.045, 0.8, 'sine', 0); }
    else if (kind === 'coo') { const f = 520 * r(); note(t0, f, f * 0.9, 0.35, 1.2, 'sine', 8); note(t0 + 0.42, f * 1.05, f * 0.85, 0.5, 1.2, 'sine', 8); }
    else if (kind === 'chirp') note(t0, 3600 * r(), 5200, 0.07, 1.1, 'triangle', 0);
    else { const f = 380 * r(); for (let i = 0; i < 2; i++) note(t0 + i * 0.3, f, f * 0.7, 0.2, 1.4, 'sawtooth', 0); }
  }

  /** A CRICKET: groups of fast pulses of one high pitch (a chirp is a few pulses; a cricket sings several chirps). */
  cricket(at?: V3, volume = 1) {
    const c = this.ensure();
    if (!c || !this.master) return;
    const dst = this.voice(c, at, 0.12, 'land'), t0 = c.currentTime + 0.01, f = 4300 + Math.random() * 500;
    for (let gi = 0; gi < 3; gi++) for (let i = 0; i < 5; i++) {
      const t = t0 + gi * 0.21 + i * 0.038;
      this.tone(c, dst, t, f, f, 0.01, 0.045 * volume, 0.008, 0.026);
      this.tone(c, dst, t, f * 2, f * 2, 0.01, 0.006 * volume, 0.008, 0.02);
    }
  }

  /**
   * A FOOTSTEP on 'grass' (a soft thud and the swish of blades), 'dirt' (a dull scuff with grit), 'gravel' (a crunch of many stones), 'wood' (a knock, a hollow resonance and sometimes a creak),
   * 'stone' (a hard tick with a short ring) or 'water' (a slap and bubbles). `strength` 0..1 (a walk .5, a run 1, a jump landing 1.3); every call is a little different (pitch, length and the
   * grit are random).
   */
  footstep(surface: 'grass' | 'dirt' | 'gravel' | 'wood' | 'stone' | 'water' = 'grass', strength = 0.6, at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const R = Math.random, t = c.currentTime + 0.002, s = Math.min(1.5, Math.max(0.1, strength)) * ({ grass: 1.7, dirt: 1.8, wood: 1.3, stone: 1.6, gravel: 2.2, water: 2.2 })[surface], j = 0.85 + R() * 0.3, bus = this.voice(c, at, 0.1, 'room', 0.36);
    const grit = (n: number, span: number, f: number, v: number) => { for (let i = 0; i < n; i++) this.puff(c, bus, t + 0.005 + R() * span, 'bandpass', f * (0.7 + R() * 0.6), 2, v * s * (0.4 + R() * 0.6), 0.0004, 0.004 + R() * 0.008); };
    if (surface === 'grass') {
      this.tone(c, bus, t, 105 * j, 58, 0.08, 0.3 * s, 0.004, 0.1);
      this.puff(c, bus, t + 0.004, 'bandpass', 1050 * j, 0.6, 0.4 * s, 0.012, 0.15);
      this.puff(c, bus, t + 0.01, 'bandpass', 2600, 0.6, 0.04 * s, 0.015, 0.08);
      grit(3, 0.12, 2000, 0.05);
    } else if (surface === 'dirt') {
      this.tone(c, bus, t, 92 * j, 52, 0.09, 0.42 * s, 0.003, 0.11);
      this.puff(c, bus, t, 'lowpass', 850 * j, 0.6, 0.85 * s, 0.006, 0.09);
      grit(4, 0.09, 2200, 0.1);
    } else if (surface === 'gravel') {
      this.tone(c, bus, t, 100 * j, 60, 0.07, 0.22 * s, 0.003, 0.08);
      for (let i = 0; i < 14; i++) this.puff(c, bus, t + i * 0.016 + R() * 0.016, 'bandpass', 2300 + R() * 3300, 1.4, (0.1 + R() * 0.16) * s, 0.0004, 0.02 + R() * 0.05);
      this.puff(c, bus, t, 'lowpass', 600, 0.6, 0.3 * s, 0.004, 0.1);
    } else if (surface === 'wood') {
      this.tone(c, bus, t, 125 * j, 72, 0.09, 0.36 * s, 0.002, 0.13);
      this.puff(c, bus, t, 'bandpass', 800 * j, 1.1, 1.5 * s, 0.002, 0.11);
      this.puff(c, bus, t, 'bandpass', 1800 * j, 2, 0.9 * s, 0.001, 0.05);
      [210, 340].forEach((f) => this.tone(c, bus, t, f * j, f * j * 0.98, 0.1, 0.14 * s, 0.001, 0.12));
      if (R() < 0.3) this.puff(c, bus, t + 0.01, 'bandpass', 640 * j, 7, 0.5 * s, 0.03, 0.16, 430 * j);          // a creak is a noisy stick-slip, not a pitched tone
    } else if (surface === 'stone') {
      this.puff(c, bus, t, 'bandpass', 3200, 0.6, 1.0 * s, 0.0005, 0.035);
      this.tone(c, bus, t, 240 * j, 160, 0.04, 0.22 * s, 0.001, 0.06);
      this.puff(c, bus, t, 'bandpass', 4200 * j, 2.2, 0.28 * s, 0.001, 0.07);
    } else {
      this.puff(c, bus, t, 'bandpass', 1500 * j, 0.7, 0.8 * s, 0.01, 0.3, 600);
      this.puff(c, bus, t, 'lowpass', 500, 0.7, 0.4 * s, 0.01, 0.2);
      for (let i = 0; i < 3; i++) { const f = 700 + R() * 900; this.tone(c, bus, t + 0.04 + R() * 0.18, f, f * 1.8, 0.05, 0.07 * s, 0.003, 0.06); }
    }
  }

  /** A pop or crackle from the exhaust (lifting off the throttle at high revs). */
  exhaustPop(at?: V3, strength = 1) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const R = Math.random, t = c.currentTime + 0.002, bus = this.voice(c, at, 0.1, 'room', 0.25), k = Math.min(1.5, strength);
    this.puff(c, bus, t, 'bandpass', 600 + R() * 500, 0.9, 1.1 * k, 0.002, 0.08);
    this.puff(c, bus, t, 'highpass', 2200, 0.7, 0.3 * k, 0.0005, 0.015);
    this.tone(c, bus, t, 95, 50, 0.06, 0.5 * k, 0.002, 0.07);
  }

  /**
   * A VOICE THAT IS NOT WORDS: the mumble of someone talking, the way a game voices a character without a recording. It is a glottal buzz (a pitch that rises and falls over the sentence, a little
   * vibrato) through three formant filters that move from vowel to vowel, one syllable at a time, with a puff of noise for the consonants before them (hiss for s and f, a pop for t and p...), then
   * `muffled` rolls the highs off (behind a door, through a wall, or just a gruff voice). Pass the sentence (`'Good morning, traveller.'`) or the layout `PersonFace.say` returned, so the lips and the
   * voice follow the same syllables. Returns the length in seconds.
   * `pitch` is the voice in Hz (about 105 a deep man, 135 a man, 190 a woman, 260 a child), `mood` shapes it ('calm' default, 'excited' higher and livelier, 'angry' lower and rougher,
   * 'sad' slower and flatter), `speed` 1 is normal, `volume` 0..1, `at` a world position for 3D sound.
   */
  speak(what: string | Syllable[], o: { pitch?: number; mood?: 'calm' | 'excited' | 'angry' | 'sad'; speed?: number; volume?: number; at?: V3; muffled?: number; voice?: unknown } = {}): number {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return 0;
    this.talk ??= new Map();
    const key = o.voice ?? 'voice';
    this.talk.get(key)?.();                                                                   // the same speaker cuts off what they were saying
    const mood = o.mood ?? 'calm', R = Math.random, pitch = o.pitch ?? 130;
    const moodSpeed = mood === 'excited' ? 1.18 : mood === 'sad' ? 0.82 : mood === 'angry' ? 1.05 : 1;
    const lay = typeof what === 'string' ? layoutSpeech(what, (o.speed ?? 1) * moodSpeed, R) : what;
    if (!lay.length) return 0;
    const muffled = Math.min(1, Math.max(0, o.muffled ?? 0.45)), t = c.currentTime + 0.01;
    const bus = this.voice(c, o.at, 0.1, 'room', 0.5 * (o.volume ?? 1) * (1 - 0.4 * muffled));
    const vary = mood === 'excited' ? 0.3 : mood === 'angry' ? 0.12 : mood === 'sad' ? 0.05 : 0.16, base = pitch * (mood === 'angry' ? 0.9 : mood === 'excited' ? 1.08 : mood === 'sad' ? 0.93 : 1);
    const scale = 0.9 + pitch / 1000;                                   // higher voices have shorter vocal tracts: all the formants sit higher
    // THE SOURCE: the glottal pulse falls about 12 dB an octave (a sawtooth, 6, is the buzz of a robot): a wave of harmonics 1/n^1.7, two of them 7 cents apart for a little chorus
    const N = 48, re = new Float32Array(N + 1), im = new Float32Array(N + 1);
    for (let n = 1; n <= N; n++) im[n] = 1 / n ** 1.7;
    const wave = c.createPeriodicWave(re, im);
    const mk = (detune: number) => { const o2 = c.createOscillator(); o2.setPeriodicWave(wave); o2.detune.value = detune; o2.frequency.value = base; o2.start(t); return o2; };
    const osc = mk(0), osc2 = mk(7);
    const vib = c.createOscillator(), vg = c.createGain(); vib.frequency.value = 4.8 + R() * 1.2; vg.gain.value = base * 0.01; vib.connect(vg); vg.connect(osc.frequency); vg.connect(osc2.frequency); vib.start(t);
    const buzz = c.createGain(); buzz.gain.value = 0.5; osc.connect(buzz); osc2.connect(buzz);
    const last = lay[lay.length - 1], len = last.t0 + last.dur + 0.3;
    const breath = this.nz(c, t, len), bg = c.createGain(); bg.gain.value = mood === 'angry' ? 0.2 : 0.09; breath.connect(bg);
    const FORM = [[1, 5], [0.6, 7], [0.32, 9], [0.12, 12]];
    const fb = FORM.map(([g, q]) => { const f = this.flt(c, 'bandpass', 600, q), gn = c.createGain(); gn.gain.value = g * 2.2; buzz.connect(f); bg.connect(f); f.connect(gn); return { f, gn }; });
    const cut = 5200 - 4750 * muffled, lp = this.flt(c, 'lowpass', cut, 0.7), lp2 = this.flt(c, 'lowpass', cut * 1.1, 0.7), amp = c.createGain(); amp.gain.value = 0.0001;       // two stages: a wall takes the upper formants
    fb.forEach((b) => b.gn.connect(lp)); lp.connect(lp2); lp2.connect(amp); amp.connect(bus);
    const post = this.flt(c, 'lowpass', cut, 0.7); post.connect(bus);                    // consonants go round the syllable gain
    const V: Record<string, number[]> = { a: [800, 1250, 2600, 3400], e: [530, 1850, 2500, 3400], i: [300, 2250, 3000, 3600], o: [500, 900, 2500, 3300], u: [350, 700, 2400, 3300] };
    let end = 0, walk = 0;
    for (let n = 0; n < lay.length; n++) {
      const s = lay[n], t0 = t + s.t0, f = V[s.vowel] ?? V.a, nx = lay[n + 1], fn = nx && nx.t0 - (s.t0 + s.dur) < 0.2 ? (V[nx.vowel] ?? V.a) : f;
      // the pitch: a falling line over the sentence, a lift on stressed syllables, a rise at the end of a question, a jump on an exclamation; and a wander within the syllable (nobody holds a pitch)
      let ratio = 1.06 - 0.14 * s.pos + vary * (s.amp - 0.6) * 0.8 + (R() - 0.5) * vary * 0.5;
      if (s.mood === 'ask' && s.pos > 0.8) ratio += 0.3 * (s.pos - 0.8) / 0.2; else if (s.mood === 'exclaim') ratio += 0.08 + 0.1 * s.amp;
      const drift = (R() - 0.5) * 0.06;
      for (let k = 0, steps = Math.max(1, Math.round(s.dur / 0.03)); k <= steps; k++) {
        walk = walk * 0.6 + (R() - 0.5) * 0.02;
        const r = base * (ratio + walk + drift * (k / steps)), tk = t0 + k * 0.03;
        osc.frequency.setTargetAtTime(r, tk, 0.02); osc2.frequency.setTargetAtTime(r, tk, 0.02);
      }
      // the mouth: formants settle on the vowel, then lean towards the next one (the sounds run into each other)
      fb.forEach((b, i) => { const tgt = f[i] * scale * (1 + (R() - 0.5) * 0.07); b.f.frequency.setTargetAtTime(tgt, t0, 0.02); b.f.frequency.setTargetAtTime(tgt + (fn[i] * scale - tgt) * 0.35, t0 + s.dur * 0.55, 0.04); });
      const peak = (0.35 + 0.65 * s.amp) * (mood === 'sad' ? 0.7 : 1) * (0.9 + R() * 0.2);
      amp.gain.setTargetAtTime(peak, t0, 0.016); amp.gain.setTargetAtTime(peak * (0.78 + R() * 0.2), t0 + s.dur * 0.45, 0.05); amp.gain.setTargetAtTime(0.0001, t0 + s.dur * 0.8, 0.024);
      const lead = s.lead.replace(/[^a-z]/g, '');
      if (lead) {                                                                       // the consonants before the vowel
        const hiss = /[sfzxh]|sh|th|ch/.test(lead), stop = /[tkpbdgc]/.test(lead);
        if (hiss) this.puff(c, post, t0 - 0.045, 'highpass', 3800 - 1500 * muffled, 0.7, 0.2, 0.012, 0.05);
        else if (stop) this.puff(c, post, t0 - 0.012, 'bandpass', 1800 + R() * 1400, 1.2, 0.3, 0.001, 0.02);
        else this.puff(c, post, t0 - 0.03, 'lowpass', 500, 0.7, 0.16, 0.015, 0.045);        // m n l r w: a murmur
      }
      end = Math.max(end, s.t0 + s.dur);
    }
    const stopAt = t + end + 0.25, srcs = [osc, osc2, vib];
    srcs.forEach((x) => x.stop(stopAt));
    const cancel = () => {                                                              // cut it off: fade the voice out in 25 ms and let the oscillators go
      this.talk?.delete(key);
      const now = c.currentTime; bus.gain.cancelScheduledValues(now); bus.gain.setTargetAtTime(0, now, 0.01);
      for (const x of srcs) { try { x.stop(now + 0.1); } catch { /* already stopped */ } }
      try { breath.stop(now + 0.1); } catch { /* already stopped */ }
    };
    this.talk.set(key, cancel);
    return end + 0.15;
  }

  /** Cut off what a speaker is saying now (`voice` is the same key you gave `speak`; none = everyone). */
  stopSpeaking(voice?: unknown): void {
    if (!this.talk) return;
    if (voice === undefined) for (const f of [...this.talk.values()]) f(); else this.talk.get(voice)?.();
  }

  /** Light tick for UI: a soft, short two-part tick (no square-wave buzz). */
  click() {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const t = c.currentTime + 0.001, bus = this.voice(c, undefined, 0, 'room', 0.35);
    this.tone(c, bus, t, 1700, 1200, 0.02, 0.3, 0.001, 0.04);
    this.tone(c, bus, t, 3400, 2400, 0.02, 0.06, 0.001, 0.025);
    this.puff(c, bus, t, 'highpass', 4000, 0.7, 0.18, 0.0004, 0.006);
  }

  /** A little run of notes with an attack, a second partial and a touch of room: for `win` and `lose`. */
  private arpeggio(notes: number[], step: number, type: OscillatorType, vol: number) {
    const c = this.ensure();
    if (!c || !this.master) return;
    const bus = this.voice(c, undefined, 0.3, 'room');
    notes.forEach((f, i) => {
      const t = c.currentTime + 0.002 + i * step;
      this.tone(c, bus, t, f, f, 0.01, vol, 0.01, step * 1.9, type);
      this.tone(c, bus, t, f * 2, f * 2, 0.01, vol * 0.22, 0.01, step * 1.2, 'sine');
    });
  }

  win() { this.arpeggio([523.25, 659.25, 783.99, 1046.5], 0.11, 'triangle', 0.25); }
  lose() { this.arpeggio([392, 329.63, 261.63, 196], 0.18, 'sawtooth', 0.12); }

  /** Continuous rumble of crumbling stone; `level` 0..1 (silence .. heavy collapse). */
  setRumble(level: number) {
    const c = this.ctx;
    if (!c || !this.master || !this.noise) {
      if (level > 0) this.ensure();
      if (!this.ctx || !this.noise || !this.master) return;
    }
    const ctx = this.ctx!;
    if (!this.rumble) {
      const src = ctx.createBufferSource();
      src.buffer = this.noise!;
      src.loop = true;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 220;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(lp).connect(gain).connect(this.master!);
      src.start();
      this.rumble = { gain, src };
    }
    this.rumble.gain.gain.setTargetAtTime(Math.min(1, Math.max(0, level)) * 0.55, ctx.currentTime, 0.12);
  }
}

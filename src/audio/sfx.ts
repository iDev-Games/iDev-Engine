/**
 * Procedural sound effects: everything is synthesised with Web Audio at runtime - no audio files, nothing to
 * download. The AudioContext can only start after a user gesture, so it is created lazily on the first one.
 */
type V3 = [number, number, number];

/** Meters-free units: the engine's cells. Sounds closer than this play at full volume; beyond it they fall off. */
const REF_DISTANCE = 25;

export class Sfx {
  private ctx?: AudioContext;
  private master?: GainNode;
  private noise?: AudioBuffer;
  /** The vehicle engine hum (see `setEngine`). */
  private motor?: { osc: OscillatorNode; sub: OscillatorNode; gain: GainNode };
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
    return p;
  }

  private ensure(): AudioContext | undefined {
    if (this.muted || !this.gesture) return undefined;
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return undefined;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.7;
      this.master.connect(this.ctx.destination);
      queueMicrotask(() => this.setListener(this.listenerPose.p, this.listenerPose.f, this.listenerPose.u));
      // 2 s of white noise, reused by every effect.
      const len = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    if (this.pendingMusic) { const m = this.pendingMusic; this.pendingMusic = null; queueMicrotask(() => this.playMusic(m.name, m)); }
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
    src.connect(gain).connect(this.master); src.start();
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

  /** Big explosion: a falling low-pass noise burst plus a sub-bass thump. */
  explosion(at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const dst = this.dest(at);
    const t = c.currentTime;
    const n = c.createBufferSource();
    n.buffer = this.noise;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2600, t);
    lp.frequency.exponentialRampToValueAtTime(70, t + 1.6);
    const g = c.createGain();
    g.gain.setValueAtTime(1, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.8);
    n.connect(lp).connect(g).connect(dst);
    n.start(t);
    n.stop(t + 1.9);

    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(95, t);
    o.frequency.exponentialRampToValueAtTime(28, t + 0.9);
    const og = c.createGain();
    og.gain.setValueAtTime(1.1, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 1.0);
    o.connect(og).connect(dst);
    o.start(t);
    o.stop(t + 1.05);
  }

  /** One axe blow on wood: a sharp band-passed 'thock' over a low knock. */
  axeChop(at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const dst = this.dest(at);
    const t = c.currentTime;
    const n = c.createBufferSource();
    n.buffer = this.noise;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900 + Math.random() * 500;
    bp.Q.value = 1.4;
    const g = c.createGain();
    g.gain.setValueAtTime(0.9, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    n.connect(bp).connect(g).connect(dst);
    n.start(t); n.stop(t + 0.2);
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(55, t + 0.14);
    const og = c.createGain();
    og.gain.setValueAtTime(0.8, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    o.connect(og).connect(dst);
    o.start(t); o.stop(t + 0.2);
  }

  /** A tree coming down: splintering cracks, then a deep crash after delay seconds. */
  treeFall(delay = 1.8, pos?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const dst = this.dest(pos);
    const t = c.currentTime;
    for (let i = 0; i < 6; i++) {
      const n = c.createBufferSource();
      n.buffer = this.noise;
      const hp = c.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 1200;
      const g = c.createGain();
      const at = t + i * 0.11 + Math.random() * 0.05;
      g.gain.setValueAtTime(0.5, at);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.09);
      n.connect(hp).connect(g).connect(dst);
      n.start(at); n.stop(at + 0.12);
    }
    const at = t + delay;
    const n = c.createBufferSource();
    n.buffer = this.noise;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900, at);
    lp.frequency.exponentialRampToValueAtTime(60, at + 1.4);
    const g = c.createGain();
    g.gain.setValueAtTime(1.0, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + 1.5);
    n.connect(lp).connect(g).connect(dst);
    n.start(at); n.stop(at + 1.6);
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(70, at);
    o.frequency.exponentialRampToValueAtTime(24, at + 0.9);
    const og = c.createGain();
    og.gain.setValueAtTime(1.1, at);
    og.gain.exponentialRampToValueAtTime(0.001, at + 1.0);
    o.connect(og).connect(dst);
    o.start(at); o.stop(at + 1.05);
  }

  /** Cannon shot: short thud with a noise crack. */
  /** A rifle shot: a sharp crack, a short thump and a fading tail. `at` places it in 3D. */
  gunshot(at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const dst = this.dest(at), t = c.currentTime;
    const crack = c.createBufferSource(); crack.buffer = this.noise;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1800;
    const cg = c.createGain(); cg.gain.setValueAtTime(0.9, t); cg.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    crack.connect(hp).connect(cg).connect(dst); crack.start(t); crack.stop(t + 0.1);
    const o = c.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(50, t + 0.12);
    const og = c.createGain(); og.gain.setValueAtTime(0.7, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    o.connect(og).connect(dst); o.start(t); o.stop(t + 0.18);
    const tail = c.createBufferSource(); tail.buffer = this.noise;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700;
    const tg = c.createGain(); tg.gain.setValueAtTime(0.0001, t); tg.gain.linearRampToValueAtTime(0.25, t + 0.02); tg.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
    tail.connect(lp).connect(tg).connect(dst); tail.start(t); tail.stop(t + 0.6);
  }

  cannon(at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const dst = this.dest(at);
    const t = c.currentTime;
    const o = c.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(160, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.22);
    const og = c.createGain();
    og.gain.setValueAtTime(0.9, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(og).connect(dst);
    o.start(t);
    o.stop(t + 0.32);
    const n = c.createBufferSource();
    n.buffer = this.noise;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1800;
    const ng = c.createGain();
    ng.gain.setValueAtTime(0.5, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    n.connect(bp).connect(ng).connect(dst);
    n.start(t);
    n.stop(t + 0.14);
  }

  /** A thud: `speed` is the closing speed in cells/s (louder and sharper when fast), `mass` makes it deeper. Rate-limit it yourself for piles. */
  impact(speed: number, mass = 1, at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const dst = this.dest(at);
    const v = Math.min(1, speed / 40), t = c.currentTime;
    const n = c.createBufferSource(); n.buffer = this.noise;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(500 + 2500 * v, t); lp.frequency.exponentialRampToValueAtTime(120, t + 0.12);
    const g = c.createGain(); g.gain.setValueAtTime(0.06 + 0.4 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    n.connect(lp).connect(g).connect(dst); n.start(t, Math.random() * 1.5); n.stop(t + 0.16);
    const o = c.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(Math.max(45, 150 / Math.cbrt(Math.max(0.2, mass))), t); o.frequency.exponentialRampToValueAtTime(40, t + 0.12);
    const og = c.createGain(); og.gain.setValueAtTime(0.05 + 0.3 * v, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    o.connect(og).connect(dst); o.start(t); o.stop(t + 0.15);
  }

  /** A splash: a bright, fast noise burst. `size` scales loudness and length. */
  splash(size = 1, at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const dst = this.dest(at);
    const t = c.currentTime, len = 0.25 + 0.2 * Math.min(2, size);
    const n = c.createBufferSource(); n.buffer = this.noise;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.setValueAtTime(2400, t); bp.frequency.exponentialRampToValueAtTime(700, t + len); bp.Q.value = 0.8;
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18 * Math.min(2, 0.5 + size), t + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + len);
    n.connect(bp).connect(g).connect(dst); n.start(t, Math.random() * 1.5); n.stop(t + len + 0.02);
  }

  /**
   * A vehicle engine: call every frame with `rpm` 0..1 (idle .. redline: the revs from a `Gearbox`, or just the speed) and `load` 0..1 (throttle). The pitch follows the revs, the
   * level follows the load. Pass `null` to switch it off.
   */
  setEngine(speed: number | null, load = 0) {
    if (speed === null) { if (this.motor) this.motor.gain.gain.setTargetAtTime(0, this.ctx!.currentTime, 0.1); return; }
    const c = this.ensure();
    if (!c || !this.master) return;
    if (!this.motor) {
      const osc = c.createOscillator(); osc.type = 'sawtooth';
      const sub = c.createOscillator(); sub.type = 'square';
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520; lp.Q.value = 2;
      const gain = c.createGain(); gain.gain.value = 0;
      osc.connect(lp); sub.connect(lp); lp.connect(gain).connect(this.master);
      osc.start(); sub.start();
      this.motor = { osc, sub, gain };
    }
    const s = Math.min(1, Math.max(0, speed)), f = 42 + s * 120 + load * 18, t = c.currentTime;
    this.motor.osc.frequency.setTargetAtTime(f, t, 0.045);
    this.motor.sub.frequency.setTargetAtTime(f * 0.5, t, 0.045);
    this.motor.gain.gain.setTargetAtTime(0.025 + 0.06 * load + 0.025 * s, t, 0.1);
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
    this.windBed ??= this.bed(420, 0.6, 'bandpass', (c, bp) => {
      for (const [hz, depth] of [[0.11, 170], [0.29, 90]] as [number, number][]) { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = hz; g.gain.value = depth; o.connect(g).connect(bp.frequency); o.start(); }
    });
    if (this.windBed) this.windBed.gain.gain.setTargetAtTime(Math.min(1, Math.max(0, level)) * 0.5, this.ctx!.currentTime, 0.6);
  }

  /** RAIN: a steady hiss, brighter and louder with `level` 0..1. */
  setRain(level: number) {
    if (!this.ensure()) return;
    this.rainBed ??= this.bed(5200, 0.3, 'highpass');
    if (this.rainBed) this.rainBed.gain.gain.setTargetAtTime(Math.min(1, Math.max(0, level)) * 0.2, this.ctx!.currentTime, 0.5);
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
    const dst = this.dest(o.at), vol = (o.volume ?? 1) * 0.09, p = o.pitch ?? 1, t0 = c.currentTime + 0.01;
    const note = (t: number, f0: number, f1: number, dur: number, v: number, type: OscillatorType = 'sine', vib = 0) => {
      const os = c.createOscillator(); os.type = type;
      os.frequency.setValueAtTime(f0 * p, t); os.frequency.exponentialRampToValueAtTime(Math.max(40, f1 * p), t + dur);
      if (vib) { const l = c.createOscillator(), lg = c.createGain(); l.frequency.value = 38; lg.gain.value = vib * p; l.connect(lg).connect(os.frequency); l.start(t); l.stop(t + dur + 0.02); }
      const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v * vol, t + dur * 0.2); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      os.connect(g).connect(dst); os.start(t); os.stop(t + dur + 0.03);
    };
    const r = () => 0.85 + Math.random() * 0.3;
    if (kind === 'tweet') { const f = 2600 * r(); for (let i = 0; i < 3; i++) note(t0 + i * 0.13, f * (1 + i * 0.12), f * (1.5 + i * 0.1), 0.09, 1, 'sine', 60); }
    else if (kind === 'trill') { const f = 3000 * r(), n = 7 + Math.floor(Math.random() * 6); for (let i = 0; i < n; i++) note(t0 + i * 0.05, f, f * (i % 2 ? 0.8 : 1.25), 0.045, 0.8, 'sine', 0); }
    else if (kind === 'coo') { const f = 520 * r(); note(t0, f, f * 0.9, 0.35, 1.2, 'sine', 8); note(t0 + 0.42, f * 1.05, f * 0.85, 0.5, 1.2, 'sine', 8); }
    else if (kind === 'chirp') note(t0, 3600 * r(), 5200, 0.07, 1.1, 'triangle', 0);
    else { const f = 380 * r(); for (let i = 0; i < 2; i++) note(t0 + i * 0.3, f, f * 0.7, 0.2, 1.4, 'sawtooth', 0); }
  }

  /** A CRICKET: a short rapid run of high pulses. */
  cricket(at?: V3, volume = 1) {
    const c = this.ensure();
    if (!c || !this.master) return;
    const dst = this.dest(at), t0 = c.currentTime + 0.01, f = 4300 + Math.random() * 500;
    for (let i = 0; i < 6; i++) {
      const os = c.createOscillator(); os.type = 'sine'; os.frequency.value = f;
      const g = c.createGain(), t = t0 + i * 0.045; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.03 * volume, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
      os.connect(g).connect(dst); os.start(t); os.stop(t + 0.05);
    }
  }

  /**
   * A FOOTSTEP on 'grass' (a soft swish), 'dirt' (a dull scuff), 'gravel' (a crunch), 'wood' (a knock and a creak of noise), 'stone' (a hard tick) or 'water' (a splash).
   * `strength` 0..1 (a walk .5, a run 1, a jump landing 1.3); each call is a little different (pitch and length are random).
   */
  footstep(surface: 'grass' | 'dirt' | 'gravel' | 'wood' | 'stone' | 'water' = 'grass', strength = 0.6, at?: V3) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const dst = this.dest(at), t = c.currentTime, s = Math.min(1.5, Math.max(0.1, strength)), j = 0.85 + Math.random() * 0.3;
    const burst = (start: number, type: BiquadFilterType, f: number, q: number, dur: number, v: number) => {
      const n = c.createBufferSource(); n.buffer = this.noise!;
      const fl = c.createBiquadFilter(); fl.type = type; fl.frequency.value = f * j; fl.Q.value = q;
      const g = c.createGain(); g.gain.setValueAtTime(0.0001, start); g.gain.exponentialRampToValueAtTime(v * s, start + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      n.connect(fl).connect(g).connect(dst); n.start(start, Math.random() * 1.5); n.stop(start + dur + 0.02);
    };
    const thump = (start: number, f: number, dur: number, v: number) => {
      const o = c.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f * j, start); o.frequency.exponentialRampToValueAtTime(f * j * 0.5, start + dur);
      const g = c.createGain(); g.gain.setValueAtTime(v * s, start); g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      o.connect(g).connect(dst); o.start(start); o.stop(start + dur + 0.02);
    };
    if (surface === 'grass') { burst(t, 'lowpass', 900, 0.5, 0.16, 0.16); burst(t + 0.02, 'bandpass', 2600, 0.8, 0.12, 0.05); }
    else if (surface === 'dirt') { burst(t, 'lowpass', 650, 0.6, 0.1, 0.24); burst(t, 'bandpass', 1400, 0.7, 0.08, 0.07); }
    else if (surface === 'gravel') { for (let i = 0; i < 4; i++) burst(t + i * 0.025, 'bandpass', 2200 + Math.random() * 1500, 1.1, 0.05, 0.1); burst(t, 'lowpass', 500, 0.6, 0.09, 0.12); }
    else if (surface === 'wood') { thump(t, 130, 0.14, 0.45); burst(t, 'bandpass', 420, 1.2, 0.09, 0.18); burst(t + 0.01, 'bandpass', 1500, 2, 0.04, 0.05); }
    else if (surface === 'stone') { burst(t, 'highpass', 1900, 0.7, 0.05, 0.16); thump(t, 200, 0.05, 0.12); }
    else { burst(t, 'bandpass', 1400, 0.7, 0.3, 0.26); burst(t + 0.05, 'highpass', 3000, 0.5, 0.2, 0.1); }
  }

  /** A pop or crackle from the exhaust (lifting off the throttle at high revs). */
  exhaustPop(at?: V3, strength = 1) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const dst = this.dest(at), t = c.currentTime, n = c.createBufferSource(); n.buffer = this.noise;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 600 + Math.random() * 500; bp.Q.value = 0.9;
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.08 * strength, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    n.connect(bp).connect(g).connect(dst); n.start(t, Math.random() * 1.5); n.stop(t + 0.08);
  }

  /** Light tick for UI. */
  click() {
    const c = this.ensure();
    if (!c || !this.master) return;
    const t = c.currentTime;
    const o = c.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(880, t);
    const g = c.createGain();
    g.gain.setValueAtTime(0.08, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.07);
  }

  private arpeggio(notes: number[], step: number, type: OscillatorType, vol: number) {
    const c = this.ensure();
    if (!c || !this.master) return;
    notes.forEach((f, i) => {
      const t = c.currentTime + i * step;
      const o = c.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(f, t);
      const g = c.createGain();
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + step * 1.8);
      o.connect(g).connect(this.master!);
      o.start(t);
      o.stop(t + step * 2);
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

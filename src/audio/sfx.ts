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
  /** True after the first click or key press: before that browsers forbid audio, so nothing is created (no console warning, no sound). */
  private gesture = false;

  constructor() {
    const unlock = () => {
      this.gesture = true;
      this.ensure();
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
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
    return this.ctx;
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
   * A vehicle engine: call every frame with `speed` 0..1 (idle .. top speed) and `load` 0..1 (throttle). The pitch follows the speed, the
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
    this.motor.osc.frequency.setTargetAtTime(f, t, 0.08);
    this.motor.sub.frequency.setTargetAtTime(f * 0.5, t, 0.08);
    this.motor.gain.gain.setTargetAtTime(0.025 + 0.06 * load + 0.025 * s, t, 0.1);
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

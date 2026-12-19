/**
 * Procedural sound effects: everything is synthesised with Web Audio at runtime - no audio files, nothing to
 * download. The AudioContext can only start after a user gesture, so it is created lazily on the first one.
 */
export class Sfx {
  private ctx?: AudioContext;
  private master?: GainNode;
  private noise?: AudioBuffer;
  /** Looping rumble whose loudness follows how fast the structure is breaking. */
  private rumble?: { gain: GainNode; src: AudioBufferSourceNode };
  muted = false;

  constructor() {
    const unlock = () => {
      this.ensure();
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
  }

  private ensure(): AudioContext | undefined {
    if (this.muted) return undefined;
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return undefined;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.7;
      this.master.connect(this.ctx.destination);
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
  explosion() {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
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
    n.connect(lp).connect(g).connect(this.master);
    n.start(t);
    n.stop(t + 1.9);

    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(95, t);
    o.frequency.exponentialRampToValueAtTime(28, t + 0.9);
    const og = c.createGain();
    og.gain.setValueAtTime(1.1, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 1.0);
    o.connect(og).connect(this.master);
    o.start(t);
    o.stop(t + 1.05);
  }

  /** One axe blow on wood: a sharp band-passed 'thock' over a low knock. */
  axeChop() {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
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
    n.connect(bp).connect(g).connect(this.master);
    n.start(t); n.stop(t + 0.2);
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(55, t + 0.14);
    const og = c.createGain();
    og.gain.setValueAtTime(0.8, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    o.connect(og).connect(this.master);
    o.start(t); o.stop(t + 0.2);
  }

  /** A tree coming down: splintering cracks, then a deep crash after delay seconds. */
  treeFall(delay = 1.8) {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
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
      n.connect(hp).connect(g).connect(this.master);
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
    n.connect(lp).connect(g).connect(this.master);
    n.start(at); n.stop(at + 1.6);
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(70, at);
    o.frequency.exponentialRampToValueAtTime(24, at + 0.9);
    const og = c.createGain();
    og.gain.setValueAtTime(1.1, at);
    og.gain.exponentialRampToValueAtTime(0.001, at + 1.0);
    o.connect(og).connect(this.master);
    o.start(at); o.stop(at + 1.05);
  }

  /** Cannon shot: short thud with a noise crack. */
  cannon() {
    const c = this.ensure();
    if (!c || !this.master || !this.noise) return;
    const t = c.currentTime;
    const o = c.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(160, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.22);
    const og = c.createGain();
    og.gain.setValueAtTime(0.9, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(og).connect(this.master);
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
    n.connect(bp).connect(ng).connect(this.master);
    n.start(t);
    n.stop(t + 0.14);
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

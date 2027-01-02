/**
 * THE VEHICLE SOUND: a synthesised engine with its turbo, gearbox, tyres, wind and knocks (the voice is `vehicleDsp.js`). `engine.audio.vehicle()` plays it live from
 * an AudioWorklet and follows the values you `set` each frame; `synthVehicle` makes the same samples in plain code (tests, `idev sound`, Node).
 */
import { CarVoice } from './vehicleDsp.js';
import dspSource from './vehicleDsp.js?raw';

export interface VehicleSoundOptions {
  /** 1 to 12 (default 4). */
  cylinders?: number;
  /** How uneven the firing is: 0 smooth, 1 (default) a tuned four, 2 a lumpy one. */
  uneven?: number;
  /** The two exhaust pipes in seconds (default [0.0041, 0.0067]): longer is deeper. */
  pipes?: [number, number];
  /** Turbo whistle, intake roar and blow-off chatter: 0 = none, 1 (default). */
  turbo?: number;
  /** Straight-cut gear whine: 0 = none, 1 (default). */
  gears?: number;
  /** Loudness in the mix (default 0.55). */
  volume?: number;
}

/** What the car is doing. Set what you have; the rest keeps its value. */
export interface VehicleState {
  /** 1 = running (default), 0 = silent. */
  on?: number;
  /** Engine speed (default 1500). */
  rpm?: number;
  /** Throttle 0..1. Lifting it at high `boost` makes the blow-off chatter. */
  load?: number;
  /** Turbo pressure 0..1. */
  boost?: number;
  /** Ignition cut 0..1 (a gear change, the limiter). */
  cut?: number;
  /** Speed in cells a second, like every other speed in the engine: tyre roar and wind. */
  speed?: number;
  /** How fast the tyres are sliding, cells a second (0 = gripping; 28 is a big slide). */
  slip?: number;
  /** 0 = tarmac, 1 = loose gravel. */
  loose?: number;
  /** 0..1: wet road. */
  wet?: number;
  /** 1 = wheels on the ground, 0 = in the air. */
  ground?: number;
  /** Gear whine in Hz (proportional to road speed; full strength from 1500). */
  whine?: number;
  /** 1 = heard from inside the car. */
  inside?: number;
  /** 0..1: things rushing past close on the left / right (trees, walls, posts). */
  treeL?: number;
  treeR?: number;
}

export type VehicleEvent = 'pop' | 'hit' | 'splash';

/** The synthesiser itself works in metres a second; the API is in cells (0.5 m). */
const toDsp = (s: VehicleState): VehicleState => ({ ...s, ...(s.speed === undefined ? {} : { speed: s.speed * 0.5 }), ...(s.slip === undefined ? {} : { slip: s.slip * 0.5 }) });

/** The worklet's program: the synthesiser's own source and a processor round it. */
export function vehicleWorkletSource(): string {
  return dspSource.replace(/^export /gm, '') + `
registerProcessor('idev-vehicle', class extends AudioWorkletProcessor {
  constructor(o) { super(); this.v = new CarVoice(sampleRate, o.processorOptions || {}); this.done = false; this.port.onmessage = (e) => { const d = e.data; if (d.stop) this.done = true; else if (d.ev) this.v.event(d.ev, d.v); else Object.assign(this.v.p, d); }; }
  process(_, o) { const c = o[0]; this.v.process(c[0], c[1] || c[0], c[0].length); return !this.done; }
});
`;
}

/** The same sound as samples: `state(t)` is asked every 128 samples; `events` happen at their time (seconds). */
export function synthVehicle(seconds: number, sampleRate: number, state: (t: number) => VehicleState, events: { t: number; kind: VehicleEvent; v?: number }[] = [], options: VehicleSoundOptions = {}): { left: Float32Array; right: Float32Array } {
  const n = Math.ceil(seconds * sampleRate), left = new Float32Array(n), right = new Float32Array(n), voice = new CarVoice(sampleRate, options);
  Object.assign(voice.p, toDsp(state(0)));
  Object.assign(voice.s, voice.p);                                  // start where it is, not on the way there
  const pending = [...events].sort((a, b) => a.t - b.t);
  for (let at = 0; at < n; at += 128) {
    const t = at / sampleRate, size = Math.min(128, n - at);
    Object.assign(voice.p, toDsp(state(t)));
    while (pending.length && pending[0].t <= t) { const e = pending.shift()!; voice.event(e.kind, e.v ?? 1); }
    voice.process(left.subarray(at, at + size), right.subarray(at, at + size), size);
  }
  return { left, right };
}

type V3 = [number, number, number];
const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

/**
 * One car's live sound (made by `engine.audio.vehicle()`). Before the first click or key press it only remembers what you set; it starts by itself on the first `set`
 * after it. `at` places another car in the world; leave it out for the car you are in.
 */
export class VehicleSound {
  private state: VehicleState = { on: 1 };
  private node: AudioWorkletNode | null = null;
  private gain: GainNode | null = null;
  private pan: PannerNode | null = null;
  private starting = false;
  private stopped = false;
  volume: number;

  constructor(private context: () => { ctx: AudioContext; out: AudioNode; muted: boolean } | null, private options: VehicleSoundOptions = {}) {
    this.volume = options.volume ?? 0.55;
  }

  /** What the car is doing now: call every frame. */
  set(state: VehicleState & { at?: V3 }): void {
    if (this.stopped) return;
    const { at, ...s } = state;
    Object.assign(this.state, s);
    const c = this.context();
    if (!c) return;
    if (!this.node) { this.start(c.ctx, c.out, at); return; }
    this.node.port.postMessage(toDsp(s));
    this.gain!.gain.setTargetAtTime(c.muted ? 0 : this.volume, c.ctx.currentTime, 0.03);
    if (at && this.pan) { this.pan.positionX.value = at[0]; this.pan.positionY.value = at[1]; this.pan.positionZ.value = at[2]; }
  }

  /** An exhaust `'pop'`, a `'hit'` on the bodywork or a `'splash'`, strength 0..1. */
  event(kind: VehicleEvent, strength = 1): void { this.node?.port.postMessage({ ev: kind, v: strength }); }

  /** Silence it and free it. */
  stop(): void {
    this.stopped = true;
    this.node?.port.postMessage({ stop: true });
    this.node?.disconnect(); this.gain?.disconnect(); this.pan?.disconnect();
    this.node = null;
  }

  private start(ctx: AudioContext, out: AudioNode, at?: V3): void {
    if (this.starting || !ctx.audioWorklet) return;
    this.starting = true;
    let ready = loaded.get(ctx);
    if (!ready) {
      const url = URL.createObjectURL(new Blob([vehicleWorkletSource()], { type: 'text/javascript' }));
      loaded.set(ctx, ready = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url)));
    }
    ready.then(() => {
      this.starting = false;
      if (this.stopped) return;
      this.node = new AudioWorkletNode(ctx, 'idev-vehicle', { numberOfInputs: 0, outputChannelCount: [2], processorOptions: this.options });
      this.gain = ctx.createGain();
      this.gain.gain.value = this.volume;
      this.node.connect(this.gain);
      if (at) {
        this.pan = ctx.createPanner();
        this.pan.panningModel = 'equalpower'; this.pan.distanceModel = 'inverse'; this.pan.refDistance = 25; this.pan.maxDistance = 2000; this.pan.rolloffFactor = 1.1;
        this.pan.positionX.value = at[0]; this.pan.positionY.value = at[1]; this.pan.positionZ.value = at[2];
        this.gain.connect(this.pan); this.pan.connect(out);
      } else this.gain.connect(out);
      this.node.port.postMessage(toDsp(this.state));
    }, (e) => { console.warn('idev-engine: the vehicle sound could not start (AudioWorklet):', e); });
  }
}

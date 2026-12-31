export declare class CarVoice {
  constructor(sampleRate: number, options?: { cylinders?: number; uneven?: number; pipes?: [number, number]; turbo?: number; gears?: number });
  /** The values it is heading for (smoothed over about 25 ms). */
  p: Record<string, number>;
  /** The smoothed values. */
  s: Record<string, number>;
  event(kind: 'pop' | 'hit' | 'splash', strength: number): void;
  /** Fill `n` samples of both channels. */
  process(left: Float32Array, right: Float32Array, n: number): void;
}

type V3 = [number, number, number];

/** What `DayNight` drives: the sun and the atmosphere of a renderer (`engine.renderer`, or any object with these two fields). */
export interface SkyTarget {
  sun: { direction: V3; intensity: number };
  atmosphere: {
    night: number; overcast: number; fog: number; rain: number; skyTop: V3; skyHorizon: V3; sunColor: V3; ambient: V3; ambientStrength: number; cloudTint: V3; cloudCover: number;
  };
}

export interface DayNightOptions {
  /** Hour of the day to start at, 0..24 (default 9). */
  time?: number;
  /** Real seconds for a whole day (default 600 = ten minutes). 0 stops the clock. */
  dayLength?: number;
  /** 0 clear, 0.5 overcast, 1 storm with rain (default 0). */
  weather?: number;
  /** Tilt of the sun's path towards +Z, 0..1 (default 0.3): keeps shadows from going straight down at noon. */
  tilt?: number;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerp3 = (a: V3, b: V3, t: number): V3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const smooth = (t: number) => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u); };

interface Key { e: number; top: V3; hor: V3; sun: V3; sunI: number; amb: V3; ambS: number; cloud: V3 }
// Looks by the sun's elevation e = sin(altitude): night, deep twilight, sunset, golden hour, day. Linear RGB.
const KEYS: Key[] = [
  { e: -0.30, top: [0.004, 0.008, 0.030], hor: [0.022, 0.032, 0.075], sun: [1.7, 2.0, 3.1], sunI: 0.0, amb: [0.55, 0.75, 1.25], ambS: 0.16, cloud: [0.035, 0.045, 0.085] },
  { e: -0.10, top: [0.020, 0.035, 0.105], hor: [0.160, 0.150, 0.250], sun: [3.1, 1.6, 1.0], sunI: 0.0, amb: [0.70, 0.78, 1.15], ambS: 0.30, cloud: [0.20, 0.17, 0.26] },
  { e: 0.00, top: [0.080, 0.150, 0.380], hor: [0.950, 0.420, 0.220], sun: [3.1, 1.30, 0.62], sunI: 0.45, amb: [1.10, 0.85, 0.85], ambS: 0.55, cloud: [1.00, 0.52, 0.34] },
  { e: 0.12, top: [0.120, 0.250, 0.620], hor: [0.900, 0.620, 0.420], sun: [3.1, 2.00, 1.15], sunI: 0.85, amb: [1.05, 0.95, 0.90], ambS: 0.80, cloud: [1.00, 0.78, 0.62] },
  { e: 0.40, top: [0.160, 0.360, 0.780], hor: [0.660, 0.760, 0.900], sun: [3.1, 2.79, 2.294], sunI: 1.0, amb: [1, 1, 1], ambS: 1.0, cloud: [1, 1, 1] },
];

/**
 * DAY AND NIGHT and WEATHER for a renderer: the sun crosses the sky (rising in +X, setting in -X, tilted towards +Z), the light, sky, fog, ambient light and clouds change
 * colour with its height (blue day, orange sunset, deep blue twilight, a moonlit night with stars), the moon takes over the light at night (the same direction logic, cold and
 * dim), and `weather` 0..1 brings cloud, dims the sun, thickens the fog and from 0.6 on makes it rain. Everything else in the engine already lights from the sun direction and
 * the atmosphere (terrain, foliage, cars, crowds, water, shadows), so it all follows. Call `update(dt)` every frame, or use `engine.onFrame((dt) => dayNight.update(dt))`.
 * @experimental
 */
export class DayNight {
  /** Hour of the day, 0..24 (12 = noon). Set it to jump. */
  time: number;
  /** Real seconds for a day; 0 stops the clock. */
  dayLength: number;
  /** The weather now (it eases towards `targetWeather`). */
  weather: number;
  targetWeather: number;
  tilt: number;

  constructor(readonly target: SkyTarget, o: DayNightOptions = {}) {
    this.time = o.time ?? 9; this.dayLength = o.dayLength ?? 600; this.weather = this.targetWeather = o.weather ?? 0; this.tilt = o.tilt ?? 0.3;
    this.apply();
  }

  /** Sun height as sin(altitude): 1 overhead, 0 at the horizon, negative at night. */
  get elevation(): number { return Math.sin(((this.time - 6) / 12) * Math.PI); }
  /** `"14:32"`. */
  get clock(): string { const h = Math.floor(this.time) % 24, m = Math.floor((this.time % 1) * 60); return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0'); }
  /** `clear`, `cloudy`, `overcast`, `rain` or `storm`. */
  get weatherName(): string { const w = this.weather; return w < 0.15 ? 'clear' : w < 0.4 ? 'cloudy' : w < 0.65 ? 'overcast' : w < 0.85 ? 'rain' : 'storm'; }

  update(dt: number) {
    if (this.dayLength > 0) this.time = (this.time + (dt * 24) / this.dayLength) % 24;
    if (this.weather !== this.targetWeather) { const s = Math.sign(this.targetWeather - this.weather), step = dt / 20; this.weather = Math.abs(this.targetWeather - this.weather) <= step ? this.targetWeather : this.weather + s * step; }
    this.apply();
  }

  /** Write the sun and the atmosphere (called by `update`). */
  apply() {
    const h = ((this.time - 6) / 12) * Math.PI, e = Math.sin(h), ce = Math.cos(h);
    // the look at this elevation
    let k0 = KEYS[0], k1 = KEYS[0], u = 0;
    if (e >= KEYS[KEYS.length - 1].e) k0 = k1 = KEYS[KEYS.length - 1];
    else if (e > KEYS[0].e) for (let i = 0; i + 1 < KEYS.length; i++) if (e >= KEYS[i].e && e <= KEYS[i + 1].e) { k0 = KEYS[i]; k1 = KEYS[i + 1]; u = smooth((e - k0.e) / (k1.e - k0.e)); break; }
    const top = lerp3(k0.top, k1.top, u), hor = lerp3(k0.hor, k1.hor, u), sunC = lerp3(k0.sun, k1.sun, u), amb = lerp3(k0.amb, k1.amb, u), cloud = lerp3(k0.cloud, k1.cloud, u);
    const ambS = lerp(k0.ambS, k1.ambS, u);
    const day = smooth((e + 0.08) / 0.5);                                       // 0 in the dark, 1 in daylight
    const w = this.weather, over = smooth(w / 0.8);
    // the light: the sun above the horizon, the moon (opposite side of the sky, cold and dim) at night
    const sunDir: V3 = [ce, Math.max(e, 0.0001), this.tilt], moonDir: V3 = [-ce * 0.8, Math.max(-e, 0.0001) + 0.12, -this.tilt + 0.1];
    const sunI = smooth((e + 0.06) / 0.14) * lerp(k0.sunI, k1.sunI, u);
    const moonI = 0.3 * smooth((-e - 0.06) / 0.14);
    const useSun = e > -0.09;
    const t = this.target;
    t.sun.direction = useSun ? sunDir : moonDir;
    t.sun.intensity = (useSun ? sunI : moonI) * (1 - 0.72 * over);
    const a = t.atmosphere;
    a.sunColor = useSun ? sunC : [1.7, 2.1, 3.1];
    // weather: the sky goes grey (darker towards night), fog thickens, clouds cover more and darken
    const grey: V3 = [0.50 * (0.06 + 0.94 * day), 0.54 * (0.06 + 0.94 * day), 0.60 * (0.06 + 0.94 * day)];
    a.skyTop = lerp3(top, grey, over * 0.85);
    a.skyHorizon = lerp3(hor, [grey[0] * 1.15, grey[1] * 1.15, grey[2] * 1.15], over * 0.8);
    a.night = 1 - smooth((e + 0.22) / 0.2);
    a.overcast = over;
    a.fog = 1 + 2.6 * over + (e < 0.05 ? 0.4 : 0);
    a.rain = smooth((w - 0.6) / 0.35);
    a.ambient = amb;
    a.ambientStrength = ambS * (1 - 0.15 * over);
    a.cloudTint = lerp3(cloud, [cloud[0] * 0.55, cloud[1] * 0.58, cloud[2] * 0.64], over);
    a.cloudCover = 0.30 * over + 0.03 * w;
  }
}

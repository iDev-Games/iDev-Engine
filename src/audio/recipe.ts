/**
 * SOUND TO CODE: turn a recording into a synthesiser recipe (`fitRecipe`), so a real sound (a coin, a door, a recorded gunshot) becomes a few lines of plain data that `Sfx.recipe` plays with no
 * audio file: the engine's "everything is code" rule applied to sound. A recipe is LAYERS, the same two layers every built-in sound is made of: a burst of band-passed noise (`noise`: where in
 * the spectrum, when, how sharp the attack, how long the decay) and a gliding sine (`tone`: a pitch that rings). `fitRecipe` finds them by looking at the recording the way `soundMetrics` does
 * (a short-time spectrum), `refineRecipe` compares a render of the recipe with the recording and corrects each band's level, and `recipeToCode` writes it out as TypeScript.
 * Pure (no browser): runs in Node. It is an approximation by construction (a few dozen layers, no phase): a bell, a thud, a click, a hiss, a door and a gunshot come out recognisable and
 * close in spectrum and envelope (`compareSounds` says how close); a voice or a melody does not (use `Sfx.speak` or load the file).
 */
import { fft, thirdPower } from './analyze';

/** One part of a recipe. `noise`: band-passed noise centred on `f` Hz (sharpness `q`, sweeping to `f1` if given). `tone`: a sine at `f` Hz gliding to `f1`. `at` seconds from the start; `peak` its level; `attack` and `decay` seconds (decay = the time to fall to silence). */
export interface RecipeLayer { k: 'noise' | 'tone'; at: number; f: number; f1?: number; q?: number; peak: number; attack: number; decay: number }
/** A sound as data: `Sfx.recipe(r, at?)` plays it, `idev sound --from x.wav` makes one. `level` is its place in the mix, `wet`/`space` the reverb it sits in. */
export interface SoundRecipe { name?: string; seconds: number; level?: number; wet?: number; space?: 'room' | 'land'; layers: RecipeLayer[] }

export interface FitOptions { bands?: number; maxTones?: number; maxLayers?: number; name?: string; wet?: number; space?: 'room' | 'land' }

const NOISE_RMS = 0.577;                                                    // the noise buffer is uniform in -1..1

/** The edges of `n` bands spaced by the same ratio, 30 Hz up to 16 kHz (or 45% of the sample rate). */
export function bandEdges(sampleRate: number, n = 20): number[] {
  const lo = 30, hi = Math.min(16000, sampleRate * 0.45), r = (hi / lo) ** (1 / n);
  return Array.from({ length: n + 1 }, (_, i) => lo * r ** i);
}

function hann(N: number): Float64Array { const w = new Float64Array(N); for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N); return w; }

/**
 * RMS level of every band at every frame: `env[band][frame]`, frames `dt` seconds apart (the centre of frame i is at `i * dt + N / 2 / sr`). Bands under 600 Hz are read with a window twice as long
 * (a 1024 window has bins 43 Hz apart: the low bands would be empty), shifted so both line up. Bins within 8% (at least 25 Hz) of a frequency in `notches` are left out (a tone has its own layer).
 */
export function bandEnvelopes(x: Float32Array, sr: number, edges: number[], notches: number[] = [], N = 1024, hop = 128): { env: Float32Array[]; dt: number; frames: number } {
  const nb = edges.length - 1, frames = Math.max(1, Math.floor((x.length - N) / hop) + 1), env = Array.from({ length: nb }, () => new Float32Array(frames));
  const pass = (n: number, shift: number, pick: (b: number) => boolean) => {
    const w = hann(n), df = sr / n, binBand = new Int16Array(n / 2).fill(-1), re = new Float64Array(n), im = new Float64Array(n), sum = new Float64Array(nb);
    for (let k = 1; k < n / 2; k++) { const f = k * df; for (let b = 0; b < nb; b++) if (pick(b) && f >= edges[b] && f < edges[b + 1]) { binBand[k] = b; break; } if (notches.some((m) => Math.abs(m - f) < Math.max(25, m * 0.08))) binBand[k] = -1; }
    for (let t = 0; t < frames; t++) {
      for (let i = 0; i < n; i++) { re[i] = (x[t * hop + i - shift] ?? 0) * w[i]; im[i] = 0; }
      fft(re, im); sum.fill(0);
      for (let k = 1; k < n / 2; k++) { const b = binBand[k]; if (b >= 0) sum[b] += re[k] * re[k] + im[k] * im[k]; }
      for (let b = 0; b < nb; b++) if (pick(b)) env[b][t] = Math.sqrt((2 * sum[b]) / (n * n * 0.375));
    }
  };
  pass(N, 0, (b) => edges[b + 1] > 600);
  pass(N * 2, N / 2, (b) => edges[b + 1] <= 600);
  return { env, dt: hop / sr, frames };
}

/** Total power in every band over the whole sound (for refining: the recording's against the render's). */
export function bandPower(x: Float32Array, sr: number, edges: number[]): Float64Array {
  const { env } = bandEnvelopes(x, sr, edges, [], 1024, 256), out = new Float64Array(env.length);
  env.forEach((e, b) => { let s = 0; for (let i = 0; i < e.length; i++) s += e[i] * e[i]; out[b] = s; });
  return out;
}

interface Ev { i: number; peak: number; attack: number; t20: number; endIdx: number; onset: number }

/** The events in an amplitude track: each local peak that rises at least 6 dB over the valley before it, with its attack and the time it takes to fall 30 dB (`t20` holds that time, scaled to 20 dB, so decay = t20 * range / 20). */
function findEvents(a: Float32Array, dt: number, relFloor: number, gapS: number, absFloor: number): Ev[] {
  const n = a.length; let max = 0; for (let i = 0; i < n; i++) if (a[i] > max) max = a[i];
  if (max <= absFloor) return [];
  const s = new Float32Array(n); for (let i = 0; i < n; i++) s[i] = (a[Math.max(0, i - 1)] + a[i] + a[Math.min(n - 1, i + 1)]) / 3;
  const thr = Math.max(max * relFloor, absFloor), picks: number[] = []; let valley = Infinity;
  for (let i = 0; i < n; i++) {
    valley = Math.min(valley, s[i]);
    if (s[i] >= (i ? s[i - 1] : 0) && s[i] > (i < n - 1 ? s[i + 1] : 0) && s[i] > thr) {
      const last = picks.length ? picks[picks.length - 1] : -1;
      if (last < 0 || (s[i] > valley * 2 && (i - last) * dt >= gapS)) { picks.push(i); valley = s[i]; }
      else if (s[i] > s[last] && (i - last) * dt < gapS) { picks[picks.length - 1] = i; valley = s[i]; }
    }
  }
  return picks.map((p, idx) => {
    const peak = Math.max(a[p], a[Math.max(0, p - 1)], a[Math.min(n - 1, p + 1)]), prev = idx ? picks[idx - 1] : 0, next = idx + 1 < picks.length ? picks[idx + 1] : n;
    let j = p; while (j > prev && a[j - 1] > peak * 0.1) j--;
    let k = p + 1; while (k < next && s[k] > peak * 0.0316) k++;                    // fall by 30 dB (a tail is slower than the first 20 dB)
    const end = Math.min(k, next - 1);
    let t20: number;
    if (k < next) t20 = Math.max(dt, ((k - p) * dt * 20) / 30);
    else { const v = Math.max(s[end], 1e-9), drop = 20 * Math.log10(peak / v); t20 = ((end - p) * dt * 20) / Math.max(drop, 0.5); }
    return { i: p, peak, attack: Math.max(0, (p - j) * dt), t20: Math.max(dt, t20), endIdx: end, onset: j };
  });
}

const decayFor = (peak: number, t20: number, cap: number) => Math.min(cap, Math.max(0.012, (t20 * 20 * Math.log10(Math.max(peak, 0.0002) / 0.0001)) / 20));

/** Find the sound's pitched parts: peaks of the average spectrum that stand 20 dB over their surroundings. */
function findTones(x: Float32Array, sr: number, max: number): number[] {
  const N = 4096, hop = 2048, w = hann(N), re = new Float64Array(N), im = new Float64Array(N), pw = new Float64Array(N / 2);
  let loud = 0; for (let b = 0; b + N <= x.length; b += hop) { let e = 0; for (let i = 0; i < N; i++) e += x[b + i] * x[b + i]; loud = Math.max(loud, e); }
  if (loud < 1e-12) return [];
  for (let b = 0; b + N <= x.length; b += hop) {
    let e = 0; for (let i = 0; i < N; i++) { const v = x[b + i] * w[i]; re[i] = v; im[i] = 0; e += x[b + i] * x[b + i]; }
    if (e < loud * 1e-3) continue;
    fft(re, im); for (let k = 0; k < N / 2; k++) pw[k] += re[k] * re[k] + im[k] * im[k];
  }
  const df = sr / N, lo = Math.ceil(25 / df), hi = Math.min(N / 2 - 3, Math.floor(sr * 0.4 / df)), cands: { k: number; p: number }[] = []; let top = 0;
  for (let k = lo; k < hi; k++) top = Math.max(top, pw[k]);
  for (let k = lo + 2; k < hi - 2; k++) {
    if (!(pw[k] >= pw[k - 1] && pw[k] > pw[k + 1] && pw[k] >= pw[k - 2] && pw[k] > pw[k + 2]) || pw[k] < top * 1e-4) continue;
    const near: number[] = []; for (let j = Math.max(1, k - 40); j <= Math.min(N / 2 - 1, k + 40); j++) if (Math.abs(j - k) > 3) near.push(pw[j]);
    near.sort((a, b) => a - b);
    if (pw[k] > near[near.length >> 1] * 100) cands.push({ k, p: pw[k] });                // 20 dB over the median around it
  }
  cands.sort((a, b) => b.p - a.p);
  const out: number[] = [];
  for (const c of cands) { const f = c.k * df; if (out.length < max && out.every((o) => Math.abs(o - f) > 30)) out.push(f); }
  return out;
}

/** Look at a recording and write a recipe for it. */
export function fitRecipe(x: Float32Array, sr: number, o: FitOptions = {}): SoundRecipe {
  const nb = o.bands ?? 20, edges = bandEdges(sr, nb), tones = findTones(x, sr, o.maxTones ?? 6), seconds = x.length / sr;
  const layers: RecipeLayer[] = [], cap = Math.max(0.3, seconds * 1.2), N = 1024;
  const { env, dt } = bandEnvelopes(x, sr, edges, tones, N, 128);
  let gmax = 0; for (const e of env) for (let i = 0; i < e.length; i++) if (e[i] > gmax) gmax = e[i];
  const lead = N / 2 / sr * 0.5;                                              // the window sees an onset about this early: put it back
  for (let b = 0; b < nb; b++) {
    const lo = edges[b], hi = edges[b + 1], fc = Math.sqrt(lo * hi), frac = (hi - lo) / (sr / 2), q = Math.max(0.7, fc / (hi - lo));
    for (const e of findEvents(env[b], dt, 0.03, 0.025, gmax * 0.004)) {
      const peak = e.peak / (NOISE_RMS * Math.sqrt(frac));
      if (peak < 0.001) continue;
      const at = Math.max(0, e.onset * dt + N / 2 / sr - lead - 0.004);
      layers.push({ k: 'noise', at, f: fc, q, peak, attack: Math.max(0.001, 0.6 / fc, e.attack - 0.004), decay: decayFor(peak, e.t20, cap) });
    }
  }
  // tones: follow each peak's amplitude and pitch through the sound
  const TN = 4096, thop = 1024, w = hann(TN), re = new Float64Array(TN), im = new Float64Array(TN), frames = Math.max(1, Math.floor((x.length - TN) / thop) + 1), df = sr / TN;
  const mags = tones.map(() => new Float32Array(frames)), freqs = tones.map(() => new Float32Array(frames));
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < TN; i++) { re[i] = (x[t * thop + i] ?? 0) * w[i]; im[i] = 0; }
    fft(re, im);
    tones.forEach((f0, ti) => {
      const k0 = Math.round(f0 / df), r = Math.max(3, Math.round(k0 * 0.04)); let best = 0, bk = k0;
      for (let k = Math.max(1, k0 - r); k <= Math.min(TN / 2 - 1, k0 + r); k++) { const m = Math.hypot(re[k], im[k]); if (m > best) { best = m; bk = k; } }
      mags[ti][t] = (4 * best) / TN; freqs[ti][t] = bk * df;
    });
  }
  const tdt = thop / sr;
  tones.forEach((f0, ti) => {
    for (const e of findEvents(mags[ti], tdt, 0.05, 0.06, 0.0005)) {
      const f = freqs[ti][e.i] || f0, f1 = freqs[ti][Math.max(e.i, e.endIdx)] || f, at = Math.max(0, e.onset * tdt + TN / 2 / sr * 0.5 - 0.01);
      layers.push({ k: 'tone', at, f, f1: Math.abs(f1 - f) > f * 0.01 ? f1 : undefined, peak: e.peak, attack: Math.max(0.001, e.attack), decay: decayFor(e.peak, e.t20, cap) });
    }
  });
  layers.sort((a, b) => b.peak - a.peak);
  const keep = layers.slice(0, o.maxLayers ?? 90).sort((a, b) => a.at - b.at);
  return { name: o.name, seconds, level: 0.5, wet: o.wet ?? 0, space: o.space ?? 'room', layers: keep };
}

/**
 * Correct a recipe against how it sounded: the power of the render and of the recording are compared in every third-octave band (the same measure `compareSounds` judges by), and each layer is scaled by
 * the difference over the third-octaves it covers. `ref` and `got` are mono samples. Returns the corrected recipe and the average error in dB before the correction (over the bands that hold sound).
 */
export function refineRecipe(r: SoundRecipe, ref: Float32Array, got: Float32Array, sr: number, bands = 20): { recipe: SoundRecipe; errorDb: number } {
  const pr = thirdPower(ref, sr), pg = thirdPower(got, sr), edges = bandEdges(sr, bands); let top = 0, err = 0, n = 0;
  for (let i = 0; i < 28; i++) top = Math.max(top, pr[i]);
  const gain = new Float64Array(28).fill(1);
  for (let i = 0; i < 28; i++) {
    if (pr[i] < top * 1e-6) continue;                                                       // the recording has nothing here: leave it
    if (pg[i] <= 1e-16) { gain[i] = 2; continue; }
    err += Math.abs(10 * Math.log10(pr[i] / pg[i])); n++;
    gain[i] = Math.min(4, Math.max(0.25, Math.sqrt(pr[i] / pg[i])));
  }
  const third = (f: number) => Math.max(0, Math.min(27, Math.round(3 * Math.log2(f / 31.5))));
  const gainFor = (l: RecipeLayer) => {
    let lo = l.f, hi = l.f;
    if (l.k === 'noise') for (let b = 0; b < bands; b++) if (l.f < edges[b + 1]) { lo = edges[b]; hi = edges[b + 1]; break; }
    const a = third(lo), z = Math.max(a, third(hi)); let s = 0; for (let i = a; i <= z; i++) s += Math.log(gain[i]);
    return Math.exp(s / (z - a + 1));
  };
  return { recipe: { ...r, layers: r.layers.map((l) => ({ ...l, peak: Math.min(40, l.peak * gainFor(l)) })) }, errorDb: n ? err / n : 0 };
}

const num = (v: number) => (Math.abs(v) >= 100 ? String(Math.round(v)) : String(+v.toPrecision(3)));

/** The recipe as TypeScript source, ready to paste into a game: `export const coin: SoundRecipe = {...}`, played with `audio.recipe(coin, at?)`. */
export function recipeToCode(r: SoundRecipe, name = r.name ?? 'sound'): string {
  const id = name.replace(/[^\w$]+/g, '_').replace(/^(\d)/, '_$1');
  const lines = r.layers.map((l) => `    { k: '${l.k}', at: ${num(l.at)}, f: ${num(l.f)}${l.f1 !== undefined ? `, f1: ${num(l.f1)}` : ''}${l.k === 'noise' && l.q !== undefined ? `, q: ${num(l.q)}` : ''}, peak: ${num(l.peak)}, attack: ${num(l.attack)}, decay: ${num(l.decay)} },`);
  return `import type { SoundRecipe } from 'idev-engine/tools';\n\n/** ${name}: made by \`idev sound --from\` (a fit of a recording: ${r.layers.length} layers). Play it with \`audio.recipe(${id}, at?)\`. */\nexport const ${id}: SoundRecipe = {\n  seconds: ${num(r.seconds)}, level: ${num(r.level ?? 0.5)}, wet: ${num(r.wet ?? 0)}, space: '${r.space ?? 'room'}',\n  layers: [\n${lines.join('\n')}\n  ],\n};\n`;
}

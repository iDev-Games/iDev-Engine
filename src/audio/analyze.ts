/**
 * LOOK AT A SOUND: the numbers and pictures an assistant (who cannot hear) needs to judge one. Pure functions on sample arrays, so they run in Node and in the browser:
 * `soundMetrics` (loudness, peak, clipping, attack, decay, spectrum, stereo), `spectrogram` (a log-frequency picture as numbers), `soundLint` (what is wrong, or off the target
 * range of a kind of sound), `compareSounds` (against a reference recording) and `encodeWav` (so a person can listen). `Sfx.render` makes the samples, `idev sound` runs all of it.
 */

export interface SoundMetrics {
  sampleRate: number;
  seconds: number;
  /** Highest sample, dBFS (0 = full scale). */
  peakDb: number;
  /** Peak after 4x interpolation (what a converter would reach between samples), dBFS. */
  truePeakDb: number;
  /** Root mean square over the whole file, dBFS. */
  rmsDb: number;
  /** RMS over the parts that are not silence (so a short click in a long file is not judged by the quiet), dBFS. */
  activeRmsDb: number;
  /** Loudness (ITU-R BS.1770 K-weighted, ungated but for digital silence), LUFS; the loudest 400 ms block, LUFS. */
  lufs: number;
  momentaryMaxLufs: number;
  /** Samples at (or beyond) full scale. */
  clipped: number;
  /** Average sample value (a constant offset wastes headroom and clicks at the ends). */
  dc: number;
  /** Seconds of silence before the sound starts and after it ends (below -55 dBFS). */
  silenceHead: number;
  silenceTail: number;
  /** When the loudest moment is, ms from the start. */
  peakMs: number;
  /** Milliseconds from 10% to 90% of the first peak of the envelope (a gunshot is under 3, a swell is hundreds). */
  attackMs: number;
  /** Decay: the time for the energy to fall 60 dB, from the slope between -5 and -35 dB of the backward-integrated energy (Schroeder; how acoustics measures reverb), and half of it (30 dB). */
  decay30Ms: number;
  decay60Ms: number;
  /** Spectrum: centroid (the "brightness"), 85% rolloff, flatness (0 tonal .. 1 noise), the strongest frequency and how far it stands above its neighbourhood (dB). */
  centroidHz: number;
  rolloffHz: number;
  flatness: number;
  peakHz: number;
  peakProminenceDb: number;
  /** Share of the energy (0..1) in each band. */
  bands: { sub: number; low: number; lowMid: number; mid: number; presence: number; air: number };
  /** Left/right correlation (1 = mono) and side-to-mid level, dB (very negative = mono). */
  correlation: number;
  widthDb: number;
  /** How big the jump from the last sample to the first is, against the typical change between samples (>> 1 clicks when looped). */
  loopSeam: number;
}

const BANDS: [keyof SoundMetrics['bands'], number, number][] = [['sub', 0, 60], ['low', 60, 250], ['lowMid', 250, 500], ['mid', 500, 2000], ['presence', 2000, 6000], ['air', 6000, 1e9]];
const db = (x: number) => 20 * Math.log10(Math.max(1e-9, x));

/** In-place radix-2 FFT (length a power of two). */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const tr = re[i]; re[i] = re[j]; re[j] = tr; const ti = im[i]; im[i] = im[j]; im[j] = ti; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), h = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < h; k++) {
        const a = i + k, b = a + h, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/** K-weighting (BS.1770) as two biquads, applied to a copy. */
function kWeight(x: Float32Array, sr: number): Float64Array {
  const out = new Float64Array(x.length);
  const f0a = 1681.974450955533, Ga = 3.999843853973347, Qa = 0.7071752369554196, Ka = Math.tan(Math.PI * f0a / sr), Vh = 10 ** (Ga / 20), Vb = Vh ** 0.4996667741545416;
  const a0 = 1 + Ka / Qa + Ka * Ka;
  const b = [(Vh + Vb * Ka / Qa + Ka * Ka) / a0, 2 * (Ka * Ka - Vh) / a0, (Vh - Vb * Ka / Qa + Ka * Ka) / a0], a = [2 * (Ka * Ka - 1) / a0, (1 - Ka / Qa + Ka * Ka) / a0];
  const f0b = 38.13547087602444, Qb = 0.5003270373238773, Kb = Math.tan(Math.PI * f0b / sr), a0b = 1 + Kb / Qb + Kb * Kb, ab = [2 * (Kb * Kb - 1) / a0b, (1 - Kb / Qb + Kb * Kb) / a0b];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, u1 = 0, u2 = 0, v1 = 0, v2 = 0;
  for (let i = 0; i < x.length; i++) {
    const s = x[i], y = b[0] * s + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2; x2 = x1; x1 = s; y2 = y1; y1 = y;
    const z = y - 2 * u1 + u2 - ab[0] * v1 - ab[1] * v2; u2 = u1; u1 = y; v2 = v1; v1 = z;
    out[i] = z;
  }
  return out;
}

/** The envelope of a signal: the peak of every `ms` milliseconds. */
function envelope(x: Float32Array, sr: number, ms: number): Float32Array {
  const w = Math.max(1, Math.round(sr * ms / 1000)), out = new Float32Array(Math.ceil(x.length / w));
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]), k = (i / w) | 0; if (a > out[k]) out[k] = a; }
  return out;
}

/** Everything `SoundMetrics` lists, from the left and right samples (pass the same array twice for mono). */
export function soundMetrics(left: Float32Array, right: Float32Array = left, sampleRate = 44100): SoundMetrics {
  const n = left.length, sr = sampleRate;
  let peak = 0, sum = 0, ss = 0, clipped = 0, sumL = 0, sumR = 0, sLR = 0, sLL = 0, sRR = 0, sSide = 0, sMid = 0;
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const l = left[i], r = right[i], m = (l + r) / 2, s = (l - r) / 2;
    mono[i] = m;
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
    if (a >= 0.999) clipped++;
    sum += m; ss += (l * l + r * r) / 2; sumL += l; sumR += r; sLR += l * r; sLL += l * l; sRR += r * r; sSide += s * s; sMid += m * m;
  }
  // true peak: 4x linear-phase-ish interpolation (cubic Hermite) between samples
  let tp = peak;
  for (let i = 1; i < n - 2; i++) for (const ch of [left, right]) {
    const p0 = ch[i - 1], p1 = ch[i], p2 = ch[i + 1], p3 = ch[i + 2];
    if (Math.abs(p1) < peak * 0.5 && Math.abs(p2) < peak * 0.5) continue;
    for (let k = 1; k < 4; k++) { const t = k / 4, v = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0))); if (Math.abs(v) > tp) tp = Math.abs(v); }
  }
  const env = envelope(mono, sr, 1);
  const thr = 10 ** (-55 / 20);
  let first = 0, last = n - 1;
  while (first < n && Math.abs(left[first]) < thr && Math.abs(right[first]) < thr) first++;
  while (last > first && Math.abs(left[last]) < thr && Math.abs(right[last]) < thr) last--;
  // active RMS: blocks of 20 ms above -50 dB of the peak
  const blk = Math.max(1, Math.round(sr * 0.02)); let as = 0, an = 0;
  for (let b = 0; b < n; b += blk) { let e = 0; const end = Math.min(n, b + blk); for (let i = b; i < end; i++) e += mono[i] * mono[i]; e /= end - b; if (e > (peak * 10 ** (-50 / 20)) ** 2) { as += e * (end - b); an += end - b; } }
  // loudness
  const kl = kWeight(left, sr), kr = left === right ? kl : kWeight(right, sr), bn = Math.max(1, Math.round(sr * 0.4)), hop = Math.max(1, Math.round(sr * 0.1));
  let tot = 0, tn = 0, mom = -Infinity;
  for (let b = 0; ; b += hop) {
    const end = Math.min(n, b + bn); let e = 0; for (let i = b; i < end; i++) e += (kl[i] * kl[i] + kr[i] * kr[i]) / 2;
    const ms = e / Math.max(1, bn); const l = -0.691 + 10 * Math.log10(Math.max(1e-12, ms)); if (l > mom) mom = l;
    if (l > -70) { tot += e; tn += end - b; }
    if (end >= n) break;
  }
  const lufs = tn ? -0.691 + 10 * Math.log10(Math.max(1e-12, tot / Math.max(tn, bn))) : -Infinity;
  // attack and decay of the 1 ms envelope (smoothed over 3 ms so a single sample does not decide)
  const sm = new Float32Array(env.length); for (let i = 0; i < env.length; i++) { let m = 0; for (let k = Math.max(0, i - 1); k <= Math.min(env.length - 1, i + 1); k++) m = Math.max(m, env[k]); sm[i] = m; }
  let pk = 0; for (let i = 0; i < sm.length; i++) if (sm[i] > sm[pk] * 1.0001) pk = i;
  // the first local maximum that reaches 70% of the global peak is "the" peak for the attack (a sound with a late swell reads as an attack of its own)
  let pk1 = pk; for (let i = 0; i < sm.length; i++) if (sm[i] >= 0.7 * sm[pk]) { pk1 = i; while (pk1 + 1 < sm.length && sm[pk1 + 1] >= sm[pk1]) pk1++; break; }
  const lo = sm[pk1] * 0.1, hi = sm[pk1] * 0.9; let a10 = 0, a90 = pk1;
  for (let i = pk1; i >= 0; i--) { if (sm[i] >= hi) a90 = i; if (sm[i] < lo) { a10 = i; break; } a10 = i; }
  // decay time the way acoustics measures it: Schroeder backward integration of the energy (the energy that is still to come at each moment), the slope between -5 and -35 dB, as the time for 60 dB.
  // (The peak of a gunshot is a spike; the tail that follows it is what the ear calls the decay.)
  const eb = new Float64Array(Math.ceil(n / Math.max(1, Math.round(sr / 1000)))), bw = Math.max(1, Math.round(sr / 1000));
  for (let i = 0; i < n; i++) eb[(i / bw) | 0] += mono[i] * mono[i];
  for (let k = eb.length - 2; k >= 0; k--) eb[k] += eb[k + 1];
  let k5 = 0, k35 = eb.length - 1, hit35 = false;
  const edc = (k: number) => 10 * Math.log10(Math.max(1e-20, eb[k] / Math.max(1e-20, eb[0])));
  while (k5 < eb.length - 1 && edc(k5) > -5) k5++;
  for (let k = k5; k < eb.length; k++) if (edc(k) < -35) { k35 = k; hit35 = true; break; }
  const slopeDb = k35 > k5 ? (edc(Math.min(k35, eb.length - 1)) - edc(k5)) / (k35 - k5) : -60;          // dB per ms
  const d60 = hit35 || slopeDb < -0.0005 ? Math.min(60000, 60 / Math.max(1e-6, -slopeDb)) : 60000;
  const d30 = d60 / 2;
  // spectrum: averaged power spectrum with a Hann window, 8192 points
  const N = 8192, hopS = N / 2, re = new Float64Array(N), im = new Float64Array(N), pw = new Float64Array(N / 2);
  let frames = 0;
  for (let b = 0; b < Math.max(1, n - N + hopS); b += hopS) {
    let e = 0; for (let i = 0; i < N; i++) { const v = (mono[b + i] ?? 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); re[i] = v; im[i] = 0; e += v * v; }
    if (e < 1e-14) continue;
    fft(re, im); for (let k = 0; k < N / 2; k++) pw[k] += re[k] * re[k] + im[k] * im[k]; frames++;
  }
  const df = sr / N; let tp2 = 0, cw = 0, lsum = 0, cnt = 0, pi = 1;
  for (let k = 1; k < N / 2; k++) { tp2 += pw[k]; cw += pw[k] * k * df; if (pw[k] > pw[pi]) pi = k; if (pw[k] > 1e-20) { lsum += Math.log(pw[k]); cnt++; } }
  let acc = 0, roll = 0; for (let k = 1; k < N / 2; k++) { acc += pw[k]; if (acc >= 0.85 * tp2) { roll = k * df; break; } }
  const flat = cnt && tp2 ? Math.exp(lsum / cnt) / (tp2 / (N / 2 - 1)) : 0;
  let nb = 0, nc = 0; for (let k = Math.max(1, pi - 40); k <= Math.min(N / 2 - 1, pi + 40); k++) if (Math.abs(k - pi) > 3) { nb += pw[k]; nc++; }
  const prom = nc && pw[pi] > 0 ? 10 * Math.log10(pw[pi] / Math.max(1e-20, nb / nc)) : 0;
  const bands = { sub: 0, low: 0, lowMid: 0, mid: 0, presence: 0, air: 0 };
  for (let k = 1; k < N / 2; k++) { const f = k * df; for (const [name, a, b] of BANDS) if (f >= a && f < b) { bands[name] += pw[k]; break; } }
  for (const k of Object.keys(bands) as (keyof typeof bands)[]) bands[k] = tp2 ? bands[k] / tp2 : 0;
  // stereo and seam
  const corr = sLL > 0 && sRR > 0 ? sLR / Math.sqrt(sLL * sRR) : 1;
  let dsum = 0; for (let i = 1; i < n; i++) dsum += Math.abs(mono[i] - mono[i - 1]);
  const seam = n > 2 ? Math.abs(mono[0] - mono[n - 1]) / Math.max(1e-6, dsum / (n - 1)) : 0;
  return {
    sampleRate: sr, seconds: n / sr, peakDb: db(peak), truePeakDb: db(tp), rmsDb: db(Math.sqrt(ss / Math.max(1, n))), activeRmsDb: db(Math.sqrt(an ? as / an : 0)), lufs, momentaryMaxLufs: mom,
    clipped, dc: sum / Math.max(1, n), silenceHead: first / sr, silenceTail: (n - 1 - last) / sr,
    peakMs: pk,
    attackMs: Math.max(1, a90 - a10), decay30Ms: d30, decay60Ms: d60,
    centroidHz: tp2 ? cw / tp2 : 0, rolloffHz: roll, flatness: flat, peakHz: pi * df, peakProminenceDb: prom, bands,
    correlation: corr, widthDb: db(Math.sqrt(sSide / Math.max(1e-12, sMid))), loopSeam: seam,
  };
}

/** A spectrogram as numbers: `rows` log-spaced frequencies (lowest first) by `cols` times, each a dB level relative to the loudest cell (0 = loudest, `floor` = silence). */
export function spectrogram(x: Float32Array, sampleRate: number, o: { rows?: number; cols?: number; fMin?: number; fMax?: number; floor?: number; window?: number } = {}): { db: Float32Array; rows: number; cols: number; fMin: number; fMax: number; seconds: number } {
  const rows = o.rows ?? 192, cols = o.cols ?? 480, fMin = o.fMin ?? 30, fMax = Math.min(o.fMax ?? 16000, sampleRate / 2 - 1), floor = o.floor ?? -90, N = o.window ?? 2048;
  const out = new Float32Array(rows * cols), re = new Float64Array(N), im = new Float64Array(N), win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  const hop = Math.max(1, (x.length - N) / Math.max(1, cols - 1)), df = sampleRate / N;
  const edge = (r: number) => fMin * (fMax / fMin) ** (r / rows);
  let max = 1e-20;
  for (let c = 0; c < cols; c++) {
    const b = Math.floor(c * hop);
    for (let i = 0; i < N; i++) { re[i] = (x[b + i] ?? 0) * win[i]; im[i] = 0; }
    fft(re, im);
    for (let r = 0; r < rows; r++) {
      const k0 = Math.max(1, Math.floor(edge(r) / df)), k1 = Math.max(k0 + 1, Math.ceil(edge(r + 1) / df));
      let m = 0; for (let k = k0; k < Math.min(N / 2, k1); k++) m = Math.max(m, re[k] * re[k] + im[k] * im[k]);
      out[r * cols + c] = m; if (m > max) max = m;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.max(floor, 10 * Math.log10(Math.max(1e-20, out[i]) / max));
  return { db: out, rows, cols, fMin, fMax, seconds: x.length / sampleRate };
}

export interface LintTarget {
  /** Peak dBFS range. */ peakDb?: [number, number];
  /** Length in seconds. */ seconds?: [number, number];
  /** Centroid Hz. */ centroidHz?: [number, number];
  /** Attack time ms: at most. */ attackMs?: number;
  /** 60 dB decay time in ms. */ decay60Ms?: [number, number];
  /** Loudness range, LUFS. */ lufs?: [number, number];
  /** The shares of these bands together must be at least this (0..1): `['sub','low'] , 0.5`. */ bandShare?: [(keyof SoundMetrics['bands'])[], number];
  /** Tonal (a pitch you could hum) or noisy. */ tonal?: boolean;
  /** The sound starts a little after zero on purpose (speech follows the lips), so a late start is not a fault. */ startsLate?: boolean;
  /** A continuous bed (wind, an engine): it is still sounding when the render ends, which is fine. */ loop?: boolean;
}
export interface SoundLintIssue { level: 'error' | 'warn'; code: string; message: string }

/** What is wrong with a sound, in words an assistant can act on; with a `target` (what this kind of sound looks like) also whether it is off. */
export function soundLint(m: SoundMetrics, target: LintTarget = {}): SoundLintIssue[] {
  const out: SoundLintIssue[] = [], add = (level: SoundLintIssue['level'], code: string, message: string) => out.push({ level, code, message });
  if (!Number.isFinite(m.peakDb) || m.peakDb < -80) add('error', 'silent', 'the sound is silent (peak ' + m.peakDb.toFixed(0) + ' dBFS): nothing was played, or a gain is 0');
  if (m.clipped > 0) add('error', 'clipping', m.clipped + ' samples at full scale: it will distort; lower the gains (or soft-limit the sum)');
  else if (m.truePeakDb > -0.5) add('warn', 'hot', 'true peak ' + m.truePeakDb.toFixed(1) + ' dBFS: no headroom for the master and other sounds');
  if (Math.abs(m.dc) > 0.01) add('warn', 'dc-offset', 'DC offset ' + m.dc.toFixed(3) + ': a constant shift that clicks at the ends; high-pass it');
  if (m.silenceHead > 0.08 && !target.startsLate) add('warn', 'late-start', 'silence for ' + (m.silenceHead * 1000).toFixed(0) + ' ms before the sound: it feels late');
  if (m.silenceTail < 0.003 && !target.loop && m.seconds > 0.2) add('warn', 'cut-off', 'the sound is still audible at the end of the render: it is cut off (a click), or the tail is longer than rendered');
  const rng = (v: number, r: [number, number] | undefined, code: string, what: string, unit: string, hint: [string, string]) => {
    if (!r) return; if (v < r[0]) add('warn', code, `${what} ${v.toFixed(unit === 'ms' ? 0 : 1)} ${unit} is below ${r[0]}-${r[1]}: ${hint[0]}`); else if (v > r[1]) add('warn', code, `${what} ${v.toFixed(unit === 'ms' ? 0 : 1)} ${unit} is above ${r[0]}-${r[1]}: ${hint[1]}`);
  };
  rng(m.peakDb, target.peakDb, 'level', 'peak', 'dBFS', ['too quiet for its place in the mix', 'too loud for its place in the mix']);
  rng(m.seconds, target.seconds, 'length', 'length', 's', ['too short', 'too long']);
  rng(m.centroidHz, target.centroidHz, 'brightness', 'spectral centroid', 'Hz', ['dull / muffled: add high frequencies (a sharper transient, a bandpass higher)', 'thin / harsh: add low body, filter the highs']);
  rng(m.decay60Ms, target.decay60Ms, 'decay', 'decay (60 dB)', 'ms', ['dies too fast: lengthen the tail', 'rings too long: shorten the tail']);
  rng(m.lufs, target.lufs, 'loudness', 'loudness', 'LUFS', ['quieter than its neighbours', 'louder than its neighbours']);
  if (target.attackMs !== undefined && m.attackMs > target.attackMs) add('warn', 'attack', `attack ${m.attackMs.toFixed(0)} ms is slower than ${target.attackMs} ms: it lacks a sharp start (it will sound soft)`);
  if (target.bandShare) { const s = target.bandShare[0].reduce((a, k) => a + m.bands[k], 0); if (s < target.bandShare[1]) add('warn', 'balance', `bands ${target.bandShare[0].join('+')} hold ${(s * 100).toFixed(0)}% of the energy, expected at least ${(target.bandShare[1] * 100).toFixed(0)}%`); }
  if (target.tonal === true && m.peakProminenceDb < 12) add('warn', 'not-tonal', 'expected a clear pitch but no frequency stands out (' + m.peakProminenceDb.toFixed(0) + ' dB): it reads as noise');
  if (target.tonal === false && m.peakProminenceDb > 30 && m.flatness < 0.02) add('warn', 'too-tonal', 'a single frequency (' + m.peakHz.toFixed(0) + ' Hz) dominates: it reads as a whistle, expected noise');
  return out;
}

/** How far a sound is from a reference: 0 for the same sound. `spectralDb` is the average difference of the log spectrum over 1/3-octave bands (the main number: under 3 is close, over 8 is a different sound). */
export function compareSounds(a: SoundMetrics, b: SoundMetrics, xa?: Float32Array, xb?: Float32Array): { spectralDb: number; loudnessDb: number; centroidRatio: number; lengthRatio: number; attackRatio: number; decayRatio: number; envelopeCorrelation: number } {
  let spectral = 0;
  if (xa && xb) {
    const sa = thirdOctave(xa, a.sampleRate), sb = thirdOctave(xb, b.sampleRate);
    let s = 0, n = 0; for (let i = 0; i < sa.length; i++) if (sa[i] > -100 || sb[i] > -100) { s += Math.abs(sa[i] - sb[i]); n++; }
    spectral = n ? s / n : 0;
  }
  let corr = 0;
  if (xa && xb) {
    const ea = envelope(xa, a.sampleRate, 10), eb = envelope(xb, b.sampleRate, 10), n = Math.min(ea.length, eb.length);
    let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += ea[i]; mb += eb[i]; } ma /= n || 1; mb /= n || 1;
    let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { sab += (ea[i] - ma) * (eb[i] - mb); saa += (ea[i] - ma) ** 2; sbb += (eb[i] - mb) ** 2; }
    corr = saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
  }
  const ratio = (x: number, y: number) => (y > 0 ? x / y : 0);
  return { spectralDb: spectral, loudnessDb: a.lufs - b.lufs, centroidRatio: ratio(a.centroidHz, b.centroidHz), lengthRatio: ratio(a.seconds, b.seconds), attackRatio: ratio(a.attackMs, b.attackMs), decayRatio: ratio(a.decay60Ms, b.decay60Ms), envelopeCorrelation: corr };
}

/** The power in every third-octave band from 31 Hz to 16 kHz (28 numbers, absolute: add them to get the sound's energy; `thirdOctave` is the same in dB re the loudest). */
export function thirdPower(x: Float32Array, sampleRate: number): Float64Array {
  const N = 8192, re = new Float64Array(N), im = new Float64Array(N), pw = new Float64Array(N / 2);
  for (let b = 0; b < Math.max(1, x.length - N / 2); b += N / 2) {
    let e = 0; for (let i = 0; i < N; i++) { const v = (x[b + i] ?? 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); re[i] = v; im[i] = 0; e += v * v; }
    if (e < 1e-14) continue; fft(re, im); for (let k = 0; k < N / 2; k++) pw[k] += re[k] * re[k] + im[k] * im[k];
  }
  const out = new Float64Array(28), df = sampleRate / N;
  for (let i = 0; i < 28; i++) {
    const c = 31.5 * 2 ** (i / 3), f0 = c / 2 ** (1 / 6), f1 = c * 2 ** (1 / 6); let e = 0;
    for (let k = Math.max(1, Math.floor(f0 / df)); k < Math.min(N / 2, Math.ceil(f1 / df)); k++) e += pw[k];
    out[i] = e;
  }
  return out;
}

/** The level (dB re the loudest band) in every third-octave band from 31 Hz to 16 kHz: a sound's spectral signature in 28 numbers. */
export function thirdOctave(x: Float32Array, sampleRate: number): Float64Array {
  const p = thirdPower(x, sampleRate), out = new Float64Array(28); let max = 1e-20;
  for (let i = 0; i < 28; i++) if (p[i] > max) max = p[i];
  for (let i = 0; i < 28; i++) out[i] = p[i] > 0 ? 10 * Math.log10(p[i] / max) : -120;
  return out;
}

/** A 16-bit stereo WAV file as bytes (so a person can listen to a render). */
export function encodeWav(left: Float32Array, right: Float32Array = left, sampleRate = 44100): Uint8Array {
  const n = left.length, buf = new ArrayBuffer(44 + n * 4), v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) { v.setInt16(44 + i * 4, Math.max(-1, Math.min(1, left[i])) * 32767, true); v.setInt16(46 + i * 4, Math.max(-1, Math.min(1, right[i])) * 32767, true); }
  return new Uint8Array(buf);
}

/** Read a 16-bit or 32-bit float PCM WAV (what `encodeWav` writes and most tools export) into channels. */
export function decodeWav(bytes: Uint8Array): { left: Float32Array; right: Float32Array; sampleRate: number } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12, ch = 2, sr = 44100, bits = 16, fmt = 1, data = -1, len = 0;
  while (pos + 8 <= bytes.length) {
    const id = String.fromCharCode(v.getUint8(pos), v.getUint8(pos + 1), v.getUint8(pos + 2), v.getUint8(pos + 3)), sz = v.getUint32(pos + 4, true);
    if (id === 'fmt ') { fmt = v.getUint16(pos + 8, true); ch = v.getUint16(pos + 10, true); sr = v.getUint32(pos + 12, true); bits = v.getUint16(pos + 22, true); }
    else if (id === 'data') { data = pos + 8; len = Math.min(sz, bytes.length - data); break; }
    pos += 8 + sz + (sz & 1);
  }
  if (data < 0) throw new Error('decodeWav: no data chunk');
  const bps = bits / 8, n = Math.floor(len / (bps * ch)), l = new Float32Array(n), r = new Float32Array(n);
  const rd = (o: number) => (fmt === 3 && bits === 32 ? v.getFloat32(o, true) : bits === 16 ? v.getInt16(o, true) / 32768 : bits === 24 ? ((v.getUint8(o) | (v.getUint8(o + 1) << 8) | (v.getInt8(o + 2) << 16)) / 8388608) : bits === 8 ? (v.getUint8(o) - 128) / 128 : v.getInt32(o, true) / 2147483648);
  for (let i = 0; i < n; i++) { l[i] = rd(data + i * bps * ch); r[i] = ch > 1 ? rd(data + i * bps * ch + bps) : l[i]; }
  return { left: l, right: r, sampleRate: sr };
}

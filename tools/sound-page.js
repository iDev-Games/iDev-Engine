import { Sfx } from '/src/audio/sfx.ts';
import { SOUND_CATALOG } from '/src/audio/catalog.ts';
import { fitRecipe, refineRecipe, recipeToCode, bandPower, bandEdges } from '/src/audio/recipe.ts';
import { thirdOctave, soundMetrics, spectrogram, soundLint, compareSounds, encodeWav, decodeWav } from '/src/audio/analyze.ts';

const sfx = new Sfx();
const round = (o) => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'number' ? (Number.isFinite(v) ? +v.toPrecision(4) : null) : v)));
const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// an inferno-like colour ramp
const RAMP = [[0, 0, 4], [31, 12, 72], [85, 15, 109], [136, 34, 106], [186, 54, 85], [227, 89, 51], [249, 140, 10], [249, 201, 50], [252, 255, 164]];
const ramp = (t) => { t = Math.min(1, Math.max(0, t)) * (RAMP.length - 1); const i = Math.min(RAMP.length - 2, Math.floor(t)), f = t - i; return RAMP[i].map((c, k) => Math.round(c + (RAMP[i + 1][k] - c) * f)); };

/** waveform on top, the spectrogram (log frequency, dB below the loudest cell) below, the energy in six bands on the right */
function picture(l, r, sr, m, title, skip) {
  const sp = spectrogram(l.map((v, i) => (v + r[i]) / 2), sr, { rows: 200, cols: 560, floor: -80 });
  const W = 560, left = 52, wave = 90, specH = 200, bandW = 120, H = wave + specH + 46;
  const c = document.createElement('canvas'); c.width = left + W + bandW + 10; c.height = H;
  const g = c.getContext('2d'); g.fillStyle = '#101216'; g.fillRect(0, 0, c.width, c.height);
  g.font = '11px system-ui'; g.fillStyle = '#ddd'; g.fillText(title, left, 12);
  // waveform: min/max per column, left and right overlaid
  const y0 = 20, mid = y0 + wave / 2;
  g.fillStyle = '#1b1f26'; g.fillRect(left, y0, W, wave);
  g.strokeStyle = '#333'; g.beginPath(); g.moveTo(left, mid); g.lineTo(left + W, mid); g.stroke();
  const per = l.length / W;
  for (const [ch, col] of [[l, '#5ab0ff'], [r, 'rgba(255,170,80,0.55)']]) {
    g.fillStyle = col;
    for (let x = 0; x < W; x++) { let lo = 0, hi = 0; for (let i = Math.floor(x * per); i < Math.min(ch.length, Math.floor((x + 1) * per)); i++) { const v = ch[i]; if (v < lo) lo = v; if (v > hi) hi = v; } g.fillRect(left + x, mid - hi * wave / 2, 1, Math.max(1, (hi - lo) * wave / 2)); }
  }
  g.fillStyle = '#9aa'; g.fillText('+1', 4, y0 + 8); g.fillText('0', 4, mid + 4); g.fillText('-1', 4, y0 + wave);
  if (skip) { const sx = left + (skip / (l.length / sr)) * W; g.strokeStyle = '#f66'; g.beginPath(); g.moveTo(sx, y0); g.lineTo(sx, y0 + wave + specH + 10); g.stroke(); }
  // spectrogram
  const sy = y0 + wave + 10, img = g.createImageData(sp.cols, sp.rows);
  for (let row = 0; row < sp.rows; row++) for (let col = 0; col < sp.cols; col++) { const v = (sp.db[row * sp.cols + col] + 80) / 80, [rr, gg, bb] = ramp(v); const o = ((sp.rows - 1 - row) * sp.cols + col) * 4; img.data[o] = rr; img.data[o + 1] = gg; img.data[o + 2] = bb; img.data[o + 3] = 255; }
  const tmp = document.createElement('canvas'); tmp.width = sp.cols; tmp.height = sp.rows; tmp.getContext('2d').putImageData(img, 0, 0);
  g.imageSmoothingEnabled = false; g.drawImage(tmp, left, sy, W, specH);
  g.fillStyle = '#9aa'; g.strokeStyle = 'rgba(255,255,255,0.25)';
  for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { const y = sy + specH - (Math.log(f / sp.fMin) / Math.log(sp.fMax / sp.fMin)) * specH; g.beginPath(); g.moveTo(left, y); g.lineTo(left + W, y); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), 6, y + 4); }
  const secs = l.length / sr; for (let t = 0; t <= secs + 1e-6; t += secs > 3 ? 1 : secs > 1 ? 0.5 : 0.1) { const x = left + (t / secs) * W; g.fillText(t.toFixed(secs > 1 ? 1 : 2) + 's', x - 8, sy + specH + 14); }
  // bands
  const bx = left + W + 14; g.fillStyle = '#ddd'; g.fillText('energy by band', bx, y0 + 8);
  const names = ['sub <60', 'low 60-250', 'lowmid -500', 'mid -2k', 'pres -6k', 'air 6k+'], keys = ['sub', 'low', 'lowMid', 'mid', 'presence', 'air'];
  keys.forEach((k, i) => { const v = m.bands[k], y = y0 + 26 + i * 28; g.fillStyle = '#bbb'; g.fillText(names[i] + '  ' + Math.round(v * 100) + '%', bx, y); g.fillStyle = '#2a2f38'; g.fillRect(bx, y + 4, 100, 9); g.fillStyle = '#e8a64a'; g.fillRect(bx, y + 4, 100 * v, 9); });
  g.fillStyle = '#9aa'; g.fillText('peak ' + m.peakDb.toFixed(1) + ' dBFS', bx, y0 + 205); g.fillText(m.lufs.toFixed(1) + ' LUFS', bx, y0 + 219); g.fillText('centroid ' + Math.round(m.centroidHz) + ' Hz', bx, y0 + 233);
  return c.toDataURL('image/png');
}

async function renderNamed(name, o = {}) {
  const spec = SOUND_CATALOG[name];
  if (!spec) throw new Error('unknown sound ' + name + ' (try __sound.list())');
  return sfx.render(spec.play ?? null, { seconds: o.seconds ?? spec.seconds, seed: o.seed ?? 1, events: spec.events });
}

window.__sound = {
  list: () => Object.entries(SOUND_CATALOG).map(([name, s]) => ({ name, about: s.about, seconds: s.seconds })),
  /** One sound in detail: metrics, lint against its target, a picture (data URL), the wav (base64) and, with `ref` (base64 wav), the comparison. */
  async run(o) {
    const spec = o.name ? SOUND_CATALOG[o.name] : undefined;
    let r;
    if (o.play || o.events) {
      const events = (o.events ?? []).map((e) => { const f = new Function('s', 'return (' + e.run + ')(s)'); return { t: e.t, run: (s) => f(s) }; });
      const f = o.play ? new Function('s', 'return (' + o.play + ')(s)') : null;
      r = await sfx.render(f ? (s) => f(s) : null, { seconds: o.seconds ?? 2, seed: o.seed ?? 1, events });
    }
    else r = await renderNamed(o.name, o);
    const skip = o.skip ?? spec?.skip ?? 0, from = Math.round(skip * r.sampleRate);
    const l = r.left.subarray(from), rr = r.right.subarray(from);
    const m = soundMetrics(l, rr, r.sampleRate), lint = soundLint(m, spec?.target ?? {});
    const out = { name: o.name ?? 'custom', about: spec?.about, metrics: round(m), lint, target: spec?.target };
    if (o.picture !== false) out.png = picture(r.left, r.right, r.sampleRate, m, (o.name ?? 'custom') + (spec ? ' - ' + spec.about : ''), skip);
    if (o.wav) out.wav = b64(encodeWav(r.left, r.right, r.sampleRate));
    if (o.ref) {
      const w = decodeWav(unb64(o.ref)), rm = soundMetrics(w.left, w.right, w.sampleRate);
      out.reference = round(rm);
      out.compare = round(compareSounds(m, rm, l, w.left));
    }
    return out;
  },
  /** SOUND TO CODE: fit a recipe to a recording (base64 wav), render it, correct it three times against the recording, and return the recipe, its code, the comparison and pictures of both. */
  async fit(o) {
    const w = decodeWav(unb64(o.wav)), sr = w.sampleRate, mono = w.left.map((v, i) => (v + w.right[i]) / 2), bands = o.bands ?? 20;
    const refM = soundMetrics(w.left, w.right, sr);
    let recipe = fitRecipe(mono, sr, { bands, name: o.name, maxTones: o.tones, maxLayers: o.layers, wet: o.wet, space: o.space });
    const renderIt = (r) => sfx.render((s) => s.recipe(r), { seconds: r.seconds + 0.3, seed: 1, sampleRate: sr });
    const history = [];
    let got = await renderIt(recipe);
    for (let it = 0; it < (o.iterations ?? 6); it++) {
      const gm = got.left.map((v, i) => (v + got.right[i]) / 2), fixed = refineRecipe(recipe, mono, gm, sr, bands);
      history.push(+fixed.errorDb.toFixed(2)); recipe = fixed.recipe; got = await renderIt(recipe);
    }
    const gm0 = soundMetrics(got.left, got.right, sr);
    recipe.level = Math.min(2, Math.max(0.02, recipe.level * 10 ** ((refM.lufs - gm0.lufs) / 20)));          // loudness match at the end
    got = await renderIt(recipe);
    const n0 = mono.length, gm = soundMetrics(got.left.subarray(0, n0), got.right.subarray(0, n0), sr), mono2 = got.left.map((v, i) => (v + got.right[i]) / 2);
    const cmp = compareSounds(gm, refM, mono2.subarray(0, n0), mono);
    recipe.layers = recipe.layers.map((l) => ({ ...l, peak: +l.peak.toPrecision(3) }));
    const t1 = thirdOctave(mono, sr), t2 = thirdOctave(mono2.subarray(0, n0), sr);
    const ed = bandEdges(sr, bands), p1 = bandPower(mono, sr, ed), p2 = bandPower(mono2.subarray(0, n0), sr, ed);
    const out = { bandDb: Array.from(p1, (v, i) => Math.round(ed[i]) + ':' + Math.round(10 * Math.log10(v + 1e-20)) + '/' + Math.round(10 * Math.log10(p2[i] + 1e-20))), name: o.name ?? 'sound', thirdOctaveDb: { centresHz: Array.from(t1, (_, i) => Math.round(31.5 * 2 ** (i / 3))), recording: Array.from(t1, (v) => Math.round(v)), recipe: Array.from(t2, (v) => Math.round(v)) }, layers: recipe.layers.length, bandErrorDb: history, compare: round(cmp), reference: round(refM), fitted: round(gm), recipe: round(recipe), code: recipeToCode(recipe, o.name) };
    out.pngRef = picture(w.left, w.right, sr, refM, 'recording ' + (o.name ?? ''));
    out.pngFit = picture(got.left, got.right, sr, gm, 'recipe: ' + recipe.layers.length + ' layers');
    out.wav = b64(encodeWav(got.left, got.right, sr));
    return out;
  },
  /** Every sound of the catalogue in one table (loudness hierarchy and a lint count): the mix at a glance. */
  async all() {
    const rows = [];
    for (const [name, spec] of Object.entries(SOUND_CATALOG)) {
      const r = await renderNamed(name), from = Math.round((spec.skip ?? 0) * r.sampleRate);
      const m = soundMetrics(r.left.subarray(from), r.right.subarray(from), r.sampleRate), lint = soundLint(m, spec.target);
      rows.push({ name, peakDb: +m.peakDb.toFixed(1), lufs: +m.lufs.toFixed(1), centroidHz: Math.round(m.centroidHz), attackMs: +m.attackMs.toFixed(0), decay60Ms: Math.round(m.decay60Ms), seconds: +m.seconds.toFixed(2), clipped: m.clipped, issues: lint.map((x) => x.level[0] + ':' + x.code) });
    }
    return rows;
  },
};
window.__started = true;

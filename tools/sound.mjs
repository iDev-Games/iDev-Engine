/**
 * `node tools/idev.mjs sound ...` - look at a sound (docs/AI_GUIDE.md "Sound: audition and measure").
 *
 *   node tools/idev.mjs sound                         the whole catalogue as one table: loudness hierarchy, brightness, attack, decay and what is off
 *   node tools/idev.mjs sound explosion               one sound: metrics, lint against its target, a picture (waveform, spectrogram, bands) and a .wav
 *        [--seconds 3] [--seed 1] [--out sound.png]   the picture goes to --out (default sound.<name>.png), the wav next to it
 *        [--ref real.wav]                             compare it with a recording: spectral distance (dB over 1/3-octave bands), loudness, envelope
 *        [--play "s => s.chirp('caw', { pitch: 0.8 })"]  any call on Sfx instead of a catalogue name (give --seconds; no target to lint against)
 *        [--events scene.json]                         timed calls, to render a SCENE: [{ "t": 0, "run": "s => s.setWind(0.05)" }, { "t": 0.5, "run": "s => s.footstep('wood')" }]
 *   node tools/idev.mjs sound --from coin.wav --name coin   SOUND TO CODE: fit a synth recipe to a recording; writes coin.sound.ts (the code), coin.recipe.json, coin.fit.wav and two pictures (recording, recipe)
 *        [--bands 18] [--tones 6] [--layers 90] [--wet 0.1] [--space room|land]
 *        [--list]                                     the catalogue names
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export function soundPage() { return 'tools/sound.html'; }

export async function runSound({ opts, positional, evalJs, out }) {
  if (opts.list) { out.sounds = await evalJs('__sound.list()'); return; }
  if (opts.from) {
    const file = resolve(String(opts.from)), base = String(opts.out || file.replace(/\.wav$/i, ''));
    const arg = { wav: readFileSync(file).toString('base64'), name: String(opts.name || file.replace(/^.*[\/]/, '').replace(/\.wav$/i, '')) };
    for (const k of ['bands', 'tones', 'layers', 'wet']) if (opts[k] !== undefined) arg[k] = Number(opts[k]);
    if (opts.space) arg.space = String(opts.space);
    const r = await evalJs(`__sound.fit(${JSON.stringify(arg)})`);
    if (r && r.__error) { out.error = r.__error; return; }
    const w = (suffix, data) => { writeFileSync(base + suffix, data); return base + suffix; };
    out.files = { code: w('.sound.ts', r.code), recipe: w('.recipe.json', JSON.stringify(r.recipe, null, 1)), wav: w('.fit.wav', Buffer.from(r.wav, 'base64')), pictureRecording: w('.ref.png', Buffer.from(r.pngRef.split(',')[1], 'base64')), pictureRecipe: w('.fit.png', Buffer.from(r.pngFit.split(',')[1], 'base64')) };
    delete r.pngRef; delete r.pngFit; delete r.wav; delete r.code;
    out.fit = r;
    return;
  }
  const name = positional[0];
  if (!name && !opts.play && !opts.events) {
    const rows = await evalJs('__sound.all()');
    const pad = (v, n) => String(v).padStart(n);
    out.columns = 'name | peak dBFS | LUFS | centroid Hz | attack ms | decay60 ms | seconds | clipped | issues';
    out.table = rows.map((r) => `${r.name.padEnd(16)} ${pad(r.peakDb, 6)} ${pad(r.lufs, 6)} ${pad(r.centroidHz, 6)} ${pad(r.attackMs, 4)} ${pad(r.decay60Ms, 6)} ${pad(r.seconds, 5)} ${pad(r.clipped, 3)}  ${r.issues.join(' ')}`);
    return;
  }
  const arg = { name, picture: true, wav: true };
  if (opts.seconds) arg.seconds = Number(opts.seconds);
  if (opts.seed) arg.seed = Number(opts.seed);
  if (opts.skip) arg.skip = Number(opts.skip);
  if (opts.play) arg.play = String(opts.play);
  if (opts.events) arg.events = JSON.parse(readFileSync(resolve(String(opts.events)), 'utf8'));          // a JSON file: [{ "t": 0, "run": "s => s.setWind(0.02)" }, ...]
  if (opts.ref) arg.ref = readFileSync(resolve(String(opts.ref))).toString('base64');
  const r = await evalJs(`__sound.run(${JSON.stringify(arg)})`);
  if (r && r.__error) { out.error = r.__error; return; }
  const base = resolve(String(opts.out || `sound.${(name || 'custom').replace(/[^\w.-]+/g, '_')}.png`));
  mkdirSync(dirname(base), { recursive: true });
  if (r.png) writeFileSync(base, Buffer.from(r.png.split(',')[1], 'base64'));
  const wavFile = base.replace(/\.png$/, '') + '.wav';
  if (r.wav) writeFileSync(wavFile, Buffer.from(r.wav, 'base64'));
  delete r.png; delete r.wav;
  out.sound = r; out.picture = base; out.wav = wavFile;
}

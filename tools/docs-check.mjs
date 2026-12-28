/**
 * Are the docs true? Reads the names the guide, llms.txt and README put in backticks (`RigRagdoll`, `engine.step(`, `scene.maxLights`, `--script`...) and checks each one still
 * exists in src/, tools/ or examples/. A name that is gone is a doc that misleads the next reader; fix the doc (or the code). Exit code 1 when something is missing.
 *
 *   node tools/docs-check.mjs            (npm run docs:check)
 *   node tools/docs-check.mjs --all      also print the names it could not judge (words, numbers, shell lines are skipped)
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const walk = (d, out = []) => { for (const f of readdirSync(d)) { if (['node_modules', 'dist', 'dist-lib', '.git', 'ai-out', 'naga-check'].includes(f)) continue; const p = join(d, f); const s = statSync(p); if (s.isDirectory()) walk(p, out); else if (['.ts', '.mjs', '.js', '.wgsl', '.html', '.json'].includes(extname(p))) out.push(p); } return out; };
const corpus = ['src', 'tools', 'examples', 'package.json'].flatMap((d) => { const p = join(root, d); return !existsSync(p) ? [] : statSync(p).isDirectory() ? walk(p) : [p]; }).map((f) => readFileSync(f, 'utf8')).join('\n');
const words = new Set(corpus.match(/[A-Za-z_$][A-Za-z0-9_$]*/g));
const flags = new Set(corpus.match(/--[a-z][a-z0-9-]*/g));

const docs = ['docs/AI_GUIDE.md', 'docs/QUICKSTART.md', 'llms.txt', 'README.md'].filter((f) => existsSync(join(root, f)));
const missing = new Map(), skipped = new Set();
for (const f of docs) {
  const text = readFileSync(join(root, f), 'utf8');
  for (const m of text.matchAll(/`([^`\n]{2,80})`/g)) {
    const t = m[1].trim();
    if (/^--[a-z][a-z0-9-]*/.test(t)) { const fl = /^--[a-z][a-z0-9-]*/.exec(t)[0]; if (!flags.has(fl) && !corpus.includes(fl.slice(2))) (missing.get(fl) ?? missing.set(fl, new Set()).get(fl)).add(f); continue; }
    // a code-like name: Identifier, a.b.c, a.b(...), new X(...); everything else (sentences, paths, numbers, shell) is skipped
    const k = /^(?:new\s+)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*(\(.*\)|<.*>)?$/.exec(t);
    if (!k) { skipped.add(t); continue; }
    const parts = k[1].split('.');
    const camel = /[a-z][A-Z]/.test(k[1]) || /^[A-Z][a-z]+[A-Z]/.test(k[1]) || /^[A-Z]{2,}[a-z]/.test(k[1]) || !!k[2] || parts.length > 1 && /[A-Z]/.test(k[1]);
    if (!camel) { skipped.add(t); continue; }
    // `engine.step(` / `softBody.impact(`: the first part of a dotted lowercase name is somebody's variable, so only the member is checked
    const check = parts.length > 1 && /^[a-z]/.test(parts[0]) ? parts.slice(1) : parts;
    for (const p of check) if (!words.has(p) && !/^(window|document|navigator|console|Math|JSON|Object|Array|Float32Array|Uint32Array|Uint8Array|Map|Set|Promise|String|Number)$/.test(p)) (missing.get(p) ?? missing.set(p, new Set()).get(p)).add(f);
  }
}
if (missing.size) {
  console.log(`${missing.size} names in the docs are not in the code:`);
  for (const [n, fs] of [...missing].sort()) console.log('  ' + n.padEnd(34) + [...fs].join(', '));
} else console.log('docs-check: every code name in the docs exists in the code');
if (process.argv.includes('--all')) console.log('\nskipped (' + skipped.size + '): ' + [...skipped].slice(0, 80).join(' | '));

// ---- facts the docs state in several places must agree with each other and with the code (an AI reader trusts all of them)
const problems = [];
const sceneSrc = readFileSync(join(root, 'src', 'render', 'sceneMesh.ts'), 'utf8');
const lightDefault = /maxLights = (\d+)/.exec(sceneSrc)?.[1], lightMax = /MAX_LIGHT_SLOTS = (\d+)/.exec(sceneSrc)?.[1];
const ver = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version.split('.').slice(0, 2).join('.');
for (const f of docs) {
  const text = readFileSync(join(root, f), 'utf8');
  for (const m of text.matchAll(/maxLights[^\n]{0,80}?default (\d+)(?:[^\n]{0,20}?at most (\d+))?/g)) {
    if (m[1] !== lightDefault) problems.push(`${f}: scene.maxLights default is ${m[1]} here but ${lightDefault} in the code`);
    if (m[2] && m[2] !== lightMax) problems.push(`${f}: light cap is ${m[2]} here but ${lightMax} in the code`);
  }
  if (/PointLight[^\n]{0,60}max 8\b/.test(text)) problems.push(`${f}: says point lights are capped at 8 (the cap is scene.maxLights, default ${lightDefault}, at most ${lightMax})`);
  if (f === 'llms.txt') {
    const w = /What exists today \((\d+\.\d+)\)/.exec(text)?.[1];
    if (w && w !== ver) problems.push(`llms.txt: "What exists today (${w})" but the package is ${ver}.x`);
    if (/\((0\.[0-7]),? experimental\)/.test(text)) problems.push('llms.txt: a section heading carries an old version number');
  }
}
if (problems.length) { console.log('\nthe docs disagree with each other or the code:'); for (const p of problems) console.log('  ' + p); }
process.exitCode = missing.size || problems.length ? 1 : 0;

#!/usr/bin/env node
/**
 * Builds docs/examples/ for the npm package from the repository's examples/: every example's TypeScript and HTML with the imports of the engine's SOURCE
 * (`../src/index`, `../src/advanced`) rewritten to the package (`idev-engine`, `idev-engine/advanced`), so a file can be copied into your own Vite project and run.
 * Writes docs/examples/INDEX.md (what each example shows, and which ones need something else from the repository). docs/examples/ is generated and gitignored;
 * `npm pack` / `npm publish` run this first (`prepack`).
 *
 *   node tools/examples-pack.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'examples'), out = join(root, 'docs', 'examples');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const rewrite = (t) => t.replace(/from '\.\.\/src\/index'/g, "from 'idev-engine'").replace(/from '\.\.\/src\/advanced'/g, "from 'idev-engine/advanced'");
const rows = [];
for (const f of readdirSync(src).sort()) {
  if (f.endsWith('.ts')) {
    const text = readFileSync(join(src, f), 'utf8');
    const body = rewrite(text);
    writeFileSync(join(out, f), body);
    const deep = [...body.matchAll(/from '(\.\.\/src\/[^']+)'/g)].map((m) => m[1]);
    const first = text.split('\n').find((l) => /^\/\/ \S/.test(l)) ?? '';
    const page = readdirSync(src).includes(f.replace(/\.ts$/, '.html'));
    rows.push({ f, page, deep, what: first.replace(/^\/\/\s*/, '').slice(0, 220) });
  } else if (f.endsWith('.html')) {
    // the pages load their script as ./name.ts and the shared stylesheet; images are the website's (the links 404 harmlessly)
    writeFileSync(join(out, f), readFileSync(join(src, f), 'utf8'));
  } else if (f.endsWith('.css')) copyFileSync(join(src, f), join(out, f));
}

const lines = [
  '# Examples',
  '',
  'Real, runnable programs written against the public API (`import ... from \'idev-engine\'`). Copy a page and its script into a Vite project that has `idev-engine` installed',
  '(`npm i idev-engine vite typescript`, then `npx vite`), or just read them: each one is the shortest complete use of its feature. `quickstart.ts` is the smallest game.',
  'The HTML pages reference the website\'s images and `example.css`; the images are not shipped (the links break harmlessly).',
  '',
  '| Script | Page | What it shows | Notes |',
  '|---|---|---|---|',
  ...rows.map((r) => `| [${r.f}](${r.f}) | ${r.page ? `[${r.f.replace(/\.ts$/, '.html')}](${r.f.replace(/\.ts$/, '.html')})` : '(a worker module)'} | ${r.what.replace(/\|/g, '/')} | ${r.deep.length ? 'imports ' + r.deep.join(', ') + ' (repository source, not in the package)' : r.f.endsWith('Worker.ts') ? 'loaded with `new Worker(new URL(...))` by the example that uses it' : ''} |`),
  '',
];
writeFileSync(join(out, 'INDEX.md'), lines.join('\n'));
console.log(`examples: ${rows.length} scripts -> docs/examples/`);

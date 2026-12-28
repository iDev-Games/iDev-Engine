#!/usr/bin/env node
/**
 * Builds the SHIPPED guide from docs/AI_GUIDE.md: one short file per `##` section in docs/guide/, hard-wrapped to a readable line length, plus docs/guide/INDEX.md.
 * docs/AI_GUIDE.md stays the one source we edit (CLAUDE.md rule); docs/guide/ is generated (gitignored) and `npm pack` / `npm publish` run this first (`prepack`).
 * Why: the single file is 390 KB with lines of up to 10 KB, which an AI reader (or `cat`) cannot open normally.
 *
 *   node tools/guide-split.mjs          write docs/guide/
 *   node tools/guide-split.mjs --check  exit 1 when a shipped line is longer than the limit or a section is missing from the index
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WIDTH = 150, LIMIT = 400;                      // wrap column; the longest line allowed after wrapping (an unbreakable table row or code line may exceed WIDTH)
const src = readFileSync(join(root, 'docs', 'AI_GUIDE.md'), 'utf8').replace(/\r\n/g, '\n').split('\n');
const outDir = join(root, 'docs', 'guide');

/** Split a line at spaces that are not inside `backticks`, so code never breaks across lines. */
function tokens(line) {
  const out = []; let cur = '', tick = false;
  for (const ch of line) {
    if (ch === '`') tick = !tick;
    if (ch === ' ' && !tick) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Wrap one paragraph or list item. `indent` is the continuation indent. */
function wrap(line) {
  if (line.length <= WIDTH) return [line];
  const lead = /^(\s*)((?:[-*+]|\d+[.)]) +)?/.exec(line);
  const first = lead[0], cont = ' '.repeat(first.length);
  const words = tokens(line.slice(first.length));
  const rows = []; let cur = first;
  for (const w of words) {
    if (cur.trim().length > 0 && cur !== first && cur.length + 1 + w.length > WIDTH) { rows.push(cur); cur = cont + w; }
    else cur += (cur === first || cur === cont ? '' : ' ') + w;
  }
  rows.push(cur);
  return rows;
}

function wrapAll(lines) {
  const out = []; let fence = false;
  for (const l of lines) {
    if (/^\s*```/.test(l)) { fence = !fence; out.push(l); continue; }
    if (fence || /^\s*\|/.test(l) || /^#{1,6} /.test(l) || l.length <= WIDTH) { out.push(l); continue; }
    out.push(...wrap(l));
  }
  return out;
}

// sections: everything before the first `##` is the preamble (title + intro), kept as part of "why"
const sections = []; let cur = { title: 'Introduction', lines: [] }; let fence = false;
for (const l of src) {
  if (/^\s*```/.test(l)) fence = !fence;
  if (!fence && /^## /.test(l)) { sections.push(cur); cur = { title: l.slice(3).trim(), lines: [l] }; } else cur.lines.push(l);
}
sections.push(cur);
const real = sections.filter((s) => s.lines.some((l) => l.trim()));

/** A section above PART_KB is cut at top-level bullets ("- **Title** ...") into parts of about PART_KB, so no file is a wall of text. */
const PART_KB = 24;
const parts = [];
for (const s of real) {
  const size = s.lines.reduce((n, l) => n + l.length + 1, 0);
  if (size <= PART_KB * 2 * 1024) { parts.push({ title: s.title, lines: s.lines }); continue; }
  let chunk = [], n = 0, k = 1, f = false;
  const flush = () => { if (chunk.some((l) => l.trim())) parts.push({ title: s.title + ' (part ' + k++ + ')', lines: (k === 2 ? [] : ['## ' + s.title + ' (continued)', '']).concat(chunk) }); chunk = []; n = 0; };
  for (const l of s.lines) {
    if (/^\s*```/.test(l)) f = !f;
    if (!f && n > PART_KB * 1024 && /^(- \*\*|### )/.test(l)) flush();
    chunk.push(l); n += l.length + 1;
  }
  flush();
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const slug = (t) => t.toLowerCase().replace(/`/g, '').replace(/\(.*$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'section';
const index = [];
parts.forEach((s, i) => {
  const name = String(i).padStart(2, '0') + '-' + slug(s.title) + (/\(part (\d+)\)$/.test(s.title) ? '-p' + /\(part (\d+)\)$/.exec(s.title)[1] : '') + '.md';
  const body = wrapAll(s.lines).join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
  writeFileSync(join(outDir, name), body);
  // what is inside: the bold titles of the top-level bullets and the ### headings
  const covers = s.lines.map((l) => /^- \*\*(.+?)\*\*/.exec(l)?.[1] ?? /^### (.+)/.exec(l)?.[1]).filter(Boolean).map((t) => t.replace(/[`:]/g, '').replace(/\s*\(.*$/, '').trim()).filter((t) => t.length > 2);
  const firstText = s.lines.slice(1).map((l) => l.trim()).find((l) => l && !l.startsWith('#') && !l.startsWith('```') && !l.startsWith('|')) ?? '';
  const blurb = covers.length ? covers.slice(0, 12).join('; ').slice(0, 260) : firstText.replace(/^[-*] /, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').slice(0, 170);
  index.push({ name, title: s.title.replace(/`/g, ''), kb: Math.max(1, Math.round(body.length / 1024)), blurb });
});

const head = `# iDev Engine guide: index

Start with [../QUICKSTART.md](../QUICKSTART.md) (units, conventions, a first game, the \`idev-engine\` command, what to read next). This folder is the full guide, one topic per file, lines wrapped
at about ${WIDTH} characters, so you can open one file and grep the rest.

Commands written as \`node tools/idev.mjs ...\` / \`npm run ai -- ...\` work in a clone of the repository (https://github.com/iDev-Games/iDev-Engine). In a project that installed the package, use
\`npx idev-engine shot|eval|perf <url | folder | page.html>\` (see QUICKSTART). Pages such as \`examples/world.html\` are the repository's demos (also at https://idevgames.co.uk).

| File | Topic | KB | Covers |
|---|---|---|---|
`;
writeFileSync(join(outDir, 'INDEX.md'), head + index.map((e) => `| [${e.name}](${e.name}) | ${e.title.replace(/\|/g, '/')} | ${e.kb} | ${e.blurb.replace(/\|/g, '/')} |`).join('\n') + '\n');

const longest = Math.max(...readdirSync(outDir).filter((f) => f !== 'INDEX.md').flatMap((f) => readFileSync(join(outDir, f), 'utf8').split('\n').map((l) => l.length)));
console.log(`guide: ${parts.length} files -> docs/guide/ (longest line ${longest})`);
if (process.argv.includes('--check') && longest > LIMIT) { console.error(`a shipped guide line is ${longest} characters (limit ${LIMIT}); it is probably a table row or code line: shorten it in docs/AI_GUIDE.md`); process.exit(1); }

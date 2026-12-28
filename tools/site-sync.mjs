#!/usr/bin/env node
/**
 * Copies the files the website links to into public/ so the built site is self-contained:
 *   docs/AI_GUIDE.md, docs/QUICKSTART.md, docs/MODELS.md  ->  public/docs/
 *   examples/*.ts                     ->  public/docs/examples/*.ts.txt  (.txt so every static host serves them as text)
 *   llms.txt                          ->  public/llms.txt
 * Runs automatically before `npm run build` (prebuild). docs/ENGINE_BRIEF.md is internal planning and is NOT published.
 */
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const copy = (from, to) => { mkdirSync(dirname(join(root, to)), { recursive: true }); copyFileSync(join(root, from), join(root, to)); console.log('site-sync', from, '->', to); };

copy('docs/AI_GUIDE.md', 'public/docs/AI_GUIDE.md');
copy('docs/MODELS.md', 'public/docs/MODELS.md');
copy('docs/QUICKSTART.md', 'public/docs/QUICKSTART.md');
for (const f of readdirSync(join(root, 'examples'))) if (f.endsWith('.ts')) copy(`examples/${f}`, `public/docs/examples/${f}.txt`);
copy('llms.txt', 'public/llms.txt');

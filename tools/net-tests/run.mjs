#!/usr/bin/env node
// The network tests that need no browser: `npm run test:net` (also part of `npm run smoke`).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../..');
const out = mkdtempSync(join(tmpdir(), 'idev-net-'));
let failed = 0;
for (const name of ['session', 'relay', 'server', 'migrate']) {
  const file = join(out, `${name}.mjs`);
  buildSync({ entryPoints: [join(here, `${name}.ts`)], bundle: true, platform: 'node', format: 'esm', outfile: file, logLevel: 'warning' });
  const r = spawnSync(process.execPath, [file, pathToFileURL(join(root, 'tools', 'netserver.mjs')).href, out], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  const ok = r.status === 0 && /all passed/.test(r.stdout);
  if (!ok) { failed++; console.log(r.stdout + r.stderr); }
  console.log(`${ok ? 'PASS' : 'FAIL'}  network: ${name}`);
}
rmSync(out, { recursive: true, force: true });
process.exit(failed ? 1 : 0);

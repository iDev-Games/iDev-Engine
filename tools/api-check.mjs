#!/usr/bin/env node
// Keeps the promise: writes the signature of every STABLE name (tools/api-tiers.json) and fails when a recorded one changes or goes.
//   npm run api              compare with tools/api-stable.txt (exit 1 on a removed or changed signature)
//   npm run api -- --update  record the present API (do this for additions; for a removal or change only before 1.0, or for a major version)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tiers = JSON.parse(readFileSync(join(root, 'tools/api-tiers.json'), 'utf8'));
const recorded = join(root, 'tools/api-stable.txt');

const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile).config;
const parsed = ts.parseJsonConfigFileContent(config, ts.sys, root);
const entry = join(root, 'src/index.ts').replace(/\\/g, '/');
const program = ts.createProgram([...new Set([...parsed.fileNames, entry])], { ...parsed.options, noEmit: true });
const checker = program.getTypeChecker();
const moduleSymbol = checker.getSymbolAtLocation(program.getSourceFile(entry));
const exports = new Map(checker.getExportsOfModule(moduleSymbol).map((s) => [s.name, s]));

const flags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;
const clean = (s) => s.replace(/import\("[^"]*"\)\./g, '').replace(/\s+/g, ' ');
const text = (type, at) => clean(checker.typeToString(type, at, flags));

const hidden = (symbol) => symbol.name.startsWith('_') || symbol.name.startsWith('#') || symbol.name.startsWith('__@') || symbol.name === 'prototype'
  || (symbol.declarations ?? []).some((d) => ts.getCombinedModifierFlags(d) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected))
  || symbol.getJsDocTags(checker).some((t) => t.name === 'internal');

function members(name, type, at, prefix, lines, complete = true) {
  const rule = tiers.members[name] ?? {};
  const seen = new Set();
  for (const p of checker.getPropertiesOfType(type)) {
    if (hidden(p) || rule.except?.includes(p.name) || (rule.only && !rule.only.includes(p.name))) continue;
    seen.add(p.name);
    const d = p.valueDeclaration ?? p.declarations?.[0] ?? at;
    const optional = p.flags & ts.SymbolFlags.Optional ? '?' : '';
    const readonly = (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Readonly) || (p.flags & ts.SymbolFlags.GetAccessor && !(p.flags & ts.SymbolFlags.SetAccessor)) ? 'readonly ' : '';
    lines.push(`${prefix}${readonly}${p.name}${optional}: ${text(checker.getTypeOfSymbolAtLocation(p, d), d)}`);
  }
  for (const wanted of complete ? rule.only ?? [] : []) if (!seen.has(wanted)) throw new Error(`api-tiers.json: ${name}.${wanted} does not exist`);
}

const lines = [];
for (const name of tiers.stable) {
  let symbol = exports.get(name);
  if (!symbol) { lines.push(`${name}: NOT EXPORTED`); continue; }
  if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const d = symbol.valueDeclaration ?? symbol.declarations[0];
  if (symbol.flags & ts.SymbolFlags.Class) {
    lines.push(`class ${name}`);
    const value = checker.getTypeOfSymbolAtLocation(symbol, d);
    for (const s of value.getConstructSignatures()) if (!(ts.getCombinedModifierFlags(s.declaration ?? d) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected))) lines.push(`${name}.constructor${clean(checker.signatureToString(s, d, flags))}`);
    members(name, value, d, `${name}.static `, lines, false);
    members(name, checker.getDeclaredTypeOfSymbol(symbol), d, `${name}.`, lines);
  } else if (symbol.flags & ts.SymbolFlags.Interface) {
    lines.push(`interface ${name}`);
    members(name, checker.getDeclaredTypeOfSymbol(symbol), d, `${name}.`, lines);
  } else if (symbol.flags & ts.SymbolFlags.TypeAlias) {
    const type = checker.getDeclaredTypeOfSymbol(symbol);
    lines.push(`type ${name} = ${clean(checker.typeToString(type, d, flags | ts.TypeFormatFlags.InTypeAlias))}`);
  } else {
    lines.push(`${name}: ${text(checker.getTypeOfSymbolAtLocation(symbol, d), d)}`);
  }
}
lines.sort();
const now = lines.join('\n') + '\n';

if (process.argv.includes('--update')) {
  writeFileSync(recorded, now);
  console.log(`api: recorded ${lines.length} lines for ${tiers.stable.length} stable names`);
} else {
  if (!existsSync(recorded)) { console.error('api: nothing recorded yet (npm run api -- --update)'); process.exit(1); }
  const before = readFileSync(recorded, 'utf8').replace(/\r/g, '').split('\n').filter(Boolean);
  const have = new Set(lines), had = new Set(before);
  const gone = before.filter((l) => !have.has(l)), added = lines.filter((l) => !had.has(l));
  for (const l of gone) console.log('- ' + l);
  for (const l of added) console.log('+ ' + l);
  console.log(gone.length ? `api: ${gone.length} promised signatures changed or removed` : added.length ? `api: ${added.length} additions (record them: npm run api -- --update)` : `api: unchanged (${lines.length} lines)`);
  process.exit(gone.length ? 1 : 0);
}

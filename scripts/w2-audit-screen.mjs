import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const excluded = /(?:^|\/)(?:security|crypto|cryptography|encryption)(?:\/|$)|(?:crypto|cipher|encrypt|decrypt|sha256|signature|secret)/i;
const checks = {
  silentCatch: /catch\s*(?:\([^)]*\))?\s*\{\s*(?:return\s+(?:null|false|\[\]|\{\}|0|['"`]{2})\s*;?\s*)?\}/g,
  falseEmpty: /(?:results|rows|items|messages|events|jobs|tasks)\s*\|\|\s*\[\]/g,
  parseFallback: /JSON\.parse\([^;\n]{0,180}\)[\s\S]{0,100}?catch\s*(?:\([^)]*\))?\s*\{\s*(?:return|[a-zA-Z_$][\w$]*\s*=)/g,
  literalSlice: /\.slice\(\s*0\s*,\s*\d+\s*\)/g,
  defaultZero: /Number\([^;\n]{0,100}\)\s*\|\|\s*0/g,
  fixedLimit: /\bLIMIT\s+\d+\b/gi,
  parallelCalls: /Promise\.all\s*\(/g,
};

async function walk(dir) {
  const entries = await readdir(path.join(root, dir), { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    const name = path.posix.join(dir, entry.name);
    if (excluded.test(name)) continue;
    if (entry.isDirectory()) files.push(...await walk(name));
    else if (entry.isFile() && name.endsWith('.js')) files.push(name);
  }
  return files;
}

const files = (await walk('src')).slice(0, 500);
if (files.length !== 500) throw new Error(`Expected 500 files, found ${files.length}`);
const results = [];
for (const file of files) {
  const text = await readFile(path.join(root, file), 'utf8');
  const matches = {};
  for (const [name, pattern] of Object.entries(checks)) {
    const lines = [...text.matchAll(pattern)].map(match => text.slice(0, match.index).split('\n').length);
    if (lines.length) matches[name] = lines;
  }
  results.push({ file, lines: text.split('\n').length, matches });
}
console.log(JSON.stringify({ checks: Object.keys(checks), results }, null, 2));

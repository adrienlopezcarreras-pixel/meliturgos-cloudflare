import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';

const ROOT_FILES = ['worker.js'];
const ROOT_DIRS = ['src', 'scripts', 'tests', 'browser-companion/chatgpt-collector'];
const EXTENSIONS = new Set(['.js', '.mjs']);

async function collect(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await collect(path));
    else if (entry.isFile() && EXTENSIONS.has(extname(entry.name))) files.push(path);
  }
  return files;
}

const discovered = [...ROOT_FILES];
for (const dir of ROOT_DIRS) discovered.push(...await collect(dir));
// Linux CI may add targeted files outside the standard roots. Check each
// exact path once; invalid or missing extra files must never be dropped.
const args = process.argv.slice(2);
// CI may reuse only the parser proof; import existence is checked afresh.
// The normal invocation always performs both checks.
const importsOnly = args[0] === '--imports-only';
const extra = importsOnly ? args.slice(1) : args;
for (const file of extra) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:js|mjs)$/.test(file) ||
      file.split('/').some(part => part === '..' || part === '.' || !part)) {
    throw new Error('Invalid additional syntax path: ' + file);
  }
}
const files = [...new Set([...discovered, ...extra])].sort();
if (extra.length) console.log('Combined syntax inventory: ' + files.length + ' unique files.');

let failures = 0;
// Keep local execution serial; CI runners may parse independent files concurrently.
// The exact Node --check command, complete inventory and fail-closed result are unchanged.
const parserJobs = process.env.CI === 'true' ? Math.min(4, Math.max(1, availableParallelism())) : 1;
function checkFile(file) {
  return new Promise(resolve => {
    execFile(process.execPath, ['--check', file], { encoding: 'utf8', maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => resolve({ file, error, stdout, stderr }));
  });
}
if (!importsOnly) {
  for (let offset = 0; offset < files.length; offset += parserJobs) {
    // Bounded batches retain deterministic diagnostics and bounded output memory.
    const results = await Promise.all(files.slice(offset, offset + parserJobs).map(checkFile));
    for (const result of results) {
      if (!result.error) continue;
      failures += 1;
      process.stderr.write(`\nSyntax check failed: ${result.file}\n`);
      if (result.stdout) process.stderr.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      if (!result.stderr && !result.stdout) process.stderr.write(String(result.error) + '\n');
    }
  }
}

// Every static import of the deployed code must resolve: a module importing a
// file or package that does not exist parses fine but breaks at runtime (an
// autonomous change once added `import { env } from '$fresh/runtime.ts'`).
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const packages = new Set([...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.devDependencies || {}), ...Object.keys(pkg.optionalDependencies || {})]);
const builtins = new Set(builtinModules);
const SPEC = /(?:^|[\s;}])(?:import|export)\s+(?:[^'"`;]*?\sfrom\s*)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
export function unresolvedImports(file, source) {
  const missing = [];
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  for (const match of code.matchAll(SPEC)) {
    const spec = match[1] || match[2];
    if (!spec) continue;
    if (spec.startsWith('.') || spec.startsWith('/')) {
      if (!existsSync(resolve(dirname(file), spec))) missing.push(spec);
      continue;
    }
    if (spec.startsWith('node:') || spec.startsWith('cloudflare:') || builtins.has(spec)) continue;
    const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
    if (!packages.has(name)) missing.push(spec);
  }
  return missing;
}
for (const file of files.filter(f => f === 'worker.js' || f.startsWith('src' + '/'))) {
  const missing = unresolvedImports(file, await readFile(file, 'utf8'));
  if (!missing.length) continue;
  failures += 1;
  process.stderr.write(`\nUnresolved import in ${file}: ${missing.join(', ')}\n`);
}

if (failures > 0) {
  console.error(`\n${failures} syntax/import check failure(s) across ${files.length} JavaScript modules.`);
  process.exit(1);
}
console.log(importsOnly ? `Import check passed (parser not executed) for ${files.length} JavaScript modules.` : `Syntax check passed for ${files.length} JavaScript modules.`);

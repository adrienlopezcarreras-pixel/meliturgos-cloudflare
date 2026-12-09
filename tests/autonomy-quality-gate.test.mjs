import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('npm run check rejects a module whose import does not resolve', async () => {
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'mel-check-'));
  for (const d of ['src/media', 'scripts', 'tests', 'browser-companion/chatgpt-collector']) await mkdir(join(dir, d), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ dependencies: { jsdom: '1' } }));
  await writeFile(join(dir, 'worker.js'), "import './src/ok.js';\n");
  await writeFile(join(dir, 'src/ok.js'), "import { readFile } from 'node:fs/promises';\nimport 'jsdom';\n// import x from 'not-real';\nexport const ok = () => import('./media/image.js');\n");
  await writeFile(join(dir, 'src/media/image.js'), "import { env } from '$fresh/runtime.ts';\nimport './missing.js';\nexport const a = env;\n");
  const script = new URL('../scripts/check-syntax.mjs', import.meta.url).pathname;
  const run = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Unresolved import in src\/media\/image\.js: \$fresh\/runtime\.ts, \.\/missing\.js/);
  assert.doesNotMatch(run.stderr, /src\/ok\.js/);
});

test('the cloud bridge uses one permanent ignore rule and never tracks generated evidence', async () => {
  const wf = await readFile(new URL('../.github/workflows/gen2-42-apply-ready-bridge.yml', import.meta.url), 'utf8');
  const ignore = await readFile(new URL('../.gitignore', import.meta.url), 'utf8');
  assert.match(wf, /function commandEvidence\(args\)/);
  assert.match(wf, /commandEvidence\(\['npm','run','check'\]\)/);
  assert.match(wf, /name:'syntax-and-imports'/);
  assert.match(wf, /error:r\.status===0\?'':r\.error/);
  assert.match(wf, /stderr:r\.status===0\?'':r\.stderr/);
  assert.match(wf, /Unresolved import/);
  assert.match(ignore, /^\/bridge-apply-result\.json$/m);
  assert.doesNotMatch(wf, /git\/info\/exclude/);
  const tracked = spawnSync('git', ['ls-files', '--error-unmatch', 'bridge-apply-result.json'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8',
  });
  assert.notEqual(tracked.status, 0, 'runtime evidence must not be a tracked source file');
});


test('combined syntax pass checks every selected file once including outside standard roots', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'mel-combined-syntax-'));
  try {
    for (const d of ['src','scripts','tests','browser-companion/chatgpt-collector','tools']) await mkdir(join(dir,d),{recursive:true});
    await writeFile(join(dir,'package.json'), '{}');
    await writeFile(join(dir,'worker.js'), 'void 0;');
    await writeFile(join(dir,'src','valid.js'), 'void 0;');
    await writeFile(join(dir,'tools','extra.mjs'), 'void 0;');
    const script = fileURLToPath(new URL('../scripts/check-syntax.mjs',import.meta.url));
    const run = (...args) => spawnSync(process.execPath,[script,...args],{cwd:dir,encoding:'utf8'});
    const ordinary = run();
    assert.equal(ordinary.status,0,ordinary.stderr);
    assert.match(ordinary.stdout,/passed for 2 JavaScript modules/);
    const combined = run('src/valid.js','tools/extra.mjs','tools/extra.mjs');
    assert.equal(combined.status,0,combined.stderr);
    assert.match(combined.stdout,/passed for 3 JavaScript modules/);
    await writeFile(join(dir,'tools','extra.mjs'),'const = ;');
    const bad = run('tools/extra.mjs');
    assert.notEqual(bad.status,0);
    assert.match(bad.stderr,/Syntax check failed: tools\/extra.mjs/);
    assert.notEqual(run('tools/missing.mjs').status,0);
    assert.notEqual(run('../outside.mjs').status,0);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

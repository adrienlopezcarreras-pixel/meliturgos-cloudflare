import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const pwsh = spawnSync('pwsh', ['-NoLogo','-NoProfile','-Command','$PSVersionTable.PSVersion.Major'], {encoding:'utf8'});
const skip = process.platform !== 'linux' || pwsh.status !== 0;
const script = fileURLToPath(new URL('../../scripts/max2-build-native-tokenizer-probe.ps1',import.meta.url));

test('probe build verifies fresh source commits before applying the compatibility patch', {skip}, t => {
 const dir = mkdtempSync(join(tmpdir(),'max2-probe-build-'));
 t.after(() => rmSync(dir,{recursive:true,force:true}));
 const bin = join(dir,'bin'), ollama = join(dir,'ollama'), llama = join(dir,'llama');
 for (const path of [bin,ollama,llama]) mkdirSync(path);
 const gitPath = execFileSync('which',['git'],{encoding:'utf8'}).trim();
 const git = (cwd,...args) => execFileSync(gitPath,args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const init = cwd => {
  git(cwd,'init','-b','main');
  git(cwd,'config','user.name','Probe fixture');
  git(cwd,'config','user.email','fixture@example.invalid');
  git(cwd,'config','commit.gpgsign','false');
 };
 init(llama);
 mkdirSync(join(llama,'include')); mkdirSync(join(llama,'ggml')); mkdirSync(join(llama,'ggml','include'));
 writeFileSync(join(llama,'include','llama.h'),'header\n');
 writeFileSync(join(llama,'ggml','include','ggml.h'),'header\n');
 writeFileSync(join(llama,'source.txt'),'before\n');
 git(llama,'add','.'); git(llama,'commit','-m','fixture');
 const llamaCommit = git(llama,'rev-parse','HEAD');
 git(llama,'tag','b-test');
 writeFileSync(join(llama,'source.txt'),'after\n');
 const patch = git(llama,'diff') + '\n';
 writeFileSync(join(llama,'source.txt'),'before\n');
 init(ollama);
 mkdirSync(join(ollama,'llama')); mkdirSync(join(ollama,'llama','compat')); mkdirSync(join(ollama,'llama','server'));
 writeFileSync(join(ollama,'LLAMA_CPP_VERSION'),'b-test\n');
 writeFileSync(join(ollama,'llama','compat','001-llama-cpp-hooks.patch'),patch);
 writeFileSync(join(ollama,'llama','server','CMakeLists.txt'),'fixture\n');
 git(ollama,'add','.'); git(ollama,'commit','-m','fixture');
 const ollamaCommit = git(ollama,'rev-parse','HEAD');
 git(ollama,'tag','v-test');
 writeFileSync(join(bin,'git'),`#!/bin/sh
if [ "$1" = clone ]; then
  case "$6" in
    https://github.com/ollama/ollama.git) repo="$MAX2_TEST_OLLAMA" ;;
    https://github.com/ggml-org/llama.cpp.git) repo="$MAX2_TEST_LLAMA" ;;
    *) exit 99 ;;
  esac
  "$MAX2_TEST_GIT" clone --depth 1 --branch "$5" "$repo" "$7" || exit $?
  if [ "$MAX2_TEST_DIRTY" = ollama ] && [ "$6" = https://github.com/ollama/ollama.git ]; then
    printf 'changed\\n' >> "$7/LLAMA_CPP_VERSION"
  fi
  if [ "$MAX2_TEST_DIRTY" = llama ] && [ "$6" = https://github.com/ggml-org/llama.cpp.git ]; then
    printf 'changed\\n' >> "$7/source.txt"
  fi
  exit 0
fi
exec "$MAX2_TEST_GIT" "$@"
`,{mode:0o755});
 writeFileSync(join(bin,'cmake'),'#!/bin/sh\nexit 0\n',{mode:0o755});
 writeFileSync(join(bin,'cl.exe'),'#!/bin/sh\n: > max2-native-tokenizer-probe.exe\nexit 0\n',{mode:0o755});
 const run = (name, args=[], extra={}) => spawnSync('pwsh',[
  '-NoLogo','-NoProfile','-File',script,'-OllamaTag','v-test',
  '-OutputDirectory',join(dir,name),...args,
 ],{encoding:'utf8',env:{...process.env,PATH:bin+':'+process.env.PATH,
  MAX2_TEST_GIT:gitPath,MAX2_TEST_OLLAMA:'file://'+ollama,MAX2_TEST_LLAMA:'file://'+llama,
  VisualStudioVersion:'17.0',...extra},timeout:30000});
 const pins = ['-ExpectedOllamaCommit',ollamaCommit,'-ExpectedLlamaCommit',llamaCommit];
 const expectError = (result, code) => {
  assert.notEqual(result.status,0);
  assert.match(result.stderr,new RegExp(code));
 };
 expectError(run('missing'), 'MAX2_PROBE_SOURCE_COMMITS_REQUIRED');
 mkdirSync(join(dir,'existing')); mkdirSync(join(dir,'existing','_source'));
 expectError(run('existing',pins), 'MAX2_PROBE_SOURCE_DIRECTORY_EXISTS');
 expectError(run('wrong-ollama',['-ExpectedOllamaCommit','a'.repeat(40),'-ExpectedLlamaCommit',llamaCommit]),
  'MAX2_PROBE_OLLAMA_COMMIT_MISMATCH');
 expectError(run('wrong-llama',['-ExpectedOllamaCommit',ollamaCommit,'-ExpectedLlamaCommit','b'.repeat(40)]),
  'MAX2_PROBE_LLAMA_COMMIT_MISMATCH');
 expectError(run('dirty',pins,{MAX2_TEST_DIRTY:'ollama'}),'MAX2_PROBE_OLLAMA_SOURCE_DIRTY');
 expectError(run('dirty-llama',pins,{MAX2_TEST_DIRTY:'llama'}),'MAX2_PROBE_LLAMA_SOURCE_DIRTY');
 const good = run('good',pins);
 assert.equal(good.status,0,good.stderr);
 const result = JSON.parse(good.stdout);
 assert.equal(result.ollamaCommit,ollamaCommit);
 assert.equal(result.llamaCppCommit,llamaCommit);
 assert.equal(result.abiQualified,false);
 assert.equal(result.vocabularyOnlyQualified,false);
});

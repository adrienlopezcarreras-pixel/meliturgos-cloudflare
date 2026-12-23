import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const compiler = spawnSync('g++',['--version'],{stdio:'ignore'});
const skip = process.platform === 'win32' || compiler.error || compiler.status !== 0
 ? 'requires g++ on a non-Windows host' : false;

test('native probe bounds input and tokenizer output before allocation', {skip}, async t => {
 const dir = await mkdtemp(join(tmpdir(),'max2-probe-input-'));
 t.after(() => rm(dir,{recursive:true,force:true}));
 await writeFile(join(dir,'llama.h'),`
#pragma once
#include <cstdint>
struct llama_model {};
struct llama_vocab {};
struct llama_model_params { bool vocab_only; int32_t n_gpu_layers; };
using llama_token = int32_t;
`);
 const exe=join(dir,'probe');
 const source=fileURLToPath(new URL('../../scripts/max2-native-tokenizer-probe.cpp',import.meta.url));
 const build=spawnSync('g++',['-std=c++17','-I',dir,source,'-ldl','-o',exe],{encoding:'utf8',timeout:30000});
 assert.equal(build.status,0,build.stderr);
 const run=input=>spawnSync(exe,[join(dir,'missing-library'),join(dir,'model')],{
  input,encoding:'buffer',timeout:30000,maxBuffer:1024*1024,
 });
 assert.equal(run(Buffer.from('é\n')).status,5);
 assert.equal(run(Buffer.alloc(0)).status,5);
 assert.equal(run(Buffer.from([0xc3,0x28])).status,2);
 assert.equal(run(Buffer.alloc(16777216,0x61)).status,5);
 assert.equal(run(Buffer.alloc(16777217,0x61)).status,2);

 await writeFile(join(dir,'fake.cpp'),`
#include "llama.h"
static llama_model model;
static llama_vocab vocab;
extern "C" {
void llama_backend_init() {}
llama_model_params llama_model_default_params() { return {false, 1}; }
llama_model *llama_model_load_from_file(const char *, llama_model_params p) {
 return p.vocab_only && p.n_gpu_layers == 0 ? &model : nullptr;
}
const llama_vocab *llama_model_get_vocab(const llama_model *) { return &vocab; }
void llama_model_free(llama_model *) {}
int32_t llama_tokenize(const llama_vocab *, const char *input, int32_t size,
                       llama_token *tokens, int32_t, bool special, bool) {
 if (!tokens) {
  if (size && input[0] == 'X' && special) return -1048577;
  if (size && input[0] == 'Y' && !special) return -2147483647;
  if (size && input[0] == 'Z' && special) return 1048577;
  if (size && input[0] == 'B' && special) return -1048576;
  return -1;
 }
 if (size && input[0] == 'B' && special) {
  for (int32_t i = 0; i < 1048576; ++i) tokens[i] = 42;
  return 1048576;
 }
 tokens[0] = 42;
 return 1;
}
}`);
 const library=join(dir,'fake.so');
 const shared=spawnSync('g++',['-std=c++17','-shared','-fPIC','-I',dir,join(dir,'fake.cpp'),'-o',library],{
  encoding:'utf8',timeout:30000,
 });
 assert.equal(shared.status,0,shared.stderr);
 const runFake=input=>spawnSync(exe,[library,join(dir,'model')],{
  input,encoding:'utf8',timeout:30000,maxBuffer:5*1024*1024,
 });
 assert.equal(runFake('X').status,4);
 assert.equal(runFake('Y').status,4);
 assert.equal(runFake('Z').status,4);
 const boundary=runFake('B');
 assert.equal(boundary.status,0,boundary.stderr);
 assert.equal(JSON.parse(boundary.stdout).special.tokenCount,1048576);
 const valid=runFake('ok');
 assert.equal(valid.status,0,valid.stderr);
 assert.deepEqual(JSON.parse(valid.stdout),{
  special:{tokenCount:1,tokenIds:[42]},plain:{tokenCount:1,tokenIds:[42]},utf8:true,
 });
});

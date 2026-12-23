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

test('native probe bounds stdin and validates UTF-8 before loading a library', {skip}, async t => {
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
});

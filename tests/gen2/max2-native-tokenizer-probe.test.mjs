import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('native tokenizer probe is pinned to Ollama b13494 and reads binary UTF-8 stdin',async()=>{
 const cpp=await readFile(new URL('../../scripts/max2-native-tokenizer-probe.cpp',import.meta.url),'utf8');
 assert.match(cpp,/vocab_only\s*=\s*true/);
 assert.match(cpp,/n_gpu_layers\s*=\s*0/);
 assert.match(cpp,/llama_model_get_vocab/);
 assert.match(cpp,/llama_tokenize/);
 assert.match(cpp,/valid_utf8/);
 assert.match(cpp,/O_BINARY|stdin/);
 assert.match(cpp,/LoadLibraryA|dlopen/);
 assert.doesNotMatch(cpp,/llama_model_init_from_user/);
 const build=await readFile(new URL('../../scripts/max2-build-native-tokenizer-probe.ps1',import.meta.url),'utf8');
 assert.match(build,/v0\.40\.25/);
 assert.match(build,/LLAMA_CPP_VERSION/);
 assert.match(build,/001-llama-cpp-hooks\.patch/);
 assert.match(build,/MAX2_PROBE_SOURCE_COMMITS_REQUIRED/);
 assert.match(build,/MAX2_PROBE_SOURCE_DIRECTORY_EXISTS/);
 assert.match(build,/MAX2_PROBE_OLLAMA_COMMIT_MISMATCH/);
 assert.match(build,/MAX2_PROBE_LLAMA_COMMIT_MISMATCH/);
 assert.match(build,/MAX2_PROBE_OLLAMA_SOURCE_DIRTY/);
 assert.match(build,/MAX2_PROBE_LLAMA_SOURCE_DIRTY/);
 assert.match(build,/abiQualified=\$false/);
 assert.match(build,/vocabularyOnlyQualified=\$false/);
});

test('workflow compiles the pinned probe on Windows without claiming runtime qualification',async()=>{
 const workflow=await readFile(new URL('../../.github/workflows/max2-native-tokenizer-probe.yml',import.meta.url),'utf8');
 assert.match(workflow,/windows-latest/);
 assert.match(workflow,/v0\.40\.25/);
 assert.match(workflow,/max2-build-native-tokenizer-probe\.ps1/);
 assert.match(workflow,/max2-native-tokenizer-probe\.test\.mjs/);
 assert.match(workflow,/-ExpectedOllamaCommit 8a71c43b48a2f3adc89651b62d0ee95060f08cea/);
 assert.match(workflow,/-ExpectedLlamaCommit 22089e2be17c78565b3a63f3d3a2285ff008f83e/);
});

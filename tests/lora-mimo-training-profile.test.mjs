import test from 'node:test';
import assert from 'node:assert/strict';
import { runLoraTrainingHeartbeat } from '../src/learning/lora-training-heartbeat.js';

const baseEnv = {
  MEL_GITHUB_TOKEN: 'token-for-test',
  MEL_GITHUB_REPOSITORY: 'owner/repo',
  MEL_GITHUB_BRANCH: 'candidate/mel-clean-autonomy',
  MEL_LORA_KAGGLE_WORKFLOW: 'lora-kaggle-free-gpu.yml',
  MEL_LORA_CONTINUOUS_TRAINING: 'true',
};

test('MiMo selection never dispatches, reads or resumes an incompatible legacy Kaggle chain', async () => {
  for (const manualSingleCycle of [false, true]) {
    const result = await runLoraTrainingHeartbeat({...baseEnv, MEL_LORA_TRAINING_PROFILE:'mimo',
      DB:{prepare(){ throw new Error('lease forbidden for non-dispatching profile'); }}}, {
      manualSingleCycle, force:true,
      fetchImpl: async () => { throw new Error('legacy fetch forbidden'); },
      engine: { benchmarks: async () => { throw new Error('legacy evidence forbidden'); } },
    });
    assert.equal(result.status, 'MIMO_LOCAL_TRAINING_REQUIRED');
    assert.equal(result.runtime_model, 'mimo-v2.6:9b-q4_K_M');
    assert.equal(result.dispatched, false);
  }
  const bad = await runLoraTrainingHeartbeat({...baseEnv, MEL_LORA_TRAINING_PROFILE:'wrong'}, {
    force:true, fetchImpl:async () => { throw new Error('fetch forbidden'); },
  });
  assert.equal(bad.status, 'LORA_TRAINING_PROFILE_UNSUPPORTED');
  assert.equal(bad.dispatched, false);
});

test('MiMo selection preserves pause and preview gates before any request', async () => {
  const env = {...baseEnv, MEL_LORA_TRAINING_PROFILE:'mimo'};
  assert.equal((await runLoraTrainingHeartbeat({...env,MEL_LORA_CONTINUOUS_TRAINING:'false'})).status,'DISABLED');
  assert.equal((await runLoraTrainingHeartbeat({...env,MEL_RUNTIME_ENV:'preview'}, {manualSingleCycle:true})).status,'SKIPPED_PREVIEW');
});

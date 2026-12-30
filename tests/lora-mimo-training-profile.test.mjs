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

import professor from '../src/professor-live-learning-entry.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

function experimentalRequest(track, mode, authenticated = true) {
  return new Request('https://fixture.invalid/api/learning/lora/experimental/train', {method:'POST', headers:{'content-type':'application/json', ...(authenticated ? {authorization:'Basic '+btoa('fixture:fixture-only')} : {})},body:JSON.stringify({track,mode})});
}
const routeEnv = {...baseEnv, MELITURGOS_USER:'fixture', MELITURGOS_PASSWORD:'fixture-only', MEL_QWEN_KAGGLE_DATASET_SLUG:'fixture/dataset'};

test('experimental legacy dispatch is refused for MiMo or unknown profile before DB/network, including manual GPU', async () => {
  const originalFetch=globalThis.fetch; let fetches=0, writes=0;
  globalThis.fetch=async()=>{fetches++;throw Error('network forbidden');};
  try {
    for (const [profile,status] of [['mimo','MIMO_LOCAL_TRAINING_REQUIRED'],['unknown','LORA_TRAINING_PROFILE_UNSUPPORTED']]) {
      for (const [track,mode] of [['qwen3','gpu'],['qwen3','preflight'],['abliteration','preflight']]) {
        const response=await professor.fetch(experimentalRequest(track,mode),{...routeEnv,MEL_LORA_TRAINING_PROFILE:profile,DB:{prepare(){writes++;throw Error('DB forbidden');}}},{});
        const data=await response.json();
        assert.equal(response.status,409);assert.equal(data.ok,false);assert.equal(data.dispatched,false);assert.equal(data.code,status);
      }
    }
    const unauth=await professor.fetch(experimentalRequest('qwen3','gpu',false),{...routeEnv,MEL_LORA_TRAINING_PROFILE:'mimo'},{});
    assert.equal(unauth.status,401);assert.equal(fetches,0);assert.equal(writes,0);
  } finally { globalThis.fetch=originalFetch; }
});

test('legacy profile preserves existing authenticated experimental dispatch and lease using fixture network', async () => {
  const originalFetch=globalThis.fetch;let calls=[];const DB=sqliteD1({maintenanceFence:true});
  globalThis.fetch=async(url,options)=>{const u=new URL(String(url));assert.equal(u.hostname,'api.github.com');calls.push(options.method);return options.method==='GET'?Response.json({workflow_runs:[]}):new Response(null,{status:204});};
  try {
    const response=await professor.fetch(experimentalRequest('qwen3','gpu'),{...routeEnv,MEL_LORA_TRAINING_PROFILE:'legacy-kaggle',DB},{});
    const data=await response.json();assert.equal(response.status,200);assert.equal(data.status,'QWEN_KAGGLE_GPU_DISPATCH_ACCEPTED');assert.equal(data.dispatched,true);assert.deepEqual(calls,['GET','POST']);
  } finally {globalThis.fetch=originalFetch;DB.close();}
});

test('authenticated MiMo status and legacy preparation/benchmark refusal are local, without network or D1',async()=>{
  const previousFetch=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{calls++;throw Error('network forbidden');};
  try{
    for(const profile of ['mimo','wrong']){
      const code=profile==='mimo'?'MIMO_LOCAL_TRAINING_REQUIRED':'LORA_TRAINING_PROFILE_UNSUPPORTED';
      const env={...routeEnv,MEL_LORA_TRAINING_PROFILE:profile,DB:{prepare(){calls++;throw Error('D1 forbidden');}},
        AI:{run(){calls++;throw Error('AI forbidden');}}};
      const auth={authorization:'Basic '+btoa('fixture:fixture-only'),'content-type':'application/json'};
      const status=await professor.fetch(new Request('https://fixture.invalid/api/learning/lora/free-status',{headers:auth}),env,{});
      assert.equal(status.status,200);const data=await status.json();
      assert.equal(data.training_profile.status,code);assert.equal(data.training_profile.legacy_actions_allowed,false);
      assert.equal(data.training_profile.qualification_status,'UNPROVEN');
      for(const field of ['bundle','workflow','checkpoint','learning','verified_training_trace'])assert.equal(Object.hasOwn(data,field),false);
      for(const route of ['prepare','benchmark']){
        const path='https://fixture.invalid/api/learning/lora/'+route;
        const denied=await professor.fetch(new Request(path,{method:'POST',headers:auth,body:JSON.stringify({activate:true})}),env,{});
        assert.equal(denied.status,409);const response=await denied.json();
        assert.equal(response.code,code);assert.equal(response.dispatched,false);assert.equal(response.ok,false);
        const unauth=await professor.fetch(new Request(path,{method:'POST',body:'{}'}),env,{});
        assert.equal(unauth.status,401);
      }
      assert.equal((await professor.fetch(new Request('https://fixture.invalid/api/learning/lora/free-status'),env,{})).status,401);
      assert.equal(calls,0);
    }
  }finally{globalThis.fetch=previousFetch;}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('AI SOV auto-close is OIDC-scoped, follows live deployed SHA and never depends on the owner PC', async()=>{
  const source=await readFile(new URL('../../.github/workflows/mel-sov-ai-auto-close.yml',import.meta.url),'utf8');
  assert.ok(source.includes("cron: '11 * * * *'"));
  assert.ok(source.includes('push:'));
  assert.ok(source.includes('- main'));
  assert.ok(source.includes("- 'src/portability/**'"));
  assert.ok(source.includes("- 'src/evolution/release-launch-bootstrap.js'"));
  assert.ok(source.includes('id-token: write'));
  assert.ok(source.includes('ACTIONS_ID_TOKEN_REQUEST_TOKEN'));
  assert.ok(source.includes('audience=meliturgos-worker'));
  assert.ok(source.includes('x-mel-github-oidc'));
  assert.equal(source.includes('x-mel-parallel-proof'),false);
  assert.equal(source.includes('PROOF_KEY_B64'),false);
  assert.equal(source.includes('MEL_BACKUP_ENCRYPTION_KEY_B64'),false);
  assert.ok(source.includes("const sha=String(d?.deployed_sha||'').toLowerCase()"));
  assert.ok(source.includes('SOV_DEPLOYED_SHA_INVALID'));
  assert.ok(source.includes('release_transition_active'));
  assert.ok(source.includes('MEL_SOV_AI_SUPERSEDED_BY_ACTIVE_RELEASE'));
  assert.ok(source.includes('MEL_SOV_AI_WAITING_FOR_OIDC_PRODUCTION_DEPLOYMENT'));
  assert.ok(source.includes('refresh=ai'));
  assert.equal(source.includes('refresh=ai_local'),false);
  assert.ok(source.includes('MEL_SOV_AI_ALWAYS_ON_PREVALIDATED'));
  assert.ok(source.includes('MEL_SOV_AI_ALWAYS_ON_NOT_READY'));
  assert.ok(source.includes('MEL_SOV_AI_ALWAYS_ON_ALTERNATIVE_REQUIRED'));
  assert.ok(source.includes('MEL_SOV_AI_LOCAL_OPTIONAL_NOT_AUTO_STARTED'));
  assert.ok(source.includes('MEL_SOV_01_DONE_VERIFIED_ELIGIBLE'));
  assert.ok(source.includes('ready_layer_count===10'));
  assert.ok(source.includes('layer_count===10'));
  assert.ok(source.includes('ai_low_refusal_ready===true'));
  assert.ok(source.includes("AI_LOW_REFUSAL_READY='+(d?.ai_low_refusal_ready===true?'1':'0')"));
  assert.ok(source.includes('MEL_SOV_AI_ALWAYS_ON_LOW_REFUSAL_ALREADY_READY'));
  assert.ok(source.includes('exit 47'));
  assert.ok(source.includes('MEL_SOV_AI_FINAL_GATE_NOT_CLOSED'));
  assert.ok(source.includes('exit 45'));
  assert.ok(source.includes('MEL_SOV_AI_CLOSED_10_OF_10'));
  assert.equal(source.includes('OLLAMA_BOOTSTRAP_PROCESS_EXITED'),false);
  assert.equal(source.includes('COMPANION_ENGINE_UPDATE_REQUIRED'),false);
  assert.equal(source.includes('MEL_SOV_AI_BOOTSTRAP_WAIT'),false);
  assert.equal(source.includes('MEL_SOV_AI_WAITING_FOR_COMPANION'),false);
  assert.equal(source.includes('refresh=source_control'),false);
  assert.equal(source.includes('refresh=infrastructure'),false);
  assert.equal(source.includes('refresh=backup_restore'),false);
});


// Run only each embedded response checker with a fake filesystem and fake process.
// Neither the workflow shell, GitHub authentication nor a Worker is invoked.
const workflow=await readFile(new URL('../../.github/workflows/mel-sov-ai-auto-close.yml',import.meta.url),'utf8');
function runBlock(marker,body,env={}) {
  const block=workflow.split(marker)[1]?.split("<<'NODE'\n")[1]?.split('\n          NODE')[0];
  assert.ok(block,'Missing checker '+marker);
  const readFileSync=()=>typeof body==='string'?body:JSON.stringify(body);
  const mockRequire=name=>{assert.equal(name,'fs');return {readFileSync}};
  let code=0;
  let output='';
  const processDouble={env,exit:n=>{code=n},stdout:{write:s=>{output+=s}}};
  new Function('require','process',block)(mockRequire,processDouble);
  return {code,output};
}
const sha='a'.repeat(40);
const safety={ok:true,phase:'sovereignty-proof',deployed_sha:sha,secret_values_exposed:false,autonomy_started:false,owner_launch_required:true};
const complete={...safety,status:'MEL_SOV_01_DONE_VERIFIED_ELIGIBLE',done_verified_eligible:true,
  fully_covered:true,architecture_fully_sovereign:true,ai_low_refusal_ready:true,ready_layer_count:10,layer_count:10};
const incomplete={...safety,status:'MEL_SOV_01_INCOMPLETE',done_verified_eligible:false,ai_low_refusal_ready:false};

test('incomplete authenticated sovereignty proof permits only scoped repair, not final certification',()=>{
  const check=(http,body)=>runBlock('valid_incomplete_proof() {',body,{BEFORE_CODE:String(http)}).code===0;
  assert.equal(check(409,incomplete),true);
  assert.equal(check(409,'broken JSON'),false);
  for(const [http,change] of [[401,{}],[503,{}],[200,{}],[409,{ok:false}],[409,{status:'OTHER'}],
    [409,{phase:'identity'}],[409,{done_verified_eligible:true}],[409,{deployed_sha:'bad'}],
    [409,{secret_values_exposed:true}],[409,{autonomy_started:true}],[409,{owner_launch_required:false}],
    [409,{ai_low_refusal_ready:undefined}]]) assert.equal(check(http,{...incomplete,...change}),false);
  assert.match(workflow,/elif ! valid_incomplete_proof; then/);
});

test('both 200 gates require actual complete proof and the final one is bound to the initial live SHA',()=>{
  const check=(body,expected='',http='200')=>runBlock('complete_proof() {',body,{HTTP_CODE:http,EXPECTED_SHA:expected}).code===0;
  for(const expected of ['',sha]){
    assert.equal(check(complete,expected),true);
    assert.equal(check(incomplete,expected),false);
    assert.equal(check('bad JSON',expected),false);
    assert.equal(check(complete,expected,'409'),false);
    for(const key of Object.keys(complete)) assert.equal(check({...complete,[key]:undefined},expected),false,'missing '+key);
    for(const change of [{ok:false},{status:'MEL_SOV_01_INCOMPLETE'},{phase:'identity'},{done_verified_eligible:false},
      {ready_layer_count:9},{layer_count:'10'},{fully_covered:false},{architecture_fully_sovereign:false},
      {ai_low_refusal_ready:false},{secret_values_exposed:true},{autonomy_started:true},{owner_launch_required:false},
      {deployed_sha:'bad'},{deployed_sha:[sha]}]) assert.equal(check({...complete,...change},expected),false);
  }
  assert.equal(check(complete,'b'.repeat(40)),false);
  assert.match(workflow,/if \[ "\$BEFORE_CODE" = "200" \]; then\s+if ! complete_proof sov-before\.json "\$BEFORE_CODE"; then\s+echo [^\n]+\s+exit 46/);
  assert.match(workflow,/if ! complete_proof sov-final\.json "\$FINAL_CODE" "\$TARGET_SHA"; then\s+echo [^\n]+\s+exit 45/);
});

test('AI refresh must prove the correct target, SHA and non-skipped verification with no activation',()=>{
  const response={...safety,status:'MEL_SOV_01_REFRESH_STEP_VERIFIED',refresh_target:'ai',
    refresh:{ok:true,verified:true,skipped:false,prevalidated:1}};
  const check=body=>runBlock('if [ "$CONFIGURED_AI_CODE" = "200" ]; then',body,{TARGET_SHA:sha});
  assert.doesNotThrow(()=>check(response));
  for (const change of [{phase:'other'},{deployed_sha:'b'.repeat(40)},{autonomy_started:true},{owner_launch_required:false},
      {secret_values_exposed:true},{ok:false},{refresh_target:'ai_local'},{refresh:null},
      ...[{ok:false},{skipped:true},{verified:false},{prevalidated:0},{prevalidated:'1'}].map(row=>({refresh:{...response.refresh,...row}}))]){
    assert.throws(()=>check({...response,...change}),/AI_CONFIGURED_REFRESH_/);
  }
  assert.throws(()=>check('broken SECRET'),/^Error: AI_CONFIGURED_REFRESH_NOT_VERIFIED$/);
});

test('failure diagnostics prioritize concrete blocked results and only emit predefined codes',()=>{
  const reason=body=>runBlock('reason_from() {',body).output;
  const blocked=(...rows)=>({refresh:{status:'AI_SOVEREIGNTY_BLOCKED',results:rows.map(row=>({status:'BLOCKED',...row}))}});
  for(const code of ['CREDENTIAL_REQUIRED','ZERO_COST_PROOF_REQUIRED','ADAPTER_NOT_AVAILABLE','AI_LIVE_PROOF_FAILED',
    'AI_CANDIDATE_ID_INVALID','AI_CANDIDATE_ID_DUPLICATE','AI_CANDIDATE_MISMATCH','SKIPPED_COST_NOT_VERIFIED_ZERO',
    'INVALID_DESCRIPTOR','LIVE_SMOKE_FAILED','UNEXPECTED_RESPONSE','HTTP_CHAT_PROVIDER_ERROR','HTTP_CHAT_EMPTY_RESPONSE',
    'AI_PROOF_SHA_MISMATCH','LOCAL_ONLY_CLOUD_INFERENCE_DENIED']){
    assert.equal(reason(blocked({reason:code})),code);
    assert.equal(reason(blocked({validation_status:code})),code);
  }
  assert.equal(reason(blocked({code:'HTTP_CHAT_PROVIDER_ERROR',reason:'AI_LIVE_PROOF_FAILED'},
    {code:'HTTP_CHAT_PROVIDER_ERROR'},{reason:'ZERO_COST_PROOF_REQUIRED'})),'HTTP_CHAT_PROVIDER_ERROR,ZERO_COST_PROOF_REQUIRED');
  assert.equal(reason(blocked({code:'PRIVATE',reason:'CREDENTIAL_REQUIRED'})),'CREDENTIAL_REQUIRED');
  assert.equal(reason(blocked({status:'PREVALIDATED',reason:'CREDENTIAL_REQUIRED'})),'AI_SOVEREIGNTY_BLOCKED');
  assert.equal(reason({refresh:{status:'AI_SOVEREIGNTY_BLOCKED',verification_reason:'AI_PROOF_SHA_MISMATCH'}}),'AI_PROOF_SHA_MISMATCH');
  assert.equal(reason({code:'BOOTSTRAP_AUTH_REQUIRED'}),'BOOTSTRAP_AUTH_REQUIRED');
  for(const body of ['SECRET not JSON',{code:'MEL_UNKNOWN_SECRET'},{refresh:{reason:'CREDENTIAL_REQUIRED\n::warning::PRIVATE'}},
    {refresh:{results:[{status:'BLOCKED',reason:'very-private',id:'SECRET'}]}},null]) assert.equal(reason(body),'UNKNOWN');
  assert.doesNotMatch(workflow,/\bcat\s+sov-|status:d\?\.status\|\|d\?\.code|console\.log\('SOV_STATUS=/);
});

test('SOV layer diagnostics emit fixed names only on the matching revision',()=>{
  const report={...incomplete,layers:{runtime:{ready:false},private_value:{ready:false}},
    uncovered_layers:['database','private_value'],blocked_layers:['storage']};
  const marker='FILE=sov-final.json EXPECTED=';
  assert.equal(runBlock(marker,report,{EXPECTED:sha}).output.trim(),'MEL_SOV_MISSING_LAYERS=runtime,storage,database');
  assert.equal(runBlock(marker,report,{EXPECTED:'other'}).output,'');
  assert.equal(runBlock(marker,{...report,secret_values_exposed:true},{EXPECTED:sha}).output,'');
});

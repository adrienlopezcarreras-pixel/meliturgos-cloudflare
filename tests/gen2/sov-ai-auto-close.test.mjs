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
  assert.ok(source.includes('ready_layer_count||0)===10'));
  assert.ok(source.includes('layer_count||0)===10'));
  assert.ok(source.includes('ai_low_refusal_ready===true'));
  assert.ok(source.includes("AI_LOW_REFUSAL_READY='+(d?.ai_low_refusal_ready===true?'1':'0')"));
  assert.ok(source.includes('MEL_SOV_AI_ALWAYS_ON_LOW_REFUSAL_ALREADY_READY'));
  assert.ok(source.includes('exit 47'));
  assert.ok(source.includes('MEL_SOV_AI_FINAL_GATE_NOT_CLOSED'));
  assert.ok(source.includes('process.exit(45)'));
  assert.ok(source.includes('MEL_SOV_AI_CLOSED_10_OF_10'));
  assert.equal(source.includes('OLLAMA_BOOTSTRAP_PROCESS_EXITED'),false);
  assert.equal(source.includes('COMPANION_ENGINE_UPDATE_REQUIRED'),false);
  assert.equal(source.includes('MEL_SOV_AI_BOOTSTRAP_WAIT'),false);
  assert.equal(source.includes('MEL_SOV_AI_WAITING_FOR_COMPANION'),false);
  assert.equal(source.includes('refresh=source_control'),false);
  assert.equal(source.includes('refresh=infrastructure'),false);
  assert.equal(source.includes('refresh=backup_restore'),false);
});


test('incomplete authenticated sovereignty proof permits only scoped repair, not final certification', async()=>{
  const source=await readFile(new URL('../../.github/workflows/mel-sov-ai-auto-close.yml',import.meta.url),'utf8');
  const code=source.split("valid_incomplete_proof() {")[1].split("\n          NODE")[0].split("<<'NODE'\n")[1];
  const check=(http,body)=>{let result;new Function('require','process',code)(()=>body,{env:{BEFORE_CODE:String(http)},exit:n=>{result=n}});return result===0};
  const proof={ok:true,status:'MEL_SOV_01_INCOMPLETE',phase:'sovereignty-proof',done_verified_eligible:false,deployed_sha:'a'.repeat(40),secret_values_exposed:false,autonomy_started:false};
  assert.equal(check(409,proof),true);
  for(const [http,change] of [[401,{}],[503,{}],[409,{ok:false}],[409,{status:'OTHER'}],[409,{phase:'identity'}],[409,{done_verified_eligible:true}],[409,{deployed_sha:'bad'}],[409,{secret_values_exposed:true}],[409,{autonomy_started:true}]]) assert.equal(check(http,{...proof,...change}),false);
  assert.match(source,/if \[ "\$BEFORE_CODE" != "200" \] && ! valid_incomplete_proof; then/);
  assert.match(source,/Number\(process.env.FINAL_CODE\)===200/);
});

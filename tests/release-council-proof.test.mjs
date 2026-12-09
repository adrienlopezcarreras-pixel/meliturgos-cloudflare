import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateCouncilReleaseProof, classifyCouncilHttpFailure } from '../scripts/check-release-council-proof.mjs';

const crit = (provider, model) => ({
  identity: provider + '::' + model,
  provenance: { provider, model },
  cost: { allowed: true, policy: 'MEL_ZERO_EURO_V1' },
});
const valid = () => ({
  ok: true, capability: 'model.council', result: {
    status: 'COMPLETE',
    critiques: [crit('workers-ai', 'm1'), crit('workers-ai', 'm2')],
    independent_response_count: 2, unique_model_count: 2, provider_failure_count: 0,
    synthesis: { status: 'COMPLETE', text: 'A real synthesis' },
  },
});

test('release accepts two actual independent zero-euro critiques and synthesis', () => {
  const result = evaluateCouncilReleaseProof(valid());
  assert.equal(result.ok, true);
  assert.equal(result.code, 'MEL_COUNCIL_02_VERIFIED');
  assert.equal(result.summary.independently_identified_pairs, 2);
});
test('single critique blocks publication and prints safe failure diagnostics', () => {
  const v = valid();
  v.result.critiques = [crit('workers-ai', 'm1')];
  v.result.independent_response_count = 1;
  v.result.failures = [
    { code: 'PROVIDER_TIMEOUT', message: 'authorization: private-token-abcdef' },
    { code: 'credentials private-token-abcdef' },
  ];
  const result = evaluateCouncilReleaseProof(v);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'MEL_COUNCIL_02_INDEPENDENT_CRITIQUES_MISSING');
  assert.deepEqual(result.summary.failure_codes, ['PROVIDER_TIMEOUT', 'PROVIDER_FAILURE_REDACTED']);
  assert.doesNotMatch(JSON.stringify(result), /private-token-abcdef/);
});
test('Council failure identifies only public model IDs and bounded error codes', () => {
  const v = valid();
  v.result.critiques = [crit('workers-ai', '@cf/meta/llama-3.3-70b-instruct-fp8-fast')];
  v.result.independent_response_count = 1;
  v.result.failures = [
    { identity: 'workers-ai::@cf/google/gemma-4-26b-a4b-it', code: 'EMPTY_WORKERS_AI_RESPONSE', message: 'secret-token-abc' },
    { identity: 'workers-ai::@cf/nvidia/nemotron-3-120b-a12b', code: 'PROVIDER_FAILED' },
    { identity: 'provider\\secret-token-abc', code: 'auth secret-token-abc' },
  ];
  const proof = evaluateCouncilReleaseProof(v);
  assert.equal(proof.code, 'MEL_COUNCIL_02_INDEPENDENT_CRITIQUES_MISSING');
  assert.deepEqual(proof.summary.failed_provider_models, [
    { identity: 'workers-ai::@cf/google/gemma-4-26b-a4b-it', code: 'EMPTY_WORKERS_AI_RESPONSE' },
    { identity: 'workers-ai::@cf/nvidia/nemotron-3-120b-a12b', code: 'PROVIDER_FAILED' },
    { identity: 'MODEL_ID_REDACTED', code: 'PROVIDER_FAILURE_REDACTED' },
  ]);
  assert.deepEqual(proof.summary.successful_provider_models, ['workers-ai::@cf/meta/llama-3.3-70b-instruct-fp8-fast']);
  assert.doesNotMatch(JSON.stringify(proof), /secret-token-abc/);
});

test('two fabricated copies of the same provider-model cannot fake independence', () => {
  const v = valid();
  v.result.critiques = [crit('workers-ai', 'm1'), crit('workers-ai', 'm1')];
  assert.equal(evaluateCouncilReleaseProof(v).code, 'MEL_COUNCIL_02_UNIQUENESS_FAILED');
});
test('Council status and provenance must be coherent across all consumers', () => {
  const partial = valid(); partial.result.status = 'DEGRADED_SINGLE_MODEL';
  assert.equal(evaluateCouncilReleaseProof(partial).code, 'MEL_COUNCIL_02_STATUS_NOT_COMPLETE');
  const contradictoryIdentity = valid();
  contradictoryIdentity.result.critiques[1].identity = 'workers-ai::other';
  assert.equal(evaluateCouncilReleaseProof(contradictoryIdentity).code, 'MEL_COUNCIL_02_IDENTITY_PROVENANCE_MISMATCH');
  const inflatedCount = valid(); inflatedCount.result.independent_response_count = 3;
  assert.equal(evaluateCouncilReleaseProof(inflatedCount).code, 'MEL_COUNCIL_02_UNIQUENESS_FAILED');
});

test('synthesis, provenance and zero-euro proof each remain hard gates', () => {
  const v = valid(); v.result.synthesis.text = '';
  assert.equal(evaluateCouncilReleaseProof(v).code, 'MEL_COUNCIL_02_SYNTHESIS_FAILED');
  const p = valid(); delete p.result.critiques[0].provenance.model;
  assert.equal(evaluateCouncilReleaseProof(p).code, 'MEL_COUNCIL_02_PROVENANCE_MISSING');
  const c = valid(); c.result.critiques[0].cost.allowed = false;
  assert.equal(evaluateCouncilReleaseProof(c).code, 'MEL_COUNCIL_02_ZERO_COST_PROOF_FAILED');
});
test('release still calls the strict verifier instead of accepting degraded Council', () => {
  const canonical = readFileSync('.github/workflows/deploy-cloudflare-release.yml', 'utf8');
  const script = readFileSync('scripts/release-autonomy-deep-proof.sh', 'utf8');
  const entry = '          bash scripts/release-autonomy-deep-proof.sh';
  assert.ok(canonical.includes(entry), 'release must invoke deep-proof script');
  const wf = canonical.replace(entry, script.split('\n').map(line => '          ' + line).join('\n'));
  assert.match(wf, /node scripts\/check-release-council-proof\.mjs production-mel-council-02\.json/);
  assert.match(wf, /MEL_RELEASE_DEEP_AI_PROOFS_PAUSED/);
});

test('HTTP failure emits only a fixed Council diagnostic code and never verifies', () => {
  for (const code of ['COUNCIL_NO_ELIGIBLE_PROVIDER', 'COUNCIL_ALL_PROVIDERS_FAILED', 'COUNCIL_SYNTHESIS_FAILED', 'AI_BINDING_MISSING', 'CAPABILITY_UNAVAILABLE']) {
    assert.deepEqual(classifyCouncilHttpFailure({ error: { code, message: 'secret-token-abc' } }), {
      ok: false, code: 'MEL_COUNCIL_02_HTTP_FAILURE', diagnostic_code: code,
    });
  }
  for (const body of [null, {}, { code: 'PRIVATE_TOKEN_ABC' }, { error: 'secret-token-abc' }, valid()]) {
    const diagnostic = classifyCouncilHttpFailure(body);
    assert.equal(diagnostic.ok, false);
    assert.equal(diagnostic.diagnostic_code, 'UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(diagnostic), /secret-token-abc|PRIVATE_TOKEN_ABC|A real synthesis/);
  }
});

test('Council HTTP details carry only fixed internal codes, never raw providers or uppercase secrets',async()=>{
 const {councilHttpFailureDetails}=await import('../src/models/model-council-evidence.js');
 const error={code:'COUNCIL_ALL_PROVIDERS_FAILED',failures:[
  {code:'PROVIDER_TIMEOUT',identity:'private-model',message:'private-prompt'},
  {code:'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED'},
  {code:'PRIVATE_TOKEN_ABC123'},
 ],rejections:[{code:'ZERO_EURO_AUTHORIZATION_REQUIRED'}]};
 const details=councilHttpFailureDetails(error);
 assert.deepEqual(details,{failure_codes:['PROVIDER_TIMEOUT','WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED','PROVIDER_FAILURE_REDACTED'],rejection_codes:['ZERO_EURO_AUTHORIZATION_REQUIRED']});
 assert.doesNotMatch(JSON.stringify(details),/PRIVATE_TOKEN|private-model|private-prompt/);
 const proof=classifyCouncilHttpFailure({code:error.code,...details});
 assert.equal(proof.ok,false);assert.equal(proof.diagnostic_code,error.code);
 assert.deepEqual(proof.failure_codes,details.failure_codes);assert.deepEqual(proof.rejection_codes,details.rejection_codes);
 const forged=classifyCouncilHttpFailure({code:error.code,failure_codes:['UNREVIEWED_SECRET','PROVIDER_TIMEOUT',...Array(20).fill('PROVIDER_FAILED')],rejection_codes:[{}]});
 assert.equal(forged.failure_codes.length,8);assert.equal(forged.failure_codes[0],'PROVIDER_FAILURE_REDACTED');
 assert.deepEqual(forged.rejection_codes,['PROVIDER_FAILURE_REDACTED']);
 assert.doesNotMatch(JSON.stringify(forged),/UNREVIEWED_SECRET/);
 assert.deepEqual(councilHttpFailureDetails({...error,code:'OTHER_ERROR'}),{});
 assert.equal(classifyCouncilHttpFailure({code:'OTHER_ERROR',failure_codes:['PROVIDER_TIMEOUT']}).failure_codes,undefined);
 const synthesis=councilHttpFailureDetails({code:'COUNCIL_SYNTHESIS_FAILED',diagnostic_codes:['COUNCIL_EMPTY_SYNTHESIS','PRIVATE_TOKEN_ABC123']});
 assert.deepEqual(synthesis.diagnostic_codes,['COUNCIL_EMPTY_SYNTHESIS','PROVIDER_FAILURE_REDACTED']);
 assert.match(readFileSync('src/router.js','utf8'),/\.\.\.councilHttpFailureDetails\(e\)/);
});

test('actual neuron-meter refusal codes remain distinguishable without changing authorization',async()=>{
 const {councilHttpFailureDetails}=await import('../src/models/model-council-evidence.js');
 const codes=['WORKERS_AI_NEURON_BUDGET_UNAVAILABLE','WORKERS_AI_METER_MODE_INVALID',
  'WORKERS_AI_METER_CUTOVER_BONUS_UNSUPPORTED','WORKERS_AI_METER_CUTOVER_BLOCKED',
  'WORKERS_AI_METER_SETTLEMENT_UNCONFIRMED'];
 const code='COUNCIL_ALL_PROVIDERS_FAILED';
 const details=councilHttpFailureDetails({code,failures:codes.map(code=>({code}))});
 assert.deepEqual(details.failure_codes,codes);
 const result=classifyCouncilHttpFailure({code,...details});
 assert.equal(result.ok,false);assert.deepEqual(result.failure_codes,codes);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { ProviderPool } from '../src/augmentio/provider-pool.js';
import { ZERO_EURO_POLICY } from '../src/augmentio/zero-euro-governor.js';
import { runModuleLabPipeline } from '../src/modules/module-development-pipeline.js';

function verifiedFree(id) {
  return Object.freeze({
    verified: true,
    addedCost: 0,
    source: 'gen2-16-pipeline-test',
    authorization: Object.freeze({
      approved: true,
      policy: ZERO_EURO_POLICY,
      authority: 'gen2-16-pipeline-test',
      adapter_id: id,
      provider: 'test',
      model: id,
    }),
  });
}

function provider(id, calls) {
  return {
    id,
    providerId: 'test',
    modelId: id,
    capabilities: ['GENERAL'],
    priority: id === 'a' ? 2 : 1,
    estimatedCost: 0,
    costProvenance: verifiedFree(id),
    enabled: true,
    healthStatus: 'HEALTHY',
    health: async () => 'HEALTHY',
    invoke: async ({ context = {} }) => {
      calls.push({ id, purpose: context.purpose || '', role: context.council_role || '' });
      return {
        text: context.purpose === 'mel-council-synthesis'
          ? 'synthèse MEL: réutiliser, tester, fail-closed'
          : `avis indépendant ${id}`,
        provenance: { provider: 'test', model: id },
      };
    },
  };
}

function successfulAdapters(order) {
  return {
    inspect: async () => {
      order.push('inspect');
      return { status: 'COMPLETE', evidence: ['src/modules/module-lab.js'] };
    },
    spec: async () => {
      order.push('spec');
      return {
        status: 'COMPLETE',
        module_id: 'fixture.module',
        acceptance_criteria: ['candidate generated', 'tests pass'],
      };
    },
    generate: async () => {
      order.push('generate');
      return { status: 'GENERATED', candidate_ref: 'candidate/fixture-module' };
    },
    validate: async () => {
      order.push('validate');
      return { status: 'PASS' };
    },
    test: async () => {
      order.push('test');
      return { status: 'PASS', tests_run: 4, tests_failed: 0 };
    },
    sandbox: async () => {
      order.push('sandbox');
      return { status: 'PASS' };
    },
    securityReview: async () => {
      order.push('securityReview');
      return { status: 'PASS', blocking_findings: false };
    },
  };
}

test('GEN2-16 pipeline enforces Council -> inspection -> spec -> generation -> validation -> tests -> sandbox -> security', async () => {
  const calls = [];
  const pool = new ProviderPool([provider('a', calls), provider('b', calls)]);
  const order = [];
  const result = await runModuleLabPipeline({
    env: {},
    goal: 'ajouter une capacité de test',
    pool,
    ...successfulAdapters(order),
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'CANDIDATE');
  assert.equal(result.activation_allowed, false);
  assert.equal(result.release_gate_required, true);
  assert.equal(result.module_id, 'fixture.module');
  assert.deepEqual(order, ['inspect', 'spec', 'generate', 'validate', 'test', 'sandbox', 'securityReview']);
  assert.deepEqual(
    result.stages.map(row => row.stage),
    ['AI_STATE_OF_PLAY', 'INSPECTION', 'PLAN_GATE', 'SPEC', 'GENERATE', 'VALIDATE', 'TEST', 'SANDBOX', 'SECURITY_REVIEW'],
  );
  assert.ok(calls.some(row => row.purpose === 'state-of-play-before-development'));
  assert.ok(calls.some(row => row.purpose === 'mel-council-synthesis'));
});

test('GEN2-16 pipeline cannot generate before completed code inspection', async () => {
  const calls = [];
  const pool = new ProviderPool([provider('a', calls), provider('b', calls)]);
  let generated = false;
  const adapters = successfulAdapters([]);
  adapters.inspect = async () => ({ status: 'PARTIAL', evidence: [] });
  adapters.generate = async () => {
    generated = true;
    return { status: 'GENERATED', candidate_ref: 'candidate/should-not-run' };
  };

  await assert.rejects(
    () => runModuleLabPipeline({ env: {}, goal: 'test fail closed inspection', pool, ...adapters }),
    error => error.code === 'MODULE_LAB_INSPECTION_INCOMPLETE',
  );
  assert.equal(generated, false);
});

test('GEN2-16 pipeline blocks candidate status when tests fail', async () => {
  const calls = [];
  const pool = new ProviderPool([provider('a', calls), provider('b', calls)]);
  const adapters = successfulAdapters([]);
  adapters.test = async () => ({ status: 'FAIL', tests_run: 3, tests_failed: 1 });

  await assert.rejects(
    () => runModuleLabPipeline({ env: {}, goal: 'test fail closed tests', pool, ...adapters }),
    error => error.code === 'MODULE_LAB_TESTS_FAILED',
  );
});

test('GEN2-16 pipeline blocks candidate status on security findings', async () => {
  const calls = [];
  const pool = new ProviderPool([provider('a', calls), provider('b', calls)]);
  const adapters = successfulAdapters([]);
  adapters.securityReview = async () => ({ status: 'PASS', blocking_findings: true });

  await assert.rejects(
    () => runModuleLabPipeline({ env: {}, goal: 'test fail closed security', pool, ...adapters }),
    error => error.code === 'MODULE_LAB_SECURITY_REVIEW_FAILED',
  );
});

const moduleFixture = (adapters,options={}) => runModuleLabPipeline({
  env:{},goal:'Vérifier la cohérence du module',pool:new ProviderPool([provider('a',[]),provider('b',[])]),
  ...successfulAdapters([]), ...adapters,...options,
});

test('GEN2-16 rejects incomplete, fractional and coerced results before sandbox',async()=>{
  for(const test of [{tests_run:1},{tests_run:'4',tests_failed:0},{tests_run:0.5,tests_failed:0},
    {tests_run:4,tests_failed:null},{tests_run:true,tests_failed:false},{tests_run:3,tests_failed:'0'}]){
    let ran=false;
    await assert.rejects(moduleFixture({test:async()=>({status:'PASS',...test}),
      sandbox:async()=>{ran=true;return {status:'PASS'};}}),{code:'MODULE_LAB_TESTS_FAILED'});
    assert.equal(ran,false);
  }
});

test('GEN2-16 requires explicit nonblocking security review',async()=>{
  for(const blocking_findings of [undefined,null,0,'false',[]]){
    await assert.rejects(moduleFixture({securityReview:async()=>({status:'PASS',blocking_findings})}),
      {code:'MODULE_LAB_SECURITY_REVIEW_FAILED'});
  }
});

test('GEN2-16 LOCAL_ONLY never reaches an independent provider or turns a degraded inspection into approval',async()=>{
  for(const selection of [{env:{MEL_AUTONOMY_ENGINE:'MAX2_ONLY'}},{env:{MEL_INFERENCE:'LOCAL_ONLY'}},
    {env:{MEL_INFERENCE:'local-pc'}},{context:{execution_policy:'LOCAL_ONLY'}},
    {context:{work_dag:{max2_execution_policy:'LOCAL_ONLY'}}}]){
    const calls=[],order=[];
    const adapters=successfulAdapters(order);
    adapters.inspect=async({council})=>{
      order.push('inspect');
      council.degraded=false;
      council.status='COMPLETE';
      return {status:'COMPLETE',evidence:['src/modules/module-lab.js']};
    };
    await assert.rejects(moduleFixture(adapters,{...selection,pool:new ProviderPool([provider('a',calls),provider('b',calls)])}),
      {code:'TEACHER_REVIEW_REQUIRED_FOR_DEGRADED_COUNCIL'});
    assert.deepEqual(calls,[]);
    assert.deepEqual(order,['inspect']);
  }
});

test('GEN2-16 a later adapter cannot rewrite approved artifacts',async()=>{
  const result=await moduleFixture({
    test:async({specification,generated,validation})=>{
      specification.module_id='swapped';
      generated.candidate_ref='wrong';
      validation.status='FAIL';
      return {status:'PASS',tests_run:2,tests_failed:0};
    },
    securityReview:async({test})=>{
      test.tests_failed=1;
      return {status:'PASS',blocking_findings:false};
    }
  });
  assert.equal(result.module_id,'fixture.module');
  assert.equal(result.candidate_ref,'candidate/fixture-module');
  assert.equal(result.evidence.validation.status,'PASS');
  assert.equal(result.evidence.test.tests_failed,0);
});

test('GEN2-16 registry cross-checks a detailed candidate against the original Council and every accepted stage',async()=>{
  const {SkillRegistry}=await import('../src/evolution/skill-registry.js');
  const {SkillRegistryEvidenceBridge}=await import('../src/evolution/skill-registry-evidence-bridge.js');
  const pipeline=await moduleFixture({});
  const register=async input=>{
    const bridge=new SkillRegistryEvidenceBridge(new SkillRegistry());
    return bridge.registerModuleCandidate({skillId:'skill.fixture',name:'Fixture',version:'1.0.0-candidate.1',
      capabilities:['fixture.run'],pipeline:input});
  };
  const record=await register(pipeline);
  assert.equal(record.state,'candidate');
  assert.equal(record.metadata.release_gate_required,true);
  assert.equal(record.metadata.pipeline_evidence,'checked');
  assert.doesNotMatch(JSON.stringify(record),/avis indépendant|Vérifier la cohérence du module/);
  for(const mutate of [
    p=>{p.evidence=null;},
    p=>{p.goal='other';},
    p=>{p.evidence.council.degraded=true;},
    p=>{p.evidence.council.providers_succeeded=['a','a'];},
    p=>{p.evidence.council.responses=[];},
    p=>{p.evidence.council.synthesis.status='FAIL';},
    p=>{p.evidence.inspection.evidence=[];},
    p=>{p.evidence.specification.module_id='other';},
    p=>{p.evidence.generated.candidate_ref='other';},
    p=>{p.evidence.validation.status='FAIL';},
    p=>{p.evidence.test.tests_failed=1;},
    p=>{p.evidence.sandbox.status='FAIL';},
    p=>{p.evidence.security.blocking_findings=true;}
  ]){
    const changed=structuredClone(pipeline);
    mutate(changed);
    await assert.rejects(register(changed),/SKILL_BRIDGE_MODULE_EVIDENCE_INVALID/);
  }
});

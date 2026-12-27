import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inspectModuleLabSourcePreflight } from '../src/modules/module-lab-source-inspection.js';
import { moduleLabAdmissionRequestIdentity, moduleLabAdmissionSigningBytes } from '../src/modules/module-lab-authorization-proof.js';

const sha = 'a'.repeat(40), path = 'src/modules/example.js', testPath = 'tests/example.test.mjs', goal = 'Review exact code';
const content = 'export const x = 1;\n';
const blob = createHash('sha1').update('blob ' + Buffer.byteLength(content) + '\0').update(content).digest('hex');
const owner = 'fixture-owner', grantId = 'grant-1';
const keyPair = await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const publicKey = Buffer.from(await crypto.subtle.exportKey('spki',keyPair.publicKey));
const keySha = createHash('sha256').update(publicKey).digest('hex');
const reader = { pinned_sha:sha, content_ref:sha, repository:'owner/repo', branch:'main',
  approvedSnapshot:async()=>({remote_verified:true,pinned:true,sha,repository:'owner/repo',branch:'main'}),
  read:async p=>({path:p,content,sha:blob,repository:'owner/repo',branch:'main',source_ref:sha}) };
const plainEnv = {MELITURGOS_USER:owner};
const args = {env:plainEnv,goal,paths:[path,testPath],reader,deployedSha:sha,actor:owner};
const reviewedPlan = {schema:'mel.module-lab.reviewed-plan/v1',module_id:'example',source_sha:sha,
  changes:[{path,blob_sha:blob}],tests:[{path:testPath,blob_sha:blob}]};
const digest = value => createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const planSha = digest(reviewedPlan);
const inspection = (await inspectModuleLabSourcePreflight(args)).inspection;
const identity = await moduleLabAdmissionRequestIdentity({goal,inspection,executionPolicy:'DEFAULT'});
const baseGrant = () => ({grant_id:grantId,key_sha256:keySha,owner,repository:'owner/repo',branch:'main',source_sha:sha,
  goal_sha256:identity.goal_sha256,inspection_sha256:identity.inspection_sha256,execution_policy:'DEFAULT',
  module_id:'example',test_plan_sha256:planSha,issued_at:Date.now()-1000,expires_at:Date.now()+60_000});
async function sign(grant, key=keyPair.privateKey) {
  return {grant,signature:Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,moduleLabAdmissionSigningBytes(grant))).toString('base64')};
}
function envWith(value, {size,publicSpki=publicKey.toString('base64'),plan=reviewedPlan,planSize}={}) {
  const calls=[];
  return {calls,env:{...plainEnv,MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI:publicSpki,
    MODULE_LAB_AUTHORIZATION_STORE:{get:async k=>{
      calls.push(k);
      const isPlan=k.startsWith('module-lab/review-plan/v1/');
      const item=isPlan?plan:value;
      if(item===null)return null;
      const bytes=Buffer.from(typeof item==='string'?item:JSON.stringify(item));
      return {size:(isPlan?planSize:size)??bytes.length,body:new Response(bytes).body};
    },put:()=>assert.fail('read only'),delete:()=>assert.fail('read only')},
    AI:{run:()=>assert.fail('no model')}}};
}
async function inspect(f, overrides={}) {
  return inspectModuleLabSourcePreflight({...args,env:f.env,authorizationId:grantId,...overrides});
}

test('actual ECDSA signature, exact pinned receipt and signed reviewed plan; never grants generation/activation',async()=>{
  const f=envWith(await sign(baseGrant()));
  const r=await inspect(f);
  assert.equal(r.authorization_proof.status,'VERIFIED_AWAITING_ATOMIC_ADMISSION');
  assert.equal(r.authorization_proof.signature_verified,true);
  assert.equal(r.authorization_proof.grant_consumed,false);
  assert.match(r.authorization_proof.proof_sha256,/^[a-f0-9]{64}$/);
  for (const k of ['code_generation_allowed','activation_allowed']) {
    assert.equal(r[k],false); assert.equal(r.authorization_proof[k],false);
  }
  assert.equal(r.ok,false);
  assert.equal(r.authorization_proof.reviewed_plan_verified,true);
  assert.deepEqual(r.authorization_proof.reviewed_plan,reviewedPlan);
  assert.deepEqual(f.calls,['module-lab/admission/v1/grant-1.json','module-lab/review-plan/v1/'+planSha+'.json']);
});
test('unconfigured trust, wrong owner, unsafe grant ID and missing record fail closed',async()=>{
  await assert.rejects(inspect({env:plainEnv}),{code:'MODULE_LAB_GRANT_TRUST_NOT_CONFIGURED'});
  const f=envWith(null);
  await assert.rejects(inspect(f,{actor:'other'}),{code:'MODULE_LAB_INSPECTION_OWNER_REQUIRED'});
  await assert.rejects(inspect(f,{authorizationId:'../grant'}),{code:'MODULE_LAB_GRANT_ID_INVALID'});
  assert.equal(f.calls.length,0);
  await assert.rejects(inspect(f),{code:'MODULE_LAB_GRANT_NOT_FOUND'});
});
test('independently signed record for different owner, source, goal, files, policy or ID cannot be replayed',async()=>{
  for (const change of [{owner:'other'},{repository:'other/repo'},{branch:'other'},{source_sha:'b'.repeat(40)},
    {goal_sha256:'c'.repeat(64)},{inspection_sha256:'d'.repeat(64)},{execution_policy:'LOCAL_ONLY'},
    {grant_id:'another'},{key_sha256:'f'.repeat(64)}]) {
    const f=envWith(await sign({...baseGrant(),...change}));
    await assert.rejects(inspect(f),{code:'MODULE_LAB_GRANT_SCOPE_MISMATCH'});
  }
  const f=envWith(await sign(baseGrant()));
  await assert.rejects(inspect(f,{goal:'Changed'}),{code:'MODULE_LAB_GRANT_SCOPE_MISMATCH'});
  await assert.rejects(inspect(f,{paths:['src/modules/other.js']}),{code:'MODULE_LAB_GRANT_SCOPE_MISMATCH'});
});
test('modified module/test plan, invalid signature and wrong signing key are rejected',async()=>{
  for (const field of ['module_id','test_plan_sha256']) {
    const e=await sign(baseGrant());e.grant[field]=field==='module_id'?'other':'f'.repeat(64);
    await assert.rejects(inspect(envWith(e)),{code:'MODULE_LAB_GRANT_SIGNATURE_INVALID'});
  }
  const other=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  await assert.rejects(inspect(envWith(await sign(baseGrant(),other.privateKey))),{code:'MODULE_LAB_GRANT_SIGNATURE_INVALID'});
  const e=await sign(baseGrant());e.signature=Buffer.alloc(64).toString('base64');
  await assert.rejects(inspect(envWith(e)),{code:'MODULE_LAB_GRANT_SIGNATURE_INVALID'});
});
test('expired, future and excessively long grants are rejected even with a valid signature',async()=>{
  const now=Date.now();
  for (const times of [{issued_at:now-10000,expires_at:now-1000},{issued_at:now+60000,expires_at:now+120000},
    {issued_at:now-1000,expires_at:now+3600000},{issued_at:now-1000,expires_at:now-1000}]) {
    await assert.rejects(inspect(envWith(await sign({...baseGrant(),...times}))),{code:'MODULE_LAB_GRANT_TIME_INVALID'});
  }
});
test('noncanonical, duplicate or additional JSON fields, dishonest length and invalid public key fail closed',async()=>{
  const e=await sign(baseGrant()), json=JSON.stringify(e);
  for (const text of [' '+json,json.replace('"grant_id":"grant-1"','"grant_id":"other","grant_id":"grant-1"'),
    JSON.stringify({...e,authorized:true})]) {
    await assert.rejects(inspect(envWith(text)),{code:'MODULE_LAB_GRANT_FORMAT_INVALID'});
  }
  for(const size of [1,Buffer.byteLength(json)+1,20000]) {
    await assert.rejects(inspect(envWith(e,{size})),{code:'MODULE_LAB_GRANT_SIZE_INVALID'});
  }
  await assert.rejects(inspect(envWith(e,{publicSpki:'AAAA'})),{code:'MODULE_LAB_GRANT_TRUST_KEY_INVALID'});
});

test('missing, corrupt or unbounded actual reviewed plans cannot satisfy a valid signature',async()=>{
  const signed=await sign(baseGrant());
  await assert.rejects(inspect(envWith(signed,{plan:null})),{code:'MODULE_LAB_REVIEW_PLAN_NOT_FOUND'});
  await assert.rejects(inspect(envWith(signed,{plan:{...reviewedPlan,module_id:'substituted'}})),{code:'MODULE_LAB_REVIEW_PLAN_DIGEST_MISMATCH'});
  await assert.rejects(inspect(envWith(signed,{planSize:20000})),{code:'MODULE_LAB_REVIEW_PLAN_SIZE_INVALID'});
});
test('even valid signatures cannot admit uninspected, unsafe or duplicate paths, arbitrary commands or noncanonical plans',async()=>{
  for (const [plan,code] of [
    [{...reviewedPlan,changes:[{path:'src/modules/other.js',blob_sha:blob}]},'MODULE_LAB_REVIEW_PLAN_INSPECTION_MISMATCH'],
    [{...reviewedPlan,changes:[{path,blob_sha:'f'.repeat(40)}]},'MODULE_LAB_REVIEW_PLAN_INSPECTION_MISMATCH'],
    [{...reviewedPlan,tests:[{path:'tests/not-reviewed.test.mjs',blob_sha:blob}]},'MODULE_LAB_REVIEW_PLAN_INSPECTION_MISMATCH'],
    [{...reviewedPlan,changes:[{path:'src/core/runtime.js',blob_sha:blob}]},'MODULE_LAB_REVIEW_PLAN_SCOPE_INVALID'],
    [{...reviewedPlan,changes:[{path:'src/modules/../secret.js',blob_sha:blob}]},'MODULE_LAB_REVIEW_PLAN_SCOPE_INVALID'],
    [{...reviewedPlan,tests:[...reviewedPlan.tests,...reviewedPlan.tests]},'MODULE_LAB_REVIEW_PLAN_SCOPE_INVALID'],
    [{...reviewedPlan,tests:[]},'MODULE_LAB_REVIEW_PLAN_FORMAT_INVALID'],
    [{...reviewedPlan,command:'arbitrary shell'},'MODULE_LAB_REVIEW_PLAN_FORMAT_INVALID'],
    [' '+JSON.stringify(reviewedPlan),'MODULE_LAB_REVIEW_PLAN_FORMAT_INVALID'],
    [JSON.stringify(reviewedPlan).replace('"module_id":"example"','"module_id":"wrong","module_id":"example"'),'MODULE_LAB_REVIEW_PLAN_FORMAT_INVALID'],
  ]) {
    const signed=await sign({...baseGrant(),test_plan_sha256:digest(plan)});
    await assert.rejects(inspect(envWith(signed,{plan})),{code});
  }
});

const {reserveModuleLabAdmission}=await import('../src/modules/module-lab-admission-reservation.js');
const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
const {readAutonomyControl,autonomyControlCasValues}=await import('../src/evolution/autonomy-control.js');
const {readFile}=await import('node:fs/promises');
const ledgerSql=await readFile(new URL('../scripts/sql/module-lab-admission-ledger.sql',import.meta.url),'utf8');

async function reservationFixture(t,{paused=false,ledgerEnabled=1,grantLifetime=60_000}={}) {
  const ownerDb=sqliteD1({maintenanceFence:true}), ledgerDb=sqliteD1();
  t.after(()=>{ownerDb.close();ledgerDb.close()});
  const metadata={source:'runtime',paused,owner_stopped:paused,owner_control_version:42,updated_at:42};
  await ownerDb.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind('mel-autonomy-control',42,paused?'PAUSED':'RUNNING',JSON.stringify(metadata)).run();
  const controlHash=digest(autonomyControlCasValues(await readAutonomyControl(ownerDb),{exact:true}));
  for(const sql of ledgerSql.split(';').map(s=>s.trim()).filter(Boolean))await ledgerDb.prepare(sql).run();
  await ledgerDb.prepare('INSERT INTO module_lab_admission_control VALUES(1,?,?,?,?,?,?,?)')
    .bind(owner,sha,42,controlHash,ledgerEnabled,0,0).run();
  const f=envWith(await sign({...baseGrant(),expires_at:Date.now()+grantLifetime}));
  const env={...f.env,DB:ownerDb,MODULE_LAB_ADMISSION_DB:ledgerDb,
    MODULE_LAB_ADMISSION_RESERVATION_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:sha};
  const reserve=(overrides={})=>reserveModuleLabAdmission({...args,env,authorizationId:grantId,...overrides});
  const rows=async()=>await ledgerDb.prepare('SELECT * FROM module_lab_admission_reservations').all();
  return {ownerDb,ledgerDb,env,reserve,rows,metadata,controlHash,f};
}
test('real SQLite ledger admits one concurrent reservation, exact plan and control, no execution authority',async t=>{
  const f=await reservationFixture(t);
  const claims=await Promise.allSettled([f.reserve(),f.reserve()]);
  const success=claims.filter(x=>x.status==='fulfilled'),failure=claims.filter(x=>x.status==='rejected');
  assert.equal(success.length,1);assert.equal(failure.length,1);
  assert.equal(failure[0].reason.code,'MODULE_LAB_ADMISSION_ALREADY_RESERVED_OR_CONTROL_BLOCKED');
  const r=success[0].value;
  assert.equal(r.status,'RESERVED_PENDING_EXECUTION_GATE');
  assert.equal(r.grant_consumed,true);
  for(const field of ['code_generation_allowed','activation_allowed','release_allowed'])assert.equal(r[field],false);
  assert.equal(r.plan_sha256,planSha);assert.equal(r.owner_control_sha256,f.controlHash);
  const {results}=await f.rows();assert.equal(results.length,1);
  assert.equal(results[0].proof_sha256,r.proof_sha256);
  assert.equal(results[0].plan_sha256,planSha);
  assert.equal(results[0].owner_control_version,42);
  await assert.rejects(f.reserve(),{code:'MODULE_LAB_ADMISSION_ALREADY_RESERVED_OR_CONTROL_BLOCKED'});
  assert.equal((await f.rows()).results.length,1);
});
test('reservation requires explicit isolated binding, exact deployed pin, owner and live control',async t=>{
  const f=await reservationFixture(t);
  for(const env of [{...f.env,MODULE_LAB_ADMISSION_RESERVATION_ENABLED:undefined},
    {...f.env,MODULE_LAB_ADMISSION_DB:f.ownerDb},{...f.env,MODULE_LAB_ADMISSION_DB:undefined}])
    await assert.rejects(f.reserve({env}),{code:'MODULE_LAB_ADMISSION_LEDGER_NOT_CONFIGURED'});
  await assert.rejects(f.reserve({env:{...f.env,MEL_DEPLOYED_GIT_SHA:'b'.repeat(40)}}),{code:'MODULE_LAB_ADMISSION_PIN_REQUIRED'});
  await assert.rejects(f.reserve({actor:'other'}),{code:'MODULE_LAB_INSPECTION_OWNER_REQUIRED'});
  await f.ownerDb.prepare("UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id=?").bind('mel-autonomy-control').run();
  await assert.rejects(f.reserve(),{code:'MODULE_LAB_ADMISSION_OWNER_CONTROL_BLOCKED'});
  assert.equal((await f.rows()).results.length,0);
  assert.equal(f.f.calls.length,0);
});
test('isolated ledger STOP, disabled or changed control row wins in the insert itself',async t=>{
  const f=await reservationFixture(t);
  for(const sql of ['UPDATE module_lab_admission_control SET owner_stopped=1',
    'UPDATE module_lab_admission_control SET owner_stopped=0,paused=1',
    'UPDATE module_lab_admission_control SET paused=0,enabled=0',
    'UPDATE module_lab_admission_control SET enabled=1,owner_control_version=43',
    "UPDATE module_lab_admission_control SET owner_control_version=42,owner_control_sha256='"+'f'.repeat(64)+"'"]){
    await f.ledgerDb.prepare(sql).run();
    await assert.rejects(f.reserve(),{code:'MODULE_LAB_ADMISSION_ALREADY_RESERVED_OR_CONTROL_BLOCKED'});
    assert.equal((await f.rows()).results.length,0);
  }
});
test('owner changes the exact control during remote proof loading, even with same version; no reservation',async t=>{
  const f=await reservationFixture(t);
  const store=f.env.MODULE_LAB_AUTHORIZATION_STORE;
  const get=store.get;
  store.get=async k=>{
    const value=await get(k);
    if(k.includes('/review-plan/')) await f.ownerDb.prepare('UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?')
      .bind(JSON.stringify({...f.metadata,reason:'changed without version advance'}),'mel-autonomy-control').run();
    return value;
  };
  await assert.rejects(f.reserve(),{code:'MODULE_LAB_ADMISSION_OWNER_CONTROL_CHANGED'});
  assert.equal((await f.rows()).results.length,0);
});
test('lost insert acknowledgement never retries or grants execution; durable unique row prevents replay',async t=>{
  const f=await reservationFixture(t);
  let attempts=0;
  const uncertain={prepare(sql){
    const statement=f.ledgerDb.prepare(sql);
    return {bind(...values){statement.bind(...values);return this;},
      async run(){attempts++;await statement.run();throw Error('response lost after commit');}};
  }};
  await assert.rejects(f.reserve({env:{...f.env,MODULE_LAB_ADMISSION_DB:uncertain}}),
    {code:'MODULE_LAB_ADMISSION_RESERVATION_UNCONFIRMED_DO_NOT_RETRY'});
  assert.equal(attempts,1);
  assert.equal((await f.rows()).results.length,1);
  await assert.rejects(f.reserve(),{code:'MODULE_LAB_ADMISSION_ALREADY_RESERVED_OR_CONTROL_BLOCKED'});
  assert.equal((await f.rows()).results.length,1);
});

const {generateReservedModuleLabCandidate,createModuleLabIsolatedGenerator}=await import('../src/modules/module-lab-isolated-generation.js');
async function generationFixture(t,options={}){
  const f=await reservationFixture(t,options);
  const receipts=[],providerCalls=[];
  const generator={generateCandidate:async()=>({status:'GENERATED',files:[{path,content:'export const x = 2;\n'}]})};
  const service=createModuleLabIsolatedGenerator({env:{...f.env,MODULE_LAB_ISOLATED_SERVICE_ENABLED:'true'},reader,
    generateLocal:async request=>{providerCalls.push(request);return generator.generateCandidate(request);}});
  const env={...f.env,MODULE_LAB_ISOLATED_GENERATION_ENABLED:'true',MODULE_LAB_ISOLATED_GENERATOR:{
    generateCandidate:async (request,options)=>{receipts.push(request);return service.generateCandidate(request,options);}}};
  const generate=(overrides={})=>generateReservedModuleLabCandidate({...args,env,authorizationId:grantId,...overrides});
  const claims=async()=>(await f.ledgerDb.prepare('SELECT * FROM module_lab_generation_claims').all()).results;
  const stop=async()=>f.ownerDb.prepare("UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id=?").bind('mel-autonomy-control').run();
  return {...f,env,generate,claims,receipts,providerCalls,generator,service,stop};
}

test('isolated generation requires a durable reservation, explicit service and exact source; no fallback',async t=>{
  const f=await generationFixture(t);
  await assert.rejects(f.generate(),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  await f.reserve();
  for(const env of [{...f.env,MODULE_LAB_ISOLATED_GENERATOR:undefined},
    {...f.env,MODULE_LAB_ISOLATED_GENERATION_ENABLED:'false'},{...f.env,MODULE_LAB_ADMISSION_DB:f.ownerDb}])
    await assert.rejects(f.generate({env}),{code:'MODULE_LAB_ISOLATED_GENERATOR_NOT_CONFIGURED'});
  await assert.rejects(f.generate({actor:'other'}),{code:'MODULE_LAB_INSPECTION_OWNER_REQUIRED'});
  await assert.rejects(f.generate({deployedSha:'b'.repeat(40)}),{code:'MODULE_LAB_ADMISSION_PIN_REQUIRED'});
  assert.equal(f.receipts.length,0);assert.equal((await f.claims()).length,0);
});
test('one claim and one isolated service dispatch with exact reviewed sources; candidate remains inert and unverified',async t=>{
  const f=await generationFixture(t);
  await f.reserve();
  const results=await Promise.allSettled([f.generate(),f.generate()]);
  const success=results.filter(x=>x.status==='fulfilled'),refusal=results.filter(x=>x.status==='rejected');
  assert.equal(success.length,1,JSON.stringify(refusal.map(x=>x.reason?.code)));
  assert.equal(refusal.length,1);assert.equal(refusal[0].reason.code,'MODULE_LAB_GENERATION_CLAIM_REFUSED');
  assert.equal(f.receipts.length,1);
  const request=f.receipts[0],candidate=success[0].value;
  assert.equal(f.providerCalls.length,1);assert.deepEqual(f.providerCalls[0].sources,request.sources);
  assert.ok(f.providerCalls[0].signal instanceof AbortSignal);assert.equal(f.providerCalls[0].expires_at,request.expires_at);
  assert.equal(request.grant_id,grantId);assert.equal(request.owner,owner);
  assert.equal(request.source_sha,sha);assert.equal(request.plan_sha256,planSha);
  assert.equal(request.owner_control_sha256,f.controlHash);assert.equal(request.cloud_fallback_allowed,false);
  assert.deepEqual(request.plan,reviewedPlan);
  assert.deepEqual(request.sources,[{path,blob_sha:blob,content},{path:testPath,blob_sha:blob,content}]);
  assert.equal(candidate.status,'GENERATED_UNVERIFIED');
  for(const key of ['tests_executed','activation_allowed','release_allowed'])assert.equal(candidate[key],false);
  assert.deepEqual(candidate.files,[{path,base_blob_sha:blob,sha256:digest('export const x = 2;\n'),content:'export const x = 2;\n'}]);
  const claims=await f.claims();
  assert.equal(claims.length,1);assert.equal(claims[0].state,'GENERATED_UNVERIFIED');
  assert.equal(claims[0].candidate_digest,candidate.candidate_digest);assert.match(candidate.candidate_digest,/^[a-f0-9]{64}$/);
  await assert.rejects(f.generate(),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  await assert.rejects(f.service.generateCandidate(request),{code:'MODULE_LAB_ISOLATED_SERVICE_DISPATCH_REFUSED'});
  assert.equal(f.receipts.length,1);assert.equal(f.providerCalls.length,1);
});
test('real owner STOP or isolated ledger STOP prohibits dispatch even after reservation',async t=>{
  const f=await generationFixture(t);await f.reserve();
  await f.ledgerDb.prepare('UPDATE module_lab_admission_control SET owner_stopped=1').run();
  await assert.rejects(f.generate(),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  await f.ledgerDb.prepare('UPDATE module_lab_admission_control SET owner_stopped=0').run();
  await f.stop();
  await assert.rejects(f.generate(),{code:'MODULE_LAB_ADMISSION_OWNER_CONTROL_BLOCKED'});
  assert.equal((await f.claims()).length,0);assert.equal(f.receipts.length,0);
});
test('different bytes on the second source read do not dispatch or claim',async t=>{
  const f=await generationFixture(t);await f.reserve();let reads=0;
  const changed={...reader,read:async p=>{const row=await reader.read(p);return ++reads>2?{...row,content:'changed'}:row;}};
  await assert.rejects(f.generate({reader:changed}),{code:'MODULE_LAB_GENERATION_SOURCE_CHANGED'});
  assert.equal(f.receipts.length,0);assert.equal((await f.claims()).length,0);
});
function wrappedDb(db,pattern,after){
  return {prepare(sql){
    const statement=db.prepare(sql);
    if(!pattern.test(sql))return statement;
    return {bind(...values){statement.bind(...values);return this;},
      async run(){const result=await statement.run();await after();return result;}};
  }};
}
test('STOP after durable claim and before service consumes the opportunity without dispatch',async t=>{
  const f=await generationFixture(t);await f.reserve();
  const wrapped=wrappedDb(f.ledgerDb,/INSERT INTO module_lab_generation_claims/,()=>f.stop());
  await assert.rejects(f.generate({env:{...f.env,MODULE_LAB_ADMISSION_DB:wrapped}}),{code:'MODULE_LAB_ADMISSION_OWNER_CONTROL_BLOCKED'});
  assert.equal(f.receipts.length,0);assert.equal((await f.claims())[0].state,'CLAIMED_NON_REPLAYABLE');
});
test('lost claim acknowledgement cannot dispatch or retry',async t=>{
  const f=await generationFixture(t);await f.reserve();
  const wrapped=wrappedDb(f.ledgerDb,/INSERT INTO module_lab_generation_claims/,()=>{throw Error('lost acknowledgement');});
  await assert.rejects(f.generate({env:{...f.env,MODULE_LAB_ADMISSION_DB:wrapped}}),{code:'MODULE_LAB_GENERATION_CLAIM_UNCONFIRMED_DO_NOT_RETRY'});
  await assert.rejects(f.generate(),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  assert.equal(f.receipts.length,0);assert.equal((await f.claims()).length,1);
});
test('service interruption or STOP during inference never returns a candidate or retries',async t=>{
  const f=await generationFixture(t);await f.reserve();
  f.generator.generateCandidate=async request=>{await f.stop();return {status:'GENERATED',files:[{path,content:'changed'}]};};
  await assert.rejects(f.generate(),{code:'MODULE_LAB_ADMISSION_OWNER_CONTROL_BLOCKED'});
  assert.equal(f.receipts.length,1);assert.equal((await f.claims())[0].state,'DISPATCHED_NON_REPLAYABLE');
  const g=await generationFixture(t);await g.reserve();
  g.generator.generateCandidate=async request=>{throw Error('reply lost');};
  await assert.rejects(g.generate(),{code:'MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY'});
  await assert.rejects(g.generate(),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  assert.equal(g.receipts.length,1);
});
test('generated files must match the signed path order and cannot contain reports, tests or unreviewed paths',async t=>{
  for(const [output,code] of [
    [{status:'GENERATED',files:[{path:testPath,content:'changed'}]},'MODULE_LAB_GENERATION_OUTPUT_SCOPE_INVALID'],
    [{status:'GENERATED',files:[{path,content:'changed',tests_passed:true}]},'MODULE_LAB_GENERATION_OUTPUT_SCOPE_INVALID'],
    [{status:'GENERATED',files:[{path,content:'changed'}],approved:true},'MODULE_LAB_GENERATION_OUTPUT_INVALID'],
    [{status:'GENERATED',files:[{path,content}]},'MODULE_LAB_GENERATION_NO_CHANGE'],
    [{status:'GENERATED',files:[{path,content:'x'.repeat(720001)}]},'MODULE_LAB_GENERATION_OUTPUT_BUDGET'],
  ]){
    const f=await generationFixture(t);await f.reserve();
    f.generator.generateCandidate=async request=>output;
    await assert.rejects(f.generate(),{code});
    await assert.rejects(f.generate(),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
    assert.equal(f.receipts.length,1);assert.equal((await f.claims())[0].state,'DISPATCHED_NON_REPLAYABLE');
  }
});
test('no candidate returned if persistence acknowledgement is lost; no second dispatch',async t=>{
  const f=await generationFixture(t);await f.reserve();
  const wrapped=wrappedDb(f.ledgerDb,/UPDATE module_lab_generation_claims/,()=>{throw Error('lost acknowledgement');});
  await assert.rejects(f.generate({env:{...f.env,MODULE_LAB_ADMISSION_DB:wrapped}}),{code:'MODULE_LAB_GENERATION_RECEIPT_UNCONFIRMED_DO_NOT_RETRY'});
  await assert.rejects(f.generate(),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  assert.equal(f.receipts.length,1);assert.equal((await f.claims())[0].state,'GENERATED_UNVERIFIED');
});
test('a configured service that returns bytes without taking the durable dispatch cannot invent a candidate',async t=>{
  const f=await generationFixture(t);await f.reserve();
  let calls=0;
  const env={...f.env,MODULE_LAB_ISOLATED_GENERATOR:{generateCandidate:async()=>{calls++;return {status:'GENERATED',files:[{path,content:'changed'}]};}}};
  await assert.rejects(f.generate({env}),{code:'MODULE_LAB_GENERATION_CONTROL_BLOCKED'});
  assert.equal(calls,1);assert.equal((await f.claims())[0].state,'CLAIMED_NON_REPLAYABLE');
  assert.equal(f.providerCalls.length,0);
});
test('private service independently rejects modified request bytes before effect even after coordinator claim',async t=>{
  const f=await generationFixture(t);await f.reserve();
  const env={...f.env,MODULE_LAB_ISOLATED_GENERATOR:{generateCandidate:request=>f.service.generateCandidate({...request,
    sources:request.sources.map(x=>({...x,content:'substitution'}))})}};
  await assert.rejects(f.generate({env}),{code:'MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY'});
  assert.equal(f.providerCalls.length,0);assert.equal((await f.claims())[0].state,'CLAIMED_NON_REPLAYABLE');
});
test('private service STOP after its own dispatch CAS blocks the actual local adapter',async t=>{
  const f=await generationFixture(t);await f.reserve();
  let invoked=0;
  const wrapped=wrappedDb(f.ledgerDb,/UPDATE module_lab_generation_claims SET state='DISPATCHED_NON_REPLAYABLE'/,()=>f.stop());
  const service=createModuleLabIsolatedGenerator({env:{...f.env,MODULE_LAB_ISOLATED_SERVICE_ENABLED:'true',MODULE_LAB_ADMISSION_DB:wrapped},
    reader,generateLocal:async()=>{invoked++;throw Error('must never invoke');}});
  await assert.rejects(f.generate({env:{...f.env,MODULE_LAB_ISOLATED_GENERATOR:service}}),{code:'MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY'});
  assert.equal(invoked,0);assert.equal((await f.claims())[0].state,'DISPATCHED_NON_REPLAYABLE');
});
test('coordinator cancellation during inference discards late output and consumes the claim',async t=>{
  const f=await generationFixture(t);await f.reserve();
  const controller=new AbortController();
  f.generator.generateCandidate=async()=>{controller.abort();return {status:'GENERATED',files:[{path,content:'changed'}]};};
  await assert.rejects(f.generate({signal:controller.signal}),{name:'AbortError'});
  await assert.rejects(f.generate(),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  assert.equal(f.providerCalls.length,1);assert.equal((await f.claims())[0].state,'DISPATCHED_NON_REPLAYABLE');
});

test('private service signals abort during a pending inference on owner or ledger STOP; claim remains consumed', {timeout:10000}, async t=>{
  for(const stopKind of ['owner','ledger']){
    const f=await generationFixture(t);await f.reserve();
    let started,aborted;
    const running=new Promise(resolve=>{started=resolve;});
    const abortSeen=new Promise(resolve=>{aborted=resolve;});
    f.generator.generateCandidate=async request=>{
      request.signal.addEventListener('abort',()=>aborted(request.signal.reason),{once:true});
      started();
      // Even if the adapter ignores the abort, no candidate may be accepted.
      return new Promise(()=>{});
    };
    const generation=f.generate();
    const rejection=assert.rejects(generation,{code:'MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY'});
    await running;
    if(stopKind==='owner')await f.stop();
    else await f.ledgerDb.prepare('UPDATE module_lab_admission_control SET owner_stopped=1 WHERE id=1').run();
    const reason=await abortSeen;
    assert.equal(reason.code,stopKind==='owner'?'MODULE_LAB_ADMISSION_OWNER_CONTROL_BLOCKED':'MODULE_LAB_GENERATION_CONTROL_BLOCKED');
    await rejection;
    assert.equal((await f.claims())[0].state,'DISPATCHED_NON_REPLAYABLE');
    await assert.rejects(f.generate());
    assert.equal(f.providerCalls.length,1);
  }
});

test('private service aborts a pending adapter when ledger control becomes unreadable', {timeout:10000}, async t=>{
  const f=await generationFixture(t);await f.reserve();
  let unreadable=false,started,aborted,resolveLate;
  const running=new Promise(resolve=>{started=resolve;});
  const abortSeen=new Promise(resolve=>{aborted=resolve;});
  const wrapped={prepare(sql){
    if(unreadable&&sql.includes('SELECT c.id FROM module_lab_admission_control c'))
      throw Error('control read unavailable');
    return f.ledgerDb.prepare(sql);
  }};
  const service=createModuleLabIsolatedGenerator({env:{...f.env,MODULE_LAB_ISOLATED_SERVICE_ENABLED:'true',MODULE_LAB_ADMISSION_DB:wrapped},
    reader,generateLocal:async request=>{
      request.signal.addEventListener('abort',()=>aborted(request.signal.reason),{once:true});
      unreadable=true;
      started();
      return new Promise(resolve=>{resolveLate=resolve;});
    }});
  const result=f.generate({env:{...f.env,MODULE_LAB_ISOLATED_GENERATOR:service}});
  const rejected=assert.rejects(result,{code:'MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY'});
  await running;
  assert.equal((await abortSeen).message,'control read unavailable');
  resolveLate({status:'GENERATED',files:[{path,content:'late candidate'}]});
  await rejected;
  const [claim]=await f.claims();
  assert.equal(claim.state,'DISPATCHED_NON_REPLAYABLE');
  assert.equal(claim.candidate_digest,null);
});

async function pendingTransport(f,signal,env=f.env){
  let started,release,transportSignal,transportRequest;
  const running=new Promise(resolve=>{started=resolve;});
  const transport={generateCandidate:async (request,options)=>{
    transportSignal=options?.signal;
    transportRequest=request;
    started();
    return new Promise(resolve=>{release=resolve;});
  }};
  const result=f.generate({env:{...env,MODULE_LAB_ISOLATED_GENERATOR:transport},signal});
  const settled=result.then(value=>({value}),error=>({error}));
  await running;
  return {settled,signal:()=>transportSignal,request:()=>transportRequest,release:()=>release({status:'GENERATED',files:[{path,content:'late output'}]})};
}
async function boundedSettlement(settled,ms){
  let timer;
  try{return await Promise.race([settled,new Promise(resolve=>{timer=setTimeout(()=>resolve({timedOut:true}),ms);})]);}
  finally{clearTimeout(timer);}
}
test('coordinator aborts an unresponsive service transport on caller cancellation without replay', {timeout:5000}, async t=>{
  const f=await generationFixture(t);await f.reserve();
  const controller=new AbortController();
  const pending=await pendingTransport(f,controller.signal);
  try{
    controller.abort();
    const r=await boundedSettlement(pending.settled,1000);
    assert.equal(r.timedOut,undefined);
    assert.equal(r.error?.name,'AbortError');
    assert.equal(pending.signal()?.aborted,true);
    const [claim]=await f.claims();
    assert.equal(claim.state,'CLAIMED_NON_REPLAYABLE');
    assert.equal(claim.candidate_digest,null);
    const revoked=await f.ledgerDb.prepare('SELECT * FROM module_lab_generation_revocations').first();
    assert.equal(revoked.grant_id,claim.grant_id);
    assert.equal(revoked.proof_sha256,claim.proof_sha256);
    // Simulate a delayed transport which lost the AbortSignal entirely.
    await assert.rejects(f.service.generateCandidate(pending.request()),{code:'MODULE_LAB_ISOLATED_SERVICE_DISPATCH_REFUSED'});
    assert.equal(f.providerCalls.length,0);
    assert.equal((await f.claims())[0].state,'CLAIMED_NON_REPLAYABLE');
    await assert.rejects(f.generate(),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  }finally{pending.release();await pending.settled;}
});
test('coordinator independently vetoes an unresponsive transport on owner or ledger STOP', {timeout:10000}, async t=>{
  for(const kind of ['owner','ledger']){
    const f=await generationFixture(t);await f.reserve();
    const pending=await pendingTransport(f);
    try{
      if(kind==='owner')await f.stop();
      else await f.ledgerDb.prepare('UPDATE module_lab_admission_control SET owner_stopped=1 WHERE id=1').run();
      const r=await boundedSettlement(pending.settled,3000);
      assert.equal(r.timedOut,undefined);
      assert.equal(r.error?.code,'MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY');
      assert.equal(pending.signal()?.aborted,true);
      assert.equal((await f.claims())[0].state,'CLAIMED_NON_REPLAYABLE');
      assert.equal((await f.claims())[0].candidate_digest,null);
      assert.equal((await f.ledgerDb.prepare('SELECT grant_id FROM module_lab_generation_revocations').first()).grant_id,grantId);
    }finally{pending.release();await pending.settled;}
  }
});
test('coordinator deadline bounds a hung transport without accepting late bytes', {timeout:7000}, async t=>{
  const f=await generationFixture(t,{grantLifetime:2000});await f.reserve();
  const pending=await pendingTransport(f);
  try{
    const r=await boundedSettlement(pending.settled,4500);
    assert.equal(r.timedOut,undefined);
    assert.equal(r.error?.code,'MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY');
    assert.equal(pending.signal()?.aborted,true);
    assert.equal((await f.claims())[0].state,'CLAIMED_NON_REPLAYABLE');
    assert.equal((await f.claims())[0].candidate_digest,null);
      assert.equal((await f.ledgerDb.prepare('SELECT grant_id FROM module_lab_generation_revocations').first()).grant_id,grantId);
  }finally{pending.release();await pending.settled;}
});

test('unavailable cancellation ledger is reported as unconfirmed, never as durable revocation', {timeout:5000}, async t=>{
  const f=await generationFixture(t);await f.reserve();
  let attempts=0;
  const db={prepare(sql){
    if(sql.includes('INSERT INTO module_lab_generation_revocations')){attempts++;throw Error('write unavailable');}
    return f.ledgerDb.prepare(sql);
  }};
  const controller=new AbortController();
  const pending=await pendingTransport(f,controller.signal,{...f.env,MODULE_LAB_ADMISSION_DB:db});
  try{
    controller.abort();
    const r=await boundedSettlement(pending.settled,2000);
    assert.equal(r.error?.code,'MODULE_LAB_GENERATION_REVOCATION_UNCONFIRMED_DO_NOT_RETRY');
    assert.equal(attempts,1);
    assert.equal(await f.ledgerDb.prepare('SELECT grant_id FROM module_lab_generation_revocations').first(),null);
    assert.equal((await f.claims())[0].state,'CLAIMED_NON_REPLAYABLE');
    await assert.rejects(f.generate(),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  }finally{pending.release();await pending.settled;}
});

test('generation trust rotation during source or proof inspection forbids a durable claim',async t=>{
  const f=await generationFixture(t);await f.reserve();
  let reads=0;
  const rotating={...reader,read:async p=>{
    const row=await reader.read(p);
    if(++reads===3)f.env.MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI='rotated';
    return row;
  }};
  await assert.rejects(f.generate({reader:rotating}),{code:'MODULE_LAB_GENERATION_TRUST_CHANGED'});
  assert.equal((await f.claims()).length,0);assert.equal(f.receipts.length,0);
});
test('generation trust rotation after coordinator claim consumes and revokes without service dispatch',async t=>{
  for(const [field,value] of [
    ['MODULE_LAB_ISOLATED_GENERATION_ENABLED','false'],
    ['MODULE_LAB_AUTHORIZATION_STORE',{}],
    ['MEL_DEPLOYED_GIT_SHA','b'.repeat(40)],
    ['MODULE_LAB_ISOLATED_GENERATOR',{generateCandidate(){assert.fail('replacement invoked');}}],
  ]){
    const f=await generationFixture(t);await f.reserve();
    const env={...f.env};
    env.MODULE_LAB_ADMISSION_DB=wrappedDb(f.ledgerDb,/INSERT INTO module_lab_generation_claims/,()=>{env[field]=value;});
    await assert.rejects(f.generate({env}),{code:'MODULE_LAB_GENERATION_TRUST_CHANGED'});
    assert.equal(f.receipts.length,0);assert.equal(f.providerCalls.length,0);
    assert.equal((await f.claims())[0].state,'CLAIMED_NON_REPLAYABLE');
    assert.ok(await f.ledgerDb.prepare('SELECT grant_id FROM module_lab_generation_revocations WHERE grant_id=?').bind(grantId).first());
  }
});
test('isolated service trust rotation after dispatch CAS blocks the actual local adapter',async t=>{
  const f=await generationFixture(t);await f.reserve();
  let calls=0;
  const serviceEnv={...f.env,MODULE_LAB_ISOLATED_SERVICE_ENABLED:'true'};
  serviceEnv.MODULE_LAB_ADMISSION_DB=wrappedDb(f.ledgerDb,/UPDATE module_lab_generation_claims SET state='DISPATCHED_NON_REPLAYABLE'/,
    ()=>{serviceEnv.MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI='rotated';});
  const service=createModuleLabIsolatedGenerator({env:serviceEnv,reader,generateLocal:async()=>{
    calls++;return {status:'GENERATED',files:[{path,content:'changed'}]};
  }});
  await assert.rejects(f.generate({env:{...f.env,MODULE_LAB_ISOLATED_GENERATOR:service}}),
    {code:'MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY'});
  assert.equal(calls,0);assert.equal((await f.claims())[0].state,'DISPATCHED_NON_REPLAYABLE');
  assert.ok(await f.ledgerDb.prepare('SELECT grant_id FROM module_lab_generation_revocations WHERE grant_id=?').bind(grantId).first());
});
test('generation trust rotation in coordinator or isolated service during inference refuses candidate output',async t=>{
  for(const side of ['coordinator','service']){
    const f=await generationFixture(t);await f.reserve();
    const serviceEnv={...f.env,MODULE_LAB_ISOLATED_SERVICE_ENABLED:'true'};
    let calls=0;
    const service=createModuleLabIsolatedGenerator({env:serviceEnv,reader,generateLocal:async()=>{
      calls++;
      (side==='coordinator'?f.env:serviceEnv).MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI='rotated';
      return {status:'GENERATED',files:[{path,content:'changed'}]};
    }});
    f.env.MODULE_LAB_ISOLATED_GENERATOR=service;
    await assert.rejects(f.generate(),error=>['MODULE_LAB_GENERATION_TRUST_CHANGED','MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY'].includes(error.code));
    assert.equal(calls,1);assert.equal((await f.claims())[0].state,'DISPATCHED_NON_REPLAYABLE');
    assert.ok(await f.ledgerDb.prepare('SELECT grant_id FROM module_lab_generation_revocations WHERE grant_id=?').bind(grantId).first());
  }
});

test('private fetch binding connects the real coordinator and isolated dispatch gate exactly once',async t=>{
  const {createModuleLabPrivateEndpoint}=await import('../src/modules/module-lab-private-transport.js');
  const f=await generationFixture(t);await f.reserve();
  let requests=0,authorizations=0;
  const endpoint=createModuleLabPrivateEndpoint({generator:f.service,authorize:async request=>{
    authorizations++;assert.equal(request.method,'POST');return true;
  }});
  const binding={fetch:async(url,options)=>{
    requests++;assert.equal(url,'https://module-lab.internal/v1/generate');
    assert.equal(options.redirect,'manual');
    return endpoint.fetch(new Request(url,options));
  }};
  const env={...f.env,MODULE_LAB_ISOLATED_TRANSPORT_MODE:'private-fetch-v1',MODULE_LAB_ISOLATED_GENERATOR:binding};
  const candidate=await f.generate({env});
  assert.equal(candidate.status,'GENERATED_UNVERIFIED');
  assert.equal(candidate.activation_allowed,false);assert.equal(candidate.release_allowed,false);
  assert.equal(requests,1);assert.equal(authorizations,1);assert.equal(f.providerCalls.length,1);
  assert.equal((await f.claims())[0].state,'GENERATED_UNVERIFIED');
  await assert.rejects(f.generate({env}),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  assert.equal(requests,1);
});
test('private fetch binding refuses unauthorized service and does not fall back or replay',async t=>{
  const {createModuleLabPrivateEndpoint}=await import('../src/modules/module-lab-private-transport.js');
  const f=await generationFixture(t);await f.reserve();
  let requests=0;
  const endpoint=createModuleLabPrivateEndpoint({generator:f.service,authorize:async()=>false});
  const env={...f.env,MODULE_LAB_ISOLATED_TRANSPORT_MODE:'private-fetch-v1',
    MODULE_LAB_ISOLATED_GENERATOR:{fetch:async(url,options)=>{requests++;return endpoint.fetch(new Request(url,options));},
      generateCandidate(){assert.fail('mode must not fall back');}}};
  await assert.rejects(f.generate({env}),{code:'MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY'});
  assert.equal(requests,1);assert.equal(f.providerCalls.length,0);
  assert.ok(await f.ledgerDb.prepare('SELECT grant_id FROM module_lab_generation_revocations WHERE grant_id=?').bind(grantId).first());
  await assert.rejects(f.generate({env}),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  assert.equal(requests,1);
});

test('private fetch binding rejects tampering before dispatch and refuses an unrecognized mode',async t=>{
  const {createModuleLabPrivateEndpoint}=await import('../src/modules/module-lab-private-transport.js');
  const f=await generationFixture(t);await f.reserve();
  assert.throws(()=>createModuleLabPrivateEndpoint({generator:f.service}),{code:'MODULE_LAB_PRIVATE_TRANSPORT_NOT_CONFIGURED'});
  const endpoint=createModuleLabPrivateEndpoint({generator:f.service,authorize:()=>true});
  assert.equal((await endpoint.fetch(new Request('https://module-lab.internal/other'))).status,404);
  await assert.rejects(f.generate({env:{...f.env,MODULE_LAB_ISOLATED_TRANSPORT_MODE:'unknown'}}),
    {code:'MODULE_LAB_ISOLATED_GENERATOR_NOT_CONFIGURED'});
  assert.equal((await f.claims()).length,0);
  const binding={fetch:async(url,options)=>{
    const req=JSON.parse(new TextDecoder().decode(options.body));
    req.goal='tampered';
    return endpoint.fetch(new Request(url,{...options,body:JSON.stringify(req)}));
  }};
  await assert.rejects(f.generate({env:{...f.env,MODULE_LAB_ISOLATED_TRANSPORT_MODE:'private-fetch-v1',MODULE_LAB_ISOLATED_GENERATOR:binding}}),
    {code:'MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY'});
  assert.equal(f.providerCalls.length,0);
  assert.ok(await f.ledgerDb.prepare('SELECT grant_id FROM module_lab_generation_revocations WHERE grant_id=?').bind(grantId).first());
});
test('private fetch binding discards wrong response correlation and honors abort even when transport ignores signal',async t=>{
  const {createModuleLabPrivateTransport}=await import('../src/modules/module-lab-private-transport.js');
  const request={schema:'mel.module-lab.isolated-generation/v1',expires_at:Date.now()+60_000,cloud_fallback_allowed:false};
  const bad=createModuleLabPrivateTransport({fetch:()=>Response.json({status:'GENERATED',files:[]})});
  await assert.rejects(bad.generateCandidate(request),{code:'MODULE_LAB_PRIVATE_TRANSPORT_RESPONSE_INVALID'});
  const controller=new AbortController();let started;
  const running=new Promise(resolve=>{started=resolve;});
  let calls=0;
  const hung=createModuleLabPrivateTransport({fetch:()=>{calls++;started();return new Promise(()=>{});}});
  const pending=hung.generateCandidate(request,{signal:controller.signal});
  const rejected=assert.rejects(pending,{name:'AbortError'});
  await running;controller.abort();await rejected;assert.equal(calls,1);
});

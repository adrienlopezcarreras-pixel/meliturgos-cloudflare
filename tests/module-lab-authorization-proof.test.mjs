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

async function reservationFixture(t,{paused=false,ledgerEnabled=1}={}) {
  const ownerDb=sqliteD1({maintenanceFence:true}), ledgerDb=sqliteD1();
  t.after(()=>{ownerDb.close();ledgerDb.close()});
  const metadata={source:'runtime',paused,owner_stopped:paused,owner_control_version:42,updated_at:42};
  await ownerDb.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind('mel-autonomy-control',42,paused?'PAUSED':'RUNNING',JSON.stringify(metadata)).run();
  const controlHash=digest(autonomyControlCasValues(await readAutonomyControl(ownerDb),{exact:true}));
  for(const sql of ledgerSql.split(';').map(s=>s.trim()).filter(Boolean))await ledgerDb.prepare(sql).run();
  await ledgerDb.prepare('INSERT INTO module_lab_admission_control VALUES(1,?,?,?,?,?,?,?)')
    .bind(owner,sha,42,controlHash,ledgerEnabled,0,0).run();
  const f=envWith(await sign(baseGrant()));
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

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inspectModuleLabSourcePreflight } from '../src/modules/module-lab-source-inspection.js';
import { moduleLabAdmissionRequestIdentity, moduleLabAdmissionSigningBytes } from '../src/modules/module-lab-authorization-proof.js';

const sha = 'a'.repeat(40), path = 'src/modules/example.js', goal = 'Review exact code';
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
const args = {env:plainEnv,goal,paths:[path],reader,deployedSha:sha,actor:owner};
const inspection = (await inspectModuleLabSourcePreflight(args)).inspection;
const identity = await moduleLabAdmissionRequestIdentity({goal,inspection,executionPolicy:'DEFAULT'});
const baseGrant = () => ({grant_id:grantId,key_sha256:keySha,owner,repository:'owner/repo',branch:'main',source_sha:sha,
  goal_sha256:identity.goal_sha256,inspection_sha256:identity.inspection_sha256,execution_policy:'DEFAULT',
  module_id:'example',test_plan_sha256:'e'.repeat(64),issued_at:Date.now()-1000,expires_at:Date.now()+60_000});
async function sign(grant, key=keyPair.privateKey) {
  return {grant,signature:Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,moduleLabAdmissionSigningBytes(grant))).toString('base64')};
}
function envWith(value, {size,publicSpki=publicKey.toString('base64')}={}) {
  const calls=[];
  return {calls,env:{...plainEnv,MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI:publicSpki,
    MODULE_LAB_AUTHORIZATION_STORE:{get:async k=>{
      calls.push(k);
      if (value === null) return null;
      const bytes=Buffer.from(typeof value === 'string'?value:JSON.stringify(value));
      return {size:size??bytes.length,body:new Response(bytes).body};
    },put:()=>assert.fail('read only'),delete:()=>assert.fail('read only')},
    AI:{run:()=>assert.fail('no model')}}};
}
async function inspect(f, overrides={}) {
  return inspectModuleLabSourcePreflight({...args,env:f.env,authorizationId:grantId,...overrides});
}

test('actual ECDSA signature, exact pinned receipt and one server read; never grants generation/activation',async()=>{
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
  assert.deepEqual(f.calls,['module-lab/admission/v1/grant-1.json']);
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

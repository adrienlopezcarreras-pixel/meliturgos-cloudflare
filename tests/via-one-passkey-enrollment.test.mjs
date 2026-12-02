import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {createPasskeyEnrollment} from '../src/via-one/passkey-enrollment.js';
function fixture(){
 let now=1000,ctx={tenant_id:'tenant',workspace_id:'workspace',owner_id:'owner',device_id:'device',session_id:'session',approval_id:'approval',edition:'founder',method:'passkey',verified_at:1000,temporary:false,approved:true,user_handle:'A'.repeat(43)};
 let valid=true,uv=true,committed=[],rows=new Map(),callback=null,commitAllowed=true;
 const rpID='example.invalid',origin='https://example.invalid';
 const service=createPasskeyEnrollment({rpID,origin,cryptoProvider:webcrypto,now:()=>now,resolveEnrollment:async()=>ctx,
  webAuthn:{async generateRegistrationOptions(o){assert.equal(o.attestationType,'none');assert.equal(o.userID.length,32);return {challenge:'b'.repeat(43),rp:{id:o.rpID},user:{id:ctx.user_handle},authenticatorSelection:o.authenticatorSelection};},async verifyRegistrationResponse(o){assert.equal(o.requireUserVerification,true);assert.equal(o.expectedOrigin,origin);if(callback)callback();return {verified:valid,registrationInfo:{origin,rpID,userVerified:uv,credential:{id:'new-key',publicKey:new Uint8Array([1,2]),counter:0}}};}},
  challenges:{async create(r){rows.set(r.challenge_id,r);return true;},async consume(id,c,t){const r=rows.get(id);if(!r||JSON.stringify(r.context)!==JSON.stringify(c)||t>=r.expires_at)return null;rows.delete(id);return r;}},
  commitRegistration:async r=>{if(!commitAllowed)return false;committed.push(r);return true;}});
 return {service,committed,rows,response:{id:'new-key',rawId:'new-key',type:'public-key'},change:x=>ctx={...ctx,...x},advance:n=>now+=n,invalid:()=>valid=false,noUV:()=>uv=false,during:f=>callback=f,denyCommit:()=>commitAllowed=false};
}
async function finish(f){const r=await f.service.begin({});return f.service.finish({},{challenge_id:r.challenge_id,response:f.response});}
test('enrollment sends verified public key to trusted commit port',async()=>{
 const f=fixture(),r=await finish(f);assert.equal(r.state,'registered');assert.equal(r.execution_authorized,false);assert.equal(f.committed.length,1);assert.equal(f.committed[0].context.purpose,'passkey_enrollment');assert.deepEqual(f.committed[0].credential.publicKey,new Uint8Array([1,2]));
});
test('temporary session, missing consent and stale authentication denied',async()=>{
 for(const c of [{temporary:true},{approved:false},{verified_at:-300001},{method:'legacy_founder'}]){const f=fixture();f.change(c);await assert.rejects(f.service.begin({}),{code:'VIA_ENROLL_ADMISSION_DENIED'});assert.equal(f.rows.size,0);}
});
test('challenge cannot be used twice or from different owner',async()=>{
 const f=fixture(),r=await f.service.begin({}),input={challenge_id:r.challenge_id,response:f.response};f.change({owner_id:'other'});await assert.rejects(f.service.finish({},input),{code:'VIA_ENROLL_CHALLENGE_DENIED'});f.change({owner_id:'owner'});await f.service.finish({},input);await assert.rejects(f.service.finish({},input),{code:'VIA_ENROLL_CHALLENGE_DENIED'});assert.equal(f.committed.length,1);
});
test('expired challenge denied',async()=>{const f=fixture(),r=await f.service.begin({});f.advance(120000);await assert.rejects(f.service.finish({},{challenge_id:r.challenge_id,response:f.response}),{code:'VIA_ENROLL_CHALLENGE_DENIED'});});
test('verification failure and missing user verification never commit',async()=>{for(const method of ['invalid','noUV']){const f=fixture();f[method]();await assert.rejects(finish(f),{code:'VIA_ENROLL_VERIFICATION_FAILED'});assert.equal(f.committed.length,0);}});
test('session change during verification prevents write',async()=>{const f=fixture();f.during(()=>f.change({session_id:'other'}));await assert.rejects(finish(f),{code:'VIA_ENROLL_CONTEXT_CHANGED'});assert.equal(f.committed.length,0);});
test('commit admission failure never reports registration',async()=>{const f=fixture();f.denyCommit();await assert.rejects(finish(f),{code:'VIA_ENROLL_COMMIT_DENIED'});assert.equal(f.committed.length,0);});

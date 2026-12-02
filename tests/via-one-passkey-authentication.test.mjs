import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {createPasskeyAuthentication} from '../src/via-one/passkey-authentication.js';
function fixture(){
 let time=1000,ctx={tenant_id:'tenant',workspace_id:'workspace',owner_id:'owner',device_id:'device',binding_id:'browser-session',edition:'founder',temporary:true};
 let serial=0,advances=0,allow=true,uv=true,newCounter=2,credentialOwner='owner',duringVerify=null;
 const rows=new Map(),calls=[];
 const response={id:'credential',rawId:'credential',type:'public-key',response:{userHandle:'user-handle'}};
 const service=createPasskeyAuthentication({rpID:'example.invalid',origin:'https://example.invalid',cryptoProvider:webcrypto,now:()=>time,resolveContext:async()=>ctx,
 webAuthn:{async generateAuthenticationOptions(x){return {challenge:'a'.repeat(40)+String(++serial),rpId:x.rpID,userVerification:x.userVerification};},async verifyAuthenticationResponse(x){calls.push(x);if(duringVerify)duringVerify();return {verified:allow,authenticationInfo:{userVerified:uv,credentialID:'credential',origin:'https://example.invalid',rpID:'example.invalid',newCounter}};}},
 challenges:{async create(r){rows.set(r.challenge_id,r);return true;},async consume(id,c,t){const r=rows.get(id);if(!r||JSON.stringify(r.context)!==JSON.stringify(c)||t>=r.expires_at)return null;rows.delete(id);return r;}},
 credentials:{async find(){return {id:'credential',owner_id:credentialOwner,tenant_id:'tenant',active:true,publicKey:new Uint8Array([1]),counter:1,revision:'r1',userHandle:'user-handle'};},async advance(){advances++;return advances===1;}}});
 return {service,response,calls,advance:n=>time+=n,context:()=>ctx,change:x=>ctx={...ctx,...x},deny:()=>allow=false,noUV:()=>uv=false,rollback:()=>newCounter=1,wrongOwner:()=>credentialOwner='other',during:f=>duringVerify=f};
}
test('verified library result becomes scoped passkey proof',async()=>{
 const f=fixture(),r=await f.service.begin({});
 const p=await f.service.verify({},{challenge_id:r.challenge_id,response:f.response});
 assert.equal(p.method,'passkey');assert.equal(p.authentication_id,r.challenge_id);assert.equal(p.owner_id,'owner');
 assert.equal(f.calls[0].requireUserVerification,true);assert.equal(f.calls[0].expectedChallenge,r.options.challenge);assert.equal(f.calls[0].expectedOrigin,'https://example.invalid');
});
test('challenge is single use under concurrent verification',async()=>{
 const f=fixture(),r=await f.service.begin({}),input={challenge_id:r.challenge_id,response:f.response};
 const results=await Promise.allSettled([f.service.verify({},input),f.service.verify({},input)]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
});
test('expired or cross-device challenge is denied',async()=>{
 const f=fixture(),r=await f.service.begin({});
 f.change({device_id:'other'});await assert.rejects(f.service.verify({},{challenge_id:r.challenge_id,response:f.response}),{code:'VIA_PASSKEY_CHALLENGE_DENIED'});
 f.change({device_id:'device'});f.advance(120000);await assert.rejects(f.service.verify({},{challenge_id:r.challenge_id,response:f.response}),{code:'VIA_PASSKEY_CHALLENGE_DENIED'});
});
test('invalid signature result, missing user verification or counter replay fail',async()=>{
 for(const method of ['deny','noUV','rollback']){
  const f=fixture(),r=await f.service.begin({});f[method]();
  await assert.rejects(f.service.verify({},{challenge_id:r.challenge_id,response:f.response}),{code:'VIA_PASSKEY_VERIFICATION_FAILED'});
 }
});
test('credential owner and user handle must match',async()=>{
 for(const wrong of ['owner','handle']){
  const f=fixture(),r=await f.service.begin({});if(wrong==='owner')f.wrongOwner();else f.response.response.userHandle='other';
  await assert.rejects(f.service.verify({},{challenge_id:r.challenge_id,response:f.response}),{code:'VIA_PASSKEY_CREDENTIAL_DENIED'});
 }
});
test('session context change during verification invalidates proof',async()=>{
 const f=fixture(),r=await f.service.begin({});f.during(()=>f.change({binding_id:'new'}));
 await assert.rejects(f.service.verify({},{challenge_id:r.challenge_id,response:f.response}),{code:'VIA_PASSKEY_CONTEXT_CHANGED'});
});
test('competing credential update fails closed',async()=>{
 const f=fixture(),a=await f.service.begin({}),b=await f.service.begin({});
 await f.service.verify({},{challenge_id:a.challenge_id,response:f.response});
 await assert.rejects(f.service.verify({},{challenge_id:b.challenge_id,response:f.response}),{code:'VIA_PASSKEY_CREDENTIAL_CHANGED'});
});

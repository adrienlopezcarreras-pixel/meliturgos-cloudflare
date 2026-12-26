import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {receiptBytes,receiptSha256,independentKeyIdentity} from '../src/security/independent-signed-receipt.js';
import {requestIndependentTeacherReview,independentTeacherSigningTuple} from '../src/teachers/independent-teacher-exchange.js';
import {verifyLegacyPromotionQualification,legacyPromotionSigningTuple} from '../src/evolution/legacy-promotion-proof.js';
globalThis.crypto??=webcrypto;
const now=Date.now(),sha='a'.repeat(40),base='b'.repeat(40),hex='c'.repeat(64),repo='adrienlopezcarreras-pixel/meliturgos-cloudflare',branch='candidate/mel-clean-autonomy';
const {privateKey,publicKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const jwk=await crypto.subtle.exportKey('jwk',publicKey),keySha256=await independentKeyIdentity(jwk);
const sign=async tuple=>Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,receiptBytes(tuple))).toString('base64');
const request={type:'MEL_TEACHER_REVIEW_REQUEST',version:2,request_id:'req-1',target_sha:sha,inspection:{status:'COMPLETE',candidate_sha:sha,candidate_remote_verified:true,candidate_head_after:sha,evidence:[{sha}]}};
function teacher(transform=x=>x){
 let calls=0;
 const env={MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED:'true',MEL_INDEPENDENT_TEACHER_PUBLIC_JWK:JSON.stringify(jwk),MEL_INDEPENDENT_TEACHER_KEY_SHA256:keySha256,MEL_INDEPENDENT_TEACHER_SERVICE:{async fetch(url,opt){
  calls++;assert.equal(url,'https://teacher.internal/v1/review');assert.equal(opt.redirect,'manual'); const digest=await receiptSha256(new TextEncoder().encode(opt.body));
  assert.equal(opt.headers['x-mel-request-sha256'],digest);
  let p=transform({schema:'mel.teacher.independent-exchange/v1',key_sha256:keySha256,request_id:'req-1',target_sha:sha,request_sha256:digest,verdict:'APPROVE_PLAN',feedback:'reviewed',evidence_sha256:hex,issued_at:now,expires_at:now+60_000});
  p.signature=await sign(independentTeacherSigningTuple(p));return Response.json(p);
 }}};
 return {env,get calls(){return calls;}};
}
test('signed teacher receipt never grants development or release',async()=>{
 const t=teacher();const r=await requestIndependentTeacherReview({env:t.env,request,now:()=>now});assert.equal(r.status,'SIGNED_REVIEW_VERIFIED');assert.equal(r.development_allowed,false);assert.equal(r.activation_allowed,false);assert.equal(r.release_allowed,false);assert.equal(t.calls,1);
});
for(const [name,mutate] of [['target',p=>({...p,target_sha:base})],['digest',p=>({...p,request_sha256:'d'.repeat(64)})],['request id',p=>({...p,request_id:'other'})],['expiry',p=>({...p,expires_at:now})],['stale',p=>({...p,issued_at:now-1})]]){
 test('reject signed teacher '+name,async()=>assert.rejects(requestIndependentTeacherReview({env:teacher(mutate).env,request,now:()=>now})));
}
test('wrong trust key fails before dispatch',async()=>{const t=teacher();t.env.MEL_INDEPENDENT_TEACHER_KEY_SHA256=hex;await assert.rejects(requestIndependentTeacherReview({env:t.env,request}),{code:'INDEPENDENT_RECEIPT_KEY_MISMATCH'});assert.equal(t.calls,0);});
test('unverified inspection never dispatches',async()=>{const t=teacher();await assert.rejects(requestIndependentTeacherReview({env:t.env,request:{...request,inspection:{...request.inspection,candidate_remote_verified:false}}}));assert.equal(t.calls,0);});
test('unconfigured or disabled exchange fails closed',async()=>{const t=teacher();t.env.MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED='false';await assert.rejects(requestIndependentTeacherReview({env:t.env,request}));assert.equal(t.calls,0);});
test('deadline enforced for noncooperative fetch',async()=>{const t=teacher();t.env.MEL_INDEPENDENT_TEACHER_SERVICE.fetch=()=>new Promise(()=>{});await assert.rejects(requestIndependentTeacherReview({env:t.env,request,timeoutMs:15}),{code:'TEACHER_EXCHANGE_DEADLINE'});});
test('oversize response rejected',async()=>{const t=teacher();t.env.MEL_INDEPENDENT_TEACHER_SERVICE.fetch=()=>new Response('x'.repeat(16385));await assert.rejects(requestIndependentTeacherReview({env:t.env,request}),{code:'TEACHER_EXCHANGE_RESPONSE_TOO_LARGE'});});
const proof={schema:'mel.legacy-promotion.qualification/v1',key_sha256:keySha256,repository:repo,branch,base_sha:base,candidate_sha:sha,ci_run_id:42,ci_run_attempt:2,owner_control_version:1,owner_control_revision:now,review_sha256:hex,security_sha256:hex,provenance_sha256:hex,rollback_sha256:hex,issued_at:now,expires_at:now+60_000};
proof.signature=await sign(legacyPromotionSigningTuple(proof));
const ctx={proof,context:{repository:repo,branch,base_sha:base,candidate_sha:sha},ci:{id:42,run_attempt:2,repository:{full_name:repo},head_repository:{full_name:repo},head_branch:branch,head_sha:sha,path:'.github/workflows/full-candidate-ci.yml',status:'completed',conclusion:'success'},control:{owner_stopped:false,paused:false,max_autonomy:true,max2_delivery:'LEGACY',owner_control_version:1,updated_at:now},jwk,keySha256,now};
test('legacy qualification is not promotion authorization',async()=>{const r=await verifyLegacyPromotionQualification(ctx);assert.equal(r.status,'QUALIFICATION_RECEIPT_VERIFIED');assert.equal(r.promotion_allowed,false);assert.equal(r.release_allowed,false);});
for(const [name,override] of [
 ['STOP',{control:{...ctx.control,owner_stopped:true}}],['missing STOP evidence',{control:{...ctx.control,owner_stopped:undefined}}],['owner revision',{control:{...ctx.control,updated_at:now+1}}],['CI attempt',{ci:{...ctx.ci,run_attempt:1}}],['CI failure',{ci:{...ctx.ci,conclusion:'failure'}}],['fork CI',{ci:{...ctx.ci,head_repository:{full_name:'other/repo'}}}],['candidate',{context:{...ctx.context,candidate_sha:base}}],['expired',{now:now+60000}],['signature tampering',{proof:{...proof,review_sha256:'d'.repeat(64)}}],['key mismatch',{keySha256:hex}]]){
 test('reject legacy '+name,async()=>assert.rejects(verifyLegacyPromotionQualification({...ctx,...override})));
}
test('teacher signature tamper is rejected',async()=>{
 const t=teacher();const fetch=t.env.MEL_INDEPENDENT_TEACHER_SERVICE.fetch;
 t.env.MEL_INDEPENDENT_TEACHER_SERVICE.fetch=async(...args)=>{const p=await (await fetch(...args)).json();p.feedback='altered';return Response.json(p);};
 await assert.rejects(requestIndependentTeacherReview({env:t.env,request,now:()=>now}),{code:'INDEPENDENT_RECEIPT_SIGNATURE_INVALID'});
});
test('teacher abort never returns approval',async()=>{
 const t=teacher();const controller=new AbortController();
 t.env.MEL_INDEPENDENT_TEACHER_SERVICE.fetch=()=>new Promise(()=>{});
 const result=requestIndependentTeacherReview({env:t.env,request,signal:controller.signal});
 controller.abort();await assert.rejects(result,{name:'AbortError'});
});
test('offline legacy CLI verifies supplied evidence but never authorizes promotion',async()=>{
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {spawnSync}=await import('node:child_process');const {fileURLToPath}=await import('node:url');
 const dir=await mkdtemp(join(tmpdir(),'mel-qualification-'));
 try{
  const evidence=join(dir,'evidence.json'),anchor=join(dir,'anchor.json');
  await writeFile(evidence,JSON.stringify({proof,context:ctx.context,ci:ctx.ci,control:ctx.control}));
  await writeFile(anchor,JSON.stringify({jwk,keySha256}));
  const cli=fileURLToPath(new URL('../scripts/verify-legacy-promotion-qualification.mjs',import.meta.url));
  let run=spawnSync(process.execPath,[cli,evidence,anchor],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(JSON.parse(run.stdout).promotion_allowed,false);
  await writeFile(anchor,JSON.stringify({jwk,keySha256:hex}));
  run=spawnSync(process.execPath,[cli,evidence,anchor],{encoding:'utf8'});
  assert.equal(run.status,1);assert.equal(JSON.parse(run.stderr).promotion_allowed,false);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('teacher redirects are never followed or accepted',async()=>{
 const t=teacher();let calls=0;
 t.env.MEL_INDEPENDENT_TEACHER_SERVICE.fetch=async (url,opt)=>{calls++;assert.equal(opt.redirect,'manual');return new Response(null,{status:302,headers:{location:'https://untrusted.invalid'}});};
 await assert.rejects(requestIndependentTeacherReview({env:t.env,request}),{code:'TEACHER_EXCHANGE_RESPONSE_INVALID'});
 assert.equal(calls,1);
});

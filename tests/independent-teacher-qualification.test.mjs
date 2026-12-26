import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {qualifyIndependentTeacher} from '../src/teachers/independent-teacher-qualification.js';
import {independentTeacherSigningTuple} from '../src/teachers/independent-teacher-exchange.js';
import {receiptBytes,receiptSha256,independentKeyIdentity} from '../src/security/independent-signed-receipt.js';
globalThis.crypto??=webcrypto;
const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare',branch='candidate/mel-clean-autonomy',sha='a'.repeat(40);
const path='src/example.js',source='export const value = 42;\n',blob=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0'+source).digest('hex');
const {privateKey,publicKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const jwk=await crypto.subtle.exportKey('jwk',publicKey),keySha256=await independentKeyIdentity(jwk);
function fixture({wrongHead=false,wrongBlob=false}={}){
 let heads=0,reads=0,dispatch=0;
 const env={MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch,MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED:'true',MEL_INDEPENDENT_TEACHER_PUBLIC_JWK:JSON.stringify(jwk),MEL_INDEPENDENT_TEACHER_KEY_SHA256:keySha256,MEL_INDEPENDENT_TEACHER_SERVICE:{async fetch(_,opt){
  dispatch++;const r=JSON.parse(opt.body);assert.equal(r.target_sha,sha);
  assert.deepEqual(r.inspection.evidence,[{kind:'CODE_READ',path,sha:blob,bytes:Buffer.byteLength(source),branch,repository,source_ref:sha}]);
  assert.equal(heads,2);assert.equal(reads,1);
  const now=Date.now(),proof={schema:'mel.teacher.independent-exchange/v1',key_sha256:keySha256,request_id:r.request_id,target_sha:sha,request_sha256:await receiptSha256(new TextEncoder().encode(opt.body)),verdict:'NEEDS_CHANGES',feedback:'fixture',evidence_sha256:'c'.repeat(64),issued_at:now,expires_at:now+60_000};
  proof.signature=Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,receiptBytes(independentTeacherSigningTuple(proof)))).toString('base64');
  return Response.json(proof);
 }}};
 const fetchImpl=async url=>{
  const u=new URL(url);assert.equal(u.origin,'https://api.github.com');
  if(u.pathname.includes('/git/ref/heads/')){heads++;return Response.json({object:{sha:wrongHead&&heads===2?'b'.repeat(40):sha}});}
  if(u.pathname.endsWith('/contents/'+path)){reads++;assert.equal(u.searchParams.get('ref'),sha);return Response.json({type:'file',path,sha:wrongBlob?'b'.repeat(40):blob,size:Buffer.byteLength(source),encoding:'base64',content:Buffer.from(source).toString('base64')});}
  throw Error('unexpected GET '+url);
 };
 return {params:{env,job:{candidate_branch:branch},candidate:{repository,branch,sha},requested:{status:'COMPLETE',evidence:[{path,sha:'f'.repeat(40),bytes:0}]},fetchImpl},get dispatched(){return dispatch;}};
}
test('qualification uses exact remote Git blobs, not caller evidence',async()=>{const f=fixture();const r=await qualifyIndependentTeacher(f.params);assert.equal(r.review_verdict,'NEEDS_CHANGES');assert.equal(r.release_allowed,false);assert.equal(f.dispatched,1);});
test('candidate movement during inspection blocks Teacher dispatch',async()=>{const f=fixture({wrongHead:true});await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.dispatched,0);});
test('forged Git blob blocks Teacher dispatch',async()=>{const f=fixture({wrongBlob:true});await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.dispatched,0);});

import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {inspectIndependentTeacherCandidate} from '../src/teachers/independent-review-inspection.js';
import {qualifyIndependentTeacher} from '../src/teachers/independent-teacher-qualification.js';

const sha='a'.repeat(40), repository='fixture/teacher-review', branch='candidate/isolated',path='src/example.js';
const source='export const value = 42;\n';
const hash=v=>createHash('sha256').update(v).digest('hex');
const blob=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0').update(source).digest('hex');
function setup({duringGit,duringReview}={}){
  const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const jwk=pair.publicKey.export({format:'jwk'}),key=hash(JSON.stringify(['EC','P-256',jwk.x,jwk.y]));
  const calls=[];let dispatches=0;
  const service={async fetch(url,opt){
    dispatches++;
    assert.equal(url,'https://teacher.internal/v1/review');
    const req=JSON.parse(opt.body),digest=hash(opt.body),now=Date.now();
    const r={schema:'mel.teacher.independent-exchange/v1',key_sha256:key,request_id:req.request_id,target_sha:sha,
      request_sha256:digest,verdict:'NEEDS_CHANGES',feedback:'Independent fixture result.',
      evidence_sha256:hash('fixture evidence'),issued_at:now,expires_at:now+60_000};
    const tuple=[r.schema,r.key_sha256,r.request_id,r.target_sha,r.request_sha256,r.verdict,r.feedback,r.evidence_sha256,r.issued_at,r.expires_at];
    r.signature=sign('sha256',Buffer.from(JSON.stringify(tuple)),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
    duringReview?.(env);
    return Response.json(r);
  }};
  const env={MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch,MEL_GITHUB_TOKEN:'fixture-token',
    MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED:'true',MEL_INDEPENDENT_TEACHER_PUBLIC_JWK:JSON.stringify(jwk),
    MEL_INDEPENDENT_TEACHER_KEY_SHA256:key,MEL_INDEPENDENT_TEACHER_SERVICE:service};
  const params={env,job:{candidate_branch:branch},candidate:{repository,branch,sha},requested:{status:'COMPLETE',evidence:[{path}]},
    fetchImpl:async(url,opt)=>{
      const u=new URL(url); calls.push({url,authorization:opt.headers?.authorization});
      if(calls.length===1)duringGit?.(env);
      if(u.pathname.includes('/git/ref/heads/'))return Response.json({object:{sha}});
      return Response.json({type:'file',path,sha:blob,size:Buffer.byteLength(source),encoding:'base64',content:Buffer.from(source).toString('base64')});
    }};
  return {params,calls,dispatches:()=>dispatches};
}
const changes={
  binding:e=>{e.MEL_INDEPENDENT_TEACHER_SERVICE={fetch:e.MEL_INDEPENDENT_TEACHER_SERVICE.fetch};},
  key:e=>{e.MEL_INDEPENDENT_TEACHER_KEY_SHA256='f'.repeat(64);},
  jwk:e=>{e.MEL_INDEPENDENT_TEACHER_PUBLIC_JWK+=' ';},
  switch:e=>{e.MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED='false';},
  token:e=>{e.MEL_GITHUB_TOKEN='different-fixture-token';},
  repository:e=>{e.MEL_GITHUB_REPOSITORY='fixture/other';},
  branch:e=>{e.MEL_GITHUB_BRANCH='candidate/other';},
  teacherBranch:e=>{e.MEL_TEACHER_BRANCH='candidate/other';},
};
for(const [name,change] of Object.entries(changes)){
  test('changing '+name+' during inspection prevents any further read or review',async()=>{
    const f=setup({duringGit:change});
    await assert.rejects(qualifyIndependentTeacher(f.params),{code:'TEACHER_QUALIFICATION_TRUST_CHANGED'});
    assert.equal(f.calls.length,1);assert.equal(f.dispatches(),0);
  });
}
test('direct inspection refuses token rotation before any further fetch',async()=>{
  const f=setup({duringGit:changes.token});
  await assert.rejects(inspectIndependentTeacherCandidate(f.params),{code:'TEACHER_QUALIFICATION_TRUST_CHANGED'});
  assert.equal(f.calls.length,1);assert.equal(f.dispatches(),0);
});
test('Git trust rotation during signed review invalidates stale result',async()=>{
  const f=setup({duringReview:changes.branch});
  await assert.rejects(qualifyIndependentTeacher(f.params),{code:'TEACHER_QUALIFICATION_TRUST_CHANGED'});
  assert.equal(f.calls.length,3);assert.equal(f.dispatches(),1);
});
test('stable trust preserves signed diagnostic review with no activation authority',async()=>{
  const f=setup();const r=await qualifyIndependentTeacher(f.params);
  assert.equal(r.status,'SIGNED_REVIEW_VERIFIED');assert.equal(r.target_sha,sha);
  assert.equal(r.development_allowed,false);assert.equal(r.activation_allowed,false);assert.equal(r.release_allowed,false);
  assert.equal(f.calls.length,3);assert.equal(f.dispatches(),1);
});

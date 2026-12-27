import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign as cryptoSign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createIndependentTeacherPrivateEndpoint} from '../src/teachers/independent-teacher-private-endpoint.js';
import {qualifyIndependentTeacher} from '../src/teachers/independent-teacher-qualification.js';

const sha='a'.repeat(40), repository='fixture/teacher-review', branch='candidate/isolated',path='src/example.js';
const source='export const value = 42;\n', evidence='review fixture: exact pinned candidate';
const hash=v=>createHash('sha256').update(v).digest('hex');
const blob=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0').update(source).digest('hex');
function setup(t,{reviewHook,signHook,mutate,authorizeHook,serviceGitHook}={}){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(readFileSync(new URL('../scripts/sql/independent-teacher-review-ledger.sql',import.meta.url),'utf8'));
  const d1={prepare(sql){return {bind(...args){return {async run(){return {success:true,meta:{changes:Number(db.prepare(sql).run(...args).changes)}};}};}};}};
  const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const jwk=pair.publicKey.export({format:'jwk'}),key=hash(JSON.stringify(['EC','P-256',jwk.x,jwk.y]));
  const common={MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch,
    MEL_INDEPENDENT_TEACHER_PUBLIC_JWK:JSON.stringify(jwk),MEL_INDEPENDENT_TEACHER_KEY_SHA256:key};
  const serviceEnv={...common,MEL_GITHUB_TOKEN:'separate-service-fixture-token',
    MEL_INDEPENDENT_TEACHER_SERVICE_ENABLED:'true',MEL_INDEPENDENT_TEACHER_REVIEW_DB:d1};
  const stats={clientGit:0,serviceGit:0,auth:0,review:0,sign:0};let original;
  const git=(kind,hook)=>async (url,opt)=>{
    stats[kind]++;hook?.(stats[kind],serviceEnv);
    assert.ok(opt.signal);
    const u=new URL(url);
    if(u.pathname.includes('/git/ref/heads/'))return Response.json({object:{sha}});
    return Response.json({type:'file',path,sha:blob,size:Buffer.byteLength(source),encoding:'base64',content:Buffer.from(source).toString('base64')});
  };
  const endpoint=createIndependentTeacherPrivateEndpoint({env:serviceEnv,fetchImpl:git('serviceGit',serviceGitHook),
    authorize:async({identity,request,signal})=>{stats.auth++;assert.equal(identity.target_sha,sha);assert.equal(request.method,'POST');assert.ok(signal);
      return authorizeHook?authorizeHook(stats.auth):true;},
    review:async({candidate,inspection,signal})=>{stats.review++;assert.equal(candidate.sha,sha);assert.equal(inspection.evidence[0].sha,blob);assert.ok(signal);
      if(reviewHook)await reviewHook(serviceEnv,signal);
      return {verdict:'NEEDS_CHANGES',feedback:'fixture review',evidence};},
    sign:async({bytes})=>{stats.sign++;return signHook?signHook(bytes):cryptoSign('sha256',bytes,{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');}
  });
  const service={async fetch(url,opt){original={url,opt};const next=mutate?mutate(opt):opt;return endpoint.fetch(new Request(url,next));}};
  const params={env:{...common,MEL_GITHUB_TOKEN:'client-fixture-token',MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED:'true',
    MEL_INDEPENDENT_TEACHER_SERVICE:service},job:{candidate_branch:branch},candidate:{repository,branch,sha},
    requested:{status:'COMPLETE',evidence:[{path}]},fetchImpl:git('clientGit')};
  const rows=()=>db.prepare('SELECT * FROM independent_teacher_review_ledger').all();
  return {params,endpoint,serviceEnv,stats,rows,replay:()=>endpoint.fetch(new Request(original.url,{...original.opt,signal:undefined}))};
}
test('real client + private endpoint + SQLite + P256; replay rejected, no development authority',async t=>{
  const f=setup(t);const result=await qualifyIndependentTeacher(f.params);
  assert.equal(result.status,'SIGNED_REVIEW_VERIFIED');assert.equal(result.evidence_sha256,hash(evidence));
  assert.equal(result.development_allowed,false);assert.equal(result.activation_allowed,false);assert.equal(result.release_allowed,false);
  assert.equal(f.stats.clientGit,3);assert.equal(f.stats.serviceGit,3);assert.equal(f.stats.review,1);assert.equal(f.stats.sign,1);
  const [row]=f.rows();assert.equal(row.state,'REVIEWED_DIAGNOSTIC');assert.equal(row.evidence,evidence);
  assert.equal(row.receipt_sha256,result.receipt_sha256);assert.equal((await f.replay()).status,409);
  assert.equal(f.stats.review,1);assert.equal(f.stats.sign,1);assert.equal(f.rows().length,1);
});
test('digest mismatch rejected before authority, Git or admission',async t=>{
  const f=setup(t,{mutate:o=>({...o,body:o.body+' '})});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.auth,0);assert.equal(f.stats.serviceGit,0);assert.equal(f.rows().length,0);
});
test('false blob metadata with recomputed request digest rejected by separate Git inspection',async t=>{
  const f=setup(t,{mutate:o=>{const r=JSON.parse(o.body);r.inspection.evidence[0].sha='f'.repeat(40);
    const body=JSON.stringify(r);return {...o,body,headers:{...o.headers,'x-mel-request-sha256':hash(body)}};}});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.serviceGit,3);assert.equal(f.stats.review,0);assert.equal(f.rows().length,0);
});
test('revoked authorization during review consumes claim but refuses signature',async t=>{
  const f=setup(t,{authorizeHook:n=>n<=3});await assert.rejects(qualifyIndependentTeacher(f.params));
  assert.equal(f.stats.review,1);assert.equal(f.stats.sign,0);assert.equal(f.rows()[0].state,'CLAIMED_NON_REPLAYABLE');
  assert.equal((await f.replay()).status,403);assert.equal(f.stats.review,1);
});
test('wrong signer fails verification and cannot replay',async t=>{
  const f=setup(t,{signHook:()=>Buffer.alloc(64).toString('base64')});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.sign,1);
  assert.equal(f.rows()[0].state,'CLAIMED_NON_REPLAYABLE');assert.equal((await f.replay()).status,409);assert.equal(f.stats.review,1);
});
test('trust rotation during independent Git stops before admission',async t=>{
  const f=setup(t,{serviceGitHook:(n,e)=>{if(n===1)e.MEL_INDEPENDENT_TEACHER_SERVICE_ENABLED='false';}});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.serviceGit,1);assert.equal(f.stats.review,0);assert.equal(f.rows().length,0);
});
test('absent opt-in and absent authorizer fail closed',async t=>{
  const f=setup(t);f.serviceEnv.MEL_INDEPENDENT_TEACHER_SERVICE_ENABLED='false';
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.serviceGit,0);assert.equal(f.rows().length,0);
  f.serviceEnv.MEL_INDEPENDENT_TEACHER_SERVICE_ENABLED='true';
  assert.equal((await createIndependentTeacherPrivateEndpoint({env:f.serviceEnv}).fetch(new Request('https://teacher.internal/v1/review',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}))).status,503);
});
test('caller STOP during active reviewer produces no receipt; durable claim blocks replay',async t=>{
  const controller=new AbortController();let release,entered;
  const active=new Promise(resolve=>entered=resolve);
  const f=setup(t,{reviewHook:async()=>{entered();await new Promise(resolve=>release=resolve);}});
  const pending=qualifyIndependentTeacher({...f.params,signal:controller.signal});
  await active;controller.abort();await assert.rejects(pending);release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.stats.sign,0);assert.equal(f.rows()[0].state,'CLAIMED_NON_REPLAYABLE');
  assert.equal((await f.replay()).status,409);assert.equal(f.stats.review,1);
});
test('concurrent duplicate cannot dispatch while first reviewer is active',async t=>{
  let release,entered;
  const active=new Promise(resolve=>entered=resolve);
  const f=setup(t,{reviewHook:async()=>{entered();await new Promise(resolve=>release=resolve);}});
  const pending=qualifyIndependentTeacher(f.params);
  await active;
  assert.equal((await f.replay()).status,409);
  assert.equal(f.stats.review,1);release();
  assert.equal((await pending).status,'SIGNED_REVIEW_VERIFIED');assert.equal(f.stats.sign,1);
});

function framedBytes(body,empty=false,tiny=false){
  const bytes=new TextEncoder().encode(body);
  return new ReadableStream({start(c){if(empty)c.enqueue(new Uint8Array());if(tiny){for(const b of bytes)c.enqueue(Uint8Array.of(b))}else c.enqueue(bytes);c.close()}});
}
test('Teacher empty request fragment is refused before authority or durable claim',async t=>{
  const f=setup(t,{mutate:o=>({...o,body:framedBytes(o.body,true),duplex:'half'})});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.auth,0);assert.equal(f.stats.review,0);assert.equal(f.rows().length,0);
});
test('Teacher empty fragment in signed correlated response is refused by client',async t=>{
  const f=setup(t),service=f.params.env.MEL_INDEPENDENT_TEACHER_SERVICE,fetch=service.fetch.bind(service);
  service.fetch=async(...args)=>{const response=await fetch(...args);return new Response(framedBytes(await response.text(),true),{headers:response.headers,status:response.status})};
  await assert.rejects(qualifyIndependentTeacher(f.params),{code:'TEACHER_EXCHANGE_RESPONSE_INVALID'});
  assert.equal(f.stats.review,1);assert.equal(f.stats.sign,1);assert.equal(f.rows()[0].state,'REVIEWED_DIAGNOSTIC');
});
test('Teacher legitimate fragmented request and signed response preserve normal review',async t=>{
  const f=setup(t,{mutate:o=>({...o,body:framedBytes(o.body,false,true),duplex:'half'})}),service=f.params.env.MEL_INDEPENDENT_TEACHER_SERVICE,fetch=service.fetch.bind(service);
  service.fetch=async(...args)=>{const response=await fetch(...args);return new Response(framedBytes(await response.text(),false,true),{headers:response.headers,status:response.status})};
  const r=await qualifyIndependentTeacher(f.params);assert.equal(r.status,'SIGNED_REVIEW_VERIFIED');assert.equal(r.release_allowed,false);assert.equal(f.stats.review,1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign as cryptoSign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createIndependentTeacherPrivateEndpoint} from '../src/teachers/independent-teacher-private-endpoint.js';
import {continueIndependentTeacherQualification} from '../src/teachers/independent-teacher-async-store.js';
import {requestIndependentTeacherReview} from '../src/teachers/independent-teacher-exchange.js';
import {companionTeacherSigningTuple} from '../src/teachers/companion-teacher-review.js';
import {qualifyIndependentTeacher} from '../src/teachers/independent-teacher-qualification.js';

const sha='a'.repeat(40), repository='fixture/teacher-review', branch='candidate/isolated',path='src/example.js';
const source='export const value = 42;\n', evidence='review fixture: exact pinned candidate';
const hash=v=>createHash('sha256').update(v).digest('hex');
const blob=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0').update(source).digest('hex');
function setup(t,{reviewHook,signHook,mutate,authorizeHook,serviceGitHook,companion=false,relayHook,asyncMode=false}={}){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(readFileSync(new URL('../scripts/sql/independent-teacher-review-ledger.sql',import.meta.url),'utf8'));
  db.exec(readFileSync(new URL('../scripts/sql/independent-teacher-async-ledger.sql',import.meta.url),'utf8'));
  const d1For=database=>({prepare(sql){return {bind(...args){return {async first(){return database.prepare(sql).get(...args)??null;},async run(){return {success:true,meta:{changes:Number(database.prepare(sql).run(...args).changes)}};}};}};}});
  const d1=d1For(db);
  const clientDb=new DatabaseSync(':memory:');t.after(()=>clientDb.close());
  clientDb.exec(readFileSync(new URL('../scripts/sql/independent-teacher-async-client.sql',import.meta.url),'utf8'));
  const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const jwk=pair.publicKey.export({format:'jwk'}),key=hash(JSON.stringify(['EC','P-256',jwk.x,jwk.y]));
  const common={MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch,
    MEL_INDEPENDENT_TEACHER_PUBLIC_JWK:JSON.stringify(jwk),MEL_INDEPENDENT_TEACHER_KEY_SHA256:key};
  const serviceEnv={...common,MEL_GITHUB_TOKEN:'separate-service-fixture-token',
    MEL_INDEPENDENT_TEACHER_SERVICE_ENABLED:'true',MEL_INDEPENDENT_TEACHER_REVIEW_DB:d1};
  let epoch='first_epoch';
  const stats={clientGit:0,serviceGit:0,auth:0,review:0,sign:0,relay:0,dispatch:0,complete:0};let original;
  if(asyncMode)serviceEnv.MEL_COMPANION_TEACHER_ASYNC_ENABLED='true';
  if(companion){
    const relay=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const relayJwk=relay.publicKey.export({format:'jwk'});
    const relayKey=hash(JSON.stringify(['EC','P-256',relayJwk.x,relayJwk.y]));
    Object.assign(serviceEnv,{MEL_COMPANION_TEACHER_ENABLED:'true',
      MEL_COMPANION_TEACHER_PUBLIC_JWK:JSON.stringify(relayJwk),MEL_COMPANION_TEACHER_KEY_SHA256:relayKey,
      MEL_COMPANION_TEACHER_OAUTH_ISSUER:'https://preview-issuer.example',MEL_COMPANION_TEACHER_OAUTH_AUDIENCE:'https://teacher.example/mcp',
      MEL_COMPANION_TEACHER_OAUTH_SUBJECT:'fixture-reviewer',
      MEL_COMPANION_TEACHER_SERVICE:{async fetch(url,opt){
        stats.relay++;
        const phase=url.endsWith('/dispatch')?'dispatch':url.endsWith('/complete')?'complete':'sync';
        if(phase!=='sync')stats[phase]++;
        assert.equal(url,'https://companion-teacher.internal/v1/review'+(phase==='sync'?'':'/'+phase));assert.equal(opt.redirect,'manual');
        assert.equal(opt.method,'POST');assert.ok(opt.signal);assert.deepEqual(Object.keys(opt.headers),['content-type']);
        const input=JSON.parse(opt.body);assert.equal(input.provider,'chatgpt-companion');
        assert.equal(input.target_sha,sha);assert.equal(input.manifest_sha256,hash(JSON.stringify(input.manifest)));
        assert.deepEqual(input.manifest.files,[{path,sha:blob,bytes:Buffer.byteLength(source)}]);
        const pending=()=>Response.json({schema:input.schema,provider:input.provider,request_id:input.request_id,
          target_sha:input.target_sha,request_sha256:input.request_sha256,manifest_sha256:input.manifest_sha256,status:'PENDING'},{status:202});
        const issued=Date.now();const reply={schema:input.schema,provider:input.provider,key_sha256:relayKey,
          request_id:input.request_id,target_sha:input.target_sha,request_sha256:input.request_sha256,manifest_sha256:input.manifest_sha256,
          issuer:serviceEnv.MEL_COMPANION_TEACHER_OAUTH_ISSUER,audience:serviceEnv.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE,
          subject:serviceEnv.MEL_COMPANION_TEACHER_OAUTH_SUBJECT,scope:'mel:teacher:review',verdict:'NEEDS_CHANGES',
          feedback:'fixture relay review',evidence:'fixture read exact blob',issued_at:issued,expires_at:issued+60_000};
        const signReply=()=>{reply.signature=cryptoSign('sha256',Buffer.from(JSON.stringify(companionTeacherSigningTuple(reply))),
          {key:relay.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');};
        if(relayHook){const result=await relayHook({reply,signReply,env:serviceEnv,signal:opt.signal,phase,pending,input});if(result)return result;}
        if(phase==='dispatch')return pending();
        signReply();return Response.json(reply);
      }}});
  }
  const git=(kind,hook)=>async (url,opt)=>{
    stats[kind]++;hook?.(stats[kind],serviceEnv);
    assert.ok(opt.signal);
    const u=new URL(url);
    if(u.pathname.includes('/git/ref/heads/'))return Response.json({object:{sha}});
    return Response.json({type:'file',path,sha:blob,size:Buffer.byteLength(source),encoding:'base64',content:Buffer.from(source).toString('base64')});
  };
  const endpoint=createIndependentTeacherPrivateEndpoint({env:serviceEnv,getAuthorizationEpoch:async()=>epoch,fetchImpl:git('serviceGit',serviceGitHook),
    authorize:async({identity,request,signal})=>{stats.auth++;assert.equal(identity.target_sha,sha);assert.equal(request.method,'POST');assert.ok(signal);
      return authorizeHook?authorizeHook(stats.auth):true;},
    review:async({candidate,inspection,signal})=>{stats.review++;assert.equal(candidate.sha,sha);assert.equal(inspection.evidence[0].sha,blob);assert.ok(signal);
      if(reviewHook)await reviewHook(serviceEnv,signal);
      return {verdict:'NEEDS_CHANGES',feedback:'fixture review',evidence};},
    sign:async({bytes})=>{stats.sign++;return signHook?signHook(bytes):cryptoSign('sha256',bytes,{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');}
  });
  const service={async fetch(url,opt){original={url,opt};const next=mutate?mutate(opt):opt;return endpoint.fetch(new Request(url,next));}};
  const params={env:{...common,...(asyncMode?{MEL_INDEPENDENT_TEACHER_ASYNC_ENABLED:'true',MEL_INDEPENDENT_TEACHER_ASYNC_REQUEST_DB:d1For(clientDb)}:{}),MEL_GITHUB_TOKEN:'client-fixture-token',MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED:'true',
    MEL_INDEPENDENT_TEACHER_SERVICE:service},job:{candidate_branch:branch,...(asyncMode?{id:'job-async',optional_context:{target_sha:sha}}:{})},candidate:{repository,branch,sha},
    requested:{status:'COMPLETE',evidence:[{path}]},fetchImpl:git('clientGit')};
  const rows=()=>db.prepare('SELECT * FROM independent_teacher_review_ledger').all();
  return {params,endpoint,serviceEnv,stats,rows,db,clientDb,clientRows:()=>clientDb.prepare('SELECT * FROM independent_teacher_async_request').all(),setEpoch:value=>{epoch=value;},asyncRows:()=>db.prepare('SELECT * FROM independent_teacher_async_ledger').all(),replay:()=>endpoint.fetch(new Request(original.url,{...original.opt,signal:undefined}))};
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


test('Companion private relay + exact Git + two distinct P256 keys + SQLite ledger; no fallback or release grant',async t=>{
  const f=setup(t,{companion:true});const result=await qualifyIndependentTeacher(f.params);
  assert.equal(result.status,'SIGNED_REVIEW_VERIFIED');assert.equal(result.release_allowed,false);
  assert.equal(f.stats.review,0);assert.equal(f.stats.relay,1);assert.equal(f.stats.sign,1);
  const [row]=f.rows();const proof=JSON.parse(row.evidence);
  assert.equal(proof.provider,'chatgpt-companion');assert.equal(proof.scope,'mel:teacher:review');
  assert.equal(proof.target_sha,sha);assert.equal(proof.request_sha256,row.request_sha256);
  assert.equal(hash(row.evidence),result.evidence_sha256);
  assert.equal((await f.replay()).status,409);assert.equal(f.stats.relay,1);
});
for (const [field,value] of [
  ['target_sha','f'.repeat(40)],['request_sha256','f'.repeat(64)],['request_id','wrong'],
  ['manifest_sha256','f'.repeat(64)],['issuer','https://production.example'],['audience','https://wrong.example'],
  ['subject','other'],['scope','companion:powershell'],['provider','other'],['evidence',''],
  ['expires_at',1],['issued_at',1],
]) test('signed relay assertion with wrong '+field+' cannot sign outer receipt',async t=>{
  const f=setup(t,{companion:true,relayHook:({reply})=>{reply[field]=value;}});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.relay,1);
  assert.equal(f.stats.review,0);assert.equal(f.stats.sign,0);
  assert.equal(f.rows()[0].state,'CLAIMED_NON_REPLAYABLE');
});
test('tampered relay feedback after signing rejected',async t=>{
  const f=setup(t,{companion:true,relayHook:({reply,signReply})=>{signReply();reply.feedback='changed';return Response.json(reply);}});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.sign,0);
});
test('missing relay or same key as final signer refuses without calling alternate reviewer',async t=>{
  const f=setup(t,{companion:true});
  f.serviceEnv.MEL_COMPANION_TEACHER_KEY_SHA256=f.serviceEnv.MEL_INDEPENDENT_TEACHER_KEY_SHA256;
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.relay,0);assert.equal(f.stats.review,0);assert.equal(f.stats.sign,0);
});
test('relay pending is not an authenticated returned review and is not retried',async t=>{
  const f=setup(t,{companion:true,relayHook:()=>Response.json({status:'PENDING'},{status:202})});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.relay,1);assert.equal(f.stats.sign,0);
  assert.equal((await f.replay()).status,409);assert.equal(f.stats.relay,1);
});
test('relay trust rotation during review prevents outer signature',async t=>{
  const f=setup(t,{companion:true,relayHook:({env})=>{env.MEL_COMPANION_TEACHER_OAUTH_SUBJECT='changed';}});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.sign,0);assert.equal(f.stats.review,0);
});
test('STOP during relay request prevents returned proof even when transport ignores abort',async t=>{
  const aborter=new AbortController();
  const f=setup(t,{companion:true,relayHook:()=>{aborter.abort(new Error('STOP'));return new Promise(()=>{});}});
  await assert.rejects(qualifyIndependentTeacher({...f.params,signal:aborter.signal}));assert.equal(f.stats.sign,0);
  assert.equal(f.rows()[0].state,'CLAIMED_NON_REPLAYABLE');
});
test('Companion relay cannot add authority fields even with valid signature',async t=>{
  const f=setup(t,{companion:true,relayHook:({reply})=>{reply.release_allowed=true;}});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.relay,1);assert.equal(f.stats.sign,0);
});
test('Companion response size is enforced before verification',async t=>{
  const f=setup(t,{companion:true,relayHook:({reply})=>{reply.evidence='x'.repeat(49*1024);}});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.relay,1);assert.equal(f.stats.sign,0);
});
test('missing private service binding cannot fall back to advisory reviewer',async t=>{
  const f=setup(t,{companion:true});delete f.serviceEnv.MEL_COMPANION_TEACHER_SERVICE;
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.review,0);assert.equal(f.stats.sign,0);
});
test('authority revocation after authenticated Companion review refuses outer signature',async t=>{
  const f=setup(t,{companion:true,authorizeHook:n=>n<=3});
  await assert.rejects(qualifyIndependentTeacher(f.params));assert.equal(f.stats.relay,1);assert.equal(f.stats.sign,0);
  assert.equal(f.rows()[0].state,'CLAIMED_NON_REPLAYABLE');
});


async function startAsync(f){
  const pending=await qualifyIndependentTeacher({...f.params,phase:'dispatch'});
  const saved=JSON.parse(f.clientRows()[0].request_body);
  assert.equal(pending.status,'PENDING');assert.equal(pending.development_allowed,false);assert.equal(pending.release_allowed,false);
  assert.equal(f.stats.dispatch,1);assert.equal(f.stats.sign,0);
  assert.equal(f.asyncRows()[0].state,'PENDING');assert.equal(f.rows()[0].state,'CLAIMED_NON_REPLAYABLE');
  return saved;
}
const step=(f,request,options={})=>requestIndependentTeacherReview({env:f.params.env,request,phase:'complete',...options});
test('async dispatch persists exact request, returns pending and later signs once on the same SHA',async t=>{
  let ready=false;
  const f=setup(t,{companion:true,asyncMode:true,relayHook:({phase,pending})=>{if(phase==='complete'&&!ready)return pending();}});
  const req=await startAsync(f);
  assert.equal((await step(f,req)).status,'PENDING');assert.equal(f.stats.sign,0);
  ready=true;
  const result=await continueIndependentTeacherQualification({env:f.params.env,job:f.params.job});
  assert.equal(result.status,'SIGNED_REVIEW_VERIFIED');assert.equal(result.release_allowed,false);assert.equal(f.stats.sign,1);
  assert.equal(f.stats.dispatch,1);assert.equal(f.stats.complete,2);assert.equal(f.stats.review,0);
  assert.equal(f.asyncRows()[0].state,'FINALIZED');assert.equal(f.rows()[0].state,'REVIEWED_DIAGNOSTIC');
  await assert.rejects(step(f,req));assert.equal(f.stats.sign,1);assert.equal(f.stats.complete,2);
});
test('async same request dispatch cannot dispatch twice',async t=>{
  const f=setup(t,{companion:true,asyncMode:true});const req=await startAsync(f);
  await assert.rejects(requestIndependentTeacherReview({env:f.params.env,request:req,phase:'dispatch'}));
  assert.equal(f.stats.dispatch,1);assert.equal(f.stats.sign,0);
});
test('async no request persistence no remote dispatch',async t=>{
  const f=setup(t,{companion:true,asyncMode:true});
  delete f.params.env.MEL_INDEPENDENT_TEACHER_ASYNC_REQUEST_DB;
  await assert.rejects(qualifyIndependentTeacher({...f.params,phase:'dispatch'}));
  assert.equal(f.stats.dispatch,0);assert.equal(f.rows().length,0);
});
test('async STOP then rearm epoch prevents continuation',async t=>{
  const f=setup(t,{companion:true,asyncMode:true});const req=await startAsync(f);f.setEpoch('second_epoch');
  await assert.rejects(step(f,req));assert.equal(f.stats.complete,0);assert.equal(f.stats.sign,0);
});
test('async rotated relay OAuth subject invalidates persisted trust',async t=>{
  const f=setup(t,{companion:true,asyncMode:true});const req=await startAsync(f);f.serviceEnv.MEL_COMPANION_TEACHER_OAUTH_SUBJECT='other';
  await assert.rejects(step(f,req));assert.equal(f.stats.complete,0);assert.equal(f.stats.sign,0);
});
test('async stale/expired reservation refuses without reading relay',async t=>{
  const f=setup(t,{companion:true,asyncMode:true});const req=await startAsync(f);
  f.db.prepare('UPDATE independent_teacher_async_ledger SET claimed_at=?,expires_at=?').run(Date.now()-31*60_000,Date.now()-60_000);
  await assert.rejects(step(f,req));assert.equal(f.stats.complete,0);assert.equal(f.stats.sign,0);
});
test('async changed request body cannot use original reservation',async t=>{
  const f=setup(t,{companion:true,asyncMode:true});const req=await startAsync(f);
  await assert.rejects(step(f,{...req,objective:'changed'}));assert.equal(f.stats.complete,0);assert.equal(f.stats.sign,0);
});
test('async ambiguous dispatch cannot be reissued or completed',async t=>{
  const f=setup(t,{companion:true,asyncMode:true,relayHook:({phase})=>{if(phase==='dispatch')throw Error('lost reply');}});
  await assert.rejects(qualifyIndependentTeacher({...f.params,phase:'dispatch'}));
  const req=JSON.parse(f.clientRows()[0].request_body);
  assert.equal(f.asyncRows()[0].state,'DISPATCHING');
  await assert.rejects(requestIndependentTeacherReview({env:f.params.env,request:req,phase:'dispatch'}));
  await assert.rejects(step(f,req));assert.equal(f.stats.dispatch,1);assert.equal(f.stats.complete,0);
});
test('async concurrent completion reaches independent signer exactly once',async t=>{
  const f=setup(t,{companion:true,asyncMode:true});const req=await startAsync(f);
  const results=await Promise.allSettled([step(f,req),step(f,req)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.stats.sign,1);
  assert.equal(f.asyncRows()[0].state,'FINALIZED');
});
test('async failed final signature cannot sign twice',async t=>{
  const f=setup(t,{companion:true,asyncMode:true,signHook:()=>{throw Error('signer unavailable');}});
  const req=await startAsync(f);await assert.rejects(step(f,req));
  assert.equal(f.asyncRows()[0].state,'FINALIZING');await assert.rejects(step(f,req));assert.equal(f.stats.sign,1);
});
test('async OAuth wrong scope cannot finalize',async t=>{
  const f=setup(t,{companion:true,asyncMode:true,relayHook:({phase,reply})=>{if(phase==='complete')reply.scope='companion:control';}});
  const req=await startAsync(f);await assert.rejects(step(f,req));assert.equal(f.stats.sign,0);
});
test('async STOP while completion pending prevents finalization',async t=>{
  const aborter=new AbortController();
  const f=setup(t,{companion:true,asyncMode:true,relayHook:({phase})=>{if(phase==='complete'){aborter.abort();return new Promise(()=>{});}}});
  const req=await startAsync(f);await assert.rejects(step(f,req,{signal:aborter.signal}));assert.equal(f.stats.sign,0);
});


test('async client job immutable: a second qualification cannot create a new request for same job',async t=>{
  const f=setup(t,{companion:true,asyncMode:true});await startAsync(f);
  await assert.rejects(qualifyIndependentTeacher({...f.params,phase:'dispatch'}));
  assert.equal(f.clientRows().length,1);assert.equal(f.stats.dispatch,1);
});
test('async client persisted body tampering blocks continuation before service',async t=>{
  const f=setup(t,{companion:true,asyncMode:true});await startAsync(f);
  f.clientDb.prepare('UPDATE independent_teacher_async_request SET request_body=?').run('{}');
  await assert.rejects(continueIndependentTeacherQualification({env:f.params.env,job:f.params.job}));
  assert.equal(f.stats.complete,0);assert.equal(f.stats.sign,0);
});
for(const phase of ['relay-signature','before-outer-signature','outer-signature','before-ledger']){
  test('expired Companion assertion at '+phase+' cannot become a reviewed proof',async t=>{
    const fixed=Date.now(); let clock=fixed;
    t.mock.method(Date,'now',()=>clock);
    const originalVerify=crypto.subtle.verify.bind(crypto.subtle);
    let expired=false;
    const advance=()=>{expired=true;clock=fixed+101;};
    t.mock.method(crypto.subtle,'verify',async (...args)=>{
      const valid=await originalVerify(...args);
      const tuple=JSON.parse(new TextDecoder().decode(args[3]));
      if(valid&&((phase==='relay-signature'&&tuple[0]==='mel.teacher.companion-review/v1')||
        (phase==='outer-signature'&&tuple[0]==='mel.teacher.independent-exchange/v1')))advance();
      return valid;
    });
    const f=setup(t,{companion:true,relayHook:({reply})=>{reply.issued_at=fixed;reply.expires_at=fixed+100;},
      authorizeHook:n=>{if((phase==='before-outer-signature'&&n===4)||(phase==='before-ledger'&&n===5))advance();return true;}});
    await assert.rejects(qualifyIndependentTeacher(f.params));
    assert.equal(expired,true);
    assert.equal(f.stats.sign,['outer-signature','before-ledger'].includes(phase)?1:0);
    assert.equal(f.stats.review,0);assert.equal(f.stats.relay,1);
    assert.equal(f.rows()[0].state,'CLAIMED_NON_REPLAYABLE');
    assert.equal((await f.replay()).status,409);
  });
}

test('fresh Companion relay assertion constrains outer expiry; no lifetime extension',async t=>{
  const fixed=Date.now();t.mock.method(Date,'now',()=>fixed);
  const f=setup(t,{companion:true,relayHook:({reply})=>{reply.issued_at=fixed;reply.expires_at=fixed+500;}});
  const service=f.params.env.MEL_INDEPENDENT_TEACHER_SERVICE, fetch=service.fetch.bind(service);
  let outer;service.fetch=async(...args)=>{const response=await fetch(...args);outer=await response.clone().json();return response;};
  const result=await qualifyIndependentTeacher(f.params);
  assert.equal(result.status,'SIGNED_REVIEW_VERIFIED');
  const [row]=f.rows();assert.equal(row.state,'REVIEWED_DIAGNOSTIC');assert.equal(f.stats.sign,1);
  assert.equal(outer.expires_at,fixed+500);
});

test('client refuses valid outer signature expiring during its own verification',async t=>{
  const fixed=Date.now();let clock=fixed,outerChecks=0;
  t.mock.method(Date,'now',()=>clock);
  const originalVerify=crypto.subtle.verify.bind(crypto.subtle);
  t.mock.method(crypto.subtle,'verify',async (...args)=>{
    const valid=await originalVerify(...args);
    const tuple=JSON.parse(new TextDecoder().decode(args[3]));
    if(valid&&tuple[0]==='mel.teacher.independent-exchange/v1'&&++outerChecks===2)clock=fixed+501;
    return valid;
  });
  const f=setup(t,{companion:true,relayHook:({reply})=>{reply.issued_at=fixed;reply.expires_at=fixed+500;}});
  await assert.rejects(qualifyIndependentTeacher(f.params),{code:'INDEPENDENT_RECEIPT_TIME_INVALID'});
  assert.equal(outerChecks,2);
  assert.equal(f.stats.sign,1);
  // Server's valid, earlier committed diagnostic is immutable and not replayed.
  assert.equal(f.rows()[0].state,'REVIEWED_DIAGNOSTIC');
  assert.equal((await f.replay()).status,409);
});
test('async relay assertion expired during verification cannot finalize',async t=>{
  const fixed=Date.now();let clock=fixed;
  t.mock.method(Date,'now',()=>clock);
  const originalVerify=crypto.subtle.verify.bind(crypto.subtle);
  t.mock.method(crypto.subtle,'verify',async (...args)=>{
    const valid=await originalVerify(...args);
    const tuple=JSON.parse(new TextDecoder().decode(args[3]));
    if(valid&&tuple[0]==='mel.teacher.companion-review/v1')clock=fixed+101;
    return valid;
  });
  const f=setup(t,{companion:true,asyncMode:true,relayHook:({phase,reply})=>{
    if(phase==='complete'){reply.issued_at=fixed;reply.expires_at=fixed+100;}
  }});
  const req=await startAsync(f);
  await assert.rejects(step(f,req));
  assert.equal(f.stats.sign,0);
  assert.notEqual(f.asyncRows()[0].state,'FINALIZED');
  assert.equal(f.rows()[0].state,'CLAIMED_NON_REPLAYABLE');
});
test('async relay assertion caps outer receipt lifetime',async t=>{
  const fixed=Date.now();t.mock.method(Date,'now',()=>fixed);
  const f=setup(t,{companion:true,asyncMode:true,relayHook:({phase,reply})=>{
    if(phase==='complete'){reply.issued_at=fixed;reply.expires_at=fixed+500;}
  }});
  const req=await startAsync(f);
  const service=f.params.env.MEL_INDEPENDENT_TEACHER_SERVICE,fetch=service.fetch.bind(service);
  let outer;service.fetch=async(...args)=>{const response=await fetch(...args);outer=await response.clone().json();return response;};
  await step(f,req);
  assert.equal(outer.expires_at,fixed+500);
  assert.equal(f.asyncRows()[0].state,'FINALIZED');
});

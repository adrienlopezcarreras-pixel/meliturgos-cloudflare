import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign as cryptoSign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createTeacherPreviewAuthority} from '../src/teachers/teacher-preview-authority.js';
import {readFileSync} from 'node:fs';
import {createCompanionTeacherRelay} from '../src/teachers/companion-teacher-relay.js';
import {createCompanionTeacherReviewer} from '../src/teachers/companion-teacher-review.js';
const source='export const x = 1;\n',path='src/a.js',repository='fixture/review',branch='candidate/teacher-preview-isolated',sha='a'.repeat(40);
const blob=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0').update(source).digest('hex');
const hash=v=>createHash('sha256').update(v).digest('hex');
const issuer='https://teacher-oauth.example',audience='https://teacher.example/mcp/teacher',subject='github%3A123',clientId='https://chatgpt.example/client';
const scope='mel:teacher:review';
const oauthEnv={MEL_TEACHER_OAUTH_ONLY:'true',MCP_OAUTH_ISOLATED:'true',MCP_OAUTH_ISSUER:issuer,
  MEL_COMPANION_TEACHER_OAUTH_AUDIENCE:audience,MEL_COMPANION_TEACHER_OAUTH_SUBJECT:subject,
  MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID:clientId,GITHUB_OWNER_USER_ID:'123'};
function fixture(t){
  const database=new DatabaseSync(':memory:');t.after(()=>database.close());
  database.exec(readFileSync(new URL('../scripts/sql/companion-teacher-relay.sql',import.meta.url),'utf8'));
  const db={prepare(sql){return {bind(...args){return {async first(){return database.prepare(sql).get(...args)??null;},
    async all(){return {results:database.prepare(sql).all(...args)};},
    async run(){return {success:true,meta:{changes:Number(database.prepare(sql).run(...args).changes)}};}};}};}};
  const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=pair.publicKey.export({format:'jwk'}),key=hash(JSON.stringify(['EC','P-256',jwk.x,jwk.y]));
  const env={MEL_COMPANION_TEACHER_RELAY_ENABLED:'true',MEL_COMPANION_TEACHER_RELAY_DB:db,
    MEL_COMPANION_TEACHER_ENABLED:'true',MEL_COMPANION_TEACHER_PUBLIC_JWK:JSON.stringify(jwk),MEL_COMPANION_TEACHER_KEY_SHA256:key,
    MEL_INDEPENDENT_TEACHER_KEY_SHA256:'b'.repeat(64),MEL_COMPANION_TEACHER_OAUTH_ISSUER:issuer,
    MEL_COMPANION_TEACHER_OAUTH_AUDIENCE:audience,MEL_COMPANION_TEACHER_OAUTH_SUBJECT:subject,
    MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID:clientId,MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch};
  const authorityDb=new DatabaseSync(':memory:');t.after(()=>authorityDb.close());
  authorityDb.exec(readFileSync(new URL('../scripts/sql/teacher-preview-authority.sql',import.meta.url),'utf8'));
  const emitActive=()=>authorityDb.prepare("INSERT INTO teacher_preview_authority_event(state,repository,branch,target_sha,request_id,request_sha256,admitted_at,expires_at,owner_control_version,owner_control_revision) VALUES('ACTIVE',?,?,?,?,?,?,?,?,?)").run(repository,branch,sha,'req-1','c'.repeat(64),Date.now(),Date.now()+60_000,1,'e'.repeat(64));
  const stop=()=>authorityDb.prepare("INSERT INTO teacher_preview_authority_event(state,admitted_at) VALUES('STOPPED',?)").run(Date.now());
  emitActive();
  const authorityEnv={MEL_TEACHER_AUTHORITY_ENABLED:'true',MEL_TEACHER_AUTHORITY_REPOSITORY:repository,MEL_TEACHER_AUTHORITY_BRANCH:branch,MEL_TEACHER_AUTHORITY_TARGET_SHA:sha,MEL_TEACHER_AUTHORITY_GLOBAL_STOP:{async readTeacherStop(){return {schema:'mel.teacher.global-stop/v1',allowed:true,owner_control_version:1,revision:'e'.repeat(64)};}},MEL_TEACHER_AUTHORITY_DB:{withSession(mode){assert.equal(mode,'first-primary');return {prepare(sql){return {async first(){return authorityDb.prepare(sql).get()??null;}};}};}}};
  const authority=createTeacherPreviewAuthority({env:authorityEnv});
  let active=true,approved=true,head=sha;let signatures=0,signFailure=false,stopOnSign=false;
  const expiresAt=Math.floor(Date.now()/1000)+3600;
  const grant={issuer,audience,subject,clientId,scope,grantId:'grant-1',tokenId:'d'.repeat(64),expiresAt};
  env.AUTH_SERVER={async validateTeacherToken(token){return active&&token==='test-token'?grant:null;},
    async validateTeacherGrant(s,g,id){return active&&s===subject&&g===grant.grantId&&id===grant.tokenId?grant:null;}};
  const git=async(url,opt)=>{assert.ok(opt.signal);const u=new URL(url);if(u.pathname.includes('/git/ref/heads/'))return Response.json({object:{sha:head}});
    return Response.json({type:'file',path,sha:blob,size:Buffer.byteLength(source),encoding:'base64',content:Buffer.from(source).toString('base64')});};
  const relay=createCompanionTeacherRelay({env,authorizePrivate:async({phase,identity})=>approved&&authority.authorizeTeacherPrivate({phase,identity:identity??null}),getOperationalEpoch:()=>authority.getTeacherEpoch(),
    fetchImpl:git,sign:async({bytes})=>{signatures++;if(stopOnSign)stop();if(signFailure)throw new Error('AMBIGUOUS_SIGNER_FAILURE');return cryptoSign('sha256',bytes,{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');}});
  env.MEL_COMPANION_TEACHER_SERVICE={fetch:(url,opt)=>relay.fetch(new Request(url,opt))};
  const candidate={repository,branch,sha},inspection={status:'COMPLETE',candidate_sha:sha,candidate_head_after:sha,candidate_remote_verified:true,evidence:[{kind:'CODE_READ',path,sha:blob,bytes:Buffer.byteLength(source),repository,branch,source_ref:sha}]};
  const identity={request_id:'req-1',target_sha:sha,request_sha256:'c'.repeat(64),repository,branch};
  const review=createCompanionTeacherReviewer({env});const claimedAt=Date.now();
  const exchange=phase=>review({identity,candidate,inspection,phase,claimedAt});
  const rpc=async(method,params,token='test-token')=>{const r=await relay.fetch(new Request(audience,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}));return {status:r.status,body:await r.json()};};
  const call=async(name,args,token)=>{const r=await rpc('tools/call',{name,arguments:args},token);
    return {status:r.status,value:r.status===200?JSON.parse(r.body.result.content[0].text):null};};
  return {env,relay,database,exchange,call,rpc,revoke:()=>{active=false;},stop:()=>{stop();},deny:()=>{approved=false;},drift:()=>{head='f'.repeat(40);},signatures:()=>signatures,failSigning:()=>{signFailure=true;},stopWhileSigning:()=>{stopOnSign=true;},rearm:()=>{emitActive();}};
}
const claim=f=>f.call('teacher_review_claim',{});
const read=f=>f.call('teacher_review_read',{request_id:'req-1',path});
const answer=f=>f.call('teacher_review_answer',{request_id:'req-1',verdict:'NEEDS_CHANGES',feedback:'fixture',evidence:'fixture review of exact file'});
test('authority and relay SQLite workflow with fixture Git, OAuth and P256',async t=>{
  const f=fixture(t);
  assert.equal((await f.exchange('dispatch')).status,'PENDING');
  assert.equal((await f.exchange('complete')).status,'PENDING');
  assert.deepEqual((await f.rpc('tools/list',{})).body.result.tools.map(x=>x.name),['teacher_review_claim','teacher_review_read','teacher_review_answer']);
  assert.equal((await claim(f)).value.status,'CLAIMED');
  assert.equal((await read(f)).value.source,source);
  assert.equal((await answer(f)).value.status,'ANSWERED');
  const r=await f.exchange('complete');assert.equal(r.verdict,'NEEDS_CHANGES');assert.equal(JSON.parse(r.evidence).subject,subject);
  assert.equal(f.signatures(),1);assert.equal(f.database.prepare('SELECT state FROM companion_teacher_relay').get().state,'ANSWERED');
});
test('one relay signature for concurrent and sequential finalization attempts',async t=>{
  const f=fixture(t);await f.exchange('dispatch');await claim(f);await read(f);await answer(f);
  const receipts=await Promise.allSettled([f.exchange('complete'),f.exchange('complete'),f.exchange('complete')]);
  assert.equal(receipts.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(receipts.filter(x=>x.status==='rejected').length,2);
  assert.equal(f.signatures(),1);
  assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM companion_teacher_relay_finalization').get().n,1);
  await assert.rejects(f.exchange('complete'));assert.equal(f.signatures(),1);
});
test('ambiguous signer failure permanently consumes the relay reservation',async t=>{
  const f=fixture(t);await f.exchange('dispatch');await claim(f);await read(f);await answer(f);
  f.failSigning();await assert.rejects(f.exchange('complete'));await assert.rejects(f.exchange('complete'));
  assert.equal(f.signatures(),1);
});
test('STOP during relay signing suppresses the receipt and prohibits retry',async t=>{
  const f=fixture(t);await f.exchange('dispatch');await claim(f);await read(f);await answer(f);
  f.stopWhileSigning();await assert.rejects(f.exchange('complete'));f.rearm();
  await assert.rejects(f.exchange('complete'));assert.equal(f.signatures(),1);
});
test('legacy schema with no finalization ledger fails closed before signing',async t=>{
  const f=fixture(t);await f.exchange('dispatch');await claim(f);await read(f);await answer(f);
  f.database.exec('DROP TABLE companion_teacher_relay_finalization');
  await assert.rejects(f.exchange('complete'));assert.equal(f.signatures(),0);
});
test('persistent STOP and Git head drift block relay continuation',async t=>{
  const a=fixture(t);await a.exchange('dispatch');a.stop();assert.equal((await claim(a)).status,403);await assert.rejects(a.exchange('complete'));
  const b=fixture(t);await b.exchange('dispatch');b.drift();await assert.rejects(b.exchange('complete'));
});
test('private authority absent, no dispatch admission',async t=>{
  const f=fixture(t);f.deny();await assert.rejects(f.exchange('dispatch'));assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM companion_teacher_relay').get().n,0);
});

test('OAuth discovery gives an anonymous client the challenge while STOP still blocks every authenticated call',async t=>{
  const f=fixture(t);
  f.stop();
  const validate=t.mock.method(f.env.AUTH_SERVER,'validateTeacherToken');
  const grant=t.mock.method(f.env.AUTH_SERVER,'validateTeacherGrant');
  const queries=t.mock.method(f.env.MEL_COMPANION_TEACHER_RELAY_DB,'prepare');
  const metadata=new URL('/.well-known/oauth-protected-resource/mcp/teacher',audience).href;
  const post=headers=>new Request(audience,{method:'POST',headers,body:'{}'});
  const request=post({});
  const challenge=await f.relay.fetch(request);
  assert.equal(challenge.status,401);
  assert.equal(challenge.headers.get('www-authenticate'),'Bearer resource_metadata="'+metadata+'", scope="'+scope+'"');
  assert.equal(challenge.headers.get('cache-control'),'no-store');
  assert.deepEqual(await challenge.json(),{error:'TEACHER_RELAY_REFUSED'});
  assert.equal(request.bodyUsed,false);
  for(const authorization of ['Basic invalid','Bearer '+'x'.repeat(4097)]){
    assert.equal((await f.relay.fetch(post({authorization}))).status,401);
  }
  const info=await f.relay.fetch(new Request(metadata));
  assert.equal(info.status,200);
  assert.deepEqual(await info.json(),{resource:audience,authorization_servers:[issuer],scopes_supported:[scope],bearer_methods_supported:['header']});
  assert.equal((await f.rpc('initialize',{})).status,403);
  assert.equal((await f.rpc('tools/list',{})).status,403);
  assert.equal((await claim(f)).status,403);
  assert.equal((await read(f)).status,403);
  assert.equal((await answer(f)).status,403);
  await assert.rejects(f.exchange('dispatch'));
  await assert.rejects(f.exchange('complete'));
  assert.equal(validate.mock.callCount(),0);
  assert.equal(grant.mock.callCount(),0);
  assert.equal(queries.mock.callCount(),0);
  assert.equal(f.signatures(),0);
  assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM companion_teacher_relay').get().n,0);
  f.env.MEL_COMPANION_TEACHER_RELAY_ENABLED='false';
  assert.equal((await f.relay.fetch(post({}))).status,503);
  f.env.MEL_COMPANION_TEACHER_RELAY_ENABLED='true';
  delete f.env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE;
  assert.equal((await f.relay.fetch(post({}))).status,503);
});

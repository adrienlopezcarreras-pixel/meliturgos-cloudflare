import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign as cryptoSign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createCompanionTeacherRelay} from '../src/teachers/companion-teacher-relay.js';
import {createCompanionTeacherReviewer} from '../src/teachers/companion-teacher-review.js';
import {teacherOAuthConfig,teacherAuthorizationAllowed,validateDedicatedTeacherToken,activeTeacherGrant,activeTeacherAccess} from '../src/companion-auth/teacher-review-oauth.js';
const source='export const x = 1;\n',path='src/a.js',repository='fixture/review',branch='candidate/isolated',sha='a'.repeat(40);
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
  let active=true,epoch='epoch_1',approved=true,head=sha;let signatures=0,signFailure=false,stopOnSign=false;
  const expiresAt=Math.floor(Date.now()/1000)+3600;
  const grant={issuer,audience,subject,clientId,scope,grantId:'grant-1',tokenId:'d'.repeat(64),expiresAt};
  env.AUTH_SERVER={async validateTeacherToken(token){return active&&token==='test-token'?grant:null;},
    async validateTeacherGrant(s,g,id){return active&&s===subject&&g===grant.grantId&&id===grant.tokenId?grant:null;}};
  const git=async(url,opt)=>{assert.ok(opt.signal);const u=new URL(url);if(u.pathname.includes('/git/ref/heads/'))return Response.json({object:{sha:head}});
    return Response.json({type:'file',path,sha:blob,size:Buffer.byteLength(source),encoding:'base64',content:Buffer.from(source).toString('base64')});};
  const relay=createCompanionTeacherRelay({env,authorizePrivate:async()=>approved,getOperationalEpoch:async()=>epoch,
    fetchImpl:git,sign:async({bytes})=>{signatures++;if(stopOnSign)epoch='epoch_2';if(signFailure)throw new Error('AMBIGUOUS_SIGNER_FAILURE');return cryptoSign('sha256',bytes,{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');}});
  env.MEL_COMPANION_TEACHER_SERVICE={fetch:(url,opt)=>relay.fetch(new Request(url,opt))};
  const candidate={repository,branch,sha},inspection={status:'COMPLETE',candidate_sha:sha,candidate_head_after:sha,candidate_remote_verified:true,evidence:[{kind:'CODE_READ',path,sha:blob,bytes:Buffer.byteLength(source),repository,branch,source_ref:sha}]};
  const identity={request_id:'req-1',target_sha:sha,request_sha256:'c'.repeat(64),repository,branch};
  const review=createCompanionTeacherReviewer({env});const claimedAt=Date.now();
  const exchange=phase=>review({identity,candidate,inspection,phase,claimedAt});
  const rpc=async(method,params,token='test-token')=>{const r=await relay.fetch(new Request(audience,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}));return {status:r.status,body:await r.json()};};
  const call=async(name,args,token)=>{const r=await rpc('tools/call',{name,arguments:args},token);
    return {status:r.status,value:r.status===200?JSON.parse(r.body.result.content[0].text):null};};
  return {env,relay,database,exchange,call,rpc,revoke:()=>{active=false;},stop:()=>{epoch='epoch_2';},deny:()=>{approved=false;},drift:()=>{head='f'.repeat(40);},signatures:()=>signatures,failSigning:()=>{signFailure=true;},stopWhileSigning:()=>{stopOnSign=true;},rearm:()=>{epoch='epoch_1';}};
}
const claim=f=>f.call('teacher_review_claim',{});
const read=f=>f.call('teacher_review_read',{request_id:'req-1',path});
const answer=f=>f.call('teacher_review_answer',{request_id:'req-1',verdict:'NEEDS_CHANGES',feedback:'fixture',evidence:'fixture review of exact file'});
test('real relay SQLite + Git read + dedicated OAuth RPC + P256 adapter dispatch/claim/read/answer/complete',async t=>{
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
test('unread file, wrong path, arbitrary capability and bearer rejected',async t=>{
  const f=fixture(t);await f.exchange('dispatch');
  assert.equal((await f.call('teacher_review_claim',{},'wrong')).status,401);
  assert.equal((await claim(f)).status,200);
  assert.equal((await answer(f)).status,409);
  assert.equal((await f.call('teacher_review_read',{request_id:'req-1',path:'src/other.js'})).status,400);
  assert.equal((await f.call('powershell.exec',{})).status,403);
  assert.equal(f.signatures(),0);
});
test('duplicate dispatch and reviewer claim rejected, answer immutable',async t=>{
  const f=fixture(t);await f.exchange('dispatch');await assert.rejects(f.exchange('dispatch'));
  assert.equal((await claim(f)).value.status,'CLAIMED');assert.equal((await claim(f)).value.status,'EMPTY');
  await read(f);await answer(f);assert.equal((await answer(f)).status,403);
});
test('revoked grant after answer cannot produce signed attestation',async t=>{
  const f=fixture(t);await f.exchange('dispatch');await claim(f);await read(f);await answer(f);
  f.revoke();await assert.rejects(f.exchange('complete'));assert.equal(f.signatures(),0);
});
test('STOP/rearm epoch and Git head drift block continuation',async t=>{
  const a=fixture(t);await a.exchange('dispatch');a.stop();assert.equal((await claim(a)).value.status,'EMPTY');await assert.rejects(a.exchange('complete'));
  const b=fixture(t);await b.exchange('dispatch');b.drift();await assert.rejects(b.exchange('complete'));
});
test('private authority absent, no dispatch admission',async t=>{
  const f=fixture(t);f.deny();await assert.rejects(f.exchange('dispatch'));assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM companion_teacher_relay').get().n,0);
});
test('teacher isolated OAuth accepts only pinned client/audience and teacher scope',()=>{
  assert.ok(teacherOAuthConfig(oauthEnv));
  const req={resource:audience,clientId,scope:[scope,'offline_access']};
  assert.equal(teacherAuthorizationAllowed(oauthEnv,req),true);
  for(const opt of [{scope:[scope,'companion:control']},{scope:['companion:status']},{clientId:'other'},{resource:'https://other.example/mcp/teacher'}])
    assert.equal(teacherAuthorizationAllowed(oauthEnv,{...req,...opt}),false);
  assert.equal(teacherOAuthConfig({...oauthEnv,MCP_OAUTH_ISOLATED:'false'}),null);
  assert.equal(teacherOAuthConfig({...oauthEnv,COMPANION_MCP_POWERSHELL_ENABLED:'true'}),null);
});
test('dedicated OAuth private provider validates opaque token and current exact client grant',async()=>{
  let grants=[{id:'g',userId:subject,clientId,resource:audience,scope:[scope],expiresAt:Math.floor(Date.now()/1000)+300}];
  const api={listUserGrants:async()=>({items:grants})};
  const oauth={getOAuthApi:()=>api,validateToken:async(a,t)=>a===audience&&t===subject+':g:opaque'?{audience,userId:subject,clientId,props:{ownerVerified:true},scope:[scope],expiresAt:Math.floor(Date.now()/1000)+300}:null};
  assert.equal((await validateDedicatedTeacherToken({env:oauthEnv,oauth,token:subject+':g:opaque'})).grantId,'g');
  assert.equal(await validateDedicatedTeacherToken({env:oauthEnv,oauth,token:subject+':g:bad'}),null);
  grants=[];assert.equal(await activeTeacherGrant({env:oauthEnv,api,grantId:'g',subject}),null);
  assert.equal(await validateDedicatedTeacherToken({env:oauthEnv,oauth,token:subject+':g:opaque'}),null);
});


test('specific OAuth access-token revocation invalidates answer even when grant remains',async()=>{
  const tokenId='e'.repeat(64);const expiresAt=Math.floor(Date.now()/1000)+90;
  const api={listUserGrants:async()=>({items:[{id:'g',userId:subject,clientId,resource:audience,scope:[scope]}]})};
  let record={id:tokenId,userId:subject,grantId:'g',audience,grant:{clientId},scope:[scope],expiresAt};
  const env={...oauthEnv,OAUTH_KV:{get:async k=>k==='token:'+subject+':g:'+tokenId?record:null}};
  assert.equal((await activeTeacherAccess({env,api,subject,grantId:'g',tokenId})).expiresAt,expiresAt);
  record=null;assert.equal(await activeTeacherAccess({env,api,subject,grantId:'g',tokenId}),null);
});

test('Teacher discovery and MCP initialization preserve exact issuer and deny without live admission',async t=>{
  const f=fixture(t);
  const metadata=new URL('/.well-known/oauth-protected-resource/mcp/teacher',audience);
  const response=await f.relay.fetch(new Request(metadata));assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{resource:audience,authorization_servers:[issuer],scopes_supported:[scope],bearer_methods_supported:['header']});
  const unauthorized=await f.relay.fetch(new Request(audience,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize'})}));
  assert.equal(unauthorized.status,401);assert.equal(unauthorized.headers.get('www-authenticate'),`Bearer resource_metadata="${metadata.href}", scope="${scope}"`);
  assert.equal((await f.rpc('initialize',{})).status,200);
  assert.deepEqual((await f.rpc('tools/list',{})).body.result.tools.map(tool=>tool.name),['teacher_review_claim','teacher_review_read','teacher_review_answer']);
  const disabled=createCompanionTeacherRelay({env:{...f.env,MEL_COMPANION_TEACHER_RELAY_ENABLED:'false'}});
  assert.equal((await disabled.fetch(new Request(metadata))).status,503);
  const stopped=createCompanionTeacherRelay({env:f.env,authorizePrivate:async()=>false,getOperationalEpoch:async()=>null,sign:async()=>{throw Error('must not sign')}});
  assert.equal((await stopped.fetch(new Request(metadata))).status,200);
  assert.equal((await stopped.fetch(new Request(audience,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer test-token'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize'})}))).status,403);
  assert.equal(f.signatures(),0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {readTeacherGlobalStop} from '../src/evolution/teacher-global-stop.js';
import {createTeacherPreviewAuthority} from '../src/teachers/teacher-preview-authority.js';
import {createCompanionTeacherRelay} from '../src/teachers/companion-teacher-relay.js';
import {createIndependentTeacherPrivateEndpoint} from '../src/teachers/independent-teacher-private-endpoint.js';
import {qualifyIndependentTeacher} from '../src/teachers/independent-teacher-qualification.js';
import {dispatchPreparedIndependentTeacherQualification,continueIndependentTeacherQualification} from '../src/teachers/independent-teacher-async-store.js';

const repository='fixture/teacher',branch='candidate/teacher-preview-chain',path='src/example.js';
const issuer='https://teacher-oauth.example',audience='https://teacher.example/mcp/teacher',subject='github%3A123',clientId='https://chatgpt.example/client';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
// Each ephemeral signing identity is created inside a distinct child process;
// no private key is exported to the verifier, other signer, or disk.
const signerCode=`
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const jwk=publicKey.export({format:'jwk'});
const key=createHash('sha256').update(JSON.stringify(['EC','P-256',jwk.x,jwk.y])).digest('hex');
console.log(JSON.stringify({jwk,key,pid:process.pid}));
for await(const line of createInterface({input:process.stdin})){
 const bytes=Buffer.from(JSON.parse(line).bytes,'base64');
 console.log(JSON.stringify({signature:sign('sha256',bytes,{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64')}));
}`;
async function makeSigner(t){
  const child=spawn(process.execPath,['--input-type=module','-e',signerCode],{stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH}});
  t.after(()=>{child.stdin.end();child.kill();});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const next=async()=>{const line=await lines.next();assert.equal(line.done,false);return JSON.parse(line.value);};
  const {jwk,key,pid}=await next();let count=0;
  return {jwk,key,pid,count:()=>count,async sign(bytes){count++;child.stdin.write(JSON.stringify({bytes:Buffer.from(bytes).toString('base64')})+'\n');return (await next()).signature;}};
}
function dbAdapter(sql){
  const prepare=statement=>{
    let args=[];
    const query={bind(...values){args=values;return query;},async first(){return sql.prepare(statement).get(...args)??null;},
      async all(){return {results:sql.prepare(statement).all(...args)};},async run(){return {success:true,meta:{changes:Number(sql.prepare(statement).run(...args).changes)}};}};
    return query;
  };
  return {prepare,withSession(mode){assert.equal(mode,'first-primary');return {prepare};}};
}
async function fixture(t,{stopAt=null}={}){
  const dir=mkdtempSync(join(tmpdir(),'mel-preview-chain-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const repo=join(dir,'git');mkdirSync(repo);
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{stdio:['ignore','pipe','pipe']});
  git('init','-q','-b',branch);mkdirSync(join(repo,'src'));writeFileSync(join(repo,path),'export const answer = 42;\n');
  git('add',path);git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','isolated evidence');
  const sha=git('rev-parse','HEAD').toString().trim(),blob=git('rev-parse',sha+':'+path).toString().trim(),source=git('cat-file','blob',blob);
  const gitAdapter=async (url,opt)=>{
    opt?.signal?.throwIfAborted();const u=new URL(url);assert.equal(u.origin,'https://api.github.com');
    if(u.pathname.includes('/git/ref/heads/')){assert.equal(decodeURIComponent(u.pathname.split('/git/ref/heads/')[1]),branch);return Response.json({object:{sha:git('rev-parse','HEAD').toString().trim()}});}
    if(u.pathname.endsWith('/contents/'+path)){assert.equal(u.searchParams.get('ref'),sha);return Response.json({type:'file',path,sha:blob,size:source.length,encoding:'base64',content:source.toString('base64')});}
    throw Error('unexpected fixture URL');
  };
  const makeDb=(name,...schemas)=>{
    const sql=new DatabaseSync(join(dir,name+'.sqlite'));t.after(()=>sql.close());
    for(const schema of schemas)sql.exec(readFileSync(new URL('../scripts/sql/'+schema,import.meta.url),'utf8'));
    return {sql,adapter:dbAdapter(sql)};
  };
  const canonical=makeDb('canonical');canonical.sql.exec('CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,status TEXT,last_seen INTEGER,metadata_json TEXT)');
  const preview=makeDb('authority','teacher-preview-authority.sql'),relayDb=makeDb('relay','companion-teacher-relay.sql');
  const reviewDb=makeDb('review','independent-teacher-review-ledger.sql','independent-teacher-async-ledger.sql');
  const clientDb=makeDb('client','independent-teacher-async-client.sql');
  let version=Date.now();
  function setStop(paused){
    const stamp=++version;
    canonical.sql.prepare("INSERT OR REPLACE INTO dev_bridge_state VALUES('mel-autonomy-control',?,?,?)").run(paused?'PAUSED':'RUNNING',stamp,
      JSON.stringify({paused,max_autonomy:false,owner_stopped:paused,owner_control_version:stamp,updated_at:stamp,source:paused?'owner-stop':'owner-ui-resume'}));
  }
  setStop(false);
  const authority=createTeacherPreviewAuthority({env:{MEL_TEACHER_AUTHORITY_ENABLED:'true',MEL_TEACHER_AUTHORITY_REPOSITORY:repository,MEL_TEACHER_AUTHORITY_BRANCH:branch,MEL_TEACHER_AUTHORITY_TARGET_SHA:sha,MEL_TEACHER_AUTHORITY_DB:preview.adapter,
    MEL_TEACHER_AUTHORITY_GLOBAL_STOP:{readTeacherStop:()=>readTeacherGlobalStop(canonical.adapter)}}});
  const [relayKey,finalKey]=await Promise.all([makeSigner(t),makeSigner(t)]);
  assert.notEqual(relayKey.pid,finalKey.pid);assert.notEqual(relayKey.key,finalKey.key);
  const common={MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch,MEL_INDEPENDENT_TEACHER_PUBLIC_JWK:JSON.stringify(finalKey.jwk),MEL_INDEPENDENT_TEACHER_KEY_SHA256:finalKey.key};
  const relayCommon={MEL_COMPANION_TEACHER_ENABLED:'true',MEL_COMPANION_TEACHER_PUBLIC_JWK:JSON.stringify(relayKey.jwk),MEL_COMPANION_TEACHER_KEY_SHA256:relayKey.key,
    MEL_COMPANION_TEACHER_OAUTH_ISSUER:issuer,MEL_COMPANION_TEACHER_OAUTH_AUDIENCE:audience,MEL_COMPANION_TEACHER_OAUTH_SUBJECT:subject,MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID:clientId};
  let active=true;
  const grant={issuer,audience,subject,clientId,scope:'mel:teacher:review',grantId:'fixture-grant',tokenId:'d'.repeat(64),expiresAt:Math.floor(Date.now()/1000)+3600};
  const relay=()=>createCompanionTeacherRelay({env:{...common,...relayCommon,MEL_COMPANION_TEACHER_RELAY_ENABLED:'true',MEL_COMPANION_TEACHER_RELAY_DB:relayDb.adapter,
    AUTH_SERVER:{async validateTeacherToken(token){return active&&token==='fixture-token'?grant:null;},async validateTeacherGrant(s,g,id){return active&&s===subject&&g===grant.grantId&&id===grant.tokenId?grant:null;}}},
    authorizePrivate:({phase,identity})=>authority.authorizeTeacherPrivate({phase,identity:identity??null}),getOperationalEpoch:()=>authority.getTeacherEpoch(),
    fetchImpl:gitAdapter,sign:async({bytes})=>{const signature=await relayKey.sign(bytes);if(stopAt==='relay-sign')setStop(true);return signature;}});
  const endpoint=()=>createIndependentTeacherPrivateEndpoint({env:{...common,...relayCommon,MEL_INDEPENDENT_TEACHER_SERVICE_ENABLED:'true',MEL_COMPANION_TEACHER_ASYNC_ENABLED:'true',MEL_INDEPENDENT_TEACHER_REVIEW_DB:reviewDb.adapter,
    MEL_COMPANION_TEACHER_SERVICE:{fetch:(url,opt)=>relay().fetch(new Request(url,opt))}},
    authorize:({request,identity})=>authority.authorizeTeacherPrivate({phase:request.url.endsWith('/dispatch')?'dispatch':'complete',identity}),
    getAuthorizationEpoch:()=>authority.getTeacherEpoch(),fetchImpl:gitAdapter,
    sign:async({bytes})=>{const signature=await finalKey.sign(bytes);if(stopAt==='final-sign')setStop(true);return signature;}});
  let dispatches=0;
  const env={...common,MEL_INDEPENDENT_TEACHER_ASYNC_ENABLED:'true',MEL_INDEPENDENT_TEACHER_PREVIEW_STAGED_ENABLED:'true',
    MEL_INDEPENDENT_TEACHER_ASYNC_REQUEST_DB:clientDb.adapter,MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED:'true',
    MEL_INDEPENDENT_TEACHER_SERVICE:{fetch:(url,opt)=>{if(url.endsWith('/dispatch'))dispatches++;return endpoint().fetch(new Request(url,opt));}}};
  const job={id:'fixture-job',candidate_branch:branch,optional_context:{target_sha:sha}};
  const params={env,job,candidate:{repository,branch,sha},requested:{status:'COMPLETE',evidence:[{path}]},fetchImpl:gitAdapter};
  const prepare=()=>qualifyIndependentTeacher({...params,phase:'prepare'});
  const admit=async receipt=>{
    const owner=await readTeacherGlobalStop(canonical.adapter);assert.equal(owner.allowed,true);
    const now=Date.now();preview.sql.prepare("INSERT INTO teacher_preview_authority_event(state,repository,branch,target_sha,request_id,request_sha256,admitted_at,expires_at,owner_control_version,owner_control_revision) VALUES('ACTIVE',?,?,?,?,?,?,?,?,?)")
      .run(repository,branch,sha,receipt.request_id,receipt.request_sha256,now,now+60_000,owner.owner_control_version,owner.revision);
  };
  const call=async(name,args)=>{
    const r=await relay().fetch(new Request(audience,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer fixture-token'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}));
    return {status:r.status,value:r.status===200?JSON.parse((await r.json()).result.content[0].text):null};
  };
  return {sha,blob,source,relayKey,finalKey,prepare,admit,dispatch:()=>dispatchPreparedIndependentTeacherQualification({env,job}),complete:()=>continueIndependentTeacherQualification({env,job}),call,reviewDb,relayDb,clientDb,preview,canonical,setStop,revoke:()=>{active=false;},dispatches:()=>dispatches,authority,
    moveHead:()=>{writeFileSync(join(repo,path),'export const answer = 43;\n');git('add',path);git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','changed revision');}};
}
async function stage(f){
  const prepared=await f.prepare();assert.equal(prepared.status,'PREPARED_AWAITING_OWNER_ADMISSION');assert.equal(f.dispatches(),0);assert.equal(await f.authority.getTeacherEpoch(),null);
  const row=f.clientDb.sql.prepare('SELECT * FROM independent_teacher_async_request').get();
  assert.equal(prepared.request_sha256,digest(row.request_body));
  await f.admit(prepared);assert.equal((await f.dispatch()).status,'PENDING');assert.equal(f.dispatches(),1);
  assert.equal((await f.complete()).status,'PENDING');assert.equal(f.relayKey.count(),0);assert.equal(f.finalKey.count(),0);
  const claim=await f.call('teacher_review_claim',{});assert.equal(claim.value.status,'CLAIMED');assert.equal(claim.value.target_sha,f.sha);
  assert.equal(claim.value.manifest.files[0].sha,f.blob);
  const read=await f.call('teacher_review_read',{request_id:prepared.request_id,path});assert.equal(read.value.source,f.source.toString());
  const answer=await f.call('teacher_review_answer',{request_id:prepared.request_id,verdict:'NEEDS_CHANGES',feedback:'fixture',evidence:'Fixture review of exact local Git blob'});
  assert.equal(answer.value.status,'ANSWERED');return prepared;
}
test('staged Preview reaches both real isolated signers, exact Git and all durable stores without release authority',async t=>{
  const f=await fixture(t);const prepared=await stage(f);const result=await f.complete();
  assert.equal(result.status,'SIGNED_REVIEW_VERIFIED');assert.equal(result.target_sha,f.sha);assert.equal(result.review_verdict,'NEEDS_CHANGES');
  for(const k of ['development_allowed','activation_allowed','release_allowed'])assert.equal(result[k],false);
  assert.equal(f.relayKey.count(),1);assert.equal(f.finalKey.count(),1);
  const row=f.reviewDb.sql.prepare('SELECT * FROM independent_teacher_review_ledger').get(),relayProof=JSON.parse(row.evidence);
  assert.equal(row.request_id,prepared.request_id);assert.equal(row.target_sha,f.sha);assert.equal(relayProof.key_sha256,f.relayKey.key);
  assert.equal(row.receipt_sha256,result.receipt_sha256);assert.equal(digest(row.evidence),result.evidence_sha256);
  assert.equal(f.reviewDb.sql.prepare('SELECT state FROM independent_teacher_async_ledger').get().state,'FINALIZED');
  await assert.rejects(f.complete());await assert.rejects(f.dispatch());assert.equal(f.relayKey.count(),1);assert.equal(f.finalKey.count(),1);
});
for(const phase of ['relay-sign','final-sign'])test('canonical STOP during '+phase+' suppresses receipt and rearm cannot replay',async t=>{
  const f=await fixture(t,{stopAt:phase});const prepared=await stage(f);
  await assert.rejects(f.complete());assert.equal(await f.authority.getTeacherEpoch(),null);
  assert.equal(f.relayKey.count(),1);assert.equal(f.finalKey.count(),phase==='relay-sign'?0:1);
  f.setStop(false);assert.equal(await f.authority.getTeacherEpoch(),null);
  await f.admit(prepared);await assert.rejects(f.complete());await assert.rejects(f.dispatch());
  assert.equal(f.relayKey.count(),1);assert.equal(f.finalKey.count(),phase==='relay-sign'?0:1);
});
for(const change of ['Git head','grant revoke'])test(change+' after answer prevents both final signatures',async t=>{
  const f=await fixture(t);await stage(f);if(change==='Git head')f.moveHead();else f.revoke();
  await assert.rejects(f.complete());assert.equal(f.relayKey.count(),0);assert.equal(f.finalKey.count(),0);
});
test('dispatch before owner admission burns original client reservation without relay or signature',async t=>{
  const f=await fixture(t);const prepared=await f.prepare();await assert.rejects(f.dispatch());
  await f.admit(prepared);await assert.rejects(f.dispatch());assert.equal(f.dispatches(),1);
  assert.equal(f.relayDb.sql.prepare('SELECT COUNT(*) AS n FROM companion_teacher_relay').get().n,0);
  assert.equal(f.relayKey.count(),0);assert.equal(f.finalKey.count(),0);
});

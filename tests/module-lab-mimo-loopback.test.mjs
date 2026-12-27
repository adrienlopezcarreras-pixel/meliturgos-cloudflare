import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {createModuleLabMiMoLoopbackAdapter} from '../scripts/module-lab-mimo-loopback.mjs';

const model='mimo-v2.6:9b-q4_K_M',digest='a'.repeat(64),sha='b'.repeat(40);
const git=content=>createHash('sha1').update('blob '+Buffer.byteLength(content)+'\0').update(content).digest('hex');
const source=(path,content)=>({path,content,blob_sha:git(content)});
const fixture=()=>{const sources=[source('src/modules/example.js','export const answer=1;\n'),source('tests/example.test.mjs','// read-only\n')];
  const entry=({path,blob_sha})=>({path,blob_sha});
  return {goal:'Change answer to 2',source_sha:sha,cloud_fallback_allowed:false,
    plan:{schema:'mel.module-lab.reviewed-plan/v1',module_id:'example',source_sha:sha,changes:[entry(sources[0])],tests:[entry(sources[1])]},
    sources,expires_at:Date.now()+10_000,signal:new AbortController().signal};};
const files=[{path:'src/modules/example.js',content:'export const answer=2;\n'}];
const reply=(over={})=>({model,done:true,done_reason:'stop',prompt_eval_count:100,eval_count:20,
  message:{role:'assistant',content:JSON.stringify({files})},...over});
const json=(res,value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
async function setup(t,{tags,chat,status}={}){
  const events=[];let tagsReads=0,statusReads=0;let env;
  const server=http.createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);
    events.push({path:req.url,method:req.method,body:chunks.length?JSON.parse(Buffer.concat(chunks)):null});
    if(req.url==='/api/status'){statusReads++;if(status)return status(res,statusReads,env);return json(res,{cloud:{disabled:true}});}
    if(req.url==='/api/tags'){tagsReads++;if(tags)return tags(res,tagsReads,env);return json(res,{models:[{name:model,model,digest}]});}
    if(req.url==='/api/chat'){if(chat)return chat(req,res,env);return json(res,reply());}
    json(res,{},404);
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  env={MODULE_LAB_MIMO_LOOPBACK_ENABLED:'true',MODULE_LAB_MIMO_MODEL_SHA256:digest,
    MODULE_LAB_MIMO_LOOPBACK_PORT:String(server.address().port)};
  return {env,events,generate:createModuleLabMiMoLoopbackAdapter({env})};
}
test('real loopback HTTP, pinned tag before and after, complete exact file only',async t=>{
  const f=await setup(t);const result=await f.generate(fixture());
  assert.deepEqual(result,{status:'GENERATED',files});
  assert.deepEqual(f.events.map(e=>e.method+' '+e.path),['GET /api/tags','GET /api/status','POST /api/chat','GET /api/tags','GET /api/status']);
  const request=f.events[2].body;
  assert.equal(request.model,model);assert.equal(request.stream,false);assert.equal(request.format,'json');
  assert.equal(request.tools,undefined);assert.equal(request.options.num_ctx,16384);
  const input=JSON.parse(request.messages[1].content);assert.equal(input.sources.length,2);assert.equal(input.sources[1].path,'tests/example.test.mjs');
});
test('disabled, invalid pin, and non-admitted input refuse before socket',async t=>{
  const f=await setup(t);f.env.MODULE_LAB_MIMO_LOOPBACK_ENABLED='false';
  await assert.rejects(f.generate(fixture()),{code:'MODULE_LAB_MIMO_NOT_CONFIGURED'});
  f.env.MODULE_LAB_MIMO_LOOPBACK_ENABLED='true';f.env.MODULE_LAB_MIMO_MODEL_SHA256='not-a-pin';
  await assert.rejects(f.generate(fixture()),{code:'MODULE_LAB_MIMO_NOT_CONFIGURED'});
  f.env.MODULE_LAB_MIMO_MODEL_SHA256=digest;
  await assert.rejects(f.generate({...fixture(),cloud_fallback_allowed:true}),{code:'MODULE_LAB_MIMO_REQUEST_INVALID'});
  assert.equal(f.events.length,0);
});
test('tampered source, extra file and oversized prompt never dispatch',async t=>{
  const f=await setup(t);const r=fixture();r.sources[0].content='tampered';
  await assert.rejects(f.generate(r),{code:'MODULE_LAB_MIMO_SOURCE_INVALID'});
  const extra=fixture();extra.sources.push(source('src/modules/extra.js','x'));
  await assert.rejects(f.generate(extra),{code:'MODULE_LAB_MIMO_REQUEST_INVALID'});
  await assert.rejects(f.generate({...fixture(),goal:'X'.repeat(9000)}),{code:'MODULE_LAB_MIMO_PROMPT_BUDGET'});
  assert.equal(f.events.length,0);
});
test('wrong digest does not start inference',async t=>{
  const f=await setup(t,{tags:res=>json(res,{models:[{name:model,digest:'c'.repeat(64)}]})});
  await assert.rejects(f.generate(fixture()),{code:'MODULE_LAB_MIMO_TAG_UNVERIFIED'});
  assert.deepEqual(f.events.map(e=>e.path),['/api/tags']);
});
test('tag change after inference rejects late output, no retry',async t=>{
  const f=await setup(t,{tags:(res,n)=>json(res,{models:[{name:model,digest:n===1?digest:'c'.repeat(64)}]})});
  await assert.rejects(f.generate(fixture()),{code:'MODULE_LAB_MIMO_TAG_UNVERIFIED'});
  assert.deepEqual(f.events.map(e=>e.path),['/api/tags','/api/status','/api/chat','/api/tags']);
});
test('redirect is refused before inference; no redirected request',async t=>{
  const f=await setup(t,{tags:res=>{res.writeHead(307,{location:'/api/chat'});res.end();}});
  await assert.rejects(f.generate(fixture()),{code:'MODULE_LAB_MIMO_HTTP_REFUSED'});
  assert.equal(f.events.length,1);
});
for(const [label,response,code] of [
  ['wrong reported model',reply({model:'other'}),'MODULE_LAB_MIMO_COMPLETION_UNCONFIRMED'],
  ['truncated completion',reply({done_reason:'length'}),'MODULE_LAB_MIMO_COMPLETION_UNCONFIRMED'],
  ['zero evaluation',reply({eval_count:0}),'MODULE_LAB_MIMO_COMPLETION_UNCONFIRMED'],
  ['tool calls',reply({message:{role:'assistant',content:'{}',tool_calls:[{}]}}),'MODULE_LAB_MIMO_COMPLETION_UNCONFIRMED'],
  ['unexpected path',reply({message:{role:'assistant',content:JSON.stringify({files:[{path:'tests/example.test.mjs',content:'fake'}]})}}),'MODULE_LAB_MIMO_OUTPUT_SCOPE_INVALID'],
  ['model claims tests passed',reply({message:{role:'assistant',content:JSON.stringify({files,tests_passed:true})}}),'MODULE_LAB_MIMO_OUTPUT_INVALID'],
  ['invalid JSON',reply({message:{role:'assistant',content:'not JSON'}}),'MODULE_LAB_MIMO_OUTPUT_INVALID']
]){
  test(label+' must not return candidate or retry',async t=>{
    const f=await setup(t,{chat:(_req,res)=>json(res,response)});
    await assert.rejects(f.generate(fixture()),{code});assert.deepEqual(f.events.map(e=>e.path),['/api/tags','/api/status','/api/chat']);
  });
}
test('configuration rotation during inference refuses result',async t=>{
  const f=await setup(t,{chat:(_req,res,env)=>{env.MODULE_LAB_MIMO_MODEL_SHA256='c'.repeat(64);json(res,reply());}});
  await assert.rejects(f.generate(fixture()),{code:'MODULE_LAB_MIMO_TRUST_CHANGED'});
  assert.equal(f.events.length,3);
});
test('STOP closes HTTP socket while inference pending, no post-check or replay',async t=>{
  let started,closed;const start=new Promise(r=>started=r),close=new Promise(r=>closed=r);
  const f=await setup(t,{chat:(_req,res)=>{res.on('close',closed);started();}});
  const stop=new AbortController();const pending=f.generate({...fixture(),signal:stop.signal});
  await start;stop.abort();await assert.rejects(pending,{name:'AbortError'});await close;
  assert.deepEqual(f.events.map(e=>e.path),['/api/tags','/api/status','/api/chat']);
});
test('deadline closes pending HTTP socket; no fallback or replay',async t=>{
  let closed;const close=new Promise(r=>closed=r);
  const f=await setup(t,{chat:(_req,res)=>{res.on('close',closed);}});
  await assert.rejects(f.generate({...fixture(),expires_at:Date.now()+1500}));
  await close;assert.deepEqual(f.events.map(e=>e.path),['/api/tags','/api/status','/api/chat']);
});
test('oversized response is bounded and refused',async t=>{
  const f=await setup(t,{chat:(_req,res)=>json(res,reply({message:{role:'assistant',content:'x'.repeat(140*1024)}}))});
  await assert.rejects(f.generate(fixture()),{code:'MODULE_LAB_MIMO_RESPONSE_BUDGET'});assert.equal(f.events.length,3);
});
test('duplicate matching tags cannot attest a unique model',async t=>{
  const f=await setup(t,{tags:res=>json(res,{models:[{name:model,digest},{model,digest}]})});
  await assert.rejects(f.generate(fixture()),{code:'MODULE_LAB_MIMO_TAG_UNVERIFIED'});assert.equal(f.events.length,1);
});
test('lost response after chat dispatch is unconfirmed and never retried',async t=>{
  const f=await setup(t,{chat:(_req,res)=>{res.writeHead(200,{'content-type':'application/json','content-length':1000});
    res.write('{"model":');res.destroy();}});
  await assert.rejects(f.generate(fixture()));assert.deepEqual(f.events.map(e=>e.path),['/api/tags','/api/status','/api/chat']);
});
for(const cloudMode of ['local','enabled-before','enabled-after'])test('signed plan -> reservation -> private service -> actual local HTTP -> '+cloudMode,async t=>{
  const {inspectModuleLabSourcePreflight}=await import('../src/modules/module-lab-source-inspection.js');
  const {moduleLabAdmissionRequestIdentity,moduleLabAdmissionSigningBytes}=await import('../src/modules/module-lab-authorization-proof.js');
  const {reserveModuleLabAdmission}=await import('../src/modules/module-lab-admission-reservation.js');
  const {generateReservedModuleLabCandidate,createModuleLabIsolatedGenerator}=await import('../src/modules/module-lab-isolated-generation.js');
  const {createModuleLabPrivateEndpoint}=await import('../src/modules/module-lab-private-transport.js');
  const {readAutonomyControl,autonomyControlCasValues}=await import('../src/evolution/autonomy-control.js');
  const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
  const {readFile}=await import('node:fs/promises');
  const r=fixture(),owner='fixture-owner',grantId='mimo-loopback-grant';
  const sha256=v=>createHash('sha256').update(typeof v==='string'||Buffer.isBuffer(v)?v:JSON.stringify(v)).digest('hex');
  const ownerDb=sqliteD1({maintenanceFence:true}),ledgerDb=sqliteD1();
  t.after(()=>{ownerDb.close();ledgerDb.close();});
  const metadata={source:'runtime',paused:false,owner_stopped:false,owner_control_version:42,updated_at:42};
  await ownerDb.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind('mel-autonomy-control',42,'RUNNING',JSON.stringify(metadata)).run();
  const controlHash=sha256(autonomyControlCasValues(await readAutonomyControl(ownerDb),{exact:true}));
  const sql=await readFile(new URL('../scripts/sql/module-lab-admission-ledger.sql',import.meta.url),'utf8');
  for(const statement of sql.split(';').map(s=>s.trim()).filter(Boolean))await ledgerDb.prepare(statement).run();
  await ledgerDb.prepare('INSERT INTO module_lab_admission_control VALUES(1,?,?,?,?,?,?,?)')
    .bind(owner,sha,42,controlHash,1,0,0).run();
  let dispatchState;
  const f=await setup(t,{status:(res,n)=>json(res,{cloud:{disabled:cloudMode==='local'||(cloudMode==='enabled-after'&&n===1)}}),chat:async(_req,res)=>{
    dispatchState=(await ledgerDb.prepare('SELECT state FROM module_lab_generation_claims WHERE grant_id=?').bind(grantId).first())?.state;
    json(res,reply());
  }});
  const reader={pinned_sha:sha,content_ref:sha,repository:'fixture/repo',branch:'main',
    approvedSnapshot:async()=>({remote_verified:true,pinned:true,sha,repository:'fixture/repo',branch:'main'}),
    read:async p=>{const s=r.sources.find(s=>s.path===p);return {path:p,content:s.content,sha:s.blob_sha,repository:'fixture/repo',branch:'main',source_ref:sha};}};
  const args={goal:r.goal,paths:r.sources.map(s=>s.path),reader,deployedSha:sha,actor:owner};
  const {inspection}=await inspectModuleLabSourcePreflight({...args,env:{MELITURGOS_USER:owner}});
  const identity=await moduleLabAdmissionRequestIdentity({goal:r.goal,inspection,executionPolicy:'DEFAULT'});
  const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const spki=Buffer.from(await crypto.subtle.exportKey('spki',pair.publicKey));
  const grant={grant_id:grantId,key_sha256:sha256(spki),owner,repository:'fixture/repo',branch:'main',source_sha:sha,
    goal_sha256:identity.goal_sha256,inspection_sha256:identity.inspection_sha256,execution_policy:'DEFAULT',
    module_id:r.plan.module_id,test_plan_sha256:sha256(r.plan),issued_at:Date.now()-1000,expires_at:Date.now()+60_000};
  const signature=Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,moduleLabAdmissionSigningBytes(grant))).toString('base64');
  const env={MELITURGOS_USER:owner,DB:ownerDb,MODULE_LAB_ADMISSION_DB:ledgerDb,
    MODULE_LAB_ADMISSION_RESERVATION_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:sha,
    MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI:spki.toString('base64'),
    MODULE_LAB_AUTHORIZATION_STORE:{get:async k=>{
      const value=k.startsWith('module-lab/review-plan/v1/')?r.plan:{grant,signature};
      const data=Buffer.from(JSON.stringify(value));return {size:data.length,body:new Response(data).body};}}};
  await reserveModuleLabAdmission({...args,env,authorizationId:grantId});
  const generator=createModuleLabIsolatedGenerator({env:{...env,MODULE_LAB_ISOLATED_SERVICE_ENABLED:'true'},reader,generateLocal:f.generate});
  const endpoint=createModuleLabPrivateEndpoint({generator,authorize:()=>true}); // fixture authority only
  const callerEnv={...env,MODULE_LAB_ISOLATED_GENERATION_ENABLED:'true',MODULE_LAB_ISOLATED_TRANSPORT_MODE:'private-fetch-v1',
    MODULE_LAB_ISOLATED_GENERATOR:{fetch:(url,options)=>endpoint.fetch(new Request(url,options))}};
  if(cloudMode!=='local'){
    await assert.rejects(generateReservedModuleLabCandidate({...args,env:callerEnv,authorizationId:grantId}),
      {code:'MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY'});
    const blocked=await ledgerDb.prepare('SELECT * FROM module_lab_generation_claims WHERE grant_id=?').bind(grantId).first();
    assert.equal(blocked.state,'DISPATCHED_NON_REPLAYABLE');
    assert.equal(blocked.candidate_digest,null);
    const revocation=await ledgerDb.prepare('SELECT * FROM module_lab_generation_revocations WHERE grant_id=?').bind(grantId).first();
    assert.equal(revocation.proof_sha256,blocked.proof_sha256);
    const before=f.events.length;
    assert.equal(f.events.filter(e=>e.path==='/api/chat').length,cloudMode==='enabled-after'?1:0);
    await assert.rejects(generateReservedModuleLabCandidate({...args,env:callerEnv,authorizationId:grantId}));
    assert.equal(f.events.length,before,'revoked one-shot grant must never dispatch again');
    return;
  }
  const result=await generateReservedModuleLabCandidate({...args,env:callerEnv,authorizationId:grantId});
  assert.equal(dispatchState,'DISPATCHED_NON_REPLAYABLE');
  assert.equal(result.status,'GENERATED_UNVERIFIED');assert.equal(result.files[0].content,files[0].content);
  assert.equal(result.tests_executed,false);assert.equal(result.activation_allowed,false);assert.equal(result.release_allowed,false);
  const recorded=await ledgerDb.prepare('SELECT * FROM module_lab_generation_claims WHERE grant_id=?').bind(grantId).first();
  assert.equal(recorded.state,'GENERATED_UNVERIFIED');assert.equal(recorded.candidate_digest,result.candidate_digest);
  await assert.rejects(generateReservedModuleLabCandidate({...args,env:callerEnv,authorizationId:grantId}),{code:'MODULE_LAB_GENERATION_CLAIM_REFUSED'});
  assert.deepEqual(f.events.map(e=>e.path),['/api/tags','/api/status','/api/chat','/api/tags','/api/status']);
});

for(const [label,value] of [
  ['missing proof',{}],['enabled',{cloud:{disabled:false}}],['string',{cloud:{disabled:'true'}}],
  ['number',{cloud:{disabled:1}}]
])test('cloud-only preflight rejects '+label+' before inference',async t=>{
  const f=await setup(t,{status:res=>json(res,value)});
  await assert.rejects(f.generate(fixture()),{code:'MODULE_LAB_MIMO_CLOUD_DISABLED_UNCONFIRMED'});
  assert.equal(f.events.filter(e=>e.path==='/api/status').length,1);
  assert.equal(f.events.filter(e=>e.path==='/api/chat').length,0);
});
test('cloud-only missing status route refuses before inference',async t=>{
  const f=await setup(t,{status:res=>json(res,{},404)});
  await assert.rejects(f.generate(fixture()),{code:'MODULE_LAB_MIMO_HTTP_REFUSED'});
  assert.equal(f.events.filter(e=>e.path==='/api/chat').length,0);
});
test('cloud-only postflight rejects a daemon changing state during inference',async t=>{
  const f=await setup(t,{status:(res,n)=>json(res,{cloud:{disabled:n===1}})});
  await assert.rejects(f.generate(fixture()),{code:'MODULE_LAB_MIMO_CLOUD_DISABLED_UNCONFIRMED'});
  assert.equal(f.events.filter(e=>e.path==='/api/status').length,2);
  assert.equal(f.events.filter(e=>e.path==='/api/chat').length,1);
});

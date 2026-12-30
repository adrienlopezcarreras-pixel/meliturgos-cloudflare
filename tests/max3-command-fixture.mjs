import assert from 'node:assert/strict';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {D1DevJobRepository} from '../src/dev/d1-dev-job-repository.js';
import {flattenRoadmap} from '../src/roadmap/master-roadmap.js';
import {roadmapCodeMissionContext,roadmapCodeMissionGoal} from '../src/evolution/roadmap-code-missions.js';
import {prepareRoadmapTask} from '../src/max3/roadmap-task.js';
import {planSha256} from '../src/portability/atomic-dispatch.mjs';
import {LAB_COMMAND_ADMISSION_SQL} from '../src/max3/lab-command-dispatch.js';
import {createPinnedLabCommandWorker} from '../scripts/max3-lab-command-worker.mjs';
import {makeLabCommandRequest,verifyLabCommandResponse,LAB_COMMAND_NONCE_TABLE_SQL} from '../src/max3/lab-command-auth.js';
import {randomBytes,generateKeyPairSync,createHash,sign} from 'node:crypto';
import {LAB_LAUNCH_APPROVAL_SCHEMA,labLaunchApprovalTranscript,LAB_LAUNCH_APPROVAL_TABLE_SQL,verifyLabLaunchApproval,reserveLabLaunchApproval} from '../scripts/max3-lab-owner-approval.mjs';
import {nativeAdmissionScope} from '../scripts/max3-native-supervisor-admission.mjs';
import {mkdtempSync,mkdirSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createConnection} from 'node:net';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {provisionLabCommandDatabase,openLabCommandDatabase,labMissionDatabaseName} from '../scripts/max3-lab-command-database.mjs';
const owner='max3-lab-owner',repo='test/lab-repo',ref='candidate/mel-clean-autonomy',digest='a'.repeat(64);
export const configuration={MEL_PERMISSION_OWNER_ID:owner,MELITURGOS_USER:owner,MELITURGOS_PASSWORD:'synthetic-fixture-only-password-123456',
 MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_ASSIGNMENT_ENABLED:'true',MAX3_CODER_ENABLED:'true',MAX3_MIMO_MODEL_DIGEST:digest,
 MEL_GITHUB_REPOSITORY:repo,MEL_GITHUB_BRANCH:ref};
const body=value=>new TextEncoder().encode(JSON.stringify(value));
const parse=r=>JSON.parse(new TextDecoder().decode(r.body));
export async function withCommandDatabase(binding,fn,roadmapId='MEL-LIFE-01',existingDb=null){
 const db=existingDb||sqliteD1();
 const run=(s,...a)=>db.prepare(s).bind(...a).run();
 try{
  const repository=new D1DevJobRepository(db);await repository.init();
  const now=Date.now();
  await run("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES('mel-autonomy-control',?,'MAX_AUTONOMY',?)",now,JSON.stringify({max_autonomy:true,paused:false,owner_control_version:1,launch_approved_sha:binding.source_sha}));
  if(!existingDb){
  await run("CREATE TABLE IF NOT EXISTS permission_device_bindings(device_id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,token_hash TEXT NOT NULL,created_at INTEGER NOT NULL,revoked_at INTEGER)");
  await run("CREATE TABLE IF NOT EXISTS max3_authorizations(owner_id TEXT PRIMARY KEY,authorization_id TEXT NOT NULL,device_id TEXT NOT NULL,repository TEXT NOT NULL,base_ref TEXT NOT NULL,scope_json TEXT NOT NULL,status TEXT NOT NULL,updated_at INTEGER NOT NULL)");
  await run("CREATE TABLE IF NOT EXISTS computer_historical_replay_fences(command_id TEXT PRIMARY KEY)");
  }
  const metadata={remote_access_enabled:true,local_compute_enabled:true,local_compute_profile:'light',engine_version:'1.5.50',engine_heartbeat_at:now,
    local_only_ollama_contract:'v1',local_only_model_digest_contract:'v1',max2_observed_cpu_guard_contract:'v3',
    local_compute_telemetry:{observed_at:now,cpu_percent:5,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}};
  await run("INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,'LAB','windows','[]','[]',0,?,?,?)",binding.device_id,'synthetic-hash',now,now,JSON.stringify(metadata));
  await run("INSERT INTO permission_device_bindings(device_id,owner_id,token_hash,created_at,revoked_at) VALUES(?,?,?,?,NULL)",binding.device_id,owner,'synthetic-hash',now);
  const item=flattenRoadmap().find(row=>row.id===roadmapId);
  const context={roadmap_id:item.id,...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof,source:'autonomy-supervisor'};
  const job=await repository.create({id:'lab-job-fixture',requested_by:'mel-autonomy',goal:roadmapCodeMissionGoal(item),optional_context:context});
  const task=await prepareRoadmapTask(repository,job.id);
  await run("INSERT INTO max3_authorizations VALUES(?,?,?,?,?,?,'ACTIVE',?)",owner,'auth-fixture',binding.device_id,repo,ref,JSON.stringify({[task.roadmapId]:task.contractRevision}),now);
  const deadline=now+90000,plan={schema:'mel.sovereignty.local-command/v1',origin_engine:'MAX3',owner_authorized:true,internal_executor:true,
    steps:[{action:'sovereignty.ai.invoke',payload:{model:'mimo-v2.6:9b-q4_K_M',model_digest:digest,local_only:true,required_compute_profile:'light',messages:[{role:'user',content:'Synthetic local task '+roadmapId}],temperature:0,max_tokens:256,max3_job_id:job.id,owner_inference_deadline_ms:deadline,max3_roadmap_id:task.roadmapId,max3_base_sha:'e'.repeat(40),max3_worker_sha:binding.source_sha}}]};
  const planJson=JSON.stringify(plan),commandId='lab-command-fixture',session='lab-session-fixture';
  const assignment={owner,device_id:binding.device_id,repository:repo,base_ref:ref,job_created_at:job.created_at,authorization_id:'auth-fixture',owner_control_version:1,task};
  const receipt={command_id:commandId,device_id:binding.device_id,session_id:session,plan_sha256:await planSha256(planJson),deadline_at:deadline};
  await run("UPDATE dev_jobs SET status='MAX3_ASSIGNED',result_json=?,updated_at=? WHERE id=?",JSON.stringify({max3_assignment:assignment,max3_coder:receipt}),now,job.id);
  await run("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,'PENDING',?)",commandId,binding.device_id,session,planJson,now);
  if(!existingDb){
  await run("CREATE TABLE max3_lab_database_identity(singleton INTEGER PRIMARY KEY,lab_id TEXT,scope TEXT,source_sha TEXT)");
  await run("INSERT INTO max3_lab_database_identity VALUES(1,?,'MAX3_LAB_COMMAND_ONLY',?)",binding.lab_id,binding.source_sha);
  await run(LAB_COMMAND_ADMISSION_SQL);
  await run(LAB_COMMAND_NONCE_TABLE_SQL);
  }
  await run("INSERT INTO max3_lab_command_admission VALUES(1,?,?,?,?,?,?,1,?)",binding.lab_id,binding.pairing_id,binding.device_id,binding.source_sha,binding.key_id,owner,now+120000);
  await fn({db,run,commandId});
 }finally{if(!existingDb)db.close();}
}
export const answer={outputs:[{action:'sovereignty.ai.invoke',backend:'ollama-localhost',model:'mimo-v2.6:9b-q4_K_M',model_digest:digest,
 text:'Synthetic inference answer.',network_scope:'localhost-only',ollama_cloud_disabled:true}]};

// One in-memory command. The Windows worker supplies the real native listener.
// No model is run and no production credentials or database are used.
// The watchdog may close the listener before or during a final HTTP request.
// Prove actual refusal on a fresh TCP socket, not an arbitrary fetch rejected
// promise or an artificially stopped listener. Keep the deadline bounded.
async function assertRevokedPortClosed(){
 const deadline=performance.now()+4000;
 while(performance.now()<deadline){
  const closed=await new Promise((resolve,reject)=>{
   const socket=createConnection({host:'127.0.0.1',port:17693});
   const timer=setTimeout(()=>{socket.destroy();reject(new Error('MAX3_STOP_PROBE_TIMEOUT'));},500);
   socket.once('connect',()=>{clearTimeout(timer);socket.destroy();resolve(false);});
   socket.once('error',error=>{clearTimeout(timer);if(error.code==='ECONNREFUSED')resolve(true);else if(error.code==='ECONNRESET')resolve(false);else reject(error);});
  });
  if(closed)return;
  await delay(25);
 }
 assert.fail('MAX3_STOP_PORT_STILL_OPEN');
}
// Node prints nested errors (including causes) and the Windows probe truncates
// stderr. Put both public labels first and never attach raw exceptions.
const httpFailureTags=new Set([
 'MAX3_LAB_LISTENER_NOT_ADMITTED','MAX3_FIXTURE_PRE_READY_CLAIM_NOT_REFUSED',
 'MAX3_FIXTURE_READINESS_REFUSED','MAX3_FIXTURE_CLAIM_REFUSED','MAX3_FIXTURE_COMMAND_MISSING',
 'MAX3_FIXTURE_RUNNING_CONTROL_REFUSED','MAX3_FIXTURE_RESULT_REFUSED',
 'MAX3_STOP_PROBE_TIMEOUT','MAX3_STOP_PORT_STILL_OPEN'
]);
function combinedFixtureFailure(primary,stop){
 const message=Object.getOwnPropertyDescriptor(primary??{},'message')?.value;
 // AssertionError may append a diff containing private fixture data.
 const tag=typeof message==='string'?message.split('\n',1)[0]:null;
 const first=httpFailureTags.has(tag)?tag:'MAX3_FIXTURE_HTTP_FAILED';
 const timeout='MAX3_LAB_LISTENER_STOP_UNCONFIRMED';
 const second=Object.getOwnPropertyDescriptor(stop??{},'message')?.value===timeout?timeout:'MAX3_FIXTURE_STOP_FAILED';
 return new AggregateError([new Error(first),new Error(second)],first+' + '+second);
}
export async function exerciseCommandHttp(binding,open,roadmapId='MEL-LIFE-01',existingDb=null,waitForWatchdog=false,expectOwnerApproval=false){
 return withCommandDatabase(binding,async({db,commandId,run})=>{
  const secret=randomBytes(32).toString('hex');
  const listener=await open({binding,secret,db,configuration});
  let failure;
  try{
   await listener.start();
   async function send(method,path,bytes=new Uint8Array(),revoked=false){
    const request=await makeLabCommandRequest({binding,secret,nonce:randomBytes(32).toString('hex'),method,path,body:bytes});
    const headers={'x-max3-lab-nonce':request.nonce,'x-max3-lab-issued-at':String(request.issued_at),
     'x-max3-lab-body-sha256':request.body_sha256,'x-max3-lab-proof':request.proof};
    if(method==='POST')headers['content-type']='application/json; charset=utf-8';
    let raw,received;
    try{
     raw=await fetch('http://127.0.0.1:17693'+path,{method,headers,body:method==='POST'?bytes:undefined,redirect:'manual',signal:AbortSignal.timeout(5000)});
     received=new Uint8Array(await raw.arrayBuffer());
    }catch(error){
     // Only connection closure is an acceptable alternative to unsigned 403.
     // Any headers already received must themselves be unsigned 403.
     if(!revoked||!['ECONNREFUSED','ECONNRESET','UND_ERR_SOCKET'].includes(error?.cause?.code))throw error;
     if(raw){assert.equal(raw.status,403);assert.equal(raw.headers.get('x-max3-lab-proof'),null);assert.equal(raw.headers.get('x-max3-lab-body-sha256'),null);}
     return;
    }
    const response={status:raw.status,body_sha256:raw.headers.get('x-max3-lab-body-sha256'),proof:raw.headers.get('x-max3-lab-proof')};
    if(revoked){
     assert.equal(raw.status,403);
     assert.equal(received.length,0);
     assert.equal(response.proof,null);
     assert.equal(response.body_sha256,null);
     return;
    }
    return {status:raw.status,body:(await verifyLabCommandResponse({binding,secret,request,requestBody:bytes,response,status:raw.status,body:received})).body};
   }
   if(expectOwnerApproval){
    const denied=await send('GET','/api/computer/v1/commands');
    assert.equal(denied.status,409,'MAX3_FIXTURE_PRE_READY_CLAIM_NOT_REFUSED');
    const before=await db.prepare("SELECT status,plan_json,claimed_at FROM computer_commands WHERE id=?").bind(commandId).first();
    const ready=await send('GET','/api/computer/v1/lab-ready');
    assert.equal(ready.status,200,'MAX3_FIXTURE_READINESS_REFUSED');
    const proof=parse(ready);
    assert.equal(proof.ready,true);assert.equal(proof.command_id,commandId);
    assert.equal(proof.plan_sha256,createHash('sha256').update(before.plan_json).digest('hex'));
    assert.equal(proof.source_sha,binding.source_sha);assert.equal(proof.model_digest,digest);
    assert.deepEqual(await db.prepare("SELECT status,plan_json,claimed_at FROM computer_commands WHERE id=?").bind(commandId).first(),before);
   }
   const claimed=await send('GET','/api/computer/v1/commands');
   assert.equal(claimed.status,200,'MAX3_FIXTURE_CLAIM_REFUSED');
   const {command}=parse(claimed);
   assert.ok(command,'MAX3_FIXTURE_COMMAND_MISSING');
   assert.equal(command.id,commandId);
   assert.equal(command.plan.steps.length,1);
   const step=command.plan.steps[0];
   assert.equal(step.action,'sovereignty.ai.invoke');
   assert.equal(step.payload.max3_roadmap_id,roadmapId);
   assert.equal(step.payload.max3_worker_sha,binding.source_sha);
   assert.equal(step.payload.model,answer.outputs[0].model);
   assert.equal(step.payload.model_digest,digest);
   assert.equal(step.payload.local_only,true);
   assert.equal(parse(await send('GET','/api/computer/v1/control-state?command_id='+commandId)).permitted,true,'MAX3_FIXTURE_RUNNING_CONTROL_REFUSED');
   assert.equal(parse(await send('POST','/api/computer/v1/result',body({command_id:commandId,ok:true,result:answer}))).ok,true,'MAX3_FIXTURE_RESULT_REFUSED');
   assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'SUCCEEDED');
   const nonces=await db.prepare('SELECT COUNT(*) n FROM max3_lab_command_nonces').first('n');
   await run('UPDATE max3_lab_command_admission SET enabled=0');
   if(waitForWatchdog)await assertRevokedPortClosed();
   await send('GET','/api/computer/v1/commands',new Uint8Array(),true);
   await assertRevokedPortClosed();
   assert.equal(await db.prepare('SELECT COUNT(*) n FROM max3_lab_command_nonces').first('n'),nonces);
   assert.equal(await db.prepare('SELECT status FROM computer_commands').first('status'),'SUCCEEDED');
  }catch(error){
   failure={error};
   throw error;
  }finally{
   try{await listener.stop();}
   catch(stopError){
    if(!failure)throw stopError;
    throw combinedFixtureFailure(failure.error,stopError);
   }
  }
  // The terminal receipt is a success assertion, not a cleanup action. If
  // the HTTP body or admission failed, preserve that error; still stop above.
  await listener.verifyReceipt?.();
  await assert.rejects(listener.start(),/ONE_SHOT/);
 },roadmapId,existingDb);
}

// A real file owned by the test worker. No production DB or credentials.
// The HTTP receipt and STOP must still be present on a fresh SQLite handle.
export async function exercisePersistentCommandHttp(binding,open,expectOwnerApproval=false,waitForWatchdog=false){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'mel-command-http-'));
 const dir=join(root,'MEL-Max3-Lab','worker');
 let active;
 try{
  mkdirSync(dir,{recursive:true});
  const options={databasePath:join(dir,labMissionDatabaseName('lab-command-fixture')),labId:binding.lab_id,sourceSha:binding.source_sha};
  await provisionLabCommandDatabase(options);
  active=await openLabCommandDatabase(options);
  const optionsPath=options.databasePath;
  await exerciseCommandHttp(binding,options=>open(options,optionsPath),'MEL-LIFE-01',active.db,waitForWatchdog,expectOwnerApproval);
  active.close();active=await openLabCommandDatabase(options);
  assert.equal(await active.db.prepare('SELECT status FROM computer_commands').first('status'),'SUCCEEDED');
  assert.equal(await active.db.prepare('SELECT enabled FROM max3_lab_command_admission').first('enabled'),0);
  assert.ok(await active.db.prepare('SELECT COUNT(*) n FROM max3_lab_command_nonces').first('n')>=3);
  assert.equal(await active.db.prepare('SELECT COUNT(*) n FROM max3_lab_launch_approvals').first('n'),expectOwnerApproval?1:0);
 }finally{
  if(active)active.close();
  rmSync(root,{recursive:true,force:true});
 }
}

// Fixture only. The real owner key must never be embedded or supplied here.
export function makeFixtureLaunchApproval(binding,supervisorPin,commandId,planJson,overrides={},secret='e'.repeat(64)){
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const ownerPublicKeyPem=publicKey.export({type:'spki',format:'pem'});
 const ownerPublicKeySha256=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex');
 const now=Date.now();
 const approval={schema:LAB_LAUNCH_APPROVAL_SCHEMA,scope_sha256:nativeAdmissionScope(binding).toString('hex'),
  supervisor_public_key_sha256:supervisorPin,owner_public_key_sha256:ownerPublicKeySha256,
  owner_id:configuration.MEL_PERMISSION_OWNER_ID,repository:configuration.MEL_GITHUB_REPOSITORY,
  base_ref:configuration.MEL_GITHUB_BRANCH,model_digest:configuration.MAX3_MIMO_MODEL_DIGEST,
  transport_key_sha256:createHash('sha256').update(Buffer.from(secret,'hex')).digest('hex'),
  command_id:commandId,plan_sha256:createHash('sha256').update(planJson).digest('hex'),
  nonce:randomBytes(32).toString('hex'),issued_at:now,expires_at:now+60000,...overrides};
 approval.signature=sign(null,labLaunchApprovalTranscript(approval),privateKey).toString('hex');
 return {approval,ownerPublicKeyPem,ownerPublicKeySha256};
}
export function exerciseNativeCommands(binding,publicKeyPem,publicKeySha256){
 return exercisePersistentCommandHttp(binding, async ({db,...options},databasePath)=>{
  const row=await db.prepare("SELECT id,plan_json FROM computer_commands WHERE status='PENDING'").first();
  const owner=makeFixtureLaunchApproval(binding,publicKeySha256,row.id,row.plan_json,{},options.secret);
  // The actual native CNG sample, never fixture timestamps, must refresh
  // both measurements before the approved command can be claimed.
  await db.prepare("UPDATE computer_devices SET metadata=json_set(metadata,'$.local_compute_telemetry.observed_at',1,'$.engine_heartbeat_at',1)").run();

  const manifestBytes=Buffer.from(JSON.stringify({schema:'mel.max3.lab-worker-launch.v1',binding,databasePath,
    approval:owner.approval,ownerPublicKeyPem:owner.ownerPublicKeyPem,supervisorPublicKeyPem:publicKeyPem}),'utf8');
  const worker=await createPinnedLabCommandWorker({manifestBytes,manifestSha256:createHash('sha256').update(manifestBytes).digest('hex'),
    ownerPublicKeySha256:owner.ownerPublicKeySha256,supervisorPublicKeySha256:publicKeySha256,secret:options.secret});
  return {start:worker.start,stop:worker.stop,async verifyReceipt(){
    const receipt=await worker.receipt();
    assert.equal(receipt.command_id,row.id);
    assert.equal(receipt.plan_sha256,owner.approval.plan_sha256);
    assert.equal(receipt.status,'SUCCEEDED');
    assert.match(receipt.result_sha256,/^[a-f0-9]{64}$/);
    const metadata=JSON.parse((await db.prepare('SELECT metadata FROM computer_devices').first()).metadata);
    assert.ok(metadata.local_compute_telemetry.observed_at>1);
    assert.equal(metadata.local_compute_telemetry.gpu_available,false);
    console.log('MAX3_NATIVE_SIGNED_TELEMETRY_REFRESH_OK');
    console.log('MAX3_NATIVE_WORKER_DATABASE_RECEIPT_OK');
  }};
 },true);
}

// Hosted Windows only: the distributed engine, not a JS client, must claim
// and submit. The model endpoint is deliberately synthetic; no real inference.
// The fixed fixture key is public test data and never used by product launch.
export async function exerciseActualEngine(binding,publicKeyPem,publicKeySha256){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'mel-actual-engine-'));
 const dir=join(root,'MEL-Max3-Lab','worker');
 const secret='e5'.repeat(32);
 let active,worker,model,chatCalls=0,modelError;const modelRoutes=[];
 try{
  mkdirSync(dir,{recursive:true});
  const options={databasePath:join(dir,labMissionDatabaseName('lab-command-fixture')),labId:binding.lab_id,sourceSha:binding.source_sha};
  await provisionLabCommandDatabase(options);
  active=await openLabCommandDatabase(options);
  await withCommandDatabase(binding,async({db,commandId})=>{
   const row=await db.prepare("SELECT id,plan_json FROM computer_commands WHERE status='PENDING'").first();
   const owner=makeFixtureLaunchApproval(binding,publicKeySha256,row.id,row.plan_json,{},secret);
   const manifestBytes=Buffer.from(JSON.stringify({schema:'mel.max3.lab-worker-launch.v1',binding,databasePath:options.databasePath,
     approval:owner.approval,ownerPublicKeyPem:owner.ownerPublicKeyPem,supervisorPublicKeyPem:publicKeyPem}),'utf8');
   worker=await createPinnedLabCommandWorker({manifestBytes,manifestSha256:createHash('sha256').update(manifestBytes).digest('hex'),
     ownerPublicKeySha256:owner.ownerPublicKeySha256,supervisorPublicKeySha256:publicKeySha256,secret});
   const modelName=answer.outputs[0].model;
   model=createServer(async(req,res)=>{
    try{
     assert.equal(req.headers.host,'127.0.0.1:11434');
     if(modelRoutes.length<32)modelRoutes.push(['/api/status','/api/tags','/api/ps','/api/chat'].includes(req.url)?req.url:'unexpected');
     let response;
     if(req.method==='GET'&&req.url==='/api/status')response={cloud:{disabled:true}};
     else if(req.method==='GET'&&req.url==='/api/tags')response={models:[{name:modelName,digest:'sha256:'+digest,size:1048576}]};
     else if(req.method==='GET'&&req.url==='/api/ps')response={models:[]};
     else if(req.method==='POST'&&req.url==='/api/chat'){
      assert.equal(++chatCalls,1);
      const chunks=[];let total=0;
      for await(const chunk of req){total+=chunk.length;assert.ok(total<=32768);chunks.push(chunk);}
      const request=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.equal(request.model,modelName);
      assert.deepEqual(request.messages,[{role:'user',content:'Synthetic local task MEL-LIFE-01'}]);
      assert.equal(request.stream,false);assert.equal(request.options.num_gpu,0);
      assert.equal((await db.prepare("SELECT status FROM computer_commands WHERE id=?").bind(commandId).first()).status,'RUNNING');
      response={model:modelName,done:true,done_reason:'stop',message:{content:answer.outputs[0].text}};
     }else throw new Error('UNEXPECTED_MODEL_ROUTE');
     res.writeHead(200,{'content-type':'application/json','connection':'close'});res.end(JSON.stringify(response));
    }catch(error){modelError=error;res.writeHead(500,{'connection':'close'});res.end();}
   });
   await new Promise((ok,fail)=>{model.once('error',fail);model.listen({host:'127.0.0.1',port:11434,exclusive:true},ok);});
   await worker.start();
   let timedOut=false;
   const timeout=setTimeout(()=>{timedOut=true;void worker.stop().catch(()=>{});},65000);
   try{assert.equal(await worker.whenStopped(),true);}finally{clearTimeout(timeout);}
   if(chatCalls!==1||modelError||timedOut){
    const row=await db.prepare('SELECT status,error_code FROM computer_commands').first();
    const nonces=await db.prepare('SELECT COUNT(*) n FROM max3_lab_command_nonces').first('n');
    const errorCode=/^[A-Z0-9_]{1,128}$/.test(row.error_code||'')?row.error_code:null;
    console.error('MAX3_NATIVE_ACTUAL_ENGINE_DIAGNOSTIC '+JSON.stringify({status:row.status,errorCode,nonces,modelRoutes,chatCalls,timedOut}));
   }
   assert.equal(timedOut,false,'native engine did not revoke the worker before the deadline');
   assert.ifError(modelError);assert.equal(chatCalls,1);
   const receipt=await worker.receipt();
   assert.equal(receipt.command_id,commandId);assert.equal(receipt.status,'SUCCEEDED');
   const result=await db.prepare('SELECT status,result_json FROM computer_commands WHERE id=?').bind(commandId).first();
   assert.equal(result.status,'SUCCEEDED');
   const outputs=JSON.parse(result.result_json).outputs;
   assert.equal(outputs.length,1);assert.equal(outputs[0].text,answer.outputs[0].text);
   assert.equal(outputs[0].model_digest,digest);
   assert.equal((await db.prepare('SELECT COUNT(*) n FROM max3_lab_launch_approvals').first()).n,1);
   // A real native engine exit must have revoked the listener, not a result
   // generated by the worker or an explicit synthetic STOP before success.
   await assertRevokedPortClosed();
   console.log('MAX3_NATIVE_ACTUAL_ENGINE_WORKER_RECEIPT_OK');
  },'MEL-LIFE-01',active.db);
 }finally{
  try{if(worker)await worker.stop();}
  finally{
   if(model){model.closeAllConnections();if(model.listening)await new Promise(ok=>model.close(ok));}
   if(active)active.close();
   rmSync(root,{recursive:true,force:true});
  }
 }
}

// Hosted/local fixture only: reserve a genuine ephemeral signed approval
// in the disposable in-memory DB for the actual PowerShell client tests.
export async function approveFixtureCommand(db,binding,commandId,secret){
 await db.prepare(LAB_LAUNCH_APPROVAL_TABLE_SQL).run();
 const row=await db.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(commandId).first();
 const supervisorPin='9a'.repeat(32);
 const owner=makeFixtureLaunchApproval(binding,supervisorPin,commandId,row.plan_json,{},secret);
 const proof=verifyLabLaunchApproval({...owner,binding,configuration,supervisorPin,
   transportKeySha256:createHash('sha256').update(Buffer.from(secret,'hex')).digest('hex')});
 assert.equal(await reserveLabLaunchApproval({db,proof,binding,configuration,planJson:row.plan_json}),true);
 return Object.freeze({...proof,planJson:row.plan_json});
}

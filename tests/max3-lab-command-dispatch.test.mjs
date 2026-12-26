import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {D1DevJobRepository} from '../src/dev/d1-dev-job-repository.js';
import {flattenRoadmap} from '../src/roadmap/master-roadmap.js';
import {roadmapCodeMissionContext,roadmapCodeMissionGoal} from '../src/evolution/roadmap-code-missions.js';
import {prepareRoadmapTask} from '../src/max3/roadmap-task.js';
import {planSha256} from '../src/portability/atomic-dispatch.mjs';
import {createLabCommandDispatcher,LAB_COMMAND_ADMISSION_SQL} from '../src/max3/lab-command-dispatch.js';
import {createAuthorizedLabCommandListener} from '../scripts/max3-lab-command-server.mjs';
import {makeLabCommandRequest,verifyLabCommandResponse,LAB_COMMAND_NONCE_TABLE_SQL} from '../src/max3/lab-command-auth.js';
import {randomBytes} from 'node:crypto';
const binding={lab_id:'a1'.repeat(32),pairing_id:'b2'.repeat(16),device_id:'max3-lab-fixture',source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const owner='max3-lab-owner',repo='test/lab-repo',ref='candidate/mel-clean-autonomy',digest='a'.repeat(64);
const configuration={MEL_PERMISSION_OWNER_ID:owner,MELITURGOS_USER:owner,MELITURGOS_PASSWORD:'synthetic-fixture-only-password-123456',
 MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_ASSIGNMENT_ENABLED:'true',MAX3_CODER_ENABLED:'true',MAX3_MIMO_MODEL_DIGEST:digest,
 MEL_GITHUB_REPOSITORY:repo,MEL_GITHUB_BRANCH:ref};
const body=value=>new TextEncoder().encode(JSON.stringify(value));
const parse=r=>JSON.parse(new TextDecoder().decode(r.body));
const get=(dispatch,path)=>dispatch({method:'GET',path:'/api/computer/v1/'+path,body:new Uint8Array()});
const post=(dispatch,path,data)=>dispatch({method:'POST',path:'/api/computer/v1/'+path,body:body(data)});
async function fixture(fn){
 const db=sqliteD1();
 const run=(s,...a)=>db.prepare(s).bind(...a).run();
 try{
  const repository=new D1DevJobRepository(db);await repository.init();
  const now=Date.now();
  await run("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES('mel-autonomy-control',?,'MAX_AUTONOMY',?)",now,JSON.stringify({max_autonomy:true,paused:false,owner_control_version:1,launch_approved_sha:binding.source_sha}));
  await run("CREATE TABLE IF NOT EXISTS permission_device_bindings(device_id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,token_hash TEXT NOT NULL,created_at INTEGER NOT NULL,revoked_at INTEGER)");
  await run("CREATE TABLE IF NOT EXISTS max3_authorizations(owner_id TEXT PRIMARY KEY,authorization_id TEXT NOT NULL,device_id TEXT NOT NULL,repository TEXT NOT NULL,base_ref TEXT NOT NULL,scope_json TEXT NOT NULL,status TEXT NOT NULL,updated_at INTEGER NOT NULL)");
  await run("CREATE TABLE IF NOT EXISTS computer_historical_replay_fences(command_id TEXT PRIMARY KEY)");
  const metadata={remote_access_enabled:true,local_compute_enabled:true,local_compute_profile:'light',engine_version:'1.5.50',engine_heartbeat_at:now,
    local_only_ollama_contract:'v1',local_only_model_digest_contract:'v1',max2_observed_cpu_guard_contract:'v3',
    local_compute_telemetry:{observed_at:now,cpu_percent:5,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}};
  await run("INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,'LAB','windows','[]','[]',0,?,?,?)",binding.device_id,'synthetic-hash',now,now,JSON.stringify(metadata));
  await run("INSERT INTO permission_device_bindings(device_id,owner_id,token_hash,created_at,revoked_at) VALUES(?,?,?,?,NULL)",binding.device_id,owner,'synthetic-hash',now);
  const item=flattenRoadmap().find(row=>row.id==='MEL-LIFE-01');
  const context={roadmap_id:item.id,...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof,source:'autonomy-supervisor'};
  const job=await repository.create({id:'lab-job-fixture',requested_by:'mel-autonomy',goal:roadmapCodeMissionGoal(item),optional_context:context});
  const task=await prepareRoadmapTask(repository,job.id);
  await run("INSERT INTO max3_authorizations VALUES(?,?,?,?,?,?,'ACTIVE',?)",owner,'auth-fixture',binding.device_id,repo,ref,JSON.stringify({[task.roadmapId]:task.contractRevision}),now);
  const deadline=now+90000,plan={schema:'mel.sovereignty.local-command/v1',origin_engine:'MAX3',owner_authorized:true,internal_executor:true,
    steps:[{action:'sovereignty.ai.invoke',payload:{model:'mimo-v2.6:9b-q4_K_M',model_digest:digest,local_only:true,required_compute_profile:'light',max3_job_id:job.id,owner_inference_deadline_ms:deadline,max3_roadmap_id:task.roadmapId,max3_base_sha:'e'.repeat(40),max3_worker_sha:binding.source_sha}}]};
  const planJson=JSON.stringify(plan),commandId='lab-command-fixture',session='lab-session-fixture';
  const assignment={owner,device_id:binding.device_id,repository:repo,base_ref:ref,job_created_at:job.created_at,authorization_id:'auth-fixture',owner_control_version:1,task};
  const receipt={command_id:commandId,device_id:binding.device_id,session_id:session,plan_sha256:await planSha256(planJson),deadline_at:deadline};
  await run("UPDATE dev_jobs SET status='MAX3_ASSIGNED',result_json=?,updated_at=? WHERE id=?",JSON.stringify({max3_assignment:assignment,max3_coder:receipt}),now,job.id);
  await run("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,'PENDING',?)",commandId,binding.device_id,session,planJson,now);
  await run("CREATE TABLE max3_lab_database_identity(singleton INTEGER PRIMARY KEY,lab_id TEXT,scope TEXT,source_sha TEXT)");
  await run("INSERT INTO max3_lab_database_identity VALUES(1,?,'MAX3_LAB_COMMAND_ONLY',?)",binding.lab_id,binding.source_sha);
  await run(LAB_COMMAND_ADMISSION_SQL);
  await run(LAB_COMMAND_NONCE_TABLE_SQL);
  await run("INSERT INTO max3_lab_command_admission VALUES(1,?,?,?,?,?,?,1,?)",binding.lab_id,binding.pairing_id,binding.device_id,binding.source_sha,binding.key_id,owner,now+120000);
  let live=true;
  const {dispatchAuthorized:dispatch,isAdmitted}=createLabCommandDispatcher({binding,db,configuration,supervisorAdmitted:async()=>live});
  await fn({db,run,commandId,dispatch,isAdmitted,stop:()=>{live=false;}});
 }finally{db.close();}
}
const answer={outputs:[{action:'sovereignty.ai.invoke',backend:'ollama-localhost',model:'mimo-v2.6:9b-q4_K_M',model_digest:digest,
 text:'Synthetic inference answer.',network_scope:'localhost-only',ollama_cloud_disabled:true}]};
test('real canonical authority: claim once, running control, exact result receipt',()=>fixture(async({db,commandId,dispatch,isAdmitted})=>{
 assert.equal(await isAdmitted(),true);
 const claimed=await get(dispatch,'commands');
 assert.equal(claimed.status,200,JSON.stringify(parse(claimed)));
 assert.equal(parse(claimed).command.id,commandId);
 assert.equal(parse(await get(dispatch,'commands')).command,null);
 assert.equal(parse(await get(dispatch,'control-state?command_id='+commandId)).permitted,true);
 assert.equal((await post(dispatch,'result',{command_id:commandId,ok:true,result:{outputs:[]}})).status,409);
 assert.equal((await post(dispatch,'result',{command_id:commandId,ok:true,result:answer})).status,200);
 assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'SUCCEEDED');
 assert.equal(parse(await post(dispatch,'result',{command_id:commandId,ok:true,result:answer})).already_recorded,true);
 assert.equal((await post(dispatch,'result',{command_id:commandId,ok:true,result:{outputs:[]}})).status,409);
}));
test('STOP, foreign database, revoked owner, wrong key and missing supervisor fail closed',async()=>{
 for(const mode of ['stop','foreign','revoked','key','supervisor','historical']){
  await fixture(async({db,run,dispatch,stop,commandId})=>{
   if(mode==='stop')await run('UPDATE max3_lab_command_admission SET enabled=0');
   if(mode==='foreign')await run("UPDATE max3_lab_database_identity SET scope='MAX3_LAB_PAIRING_ONLY'");
   if(mode==='revoked')await run("UPDATE max3_authorizations SET status='REVOKED'");
   if(mode==='key')await run("UPDATE max3_lab_command_admission SET key_id='other'");
   if(mode==='supervisor')stop();
   if(mode==='historical')await run('INSERT INTO computer_historical_replay_fences VALUES(?)',commandId);
   assert.equal((await get(dispatch,'commands')).status,409,mode);
   assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'PENDING');
  });
 }
});
test('revocation racing exact SQL update never hands out command',()=>fixture(async({db,run,dispatch})=>{
 const prepare=db.prepare.bind(db);let attacked=false;
 db.prepare=sql=>{
  const statement=prepare(sql);
  if(sql.startsWith("UPDATE computer_commands SET status='RUNNING'")){
   const original=statement.run.bind(statement);
   statement.run=async()=>{if(!attacked){attacked=true;await run('UPDATE max3_lab_command_admission SET enabled=0');}return original();};
  }
  return statement;
 };
 assert.equal((await get(dispatch,'commands')).status,409);
 assert.equal(attacked,true);
 assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'PENDING');
}));
test('heartbeat does not create owner permissions and result after revocation is refused',()=>fixture(async({db,run,dispatch,commandId})=>{
 const r=await post(dispatch,'heartbeat',{remote_access_enabled:true,local_compute_enabled:true,local_compute_profile:'performance',local_compute_telemetry:{cpu_percent:0}});
 assert.equal(r.status,200);
 const metadata=JSON.parse((await db.prepare('SELECT metadata FROM computer_devices').first()).metadata);
 assert.equal(metadata.remote_access_enabled,true);assert.equal(metadata.local_compute_profile,'light');assert.equal(metadata.local_compute_telemetry.cpu_percent,5);
 assert.equal((await get(dispatch,'commands')).status,200);
 await run("UPDATE max3_authorizations SET status='REVOKED'");
 assert.equal((await get(dispatch,'control-state?command_id='+commandId)).status,409);
 assert.equal((await post(dispatch,'result',{command_id:commandId,ok:true,result:answer})).status,409);
 assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'RUNNING');
}));

test('negative local heartbeat latches STOP, positive heartbeat cannot undo it',()=>fixture(async({db,dispatch})=>{
 assert.equal((await post(dispatch,'heartbeat',{remote_access_enabled:false,local_compute_enabled:true})).status,409);
 assert.equal((await db.prepare('SELECT enabled FROM max3_lab_command_admission').first()).enabled,0);
 assert.equal((await post(dispatch,'heartbeat',{remote_access_enabled:true,local_compute_enabled:true})).status,409);
 assert.equal((await get(dispatch,'commands')).status,409);
}));

// Fixed port is shared with the HALTED pairing fixture, so the real HTTP
// path runs only in its dedicated sequential CI step, never a parallel glob.
test('actual HTTP authenticates and claims canonical MiMo command then records result',{skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},()=>fixture(async({db,commandId,run})=>{
 const secret='e5'.repeat(32);
 const listener=createAuthorizedLabCommandListener({binding,secret,db,configuration,supervisorAdmitted:async()=>true});
 try{
  await listener.start();
  async function send(method,path,bytes=new Uint8Array()){
   const request=await makeLabCommandRequest({binding,secret,nonce:randomBytes(32).toString('hex'),method,path,body:bytes});
   const headers={'x-max3-lab-nonce':request.nonce,'x-max3-lab-issued-at':String(request.issued_at),
    'x-max3-lab-body-sha256':request.body_sha256,'x-max3-lab-proof':request.proof};
   if(method==='POST')headers['content-type']='application/json; charset=utf-8';
   const raw=await fetch('http://127.0.0.1:17693'+path,{method,headers,body:method==='POST'?bytes:undefined,redirect:'manual',signal:AbortSignal.timeout(5000)});
   const response={status:raw.status,body_sha256:raw.headers.get('x-max3-lab-body-sha256'),proof:raw.headers.get('x-max3-lab-proof')};
   const received=new Uint8Array(await raw.arrayBuffer());
   return {status:raw.status,body:(await verifyLabCommandResponse({binding,secret,request,requestBody:bytes,response,status:raw.status,body:received})).body};
  }
  assert.equal(parse(await send('GET','/api/computer/v1/commands')).command.id,commandId);
  assert.equal(parse(await send('GET','/api/computer/v1/control-state?command_id='+commandId)).permitted,true);
  assert.equal(parse(await send('POST','/api/computer/v1/result',body({command_id:commandId,ok:true,result:answer}))).ok,true);
  assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'SUCCEEDED');
  await run('UPDATE max3_lab_command_admission SET enabled=0');
  await assert.rejects(send('GET','/api/computer/v1/commands'));
 }finally{await listener.stop();}
 await assert.rejects(listener.start(),/ONE_SHOT/);
}));

test('listener refuses startup without independent admission and cannot be rearmed',()=>fixture(async({db})=>{
 const secret='e5'.repeat(32);
 let admitted=false;
 const listener=createAuthorizedLabCommandListener({binding,secret,db,configuration,supervisorAdmitted:async()=>admitted});
 await assert.rejects(listener.start(),/NOT_ADMITTED/);
 admitted=true;
 await await assert.rejects(listener.start(),/ONE_SHOT/);
 await listener.stop();
}));
test('STOP while initial admission is unresolved permanently refuses binding',()=>fixture(async({db})=>{
 const secret='e5'.repeat(32);
 let release;
 const admitted=new Promise(ok=>{release=ok;});
 const listener=createAuthorizedLabCommandListener({binding,secret,db,configuration,supervisorAdmitted:()=>admitted});
 const starting=listener.start();
 await listener.stop();
 release(true);
 await assert.rejects(starting,/NOT_ADMITTED/);
 await await assert.rejects(listener.start(),/ONE_SHOT/);
}));
test('native admission loss closes fixed listener and forbids restart',{skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},()=>fixture(async({db})=>{
 const secret='e5'.repeat(32);
 let admitted=true;
 const listener=createAuthorizedLabCommandListener({binding,secret,db,configuration,supervisorAdmitted:async()=>admitted});
 try{
  await listener.start();
  admitted=false;
  const method='GET',path='/api/computer/v1/commands';
  const req=await makeLabCommandRequest({binding,secret,nonce:randomBytes(32).toString('hex'),method,path,body:new Uint8Array()});
  const headers={'x-max3-lab-nonce':req.nonce,'x-max3-lab-issued-at':String(req.issued_at),
    'x-max3-lab-body-sha256':req.body_sha256,'x-max3-lab-proof':req.proof};
  await assert.rejects(fetch('http://127.0.0.1:17693'+path,{headers,signal:AbortSignal.timeout(3000)}));
  await listener.stop();
  assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'PENDING');
  admitted=true;
  await await assert.rejects(listener.start(),/ONE_SHOT/);
  // A fresh TCP connection must fail once the close has been confirmed.
  await assert.rejects(fetch('http://127.0.0.1:17693'+path,{headers,signal:AbortSignal.timeout(3000)}));
 }finally{await listener.stop();}
}));

// An incomplete request cannot extend the lifetime of the admitted listener.
test('explicit STOP closes an incomplete real HTTP request without consuming a nonce',{skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},()=>fixture(async({db})=>{
 const {createConnection}=await import('node:net');
 const secret='e5'.repeat(32);
 let admissionCalls=0,seen; const requestSeen=new Promise(ok=>{seen=ok;});
 const listener=createAuthorizedLabCommandListener({binding,secret,db,configuration,supervisorAdmitted:async()=>{if(++admissionCalls===3)seen();return true;}});
 let socket;
 try{
  await listener.start();
  const method='POST',path='/api/computer/v1/heartbeat',bytes=body({remote_access_enabled:true,local_compute_enabled:true});
  const req=await makeLabCommandRequest({binding,secret,nonce:randomBytes(32).toString('hex'),method,path,body:bytes});
  socket=createConnection({host:'127.0.0.1',port:17693});
  await new Promise((ok,fail)=>{socket.once('connect',ok);socket.once('error',fail);});
  const disconnected=new Promise(ok=>socket.once('close',ok));
  socket.on('error',()=>{});
  socket.write([method+' '+path+' HTTP/1.1','Host: 127.0.0.1:17693','Content-Type: application/json; charset=utf-8','Content-Length: '+bytes.length,'X-Max3-Lab-Nonce: '+req.nonce,'X-Max3-Lab-Issued-At: '+req.issued_at,'X-Max3-Lab-Body-Sha256: '+req.body_sha256,'X-Max3-Lab-Proof: '+req.proof,'','{'].join('\r\n'));
  let timer;
  try{await Promise.race([requestSeen,new Promise((_,fail)=>{timer=setTimeout(()=>fail(new Error('request not received')),3000);})]);}
  finally{clearTimeout(timer);}
  await listener.stop();
  await disconnected;
  assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'PENDING');
  assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM max3_lab_command_nonces').first()).count,0);
 }finally{socket?.destroy();await listener.stop();}
}));

test('non-responsive native approval times out and permanently refuses startup',()=>fixture(async({db})=>{
 const listener=createAuthorizedLabCommandListener({binding,secret:'e5'.repeat(32),db,configuration,supervisorAdmitted:()=>new Promise(()=>{})});
 try{await assert.rejects(listener.start(),/NOT_ADMITTED/);await assert.rejects(listener.start(),/ONE_SHOT/);}finally{await listener.stop();}
}));
test('idle listener closes on native loss without an HTTP request',{skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},()=>fixture(async({db})=>{
 const {createConnection}=await import('node:net');
 const {setTimeout:delay}=await import('node:timers/promises');
 let admitted=true,calls=0;
 const listener=createAuthorizedLabCommandListener({binding,secret:'e5'.repeat(32),db,configuration,supervisorAdmitted:async()=>{calls++;return admitted;}});
 function canConnect(){return new Promise(resolve=>{
  const socket=createConnection({host:'127.0.0.1',port:17693});
  socket.once('connect',()=>{socket.destroy();resolve(true);});
  socket.once('error',()=>{socket.destroy();resolve(false);});
  socket.setTimeout(500,()=>{socket.destroy();resolve(false);});
 });}
 try{
  await listener.start();
  assert.equal(await canConnect(),true);
  admitted=false;
  const previousCalls=calls;
  const until=Date.now()+3000;
  let closed=false;
  do{await delay(60);closed=!await canConnect();}while(!closed&&Date.now()<until);
  assert.equal(closed,true,'idle port must close without HTTP authentication');
  assert.ok(calls>previousCalls,'watchdog must independently query native admission');
  assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'PENDING');
  assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM max3_lab_command_nonces').first()).count,0);
  admitted=true;
  await assert.rejects(listener.start(),/ONE_SHOT/);
 }finally{await listener.stop();}
}));

import test from 'node:test';
import assert from 'node:assert/strict';
import {createLabCommandDispatcher} from '../src/max3/lab-command-dispatch.js';
import {createAuthorizedLabCommandListener} from '../scripts/max3-lab-command-server.mjs';
import {makeLabCommandRequest} from '../src/max3/lab-command-auth.js';
import {randomBytes} from 'node:crypto';
import {inspect} from 'node:util';
const binding={lab_id:'a1'.repeat(32),pairing_id:'b2'.repeat(16),device_id:'max3-lab-fixture',source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const body=value=>new TextEncoder().encode(JSON.stringify(value));
const parse=r=>JSON.parse(new TextDecoder().decode(r.body));
const get=(dispatch,path)=>dispatch({method:'GET',path:'/api/computer/v1/'+path,body:new Uint8Array()});
const post=(dispatch,path,data)=>dispatch({method:'POST',path:'/api/computer/v1/'+path,body:body(data)});
import {withCommandDatabase,exerciseCommandHttp,exercisePersistentCommandHttp,configuration,answer,approveFixtureCommand} from './max3-command-fixture.mjs';
function fixture(fn){
 return withCommandDatabase(binding,async({db,run,commandId})=>{
  let live=true;
  const {dispatchAuthorized:dispatch,isAdmitted}=createLabCommandDispatcher({binding,db,configuration,supervisorAdmitted:async()=>live});
  await fn({db,run,commandId,dispatch,isAdmitted,stop:()=>{live=false;}});
 });
}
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
test('actual HTTP authenticates and claims canonical MiMo command then records result',{skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},
 ()=>exerciseCommandHttp(binding,options=>createAuthorizedLabCommandListener({...options,supervisorAdmitted:async()=>true})));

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

for(const [reason,sql] of [
 ['owner STOP',"UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.owner_stopped',1)"],
 ['revoked owner',"UPDATE max3_authorizations SET status='REVOKED'"],
 ['expired admission','UPDATE max3_lab_command_admission SET expires_at=0'],
 ['disabled device','UPDATE computer_devices SET halted=1'],
 ['withdrawn compute consent',"UPDATE computer_devices SET metadata=json_set(metadata,'$.local_compute_enabled',0)"],
 ['changed launch revision',"UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha','other')"],
 ['stalled database',null],
]){
 test('idle supervisor closes permanently on '+reason,{skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},()=>fixture(async({db,run})=>{
  const {createConnection}=await import('node:net');
  const {setTimeout:delay}=await import('node:timers/promises');
  const listener=createAuthorizedLabCommandListener({binding,secret:'e5'.repeat(32),db,configuration,supervisorAdmitted:async()=>true});
  let socket;
  const prepare=db.prepare;
  try{
   await listener.start();
   socket=createConnection({host:'127.0.0.1',port:17693});
   await new Promise((ok,fail)=>{socket.once('connect',ok);socket.once('error',fail);});
   const closed=new Promise(ok=>socket.once('close',()=>ok(true)));
   socket.on('error',()=>{});
   if(sql)await run(sql);
   else db.prepare=()=>({bind(){return this;},first:()=>new Promise(()=>{})});
   assert.equal(await Promise.race([closed,delay(4000,false,{ref:false})]),true,reason);
   db.prepare=prepare;
   await listener.stop();
   await assert.rejects(listener.start(),/ONE_SHOT/);
   assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'PENDING');
   assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM max3_lab_command_nonces').first()).count,0);
  }finally{db.prepare=prepare;socket?.destroy();await listener.stop();}
 }));
}

for(const roadmapId of ['MEL-AUDIT-03','MEL-AUDIT-05','MEL-AUDIT-07','MEL-AUDIT-04','MEL-AUDIT-02',
 'MEL-AUDIT-06','MEL-MANIFEST-04','MEL-MANIFEST-05','MEL-MANIFEST-01']){
 test('authenticated MiMo HTTP transport with synthetic response for '+roadmapId,
  {skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},
  ()=>exerciseCommandHttp(binding,options=>createAuthorizedLabCommandListener({...options,supervisorAdmitted:async()=>true}),roadmapId));
}

test('startup refuses a stalled authority read and discards late permission',()=>fixture(async({db})=>{
 const prepare=db.prepare;
 let finish;
 const pending=new Promise(resolve=>{finish=resolve;});
 db.prepare=()=>({bind(){return this;},first:()=>pending});
 const listener=createAuthorizedLabCommandListener({binding,secret:'e5'.repeat(32),db,configuration,supervisorAdmitted:async()=>true});
 try{
  await assert.rejects(listener.start(),/NOT_ADMITTED/);
  finish({allowed:1});
  db.prepare=prepare;
  await assert.rejects(listener.start(),/ONE_SHOT/);
 }finally{db.prepare=prepare;finish(null);await listener.stop();}
}));

test('real HTTP command authority on a persistent lab DB preserves receipt and STOP after reopen',
 {skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},
 ()=>exercisePersistentCommandHttp(binding,options=>createAuthorizedLabCommandListener({...options,supervisorAdmitted:async()=>true})));

test('persistent HTTP receipt verification runs after STOP and its refusal fails the fixture',
 {skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},async()=>{
  for(const refuse of [false,true]){
   let checked=0;
   const exercise=exercisePersistentCommandHttp(binding,options=>{
    const listener=createAuthorizedLabCommandListener({...options,supervisorAdmitted:async()=>true});
    return {...listener,async verifyReceipt(){
     checked++;
     assert.equal(await listener.whenStopped(),true);
     assert.equal(await options.db.prepare('SELECT status FROM computer_commands').first('status'),'SUCCEEDED');
     if(refuse)throw new Error('FIXTURE_RECEIPT_REFUSED');
    }};
   });
   if(refuse)await assert.rejects(exercise,/FIXTURE_RECEIPT_REFUSED/);
   else await exercise;
   assert.equal(checked,1);
  }
 });

test('persistent HTTP failure after startup still stops and never asks for a success receipt',
 {skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},async()=>{
  let stopped=false,checked=0;
  // Deliberately omit the fixture's owner approval while requiring its
  // readiness assertions: the real HTTP exchange must fail before success.
  await assert.rejects(exercisePersistentCommandHttp(binding,options=>{
   const listener=createAuthorizedLabCommandListener({...options,supervisorAdmitted:async()=>true});
   return {...listener,async stop(){
    await listener.stop();stopped=await listener.whenStopped();
   },async verifyReceipt(){checked++;throw new Error('FIXTURE_RECEIPT_REFUSED');}};
  },true),error=>error.code==='ERR_ASSERTION'&&error.actual===200&&error.expected===409);
  assert.equal(stopped,true);
  assert.equal(checked,0);
 });

test('HTTP and STOP failures retain both diagnostics in order without exposing exception details',
 {skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},async()=>{
  let stops=0,checked=0;
  for(const failHttp of [true,false]){
   const stopError=new Error('MAX3_LAB_LISTENER_STOP_UNCONFIRMED',{cause:new Error('private-stop-detail')});
   const exercise=exercisePersistentCommandHttp(binding,options=>{
    const listener=createAuthorizedLabCommandListener({...options,supervisorAdmitted:async()=>true});
    return {...listener,async stop(){
     stops++;await listener.stop();throw stopError;
    },async verifyReceipt(){checked++;}};
   },failHttp);
   await assert.rejects(exercise,error=>{
    if(!failHttp)return error===stopError;
    assert.ok(error instanceof AggregateError);
    const tags=['MAX3_FIXTURE_PRE_READY_CLAIM_NOT_REFUSED','MAX3_LAB_LISTENER_STOP_UNCONFIRMED'];
    assert.deepEqual(error.errors.map(e=>e.message),tags);
    assert.equal(error.message,tags.join(' + '));
    assert.doesNotMatch(inspect(error,{depth:null}),/private-stop-detail/);
    return true;
   });
  }
  assert.equal(stops,2);
  assert.equal(checked,0);
 });

test('untrusted startup and STOP exceptions never become public fixture diagnostics',async()=>{
 await assert.rejects(exerciseCommandHttp(binding,()=>({
  async start(){throw new Error('MAX3_FIXTURE_PRIVATE_START_DETAIL');},
  async stop(){throw new Error('MAX3_FIXTURE_PRIVATE_STOP_DETAIL');}
 })),error=>{
  assert.ok(error instanceof AggregateError);
  assert.deepEqual(error.errors.map(e=>e.message),['MAX3_FIXTURE_HTTP_FAILED','MAX3_FIXTURE_STOP_FAILED']);
  assert.doesNotMatch(inspect(error,{depth:null}),/PRIVATE_(START|STOP)_DETAIL/);
  return true;
 });
});

test('persistent STOP closes the port before a later authenticated request even if watchdog wins the race',
 {skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},
 ()=>exercisePersistentCommandHttp(binding,options=>createAuthorizedLabCommandListener({...options,supervisorAdmitted:async()=>true}),false,true));

test('readiness requires reserved approval and does not claim, then permits only the exact pending command',async()=>{
 await fixture(async({dispatch,db})=>{
  assert.equal((await get(dispatch,'lab-ready')).status,409);
  assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'PENDING');
 });
 await withCommandDatabase(binding,async({db,run,commandId})=>{
  const approvedCommand=await approveFixtureCommand(db,binding,commandId,'e5'.repeat(32));
  const {dispatchAuthorized:dispatch}=createLabCommandDispatcher({binding,db,configuration,approvedCommand,supervisorAdmitted:async()=>true});
  assert.equal((await get(dispatch,'commands')).status,409);
  const before=await db.prepare('SELECT * FROM computer_commands').first();
  const ready=await get(dispatch,'lab-ready');
  assert.equal(ready.status,200);
  assert.deepEqual(parse(ready),{ok:true,ready:true,command_id:commandId,plan_sha256:approvedCommand.planSha256,
    source_sha:binding.source_sha,model_digest:configuration.MAX3_MIMO_MODEL_DIGEST,expires_at:approvedCommand.expiresAt});
  assert.deepEqual(await db.prepare('SELECT * FROM computer_commands').first(),before);
  assert.equal((await get(dispatch,'commands')).status,200);
  assert.equal((await get(dispatch,'commands')).status,409);
  assert.equal((await get(dispatch,'lab-ready')).status,409);
 });
});
test('readiness cannot survive plan replacement or STOP between readiness and claim',async()=>{
 for(const mode of ['plan','stop']){
  await withCommandDatabase(binding,async({db,run,commandId})=>{
   const approvedCommand=await approveFixtureCommand(db,binding,commandId,'e5'.repeat(32));
   const {dispatchAuthorized:dispatch}=createLabCommandDispatcher({binding,db,configuration,approvedCommand,supervisorAdmitted:async()=>true});
   assert.equal((await get(dispatch,'lab-ready')).status,200);
   if(mode==='stop')await run('UPDATE max3_lab_command_admission SET enabled=0');
   else await run('UPDATE computer_commands SET plan_json=? WHERE id=?',approvedCommand.planJson+' ',commandId);
   assert.equal((await get(dispatch,'commands')).status,409);
   assert.equal((await get(dispatch,'lab-ready')).status,409);
   assert.equal((await db.prepare('SELECT status FROM computer_commands').first()).status,'PENDING');
  });
 }
});

test('real loopback readiness is signed and cannot claim before approval',{skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},()=>
 exerciseCommandHttp(binding,async options=>{
   const row=await options.db.prepare("SELECT id FROM computer_commands WHERE status='PENDING'").first();
   const approvedCommand=await approveFixtureCommand(options.db,binding,row.id,options.secret);
   return createAuthorizedLabCommandListener({...options,approvedCommand,supervisorAdmitted:async()=>true});
 },'MEL-LIFE-01',null,false,true));

test('native resource refresh changes only measured fields, allows stale snapshots only with new proof, and keeps STOP fenced',async()=>{
 for(const mode of ['fresh','stale','busy','battery','stop','profile','running-other']){
  await withCommandDatabase(binding,async({db,run,commandId})=>{
   const approvedCommand=await approveFixtureCommand(db,binding,commandId,'e5'.repeat(32));
   await run("UPDATE computer_devices SET metadata=json_set(metadata,'$.local_compute_telemetry.observed_at',1,'$.engine_heartbeat_at',1)");
   const before=JSON.parse((await db.prepare('SELECT metadata FROM computer_devices').first()).metadata);
   let measurements=0;
   const {dispatchAuthorized:dispatch}=createLabCommandDispatcher({binding,db,configuration,approvedCommand,supervisorAdmitted:async()=>true,
    supervisorTelemetry:async()=>{
     measurements++;
     if(mode==='stop')await run('UPDATE max3_lab_command_admission SET enabled=0');
     if(mode==='profile')await run("UPDATE computer_devices SET metadata=json_set(metadata,'$.local_compute_profile','performance')");
     if(mode==='running-other')await run("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES('other',?,'other','{}','RUNNING',1)",binding.device_id);
     return {observed_at:mode==='stale'?1:Date.now(),cpu_percent:mode==='busy'?95:5,free_ram_mb:8192,on_battery:mode==='battery'};
    }});
   const ready=await get(dispatch,'lab-ready');
   assert.equal(ready.status,mode==='fresh'?200:409,mode);
   assert.equal(measurements,1,mode);
   assert.equal((await db.prepare('SELECT status FROM computer_commands WHERE id=?').bind(commandId).first()).status,'PENDING');
   if(mode==='fresh'){
    const after=JSON.parse((await db.prepare('SELECT metadata FROM computer_devices').first()).metadata);
    assert.deepEqual({...after,local_compute_telemetry:before.local_compute_telemetry,engine_heartbeat_at:before.engine_heartbeat_at},before);
    assert.ok(after.engine_heartbeat_at>1);assert.equal(after.local_compute_telemetry.gpu_available,false);
    assert.equal((await get(dispatch,'commands')).status,200);
    assert.equal(measurements,2);
    assert.equal(parse(await get(dispatch,'control-state?command_id='+commandId)).permitted,true);
    assert.equal(measurements,3);
   }else assert.equal((await get(dispatch,'commands')).status,409);
  });
 }
});

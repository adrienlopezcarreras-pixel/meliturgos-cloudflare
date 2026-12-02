import test from 'node:test';
import assert from 'node:assert/strict';
import { maybeHandleComputerApi } from '../src/devices/computer-companion-api.js';
import { observeCompanionForMcp } from '../src/devices/companion-mcp-control.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

const authorization='Basic '+Buffer.from('adrien:test').toString('base64');
const path='https://mel.test/api/computer/v1';
function request(pathname,body=null,authenticated=true){
 return new Request(path+pathname,{
  method:body?'POST':'GET',
  headers:{...(authenticated?{authorization}:{}),...(body?{'content-type':'application/json'}:{})},
  ...(body?{body:JSON.stringify(body)}:{})
 });
}
async function seed(db){
 await maybeHandleComputerApi(request('/status'),{DB:db,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'});
 const now=Date.now();
 await db.prepare('INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
  .bind('win-1','token','Windows PC','windows',JSON.stringify(['computer.use']),JSON.stringify(['notepad']),0,now,now,
   JSON.stringify({remote_access_enabled:true,engine_heartbeat_at:now,screen:{x:0,y:0,width:1920,height:1080}})).run();
}
test('owner desktop commands fail fast before queue if remote engine is absent, stale, or locally denied',async()=>{
 const db=sqliteD1();
 const env={DB:db,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
 try{
  await seed(db);
  const capture=()=>maybeHandleComputerApi(request('/commands',{computer_id:'win-1',steps:[{action:'screen.capture'}]}),env);
  const set=async({remote=true,engine=Date.now(),last=Date.now()}={})=>{
   await db.prepare('UPDATE computer_devices SET metadata=?,last_seen_at=? WHERE id=?')
    .bind(JSON.stringify({remote_access_enabled:remote,engine_heartbeat_at:engine}),last,'win-1').run();
  };
  let response=await capture();
  assert.equal(response.status,202);
  let data=await response.json();
  assert.equal(data.status,'PENDING');
  assert.ok(data.command_id);
  await set({engine:Date.now()-60000});
  response=await capture();
  assert.equal(response.status,409);
  assert.equal((await response.json()).code,'COMPUTER_ENGINE_OFFLINE');
  await set({remote:false});
  response=await capture();
  assert.equal(response.status,403);
  assert.equal((await response.json()).code,'REMOTE_ACCESS_DISABLED_LOCALLY');
  await set({last:Date.now()-60000});
  response=await capture();
  assert.equal(response.status,409);
  assert.equal((await response.json()).code,'COMPUTER_DEVICE_OFFLINE');
  await set({engine:Date.now()+60000});
  response=await capture();
  assert.equal(response.status,409);
  assert.equal((await response.json()).code,'COMPUTER_ENGINE_OFFLINE');
  const rows=await db.prepare('SELECT id FROM computer_commands WHERE device_id=?').bind('win-1').all();
  assert.equal(rows.results.length,1,'rejected requests must never create durable pending commands');
  response=await maybeHandleComputerApi(request('/commands',{computer_id:'win-1',steps:[{action:'screen.capture'}]},false),env);
  assert.equal(response.status,401);
 }finally{db.close()}
});

test('MCP observation traverses real SQLite queue, exact paired device claim and receipt without wake delivery',async()=>{
 const DB=sqliteD1();
 const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
 const deviceCall=(id,token,route,body)=>maybeHandleComputerApi(new Request(path+route,{
  method:body?'POST':'GET',
  headers:{authorization:'Bearer '+token,'x-mel-computer-id':id,...(body?{'content-type':'application/json'}:{})},
  ...(body?{body:JSON.stringify(body)}:{})
 }),env);
 try{
  const pair=async id=>{
   const response=await maybeHandleComputerApi(request('/pair',{computer_id:id,platform:'windows',allowed_apps:['notepad']}),env);
   assert.equal(response.status,200);
   return (await response.json()).token;
  };
  const id='mcp-queue-target',other='mcp-queue-other';
  const token=await pair(id),otherToken=await pair(other);
  const heartbeat=async(device,key)=>{
   assert.equal((await deviceCall(device,key,'/heartbeat',{version:'2.3.21',remote_access_enabled:true})).status,200);
   assert.equal((await deviceCall(device,key,'/heartbeat',{engine_version:'1.5.34',remote_access_enabled:true,
    windows_session_id:1,windows_interactive:true,command_queue_state:'idle',allowed_apps:['notepad'],
    screen:{width:1920,height:1080}})).status,200);
  };
  await heartbeat(id,token);
  await heartbeat(other,otherToken);
  let observations=null,proofError=null;
  // Simulate the independent HTTP polling client while the wake transport
  // is unavailable. SQL insertion, claim and result are all real.
  env.COMPANION_PROPOSAL_WAKE={idFromName:name=>name,get:name=>({fetch:async()=>{
   try{
    assert.equal(name,id);
    const wrong=await deviceCall(other,otherToken,'/commands');
    assert.equal(wrong.status,200);
    assert.equal((await wrong.json()).command,null);
    const claimResponse=await deviceCall(id,token,'/commands');
    assert.equal(claimResponse.status,200);
    const claim=(await claimResponse.json()).command;
    assert.ok(claim);
    assert.deepEqual(claim.plan.steps.map(step=>step.action),['ui.snapshot']);
    assert.equal(claim.plan.steps[0].observation_surface,'express');
    const again=await deviceCall(id,token,'/commands');
    assert.equal((await again.json()).command,null);
    const payload={command_id:claim.id,ok:true,result:{outputs:[{action:'ui.snapshot',observation_surface:'express',process:'notepad'}]}};
    const rejected=await deviceCall(other,otherToken,'/result',payload);
    assert.equal(rejected.status,409);
    const accepted=await deviceCall(id,token,'/result',payload);
    assert.equal(accepted.status,200);
    assert.equal((await accepted.json()).ok,true);
    observations={id:claim.id};
   }catch(error){proofError=error;throw error;}
   return new Response(null,{status:503});
  }})};
  const result=await observeCompanionForMcp(env,{computer_id:id,include_screenshot:false,observation_surface:'express',timeoutMs:3000});
  assert.ifError(proofError);
  assert.equal(result.command_id,observations.id);
  assert.equal(result.computer_id,id);
  const rows=(await DB.prepare('SELECT device_id,status,claimed_at,finished_at FROM computer_commands').all()).results;
  assert.equal(rows.length,1);
  assert.equal(rows[0].device_id,id);
  assert.equal(rows[0].status,'SUCCEEDED');
  assert.ok(rows[0].claimed_at>0 && rows[0].finished_at>=rows[0].claimed_at);
 }finally{DB.close();}
});

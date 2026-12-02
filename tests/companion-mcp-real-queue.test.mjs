import test from 'node:test';
import assert from 'node:assert/strict';
import { maybeHandleComputerApi } from '../src/devices/computer-companion-api.js';
import { observeCompanionForMcp } from '../src/devices/companion-mcp-control.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

const authorization='Basic '+Buffer.from('adrien:test').toString('base64');
const path='https://mel.test/api/computer/v1';
function request(pathname,body=null){
 return new Request(path+pathname,{method:body?'POST':'GET',headers:{authorization,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
}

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
  let wakeCalls=0;
  // A failed wake request must never invoke the polling client.
  env.COMPANION_PROPOSAL_WAKE={idFromName:name=>name,get:name=>({fetch:async()=>{
   assert.equal(name,id);
   wakeCalls++;
   return new Response(null,{status:503});
  }})};
  // This independent HTTP client runs concurrently with the MCP request,
  // rather than being invoked by the wake mock. Bound the polling deadline
  // so failures do not leave asynchronous work running after DB.close().
  const pollAndComplete=async()=>{
   const deadline=Date.now()+4000;
   let claim=null;
   while(Date.now()<deadline){
    const wrong=await deviceCall(other,otherToken,'/commands');
    assert.equal(wrong.status,200);
    assert.equal((await wrong.json()).command,null);
    const claimResponse=await deviceCall(id,token,'/commands');
    assert.equal(claimResponse.status,200);
    claim=(await claimResponse.json()).command;
    if(claim)break;
    await new Promise(resolve=>setTimeout(resolve,20));
   }
   assert.ok(claim,'independent HTTP polling must claim the pending MCP observation');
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
   return claim.id;
  };
  const [observed,polled]=await Promise.allSettled([
   observeCompanionForMcp(env,{computer_id:id,include_screenshot:false,observation_surface:'express',timeoutMs:5000}),
   pollAndComplete()
  ]);
  if(polled.status==='rejected')throw polled.reason;
  if(observed.status==='rejected')throw observed.reason;
  const result=observed.value;
  assert.equal(wakeCalls,1);
  assert.equal(result.command_id,polled.value);
  assert.equal(result.computer_id,id);
  const rows=(await DB.prepare('SELECT device_id,status,claimed_at,finished_at FROM computer_commands').all()).results;
  assert.equal(rows.length,1);
  assert.equal(rows[0].device_id,id);
  assert.equal(rows[0].status,'SUCCEEDED');
  assert.ok(rows[0].claimed_at>0 && rows[0].finished_at>=rows[0].claimed_at);
 }finally{DB.close();}
});

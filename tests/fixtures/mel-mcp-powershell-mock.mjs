const commandId='00000000-0000-4000-8000-000000000001';
const expectedOwnerToken='fixture-powershell-owner-token';
let statusReads=0;
let submitReads=0;

globalThis.fetch=async(input,init={})=>{
 const url=new URL(input);
 const method=String(init.method||'GET').toUpperCase();
 const headers=init.headers||{};
 const authorization=headers.authorization||headers.Authorization||'';
 const json=(payload,status=200)=>new Response(JSON.stringify(payload),{
  status,headers:{'content-type':'application/json; charset=utf-8'}
 });
 if(authorization!=='Bearer '+expectedOwnerToken)
  return json({ok:false,code:'AUTH_REQUIRED'},401);

 if(url.pathname==='/api/computer/v1/pc-control'&&method==='POST')throw new Error('FIXTURE_LEGACY_ROUTE_FORBIDDEN');
 if(url.pathname==='/api/computer/v1/pc-control/idempotent'&&method==='POST'){
  if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(headers['idempotency-key']||''))return json({ok:false,code:'FIXTURE_IDEMPOTENCY_KEY_REQUIRED'},400);
  if(process.env.MEL_MCP_TEST_IDEMPOTENT_ROUTE_MISSING==='1')return json({ok:false,code:'COMPUTER_ROUTE_NOT_FOUND'},404);
  let body;
  try{body=JSON.parse(String(init.body||''));}catch{return json({ok:false,code:'INVALID_JSON'},400);}
  if(body.action!=='system.exec'||body.computer_id!=='win-test'||
     typeof body.payload?.command!=='string'||
     !Number.isInteger(body.payload?.timeout_ms)||
     typeof body.payload?.require_success_exit!=='boolean')
   return json({ok:false,code:'FIXTURE_REQUEST_CONTRACT_MISMATCH'},400);
  if(process.env.MEL_MCP_TEST_POWERSHELL_EXPECT_COMMAND&&
     body.payload.command!==process.env.MEL_MCP_TEST_POWERSHELL_EXPECT_COMMAND)
   return json({ok:false,code:'FIXTURE_COMMAND_MISMATCH'},400);
  submitReads++;
  if(process.env.MEL_MCP_TEST_LOST_SUBMIT_ACK==='1'){
   if(submitReads!==1)throw new Error('FIXTURE_UNEXPECTED_REPLAY');
   throw new TypeError('Fixture: connection lost after acceptance');
  }
  if(process.env.MEL_MCP_TEST_ABORTED_SUBMIT==='1'){
   if(submitReads!==1)throw new Error('FIXTURE_UNEXPECTED_REPLAY');
   throw new DOMException('Fixture: response deadline expired','AbortError');
  }
  if(['MEL_MCP_TEST_SUBMIT_503','MEL_MCP_TEST_SUBMIT_BAD_JSON','MEL_MCP_TEST_SUBMIT_BAD_CONTENT_TYPE','MEL_MCP_TEST_SUBMIT_BAD_REFUSAL'].some(flag=>process.env[flag]==='1')){
   if(submitReads!==1)throw new Error('FIXTURE_UNEXPECTED_REPLAY');
   if(process.env.MEL_MCP_TEST_SUBMIT_503==='1')return json({ok:false,code:'TEMPORARY_FAILURE'},503);
   if(process.env.MEL_MCP_TEST_SUBMIT_BAD_JSON==='1')return new Response('{broken',{status:202,headers:{'content-type':'application/json'}});
   if(process.env.MEL_MCP_TEST_SUBMIT_BAD_CONTENT_TYPE==='1')return new Response('unconfirmed',{status:202,headers:{'content-type':'text/plain'}});
   return json({code:'POWERSHELL_LOCAL_OPT_IN_REQUIRED'},403);
  }
  if(process.env.MEL_MCP_TEST_POWERSHELL_DENY==='1')
   return json({ok:false,code:'POWERSHELL_LOCAL_OPT_IN_REQUIRED'},403);
  return json({ok:true,command_id:commandId,status:'PENDING',replayed:false,action:process.env.MEL_MCP_TEST_WRONG_ACTION==='1'?'window.activate':'system.exec',device_id:process.env.MEL_MCP_TEST_WRONG_SUBMIT_DEVICE==='1'?'other-fixture':'win-test'},202);
 }

 if(url.pathname==='/api/computer/v1/pc-control/idempotent'&&method==='GET'){
  if(submitReads!==0||url.searchParams.get('computer_id')!=='win-test'||headers['idempotency-key']!=='00000000-0000-4000-8000-000000000002'||init.body!==undefined)return json({ok:false,code:'FIXTURE_LOOKUP_CONTRACT_MISMATCH'},400);
  if(process.env.MEL_MCP_TEST_LOOKUP_MISSING==='1')return json({ok:false,code:'POWERSHELL_REQUEST_UNCONFIRMED_DO_NOT_RETRY'},404);
  return json({ok:true,computer_id:'win-test',request_key:process.env.MEL_MCP_TEST_WRONG_LOOKUP_KEY==='1'?'different-key':headers['idempotency-key'],command_id:commandId,status:'SUCCEEDED'});
 }
 if(url.pathname==='/api/computer/v1/status'&&method==='GET'){
  if(url.searchParams.get('computer_id')!=='win-test'||
     url.searchParams.get('command_id')!==commandId)
   return json({ok:false,code:'FIXTURE_STATUS_QUERY_MISMATCH'},400);
  statusReads++;
  if(process.env.MEL_MCP_TEST_STALLED_FOLLOWUP==='1'&&statusReads>1){
   await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('FIXTURE_POLL_EXCEEDED_BUDGET')),4000);
    const abort=()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'));};
    if(init.signal?.aborted)abort();
    else init.signal?.addEventListener('abort',abort,{once:true});
   });
  }
  const pending=process.env.MEL_MCP_TEST_POWERSHELL_PENDING==='1';
  const revoked=process.env.MEL_MCP_TEST_POWERSHELL_SERVER_REVOKED==='1';
  const failed=revoked||process.env.MEL_MCP_TEST_POWERSHELL_FAILED==='1';
  const goodOutput={action:'system.exec',exit_code:0,stdout:'MEL_POWERSHELL_FIXTURE_OK',stderr:''};
  const receiptMode=process.env.MEL_MCP_TEST_POWERSHELL_BAD_RECEIPT;
  const malformedOutputs={
   missing:[{action:'system.exec'}],
   exit:[{...goodOutput,exit_code:'0'}],
   stdout:[{...goodOutput,stdout:42}],
   stderr:[{...goodOutput,stderr:null}],
   duplicate:[goodOutput,goodOutput]
  };
  return json({
   ok:true,devices:[],selected_id:process.env.MEL_MCP_TEST_WRONG_SELECTED_DEVICE==='1'?'other-fixture':'win-test',
   commands:[{
    id:process.env.MEL_MCP_TEST_WRONG_COMMAND==='1'?'00000000-0000-4000-8000-000000000002':commandId,device_id:process.env.MEL_MCP_TEST_WRONG_RESULT_DEVICE==='1'?'other-fixture':'win-test',session_id:'fixture-session',
    status:process.env.MEL_MCP_TEST_UNKNOWN_STATUS==='1'?'UNRECOGNIZED':pending?'PENDING':failed?'FAILED':'SUCCEEDED',
    created_at:1796076000000,claimed_at:pending?null:1796076000100,
    finished_at:pending?null:1796076000200,
    result:process.env.MEL_MCP_TEST_PREMATURE_RECEIPT==='1'?{outputs:[goodOutput]}:pending||revoked?null:failed?{outputs:[]}:{outputs:malformedOutputs[receiptMode]||[goodOutput]},
    error_code:revoked?'PERMISSION_GRANT_REVOKED':failed?'SYSTEM_EXEC_TIMEOUT':null
   }]
  });
 }
 return json({ok:false,code:'FIXTURE_ROUTE_NOT_FOUND'},404);
};

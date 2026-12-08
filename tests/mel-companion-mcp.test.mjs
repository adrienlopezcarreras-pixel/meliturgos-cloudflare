import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';

async function request(messages,env={}){
 const child=spawn(process.execPath,['tools/mel-companion-mcp.mjs'],{cwd:process.cwd(),env:{...process.env,...env},stdio:['pipe','pipe','pipe']});
 let buffer='';
 const results=[];
 child.stdout.setEncoding('utf8');
 child.stdout.on('data',x=>{buffer+=x;const rows=buffer.split('\n');buffer=rows.pop();for(const s of rows)if(s.trim())results.push(JSON.parse(s));});
 for(const msg of messages)child.stdin.write(JSON.stringify(msg)+'\n');
 child.stdin.end();
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
 assert.equal(code,0);
 return results;
}

test('stdio server advertises status and consented proposal tools',async()=>{
 const results=await request([
  {jsonrpc:'2.0',id:1,method:'initialize',params:{}},
  {jsonrpc:'2.0',id:2,method:'tools/list'}
 ]);
 assert.equal(results[0].result.serverInfo.name,'mel-companion-consented');
 assert.equal(results[0].result.serverInfo.version,'0.4.0');
 assert.deepEqual(results[1].result.tools.map(t=>t.name),['mel_companion_status','mel_companion_propose','mel_companion_powershell_exec','mel_companion_powershell_wait']);
});

test('missing token returns error and does not claim connected',async()=>{
 const results=await request([{jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}],{MEL_MCP_SERVER_URL:'https://example.com/',MEL_MCP_OWNER_TOKEN:''});
 assert.equal(results[0].result.isError,true);
 assert.match(results[0].result.content[0].text,/MEL_MCP_OWNER_TOKEN_NOT_SET/);
});

test('arbitrary command and unknown arguments rejected',async()=>{
 const results=await request([
  {jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'system.exec',arguments:{command:'whoami'}}},
  {jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'mel_companion_status',arguments:{command:'whoami'}}}
 ]);
 assert.equal(results[0].error.code,-32602);
 assert.equal(results[1].error.code,-32602);
});

test('oversized JSON-RPC line is rejected before parsing',async()=>{
 const huge='x'.repeat(17000);
 const results=await request([{jsonrpc:'2.0',id:6,method:'tools/call',params:{name:'mel_companion_status',arguments:{computer_id:huge}}}]);
 assert.equal(results[0].error.code,-32600);
});

test('HTTP endpoint is rejected without attempting to connect',async()=>{
 const results=await request([{jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}],{
  MEL_MCP_SERVER_URL:'http://127.0.0.1:8787/',MEL_MCP_OWNER_TOKEN:'test-only'
 });
 assert.equal(results[0].result.isError,true);
 assert.match(results[0].result.content[0].text,/MEL_MCP_SERVER_URL_MUST_BE_HTTPS_ORIGIN/);
});

test('MCP initialize, ping and unsupported method are explicit',async()=>{
 const results=await request([
  {jsonrpc:'2.0',id:8,method:'ping'},
  {jsonrpc:'2.0',id:9,method:'not-a-tool'}
 ]);
 assert.deepEqual(results[0].result,{});
 assert.equal(results[1].error.code,-32601);
});

test('invalid owner token with newline is rejected before network access',async()=>{
 const results=await request([{jsonrpc:'2.0',id:10,method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}],{
  MEL_MCP_SERVER_URL:'https://example.com/',MEL_MCP_OWNER_TOKEN:'bad\nheader'
 });
 assert.equal(results[0].result.isError,true);
 assert.match(results[0].result.content[0].text,/MEL_MCP_OWNER_TOKEN_INVALID/);
});

test('owner authenticated status response hides internal details',async()=>{
 const results=await request([{jsonrpc:'2.0',id:11,method:'tools/call',params:{name:'mel_companion_status',arguments:{computer_id:'win-1'}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',
  MEL_MCP_OWNER_TOKEN:'local-fixture-secret',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-fetch-mock.mjs'
 });
 assert.equal(results[0].result.isError,undefined);
 const output=results[0].result.content[0].text;
 const data=JSON.parse(output);
 assert.equal(data.devices[0].online,true);
 assert.equal(data.commands[0].status,'SUCCEEDED');
 assert.equal(output.includes('DO_NOT_EXPOSE'),false);
 assert.equal(output.includes('SECRET_HOST'),false);
});

test('MCP status separates desktop and engine versions and heartbeat freshness',async()=>{
 for(const mode of ['valid','invalid','absent']){
  const [reply]=await request([{jsonrpc:'2.0',id:111,method:'tools/call',params:{name:'mel_companion_status',arguments:{computer_id:'win-1'}}}],{
   MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'local-fixture-secret',
   NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-fetch-mock.mjs',MEL_MCP_TEST_VERSIONS:mode
  });
  assert.equal(reply.result.isError,undefined);
  const raw=reply.result.content[0].text;
  const device=JSON.parse(raw).devices[0];
  assert.equal(device.engine_version,mode==='valid'?'1.5.32':null);
  assert.equal(device.desktop_version,mode==='valid'?'2.3.21':null);
  assert.equal(device.engine_heartbeat_fresh,mode==='valid');
  assert.equal(device.desktop_heartbeat_fresh,false);
  if(mode==='valid'){
   assert.ok(device.engine_heartbeat_at>device.desktop_heartbeat_at);
  }else{
   assert.equal(device.engine_heartbeat_at,null);
   if(mode==='absent')assert.equal(device.desktop_heartbeat_at,null);
  }
  assert.equal(raw.includes('DO_NOT_EXPOSE'),false);
 }
});

test('rejects HTML masquerading as successful status',async()=>{
 const results=await request([{jsonrpc:'2.0',id:12,method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-token',NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-invalid-content-mock.mjs'
 });
 assert.equal(results[0].result.isError,true);
 assert.match(results[0].result.content[0].text,/MEL_STATUS_NOT_JSON/);
});

test('MCP exposes only the separately consented, bounded PowerShell tool rather than generic system.exec',async()=>{
 const results=await request([{jsonrpc:'2.0',id:13,method:'tools/list'}]);
 const tools=results[0].result.tools;
 const names=tools.map(t=>t.name);
 assert.equal(names.includes('system.exec'),false);
 assert.equal(names.includes('mel_companion_run'),false);
 const exec=tools.find(t=>t.name==='mel_companion_powershell_exec');
 const wait=tools.find(t=>t.name==='mel_companion_powershell_wait');
 assert.ok(exec);
 assert.ok(wait);
 assert.deepEqual(exec.inputSchema.required,['computer_id','command']);
 assert.equal(exec.inputSchema.properties.command.maxLength,8192);
 assert.equal(exec.inputSchema.properties.timeout_ms.minimum,500);
 assert.equal(exec.inputSchema.properties.timeout_ms.maximum,600000);
 assert.equal(exec.inputSchema.additionalProperties,false);
 assert.equal(wait.inputSchema.properties.wait_ms.maximum,30000);
 assert.equal(wait.inputSchema.additionalProperties,false);
});


test('computer_id rejects control characters before network access',async()=>{
 const results=await request([{jsonrpc:'2.0',id:14,method:'tools/call',params:{name:'mel_companion_status',arguments:{computer_id:'win-1\nforged'}}}],{MEL_MCP_SERVER_URL:'https://example.com/',MEL_MCP_OWNER_TOKEN:'test-token'});
 assert.equal(results[0].error.code,-32602);
});


test('null tool arguments fail validation without attempting status fetch',async()=>{
 const results=await request([{jsonrpc:'2.0',id:15,method:'tools/call',params:{name:'mel_companion_status',arguments:null}}]);
 assert.equal(results[0].error.code,-32602);
});


test('tool call without request ID is rejected rather than executed',async()=>{
 const results=await request([{jsonrpc:'2.0',method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}]);
 assert.equal(results[0].error.code,-32600);
});


test('invalid structured request id is rejected before tool access',async()=>{
 const results=await request([{jsonrpc:'2.0',id:{nested:1},method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}]);
 assert.equal(results[0].error.code,-32600);
 assert.equal(results[0].id,null);
});

test('authenticated MCP handshake and status call work in one session without leaking secret fields',async()=>{
 const responses=await request([
  {jsonrpc:'2.0',id:21,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'offline-client',version:'1.0'}}},
  {jsonrpc:'2.0',method:'notifications/initialized'},
  {jsonrpc:'2.0',id:22,method:'tools/list'},
  {jsonrpc:'2.0',id:23,method:'tools/call',params:{name:'mel_companion_status',arguments:{computer_id:'win-1'}}}
 ],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',
  MEL_MCP_OWNER_TOKEN:'local-fixture-secret',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-fetch-mock.mjs'
 });
 assert.deepEqual(responses.map(r=>r.id),[21,22,23]);
 assert.equal(responses[0].result.protocolVersion,'2025-03-26');
 assert.deepEqual(responses[1].result.tools.map(t=>t.name),['mel_companion_status','mel_companion_propose','mel_companion_powershell_exec','mel_companion_powershell_wait']);
 assert.equal(responses[2].result.isError,undefined);
 const data=JSON.parse(responses[2].result.content[0].text);
 assert.equal(data.selected_id,'win-1');
 assert.equal(data.devices[0].online,true);
 assert.equal(data.devices[0].remote_access_enabled,true);
 assert.equal(data.commands[0].status,'SUCCEEDED');
 const output=JSON.stringify(responses);
 for(const secret of ['DO_NOT_EXPOSE','SECRET_HOST','local-fixture-secret'])assert.equal(output.includes(secret),false);
});


test('401 owner authorization failure cannot be reported as connected Companion status',async()=>{
 const responses=await request([{jsonrpc:'2.0',id:24,method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'rejected-fixture-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-unauthorized-mock.mjs'
 });
 assert.equal(responses[0].result.isError,true);
 assert.equal(responses[0].result.content[0].text,'MEL_STATUS_HTTP_401');
 assert.equal(JSON.stringify(responses).includes('fake'),false);
});


test('network disconnect fails closed and never returns stale online status',async()=>{
 const responses=await request([{jsonrpc:'2.0',id:25,method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-network-down-mock.mjs'
 });
 assert.equal(responses[0].result.isError,true);
 assert.equal(responses[0].result.content[0].text,'MEL_STATUS_UNAVAILABLE');
 assert.equal(JSON.stringify(responses).includes('SECRET_NETWORK_DETAIL'),false);
});


test('oversized multibyte UTF-8 status response is rejected',async()=>{
 const responses=await request([{jsonrpc:'2.0',id:26,method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-oversized-utf8-mock.mjs'
 });
 assert.equal(responses[0].result.isError,true);
 assert.equal(responses[0].result.content[0].text,'MEL_STATUS_TOO_LARGE');
});


test('oversized streaming response is rejected without exposing status',async()=>{
 const responses=await request([{jsonrpc:'2.0',id:27,method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-oversized-utf8-mock.mjs'
 });
 assert.equal(responses[0].result.isError,true);
 assert.equal(responses[0].result.content[0].text,'MEL_STATUS_TOO_LARGE');
});


test('truncated response JSON fails closed without parser details',async()=>{
 const responses=await request([{jsonrpc:'2.0',id:28,method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-truncated-json-mock.mjs'
 });
 assert.equal(responses[0].result.isError,true);
 assert.equal(responses[0].result.content[0].text,'MEL_STATUS_INVALID_JSON');
});


test('valid JSON with null device fails closed with stable status error',async()=>{
 const responses=await request([{jsonrpc:'2.0',id:29,method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-malformed-devices-mock.mjs'
 });
 assert.equal(responses[0].result.isError,true);
 assert.equal(responses[0].result.content[0].text,'MEL_STATUS_INVALID');
});

test('proposal rejects unknown action without network access',async()=>{
 const results=await request([{jsonrpc:'2.0',id:101,method:'tools/call',params:{name:'mel_companion_propose',arguments:{computer_id:'win-1',action:'system.exec',payload:{command:'whoami'}}}}],{MEL_MCP_SERVER_URL:'https://example.com/',MEL_MCP_OWNER_TOKEN:'fixture-token'});
 assert.equal(results[0].result.isError,true);
 assert.match(results[0].result.content[0].text,/INVALID_ACTION/);
});
test('proposal rejects out-of-bounds click and extra payload fields',async()=>{
 const args=[
  {computer_id:'win-1',action:'windows.input.click',payload:{x:99999,y:1}},
  {computer_id:'win-1',action:'windows.input.click',payload:{x:1,y:2,button:'right'}}
 ];
 const results=await request(args.map((a,i)=>({jsonrpc:'2.0',id:102+i,method:'tools/call',params:{name:'mel_companion_propose',arguments:a}})),{MEL_MCP_SERVER_URL:'https://example.com/',MEL_MCP_OWNER_TOKEN:'fixture-token'});
 for(const r of results){assert.equal(r.result.isError,true);assert.match(r.result.content[0].text,/INVALID_CLICK/);}
});
test('proposal rejects arbitrary text and disallowed keys',async()=>{
 const results=await request([{jsonrpc:'2.0',id:104,method:'tools/call',params:{name:'mel_companion_propose',arguments:{computer_id:'win-1',action:'windows.input.key',payload:{key:'HELLO'}}}}],{MEL_MCP_SERVER_URL:'https://example.com/',MEL_MCP_OWNER_TOKEN:'fixture-token'});
 assert.equal(results[0].result.isError,true);
 assert.match(results[0].result.content[0].text,/INVALID_KEY/);
});
test('proposal fails closed without HTTPS origin or owner token',async()=>{
 const args={computer_id:'win-1',action:'windows.input.click',payload:{x:10,y:20}};
 const results=await request([{jsonrpc:'2.0',id:105,method:'tools/call',params:{name:'mel_companion_propose',arguments:args}}],{MEL_MCP_SERVER_URL:'http://localhost:8787/',MEL_MCP_OWNER_TOKEN:'fixture-token'});
 assert.equal(results[0].result.isError,true);
 assert.match(results[0].result.content[0].text,/MEL_MCP_SERVER_URL_MUST_BE_HTTPS_ORIGIN/);
});

test('owner proposal is queued, never falsely reported as executed',async()=>{
 const results=await request([{jsonrpc:'2.0',id:106,method:'tools/call',params:{name:'mel_companion_propose',arguments:{computer_id:'win-1',action:'windows.input.click',payload:{x:42,y:87}}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-owner-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-proposal-mock.mjs'
 });
 assert.equal(results[0].result.isError,undefined);
 const data=JSON.parse(results[0].result.content[0].text);
 assert.deepEqual(data,{request_id:'0123456789abcdef0123456789abcdef',status:'pending_native_confirmation',executed:false,verified:false});
});

test('server rejection cannot be mistaken for a queued or completed click',async()=>{
 const results=await request([{jsonrpc:'2.0',id:107,method:'tools/call',params:{name:'mel_companion_propose',arguments:{computer_id:'win-1',action:'windows.input.click',payload:{x:42,y:87}}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-owner-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-proposal-denied-mock.mjs'
 });
 assert.equal(results[0].result.isError,true);
 assert.match(results[0].result.content[0].text,/MEL_PROPOSAL_HTTP_409:COMPANION_DEVICE_NOT_READY/);
 assert.equal(JSON.stringify(results).includes('pending_native_confirmation'),false);
});

test('proposal tool publishes distinct click, navigation-key and text-entry schemas',async()=>{
 const results=await request([{jsonrpc:'2.0',id:108,method:'tools/list'}]);
 const proposal=results[0].result.tools.find(t=>t.name==='mel_companion_propose');
 assert.ok(proposal);
 assert.deepEqual(proposal.inputSchema.required,['computer_id','action','payload']);
 assert.equal(proposal.inputSchema.properties.computer_id.pattern,'^[!-~]+$');
 assert.equal(proposal.inputSchema.additionalProperties,false);
 assert.equal(proposal.inputSchema.oneOf.length,4);
 const [click,scroll,key,typed]=proposal.inputSchema.oneOf;
 assert.deepEqual(scroll.properties.action.enum,['windows.input.scroll','windows.input.horizontal_scroll']);
 assert.deepEqual(scroll.properties.payload.required,['x','y','notches']);
 assert.deepEqual(click.properties.action.enum,['windows.input.click','windows.input.double_click','windows.input.right_click','windows.input.middle_click']);
 assert.deepEqual(click.properties.payload.required,['x','y']);
 assert.equal(click.properties.payload.properties.x.maximum,16384);
 assert.equal(click.properties.payload.additionalProperties,false);
 assert.equal(key.properties.action.const,'windows.input.key');
 assert.deepEqual(key.properties.payload.required,['key']);
 assert.equal(key.properties.payload.additionalProperties,false);
 assert.equal(key.properties.payload.properties.key.enum.includes('ENTER'),true);
 assert.equal(key.properties.payload.properties.key.enum.includes('HELLO'),false);
 assert.equal(typed.properties.action.const,'windows.input.type');
 assert.deepEqual(typed.properties.payload.required,['text']);
 assert.equal(typed.properties.payload.properties.text.maxLength,4000);
 assert.equal(typed.properties.payload.additionalProperties,false);
});

test('untrusted proposal error codes and details are never reflected to MCP',async()=>{
 const results=await request([{jsonrpc:'2.0',id:109,method:'tools/call',params:{name:'mel_companion_propose',arguments:{computer_id:'win-1',action:'windows.input.click',payload:{x:42,y:87}}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-owner-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-proposal-untrusted-error-mock.mjs'
 });
 assert.equal(results[0].result.isError,true);
 assert.equal(results[0].result.content[0].text,'MEL_PROPOSAL_HTTP_409:UNKNOWN');
 assert.equal(JSON.stringify(results).includes('SECRET_LEAK'),false);
});

test('a server claim of completed input is rejected without proof of native consent',async()=>{
 const results=await request([{jsonrpc:'2.0',id:110,method:'tools/call',params:{name:'mel_companion_propose',arguments:{computer_id:'win-1',action:'windows.input.click',payload:{x:42,y:87}}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-owner-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-proposal-false-complete-mock.mjs'
 });
 assert.equal(results[0].result.isError,true);
 assert.equal(results[0].result.content[0].text,'MEL_PROPOSAL_INVALID_RESPONSE');
 assert.equal(JSON.stringify(results).includes('executed'),false);
});
test('authorized navigation key is only queued for local Windows confirmation',async()=>{
 const results=await request([{jsonrpc:'2.0',id:111,method:'tools/call',params:{name:'mel_companion_propose',arguments:{computer_id:'win-1',action:'windows.input.key',payload:{key:'ENTER'}}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-owner-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-proposal-key-mock.mjs'
 });
 assert.equal(results[0].result.isError,undefined);
 assert.deepEqual(JSON.parse(results[0].result.content[0].text),{
  request_id:'fedcba9876543210fedcba9876543210',
  status:'pending_native_confirmation',executed:false,verified:false
 });
});

test('local stdio MCP accepts confirmed Unicode text-entry proposals and never claims execution',async()=>{
 const results=await request([{jsonrpc:'2.0',id:108,method:'tools/call',params:{name:'mel_companion_propose',arguments:{
  computer_id:'win-1',action:'windows.input.type',payload:{text:'Bonjour, Jérusalem !'+String.fromCharCode(10)+'Vérité interdite — 2026'}
 }}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-owner-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-typed-proposal-mock.mjs'
 });
 assert.equal(results[0].result.isError,undefined);
 const data=JSON.parse(results[0].result.content[0].text);
 assert.deepEqual(data,{request_id:'fedcba9876543210fedcba9876543210',status:'pending_native_confirmation',executed:false,verified:false});
});

test('local stdio MCP rejects oversized and control-laden keyboard text before network access',async()=>{
 const invalid=['x'.repeat(4001),'bad'+String.fromCharCode(0)+'text','bad'+String.fromCharCode(7)+'text'];
 const results=await request(invalid.map((text,i)=>({jsonrpc:'2.0',id:109+i,method:'tools/call',params:{name:'mel_companion_propose',arguments:{
  computer_id:'win-1',action:'windows.input.type',payload:{text}
 }}})),{MEL_MCP_SERVER_URL:'https://example.com/',MEL_MCP_OWNER_TOKEN:'fixture-token'});
 for(const result of results){
  assert.equal(result.result.isError,true);
  assert.match(result.result.content[0].text,/INVALID_TYPED_TEXT/);
 }
});


test('PowerShell MCP command validates bounds before attempting network access',async()=>{
 const invalid=[
  {computer_id:'win-test',command:''},
  {computer_id:'win-test',command:'x'.repeat(8193)},
  {computer_id:'win-test',command:'bad'+String.fromCharCode(0)+'command'},
  {computer_id:'win-test',command:'Get-Date',timeout_ms:499},
  {computer_id:'win-test',command:'Get-Date',timeout_ms:600001},
  {computer_id:'win test',command:'Get-Date'},
  {computer_id:'win-test'+String.fromCharCode(0),command:'Get-Date'},
  {computer_id:'win-test',command:'Get-Date',extra:'not-allowed'}
 ];
 const results=await request(invalid.map((arguments_,i)=>({
  jsonrpc:'2.0',id:200+i,method:'tools/call',
  params:{name:'mel_companion_powershell_exec',arguments:arguments_}
 })));
  results.forEach((result,index)=>{
   assert.equal(result.result.isError,true);
   if(index===5||index===6)assert.match(result.result.content[0].text,/INVALID_COMPUTER_ID/);
   else assert.match(result.result.content[0].text,/INVALID_POWERSHELL_/);
  });
});

test('PowerShell MCP queues owner command without claiming it was executed',async()=>{
 const command="Get-Date | Out-String";
 const results=await request([{
  jsonrpc:'2.0',id:210,method:'tools/call',
  params:{name:'mel_companion_powershell_exec',arguments:{
   computer_id:'win-test',command,timeout_ms:15000,require_success_exit:true
  }}
 }],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',
  MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
  MEL_MCP_TEST_POWERSHELL_EXPECT_COMMAND:command,
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
 });
 assert.equal(results[0].result.isError,undefined);
 assert.deepEqual(JSON.parse(results[0].result.content[0].text),{
  command_id:'00000000-0000-4000-8000-000000000001',
  computer_id:'win-test',status:'PENDING',queued:true,executed:false,verified:false
 });
});

test('PowerShell MCP wait returns device-reported stdout without claiming visual verification',async()=>{
 const results=await request([{
  jsonrpc:'2.0',id:211,method:'tools/call',
  params:{name:'mel_companion_powershell_wait',arguments:{
   computer_id:'win-test',
   command_id:'00000000-0000-4000-8000-000000000001',
   wait_ms:0
  }}
 }],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',
  MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
 });
 assert.equal(results[0].result.isError,undefined);
 const data=JSON.parse(results[0].result.content[0].text);
 assert.equal(data.status,'SUCCEEDED');
 assert.equal(data.executed,true);
 assert.equal(data.verified,false);
 assert.equal(data.device_reported,true);
 assert.equal(data.exit_code,0);
 assert.equal(data.stdout,'MEL_POWERSHELL_FIXTURE_OK');
});

test('PowerShell MCP wait reports pending honestly when the PC has not returned a result',async()=>{
 const results=await request([{
  jsonrpc:'2.0',id:212,method:'tools/call',
  params:{name:'mel_companion_powershell_wait',arguments:{
   computer_id:'win-test',
   command_id:'00000000-0000-4000-8000-000000000001',
   wait_ms:0
  }}
 }],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',
  MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
  MEL_MCP_TEST_POWERSHELL_PENDING:'1',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
 });
 assert.equal(results[0].result.isError,undefined);
 const data=JSON.parse(results[0].result.content[0].text);
 assert.equal(data.status,'PENDING');
 assert.equal(data.executed,false);
 assert.equal(data.verified,false);
});

test('PowerShell MCP never reports queued success when the local opt-in is missing',async()=>{
 const results=await request([{
  jsonrpc:'2.0',id:213,method:'tools/call',
  params:{name:'mel_companion_powershell_exec',arguments:{
   computer_id:'win-test',command:'Get-Date',timeout_ms:5000
  }}
 }],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',
  MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
  MEL_MCP_TEST_POWERSHELL_DENY:'1',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
 });
 assert.equal(results[0].result.isError,true);
 assert.match(results[0].result.content[0].text,/MEL_POWERSHELL_HTTP_403:POWERSHELL_LOCAL_OPT_IN_REQUIRED/);
 assert.equal(JSON.stringify(results).includes('"queued":true'),false);
});

test('PowerShell MCP reports uncertain execution when the device fails without an output record',async()=>{
 const results=await request([{
  jsonrpc:'2.0',id:214,method:'tools/call',
  params:{name:'mel_companion_powershell_wait',arguments:{
   computer_id:'win-test',
   command_id:'00000000-0000-4000-8000-000000000001',
   wait_ms:0
  }}
 }],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',
  MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
  MEL_MCP_TEST_POWERSHELL_FAILED:'1',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
 });
 assert.equal(results[0].result.isError,undefined);
 const data=JSON.parse(results[0].result.content[0].text);
 assert.equal(data.status,'FAILED');
 assert.equal(data.executed,null);
 assert.equal(data.execution_state,'UNKNOWN');
 assert.equal(data.verified,false);
 assert.equal(data.device_reported,true);
 assert.equal(data.error_code,'SYSTEM_EXEC_TIMEOUT');
});

test('PowerShell MCP rejects malformed owner token before any HTTP request',async()=>{
 const results=await request([{
  jsonrpc:'2.0',id:215,method:'tools/call',
  params:{name:'mel_companion_powershell_exec',arguments:{
   computer_id:'win-test',command:'Get-Date'
  }}
 }],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',
  MEL_MCP_OWNER_TOKEN:'bad'+String.fromCharCode(10)+'header'
 });
 assert.equal(results[0].result.isError,true);
 assert.match(results[0].result.content[0].text,/MEL_MCP_OWNER_TOKEN_INVALID/);
});

test('PowerShell MCP distinguishes server revocation without a device receipt',async()=>{
 const results=await request([{
  jsonrpc:'2.0',id:216,method:'tools/call',
  params:{name:'mel_companion_powershell_wait',arguments:{
   computer_id:'win-test',
   command_id:'00000000-0000-4000-8000-000000000001',
   wait_ms:0
  }}
 }],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',
  MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
  MEL_MCP_TEST_POWERSHELL_SERVER_REVOKED:'1',
  NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
 });
 assert.equal(results[0].result.isError,undefined);
 const data=JSON.parse(results[0].result.content[0].text);
 assert.equal(data.status,'FAILED');
 assert.equal(data.executed,null);
 assert.equal(data.execution_state,'UNKNOWN');
 assert.equal(data.verified,false);
 assert.equal(data.device_reported,false);
 assert.equal(data.error_code,'PERMISSION_GRANT_REVOKED');
});

for(const flag of ['MEL_MCP_TEST_WRONG_SELECTED_DEVICE','MEL_MCP_TEST_WRONG_COMMAND','MEL_MCP_TEST_WRONG_RESULT_DEVICE']){
 test('PowerShell MCP refuses mismatched receipt: '+flag,async()=>{
  const results=await request([{jsonrpc:'2.0',id:217,method:'tools/call',
   params:{name:'mel_companion_powershell_wait',arguments:{
    computer_id:'win-test',command_id:'00000000-0000-4000-8000-000000000001',wait_ms:0
   }}}],{
    MEL_MCP_SERVER_URL:'https://mel.example.test/',
    MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
    [flag]:'1',NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
   });
  assert.equal(results[0].result.isError,true);
  assert.equal(results[0].result.content[0].text,'MEL_POWERSHELL_STATUS_CORRELATION_MISMATCH');
  assert.equal(JSON.stringify(results).includes('MEL_POWERSHELL_FIXTURE_OK'),false);
 });
}
for(const flag of ['MEL_MCP_TEST_WRONG_ACTION','MEL_MCP_TEST_WRONG_SUBMIT_DEVICE']){
 test('PowerShell MCP rejects unrelated queue acknowledgement: '+flag,async()=>{
  const results=await request([{jsonrpc:'2.0',id:218,method:'tools/call',
   params:{name:'mel_companion_powershell_exec',arguments:{computer_id:'win-test',command:'Get-Date'}}}],{
    MEL_MCP_SERVER_URL:'https://mel.example.test/',
    MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
    [flag]:'1',NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
   });
  assert.equal(results[0].result.isError,true);
  const uncertain=JSON.parse(results[0].result.content[0].text);
  assert.equal(uncertain.code,'MEL_POWERSHELL_SUBMIT_OUTCOME_UNKNOWN_DO_NOT_RETRY');
  assert.equal(uncertain.computer_id,'win-test');
  assert.match(uncertain.request_key,/^[0-9a-f-]{36}$/);
  assert.equal(uncertain.executed,null);
  assert.equal(JSON.stringify(results).includes('"queued":true'),false);
 });
}

for(const mode of ['missing','exit','stdout','stderr','duplicate']){
 test('PowerShell MCP refuses malformed terminal execution output: '+mode,async()=>{
  const results=await request([{jsonrpc:'2.0',id:219,method:'tools/call',
   params:{name:'mel_companion_powershell_wait',arguments:{
    computer_id:'win-test',command_id:'00000000-0000-4000-8000-000000000001',wait_ms:0
   }}}],{
    MEL_MCP_SERVER_URL:'https://mel.example.test/',
    MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
    MEL_MCP_TEST_POWERSHELL_BAD_RECEIPT:mode,
    NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
   });
  assert.equal(results[0].result.isError,true);
  assert.equal(results[0].result.content[0].text,'MEL_POWERSHELL_RECEIPT_INVALID');
  assert.equal(JSON.stringify(results).includes('"executed":true'),false);
 });
}


for(const [flag,expected] of [
 ['MEL_MCP_TEST_UNKNOWN_STATUS','MEL_POWERSHELL_STATUS_INVALID'],
 ['MEL_MCP_TEST_PREMATURE_RECEIPT','MEL_POWERSHELL_STATUS_PREMATURE_RECEIPT']
]){
 test('PowerShell MCP refuses invalid command lifecycle: '+flag,async()=>{
  const results=await request([{jsonrpc:'2.0',id:220,method:'tools/call',
   params:{name:'mel_companion_powershell_wait',arguments:{
    computer_id:'win-test',command_id:'00000000-0000-4000-8000-000000000001',wait_ms:0
   }}}],{
    MEL_MCP_SERVER_URL:'https://mel.example.test/',
    MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
    MEL_MCP_TEST_POWERSHELL_PENDING:'1',
    [flag]:'1',NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
   });
  assert.equal(results[0].result.isError,true);
  assert.equal(results[0].result.content[0].text,expected);
 });
}
test('PowerShell MCP returns last pending snapshot when followup exceeds wait budget',async()=>{
 const results=await request([{jsonrpc:'2.0',id:221,method:'tools/call',
  params:{name:'mel_companion_powershell_wait',arguments:{
   computer_id:'win-test',command_id:'00000000-0000-4000-8000-000000000001',wait_ms:1200
  }}}],{
   MEL_MCP_SERVER_URL:'https://mel.example.test/',
   MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
   MEL_MCP_TEST_POWERSHELL_PENDING:'1',MEL_MCP_TEST_STALLED_FOLLOWUP:'1',
   NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
  });
 assert.equal(results[0].result.isError,undefined);
 const data=JSON.parse(results[0].result.content[0].text);
 assert.equal(data.status,'PENDING');
 assert.equal(data.executed,false);
 assert.equal(data.verified,false);
});

for(const flag of ['MEL_MCP_TEST_LOST_SUBMIT_ACK','MEL_MCP_TEST_ABORTED_SUBMIT','MEL_MCP_TEST_SUBMIT_503','MEL_MCP_TEST_SUBMIT_BAD_JSON','MEL_MCP_TEST_SUBMIT_BAD_CONTENT_TYPE','MEL_MCP_TEST_SUBMIT_BAD_REFUSAL']){
 test('PowerShell MCP reports uncertain submission without automatic replay: '+flag,async()=>{
  const results=await request([{jsonrpc:'2.0',id:222,method:'tools/call',
   params:{name:'mel_companion_powershell_exec',arguments:{computer_id:'win-test',command:'Get-Date'}}}],{
    MEL_MCP_SERVER_URL:'https://mel.example.test/',
    MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
    [flag]:'1',NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
   });
  assert.equal(results.length,1);
  assert.equal(results[0].result.isError,true);
  const uncertain=JSON.parse(results[0].result.content[0].text);
  assert.equal(uncertain.code,'MEL_POWERSHELL_SUBMIT_OUTCOME_UNKNOWN_DO_NOT_RETRY');
  assert.equal(uncertain.computer_id,'win-test');
  assert.match(uncertain.request_key,/^[0-9a-f-]{36}$/);
  assert.equal(uncertain.executed,null);
  assert.equal(JSON.stringify(results).includes('"queued":true'),false);
  assert.equal(JSON.stringify(results).includes('"executed":true'),false);
 });
}

test('PowerShell MCP fails closed if the idempotent route is not deployed',async()=>{
 const results=await request([{jsonrpc:'2.0',id:223,method:'tools/call',
  params:{name:'mel_companion_powershell_exec',arguments:{computer_id:'win-test',command:'Get-Date'}}}],{
   MEL_MCP_SERVER_URL:'https://mel.example.test/',
   MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',
   MEL_MCP_TEST_IDEMPOTENT_ROUTE_MISSING:'1',
   NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'
 });
 assert.equal(results.length,1);
 assert.equal(results[0].result.isError,true);
 assert.equal(results[0].result.content[0].text,'MEL_POWERSHELL_HTTP_404:COMPUTER_ROUTE_NOT_FOUND');
 assert.equal(JSON.stringify(results).includes('"queued":true'),false);
});

test('PowerShell request-key lookup reads existing command without submitting again',async()=>{
 const key='00000000-0000-4000-8000-000000000002';
 const env={MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-powershell-owner-token',NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-powershell-mock.mjs'};
 const call=(args)=>({jsonrpc:'2.0',id:301,method:'tools/call',params:{name:'mel_companion_powershell_wait',arguments:args}});
 const [found]=await request([call({computer_id:'win-test',request_key:key,wait_ms:0})],env);
 assert.equal(found.result.isError,undefined);
 assert.equal(JSON.parse(found.result.content[0].text).status,'SUCCEEDED');
 const [wrong]=await request([call({computer_id:'win-test',request_key:key,wait_ms:0})],{...env,MEL_MCP_TEST_WRONG_LOOKUP_KEY:'1'});
 assert.equal(wrong.result.isError,true);
 assert.match(wrong.result.content[0].text,/CORRELATION_MISMATCH_DO_NOT_RETRY_SUBMISSION/);
 const [missing]=await request([call({computer_id:'win-test',request_key:key,wait_ms:0})],{...env,MEL_MCP_TEST_LOOKUP_MISSING:'1'});
 assert.equal(missing.result.isError,true);
 assert.match(missing.result.content[0].text,/UNCONFIRMED_DO_NOT_RETRY/);
 const [both]=await request([call({computer_id:'win-test',request_key:key,command_id:key,wait_ms:0})],env);
 assert.equal(both.result.isError,true);
 assert.match(both.result.content[0].text,/INVALID_POWERSHELL_WAIT_ARGUMENTS/);
});

test('LOCAL_ONLY MCP profile never advertises or dispatches the remote tools', async()=>{
 const calls=[
  ['mel_companion_status',{}],
  ['mel_companion_propose',{computer_id:'win-1',action:'windows.input.click',payload:{x:1,y:1}}],
  ['mel_companion_powershell_exec',{computer_id:'win-1',command:'Get-Date'}],
  ['mel_companion_powershell_wait',{computer_id:'win-1',command_id:'00000000-0000-0000-0000-000000000001',wait_ms:0}]
 ];
 for(const mode of ['1','true','LOCAL_ONLY','']){
  const replies=await request([
   {jsonrpc:'2.0',id:1,method:'tools/list'},
   ...calls.map(([name,args],i)=>({jsonrpc:'2.0',id:i+2,method:'tools/call',params:{name,arguments:args}}))
  ],{MEL_MCP_LOCAL_ONLY:mode,MEL_MCP_SERVER_URL:'https://mel.example.test/',
    MEL_MCP_OWNER_TOKEN:'local-fixture-secret',NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-fetch-mock.mjs'});
  assert.deepEqual(replies[0].result.tools,[]);
  for(const reply of replies.slice(1)){
   assert.equal(reply.result.isError,true);
   assert.equal(reply.result.content[0].text,'MEL_MCP_REMOTE_TRANSPORT_DISABLED_LOCAL_ONLY');
  }
 }
 for(const mode of ['0','false']){
  const [reply]=await request([{jsonrpc:'2.0',id:1,method:'tools/list'}],{MEL_MCP_LOCAL_ONLY:mode});
  assert.equal(reply.result.tools.length,4);
 }
});

test('Windows launcher local-only profile works without remote credentials and keeps remote validation', {skip:process.platform!=='win32'}, async()=>{
 const run=async(mode)=>{
  const env={...process.env,MEL_MCP_LOCAL_ONLY:mode};
  delete env.MEL_MCP_SERVER_URL;
  delete env.MEL_MCP_OWNER_TOKEN;
  const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-File','windows-companion/Start-MEL-Companion-MCP.ps1'],{cwd:process.cwd(),env,stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.on('data',x=>stdout+=x);
  child.stderr.on('data',x=>stderr+=x);
  child.stdin.on('error',()=>{});
  child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});
  return {code,stdout,stderr};
 };
 const local=await run('1');
 assert.equal(local.code,0,local.stderr);
 assert.deepEqual(JSON.parse(local.stdout.trim()).result.tools,[]);
 const remote=await run('0');
 assert.notEqual(remote.code,0);
 assert.match(remote.stderr,/MEL_MCP_CONFIGURATION_MISSING/);
});

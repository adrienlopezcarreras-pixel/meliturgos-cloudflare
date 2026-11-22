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
 assert.deepEqual(results[1].result.tools.map(t=>t.name),['mel_companion_status','mel_companion_propose']);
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

test('rejects HTML masquerading as successful status',async()=>{
 const results=await request([{jsonrpc:'2.0',id:12,method:'tools/call',params:{name:'mel_companion_status',arguments:{}}}],{
  MEL_MCP_SERVER_URL:'https://mel.example.test/',MEL_MCP_OWNER_TOKEN:'fixture-token',NODE_OPTIONS:'--import=./tests/fixtures/mel-mcp-invalid-content-mock.mjs'
 });
 assert.equal(results[0].result.isError,true);
 assert.match(results[0].result.content[0].text,/MEL_STATUS_NOT_JSON/);
});

test('MCP does not advertise unrestricted execution tools',async()=>{
 const results=await request([{jsonrpc:'2.0',id:13,method:'tools/list'}]);
 const names=results[0].result.tools.map(t=>t.name);
 assert.deepEqual(names,['mel_companion_status','mel_companion_propose']);
 for(const forbidden of ['system.exec','mel_companion_run','mel_companion_flash','mel_companion_install']){
  assert.equal(names.includes(forbidden),false);
 }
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
 assert.deepEqual(responses[1].result.tools.map(t=>t.name),['mel_companion_status','mel_companion_propose']);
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

test('proposal tool publishes distinct click and navigation-key schemas',async()=>{
 const results=await request([{jsonrpc:'2.0',id:108,method:'tools/list'}]);
 const proposal=results[0].result.tools.find(t=>t.name==='mel_companion_propose');
 assert.ok(proposal);
 assert.deepEqual(proposal.inputSchema.required,['computer_id','action','payload']);
 assert.equal(proposal.inputSchema.properties.computer_id.pattern,'^[!-~]+$');
 assert.equal(proposal.inputSchema.additionalProperties,false);
 assert.equal(proposal.inputSchema.oneOf.length,2);
 const [click,key]=proposal.inputSchema.oneOf;
 assert.equal(click.properties.action.const,'windows.input.click');
 assert.deepEqual(click.properties.payload.required,['x','y']);
 assert.equal(click.properties.payload.properties.x.maximum,16384);
 assert.equal(click.properties.payload.additionalProperties,false);
 assert.equal(key.properties.action.const,'windows.input.key');
 assert.deepEqual(key.properties.payload.required,['key']);
 assert.equal(key.properties.payload.additionalProperties,false);
 assert.equal(key.properties.payload.properties.key.enum.includes('ENTER'),true);
 assert.equal(key.properties.payload.properties.key.enum.includes('HELLO'),false);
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
);
 assert.equal(proposal.inputSchema.additionalProperties,false);
 assert.equal(proposal.inputSchema.oneOf.length,2);
 const [click,key]=proposal.inputSchema.oneOf;
 assert.equal(click.properties.action.const,'windows.input.click');
 assert.deepEqual(click.properties.payload.required,['x','y']);
 assert.equal(click.properties.payload.properties.x.maximum,16384);
 assert.equal(click.properties.payload.additionalProperties,false);
 assert.equal(key.properties.action.const,'windows.input.key');
 assert.deepEqual(key.properties.payload.required,['key']);
 assert.equal(key.properties.payload.additionalProperties,false);
 assert.equal(key.properties.payload.properties.key.enum.includes('ENTER'),true);
 assert.equal(key.properties.payload.properties.key.enum.includes('HELLO'),false);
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
);
 assert.equal(proposal.inputSchema.additionalProperties,false);
 assert.equal(proposal.inputSchema.oneOf.length,2);
 const [click,key]=proposal.inputSchema.oneOf;
 assert.equal(click.properties.action.const,'windows.input.click');
 assert.deepEqual(click.properties.payload.required,['x','y']);
 assert.equal(click.properties.payload.properties.x.maximum,16384);
 assert.equal(click.properties.payload.additionalProperties,false);
 assert.equal(key.properties.action.const,'windows.input.key');
 assert.deepEqual(key.properties.payload.required,['key']);
 assert.equal(key.properties.payload.additionalProperties,false);
 assert.equal(key.properties.payload.properties.key.enum.includes('ENTER'),true);
 assert.equal(key.properties.payload.properties.key.enum.includes('HELLO'),false);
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
);
 assert.equal(proposal.inputSchema.additionalProperties,false);
 assert.equal(proposal.inputSchema.oneOf.length,2);
 const [click,key]=proposal.inputSchema.oneOf;
 assert.equal(click.properties.action.const,'windows.input.click');
 assert.deepEqual(click.properties.payload.required,['x','y']);
 assert.equal(click.properties.payload.properties.x.maximum,16384);
 assert.equal(click.properties.payload.additionalProperties,false);
 assert.equal(key.properties.action.const,'windows.input.key');
 assert.deepEqual(key.properties.payload.required,['key']);
 assert.equal(key.properties.payload.additionalProperties,false);
 assert.equal(key.properties.payload.properties.key.enum.includes('ENTER'),true);
 assert.equal(key.properties.payload.properties.key.enum.includes('HELLO'),false);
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

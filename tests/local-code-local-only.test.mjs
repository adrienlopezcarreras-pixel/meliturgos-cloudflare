import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import http from 'node:http';
import {localPcCommand,LOCAL_PC_CODER_MODEL} from '../src/models/local-pc-model.js';
const args={model:LOCAL_PC_CODER_MODEL,pinCoder:true,messages:[{role:'user',content:"écrire du code"}]};
const marker='LOCAL_CODE_CLOUD_DISABLED_UNCONFIRMED';
for(const interactive of [false,true])test('pinned Code requires explicit local-only before and after inference, interactive='+interactive,()=>{
 const {command,timeout_ms}=localPcCommand({...args,interactive});
 const status=[...command.matchAll(/Invoke-RestMethod -Uri 'http:\/\/127\.0\.0\.1:11434\/api\/status' -Method Get -TimeoutSec 3 -MaximumRedirection 0/g)];
 const chat=command.indexOf("Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/chat'");
 assert.equal(status.length,2);assert.ok(status[0].index<chat&&chat<status[1].index);
 assert.equal(command.split(marker).length-1,2);
 assert.equal(command.split('-isnot [bool]').length-1,2);
 assert.match(command,/api\/chat'[^\n]*-MaximumRedirection 0/);
 assert.ok(status[1].index<command.indexOf("[ordered]@{action='local.model.chat'"));
 assert.ok(Number(command.match(/api\/chat'[^\n]*-TimeoutSec (\d+)/)[1])+6<=timeout_ms/1000);
 assert.ok(command.length<=8192);
});
test('non-Code conversational command does not claim Code enforcement',()=>{
 const {command}=localPcCommand({...args,pinCoder:false,interactive:true});
 assert.doesNotMatch(command,/api\/status|LOCAL_CODE_CLOUD_DISABLED_UNCONFIRMED/);
});
const shell=['pwsh','powershell.exe'].find(name=>spawnSync(name,['-NoProfile','-NonInteractive','-Command','exit 0'],{stdio:'ignore',timeout:5000}).status===0);
test('native PowerShell fixture: strict boolean, pre/post refusal and no redirected call',{skip:!shell,timeout:60000},async()=>{
 for(const mode of ['pass','before-false','before-string','before-missing','after-false','redirect']){
  const events=[];let checks=0;
  const server=http.createServer((req,res)=>{
   events.push(req.method+' '+req.url);res.setHeader('content-type','application/json');
   if(req.url==='/api/status'){
    checks++;
    if(mode==='redirect'){res.statusCode=302;res.setHeader('location','/redirect-target');res.end('{}');return;}
    const disabled=mode==='before-false'?false:mode==='before-string'?'true':mode==='after-false'&&checks===2?false:true;
    res.end(JSON.stringify(mode==='before-missing'?{}:{cloud:{disabled}}));
   }else if(req.url==='/api/chat'){req.resume();res.end(JSON.stringify({model:LOCAL_PC_CODER_MODEL,message:{content:'ok'},eval_count:1,done:true,done_reason:'stop'}));}
   else{res.statusCode=404;res.end('{}');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
   // Change only the fixed loopback port to the test's ephemeral socket.
   const command=localPcCommand({...args,interactive:true}).command.replaceAll('127.0.0.1:11434','127.0.0.1:'+server.address().port);
   const child=spawn(shell,['-NoProfile','-NonInteractive','-Command',command],{stdio:['ignore','pipe','pipe']});
   let stdout='',stderr='';child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x);
   const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve)});
   if(mode==='pass'){assert.equal(code,0,stderr);assert.equal(JSON.parse(stdout.trim()).done,true);assert.deepEqual(events,['GET /api/status','POST /api/chat','GET /api/status']);}
   else{assert.notEqual(code,0);assert.doesNotMatch(stdout,/"action":"local.model.chat"/);assert.deepEqual(events,mode==='after-false'?['GET /api/status','POST /api/chat','GET /api/status']:['GET /api/status']);}
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 }
});

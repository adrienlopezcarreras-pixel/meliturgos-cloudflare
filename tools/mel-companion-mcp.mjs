#!/usr/bin/env node
// Local owner-launched MCP stdio adapter for MEL Companion.
// Owner-authenticated status/proposal bridge plus a separate locally opted-in PowerShell route. Native proposal approval and server-side PowerShell consent checks remain mandatory.
import readline from 'node:readline';
import {randomUUID} from 'node:crypto';

const serverUrl=process.env.MEL_MCP_SERVER_URL;
const ownerToken=process.env.MEL_MCP_OWNER_TOKEN;
// This adapter is an HTTPS bridge, not a local execution transport.
// A LOCAL_ONLY launcher must not be able to use it as a fallback.
const localOnly=process.env.MEL_MCP_LOCAL_ONLY!==undefined && !['0','false'].includes(process.env.MEL_MCP_LOCAL_ONLY);
const validUrl=(()=>{
 try { const u=new URL(serverUrl); return u.protocol==='https:' && !u.username && !u.password && !u.search && !u.hash && u.pathname==='/'; }
 catch { return false; }
})();
const toolName='mel_companion_status';
const proposalTool={name:'mel_companion_propose',description:'Request one mouse click, double-click, scroll, allowlisted navigation key, or Unicode text entry (up to 4,000 characters) on a paired Windows computer. The user must approve locally; this tool does NOT prove execution.',inputSchema:{type:'object',required:['computer_id','action','payload'],properties:{computer_id:{type:'string',minLength:1,maxLength:128,pattern:'^[!-~]+$'},action:{type:'string',enum:['windows.input.click','windows.input.double_click','windows.input.right_click','windows.input.middle_click','windows.input.scroll','windows.input.horizontal_scroll','windows.input.key','windows.input.type']},payload:{type:'object'}},oneOf:[{properties:{action:{enum:['windows.input.click','windows.input.double_click','windows.input.right_click','windows.input.middle_click']},payload:{type:'object',required:['x','y'],properties:{x:{type:'integer',minimum:0,maximum:16384},y:{type:'integer',minimum:0,maximum:16384}},additionalProperties:false}}},{properties:{action:{enum:['windows.input.scroll','windows.input.horizontal_scroll']},payload:{type:'object',required:['x','y','notches'],properties:{x:{type:'integer',minimum:0,maximum:16384},y:{type:'integer',minimum:0,maximum:16384},notches:{type:'integer',minimum:-12,maximum:12,not:{const:0}}},additionalProperties:false}}},{properties:{action:{const:'windows.input.key'},payload:{type:'object',required:['key'],properties:{key:{type:'string',enum:['ENTER','TAB','ESC','SPACE','BACKSPACE','DELETE','LEFT','RIGHT','UP','DOWN','HOME','END','PAGEUP','PAGEDOWN','CTRL+L','CTRL+T','CTRL+W','CTRL+TAB','CTRL+SHIFT+TAB','ALT+LEFT','ALT+RIGHT','ALT+UP','F5','SHIFT+F10','F2','F3','SHIFT+F3','CTRL+G','CTRL+SHIFT+G','CTRL+J','CTRL+H','CTRL+SHIFT+T','CTRL+X','CTRL+Z','CTRL+Y','SHIFT+LEFT','SHIFT+RIGHT','SHIFT+HOME','SHIFT+END','CTRL+HOME','CTRL+END']}},additionalProperties:false}}},{properties:{action:{const:'windows.input.type'},payload:{type:'object',required:['text'],properties:{text:{type:'string',minLength:1,maxLength:4000}},additionalProperties:false}}}],additionalProperties:false}};
const powerShellTool={
 name:'mel_companion_powershell_exec',
 description:'Queue one owner-requested Windows PowerShell command. Requires the owner token, active local remote-control grant, and the separate local PowerShell permission. This tool only queues the command; it never reports execution as complete. Use mel_companion_powershell_wait to read the device-reported result. PowerShell commands can change the computer; submit only commands explicitly requested by the owner. If submission returns an uncertain outcome, do not resubmit: reconcile the existing command through owner status first.',
 inputSchema:{type:'object',required:['computer_id','command'],properties:{
  computer_id:{type:'string',minLength:1,maxLength:128,pattern:'^[!-~]+$'},
  command:{type:'string',minLength:1,maxLength:8192},
  timeout_ms:{type:'integer',minimum:500,maximum:600000},
  require_success_exit:{type:'boolean'}
 },additionalProperties:false}
};
const powerShellWaitTool={
 name:'mel_companion_powershell_wait',
 description:'Read the exact owner-authenticated result of a previously queued MEL PowerShell command. A timeout returns the current PENDING or RUNNING state; it does not cancel the command.',
 inputSchema:{type:'object',required:['computer_id'],oneOf:[{required:['command_id']},{required:['request_key']}],properties:{
  computer_id:{type:'string',minLength:1,maxLength:128,pattern:'^[!-~]+$'},
  command_id:{type:'string',pattern:'^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$'},
  request_key:{type:'string',pattern:'^[A-Za-z0-9._:-]{8,128}$'},
  wait_ms:{type:'integer',minimum:0,maximum:30000}
 },additionalProperties:false}
};
const tool={
 name:toolName,
 description:'Read MEL Companion pairing, online, remote-access and recent command status. This does not operate the computer.',
 inputSchema:{type:'object',properties:{computer_id:{type:'string',maxLength:200}},additionalProperties:false}
};
function response(id,result){ process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n'); }
function error(id,code,message){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code,message}})+'\n');}
function validateProposal(args){
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).sort().join(',')!=='action,computer_id,payload')throw new Error('INVALID_PROPOSAL');
 const {computer_id:id,action,payload}=args;
 if(typeof id!=='string'||id.length<1||id.length>128||/[^\x21-\x7e]/.test(id))throw new Error('INVALID_COMPUTER_ID');
 if(!payload||typeof payload!=='object'||Array.isArray(payload))throw new Error('INVALID_PAYLOAD');
 if(['windows.input.click','windows.input.double_click','windows.input.right_click','windows.input.middle_click','windows.input.scroll','windows.input.horizontal_scroll'].includes(action)){
  const scroll=['windows.input.scroll','windows.input.horizontal_scroll'].includes(action);
  if(Object.keys(payload).sort().join(',')!==(scroll?'notches,x,y':'x,y')||!Number.isInteger(payload.x)||!Number.isInteger(payload.y)||payload.x<0||payload.y<0||payload.x>16384||payload.y>16384)throw new Error('INVALID_CLICK');
  if(scroll&&(!Number.isInteger(payload.notches)||payload.notches===0||Math.abs(payload.notches)>12))throw new Error('INVALID_SCROLL_NOTCHES');
 }else if(action==='windows.input.key'){
  if(Object.keys(payload).join(',')!=='key'||typeof payload.key!=='string'||!['ENTER','TAB','ESC','SPACE','BACKSPACE','DELETE','LEFT','RIGHT','UP','DOWN','HOME','END','PAGEUP','PAGEDOWN','CTRL+L','CTRL+T','CTRL+W','CTRL+TAB','CTRL+SHIFT+TAB','ALT+LEFT','ALT+RIGHT','ALT+UP','F5','SHIFT+F10','F2','F3','SHIFT+F3','CTRL+G','CTRL+SHIFT+G','CTRL+J','CTRL+H','CTRL+SHIFT+T','CTRL+X','CTRL+Z','CTRL+Y','SHIFT+LEFT','SHIFT+RIGHT','SHIFT+HOME','SHIFT+END','CTRL+HOME','CTRL+END'].includes(payload.key))throw new Error('INVALID_KEY');
 }else if(action==='windows.input.type'){
  if(Object.keys(payload).join(',')!=='text'||typeof payload.text!=='string'||payload.text.length<1||payload.text.length>4000||
    Array.from(payload.text).some(character=>{const code=character.charCodeAt(0);return code===127||(code<32&&![9,10,13].includes(code));}))throw new Error('INVALID_TYPED_TEXT');
 }else throw new Error('INVALID_ACTION');
 return {computer_id:id,action,payload};
}
function validatePowerShellArgs(args){
 if(!args||typeof args!=='object'||Array.isArray(args))throw new Error('INVALID_POWERSHELL_ARGUMENTS');
 const keys=Object.keys(args);
 if(keys.some(k=>!['computer_id','command','timeout_ms','require_success_exit'].includes(k))||
    !keys.includes('computer_id')||!keys.includes('command'))throw new Error('INVALID_POWERSHELL_ARGUMENTS');
 const computerId=args.computer_id;
 const command=args.command;
 const timeout=args.timeout_ms===undefined?20000:args.timeout_ms;
 const requireSuccess=args.require_success_exit===undefined?false:args.require_success_exit;
 if(typeof computerId!=='string'||computerId.length<1||computerId.length>128||/[^\x21-\x7e]/.test(computerId))throw new Error('INVALID_COMPUTER_ID');
 if(typeof command!=='string'||command.trim().length===0||command.length>8192||command.indexOf(String.fromCharCode(0))!==-1)throw new Error('INVALID_POWERSHELL_COMMAND');
 if(!Number.isSafeInteger(timeout)||timeout<500||timeout>600000)throw new Error('INVALID_POWERSHELL_TIMEOUT');
 if(typeof requireSuccess!=='boolean')throw new Error('INVALID_POWERSHELL_SUCCESS_POLICY');
 return {computer_id:computerId,command,timeout_ms:timeout,require_success_exit:requireSuccess};
}
function validatePowerShellWaitArgs(args){
 if(!args||typeof args!=='object'||Array.isArray(args))throw new Error('INVALID_POWERSHELL_WAIT_ARGUMENTS');
 const keys=Object.keys(args);
 if(keys.some(k=>!['computer_id','command_id','request_key','wait_ms'].includes(k))||
    !keys.includes('computer_id')||keys.includes('command_id')===keys.includes('request_key'))throw new Error('INVALID_POWERSHELL_WAIT_ARGUMENTS');
 if(typeof args.computer_id!=='string'||args.computer_id.length<1||args.computer_id.length>128||/[^\x21-\x7e]/.test(args.computer_id))throw new Error('INVALID_COMPUTER_ID');
 if(keys.includes('command_id')&&(typeof args.command_id!=='string'||!(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(args.command_id))))throw new Error('INVALID_COMMAND_ID');
 if(keys.includes('request_key')&&(typeof args.request_key!=='string'||!(/^[A-Za-z0-9._:-]{8,128}$/.test(args.request_key))))throw new Error('INVALID_REQUEST_KEY');
 const waitMs=args.wait_ms===undefined?10000:args.wait_ms;
 if(!Number.isSafeInteger(waitMs)||waitMs<0||waitMs>30000)throw new Error('INVALID_WAIT_MS');
 return {computer_id:args.computer_id,command_id:args.command_id,request_key:args.request_key,wait_ms:waitMs};
}
function assertPowerShellOwnerConfiguration(){
 if(!validUrl)throw new Error('MEL_MCP_SERVER_URL_MUST_BE_HTTPS_ORIGIN');
 if(!ownerToken||ownerToken.length>4096||/[\r\n]/.test(ownerToken))throw new Error('MEL_MCP_OWNER_TOKEN_INVALID');
}
async function readBoundedJson(res,maxBytes,errorPrefix){
 if(!res.headers.get('content-type')?.toLowerCase().includes('application/json'))throw new Error(errorPrefix+'_NOT_JSON');
 if(Number(res.headers.get('content-length')||0)>maxBytes)throw new Error(errorPrefix+'_TOO_LARGE');
 const reader=res.body?.getReader();
 if(!reader)throw new Error(errorPrefix+'_INVALID_RESPONSE');
 const chunks=[];let total=0;
 try{
  while(true){
   const {done,value}=await reader.read();
   if(done)break;
   total+=value.byteLength;
   if(total>maxBytes){await reader.cancel();throw new Error(errorPrefix+'_TOO_LARGE');}
   chunks.push(Buffer.from(value));
  }
 }finally{reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(chunks,total).toString('utf8'));}
 catch{throw new Error(errorPrefix+'_INVALID_JSON');}
}
async function submitPowerShell(args){
 const body=validatePowerShellArgs(args);
 assertPowerShellOwnerConfiguration();
 const requestKey=randomUUID();
 let definitiveRejection=null;
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),12000);
 try{
  const res=await fetch(new URL('/api/computer/v1/pc-control/idempotent',serverUrl),{
   method:'POST',
   headers:{authorization:'Bearer '+ownerToken,accept:'application/json','content-type':'application/json','idempotency-key':requestKey},
   body:JSON.stringify({computer_id:body.computer_id,action:'system.exec',payload:{
    command:body.command,timeout_ms:body.timeout_ms,require_success_exit:body.require_success_exit
   }}),
   redirect:'error',signal:controller.signal
  });
  const data=await readBoundedJson(res,16384,'MEL_POWERSHELL_SUBMIT');
  if(!res.ok){
   const code=typeof data?.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(data.code)?data.code:'UNKNOWN';
   // A valid explicit refusal on these pre-queue HTTP statuses is distinct
   // from a lost or malformed acknowledgement and a server-side failure.
   if([400,401,403,404,409,422].includes(res.status)&&data?.ok===false&&code!=='UNKNOWN')
    definitiveRejection=new Error('MEL_POWERSHELL_HTTP_'+res.status+':'+code);
   throw definitiveRejection||new Error('MEL_POWERSHELL_SUBMIT_UNCONFIRMED');
  }
  if(data?.ok!==true||typeof data.command_id!=='string'||
     !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(data.command_id)||data.status!=='PENDING'||data.replayed!==false||data.device_id!==body.computer_id||data.action!=='system.exec')
   throw new Error('MEL_POWERSHELL_SUBMIT_INVALID_RESPONSE');
  return {command_id:data.command_id,computer_id:body.computer_id,status:'PENDING',queued:true,executed:false,verified:false};
 }catch{
  // Once fetch has started, any uncorrelated or unreadable acknowledgement
  // may conceal an accepted command. Never encourage a fresh submission.
  throw definitiveRejection||new Error(JSON.stringify({code:'MEL_POWERSHELL_SUBMIT_OUTCOME_UNKNOWN_DO_NOT_RETRY',computer_id:body.computer_id,request_key:requestKey,executed:null,verified:false}));
 }finally{clearTimeout(timeout);}
}
async function resolvePowerShellRequest(computerId,requestKey){
 assertPowerShellOwnerConfiguration();
 const url=new URL('/api/computer/v1/pc-control/idempotent',serverUrl);
 url.searchParams.set('computer_id',computerId);
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),12000);
 try{
  const res=await fetch(url,{method:'GET',headers:{authorization:'Bearer '+ownerToken,accept:'application/json','idempotency-key':requestKey},redirect:'error',signal:controller.signal});
  const data=await readBoundedJson(res,16384,'MEL_POWERSHELL_LOOKUP');
  if(!res.ok){
   const code=typeof data?.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(data.code)?data.code:'UNKNOWN';
   throw new Error('MEL_POWERSHELL_LOOKUP_HTTP_'+res.status+':'+code+':DO_NOT_RETRY_SUBMISSION');
  }
  if(data?.ok!==true||data.computer_id!==computerId||data.request_key!==requestKey||
     typeof data.command_id!=='string'||!(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(data.command_id))||
     !['PENDING','RUNNING','SUCCEEDED','FAILED'].includes(data.status))
   throw new Error('MEL_POWERSHELL_LOOKUP_CORRELATION_MISMATCH_DO_NOT_RETRY_SUBMISSION');
  return data.command_id;
 }finally{clearTimeout(timeout);}
}
async function readPowerShellCommand(computerId,commandId,timeoutMs=12000){
 assertPowerShellOwnerConfiguration();
 const url=new URL('/api/computer/v1/status',serverUrl);
 url.searchParams.set('computer_id',computerId);
 url.searchParams.set('command_id',commandId);
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),timeoutMs);
 try{
  const res=await fetch(url,{headers:{authorization:'Bearer '+ownerToken,accept:'application/json'},redirect:'error',signal:controller.signal});
  const data=await readBoundedJson(res,262144,'MEL_POWERSHELL_STATUS');
  if(!res.ok){
   const code=typeof data?.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(data.code)?data.code:'UNKNOWN';
   throw new Error('MEL_POWERSHELL_STATUS_HTTP_'+res.status+':'+code);
  }
  if(data?.ok!==true||!Array.isArray(data.commands)||data.commands.some(c=>!c||typeof c!=='object'||Array.isArray(c)))
   throw new Error('MEL_POWERSHELL_STATUS_INVALID');
  if(data.selected_id!==computerId||data.commands.length>1||
     data.commands.some(c=>c.id!==commandId||c.device_id!==computerId))
   throw new Error('MEL_POWERSHELL_STATUS_CORRELATION_MISMATCH');
  const command=data.commands[0]||null;
  if(command){
   if(!['PENDING','RUNNING','SUCCEEDED','FAILED'].includes(command.status))
    throw new Error('MEL_POWERSHELL_STATUS_INVALID');
   if(['PENDING','RUNNING'].includes(command.status)&&(command.result!=null||command.finished_at!=null))
    throw new Error('MEL_POWERSHELL_STATUS_PREMATURE_RECEIPT');
  }
  return command;
 }finally{clearTimeout(timeout);}
}
function formatPowerShellCommand(command){
 const hasReceipt=command?.result!==null&&typeof command?.result==='object'&&!Array.isArray(command.result);
 const result=hasReceipt?command.result:{};
 const outputs=Array.isArray(result.outputs)?result.outputs:[];
 const execOutputs=outputs.filter(x=>x&&x.action==='system.exec');
 const output=execOutputs[0];
 const status=String(command?.status||'UNKNOWN');
 const terminal=['SUCCEEDED','FAILED'].includes(status);
 if(terminal&&output){
  if(execOutputs.length!==1||!Number.isSafeInteger(output.exit_code)||
     typeof output.stdout!=='string'||typeof output.stderr!=='string')
   throw new Error('MEL_POWERSHELL_RECEIPT_INVALID');
  return {
   command_id:command.id,status,executed:true,verified:false,
   exit_code:Number.isInteger(output.exit_code)?output.exit_code:null,
   stdout:typeof output.stdout==='string'?output.stdout.slice(0,65536):'',
   stderr:typeof output.stderr==='string'?output.stderr.slice(0,32768):'',
   error_code:command.error_code||null,
   finished_at:command.finished_at??null,
   device_reported:true
  };
 }
 return {
  command_id:command?.id||null,status,
  executed:terminal?null:false,
  execution_state:terminal?'UNKNOWN':status,
  verified:false,
  error_code:command?.error_code||null,
  finished_at:command?.finished_at??null,
  device_reported:terminal&&hasReceipt
 };
}
async function waitPowerShell(args){
 const body=validatePowerShellWaitArgs(args);
 // A single initial snapshot is always attempted, even for wait_ms=0.
 // Additional polling must not outlive the requested monotonic deadline.
 const deadline=performance.now()+body.wait_ms;
 const commandId=body.command_id??await resolvePowerShellRequest(body.computer_id,body.request_key);
 let command=await readPowerShellCommand(body.computer_id,commandId);
 if(!command)throw new Error('MEL_POWERSHELL_COMMAND_NOT_FOUND');
 while(!['SUCCEEDED','FAILED'].includes(command.status)){
  const remaining=deadline-performance.now();
  if(remaining<=0)break;
  await new Promise(resolve=>setTimeout(resolve,Math.min(300,Math.ceil(remaining))));
  const budget=Math.floor(deadline-performance.now());
  if(budget<=0)break;
  try{
   const next=await readPowerShellCommand(body.computer_id,commandId,Math.min(12000,budget));
   if(!next)throw new Error('MEL_POWERSHELL_COMMAND_NOT_FOUND');
   command=next;
  }catch(e){
   if(e?.name==='AbortError'&&budget<12000)break;
   throw e;
  }
 }
 return formatPowerShellCommand(command);
}
async function propose(args){
 const body=validateProposal(args);
 if(!validUrl)throw new Error('MEL_MCP_SERVER_URL_MUST_BE_HTTPS_ORIGIN');
 if(!ownerToken||ownerToken.length>4096||/[\r\n]/.test(ownerToken))throw new Error('MEL_MCP_OWNER_TOKEN_INVALID');
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),12000);
 try{
  const res=await fetch(new URL('/api/computer/v1/proposals/submit',serverUrl),{method:'POST',headers:{authorization:'Bearer '+ownerToken,accept:'application/json','content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:controller.signal});
  if(!res.headers.get('content-type')?.toLowerCase().includes('application/json'))throw new Error('MEL_PROPOSAL_NOT_JSON');
  if(Number(res.headers.get('content-length')||0)>16384)throw new Error('MEL_PROPOSAL_TOO_LARGE');
  const reader=res.body?.getReader();if(!reader)throw new Error('MEL_PROPOSAL_INVALID_RESPONSE');
  const chunks=[];let total=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>16384){await reader.cancel();throw new Error('MEL_PROPOSAL_TOO_LARGE');}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
  const raw=Buffer.concat(chunks,total).toString('utf8');
  let data;try{data=JSON.parse(raw);}catch{throw new Error('MEL_PROPOSAL_INVALID_JSON');}
  if(!res.ok){const code=typeof data?.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(data.code)?data.code:'UNKNOWN';throw new Error('MEL_PROPOSAL_HTTP_'+res.status+':'+code);}
  if(data?.ok!==true||!(/^[0-9a-f]{32}$/).test(data.request_id)||data.status!=='pending_native_confirmation')throw new Error('MEL_PROPOSAL_INVALID_RESPONSE');
  return {request_id:data.request_id,status:'pending_native_confirmation',executed:false,verified:false};
 }finally{clearTimeout(timeout);}
}
// Keep authenticated heartbeat reports separate from installed-binary proof.
function reportedVersion(value){
 return typeof value==='string'&&value.length<=80&&/^\d+\.\d+\.\d+(?:[.-][A-Za-z0-9]+)*$/.test(value)?value:null;
}
function reportedHeartbeat(value){
 return Number.isSafeInteger(value)&&value>0?value:null;
}
function versionStatus(metadata,now){
 const engineAt=reportedHeartbeat(metadata?.engine_heartbeat_at);
 const desktopAt=reportedHeartbeat(metadata?.supervisor_heartbeat_at);
 const fresh=at=>at!==null&&at<=now&&now-at<35000;
 return {
  engine_version:reportedVersion(metadata?.engine_version),
  engine_heartbeat_at:engineAt,
  engine_heartbeat_fresh:fresh(engineAt),
  desktop_version:reportedVersion(metadata?.version),
  desktop_heartbeat_at:desktopAt,
  desktop_heartbeat_fresh:fresh(desktopAt)
 };
}
async function getStatus(args){
 if(!validUrl)throw new Error('MEL_MCP_SERVER_URL_MUST_BE_HTTPS_ORIGIN');
 if(!ownerToken)throw new Error('MEL_MCP_OWNER_TOKEN_NOT_SET');
 if(ownerToken.length>4096||/[\r\n]/.test(ownerToken))throw new Error('MEL_MCP_OWNER_TOKEN_INVALID');
 const u=new URL('/api/computer/v1/status',serverUrl);
 if(args.computer_id)u.searchParams.set('computer_id',args.computer_id);
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),12000);
 try{
  const res=await fetch(u,{headers:{authorization:'Bearer '+ownerToken,accept:'application/json'},redirect:'error',signal:controller.signal});
  if(!res.ok)throw new Error('MEL_STATUS_HTTP_'+res.status);
  const mime=(res.headers.get('content-type')||'').toLowerCase();
  if(!mime.includes('application/json'))throw new Error('MEL_STATUS_NOT_JSON');
  if(Number(res.headers.get('content-length')||0)>1048576)throw new Error('MEL_STATUS_TOO_LARGE');
  const reader=res.body?.getReader();
  if(!reader)throw new Error('MEL_STATUS_INVALID');
  const chunks=[];let total=0;
  try{
   while(true){
    const {done,value}=await reader.read();
    if(done)break;
    total+=value.byteLength;
    if(total>1048576){await reader.cancel();throw new Error('MEL_STATUS_TOO_LARGE');}
    chunks.push(Buffer.from(value));
   }
  }finally{reader.releaseLock();}
  const raw=Buffer.concat(chunks,total).toString('utf8');
  let data;
  try{data=JSON.parse(raw);}catch{throw new Error('MEL_STATUS_INVALID_JSON');}
  if(!data||typeof data!=='object'||data.ok!==true||!Array.isArray(data.devices)||data.devices.some(d=>!d||typeof d!=='object'||Array.isArray(d))||(data.commands!==undefined&&(!Array.isArray(data.commands)||data.commands.some(c=>!c||typeof c!=='object'||Array.isArray(c)))))throw new Error('MEL_STATUS_INVALID');
  const statusAt=Date.now();
  return {devices:data.devices.map(d=>({
   id:String(d.id||''),name:String(d.name||''),online:d.online===true,
   halted:d.halted===true,remote_access_enabled:d.metadata?.remote_access_enabled===true,
   last_seen_at:Number(d.last_seen_at||0),platform:String(d.platform||''),
   ...versionStatus(d.metadata,statusAt)
  })),selected_id:data.selected_id||null,
   commands:(Array.isArray(data.commands)?data.commands:[]).slice(0,20).map(c=>({
    id:String(c.id||''),status:String(c.status||''),created_at:Number(c.created_at||0),
    finished_at:c.finished_at==null?null:Number(c.finished_at),error_code:c.error_code||null
   }))};
 }finally{clearTimeout(timeout);}
}
const rl=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of rl){
 if(line.length>16384){error(null,-32600,'Request too large');continue;}
 let msg;
 try{msg=JSON.parse(line);}catch{error(null,-32700,'Parse error');continue;}
 if(!msg||msg.jsonrpc!=='2.0'||typeof msg.method!=='string'){error(msg?.id??null,-32600,'Invalid request');continue;}
 if(msg.id===undefined){
  // Notifications have no response, but must never execute tools.
  if(msg.method.startsWith('notifications/'))continue;
  error(null,-32600,'Invalid notification');continue;
 }
 if(msg.id!==null && typeof msg.id!=='string' && (typeof msg.id!=='number'||!Number.isFinite(msg.id))){error(null,-32600,'Invalid request id');continue;}
 if(msg.method==='initialize'){
  response(msg.id,{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'mel-companion-consented',version:'0.4.0'}});
 }else if(msg.method==='ping'){response(msg.id,{});}
 else if(msg.method==='tools/list'){response(msg.id,{tools:localOnly?[]:[tool,proposalTool,powerShellTool,powerShellWaitTool]});}
 else if(msg.method==='tools/call'){
  if(![toolName,proposalTool.name,powerShellTool.name,powerShellWaitTool.name].includes(msg.params?.name)){error(msg.id,-32602,'Unknown tool');continue;}
  if(localOnly){response(msg.id,{isError:true,content:[{type:'text',text:'MEL_MCP_REMOTE_TRANSPORT_DISABLED_LOCAL_ONLY'}]});continue;}
  const args=msg.params?.arguments===undefined?{}:msg.params.arguments;
  if(msg.params.name===proposalTool.name){try{const data=await propose(args);response(msg.id,{content:[{type:'text',text:JSON.stringify(data)}]});}catch(e){response(msg.id,{isError:true,content:[{type:'text',text:(e instanceof TypeError || e?.name==='AbortError')?'MEL_PROPOSAL_UNAVAILABLE':String(e.message||'PROPOSAL_FAILED')}]});}continue;}
  if(msg.params.name===powerShellTool.name){
   try{const data=await submitPowerShell(args);response(msg.id,{content:[{type:'text',text:JSON.stringify(data)}]});}
   catch(e){response(msg.id,{isError:true,content:[{type:'text',text:(e instanceof TypeError || e?.name==='AbortError')?'MEL_POWERSHELL_SUBMIT_OUTCOME_UNKNOWN_DO_NOT_RETRY':String(e.message||'POWERSHELL_SUBMIT_FAILED')}]});}
   continue;
  }
  if(msg.params.name===powerShellWaitTool.name){
   try{const data=await waitPowerShell(args);response(msg.id,{content:[{type:'text',text:JSON.stringify(data)}]});}
   catch(e){response(msg.id,{isError:true,content:[{type:'text',text:(e instanceof TypeError || e?.name==='AbortError')?'MEL_POWERSHELL_STATUS_UNAVAILABLE':String(e.message||'POWERSHELL_STATUS_FAILED')}]});}
   continue;
  }
  if(args===null||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>k!=='computer_id')||(args.computer_id!==undefined&&(typeof args.computer_id!=='string'||(args.computer_id.length>200||/[\x00-\x1f\x7f]/.test(args.computer_id))))){
   error(msg.id,-32602,'Invalid arguments');continue;
  }
  try{const data=await getStatus(args);response(msg.id,{content:[{type:'text',text:JSON.stringify(data)}]});}
  catch(e){response(msg.id,{isError:true,content:[{type:'text',text:(e instanceof TypeError || e?.name==='AbortError')?'MEL_STATUS_UNAVAILABLE':String(e.message||'STATUS_FAILED')}]});}
 }else error(msg.id,-32601,'Method not found');
}

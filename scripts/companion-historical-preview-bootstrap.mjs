import { pathToFileURL } from 'node:url';
const BASE='https://meliturgos-preview.adrien-lopezcarreras.workers.dev';
const ROUTE='/api/computer/v1/historical-registry-bootstrap';
const SCHEMA='via.companion.historical-bootstrap.v1';
const DECISION='INITIALIZE_NEW_EMPTY_REGISTRY';
const HEX64=/^[a-f0-9]{64}$/;
const HEX32=/^[a-f0-9]{32}$/;
const SHA=/^[a-f0-9]{40}$/;
const fail=code=>({ok:false,code});
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export function previewBootstrapInput({mode='skip',objectId='',epoch='',decision='',event=''}={}){
 if(mode==='skip'&&!objectId&&!epoch&&!decision)return {ok:true,mode};
 if(event!=='workflow_dispatch')return fail('PREVIEW_BOOTSTRAP_MANUAL_REQUIRED');
 if(mode==='discover'&&!objectId&&!epoch&&!decision)return {ok:true,mode};
 if(mode==='initialize'&&HEX64.test(objectId)&&HEX32.test(epoch)&&decision===DECISION)return {ok:true,mode,objectId,epoch};
 return fail('PREVIEW_BOOTSTRAP_EXPLICIT_PINS_REQUIRED');
}
export async function provePreviewBootstrap({input,sha,password,fetchImpl=fetch}={}){
 if(!input?.ok||!['discover','initialize'].includes(input.mode)||!SHA.test(sha||'')||typeof password!=='string'||!password)return fail('PREVIEW_BOOTSTRAP_INPUT_INVALID');
 if(input.mode==='initialize'&&(!HEX64.test(input.objectId)||!HEX32.test(input.epoch)))return fail('PREVIEW_BOOTSTRAP_INPUT_INVALID');
 async function request(path,method='GET',body){
  const res=await fetchImpl(BASE+path,{method,headers:{authorization:'Bearer '+password,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!res.ok)throw Error('HTTP_'+res.status);
  return res.json();
 }
 async function exactSha(){
  const v=await request('/api/gen2/shardvault/code-source/expectation');
  return v?.ok===true&&v.status==='EXACT_DEPLOYMENT_EXPECTATION'&&v.deployed_sha===sha;
 }
 const status=(v)=>exact(v,['ok','schema','object_id','identity_pinned','anchor_verified','runtime_enabled','reconciliation_authorized'])&&v.ok===true&&v.schema===SCHEMA&&HEX64.test(v.object_id)&&typeof v.identity_pinned==='boolean'&&typeof v.anchor_verified==='boolean'&&v.runtime_enabled===false&&v.reconciliation_authorized===false;
 try{
  if(!await exactSha())return fail('PREVIEW_BOOTSTRAP_SHA_MISMATCH');
  const autonomy=await request('/api/gen2/autonomy/state');
  const control=autonomy?.control||autonomy;
  if(control?.paused!==true||typeof control.source!=='string'||!control.source)return fail('PREVIEW_BOOTSTRAP_AUTONOMY_NOT_PAUSED');
  const statusRoute=input.mode==='initialize'?ROUTE+'?expected_epoch='+input.epoch:ROUTE;
  const before=await request(statusRoute);
  if(!status(before))return fail('PREVIEW_BOOTSTRAP_STATUS_INVALID');
  if(input.mode==='discover'){
   if(!await exactSha())return fail('PREVIEW_BOOTSTRAP_SHA_MISMATCH');
   return {ok:true,mode:'discover',object_id:before.object_id,identity_pinned:before.identity_pinned,anchor_verified:before.anchor_verified,runtime_enabled:false,reconciliation_authorized:false};
  }
  if(before.object_id!==input.objectId||before.identity_pinned!==true)return fail('PREVIEW_BOOTSTRAP_IDENTITY_MISMATCH');
  // Never send a new initialization if the exact existing anchor is already proven.
  if(!before.anchor_verified){
   const ack=await request(ROUTE,'POST',{schema:SCHEMA,decision:DECISION,object_id:input.objectId,epoch:input.epoch});
   if(!exact(ack,['ok','schema','anchor_verified','runtime_enabled','reconciliation_authorized'])||ack.ok!==true||ack.schema!==SCHEMA||ack.anchor_verified!==true||ack.runtime_enabled!==false||ack.reconciliation_authorized!==false)return fail('PREVIEW_BOOTSTRAP_ACK_INVALID');
  }
  const after=await request(statusRoute);
  if(!status(after)||after.object_id!==input.objectId||!after.identity_pinned||!after.anchor_verified||!await exactSha())return fail('PREVIEW_BOOTSTRAP_READBACK_UNVERIFIED');
  return {ok:true,mode:'initialize',object_id:after.object_id,identity_pinned:true,anchor_verified:true,runtime_enabled:false,reconciliation_authorized:false};
 }catch{return fail('PREVIEW_BOOTSTRAP_UNAVAILABLE');}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const input=previewBootstrapInput({mode:process.env.MEL_PREVIEW_HISTORICAL_MODE||'skip',objectId:process.env.MEL_PREVIEW_HISTORICAL_OBJECT||'',epoch:process.env.MEL_PREVIEW_HISTORICAL_EPOCH||'',decision:process.env.MEL_PREVIEW_HISTORICAL_DECISION||'',event:process.env.GITHUB_EVENT_NAME||''});
 const result=input.ok&&input.mode==='skip'?input:await provePreviewBootstrap({input,sha:process.env.GITHUB_SHA,password:process.env.MEL_PREVIEW_PASSWORD});
 console.log('PREVIEW_HISTORICAL_BOOTSTRAP='+JSON.stringify(result));
 if(!result.ok)process.exitCode=1;
}

// Read only the single budget binding from the exact deployed Worker version.
// All other binding values (including secrets) are ignored and never returned.
const VERSION=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail=code=>Object.assign(new Error(code),{code});
export function effectiveBackgroundCapFromWorkerVersion(versionBody,{versionId,defaultDailyCap=9000,backgroundShare=0.6}={}){
 if(!VERSION.test(String(versionId||''))||!Number.isFinite(defaultDailyCap)||defaultDailyCap<=0
  ||!Number.isFinite(backgroundShare)||backgroundShare<=0||backgroundShare>1)throw fail('MAX2_WORKER_BUDGET_INPUT_INVALID');
 if(versionBody?.success!==true)throw fail('MAX2_WORKER_VERSION_READ_UNPROVEN');
 const v=versionBody.result??versionBody;
 if(v?.id!==versionId)throw fail('MAX2_WORKER_VERSION_ID_MISMATCH');
 const bindings=v?.resources?.bindings??v?.bindings;
 if(!Array.isArray(bindings))throw fail('MAX2_WORKER_BINDINGS_UNAVAILABLE');
 const matches=bindings.filter(x=>x&&x.name==='MEL_AI_DAILY_NEURON_CAP');
 if(matches.length>1)throw fail('MAX2_WORKER_BUDGET_BINDING_AMBIGUOUS');
 let dailyCap=defaultDailyCap,source='WORKER_VERSION_DEFAULT';
 if(matches.length===1){
  const binding=matches[0];
  if(binding.type!=='plain_text'||typeof binding.text!=='string')throw fail('MAX2_WORKER_BUDGET_BINDING_NOT_PLAIN_TEXT');
  const parsed=Number(binding.text);
  if(!Number.isFinite(parsed)||parsed<=0||parsed>1_000_000_000)throw fail('MAX2_WORKER_BUDGET_BINDING_INVALID');
  dailyCap=parsed;source='WORKER_VERSION_PLAIN_TEXT';
 }
 const backgroundCap=Math.floor(dailyCap*backgroundShare);
 if(!Number.isSafeInteger(backgroundCap)||backgroundCap<=0)throw fail('MAX2_WORKER_BACKGROUND_CAP_INVALID');
 return {state:'OBSERVED',runtime_cap_verified:true,cap_context:'BACKGROUND',cap_source:source,
  worker_version_id:versionId,effective_daily_cap:dailyCap,effective_cap:backgroundCap,
  background_share:backgroundShare};
}
export async function readEffectiveBackgroundCapFromWorkerVersion({accountId,apiToken,versionId,fetchImpl=fetch,
 defaultDailyCap=9000,backgroundShare=0.6}={}){
 if(!/^[a-f0-9]{32}$/i.test(String(accountId||''))||typeof apiToken!=='string'
  ||!/^[A-Za-z0-9._~+\/-]+=*$/.test(apiToken)||!VERSION.test(String(versionId||'')))
  throw fail('MAX2_WORKER_BUDGET_CREDENTIAL_OR_VERSION_INVALID');
 const url=`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/meliturgos/versions/${versionId}`;
 let response;
 try{response=await fetchImpl(url,{method:'GET',headers:{authorization:'Bearer '+apiToken},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)});}
 catch{throw fail('MAX2_WORKER_VERSION_READ_TRANSPORT_FAILED');}
 if(response.status===401||response.status===403)throw fail('MAX2_WORKER_VERSION_READ_ACCESS_DENIED');
 if(response.status!==200)throw fail('MAX2_WORKER_VERSION_READ_HTTP_FAILED');
 let body;try{body=await response.json();}catch{throw fail('MAX2_WORKER_VERSION_READ_NOT_JSON');}
 return effectiveBackgroundCapFromWorkerVersion(body,{versionId,defaultDailyCap,backgroundShare});
}

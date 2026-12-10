import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {observeProductionProvenance} from './read-production-provenance.mjs';

const SHA=/^[a-f0-9]{40}$/;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const TOKEN=/^[A-Za-z0-9._~+\/-]+=*$/;
const ID='mel-autonomy-control';
const STAGE_SOURCE='release-rollback-restore';
const STAGE_REASON='restore-predeploy-autonomy-state';
const DONE_SOURCE='release-rollback-finalized';
const DONE_REASON='ROLLBACK_COMPLETED_MAX_DISABLED';
const fail=code=>Object.assign(new Error(code),{code});
const revision=v=>Number.isSafeInteger(v)&&v>0;
const SELECT='SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?';
const UPDATE="UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id=? AND status='PAUSED' AND last_seen=? AND metadata_json=?";

// Completes only the technical marker of a proven rollback. It never grants
// launch authority, enables MAX, clears a repair hold or changes owner intent.
// Runs after the previous Worker is restored; that Worker need not contain
// this new implementation. The release workflow already holds its exclusive
// production-release concurrency group.
export async function finalizePausedReleaseRollback({
 accountId,databaseId,d1Token,readOnlyToken,restoredSha,restoredVersion,failedSha,
 previousMax,requiresReauth,fetchImpl=fetch,observe=observeProductionProvenance,now=Date.now
}={}){
 if(!/^[a-f0-9]{32}$/.test(accountId||'')||!UUID.test(databaseId||'')||
    !SHA.test(restoredSha||'')||!SHA.test(failedSha||'')||restoredSha===failedSha||
    !UUID.test(restoredVersion||'')||typeof previousMax!=='boolean'||typeof requiresReauth!=='boolean'||
    (previousMax&&!requiresReauth)||!TOKEN.test(d1Token||'')||!TOKEN.test(readOnlyToken||''))
   throw fail('PAUSED_ROLLBACK_INPUT_INVALID');
 if(d1Token===readOnlyToken)throw fail('PAUSED_ROLLBACK_DISTINCT_CREDENTIALS_REQUIRED');
 const endpoint='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/d1/database/'+databaseId+'/query';
 async function proveIdentity(){
   const p=await observe({accountId,apiToken:readOnlyToken,fetchImpl});
   if(p?.proof_source!=='live-worker-and-cloudflare-deployment'||p.deployed_sha!==restoredSha||
      p.cloudflare_version_id!==restoredVersion||p.launch_approval_granted!==false)
     throw fail('PAUSED_ROLLBACK_IDENTITY_MISMATCH');
 }
 async function query(sql,params){
   let body;
   try{
     const response=await fetchImpl(endpoint,{method:'POST',redirect:'error',cache:'no-store',
       headers:{authorization:'Bearer '+d1Token,'content-type':'application/json'},
       signal:AbortSignal.timeout(30000),body:JSON.stringify({sql,params})});
     if(!response.ok)throw fail('PAUSED_ROLLBACK_D1_HTTP_FAILED');
     body=await response.json();
   }catch(e){throw fail(e?.code==='PAUSED_ROLLBACK_D1_HTTP_FAILED'?e.code:'PAUSED_ROLLBACK_D1_RESPONSE_FAILED');}
   const result=body?.result?.[0];
   if(body?.success!==true||body.result.length!==1||result?.success!==true)
     throw fail('PAUSED_ROLLBACK_D1_QUERY_FAILED');
   return result;
 }
 async function readRow(){
   const result=await query(SELECT,[ID]);
   if(result.meta?.rows_written!==0||!Array.isArray(result.results)||result.results.length!==1)
     throw fail('PAUSED_ROLLBACK_CONTROL_UNVERIFIED');
   const row=result.results[0];
   let meta;
   try{meta=JSON.parse(row.metadata_json);}catch{throw fail('PAUSED_ROLLBACK_CONTROL_UNVERIFIED');}
   if(!meta||typeof meta!=='object'||Array.isArray(meta)||row.status!=='PAUSED'||
      !revision(row.last_seen)||!revision(meta.updated_at)||meta.updated_at!==row.last_seen||
      !revision(meta.owner_control_version??meta.updated_at)||
      meta.paused!==true||meta.max_autonomy!==false||meta.owner_override!==false||
      meta.max_remembered!==false||meta.launch_approved_sha!=null||meta.launch_approved_at!=null||
      meta.launch_gate_digest!=null||meta.max2_cutover!=null||meta.repair_invalid===true)
     throw fail('PAUSED_ROLLBACK_CONTROL_UNSAFE');
   return {row,meta};
 }
 await proveIdentity();
 const {row,meta}=await readRow();
 const staged=meta.source===STAGE_SOURCE&&meta.reason===STAGE_REASON;
 const finalized=meta.source===DONE_SOURCE&&meta.reason===DONE_REASON;
 const protectedPause=meta.owner_stopped===true||meta.source==='owner-ui'||
   ['owner-emergency-stop','owner-stop','owner-pause'].includes(meta.reason)||meta.source==='bridge-repair-pause';
 if(!staged&&!finalized&&!protectedPause)throw fail('PAUSED_ROLLBACK_MARKER_UNVERIFIED');
 let changed=false;
 await proveIdentity();
 if(staged){
   const nextAt=Math.max(now(),row.last_seen+1);
   if(!revision(nextAt))throw fail('PAUSED_ROLLBACK_CONTROL_UNVERIFIED');
   // Preserve the fallback owner revision when older metadata lacks an
   // explicit owner_control_version. All other fields survive byte-value
   // equivalently, including any repair scope and MAX2 reauthorization latch.
   const next={...meta,owner_control_version:meta.owner_control_version??meta.updated_at,
      source:DONE_SOURCE,reason:DONE_REASON,updated_at:nextAt};
   const serialized=JSON.stringify(next);
   const result=await query(UPDATE,[nextAt,serialized,ID,row.last_seen,row.metadata_json]);
   if(result.meta?.changes!==1)throw fail('PAUSED_ROLLBACK_CAS_REFUSED');
   const after=await readRow();
   if(after.row.last_seen!==nextAt||after.row.metadata_json!==serialized)
     throw fail('PAUSED_ROLLBACK_READBACK_CHANGED');
   changed=true;
 }else{
   const after=await readRow();
   if(after.row.last_seen!==row.last_seen||after.row.metadata_json!==row.metadata_json)
     throw fail('PAUSED_ROLLBACK_READBACK_CHANGED');
 }
 await proveIdentity();
 return {schema:'mel.paused-rollback-finalization/v1',ok:true,
   status:changed?'PAUSED_ROLLBACK_FINALIZED':finalized?'PAUSED_ROLLBACK_ALREADY_FINALIZED':'PAUSED_ROLLBACK_PROTECTED_STOP_PRESERVED',
   restored_sha:restoredSha,cloudflare_version_id:restoredVersion,marker_changed:changed,
   paused:true,max_autonomy:false,launch_approval_granted:false,owner_control_preserved:true};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
   const config=JSON.parse(await readFile('wrangler.jsonc','utf8'));
   const bindings=(config.d1_databases||[]).filter(x=>x.binding==='DB'&&x.database_name==='meliturgos-memory');
   if(bindings.length!==1)throw fail('PAUSED_ROLLBACK_DB_BINDING_UNVERIFIED');
   const b=v=>{if(v!=='true'&&v!=='false')throw fail('PAUSED_ROLLBACK_INPUT_INVALID');return v==='true';};
   const proof=await finalizePausedReleaseRollback({
     accountId:process.env.CLOUDFLARE_ACCOUNT_ID,databaseId:bindings[0].database_id,
     d1Token:process.env.CLOUDFLARE_API_TOKEN,readOnlyToken:process.env.COMPANION_CLOUDFLARE_READONLY_TOKEN,
     restoredSha:process.env.PREVIOUS_DEPLOYED_SHA,restoredVersion:process.env.PREVIOUS_CLOUDFLARE_VERSION_ID,
     failedSha:process.env.EXPECTED_SHA,previousMax:b(process.env.PREVIOUS_MAX_AUTONOMY),
     requiresReauth:b(process.env.PREDEPLOY_MAX2_REAUTH_REQUIRED||'false')});
   console.log(JSON.stringify(proof));
 }catch(e){
   // Never expose arbitrary Cloudflare error payloads, SQL or row metadata.
   const code=typeof e?.code==='string'&&/^PAUSED_ROLLBACK_[A-Z_]{1,60}$/.test(e.code)?e.code:'PAUSED_ROLLBACK_FINALIZATION_FAILED';
   console.error(code);process.exitCode=1;
 }
}

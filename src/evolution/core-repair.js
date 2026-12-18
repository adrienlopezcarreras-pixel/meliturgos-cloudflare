// Only the existing runtime lease holder may attempt one local repair
// admission. No new scheduler, implicit grant or second execution slot.
import {readAutonomyControl} from './autonomy-control.js';
import {readMax2OneClickPolicy,max2OneClickIntentMatches} from './max2-one-click-policy.js';
import {verifyMax2AutonomyLeaseFence} from './max2-runtime-lease-fence.js';
import {deriveDevelopmentJobId} from './development-request-identity.js';
import {max2RepairDetail} from './max2-coordination.js';
import {queueErrorRepairs} from '../diagnostics/error-ledger.js';
import {D1DevJobRepository} from '../dev/d1-dev-job-repository.js';

export async function admitCoreRepair({env,owner,signal,workerSha,version}) {
  const db=env?.DB;
  const policy=readMax2OneClickPolicy(env);
  if(!policy||!db?.prepare||!owner||!workerSha||!version||signal?.aborted) return 'NOT_AUTHORIZED';
  const pending=await db.prepare("SELECT 1 AS open FROM mel_error_ledger WHERE status='OPEN' AND (source='max2/local' OR (source='core/chat' AND code='CHAT_FAILED') OR source='core/tool' OR source LIKE 'scheduled %') LIMIT 1")
    .first().catch(()=>null);
  if (!pending?.open) return 'NO_PENDING_REPAIR';
  const permitted=async()=>{
    const control=await readAutonomyControl(db);
    return control.owner_control_version===version && control.launch_approved_sha===workerSha &&
      max2OneClickIntentMatches(control.max2_one_click_intent,control,policy) &&
      await verifyMax2AutonomyLeaseFence({db,owner}) && !signal?.aborted;
  };
  if(!await permitted()) return 'NOT_AUTHORIZED';
  const repository=new D1DevJobRepository(db).scopeAutonomyRuntimeWrites({owner,controlVersion:version,signal});
  const {enqueueSupervisedDevelopmentRequest}=await import('./owner-development-queue.js');
  const result=await queueErrorRepairs(db,{coreOnly:true,enqueue:async request=>{
    if (!await permitted()) return {error:'AUTONOMY_REPAIR_DEFERRED'};
    return enqueueSupervisedDevelopmentRequest({...request,env,repository});
  }});
  return result.queued===1?'ADMITTED':'PENDING';
}

// Only a linked, canonical MAX2 software incident may precede ordinary
// roadmap selection. A job with a forged priority, name or source cannot.
export async function verifiedCoreRepair(db,job) {
  const ctx=job?.optional_context;
  if (!db?.prepare || job?.requested_by!=='mel-autonomy'||ctx?.source!=='error-ledger'||
      ctx.priority!=='P0'||ctx.candidate_branch_only!==true||ctx.zero_added_cost!==true||
      ctx.rule!=='AI_COUNCIL_BEFORE_CODE'||ctx.roadmap_id||!/^error-ledger-[a-f0-9]{32}$/.test(job.id)) return false;
  try{
    const row=await db.prepare("SELECT e.code,e.fingerprint,e.repairs,s.request_json FROM mel_error_ledger e "+
      "JOIN mel_error_repair_snapshot s ON s.fingerprint=e.fingerprint AND s.generation=e.repairs "+
      "WHERE (e.source='max2/local' OR (e.source='core/chat' AND e.code='CHAT_FAILED')) AND e.status='QUEUED' AND e.job_id=? LIMIT 1").bind(job.id).first();
    if(!row||!(row.code==='CHAT_FAILED'&&row.fingerprint==='core/chat|CHAT_FAILED'||
       max2RepairDetail(row.code)&&row.fingerprint==='max2/local|'+row.code)) return false;
    const request=JSON.parse(row.request_json);
    return request.source==='error-ledger'&&request.requestedBy==='mel-autonomy'&&
      request.requestKey==='error-ledger:'+row.fingerprint+':'+row.repairs&&
      ctx.request_key===request.requestKey.replace(/[^a-zA-Z0-9._:-]+/g,'-').slice(0,200)&&
      request.goal===job.goal && job.id===await deriveDevelopmentJobId(request);
  }catch{return false;}
}

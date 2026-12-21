// Only the existing runtime lease holder may attempt one local repair
// admission. No new scheduler, implicit grant or second execution slot.
import {isPriorityReaderRepair} from '../diagnostics/core-reader-incidents.js';
import {readAutonomyControl} from './autonomy-control.js';
import {readMax2OneClickPolicy,max2OneClickIntentMatches} from './max2-one-click-policy.js';
import {verifyMax2AutonomyLeaseFence} from './max2-runtime-lease-fence.js';
import {deriveDevelopmentJobId} from './development-request-identity.js';
import {max2RepairDetail} from './max2-coordination.js';
import {errorFingerprint,queueErrorRepairs} from '../diagnostics/error-ledger.js';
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

// Admission priority and permission to inspect a repair are different.
// Both require the current durable generation, not an error-ledger label.
async function linkedIncident(db,job,snapshot) {
  const ctx=job?.optional_context;
  if (!db?.prepare || job?.requested_by!=='mel-autonomy'||ctx?.source!=='error-ledger'||
      ctx.priority!=='P0'||ctx.candidate_branch_only!==true||ctx.zero_added_cost!==true||
      ctx.rule!=='AI_COUNCIL_BEFORE_CODE'||ctx.roadmap_id||!/^error-ledger-[a-f0-9]{32}$/.test(job.id)) return null;
  try{
    const row=await db.prepare("SELECT e.source,e.code,e.fingerprint,e.repairs,s.request_json FROM mel_error_ledger e "+
      "JOIN mel_error_repair_snapshot s ON s.fingerprint=e.fingerprint AND s.generation=e.repairs "+
      "WHERE e.status='QUEUED' AND e.job_id=? LIMIT 1").bind(job.id).first();
    if(!row||!Number.isSafeInteger(row.repairs)||row.repairs<1||
       errorFingerprint(row.source,row.code)!==row.fingerprint)return null;
    const request=JSON.parse(row.request_json);
    if(request.source!=='error-ledger'||request.requestedBy!=='mel-autonomy'||
       request.priority!=='P0'||request.evidence?.fingerprint!==row.fingerprint||
       request.requestKey!=='error-ledger:'+row.fingerprint+':'+row.repairs||
       ctx.request_key!==request.requestKey.replace(/[^a-zA-Z0-9._:-]+/g,'-').slice(0,200)||
       request.goal!==job.goal||job.id!==await deriveDevelopmentJobId(request))return null;
    if(snapshot)snapshot.ledger={...row};
    return {source:row.source,code:row.code,request};
  }catch{return null;}
}

// D1 compact lists intentionally omit the Teacher request. Re-read just
// the failed candidate and require both independent links before counting
// it as terminal, quarantined work. Never synthesize a roadmap objective.
export async function isQuarantinedTeacherRepair(env,summary){
 try{
  if(!env?.DB?.prepare||summary?.status!=='FAILED'||summary.requested_by!=='mel-autonomy'||
     summary.error!=='TEACHER_REJECT'||summary.optional_context?.source!=='error-ledger'||
     summary.optional_context.roadmap_id||!/^error-ledger-[a-f0-9]{32}$/.test(summary.id))return false;
  const job=await new D1DevJobRepository(env.DB).get(summary.id);
  if(!job||job.updated_at!==summary.updated_at||job.goal!==summary.goal||
     job.optional_context?.request_key!==summary.optional_context.request_key||
     !await linkedIncident(env.DB,job))return false;
  const {verifyHistoricalTeacherRefusal}=await import('./max2-local-teacher-review.js');
  return await verifyHistoricalTeacherRefusal(env,job);
 }catch{return false;}
}

function priorityRepair(row,job) {
  return Boolean(row&&(row.source==='core/tool'&&isPriorityReaderRepair(row.code,row.request,job.optional_context)||
    row.source==='core/chat'&&row.code==='CHAT_FAILED'||
    row.source==='max2/local'&&max2RepairDetail(row.code)));
}

export async function verifiedCoreRepair(db,job) {
  return priorityRepair(await linkedIncident(db,job),job);
}

export async function verifiedIncidentContract(db,job,{requirePriority=false,snapshot}={}){
  const row=await linkedIncident(db,job,snapshot);
  if(requirePriority&&!priorityRepair(row,job))return null;
  if(!row||JSON.stringify(row.request.inspectionPaths)!==JSON.stringify(job.optional_context.inspection_paths))return null;
  const {incidentContract}=await import('./max2-roadmap-focus.js');
  return incidentContract(job);
}

export async function incidentPlanningScope(db,job) {
  const row=await linkedIncident(db,job);
  if(!row)return null;
  const pinned=row.request.inspectionPaths??[];
  const inspected=job.result_json?.teacher_bridge?.evidence?.inspection_files;
  if(!Array.isArray(pinned)||!Array.isArray(inspected)||!inspected.length||
     JSON.stringify(job.optional_context.inspection_paths??[])!==JSON.stringify(pinned))return null;
  const paths=(pinned.length?pinned:inspected).filter(p=>inspected.includes(p));
  if(!paths.length||paths.some(p=>typeof p!=='string'||!(/^(?:src|tests|scripts)\/[a-zA-Z0-9_./-]+$/.test(p))||
     p.split('/').includes('..')))return null;
  // Only fixed internal categories cross into the reuse search. Never
  // forward an exception or its raw text to a provider or repository query.
  const query=row.source==='max2/local'&&max2RepairDetail(row.code)?row.code:'error-ledger';
  return {paths,query};
}

// Reusable SQLite plan fixtures. Keep the Teacher regression file within
// the full-file limit of the GitHub reader used in incident inspection.
import assert from 'node:assert/strict';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';
import {createWorkDag,signWorkDagCheckpoint} from '../../src/work/work-dag.js';
import {createMax2LocalOperation} from '../../src/evolution/max2-local-step.js';
export async function planInputs(f,j,variant){
 const b=j.result_json.teacher_bridge,r=b.request,owner=f.control.owner_control_version,deviceId=f.policy.modelSpecs[0].deviceId;
 const authority={jobId:j.id,candidateSha:r.target_sha,workerSha:f.control.launch_approved_sha,ownerControlVersion:owner,teacherRequestId:r.request_id,executionPolicy:'LOCAL_ONLY'};
 const {createMax2FocusedPlanInstruction,createMax2LocalPlanInstruction,max2PlanningSchemaMode}=await import('../../src/evolution/max2-local-plan-json.js');
 const version=r.spec.local_planning_prompt_version,mode=max2PlanningSchemaMode(j,version);
 const instruction=version===6?createMax2FocusedPlanInstruction():createMax2LocalPlanInstruction()+
   (mode?'\nRepair required: IMPLEMENT only. Empty LIVE_CHECKS. Short concrete phrases under 48 characters.':'');
 const messages=version===undefined?[{role:'user',content:'synthetic old planning prompt'}]:
  [{role:'system',content:instruction},{role:variant==='role'?'assistant':'user',content:'synthetic planning data'}];
 const shape=variant==='missingMode'?{}:variant==='wrongMode'?{schema_mode:'implement-v1'}:mode?{schema_mode:mode}:{};
 const ops=await Promise.all(f.policy.modelSpecs.map((s,i)=>createMax2LocalOperation({...authority,nodeId:'max2-plan-'+(i+1),jobRevision:j.updated_at,phase:'PLAN',policy:'LOCAL_ONLY',
  model:s.model,deviceId:s.deviceId,modelDigest:s.modelDigest,inputs:{messages,max_tokens:s.outputLimit,...shape}})));
 let dag=createWorkDag({jobId:j.id,goal:j.goal,candidateBranch:'candidate/mel-clean-autonomy',candidateSha:r.target_sha,
  nodes:f.policy.modelSpecs.map((s,i)=>({id:ops[i].nodeId,kind:'TASK',idempotent:true,payload:{schema:'mel.max2.receipt-step/v1',phase:'PLAN',policy:'LOCAL_ONLY',...s,requestDigest:ops[i].requestDigest}}))});
 dag.max2_execution_policy='LOCAL_ONLY';dag.max2_authority={schema:'mel.max2.dag-authority/v1',...authority};
 return {dag,ops,messages,deviceId,shape};
}
export async function failedPlan(f,j,variant){
 let {dag,ops,messages,deviceId,shape}=await planInputs(f,j,variant);
 dag.nodes[0].status='RUNNING';dag.nodes[0].attempts=1;
 if(variant==='completed')dag.nodes[0].status='COMPLETED';
 if(variant==='sibling')dag.nodes[1].payload.requestDigest='0'.repeat(64);
 if(variant==='started')dag.nodes[1].attempts=1;
 dag=await signWorkDagCheckpoint(dag);
 if(variant==='dagTamper')dag.goal='tamper';
 const created=Date.now()-4000,deadline=created+110000,op=ops[0],commandId='failed-plan-1',sessionId='failed-plan-session';
 const plan=JSON.stringify({schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,
  steps:[{action:'sovereignty.ai.invoke',payload:{model:op.model,model_digest:op.modelDigest,local_only:true,required_compute_profile:'light',
   owner_inference_deadline_ms:deadline,messages,temperature:variant==='warm'?1:0,max_tokens:f.policy.modelSpecs[0].outputLimit,...shape}}]});
 await f.db.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,error_code) VALUES(?,?,?,?,?,?,?,?,?)')
  .bind(commandId,deviceId,variant==='session'?'another-session':sessionId,plan,variant==='running'?'RUNNING':variant==='succeeded'?'SUCCEEDED':'FAILED',created,created+100,variant==='running'?null:created+1000,variant==='otherError'?'OTHER_FAILURE':'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE').run();
 const journal=[{schema:'mel.max2.local-receipt/v1',operationId:op.operationId,nodeId:op.nodeId,deviceId,commandId,sessionId,
   deadlineAt:deadline,planDigest:variant==='planTamper'?'e'.repeat(64):await planSha256(plan),leaseOwner:f.lease}];
 if(variant==='duplicate')journal.push(structuredClone(journal[0]));
 const extra=variant==='priorArchive'?{max2_local_planning_archive:[{schema:'mel.max2.failed-planning-archive/v1'}]}:{};
 await f.canonical.update(j.id,{result_json:{...j.result_json,...extra,work_dag:dag,max2_local_journal:journal}},{expected:j});
 return {dag,journal};
}

export async function checkpointBeforeDispatch(f,j,variant){
 // D1 uses max(wall time, previous revision + 1). The fixture creates
 // two separate heartbeats back to back. Start the new one strictly after
 // the approved job revision so the clock fence can reach the write race.
 const limit=performance.now()+1000;
 while(Date.now()<=j.updated_at&&performance.now()<limit)
  await new Promise(resolve=>setTimeout(resolve,1));
 assert.ok(Date.now()>j.updated_at,'fixture must start after the previous revision');
 const {dag}=await planInputs(f,j);
 if(variant!=='prepared'){
  dag.nodes[0].attempts=1;dag.nodes[0].status='RUNNING';
  dag.audit.push({event:'WORK_NODE_STARTED',node_id:'max2-plan-1',kind:'TASK',attempt:1,at:Date.now()});
 }
 if(variant==='advanced')dag.nodes[1].attempts=1;
 if(variant==='history')dag.audit.push({event:'WORK_NODE_COMPLETED',at:Date.now()});
 if(variant==='wrongGrant')dag.max2_authority.ownerControlVersion++;
 if(variant==='model')dag.nodes[0].payload.modelDigest='1'.repeat(64);
 if(variant==='command')await f.db.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)')
  .bind('ambiguous',f.policy.modelSpecs[0].deviceId,'opaque','{}','CLAIMED',Date.now()).run();
 const work=await signWorkDagCheckpoint(dag);
 if(variant==='tamper')work.goal+='X';
 const extra=variant==='journal'?{max2_local_journal:[{}]}:variant==='malformed'?{max2_local_journal:null}:
  variant==='intent'?{max2_implementation_intent:{}}:variant==='patch'?{bridge_preparation_attempt:{}}:{};
 await f.canonical.update(j.id,{result_json:{...j.result_json,work_dag:work,...extra}},{expected:j});
 return work;
}

import { MAX_AUTONOMOUS_REPAIR_ATTEMPTS } from '../src/evolution/autonomy-repair-policy.js';
import { historicalDeviceCommandSql } from '../src/evolution/max2-plan-command-history.js';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ROTATABLE_PROVIDER_EXHAUSTION_SQL } from '../src/evolution/provider-exhaustion-rotation.js';

// A revision change keeps earlier receipts. Resolve the one for the current
// request before comparing fields, as verifyLocalTeacherReceipt does. A second
// match invalidates the association even when only one identity looks right.
const activeTeacher = `CASE WHEN
  json_type(d.result_json,'$.max2_local_teacher_receipts')='array'
  AND json_array_length(d.result_json,'$.max2_local_teacher_receipts') BETWEEN 1 AND 8
  AND json_type(d.result_json,'$.teacher_bridge.request.request_id')='text'
  AND length(trim(json_extract(d.result_json,'$.teacher_bridge.request.request_id'))) BETWEEN 1 AND 180
 THEN (SELECT CASE WHEN count(*)=1 THEN max(CASE WHEN
    json_type(t.value,'$.identity')='object'
    AND (json_type(t.value,'$.identity.jobId') IS NULL OR json_extract(t.value,'$.identity.jobId')=d.id)
    AND (json_type(t.value,'$.identity.requestId') IS NULL OR json_extract(t.value,'$.identity.requestId')=json_extract(t.value,'$.requestId'))
    AND (json_type(t.value,'$.identity.candidateSha') IS NULL OR json_extract(t.value,'$.identity.candidateSha')=json_extract(d.result_json,'$.teacher_bridge.request.target_sha'))
    AND (json_type(t.value,'$.schema') IS NULL OR (
      json_extract(t.value,'$.schema')='mel.max2.local-teacher-receipt/v1'
      AND json_type(t.value,'$.identity.jobId')='text' AND json_type(t.value,'$.identity.requestId')='text'
      AND json_type(t.value,'$.identity.candidateSha')='text' AND json_type(t.value,'$.sessionId')='text'))
    THEN t.value END) END
    FROM json_each(d.result_json,'$.max2_local_teacher_receipts') t
    WHERE CASE WHEN t.type='object' THEN json_extract(t.value,'$.requestId')=json_extract(d.result_json,'$.teacher_bridge.request.request_id') END)
 END`;

// These predicates only explain the observed checkpoint. They never authorize
// retirement, which also requires signed bytes, a live lease and an atomic write.
const planChecks = {
  review: "json_extract(result_json,'$.teacher_bridge.review.verdict')='APPROVE_PLAN' AND json_extract(result_json,'$.teacher_bridge.evidence.runtime_generated')=1",
  target: "json_extract(result_json,'$.teacher_bridge.request.spec.roadmap_id')=json_extract(optional_context,'$.roadmap_id')",
  teacher: "json_extract(result_json,'$.teacher_bridge.request.request_id')=json_extract(dev_jobs.active_teacher,'$.requestId')",
  authority: "json_extract(result_json,'$.work_dag.max2_authority.teacherRequestId')=json_extract(result_json,'$.teacher_bridge.request.request_id') AND json_extract(result_json,'$.work_dag.max2_authority.jobId')=dev_jobs.id",
  worker: "json_extract(result_json,'$.work_dag.max2_authority.workerSha')=json_extract(dev_jobs.active_teacher,'$.identity.workerSha')",
  owner: "json_extract(result_json,'$.work_dag.max2_authority.ownerControlVersion')=json_extract(dev_jobs.active_teacher,'$.identity.ownerControlVersion')",
  model: "json_extract(result_json,'$.work_dag.nodes[0].payload.modelDigest')=json_extract(dev_jobs.active_teacher,'$.identity.modelDigest')",
  device: "json_extract(result_json,'$.work_dag.nodes[0].payload.deviceId')=json_extract(result_json,'$.work_dag.nodes[1].payload.deviceId') AND json_extract(result_json,'$.work_dag.nodes[0].payload.deviceId')=json_extract(dev_jobs.active_teacher,'$.identity.deviceId')",
  started: "json_extract(result_json,'$.work_dag.audit[1].event')='WORK_NODE_STARTED' AND json_extract(result_json,'$.work_dag.audit[1].node_id')='max2-plan-1' AND json_extract(result_json,'$.work_dag.audit[1].attempt')=1 AND json_extract(result_json,'$.work_dag.audit[1].kind')='TASK'",
  clock: "json_extract(result_json,'$.work_dag.created_at')<=dev_jobs.updated_at AND json_extract(result_json,'$.work_dag.audit[1].at')<=dev_jobs.updated_at",
  digests: "length(json_extract(result_json,'$.work_dag.nodes[0].payload.requestDigest'))=64 AND length(json_extract(result_json,'$.work_dag.nodes[1].payload.requestDigest'))=64",
  history: "COALESCE(json_array_length(result_json,'$.teacher_bridge_history'),0)<20 AND NOT EXISTS(SELECT 1 FROM json_each(dev_jobs.result_json,'$.teacher_bridge_history') h WHERE json_extract(h.value,'$.request.request_id')=json_extract(dev_jobs.result_json,'$.teacher_bridge.request.request_id'))",
  clean: ['teacher_handoff','last_teacher_handoff','dev_bridge','bridge_package','autonomy_completion','council_review','implementation_proposal','bridge_preparation','bridge_preparation_attempt','mentor_proposal_checkpoint','candidate_ci_failure','repair_cycle','runtime_retry','max2_implementation_intent'].map(key=>"json_extract(result_json,'$."+key+"') IS NULL").join(' AND '),
  command: `EXISTS(SELECT 1 FROM computer_commands c WHERE c.id=json_extract(dev_jobs.active_teacher,'$.commandId')
    AND c.device_id=json_extract(dev_jobs.active_teacher,'$.identity.deviceId')
    AND (json_type(dev_jobs.active_teacher,'$.sessionId') IS NULL OR
      (length(trim(c.session_id))>0 AND c.session_id=json_extract(dev_jobs.active_teacher,'$.sessionId')))
    AND c.status='SUCCEEDED' AND c.error_code IS NULL AND c.finished_at>=c.created_at
    AND json_type(dev_jobs.active_teacher,'$.deadlineAt')='integer'
    AND c.finished_at<json_extract(dev_jobs.active_teacher,'$.deadlineAt'))`,
  slot: "EXISTS(SELECT 1 FROM mel_sovereignty_runtime_state s WHERE s.id='companion-ai-prevalidation:remote-receipt' AND json_extract(s.state_json,'$.schema')='mel.ai.remote-receipt/v1' AND json_extract(s.state_json,'$.status')='SETTLED' AND json_extract(s.state_json,'$.diagnosis.outcome') IN ('SUCCEEDED','FAILED','NOT_SUBMITTED') AND json_extract(s.state_json,'$.diagnosis.device_id')=json_extract(s.state_json,'$.receipt.device_id') AND json_extract(s.state_json,'$.diagnosis.command_id')=json_extract(s.state_json,'$.receipt.command_id'))",
  idle: "NOT EXISTS(SELECT 1 FROM computer_commands c WHERE c.device_id=json_extract(dev_jobs.result_json,'$.work_dag.nodes[0].payload.deviceId') AND c.status IN ('PENDING','CLAIMED','RUNNING'))",
  clear: "NOT EXISTS(SELECT 1 FROM computer_commands c WHERE c.device_id=json_extract(dev_jobs.result_json,'$.work_dag.nodes[0].payload.deviceId') AND c.created_at BETWEEN json_extract(dev_jobs.result_json,'$.work_dag.created_at') AND dev_jobs.updated_at AND (CASE WHEN json_valid(c.plan_json) THEN json_extract(c.plan_json,'$.steps[0].payload.model_digest') IS NOT NULL ELSE 1 END))",
};
// Distinguish pending work in the checkpoint window from older device history.
// No command, timestamp, identity, session or payload is exported.
for (const [label, condition] of Object.entries({
  unresolved: "("+historicalDeviceCommandSql+")=0",
  earlier: "c.created_at < json_extract(dev_jobs.result_json,'$.work_dag.created_at') AND c.created_at>0",
  later: "c.created_at>dev_jobs.updated_at",
  overlap: "c.created_at BETWEEN json_extract(dev_jobs.result_json,'$.work_dag.created_at') AND dev_jobs.updated_at",
  recent: "c.created_at >= (unixepoch('now')-600)*1000",
  pending: "c.status='PENDING'",
  claimed: "c.status='CLAIMED'",
  running: "c.status='RUNNING'",
  local: "CASE WHEN json_valid(c.plan_json) THEN json_extract(c.plan_json,'$.steps[0].action')='sovereignty.ai.invoke' ELSE 0 END",
  pinned: "CASE WHEN json_valid(c.plan_json) THEN json_extract(c.plan_json,'$.steps[0].payload.model_digest') IS NOT NULL ELSE 0 END",
  malformed: "json_valid(c.plan_json)=0 OR c.created_at IS NULL OR c.created_at<=0",
})) {
  planChecks[label] = "EXISTS(SELECT 1 FROM computer_commands c WHERE c.device_id=json_extract(dev_jobs.result_json,'$.work_dag.nodes[0].payload.deviceId') AND c.status IN ('PENDING','CLAIMED','RUNNING') AND ("+condition+"))";
}
// Correlate on one row. Independent EXISTS flags could otherwise turn
// old UI work plus a later model call into a fictitious old inference.
// Timing is diagnostic only. It cannot prove a command did not run.
const localDeadline = `CASE WHEN json_valid(c.plan_json) THEN
 CASE WHEN json_extract(c.plan_json,'$.steps[0].action')='sovereignty.ai.invoke'
  AND json_type(c.plan_json,'$.steps[0].payload.model_digest')='text'
  AND json_type(c.plan_json,'$.steps[0].payload.owner_inference_deadline_ms')='integer'
 THEN json_extract(c.plan_json,'$.steps[0].payload.owner_inference_deadline_ms') END END`;
const start = "json_extract(dev_jobs.result_json,'$.work_dag.created_at')";
const now = "(unixepoch('now')*1000)";
for (const state of ['PENDING','CLAIMED','RUNNING']) {
  for (const [label,condition] of Object.entries({
    before: 'c.created_at>0 AND c.created_at<'+start,
    during: 'c.created_at BETWEEN '+start+' AND dev_jobs.updated_at',
    after: 'c.created_at>dev_jobs.updated_at',
    expired_local: '('+localDeadline+')<='+now,
    live_local: '('+localDeadline+')>'+now,
    other: '('+localDeadline+') IS NULL'
  })) {
    planChecks['conflict_'+state.toLowerCase()+'_'+label] =
      "EXISTS(SELECT 1 FROM computer_commands c WHERE c.device_id=json_extract(dev_jobs.result_json,'$.work_dag.nodes[0].payload.deviceId')"+
      " AND c.status='"+state+"' AND ("+historicalDeviceCommandSql+")=0 AND ("+condition+"))";
  }
}
// Correlation only. The runtime verifies both commands and the archive
// independently and rechecks every conflicting row in the write.
planChecks.prior_isolation_match = `EXISTS(
 SELECT 1 FROM mel_sovereignty_runtime_state s JOIN computer_commands c
 ON c.id=json_extract(s.state_json,'$.original.receipt.command_id')
 AND c.device_id=json_extract(s.state_json,'$.original.receipt.device_id')
 WHERE s.id GLOB 'max2:inference-isolated:*'
 AND json_extract(s.state_json,'$.schema')='mel.max2.isolated-inference/v1'
 AND json_extract(s.state_json,'$.outcome')='UNKNOWN' AND json_type(s.state_json,'$.replay_safe')='false'
 AND json_extract(s.state_json,'$.observed') IN ('NO_PRIOR_OLLAMA','REBOOTED')
 AND json_extract(s.state_json,'$.isolated_at')<${start}
 AND c.device_id=json_extract(dev_jobs.result_json,'$.work_dag.nodes[0].payload.deviceId')
 AND c.status='RUNNING' AND c.created_at<${start})`;
const checkpointColumns = Object.entries(planChecks).map(([key,predicate]) =>
  "CASE WHEN status='TEACHER_APPROVED' AND json_type(result_json,'$.work_dag')='object' THEN ("+predicate+") END AS check_"+key
).join(',\n ');

// Device-wide conflict checks also see older, isolated commands. Project
// the two planning slots separately. Labels describe stored observations,
// never a verified result, an idle device or permission to replay.
const observedPlanStates = new Set(['UNCONFIRMED','PENDING','CLAIMED','RUNNING',
  'REPORTED_SUCCESS','NO_RECORDED_CLAIM','PINNED_INCOMPLETE','OWNER_AUTHORITY_REVOKED','AUTHORITY_CHECK_UNAVAILABLE','REPORTED_FAILURE']);
const planCommandColumns = [0,1].map(i=>{
  const field=(root,key)=>"json_extract(dev_jobs.result_json,'$."+root+"["+i+"]."+key+"')";
  const receipt=key=>field('max2_local_journal',key);
  const node=key=>field('work_dag.nodes',key);
  return `CASE WHEN status='TEACHER_APPROVED' AND requested_by='mel-autonomy'
    AND json_extract(result_json,'$.work_dag.status') IN ('RUNNING','COMPLETED','FAILED','BLOCKED')
    AND ${node('id')}='max2-plan-${i+1}' AND ${node('payload.phase')}='PLAN'
    AND ${node('payload.policy')}='LOCAL_ONLY' AND ${node('payload.schema')}='mel.max2.receipt-step/v1'
    AND json_type(result_json,'$.max2_local_journal')='array'
    AND json_array_length(result_json,'$.max2_local_journal') BETWEEN 1 AND 32
    AND ${receipt('schema')}='mel.max2.local-receipt/v1' AND ${receipt('nodeId')}=${node('id')}
    AND ${receipt('deviceId')}=${node('payload.deviceId')}
    AND length(${receipt('deviceId')})>0 AND length(${receipt('sessionId')})>0 AND length(${receipt('commandId')})>0
    AND NOT EXISTS(SELECT 1 FROM json_each(dev_jobs.result_json,'$.max2_local_journal') j WHERE j.key<>${i}
      AND CASE WHEN j.type='object' THEN json_extract(j.value,'$.commandId')=${receipt('commandId')}
        OR json_extract(j.value,'$.nodeId')=${node('id')}
        OR json_extract(j.value,'$.operationId')=${receipt('operationId')} ELSE 1 END)
   THEN coalesce((SELECT CASE
      WHEN count(*)<>1 OR c.created_at IS NULL OR c.created_at<=0 THEN 'UNCONFIRMED'
      WHEN c.status='PENDING' AND c.claimed_at IS NULL AND c.finished_at IS NULL THEN 'PENDING'
      WHEN c.status IN ('CLAIMED','RUNNING') AND c.claimed_at>=c.created_at AND c.finished_at IS NULL THEN c.status
      WHEN c.status='FAILED' AND c.claimed_at IS NULL AND c.finished_at>=c.created_at THEN 'NO_RECORDED_CLAIM'
      WHEN c.claimed_at>=c.created_at AND c.finished_at>=c.claimed_at THEN CASE
        WHEN c.status='SUCCEEDED' AND c.error_code IS NULL THEN 'REPORTED_SUCCESS'
        WHEN c.status='FAILED' AND c.error_code='SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE' THEN 'PINNED_INCOMPLETE'
        WHEN c.status='FAILED' AND c.error_code='SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED' THEN 'OWNER_AUTHORITY_REVOKED'
        WHEN c.status='FAILED' AND c.error_code='SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE' THEN 'AUTHORITY_CHECK_UNAVAILABLE'
        WHEN c.status='FAILED' THEN 'REPORTED_FAILURE' END
      END FROM computer_commands c WHERE c.id=${receipt('commandId')} AND c.device_id=${receipt('deviceId')}
       AND c.session_id=${receipt('sessionId')}),'UNCONFIRMED') END AS plan_command_${i+1}`;
}).join(',\n ');

// Read only a shape label from a completed incident or V7 proof plan. The database
// never sends response bytes, field values, command ids or session ids.
// This projection explains likely causes. Only the runtime validates plans.
const shapes = new Set(['FORMAT','FIELDS','DECISION','PATH','BLANK','LENGTH','PLACEHOLDER','MULTILINE','TEMPLATE','MARKUP','REVIEW','TEXT']);
const codeShapes = new Set(['MISSING_OUTPUT','TOO_LONG','ARRAY_SYNTAX','ARRAY_INCOMPLETE','OBJECT_SYNTAX','OBJECT_INCOMPLETE','FENCE_INVALID','PROSE_PLUS_VALID_ARRAY','PROSE_PLUS_VALID_OBJECT','PROSE_WITH_FENCE','PROSE_WITH_VALID_PAIR','PROSE_WITH_ARRAY','PROSE_WITH_OBJECT','TEXT_NOT_JSON','ROOT_INVALID','FIELDS_INVALID','CHECK_INVALID','FIXTURE_INVALID','STRUCTURE_ACCEPTED','FORMAT_UNKNOWN']);
const codeFormats = new Set(['pair-v3','check-fixture-v2','handler-fixture-v1']);
const archiveMeta = "CASE WHEN json_valid(s.metadata_json) THEN s.metadata_json ELSE '{}' END";
// Only fixed shape labels leave D1; command contents and archive IDs do not.
const codeOutputShape = `(SELECT CASE
 WHEN body IS NULL THEN 'MISSING_OUTPUT'
 WHEN length(body)>4096 THEN 'TOO_LONG'
 WHEN format NOT IN ('pair-v3','check-fixture-v2','handler-fixture-v1') OR format IS NULL THEN 'FORMAT_UNKNOWN'
 WHEN NOT json_valid(body) AND substr(body,1,1)='[' THEN
   CASE WHEN substr(body,-1)=']' THEN 'ARRAY_SYNTAX' ELSE 'ARRAY_INCOMPLETE' END
 WHEN NOT json_valid(body) AND substr(body,1,1)='{' THEN
   CASE WHEN substr(body,-1)='}' THEN 'OBJECT_SYNTAX' ELSE 'OBJECT_INCOMPLETE' END
 WHEN NOT json_valid(body) AND substr(body,1,3)=char(96,96,96) THEN 'FENCE_INVALID'
 WHEN NOT json_valid(body) AND instr(body,'[')>1 AND json_valid(substr(body,instr(body,'['))) THEN 'PROSE_PLUS_VALID_ARRAY'
 WHEN NOT json_valid(body) AND instr(body,'{')>1 AND json_valid(substr(body,instr(body,'{'))) THEN 'PROSE_PLUS_VALID_OBJECT'
 WHEN NOT json_valid(body) AND instr(body,char(96,96,96))>0 THEN 'PROSE_WITH_FENCE'
 WHEN NOT json_valid(body) AND format='pair-v3' AND instr(body,'[')>0 AND
   instr(substr(body,instr(body,'[')),']')>0 AND
   json_valid(substr(body,instr(body,'['),instr(substr(body,instr(body,'[')),']'))) THEN
   CASE WHEN json_type(substr(body,instr(body,'['),instr(substr(body,instr(body,'[')),']')))='array'
     AND json_array_length(substr(body,instr(body,'['),instr(substr(body,instr(body,'[')),']')))=2
     AND json_type(substr(body,instr(body,'['),instr(substr(body,instr(body,'[')),']')),'$[0]')='text'
     AND json_type(substr(body,instr(body,'['),instr(substr(body,instr(body,'[')),']')),'$[1]')='object'
   THEN 'PROSE_WITH_VALID_PAIR' ELSE 'PROSE_WITH_ARRAY' END
 WHEN NOT json_valid(body) AND instr(body,'[')>0 THEN 'PROSE_WITH_ARRAY'
 WHEN NOT json_valid(body) AND instr(body,'{')>0 THEN 'PROSE_WITH_OBJECT'
 WHEN NOT json_valid(body) THEN 'TEXT_NOT_JSON'
 WHEN format='pair-v3' AND (json_type(body)<>'array' OR json_array_length(body)<>2) THEN 'ROOT_INVALID'
 WHEN format<>'pair-v3' AND json_type(body)<>'object' THEN 'ROOT_INVALID'
 WHEN format<>'pair-v3' AND (SELECT count(*) FROM json_each(body))<>2 THEN 'FIELDS_INVALID'
 WHEN format='pair-v3' AND json_type(body,'$[0]') IS NOT 'text' THEN 'CHECK_INVALID'
 WHEN format='check-fixture-v2' AND json_type(body,'$.check') IS NOT 'text' THEN 'CHECK_INVALID'
 WHEN format='handler-fixture-v1' AND json_type(body,'$.handler') IS NOT 'text' THEN 'CHECK_INVALID'
 WHEN format='pair-v3' AND (json_type(body,'$[1]') IS NOT 'object' OR (SELECT count(*) FROM json_each(body,'$[1]'))=0) THEN 'FIXTURE_INVALID'
 WHEN format<>'pair-v3' AND (json_type(body,'$.fixture') IS NOT 'object' OR (SELECT count(*) FROM json_each(body,'$.fixture'))=0) THEN 'FIXTURE_INVALID'
 ELSE 'STRUCTURE_ACCEPTED' END
 FROM (SELECT CASE WHEN json_valid(c.result_json) THEN
   CASE WHEN lower(substr(trim(json_extract(c.result_json,'$.outputs[0].text')),1,7))=char(96,96,96)||'json'
     AND substr(trim(json_extract(c.result_json,'$.outputs[0].text')),-3)=char(96,96,96)
     THEN trim(substr(trim(json_extract(c.result_json,'$.outputs[0].text')),8,
       length(trim(json_extract(c.result_json,'$.outputs[0].text')))-10))
     ELSE trim(json_extract(c.result_json,'$.outputs[0].text')) END END AS body,
   json_extract(${archiveMeta},'$.job.result_json.teacher_bridge.request.spec.local_proof_code') AS format
  FROM dev_bridge_state s JOIN computer_commands c
   ON c.id=json_extract(${archiveMeta},'$.job.result_json.max2_local_journal[#-1].commandId')
   AND c.device_id=json_extract(${archiveMeta},'$.job.result_json.max2_local_journal[#-1].deviceId')
   AND c.session_id=json_extract(${archiveMeta},'$.job.result_json.max2_local_journal[#-1].sessionId')
  WHERE s.bridge_id=json_extract(dev_jobs.result_json,'$.max2_code_recovery.archive')
   AND s.status='REJECTED' AND json_extract(${archiveMeta},'$.reason')='MAX2_PROOF_EDITS_INVALID'
   AND json_extract(${archiveMeta},'$.job.id')=dev_jobs.id AND c.status='SUCCEEDED' LIMIT 1))`;
// The journal disappears on a new review. Project the last rejection
// separately for each phase, even on a passive job. Never export arbitrary
// row values, previous requests, archive keys or response bytes.
const lastFailureLabels={
  plan_format:['short-en-v1','keys-en-v2','keys-en-v3','details-en-v4','details-en-v5'],
  plan_issue_1:['FORMAT','EMPTY','PATH','LENGTH','CONTENT','DECISION'],
  code_failure:['MAX2_PROOF_EDITS_INVALID','MAX2_PROOF_TEMPLATE_COPIED',
    'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE','SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED',
    'SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED','COMPANION_SOVEREIGNTY_CANCELLED',
    'COMPANION_SOVEREIGNTY_TIMEOUT','COMPANION_PERIODIC_RECEIPT_EXPIRED'],
};
lastFailureLabels.plan_issue_2=lastFailureLabels.plan_issue_1;
const observedLabel=(key,path)=>"CASE json_extract(result_json,'$."+path+"') "+
  lastFailureLabels[key].map(label=>"WHEN '"+label+"' THEN '"+label+"'").join(' ')+" END";
const recoveryColumns=['plan','code'].map(phase=>{
  const field='max2_'+phase+'_recovery';
  const prefix=phase==='plan'?'max2-rejected-plan:':'max2-incomplete-code:';
  const get=path=>"json_extract(result_json,'$."+field+"."+path+"')";
  const archive=get('archive');
  const bound="json_type(result_json,'$."+field+".attempt')='integer' AND "+get('attempt')+" BETWEEN 1 AND "+MAX_AUTONOMOUS_REPAIR_ATTEMPTS+
    " AND "+archive+" GLOB '"+prefix+"*' AND length("+archive+")="+(prefix.length+64)+
    " AND substr("+archive+","+(prefix.length+1)+") NOT GLOB '*[^a-f0-9]*'";
  const condition=phase==='plan'?bound+" AND "+get('reason')+"='MAX2_LOCAL_PROOF_PAIR_REJECTED'"+
    " AND json_array_length(result_json,'$.max2_plan_recovery.issues') BETWEEN 1 AND 2":bound;
  const project=(expression,column)=>"CASE WHEN "+condition+" THEN "+expression+" END AS "+column;
  return [project(get('attempt'),phase+'_retry'),...(phase==='plan'?[0,1].map(i=>{
    const key='plan_issue_'+(i+1);
    return project(observedLabel(key,field+'.issues['+i+']'),key);
  }):[project(observedLabel('code_failure',field+'.reason'),'code_failure')])].join(', ');
}).join(', ');

const planShapeColumns = [0,1].map(i=>{
  const receipt=key=>"json_extract(dev_jobs.result_json,'$.max2_local_journal["+i+"]."+key+"')";
  const text="trim(json_extract(c.result_json,'$.outputs[0].text'),char(9,10,13,32))";
  const stripped="CASE WHEN lower(substr("+text+",1,7))=char(96,96,96)||'json' AND substr("+text+",-3)=char(96,96,96) THEN substr("+text+",8,length("+text+")-10) ELSE "+text+" END";
  const field=key=>"json_extract(dev_jobs.result_json,'$.teacher_bridge.request.spec."+key+"')";
  const short="(("+field('local_proof_format')+"='short-en-v1' OR ("+field('local_proof_format')+
    " IN ('keys-en-v2','keys-en-v3','details-en-v4','details-en-v5') AND "+field('local_proof_result')+"='ok-v1')) AND "+field('local_planning_prompt_version')+
    "=7 AND "+field('local_proof_transport')+"='bounded-text-v1')";
  const lines="("+field('local_proof_format')+" IS 'details-en-v5')";
  const details="("+field('local_proof_format')+" IS 'details-en-v4' OR "+lines+")";
  const count="(CASE WHEN "+details+" THEN 6 ELSE 9 END)";
  const pick=(old,key)=>"json_extract(body,CASE WHEN "+short+" THEN '$."+key+"' ELSE '$."+old+"' END)";
  return `CASE WHEN status='TEACHER_APPROVED' AND json_extract(result_json,'$.work_dag.status')='COMPLETED'
    AND ((json_extract(result_json,'$.teacher_bridge.request.spec.local_incident_plan') IN ('implement-v1','bounded-text-v1')
          AND json_extract(optional_context,'$.source')='error-ledger')
      OR (requested_by='mel-autonomy'
          AND json_extract(result_json,'$.teacher_bridge.request.spec.local_planning_prompt_version')=7
          AND json_type(result_json,'$.teacher_bridge.request.spec.local_focus') IS NULL
          AND json_type(result_json,'$.teacher_bridge.request.spec.local_incident_plan') IS NULL
          AND json_extract(result_json,'$.teacher_bridge.request.spec.roadmap_id')=json_extract(optional_context,'$.roadmap_id')
          AND json_type(optional_context,'$.proof_recipe_only')='true'
          AND json_extract(optional_context,'$.work_mode')='IMPLEMENT'
          AND json_extract(optional_context,'$.required_proof')='DIFF_TESTS_EXACT_SHA_CI'
          AND json_extract(optional_context,'$.roadmap_id')='ROADMAP-PROOF-'||json_extract(optional_context,'$.verification_target_id')
          AND json_extract(optional_context,'$.code_paths[0]')='src/capabilities/default-bus.js'))
    AND ${receipt('schema')}='mel.max2.local-receipt/v1' AND ${receipt('nodeId')}='max2-plan-${i+1}'
    THEN (SELECT CASE
      WHEN ${lines} AND ${short} AND length(body)<=4000 AND NOT json_valid(body)
        AND length(body)-length(replace(body,char(10),''))=5 THEN 'TEXT'
      WHEN body IS NULL OR length(body)>4000 OR NOT json_valid(body) THEN 'FORMAT'
      WHEN ${field('local_proof_format')} IS NOT NULL AND COALESCE(${short},0)=0 THEN 'FIELDS'
      WHEN json_type(body)!='object' OR (SELECT count(*) FROM json_each(body))!=${count} OR
        (SELECT count(DISTINCT key) FROM json_each(body) WHERE type='text' AND CASE
          WHEN ${details} THEN key IN ('fix','reuse','test','risk','rollback','acceptance')
          WHEN ${short}
          THEN key IN ('decision','path','fix','reuse','test','risk','rollback','acceptance','live_checks')
          ELSE key IN ('DECISION','FICHIERS','CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN','LIVE_CHECKS')
        END)!=${count} THEN 'FIELDS'
      WHEN NOT ${details} AND (${pick('DECISION','decision')}!='IMPLEMENT' OR ${pick('LIVE_CHECKS','live_checks')}!='') THEN 'DECISION'
      WHEN (CASE WHEN ${details} THEN ${field('local_proof_path')} ELSE ${pick('FICHIERS','path')} END) IS NOT CASE
        WHEN json_extract(dev_jobs.result_json,'$.teacher_bridge.request.spec.local_planning_prompt_version')=7
          THEN json_extract(dev_jobs.optional_context,'$.code_paths[0]')
        ELSE json_extract(dev_jobs.result_json,'$.teacher_bridge.request.spec.local_focus.ranges[0].path') END THEN 'PATH'
      WHEN EXISTS(SELECT 1 FROM json_each(body) WHERE key NOT IN ('LIVE_CHECKS','live_checks') AND trim(value)='') THEN 'BLANK'
      WHEN ${lines} AND (SELECT max(length(value))>96 OR sum(length(value))>288 FROM json_each(body)) THEN 'LENGTH'
      WHEN NOT ${lines} AND EXISTS(SELECT 1 FROM json_each(body) WHERE key NOT IN ('FICHIERS','path') AND length(value)>48) THEN 'LENGTH'
      WHEN EXISTS(SELECT 1 FROM json_each(body) WHERE lower(trim(value)) IN
        ('none','null','n/a','na','-','...','todo','no','non','aucun','aucune','false','tbd','sans objet',
        '无','無','暂无','暫無','没有','沒有','不适用','不適用','无风险','無風險')) THEN 'PLACEHOLDER'
      WHEN EXISTS(SELECT 1 FROM json_each(body) WHERE instr(value,char(10)) OR instr(value,char(13))) THEN 'MULTILINE'
      WHEN json_extract(dev_jobs.result_json,'$.teacher_bridge.request.spec.local_incident_format')='fields-v3'
        AND (SELECT count(DISTINCT upper(trim(value)))=1 OR max(upper(trim(value)) IN
          ('DECISION','FICHIERS','CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN','LIVE_CHECKS','STRING','PLACEHOLDER','?'))
          FROM json_each(body) WHERE key IN ('CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN')) THEN 'TEMPLATE'
      WHEN json_extract(dev_jobs.result_json,'$.teacher_bridge.request.spec.local_incident_format') IN ('compact-v2','fields-v3')
        AND EXISTS(SELECT 1 FROM json_each(body) WHERE instr(lower(value),'<fix cause>') OR
        instr(lower(value),'<input expected>') OR instr(lower(value),'<acceptance check>') OR
        instr(lower(value),'<existing function>') OR instr(lower(value),'<undo step>') OR
        instr(lower(value),'<specific risk>') OR
        lower(trim(value)) IN ('fix cause','existing function','input expected','specific risk','undo step','acceptance check')) THEN 'TEMPLATE'
      WHEN json_extract(dev_jobs.result_json,'$.teacher_bridge.request.spec.local_incident_format') IN ('compact-v2','fields-v3')
        AND EXISTS(SELECT 1 FROM json_each(body) WHERE value GLOB '*<?*>*') THEN 'MARKUP'
      ELSE 'REVIEW' END
      FROM (SELECT CASE WHEN json_valid(c.result_json) THEN ${stripped} END AS body FROM computer_commands c
        WHERE c.id=${receipt('commandId')} AND c.device_id=${receipt('deviceId')} AND c.session_id=${receipt('sessionId')}
          AND c.status='SUCCEEDED' LIMIT 1)) END AS plan_shape_${i+1}`;
}).join(',\n ');

// Bound the mission set before resolving the active receipt. The second
// LIMIT with OFFSET keeps SQLite from flattening this lookup into each
// correlated command scan. Keep the final order deterministic as well.
const missionOrder = `ORDER BY CASE WHEN status IN ('CLAIMED','READY_FOR_REVIEW','COMMITTED') THEN 0
   WHEN status='TEACHER_APPROVED' THEN 1
   WHEN status IN ('WAITING_TEACHER','PLANNING','COUNCIL_COMPLETE','REPAIR_REQUIRED') THEN 2
   ELSE 3 END, created_at DESC, id`;

// Fixed bounded SELECT. Never fetch job goals, file bodies, provider responses,
// raw result_json or the context string; only export identifier/status scalars and bounded validator codes.
export const ACTIVE_MISSION_DIAGNOSTIC_SQL = `SELECT status,
 json_extract(optional_context,'$.roadmap_id') AS roadmap_id,
 json_extract(optional_context,'$.work_mode') AS work_mode,
 json_extract(result_json,'$.autonomy_deferral.code') AS deferral_code,
 json_extract(result_json,'$.autonomy_deferral.phase') AS phase,
 json_extract(result_json,'$.autonomy_deferral.attempts') AS attempts,
 json_extract(result_json,'$.autonomy_deferral.max_attempts') AS max_attempts,
 json_extract(result_json,'$.autonomy_deferral.exhausted') AS exhausted,
 json_extract(result_json,'$.autonomy_deferral.retry_after') AS retry_after,
 json_type(result_json,'$.autonomy_deferral.context')='text' AS context_present,
 json_extract(result_json,'$.autonomy_deferral.context')=json_array(candidate_branch,
   json_extract(result_json,'$.teacher_bridge.review.target_sha'),
   json_extract(result_json,'$.teacher_bridge.review.request_id'),
   json_extract(result_json,'$.implementation_proposal.candidate_sha'),
   json_extract(result_json,'$.implementation_proposal.teacher_request_id')) AS context_matches,
 CASE WHEN ${ROTATABLE_PROVIDER_EXHAUSTION_SQL} THEN 1 ELSE 0 END AS admission_rotatable,
 json_extract(result_json,'$.teacher_bridge.status') AS teacher_status,
 json_extract(result_json,'$.teacher_bridge.request.spec.local_planning_prompt_version') AS plan_version,
 ${observedLabel('plan_format','teacher_bridge.request.spec.local_proof_format')} AS plan_format,
 ${recoveryColumns},
 json_extract(result_json,'$.work_dag.status') AS plan_status,
 json_extract(result_json,'$.work_dag.nodes[0].status') AS plan_first,
 json_extract(result_json,'$.work_dag.nodes[1].status') AS plan_second,
 json_array_length(result_json,'$.work_dag.audit') AS plan_events,
 json_array_length(result_json,'$.max2_local_teacher_receipts') AS teacher_receipts,
 CASE WHEN json_extract(result_json,'$.max2_local_teacher_retry_archive[#-1].schema')='mel.max2.local-teacher-retry/v1'
   AND json_type(result_json,'$.teacher_bridge.request.request_id')='text'
   AND length(json_extract(result_json,'$.teacher_bridge.request.request_id')) BETWEEN 1 AND 180
   AND json_extract(result_json,'$.max2_local_teacher_retry_archive[#-1].receipt.requestId')
    =json_extract(result_json,'$.teacher_bridge.request.request_id')
   THEN CASE json_extract(result_json,'$.max2_local_teacher_retry_archive[#-1].reason')
    WHEN 'TERMINAL_FAILURE' THEN 'TERMINAL_FAILURE'
    WHEN 'INVALID_VERDICT' THEN 'INVALID_VERDICT'
    WHEN 'NOT_SUBMITTED' THEN 'NOT_SUBMITTED' END END AS teacher_last_retry,
 json_array_length(result_json,'$.max2_local_planning_archive') AS plan_archives,
 json_array_length(result_json,'$.max2_local_journal') AS plan_receipts,
 json_type(result_json,'$.max2_local_journal') IS NOT NULL AS journal_present,
 json_extract(result_json,'$.teacher_bridge.request.target_sha')=json_extract(result_json,'$.work_dag.candidate_sha') AS plan_matches_target,
 ${checkpointColumns},
 ${planCommandColumns},
 ${planShapeColumns},
 json_extract(result_json,'$.dev_bridge.status') AS bridge_status,
 json_extract(result_json,'$.implementation_proposal.status') AS proposal_status,
 json_extract(result_json,'$.bridge_preparation.status') AS package_status,
 ${codeOutputShape} AS code_output_shape,
 (SELECT CASE json_extract(${archiveMeta},'$.job.result_json.teacher_bridge.request.spec.local_proof_code')
   WHEN 'pair-v3' THEN 'pair-v3' WHEN 'check-fixture-v2' THEN 'check-fixture-v2'
   WHEN 'handler-fixture-v1' THEN 'handler-fixture-v1' END
  FROM dev_bridge_state s WHERE s.bridge_id=json_extract(dev_jobs.result_json,'$.max2_code_recovery.archive')
   AND s.status='REJECTED' AND json_extract(${archiveMeta},'$.job.id')=dev_jobs.id LIMIT 1) AS code_output_format,
 (SELECT json_group_array(json_object('code',json_extract(value,'$.code'),'stage',json_extract(value,'$.stage')))
  FROM (SELECT value FROM json_each(dev_jobs.result_json,'$.bridge_preparation_diagnostic.mentor_failure_codes')
        WHERE json_valid(value) LIMIT 8)) AS mentor_failures,
 json_extract(result_json,'$.autonomy_queue_pass.passive') AS passive_queue,
 json_extract(result_json,'$.autonomy_queue_pass.round') AS queue_round
 FROM (SELECT d.*, ${activeTeacher} AS active_teacher
   FROM (SELECT id,status,requested_by,optional_context,result_json,candidate_branch,created_at,updated_at
     FROM dev_jobs WHERE requested_by='mel-autonomy' AND status IN ('QUEUED','PLANNING','CLAIMED','TEACHER_APPROVED','WAITING_TEACHER',
   'COUNCIL_COMPLETE','READY_FOR_REVIEW','COMMITTED','WAITING_DEPENDENCY','REPAIR_REQUIRED')
     ${missionOrder} LIMIT 10) d
   LIMIT 10 OFFSET 0) AS dev_jobs
 ${missionOrder} LIMIT 10`;

export function sanitizeActiveMissions(rows) {
  const token = value => value == null ? null : /^[A-Z][A-Z0-9_:.-]{0,99}$/.test(String(value)) ? value : 'UNSTRUCTURED_VALUE_REDACTED';
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const failures = value => {
    let rows; try { rows = typeof value === 'string' ? JSON.parse(value) : value; } catch { rows = []; }
    return (Array.isArray(rows) ? rows : []).slice(0, 8).map(row => ({
      code: /^MENTOR_[A-Z0-9_]{1,75}$/.test(String(row?.code || '')) ? row.code : 'OTHER_FAILURE',
      stage: /^(initial|repair|validation|provider)$/.test(String(row?.stage || '')) ? row.stage : 'unknown',
    }));
  };
  return { schema: 'mel.active-mission-diagnostics/v1', diagnostic_only: true,
    jobs: (Array.isArray(rows) ? rows : []).slice(0, 10).map(row => ({
      roadmap_id: /^(?:ROADMAP-PROOF-)?(?:GEN2|MEL)-[A-Z0-9-]{1,70}$/.test(String(row.roadmap_id || '')) ? row.roadmap_id : null,
      ...Object.fromEntries(['status','work_mode','deferral_code','teacher_status','bridge_status','proposal_status','package_status'].map(key => [key, token(row[key])])),
      mentor_failures: failures(row.mentor_failures),
      teacher_last_retry:['TERMINAL_FAILURE','INVALID_VERDICT','NOT_SUBMITTED'].includes(row.teacher_last_retry)
        ? row.teacher_last_retry : null,
      code_output_shape:codeShapes.has(row.code_output_shape)?row.code_output_shape:null,
      code_output_format:codeFormats.has(row.code_output_format)?row.code_output_format:null,
      ...Object.fromEntries(['plan_command_1','plan_command_2'].map(key=>[key,
        row.status==='TEACHER_APPROVED'&&['RUNNING','COMPLETED','FAILED','BLOCKED'].includes(row.plan_status)&&
          observedPlanStates.has(row[key])?row[key]:null])),
      ...Object.fromEntries(['plan_shape_1','plan_shape_2'].map(key=>[key,
        row.status==='TEACHER_APPROVED'&&row.plan_status==='COMPLETED'&&shapes.has(row[key])?row[key]:null])),
      ...Object.fromEntries(Object.entries(lastFailureLabels).map(([key,allowed])=>
        [key,allowed.includes(row[key])?row[key]:null])),
      ...Object.fromEntries(['plan_retry','code_retry'].map(key=>[key,
        Number.isSafeInteger(row[key])&&row[key]>=1&&row[key]<=MAX_AUTONOMOUS_REPAIR_ATTEMPTS?row[key]:null])),
      plan_version: [5,6,7].includes(row.plan_version)?row.plan_version:null,
      ...Object.fromEntries(['plan_status','plan_first','plan_second'].map(key => [key,
        ['PENDING','RUNNING','COMPLETED','BLOCKED','FAILED'].includes(row[key])?row[key]:null])),
      ...Object.fromEntries(['plan_events','teacher_receipts','plan_archives','plan_receipts'].map(key =>
        [key,count(row[key])!==null&&row[key]<=100?row[key]:null])),
      // Never echo fields supplied by a row. SQL NULL and malformed flags stay unknown.
      checkpoint_checks:row.status==='TEACHER_APPROVED' && row.plan_status==='RUNNING' ?
        Object.fromEntries(Object.keys(planChecks).map(key=>{
          const value=row['check_'+key];
          return [key,value===1?true:value===0?false:null];
        })) : null,
      journal_present:row.journal_present===1,plan_matches_target:row.plan_matches_target===1?true:row.plan_matches_target===0?false:null,
      phase: /^[a-z_]{1,30}$/.test(String(row.phase || '')) ? row.phase : null,
      ...Object.fromEntries(['attempts','max_attempts','retry_after','queue_round'].map(key => [key, count(row[key])])),
      ...Object.fromEntries(['exhausted','context_present','context_matches','admission_rotatable','passive_queue'].map(key => [key, row[key] === 1])),
    })) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const raw = JSON.parse(readFileSync(0, 'utf8'));
  const result = Array.isArray(raw) ? raw[0] : raw;
  if (result?.success !== true || !Array.isArray(result.results)) throw Error('ACTIVE_MISSION_READ_UNPROVEN');
  process.stdout.write(JSON.stringify(sanitizeActiveMissions(result.results), null, 2) + '\n');
}

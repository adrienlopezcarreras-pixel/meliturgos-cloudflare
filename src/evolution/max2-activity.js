import {authorizedPackage} from './max2-candidate-qualification.js';
import {readCoreSupervision} from '../diagnostics/core-supervision.js';
import {getAutonomyControl} from './autonomy-control.js';
import {currentMax2Decision,currentTeacherDecision,max2Decision} from './max2-coordination.js';
import { max2ResourceNotice } from './max2-chat-diagnostic.js';
// Shared owner API and chat projection. Reads cannot grant, claim or retry
// work. A queued command, saved plan or prepared package is not delivery.
import {buildAutonomyActivity} from './autonomy-activity.js';
import {D1DevJobRepository} from '../dev/d1-dev-job-repository.js';
import {readMax2OwnerCutover} from './max2-owner-cutover.js';
import {readMax2LocalAdmission} from './max2-local-only-policy.js';

const diagnostics=new Map([
 ['MAX2_INCIDENT_PLAN_FORMAT_AND_LENGTH',max2Decision('MAX2_INCIDENT_PLAN_FORMAT_AND_LENGTH').message],
 ['MAX2_INCIDENT_PLAN_FORMAT_AND_EMPTY',max2Decision('MAX2_INCIDENT_PLAN_FORMAT_AND_EMPTY').message],
 ['MAX2_INCIDENT_PLAN_FORMAT',max2Decision('MAX2_INCIDENT_PLAN_FORMAT').message],
 ['MAX2_INCIDENT_PLAN_PATH',max2Decision('MAX2_INCIDENT_PLAN_PATH').message],
 ['MAX2_INCIDENT_PLAN_DECISION',max2Decision('MAX2_INCIDENT_PLAN_DECISION').message],
 ['MAX2_INCIDENT_PLAN_LENGTH','Un champ du plan dépasse 48 caractères. Je garde la réponse et demande des expressions courtes pour la prochaine revue.'],
 ['MAX2_INCIDENT_PLAN_EMPTY','Une réponse laisse un champ obligatoire vide. Je garde le reçu. La prochaine revue doit préciser les six éléments de la correction.'],
 ['MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY','Les plans contiennent un champ trop long et un champ vide. Je conserve les deux reçus. La prochaine revue demandera six expressions de deux mots.'],
 ['MAX2_INCIDENT_PLAN_DECISION_AND_TEMPLATE',max2Decision('MAX2_INCIDENT_PLAN_DECISION_AND_TEMPLATE').message],
 ['MAX2_INCIDENT_PLAN_TEMPLATE',max2Decision('MAX2_INCIDENT_PLAN_TEMPLATE').message],
 ['MAX2_INCIDENT_PLAN_CONTENT',max2Decision('MAX2_INCIDENT_PLAN_CONTENT').message],
 ['MAX2_INCIDENT_PLAN_CONTEXT',max2Decision('MAX2_INCIDENT_PLAN_CONTEXT').message],
 ['MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE','Lecture du fichier cible incomplète. Je dois relire ce fichier sur la version candidate avant la revue de Teacher.'],
 ['MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE','Le PC ne déclare pas le format de plan demandé. Teacher doit valider une nouvelle demande compatible.'],
 ['MAX2_ROADMAP_PLAN_FORMAT',max2Decision('MAX2_ROADMAP_PLAN_FORMAT').message],
 ['MAX2_ROADMAP_PLAN_FIELDS',max2Decision('MAX2_ROADMAP_PLAN_FIELDS').message],
 ['MAX2_ROADMAP_PLAN_CONTENT',max2Decision('MAX2_ROADMAP_PLAN_CONTENT').message],
 ['MAX2_ROADMAP_PLAN_CONTEXT',max2Decision('MAX2_ROADMAP_PLAN_CONTEXT').message],
 ['MAX2_ROADMAP_PLAN_SCOPE',max2Decision('MAX2_ROADMAP_PLAN_SCOPE').message],
 ['MAX2_PLANNING_QUALITY_NOT_PROVEN','Aucun plan local ne satisfait les critères de la mission. Les réponses sont conservées pour vérification.'],
 ['MAX2_PARKED_TEACHER_REINSPECTION_QUEUED',max2Decision('MAX2_PARKED_TEACHER_REINSPECTION_QUEUED').message],
 ['MAX2_LOCAL_INFERENCE_ISOLATED',max2Decision('MAX2_LOCAL_INFERENCE_ISOLATED').message],
 ['MAX2_LOCAL_INFERENCE_REPLAY_BLOCKED',max2Decision('MAX2_LOCAL_INFERENCE_REPLAY_BLOCKED').message],
 ['MAX2_LOCAL_CLAIM_OVERDUE',max2Decision('MAX2_LOCAL_CLAIM_OVERDUE').message],
 ['MAX2_CONTENTION_RETRY_EXHAUSTED',max2Decision('MAX2_CONTENTION_RETRY_EXHAUSTED').message],
 ['MAX2_LOCAL_RECEIPT_SLOT_PENDING',max2Decision('MAX2_LOCAL_RECEIPT_SLOT_PENDING').message],
 ['MAX2_LOCAL_RECEIPT_SLOT_RECONCILED',max2Decision('MAX2_LOCAL_RECEIPT_SLOT_RECONCILED').message],
 ['MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED',max2Decision('MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED').message],
 ['MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','Le reçu Teacher ne permet pas de poursuivre avec le mandat actuel. Une nouvelle inspection ou la vérification du reçu est nécessaire.'],
 ['MAX2_LOCAL_PLAN_EXPIRED_BEFORE_CLAIM',max2Decision('MAX2_LOCAL_PLAN_EXPIRED_BEFORE_CLAIM').message],
 ['MAX2_LOCAL_PLAN_DEADLINE_COOLDOWN',max2Decision('MAX2_LOCAL_PLAN_DEADLINE_COOLDOWN').message],
 ['MAX2_LOCAL_PLAN_CPU_COOLDOWN',max2Decision('MAX2_LOCAL_PLAN_CPU_COOLDOWN').message],
 ['MAX2_LOCAL_PLAN_RESULT_INCOMPLETE',max2Decision('MAX2_LOCAL_PLAN_RESULT_INCOMPLETE').message],
 ['MAX2_LOCAL_AUTHORITY_CHECK_UNAVAILABLE',max2Decision('MAX2_LOCAL_AUTHORITY_CHECK_UNAVAILABLE').message],
 ['MAX2_LOCAL_TERMINAL_FAILURE','La commande locale a échoué. MAX2 conserve le reçu et bloque toute répétition automatique de la commande.'],
 ['MAX2_LOCAL_TEACHER_DEVICE_MISMATCH','Teacher attend le PC autorisé. Vérifie son association.'],
 ['MAX2_REVIEW_DEVICE_CHANGED','Le PC connecté ne correspond pas au PC autorisé. Vérifie son association.'],
 ['MAX2_ONE_CLICK_POLICY_UNAVAILABLE','Vérifie le PC et les modèles locaux configurés pour MAX2.'],
 ['MENTOR_CODE_SYNTAX_INVALID','Le code proposé est invalide. Une correction de syntaxe est nécessaire.'],
 ['MENTOR_UNINSPECTED_EDIT','Le texte à remplacer ne correspond pas aux lignes approuvées.'],
 ['MENTOR_ADDITIVE_TEST_REQUIRED','La proposition ne contient aucune nouvelle assertion recevable.'],
 ['MENTOR_IMPLEMENTATION_REQUIRED','La proposition ne modifie pas le code.'],
 ['MENTOR_TEST_REQUIRED','Le test de régression manque.'],
 ['MENTOR_JSON_INVALID','Le codeur a renvoyé une réponse incomplète ou illisible.'],
 ['MAX2_MENTOR_EXACT_EDITS_REQUIRED','Le codeur doit fournir une modification précise et un test.'],
 ['MAX2_PROOF_SCOPE_INVALID',max2Decision('MAX2_PROOF_SCOPE_INVALID').message],
 ['MAX2_PROOF_EDITS_INVALID',max2Decision('MAX2_PROOF_EDITS_INVALID').message],
 ['MAX2_PROOF_TEMPLATE_COPIED',max2Decision('MAX2_PROOF_TEMPLATE_COPIED').message],
 ['MAX2_LOCAL_MENTOR_CONTEXT_TOO_LARGE','Le contexte du codeur est trop long. Une mission plus petite doit être revue.'],
 ['MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE','La planification dépasse la capacité locale. Réduire le périmètre à revoir.'],
 ['MAX2_LOCAL_FOCUS_EXCERPT_MISMATCH','Le fichier a changé depuis sa revue. Une nouvelle inspection est nécessaire.'],
 ['MAX2_REPAIR_REAUTHORIZATION_REQUIRED','La réparation nécessite une nouvelle revue et une autorisation du propriétaire.'],
 ['MAX2_LOCAL_PUBLICATION_DISABLED','La préparation locale du paquet est désactivée sur cette version.'],
 ['MAX2_LOCAL_PACKAGE_HEAD_UNCONFIRMED',max2Decision('MAX2_LOCAL_PACKAGE_HEAD_UNCONFIRMED').message],
 ['MAX2_LOCAL_PUBLICATION_PROOF_INVALID',max2Decision('MAX2_LOCAL_PUBLICATION_PROOF_INVALID').message],
 ['MAX2_LOCAL_BRIDGE_VALIDATION_PENDING',max2Decision('MAX2_LOCAL_BRIDGE_VALIDATION_PENDING').message],
 ['MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED','Le paquet attend une qualification indépendante sur le poste réel.'],
 ['MAX2_LOCAL_TEACHER_COMPUTE_WAIT','Teacher attend des ressources sur le PC.'],
 ['MAX2_LOCAL_COMMAND_COMPUTE_WAIT','Le modèle local attend des ressources sur le PC.']
]);
const stage=(phase,message,blocked=false)=>({phase,message,blocked});

export function localMissionStage({activity,job,raw,access,now}){
 if(!job||job.queue_state!=='ACTIVE'||job.requested_by!=='mel-autonomy'||
    activity.control?.paused!==false||!['TEACHER_APPROVED','PLANNING','COUNCIL_COMPLETE','WAITING_TEACHER','REPAIR_REQUIRED'].includes(job.status))return null;
 if(!raw||raw.id!==job.id||raw.updated_at!==job.updated_at||raw.status!==job.status)
  return stage('REFRESH','État en cours de vérification. Attente de la prochaine lecture.');
 if(raw.optional_context?.work_mode==='VERIFY_RUNTIME')return null;
 const r=raw.result_json||{},w=activity.watchdog||{};
 const tick=Date.parse(w.last_tick_at);
 const current=w.last_job_id===job.id&&w.last_job_status===job.status&&Number.isFinite(tick)&&
    tick>=job.updated_at&&tick>=Number(activity.control.updated_at||0)&&tick<=now&&now-tick<=900000;
 if(current&&job.status==='TEACHER_APPROVED'&&
    ['MAX2_LOCAL_APPROVED_RELEASE_PENDING','MAX2_LOCAL_APPROVED_HEAD_UNCONFIRMED'].includes(w.last_block_reason))
  return stage('TEACHER',max2Decision(w.last_block_reason).message);
 if(current && w.last_block_reason==='TEACHER_APPROVAL_CANDIDATE_SHA_STALE')
  return stage('BLOCKED',max2Decision(w.last_block_reason).message,true);
 if(current&&diagnostics.has(w.last_block_reason))
  return stage('BLOCKED',diagnostics.get(w.last_block_reason),true);
 if(job.status==='REPAIR_REQUIRED')return stage('REPAIR',diagnostics.get('MAX2_REPAIR_REAUTHORIZATION_REQUIRED'),true);
 if(current&&job.status==='WAITING_TEACHER'){
  const decision=max2Decision(w.last_block_reason);
  if(decision)return stage(decision.blocked?'BLOCKED':'TEACHER',decision.message,decision.blocked);
 }
 if(job.status==='WAITING_TEACHER')return stage('TEACHER','En attente de la revue Teacher du plan local.');
 if(job.status!=='TEACHER_APPROVED')return stage('INSPECTION','Préparation des fichiers et des critères à examiner par Teacher.');
 if(r.implementation_proposal?.status==='VERIFY_EXISTING'||r.verify_existing?.status)return null;
 if(job.pipeline?.some(s=>s.key==='package'&&s.done===true)){
  if(r.bridge_preparation?.max2_receipt_proof&&r.implementation_proposal?.max2_receipt_proof?.executionPolicy==='LOCAL_ONLY')
   return stage('PACKAGE','Paquet préparé. Son application reste soumise à la qualification indépendante du poste et à l’autorisation du propriétaire.',true);
  return null;
 }
 if(!access?.allowed){
  if(access?.code==='MAX2_OWNER_CUTOVER_EXPIRED_OR_REVOKED')return stage('GRANT',access.expiredOnly?'La fenêtre de calcul est terminée. Le prochain cycle vérifiera la possibilité de reprendre cette mission.':'La liaison de la mission a expiré ou a été révoquée. Le dernier reçu reste conservé.',true);
  if(access?.code==='MAX2_OWNER_CUTOVER_REQUIRED')return stage('GRANT','Teacher a validé le plan. Il reste à rattacher sa revue à la version et au poste actifs.',true);
  return stage('REFRESH','Le dernier état de la mission est indisponible.');
 }
 const grant=access.grant;
 if(grant?.executionPolicy!=='LOCAL_ONLY')return null;
 if(!grant.localPublication){
  const dag=r.work_dag,a=dag?.max2_authority,records=r.max2_local_journal;
  const onePlan=job.result_json?.teacher_bridge?.request?.spec?.local_planning_prompt_version===8;
  const planCount=onePlan?1:2;
  const bound=dag?.job_id===job.id&&dag.candidate_sha===grant.candidateSha&&dag.max2_execution_policy==='LOCAL_ONLY'&&
   a?.schema==='mel.max2.dag-authority/v1'&&a.executionPolicy==='LOCAL_ONLY'&&a.jobId===job.id&&
   a.candidateSha===grant.candidateSha&&a.teacherRequestId===grant.teacherRequestId&&
   a.workerSha===grant.workerSha&&a.ownerControlVersion===grant.ownerControlVersion&&
   Array.isArray(dag.nodes)&&dag.nodes.length===planCount&&dag.nodes.every((n,i)=>n?.id==='max2-plan-'+(i+1)&&
   n.payload?.phase==='PLAN'&&n.payload.policy==='LOCAL_ONLY')&&Array.isArray(records)&&records.length<=planCount&&
   new Set(records.map(v=>v?.operationId)).size===records.length;
  if(bound){
   const count=dag.nodes.filter(n=>n.status==='COMPLETED'&&Array.isArray(n.artifacts)&&n.artifacts.length===1&&
    /^[a-f0-9]{64}$/.test(n.result?.resultDigest||'')&&n.result.resultDigest===n.artifacts[0]?.resultDigest&&
    n.artifacts[0]?.type==='MAX2_RECEIPT'&&n.artifacts[0].lane==='LOCAL_ONLY'&&
    records.some(v=>v?.nodeId===n.id&&v.operationId&&v.operationId===n.artifacts[0].receiptId)).length;
   if(count===planCount&&current&&w.last_block_reason==='MAX2_LOCAL_PLANNING_ONLY_COMPLETE')
    return stage('EVIDENCE','Planification terminée · '+count+'/'+planCount+' réponse vérifiée. La préparation du code attend la liaison du paquet à cette mission.',true);
   return stage('EVIDENCE','Planification locale · '+count+'/'+planCount+' réponse enregistrée. '+
    (count===planCount?'La réponse doit être contrôlée avant le passage au codeur.':'Le codeur attend sa réponse unique.'),count===planCount);
  }
  return stage('EVIDENCE','Planification locale. La préparation du code reste à vérifier sur cette version.');
 }
 if(!activity.max2.package_enabled)return stage('CONFIGURATION',diagnostics.get('MAX2_LOCAL_PUBLICATION_DISABLED'),true);
 const plan=r.implementation_proposal;
 if(plan?.status!=='READY'||plan.teacher_request_id!==grant.teacherRequestId||
    plan.candidate_sha!==grant.candidateSha||plan.max2_receipt_proof?.executionPolicy!=='LOCAL_ONLY')
  return stage('PLANNING',r.teacher_bridge?.request?.spec?.local_planning_prompt_version===8
   ?'Planification locale. La réponse unique doit être contrôlée.'
   :'Planification locale. Les deux réponses indépendantes doivent être contrôlées.');
 const intent=r.max2_implementation_intent;
  const implementationDiagnostic=r.implementation_planning_diagnostic;
  if(implementationDiagnostic?.status==='NOT_READY'){
   const receipt=implementationDiagnostic.receipt;
   const detail=receipt?.errorCode?` Reçu terminal: ${receipt.errorCode}.`:
    ` Diagnostic: ${implementationDiagnostic.code||'INCONNU'}.`;
   return stage('CODE_FAILED','Le codeur a échoué.'+detail+' Analyse et reprise à adapter.',true);
  }
  const consultation=r.max2_consultation_state;
  if(consultation){
   if(consultation.status==='SENT')return stage('CONSULTATION','Question externe envoyée à ChatGPT · réponse en attente de vérification locale.',false);
   if(consultation.status==='PENDING')return stage('CONSULTATION','Échec du codeur diagnostiqué · question ChatGPT en attente de pilotage Windows.',true);
  }
 if(intent?.executionPolicy!=='LOCAL_ONLY'||intent.nodeId!=='max2-implement-1')
  return stage('PLAN','Plan enregistré. Vérification du paquet existant ou préparation du travail du codeur.');
 const logged=Array.isArray(r.max2_local_journal)&&r.max2_local_journal.some(row=>
   row?.nodeId===intent.nodeId&&row.operationId===intent.receiptId&&typeof row.commandId==='string'&&row.commandId);
 return logged?stage('RECEIPT','Commande du codeur enregistrée. La réponse et la régression restent à vérifier.'):
  stage('INTENT','Demande de code préparée. Son envoi reste à confirmer.');
}

// Chat and Activity read the same admission decision. No device identifier,
// raw telemetry, free-form reason or command is part of the chat projection.
function pcObservation({ok,code,detail,profile}){
 if(ok===true)return ['light','balanced','performance'].includes(profile)?{kind:'PROFILE',profile}:null;
 if(ok!==false)return null;
 if(code==='LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE'&&detail==='OWNER_PROFILE_NOT_LIGHT')
  return {kind:'PROFILE_UPDATE'};
 if(['COMPUTE_TELEMETRY_STALE','COMPUTE_TELEMETRY_MISSING','COMPUTE_TELEMETRY_INVALID'].includes(code))
  return {kind:'MEASURE_AGAIN'};
 if(['COMPUTE_BUSY','MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED'].includes(code))return {kind:code};
 if(!detail)return null;
 const {cpu_percent,threshold_percent,free_ram_mb,required_ram_mb}=detail;
 const reading=code==='PC_CPU_BUSY'?{kind:code,cpu_percent,threshold_percent}:
  code==='INSUFFICIENT_FREE_RAM'?{kind:code,free_ram_mb,required_ram_mb}:null;
 if(max2ResourceNotice(reading))return reading;
 return null;
}

export async function buildExecutionActivity(env,options={}){
 const now=options.now??Date.now();
 const [activity,supervision]=await Promise.all([buildAutonomyActivity(env,{...options,now}),readCoreSupervision(env?.DB,now,env?.MEL_DEPLOYED_GIT_SHA)]);
 if(supervision)activity.supervision=supervision;
 if(env?.MEL_AUTONOMY_ENGINE!=='MAX2_ONLY')return activity;
 const job=activity.jobs.find(j=>j.queue_state==='ACTIVE'&&j.requested_by==='mel-autonomy');
 const repo=options.repository||new D1DevJobRepository(env.DB);
 const recent=!job&&['MAX2_LOCAL_TEACHER_REJECTED','MAX2_LOCAL_TEACHER_REVISION_REQUIRED'].includes(activity.watchdog?.last_block_reason)&&
  activity.jobs.find(row=>row.id===activity.watchdog.last_job_id&&row.requested_by==='mel-autonomy'&&['FAILED','QUEUED'].includes(row.status));
 const observed=job||recent;
 const [pc,raw,control]=await Promise.all([
  readMax2LocalAdmission(env),
  observed&&typeof repo.get==='function'?Promise.resolve().then(()=>repo.get(observed.id)).catch(()=>null):null,
  recent?getAutonomyControl(env.DB).catch(()=>null):null
 ]);
 const access=job&&raw?.status==='TEACHER_APPROVED'&&!activity.control?.paused?
  await readMax2OwnerCutover(env.DB,raw,{now,required:true}):null;
 const ready=pc.ok===true;
 const observedPc=pcObservation(pc);
 const notice=max2ResourceNotice(observedPc);
 activity.execution_policy={required_path:'LOCAL_ONLY',companion:'required',companion_tasks:ready?'active':'waiting',
  companion_proofs:ready?'available':'unconfirmed',blocks_progress:!ready};
 activity.pc_executor={...activity.pc_executor,required:true,role:'local_inference',
  local_coder:ready,local_coder_reason:ready?null:pc.code,
  ...(notice?{max2_resource_notice:notice}:{}),
  ...(ready?{max2_profile:pc.profile}:observedPc?.kind==='PROFILE_UPDATE'?{max2_profile_update:true}:{}),
  proofs:ready?'available':'unconfirmed'};
 activity.max2={local_ready:ready,executor_online:activity.pc_executor.online,...(observedPc?{local_observation:observedPc}:{}),
  package_enabled:env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED==='true'||
  Boolean(access?.allowed&&raw&&await authorizedPackage(env,access,raw,now)),
  runtime_enabled:env.MEL_MAX2_RUNTIME_ENABLED==='true'&&env.MEL_MAX2_LOCAL_RUNTIME_ENABLED==='true'};
 if(recent&&control&&control.updated_at===activity.control?.updated_at&&raw?.id===recent.id&&
    raw.status===recent.status&&raw.updated_at===recent.updated_at){
  const review=currentTeacherDecision(raw,control,activity.watchdog,now);
  if(review)activity.max2.teacher_decision=review;
 }
 const decision=currentMax2Decision(job,activity.control,activity.watchdog,now);
 if(decision&&raw?.id===job.id&&raw.status===job.status&&raw.updated_at===job.updated_at) activity.coordination=decision;
 const detail=localMissionStage({activity,job,raw,access,now});
 if(detail){
  job.max2_stage=detail.phase;
  job.max2_blocked=detail.blocked;
  job.status_text=detail.message;
  if(detail.blocked)job.pipeline=job.pipeline.map(s=>s.state==='current'?{...s,state:'blocked'}:s);
 }
 return activity;
}

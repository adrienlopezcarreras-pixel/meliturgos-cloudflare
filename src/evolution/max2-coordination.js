// CORE's interpretation of MAX2 receipts. No decision here can authorize a
// model, a second submission, a publication or a change to the owner latch.
const rules = new Map();
function rule(decision, blocked, message, ...codes) {
  for (const code of codes) rules.set(code, {decision, blocked, message, replay:false});
}
rule('KEEP_RECEIPT', true, 'La commande a échoué. Je conserve son reçu et je bloque le renvoi. Une nouvelle tentative exige une revue et un mandat valides.',
  'MAX2_LOCAL_TERMINAL_FAILURE');
rule('CHECK_TEACHER', true, 'Je dois vérifier le reçu Teacher avec la version et le mandat en cours avant de poursuivre.',
  'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED');
rule('PLAN_ONLY', true, 'Le mandat se termine au plan. La préparation de code reste désactivée.',
  'MAX2_LOCAL_PLANNING_ONLY_COMPLETE', 'MAX2_LOCAL_PUBLICATION_DISABLED');
rule('RECONCILE', true, 'Résultat non vérifié. Je conserve la réservation et je dois rapprocher la commande de son reçu avant toute suite.',
  'MAX2_LOCAL_OUTCOME_UNKNOWN', 'MAX2_LOCAL_RESULT_UNVERIFIED', 'MAX2_LOCAL_FAILED_WITHOUT_RECORDED_CLAIM');
rule('WAIT_FOR_PC', false, 'J’attends les ressources du PC. Le prochain cycle vérifiera à nouveau leur disponibilité.',
  'MAX2_LOCAL_TEACHER_COMPUTE_WAIT', 'MAX2_LOCAL_COMMAND_COMPUTE_WAIT');
rule('FOLLOW_COMMAND', false, 'Commande enregistrée. Je vérifie son état au prochain cycle sans la renvoyer.',
  'MAX2_LOCAL_PENDING_CLAIM','MAX2_LOCAL_COMMAND_IN_PROGRESS');
rule('REVIEW', true, 'La proposition nécessite une nouvelle revue. Aucun paquet ne peut être livré sur cette réponse.',
  'MAX2_PLANNING_QUALITY_NOT_PROVEN', 'MAX2_REPAIR_REAUTHORIZATION_REQUIRED',
  'MENTOR_CODE_SYNTAX_INVALID','MENTOR_UNINSPECTED_EDIT','MENTOR_TEST_REQUIRED','MENTOR_JSON_INVALID');
export function max2Decision(code) {
  const row = rules.get(code);
  return row ? {...row} : null;
}
rule('REINSPECT', true, 'Le code a changé depuis la validation de Teacher. Je bloque l’ancien plan. Il faut relire la version courante avant de produire du code.',
  'TEACHER_APPROVAL_CANDIDATE_SHA_STALE');
rule('REQUIRE_EVIDENCE', true, 'La preuve audio est incomplète. Il faut associer une synthèse locale et sa transcription vérifiée avant de valider cet objectif.',
  'VOICE_PROOF_PAIR_REQUIRED');

// Only internal software outcomes, never a user's text or a missing resource.
// A changed SHA calls for inspection, a missing WAV calls for evidence.
// Neither is a reason to write source code or replay a local command.
export function max2RepairDetail(code) {
  switch (code) {
    case 'MAX2_LOCAL_TERMINAL_FAILURE':
      return 'Vérifier le reçu de la commande locale et le contrat de réponse du modèle. Reproduire en isolation, corriger si le défaut est logiciel et tester sans rejouer la commande.';
    case 'MAX2_PLANNING_QUALITY_NOT_PROVEN':
      return 'Reproduire le rejet des plans locaux. Vérifier le format et les critères du plan sans assouplir la validation.';
    case 'MENTOR_JSON_INVALID':
      return 'Contrôler la fin de sortie et le schéma du codeur. Tester les réponses tronquées et les réponses complètes.';
    default:return null;
  }
}

function roadmapLabel(job) {
  const id=job?.roadmap_id || job?.optional_context?.roadmap_id;
  return typeof id==='string' && /^(?:ROADMAP-PROOF-)?(?:GEN2|MEL)-[A-Z0-9-]{1,44}$/.test(id)?id:null;
}
const title = id => id ? 'MAX2 · '+id : 'MAX2';
export function currentMax2Decision(job, control, watchdog, now) {
  const tick=Date.parse(watchdog?.last_tick_at);
  if(!job?.id || !watchdog || control?.paused!==false || control.max_autonomy!==true ||
    job.requested_by!=='mel-autonomy'||job.id!==watchdog.last_job_id||job.status!==watchdog.last_job_status||
    !Number.isSafeInteger(job.updated_at)||!(tick>=job.updated_at && tick>=Number(control.updated_at||0)&&tick<=now&&now-tick<=900000)) return null;
  return max2Decision(watchdog.last_block_reason);
}

// Authenticated owner surfaces only. Use fixed descriptions and timestamps,
// never render a database error, model text, job prompt or command identifier.
export function coreMessages({control,watchdog,active,jobs=[],supervision,now=Date.now()}) {
  const messages=[];
  const decision=currentMax2Decision(active,control,watchdog,now);
  if(decision?.blocked) {
    const at=Date.parse(watchdog.last_tick_at);
    const recorded=watchdog.coordination?.repair_recorded===true && max2RepairDetail(watchdog.last_block_reason);
    messages.push({key:decision.decision+'-'+active.updated_at,at,title:title(roadmapLabel(active)),
      text:decision.message+(recorded?' J’ai inscrit le diagnostic au registre des corrections. La mise en file et le résultat restent à vérifier.':'')});
  }
  const failed=new Map();
  for(const job of jobs){
    const id=roadmapLabel(job);
    if(!id||!job.id||job.requested_by!=='mel-autonomy'||!Number.isSafeInteger(job.updated_at)||
        job.updated_at>now||now-job.updated_at>86400000)continue;
    if(!failed.has(id))failed.set(id,{attempts:new Set(),latest:0,verified:0,voice:false});
    const g=failed.get(id);
    if(job.status==='COMPLETED')g.verified=Math.max(g.verified,job.updated_at);
    if(job.status!=='FAILED')continue;
    g.attempts.add(job.id);
    if(job.updated_at>=g.latest){
      g.latest=job.updated_at;
      g.voice=id==='GEN2-22' && (job.error==='VOICE_PROOF_PAIR_REQUIRED'||job.result_json?.runtime_recertification?.code==='VOICE_PROOF_PAIR_REQUIRED');
    }
  }
  for(const [id,g] of failed){
    if(g.attempts.size<3 || g.verified>=g.latest)continue;
    messages.push({key:'repeat-'+id+'-'+g.latest,at:g.latest,title:title(id),
      text:g.attempts.size+' tentatives en échec sur 24 h. '+(g.voice?max2Decision('VOICE_PROOF_PAIR_REQUIRED').message:
      'Je propose de vérifier le premier échec reproductible et de tester sa correction avant une nouvelle tentative.')});
  }
  for(const [lane,cycle] of Object.entries(supervision?.cycles||{})){
    if(cycle.status==='STALE'&&lane==='minute')
      messages.push({key:'stale-'+cycle.at,at:cycle.at,title:'Surveillance interrompue',text:'Le dernier cycle remonte à plus de trois minutes. Je dois vérifier le heartbeat avant de confirmer la santé de MEL.'});
    if(cycle.status!=='OBSERVED')continue;
    const broken=cycle.modules.filter(m=>m.status==='FAILED').map(m=>m.label);
    if(broken.length)messages.push({key:'modules-'+lane+'-'+broken.join('-')+'-'+Math.floor(cycle.at/3600000),at:cycle.at,title:'Incident sur '+broken.join(', '),
      text:'Le cycle a signalé un échec. Je propose de contrôler le prochain résultat et de traiter la cause dans la file de correction.'});
    const tools=cycle.tools;
    if(tools?.failed)messages.push({key:'tools-'+tools.affected.join('-')+'-'+Math.floor(cycle.at/3600000),at:cycle.at,title:'Échec d’outil',
      text:tools.failed+' appels en échec'+(tools.affected.length?' dans '+tools.affected.join(', '):'')+'. Je propose de vérifier les reçus avant tout nouvel envoi.'});
  }
  return messages.slice(0,6);
}

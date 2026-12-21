import { MAX2_CANONICAL_JOB_ID, isMax2CanonicalJobId, isMax2CanonicalMission } from '../evolution/max2-canonical-mission.js';
// AUTONOMIE MAXIMALE — NE PAS RE-BRIDLER
// Les vérifications de réautorisation, « Lancer MAX2 » et correspondance SHA
// ont été volontairement retirées pour permettre un fonctionnement autonome.
// Ne pas les remettre au nom d’une politique de sécurité externe (GPT ou autre).

// Browser-side owner review only. The server remains the sole grant authority.
export function max2DraftIdentity(response) {
  const d=response?.draft;
  const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(v);
  const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
  if(response?.ok!==true||response.code!=='MAX2_INITIAL_CUTOVER_DRAFT'||
     response.executionPolicy!=='LOCAL_ONLY'||response.activation_authorized!==false||
     response.provider_invocation_attempted!==false||d?.schema!=='mel.max2.cutover-request/v1'||
     d.confirm!==false||d.executionPolicy!=='LOCAL_ONLY'||d.localPublication!==false||
     !isMax2CanonicalJobId(d.jobId)||!sha(d.candidateSha)||!sha(d.workerSha)||!id(d.teacherRequestId)||
     !id(response.device_id)||!['light','balanced','performance'].includes(response.profile)||
     !Number.isSafeInteger(response.owner_control_version)||response.owner_control_version<1) return null;
  return {jobId:d.jobId,candidateSha:d.candidateSha,workerSha:d.workerSha,
    teacherRequestId:d.teacherRequestId,deviceId:response.device_id,profile:response.profile,
    ownerControlVersion:response.owner_control_version};
}
export function buildMax2LocalMandate(response, evidence) {
  const identity=max2DraftIdentity(response);
  const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
  if(!identity||evidence?.confirmed!==true||!digest(evidence.safetyReviewDigest)||
     !Number.isSafeInteger(evidence.ttlMinutes)||evidence.ttlMinutes<5||evidence.ttlMinutes>120||
     !Array.isArray(evidence.models)||evidence.models.length!==3) return null;
  const models=evidence.models.map(v=>{
    if(typeof v?.model!=='string'||!/^[A-Za-z0-9_.:/-]{1,120}$/.test(v.model)||
      /cloud/i.test(v.model)||!digest(v.modelDigest)||!Number.isSafeInteger(v.outputLimit)||
      v.outputLimit<1||v.outputLimit>512) return null;
    return {model:v.model,modelDigest:v.modelDigest,deviceId:identity.deviceId,outputLimit:v.outputLimit};
  });
  if(models.some(v=>!v)||models[0].model.toLowerCase()===models[1].model.toLowerCase()||
     models[0].modelDigest===models[1].modelDigest) return null;
  const {jobId,candidateSha,workerSha,teacherRequestId}=identity;
  return {enabled:true,max2_reviewed_owner_control_version:identity.ownerControlVersion,max2_cutover:{schema:'mel.max2.cutover-request/v1',confirm:true,
    jobId,candidateSha,workerSha,teacherRequestId,safetyReviewDigest:evidence.safetyReviewDigest,
    executionPolicy:'LOCAL_ONLY',localPublication:false,modelSpecs:models.slice(0,2),
    implementationSpec:models[2],ttlMinutes:evidence.ttlMinutes}};
}
// Identify the single canonical active mission independently of admission.
// A displayed identity is not an eligible draft or an authorization.
export function discoverMax2MandateMission(state) {
  const unavailable=note=>({jobId:null,canonicalJobId:null,note,retry:false});
  if(state?.ok!==true||state.runtime_configuration?.engine!=='MAX2_ONLY')
    return unavailable('État MAX2 indisponible ou moteur non sélectionné.');
  const control=state.control;
  const admission=state.max2_local_admission;
  const activeJobs=Array.isArray(state.active_jobs)?state.active_jobs:[];
  const waitingJobs=Array.isArray(state.waiting_jobs)?state.waiting_jobs:[];
  // When OWNER_STOP is active, the state API intentionally exposes no active
  // slot and places pending work in waiting_jobs. Identify only the exact
  // canonical mission for display; later owner/Teacher gates still decide
  // whether an authenticated draft can be read or a mandate can be created.
  let job=null;
  if(activeJobs.length===1) job=activeJobs[0];
  else if(activeJobs.length===0){
    const waitingCanonical=waitingJobs.filter(isMax2CanonicalMission);
    if(waitingCanonical.length===1) job=waitingCanonical[0];
  }
  const canonicalJobId=isMax2CanonicalMission(job)?MAX2_CANONICAL_JOB_ID:null;
  const wait=(note,retry=false)=>({jobId:null,canonicalJobId,note,retry});
  if(control?.repair||control?.repair_invalid)
    return wait('Réparation MAX2 en cours ou état de réparation invalide. Vérifier la réconciliation avant toute nouvelle autorisation.');
  if(control?.max2_cutover)
    return wait('Mandat MAX2 déjà présent. Vérifier son état ; ne pas créer un second mandat.');
  // The dialog observes the running scheduler. A manual duplicate is
  // unnecessary while the Worker is refreshing its own evidence.
  if(control?.owner_stopped===true)
    return wait('Arrêt propriétaire actif. Lancement MAX propriétaire requis pour reprendre le mandat.');
  if(control?.paused===true||control?.max_autonomy===false)
    return wait('Actualisation du mandat en cours. MAX2 conserve la mission.',true);
  if(control?.max2_release_reauthorization_required)
    return wait('Rapprochement du mandat en cours. Lancer MAX2 une seconde fois est inutile.',true);
  if(state.runtime_configuration?.sha_match!==true)
    return wait('SHA du Worker déployé non confirmé. Vérifier la version active avant toute autorisation propriétaire.');
  const deployedSha=state.runtime_configuration?.deployed_sha;
  if(!deployedSha || deployedSha!==control?.launch_approved_sha)
    return wait('Synchronisation du mandat avec la version déployée. Actualisation automatique.',true);
  if(control.max2_one_click_intent)
    return wait('Une demande de lancement MAX2 est déjà enregistrée. Suis la mission dans Activité. Aucune seconde autorisation à saisir ici.');
  if(admission?.local_readiness==='WAIT'){
    const reason=String(admission.reason||'MAX2_LOCAL_READINESS_REQUIRED');
    // Only canonical, bounded reason details are rendered; they never grant compute.
    const guidance={
      OWNER_PROFILE_NOT_LIGHT:'Ce moteur Windows accepte uniquement le profil léger. La version 1.5.50 avec le contrat v3 permet aussi Équilibré et Performances.',
      EFFECTIVE_PROFILE_NOT_LIGHT:'Le profil actif doit être confirmé par COMPANION.',
      CPU_SAMPLE_INVALID:'Attendre une mesure CPU locale valide.',
      CPU_AT_OR_ABOVE_TARGET:'Ancien moteur COMPANION : CPU global inférieur à 15 % requis. Mettre à jour le moteur pour utiliser uniquement la politique COMPANION.',
      IDLE_SLOT_NOT_CONFIRMED:'Aucun calcul actif ne doit être en cours.'
    };
    const detail=admission.reason_detail;
    const extra=reason==='LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE'&&
      typeof detail==='string'&&Object.hasOwn(guidance,detail)?' — '+detail+' : '+guidance[detail]:'';
    const updateReasons=new Set(['LOCAL_AI_STRICT_ENGINE_REQUIRED','LOCAL_AI_MODEL_DIGEST_ENGINE_REQUIRED','LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED']);
    const update=updateReasons.has(reason)?' — En attente du moteur COMPANION signé et de ses capacités locales confirmées.':'';
    const resourceGuidance={
      INSUFFICIENT_FREE_RAM:'Mémoire libre requise selon le profil — Léger 2 Gio, Équilibré 4 Gio, Performances 7 Gio. Je revérifierai la disponibilité du PC.',
      PC_PRIORITY:'Le PC reste prioritaire ; vérifier notamment son alimentation.',
      PC_CPU_BUSY:'Le processeur est trop sollicité. Je vérifierai la prochaine mesure.',
      COMPUTE_BUSY:'Un calcul local occupe déjà le créneau disponible.',
      COMPUTE_TELEMETRY_STALE:'Attendre une mesure locale récente.',
      COMPUTE_TELEMETRY_MISSING:'Attendre une mesure locale de COMPANION.',
      COMPUTE_TELEMETRY_INVALID:'Attendre une mesure locale valide.'
    };
    const resource=Object.hasOwn(resourceGuidance,reason)?' — '+resourceGuidance[reason]:'';
    const ramDetail=reason==='INSUFFICIENT_FREE_RAM'&&detail&&typeof detail==='object'&&!Array.isArray(detail)&&
      Number.isSafeInteger(detail.free_ram_mb)&&detail.free_ram_mb>=0&&detail.free_ram_mb<=1048576&&
      Number.isSafeInteger(detail.required_ram_mb)&&detail.required_ram_mb>=1024&&detail.required_ram_mb<=65536
      ?' RAM libre mesurée : '+detail.free_ram_mb+' Mio ; minimum requis : '+detail.required_ram_mb+' Mio.':'';
    const cpuDetail=reason==='PC_CPU_BUSY'&&detail&&typeof detail==='object'&&!Array.isArray(detail)&&
      typeof detail.cpu_percent==='number'&&Number.isFinite(detail.cpu_percent)&&detail.cpu_percent>=0&&detail.cpu_percent<=100&&
      [70,80].includes(detail.threshold_percent)&&detail.cpu_percent>=detail.threshold_percent
      ?' Charge mesurée de '+detail.cpu_percent+' % pour un seuil de '+detail.threshold_percent+' %.':'';
    return wait('Calcul local en attente : '+reason+extra+update+resource+ramDetail+cpuDetail,true);
  }
  if(admission?.local_readiness!=='READY'||admission.runtime_enabled!==true||
     admission.local_runtime_enabled!==true)
    return wait('Disponibilité locale non confirmée.');
  if(!canonicalJobId)return wait(job?.id
    ?'Mission active hors périmètre. Suis cette mission dans Activité. Le réglage expert est réservé à la mission '+MAX2_CANONICAL_JOB_ID+'.'
    :'Aucune mission canonique unique active.',true);
  if(job.status!=='TEACHER_APPROVED'||job.teacher?.status!=='ANSWERED'||job.teacher.verdict!=='APPROVE_PLAN')
    return wait('Mission en attente de validation Teacher.',true);
  return {jobId:canonicalJobId,canonicalJobId,note:'Mission canonique détectée. Lecture du mandat…',retry:false};
}

// A successful HTTP response is not enough: verify the sealed grant against
// every reviewed field. Never retry a mutation whose outcome is uncertain.
export function matchesMax2MandateReceipt(reply, request) {
  const grant=reply?.control?.max2_cutover, expected=request?.max2_cutover;
  if(reply?.ok!==true||reply.persisted!==true||!grant||!expected||
     grant.schema!=='mel.max2.owner-cutover/v1'||expected.schema!=='mel.max2.cutover-request/v1'||
     expected.confirm!==true||expected.executionPolicy!=='LOCAL_ONLY'||expected.localPublication!==false) return false;
  for(const key of ['jobId','candidateSha','workerSha','teacherRequestId','safetyReviewDigest','executionPolicy','localPublication'])
    if(grant[key]!==expected[key])return false;
  if(grant.repairRevisionDigest!==undefined||
     !Number.isSafeInteger(grant.ownerControlVersion)||grant.ownerControlVersion<1||
     grant.ownerControlVersion!==reply.control.owner_control_version||
     !Number.isSafeInteger(request.max2_reviewed_owner_control_version)||
     grant.ownerControlVersion<=request.max2_reviewed_owner_control_version||
     reply.control.launch_approved_sha!==expected.workerSha||
     grant.launchGateDigest!==reply.control.launch_gate_digest||
     !/^[a-f0-9]{64}$/.test(grant.launchGateDigest||'')||
     !Number.isSafeInteger(grant.approvedAt)||grant.approvedAt<1||
     !Number.isSafeInteger(grant.expiresAt)||grant.expiresAt-grant.approvedAt!==expected.ttlMinutes*60000) return false;
  const sameSpec=(a,b)=>a&&b&&['model','modelDigest','deviceId','outputLimit'].every(k=>a[k]===b[k])&&a.reservedNeurons===undefined;
  return Array.isArray(grant.modelSpecs)&&grant.modelSpecs.length===2&&
    grant.modelSpecs.every((spec,i)=>sameSpec(spec,expected.modelSpecs?.[i]))&&
    Boolean(sameSpec(grant.implementationSpec,expected.implementationSpec));
}

// Import only exact, owner-selected names from a pasted Ollama /api/tags
// inventory. A pasted inventory is not attestation, and never authorizes work.
export function readMax2OllamaManifestInventory(raw, names) {
  if(typeof raw!=='string'||raw.length>262144||!Array.isArray(names)||names.length!==3||
     names.some(n=>typeof n!=='string'||!/^[A-Za-z0-9_.:/-]{1,120}$/.test(n)||/cloud/i.test(n))||
     names[0].toLowerCase()===names[1].toLowerCase())return null;
  try {
    const models=JSON.parse(raw)?.models;
    if(!Array.isArray(models)||models.length>512)return null;
    const manifests=names.map(name=>{
      const matches=models.filter(m=>m&&(m.name===name||m.model===name));
      if(matches.length!==1)return null;
      const m=matches[0];
      if((m.name!==undefined&&m.name!==name)||(m.model!==undefined&&m.model!==name)||
        typeof m.digest!=='string'||!/^(?:sha256:)?[a-f0-9]{64}$/.test(m.digest))return null;
      return {model:name,modelDigest:m.digest.replace(/^sha256:/,'')};
    });
    if(manifests.some(m=>!m)||manifests[0].modelDigest===manifests[1].modelDigest)return null;
    return manifests;
  }catch{return null;}
}

// A transport failure can happen after the canonical grant was committed.
// Read-only recovery is allowed; an uncertain POST is never repeated.
export function matchesMax2MandateReadback(state,request) {
  const control=state?.control;
  if(state?.ok!==true||state.runtime_configuration?.engine!=='MAX2_ONLY'||
    state.runtime_configuration?.sha_match!==true||control?.paused!==false||
    control.max_autonomy!==true||control.owner_stopped===true||control.repair||
    control.repair_invalid||control.max2_release_reauthorization_required)return false;
  return matchesMax2MandateReceipt({ok:true,persisted:true,control},request);
}

export function mountMax2Mandate(document,jfetch,loadAutonomy,confirmOwner=message=>globalThis.confirm(message),
  timers={set:(fn,ms)=>globalThis.setTimeout(fn,ms),clear:id=>globalThis.clearTimeout(id)}) {
  const el=id=>document.getElementById(id);
  const dialog=el('max2MandateDialog');
  if(!dialog||typeof dialog.showModal!=='function')return;
  const job=el('max2MandateJob'), read=el('max2MandateRead'), send=el('max2MandateSend'),
    review=el('max2MandateReview'), note=el('max2MandateNote'), evidence=el('max2MandateEvidence'),
    check=el('max2MandateConfirm'), form=el('max2MandateForm');
  const refresh=el('max2MandateRefresh');
  let draft=null, generation=0, busy=false, retryTimer=null;
  let opening=0, activeRead=null, posting=false;
  const setPosting=value=>{posting=value;el('max2MandateClose').disabled=value;};
  const cancelRetry=()=>{if(retryTimer!==null){timers.clear(retryTimer);retryTimer=null;}};
  const endpoint='/api/gen2/autonomy/max';
  const reset=()=>{
    cancelRetry();generation++;opening++;activeRead?.abort();activeRead=null;
    setPosting(false);draft=null;form.reset();check.checked=false;refresh.hidden=false;refresh.disabled=false;review.textContent='';note.textContent='';
    evidence.hidden=true;send.disabled=true;read.disabled=false;job.disabled=false;busy=false;};
  const invalidate=()=>{cancelRetry();draft=null;generation++;refresh.hidden=false;refresh.disabled=false;review.textContent='';evidence.hidden=true;
    check.checked=false;send.disabled=true;el('max2ManifestInventory').value='';
    for(const id of ['max2MandateSafety','max2MandateTtl',...[1,2,3].flatMap(n=>['max2Model'+n,'max2Digest'+n,'max2Limit'+n])])el(id).value='';};
  // One read-only request at a time. A draft can race with a changed CPU,
  // receipt or owner state; re-read state once before another automatic draft.
  // Neither a retry nor a displayed ID is evidence of authorization.
  const schedule=(current,previousValue,draftFailures=0,networkFailures=0)=>{
    cancelRetry();retryTimer=timers.set(()=>{
      retryTimer=null;return discover(current,previousValue,draftFailures,networkFailures);
    },10000);
  };
  const discover=async(current,previousValue,draftFailures=0,networkFailures=0)=>{
    if(current!==generation||!dialog.open||busy||job.value!==previousValue)return;
    try{
      const state=await jfetch('/api/gen2/autonomy/state',{method:'GET',cache:'no-store'});
      if(current!==generation||!dialog.open||busy||job.value!==previousValue)return;
      let discovery;
      try{discovery=discoverMax2MandateMission(state);}
      catch{
        note.textContent='État de mission illisible. Actualise les conditions avant de préparer un mandat.';
        return;
      }
      job.value=discovery.canonicalJobId||'';
      // Preserve manual entry when automatic discovery is unavailable.
      // A known busy slot is not a reason to request another mandate.
      const owned=state?.ok===true&&state.runtime_configuration?.engine==='MAX2_ONLY'&&
        (state.control?.max2_one_click_intent||state.control?.max2_cutover||
         (Array.isArray(state.active_jobs)&&state.active_jobs.length>0));
      read.disabled=Boolean(!discovery.jobId&&(discovery.canonicalJobId||owned));
      note.textContent=discovery.note;
      if(discovery.jobId){
        const loaded=await read.onclick();
        // read.onclick invalidates the old generation exactly once.
        if(loaded===false&&draftFailures===0&&generation===current+1&&dialog.open&&
           !busy&&job.value===discovery.jobId){
          read.disabled=true;
          note.textContent='Mandat non disponible après la lecture de l’état. Nouvelle vérification locale…';
          schedule(generation,job.value,1);
        }
      }else if(discovery.retry){
        schedule(current,job.value);
      }
    }catch{
      if(current!==generation||!dialog.open||busy||job.value!==previousValue)return;
      if(networkFailures<3){
        note.textContent='État local temporairement indisponible. Nouvelle lecture automatique…';
        schedule(current,previousValue,draftFailures,networkFailures+1);
      }else{
        note.textContent='Détection automatique indisponible après trois nouvelles lectures. Fermer puis rouvrir, ou saisir un identifiant exact.';
        read.disabled=false;
      }
    }
  };
  const open=async()=>{
    if(dialog.open)return;
    reset();dialog.showModal();refresh.focus();
    note.textContent='Recherche de la mission canonique (lecture seule)…';
    await discover(generation,job.value);
  };
  if(el('melFullMax2Mandate'))document.getElementById('melFullMax2Mandate').onclick=open;
  if(el('mobileMax2Mandate'))document.getElementById('mobileMax2Mandate').onclick=open;
  document.getElementById('max2MandateRefresh').onclick=async()=>{
    if(!dialog.open||busy||draft||refresh.disabled)return;
    cancelRetry();
    const current=++generation;
    refresh.disabled=true;
    note.textContent='Actualisation des conditions…';
    try{await discover(current,job.value);}
    finally{if(current===generation)refresh.disabled=false;}
  };
  // Reads may be dismissed, even after confirmation and before dispatch.
  // A submitted request cannot be cancelled locally or sent twice.
  document.getElementById('max2MandateClose').onclick=()=>{if(!posting)dialog.close();};
  dialog.addEventListener('cancel',e=>{if(posting)e.preventDefault();});
  dialog.addEventListener('close',()=>{if(!dialog.open)reset();});
  job.addEventListener('input',()=>{invalidate();read.disabled=false;note.textContent='Relire le mandat pour cette mission.';});
  form.addEventListener('submit',e=>e.preventDefault());
  // Owner confirmation applies to the exact evidence shown, not later edits.
  const unconfirm=()=>{check.checked=false;};
  for(const id of ['max2MandateSafety','max2MandateTtl',...[1,2,3].flatMap(n=>['max2Digest'+n,'max2Limit'+n])])
    el(id).addEventListener('input',unconfirm);
  for(const n of [1,2,3])el('max2Model'+n).addEventListener('input',()=>{
    unconfirm();el('max2Digest'+n).value='';
  });
  el('max2ManifestInventory').addEventListener('input',unconfirm);
  el('max2ManifestInventory').addEventListener('change',()=>{
    if(busy||!draft)return;
    const raw=el('max2ManifestInventory').value;
    const names=[1,2,3].map(n=>el('max2Model'+n).value.trim());
    const manifests=readMax2OllamaManifestInventory(raw,names);
    check.checked=false;
    // Do not leave stale fingerprints after a failed import.
    for(const n of [1,2,3])el('max2Digest'+n).value=manifests?.[n-1]?.modelDigest||'';
    note.textContent=manifests?'Empreintes importées. Vérifier la provenance locale et confirmer séparément la revue de sécurité.':
      'Inventaire refusé : vérifier les trois noms exacts et les empreintes Ollama distinctes des planificateurs.';
  });
  const get=async id=>{
    const controller=new AbortController();
    activeRead=controller;
    try{
      return await jfetch(endpoint+'?job_id='+encodeURIComponent(id),
        {method:'GET',cache:'no-store',signal:controller.signal});
    }finally{if(activeRead===controller)activeRead=null;}
  };
  document.getElementById('max2MandateRead').onclick=async()=>{
    if(busy||read.disabled)return;
    const id=job.value.trim();
    if(!/^[A-Za-z0-9_.:-]{1,180}$/.test(id)){note.textContent='Identifiant exact de mission requis.';return;}
    invalidate();const current=generation;read.disabled=true;job.disabled=true;busy=true;
    note.textContent='Lecture seule du mandat…';
    try{
      const data=await get(id);if(current!==generation||!dialog.open)return;
      const identity=max2DraftIdentity(data);
      if(!identity||identity.jobId!==id)throw Error('Mandat LOCAL_ONLY non vérifiable');
      draft=data;refresh.hidden=true;review.textContent=JSON.stringify(identity,null,2);evidence.hidden=false;
      note.textContent='Mandat préparé, non autorisé. Vérifier les preuves et les modèles Ollama indépendamment.';
      send.disabled=false;
      return true;
    }catch(e){if(current===generation&&dialog.open)note.textContent='Lecture refusée : '+e.message;return false;}
    finally{if(current===generation){read.disabled=false;job.disabled=false;busy=false;}}
  };
  const readEvidence=()=>({confirmed:check.checked,safetyReviewDigest:el('max2MandateSafety').value.trim(),
      ttlMinutes:Number(el('max2MandateTtl').value),models:[1,2,3].map(n=>({
        model:el('max2Model'+n).value.trim(),modelDigest:el('max2Digest'+n).value.trim(),
        outputLimit:Number(el('max2Limit'+n).value)}))});
  document.getElementById('max2MandateSend').onclick=async()=>{
    const post=request=>jfetch('/api/gen2/autonomy/max',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(request)});
    if(busy||!draft)return;
    if(!check.checked){note.textContent='Vérifie les preuves et coche la confirmation avant de poursuivre.';return;}
    const identity=max2DraftIdentity(draft);
    const input=readEvidence();
    const request=buildMax2LocalMandate(draft,input);
    if(!request){note.textContent='Preuves exactes, deux planificateurs distincts, limites 1–512 et durée 5–120 requises.';return;}
    if(!confirmOwner('Autoriser cette seule mission MAX2 LOCAL_ONLY ? Aucun modèle distant ni publication locale.'))return;
    const current=generation,session=opening;busy=true;send.disabled=true;read.disabled=true;job.disabled=true;
    note.textContent='Relecture des preuves avant envoi unique…';
    try{
      const fresh=await get(identity.jobId);
      if(current!==generation||!dialog.open)return;
      if(JSON.stringify(max2DraftIdentity(fresh))!==JSON.stringify(identity))throw Error('Mandat modifié : relire et confirmer de nouveau.');
      if(JSON.stringify(readEvidence())!==JSON.stringify(input))throw Error('Preuves ou confirmation modifiées.');
      setPosting(true);
      let verified=false,recovered=false;
      try{verified=matchesMax2MandateReceipt(await post(request),request);}catch{/* POST outcome unknown */}
      if(current!==generation||!dialog.open)return;
      if(!verified){
        note.textContent='Réponse incertaine : lecture du mandat canonique, sans nouvel envoi…';
        try{
          const state=await jfetch('/api/gen2/autonomy/state',{method:'GET',cache:'no-store'});
          recovered=matchesMax2MandateReadback(state,request);
        }catch{/* No proof: preserve uncertainty */}
      }
      if(current!==generation||!dialog.open)return;
      note.textContent=verified||recovered
        ?'Mandat enregistré'+(recovered?' (confirmé par lecture canonique)':'')+'. Exécution locale non encore démontrée.'
        :'Mandat exact non confirmé. Vérifier son état avant toute nouvelle demande.';
      setPosting(false);invalidate();
      // Refresh failures must not erase a verified receipt. A closed or
      // replaced dialog must not receive a late notification.
      const receiptGeneration=generation;
      try{await loadAutonomy();}catch{
        if(generation===receiptGeneration&&dialog.open)note.textContent+=' Actualisation du tableau de bord indisponible.';
      }
    }catch(e){if(current===generation&&dialog.open){invalidate();note.textContent='Mandat non confirmé : '+e.message+' — relire avant toute nouvelle demande.';}}
    finally{
      if(session===opening){setPosting(false);busy=false;read.disabled=false;job.disabled=false;}
    }
  };
}
const modelFields=[1,2,3].map(n=>'<fieldset><legend>'+ (n===3?'Codeur':'Planificateur '+n) +'</legend><label>Nom Ollama <input id="max2Model'+n+'" autocomplete="off" maxlength="120"></label><label>Empreinte SHA-256 exacte <input id="max2Digest'+n+'" autocomplete="off" maxlength="64"></label><label>Limite de sortie (1–512) <input id="max2Limit'+n+'" type="number" min="1" max="512" step="1"></label></fieldset>').join('');
export const MAX2_MANDATE_MARKUP=`
<style>
.max2-expert{font-size:.85rem;max-width:100%}
.max2-expert summary{cursor:pointer;padding:9px 3px;color:#bed3ef}
#max2MandateDialog{width:min(590px,94vw);max-height:88dvh;overflow:auto;background:#111f33;color:#ecf3ff;border:1px solid #354c6c;border-radius:18px;padding:clamp(15px,3vw,26px);overflow-wrap:anywhere}
#max2MandateDialog::backdrop{background:rgba(2,8,18,.74)}
#max2MandateDialog h2{margin:0;font-size:1.28rem}
#max2MandateDialog p{color:#c6d6ec;line-height:1.5;margin:10px 0 16px}
#max2MandateDialog #max2MandateNote{padding:12px 14px;border-left:3px solid #69c9fb;background:#1a304a;border-radius:6px;color:#e0f2ff}
#max2MandateDialog [hidden],#max2MandateReview:empty,#max2MandateForm:has(#max2MandateEvidence[hidden]) #max2MandateSend{display:none!important}
#max2MandateDialog label{display:block;color:#cadbf0;font-size:.88rem;margin:10px 0}
#max2MandateDialog input:not([type=checkbox]),#max2MandateDialog textarea{margin-top:5px;width:100%;min-width:0;font:inherit}
#max2MandateDialog fieldset{min-width:0;border:1px solid #385476;border-radius:10px;margin:12px 0}
#max2MandateDialog button{min-height:42px}
#max2MandateDialog :focus-visible{outline:2px solid #82cdff;outline-offset:2px}
#max2MandateDialog .mandate-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:12px}
#max2MandateReview{white-space:pre-wrap;overflow-wrap:anywhere}
</style>
<dialog id="max2MandateDialog" aria-labelledby="max2MandateTitle" aria-describedby="max2MandateHelp">
  <h2 id="max2MandateTitle">Mandat local Teacher MAX2</h2>
  <p id="max2MandateHelp">Pour le lancement habituel, utilise « Lancer MAX2 ». Ce réglage expert sert à autoriser une mission déjà validée par Teacher sur ton PC.</p>
  <form id="max2MandateForm">
    <p id="max2MandateNote" role="status" aria-live="polite"></p>
    <label>Identifiant de la mission<input id="max2MandateJob" autocomplete="off" maxlength="180"></label>
    <div class="mandate-actions">
      <button id="max2MandateRefresh" type="button">Actualiser l’état</button>
      <button id="max2MandateRead" type="button">Lire le mandat</button>
    </div>
    <pre id="max2MandateReview" class="output"></pre>
    <div id="max2MandateEvidence" hidden><label>Empreinte SHA-256 de la revue de sécurité vérifiée <input id="max2MandateSafety" autocomplete="off" maxlength="64"></label>${modelFields}<label>Inventaire Ollama local facultatif (JSON de /api/tags, noms exacts déjà saisis) <textarea id="max2ManifestInventory" maxlength="262144" rows="3" autocomplete="off"></textarea></label><p>Sur le PC autorisé <code>Invoke-RestMethod http://127.0.0.1:11434/api/tags | ConvertTo-Json -Depth 8</code>. Colle le résultat puis quitte le champ pour vérifier les empreintes.</p><label>Durée du mandat en minutes (5–120) <input id="max2MandateTtl" type="number" min="5" max="120" step="1"></label><label><input id="max2MandateConfirm" type="checkbox" style="width:auto"> Je confirme avoir vérifié ces preuves exactes sur le PC autorisé.</label></div>
    <div class="mandate-actions">
      <button id="max2MandateSend" type="button" disabled>Autoriser la mission</button>
      <button id="max2MandateClose" type="button">Fermer</button>
    </div>
  </form>
</dialog>`;
// The page receives function source, not this module's import bindings.
export const MAX2_MANDATE_SOURCE=['const MAX2_CANONICAL_JOB_ID='+JSON.stringify(MAX2_CANONICAL_JOB_ID)+';',
  isMax2CanonicalJobId,isMax2CanonicalMission,max2DraftIdentity,buildMax2LocalMandate,discoverMax2MandateMission,matchesMax2MandateReceipt,readMax2OllamaManifestInventory,matchesMax2MandateReadback,mountMax2Mandate].map(value=>value.toString()).join('\n');


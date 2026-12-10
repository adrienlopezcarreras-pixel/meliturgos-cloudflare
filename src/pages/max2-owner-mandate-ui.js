// Browser-side owner review only. The server remains the sole grant authority.
export function max2DraftIdentity(response) {
  const d=response?.draft;
  const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(v);
  const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
  if(response?.ok!==true||response.code!=='MAX2_INITIAL_CUTOVER_DRAFT'||
     response.executionPolicy!=='LOCAL_ONLY'||response.activation_authorized!==false||
     response.provider_invocation_attempted!==false||d?.schema!=='mel.max2.cutover-request/v1'||
     d.confirm!==false||d.executionPolicy!=='LOCAL_ONLY'||d.localPublication!==false||
     !id(d.jobId)||!sha(d.candidateSha)||!sha(d.workerSha)||!id(d.teacherRequestId)||
     !id(response.device_id)||response.profile!=='light'||
     !Number.isSafeInteger(response.owner_control_version)||response.owner_control_version<1) return null;
  return {jobId:d.jobId,candidateSha:d.candidateSha,workerSha:d.workerSha,
    teacherRequestId:d.teacherRequestId,deviceId:response.device_id,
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
// Read-only discovery of the single canonical active mission. Never select a waiting job
// or create an authorization from state metadata.
export function discoverMax2MandateMission(state) {
  const wait=note=>({jobId:null,note});
  if(state?.ok!==true||state.runtime_configuration?.engine!=='MAX2_ONLY')
    return wait('État MAX2 indisponible ou moteur non sélectionné.');
  const control=state.control;
  const admission=state.max2_local_admission;
  if(admission?.local_readiness==='WAIT'){
    const reason=String(admission.reason||'MAX2_LOCAL_READINESS_REQUIRED');
    // Only canonical, bounded reason details are rendered; they never grant compute.
    const guidance={
      OWNER_PROFILE_NOT_LIGHT:'Choisir le profil léger dans COMPANION sur le PC.',
      EFFECTIVE_PROFILE_NOT_LIGHT:'Le profil léger effectif doit être confirmé par COMPANION.',
      CPU_SAMPLE_INVALID:'Attendre une mesure CPU locale valide.',
      CPU_AT_OR_ABOVE_TARGET:'Le CPU doit être strictement inférieur à 15 %.',
      IDLE_SLOT_NOT_CONFIRMED:'Aucun calcul actif ne doit être en cours.'
    };
    const detail=admission.reason_detail;
    const extra=reason==='LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE'&&
      typeof detail==='string'&&Object.hasOwn(guidance,detail)?' — '+detail+' : '+guidance[detail]:'';
    return wait('Calcul local en attente : '+reason+extra);
  }
  if(control?.repair||control?.repair_invalid)
    return wait('Réparation MAX2 en cours ou état de réparation invalide. Vérifier la réconciliation avant toute nouvelle autorisation.');
  if(control?.max2_cutover)
    return wait('Mandat MAX2 déjà présent. Vérifier son état ; ne pas créer un second mandat.');
  if(control?.max2_release_reauthorization_required)
    return wait('Réautorisation du commit de production requise. Fermer puis vérifier « Activer MAX 100 % » dans Avancé.');
  if(control?.paused!==false||control.max_autonomy!==true||control.owner_stopped===true)
    return wait('Lancement MAX propriétaire requis. Fermer puis vérifier « Activer MAX 100 % » dans Avancé.');
  if(state.runtime_configuration?.sha_match!==true)
    return wait('SHA de lancement non confirmé pour le commit déployé. Vérifier la version et le contrôle propriétaire.');
  if(admission?.local_readiness!=='READY'||admission.runtime_enabled!==true||
     admission.local_runtime_enabled!==true)
    return wait('Disponibilité locale non confirmée.');
  const jobs=state.active_jobs;
  if(!Array.isArray(jobs)||jobs.length!==1)return wait('Aucune mission canonique unique active.');
  const job=jobs[0];
  if(job?.requested_by!=='mel-autonomy'||job.status!=='TEACHER_APPROVED'||
     job.teacher?.status!=='ANSWERED'||job.teacher.verdict!=='APPROVE_PLAN'||
     typeof job.id!=='string'||!/^[A-Za-z0-9_.:-]{1,180}$/.test(job.id))
    return wait('Mission en attente de validation Teacher.');
  return {jobId:job.id,note:'Mission canonique détectée. Lecture du mandat…'};
}
export function mountMax2Mandate(document,jfetch,loadAutonomy,confirmOwner=message=>globalThis.confirm(message)) {
  const el=id=>document.getElementById(id);
  const dialog=el('max2MandateDialog');
  if(!dialog||typeof dialog.showModal!=='function')return;
  const job=el('max2MandateJob'), read=el('max2MandateRead'), send=el('max2MandateSend'),
    review=el('max2MandateReview'), note=el('max2MandateNote'), evidence=el('max2MandateEvidence'),
    check=el('max2MandateConfirm'), form=el('max2MandateForm');
  let draft=null, generation=0, busy=false;
  const endpoint='/api/gen2/autonomy/max';
  const reset=()=>{generation++;draft=null;form.reset();review.textContent='';note.textContent='';
    evidence.hidden=true;send.disabled=true;read.disabled=false;job.disabled=false;busy=false;};
  const invalidate=()=>{draft=null;generation++;review.textContent='';evidence.hidden=true;
    check.checked=false;send.disabled=true;
    for(const id of ['max2MandateSafety','max2MandateTtl',...[1,2,3].flatMap(n=>['max2Model'+n,'max2Digest'+n,'max2Limit'+n])])el(id).value='';};
  const open=async()=>{
    if(dialog.open)return;
    reset();dialog.showModal();job.focus();
    const current=generation;
    note.textContent='Recherche de la mission canonique (lecture seule)…';
    try{
      const state=await jfetch('/api/gen2/autonomy/state',{method:'GET',cache:'no-store'});
      // A late response cannot overwrite a manual entry, close or reopen.
      if(current!==generation||!dialog.open||job.value.trim()||busy)return;
      const discovery=discoverMax2MandateMission(state);
      note.textContent=discovery.note;
      if(discovery.jobId){
        job.value=discovery.jobId;
        await read.onclick();
      }
    }catch{
      if(current===generation&&dialog.open&&!job.value.trim()&&!busy)
        note.textContent='Détection automatique indisponible. Saisir un identifiant exact pour une lecture manuelle.';
    }
  };
  if(el('melFullMax2Mandate'))document.getElementById('melFullMax2Mandate').onclick=open;
  if(el('mobileMax2Mandate'))document.getElementById('mobileMax2Mandate').onclick=open;
  document.getElementById('max2MandateClose').onclick=()=>{if(!busy)dialog.close();};
  dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  dialog.addEventListener('close',reset);
  job.addEventListener('input',()=>{invalidate();note.textContent='Relire le mandat pour cette mission.';});
  form.addEventListener('submit',e=>e.preventDefault());
  const get=id=>jfetch(endpoint+'?job_id='+encodeURIComponent(id),{method:'GET',cache:'no-store'});
  document.getElementById('max2MandateRead').onclick=async()=>{
    if(busy)return;
    const id=job.value.trim();
    if(!/^[A-Za-z0-9_.:-]{1,180}$/.test(id)){note.textContent='Identifiant exact de mission requis.';return;}
    invalidate();const current=generation;read.disabled=true;job.disabled=true;busy=true;
    note.textContent='Lecture seule du mandat…';
    try{
      const data=await get(id);if(current!==generation||!dialog.open)return;
      const identity=max2DraftIdentity(data);
      if(!identity||identity.jobId!==id)throw Error('Mandat LOCAL_ONLY non vérifiable');
      draft=data;review.textContent=JSON.stringify(identity,null,2);evidence.hidden=false;
      note.textContent='Mandat préparé, non autorisé. Vérifier les preuves et les modèles Ollama indépendamment.';
      send.disabled=false;
    }catch(e){if(current===generation&&dialog.open)note.textContent='Lecture refusée : '+e.message;}
    finally{if(current===generation){read.disabled=false;job.disabled=false;busy=false;}}
  };
  const readEvidence=()=>({confirmed:check.checked,safetyReviewDigest:el('max2MandateSafety').value.trim(),
      ttlMinutes:Number(el('max2MandateTtl').value),models:[1,2,3].map(n=>({
        model:el('max2Model'+n).value.trim(),modelDigest:el('max2Digest'+n).value.trim(),
        outputLimit:Number(el('max2Limit'+n).value)}))});
  document.getElementById('max2MandateSend').onclick=async()=>{
    const post=request=>jfetch('/api/gen2/autonomy/max',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(request)});
    if(busy||!draft||!check.checked)return;
    const identity=max2DraftIdentity(draft);
    const input=readEvidence();
    const request=buildMax2LocalMandate(draft,input);
    if(!request){note.textContent='Preuves exactes, deux planificateurs distincts, limites 1–512 et durée 5–120 requises.';return;}
    if(!confirmOwner('Autoriser cette seule mission MAX2 LOCAL_ONLY ? Aucun modèle distant ni publication locale.'))return;
    const current=generation;busy=true;send.disabled=true;read.disabled=true;job.disabled=true;
    note.textContent='Relecture des preuves avant envoi unique…';
    try{
      const fresh=await get(identity.jobId);
      if(current!==generation||!dialog.open)return;
      if(JSON.stringify(max2DraftIdentity(fresh))!==JSON.stringify(identity))throw Error('Mandat modifié : relire et confirmer de nouveau.');
      if(JSON.stringify(readEvidence())!==JSON.stringify(input))throw Error('Preuves ou confirmation modifiées.');
      const reply=await post(request);
      if(current!==generation||!dialog.open)return;
      const grant=reply?.control?.max2_cutover;
      note.textContent=reply?.persisted===true&&grant?.jobId===identity.jobId&&grant?.candidateSha===identity.candidateSha&&
        grant?.workerSha===identity.workerSha&&grant?.executionPolicy==='LOCAL_ONLY'
        ?'Mandat enregistré. Exécution locale non encore démontrée.':'Réponse reçue : mandat à vérifier, aucune exécution démontrée.';
      invalidate();await loadAutonomy();
    }catch(e){if(current===generation&&dialog.open){invalidate();note.textContent='Mandat non confirmé : '+e.message+' — relire avant toute nouvelle demande.';}}
    finally{busy=false;read.disabled=false;job.disabled=false;}
  };
}
const modelFields=[1,2,3].map(n=>'<fieldset><legend>'+ (n===3?'Codeur':'Planificateur '+n) +'</legend><label>Nom Ollama <input id="max2Model'+n+'" autocomplete="off" maxlength="120"></label><label>Empreinte SHA-256 exacte <input id="max2Digest'+n+'" autocomplete="off" maxlength="64"></label><label>Limite de sortie (1–512) <input id="max2Limit'+n+'" type="number" min="1" max="512" step="1"></label></fieldset>').join('');
export const MAX2_MANDATE_MARKUP='<dialog id="max2MandateDialog" aria-labelledby="max2MandateTitle" style="width:min(650px,95vw);max-height:85vh;overflow:auto;background:var(--panel2);color:var(--text);border:1px solid var(--line);border-radius:16px;padding:20px"><h2 id="max2MandateTitle">Autorisation initiale MAX2 — local uniquement</h2><p>Le lancement MAX propriétaire et la validation Teacher doivent déjà être acquis. La mission canonique est recherchée automatiquement en lecture seule. Aucun modèle, aucune preuve ni autorisation n’est choisi automatiquement.</p><form id="max2MandateForm"><label>Identifiant exact de mission <input id="max2MandateJob" autocomplete="off" maxlength="180"></label><button id="max2MandateRead" type="button">Lire le mandat</button><pre id="max2MandateReview" class="output"></pre><div id="max2MandateEvidence" hidden><label>Empreinte SHA-256 de la revue de sécurité vérifiée <input id="max2MandateSafety" autocomplete="off" maxlength="64"></label>'+modelFields+'<label>Durée du mandat en minutes (5–120) <input id="max2MandateTtl" type="number" min="5" max="120" step="1"></label><label><input id="max2MandateConfirm" type="checkbox" style="width:auto"> Je confirme avoir vérifié ces preuves exactes sur le PC autorisé.</label></div><p id="max2MandateNote" role="status" aria-live="polite"></p><button id="max2MandateSend" type="button" disabled>Autoriser la mission</button> <button id="max2MandateClose" type="button">Fermer</button></form></dialog>';
export const MAX2_MANDATE_SOURCE=[max2DraftIdentity,buildMax2LocalMandate,discoverMax2MandateMission,mountMax2Mandate].map(fn=>fn.toString()).join('\n');

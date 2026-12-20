// The manual plan, a chat response, an autonomous mission and a durable
// WORK cycle have different evidence. Do not mark one complete from another.
export const PROFESSOR_ACTIVITY_SOURCE = String.raw`
const melActivity={turn:'',summaryUntil:0,started:0,timer:null,work:new Map(),max:'',tracked:null,epoch:0};
// Keep the sticky status independent of the draggable handle and the events.
// The optional deployment plan follows the latest event in the same viewport.
function melMountCodeActivity(panel,header){
  if(panel.querySelector('#melCodeLiveTop'))return;
  const top=document.createElement('div');
  top.id='melCodeLiveTop';
  panel.prepend(top);
  top.append(header,qs('#melCodeLiveStatus'));
  const box=qs('#melCodePlan');
  const details=document.createElement('details');
  const summary=document.createElement('summary');
  const body=document.createElement('div');
  summary.id='melCodeMax';
  body.id='melCodePlanDetail';
  details.append(summary,body);
  box.replaceChildren(details);
  qs('#melCodeLiveEvents').after(box);
  qs('#melCodeLiveCollapse').setAttribute('aria-controls','melCodeLiveStatus melCodePlan melCodeLiveEvents');
  details.addEventListener('toggle',()=>{
    if(details.open)panel.scrollTop=Math.max(0,box.offsetTop-8);
  });
}
function melActivityText(selector,text){
  const el=qs(selector);
  if(el&&el.textContent!==text){el.textContent=text;el.title=text}
}
function melPaintActivity(){
  const work=[...melActivity.work.values()].join(' · ');
  const turn=melActivity.turn;
  // Never carry a previous goal over a refresh, pause or owner change.
  const background=melActivity.tracked?.summary===melActivity.max?melActivity.tracked.heading:'';
  const status=[turn,work].filter(Boolean).join(' · ')||background;
  melActivityText('#objectiveActivity',status||'Aucune demande en cours dans ce fil.');
  melActivityText('#melCodeLiveStatus',status||'En attente d’une demande Code.');
  melActivityText('#objectiveMax',melActivity.max);
  melActivityText('#melCodeMax',melActivity.max||'Lecture de l’état de MAX…');
}
function melResetActivity(){
  melActivity.epoch++;
  melActivity.followRepair=null;
  clearInterval(melActivity.timer);
  melActivity.turn='';melActivity.summaryUntil=0;melActivity.started=0;melActivity.work.clear();
  melCodeLastRequest='';
  if(qs('#melCodeContinue'))qs('#melCodeContinue').disabled=true;
  melCodeActivitySeen.clear();
  qs('#melCodeLiveEvents')?.replaceChildren();
  melPaintActivity();
}
const melRepairStates={
 OPEN:'incident enregistré',QUEUED:'correction en file',REVIEW:'plan examiné',RUNNING:'correction en cours',
 FAILED:'correction en échec',CANCELLED:'annulée',MISSING:'mission à retrouver',
 COMPLETED:'résultat à vérifier',CHECKED:'lecture vérifiée',OBSERVED:'nouvel appel réussi',
 UNAVAILABLE:'lecture toujours indisponible',RETURNED:'récidive détectée'
};
function melUpdateRepairStatus(rows){
 const key=melActivity.followRepair;
 if(!key||melActivity.started)return;
 const item=Array.isArray(rows)&&rows.find(n=>typeof n.key==='string'&&n.key.startsWith(key));
 melActivity.turn=item&&Object.hasOwn(melRepairStates,item.stage)?
   melCodeSafeDetail(String(item.title)).slice(0,46)+' · '+melRepairStates[item.stage]:'Incident · état à revérifier';
 melPaintActivity();
}
function melBeginActivity(turnId,role){
  melActivity.followRepair=null;
  const epoch=melActivity.epoch;
  const current=()=>epoch===melActivity.epoch&&melActivity.turnId===turnId;
  clearInterval(melActivity.timer);
  melActivity.turnId=turnId;
  melActivity.summaryUntil=0;
  melActivity.started=Date.now();
  let label='Demande envoyée · attente du serveur';
  const paint=()=>{
    if(!current())return;
    const elapsed=Math.floor((Date.now()-melActivity.started)/1000);
    melActivity.turn=label+(elapsed>1?' · '+elapsed+' s':'');
    melPaintActivity();
  };
  paint();
  melActivity.timer=setInterval(()=>{if(!document.hidden)paint()},2000);
  return {
    progress(event){
      if(!current()||!melActivity.started)return;
      if(event?.label)label=melCodeSafeDetail(String(event.label)).slice(0,115);
      paint();
      if(role==='code')melCodeLiveRecord({...event,id:turnId+'-'+String(event.id||Date.now()),label});
    },
    finish(receipt,cancelled=false){
      if(!current())return;
      clearInterval(melActivity.timer);
      melActivity.started=0;
      const tools=Array.isArray(receipt?.tool_results)?receipt.tool_results:[];
      const problem=tools.find(t=>['BLOCKED','FAILED','CANCELLED'].includes(t?.status));
      melActivity.turn=cancelled?'Réponse interrompue':receipt?.approval_required?'Confirmation requise':
        problem?'Action non aboutie · '+String(problem.capability||'outil').slice(0,64):
        receipt?.stream_error||receipt?.response_truncated?'Réponse incomplète':
        !receipt||receipt.ok===false?'Échec de la demande':
        receipt.work?.id?'Demande WORK enregistrée':
        receipt.development_job?.id?'Développement en file':
        tools.some(t=>t?.status==='QUEUED'||t?.status==='PENDING')?'Action en attente':
        String(receipt.text||receipt.response||'').trim()?'Réponse reçue':'Aucun texte reçu';
      const status=tools.find(t=>t?.capability==='autonomy.status'&&t.status==='SUCCEEDED');
      if(melActivity.turn==='Réponse reçue'&&status&&receipt.response_mode==='autonomy-status'){
        const work=status.result?.work, n=work?.waiting;
        const key=receipt.core_followup;
        if(typeof key==='string'&&/^repair-TOOL_[A-Z_]+-\d+-\d+-[A-Z]+$/.test(key)){
          melActivity.followRepair=key.split('-').slice(0,3).join('-')+'-';
          melUpdateRepairStatus(work?.supervision?.followup);
        }else if(receipt.queue_observed===true){
          melActivity.turn=Number.isSafeInteger(n)&&n>=0?'Dernière lecture · '+n+(n===1?' mission':' missions')+' en attente':'File à revérifier';
        }else melActivity.turn='Dernier état de MEL consulté';
      }
      // A chat acknowledgement can briefly occupy both panels. A later
      // confirmed MAX observation must replace it without resetting the chat.
      if(melActivity.turn==='Réponse reçue'||melActivity.turn==='Dernier état de MEL consulté'){
        melActivity.summaryUntil=Date.now()+10000;
      }
      melPaintActivity();
    }
  };
}
function melUpdateWorkActivity(id,text){
  melActivity.work.set(id,text);
  if(melActivity.work.size>5)melActivity.work.delete(melActivity.work.keys().next().value);
  melPaintActivity();
}
// The scheduler reserves a single slot while Teacher, local receipts or an
// owner mandate are pending. Use only the stage projected for this exact job.
function melMax2Stage(data){
  const slot=data.scheduler_slot;
  const active=Array.isArray(data.jobs)?data.jobs.filter(job=>job?.queue_state==='ACTIVE'):[];
  const job=active.length===1?active[0]:null;
  const labels={
    BLOCKED:'bloqué',REPAIR:'bloqué',CONFIGURATION:'bloqué',REFRESH:'état à confirmer',
    TEACHER:'en attente',GRANT:'en attente',RECEIPT:'en attente',
    INSPECTION:'inspection',PLANNING:'planification',EVIDENCE:'planification',
    PLAN:'plan enregistré',INTENT:'préparation',PACKAGE:'paquet préparé'
  };
  if(slot?.reserved!==true||!slot.mission_id||!slot.status||job?.id!==slot.mission_id||job.requested_by!=='mel-autonomy'||
     job.status!==slot.status||(job.roadmap_id||null)!==(slot.roadmap_id||null)||
     !Object.hasOwn(labels,job.max2_stage)||typeof job.status_text!=='string'||!job.status_text.trim())
    return {summary:'MAX2 · état de la mission à confirmer',heading:''};
  const detail=melCodeSafeDetail(job.status_text.trim()).slice(0,240);
  const mission=melCodeSafeDetail(String(slot.roadmap_id||'')).slice(0,60);
  const summary=['MAX2 '+labels[job.max2_stage],detail,mission].filter(Boolean).join(' · ');
  // The heading and the stage must come from the same job, never history.
  const goal=typeof job.goal==='string'?melCodeSafeDetail(job.goal.trim()).replace(/\s+/g,' '):'';
  const heading=goal?'Mission autonome · '+goal:'Mission autonome';
  return {summary,heading:heading.length>90?heading.slice(0,89)+'…':heading};
}
function melDisplayMax(data){
  const control=data?.control,slot=data?.scheduler_slot;
  const current=data?.plan?.current;
  const mission=String(slot?.roadmap_id||'').slice(0,60);
  const title=mission&&mission===current?.roadmap_id?melCodeSafeDetail(String(current.goal||'')).slice(0,90):'';
  melActivity.tracked=control?.paused===false&&control.max_autonomy===true&&slot?.executing===true&&data.max2?
    melMax2Stage(data):null;
  if(melActivity.tracked?.heading&&!melActivity.started&&!melActivity.followRepair&&
     melActivity.summaryUntil&&Date.now()>=melActivity.summaryUntil){
    melActivity.turn='';
    melActivity.summaryUntil=0;
  }
  melActivity.max=!control?'État de MAX indisponible':control.paused?'MAX en pause':
    control.max_autonomy!==true?'MAX désactivé':slot?.executing===true?
    (data.max2?(melActivity.tracked?.summary||'MAX2 · état de la mission à confirmer'):['MAX en cours',mission,title].filter(Boolean).join(' · ')):slot?.reserved?'MAX en attente · '+mission:'MAX disponible · aucune exécution';
  melPaintActivity();
}
function melGoalStorageKey(){return 'mel.follow.work.'+conversationId}
function melSavedGoals(){
  try{
    const ids=JSON.parse(sessionStorage.getItem(melGoalStorageKey())||'[]');
    return Array.isArray(ids)?ids.filter(id=>typeof id==='string'&&/^mel-goal-[0-9a-f]{32}$/.test(id)).slice(-8):[];
  }catch{return []}
}
function melRememberGoal(id,keep){
  try{
    const ids=melSavedGoals().filter(value=>value!==id);
    if(keep)ids.push(id);
    if(ids.length)sessionStorage.setItem(melGoalStorageKey(),JSON.stringify(ids.slice(-8)));
    else sessionStorage.removeItem(melGoalStorageKey());
  }catch{}
}
function melResumeGoalReads(){
  for(const id of melSavedGoals())void followDurableMelGoal(id);
}
`;

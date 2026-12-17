// The manual plan, a chat response, an autonomous mission and a durable
// WORK cycle have different evidence. Do not mark one complete from another.
export const PROFESSOR_ACTIVITY_SOURCE = String.raw`
const melActivity={turn:'',started:0,timer:null,work:new Map(),max:'',epoch:0};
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
  const status=[turn,work].filter(Boolean).join(' · ');
  melActivityText('#objectiveActivity',status||'Aucune demande en cours dans ce fil.');
  melActivityText('#melCodeLiveStatus',status||'En attente d’une demande Code.');
  melActivityText('#objectiveMax',melActivity.max);
  melActivityText('#melCodeMax',melActivity.max||'Lecture de l’état de MAX…');
}
function melResetActivity(){
  melActivity.epoch++;
  clearInterval(melActivity.timer);
  melActivity.turn='';melActivity.started=0;melActivity.work.clear();
  melCodeLastRequest='';
  if(qs('#melCodeContinue'))qs('#melCodeContinue').disabled=true;
  melCodeActivitySeen.clear();
  qs('#melCodeLiveEvents')?.replaceChildren();
  melPaintActivity();
}
function melBeginActivity(turnId,role){
  const epoch=melActivity.epoch;
  const current=()=>epoch===melActivity.epoch&&melActivity.turnId===turnId;
  clearInterval(melActivity.timer);
  melActivity.turnId=turnId;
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
      melPaintActivity();
    }
  };
}
function melUpdateWorkActivity(id,text){
  melActivity.work.set(id,text);
  if(melActivity.work.size>5)melActivity.work.delete(melActivity.work.keys().next().value);
  melPaintActivity();
}
function melDisplayMax(data){
  const control=data?.control,slot=data?.scheduler_slot;
  const current=data?.plan?.current;
  const mission=String(slot?.roadmap_id||'').slice(0,60);
  const title=mission&&mission===current?.roadmap_id?melCodeSafeDetail(String(current.goal||'')).slice(0,90):'';
  melActivity.max=!control?'État de MAX indisponible':control.paused?'MAX en pause':
    control.max_autonomy!==true?'MAX désactivé':slot?.executing===true?
    ['MAX en cours',mission,title].filter(Boolean).join(' · '):slot?.reserved?'MAX en attente · '+mission:'MAX disponible · aucune exécution';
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

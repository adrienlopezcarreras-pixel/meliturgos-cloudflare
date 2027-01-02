// Professor no longer renders the floating objective panel. Keep only the
// existing persistence of explicit task text and the chat/activity boundary.
export const OBJECTIVE_TRACKING_SOURCE = `
let objectiveTail=Promise.resolve(),objectiveEpoch=0,objectivePending=0,objectiveUnconfirmed=0,objectiveConfirmed=0;
function objectiveChat(){return typeof conversationId==='string'?conversationId:''}
function objectiveFeedback(text){
  if(typeof document==='undefined')return;
  let node=document.getElementById('objectiveSaveStatus');
  if(!node){
    if(!text)return;
    const anchor=document.getElementById('chatStatus');
    if(!anchor)return;
    node=document.createElement('div');
    node.id='objectiveSaveStatus';
    node.className='muted';
    node.setAttribute('role','status');
    node.setAttribute('aria-live','polite');
    anchor.insertAdjacentElement('afterend',node);
  }
  node.textContent=text;
}
function renderObjectiveFeedback(){
  const parts=[];
  if(objectiveConfirmed)parts.push(objectiveConfirmed===1?'Objectif enregistré.':objectiveConfirmed+' objectifs enregistrés.');
  if(objectivePending)parts.push('Enregistrement d’objectif en cours : '+objectivePending+'.');
  if(objectiveUnconfirmed)parts.push('Sauvegarde d’objectif non confirmée : '+objectiveUnconfirmed+'. Vérifie avant toute nouvelle demande.');
  objectiveFeedback(parts.join(' '));
}
function switchObjectiveChat(){
  objectiveEpoch++;
  objectiveTail=Promise.resolve();
  objectivePending=0;objectiveUnconfirmed=0;objectiveConfirmed=0;
  objectiveFeedback('');
  if(typeof melResetActivity==='function')melResetActivity();
}
function maybeTrackObjective(text,turnId){
  const value=String(text||'').trim().replace(/^(?:ok\\s+)?mel[,:]?\\s+/i,'');
  if(value.length<8||value.length>2000)return;
  if(!/^(?:objectif|but|mission)\\s*[:\\-–]|^(?:je veux|j'aimerais|fais(?:-moi)?|fait|crée|cree|construis|développe|developpe|prépare|prepare|mets en place)\\b/i.test(value))return;
  const chat=objectiveChat(),epoch=objectiveEpoch;
  if(!chat)return;
  objectivePending++;
  renderObjectiveFeedback();
  const current=()=>epoch===objectiveEpoch&&chat===objectiveChat();
  const write=async()=>{
    if(!current())return false;
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),10000);
    let confirmed=false;
    try{
      const response=await fetch('/api/chat/objective',{
        method:'POST',cache:'no-store',credentials:'same-origin',signal:controller.signal,
        headers:{'content-type':'application/json'},body:JSON.stringify({text:value,conversation_id:chat,client_message_id:turnId}),
      });
      const data=await response.json().catch(()=>({}));
      confirmed=response.ok&&data.ok===true&&typeof data.plan?.id==='string'&&Boolean(data.plan.id)&&
        data.plan.conversation_id===chat&&Array.isArray(data.plan.steps);
    }catch{confirmed=false}
    finally{clearTimeout(timeout)}
    if(!current())return false;
    objectivePending--;
    if(confirmed)objectiveConfirmed++;else objectiveUnconfirmed++;
    renderObjectiveFeedback();
    return confirmed;
  };
  objectiveTail=objectiveTail.then(write,write);
}
`;

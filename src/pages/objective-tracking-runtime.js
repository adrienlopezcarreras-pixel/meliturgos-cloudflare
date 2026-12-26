// Professor no longer renders the floating objective panel. Keep only the
// existing persistence of explicit task text and the chat/activity boundary.
export const OBJECTIVE_TRACKING_SOURCE = `
let objectiveTail=Promise.resolve(),objectiveEpoch=0;
function objectiveChat(){return typeof conversationId==='string'?conversationId:''}
function objectiveVisible(){return false}
function switchObjectiveChat(){
  objectiveEpoch++;
  objectiveTail=Promise.resolve();
  if(typeof melResetActivity==='function')melResetActivity();
}
function maybeTrackObjective(text){
  const value=String(text||'').trim().replace(/^(?:ok\\s+)?mel[,:]?\\s+/i,'');
  if(value.length<8||value.length>2000)return;
  if(!/^(?:objectif|but|mission)\\s*[:\\-–]|^(?:je veux|j'aimerais|fais(?:-moi)?|fait|crée|cree|construis|développe|developpe|prépare|prepare|mets en place)\\b/i.test(value))return;
  const chat=objectiveChat(),epoch=objectiveEpoch;
  if(!chat)return;
  const current=()=>epoch===objectiveEpoch&&chat===objectiveChat();
  const write=async()=>{
    if(!current())return false;
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),10000);
    try{
      const response=await fetch('/api/chat/objective',{
        method:'POST',cache:'no-store',credentials:'same-origin',signal:controller.signal,
        headers:{'content-type':'application/json'},body:JSON.stringify({text:value,conversation_id:chat}),
      });
      const data=await response.json().catch(()=>({}));
      return current()&&response.ok&&data.ok!==false&&Boolean(data.plan?.id)&&
        data.plan.conversation_id===chat&&Array.isArray(data.plan.steps);
    }catch{return false}
    finally{clearTimeout(timeout)}
  };
  objectiveTail=objectiveTail.then(write,write);
}
`;

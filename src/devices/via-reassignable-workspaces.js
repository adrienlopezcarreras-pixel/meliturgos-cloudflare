// Pure planning state for six reusable VIA workspaces. This module NEVER grants
// Windows control, changes a D1 lease, or declares native quiescence.
export const VIA_SLOT_IDS=Object.freeze(['00','01','02','03','04','05']);
const validId=id=>VIA_SLOT_IDS.includes(id);
const validText=s=>typeof s==='string'&&s.trim().length>0&&s.length<=512;
export function createViaWorkspaces(){
 return Object.freeze(VIA_SLOT_IDS.map(slotId=>Object.freeze({
  slotId,revision:0,assignment:null,history:Object.freeze([])
 })));
}
export function transitionViaWorkspace(workspaces,{slotId,expectedRevision,action,missionId,title,conversationRef,proof}={}){
 if(!Array.isArray(workspaces)||workspaces.length!==6||
  workspaces.some((s,i)=>s?.slotId!==VIA_SLOT_IDS[i]||!Number.isSafeInteger(s.revision)||s.revision<0||
   !Array.isArray(s.history))||!validId(slotId))return {ok:false,reason:'INVALID_WORKSPACES'};
 const current=workspaces.find(s=>s.slotId===slotId);
 if(current.revision!==expectedRevision)return {ok:false,reason:'REVISION_CONFLICT'};
 if(action==='ASSIGN'){
  if(current.assignment!==null)return {ok:false,reason:'SLOT_OCCUPIED'};
  if(!validText(missionId)||!validText(title)||!validText(conversationRef))return {ok:false,reason:'INVALID_ASSIGNMENT'};
  if(workspaces.some(s=>s.assignment?.missionId===missionId))return {ok:false,reason:'MISSION_ALREADY_ASSIGNED'};
  const updated=Object.freeze({...current,revision:current.revision+1,
   assignment:Object.freeze({missionId,title,conversationRef,status:'ACTIVE'})});
  return {ok:true,workspaces:Object.freeze(workspaces.map(s=>s.slotId===slotId?updated:s))};
 }
 if(action==='COMPLETE'){
  if(!current.assignment||current.assignment.status!=='ACTIVE')return {ok:false,reason:'NO_ACTIVE_ASSIGNMENT'};
  // An external native control authority must confirm the lease is released;
  // caller assertions alone are not sufficient for changing the slot.
  if(proof?.nativeReleased!==true||proof?.ownerStopClear!==true||
   !validText(proof?.receiptId))return {ok:false,reason:'NATIVE_RELEASE_PROOF_REQUIRED'};
  const archived=Object.freeze({...current.assignment,receiptId:proof.receiptId,status:'COMPLETED'});
  const updated=Object.freeze({...current,revision:current.revision+1,assignment:null,
   history:Object.freeze([...current.history,archived])});
  return {ok:true,workspaces:Object.freeze(workspaces.map(s=>s.slotId===slotId?updated:s))};
 }
 if(action==='TRANSFER_CONVERSATION'){
  if(!current.assignment||!validText(conversationRef))return {ok:false,reason:'INVALID_TRANSFER'};
  const updated=Object.freeze({...current,revision:current.revision+1,
   assignment:Object.freeze({...current.assignment,conversationRef})});
  return {ok:true,workspaces:Object.freeze(workspaces.map(s=>s.slotId===slotId?updated:s))};
 }
 return {ok:false,reason:'UNKNOWN_ACTION'};
}

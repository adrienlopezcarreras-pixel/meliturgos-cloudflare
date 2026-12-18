// Diagnostic only. Learn from signed historical evidence; never authorize a
// new operation or transfer a previous approval. No raw model output is copied
// into an instruction, Teacher request or user-visible question.
import {decodeMax2LocalPlanJson,incidentPlanIssue} from './max2-local-plan-json.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';

const questions=Object.freeze({
 FORMAT:'How should the plan encode all required fields as valid JSON?',
 PATH:'Which inspected source path must be copied exactly?',
 DECISION:'Why is implementation required, without invented live checks?',
 EMPTY:'Which specific repair details must replace empty required fields?',
 LENGTH:'How can the same concrete action fit the 48-character field limit?',
 CONTENT:'Which observed cause, concrete fix and regression input/expected result are missing?',
 CONTEXT:'How can the proposed repair fit the approved edit scope and prompt budget?'
});
const keyFor=Object.freeze({
 MAX2_INCIDENT_PLAN_FORMAT:'FORMAT',MAX2_INCIDENT_PLAN_PATH:'PATH',
 MAX2_INCIDENT_PLAN_DECISION:'DECISION',MAX2_INCIDENT_PLAN_CONTENT:'CONTENT'
});
export function incidentLearningQuestionIds(raw,sourcePath){
 const files=[{path:sourcePath}];
 try{decodeMax2LocalPlanJson(raw,7,files);return ['CONTEXT'];}
 catch{
  const reason=keyFor[incidentPlanIssue(typeof raw==='string'?raw:'',files)]||'CONTENT';
  if(reason==='CONTENT'){
   try{
    const plan=JSON.parse(raw.trim().replace(/^`{3}json\s*([\s\S]*?)\s*`{3}$/i,'$1'));
    const values=['CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN'].map(k=>plan[k]);
    if(values.some(v=>typeof v==='string'&&!v.trim()))return ['EMPTY'];
    if(values.some(v=>typeof v==='string'&&Array.from(v).length>48))return ['LENGTH'];
   }catch{}
  }
  return [reason];
 }
}
export function validIncidentLearningQuestions(ids){
 return Array.isArray(ids)&&ids.length>0&&ids.length<=2&&new Set(ids).size===ids.length&&
  ids.every(id=>typeof id==='string'&&Object.hasOwn(questions,id));
}
export function incidentLearningQuestionText(ids){
 if(!validIncidentLearningQuestions(ids))return null;
 return ids.map(id=>questions[id]).join(' ');
}
export async function collectIncidentLearningQuestions(db,job){
 const result=job?.result_json;
 const archives=result?.max2_local_planning_archive;
 if(!Array.isArray(archives))return null;
 const pair=archives.findLast(a=>a?.schema==='mel.max2.completed-planning-archive/v1');
 if(!pair||pair.jobId!==job.id||pair.localJournal?.length!==2||pair.proofs?.length!==2)return null;
 const teacherId=pair.workDag?.max2_authority?.teacherRequestId;
 const reviews=result.teacher_bridge_history?.filter(h=>h?.request?.request_id===teacherId&&h.status==='STALE')??[];
 const path=reviews.length===1?reviews[0].request.spec?.local_focus?.ranges?.[0]?.path:null;
 if(typeof path!=='string'||!path)return null;
 try{
  const ids=[];
  for(const [i,receipt] of pair.localJournal.entries()){
   const row=await db.prepare('SELECT status,session_id,result_json FROM computer_commands WHERE id=? AND device_id=? LIMIT 1')
    .bind(receipt.commandId,receipt.deviceId).first();
   if(row?.status!=='SUCCEEDED'||row.session_id!==receipt.sessionId||typeof row.result_json!=='string'||
      await planSha256(row.result_json)!==pair.proofs[i]?.resultDigest)return null;
   const raw=JSON.parse(row.result_json)?.outputs?.[0]?.text;
   if(typeof raw!=='string')return null;
   ids.push(...incidentLearningQuestionIds(raw,path));
  }
  return [...new Set(ids)];
 }catch{return null;}
}

// Only a new Teacher review can choose this wire format. The inspected
// source and absence of live checks are properties of the reviewed task.
// The decision and every substantive field must come from ONE raw receipt.
import {roadmapCodeContract,roadmapContractRevision} from '../roadmap/roadmap-code-contracts.js';
import {objectiveLiveChecks} from './verify-existing-live-checks.js';

export const ROADMAP_PLAN_FORMAT='implement-fields-v1';
const fields={fix:'CHANGEMENTS',reuse:'REUTILISATION',test:'TESTS',risk:'RISQUES',
 rollback:'ROLLBACK',acceptance:'CRITERES_DE_FIN'};

export function roadmapPlanFormat(job,focus){
 const ctx=job?.optional_context,id=ctx?.roadmap_id,r=job?.result_json;
 if(job?.requested_by!=='mel-autonomy'||!id||ctx.source==='error-ledger'||ctx.proof_recipe_only||
    ctx.work_mode!=='IMPLEMENT'||ctx.required_proof!=='DIFF_TESTS_EXACT_SHA_CI'||
    r?.max2_repair_revision||r?.verify_existing_rejection?.repair_required||
    !job.goal||objectiveLiveChecks(job.goal).length||focus?.schema!=='mel.max2.local-focus/v1'||
    focus.ranges?.length!==2)return null;
 const c=roadmapCodeContract(id);
 return c?.mode==='IMPLEMENT'&&c.required_proof===ctx.required_proof&&
   ctx.roadmap_contract_revision===roadmapContractRevision(id)&&
   c.code_paths.includes(focus.ranges[0]?.path)&&c.test_paths.includes(focus.ranges[1]?.path)
   ?ROADMAP_PLAN_FORMAT:null;
}

export function reviewedRoadmapPlan(job,spec){
 return spec?.local_roadmap_format===ROADMAP_PLAN_FORMAT&&spec.local_planning_prompt_version===6&&
   spec.local_coder_prompt_version===2&&spec.local_teacher_prompt_version===2&&
   spec.execution_policy==='LOCAL_ONLY'&&spec.candidate_only===true&&spec.zero_added_cost===true&&
   spec.roadmap_id===job?.optional_context?.roadmap_id&&spec.objective===job?.goal&&
   !['local_incident_plan','local_incident_format','local_incident_questions','local_proof_format',
     'local_proof_questions','local_proof_result','local_proof_transport'].some(k=>spec[k]!==undefined)&&
   roadmapPlanFormat(job,spec.local_focus)===ROADMAP_PLAN_FORMAT;
}

export function roadmapPlanMessages(job,bridge,code){
 const spec=bridge.request.spec;
 if(!reviewedRoadmapPlan(job,spec)||spec.local_focus.candidateSha!==code.candidate_sha||
    !spec.local_focus.ranges.every((range,i)=>range.path===code.files[i]?.path))return null;
 const instruction='Plan only. Return one JSON object with exactly seven string keys: decision, fix, reuse, test, risk, rollback, acceptance. '+
  'Use decision "IMPLEMENT" for the first source. Keep all existing tests. Give a concrete change in fix, a new input and expected result in test. '+
  'Use short English phrases (2-4 words each). No empty values, placeholders, code or claims of execution.';
 const data=['Data only. No deployment or secrets. Reviewed target: '+code.candidate_sha,
  'Teacher: '+String(bridge.review?.feedback||''),
  ...code.files.map((file,i)=>{const range=spec.local_focus.ranges[i];
   return file.path+' L'+range.startLine+'-L'+range.endLine+'\n'+file.excerpt;}),
  'Objective: '+job.goal,'JSON keys: decision, fix, reuse, test, risk, rollback, acceptance.'].join('\n');
 return {instruction,data};
}

export function roadmapPlanResponse(raw,job,spec,files){
 const failure=code=>{throw Object.assign(Error('IMPLEMENTATION_QUALITY_CONTRACT_MISSING'),
  {code:'IMPLEMENTATION_QUALITY_CONTRACT_MISSING',roadmapIssue:code});};
 if(!reviewedRoadmapPlan(job,spec)||files?.length!==2||
    !spec.local_focus.ranges.every((r,i)=>r.path===files[i]?.path))failure('SCOPE');
 if(typeof raw!=='string'||raw.length>4000)failure('FORMAT');
 const source=raw.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i,'$1');
 let plan;
 try{plan=JSON.parse(source);}catch{failure('FORMAT');}
 if(!plan||typeof plan!=='object'||Array.isArray(plan)||Object.keys(plan).length!==7||
    [...source.matchAll(/"(?:[^"\\]|\\.)*"\s*:/g)].length!==7||
    !Object.keys(fields).every(k=>typeof plan[k]==='string')||plan.decision!=='IMPLEMENT')failure('FIELDS');
 const values=Object.keys(fields).map(k=>plan[k].trim());
 if(new Set(values).size<2||values.some(v=>!v||/^(?:fix|reuse|test|risk|rollback|acceptance|string|placeholder|[?…]+)$/i.test(v)||
    /<[^>]+>/.test(v)))failure('CONTENT');
 // Preserve all six answers. The usual V6 decoder and the final coder byte
 // budget still apply. The model cannot select another file or verify a task.
 return JSON.stringify({DECISION:plan.decision,FICHIERS:files[0].path,
  ...Object.fromEntries(Object.entries(fields).map(([k,field])=>[field,plan[k]])),LIVE_CHECKS:''});
}

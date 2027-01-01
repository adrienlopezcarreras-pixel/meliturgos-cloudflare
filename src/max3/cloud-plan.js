import { flattenRoadmap, isClosedRoadmapStatus } from '../roadmap/master-roadmap.js';
import { auditContractForTask } from './audit-edit-contracts.js';

// Tests are baseline probes even when a prerequisite is open. Never propose
// an implementation for a dependent task until its prerequisites are closed.
export function cloudPlan(rows = flattenRoadmap()) {
  const closed = new Set(rows.filter(r => isClosedRoadmapStatus(r.status)).map(r => r.id));
  const priorityRank = priority => /^P([0-3])$/.test(String(priority || '')) ? Number(priority.slice(1)) : 99;
  return rows.filter(r => r.mode === 'IMPLEMENT' && !r.proof_recipe_only &&
    ['IN_PROGRESS','PARTIAL','PLANNED'].includes(r.status) && r.contract_revision &&
    /^MEL-[A-Z0-9-]+$/.test(r.id) && r.test_paths?.length &&
    r.test_paths.every(p => /^tests\/(?:[a-z0-9_-]+\/)*[a-z0-9_.-]+\.test\.mjs$/i.test(p)))
    .map(r => {
      const blockedBy=(r.depends_on||[]).filter(id=>!closed.has(id));
      const code=Array.isArray(r.code_paths)?r.code_paths:[];
      const canEdit=Array.isArray(r.depends_on)&&!blockedBy.length&&code.length>0&&
        code.every(p=>/^(src|scripts)\/(?:[a-z0-9_-]+\/)*[a-z0-9_-][a-z0-9_.-]*\.m?js$/i.test(p));
      return {code,blockedBy,canEdit,id:r.id, priority:r.priority||'P2', phase_id:r.phase_id||'', tests:r.test_paths, revision:r.contract_revision,
      edit:canEdit ?
        auditContractForTask({roadmapId:r.id,files:[...r.code_paths,...r.test_paths],tests:r.test_paths}) : null};})
    .sort((a,b) => {
      const ar=rows.find(r=>r.id===a.id),br=rows.find(r=>r.id===b.id);
      return priorityRank(ar?.priority)-priorityRank(br?.priority)
        || String(ar?.phase_id||'').localeCompare(String(br?.phase_id||''))
        || a.id.localeCompare(b.id);
    });
}

// Coverage is not execution permission. Keep proof-only and blocked rows visible.
export function cloudCoverage(rows=flattenRoadmap(),truth=null){
  const plan=new Map(cloudPlan(rows).map(t=>[t.id,t]));
  return rows.map(row=>{
    const t=plan.get(row.id);
    const evidence=truth?.available===true?truth.items?.[row.id]?.truth:null;
    const route=t?(t.canEdit?'IMPLEMENT':'BASELINE_ONLY'):
      !isClosedRoadmapStatus(row.status)?'REVIEW':
      evidence==='VERIFIED_LIVE'?'VERIFIED':'RECHECK';
    return {id:row.id,status:row.status,route,evidence:evidence||'UNKNOWN',blockedBy:t?.blockedBy||[]};
  });
}

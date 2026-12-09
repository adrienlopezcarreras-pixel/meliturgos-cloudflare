// A staged repair is narrower than its original roadmap contract. Only the
// exact signed re-inspection bytes at the new candidate SHA are eligible.
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {normalizeMax2LocalFocus} from './max2-local-focus.js';
import {codeContractForRoadmapJob} from '../roadmap/roadmap-code-contracts.js';
const fail=code=>{throw Object.assign(Error(code),{code});};
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function max2RepairScope(job){
 const j=job?.result_json,m=j?.max2_repair_revision,b=j?.teacher_bridge,r=b?.request;
 if(!m)return null;
 const c=codeContractForRoadmapJob(job),paths=r?.spec?.allowed_paths,e=r?.inspection?.evidence;
 if(m.schema!=='mel.max2.repair-revision/v1'||m.executionPolicy!=='LOCAL_ONLY'||!sha(m.candidateSha)||
    !digest(m.revisionDigest)||r?.target_sha!==m.candidateSha||r?.request_id!==m.teacherRequestId||
    !c||!Array.isArray(paths)||paths.length<2||paths.length>5||
    new Set(paths).size!==paths.length||!paths.every(p=>[...c.code_paths,...c.test_paths].includes(p))||
    !paths.some(p=>c.code_paths.includes(p))||!paths.some(p=>c.test_paths.includes(p))||
    r.inspection?.status!=='COMPLETE'||r.inspection.candidate_sha!==m.candidateSha||
    !Array.isArray(e)||e.length!==paths.length)
  fail('MAX2_REPAIR_SIGNED_SCOPE_INVALID');
 const files=paths.map(path=>{
  const matches=e.filter(x=>x?.path===path);
  const x=matches[0];
  if(matches.length!==1||x.kind!=='CODE_READ'||x.source_ref!==m.candidateSha||!digest(x.sha)||
     !Number.isSafeInteger(x.bytes)||x.bytes<=0||x.bytes>200000)fail('MAX2_REPAIR_SIGNED_SCOPE_INVALID');
  return {path,sha256:x.sha,bytes:x.bytes};
 });
 const focus=normalizeMax2LocalFocus(r.spec.local_focus,{allowedPaths:paths,inspectedPaths:paths,candidateSha:m.candidateSha});
 return {schema:'mel.max2.repair-scope/v1',revisionDigest:m.revisionDigest,candidateSha:m.candidateSha,files,...(focus?{localFocus:focus}:{})};
}
export async function assertMax2RepairSourceBytes(scope,files){
 if(scope?.schema!=='mel.max2.repair-scope/v1'||!Array.isArray(scope.files)||!Array.isArray(files)||files.length!==scope.files.length)
  fail('MAX2_REPAIR_SOURCE_SCOPE_CHANGED');
 for(const expected of scope.files){
  const matches=files.filter(f=>f?.path===expected.path);
  const f=matches[0];
  if(matches.length!==1||typeof f.content!=='string'||new TextEncoder().encode(f.content).length!==expected.bytes||
     await planSha256(f.content)!==expected.sha256)fail('MAX2_REPAIR_SOURCE_SCOPE_CHANGED');
 }
 return true;
}

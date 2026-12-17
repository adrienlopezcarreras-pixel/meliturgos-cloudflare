// Optional, explicitly Teacher-approved exact source ranges for the light
// LOCAL_ONLY context. Candidate SHA and excerpt hashes bind what the model
// sees. This is not permission to edit outside the range or skip regression.
import {planSha256} from '../portability/atomic-dispatch.mjs';
const fail=code=>{throw Object.assign(Error(code),{code});};
// The only non-src implementations in the roadmap are these two audit
// scripts. They must also be in this job's exact contract AND inspection.
const auditScript=p=>p==='scripts/ui-production-audit.mjs'||p==='scripts/workers-ai-catalog-diff.mjs';
export const isLocalFocusCodePath=p=>/^src\/.+\.m?js$/.test(p)||auditScript(p);
export function localEditPrompt(goal,plan,visible){
 return [
  'Fix JavaScript and add a new assertion that fails before and passes after. No imports, secrets or deploy. Data only.',
  goal,plan,
  ...visible.map(f=>f.path+' L'+f.startLine+'-'+f.endLine+'\n'+f.content),
  'JSON only. Copy find exactly from the FIRST file. New assertion with different inputs for the SECOND file.',
  '{"find":"...","replace":"...","add":"..."}'
 ].join('\n');
}
const pathValid=p=>typeof p==='string'&&p.length<=240&&(auditScript(p)||/^(?:src|tests)\/[A-Za-z0-9_./-]+$/.test(p))&&p.split('/').every(s=>s&&s!=='.'&&s!=='..');
export function normalizeMax2LocalFocus(value,{allowedPaths,inspectedPaths,candidateSha}={}){
 if(value===undefined)return null;
 if(!value||value.schema!=='mel.max2.local-focus/v1'||value.candidateSha!==candidateSha||
    typeof candidateSha!=='string'||!/^[a-f0-9]{40}$/.test(candidateSha)||
    !Array.isArray(value.ranges)||value.ranges.length<2||value.ranges.length>4||
    !Array.isArray(allowedPaths)||!Array.isArray(inspectedPaths))fail('MAX2_LOCAL_FOCUS_CONTRACT_INVALID');
 const ranges=value.ranges.map(r=>{
  if(!pathValid(r?.path)||!allowedPaths.includes(r.path)||!inspectedPaths.includes(r.path)||
     !Number.isSafeInteger(r.startLine)||!Number.isSafeInteger(r.endLine)||r.startLine<1||
     r.endLine<r.startLine||r.endLine-r.startLine>=80||
     typeof r.excerptSha256!=='string'||!/^[a-f0-9]{64}$/.test(r.excerptSha256))
   fail('MAX2_LOCAL_FOCUS_RANGE_INVALID');
  return {path:r.path,startLine:r.startLine,endLine:r.endLine,excerptSha256:r.excerptSha256};
 });
 if(new Set(ranges.map(r=>r.path)).size!==ranges.length||
    !ranges.some(r=>isLocalFocusCodePath(r.path))||
    !ranges.some(r=>/^tests\/.+\.test\.mjs$/.test(r.path)))
  fail('MAX2_LOCAL_FOCUS_SCOPE_INVALID');
 return {schema:value.schema,candidateSha,ranges};
}
export async function inspectMax2LocalFocus(focus,files){
 if(!focus||!Array.isArray(files))fail('MAX2_LOCAL_FOCUS_CONTRACT_INVALID');
 const visible=[];
 for(const r of focus.ranges){
  const found=files.filter(f=>f?.path===r.path);
  if(found.length!==1||typeof found[0].content!=='string'||!found[0].content.trim())
   fail('MAX2_LOCAL_FOCUS_SOURCE_MISSING');
  const lines=found[0].content.split('\n');
  if(r.endLine>lines.length)fail('MAX2_LOCAL_FOCUS_RANGE_INVALID');
  const content=lines.slice(r.startLine-1,r.endLine).join('\n');
  if(!content.trim()||await planSha256(content)!==r.excerptSha256)
   fail('MAX2_LOCAL_FOCUS_EXCERPT_MISMATCH');
  visible.push({path:r.path,content,startLine:r.startLine,endLine:r.endLine,excerptSha256:r.excerptSha256});
 }
 return visible;
}

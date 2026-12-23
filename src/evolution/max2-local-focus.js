// Optional, explicitly Teacher-approved exact source ranges for the light
// LOCAL_ONLY context. Candidate SHA and excerpt hashes bind what the model
// sees. This is not permission to edit outside the range or skip regression.
import {boundaryObjective,reviewedReturn,suggestRegressionInput} from '../learning/max2-regression.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {directFlagCase,missingKeyCase} from '../learning/max2-lookup-case.js';
const fail=code=>{throw Object.assign(Error(code),{code});};
const bytes=v=>new TextEncoder().encode(v).length;
// The only non-src implementations in the roadmap are these two audit
// scripts. They must also be in this job's exact contract AND inspection.
const auditScript=p=>p==='scripts/ui-production-audit.mjs'||p==='scripts/workers-ai-catalog-diff.mjs';
export const isLocalFocusCodePath=p=>/^src\/.+\.m?js$/.test(p)||auditScript(p);
// A previous syntax error can guide a small exact replacement. The hint is
// extracted only from the NEW reviewed snippet, never from old model output.
function editInstruction(visible,feedback){
 if(feedback==='SYNTAX'||feedback==='SEARCH'){
  const source=visible[0].content;
  const targets=source.match(/(?:^|[;{}]\s*)return[ \t]+[\w$+*/().?:<>=!&|%, \t-]{1,48};/gm)||[];
  if(targets.length===1){
   const find=targets[0].slice(targets[0].indexOf('return'));
   return 'JSON only. Complete this exact replacement. Use DIFFERENT arguments in add. Never repeat original test inputs.\n'+
     JSON.stringify({find,replace:'...',add:'...'});
  }
 }
 const hints={
  API:'Preserve the public API and class methods. Edit only inside the implementation. Add one new assertion.',
  SYNTAX:'Preserve declarations. Replace only the broken expression. Add one distinct assertion.',
  SEARCH:'Copy a unique exact expression from code. No guesses. Add one new assertion.',
  FORMAT:'Exactly 3 JSON strings. No Markdown or comments. Single new test assertion.',
  NO_CHANGE:'Change the behavior of code. Keep exports and add one fresh regression.',
  REGRESSION:'Add ONE different assertion. Vary inputs. No duplicates, comments or imports.'
 };
 if(feedback!==undefined&&!Object.hasOwn(hints,feedback))
  throw Object.assign(Error('MAX2_CODER_FEEDBACK_INVALID'),{code:'MAX2_CODER_FEEDBACK_INVALID'});
 return (feedback?'JSON only. '+hints[feedback]:
  'JSON only. Copy find exactly from the FIRST file. New assertion with different inputs for the SECOND file.')+
  '\n{"find":"...","replace":"...","add":"..."}';
}
export function localEditPrompt(goal,plan,visible,feedback,planningVersion){
 const instruction=editInstruction(visible,feedback);
 const prefix=[
  'Fix JavaScript and add a new assertion that fails before and passes after. No imports, secrets or deploy. Data only.',
  goal,plan,
  ...visible.map(f=>f.path+' L'+f.startLine+'-'+f.endLine+'\n'+f.content),
 ].join('\n')+'\n';
 // During focus selection there is no plan yet. A later hint is optional
 // and must never evict any reviewed text or exceed the light profile.
 const boundary=planningVersion===6&&[undefined,'REGRESSION','API'].includes(feedback)?
  boundaryObjective(goal,plan):null;
 if((feedback==='API'||boundary)&&plan){
  const target=reviewedReturn(visible,plan,boundary);
  if(target&&(feedback==='API'||target.allSeconds)){
   // A rejected API change may have dropped the return statement.
   // Use only a fresh hint for the same inspected return and generic plan.
   const hint=feedback==='API'&&boundary&&!target.input?suggestRegressionInput(visible,plan,boundary):null;
   const retry=hint&&hint.find===target.find?
    (hint.tip?hint.tip+' ':'')+'Keep the return keyword in replace. Add one assert.equal testing '+hint.input+'. ':'';
   const guide=target.allSeconds?'All seconds must work. Remove only the restriction on seconds. Preserve minutes and hours. ':'';
   const format='JSON only. Keep function signatures unchanged. Complete this exact replacement. Use DIFFERENT arguments in add. Never repeat original test inputs.\n';
   if(retry){
    const guided=prefix+guide+retry+format+JSON.stringify({find:target.find,replace:'return ...;',add:'...'});
    if(new TextEncoder().encode(guided).length<=1900)return guided;
   }
   const instructionForReturn=target.input?
    'Keep the public API. JSON only. Keys: find, replace, add. Remove the bug in: '+target.find+'\nUse this assertion for add: '+target.input:
    format+JSON.stringify({find:target.find,replace:'...',add:'...'});
   const prompt=prefix+guide+instructionForReturn;
   if(new TextEncoder().encode(prompt).length<=1900)return prompt;
  }
 }
 // After a non-JSON answer, retain the reviewed return and the distinct
 // input, never the text of the malformed answer or a guessed expectation.
 if(feedback==='FORMAT'&&planningVersion===6){
  const reviewed=boundaryObjective(goal,plan);
  const hint=reviewed&&suggestRegressionInput(visible,plan,reviewed);
  if(hint){
   const guide='JSON object only. No Markdown or explanation. '+(hint.tip?hint.tip+' ':'')+
    'Complete both strings. Compute the expected result using the new implementation.';
   const prompt=prefix+guide+'\n'+JSON.stringify({find:hint.find,replace:'return ...;',add:'assert.equal('+hint.input+', ...);'});
   if(new TextEncoder().encode(prompt).length<=1900)return prompt;
  }
 }
 if(feedback===undefined||feedback==='REGRESSION'){
  const hint=suggestRegressionInput(visible,plan,boundary);
  if(hint){
   // At an exceptional input, retain the approved behavior next to the
   // sample. Never copy an old completion or a result into the test.
   const change=hint.edge&&plan.match(/^CHANGEMENTS:[ \t]*([\p{L}\p{N} ,.'’()-]{1,96})$/mu)?.[1];
   let guide;
   if(feedback==='REGRESSION')
    guide='JSON only. Complete this exact replacement. Add one assert.equal testing '+hint.input+'.';
   else if(hint.lastPart&&boundary)
    guide='JSON only. Complete this exact replacement. Use split then .pop() to get only the last part. Remember to compute the expected value for the NEW function. Add one assert.equal testing '+hint.input+'.';
   else if(hint.lastPart)
    guide='JSON only. Complete this exact replacement. Tip: arrays support .at(-1) for last. Add one assert.equal testing '+hint.input+'.';
   else if(change)
    guide='JSON only. Fix: '+change+'. Add assert.equal testing '+hint.input+'.';
   else
    guide='JSON only. Fix return. Trace '+hint.input+' with your NEW implementation (not the old one), add the correct assert.equal.';
   if(hint.preserve)
    guide='Use ?? for null and undefined. JSON only. Fix this return. In add use assert.equal to check that '+hint.input+' preserves '+hint.preserve+'.';
   else if(hint.nonnegative&&feedback==='REGRESSION')
    guide=hint.tip+' JSON only. Fix this return. In add, use assert.ok to check that '+hint.input+' is nonnegative.';
   else if(hint.tip)guide=hint.tip+(feedback==='REGRESSION'?
    ' JSON only. Recompute the result of '+hint.input+' with the fixed return. Add one assert.equal.':
    ' JSON only. Fix this return. Add one assert.equal testing '+hint.input+'.');
   if(hint.divisor)guide='Check only the denominator before division. Keep all other behavior. '+guide;
   const prompt=prefix+guide+'\n'+JSON.stringify({find:hint.find,replace:'...',add:'...'});
   if(new TextEncoder().encode(prompt).length<=1900)return prompt;
  }
 }
 if(feedback==='REGRESSION'||feedback==='SEARCH'||feedback==='FORMAT'){
  const flag=planningVersion===6?directFlagCase(visible,plan,goal):null;
  if(flag&&(feedback!=='FORMAT'||flag.template)){
   // A malformed answer often copies the previous label. Repeat only one
   // explicit status from the goal as data, never the proposed edit or test.
   const labels=feedback==='FORMAT'?[...goal.matchAll(/\b(?:doit être|must be) +([A-Z][A-Z0-9_-]{0,47})(?=[.,]|$)/g)]:[];
   const cue=labels.length===1?'Requested new status: '+labels[0][1]+'. ':'';
   const prompt=prefix+cue+'JSON only. Replace each ... with the requested quoted string. Fix this return and add ONE assertion testing '+flag.input+'.\n'+
    JSON.stringify({find:flag.find,replace:flag.template||'return ...;',add:'assert.equal('+flag.input+', ...);'});
   if(new TextEncoder().encode(prompt).length<=1900)return prompt;
  }
  const hint=feedback==='FORMAT'?null:missingKeyCase(visible,plan,goal);
  if(hint){
   const prompt=prefix+'JSON only. Fix this return. Add one assert.equal testing '+hint.input+'.\n'+
    JSON.stringify({find:hint.find,replace:'...',add:'...'});
   if(new TextEncoder().encode(prompt).length<=1900)return prompt;
  }
 }
 return prefix+instruction;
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

// Select already pinned, immutable excerpts for the transport envelope.
// This never expands a range, shortens source bytes or substitutes another file.
// Ranking only chooses an existing approved code/test pair that fits.
export async function selectMax2PinnedCodeExcerpts({goal,files,ranges,transportLimitBytes=1900}={}){
 if(typeof goal!=='string'||goal.length>4000||!Array.isArray(files)||!Array.isArray(ranges)||
    !Number.isSafeInteger(transportLimitBytes)||transportLimitBytes<=0||
    ranges.length<2||ranges.length>4)fail('MAX2_LOCAL_FOCUS_CONTRACT_INVALID');
 const terms=new Set(goal.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  .match(/[a-z0-9]{4,}/g)||[]);
 const selected=[];
 for(const range of ranges){
  if(!pathValid(range?.path)||typeof range?.startLine!=='number'||typeof range?.endLine!=='number')fail('MAX2_LOCAL_FOCUS_RANGE_INVALID');
  const found=files.filter(f=>f?.path===range.path);
  if(found.length!==1||typeof found[0].content!=='string')fail('MAX2_LOCAL_FOCUS_SOURCE_MISSING');
  const lines=found[0].content.split('\n');
  if(range.startLine<1||range.endLine<range.startLine||range.endLine>lines.length)fail('MAX2_LOCAL_FOCUS_RANGE_INVALID');
  const content=lines.slice(range.startLine-1,range.endLine).join('\n');
  if(!content.trim()||await planSha256(content)!==range.excerptSha256)fail('MAX2_LOCAL_FOCUS_EXCERPT_MISMATCH');
  const rank=[...terms].filter(term=>content.toLowerCase().includes(term)).length;
  selected.push({range,content,rank});
 }
 if(!selected.some(v=>isLocalFocusCodePath(v.range.path))||
    !selected.some(v=>/^tests\/.+\.test\.mjs$/.test(v.range.path)))fail('MAX2_LOCAL_FOCUS_SCOPE_INVALID');
 selected.sort((a,b)=>b.rank-a.rank||a.range.path.localeCompare(b.range.path)||a.range.startLine-b.range.startLine);
 const picked=[];
 let usedBytes=bytes(goal);
 for(const item of selected){
  const next=bytes(item.content)+2;
  if(usedBytes+next>transportLimitBytes)continue;
  picked.push(item.range);
  usedBytes+=next;
 }
 if(picked.length<2||!picked.some(v=>isLocalFocusCodePath(v.path))||
    !picked.some(v=>/^tests\/.+\.test\.mjs$/.test(v.path)))fail('MAX2_LOCAL_FOCUS_TRANSPORT_OVERFLOW');
 return picked.sort((a,b)=>ranges.indexOf(a)-ranges.indexOf(b));
}

// Build the smallest reviewable pair *before* Teacher approval. Source bytes
// stay in memory. Only line numbers, paths and hashes enter the request.
import {regressionAnchors} from '../learning/max2-regression.js';
import {codeContractForRoadmapJob,roadmapContractRevision} from '../roadmap/roadmap-code-contracts.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {isLocalFocusCodePath,localEditPrompt,normalizeMax2LocalFocus} from './max2-local-focus.js';

export function reviewedLocalContract(job){
 const context=job?.optional_context;
 const contract=codeContractForRoadmapJob(job);
 if(!contract||context.roadmap_contract_revision!==roadmapContractRevision(context.roadmap_id)||
    context.proof_recipe_only)return null;
 return contract;
}
export function initialLocalContract(job){
 const result=job?.result_json;
 if(result?.max2_repair_revision||result?.candidate_ci_failure||
    result?.dev_bridge?.needs_repair||result?.max2_implementation_intent||result?.implementation_proposal)return null;
 return reviewedLocalContract(job);
}

const bytes=s=>new TextEncoder().encode(s).length;
function words(text){
 return new Set(text.replace(/([a-z])([A-Z])/g,'$1 $2').normalize('NFD').replace(/\p{M}/gu,'')
  .toLowerCase().match(/[a-z0-9]{4,}/g)||[]);
}

// Rank executable anchors rather than showing the first lines of each file.
// Keep the exact original text including whitespace and CRLF. Tie breaks use
// contract order and source position, never the order of completed reads.
function anchors(paths,files,terms,maxBytes,test){
 const candidates=[];
 for(const path of paths){
  const matches=files.filter(f=>f.path===path);
  if(matches.length!==1||typeof matches[0].content!=='string'||matches[0].content.length>200_000)continue;
  const {content}=matches[0],lines=content.split('\n');
  const assertions=test?new Set(regressionAnchors(content).filter(r=>r.startLine===r.endLine).map(r=>r.startLine)):null;
  const counts=new Map();
  for(const line of lines)counts.set(line,(counts.get(line)||0)+1);
  for(let index=0;index<lines.length;index++){
   if(assertions&&!assertions.has(index+1))continue;
   const line=lines[index],trimmed=line.trim();
   if(trimmed.length<8||line.length>maxBytes||/^(?:\/\/|\/\*|\*|import\b|export\s*\{)/.test(trimmed)||
      counts.get(line)!==1||bytes(line)>maxBytes)continue;
   const symbols=words(line);
   let score=0;
   for(const word of symbols)if(terms.has(word))score+=3;
   if(test?/^(?:test|it)\s*\(|\bassert[.(]/.test(trimmed):/^(?:export |async |function |return |if\s*\()/.test(trimmed))score+=4;
   candidates.push({path,lines,index,score,symbols});
  }
 }
 return candidates.sort((a,b)=>b.score-a.score).slice(0,24);
}

function view(a){
 return {path:a.path,startLine:a.index+1,endLine:a.index+1,content:a.lines[a.index]};
}
function unique(file,text){
 const at=file.indexOf(text);
 return at>=0&&file.indexOf(text,at+1)<0;
}
export async function selectLocalCodeFocus({job,candidateSha,files,feedback}){
 const c=initialLocalContract(job);
 if(!c||!Array.isArray(files)||!job.goal)return null;
 const terms=words([c.title,...c.acceptance,...(c.focus_symbols||[]),job.goal].join(' '));
 // Reserve space for a concrete model plan. Actual messages are checked again
 // after Teacher feedback and after planning. No signed input is shortened.
 const room=1900-bytes(job.goal)-340;
 if(room<=0)return null;
 const code=anchors(c.code_paths.filter(isLocalFocusCodePath),files,terms,room,false);
 const tests=anchors(c.test_paths.filter(p=>/^tests\/.+\.test\.mjs$/.test(p)),files,terms,room,true);
 const fits=pair=>bytes(localEditPrompt('','',pair,feedback))<=room;
 let best=null;
 for(const a of code)for(const b of tests){
  let score=a.score+b.score;
  for(const word of b.symbols)if(a.symbols.has(word))score+=2;
  if(best&&score<=best.score)continue;
  const pair=[view(a),view(b)];
  if(!fits(pair)||!pair.every(v=>unique(files.find(f=>f.path===v.path).content,v.content)))continue;
  best={score,pair,anchors:[a,b]};
 }
 if(!best)return null;
 const {pair}=best;
 // Alternate both files and both directions so neither file monopolises the
 // bounded local context. Stop at full line boundaries, at most 80 lines.
 let advanced=true;
 while(advanced){
  advanced=false;
  for(const direction of [1,-1])for(const [i,v] of pair.entries()){
   const {lines}=best.anchors[i];
   const startLine=v.startLine+(direction<0?-1:0),endLine=v.endLine+(direction>0?1:0);
   if(startLine<1||endLine>lines.length||endLine-startLine>=80)continue;
   const content=lines.slice(startLine-1,endLine).join('\n');
   if(content.length>room)continue;
   const next={path:v.path,startLine,endLine,content};
   if(fits(pair.map((p,j)=>i===j?next:p))){pair[i]=next;advanced=true;}
  }
 }
 const ranges=await Promise.all(pair.map(async({content,...v})=>({...v,excerptSha256:await planSha256(content)})));
 return normalizeMax2LocalFocus({schema:'mel.max2.local-focus/v1',candidateSha,ranges},
  {allowedPaths:[...c.code_paths,...c.test_paths],inspectedPaths:files.map(f=>f.path),candidateSha});
}

// Build the smallest reviewable pair *before* Teacher approval. Source bytes
// stay in memory. Only line numbers, paths and hashes enter the request.
import {parse} from 'acorn';
import {regressionAnchors} from '../learning/max2-regression.js';
import {codeContractForRoadmapJob,roadmapContractRevision} from '../roadmap/roadmap-code-contracts.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {isLocalFocusCodePath,localEditPrompt,normalizeMax2LocalFocus} from './max2-local-focus.js';

// Reconstruct the scope in an already reviewed request. This declaration
// cannot authorize any action. The queue, planner and coder independently
// bind it to the persisted incident generation before using its paths.
export function incidentContract(job){
 const ctx=job?.optional_context,paths=ctx?.inspection_paths;
 if(job?.requested_by!=='mel-autonomy'||ctx?.source!=='error-ledger'||ctx.roadmap_id||
    ctx.priority!=='P0'||ctx.candidate_branch_only!==true||ctx.zero_added_cost!==true||ctx.rule!=='AI_COUNCIL_BEFORE_CODE'||
    !/^error-ledger-[a-f0-9]{32}$/.test(job.id)||!Array.isArray(paths)||paths.length>5||
    new Set(paths).size!==paths.length||paths.some(p=>typeof p!=='string'||p.split('/').includes('..')))return null;
 const code_paths=paths.filter(p=>/^src\/[a-zA-Z0-9_./-]+\.m?js$/.test(p));
 const test_paths=paths.filter(p=>/^tests\/[a-zA-Z0-9_./-]+\.test\.mjs$/.test(p));
 if(!code_paths.length||!test_paths.length||paths.length!==code_paths.length+test_paths.length)return null;
 return {title:'Correction locale',acceptance:[],code_paths,test_paths};
}

export function reviewedLocalContract(job){
 if(job?.optional_context?.source==='error-ledger')return incidentContract(job);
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
function standalone(text){
 try{
  return parse(text,{ecmaVersion:'latest',sourceType:'module',allowReturnOutsideFunction:true,
   allowSuperOutsideMethod:true}).body.some(n=>n.type!=='EmptyStatement'&&n.type!=='ImportDeclaration');
 }catch{return false;}
}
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
      counts.get(line)!==1||bytes(line)>maxBytes||!standalone(line))continue;
   const symbols=words(line);
   let score=0;
   for(const word of symbols)if(terms.has(word))score+=3;
   if(test?/^(?:test|it)\s*\(|\bassert[.(]/.test(trimmed):/^(?:export |async |function |return |if\s*\()/.test(trimmed))score+=4;
   candidates.push({path,lines,index,score,symbols});
  }
 }
 return candidates.sort((a,b)=>b.score-a.score).slice(0,24);
}

// The label only ranks assertions in an already reviewed file. Accept
// literal test names and adjacent line comments, never assertion values
// or text from the body. A marker does not extend to the next test.
function labeledTestBody(node,lines,id){
 if(node.type!=='CallExpression'||node.optional||node.callee.type!=='Identifier'||
    !['test','it'].includes(node.callee.name)||node.arguments.length!==2)return null;
 const [title,fn]=node.arguments;
 if(title.type!=='Literal'||typeof title.value!=='string'||
    !['ArrowFunctionExpression','FunctionExpression'].includes(fn.type)||fn.body.type!=='BlockStatement')return null;
 if(title.value.match(/[\w-]+/g)?.includes(id))return fn.body;
 const start=node.loc.start.line-1;
 if(lines[start].slice(0,node.loc.start.column).trim())return null;
 for(let i=start-1;i>=0&&i>=start-4;i--){
  const comment=lines[i].trimStart();
  if(!comment.startsWith('//'))break;
  if(comment.slice(2).trimStart().startsWith(id+':'))return fn.body;
 }
 return null;
}

function helperName(call,member){
 if(call?.type!=='CallExpression'||call.optional)return null;
 const target=call.callee;
 if(target.type==='Identifier')return target.name;
 if(member&&target.type==='MemberExpression'&&!target.computed&&target.object.type==='Identifier')
  return target.property.name;
 return null;
}

// Follow only a direct, adjacent const assignment in this test block.
// For example, an assertion on report.items.map(...) may observe the
// return value of the preceding const report = await readReport(...).
function previousResult(actual,previous){
 if(previous?.type!=='VariableDeclaration'||previous.kind!=='const'||previous.declarations.length!==1)return null;
 const [{id,init}]=previous.declarations;
 const call=init?.type==='AwaitExpression'?init.argument:init;
 if(id.type!=='Identifier')return null;
 let root=actual;
 while(root?.type==='MemberExpression'||root?.type==='CallExpression')root=root.object||root.callee;
 return root?.type==='Identifier'&&root.name===id.name?helperName(call,true):null;
}

// Link direct calls in a labeled test to a destructured, local import.
// Resolve only literal relative names in the same block, without loading a
// module or expanding the contract. Member calls can refer to other objects.
function localImportAliases(path,block){
 const aliases=new Map();
 for(const [index,decl] of block.body.entries()){
  if(decl.type!=='VariableDeclaration'||decl.kind!=='const'||decl.declarations.length!==1)continue;
  const [{id,init}]=decl.declarations;
  const source=init?.type==='AwaitExpression'?init.argument:null;
  if(id.type!=='ObjectPattern'||source?.type!=='ImportExpression'||source.options||
      source.source.type!=='Literal'||typeof source.source.value!=='string')continue;
  const spec=source.source.value;
  if(!/^(?:\.\/|(?:\.\.\/)+)[\w-]+(?:\/[\w-]+)*\.m?js$/.test(spec))continue;
  const base=path.split('/').slice(0,-1);
  const parts=spec.split('/');
  if(parts[0]==='.')parts.shift();
  while(parts[0]==='..'&&base.length){base.pop();parts.shift();}
  if(parts[0]==='..')continue;
  const resolved=base.concat(parts).join('/');
  for(const prop of id.properties){
   if(prop.type!=='Property'||prop.computed||prop.key.type!=='Identifier'||
      prop.value.type!=='Identifier'||prop.key.name===prop.value.name)continue;
   aliases.set(prop.value.name,{path:resolved,name:prop.key.name,index});
  }
 }
 return aliases;
}

// Only expand into complete siblings of the selected statement. Crossing
// into the next block can give the model a header without an implementation,
// or move an assertion into a different test. All locations remain original.
function statementAnchors(paths,files,terms,maxBytes,test,focusSymbols,missionId,imports=[],incidentCode){
 const candidates=[];
 for(const path of paths){
  const matches=files.filter(f=>f.path===path);
  if(matches.length!==1||typeof matches[0].content!=='string'||matches[0].content.length>200_000)continue;
  const {content}=matches[0],lines=content.split('\n');
  let root;
  // Only rank exact string tokens in the inspected statement. Comments,
  // similar names and error codes in the incident detail are not evidence.
  const markers=[];
  const onToken=incidentCode?token=>{
   if(token.type.label==='string'&&token.value===incidentCode)markers.push(token.start);
  }:undefined;
  try{root=parse(content,{ecmaVersion:'latest',sourceType:'module',locations:true,onToken});}catch{continue;}
  const checks=test?new Set(regressionAnchors(content).map(r=>r.text)):null;
  const labeled=new WeakSet(),enclosing=new WeakMap();
  const exports=new Map();
  if(!test&&imports.length)for(const part of root.body){
   if(part.type==='ExportNamedDeclaration'&&part.declaration?.type==='FunctionDeclaration')
    exports.set(part.declaration.body,part.declaration.id.name);
  }
  const stack=[root];
  while(stack.length){
   const node=stack.pop();
   if(!test&&node.type==='FunctionDeclaration')enclosing.set(node.body,node.id?.name);
   if(test&&missionId){
    const body=labeledTestBody(node,lines,missionId);
    if(body)labeled.add(body);
   }
   if(node.type==='Program'||node.type==='BlockStatement'){
    const aliases=labeled.has(node)?localImportAliases(path,node):null;
    const siblings=node.body.map((part,index)=>{
     const {start,end}=part.loc;
     if(end.line-start.line>=80||part.end-part.start>maxBytes||
        /^(?:ImportDeclaration|ExportAllDeclaration|EmptyStatement|DebuggerStatement|BreakStatement|ContinueStatement)$/.test(part.type)||
        part.directive||part.type==='ExportNamedDeclaration'&&!part.declaration||
        lines[start.line-1].slice(0,start.column).trim()||lines[end.line-1].slice(end.column).trim())return null;
     const text=lines.slice(start.line-1,end.line).join('\n');
     if(bytes(text)>maxBytes)return null;
     // A block containing a loop exit, private name, etc. can be valid only
     // inside its enclosing construct. Do not present it as standalone code.
     if(/\b(?:continue|break|yield)\b|#|new\.target/.test(text)){
      try{parse(text,{ecmaVersion:'latest',sourceType:'module',allowReturnOutsideFunction:true,allowSuperOutsideMethod:true});}
      catch{return null;}
     }
     const declaration=part.declaration||part;
     let actual=part.expression?.arguments?.[0];
     while(actual?.type==='MemberExpression'||actual?.type==='AwaitExpression')
      actual=actual.object||actual.argument;
     const assigned=labeled.has(node)?previousResult(actual,node.body[index-1]):null;
     const called=assigned||helperName(actual,labeled.has(node));
     const alias=aliases?.get(helperName(actual,false));
     const target=alias&&alias.index<index?
      {...alias,inline:actual.arguments.length===1&&actual.arguments[0].type==='ObjectExpression'}:null;
     const exported=exports.get(node)||(node===root&&part.type==='ExportNamedDeclaration'&&
      declaration.type==='FunctionDeclaration'?declaration.id.name:null);
     const guard=part.type==='IfStatement'&&!part.alternate&&part.consequent.type==='ReturnStatement';
     return {startLine:start.line,endLine:end.line,text,called,target,exported,guard,declared:declaration.id?.name,
      ownScope:declaration.type==='FunctionDeclaration'||declaration.type==='ClassDeclaration',
      incident:markers.some(pos=>pos>=part.start&&pos<part.end),
      check:checks?.has(content.slice(part.start,part.end))};
    });
    for(const [index,unit] of siblings.entries()){
     if(!unit||test&&!unit.check||unit.text.trim().length<8)continue;
     const symbols=words(unit.text);
     let score=unit.ownScope?6:4;
     if(labeled.has(node))score+=64;
     for(const word of symbols)if(terms.has(word))score+=3;
     const names=new Set(unit.text.match(/\b(?:[a-z]+[A-Z][\w$]*|[A-Z_]{6,}|[a-z]+_[a-z_]+)\b/g)||[]);
     for(const name of focusSymbols)if(names.has(name))score+=8;
     // Preserve matching exports through the bounded shortlist. Attribute
     // the actual score only to the test that imported this implementation.
     const linked=unit.exported&&imports.some(t=>t.path===path&&t.name===unit.exported);
     candidates.push({path,lines,index,siblings,score,symbols,names,linked,incident:unit.incident,
      exported:unit.exported,target:unit.target,
      called:unit.called,declared:unit.declared,enclosing:enclosing.get(node)});
    }
   }
   for(const value of Object.values(node)){
    if(Array.isArray(value)){for(const part of value)if(part?.type)stack.push(part);}
    else if(value?.type)stack.push(value);
   }
  }
 }
 candidates.sort((a,b)=>Number(b.incident)-Number(a.incident)||b.score-a.score||paths.indexOf(a.path)-paths.indexOf(b.path)||
  a.siblings[a.index].startLine-b.siblings[b.index].startLine);
 const ranked=candidates.slice(0,24);
 // Keep the original choices if the imported pair cannot fit together.
 if(imports.length)ranked.push(...candidates.slice(24).filter(c=>c.linked).slice(0,8));
 return ranked;
}

function extend(a,v,direction,test){
 const {lines,siblings}=a;
 let startLine=v.startLine+(direction<0?-1:0),endLine=v.endLine+(direction>0?1:0);
 if(siblings){
  const current=siblings[a.index];
  if(current.ownScope||test&&direction>0)return null;
  const index=siblings.findIndex(s=>direction<0?s?.startLine===v.startLine:s?.endLine===v.endLine);
  if(index<0)return null;
  const other=siblings[index+direction];
  if(!other||other.ownScope||test&&other.check)return null;
  if(direction<0)startLine=other.startLine;else endLine=other.endLine;
 }
 if(startLine<1||endLine>lines.length||endLine-startLine>=80)return null;
 const content=lines.slice(startLine-1,endLine).join('\n');
 return standalone(content)?{path:v.path,startLine,endLine,content}:null;
}

function view(a){
 if(a.siblings){
  const {startLine,endLine,text}=a.siblings[a.index];
  return {path:a.path,startLine,endLine,content:text};
 }
 return {path:a.path,startLine:a.index+1,endLine:a.index+1,content:a.lines[a.index]};
}
function unique(file,text){
 const at=file.indexOf(text);
 return at>=0&&file.indexOf(text,at+1)<0;
}
export async function selectLocalCodeFocus({job,candidateSha,files,feedback,productionContract}){
 const c=initialLocalContract(job);
 if(!c||!Array.isArray(files)||!job.goal)return null;
 const id=job.optional_context.roadmap_id;
 const missionId=job.goal.startsWith('['+id+'] ')?id:null;
 // The ledger freezes this header before admission. This hint can rank
 // existing candidates only. It never supplies a path or expands the budget.
 const incidentCode=job.optional_context.source==='error-ledger'
  ?/^Corriger l’erreur (MAX2_[A-Z0-9_]{1,90}) sur max2\/local \(/.exec(job.goal)?.[1]:undefined;
 const terms=words([c.title,...c.acceptance,...(c.focus_symbols||[]),job.goal].join(' '));
 // Reserve space for a concrete model plan. Actual messages are checked again
 // after Teacher feedback and after planning. No signed input is shortened.
 // Reserve the compact teaching suffix for new reviewed missions only.
 if(productionContract!==undefined&&productionContract!==1)return null;
 // A recorded code recovery attempt is a reason to leave more room for
 // corrective guidance on the next inspection, not to expand edit scope.
 const attempt=job.result_json?.max2_code_recovery?.attempt;
 const recoveryReserve=Number.isSafeInteger(attempt)&&attempt>0?Math.min(attempt,3)*48:0;
 const teachingReserve=productionContract===1?64+recoveryReserve:0;
 const room=1900-bytes(job.goal)-(job.optional_context.source==='error-ledger'?630:340)-teachingReserve;
 if(room<=0)return null;
 const named=new Set(job.goal.match(/[A-Za-z_$][\w$]{3,}/g)||[]);
 const fits=pair=>bytes(localEditPrompt('','',pair,feedback))<=room;
 let best=null;
 // Retain the line-based fallback for an incomplete module or a contract
 // whose smallest complete statement exceeds the transport budget.
 for(const select of [statementAnchors,anchors]){
  const tests=select(c.test_paths.filter(p=>/^tests\/.+\.test\.mjs$/.test(p)),files,terms,room,true,c.focus_symbols||[],missionId,[],incidentCode);
  const imports=tests.map(b=>b.target).filter(Boolean);
  const code=select(c.code_paths.filter(isLocalFocusCodePath),files,terms,room,false,c.focus_symbols||[],null,imports,incidentCode);
  for(const a of code)for(const b of tests){
   let score=a.score+b.score;
   if(a.declared&&named.has(a.declared))score+=32;
   const imported=b.target&&a.path===b.target.path&&a.exported===b.target.name;
   if(imported)score+=b.target.inline?44:40;
   else if(a.declared&&a.declared===b.called)score+=24;
   else if(b.called&&a.enclosing===b.called)score+=16;
   if(a.names)for(const name of b.names)if(a.names.has(name))score+=8;
   for(const word of b.symbols)if(a.symbols.has(word))score+=2;
   const matches=Number(!!a.incident)+Number(!!b.incident);
   if(best&&(matches<best.matches||matches===best.matches&&score<=best.score))continue;
   const pair=[view(a),view(b)];
   if(!fits(pair)||!pair.every(v=>unique(files.find(f=>f.path===v.path).content,v.content)))continue;
   best={score,matches,pair,anchors:[a,b],leadGuard:imported&&a.siblings[a.index].guard};
  }
  if(best)break;
 }
 if(!best)return null;
 const {pair}=best;
 // Alternate both files and both directions so neither file monopolises the
 // bounded local context. Stop at full line boundaries, at most 80 lines.
 let advanced=true;
 while(advanced){
  advanced=false;
  for(const direction of [1,-1])for(const [i,v] of pair.entries()){
   // Keep a linked early return first. An unrelated declaration before
   // it can otherwise become the model's exact replacement target.
   if(best.leadGuard&&i===0&&direction<0)continue;
   const next=extend(best.anchors[i],v,direction,i===1);
   if(!next||next.content.length>room)continue;
   if(unique(files.find(f=>f.path===next.path).content,next.content)&&
      fits(pair.map((p,j)=>i===j?next:p))){pair[i]=next;advanced=true;}
  }
 }
 const ranges=await Promise.all(pair.map(async({content,...v})=>({...v,excerptSha256:await planSha256(content)})));
 return normalizeMax2LocalFocus({schema:'mel.max2.local-focus/v1',candidateSha,ranges},
  {allowedPaths:[...c.code_paths,...c.test_paths],inspectedPaths:files.map(f=>f.path),candidateSha});
}

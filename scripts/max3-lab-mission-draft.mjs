// Offline owner-review dossier for one canonical inference or reviewed Git edit. This code
// never signs, grants authority, writes a DB, schedules, dispatches or runs MiMo.
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,realpathSync,lstatSync} from 'node:fs';
import {isAbsolute,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parse,version as acornVersion} from 'acorn';
import {flattenRoadmap} from '../src/roadmap/master-roadmap.js';
import {roadmapCodeMissionContext,roadmapCodeMissionGoal} from '../src/evolution/roadmap-code-missions.js';
import {prepareRoadmapTask} from '../src/max3/roadmap-task.js';
import {auditContractForTask,buildAuditPrompt} from '../src/max3/audit-edit-contracts.js';
import {GIT_ACTION,validLabGitPayload} from '../src/max3/lab-git-contract.js';
import {fitsCoderPrompt} from '../src/max3/context-budget.js';
import {nativeAdmissionScope} from './max3-native-supervisor-admission.mjs';
import {LAB_LAUNCH_APPROVAL_SCHEMA,labLaunchApprovalTranscript} from './max3-lab-owner-approval.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const hex=(s,n)=>typeof s==='string'&&s.length===n&&!/[^a-f0-9]/.test(s)&&!/^0+$/.test(s);
const fail=code=>{throw new Error('MAX3_LAB_DRAFT_'+code);};
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
function pinnedGitBlob(root,sha,path){
  if(typeof root!=='string'||!isAbsolute(root)||resolve(root)!==root||realpathSync.native(root)!==root||!lstatSync(root).isDirectory()||
     !hex(sha,40)||! /^(?:src|scripts)\/[A-Za-z0-9_./-]+\.m?js$/.test(path)||path.split('/').includes('..'))fail('SOURCE_REFUSED');
  // No shell, filters, replacement objects, hooks, remote fetching or writes.
  const env={PATH:process.env.PATH||'',SystemRoot:process.env.SystemRoot||'',WINDIR:process.env.WINDIR||'',GIT_CONFIG_NOSYSTEM:'1',
    GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',GIT_PROTOCOL_FROM_USER:'0'};
  const git=(...args)=>execFileSync('git',['--no-replace-objects','-C',root,...args],{env,timeout:10000,maxBuffer:2*1024*1024,windowsHide:true,stdio:['ignore','pipe','pipe']});
  if(git('cat-file','-t',sha).toString('ascii').trim()!=='commit')fail('SOURCE_REFUSED');
  const tree=git('ls-tree','-z',sha,'--',path).toString('utf8');
  const record=/^100(?:644|755) blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(tree);
  if(!record||record[2]!==path)fail('SOURCE_REFUSED');
  const content=git('cat-file','blob',record[1]);
  if(!content.length||content.length>1024*1024)fail('SOURCE_REFUSED');
  const oid=createHash('sha1').update('blob '+content.length+'\0').update(content).digest('hex');
  if(oid!==record[1])fail('SOURCE_REFUSED');
  return {bytes:content,blobSha:oid};
}
const inputs=['sourceRoot','baseSha','binding','roadmapId','ownerId','repository','baseRef','modelDigest','transportPin','supervisorPin','ownerPin'];
export async function prepareLabMissionDraft(options){
 const git=exact(options,[...inputs,'reviewedProposal','signerFingerprint']);
 if((!git&&!exact(options,inputs))||acornVersion!=='8.15.0')fail('INPUT_REFUSED');
 const {sourceRoot,baseSha,binding,roadmapId,ownerId,repository,baseRef,modelDigest,transportPin,supervisorPin,ownerPin}=options;
 if(!hex(baseSha,40)||![modelDigest,transportPin,supervisorPin,ownerPin].every(p=>hex(p,64))||
   typeof ownerId!=='string'||!/^max3-lab-[a-z0-9-]{1,60}$/.test(ownerId)||
   typeof repository!=='string'||! /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)||repository.length>256||
   typeof baseRef!=='string'||! /^[A-Za-z0-9_.\/-]{1,256}$/.test(baseRef)||baseRef.includes('..'))fail('INPUT_REFUSED');
 const scope=nativeAdmissionScope(binding).toString('hex');
 const item=flattenRoadmap().find(row=>row.id===roadmapId);
 if(!item)fail('ROADMAP_REFUSED');
 const jobId='lab-job-'+randomUUID(),commandId='lab-command-'+randomUUID(),sessionId='lab-session-'+randomUUID();
 const job={id:jobId,requested_by:'mel-autonomy',status:'QUEUED',goal:roadmapCodeMissionGoal(item),
   optional_context:{roadmap_id:item.id,...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof,source:'autonomy-supervisor'}};
 const task=await prepareRoadmapTask({get:async id=>id===jobId?job:null},jobId);
 const contract=auditContractForTask(task);
 if(!contract)fail('CONTRACT_REFUSED');
 const {bytes,blobSha}=pinnedGitBlob(sourceRoot,baseSha,contract.path);
 const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 if(source.split(contract.before).length!==2)fail('SOURCE_CHANGED');
 const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
 const defs=ast.body.map(node=>node.type==='ExportNamedDeclaration'?node.declaration:node).filter(node=>
   node?.type==='VariableDeclaration'&&node.declarations.some(decl=>decl.id?.name===contract.contextSymbol)||
   node?.type==='FunctionDeclaration'&&node.id?.name===contract.contextSymbol);
 if(defs.length!==1)fail('SOURCE_CHANGED');
 const content=buildAuditPrompt(contract,source.slice(defs[0].start,defs[0].end));
 if(!fitsCoderPrompt(content,{scoped:true}))fail('PROMPT_REFUSED');
 const now=Date.now(),deadline=now+120000;
 const plan={schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,origin_engine:'MAX3',
   steps:[{id:'sovereignty-1',action:'sovereignty.ai.invoke',payload:{max3_job_id:jobId,max3_base_sha:baseSha,max3_worker_sha:binding.source_sha,
     max3_roadmap_id:task.roadmapId,model:'mimo-v2.6:9b-q4_K_M',model_digest:modelDigest,local_only:true,required_compute_profile:'performance',
     messages:[{role:'user',content}],temperature:0,max_tokens:256,owner_inference_deadline_ms:deadline}}]};
 if(git){
   const payload={max3_job_id:jobId,max3_base_sha:baseSha,max3_worker_sha:binding.source_sha,
     max3_roadmap_id:task.roadmapId,repository,branch:baseRef,proposal:options.reviewedProposal,
     max3_signer_fingerprint:options.signerFingerprint,required_compute_profile:'performance',owner_inference_deadline_ms:deadline};
   if(!await validLabGitPayload(payload))fail('GIT_PROPOSAL_REFUSED');
   plan.steps=[{id:'sovereignty-1',action:GIT_ACTION,payload}];
 }
 const planJson=JSON.stringify(plan);
 const approval={schema:LAB_LAUNCH_APPROVAL_SCHEMA,scope_sha256:scope,supervisor_public_key_sha256:supervisorPin,owner_public_key_sha256:ownerPin,
   owner_id:ownerId,repository,base_ref:baseRef,model_digest:modelDigest,transport_key_sha256:transportPin,command_id:commandId,
   plan_sha256:hash(planJson),nonce:randomBytes(32).toString('hex'),issued_at:now,expires_at:deadline};
 // The plan's owner_authorized field is a protocol declaration only; this
 // dossier deliberately contains neither an owner signature nor authority.
 return {schema:'mel.max3.lab-mission-draft.v1',status:'UNSIGNED_REVIEW_ONLY',binding:{...binding},source:{base_sha:baseSha,path:contract.path,
   blob_sha:blobSha,sha256:hash(bytes)},job,task,command_id:commandId,session_id:sessionId,plan_json:planJson,
   unsigned_approval:approval,approval_transcript_sha256:hash(labLaunchApprovalTranscript(approval))};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
   if(process.argv.length!==3||!isAbsolute(process.argv[2]))fail('INPUT_REFUSED');
   const bytes=readFileSync(process.argv[2]);
   if(!bytes.length||bytes.length>16384)fail('INPUT_REFUSED');
   const draft=await prepareLabMissionDraft(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
   process.stdout.write(JSON.stringify(draft)+'\n');
 }catch{process.stderr.write('MAX3_LAB_DRAFT_REFUSED\n');process.exitCode=2;}
}

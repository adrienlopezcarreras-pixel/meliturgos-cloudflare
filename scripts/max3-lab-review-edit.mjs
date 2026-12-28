// Read-only handoff. The caller supplies the independently verified launch
// and terminal receipts. This neither grants authority nor queues a command.
import {verifyLabLaunchApproval} from './max3-lab-owner-approval.mjs';
import {createHash} from 'node:crypto';
import {auditEditContract, auditProposalMatches} from '../src/max3/audit-edit-contracts.js';
import {evaluateOptionalAiResultProof} from '../src/devices/companion-compute-admission.js';

const digest=(bytes,algorithm='sha256')=>createHash(algorithm).update(bytes).digest('hex');
const refuse=()=>{throw new Error('MAX3_LAB_EDIT_REVIEW_REFUSED');};
const pin=(s,n)=>typeof s==='string'&&s.length===n&&!/[^a-f0-9]/.test(s)&&!/^0+$/.test(s);
export async function reviewLabEdit({row,receipt,authority,roadmapId,source,sourceBytes}={}){
  let proof;
  try { proof=verifyLabLaunchApproval(authority); } catch { refuse(); }
  const {binding,approval:launch}=authority;
  if(!row||!receipt||!launch||!source||!Buffer.isBuffer(sourceBytes)||
    receipt.schema!=='mel.max3.lab-worker-database-receipt.v1'||receipt.status!=='SUCCEEDED'||
    row.status!=='SUCCEEDED'||row.error_code!==null||
    typeof row.id!=='string'||!row.id||row.id!==receipt.command_id||row.id!==launch.command_id||
    !row.device_id||row.device_id!==binding.device_id||
    !pin(receipt.approval_sha256,64)||receipt.approval_sha256!==proof.id||
    !pin(binding.source_sha,40)||receipt.source_sha!==binding.source_sha||
    !pin(launch.model_digest,64)||!pin(source.base_sha,40)||
    ![row.claimed_at,row.finished_at,launch.issued_at,launch.expires_at].every(Number.isSafeInteger)||
    launch.issued_at>row.claimed_at||row.claimed_at>row.finished_at||
    row.finished_at>Date.now()||row.finished_at>=launch.expires_at||row.finished_at!==receipt.finished_at||
    typeof row.plan_json!=='string'||typeof row.result_json!=='string'||
    digest(row.plan_json)!==receipt.plan_sha256||receipt.plan_sha256!==launch.plan_sha256||
    digest(row.result_json)!==receipt.result_sha256)refuse();
  let plan,result;
  try{plan=JSON.parse(row.plan_json);result=JSON.parse(row.result_json);}catch{refuse();}
  const step=plan?.steps?.[0],p=step?.payload;
  if(plan?.origin_engine!=='MAX3'||plan.internal_executor!==true||plan.owner_authorized!==true||
    !Array.isArray(plan.steps)||plan.steps.length!==1||step?.action!=='sovereignty.ai.invoke'||
    p?.local_only!==true||p.model!=='mimo-v2.6:9b-q4_K_M'||p.model_digest!==launch.model_digest||
    p.owner_inference_deadline_ms!==launch.expires_at||p.max3_worker_sha!==binding.source_sha||
    p.max3_base_sha!==source.base_sha||p.max3_roadmap_id!==roadmapId||
    !evaluateOptionalAiResultProof({plan,result}).ok)refuse();
  const contract=auditEditContract(p.max3_roadmap_id);
  if(!contract||contract.path!==source.path||digest(sourceBytes)!==source.sha256||
    digest(Buffer.concat([Buffer.from('blob '+sourceBytes.length+'\0'),sourceBytes]),'sha1')!==source.blob_sha)refuse();
  // Caller must resolve source independently at the approved base SHA.
  // Never apply bytes from the model as a patch or run the returned text.
  const original=sourceBytes.toString('utf8');
  if(!Buffer.from(original).equals(sourceBytes)||original.split(contract.before).length!==2)refuse();
  const raw=result.outputs[0].text.trim();
  const fenced=/^```(?:javascript|js)?\s*\n([\s\S]*?)\n```$/i.exec(raw);
  const after=fenced?fenced[1].trim():raw;
  const commandId=row.id,resultSha=receipt.result_sha256;
  const proposal=Object.freeze({base_sha:source.base_sha,worker_sha:binding.source_sha,
    path:contract.path,before:contract.before,after});
  if(/\/\/|\/\*/.test(after)||/[\r\n\u2028\u2029\0]/.test(after)||!await auditProposalMatches(contract,proposal))refuse();
  if(!proof.isLive())refuse();
  return Object.freeze({status:'REVIEW_ONLY',mission_completed:false,git_authorized:false,
    command_id:commandId,roadmap_id:contract.roadmapId,result_sha256:resultSha,proposal});
}

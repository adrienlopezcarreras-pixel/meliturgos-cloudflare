import {auditEditContract,auditProposalMatches} from './audit-edit-contracts.js';

export const GIT_ACTION='sovereignty.source_control.max3_audit';
export const labGitId=id=>typeof id==='string'&&/^lab-command-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)&&id.length===48;
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const sha=v=>typeof v==='string'&&v.length===40&&/^[a-f0-9]+$/.test(v)&&!/^0+$/.test(v);

export async function validLabGitPayload(p){
 return exact(p,['max3_job_id','max3_roadmap_id','max3_base_sha','max3_worker_sha','max3_signer_fingerprint',
   'repository','branch','proposal','owner_inference_deadline_ms','required_compute_profile'])&&
   typeof p.max3_job_id==='string'&&typeof p.max3_roadmap_id==='string'&&
   sha(p.max3_base_sha)&&sha(p.max3_worker_sha)&&p.required_compute_profile==='performance'&&
   Number.isSafeInteger(p.owner_inference_deadline_ms)&&
   typeof p.max3_signer_fingerprint==='string'&&/^SHA256:[A-Za-z0-9+/]{43}$/.test(p.max3_signer_fingerprint)&&
   typeof p.repository==='string'&&/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(p.repository)&&
   typeof p.branch==='string'&&/^candidate\/[A-Za-z0-9._/-]+$/.test(p.branch)&&!p.branch.includes('..')&&!p.branch.includes('//')&&
   exact(p.proposal,['base_sha','worker_sha','path','before','after'])&&
   p.proposal.base_sha===p.max3_base_sha&&p.proposal.worker_sha===p.max3_worker_sha&&
   await auditProposalMatches(auditEditContract(p.max3_roadmap_id),p.proposal);
}

export function testEvidence(id,p,tree){
 const c=auditEditContract(p.max3_roadmap_id);
 return {type:'result',action:GIT_ACTION,command_id:id,base_sha:p.max3_base_sha,worker_sha:p.max3_worker_sha,
   path:c.path,roadmap_id:c.roadmapId,tree_sha:tree,tests:c.tests};
}
export function matchesEvidence(result,id,p,commit){
 if(!exact(result,['outputs','active_window'])||result.active_window!==null||
    !Array.isArray(result.outputs)||result.outputs.length!==1)return false;
 const out=result.outputs[0];
 if(!sha(out?.tree_sha))return false;
 const expected=testEvidence(id,p,out.tree_sha);
 if(commit!==undefined){
   if(!sha(commit)||commit===p.max3_base_sha)return false;
   Object.assign(expected,{commit_sha:commit,result_ref:'refs/max3/'+id,signature_verified:true,signer_fingerprint:p.max3_signer_fingerprint});
 }
 return exact(out,Object.keys(expected))&&Object.entries(expected).every(([k,v])=>JSON.stringify(out[k])===JSON.stringify(v));
}

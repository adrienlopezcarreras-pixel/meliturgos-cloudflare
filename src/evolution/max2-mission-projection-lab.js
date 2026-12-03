// Synthetic mission projection only: no admission, mutation, provider calls,
// release, or production acceptance. The ordered proof prefix is replayable.
import {inspectReservationLedger} from './max2-reservation-lab.js';
const PHASES=['INSPECT','PLAN','IMPLEMENT','QUALIFY'];
const MODES=['deterministic','cloud','cloud','deterministic'];
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const uint=x=>Number.isSafeInteger(x)&&x>=0;
const wait=code=>({kind:'WAIT',code});
function validPlan(p){
 return p?.schema==='mel.max2.synthetic-mission/v1'&&typeof p.jobId==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(p.jobId)
  &&uint(p.jobRevision)&&p.jobRevision>0&&sha(p.authorizedSha)&&digest(p.inputDigest)
  &&Array.isArray(p.steps)&&p.steps.length===4
  &&p.steps.every((s,i)=>s?.phase===PHASES[i]&&s.execution===MODES[i]&&digest(s.requestDigest)
   &&uint(s.estimate)&&(s.execution==='cloud'?s.estimate>0:s.estimate===0))
  &&new Set(p.steps.map(s=>s.requestDigest)).size===4
  &&uint(p.steps.reduce((n,s)=>n+s.estimate,0));
}
const reserveAfter=(p,i)=>p.steps.slice(i+1).reduce((n,s)=>n+s.estimate,0);
function identity(p,s){
 return {jobId:p.jobId,jobRevision:p.jobRevision,authorizedSha:p.authorizedSha,phase:s.phase,requestDigest:s.requestDigest};
}
const keyOf=(p,s)=>JSON.stringify([p.jobId,p.authorizedSha,s.phase,s.requestDigest]);
const same=(a,b)=>Object.keys(b).every(k=>a?.[k]===b[k]);

// Shared verifier accepts only a caller-verified receipt lookup; no authority.
export function verifyMax2SyntheticProofPrefix(plan,proofs,findReceipt){
 if(!validPlan(plan))return wait('MISSION_PLAN_INVALID');
 if(!Array.isArray(proofs)||proofs.length>4)return wait('PROOF_PREFIX_INVALID');
 if(typeof findReceipt!=='function')return wait('RECEIPT_LOOKUP_INVALID');
 let previous=plan.inputDigest,planDigest=null,candidateSha=null,spent=0;
 for(let i=0;i<proofs.length;i++){
  const s=plan.steps[i],p=proofs[i];
  if(p?.schema!=='mel.max2.synthetic-phase-proof/v1'||!same(p,identity(plan,s))
    ||p.inputDigest!==previous||!digest(p.outputDigest)||!digest(p.evidenceDigest)||p.passed!==true)return wait('PHASE_PROOF_INVALID');
  if(s.execution==='cloud'){
   const receipt=findReceipt(s);
   if(!receipt||receipt.status!=='SETTLED'||!same(receipt,identity(plan,s))
    ||receipt.estimate!==s.estimate||receipt.completionReserve!==reserveAfter(plan,i)
    ||receipt.evidenceDigest!==p.evidenceDigest)return wait('SETTLED_RECEIPT_REQUIRED');
   spent+=receipt.actualCost;
   if(!uint(spent))return wait('MISSION_COST_INVALID');
  }
  if(s.phase==='PLAN')planDigest=p.outputDigest;
  if(s.phase==='IMPLEMENT'){
   if(!sha(p.candidateSha)||p.teacherApprovedPlanDigest!==planDigest)return wait('IMPLEMENTATION_GATE_REQUIRED');
   candidateSha=p.candidateSha;
  }
  if(s.phase==='QUALIFY'){
   if(p.candidateSha!==candidateSha||p.testedSha!==candidateSha||p.councilApprovedSha!==candidateSha
     ||p.testsPassed!==true||!digest(p.qualificationDigest))return wait('EXACT_CANDIDATE_QUALIFICATION_REQUIRED');
  }
  previous=p.outputDigest;
 }
 return {kind:'VERIFIED_PREFIX',previous,candidateSha,spent};
}

export function projectMax2SyntheticMission(plan,proofs,ledger){
 const usage=inspectReservationLedger(ledger);
 if(!usage)return wait('LEDGER_INVALID');
 const verified=verifyMax2SyntheticProofPrefix(plan,proofs,s=>ledger.receipts.find(e=>e.key===keyOf(plan,s)));
 if(verified.kind!=='VERIFIED_PREFIX')return verified;
 const {previous,candidateSha,spent}=verified;
 if(proofs.length===4){
  // Synthetic evidence only. Never return a production job status.
  return {kind:'SYNTHETIC_MISSION_QUALIFIED',jobId:plan.jobId,candidateSha,actualNeurons:spent,proofCount:4};
 }
 const i=proofs.length,s=plan.steps[i];
 const request={...identity(plan,s),estimate:s.estimate,completionReserve:reserveAfter(plan,i)};
 const existing=ledger.receipts.find(e=>e.key===keyOf(plan,s));
 if(s.execution==='cloud'&&existing){
  if(!same(existing,request))return wait('REQUEST_CONTEXT_CHANGED');
  return {kind:'AWAIT_SYNTHETIC_PROOF',phase:s.phase,receiptStatus:existing.status,inputDigest:previous,request};
 }
 if(s.execution==='cloud'&&(usage.overrun||usage.inflight||usage.remaining<request.completionReserve
  ||usage.remaining-request.completionReserve<request.estimate))return wait('COMPLETION_BUDGET_OR_SLOT_UNAVAILABLE');
 return {kind:'NEXT_SYNTHETIC_STEP',phase:s.phase,execution:s.execution,inputDigest:previous,request};
}

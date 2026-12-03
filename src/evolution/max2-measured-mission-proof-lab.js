// Lab-only read-only qualification. Accounting a response does not approve it.
// The existing shared proof projection remains a synthetic lower-level API.
import {readMax2SharedMissionProofLab} from './max2-shared-mission-proof-lab.js';
import {readMax2MockDispatchEvidenceLab} from './max2-mock-dispatch-lab.js';
const wait=code=>({kind:'WAIT',code});
export async function readMax2MeasuredMissionProofLab(db,s,opts={}){
 try{
  const snapshot=structuredClone(s),o=structuredClone(opts);
  if(!Array.isArray(o.proofs)||!Array.isArray(o.messagesByStep)||o.messagesByStep.length!==2)return wait('LAB_MEASURED_PROOF_CONTEXT_INVALID');
  const projected=await readMax2SharedMissionProofLab(db,snapshot,o);
  if(!['VERIFIED_PREFIX','SYNTHETIC_MISSION_QUALIFIED'].includes(projected.kind))return projected;
  const journals=[];
  for(let i=0;i<2&&i+1<o.proofs.length;i++){
   const proof=o.proofs[i+1];
   const evidence=await readMax2MockDispatchEvidenceLab(db,snapshot,{...o,stepIndex:i,messages:o.messagesByStep[i]});
   if(evidence.kind!=='OBSERVED_SETTLED')return wait('LAB_MEASURED_PROOF_RESULT_REQUIRED');
   if(evidence.usableOutput!==true||evidence.withinBounds!==true)return wait('LAB_MEASURED_PROOF_OUTPUT_UNUSABLE');
   if(evidence.evidenceDigest!==proof.evidenceDigest||evidence.outputDigest!==proof.outputDigest)return wait('LAB_MEASURED_PROOF_DIGEST_MISMATCH');
   journals.push(evidence.journalFence);
  }
  return {...projected,journals,kind:projected.kind==='SYNTHETIC_MISSION_QUALIFIED'?'MEASURED_LAB_MISSION_QUALIFIED':'MEASURED_LAB_PREFIX_VERIFIED'};
 }catch{return wait('LAB_MEASURED_PROOF_UNAVAILABLE');}
}

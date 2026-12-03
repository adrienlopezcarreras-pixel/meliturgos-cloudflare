// Composed lab entrypoint: prior proofs are mandatory before any new cloud
// reservation or START. Exact SQL fence closes the read/write race.
// No provider invocation or real authorization. Lower-level fixture APIs
// remain for isolated tests; production never imports this laboratory.
import {readMax2SharedCheckpointFenceLab} from './max2-shared-checkpoint-lab.js';
import {tickMax2SharedQuotaLab} from './max2-shared-quota-tick-lab.js';
export async function tickMax2ProofGatedLab(db,s,{plan,cloudPlan,configuredCap,stepIndex}={}){
 const x=await readMax2SharedCheckpointFenceLab(db,s,{plan,cloudPlan,configuredCap},stepIndex);
 if(x.kind!=='SYNTHETIC_CHECKPOINT_FENCE')return x;
 return tickMax2SharedQuotaLab(db,s,{plan:cloudPlan,configuredCap,stepIndex,checkpointFence:x.fence});
}

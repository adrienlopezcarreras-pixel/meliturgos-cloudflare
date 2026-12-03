// Isolated simulation only. No provider, GitHub, production D1 or permission
// calls. One tick advances at most one durable reservation transition.
// A recorded STARTED receipt is never a license to send an actual request.
import {proposeFromObservedMax2State,normalizeObservedBudget} from './max2-snapshot.js';
import {readLabReservation,applyLabReservation} from './max2-reservation-d1-lab.js';
const wait=code=>({kind:'WAIT',code});
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const uint=v=>Number.isSafeInteger(v)&&v>=0;
const fields=['jobId','jobRevision','authorizedSha','phase','requestDigest','estimate','completionReserve'];

export async function tickMax2CloudLab(db,s,{fixtureResult=null}={}) {
  // All observations and result inputs are synthetic lab fixtures; this
  // function cannot call a model. Production needs an independently verified
  // authority snapshot, lease and provider receipt.
  const proposal=proposeFromObservedMax2State(s);
  if(proposal.kind!=='PROPOSE_CLOUD_STEP')return wait(proposal.reason||'CLOUD_STEP_NOT_PROPOSED');
  const op=s.operation;
  if(!digest(op.requestDigest))return wait('REQUEST_DIGEST_UNKNOWN');
  const b=normalizeObservedBudget({observed:s.budget,now:s.now,backgroundCap:s.backgroundCap,stepEstimate:op.stepEstimate,completionReserve:op.completionReserve});
  if(!b)return wait('BUDGET_UNKNOWN');
  const request={jobId:proposal.jobId,jobRevision:proposal.revision,authorizedSha:proposal.authorizedSha,phase:proposal.phase,requestDigest:op.requestDigest,estimate:b.stepEstimate,completionReserve:b.completionReserve};
  const seen=await readLabReservation(db);
  if(seen.kind!=='OBSERVED')return wait(seen.code||'LAB_LEDGER_MISSING');
  const ledger=seen.state;
  if(ledger.utcDay!==s.budget.day||ledger.cap!==s.backgroundCap)return wait('LAB_BUDGET_CONTEXT_CHANGED');
  const key=JSON.stringify([request.jobId,request.authorizedSha,request.phase,request.requestDigest]);
  const receipt=ledger.receipts.find(e=>e.key===key);
  if(receipt&&!fields.every(k=>receipt[k]===request[k]))return wait('REQUEST_CONTEXT_CHANGED');
  const command=(type,extra={})=>applyLabReservation(db,{type,ledgerDay:ledger.utcDay,expectedRevision:ledger.revision,request,...extra},{now:s.now});
  if(!receipt){
    if(fixtureResult!==null)return wait('RESULT_WITHOUT_STARTED_RECEIPT');
    return command('RESERVE');
  }
  if(receipt.status==='RELEASED')return wait('OPERATION_RELEASED');
  if(receipt.status==='SETTLED'){
    // Replayed settlement is observation only, never a new simulated call.
    if(fixtureResult!==null&&(!validFixture(fixtureResult,request,key)||fixtureResult.actualCost!==receipt.actualCost||fixtureResult.evidenceDigest!==receipt.evidenceDigest))return wait('FIXTURE_RESULT_CONFLICT');
    return {kind:'OBSERVED_SETTLED',key,actualCost:receipt.actualCost,evidenceDigest:receipt.evidenceDigest};
  }
  if(receipt.status==='RESERVED'){
    if(fixtureResult!==null)return wait('RESULT_WITHOUT_STARTED_RECEIPT');
    return command('START');
  }
  if(receipt.status!=='STARTED')return wait('RECEIPT_STATE_UNKNOWN');
  if(fixtureResult===null)return wait('STARTED_AWAITING_FIXTURE_RESULT');
  if(!validFixture(fixtureResult,request,key))return wait('FIXTURE_RESULT_INVALID');
  return command('SETTLE',{key,actualCost:fixtureResult.actualCost,evidenceDigest:fixtureResult.evidenceDigest});
}

function validFixture(f,r,key){
  return f?.schema==='mel.max2.synthetic-result/v1'&&f.key===key&&f.jobId===r.jobId&&f.jobRevision===r.jobRevision
    &&f.authorizedSha===r.authorizedSha&&f.requestDigest===r.requestDigest&&f.phase===r.phase&&uint(f.actualCost)&&digest(f.evidenceDigest);
}

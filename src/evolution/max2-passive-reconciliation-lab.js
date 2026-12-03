// Passive accounting for previously recorded synthetic operations only.
// No authority to create work, dispatch providers, change jobs or clear STOP.
import {readLabReservation,applyLabReservation} from './max2-reservation-d1-lab.js';
const wait=code=>({kind:'WAIT',code});
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);

export async function reconcileMax2SyntheticReceipt(db,fixture,{now}={}) {
  if(!uint(now)||now>8640000000000000)return wait('LAB_CLOCK_INVALID');
  if(fixture?.schema!=='mel.max2.synthetic-result/v1'||typeof fixture.key!=='string'||fixture.key.length>512
     ||!uint(fixture.actualCost)||!digest(fixture.evidenceDigest))return wait('FIXTURE_RESULT_INVALID');
  const seen=await readLabReservation(db);
  if(seen.kind!=='OBSERVED')return wait(seen.code||'LAB_LEDGER_MISSING');
  const ledger=seen.state;
  const receipt=ledger.receipts.find(e=>e.key===fixture.key);
  if(!receipt)return wait('RESERVATION_UNKNOWN');
  if(!['jobId','jobRevision','authorizedSha','requestDigest','phase'].every(k=>receipt[k]===fixture[k]))return wait('FIXTURE_RESULT_INVALID');
  if(receipt.status==='SETTLED'){
    return receipt.actualCost===fixture.actualCost&&receipt.evidenceDigest===fixture.evidenceDigest
      ?{kind:'OBSERVED_SETTLED',key:receipt.key,actualCost:receipt.actualCost,evidenceDigest:receipt.evidenceDigest}
      :wait('FIXTURE_RESULT_CONFLICT');
  }
  if(receipt.status!=='STARTED')return wait('DISPATCH_NOT_RECORDED');
  return applyLabReservation(db,{type:'SETTLE',ledgerDay:ledger.utcDay,expectedRevision:ledger.revision,key:receipt.key,
    actualCost:fixture.actualCost,evidenceDigest:fixture.evidenceDigest},{now});
}

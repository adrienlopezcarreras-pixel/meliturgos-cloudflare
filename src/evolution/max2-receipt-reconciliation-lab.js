// Disposable SQL lab only. Read-only reconciliation of the two shared MAX2
// quota receipts for one deterministic mission context. Never retries, settles,
// releases, cancels, dispatches, or authorizes provider work.
import {deriveMax2SharedQuotaLabContext} from './max2-shared-quota-tick-lab.js';
const wait=code=>({kind:'WAIT',code});
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const STATUSES=new Set(['RESERVED','STARTED','SETTLED','RELEASED']);
const JOURNAL_STATUS='MAX2_LAB_MOCK_RESULT';
async function readJournal(db,request,step){
 const row=await db.prepare('SELECT status,metadata_json FROM dev_bridge_state WHERE bridge_id=? LIMIT 1').bind('max2-lab:mock-result:'+request.id).first();
 if(!row)return {state:'ABSENT'};
 if(row.status!==JOURNAL_STATUS||typeof row.metadata_json!=='string'||row.metadata_json.length>262144)throw Error('RECEIPT_JOURNAL_INVALID');
 let journal;try{journal=JSON.parse(row.metadata_json);}catch{throw Error('RECEIPT_JOURNAL_INVALID');}
 const fixture=journal?.fixture;
 if(journal?.schema!=='mel.max2.mock-journal/v1'||journal.id!==request.id||journal.missionId!==request.missionId||journal.day!==request.day
  ||fixture?.schema!=='mel.max2.mock-workers-result/v1'||fixture.model!==step.model||fixture.requestDigest!==step.requestDigest
  ||!fixture.result||typeof fixture.result!=='object'||Array.isArray(fixture.result))throw Error('RECEIPT_JOURNAL_INVALID');
 return {state:'PRESENT_VALIDATED'};
}

export async function readMax2ReceiptReconciliationLab(db,s,{plan,configuredCap}={}) {
 if(!db?.prepare)return wait('RECEIPT_DB_UNAVAILABLE');
 const context=await deriveMax2SharedQuotaLabContext(s,{plan,configuredCap});
 if(context.kind!=='SYNTHETIC_CONTEXT')return context;
 const {missionId,requests}=context;
 try {
  const ids=requests.map(x=>x.id);
  const receipts=await db.prepare(`SELECT id,day,estimate,reserve,cap,status,mission_id,predecessor,actual,evidence
    FROM max2_lab_global_receipts WHERE id IN (?,?)`).bind(...ids).all();
  const cancellations=await db.prepare('SELECT mission_id,tail_id,day,expected_status,evidence FROM max2_lab_chain_cancellations WHERE mission_id=? LIMIT 1').bind(missionId).all();
  if(!Array.isArray(receipts?.results)||receipts.results.length>2
     ||!Array.isArray(cancellations?.results)||cancellations.results.length>1)return wait('RECEIPT_RECONCILIATION_UNAVAILABLE');
  const cancellation=cancellations.results[0]||null;
  if(cancellation&&(
    cancellation.mission_id!==missionId||!ids.includes(cancellation.tail_id)
    ||cancellation.day!==requests[0].day||!['RESERVED','SETTLED'].includes(cancellation.expected_status)
    ||!digest(cancellation.evidence)))return wait('RECEIPT_CANCELLATION_INVALID');
  const byId=new Map(receipts.results.map(r=>[r.id,r]));
  if(byId.size!==receipts.results.length)return wait('RECEIPT_DUPLICATE_ID');
  if(cancellation){const tail=byId.get(cancellation.tail_id),expectedTailStatus=cancellation.expected_status==='RESERVED'?'RELEASED':'SETTLED';if(!tail||tail.status!==expectedTailStatus||tail.day!==cancellation.day)return wait('RECEIPT_CANCELLATION_TAIL_MISMATCH');}
  const steps=[];
  for(let index=0;index<requests.length;index++){
   const request=requests[index],journal=await readJournal(db,request,plan[index]);
   const row=byId.get(request.id);
   if(!row){if(journal.state!=='ABSENT')throw Error('RECEIPT_JOURNAL_STATE_CONFLICT');steps.push({phase:plan[index].phase,receiptId:request.id,status:'ABSENT',reconciliation:'NO_RECEIPT',journalState:journal.state});continue;}
   if(row.day!==request.day||row.estimate!==request.estimate||row.reserve!==request.reserve
      ||row.cap!==request.cap||row.mission_id!==missionId
      ||row.predecessor!==request.predecessor||!STATUSES.has(row.status))throw Error('RECEIPT_CONTEXT_INVALID');
   if(['RESERVED','RELEASED'].includes(row.status)&&journal.state!=='ABSENT')throw Error('RECEIPT_JOURNAL_STATE_CONFLICT');
   if(row.status==='SETTLED'&&(!uint(row.actual)||!digest(row.evidence)))throw Error('RECEIPT_SETTLEMENT_INVALID');
   if(row.status!=='SETTLED'&&(row.actual!==null||row.evidence!==null))throw Error('RECEIPT_TERMINAL_FIELDS_INVALID');
   if(row.status==='STARTED'){
    const reconciliation=journal.state==='PRESENT_VALIDATED'?'SYNTHETIC_RESULT_JOURNALED_NOT_SETTLED':'SYNTHETIC_START_OUTCOME_UNRESOLVED';
    steps.push({phase:plan[index].phase,receiptId:request.id,status:row.status,reconciliation,journalState:journal.state});continue;
   }
   if(row.status==='RESERVED'){steps.push({phase:plan[index].phase,receiptId:request.id,status:row.status,reconciliation:'NOT_STARTED_IN_LAB',journalState:journal.state});continue;}
   if(row.status==='RELEASED'){steps.push({phase:plan[index].phase,receiptId:request.id,status:row.status,reconciliation:'RELEASE_CONFIRMED',journalState:journal.state});continue;}
   steps.push({phase:plan[index].phase,receiptId:request.id,status:row.status,reconciliation:'SYNTHETIC_SETTLEMENT_RECORDED',syntheticActualNeurons:row.actual,syntheticEvidenceDigest:row.evidence,journalState:journal.state});
  }
  const unresolvedStarts=steps.filter(x=>x.reconciliation==='SYNTHETIC_START_OUTCOME_UNRESOLVED').length;
  const journaledUnsettled=steps.filter(x=>x.reconciliation==='SYNTHETIC_RESULT_JOURNALED_NOT_SETTLED').length;
  const unsettled=steps.filter(x=>['NO_RECEIPT','NOT_STARTED_IN_LAB'].includes(x.reconciliation)).length;
  return {kind:'RECEIPT_RECONCILIATION_OBSERVED',schema:'mel.max2.receipt-reconciliation-lab/v1',
   missionId,steps,cancellation:cancellation?{status:'SYNTHETIC_CANCELLED',tailId:cancellation.tail_id,expectedStatus:cancellation.expected_status,syntheticEvidenceDigest:cancellation.evidence}:null,
   unresolvedStartCount:unresolvedStarts,journaledUnsettledCount:journaledUnsettled,unsettledCount:unsettled,
   syntheticOnly:true,productionReceiptEvidence:false,automaticRetryAllowed:false,automaticSettlementAllowed:false,providerDispatchAllowed:false};
 } catch(error) {
  return wait(['RECEIPT_CONTEXT_INVALID','RECEIPT_SETTLEMENT_INVALID','RECEIPT_TERMINAL_FIELDS_INVALID','RECEIPT_JOURNAL_INVALID','RECEIPT_JOURNAL_STATE_CONFLICT'].includes(error?.message)?error.message:'RECEIPT_RECONCILIATION_UNAVAILABLE');
 }
}

// Laboratory only. No provider, D1 or permission calls. All CHANGE results
// are proposals that require a successful persistent compare-and-swap before
// any side effect. Never dispatch from a REPLAY or WAIT result.
const SCHEMA = 'mel.max2.reservation-lab/v1';
const MAX_RECEIPTS = 256;
const uint = n => Number.isSafeInteger(n) && n >= 0;
const digest = n => typeof n === 'string' && /^[a-f0-9]{64}$/.test(n);
const sha = n => typeof n === 'string' && /^[a-f0-9]{40}$/.test(n);
const day = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && Number.isFinite(Date.parse(v+'T00:00:00Z')) && new Date(v+'T00:00:00Z').toISOString().slice(0,10) === v;
const wait = code => ({kind:'WAIT',code});
const validRequest = r => r && typeof r.jobId === 'string' && /^[A-Za-z0-9_.:-]{1,180}$/.test(r.jobId)
  && uint(r.jobRevision) && r.jobRevision > 0 && sha(r.authorizedSha)
  && ['INSPECT','PLAN','IMPLEMENT','QUALIFY'].includes(r.phase) && digest(r.requestDigest)
  && uint(r.estimate) && r.estimate > 0 && uint(r.completionReserve);
// The digest must bind model, inputs and proof context. Job revision is
// deliberately excluded from the key: a later revision cannot repeat the
// identical operation silently. The original revision still binds dispatch.
const keyOf = r => JSON.stringify([r.jobId,r.authorizedSha,r.phase,r.requestDigest]);
const requestFields = ['jobId','jobRevision','authorizedSha','phase','requestDigest','estimate','completionReserve'];
const sameRequest = (a,b) => requestFields.every(k=>a[k]===b[k]);
const open = e => e.status==='RESERVED' || e.status==='STARTED';

export function createReservationLedger({utcDay,cap,baselineSpent=0}={}) {
  if (!day(utcDay)||!uint(cap)||cap===0||!uint(baselineSpent)) return null;
  return {schema:SCHEMA,utcDay,cap,baselineSpent,revision:0,receipts:[]};
}

export function inspectReservationLedger(s) {
  if (!s || s.schema!==SCHEMA || !day(s.utcDay)||!uint(s.cap)||!s.cap
      ||!uint(s.baselineSpent)||!uint(s.revision)||!Array.isArray(s.receipts)||s.receipts.length>MAX_RECEIPTS) return null;
  let spent=s.baselineSpent, reserved=0, inflight=0;
  const keys=new Set();
  for (const e of s.receipts) {
    if (!validRequest(e)||e.key!==keyOf(e)||keys.has(e.key)) return null;
    keys.add(e.key);
    if (open(e)) {reserved+=e.estimate;inflight++;}
    else if (e.status==='SETTLED') {
      if (!uint(e.actualCost)||!digest(e.evidenceDigest)) return null;
      spent+=e.actualCost;
    } else if (e.status!=='RELEASED') return null;
    if (e.status!=='SETTLED' && (Object.hasOwn(e,'actualCost')||Object.hasOwn(e,'evidenceDigest'))) return null;
  }
  if (inflight>1||!uint(spent)||!uint(reserved)||!uint(spent+reserved)) return null;
  return {spent,reserved,remaining:Math.max(0,s.cap-spent-reserved),inflight,overrun:spent+reserved>s.cap};
}

export function transitionReservationLedger(s,c) {
  const usage=inspectReservationLedger(s);
  if (!usage) return wait('LEDGER_INVALID');
  if (!c||c.ledgerDay!==s.utcDay||c.expectedRevision!==s.revision) return wait('STALE_LEDGER');
  if (s.revision===Number.MAX_SAFE_INTEGER) return wait('REVISION_EXHAUSTED');
  const replay=(code,e)=>({kind:'REPLAY',code,key:e.key,status:e.status});
  const change=(code,e,index=-1)=>{
    const receipts=s.receipts.slice();
    if(index<0)receipts.push(e);else receipts[index]=e;
    const next={...s,revision:s.revision+1,receipts};
    if(!inspectReservationLedger(next))return wait('LEDGER_INVALID_AFTER_CHANGE');
    return {kind:'CHANGE',code,key:e.key,status:e.status,state:next};
  };
  if (c.type==='RESERVE'||c.type==='START') {
    if(c.currentDay!==s.utcDay)return wait('DAY_ROLLED_OVER');
    if(!validRequest(c.request))return wait('REQUEST_INVALID');
    const key=keyOf(c.request), index=s.receipts.findIndex(e=>e.key===key), existing=s.receipts[index];
    if(existing&&!sameRequest(existing,c.request))return wait('REQUEST_CONTEXT_CHANGED');
    if(c.type==='RESERVE') {
      if(existing)return replay('RESERVATION_ALREADY_RECORDED',existing);
      if(usage.inflight)return wait('INFLIGHT_RECEIPT_UNRESOLVED');
      if(s.receipts.length>=MAX_RECEIPTS)return wait('LEDGER_FULL');
      if(usage.overrun||usage.remaining<c.request.completionReserve
        ||usage.remaining-c.request.completionReserve<c.request.estimate)return wait('INSUFFICIENT_COMPLETION_BUDGET');
      const e=Object.fromEntries(requestFields.map(k=>[k,c.request[k]]));
      return change('RESERVED',{...e,key,status:'RESERVED'});
    }
    if(!existing)return wait('RESERVATION_UNKNOWN');
    if(existing.status!=='RESERVED')return replay('NO_NEW_DISPATCH',existing);
    if(usage.overrun||usage.remaining<existing.completionReserve)return wait('INSUFFICIENT_COMPLETION_BUDGET');
    // Only the executor that persists this transition through CAS may send.
    return change('DISPATCH_CLAIM_PROPOSED',{...existing,status:'STARTED'},index);
  }
  if(c.type!=='RELEASE'&&c.type!=='SETTLE')return wait('COMMAND_UNKNOWN');
  const index=s.receipts.findIndex(e=>e.key===c.key), existing=s.receipts[index];
  if(!existing)return wait('RESERVATION_UNKNOWN');
  if(c.type==='RELEASE'){
    if(existing.status==='RELEASED')return replay('ALREADY_RELEASED',existing);
    if(existing.status!=='RESERVED')return wait('DISPATCH_MAY_HAVE_OCCURRED');
    return change('RELEASED',{...existing,status:'RELEASED'},index);
  }
  // An ambiguous provider outcome remains STARTED and reserved. Settlement
  // requires externally verified evidence; this lab only checks its shape.
  if(!uint(c.actualCost)||!digest(c.evidenceDigest))return wait('SETTLEMENT_EVIDENCE_INVALID');
  if(existing.status==='SETTLED')return existing.actualCost===c.actualCost&&existing.evidenceDigest===c.evidenceDigest
    ?replay('ALREADY_SETTLED',existing):wait('SETTLEMENT_CONFLICT');
  if(existing.status!=='STARTED')return wait('DISPATCH_NOT_RECORDED');
  return change('SETTLED',{...existing,status:'SETTLED',actualCost:c.actualCost,evidenceDigest:c.evidenceDigest},index);
}

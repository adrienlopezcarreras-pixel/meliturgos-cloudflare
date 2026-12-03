// Isolated laboratory adapter only. Uses the existing dev_bridge_state
// shape in a disposable database. Do not register this in a runtime route,
// call it against production, or treat a receipt as provider authorization.
import {createReservationLedger,inspectReservationLedger,transitionReservationLedger} from './max2-reservation-lab.js';
const KEY='max2-lab:reservation-v1';
const STATUS='MAX2_LAB_RESERVATION';
const MAX_JSON=512*1024;
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const clockDay=n=>uint(n)&&n<=8640000000000000?new Date(n).toISOString().slice(0,10):null;
const wait=code=>({kind:'WAIT',code});
const ack=x=>x?.success===true&&x?.meta?.changes===1;

async function observe(db) {
  if(!db?.prepare)return wait('LAB_STORAGE_UNAVAILABLE');
  try {
    const row=await db.prepare('SELECT last_seen,status,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(KEY).first();
    if(row===null)return {kind:'ABSENT'};
    if(!row||row.status!==STATUS||!uint(row.last_seen)||typeof row.metadata_json!=='string'||row.metadata_json.length>MAX_JSON)return wait('LAB_LEDGER_INVALID');
    let state;
    try{state=JSON.parse(row.metadata_json);}catch{return wait('LAB_LEDGER_INVALID');}
    if(!inspectReservationLedger(state))return wait('LAB_LEDGER_INVALID');
    return {kind:'OBSERVED',state,raw:row.metadata_json,lastSeen:row.last_seen};
  }catch{return wait('LAB_STORAGE_UNAVAILABLE');}
}

export async function readLabReservation(db) {
  const x=await observe(db);
  return x.kind==='OBSERVED'?{kind:x.kind,state:x.state}:x;
}

// No automatic rollover, reset, migration or deletion. A prior-day STARTED
// receipt must survive a restart and must not silently disappear at midnight.
export async function initializeLabReservation(db,{now,cap,baselineSpent=0}={}) {
  const utcDay=clockDay(now);
  const state=createReservationLedger({utcDay,cap,baselineSpent});
  if(!state)return wait('LAB_INIT_INVALID');
  const existing=await observe(db);
  if(existing.kind==='OBSERVED'){
    return existing.state.utcDay===utcDay&&existing.state.cap===cap&&existing.state.baselineSpent===baselineSpent
      ?{kind:'OBSERVED',state:existing.state}:wait('LAB_INIT_CONFLICT');
  }
  if(existing.kind!=='ABSENT')return existing;
  try {
    const result=await db.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?) ON CONFLICT(bridge_id) DO NOTHING')
      .bind(KEY,now,STATUS,JSON.stringify(state)).run();
    if(ack(result))return {kind:'INITIALIZED',state};
    // A competing initialization or unknown acknowledgement is not success.
    return wait('LAB_INIT_NOT_CONFIRMED');
  }catch{return wait('LAB_WRITE_UNCONFIRMED');}
}

// A COMMITTED response means only that the laboratory receipt was stored.
// The caller must not send an actual provider request. Future production
// integration needs canonical authority/lease/job CAS and quota coordination.
export async function applyLabReservation(db,command,{now}={}) {
  const currentDay=clockDay(now);
  if(!currentDay)return wait('LAB_CLOCK_INVALID');
  const observed=await observe(db);
  if(observed.kind==='ABSENT')return wait('LAB_LEDGER_MISSING');
  if(observed.kind!=='OBSERVED')return observed;
  const outcome=transitionReservationLedger(observed.state,{...command,currentDay});
  if(outcome.kind!=='CHANGE')return outcome;
  const payload=JSON.stringify(outcome.state);
  if(payload.length>MAX_JSON)return wait('LAB_LEDGER_TOO_LARGE');
  const lastSeen=Math.max(now,observed.lastSeen+1);
  if(!uint(lastSeen))return wait('LAB_CLOCK_INVALID');
  try{
    const result=await db.prepare('UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id=? AND status=? AND last_seen=? AND metadata_json=?')
      .bind(lastSeen,payload,KEY,STATUS,observed.lastSeen,observed.raw).run();
    if(!ack(result))return wait('LAB_CAS_NOT_CONFIRMED');
    return {kind:'COMMITTED',code:outcome.code,key:outcome.key,status:outcome.status,revision:outcome.state.revision};
  }catch{
    // A lost response after a successful SQL write is ambiguous. Never
    // grant dispatch; read the durable receipt on the next invocation.
    return wait('LAB_WRITE_UNCONFIRMED');
  }
}

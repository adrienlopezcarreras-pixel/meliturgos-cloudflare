import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from './provider-exhaustion-rotation.js';
// DISPOSABLE DATABASE LAB ONLY. Not imported by the runtime. No provider
// invocation, no bonus grants, no migration of production. The canonical
// neurons column includes outstanding reservations in this experiment.
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const digest=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const validDay=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
// The clock is an explicit synthetic fixture. A real integration must derive
// UTC from its own trusted server clock, not a requester-controlled value.
const clockDay=now=>uint(now)&&now<=8640000000000000?new Date(now).toISOString().slice(0,10):null;
const wait=code=>({kind:'WAIT',code});
const ack=x=>x?.success===true&&x?.meta?.changes===1;
// Optional exact checkpoint fence for the composed synthetic engine.
// Other isolated quota fixtures retain their original unguarded API.
function checkpointGate(f,id,day,missionId){
 if(f===undefined)return {sql:'',args:[]};
 if(!f||!digest(f.missionId)||f.id!==id||f.day!==day||(missionId!==undefined&&f.missionId!==missionId)
    ||!uint(f.lastSeen)||typeof f.raw!=='string'||f.raw.length>65536)return null;
 try{
  const c=JSON.parse(f.raw);
  if(c?.schema!=='mel.max2.shared-checkpoint/v1'||c.day!==day||c.missionId!==f.missionId
     ||![1,2].includes(c.revision)||!Array.isArray(c.proofs)||c.proofs.length!==c.revision)return null;
  const gate={sql:" AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='MAX2_LAB_SHARED_CHECKPOINT' AND last_seen=? AND metadata_json=?)",args:['max2-lab:shared-proof:'+f.missionId,f.lastSeen,f.raw]};
  if(f.ownerControl!==undefined){
   const o=f.ownerControl;
   if(!o||!uint(o.lastSeen)||!['RUNNING','MAX_AUTONOMY'].includes(o.status)||typeof o.raw!=='string'||o.raw.length>65536)return null;
   gate.sql+=" AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control' AND last_seen=? AND status=? AND metadata_json=?)";
   gate.args.push(o.lastSeen,o.status,o.raw);
  }
  if(f.runtimeLease!==undefined){
   const l=f.runtimeLease;
   if(!f.ownerControl||!l||typeof l.owner!=='string'||!/^[A-Za-z0-9_.:-]{1,180}$/.test(l.owner))return null;
   gate.sql+=" AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id='runtime-lease:autonomy-heartbeat' AND status=? AND last_seen>(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))) AND NOT EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-global-maintenance-fence' AND status='PAUSED')";
   gate.args.push('LEASED:'+l.owner);
  }
  if(f.missionRow!==undefined){
   const j=f.missionRow;
   if(!f.runtimeLease||!j||typeof j.id!=='string'||j.id!==c.plan?.jobId||j.updated_at!==c.plan?.jobRevision||!uint(j.created_at)||!uint(j.updated_at)||typeof j.status!=='string'||j.requested_by!=='mel-autonomy')return null;
   const cols=['goal','optional_context','plan_json','files_json','patch_json','tests_json','result_json','candidate_branch','approval_status','error'];
   if(cols.some(k=>j[k]!==null&&(typeof j[k]!=='string'||j[k].length>262144)))return null;
   gate.sql+=" AND EXISTS(SELECT 1 FROM dev_jobs WHERE id=? AND created_at=? AND updated_at=? AND status=? AND requested_by=?"+cols.map(k=>' AND '+k+' IS ?').join('')+" AND id=("+SINGLE_FLIGHT_AUTONOMY_JOB_SQL+"))";
   gate.args.push(j.id,j.created_at,j.updated_at,j.status,j.requested_by,...cols.map(k=>j[k]));
  }
  if(f.providerProof!==undefined){
   const p=f.providerProof;
   if(!f.missionRow||!p||!uint(p.lastSeen)||!uint(p.expiresAt)||typeof p.raw!=='string'||p.raw.length>32768)return null;
   gate.sql+=" AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='VERIFIED' AND last_seen=? AND metadata_json=? AND ?>(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)))";
   gate.args.push('runtime-proof:cloudflare-zero-cost',p.lastSeen,p.raw,p.expiresAt);
  }
  if(f.journals!==undefined){
   if(!Array.isArray(f.journals)||f.journals.length!==c.revision-1)return null;
   for(const j of f.journals){
    if(!j||!digest(j.id)||typeof j.raw!=='string'||j.raw.length>262144)return null;
    gate.sql+=" AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='MAX2_LAB_MOCK_RESULT' AND metadata_json=?)";
    gate.args.push('max2-lab:mock-result:'+j.id,j.raw);
   }
  }
  return gate;
 }catch{return null;}
}
export const LAB_QUOTA_SCHEMA=[
 'CREATE TABLE IF NOT EXISTS mel_ai_neuron_budget (day TEXT PRIMARY KEY, neurons REAL NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, refused INTEGER NOT NULL DEFAULT 0)',
 `CREATE TABLE IF NOT EXISTS max2_lab_global_receipts (
  id TEXT PRIMARY KEY, day TEXT NOT NULL, estimate INTEGER NOT NULL CHECK(estimate>0),
  reserve INTEGER NOT NULL CHECK(reserve>=0), cap INTEGER NOT NULL CHECK(cap>0),
  status TEXT NOT NULL CHECK(status IN ('RESERVED','STARTED','SETTLED','RELEASED')),
  actual INTEGER, evidence TEXT,
  mission_id TEXT, predecessor TEXT UNIQUE, consumer_context TEXT,
  CHECK(consumer_context IS NULL OR (mission_id IS NULL AND predecessor IS NULL AND length(consumer_context)=64)),
  CHECK(predecessor IS NULL OR mission_id IS NOT NULL),
  CHECK((status='SETTLED' AND actual IS NOT NULL AND actual>=0 AND evidence IS NOT NULL)
   OR (status!='SETTLED' AND actual IS NULL AND evidence IS NULL))
 )`,
 'CREATE UNIQUE INDEX IF NOT EXISTS max2_lab_quota_single_root ON max2_lab_global_receipts(mission_id) WHERE mission_id IS NOT NULL AND predecessor IS NULL',
 `CREATE TABLE IF NOT EXISTS max2_lab_chain_cancellations (
  mission_id TEXT PRIMARY KEY NOT NULL, tail_id TEXT UNIQUE NOT NULL,
  day TEXT NOT NULL, expected_status TEXT NOT NULL CHECK(expected_status IN ('RESERVED','SETTLED')),
  evidence TEXT NOT NULL
 )`,
 `CREATE VIEW IF NOT EXISTS max2_lab_quota_margins AS
 SELECT r.id,r.day,r.reserve FROM max2_lab_global_receipts r
 WHERE r.status IN ('RESERVED','STARTED')
 OR (r.status='SETTLED' AND r.mission_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM max2_lab_global_receipts n WHERE n.predecessor=r.id)
 AND NOT EXISTS(SELECT 1 FROM max2_lab_chain_cancellations c WHERE c.mission_id=r.mission_id))`,
 `CREATE TRIGGER IF NOT EXISTS max2_lab_quota_admit BEFORE INSERT ON max2_lab_global_receipts
 BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM max2_lab_chain_cancellations c WHERE c.mission_id=NEW.mission_id)
   THEN RAISE(ABORT,'LAB_CHAIN_CANCELLED') END;
  SELECT CASE WHEN NEW.predecessor IS NOT NULL AND NOT EXISTS(
   SELECT 1 FROM max2_lab_global_receipts p WHERE p.id=NEW.predecessor
   AND p.mission_id=NEW.mission_id AND p.day=NEW.day AND p.cap=NEW.cap
   AND p.status='SETTLED' AND p.reserve=NEW.estimate+NEW.reserve
   AND NOT EXISTS(SELECT 1 FROM max2_lab_global_receipts n WHERE n.predecessor=p.id)
  ) THEN RAISE(ABORT,'LAB_QUOTA_PREDECESSOR_INVALID') END;
  SELECT CASE WHEN EXISTS(
   SELECT 1 FROM max2_lab_global_receipts r WHERE r.status='STARTED' AND r.day!=NEW.day
  ) THEN RAISE(ABORT,'LAB_PREVIOUS_DAY_UNRESOLVED') END;
  SELECT CASE WHEN NEW.status!='RESERVED' OR NOT EXISTS(
   SELECT 1 FROM mel_ai_neuron_budget WHERE day=NEW.day AND neurons>=0
    AND neurons<=NEW.cap-NEW.reserve-NEW.estimate-COALESCE((
     SELECT SUM(reserve) FROM max2_lab_quota_margins
      WHERE day=NEW.day AND (NEW.predecessor IS NULL OR id!=NEW.predecessor)
    ),0)
  ) THEN RAISE(ABORT,'LAB_QUOTA_INSUFFICIENT') END;
 END`,
 `CREATE TRIGGER IF NOT EXISTS max2_lab_quota_hold AFTER INSERT ON max2_lab_global_receipts
 BEGIN
  UPDATE mel_ai_neuron_budget SET neurons=neurons+NEW.estimate WHERE day=NEW.day;
 END`,
 `CREATE TRIGGER IF NOT EXISTS max2_lab_quota_transition BEFORE UPDATE ON max2_lab_global_receipts
 BEGIN
  SELECT CASE WHEN NEW.id!=OLD.id OR NEW.day!=OLD.day OR NEW.estimate!=OLD.estimate
   OR NEW.reserve!=OLD.reserve OR NEW.cap!=OLD.cap
   OR NEW.mission_id IS NOT OLD.mission_id OR NEW.predecessor IS NOT OLD.predecessor OR NEW.consumer_context IS NOT OLD.consumer_context
   OR (OLD.mission_id IS NOT NULL AND NEW.status='RELEASED' AND NOT EXISTS(
    SELECT 1 FROM max2_lab_chain_cancellations c WHERE c.mission_id=OLD.mission_id
     AND c.tail_id=OLD.id AND c.day=OLD.day AND c.expected_status='RESERVED'
   ))
   OR (NEW.status='STARTED' AND EXISTS(
    SELECT 1 FROM max2_lab_chain_cancellations c WHERE c.mission_id=OLD.mission_id
   ))
   OR NOT ((OLD.status='RESERVED' AND NEW.status IN ('STARTED','RELEASED'))
        OR (OLD.status='STARTED' AND NEW.status='SETTLED'))
   OR NOT EXISTS(SELECT 1 FROM mel_ai_neuron_budget WHERE day=OLD.day AND neurons>=OLD.estimate)
   OR (NEW.status='STARTED' AND EXISTS(
    SELECT 1 FROM max2_lab_global_receipts r WHERE r.status='STARTED' AND r.day!=OLD.day
   ))
   OR (NEW.status='STARTED' AND NOT EXISTS(SELECT 1 FROM mel_ai_neuron_budget
       WHERE day=OLD.day AND neurons<=OLD.cap-COALESCE((
        SELECT SUM(reserve) FROM max2_lab_quota_margins WHERE day=OLD.day
       ),0)))
   THEN RAISE(ABORT,'LAB_QUOTA_TRANSITION_DENIED') END;
 END`,
 `CREATE TRIGGER IF NOT EXISTS max2_lab_quota_reconcile AFTER UPDATE ON max2_lab_global_receipts
 WHEN NEW.status IN ('SETTLED','RELEASED')
 BEGIN
  UPDATE mel_ai_neuron_budget SET
   neurons=neurons-OLD.estimate+COALESCE(NEW.actual,0),
   calls=calls+CASE WHEN NEW.status='SETTLED' THEN 1 ELSE 0 END
   WHERE day=OLD.day;
 END`,
 `CREATE TRIGGER IF NOT EXISTS max2_lab_cancel_validate BEFORE INSERT ON max2_lab_chain_cancellations
 BEGIN
  SELECT CASE WHEN NOT EXISTS(
   SELECT 1 FROM max2_lab_global_receipts r WHERE r.id=NEW.tail_id
    AND r.mission_id=NEW.mission_id AND r.day=NEW.day AND r.status=NEW.expected_status
    AND r.status IN ('RESERVED','SETTLED')
    AND (r.status='RESERVED' OR r.reserve>0)
    AND NOT EXISTS(SELECT 1 FROM max2_lab_global_receipts n WHERE n.predecessor=r.id)
    AND NOT EXISTS(SELECT 1 FROM max2_lab_global_receipts n WHERE n.mission_id=r.mission_id AND n.status='STARTED')
    AND EXISTS(SELECT 1 FROM mel_ai_neuron_budget b WHERE b.day=r.day AND b.neurons>=0
      AND (r.status='SETTLED' OR b.neurons>=r.estimate))
  ) THEN RAISE(ABORT,'LAB_CANCEL_UNSAFE') END;
 END`,
 `CREATE TRIGGER IF NOT EXISTS max2_lab_cancel_release AFTER INSERT ON max2_lab_chain_cancellations
 WHEN NEW.expected_status='RESERVED'
 BEGIN
  UPDATE max2_lab_global_receipts SET status='RELEASED'
   WHERE id=NEW.tail_id AND day=NEW.day AND mission_id=NEW.mission_id AND status='RESERVED';
 END`,
 `CREATE TRIGGER IF NOT EXISTS max2_lab_cancel_immutable_update BEFORE UPDATE ON max2_lab_chain_cancellations
 BEGIN SELECT RAISE(ABORT,'LAB_CANCEL_IMMUTABLE'); END`,
 `CREATE TRIGGER IF NOT EXISTS max2_lab_cancel_immutable_delete BEFORE DELETE ON max2_lab_chain_cancellations
 BEGIN SELECT RAISE(ABORT,'LAB_CANCEL_IMMUTABLE'); END`
];
// Deliberately explicit setup; never invoked by reserve/transition.
export async function installGlobalQuotaLab(db){
 for(const sql of LAB_QUOTA_SCHEMA){const a=await db.prepare(sql).run();if(a?.success!==true)throw Error('LAB_SCHEMA_UNCONFIRMED');}
}
export async function reserveGlobalQuotaLab(db,{id,day,now,estimate,reserve,cap,missionId=null,predecessor=null,consumerContext=null,checkpointFence}={}){
 if(!digest(id)||!validDay(day)||!uint(estimate)||!estimate||!uint(reserve)||!uint(cap)||!cap||!uint(estimate+reserve))return wait('LAB_REQUEST_INVALID');
 const currentDay=clockDay(now);
 if(!validDay(currentDay)||day!==currentDay)return wait('LAB_DAY_ROLLED_OVER');
 if((missionId!==null&&!digest(missionId))||(predecessor!==null&&(!digest(predecessor)||missionId===null||predecessor===id)))return wait('LAB_CHAIN_INVALID');
 if(consumerContext!==null&&(!digest(consumerContext)||missionId!==null||predecessor!==null))return wait('LAB_CONSUMER_CONTEXT_INVALID');
 const gate=checkpointGate(checkpointFence,id,day,missionId);
 if(!gate)return wait('LAB_CHECKPOINT_FENCE_INVALID');
 try{
  // Seed the existing daily row without overwriting existing consumption.
  const seeded=await db.prepare('INSERT INTO mel_ai_neuron_budget(day) VALUES(?) ON CONFLICT(day) DO NOTHING').bind(day).run();
  if(seeded?.success!==true)return wait('LAB_STORAGE_UNCONFIRMED');
  const a=await db.prepare("INSERT INTO max2_lab_global_receipts(id,day,estimate,reserve,cap,status,mission_id,predecessor,consumer_context) SELECT ?,?,?,?,?,'RESERVED',?,?,? WHERE NOT EXISTS(SELECT 1 FROM max2_lab_global_receipts WHERE id=?)"+gate.sql)
   .bind(id,day,estimate,reserve,cap,missionId,predecessor,consumerContext,id,...gate.args).run();
  return ack(a)?{kind:'COMMITTED',status:'RESERVED'}:wait('LAB_RESERVATION_NOT_CONFIRMED');
 }catch{return wait('LAB_RESERVATION_DENIED_OR_UNCONFIRMED');}
}
export async function transitionGlobalQuotaLab(db,{id,day,now,type,actual,evidence,checkpointFence}={}){
 const currentDay=clockDay(now);
 if(!digest(id)||!validDay(day)||!validDay(currentDay)||day>currentDay)return wait('LAB_REQUEST_INVALID');
 if(type==='START'&&day!==currentDay)return wait('LAB_DAY_ROLLED_OVER');
 if(!['START','RELEASE','SETTLE'].includes(type))return wait('LAB_REQUEST_INVALID');
 if(type==='SETTLE'&&(!uint(actual)||!digest(evidence)))return wait('LAB_EVIDENCE_INVALID');
 const gate=checkpointGate(checkpointFence,id,day);
 if(!gate||checkpointFence!==undefined&&type!=='START')return wait('LAB_CHECKPOINT_FENCE_INVALID');
 const from=type==='SETTLE'?'STARTED':'RESERVED',to={START:'STARTED',RELEASE:'RELEASED',SETTLE:'SETTLED'}[type];
 try{
  const a=await db.prepare('UPDATE max2_lab_global_receipts SET status=?,actual=?,evidence=? WHERE id=? AND day=? AND status=?'+(checkpointFence===undefined?'':' AND mission_id=?')+gate.sql)
   .bind(to,type==='SETTLE'?actual:null,type==='SETTLE'?evidence:null,id,day,from,...(checkpointFence===undefined?[]:[checkpointFence.missionId]),...gate.args).run();
  return ack(a)?{kind:'COMMITTED',status:to}:wait('LAB_TRANSITION_NOT_CONFIRMED');
 }catch{return wait('LAB_TRANSITION_DENIED_OR_UNCONFIRMED');}
}

// Read-only split of charged estimates, committed completion margin and actual
// consumption. All values are from a single SQL snapshot. No implicit seed.
export async function readGlobalQuotaLab(db,{day,cap}={}){
 if(!validDay(day)||!uint(cap)||!cap)return wait('LAB_REQUEST_INVALID');
 try{
  const x=await db.prepare(`SELECT b.neurons,b.calls,
    COALESCE(SUM(CASE WHEN r.status IN ('RESERVED','STARTED') THEN r.estimate ELSE 0 END),0) AS held,
    COALESCE((SELECT SUM(m.reserve) FROM max2_lab_quota_margins m WHERE m.day=b.day),0) AS margin
    FROM mel_ai_neuron_budget b LEFT JOIN max2_lab_global_receipts r ON r.day=b.day
    WHERE b.day=? GROUP BY b.day,b.neurons,b.calls`).bind(day).first();
  if(!x||!Number.isFinite(x.neurons)||x.neurons<0||!uint(x.held)||!uint(x.margin)||!uint(x.calls)
   ||x.neurons<x.held||!Number.isSafeInteger(x.held+x.margin))return wait('LAB_QUOTA_UNKNOWN');
  return {kind:'OBSERVED',actualNeurons:x.neurons-x.held,heldNeurons:x.held,
   completionMargin:x.margin,available:Math.max(0,cap-x.neurons-x.margin),calls:x.calls};
 }catch{return wait('LAB_QUOTA_UNKNOWN');}
}

// Cancellation is a synthetic fixture, not an authorization. The owner,
// permission broker and canonical mission would have to attest it separately.
// The exact tail status prevents racing a dispatch or successor.
export async function cancelGlobalQuotaChainLab(db,{missionId,tailId,day,now,expectedStatus,evidence}={}){
 const currentDay=clockDay(now);
 if(!digest(missionId)||!digest(tailId)||!validDay(day)||!validDay(currentDay)||day>currentDay||!['RESERVED','SETTLED'].includes(expectedStatus)||!digest(evidence))return wait('LAB_CANCEL_INVALID');
 try{
  const a=await db.prepare('INSERT INTO max2_lab_chain_cancellations(mission_id,tail_id,day,expected_status,evidence) SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM max2_lab_chain_cancellations WHERE mission_id=?)')
   .bind(missionId,tailId,day,expectedStatus,evidence,missionId).run();
  return ack(a)?{kind:'COMMITTED',status:'CANCELLED'}:wait('LAB_CANCEL_NOT_CONFIRMED');
 }catch{return wait('LAB_CANCEL_DENIED_OR_UNCONFIRMED');}
}

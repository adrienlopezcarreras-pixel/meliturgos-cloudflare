// Staged cutover controller for the existing neuron meter. No automatic
// schema install, activation, release, or migration. Opt-in only.
// Before enabling tracking, deploy the same guarded entrypoint everywhere
// and prove old Worker versions and bypass routes have been drained.
const ack=x=>x?.success===true&&x?.meta?.changes===1;
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const uint=x=>Number.isSafeInteger(x)&&x>=0;
const wait=code=>({kind:'WAIT',code});
const dayOf=now=>uint(now)&&now<=8640000000000000?new Date(now).toISOString().slice(0,10):null;
export const NEURON_CUTOVER_SCHEMA=[
 "CREATE TABLE IF NOT EXISTS mel_ai_neuron_budget (day TEXT PRIMARY KEY, neurons REAL NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, refused INTEGER NOT NULL DEFAULT 0)",
 "CREATE TABLE IF NOT EXISTS mel_neuron_meter_cutover (id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL CHECK(phase IN ('TRACKED_LEGACY','DRAINING','SHARED_READY')), revision INTEGER NOT NULL CHECK(revision>=1), worker_sha TEXT NOT NULL)",
 "CREATE TABLE IF NOT EXISTS mel_neuron_legacy_inflight (id TEXT PRIMARY KEY, worker_sha TEXT NOT NULL, started_at INTEGER NOT NULL, day TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('OPEN','ACCOUNTED','NOT_SENT','UNRESOLVED')), finished_at INTEGER, spent REAL, CHECK((state IN ('ACCOUNTED','UNRESOLVED') AND spent IS NOT NULL AND spent>=0) OR (state IN ('OPEN','NOT_SENT') AND spent IS NULL)))",
 "CREATE TRIGGER IF NOT EXISTS mel_neuron_cutover_initial_phase BEFORE INSERT ON mel_neuron_meter_cutover WHEN NEW.phase!='TRACKED_LEGACY' OR NEW.revision!=1 BEGIN SELECT RAISE(ABORT,'METER_INITIAL_PHASE_DENIED'); END",
 "CREATE TRIGGER IF NOT EXISTS mel_neuron_cutover_transition BEFORE UPDATE ON mel_neuron_meter_cutover BEGIN SELECT CASE WHEN NEW.id!=OLD.id OR NEW.worker_sha!=OLD.worker_sha OR NEW.revision!=OLD.revision+1 OR NOT ((OLD.phase='TRACKED_LEGACY' AND NEW.phase='DRAINING') OR (OLD.phase='DRAINING' AND NEW.phase='SHARED_READY' AND NOT EXISTS(SELECT 1 FROM mel_neuron_legacy_inflight WHERE state IN ('OPEN','UNRESOLVED')))) THEN RAISE(ABORT,'METER_PHASE_TRANSITION_DENIED') END; END",
 "CREATE TRIGGER IF NOT EXISTS mel_neuron_cutover_no_state_delete BEFORE DELETE ON mel_neuron_meter_cutover BEGIN SELECT RAISE(ABORT,'METER_STATE_DELETE_DENIED'); END",
 "CREATE TRIGGER IF NOT EXISTS mel_neuron_cutover_immutable_calls BEFORE UPDATE ON mel_neuron_legacy_inflight BEGIN SELECT CASE WHEN NEW.id!=OLD.id OR NEW.worker_sha!=OLD.worker_sha OR NEW.started_at!=OLD.started_at OR NEW.day!=OLD.day OR OLD.state!='OPEN' OR NEW.state NOT IN ('ACCOUNTED','NOT_SENT','UNRESOLVED') OR NEW.finished_at IS NULL THEN RAISE(ABORT,'METER_CALL_TRANSITION_DENIED') END; END",
 "CREATE TRIGGER IF NOT EXISTS mel_neuron_cutover_debit AFTER UPDATE ON mel_neuron_legacy_inflight WHEN NEW.state IN ('ACCOUNTED','UNRESOLVED') BEGIN INSERT INTO mel_ai_neuron_budget(day,neurons,calls) VALUES(NEW.day,NEW.spent,1) ON CONFLICT(day) DO UPDATE SET neurons=neurons+excluded.neurons,calls=calls+1; END",
 "CREATE TRIGGER IF NOT EXISTS mel_neuron_cutover_no_delete BEFORE DELETE ON mel_neuron_legacy_inflight BEGIN SELECT RAISE(ABORT,'METER_CALL_DELETE_DENIED'); END",
 "CREATE TRIGGER IF NOT EXISTS mel_neuron_cutover_guard_state_insert BEFORE INSERT ON mel_neuron_meter_cutover WHEN EXISTS(SELECT 1 FROM mel_neuron_meter_cutover) OR EXISTS(SELECT 1 FROM mel_neuron_legacy_inflight) BEGIN SELECT RAISE(ABORT,'METER_STATE_INSERT_DENIED'); END",
 "CREATE TRIGGER IF NOT EXISTS mel_neuron_cutover_guard_call_insert BEFORE INSERT ON mel_neuron_legacy_inflight WHEN NEW.state!='OPEN' OR NEW.finished_at IS NOT NULL OR NEW.spent IS NOT NULL OR NOT EXISTS(SELECT 1 FROM mel_neuron_meter_cutover WHERE id=1 AND phase='TRACKED_LEGACY' AND worker_sha=NEW.worker_sha) OR EXISTS(SELECT 1 FROM mel_neuron_legacy_inflight WHERE id=NEW.id OR state IN ('OPEN','UNRESOLVED')) BEGIN SELECT RAISE(ABORT,'METER_CALL_INSERT_DENIED'); END",
 "CREATE TRIGGER IF NOT EXISTS mel_neuron_cutover_guard_call_time BEFORE UPDATE ON mel_neuron_legacy_inflight WHEN NEW.finished_at<OLD.started_at BEGIN SELECT RAISE(ABORT,'METER_CALL_TIME_DENIED'); END"
];
export async function installNeuronCutoverSchema(db){
 for(const sql of NEURON_CUTOVER_SCHEMA){if((await db.prepare(sql).run())?.success!==true)throw Error('METER_SCHEMA_UNCONFIRMED');}
}
// Explicit setup; never called by the Worker meter. This does not certify
// old untracked invocations are gone or authorize shared execution.
export async function initializeTrackedNeuronMeter(db,{workerSha}={}){
 if(!sha(workerSha))return wait('METER_SHA_INVALID');
 try{
  const x=await db.prepare("INSERT INTO mel_neuron_meter_cutover(id,phase,revision,worker_sha) SELECT 1,'TRACKED_LEGACY',1,? WHERE NOT EXISTS(SELECT 1 FROM mel_neuron_legacy_inflight) ON CONFLICT(id) DO NOTHING").bind(workerSha).run();
  return ack(x)?{kind:'COMMITTED',phase:'TRACKED_LEGACY',revision:1}:wait('METER_INIT_UNCONFIRMED');
 }catch{return wait('METER_INIT_UNCONFIRMED');}
}
export async function admitTrackedLegacyCall(db,{workerSha,id,now,day,cap}={}){
 if(!sha(workerSha)||typeof id!=='string'||!/^[a-zA-Z0-9-]{1,80}$/.test(id)||!dayOf(now)||day!==dayOf(now)||!uint(cap)||cap===0||cap>9000)return wait('METER_CALL_INVALID');
 try{
  const x=await db.prepare("INSERT INTO mel_neuron_legacy_inflight(id,worker_sha,started_at,day,state) SELECT ?,?,?,?,'OPEN' WHERE EXISTS(SELECT 1 FROM mel_neuron_meter_cutover WHERE id=1 AND phase='TRACKED_LEGACY' AND worker_sha=?) AND NOT EXISTS(SELECT 1 FROM mel_neuron_legacy_inflight WHERE state IN ('OPEN','UNRESOLVED')) AND COALESCE((SELECT neurons FROM mel_ai_neuron_budget WHERE day=?),0)>=0 AND COALESCE((SELECT neurons FROM mel_ai_neuron_budget WHERE day=?),0)<? ON CONFLICT(id) DO NOTHING").bind(id,workerSha,now,day,workerSha,day,day,cap).run();
  return ack(x)?{kind:'COMMITTED',id}:wait('METER_ADMISSION_DENIED_OR_UNCONFIRMED');
 }catch{return wait('METER_ADMISSION_DENIED_OR_UNCONFIRMED');}
}
// A single SQL statement closes the receipt and debits the budget through
// the trigger. Ambiguous usage remains UNRESOLVED even when estimated.
// Exact replay observes the immutable receipt instead of charging again.
export async function closeTrackedLegacyCall(db,{workerSha,id,now,state,spent=null}={}){
 if(!sha(workerSha)||typeof id!=='string'||!uint(now)||!['ACCOUNTED','NOT_SENT','UNRESOLVED'].includes(state)
   ||(state==='NOT_SENT'?spent!==null:(!Number.isFinite(spent)||spent<0||spent>Number.MAX_SAFE_INTEGER)))return wait('METER_CALL_INVALID');
 try{
  const x=await db.prepare("UPDATE mel_neuron_legacy_inflight SET state=?,finished_at=?,spent=? WHERE id=? AND worker_sha=? AND state='OPEN' AND started_at<=?").bind(state,now,spent,id,workerSha,now).run();
  if(ack(x))return {kind:'COMMITTED',state};
 }catch{/* read back exact receipt; a failed acknowledgement may have committed */}
 try{
  const row=await db.prepare("SELECT state,spent,finished_at FROM mel_neuron_legacy_inflight WHERE id=? AND worker_sha=?").bind(id,workerSha).first();
  return row?.state===state&&row.spent===spent&&uint(row.finished_at)?{kind:'OBSERVED',state}:wait('METER_CLOSE_UNCONFIRMED');
 }catch{return wait('METER_CLOSE_UNCONFIRMED');}
}
export async function readNeuronCutover(db){
 try{
  const row=await db.prepare("SELECT phase,revision,worker_sha,(SELECT COUNT(*) FROM mel_neuron_legacy_inflight WHERE state IN ('OPEN','UNRESOLVED')) AS pending FROM mel_neuron_meter_cutover WHERE id=1").first();
  if(!row||!sha(row.worker_sha)||!uint(row.revision)||!uint(row.pending)||!['TRACKED_LEGACY','DRAINING','SHARED_READY'].includes(row.phase))return wait('METER_STATE_UNKNOWN');
  return {kind:'OBSERVED',phase:row.phase,revision:row.revision,workerSha:row.worker_sha,pending:row.pending};
 }catch{return wait('METER_STATE_UNKNOWN');}
}
// SHARED_READY is a local tracked-drain milestone, NOT authorization to
// enable a production engine. External deployment and billing evidence
// still required. No automatic transition back to legacy.
export async function advanceNeuronCutover(db,{workerSha,expectedRevision,target}={}){
 if(!sha(workerSha)||!uint(expectedRevision)||expectedRevision<1||!['DRAINING','SHARED_READY'].includes(target))return wait('METER_TRANSITION_INVALID');
 const from=target==='DRAINING'?'TRACKED_LEGACY':'DRAINING';
 try{
  const x=await db.prepare("UPDATE mel_neuron_meter_cutover SET phase=?,revision=revision+1 WHERE id=1 AND phase=? AND revision=? AND worker_sha=?"+(target==='SHARED_READY'?" AND NOT EXISTS(SELECT 1 FROM mel_neuron_legacy_inflight WHERE state IN ('OPEN','UNRESOLVED'))":"")).bind(target,from,expectedRevision,workerSha).run();
  return ack(x)?{kind:'COMMITTED',phase:target,revision:expectedRevision+1}:wait('METER_TRANSITION_DENIED_OR_UNCONFIRMED');
 }catch{return wait('METER_TRANSITION_DENIED_OR_UNCONFIRMED');}
}

// Read-only gate for new-code Workers launched without the tracking flag.
// No cutover tables means the migration schema has not been installed.
// A complete, empty schema allows legacy only before explicit initialization.
// Partial schemas or orphan receipts cannot reopen admission.
// Once initialized, no flag removal can reopen legacy cloud admission.
export async function observeUntrackedMeterAdmission(db){
 try{
  const catalog=await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('mel_neuron_meter_cutover','mel_neuron_legacy_inflight')").first();
  if(catalog?.n===0)return {kind:'OBSERVED_LEGACY_ALLOWED'};
  if(catalog?.n!==2)return wait('METER_UNTRACKED_STATE_UNAVAILABLE');
  const row=await db.prepare("SELECT (SELECT COUNT(*) FROM mel_neuron_meter_cutover) AS controls,(SELECT COUNT(*) FROM mel_neuron_legacy_inflight) AS receipts").first();
  if(!uint(row?.controls)||!uint(row?.receipts)||row.controls>1)return wait('METER_UNTRACKED_STATE_UNAVAILABLE');
  return row.controls===0&&row.receipts===0?{kind:'OBSERVED_LEGACY_ALLOWED'}:wait('METER_UNTRACKED_ADMISSION_DENIED');
 }catch{return wait('METER_UNTRACKED_STATE_UNAVAILABLE');}
}

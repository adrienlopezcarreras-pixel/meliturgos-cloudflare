// Staged cutover controller for the existing neuron meter. No automatic
// schema install, activation, release, or migration. Opt-in only.
// Before enabling tracking, deploy the same guarded entrypoint everywhere
// and prove old Worker versions and bypass routes have been drained.
const ack=x=>x?.success===true&&x?.meta?.changes===1;
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const uint=x=>Number.isSafeInteger(x)&&x>=0;
const wait=code=>({kind:'WAIT',code});
export const NEURON_CUTOVER_SCHEMA=[
 "CREATE TABLE IF NOT EXISTS mel_neuron_meter_cutover (id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL CHECK(phase IN ('TRACKED_LEGACY','DRAINING','SHARED_READY')), revision INTEGER NOT NULL CHECK(revision>=1), worker_sha TEXT NOT NULL)",
 "CREATE TABLE IF NOT EXISTS mel_neuron_legacy_inflight (id TEXT PRIMARY KEY, worker_sha TEXT NOT NULL, started_at INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('OPEN','ACCOUNTED','NOT_SENT')), finished_at INTEGER)",
 "CREATE TRIGGER IF NOT EXISTS mel_neuron_cutover_immutable_calls BEFORE UPDATE ON mel_neuron_legacy_inflight BEGIN SELECT CASE WHEN NEW.id!=OLD.id OR NEW.worker_sha!=OLD.worker_sha OR NEW.started_at!=OLD.started_at OR OLD.state!='OPEN' OR NEW.state NOT IN ('ACCOUNTED','NOT_SENT') OR NEW.finished_at IS NULL THEN RAISE(ABORT,'METER_CALL_TRANSITION_DENIED') END; END",
 "CREATE TRIGGER IF NOT EXISTS mel_neuron_cutover_no_delete BEFORE DELETE ON mel_neuron_legacy_inflight BEGIN SELECT RAISE(ABORT,'METER_CALL_DELETE_DENIED'); END"
];
export async function installNeuronCutoverSchema(db){
 for(const sql of NEURON_CUTOVER_SCHEMA){if((await db.prepare(sql).run())?.success!==true)throw Error('METER_SCHEMA_UNCONFIRMED');}
}
// Explicit setup; never called by the Worker meter. This does not certify
// old untracked invocations are gone or authorize shared execution.
export async function initializeTrackedNeuronMeter(db,{workerSha}={}){
 if(!sha(workerSha))return wait('METER_SHA_INVALID');
 try{
  const x=await db.prepare("INSERT INTO mel_neuron_meter_cutover(id,phase,revision,worker_sha) VALUES(1,'TRACKED_LEGACY',1,?) ON CONFLICT(id) DO NOTHING").bind(workerSha).run();
  return ack(x)?{kind:'COMMITTED',phase:'TRACKED_LEGACY',revision:1}:wait('METER_INIT_UNCONFIRMED');
 }catch{return wait('METER_INIT_UNCONFIRMED');}
}
export async function admitTrackedLegacyCall(db,{workerSha,id,now}={}){
 if(!sha(workerSha)||typeof id!=='string'||!/^[a-zA-Z0-9-]{1,80}$/.test(id)||!uint(now))return wait('METER_CALL_INVALID');
 try{
  const x=await db.prepare("INSERT INTO mel_neuron_legacy_inflight(id,worker_sha,started_at,state) SELECT ?,?,?,'OPEN' WHERE EXISTS(SELECT 1 FROM mel_neuron_meter_cutover WHERE id=1 AND phase='TRACKED_LEGACY' AND worker_sha=?) ON CONFLICT(id) DO NOTHING").bind(id,workerSha,now,workerSha).run();
  return ack(x)?{kind:'COMMITTED',id}:wait('METER_ADMISSION_DENIED_OR_UNCONFIRMED');
 }catch{return wait('METER_ADMISSION_DENIED_OR_UNCONFIRMED');}
}
// Caller must have confirmed canonical accounting, or know that it never
// invoked the binding. Uncertain writes remain OPEN; never expire by timer.
export async function closeTrackedLegacyCall(db,{workerSha,id,now,state}={}){
 if(!sha(workerSha)||typeof id!=='string'||!uint(now)||!['ACCOUNTED','NOT_SENT'].includes(state))return wait('METER_CALL_INVALID');
 try{
  const x=await db.prepare("UPDATE mel_neuron_legacy_inflight SET state=?,finished_at=? WHERE id=? AND worker_sha=? AND state='OPEN' AND started_at<=?").bind(state,now,id,workerSha,now).run();
  return ack(x)?{kind:'COMMITTED',state}:wait('METER_CLOSE_UNCONFIRMED');
 }catch{return wait('METER_CLOSE_UNCONFIRMED');}
}
export async function readNeuronCutover(db){
 try{
  const row=await db.prepare("SELECT phase,revision,worker_sha,(SELECT COUNT(*) FROM mel_neuron_legacy_inflight WHERE state='OPEN') AS pending FROM mel_neuron_meter_cutover WHERE id=1").first();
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
  const x=await db.prepare("UPDATE mel_neuron_meter_cutover SET phase=?,revision=revision+1 WHERE id=1 AND phase=? AND revision=? AND worker_sha=?"+(target==='SHARED_READY'?" AND NOT EXISTS(SELECT 1 FROM mel_neuron_legacy_inflight WHERE state='OPEN')":"")).bind(target,from,expectedRevision,workerSha).run();
  return ack(x)?{kind:'COMMITTED',phase:target,revision:expectedRevision+1}:wait('METER_TRANSITION_DENIED_OR_UNCONFIRMED');
 }catch{return wait('METER_TRANSITION_DENIED_OR_UNCONFIRMED');}
}

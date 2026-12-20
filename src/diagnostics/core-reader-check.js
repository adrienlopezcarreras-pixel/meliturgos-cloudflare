import {key,validSha,ttl,fresh,sameScope,projectReaderSample,repositoryIssueText} from './core-reader-sample.js';
import {readAutonomyControl,autonomyControlCasValues,AUTONOMY_CONTROL_CAS_PREDICATE} from '../evolution/autonomy-control.js';
import {MAINTENANCE_FENCE_ID} from '../maintenance/maintenance-gate.js';
import {diagnoseChatCodeAccess} from '../api/chat-code-diagnostic.js';

// One public reference file, no user text and no model. A positive sample
// can never mark a capability or a roadmap objective as globally verified.
const repo='adrienlopezcarreras-pixel/meliturgos-cloudflare';
const active=(control,worker)=>control?.paused===false&&control.max_autonomy===true&&
  !control.owner_stopped&&!control.repair&&!control.repair_invalid&&control.launch_approved_sha===worker&&
  Number.isSafeInteger(control.owner_control_version)&&control.owner_control_version>0&&
  /^[0-9a-f]{64}$/.test(control.launch_gate_digest||'');
const check="EXISTS(SELECT 1 FROM dev_bridge_state WHERE "+AUTONOMY_CONTROL_CAS_PREDICATE+
  " AND json_extract(metadata_json,'$.owner_stopped') IS NOT 1 AND json_extract(metadata_json,'$.paused') IS NOT 1"+
  " AND json_extract(metadata_json,'$.repair') IS NULL AND json_extract(metadata_json,'$.owner_control_version')=?"+
  " AND json_extract(metadata_json,'$.launch_approved_sha')=? AND json_extract(metadata_json,'$.launch_gate_digest')=?"+
  " AND (status='MAX_AUTONOMY' OR json_extract(metadata_json,'$.max_autonomy')=1 OR json_extract(metadata_json,'$.owner_override')=1)) "+
  "AND NOT EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND upper(status) NOT IN ('CLEAR','RUNNING'))";
const bind=control=>[...autonomyControlCasValues(control),control.owner_control_version,control.launch_approved_sha,control.launch_gate_digest,MAINTENANCE_FENCE_ID];
const load=db=>db.prepare('SELECT last_seen,status,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(key).first();

// Called by the scheduled handler only. Reserve once across duplicate cron
// invocations. Expired reservations can retry these fixed GETs after a crash.
export async function checkCoreReaders(env,createBus,now=Date.now){
 const worker=env.MEL_DEPLOYED_GIT_SHA||(typeof MEL_DEPLOYED_GIT_SHA!=='undefined'?MEL_DEPLOYED_GIT_SHA:'');
 const db=env.DB;
 if(!validSha(worker)||env.MEL_GITHUB_REPOSITORY!==repo||env.MEL_AUTONOMY_ENGINE!=='MAX2_ONLY'||
    env.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true'||!db?.prepare)return 'SKIPPED';
 const control=await readAutonomyControl(db);
 if(!active(control,worker))return 'SKIPPED';
 const prior=await load(db),start=now();
 if(!Number.isSafeInteger(start)||start<1||prior&&(prior.last_seen>=start||
    fresh(prior,start)&&sameScope(prior,worker,control)))return 'SKIPPED';
 const scope={worker,version:control.owner_control_version};
 const reservation=JSON.stringify({...scope,nonce:crypto.randomUUID()});
 const claimed=await db.prepare(
  "INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) SELECT ?,?,'CHECKING',? WHERE "+check+
  " ON CONFLICT(bridge_id) DO UPDATE SET last_seen=excluded.last_seen,status='CHECKING',metadata_json=excluded.metadata_json "+
  "WHERE dev_bridge_state.last_seen=? AND dev_bridge_state.metadata_json=?")
  .bind(key,start,reservation,...bind(control),prior?.last_seen??-1,prior?.metadata_json??'').run();
 if(claimed.meta?.changes!==1)return 'SKIPPED';
 const result=await diagnoseChatCodeAccess({bus:createBus(),env,context:{
   owner:env.MELITURGOS_USER||'owner',permissions:[],approvedCapabilities:[],requestId:crypto.randomUUID()
 }});
 const {verified,read,pinned,matching_line,search_complete,repository_live,repository_issue,repository_snapshot}=result.summary;
 const at=now();
 if(at<start||at-start>=ttl('CHECKING'))return 'EXPIRED';
 const status=verified?'MATCHED':'INCOMPLETE';
 const record={...scope,read,pinned,matching_line,search_complete,repository_live,repository_issue,repository_snapshot};
 const saved=await db.prepare('UPDATE dev_bridge_state SET last_seen=?,status=?,metadata_json=? '+
   "WHERE bridge_id=? AND last_seen=? AND status='CHECKING' AND metadata_json=? AND "+check)
   .bind(at,status,JSON.stringify(record),key,start,reservation,...bind(control)).run();
 return saved.meta?.changes===1?status:'DISCARDED';
}

// Render only a closed vocabulary, tied to the caller's current deployment
// and the same owner epoch. Never render SQL strings or source fragments.
export async function readCoreReaderCheck(db,now,worker){
 if(!validSha(worker))return null;
 const row=await load(db);
 if(!fresh(row,now)||!['MATCHED','INCOMPLETE'].includes(row.status))return null;
 const control=await readAutonomyControl(db);
 if(!active(control,worker))return null;
 const proof=projectReaderSample(row,now,worker,control);
 if(!proof)return null;
 const detail=!proof.read?'Lecture du fichier non confirmée.':!proof.pinned?'Révision du code non confirmée.':
  !proof.matching_line||!proof.search_complete?'Recherche incomplète sur ce fichier.':
  !proof.repository_live?(repositoryIssueText(proof.repository_issue)||'Accès direct au dépôt non confirmé.')+
   (proof.repository_snapshot?' Les métadonnées disponibles viennent d’un instantané.':''):
   'Lecture et recherche concordantes sur le fichier de référence.';
 return {at:row.last_seen,matched:row.status==='MATCHED',scope:'single-file',
   text:'Accès au code · '+worker.slice(0,10)+' · '+new Date(row.last_seen).toISOString().slice(11,16)+' UTC. '+detail+
   (row.status==='INCOMPLETE'?' Prochain contrôle automatique après dix minutes si MAX2 reste actif.':'')};
}

import {bindCiEvent,projectCiReceipt,readAuditedCi} from './core-release-evidence.js';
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
 if(!Number.isSafeInteger(start)||start<1||prior?.last_seen>=start)return 'SKIPPED';
 // Reuse the normal reservation, owner epoch and evidence checks. Only
 // the first observation of a pending release gets an early follow-up.
 const same=prior&&sameScope(prior,worker,control);
 const followUp=same&&prior.status==='MATCHED'&&fresh(prior,start)&&
  start-prior.last_seen>=120000&&JSON.parse(prior.metadata_json).ci_issue==='PUBLISHING';
 if(same&&fresh(prior,start)&&!followUp)return 'SKIPPED';
 const scope={worker,version:control.owner_control_version};
 // Retain a same-epoch audited receipt during this short, fenced refresh.
 const priorCi=prior?.status==='MATCHED'&&same?JSON.parse(prior.metadata_json).ci:null;
 const reservation=JSON.stringify({...scope,nonce:crypto.randomUUID(),...(priorCi?{ci:priorCi}:{})});
 const claimed=await db.prepare(
  "INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) SELECT ?,?,'CHECKING',? WHERE "+check+
  " ON CONFLICT(bridge_id) DO UPDATE SET last_seen=excluded.last_seen,status='CHECKING',metadata_json=excluded.metadata_json "+
  "WHERE dev_bridge_state.last_seen=? AND dev_bridge_state.metadata_json=?")
  .bind(key,start,reservation,...bind(control),prior?.last_seen??-1,prior?.metadata_json??'').run();
 if(claimed.meta?.changes!==1)return 'SKIPPED';
 const bus=createBus();
 const context={owner:env.MELITURGOS_USER||'owner',permissions:[],approvedCapabilities:[],requestId:crypto.randomUUID()};
 const result=await diagnoseChatCodeAccess({bus,env,context});
 const {verified,read,pinned,matching_line,search_complete,repository_live,repository_issue,repository_snapshot}=result.summary;
 // This second, independent read never changes the verdict on the source file.
 let ci=null,ci_issue=null;
 if(verified&&typeof bus.executeDetailed==='function'&&
    await db.prepare('SELECT 1 AS allowed WHERE '+check).bind(...bind(control)).first()){
  try{
   const observed=await bus.executeDetailed('github.actions.runs.read',{deployed_candidate:true},{...context,requestId:crypto.randomUUID()});
   ci=await bindCiEvent(db,projectCiReceipt(observed,worker,now()),start);
   if(!ci)ci_issue='AUDIT';
  }catch(error){
   ci_issue=({
    CANDIDATE_RELEASE_IN_PROGRESS:followUp?'RUN':'PUBLISHING',
    CANDIDATE_CI_RUN_NOT_GREEN:'RUN',CANDIDATE_CI_ORDER_UNPROVEN:'ORDER',
    CANDIDATE_CI_ARTIFACT_UNVERIFIED:'ARTIFACT',CANDIDATE_CI_EVIDENCE_INCOMPLETE:'EVIDENCE'
   })[error?.code];
   if(typeof ci_issue!=='string')ci_issue='ACCESS';
  }
 }
 const at=now();
 if(at<start||at-start>=ttl('CHECKING'))return 'EXPIRED';
 const status=verified?'MATCHED':'INCOMPLETE';
 const record={...scope,...(ci?{ci}:ci_issue?{ci_issue}:{}),read,pinned,matching_line,search_complete,repository_live,repository_issue,repository_snapshot};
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
 const ci=proof.state==='MATCHED'?await readAuditedCi(db,key,worker,now,row.last_seen-120001):null;
 const ciIssue=JSON.parse(row.metadata_json).ci_issue;
 const issues={
  PUBLISHING:'La publication de cette version est encore en cours.',
  RUN:'Une exécution de CI ou de publication attend encore un résultat positif.',
  ORDER:'Je ne peux pas confirmer que la CI a réussi avant la mise en production.',
  ARTIFACT:'Une pièce de la CI est périmée ou ne correspond pas à cette version.',
  EVIDENCE:'Le dossier de test ou de déploiement est incomplet.',
  ACCESS:'Je ne peux pas relire les exécutions GitHub de cette version.',
  AUDIT:'Le reçu de contrôle de la CI manque dans le journal.'
 };
 const failure=typeof ciIssue==='string'&&Object.hasOwn(issues,ciIssue)?issues[ciIssue]:'Preuve de CI et de déploiement non confirmée.';
 return {at:row.last_seen,matched:row.status==='MATCHED',scope:'single-file',
   text:'Accès au code · '+worker.slice(0,10)+' · '+new Date(row.last_seen).toISOString().slice(11,16)+' UTC. '+detail+
   (ci?' CI #'+ci.ci_id+' validée avant le déploiement #'+ci.release_id+'. Tests et attestation des dépendances présents.':
     proof.state==='MATCHED'?' '+failure+(ciIssue==='PUBLISHING'?
       ' Je relirai les preuves après deux minutes si MAX2 reste actif.':
       ' Je revérifierai au prochain contrôle du code si MAX2 reste actif.'):'')+
   (row.status==='INCOMPLETE'?' Prochain contrôle automatique après dix minutes si MAX2 reste actif.':'')};
}

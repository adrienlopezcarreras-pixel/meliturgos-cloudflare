// Only fixed identifiers can cross the boundary between audit evidence and
// the repair queue. Tool arguments, outputs and failure strings never cross it.
import {listPersistentWork} from '../capabilities/work-introspection-capabilities.js';
import {readerIncident,readerLabels,readerAdvice} from './core-reader-incidents.js';
import {prepareIncidentWrite} from './error-ledger.js';

export const toolAreas=['autonomy','work','chat','knowledge','memory','mentor','media','web','image','teacher','audio','code','github','device','evolution','lora','capability','other'];
const work=new Map([
 ['list','liste des travaux'],['open','travaux ouverts'],['status','état du travail'],
 ['plan.generate','génération du plan'],['plan.save','enregistrement du plan'],['plan.get','lecture du plan'],
 ['plan.list','liste des plans'],['plan.history','historique du plan'],['task.update','mise à jour de la tâche'],
 ['plan.materialize','création depuis un plan'],['plan.sync','synchronisation du plan'],
 ['plan','planification'],['create','création'],['run','exécution'],['artifacts','fichiers produits'],
]);
const entries=new Map(toolAreas.map(area=>[area.toUpperCase(),area==='work'?'Work':area==='other'?'Autre outil':area]));
const workKey=op=>'WORK_'+op.toUpperCase().replaceAll('.','_');
for(const [op,label] of work)entries.set(workKey(op),'Work · '+label);
const codes=new Map([...entries].map(([id,label])=>['TOOL_'+id+'_FAILED',label]));

for(const [code,label] of readerLabels)codes.set(code,label);

export function toolIncident(capability,reason) {
 const reader=readerIncident(capability,reason);
 if(reader)return reader;
 const name=String(capability||''),area=name.split('.')[0],op=name.slice(5);
 const key=area==='work'&&work.has(op)?workKey(op):
   toolAreas.includes(area)?area.toUpperCase():'OTHER';
 return 'TOOL_'+key+'_FAILED';
}

export async function probeWork(db,failures) {
 const checks={};
 for(const [code,openOnly] of [['TOOL_WORK_LIST_FAILED',false],['TOOL_WORK_OPEN_FAILED',true]]){
  if(!failures.has(code))continue;
  // Bounded read only. No bus event, job creation, mutation or command replay.
  try{
   const r=await listPersistentWork(db,{limit:1,openOnly});
   checks[code]=r.store_initialized===true?'READABLE':'EMPTY';
  }catch{checks[code]='UNAVAILABLE';}
 }
 return checks;
}

export async function incidentWrites(db,failures,checks,at,key,previous){
 const writes=[];
 for(const [code,count] of failures) {
  if(!codes.has(code))continue;
  const diagnostic=checks[code]==='READABLE'?' Lecture de contrôle disponible.':
    checks[code]==='UNAVAILABLE'?' Lecture de contrôle en échec.':checks[code]==='EMPTY'?' Stockage non initialisé.':'';
  const detail='Isoler l’échec de '+codes.get(code)+'.'+diagnostic+' '+(readerAdvice(code)??
    'Vérifier les reçus et le contrat de l’outil. Reproduire hors production, sans réexécuter la commande d’origine.');
  writes.push(await prepareIncidentWrite(db,{code,count,detail,at,key,previous}));
 }
 return writes;
}


// A successful sibling tool is never proof for the failing operation.
// Retain only times for fixed Work operations. The minute cursor
// commits the observations and new failures in the same transaction.
const workCodes=[...work.keys()].map(op=>toolIncident('work.'+op));
const readable=['TOOL_WORK_LIST_FAILED','TOOL_WORK_OPEN_FAILED'];
const day=86400000;
const time=(n,at)=>Number.isSafeInteger(n)&&n>0&&n<=at;
export function workEvidence(previous,at) {
 const evidence={};
 for(const code of workCodes){
  const prior=previous?.[code];
  if(!prior)continue;
  const row={};
  if(time(prior.success,at)&&at-prior.success<7*day)row.success=prior.success;
  const r=prior.probe;
  if(readable.includes(code)&&time(r?.at,at)&&at-r.at<day&&time(r.changed,r.at-1)&&
     Number.isSafeInteger(r.generation)&&r.generation>0&&['EMPTY','READABLE','UNAVAILABLE'].includes(r.outcome))
   row.probe={at:r.at,changed:r.changed,generation:r.generation,outcome:r.outcome};
  if(row.success||row.probe)evidence[code]=row;
 }
 return evidence;
}

export function trackWork(evidence,row,at){
 if(typeof row.capability!=='string'||!row.capability.startsWith('work.')||!work.has(row.capability.slice(5)))return;
 const code=toolIncident(row.capability);
 if(row.status==='FAILED')delete evidence[code];
 if(row.status==='SUCCEEDED'&&time(row.occurred,at)){
  const item=(evidence[code]??={});
  item.success=Math.max(item.success||0,row.occurred);
 }
}

// When no user calls arrive, the two read-only contracts can still be
// checked after repair. Never replay a capability or load a task body.
export async function checkCompletedReads(db,evidence,incidents,at){
 const {results}=await db.prepare("SELECT e.code,e.repairs,j.updated_at AS changed FROM mel_error_ledger e "+
  "JOIN dev_jobs j ON j.id=e.job_id AND j.requested_by='mel-autonomy' "+
  "WHERE e.fingerprint IN ('core/tool|TOOL_WORK_LIST_FAILED','core/tool|TOOL_WORK_OPEN_FAILED') "+
  "AND e.source='core/tool' AND e.fingerprint='core/tool|'||e.code AND e.status='QUEUED' "+
  "AND j.status IN ('COMPLETED','DONE','DONE_VERIFIED','VERIFIED','ACCEPTED') "+
  "AND j.updated_at>=e.queued_at AND e.last_seen<=j.updated_at AND j.updated_at>? AND j.updated_at<? LIMIT 2")
  .bind(at-day,at).all();
 for(const {code,repairs,changed} of results||[]){
  if(!readable.includes(code)||incidents.has(code)||!Number.isSafeInteger(repairs)||repairs<1||!time(changed,at-1))continue;
  const prior=evidence[code]?.probe;
  if(evidence[code]?.success>changed&&(!prior||prior.at<=evidence[code].success))continue;
  if(prior?.changed===changed&&prior.generation===repairs&&
     at-prior.at<(prior.outcome==='READABLE'?3600000:300000))continue;
  const result=await probeWork(db,new Set([code]));
  (evidence[code]??={}).probe={at,changed,generation:repairs,outcome:result[code]};
 }
}

function followEvidence(row,evidence){
 if(!Number.isSafeInteger(row.changed)||!time(row.queued_at,row.changed)||row.repairs<1||
    row.state==='COMMITTED'||row.last_seen>row.changed)return null;
 const item=evidence?.[row.code], probe=item?.probe;
 if(item?.success>row.changed&&(!probe||probe.at<=item.success))return {at:item.success,stage:'OBSERVED'};
 if(probe?.changed!==row.changed||probe.generation!==row.repairs||probe.at<=row.changed)return null;
 if(probe.outcome==='READABLE')return {at:probe.at,stage:'CHECKED'};
 if(probe.outcome==='UNAVAILABLE')return {at:probe.at,stage:'UNAVAILABLE'};
 return null;
}

function remedy(code,check){
 if(readerAdvice(code))return readerAdvice(code);
 if(check==='UNAVAILABLE')return 'Contrôler le schéma et la requête Work, puis refaire le test de lecture.';
 if(check==='EMPTY')return 'Tester l’ouverture sans travail initialisé et la première sauvegarde.';
 if(check==='READABLE')return 'Comparer le filtre et les droits de lecture au contrat, puis tester le cas rejeté.';
 if(code==='TOOL_WORK_RUN_FAILED'||code==='TOOL_WORK_CREATE_FAILED')
   return 'Rapprocher le dernier reçu de la tâche sauvegardée et tester la reprise sans double exécution.';
 if(code.startsWith('TOOL_WORK_'))return 'Vérifier le contrat Work et reproduire le rejet avec une tâche isolée.';
 return 'Comparer le reçu au contrat de l’outil, reproduire l’échec en isolation et tester la correction.';
}
const phases={
 OPEN:'Incident enregistré. La correction attend une place dans la file.',
 QUEUED:'La mission de correction est en attente.',
 REVIEW:'Teacher a examiné le plan. La correction reste à vérifier.',
 RUNNING:'La mission de correction a démarré. Le résultat reste à vérifier.',
 FAILED:'La mission a échoué. Je conserve l’incident pour le prochain diagnostic.',
 CANCELLED:'La mission a été annulée. L’incident reste ouvert.',
 MISSING:'Le lien avec la mission est à vérifier. Aucun renvoi automatique.',
 CHECKED:'La lecture de contrôle a réussi après la fin de la mission. Je surveille les prochains appels pour vérifier que le problème ne revient pas.',
 OBSERVED:'Un nouvel appel de la même opération a réussi après la mission. Je surveille les récidives. Ce succès ne prouve pas le résultat de la demande initiale.',
 UNAVAILABLE:'La lecture de contrôle échoue encore après la mission. Je revérifierai la disponibilité du stockage sans rejouer la commande.',
 COMPLETED:'La mission est terminée. Je n’ai pas encore de preuve de correction de cet appel.',
 RETURNED:'Nouvel échec après la fin de la mission. La correction est à réexaminer.',
};
function phase(row){
 if(row.status==='OPEN')return 'OPEN';
 if(!row.state)return 'MISSING';
 if(['COMPLETED','DONE','DONE_VERIFIED','VERIFIED','ACCEPTED','COMMITTED'].includes(row.state))
  return row.last_seen>row.changed?'RETURNED':'COMPLETED';
 if(['CANCELLED','FAILED','QUEUED'].includes(row.state))return row.state;
 if(row.state==='TEACHER_APPROVED')return 'REVIEW';
 return ['RUNNING','EXECUTING','IMPLEMENTING','TESTING'].includes(row.state)?'RUNNING':'QUEUED';
}

export async function readToolsInRepair(db,now,checks={},observations={}){
 const rows=await db.prepare("SELECT e.code,e.count,e.first_seen,e.last_seen,e.status,e.queued_at,e.repairs,j.status AS state,j.updated_at AS changed "+
  "FROM mel_error_ledger e LEFT JOIN dev_jobs j ON e.status='QUEUED' AND e.job_id=j.id AND j.requested_by='mel-autonomy' "+
  "WHERE e.source='core/tool' AND e.fingerprint='core/tool|'||e.code AND e.status IN ('OPEN','QUEUED') "+
  "ORDER BY MAX(e.last_seen,COALESCE(j.updated_at,0),COALESCE(e.queued_at,0)) DESC,e.code LIMIT 24").all();
 const evidence=workEvidence(observations,now);
 const notices=[];
 for(const r of rows.results||[]){
  const at=Math.max(r.last_seen,r.queued_at||0,r.changed||0);
  if(!codes.has(r.code)||![at,r.first_seen,r.last_seen,r.count,r.repairs].every(Number.isSafeInteger)||
    !r.count||r.first_seen<=0||at>now||r.last_seen<r.first_seen)continue;
  const state=phase(r);
  const proof=state==='COMPLETED'?followEvidence(r,evidence):null;
  const stage=proof?.stage||state;
  const key=['repair',r.code,r.first_seen,r.repairs,stage].join('-');
  const check=checks?.[r.code];
  const diagnostic=check==='READABLE'?' La lecture de contrôle a réussi. La cause reste à vérifier.':
   check==='EMPTY'?' Aucun stockage initialisé lors du contrôle.':
   check==='UNAVAILABLE'?' La lecture de contrôle a aussi échoué.':'';
  const explanation=proof?phases[stage]:phases[stage]+diagnostic+' '+remedy(r.code,check);
  notices.push({key,at:proof?.at||at,stage,title:codes.get(r.code),text:r.count+(r.count===1?' échec. ':' échecs. ')+
    explanation+' Je n’ai pas rejoué la commande.'});
 }
 return notices.sort((a,b)=>b.at-a.at);
}

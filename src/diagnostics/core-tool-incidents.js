// Only fixed identifiers can cross the boundary between audit evidence and
// the repair queue. Tool arguments, outputs and failure strings never cross it.
import {listPersistentWork} from '../capabilities/work-introspection-capabilities.js';
import {prepareIncidentWrite} from './error-ledger.js';

export const toolAreas=['autonomy','work','chat','knowledge','memory','mentor','media','web','image','teacher','audio','code','device','evolution','lora','capability','other'];
const work=new Map([
 ['list','liste des travaux'],['open','travaux ouverts'],['status','état du travail'],
 ['plan','planification'],['create','création'],['run','exécution'],['artifacts','fichiers produits'],
]);
const entries=new Map(toolAreas.map(area=>[area.toUpperCase(),area==='work'?'Work':area==='other'?'Autre outil':area]));
for(const [op,label] of work)entries.set('WORK_'+op.toUpperCase(),'Work · '+label);
const codes=new Map([...entries].map(([id,label])=>['TOOL_'+id+'_FAILED',label]));

export function toolIncident(capability) {
 const [area,op,extra]=String(capability||'').split('.');
 const key=area==='work'&&extra===undefined&&work.has(op)?'WORK_'+op.toUpperCase():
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
  const detail='Isoler l’échec de '+codes.get(code)+'.'+diagnostic+
    ' Vérifier les reçus et le contrat de l’outil. Reproduire hors production, sans réexécuter la commande d’origine.';
  writes.push(await prepareIncidentWrite(db,{code,count,detail,at,key,previous}));
 }
 return writes;
}

function remedy(code,check){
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

export async function readToolsInRepair(db,now,checks={}){
 const rows=await db.prepare("SELECT e.code,e.count,e.first_seen,e.last_seen,e.status,e.queued_at,e.repairs,j.status AS state,j.updated_at AS changed "+
  "FROM mel_error_ledger e LEFT JOIN dev_jobs j ON e.status='QUEUED' AND e.job_id=j.id AND j.requested_by='mel-autonomy' "+
  "WHERE e.source='core/tool' AND e.fingerprint='core/tool|'||e.code AND e.status IN ('OPEN','QUEUED') "+
  "ORDER BY MAX(e.last_seen,COALESCE(j.updated_at,0),COALESCE(e.queued_at,0)) DESC,e.code LIMIT 24").all();
 const notices=[];
 for(const r of rows.results||[]){
  const at=Math.max(r.last_seen,r.queued_at||0,r.changed||0);
  if(!codes.has(r.code)||![at,r.first_seen,r.last_seen,r.count,r.repairs].every(Number.isSafeInteger)||
    !r.count||r.first_seen<=0||at>now||r.last_seen<r.first_seen)continue;
  const stage=phase(r);
  const key=['repair',r.code,r.first_seen,r.repairs,stage].join('-');
  const check=checks?.[r.code];
  const diagnostic=check==='READABLE'?' La lecture de contrôle a réussi. La cause reste à vérifier.':
   check==='EMPTY'?' Aucun stockage initialisé lors du contrôle.':
   check==='UNAVAILABLE'?' La lecture de contrôle a aussi échoué.':'';
  notices.push({key,at,stage,title:codes.get(r.code),text:r.count+(r.count===1?' échec. ':' échecs. ')+
    phases[stage]+diagnostic+' '+remedy(r.code,check)+' Je n’ai pas rejoué la commande.'});
 }
 return notices;
}

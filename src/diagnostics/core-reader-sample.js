// Shared between CORE and the offline operator. No Worker or model dependency.
export const key='runtime-watchdog:core:code-sample';
const repositoryIssues=Object.freeze({
 AUTHENTICATION:'GitHub a rejeté l’authentification.',
 ACCESS_DENIED:'GitHub a refusé la lecture du dépôt.',
 RATE_LIMIT:'GitHub signale une limite de requêtes.',
 NOT_FOUND:'Dépôt introuvable avec les droits actuels.',
 INVALID_RESPONSE:'Les métadonnées reçues ne confirment pas le dépôt configuré.',
 TIMEOUT:'La lecture GitHub a dépassé le délai.',
 REDIRECT_REJECTED:'La lecture du dépôt a été redirigée. Je ne peux pas confirmer sa destination.',
 NETWORK:'La connexion à GitHub a échoué.',
 UNAVAILABLE:'Le service de lecture GitHub est indisponible.',
});
export const repositoryIssueText=key=>typeof key==='string'&&Object.hasOwn(repositoryIssues,key)?repositoryIssues[key]:'';
export function classifyRepositoryIssue(code){
 if(typeof code!=='string')return 'UNAVAILABLE';
 switch(code){
  case 'GITHUB_REPOSITORY_READ_FAILED_AUTH_HTTP_401':return 'AUTHENTICATION';
  case 'GITHUB_REPOSITORY_READ_FAILED_AUTH_HTTP_403':return 'ACCESS_DENIED';
  case 'GITHUB_REPOSITORY_READ_FAILED_RATE_LIMITED_HTTP_403':
  case 'GITHUB_REPOSITORY_READ_FAILED_RATE_LIMITED_HTTP_429':return 'RATE_LIMIT';
  case 'GITHUB_REPOSITORY_READ_FAILED_HTTP_404':return 'NOT_FOUND';
  case 'GITHUB_REPOSITORY_READ_INVALID_RESPONSE':
  case 'GITHUB_REPOSITORY_READ_FAILED_INVALID_RESPONSE':return 'INVALID_RESPONSE';
  case 'GITHUB_REPOSITORY_READ_FAILED_REDIRECT_REJECTED':return 'REDIRECT_REJECTED';
  case 'TIMEOUT':
  case 'GITHUB_REPOSITORY_READ_FAILED_FETCH_ABORTERROR':
  case 'GITHUB_REPOSITORY_READ_FAILED_FETCH_TIMEOUTERROR':return 'TIMEOUT';
  default:return code.startsWith('GITHUB_REPOSITORY_READ_FAILED_FETCH_')?'NETWORK':'UNAVAILABLE';
 }
}
export const validSha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value);
export const ttl=status=>status==='MATCHED'?1800000:status==='CHECKING'?120000:600000;
export const fresh=(row,now)=>Number.isSafeInteger(row?.last_seen)&&row.last_seen>0&&row.last_seen<=now&&now-row.last_seen<ttl(row.status);
export function sameScope(row,worker,control){
 try{
  const data=JSON.parse(row.metadata_json);
  return data?.worker===worker&&data.version===control.owner_control_version;
 }catch{return false;}
}

// Return only the five checks on a single reference file. Untrusted metadata
// must never become an operator message, a global tool status or a grant.
export function projectReaderSample(row,now,worker,control){
 if(!validSha(worker)||!Number.isSafeInteger(now)||!fresh(row,now)||
    !Number.isSafeInteger(control?.owner_control_version)||control.owner_control_version<=0||
    control.paused!==false||control.max_autonomy!==true||control.launch_approved_sha!==worker||
    !['MATCHED','INCOMPLETE'].includes(row.status)||!sameScope(row,worker,control))return null;
 const {read,pinned,matching_line,search_complete,repository_live,repository_issue,repository_snapshot}=JSON.parse(row.metadata_json);
 const bits=[read,pinned,matching_line,search_complete,repository_live];
 if(!bits.every(f=>typeof f==='boolean')||bits.every(Boolean)!==(row.status==='MATCHED'))return null;
 return {at:row.last_seen,state:row.status,scope:'single-file',read,pinned,matching_line,search_complete,repository_live,
  ...(!repository_live&&repositoryIssueText(repository_issue)?{repository_issue,...(repository_snapshot===true?{repository_snapshot:true}:{})}:{})};
}

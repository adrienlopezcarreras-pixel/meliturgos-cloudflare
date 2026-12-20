// Shared between CORE and the offline operator. No Worker or model dependency.
export const key='runtime-watchdog:core:code-sample';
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
 const {read,pinned,matching_line,search_complete,repository_live}=JSON.parse(row.metadata_json);
 const bits=[read,pinned,matching_line,search_complete,repository_live];
 if(!bits.every(f=>typeof f==='boolean')||bits.every(Boolean)!==(row.status==='MATCHED'))return null;
 return {at:row.last_seen,state:row.status,scope:'single-file',read,pinned,matching_line,search_complete,repository_live};
}

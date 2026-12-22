// Only the two canonical workflows of the running MEL build. No SHA,
// workflow, URL or branch supplied by chat can change the lookup.
const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare';
const branch='candidate/mel-clean-autonomy';
const positive=n=>Number.isSafeInteger(n)&&n>0;
const green=o=>o?.status==='completed'&&o.conclusion==='success';
const utc=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s)?Date.parse(s):NaN;
const check=(ok,code='CANDIDATE_CI_EVIDENCE_INCOMPLETE')=>{
 if(!ok)throw Object.assign(Error(code),{code});
};
function unique(rows,name){
 check(Array.isArray(rows));
 const matches=rows.filter(v=>v?.name===name);
 check(matches.length===1);
 return matches[0];
}
function page(data,field){
 check(Array.isArray(data?.[field])&&data.total_count===data[field].length&&data.total_count<=100);
 return data[field];
}
export async function inspectDeployedCi(repo,sha,get){
 check(repo===repository&&typeof sha==='string'&&/^[a-f0-9]{40}$/.test(sha));
 async function run(name,ref){
  // The API orders by dispatch. A queued original can start later and
  // cancel a second dispatch. Never take a passing run from a partial list.
  const list=await get('/actions/workflows/'+name+'.yml/runs?branch='+encodeURIComponent(ref)+'&head_sha='+sha+'&per_page=5');
  const runs=page(list,'workflow_runs');
  check(runs.length>0&&runs.length<=5&&new Set(runs.map(r=>r?.id)).size===runs.length);
  for(const x of runs){
   check(positive(x?.id)&&positive(x.run_attempt)&&x.head_sha===sha&&x.head_branch===ref&&
    ['push','workflow_dispatch'].includes(x.event)&&x.name===name&&x.path==='.github/workflows/'+name+'.yml'&&
    x.repository?.full_name===repo&&positive(x.repository.id)&&x.head_repository?.full_name===repo&&x.head_repository.id===x.repository.id);
  }
  // The new Worker may start its first heartbeat while its own deployment
  // is finishing. This observation is never a successful release receipt.
  if(name==='deploy-cloudflare-release'&&runs.length===1&&runs[0].status==='in_progress'&&runs[0].conclusion===null)
   check(false,'CANDIDATE_RELEASE_IN_PROGRESS');
  const passed=runs.filter(green);
  check(passed.length===1,'CANDIDATE_CI_RUN_NOT_GREEN');
  const x=passed[0];
  check(runs.every(r=>r===x||r.status==='completed'&&r.conclusion==='cancelled'&&
    r.repository.id===x.repository.id&&utc(r.updated_at)<utc(x.updated_at)),'CANDIDATE_CI_RUN_NOT_GREEN');
  return x;
 }
 async function job(x,name,steps){
  const entry=unique(page(await get('/actions/runs/'+x.id+'/jobs?filter=latest&per_page=100'),'jobs'),name);
  check(green(entry)&&entry.run_id===x.id&&entry.run_attempt===x.run_attempt&&entry.head_sha===sha);
  for(const step of steps)check(green(unique(entry.steps,step)));
  return entry;
 }
 const [ci,release]=await Promise.all([run('full-candidate-ci',branch),run('deploy-cloudflare-release','main')]);
 check(ci.id!==release.id&&ci.repository.id===release.repository.id);
 const deploy='Deploy exact approved SHA to production';
 const [suite,publish,index]=await Promise.all([
  job(ci,'full-suite',['Install exact lockfile','Syntax','Full test suite','Generate SHA-bound mission test evidence',
   'Upload mission test evidence','Runtime dependency security gate','Upload runtime supply-chain attestation']),
  job(release,'deploy',[deploy,'Verify owner auth binding and exact deployment immediately']),
  get('/actions/runs/'+ci.id+'/artifacts?per_page=100')
 ]);
 const completed=utc(suite.completed_at),finished=utc(ci.updated_at),published=utc(unique(publish.steps,deploy).started_at);
 check(completed>0&&completed<=finished&&finished<published&&published<=Date.now(),'CANDIDATE_CI_ORDER_UNPROVEN');
 const ids=['founder-mission-test-evidence','runtime-supply-chain-attestation'].map(name=>{
  const a=unique(page(index,'artifacts'),name),r=a.workflow_run;
  check(a.expired===false&&positive(a.id)&&positive(a.size_in_bytes)&&typeof a.digest==='string'&&/^sha256:[0-9a-f]{64}$/.test(a.digest)&&
   r?.id===ci.id&&r.head_branch===branch&&r.head_sha===sha&&r.repository_id===ci.repository.id&&r.head_repository_id===ci.repository.id,'CANDIDATE_CI_ARTIFACT_UNVERIFIED');
  return a.id;
 });
 check(ids[0]!==ids[1]);
 return {provider:'github',repository:repo,transport:'direct-github-api',verified_sha:sha,
  ci_id:ci.id,ci_attempt:ci.run_attempt,ci_at:finished,release_id:release.id,release_attempt:release.run_attempt,
  deploy_at:published,tests_id:ids[0],security_id:ids[1]};
}

// Persist just the receipt identifiers and timestamps, never GitHub payloads.
export function projectCiReceipt(result,worker,at){
 const out=result?.output;
 if(result?.capability!=='github.actions.runs.read'||out?.transport!=='direct-github-api'||out.repository!==repository||
    out.verified_sha!==worker)return null;
 return compact(result.execution_id,out,at);
}
function compact(execution_id,out,at){
 const {ci_id,ci_attempt,ci_at,release_id,release_attempt,deploy_at,tests_id,security_id}=out;
 if(typeof execution_id!=='string'||!/^[a-f0-9-]{8,64}$/i.test(execution_id)||
    ![ci_id,ci_attempt,ci_at,release_id,release_attempt,deploy_at,tests_id,security_id].every(positive)||
    ci_at>=deploy_at||deploy_at>at||ci_id===release_id||tests_id===security_id)return null;
 return {execution_id,ci_id,ci_attempt,ci_at,release_id,release_attempt,deploy_at,tests_id,security_id};
}

export async function bindCiEvent(db,receipt,start){
 if(!receipt)return null;
 const audit=await db.prepare(`SELECT id,created_at FROM audit_logs WHERE action='capability_bus'
  AND created_at>=? AND json_valid(details_json) AND json_extract(details_json,'$.event_id')=?
  AND json_extract(details_json,'$.capability')='github.actions.runs.read'
  AND json_extract(details_json,'$.status')='SUCCEEDED' ORDER BY id DESC LIMIT 1`)
  .bind(start,receipt.execution_id).first();
 return positive(audit?.id)&&audit.created_at>=receipt.deploy_at?
  {...receipt,audit_id:audit.id,at:audit.created_at}:null;
}

// Both the scheduler and the UI require the exact persisted execution. A
// generic list of recent runs, a new release, or an interrupted observation
// cannot be used as evidence for either CI objective.
export async function readAuditedCi(db,key,worker,now,since){
 if(typeof worker!=='string'||!/^[a-f0-9]{40}$/.test(worker))return null;
 try{
  const row=await db.prepare('SELECT last_seen,status,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(key).first();
  if(!['MATCHED','CHECKING'].includes(row?.status)||row.last_seen>now||row.last_seen<=since)return null;
  const {ci,worker:observed}=JSON.parse(row.metadata_json);
  if(observed!==worker||!positive(ci?.audit_id)||!positive(ci.at)||ci.at<=since||ci.at>row.last_seen||
     (row.status==='CHECKING'?now-row.last_seen>=120000:row.last_seen-ci.at>=120000))return null;
  const receipt=compact(ci.execution_id,ci,ci.at);
  if(!receipt)return null;
  const audit=await db.prepare(`SELECT id FROM audit_logs WHERE id=? AND action='capability_bus' AND created_at=?
    AND json_valid(details_json) AND json_extract(details_json,'$.event_id')=?
    AND json_extract(details_json,'$.capability')='github.actions.runs.read'
    AND json_extract(details_json,'$.status')='SUCCEEDED'`).bind(ci.audit_id,ci.at,receipt.execution_id).first();
  return audit?{...receipt,at:ci.at}:null;
 }catch{return null;}
}

import {verifyModuleLabCandidateEvidence} from './module-lab-candidate-evidence.js';

// Private composition only. This verifies a completed owner-approved release,
// not a request to deploy. No write, provider, registry or activation exists here.
const ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const SHA=/^[a-f0-9]{40}$/;
const HEX=/^[a-f0-9]{64}$/;
const REPO=/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WORKFLOW='.github/workflows/deploy-cloudflare-release.yml';
const DOMAIN='mel.module-lab.registry-release-evidence.v1';
const FIELDS=['grant_id','key_sha256','owner','module_id','repository','source_sha','candidate_sha',
  'candidate_digest','plan_sha256','qualification_sha256','release_branch','workflow_sha','run_id',
  'run_attempt','owner_plan_id','registry_intent','issued_at','expires_at'];
const REQUIRED_STEPS=['Require explicit production approval','Capture current production rollback target',
  'Create verified pre-deploy production backup','Deploy exact approved SHA to production',
  'Verify production HTTP','Prepare and prove production autonomy launch evidence'];
const enc=new TextEncoder();
const jsonBytes=v=>enc.encode(JSON.stringify(v));
const fail=code=>{throw Object.assign(new Error('MODULE_LAB_RELEASE_'+code),{code:'MODULE_LAB_RELEASE_'+code,status:409});};
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const hash=async b=>hex(await crypto.subtle.digest('SHA-256',b));
const keys=(v,fs)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fs.length&&fs.every(k=>Object.hasOwn(v,k));
const equalBytes=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const branchOk=b=>typeof b==='string'&&/^release\/[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(b)&&
  !b.includes('..')&&!b.includes('//')&&!b.endsWith('/')&&
  !b.split('/').some(s=>s.startsWith('.')||s.endsWith('.lock')||s.endsWith('.'));

function base64(v,max){
  if(typeof v!=='string'||v.length>max||v.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(v))fail('ENCODING_INVALID');
  let raw;try{raw=atob(v);}catch{fail('ENCODING_INVALID');}
  if(btoa(raw)!==v)fail('ENCODING_INVALID');
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
function checkTime(p){
  const n=Date.now();
  if(!Number.isSafeInteger(p.issued_at)||!Number.isSafeInteger(p.expires_at)||
    p.issued_at>n||p.expires_at<=n||p.expires_at-p.issued_at>15*60*1000)fail('TIME_INVALID');
}
export function moduleLabReleaseSigningBytes(p){return jsonBytes([DOMAIN,...FIELDS.map(k=>p[k])]);}

async function readJson(body,max,signal,declared){
  if(!body?.getReader||(declared!==undefined&&(!Number.isSafeInteger(declared)||declared<1||declared>max)))fail('RECORD_INVALID');
  const chunks=[];let total=0;
  const reader=body.getReader();
  try{
    while(true){
      signal?.throwIfAborted();
      const {done,value}=await reader.read();
      if(done)break;
      if(!(value instanceof Uint8Array)||!value.length||total+value.length>max)fail('RECORD_INVALID');
      chunks.push(value);total+=value.length;
      // Chunk-count bound as well as a byte bound.
      if(chunks.length>2048)fail('RECORD_INVALID');
    }
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  if(!total||(declared!==undefined&&declared!==total))fail('RECORD_INVALID');
  const bytes=new Uint8Array(total);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch{fail('RECORD_INVALID');}
  return {bytes,value};
}
async function loadGrant(store,grantId,signal){
  signal?.throwIfAborted();
  const o=await store.get('module-lab/release/v1/'+grantId+'.json');
  signal?.throwIfAborted();
  if(!o||!Number.isSafeInteger(o.size))fail('RECORD_INVALID');
  return readJson(o.body,16384,signal,o.size);
}

// All GitHub requests use a fixed host, GET, exact repository and run/attempt.
// Refuse redirects, partial pages, oversized bodies, and any uncertain read.
async function githubGet(env,repo,suffix,signal,fetchImpl){
  signal?.throwIfAborted();
  const local=new AbortController();
  const cancel=()=>local.abort(signal?.reason);
  signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted)cancel();
  const timer=setTimeout(()=>local.abort(),10000);
  try{
    const response=await fetchImpl('https://api.github.com/repos/'+repo+'/'+suffix,{
      method:'GET',redirect:'manual',signal:local.signal,
      headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',
        Authorization:'Bearer '+env.MODULE_LAB_RELEASE_GITHUB_TOKEN}
    });
    if(response?.status!==200||response.redirected===true)fail('GITHUB_READ_UNVERIFIED');
    const {value}=await readJson(response.body,512000,local.signal);
    local.signal.throwIfAborted();
    return value;
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
function oneJob(jobs,name){
  const found=jobs.filter(j=>j?.name===name);
  if(found.length!==1||found[0].status!=='completed'||found[0].conclusion!=='success')fail('JOB_NOT_PROVEN');
  return found[0];
}
function oneStep(job,name,conclusion){
  if(!Array.isArray(job.steps))fail('STEP_NOT_PROVEN');
  const found=job.steps.filter(s=>s?.name===name);
  if(found.length!==1||found[0].status!=='completed'||found[0].conclusion!==conclusion)fail('STEP_NOT_PROVEN');
  return found[0];
}
async function verifyRun(env,p,signal,fetchImpl){
  const repo=p.repository,run=await githubGet(env,repo,'actions/runs/'+p.run_id,signal,fetchImpl);
  // head_sha is the workflow SHA, not expected_sha. The canonical run title
  // binds the manually dispatched expected_sha/release branch/options.
  const title='MEL owner '+p.owner_plan_id+' '+p.candidate_sha+' '+p.release_branch+' d0a0s0b0m0o0p1';
  const githubOwner=repo.split('/')[0];
  if(run?.id!==p.run_id||run.run_attempt!==p.run_attempt||run.repository?.full_name!==repo||
    run.head_repository?.full_name!==repo||run.head_branch!=='main'||run.head_sha!==p.workflow_sha||
    ![WORKFLOW,WORKFLOW+'@refs/heads/main'].includes(run.path)||run.event!=='workflow_dispatch'||
    run.display_title!==title||run.actor?.login!==githubOwner||run.triggering_actor?.login!==githubOwner||
    run.status!=='completed'||run.conclusion!=='success')fail('RUN_NOT_PROVEN');
  const result=await githubGet(env,repo,'actions/runs/'+p.run_id+'/attempts/'+p.run_attempt+'/jobs?per_page=100',signal,fetchImpl);
  const jobs=result?.jobs;
  if(!Array.isArray(jobs)||!jobs.length||jobs.length>100||result.total_count!==jobs.length||
    new Set(jobs.map(j=>j?.id)).size!==jobs.length||
    jobs.some(j=>!positive(j?.id)||j.run_id!==p.run_id||j.head_sha!==p.workflow_sha||
      (j.run_attempt!==undefined&&j.run_attempt!==p.run_attempt)))fail('JOB_PAGE_UNVERIFIED');
  const deploy=oneJob(jobs,'deploy');
  const steps=REQUIRED_STEPS.map(n=>oneStep(deploy,n,'success'));
  if(steps.some((s,i)=>!positive(s.number)||(i>0&&s.number<=steps[i-1].number)))fail('STEP_ORDER_UNVERIFIED');
  oneStep(deploy,'Automatic rollback on failed production verification','skipped');
  const post=oneJob(jobs,'post-release-health-gate / summary');
  oneStep(post,'Report exact post-release proof outcomes','success');
  return {run_id:run.id,run_attempt:run.run_attempt,deploy_job_id:deploy.id,post_release_job_id:post.id};
}

/** The release signer is different from both generation and qualification.
 * Candidate evidence is freshly resolved by the private runtime, never
 * accepted as a caller receipt. The deployed SHA is server-pinned.
 * GitHub metadata is fetched independently, not inferred from the signature.
 * This only verifies release evidence; it does not reserve a grant, touch the
 * production store or permit activation. A separate atomic gate is required.
 */
export async function verifyModuleLabReleaseEvidence({env,grantId,actor,reader,signal,fetchImpl=fetch}={}){
  if(typeof grantId!=='string'||!ID.test(grantId))fail('ID_INVALID');
  const store=env?.MODULE_LAB_RELEASE_STORE;
  if(!actor||actor!==env?.MELITURGOS_USER||typeof store?.get!=='function'||
    store===env.MODULE_LAB_AUTHORIZATION_STORE||store===env.MODULE_LAB_QUALIFICATION_STORE||
    !env?.MODULE_LAB_RELEASE_PUBLIC_KEY_SPKI||!env?.MODULE_LAB_RELEASE_GITHUB_TOKEN||
    typeof env.MODULE_LAB_RELEASE_GITHUB_TOKEN!=='string'||typeof env.MODULE_LAB_RELEASE_REPOSITORY!=='string'||
    !REPO.test(env.MODULE_LAB_RELEASE_REPOSITORY)||typeof env.MEL_DEPLOYED_GIT_SHA!=='string'||
    !SHA.test(env.MEL_DEPLOYED_GIT_SHA)||typeof fetchImpl!=='function')fail('TRUST_NOT_CONFIGURED');
  const deployed=env.MEL_DEPLOYED_GIT_SHA;
  const releaseSpki=env.MODULE_LAB_RELEASE_PUBLIC_KEY_SPKI;
  const repository=env.MODULE_LAB_RELEASE_REPOSITORY,token=env.MODULE_LAB_RELEASE_GITHUB_TOKEN;
  const assertTrust=()=>{
    if(env.MODULE_LAB_RELEASE_STORE!==store||env.MODULE_LAB_RELEASE_PUBLIC_KEY_SPKI!==releaseSpki||
      env.MODULE_LAB_RELEASE_REPOSITORY!==repository||env.MODULE_LAB_RELEASE_GITHUB_TOKEN!==token||
      env.MEL_DEPLOYED_GIT_SHA!==deployed||env.MELITURGOS_USER!==actor||
      store===env.MODULE_LAB_AUTHORIZATION_STORE||store===env.MODULE_LAB_QUALIFICATION_STORE)fail('EVIDENCE_CHANGED');
  };
  const der=base64(releaseSpki,512),keySha=await hash(der);
  const {bytes,value:envelope}=await loadGrant(store,grantId,signal);
  const p=envelope?.proof;
  if(!keys(envelope,['proof','signature'])||!keys(p,FIELDS)||
    p.grant_id!==grantId||p.key_sha256!==keySha||p.owner!==actor||!ID.test(p.module_id)||
    p.repository!==env.MODULE_LAB_RELEASE_REPOSITORY||p.candidate_sha!==deployed||!SHA.test(p.source_sha)||
    p.source_sha===p.candidate_sha||!SHA.test(p.workflow_sha)||
    ![p.candidate_digest,p.plan_sha256,p.qualification_sha256].every(x=>typeof x==='string'&&HEX.test(x))||
    !branchOk(p.release_branch)||!positive(p.run_id)||!positive(p.run_attempt)||
    typeof p.owner_plan_id!=='string'||!ID.test(p.owner_plan_id)||p.registry_intent!=='REGISTER_ONLY')fail('SCOPE_MISMATCH');
  const normalized=Object.fromEntries(FIELDS.map(k=>[k,p[k]]));
  if(!equalBytes(bytes,jsonBytes({proof:normalized,signature:envelope.signature})))fail('NON_CANONICAL');
  checkTime(p);
  let key;try{key=await crypto.subtle.importKey('spki',der,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);}
  catch{fail('KEY_INVALID');}
  const sig=base64(envelope.signature,100);
  if(sig.length!==64||!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,sig,moduleLabReleaseSigningBytes(p)))fail('SIGNATURE_INVALID');
  const qualify=()=>verifyModuleLabCandidateEvidence({env,grantId,actor,reader,signal});
  const match=q=>{
    if(q.status!=='CANDIDATE_EVIDENCE_VERIFIED_RELEASE_UNPROVEN'||q.grant_id!==grantId||q.owner!==actor||
      q.repository!==p.repository||q.module_id!==p.module_id||q.source_sha!==p.source_sha||
      q.candidate_sha!==p.candidate_sha||q.candidate_digest!==p.candidate_digest||
      q.plan_sha256!==p.plan_sha256||q.proof_sha256!==p.qualification_sha256)fail('QUALIFICATION_MISMATCH');
    if(![q.admission_key_sha256,q.qualification_key_sha256].every(x=>typeof x==='string'&&HEX.test(x))||
      [q.admission_key_sha256,q.qualification_key_sha256].includes(keySha))fail('KEY_NOT_INDEPENDENT');
  };
  const first=await qualify();match(first);
  // Also exclude the current admission key if it rotated after generation.
  if(keySha===await hash(base64(env.MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI,512)))fail('KEY_NOT_INDEPENDENT');
  checkTime(p);
  assertTrust();
  // Pin the read credential and refuse a trust change between the two
  // independent API reads. Never dispatch with a replacement credential.
  const guardedFetch=async(...args)=>{
    assertTrust();
    const response=await fetchImpl(...args);
    assertTrust();
    return response;
  };
  const evidence=await verifyRun({MODULE_LAB_RELEASE_GITHUB_TOKEN:token},p,signal,guardedFetch);
  const q=await qualify();match(q);
  if(q.admission_proof_sha256!==first.admission_proof_sha256||q.generation_control_sha256!==first.generation_control_sha256||
    q.admission_key_sha256!==first.admission_key_sha256)fail('EVIDENCE_CHANGED');
  const latest=await loadGrant(store,grantId,signal);
  if(!equalBytes(bytes,latest.bytes))fail('EVIDENCE_CHANGED');
  const releaseProofSha256=await hash(bytes);
  assertTrust();
  signal?.throwIfAborted();checkTime(p);
  return {status:'RELEASE_EVIDENCE_VERIFIED_AWAITING_ATOMIC_REGISTRY_GATE',grant_id:grantId,module_id:p.module_id,
    candidate_sha:p.candidate_sha,candidate_digest:p.candidate_digest,qualification_sha256:p.qualification_sha256,
    release_proof_sha256:releaseProofSha256,expires_at:Math.min(p.expires_at,q.expires_at),registry_intent:p.registry_intent,...evidence,
    owner:p.owner,source_sha:p.source_sha,repository:p.repository,plan_sha256:p.plan_sha256,
    admission_proof_sha256:q.admission_proof_sha256,admission_key_sha256:q.admission_key_sha256,
    qualification_key_sha256:q.qualification_key_sha256,release_key_sha256:keySha,
    generation_control_sha256:q.generation_control_sha256,candidate_files:q.candidate_files,branch:q.branch,
    activation_allowed:false,release_allowed:false,registry_write_allowed:false};
}

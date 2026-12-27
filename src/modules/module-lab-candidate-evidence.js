// Private, read-only qualification verifier. Never applies candidate files,
// registers a skill, consumes a release grant or activates/deploys anything.
const ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const SHA=/^[a-f0-9]{40}$/;
const HEX=/^[a-f0-9]{64}$/;
const STAGES=['validation','tests','sandbox','security','provenance'];
const DOMAIN='mel.module-lab.candidate-qualification.v1';
const enc=new TextEncoder();
const fail=code=>{throw Object.assign(new Error('MODULE_LAB_QUALIFICATION_'+code),{code:'MODULE_LAB_QUALIFICATION_'+code,status:409});};
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const hash=async (data,algorithm='SHA-256')=>hex(await crypto.subtle.digest(algorithm,data));
const keys=(value,fields)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===fields.length&&fields.every(k=>Object.hasOwn(value,k));
const pathSafe=p=>typeof p==='string'&&p.length<=500&&!p.includes('..')&&
  /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(p)&&!p.split('/').includes('.');
const modulePath=p=>pathSafe(p)&&/^src\/modules\/.+\.(?:[cm]?js|tsx?|jsx|json)$/.test(p);
const testPath=p=>pathSafe(p)&&/^tests\/.+\.test\.[cm]?js$/.test(p);
const sameBytes=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const jsonBytes=v=>enc.encode(JSON.stringify(v));
const FIELDS=['grant_id','key_sha256','owner','module_id','repository','branch','source_sha',
  'candidate_sha','candidate_digest','plan_sha256','reports','issued_at','expires_at'];

function base64(v,max){
  if(typeof v!=='string'||v.length>max||v.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(v))fail('ENCODING_INVALID');
  let raw;try{raw=atob(v);}catch{fail('ENCODING_INVALID');}
  if(btoa(raw)!==v)fail('ENCODING_INVALID');
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
async function record(store,path,signal){
  signal?.throwIfAborted();
  const o=await store.get(path);
  signal?.throwIfAborted();
  if(!o||!Number.isSafeInteger(o.size)||o.size<1||o.size>16384||!o.body?.getReader)fail('RECORD_INVALID');
  const bytes=new Uint8Array(o.size),reader=o.body.getReader();
  let offset=0;
  try{
    while(true){
      signal?.throwIfAborted();
      const {done,value}=await reader.read();
      if(done)break;
      if(!(value instanceof Uint8Array)||!value.length||offset+value.length>bytes.length)fail('RECORD_INVALID');
      bytes.set(value,offset);offset+=value.length;
    }
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  if(offset!==bytes.length)fail('RECORD_INVALID');
  let value;
  try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch{fail('RECORD_INVALID');}
  return {bytes,value};
}
function canonical(bytes,value){
  if(!sameBytes(bytes,jsonBytes(value)))fail('NON_CANONICAL');
}
export function candidateQualificationSigningBytes(proof){
  return jsonBytes([DOMAIN,...FIELDS.map(k=>proof[k])]);
}
function checkTime(proof){
  const n=Date.now();
  if(!Number.isSafeInteger(proof.issued_at)||!Number.isSafeInteger(proof.expires_at)||
    proof.issued_at>n||proof.expires_at<=n||proof.expires_at<=proof.issued_at||
    proof.expires_at-proof.issued_at>15*60*1000)fail('TIME_INVALID');
}

async function loadPlan(store,row,signal){
  const {bytes,value:p}=await record(store,'module-lab/review-plan/v1/'+row.plan_sha256+'.json',signal);
  if(await hash(bytes)!==row.plan_sha256||!keys(p,['schema','module_id','source_sha','changes','tests'])||
    p.schema!=='mel.module-lab.reviewed-plan/v1'||p.module_id!==row.module_id||p.source_sha!==row.source_sha||
    !Array.isArray(p.changes)||!Array.isArray(p.tests)||!p.changes.length||!p.tests.length||
    p.changes.length+p.tests.length>8)fail('PLAN_INVALID');
  const seen=new Set();
  for(const [entries,pathOk] of [[p.changes,modulePath],[p.tests,testPath]]){
    for(const entry of entries){
      if(!keys(entry,['path','blob_sha'])||!pathOk(entry.path)||typeof entry.blob_sha!=='string'||
        !SHA.test(entry.blob_sha)||seen.has(entry.path))fail('PLAN_INVALID');
      seen.add(entry.path);
    }
  }
  canonical(bytes,{schema:p.schema,module_id:p.module_id,source_sha:p.source_sha,
    changes:p.changes.map(({path,blob_sha})=>({path,blob_sha})),tests:p.tests.map(({path,blob_sha})=>({path,blob_sha}))});
  return p;
}

async function readCandidate(reader,proof,plan,signal){
  if(reader?.pinned_sha!==proof.candidate_sha||reader?.content_ref!==proof.candidate_sha||
    reader.repository!==proof.repository||reader.branch!==proof.branch||
    typeof reader.approvedSnapshot!=='function'||typeof reader.read!=='function')fail('CANDIDATE_PIN_REQUIRED');
  const snap=await reader.approvedSnapshot();
  signal?.throwIfAborted();
  if(snap?.remote_verified!==true||snap.pinned!==true||snap.sha!==proof.candidate_sha||
    snap.repository!==proof.repository||snap.branch!==proof.branch)fail('CANDIDATE_PIN_REQUIRED');
  const files=[],changedPaths=[],candidateFiles=[];
  let total=0;
  for(const entry of [...plan.changes,...plan.tests]){
    signal?.throwIfAborted();
    const file=await reader.read(entry.path);
    signal?.throwIfAborted();
    if(file?.path!==entry.path||file.repository!==proof.repository||file.branch!==proof.branch||
      file.partial===true||file.source_ref!==proof.candidate_sha||
      typeof file.content!=='string'||typeof file.sha!=='string'||!SHA.test(file.sha))fail('CANDIDATE_BLOB_INVALID');
    const data=enc.encode(file.content);
    if(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)!==file.content)fail('CANDIDATE_BLOB_INVALID');
    total+=data.length;if(total>720000)fail('CANDIDATE_BUDGET');
    const header=enc.encode('blob '+data.length+'\0'),blob=new Uint8Array(header.length+data.length);
    blob.set(header);blob.set(data,header.length);
    if(await hash(blob,'SHA-1')!==file.sha)fail('CANDIDATE_BLOB_INVALID');
    if(plan.tests.includes(entry)){
      if(file.sha!==entry.blob_sha)fail('TEST_BLOB_CHANGED');
    }else{
      if(file.sha!==entry.blob_sha)changedPaths.push(entry.path);
      const sha256=await hash(data);
      files.push({path:entry.path,base_blob_sha:entry.blob_sha,sha256});
      candidateFiles.push({path:entry.path,blob_sha:file.sha,sha256,changed:file.sha!==entry.blob_sha});
    }
  }
  if(!changedPaths.length||await hash(jsonBytes({
    schema:'mel.module-lab.unverified-candidate/v1',grant_id:proof.grant_id,
    source_sha:proof.source_sha,plan_sha256:proof.plan_sha256,files
  }))!==proof.candidate_digest)fail('CANDIDATE_DIGEST_MISMATCH');
  return {changedPaths,candidateFiles};
}

// Reports are actual bounded canonical stored records, not caller booleans.
// The independent signature covers their exact digests. Provenance's complete
// diff assertion is an attestation by that signer, not a local full-tree diff.
async function verifyReports(store,proof,plan,changedPaths,signal){
  const verified=[];
  for(const item of proof.reports){
    const {bytes,value:r}=await record(store,'module-lab/qualification-report/v1/'+item.sha256+'.json',signal);
    if(await hash(bytes)!==item.sha256||!keys(r,['schema','stage','candidate_sha','plan_sha256','run_id','status','details'])||
      r.schema!=='mel.module-lab.qualification-report/v1'||r.stage!==item.stage||r.candidate_sha!==proof.candidate_sha||
      r.plan_sha256!==proof.plan_sha256||typeof r.run_id!=='string'||!ID.test(r.run_id)||r.status!=='PASS')fail('REPORT_INVALID');
    const d=r.details;let details;
    switch(r.stage){
      case 'validation':
        if(!keys(d,['syntax_passed','imports_passed'])||d.syntax_passed!==true||d.imports_passed!==true)fail('REPORT_INVALID');
        details={syntax_passed:true,imports_passed:true};break;
      case 'tests':
        if(!keys(d,['test_blobs','tests_run','tests_failed','tests_skipped'])||
          JSON.stringify(d.test_blobs)!==JSON.stringify(plan.tests)||!Number.isSafeInteger(d.tests_run)||
          d.tests_run<plan.tests.length||d.tests_failed!==0||d.tests_skipped!==0)fail('REPORT_INVALID');
        details={test_blobs:plan.tests,tests_run:d.tests_run,tests_failed:0,tests_skipped:0};break;
      case 'sandbox':
        if(!keys(d,['isolated','production_mutation','external_network'])||d.isolated!==true||
          d.production_mutation!==false||d.external_network!==false)fail('REPORT_INVALID');
        details={isolated:true,production_mutation:false,external_network:false};break;
      case 'security':
        if(!keys(d,['blocking_findings','secrets_exposed'])||d.blocking_findings!==0||d.secrets_exposed!==false)fail('REPORT_INVALID');
        details={blocking_findings:0,secrets_exposed:false};break;
      case 'provenance':
        if(!keys(d,['parent_sha','complete_diff','changed_paths'])||d.parent_sha!==proof.source_sha||
          d.complete_diff!==true||JSON.stringify(d.changed_paths)!==JSON.stringify(changedPaths))fail('REPORT_INVALID');
        details={parent_sha:proof.source_sha,complete_diff:true,changed_paths:changedPaths};break;
      default:fail('REPORT_INVALID');
    }
    canonical(bytes,{schema:r.schema,stage:r.stage,candidate_sha:r.candidate_sha,plan_sha256:r.plan_sha256,
      run_id:r.run_id,status:r.status,details});
    verified.push({stage:r.stage,run_id:r.run_id,sha256:item.sha256});
  }
  return verified;
}

// The only caller-supplied selector is an opaque grant ID. The candidate
// reader is a private server-composed exact-SHA reader, never an HTTP body.
export async function verifyModuleLabCandidateEvidence({env,grantId,actor,reader,signal}={}){
  if(typeof grantId!=='string'||!ID.test(grantId))fail('ID_INVALID');
  const db=env?.MODULE_LAB_ADMISSION_DB,store=env?.MODULE_LAB_QUALIFICATION_STORE,
    admission=env?.MODULE_LAB_AUTHORIZATION_STORE;
  if(!actor||actor!==env?.MELITURGOS_USER||typeof db?.prepare!=='function'||!env?.DB||db===env.DB||
    typeof store?.get!=='function'||typeof admission?.get!=='function'||store===admission||
    !env?.MODULE_LAB_QUALIFICATION_PUBLIC_KEY_SPKI||!env?.MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI)fail('TRUST_NOT_CONFIGURED');
  signal?.throwIfAborted();
  const readRow=()=>db.prepare(`SELECT r.grant_id,r.owner,r.module_id,r.source_sha,r.plan_sha256,r.proof_sha256,
    r.key_sha256,r.owner_control_sha256,g.candidate_digest,g.state
    FROM module_lab_admission_reservations r JOIN module_lab_generation_claims g ON g.grant_id=r.grant_id
    AND g.proof_sha256=r.proof_sha256 AND g.plan_sha256=r.plan_sha256
    AND g.owner_control_sha256=r.owner_control_sha256
    WHERE r.grant_id=? AND r.owner=? AND r.status='RESERVED_PENDING_EXECUTION_GATE'
    AND g.state='GENERATED_UNVERIFIED'
    AND NOT EXISTS(SELECT 1 FROM module_lab_generation_revocations v WHERE v.grant_id=g.grant_id)`).bind(grantId,actor).first();
  const row=await readRow();
  if(!row||row.grant_id!==grantId||row.owner!==actor||!ID.test(row.module_id)||!SHA.test(row.source_sha)||
    ![row.plan_sha256,row.proof_sha256,row.key_sha256,row.owner_control_sha256,row.candidate_digest].every(x=>typeof x==='string'&&HEX.test(x)))
    fail('GENERATION_RECEIPT_REQUIRED');
  const qualificationSpki=env.MODULE_LAB_QUALIFICATION_PUBLIC_KEY_SPKI,
    admissionSpki=env.MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI;
  const der=base64(qualificationSpki,512),keySha=await hash(der);
  if(keySha===row.key_sha256||keySha===await hash(base64(admissionSpki,512)))fail('KEY_NOT_INDEPENDENT');
  let key;try{key=await crypto.subtle.importKey('spki',der,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);}
  catch{fail('KEY_INVALID');}
  const {bytes,value:envelope}=await record(store,'module-lab/qualification/v1/'+grantId+'.json',signal);
  const p=envelope?.proof;
  if(!keys(envelope,['proof','signature'])||!keys(p,FIELDS)||
    p.grant_id!==grantId||p.key_sha256!==keySha||p.owner!==row.owner||p.module_id!==row.module_id||
    p.source_sha!==row.source_sha||p.plan_sha256!==row.plan_sha256||p.candidate_digest!==row.candidate_digest||
    typeof p.candidate_sha!=='string'||!SHA.test(p.candidate_sha)||p.candidate_sha===p.source_sha||
    typeof p.repository!=='string'||p.repository.length>256||!p.repository.includes('/')||
    typeof p.branch!=='string'||!p.branch.length||p.branch.length>256||
    !Array.isArray(p.reports)||p.reports.length!==STAGES.length||
    p.reports.some((r,i)=>!keys(r,['stage','sha256'])||r.stage!==STAGES[i]||typeof r.sha256!=='string'||!HEX.test(r.sha256)))
    fail('SCOPE_MISMATCH');
  const normalized={...Object.fromEntries(FIELDS.map(k=>[k,p[k]])),
    reports:p.reports.map(({stage,sha256})=>({stage,sha256}))};
  canonical(bytes,{proof:normalized,signature:envelope.signature});
  checkTime(p);
  const sig=base64(envelope.signature,100);
  if(sig.length!==64||!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,sig,candidateQualificationSigningBytes(p)))
    fail('SIGNATURE_INVALID');
  // The generation ledger does not store the repository. Bind it to the
  // original admission envelope by the durable proof digest, even after the
  // short generation grant expired. Its expiry is not a new release grant.
  const original=await record(admission,'module-lab/admission/v1/'+grantId+'.json',signal);
  const grant=original.value?.grant;
  if(await hash(original.bytes)!==row.proof_sha256||grant?.grant_id!==grantId||
    grant.owner!==actor||grant.module_id!==row.module_id||grant.source_sha!==row.source_sha||
    grant.test_plan_sha256!==row.plan_sha256||grant.key_sha256!==row.key_sha256||
    grant.repository!==p.repository)fail('ADMISSION_RECEIPT_MISMATCH');
  const plan=await loadPlan(admission,row,signal);
  const {changedPaths,candidateFiles}=await readCandidate(reader,p,plan,signal);
  const reports=await verifyReports(store,p,plan,changedPaths,signal);
  // Finish all asynchronous digest work before the final trust, receipt,
  // abort and expiry fences; do not yield again after checking them.
  const proofSha=await hash(bytes);
  signal?.throwIfAborted();
  // The grant is mutable by its independent custodian; do not certify a
  // withdrawn or replaced envelope using its previously read bytes.
  const current=await record(store,'module-lab/qualification/v1/'+grantId+'.json',signal);
  if(!sameBytes(bytes,current.bytes))fail('EVIDENCE_CHANGED');
  const latest=await readRow();
  if(!latest||Object.keys(row).some(k=>latest[k]!==row[k]))fail('GENERATION_RECEIPT_CHANGED');
  if(env.MODULE_LAB_QUALIFICATION_PUBLIC_KEY_SPKI!==qualificationSpki||
    env.MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI!==admissionSpki||
    env.MODULE_LAB_QUALIFICATION_STORE!==store||env.MODULE_LAB_AUTHORIZATION_STORE!==admission||
    env.MODULE_LAB_ADMISSION_DB!==db||env.DB===db||env.MELITURGOS_USER!==actor)fail('EVIDENCE_CHANGED');
  signal?.throwIfAborted();checkTime(p);
  return {status:'CANDIDATE_EVIDENCE_VERIFIED_RELEASE_UNPROVEN',grant_id:grantId,module_id:p.module_id,
    source_sha:p.source_sha,candidate_sha:p.candidate_sha,candidate_digest:p.candidate_digest,
    plan_sha256:p.plan_sha256,proof_sha256:proofSha,reports,
    owner:p.owner,repository:p.repository,branch:p.branch,
    admission_key_sha256:row.key_sha256,qualification_key_sha256:keySha,
    admission_proof_sha256:row.proof_sha256,generation_control_sha256:row.owner_control_sha256,
    expires_at:p.expires_at,candidate_files:candidateFiles,
    activation_allowed:false,release_allowed:false,registry_write_allowed:false};
}

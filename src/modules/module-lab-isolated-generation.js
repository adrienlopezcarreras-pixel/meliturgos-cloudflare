import { inspectModuleLabSourcePreflight } from './module-lab-source-inspection.js';
import { ownerControlIdentity } from './module-lab-admission-reservation.js';
import { createModuleLabPrivateTransport } from './module-lab-private-transport.js';

const encoder=new TextEncoder();
const fail=code=>{throw Object.assign(new Error(code),{code,status:409});};
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const digest=async bytes=>hex(await crypto.subtle.digest('SHA-256',bytes));
const same=(a,b)=>a.version===b.version&&a.sha256===b.sha256;
const exactKeys=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));

// Both sides pin their own operator configuration independently. Never log or
// serialize these values: they identify the trusted bindings and signing root.
const trustFields=['DB','MODULE_LAB_ADMISSION_DB','MELITURGOS_USER','MEL_DEPLOYED_GIT_SHA',
  'MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI','MODULE_LAB_AUTHORIZATION_STORE',
  'MODULE_LAB_ADMISSION_RESERVATION_ENABLED'];
function generationTrustGuard(env,...sideFields){
  const fields=[...trustFields,...sideFields], values=fields.map(field=>env[field]);
  return ()=>{
    if(!fields.every((field,i)=>env[field]===values[i]))fail('MODULE_LAB_GENERATION_TRUST_CHANGED');
  };
}


async function loadReviewedSources(reader,plan,inspection,signal) {
  const sources=[];
  let total=0;
  for(const entry of [...plan.changes,...plan.tests]){
    signal?.throwIfAborted();
    const row=await reader.read(entry.path);
    signal?.throwIfAborted();
    if(row?.path!==entry.path||row.repository!==inspection.repository||row.branch!==inspection.branch||
      row.sha!==entry.blob_sha||row.partial===true||
      (row.source_ref!=null&&row.source_ref!==plan.source_sha)||typeof row.content!=='string')
      fail('MODULE_LAB_GENERATION_SOURCE_CHANGED');
    const bytes=encoder.encode(row.content);
    total+=bytes.length;
    if(total>720000)fail('MODULE_LAB_GENERATION_SOURCE_BUDGET');
    const header=encoder.encode('blob '+bytes.length+'\0');
    const gitBytes=new Uint8Array(header.length+bytes.length);
    gitBytes.set(header);gitBytes.set(bytes,header.length);
    if(hex(await crypto.subtle.digest('SHA-1',gitBytes))!==entry.blob_sha)
      fail('MODULE_LAB_GENERATION_SOURCE_CHANGED');
    sources.push({path:entry.path,blob_sha:entry.blob_sha,content:row.content});
  }
  return sources;
}

function checkTime(proof,signal){
  signal?.throwIfAborted();
  if(Date.now()>=proof.expires_at)fail('MODULE_LAB_GRANT_TIME_INVALID');
}

// The qualified local adapter must honor the signal. A timeout is a consumed
// attempt, not permission to retry; the coordinator discards any late result.
const CONTROL_POLL_MS = 1000;

// A single in-flight read at a time; a failed/unknown control read is a veto.
// The timer and monitor are cancelled on every exit. Abort is a best-effort
// signal to the qualified adapter, never proof that its remote work stopped.
async function localGenerationWithDeadline(generateLocal,request,requireCurrent,signal){
  signal?.throwIfAborted();
  const remaining=request.expires_at-Date.now();
  if(remaining<=0)fail('MODULE_LAB_GRANT_TIME_INVALID');
  const controller=new AbortController();
  let deadlineTimer,pollTimer,finished=false,onAbort;
  try{
    const veto=new Promise((_,reject)=>{
      const rejectAndAbort=error=>{
        if(finished)return;
        reject(error);
        controller.abort(error);
      };
      onAbort=()=>rejectAndAbort(signal.reason);
      signal?.addEventListener('abort',onAbort,{once:true});
      if(signal?.aborted)onAbort();
      deadlineTimer=setTimeout(()=>rejectAndAbort(Object.assign(
        new Error('MODULE_LAB_GENERATION_DEADLINE'),{code:'MODULE_LAB_GENERATION_DEADLINE'}
      )),remaining);
      const poll=async()=>{
        if(finished||controller.signal.aborted)return;
        try{
          await requireCurrent();
          if(!finished&&!controller.signal.aborted)pollTimer=setTimeout(poll,CONTROL_POLL_MS);
        }catch(error){rejectAndAbort(error);}
      };
      pollTimer=setTimeout(poll,CONTROL_POLL_MS);
    });
    const output=await Promise.race([Promise.resolve().then(()=>{
      controller.signal.throwIfAborted();
      return generateLocal({...request,signal:controller.signal});
    }),veto]);
    controller.signal.throwIfAborted();
    if(Date.now()>=request.expires_at){
      const error=Object.assign(new Error('MODULE_LAB_GENERATION_DEADLINE'),{code:'MODULE_LAB_GENERATION_DEADLINE'});
      controller.abort(error);throw error;
    }
    return output;
  }finally{
    finished=true;
    clearTimeout(deadlineTimer);
    clearTimeout(pollTimer);
    if(onAbort)signal?.removeEventListener('abort',onAbort);
  }
}

// Persist cancellation independently of the transport signal. A lost
// acknowledgement is not proof of revocation, and must never trigger replay.
async function revokeUnconfirmedAttempt(db,proof){
  let timer;
  try{
    await Promise.race([Promise.resolve().then(async()=>{
      const result=await db.prepare(`INSERT INTO module_lab_generation_revocations (grant_id,proof_sha256,revoked_at)
        SELECT grant_id,proof_sha256,? FROM module_lab_generation_claims
        WHERE grant_id=? AND proof_sha256=? AND state IN ('CLAIMED_NON_REPLAYABLE','DISPATCHED_NON_REPLAYABLE')
        ON CONFLICT DO NOTHING`).bind(Date.now(),proof.grant_id,proof.proof_sha256).run();
      if(result?.success!==true||![0,1].includes(result?.meta?.changes))throw Error('revocation write uncertain');
      if(result.meta.changes===0){
        const row=await db.prepare('SELECT proof_sha256 FROM module_lab_generation_revocations WHERE grant_id=?')
          .bind(proof.grant_id).first();
        if(row?.proof_sha256!==proof.proof_sha256)throw Error('revocation absent');
      }
    }),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('revocation deadline')),1000);})]);
  }catch{fail('MODULE_LAB_GENERATION_REVOCATION_UNCONFIRMED_DO_NOT_RETRY');}
  finally{clearTimeout(timer);}
}

// Trusted runtime composition only. No public route, arbitrary shell, fallback
// provider, Git write, test execution, activation or release. The companion service defined below independently checks the authorization,
// source bytes, exact owner control, expiry and durable one-shot dispatch claim.
// Only a separately isolated and qualified service may be configured.
// The claim consumes the one-shot opportunity before dispatch. No automatic
// replay after cancellation, an uncertain response, or STOP during inference.
export async function generateReservedModuleLabCandidate({env,goal,paths,reader,deployedSha,actor,authorizationId,signal}={}){
  const db=env?.MODULE_LAB_ADMISSION_DB,ownerDb=env?.DB;
  const binding=env?.MODULE_LAB_ISOLATED_GENERATOR;
  const mode=env?.MODULE_LAB_ISOLATED_TRANSPORT_MODE;
  // Explicit mode selection, not a fallback. Legacy trusted object composition
  // is unchanged; private fetch can only be selected by operator configuration.
  const generator=mode==='private-fetch-v1'&&typeof binding?.fetch==='function'
    ?createModuleLabPrivateTransport(binding):mode===undefined?binding:null;
  if(env?.MODULE_LAB_ADMISSION_RESERVATION_ENABLED!=='true'||
    env?.MODULE_LAB_ISOLATED_GENERATION_ENABLED!=='true'||
    typeof db?.prepare!=='function'||typeof ownerDb?.prepare!=='function'||db===ownerDb||
    typeof generator?.generateCandidate!=='function')
    fail('MODULE_LAB_ISOLATED_GENERATOR_NOT_CONFIGURED');
  if(typeof deployedSha!=='string'||!/^[a-f0-9]{40}$/.test(deployedSha)||
    env.MEL_DEPLOYED_GIT_SHA?.toLowerCase()!==deployedSha)
    fail('MODULE_LAB_ADMISSION_PIN_REQUIRED');
  if(!actor||actor!==env.MELITURGOS_USER)fail('MODULE_LAB_INSPECTION_OWNER_REQUIRED');

  const requireTrust=generationTrustGuard(env,'MODULE_LAB_ISOLATED_GENERATION_ENABLED','MODULE_LAB_ISOLATED_GENERATOR','MODULE_LAB_ISOLATED_TRANSPORT_MODE');
  signal?.throwIfAborted();
  const before=await ownerControlIdentity(ownerDb);
  requireTrust();
  const preflight=await inspectModuleLabSourcePreflight({env,goal,paths,reader,deployedSha,actor,authorizationId,signal});
  requireTrust();
  const proof=preflight.authorization_proof;
  if(proof?.status!=='VERIFIED_AWAITING_ATOMIC_ADMISSION'||proof.reviewed_plan_verified!==true||
    proof.grant_consumed!==false||proof.code_generation_allowed!==false||proof.activation_allowed!==false)
    fail('MODULE_LAB_ADMISSION_PROOF_REQUIRED');
  const plan=proof.reviewed_plan;
  const sources=await loadReviewedSources(reader,plan,preflight.inspection,signal);
  const current=await ownerControlIdentity(ownerDb);
  requireTrust();
  if(!same(before,current))fail('MODULE_LAB_ADMISSION_OWNER_CONTROL_CHANGED');
  checkTime(proof,signal);
  let result;
  try{
    result=await db.prepare(`INSERT INTO module_lab_generation_claims
      (grant_id,proof_sha256,plan_sha256,owner_control_sha256,claimed_at,state)
      SELECT r.grant_id,r.proof_sha256,r.plan_sha256,r.owner_control_sha256,?,
        'CLAIMED_NON_REPLAYABLE'
      FROM module_lab_admission_reservations r
      JOIN module_lab_admission_control c ON c.id=1
      WHERE r.grant_id=? AND r.owner=? AND r.source_sha=? AND r.module_id=?
        AND r.proof_sha256=? AND r.plan_sha256=? AND r.key_sha256=?
        AND r.owner_control_version=? AND r.owner_control_sha256=?
        AND r.status='RESERVED_PENDING_EXECUTION_GATE' AND r.expires_at=?
        AND c.owner=r.owner AND c.source_sha=r.source_sha
        AND c.owner_control_version=r.owner_control_version AND c.owner_control_sha256=r.owner_control_sha256
        AND c.enabled=1 AND c.paused=0 AND c.owner_stopped=0
        AND NOT EXISTS(SELECT 1 FROM module_lab_generation_revocations v WHERE v.grant_id=r.grant_id)
        AND r.expires_at > CAST((julianday('now') - 2440587.5)*86400000 AS INTEGER)
      ON CONFLICT DO NOTHING`).bind(Date.now(),proof.grant_id,actor,deployedSha,proof.module_id,
        proof.proof_sha256,proof.test_plan_sha256,proof.key_sha256,current.version,current.sha256,proof.expires_at).run();
  }catch{fail('MODULE_LAB_GENERATION_CLAIM_UNCONFIRMED_DO_NOT_RETRY');}
  if(result?.success!==true||![0,1].includes(result?.meta?.changes))
    fail('MODULE_LAB_GENERATION_CLAIM_UNCONFIRMED_DO_NOT_RETRY');
  if(result.meta.changes!==1)fail('MODULE_LAB_GENERATION_CLAIM_REFUSED');

  // A separate DB cannot atomically fence a production STOP. Recheck both
  // controls after the claim and require the isolated service to recheck at
  // dispatch. No retry if STOP changes after claim, even before invocation.
  const requireCurrent=async(expectedState,alternateState=expectedState)=>{
    requireTrust();
    const now=await ownerControlIdentity(ownerDb);
    requireTrust();
    if(!same(current,now))fail('MODULE_LAB_ADMISSION_OWNER_CONTROL_CHANGED');
    const ledger=await db.prepare(`SELECT grant_id FROM module_lab_generation_claims g
      JOIN module_lab_admission_control c ON c.id=1
      WHERE g.grant_id=? AND g.proof_sha256=? AND g.plan_sha256=?
        AND g.state IN (?,?)
        AND NOT EXISTS(SELECT 1 FROM module_lab_generation_revocations v WHERE v.grant_id=g.grant_id)
        AND c.owner=? AND c.source_sha=?
        AND c.owner_control_version=? AND c.owner_control_sha256=?
        AND c.enabled=1 AND c.paused=0 AND c.owner_stopped=0`)
      .bind(proof.grant_id,proof.proof_sha256,proof.test_plan_sha256,expectedState,alternateState,actor,deployedSha,current.version,current.sha256).first();
    requireTrust();
    if(ledger?.grant_id!==proof.grant_id)fail('MODULE_LAB_GENERATION_CONTROL_BLOCKED');
    checkTime(proof,signal);
  };
  try{await requireCurrent('CLAIMED_NON_REPLAYABLE');}
  catch(error){await revokeUnconfirmedAttempt(db,proof);throw error;}

  let output;
  try{
    // Bound the caller even when the private transport never responds. Only
    // CLAIMED/DISPATCHED are admissible while waiting; no replay on uncertainty.
    output=await localGenerationWithDeadline(({signal:transportSignal,...request})=>{
      requireTrust();
      return generator.generateCandidate(request,{signal:transportSignal});
    },{
      schema:'mel.module-lab.isolated-generation/v1',
      grant_id:proof.grant_id,proof_sha256:proof.proof_sha256,
      plan_sha256:proof.test_plan_sha256,source_sha:deployedSha,module_id:proof.module_id,
      owner:actor,owner_control_version:current.version,owner_control_sha256:current.sha256,
      expires_at:proof.expires_at,goal:preflight.goal,inspection_paths:[...paths],plan,sources,
      execution_policy:preflight.execution_policy||'DEFAULT',cloud_fallback_allowed:false,
    },()=>requireCurrent('CLAIMED_NON_REPLAYABLE','DISPATCHED_NON_REPLAYABLE'),signal);
  }catch{await revokeUnconfirmedAttempt(db,proof);signal?.throwIfAborted();fail('MODULE_LAB_GENERATION_RESULT_UNCONFIRMED_DO_NOT_RETRY');}
  try{await requireCurrent('DISPATCHED_NON_REPLAYABLE');}
  catch(error){await revokeUnconfirmedAttempt(db,proof);throw error;}

  // Nothing the model says is a test or release proof. Accept exactly the
  // reviewed change paths as bounded, inert UTF-8 bytes; no edits to tests.
  if(!exactKeys(output,['status','files'])||output.status!=='GENERATED'||
    !Array.isArray(output.files)||output.files.length!==plan.changes.length)
    fail('MODULE_LAB_GENERATION_OUTPUT_INVALID');
  let total=0,changed=false;
  const files=[];
  for(let i=0;i<plan.changes.length;i++){
    const expected=plan.changes[i],file=output.files[i];
    if(!exactKeys(file,['path','content'])||file.path!==expected.path||typeof file.content!=='string'||!file.content.length)
      fail('MODULE_LAB_GENERATION_OUTPUT_SCOPE_INVALID');
    const bytes=encoder.encode(file.content);
    if(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)!==file.content)
      fail('MODULE_LAB_GENERATION_OUTPUT_INVALID');
    total+=bytes.length;
    if(total>720000)fail('MODULE_LAB_GENERATION_OUTPUT_BUDGET');
    changed ||= file.content!==sources[i].content;
    files.push({path:file.path,base_blob_sha:expected.blob_sha,sha256:await digest(bytes),content:file.content});
  }
  if(!changed)fail('MODULE_LAB_GENERATION_NO_CHANGE');
  const candidateDigest=await digest(encoder.encode(JSON.stringify({
    schema:'mel.module-lab.unverified-candidate/v1',grant_id:proof.grant_id,
    source_sha:deployedSha,plan_sha256:proof.test_plan_sha256,
    files:files.map(({path,base_blob_sha,sha256})=>({path,base_blob_sha,sha256}))
  })));
  try{await requireCurrent('DISPATCHED_NON_REPLAYABLE');}
  catch(error){await revokeUnconfirmedAttempt(db,proof);throw error;}
  let saved;
  try{
    saved=await db.prepare(`UPDATE module_lab_generation_claims
      SET state='GENERATED_UNVERIFIED',candidate_digest=?
      WHERE grant_id=? AND proof_sha256=? AND state='DISPATCHED_NON_REPLAYABLE'
        AND NOT EXISTS(SELECT 1 FROM module_lab_generation_revocations v WHERE v.grant_id=module_lab_generation_claims.grant_id)
        AND EXISTS(SELECT 1 FROM module_lab_admission_control c WHERE c.id=1
          AND c.owner=? AND c.source_sha=? AND c.owner_control_version=? AND c.owner_control_sha256=?
          AND c.enabled=1 AND c.paused=0 AND c.owner_stopped=0)
        AND ? > CAST((julianday('now') - 2440587.5)*86400000 AS INTEGER)`)
      .bind(candidateDigest,proof.grant_id,proof.proof_sha256,actor,deployedSha,current.version,current.sha256,proof.expires_at).run();
  }catch{fail('MODULE_LAB_GENERATION_RECEIPT_UNCONFIRMED_DO_NOT_RETRY');}
  if(saved?.success!==true||saved?.meta?.changes!==1)fail('MODULE_LAB_GENERATION_RECEIPT_UNCONFIRMED_DO_NOT_RETRY');
  if(!same(current,await ownerControlIdentity(ownerDb)))fail('MODULE_LAB_ADMISSION_OWNER_CONTROL_CHANGED');
  requireTrust();
  checkTime(proof,signal);
  return {status:'GENERATED_UNVERIFIED',grant_id:proof.grant_id,source_sha:deployedSha,
    plan_sha256:proof.test_plan_sha256,candidate_digest:candidateDigest,files,
    tests_executed:false,activation_allowed:false,release_allowed:false};
}

// This factory belongs exclusively to the private isolated service process.
// The trusted composition provides its own pinned reader and local generation
// adapter (not an HTTP body, dynamic provider name, shell or fallback).
// Both independently read the existing owner control and ledger; a database
// boundary cannot eliminate a STOP race with an already started inference.
// The caller also checks control after return and discards results on change.
export function createModuleLabIsolatedGenerator({env,reader,generateLocal}={}){
  return Object.freeze({async generateCandidate(request,{signal}={}){
    signal?.throwIfAborted();
    const db=env?.MODULE_LAB_ADMISSION_DB,ownerDb=env?.DB;
    if(env?.MODULE_LAB_ISOLATED_SERVICE_ENABLED!=='true'||typeof generateLocal!=='function'||
      typeof db?.prepare!=='function'||typeof ownerDb?.prepare!=='function'||db===ownerDb)
      fail('MODULE_LAB_ISOLATED_SERVICE_NOT_CONFIGURED');
    const keys=['schema','grant_id','proof_sha256','plan_sha256','source_sha','module_id','owner',
      'owner_control_version','owner_control_sha256','expires_at','goal','inspection_paths','plan','sources',
      'execution_policy','cloud_fallback_allowed'];
    if(!exactKeys(request,keys)||request.schema!=='mel.module-lab.isolated-generation/v1'||
      request.cloud_fallback_allowed!==false||request.owner!==env.MELITURGOS_USER||
      request.source_sha!==env.MEL_DEPLOYED_GIT_SHA?.toLowerCase())
      fail('MODULE_LAB_ISOLATED_SERVICE_REQUEST_INVALID');
    const requireTrust=generationTrustGuard(env,'MODULE_LAB_ISOLATED_SERVICE_ENABLED');
    const before=await ownerControlIdentity(ownerDb);
    requireTrust();
    const preflight=await inspectModuleLabSourcePreflight({env,goal:request.goal,
      paths:request.inspection_paths,reader,deployedSha:request.source_sha,
      actor:request.owner,authorizationId:request.grant_id,signal});
    requireTrust();
    const proof=preflight.authorization_proof;
    if(proof?.status!=='VERIFIED_AWAITING_ATOMIC_ADMISSION'||proof.reviewed_plan_verified!==true||
      proof.proof_sha256!==request.proof_sha256||proof.test_plan_sha256!==request.plan_sha256||
      proof.module_id!==request.module_id||proof.expires_at!==request.expires_at||
      request.execution_policy!==(preflight.execution_policy||'DEFAULT')||
      JSON.stringify(proof.reviewed_plan)!==JSON.stringify(request.plan))
      fail('MODULE_LAB_ISOLATED_SERVICE_PROOF_MISMATCH');
    const sources=await loadReviewedSources(reader,proof.reviewed_plan,preflight.inspection,signal);
    if(JSON.stringify(sources)!==JSON.stringify(request.sources))fail('MODULE_LAB_ISOLATED_SERVICE_SOURCE_MISMATCH');
    const current=await ownerControlIdentity(ownerDb);
    requireTrust();
    if(!same(before,current)||current.version!==request.owner_control_version||current.sha256!==request.owner_control_sha256)
      fail('MODULE_LAB_ADMISSION_OWNER_CONTROL_CHANGED');
    checkTime(proof,signal);
    let result;
    try{
      result=await db.prepare(`UPDATE module_lab_generation_claims SET state='DISPATCHED_NON_REPLAYABLE'
        WHERE grant_id=? AND proof_sha256=? AND plan_sha256=? AND owner_control_sha256=? AND state='CLAIMED_NON_REPLAYABLE'
          AND NOT EXISTS(SELECT 1 FROM module_lab_generation_revocations v WHERE v.grant_id=module_lab_generation_claims.grant_id)
          AND EXISTS(SELECT 1 FROM module_lab_admission_reservations r
            JOIN module_lab_admission_control c ON c.id=1
            WHERE r.grant_id=module_lab_generation_claims.grant_id AND r.proof_sha256=module_lab_generation_claims.proof_sha256
              AND r.plan_sha256=module_lab_generation_claims.plan_sha256 AND r.owner=? AND r.source_sha=? AND r.module_id=?
              AND r.owner_control_version=? AND r.owner_control_sha256=? AND r.expires_at=?
              AND r.key_sha256=? AND r.status='RESERVED_PENDING_EXECUTION_GATE'
              AND c.owner=r.owner AND c.source_sha=r.source_sha AND c.owner_control_version=r.owner_control_version
              AND c.owner_control_sha256=r.owner_control_sha256 AND c.enabled=1 AND c.paused=0 AND c.owner_stopped=0
              AND r.expires_at>CAST((julianday('now') - 2440587.5)*86400000 AS INTEGER))`)
        .bind(proof.grant_id,proof.proof_sha256,proof.test_plan_sha256,current.sha256,request.owner,request.source_sha,
          proof.module_id,current.version,current.sha256,proof.expires_at,proof.key_sha256).run();
    }catch{fail('MODULE_LAB_ISOLATED_SERVICE_DISPATCH_UNCONFIRMED_DO_NOT_RETRY');}
    if(result?.success!==true||![0,1].includes(result?.meta?.changes))
      fail('MODULE_LAB_ISOLATED_SERVICE_DISPATCH_UNCONFIRMED_DO_NOT_RETRY');
    if(result.meta.changes!==1)fail('MODULE_LAB_ISOLATED_SERVICE_DISPATCH_REFUSED');
    const requireDispatchCurrent=async()=>{
      requireTrust();
      const final=await ownerControlIdentity(ownerDb);
      requireTrust();
      if(!same(final,current))fail('MODULE_LAB_ADMISSION_OWNER_CONTROL_CHANGED');
      const control=await db.prepare(`SELECT c.id FROM module_lab_admission_control c
        JOIN module_lab_generation_claims g ON g.grant_id=?
        WHERE c.id=1 AND c.owner=? AND c.source_sha=? AND c.owner_control_version=? AND c.owner_control_sha256=?
          AND c.enabled=1 AND c.paused=0 AND c.owner_stopped=0
          AND g.proof_sha256=? AND g.plan_sha256=? AND g.owner_control_sha256=?
          AND g.state='DISPATCHED_NON_REPLAYABLE'
          AND NOT EXISTS(SELECT 1 FROM module_lab_generation_revocations v WHERE v.grant_id=g.grant_id)`)
        .bind(proof.grant_id,request.owner,request.source_sha,current.version,current.sha256,
          proof.proof_sha256,proof.test_plan_sha256,current.sha256).first();
      requireTrust();
      if(control?.id!==1)fail('MODULE_LAB_GENERATION_CONTROL_BLOCKED');
      checkTime(proof,signal);
    };
    await requireDispatchCurrent();
    // Exact read content from this service, not caller-provided source bytes.
    // Adapter executes only generation; it must not apply code or run tests.
    const output=await localGenerationWithDeadline(request=>{
      requireTrust();
      return generateLocal(request);
    },{goal:preflight.goal,plan:proof.reviewed_plan,sources,
      source_sha:proof.source_sha,grant_id:proof.grant_id,expires_at:proof.expires_at,
      execution_policy:request.execution_policy,cloud_fallback_allowed:false},requireDispatchCurrent,signal);
    requireTrust();
    return output;
  }});
}

import {ownerControlIdentity} from './module-lab-admission-reservation.js';
import {verifyModuleLabRegistryManifest} from './module-lab-registry-manifest.js';
import {restoreD1SkillRegistry} from '../evolution/d1-skill-registry-store.js';

const fail=code=>{throw Object.assign(new Error('MODULE_LAB_PRODUCTION_REGISTRY_'+code),{code:'MODULE_LAB_PRODUCTION_REGISTRY_'+code,status:409});};

export async function exactInertReceipt(db,proof,control){
  const row=await db.prepare(`SELECT r.* FROM module_lab_registry_receipts r
    JOIN module_lab_registry_control c ON c.id=1 AND c.owner=r.owner AND c.candidate_sha=r.candidate_sha
      AND c.owner_control_version=r.owner_control_version AND c.owner_control_sha256=r.owner_control_sha256
    JOIN module_lab_generation_claims g ON g.grant_id=r.grant_id AND g.proof_sha256=r.admission_proof_sha256
      AND g.plan_sha256=r.plan_sha256 AND g.candidate_digest=r.candidate_digest
    JOIN module_lab_admission_reservations a ON a.grant_id=r.grant_id AND a.proof_sha256=g.proof_sha256
      AND a.plan_sha256=g.plan_sha256 AND a.owner_control_sha256=g.owner_control_sha256
    WHERE r.grant_id=? AND r.status='REGISTERED_INERT' AND c.enabled=1 AND c.paused=0 AND c.owner_stopped=0
      AND g.state='GENERATED_UNVERIFIED' AND a.status='RESERVED_PENDING_EXECUTION_GATE'
      AND NOT EXISTS(SELECT 1 FROM module_lab_generation_revocations v WHERE v.grant_id=g.grant_id)
      AND a.owner=r.owner AND a.module_id=r.module_id AND a.source_sha=r.source_sha
      AND a.key_sha256=? AND a.owner_control_sha256=?
      AND r.expires_at>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)`)
    .bind(proof.grant_id,proof.admission_key_sha256,proof.generation_control_sha256).first();
  if(!row||!['grant_id','module_id','owner','repository','source_sha','candidate_sha','candidate_digest','plan_sha256',
    'admission_proof_sha256','qualification_sha256','release_proof_sha256','run_id','run_attempt'].every(k=>row[k]===proof[k])||
    row.owner_control_version!==control.version||row.owner_control_sha256!==control.sha256||
    !Number.isSafeInteger(row.expires_at)||row.expires_at<=Date.now()||row.expires_at>proof.expires_at)
    fail('INERT_RECEIPT_REQUIRED');
  return row;
}

// Shared deterministic projection for registration and exact activation readback.
export function moduleLabCandidateInput(proof){
  const m=proof.manifest,grantId=proof.grant_id;
  return {skillId:m.skill_id,name:m.name,version:m.version,capabilities:m.capabilities,
    state:'candidate',evidence:[{id:'module-lab:independent-release-registration',status:'pass',
      grant_id:grantId,manifest_sha256:proof.manifest_sha256,release_proof_sha256:proof.release_proof_sha256}],
    metadata:{source:'module-lab',module_id:m.module_id,repository:proof.repository,grant_id:grantId,
      source_sha:proof.source_sha,candidate_sha:proof.candidate_sha,candidate_digest:proof.candidate_digest,
      manifest_sha256:proof.manifest_sha256,qualification_sha256:proof.qualification_sha256,
      release_proof_sha256:proof.release_proof_sha256,release_gate_required:true,activation_allowed:false}};
}

/** Explicit private composition, no public capability or configured flag.
 * REGISTER_ONLY can create a candidate record, never a verified/active
 * version. All skill metadata derives from the qualified manifest. The
 * production STOP row and registry snapshot have a common SQL linearization
 * point; the isolated ledger and remote proof stores do not.
 */
export async function registerModuleLabProductionCandidate({env,actor,grantId,reader,signal,fetchImpl=fetch}={}){
  const db=env?.DB,ledger=env?.MODULE_LAB_ADMISSION_DB;
  if(env?.MODULE_LAB_PRODUCTION_REGISTRY_ENABLED!=='true'||env?.MODULE_LAB_REGISTRY_ADMISSION_ENABLED!=='true'||
    (env.MEL_SKILL_REGISTRY_KEY!==undefined&&env.MEL_SKILL_REGISTRY_KEY!=='system')||
    typeof db?.prepare!=='function'||typeof ledger?.prepare!=='function'||db===ledger)fail('NOT_CONFIGURED');
  if(!actor||actor!==env.MELITURGOS_USER)fail('OWNER_REQUIRED');
  signal?.throwIfAborted();
  const before=await ownerControlIdentity(db,{includeExact:true});
  const proof=await verifyModuleLabRegistryManifest({env,actor,grantId,reader,signal,fetchImpl});
  if(proof.status!=='REGISTRY_MANIFEST_VERIFIED_AWAITING_PRODUCTION_GATE'||proof.registry_intent!=='REGISTER_ONLY'||
    proof.registry_write_allowed!==false||proof.release_allowed!==false||proof.activation_allowed!==false||
    proof.owner!==actor||proof.grant_id!==grantId)fail('PROOF_REQUIRED');
  const current=await ownerControlIdentity(db,{includeExact:true});
  if(current.sha256!==before.sha256||current.version!==before.version)fail('OWNER_CONTROL_CHANGED');
  const receipt=await exactInertReceipt(ledger,proof,current);
  const registry=await restoreD1SkillRegistry(db,{registryKey:'system'});
  const m=proof.manifest;
  const history=registry.history(m.skill_id);
  if(history.some(r=>r.version===m.version||r.metadata?.grant_id===grantId||
    r.metadata?.source!=='module-lab'||r.metadata?.module_id!==m.module_id||r.metadata?.repository!==proof.repository))
    fail('SKILL_CONFLICT_OR_REPLAY');
  if(registry.list().some(r=>r.metadata?.grant_id===grantId||r.metadata?.release_proof_sha256===proof.release_proof_sha256))
    fail('SKILL_CONFLICT_OR_REPLAY');
  const previous=registry.exportSnapshot();
  const record=registry.register(moduleLabCandidateInput(proof));
  const next=registry.exportSnapshot();
  if(record.state!=='candidate'||JSON.stringify(previous.active)!==JSON.stringify(next.active)||
    JSON.stringify(previous.activation_history)!==JSON.stringify(next.activation_history))fail('ACTIVATION_FORBIDDEN');
  const latest=await exactInertReceipt(ledger,proof,current);
  if(Object.keys(receipt).some(k=>receipt[k]!==latest[k]))fail('INERT_RECEIPT_CHANGED');
  const final=await ownerControlIdentity(db,{includeExact:true});
  if(final.version!==current.version||final.sha256!==current.sha256)fail('OWNER_CONTROL_CHANGED');
  signal?.throwIfAborted();
  if(env.MODULE_LAB_PRODUCTION_REGISTRY_ENABLED!=='true'||env.MODULE_LAB_REGISTRY_ADMISSION_ENABLED!=='true'||
    env.MEL_DEPLOYED_GIT_SHA!==proof.candidate_sha||Math.min(proof.expires_at,receipt.expires_at)<=Date.now())fail('PROOF_STALE');
  await registry.store.save(next,{moduleLabFence:{exact:final.exact,expires_at:Math.min(proof.expires_at,receipt.expires_at)}});
  return {status:'PRODUCTION_CANDIDATE_REGISTERED_INACTIVE',skill_id:m.skill_id,version:m.version,grant_id:grantId,
    candidate_sha:proof.candidate_sha,manifest_sha256:proof.manifest_sha256,
    production_registry_written:true,activation_allowed:false,release_allowed:false};
}

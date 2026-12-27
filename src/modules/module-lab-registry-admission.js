import {ownerControlIdentity} from './module-lab-admission-reservation.js';
import {verifyModuleLabReleaseEvidence} from './module-lab-release-evidence.js';

const fail=code=>{throw Object.assign(new Error('MODULE_LAB_REGISTRY_'+code),{code:'MODULE_LAB_REGISTRY_'+code,status:409});};

/** Private composition only. Writes a non-activating receipt in the isolated
 * generation ledger, not the existing production Skill Registry. The
 * verified release, exact generation state and isolated STOP fence are
 * checked before/inside a single non-replayable insert. Production owner
 * control is read around remote verification, but the two DBs cannot share
 * a transaction. No production dispatch, registration or activation follows.
 */
export async function registerModuleLabInertReceipt({env,actor,grantId,reader,signal,fetchImpl=fetch}={}){
  const db=env?.MODULE_LAB_ADMISSION_DB,ownerDb=env?.DB;
  if(env?.MODULE_LAB_REGISTRY_ADMISSION_ENABLED!=='true'||typeof db?.prepare!=='function'||
    typeof ownerDb?.prepare!=='function'||db===ownerDb)fail('LEDGER_NOT_CONFIGURED');
  if(!actor||actor!==env.MELITURGOS_USER)fail('OWNER_REQUIRED');
  signal?.throwIfAborted();
  const before=await ownerControlIdentity(ownerDb);
  const proof=await verifyModuleLabReleaseEvidence({env,actor,grantId,reader,signal,fetchImpl});
  if(proof.status!=='RELEASE_EVIDENCE_VERIFIED_AWAITING_ATOMIC_REGISTRY_GATE'||
    proof.registry_intent!=='REGISTER_ONLY'||proof.registry_write_allowed!==false||
    proof.activation_allowed!==false||proof.release_allowed!==false||proof.owner!==actor||
    proof.candidate_sha!==env.MEL_DEPLOYED_GIT_SHA||proof.grant_id!==grantId)fail('PROOF_REQUIRED');
  const current=await ownerControlIdentity(ownerDb);
  if(before.version!==current.version||before.sha256!==current.sha256)fail('OWNER_CONTROL_CHANGED');
  signal?.throwIfAborted();
  const now=Date.now();
  if(proof.expires_at<=now||proof.candidate_sha!==env.MEL_DEPLOYED_GIT_SHA||
    env.MODULE_LAB_REGISTRY_ADMISSION_ENABLED!=='true')fail('PROOF_STALE');
  let result;
  try{
    result=await db.prepare(`INSERT INTO module_lab_registry_receipts
      (grant_id,module_id,owner,repository,source_sha,candidate_sha,candidate_digest,plan_sha256,
       admission_proof_sha256,qualification_sha256,release_proof_sha256,run_id,run_attempt,
       owner_control_version,owner_control_sha256,registered_at,expires_at,status)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'REGISTERED_INERT'
      FROM module_lab_registry_control c
      JOIN module_lab_admission_reservations r ON r.grant_id=?
      JOIN module_lab_generation_claims g ON g.grant_id=r.grant_id AND g.proof_sha256=r.proof_sha256
        AND g.plan_sha256=r.plan_sha256 AND g.owner_control_sha256=r.owner_control_sha256
      WHERE c.id=1 AND c.owner=? AND c.candidate_sha=? AND c.owner_control_version=?
        AND c.owner_control_sha256=? AND c.enabled=1 AND c.paused=0 AND c.owner_stopped=0
        AND r.owner=? AND r.module_id=? AND r.source_sha=? AND r.plan_sha256=?
        AND r.proof_sha256=? AND r.key_sha256=? AND r.owner_control_sha256=?
        AND r.status='RESERVED_PENDING_EXECUTION_GATE' AND g.state='GENERATED_UNVERIFIED'
        AND g.candidate_digest=?
        AND NOT EXISTS(SELECT 1 FROM module_lab_generation_revocations v WHERE v.grant_id=g.grant_id)
        AND ?>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
      ON CONFLICT DO NOTHING`).bind(grantId,proof.module_id,actor,proof.repository,proof.source_sha,
        proof.candidate_sha,proof.candidate_digest,proof.plan_sha256,proof.admission_proof_sha256,
        proof.qualification_sha256,proof.release_proof_sha256,proof.run_id,proof.run_attempt,current.version,
        current.sha256,now,proof.expires_at,grantId,actor,proof.candidate_sha,current.version,current.sha256,
        actor,proof.module_id,proof.source_sha,proof.plan_sha256,proof.admission_proof_sha256,proof.admission_key_sha256,
        proof.generation_control_sha256,proof.candidate_digest,proof.expires_at).run();
  }catch{fail('INSERT_UNCONFIRMED_DO_NOT_RETRY');}
  if(result?.success!==true||![0,1].includes(result?.meta?.changes))fail('INSERT_UNCONFIRMED_DO_NOT_RETRY');
  if(result.meta.changes!==1)fail('ALREADY_REGISTERED_OR_CONTROL_OR_RECEIPT_BLOCKED');
  // Report the committed inert receipt even if cancellation arrives after
  // commit. A transport failure may have committed; never automatically retry.
  return {status:'REGISTERED_INERT',grant_id:grantId,module_id:proof.module_id,
    candidate_sha:proof.candidate_sha,release_proof_sha256:proof.release_proof_sha256,
    owner_control_version:current.version,activation_allowed:false,release_allowed:false,
    registry_write_allowed:false,production_registry_written:false};
}

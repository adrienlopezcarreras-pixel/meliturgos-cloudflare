import { inspectModuleLabSourcePreflight } from './module-lab-source-inspection.js';
import { readAutonomyControl, autonomyControlCasValues, isOwnerAutonomyStop, isLegacyOwnerMaxStop } from '../evolution/autonomy-control.js';

const fail = code => { throw Object.assign(new Error(code),{code,status:409}); };
const sha256 = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
  new TextEncoder().encode(JSON.stringify(value)))), b=>b.toString(16).padStart(2,'0')).join('');

// Read the actual stored owner control without triggering the normal getter's
// D1 migration. A missing or ambiguous control never grants admission.
export async function ownerControlIdentity(db, {includeExact=false}={}) {
  const control = await readAutonomyControl(db);
  if (!control || control.paused !== false || control.owner_stopped === true ||
      isOwnerAutonomyStop(control) || isLegacyOwnerMaxStop(control) ||
      control.repair || control.repair_invalid || control.max2_release_reauthorization_required ||
      !['RUNNING','MAX_AUTONOMY'].includes(control.status) ||
      !Number.isSafeInteger(control.owner_control_version) || control.owner_control_version <= 0)
    fail('MODULE_LAB_ADMISSION_OWNER_CONTROL_BLOCKED');
  let exact;
  try { exact=autonomyControlCasValues(control,{exact:true}); }
  catch { fail('MODULE_LAB_ADMISSION_OWNER_CONTROL_UNVERIFIED'); }
  return {version:control.owner_control_version,sha256:await sha256(exact),...(includeExact?{exact}: {})};
}

/** Trusted composition only, not a capability bus or HTTP endpoint.
 * Re-read the pinned source + signed grant + exact reviewed plan, then reserve
 * one grant once in a separately provisioned D1 ledger. No model, generated
 * candidate, code write, activation or release. No automatic replay.
 *
 * The production owner control is read only; the isolated ledger's control
 * row must match that exact snapshot in the same SQL statement as the insert.
 * These are distinct databases: a remote STOP concurrent with the insert
 * cannot be made atomic across them. A reservation is therefore explicitly
 * NON-executable; a real execution boundary must recheck current control and
 * the isolated execution permit before any effect.
 */
export async function reserveModuleLabAdmission({env,goal,paths,reader,deployedSha,actor,authorizationId,signal}={}) {
  const db=env?.MODULE_LAB_ADMISSION_DB, ownerDb=env?.DB;
  if (env?.MODULE_LAB_ADMISSION_RESERVATION_ENABLED !== 'true' ||
      typeof db?.prepare !== 'function' || typeof ownerDb?.prepare !== 'function' || db===ownerDb)
    fail('MODULE_LAB_ADMISSION_LEDGER_NOT_CONFIGURED');
  if (typeof env.MEL_DEPLOYED_GIT_SHA !== 'string' || env.MEL_DEPLOYED_GIT_SHA.toLowerCase() !== deployedSha ||
      !/^[a-f0-9]{40}$/.test(deployedSha) || !authorizationId)
    fail('MODULE_LAB_ADMISSION_PIN_REQUIRED');
  if (actor !== env.MELITURGOS_USER || !actor) fail('MODULE_LAB_INSPECTION_OWNER_REQUIRED');
  signal?.throwIfAborted();
  const before=await ownerControlIdentity(ownerDb);
  const preflight=await inspectModuleLabSourcePreflight({env,goal,paths,reader,deployedSha,actor,authorizationId,signal});
  const proof=preflight.authorization_proof;
  if (proof?.status !== 'VERIFIED_AWAITING_ATOMIC_ADMISSION' ||
      proof.reviewed_plan_verified !== true || proof.grant_consumed !== false ||
      proof.code_generation_allowed !== false || proof.activation_allowed !== false)
    fail('MODULE_LAB_ADMISSION_PROOF_REQUIRED');
  const current=await ownerControlIdentity(ownerDb);
  if (current.version !== before.version || current.sha256 !== before.sha256)
    fail('MODULE_LAB_ADMISSION_OWNER_CONTROL_CHANGED');
  signal?.throwIfAborted();
  const now=Date.now();
  if (now >= proof.expires_at) fail('MODULE_LAB_GRANT_TIME_INVALID');
  let inserted;
  try {
    inserted=await db.prepare(`INSERT INTO module_lab_admission_reservations
      (grant_id,proof_sha256,key_sha256,owner,source_sha,module_id,plan_sha256,
       owner_control_version,owner_control_sha256,reserved_at,expires_at,status)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,'RESERVED_PENDING_EXECUTION_GATE'
      FROM module_lab_admission_control c
      WHERE c.id=1 AND c.owner=? AND c.source_sha=? AND c.owner_control_version=?
        AND c.owner_control_sha256=? AND c.enabled=1 AND c.paused=0 AND c.owner_stopped=0
        AND ? > CAST((julianday('now') - 2440587.5)*86400000 AS INTEGER)
      ON CONFLICT DO NOTHING`).bind(proof.grant_id,proof.proof_sha256,proof.key_sha256,actor,deployedSha,
        proof.module_id,proof.test_plan_sha256,current.version,current.sha256,now,proof.expires_at,
        actor,deployedSha,current.version,current.sha256,proof.expires_at).run();
  } catch {
    // A transport error may occur after commit. Never resend or free a grant.
    fail('MODULE_LAB_ADMISSION_RESERVATION_UNCONFIRMED_DO_NOT_RETRY');
  }
  if (inserted?.success !== true || ![0,1].includes(inserted?.meta?.changes))
    fail('MODULE_LAB_ADMISSION_RESERVATION_UNCONFIRMED_DO_NOT_RETRY');
  if (inserted.meta.changes !== 1) fail('MODULE_LAB_ADMISSION_ALREADY_RESERVED_OR_CONTROL_BLOCKED');
  // No abort throw after a confirmed write: report the reservation truth,
  // even when a caller disconnects during commit. It never authorizes action.
  return {status:'RESERVED_PENDING_EXECUTION_GATE',grant_id:proof.grant_id,
    proof_sha256:proof.proof_sha256,plan_sha256:proof.test_plan_sha256,source_sha:deployedSha,
    owner_control_version:current.version,owner_control_sha256:current.sha256,grant_consumed:true,
    expires_at:proof.expires_at,code_generation_allowed:false,activation_allowed:false,release_allowed:false};
}

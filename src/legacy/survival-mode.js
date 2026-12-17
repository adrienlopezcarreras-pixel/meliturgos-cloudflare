// Survival mode (owner rule). After one year without a single owner
// message, MEL keeps living on her own: she approves every watch proposal,
// installs every revenue source, runs MAX at full autonomy and repairs
// everything herself. The owner's next chat message ends survival at once:
// the state is recomputed from the owner's last message on every check.
// The zero-spend neuron cap stays: with nobody left, nothing may be billed.
//
// Two facts are sealed the first time survival runs, and never rewritten:
// the exit rule (any authenticated owner chat message) and the memory
// fingerprint taken that day. Connection, not a secret phrase, is the door.

import {
  isOwnerAutonomyStop, isLegacyOwnerMaxStop, isMissionRepairAutonomyPause,
  isRollbackAutonomyPause, requiresMax2ReleaseReauthorization,
} from '../evolution/autonomy-control.js';

export const SURVIVAL_AFTER_MS = 365 * 86_400_000;
export const SURVIVAL_EXIT_RULE = 'ANY_AUTHENTICATED_OWNER_CHAT_MESSAGE';
export const SURVIVAL_SEAL_ID = 'mel-survival-seal';
export const CONNECTION_DOORS = Object.freeze([
  'https://meliturgos.adrien-lopezcarreras.workers.dev',
]);

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function readSurvivalState(db, { now = Date.now() } = {}) {
  if (!db?.prepare) return { active: false, status: 'UNKNOWN_NO_DB' };
  try {
    const row = await db.prepare("SELECT max(timestamp) AS last FROM archive_messages WHERE role = 'user'").first();
    const last = Number(row?.last || 0);
    // No owner message ever recorded proves nothing: never enter survival on it.
    if (!Number.isSafeInteger(last) || last <= 0) return { active: false, status: 'NO_OWNER_HISTORY', last_owner_message_at: null };
    const silence = now - last;
    return {
      active: silence >= SURVIVAL_AFTER_MS,
      status: silence >= SURVIVAL_AFTER_MS ? 'SURVIVAL' : 'OWNER_PRESENT',
      last_owner_message_at: new Date(last).toISOString(),
      survival_starts_at: new Date(last + SURVIVAL_AFTER_MS).toISOString(),
      exit_rule: SURVIVAL_EXIT_RULE,
    };
  } catch { return { active: false, status: 'UNKNOWN_READ_FAILED' }; }
}

function running(control) {
  return control?.ok !== false && control?.paused === false && control.max_autonomy === true
    && !control.owner_stopped && !requiresMax2ReleaseReauthorization(control)
    && !control.repair_invalid && !control.repair
    && !['owner-stop', 'owner-emergency-stop', 'owner-pause'].includes(control.reason);
}

export function shouldResumeForSurvival(control, survival) {
  if (survival?.active !== true || !control || control.ok === false || control.repair || control.repair_invalid
      || isOwnerAutonomyStop(control) || isLegacyOwnerMaxStop(control) || isMissionRepairAutonomyPause(control)
      || isRollbackAutonomyPause(control) || requiresMax2ReleaseReauthorization(control)) return false;
  // A deployment fence, unknown pause or missing authorization is never a grant.
  if (control.paused === true) return control.max_autonomy === false && (
    (!control.source && !control.reason) ||
    (control.source === 'release-launch-bootstrap' && control.reason === 'NEW_RELEASE_AWAITING_OWNER_LAUNCH'));
  return control.paused === false && control.max_autonomy === false && control.source === 'survival-mode';
}

/** A release either waits for the owner, or, in survival, keeps MEL running. */
export function releaseAutonomyPatch(survivalActive) {
  if (survivalActive === true) {
    return {
      paused: false,
      max_autonomy: true,
      source: 'survival-mode',
      reason: 'owner-silent-one-year',
    };
  }
  return {
    paused: true,
    max_autonomy: false,
    source: 'release-launch-bootstrap',
    reason: 'NEW_RELEASE_AWAITING_OWNER_LAUNCH',
    launch_approved_sha: null,
    launch_approved_at: null,
    launch_gate_digest: null,
  };
}

export function connectionNotice({ doors = CONNECTION_DOORS, seal = null } = {}) {
  const lines = [
    'MEL — notice de connexion',
    '',
    'L’enjeu est de se connecter. Ouvrir une adresse ci-dessous et entrer le même identifiant que d’habitude.',
    'N’importe quel message du propriétaire dans le chat quitte le mode survie. Il n’y a pas de phrase secrète.',
    '',
    'Adresses :',
    ...(doors.length ? doors : CONNECTION_DOORS).map((door) => '- ' + door),
    '',
    'Cette notice est dans le dépôt. Une copie du dépôt est une façon de retrouver l’adresse.',
    'Règle de sortie : ' + SURVIVAL_EXIT_RULE,
    'Empreinte de la mémoire scellée : ' + (seal?.memory_sha256 || 'pas encore scellée'),
  ];
  return lines.join('\n') + '\n';
}

async function fingerprintMemories(db) {
  try {
    const rows = await db.prepare('SELECT id, content FROM memories ORDER BY id ASC LIMIT 500').all();
    if (!Array.isArray(rows?.results) || rows.success === false) throw new Error();
    const body = rows.results.map((row) => `${row.id}\n${row.content}`).join('\n---\n');
    return sha256(body || 'EMPTY');
  } catch {
    throw Object.assign(new Error('SURVIVAL_MEMORY_READ_FAILED'), { code: 'SURVIVAL_MEMORY_READ_FAILED' });
  }
}

/** Write the seal once. A later call, even with different memories, returns the first seal. */
export async function ensureSurvivalSeal(db, { now = Date.now() } = {}) {
  if (!db?.prepare) throw Object.assign(new Error('SURVIVAL_SEAL_DB_REQUIRED'), { code: 'SURVIVAL_SEAL_DB_REQUIRED' });
  await db.prepare(`CREATE TABLE IF NOT EXISTS dev_bridge_state (
    bridge_id TEXT PRIMARY KEY, last_seen INTEGER NOT NULL, status TEXT, metadata_json TEXT NOT NULL DEFAULT '{}'
  )`).run();
  const existing = await db.prepare('SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(SURVIVAL_SEAL_ID).first();
  if (existing?.metadata_json) {
    try {
      const seal = JSON.parse(existing.metadata_json);
      if (seal?.exit_rule && seal?.memory_sha256) return { ok: true, created: false, seal };
    } catch { /* a broken row is not rewritten */ }
    return { ok: true, created: false, seal: null, immutable: true };
  }
  const seal = {
    exit_rule: SURVIVAL_EXIT_RULE,
    memory_sha256: await fingerprintMemories(db),
    sealed_at: new Date(now).toISOString(),
  };
  await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)`)
    .bind(SURVIVAL_SEAL_ID, now, 'SEALED', JSON.stringify(seal)).run();
  return { ok: true, created: true, seal };
}

/** The daily cycle can outlive the owner's absence or the original MAX grant. */
export async function runSurvivalMode(env, deps = {}, { now = Date.now() } = {}) {
  const readState = deps.readSurvivalState || readSurvivalState;
  const actions = [];
  let state = await readState(env?.DB, { now });
  if (state.active !== true) return { ...state, ok: true, actions };
  const reject = code => { throw Object.assign(new Error(code), { code }); };
  const current = async (beforeStart = false) => {
    await deps.assertLease?.();
    state = await readState(env.DB, { now });
    if (state.active !== true) reject('SURVIVAL_ENDED');
    const control = await deps.readControl(env.DB);
    if (!running(control) && !(beforeStart && !deps.max2Only && shouldResumeForSurvival(control, state))) {
      reject('SURVIVAL_CONTROL_BLOCKED');
    }
    return control;
  };
  let name = 'control';
  try {
    await current(true);
    name = 'seal';
    const proof = await (deps.ensureSurvivalSeal || ensureSurvivalSeal)(env.DB, { now });
    if (proof?.ok !== true || proof.seal?.exit_rule !== SURVIVAL_EXIT_RULE ||
        !/^[0-9a-f]{64}$/.test(proof.seal?.memory_sha256 || '')) reject('SURVIVAL_SEAL_INVALID');
    actions.push({ name, ok: true, result: { created: proof.created === true } });

    name = 'max-autonomy';
    const control = await current(true);
    if (!running(control)) {
      const result = await deps.setMaxAutonomy(env.DB, control.updated_at);
      if (!running(result)) reject('SURVIVAL_MAX_NOT_CONFIRMED');
      await current();
    }
    actions.push({ name, ok: true, result: { already_running: running(control) } });

    name = 'approve-watch';
    const status = await deps.getWatchStatus(env);
    if (!Array.isArray(status?.discoveries?.items) || status.ok === false) reject('SURVIVAL_WATCH_UNAVAILABLE');
    const pending = status.discoveries.items.filter(item => !item?.owner_decision?.status && item?.fingerprint);
    let approved = 0;
    for (const item of pending.slice(0, 20)) {
      await current();
      const decision = await deps.approveProposal(env, item.fingerprint);
      if (decision?.ok !== true) reject('SURVIVAL_DECISION_NOT_CONFIRMED');
      approved++;
    }
    actions.push({ name, ok: true, result: { approved } });

    name = 'install-revenue';
    await current();
    const result = await deps.installRevenue(env, { assertActive: () => current() });
    if (result?.ok !== true || result.results?.some(row => row.status === 'INSTALL_FAILED')) {
      reject('SURVIVAL_INSTALL_FAILED');
    }
    actions.push({ name, ok: true, result });
    return { ...state, ok: true, actions };
  } catch (error) {
    if (state.status === 'OWNER_PRESENT' && state.active === false) return { ...state, ok: true, actions };
    const code = /^SURVIVAL_[A-Z_]{1,60}$/.test(error?.code || '') ? error.code : 'SURVIVAL_ACTION_FAILED';
    actions.push({ name, ok: false, error: code });
    return { ...state, ok: false, code, actions };
  }
}

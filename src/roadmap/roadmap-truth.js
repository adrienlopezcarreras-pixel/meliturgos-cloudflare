import { readSovereigntyEvidence } from './sovereignty-evidence.js';
import { REQUIRED_OUTCOMES, manifestCoverage } from './founding-manifest.js';
import {readAuditedCi} from '../diagnostics/core-release-evidence.js';
import {key as readerKey} from '../diagnostics/core-reader-sample.js';
// Vérité de la roadmap : chaque élément « DONE_VERIFIED » est confronté aux
// exécutions réelles en production des capacités qui le prouvent.
//
// Avant : 133/133 éléments affichés « DONE_VERIFIED » (statut écrit dans le
// code) alors que MEL ne répondait pas à un « bonjour ». Désormais le statut
// réel vient de audit_logs (exécutions CapabilityBus) et de computer_commands
// (actions réellement exécutées sur le PC), sur une fenêtre de 7 jours.

import { isAcceptedRoadmapCodeJob } from './roadmap-code-acceptance.js';
import { isRemovedCouncilRoadmapId } from './removed-council.js';

// Only registered code parents with no prior runtime source belong here.
// Each additive V7 registration also requires a deployment-bound receipt.
const CODE_RECERTIFICATION_SOURCES = Object.freeze({
});

// These diagnostics require the exact mission and its own audit event on
// the running deployment. A direct call alone cannot certify the parent.
export const REVISION_BOUND_RECERTIFICATIONS = Object.freeze(['MEL-EVOL-03','GEN2-22', ...Object.keys(CODE_RECERTIFICATION_SOURCES)]);
export const ROADMAP_TRUTH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

// Élément de roadmap → preuves runtime. Un élément sans entrée ici n'a pas de
// preuve automatique : il est affiché « DÉCLARÉ » et ne compte pas comme vérifié.
// Council was retired by the owner. Its historical declarations are kept,
// but neither old capabilities nor accepted code receipts are current proof.
export const COUNCIL_RETIRED_PROOF_IDS = Object.freeze(['GEN2-05','MEL-COUNCIL-01','MEL-COUNCIL-02']);
export const ROADMAP_PROOF_SOURCES = Object.freeze({
  ...CODE_RECERTIFICATION_SOURCES,
  'GEN2-02': { capabilities: ['identity.portability.verify'] },
  'GEN2-61': { capabilities: ['roadmap.final-report.verify'] },
  'GEN2-51': { capabilities: ['api.versioning.verify'] },
  'GEN2-52': { capabilities: ['prompt.strategy.versioning.verify'] },
  'GEN2-11': { capabilities: ['knowledge.graph.verify'] },
  'GEN2-10': { capabilities: ['memory.contradiction.provenance.verify'] },
  'GEN2-50': { capabilities: ['mcp.compatibility.verify'] },
  'MEL-SEC-01': { capabilities: ['security.prompt-injection-firewall.verify'] },
  'MEL-EVAL-01': { capabilities: ['evaluation.benchmark-contract.verify'] },
  'GEN2-43': { capabilities: ['evaluation.model-watch.verify'] },
  'GEN2-03': { capabilities: ['models.registry.verify'] },
  'GEN2-04': { capabilities: ['models.router-fallback.verify'] },
  'MEL-CONTEXT-02': { capabilities: ['context.long-decisions.verify'] },
  'MEL-CONTEXT-04': { capabilities: ['context.interpreter.verify'] },
  'MEL-MEM-02': { capabilities: ['memory.exchange-sync.verify'] },
  'MEL-COUNCIL-04': { capabilities: ['models.task-learning.verify'] },
  'GEN2-32': { capabilities: ['connectors.sdk-catalog.verify'] },
  'MEL-COUNCIL-03': { capabilities: ['teacher.escalation.verify'], external_receipt_required: 'teacher.external-roundtrip' },
  'GEN2-06': { capabilities: ['conversation.list', 'conversation.get'] },
  'GEN2-08': { capabilities: ['conversation.messages.list'] },
  'MEL-CONTEXT-03': { capabilities: ['openloop.resume', 'openloop.due'] },
  'GEN2-09': { capabilities: ['memory.status', 'memory.retrieve'] },
  'GEN2-12': { capabilities: ['timeline.list'] },
  'GEN2-13': { capabilities: ['project.list', 'decision.list'] },
  'GEN2-25': { capabilities: ['knowledge.search'] },
  'GEN2-56': { capabilities: ['chatgpt.history.search', 'chatgpt.archive.preview'] },
  'MEL-MEM-03': { capabilities: ['memory.export.verify'] },
  'GEN2-14': { capabilities: ['echo', 'skill.list'] },
  'MEL-CHAT-04': { capabilities: ['code.pinned-read.verify'] },
  'MEL-CODE-01': { capabilities: ['code.read'] },
  'MEL-CODE-02': { capabilities: ['code.search'] },
  'MEL-CODE-03': { capabilities: ['code.integrity'] },
  'MEL-AUG-01': { capabilities: ['augmentio.fanout'] },
  'MEL-EVOL-01': { capabilities: ['evolution.gap.detect'] },
  'MEL-EVOL-02': { capabilities: ['evolution.module.propose'] },
  'MEL-EVOL-04': { capabilities: ['evolution.ledger.verify'] },
  'MEL-EVOL-05': { capabilities: ['skill.list', 'skill.snapshot.export'] },
  'GEN2-20': { capabilities: ['lesson.list'] },
  'MEL-WORK-01': { capabilities: ['work.list', 'work.open'] },
  'GEN2-38': { capabilities: ['work.plan', 'work.plan.list'] },
  'MEL-WORK-02': { capabilities: ['work.plan.save', 'work.plan.get'] },
  'GEN2-40': { capabilities: ['event.list'] },
  'GEN2-33': { capabilities: ['gmail.messages.search', 'calendar.events.read', 'tasks.tasklists.read', 'drive.files.list'] },
  'GEN2-34': { capabilities: ['mail.messages.search'] },
  'GEN2-35': { capabilities: ['files.list'] },
  'GEN2-36': { capabilities: ['cloudflare.workers.read', 'cloudflare.deployments.read', 'github.actions.workflow.dispatch.status'] },
  'GEN2-37': { capabilities: ['web.research'] },

  // 01/11: 85 items marked DONE_VERIFIED had NO proof source at all, so they
  // could only ever read « Déclaré, sans preuve » and MEL would never rely on
  // them. Each line below names the capability whose real execution proves
  // that item. Items with no runtime capability that proves them (UI look,
  // mobile/desktop builds, physical devices) are deliberately absent: an
  // invented mapping would be a false proof, which is worse than none.
  'GEN2-01': { capabilities: ['system.integrity'] },
  'MEL-MEM-01': { capabilities: ['memory.consolidate'] },
  'MEL-MEM-04': { capabilities: ['chatgpt.archive.preview'] },
  'MEL-MEM-05': { capabilities: ['chatgpt.history.search'] },
  'MEL-MEM-06': { capabilities: ['memory.unified-operational.verify'] },
  'MEL-MEM-07': { capabilities: ['memory.retrieve', 'rag.search'] },
  'MEL-MEM-08': { capabilities: ['memory.learn'] },
  'MEL-MEM-09': { capabilities: ['chatgpt.history.search'] },
  'MEL-MEM-10': { capabilities: ['memory.export.verify', 'resilience.recovery.drill.latest'] },
  'GEN2-15': { capabilities: ['evolution.plugin.propose'] },
  'GEN2-16': { capabilities: ['skill.module.candidate.register'] },
  'MEL-AUG-02': { capabilities: ['policy.zero-euro-governor.verify'] },
  'MEL-COUNCIL-05': { capabilities: ['conversation.quality.recent'] },
  'GEN2-17': { capabilities: ['autonomy.status', 'autonomy.activity'] },
  'MEL-EVOL-03': { capabilities: ['evolution.proof-loop.verify'] },
  'GEN2-18': { capabilities: ['self.audit.run'] },
  'GEN2-39': { capabilities: ['event.schedule'] },
  'GEN2-41': { capabilities: ['event.publish'] },
  'MEL-WORK-03': { capabilities: ['capability.audit'] },
  'MEL-CONN-03': { capabilities: ['mail.messages.search'] },
  'GEN2-24': { capabilities: ['files.read', 'files.write'] },
  'MEL-VOICE-02': { capabilities: ['media.audio.transcribe'] },
  'MEL-DREAMINA-01': { capabilities: ['media.image.generate', 'media.video.generate'] },
  'GEN2-07': { capabilities: ['device.sync'] },
  'GEN2-29': { capabilities: ['device.register', 'device.sync'] },
  'GEN2-45': { capabilities: ['capability.audit'] },
  'GEN2-46': { capabilities: ['system.bindings'] },
  'MEL-SEC-02': { capabilities: ['capability.audit.status'] },
  'MEL-SEC-03': { capabilities: ['github.actions.runs.read'] },
  'MEL-SEC-04': { capabilities: ['policy.owner-stop.verify'] },
  'GEN2-47': { capabilities: ['memory.export'] },
  'GEN2-49': { capabilities: ['portability.escape.plan'] },
  'MEL-RES-01': { capabilities: ['self.state'] },
  'MEL-RES-02': { capabilities: ['resilience.recovery.drill.latest'] },
  'MEL-RES-05': { capabilities: ['memory.export.verify'] },
  'MEL-SOV-02': { capabilities: ['resilience.cold-standby.prepare.latest'] },
  'MEL-EVAL-03': { capabilities: ['conversation.quality.recent'] },
  'GEN2-53': { capabilities: ['cloudflare.canary-rollback.verify'] },
  'GEN2-63': { capabilities: ['autonomy.tick'] },
  'MEL-UI-05': { capabilities: ['self.state'] },
  'MEL-REL-01': { capabilities: ['cloudflare.deployments.read'] },
  'MEL-REL-02': { capabilities: ['github.actions.runs.read'] },
  'GEN2-21': { capabilities: ['media.image.analyze', 'media.image.generate'] },
  'GEN2-22': { capabilities: ['media.local-voice-roundtrip.verify'],
    requiredCapabilities: ['media.audio.transcribe', 'media.audio.synthesize'] },
  'GEN2-23': { capabilities: ['media.video.analyze'] },
  'MEL-MEDIA-02': { capabilities: ['media.image.analyze', 'media.image.process', 'media.image.generate', 'media.audio.transcribe', 'media.audio.synthesize', 'media.audio.analyze', 'media.audio.generate', 'media.music.analyze', 'media.music.generate', 'media.video.analyze', 'media.video.process', 'media.video.generate'] },
  'GEN2-28': { capabilities: ['windows.companion-live.verify'], computerActions: ['system.info', 'process.list', 'screen.capture'] },
  'GEN2-30': { computerActions: ['pointer.click', 'keyboard.type', 'ui.snapshot'] },
  'MEL-DEVICE-01': { computerActions: ['app.open', 'app.close'] },
  'GEN2-31': { capabilities: ['browser.execute'] },
  'GEN2-44': { capabilities: ['system.integrity', 'system.bindings'] },
  'GEN2-55': { capabilities: ['system.maturity'] },
  'MEL-AUDIT-01': { capabilities: ['self.audit.status', 'self.audit.run'] },
  'GEN2-48': { capabilities: ['resilience.recovery.drill.latest'] },
  'MEL-RES-03': { capabilities: ['portability.escape.plan'] },
  'MEL-RES-04': { capabilities: ['resilience.cold-standby.prepare.latest'] },
  'GEN2-60': { capabilities: ['roadmap.read'] },
  'GEN2-62': { capabilities: ['roadmap.human-actions-required'] },
  'MEL-UI-07': { capabilities: ['presentation.layout.plan'] },
  'GEN2-42': { capabilities: ['capability.audit'] },
  // Software contracts for rows that previously had no runtime proof.
  // A successful execution certifies that contract, not a physical device,
  // a visual review, or a new training run.
  'MEL-CONTEXT-01': { capabilities: ['context.queue.verify'] },
  'MEL-EVOL-06': { capabilities: ['lora.continuous-training.verify'] },
  'MEL-CONN-01': { capabilities: ['wordpress.public-boundary.verify'] },
  'MEL-CONN-02': { capabilities: ['connectors.installable-catalog.verify'] },
  'MEL-VOICE-01': { capabilities: ['voice.wake-phrase.verify'] },
  'MEL-AVATAR-01': { capabilities: ['avatar.motion.verify'] },
  'MEL-AVATAR-02': { capabilities: ['avatar.lipsync.verify'] },
  'MEL-AVATAR-03': { capabilities: ['avatar.identity.verify'] },
  'GEN2-26': { capabilities: ['pwa.manifest.verify'] },
  'GEN2-27': { capabilities: ['android.companion-protocol.verify'] },
  'GEN2-58': { capabilities: ['android.release-protocol.verify'] },
  'GEN2-59': { capabilities: ['windows.companion-selection.verify'] },
  'MEL-DEVICE-02': { capabilities: ['device.power-confirmation.verify'] },
  'MEL-DEVICE-03': { capabilities: ['device.wake-on-lan.verify'] },
  'MEL-SEC-05': { capabilities: ['security.secret-harvest.verify'] },
  'MEL-SOV-01': { capabilities: ['sovereignty.regeneration.verify'], registryProof: 'sovereignty.live.layers' },
  'MEL-LORA-TRACE-01': { capabilities: ['lora.daily-trace.verify'] },
  'GEN2-54': { capabilities: ['ui.control-center.verify'] },
  'MEL-UI-01': { capabilities: ['ui.home-minimal.verify'] },
  'MEL-UI-02': { capabilities: ['ui.touch-avatar.verify'] },
  'MEL-UI-03': { capabilities: ['ui.favicon.verify'] },
  'MEL-UI-06': { capabilities: ['ui.file-paste.verify'] },
  'GEN2-57': { capabilities: ['migration.gen1-contract.verify'] },
  'MEL-REL-03': { capabilities: ['release.smoke-contract.verify'] },
  'MEL-LIFE-01': { capabilities: ['continuity.life-contingency.verify'] },
  'MEL-AUDIT-02': { capabilities: ['audit.development.verify'] },
  'MEL-AUDIT-03': { capabilities: ['audit.domain-findings.verify'] },
  'MEL-AUDIT-04': { capabilities: ['audit.architecture-report.verify'] },
  'MEL-AUDIT-05': { capabilities: ['audit.core-clock.verify'] },
  'MEL-AUDIT-06': { capabilities: ['audit.new-model.verify'] },
  'MEL-AUDIT-07': { capabilities: ['audit.outcome-loop.verify'] },
  // The activity read needs a separate recovery receipt (REQUIRED_OUTCOMES).
  'MEL-FOUNDER-02': { capabilities: ['autonomy.activity'] },
  'MEL-FOUNDER-07': { capabilities: ['backup.isolated-restore.verify'] },
});

export const ROADMAP_TRUTH = Object.freeze({
  VERIFIED_LIVE: 'VERIFIED_LIVE',   // toutes les preuves ont réussi en production sur 7 jours
  PARTIAL_LIVE: 'PARTIAL_LIVE',     // une partie seulement a réussi
  BROKEN: 'BROKEN',                 // des exécutions, aucune réussite récente
  UNPROVEN: 'UNPROVEN',             // aucune exécution probante dans la fenêtre de 7 jours
  DECLARED: 'DECLARED',             // aucune preuve automatique définie
});

// Keep the error tied to the newest failure even when its code is null.
// A fixed-width millisecond prefix makes MAX chronological in one scan.
// Equal timestamps retain the lexically greatest code as a stable tie break.
async function capabilityEvidence(db, since, now) {
  const rows = (await db.prepare(
    `SELECT json_extract(details_json,'$.capability') AS cap,
            SUM(json_extract(details_json,'$.status')='SUCCEEDED') AS ok,
            SUM(json_extract(details_json,'$.status')='FAILED') AS ko,
            MAX(CASE WHEN json_extract(details_json,'$.status')='SUCCEEDED' THEN created_at END) AS last_ok,
            MAX(CASE WHEN json_extract(details_json,'$.status')='FAILED' THEN created_at END) AS last_ko,
            NULLIF(substr(MAX(CASE WHEN json_extract(details_json,'$.status')='FAILED'
              THEN printf('%020d%s',created_at,json_extract(details_json,'$.error_code')) END),21),'') AS error
       FROM audit_logs WHERE action='capability_bus' AND created_at > ? AND created_at <= ? AND json_valid(details_json) GROUP BY cap`
  ).bind(since, now).all())?.results || [];
  return new Map(rows.map(r => [String(r.cap), { ok: Number(r.ok || 0), ko: Number(r.ko || 0), last_ok: r.last_ok ? Number(r.last_ok) : null, last_ko: r.last_ko ? Number(r.last_ko) : null, error: r.error || null }]));
}

async function computerEvidence(db, since, now) {
  try {
    // All successful steps count, not just the first step or the first 500
    // commands. A failed command only proves failure of the first action:
    // subsequent planned steps may not have been executed.
    const rows = (await db.prepare(
      `SELECT json_extract(step.value,'$.action') AS action,
              SUM(c.status='SUCCEEDED') AS ok,
              SUM(c.status='FAILED' AND CAST(step.key AS INTEGER)=0) AS ko,
              MAX(CASE WHEN c.status='SUCCEEDED' THEN c.finished_at END) AS last_ok,
              MAX(CASE WHEN c.status='FAILED' AND CAST(step.key AS INTEGER)=0 THEN c.finished_at END) AS last_ko,
              NULLIF(substr(MAX(CASE WHEN c.status='FAILED' AND CAST(step.key AS INTEGER)=0
                THEN printf('%020d%s',c.finished_at,c.error_code) END),21),'') AS error
         FROM computer_commands AS c
         JOIN json_each(CASE WHEN json_valid(c.plan_json) THEN c.plan_json END,'$.steps') AS step
         WHERE c.created_at > ? AND c.finished_at BETWEEN c.created_at AND ?
           AND step.type='object'
           AND (c.status='SUCCEEDED' OR (c.status='FAILED' AND CAST(step.key AS INTEGER)=0))
           AND json_extract(step.value,'$.action') IS NOT NULL
         GROUP BY action`
    ).bind(since, now).all())?.results || [];
    return new Map(rows.map(r => [String(r.action), {
      ok: Number(r.ok || 0), ko: Number(r.ko || 0),
      last_ok: r.last_ok ? Number(r.last_ok) : null,
      last_ko: r.last_ko ? Number(r.last_ko) : null, error: r.error || null
    }]));
  } catch {
    return new Map();
  }
}

// A roadmap code objective that MAX delivered and that passed the full
// acceptance gate (Council, exact-SHA full CI, code receipt) is proven by that
// receipt. 30/10: FOUNDER-01 COMPLETED with a verified receipt still showed
// « Déclaré, sans preuve » because only runtime capabilities were read.
async function deliveredRoadmapEvidence(db, since, now) {
  try {
    const rows = (await db.prepare(
      `SELECT id, status, requested_by, files_json, optional_context, result_json, updated_at FROM dev_jobs
        WHERE status='COMPLETED' AND requested_by='mel-autonomy' AND updated_at >= ? AND updated_at <= ? AND result_json LIKE '%roadmap_code_acceptance%'
        ORDER BY updated_at DESC LIMIT 200`
    ).bind(since, now).all())?.results || [];
    const parse = value => { if (value && typeof value === 'object') return value; try { return JSON.parse(value || 'null'); } catch { return null; } };
    const delivered = new Map();
    for (const row of rows) {
      const job = { ...row, files_json: parse(row.files_json) || [], optional_context: parse(row.optional_context) || {}, result_json: parse(row.result_json) || {} };
      const id = job.optional_context?.roadmap_id;
      if (!id || delivered.has(id) || !isAcceptedRoadmapCodeJob(job)) continue;
      const proof = job.result_json.roadmap_code_acceptance;
      delivered.set(id, { kind: 'max-delivery', id: 'full-candidate-ci#' + proof.ci_run_id, ok: 1, ko: 0,
        last_ok: Number(row.updated_at) || null, last_ko: null, error: null, candidate_sha: proof.candidate_sha, job_id: job.id });
    }
    return delivered;
  } catch {
    return new Map();
  }
}

export function classifyRoadmapItem(itemId, evidence) {
  if (isRemovedCouncilRoadmapId(itemId)) return { truth: ROADMAP_TRUTH.UNPROVEN, reason: 'COUNCIL_RETIRED', last_proof_at: null, proofs: [] };
  // Module Lab's live write/release capabilities currently refuse all
  // caller-supplied proofs. An old successful audit or delivery cannot
  // certify the replacement authorization pipeline. Keep stored history
  // intact; reopen this gate only alongside a qualified server proof loader.
  if (itemId === 'GEN2-16') return { truth: ROADMAP_TRUTH.UNPROVEN, reason: 'MODULE_LAB_INDEPENDENT_PROOF_REQUIRED', last_proof_at: null, proofs: [] };
  const source = ROADMAP_PROOF_SOURCES[itemId];
  const delivery = evidence.delivered?.get(itemId);
  // A merged code receipt proves an objective only when nothing else can.
  // If a runtime capability or PC action is the proof, a delivery must not
  // stand in for it or hide a later failure.
  if (!source) {
    if (delivery) return { truth: ROADMAP_TRUTH.VERIFIED_LIVE, last_proof_at: delivery.last_ok ? new Date(delivery.last_ok).toISOString() : null, proofs: [delivery] };
    return { truth: ROADMAP_TRUTH.DECLARED, proofs: [] };
  }
  const proofs = [
    ...(evidence.supplementary?.has(itemId) ? [evidence.supplementary.get(itemId)] : []),
    ...[...(source.capabilities || []), ...(source.requiredCapabilities || [])].map(id => ({ kind: 'capability', id, ...(evidence.capabilities.get(id) || { ok: 0, ko: 0, last_ok: null, last_ko: null, error: null }) })),
    ...(source.computerActions || []).map(id => ({ kind: 'computer', id, ...(evidence.computer.get(id) || { ok: 0, ko: 0, last_ok: null, last_ko: null, error: null }) })),
    ...(source.registryProof ? [{
      kind: 'registry', id: source.registryProof, ok: 0, ko: 0, last_ok: null, last_ko: null,
      error: null, ...(evidence.sovereignty ?? { error: 'SOVEREIGNTY_REGISTRY_REQUIRED' }),
    }] : []),
    ...(source.external_receipt_required ? [{ kind: 'external', id: source.external_receipt_required, ok: 0, ko: 0, last_ok: null, last_ko: null, error: null }] : []),
  ];
  // A more recent failed execution overrides an older success; historic success
  // alone cannot certify the capability as currently operational.
  const proven = proofs.filter(p => p.ok > 0 && !(p.ko > 0 && Number(p.last_ko || 0) >= Number(p.last_ok || 0)));
  const executed = proofs.filter(p => p.ok > 0 || p.ko > 0);
  let truth = ROADMAP_TRUTH.UNPROVEN;
  if (proofs.length && proven.length === proofs.length) truth = ROADMAP_TRUTH.VERIFIED_LIVE;
  else if (proven.length) truth = ROADMAP_TRUTH.PARTIAL_LIVE;
  else if (executed.length) truth = ROADMAP_TRUTH.BROKEN;
  // The generic audit remains visible, but cannot prove a different outcome.
  // supplementary is built only by bindRuntimeReceipts from the deployed SHA.
  const outcome = REQUIRED_OUTCOMES[itemId];
  const receipt = evidence.supplementary?.get(itemId);
  const missingOutcome = outcome && !(receipt?.proof_scope === 'SOFTWARE_RUNTIME_RECERTIFICATION'
    && receipt.job_id && /^[a-f0-9]{40}$/.test(receipt.deployed_sha || '') && proven.includes(receipt));
  if (missingOutcome && truth === ROADMAP_TRUTH.VERIFIED_LIVE) truth = ROADMAP_TRUTH.PARTIAL_LIVE;
  const lastProof = proven.reduce((max, p) => Math.max(max, p.last_ok || 0), 0) || null;
  return { truth, ...(missingOutcome ? { reason:'BUSINESS_PROOF_REQUIRED', required_outcome:outcome } : {}),
    last_proof_at: lastProof ? new Date(lastProof).toISOString() : null, proofs };
}

// A direct diagnostic, including an isolated probe, is not an autonomy
// receipt. Count this loop only when a completed mission and its exact
// successful audit event agree. Keep later failures visible.
async function bindRuntimeReceipts(db, evidence, now, deployedSha, ids) {
  const { supplementaryDiagnostic, isAcceptedRuntimeRecertificationJob } = await import('./runtime-recertification.js');
  const targets = new Map();
  evidence.supplementary = new Map();
  for (const id of ids) {
    const extra = supplementaryDiagnostic(id);
    if (!extra && !REVISION_BOUND_RECERTIFICATIONS.includes(id)) continue;
    const tool = extra || ROADMAP_PROOF_SOURCES[id].capabilities[0];
    const raw = evidence.capabilities.get(tool);
    const pending = {ko:0, last_ko:null, error:null, ...raw, ok:0, last_ok:null};
    const set = extra
      ? value => evidence.supplementary.set(id, {kind:'capability', id:tool, ...value})
      : value => evidence.capabilities.set(tool, value);
    set(pending);
    if (raw?.ok) targets.set(id, {tool, pending, set});
  }
  if (!targets.size || !/^[a-f0-9]{40}$/.test(deployedSha)) return;
  // One bounded join per snapshot, even after many recipes have been added.
  // Partition before checking the revision: never fall back to an older
  // result when the newest joined receipt belongs to a different deployment.
  const requested = Object.fromEntries([...targets].map(([id,t]) => [id, t.tool]));
  let rows;
  try {
    rows = await db.prepare(
      "WITH latest AS (SELECT j.id,j.status,j.requested_by,j.optional_context,a.created_at," +
      "json_extract(j.result_json,'$.runtime_recertification') AS receipt," +
      "ROW_NUMBER() OVER (PARTITION BY d.key ORDER BY a.created_at DESC,a.id DESC,j.id DESC) AS position " +
      "FROM dev_jobs j JOIN audit_logs a ON a.id=json_extract(j.result_json,'$.runtime_recertification.audit_id') " +
      "JOIN json_each(?) d ON d.key=json_extract(j.optional_context,'$.roadmap_id') " +
      "WHERE j.status='COMPLETED' AND j.requested_by='mel-autonomy' AND j.updated_at>=? " +
      "AND json_valid(j.optional_context) AND json_valid(j.result_json) AND a.action='capability_bus' AND json_valid(a.details_json) " +
      "AND json_extract(a.details_json,'$.event_id')=json_extract(j.result_json,'$.runtime_recertification.execution_id') " +
      "AND json_extract(a.details_json,'$.capability')=d.value AND json_extract(a.details_json,'$.status')='SUCCEEDED' " +
      "AND a.created_at>=json_extract(j.result_json,'$.runtime_recertification.at') AND a.created_at<=?) " +
      "SELECT * FROM latest WHERE position=1"
    ).bind(JSON.stringify(requested),now-ROADMAP_TRUTH_WINDOW_MS,now).all();
  } catch { return; } // All requested receipts remain unproven.
  for (const row of rows?.results || []) {
    try {
      const receipt = JSON.parse(row.receipt);
      const job = {...row, optional_context:JSON.parse(row.optional_context), result_json:{runtime_recertification:receipt}};
      if (!isAcceptedRuntimeRecertificationJob(job,{now}) || receipt.deployed_sha !== deployedSha) continue;
      const target = targets.get(receipt.roadmap_id);
      if (!target || target.tool !== receipt.capability) continue;
      target.set({...target.pending, ok:1, last_ok:Number(row.created_at), deployed_sha:deployedSha,
        job_id:job.id, proof_scope:'SOFTWARE_RUNTIME_RECERTIFICATION', external_acceptance_verified:false});
    } catch { /* An unreadable row must not invalidate unrelated receipts. */ }
  }
}

export async function computeRoadmapTruth(db, phases, { now = Date.now(), deployedSha = '' } = {}) {
  if (!db || typeof db.prepare !== 'function') return { available: false, reason: 'ROADMAP_TRUTH_DB_UNAVAILABLE' };
  const since = now - ROADMAP_TRUTH_WINDOW_MS;
  const evidence = { capabilities: await capabilityEvidence(db, since, now), computer: await computerEvidence(db, since, now), delivered: await deliveredRoadmapEvidence(db, since, now) };
  const compiled = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? MEL_DEPLOYED_GIT_SHA : '';
  const sha = String(compiled || deployedSha).toLowerCase();
  const ids = new Set((Array.isArray(phases) ? phases : []).flatMap(p => Array.isArray(p?.items) ? p.items.map(r => r.id) : []));
  if(ids.has('MEL-SEC-03')||ids.has('MEL-REL-02')){
    const cap='github.actions.runs.read',prior=evidence.capabilities.get(cap);
    const ci=prior?.ok>0?await readAuditedCi(db,readerKey,sha,now,since):null;
    evidence.capabilities.set(cap,{...prior,ok:ci?1:0,last_ok:ci?.at??null,
      ...(ci?{deployed_sha:sha,ci_run_id:ci.ci_id,release_run_id:ci.release_id}:{})});
  }
  if (ids.has('MEL-SOV-01')) {
    evidence.sovereignty = await readSovereigntyEvidence(db, sha, since, now);
  }
  await bindRuntimeReceipts(db, evidence, now, sha, ids);
  const items = {};
  const counts = Object.fromEntries(Object.values(ROADMAP_TRUTH).map(k => [k, 0]));
  let total = 0;
  for (const phase of Array.isArray(phases) ? phases : []) {
    for (const item of Array.isArray(phase?.items) ? phase.items : []) {
      const result = classifyRoadmapItem(item.id, evidence);
      items[item.id] = result;
      counts[result.truth] += 1;
      total += 1;
    }
  }
  return {
    available: true,
    window_days: 7,
    deployed_sha: /^[a-f0-9]{40}$/.test(sha) ? sha : null,
    computed_at: new Date(now).toISOString(),
    total,
    counts,
    manifest: manifestCoverage(phases || [], {available:true, items, total}),
    verified_live_percent: total ? Math.round((counts.VERIFIED_LIVE / total) * 100) : 0,
    items,
  };
}

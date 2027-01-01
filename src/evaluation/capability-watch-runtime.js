import { requiresLocalInference } from '../augmentio/inference-policy.js';
import { backgroundNeuronBudgetExhausted } from '../augmentio/neuron-budget.js';
import { localPcModelReady } from '../models/local-pc-model.js';
import { migrate } from '../persistence/migrations.js';
import { createGen2Runtime } from '../core/orchestrator/gen2-runtime.js';
import { runPersistedCapabilityWatch, normalizeCapabilityWatchState } from './capability-watch.js';
import {
  ECOSYSTEM_WATCH_INTERVAL_MS,
  ECOSYSTEM_WATCH_TARGETS,
  getEcosystemWatchCatalog,
} from './ecosystem-watch-catalog.js';
import { planEcosystemDiscoveries, mergeEcosystemDiscoveryLedger, selectEcosystemDiscoveryCandidate, buildEcosystemDiscoveryCandidate, markEcosystemDiscoveryOwnerDecision, markEcosystemDiscoveryHandoff, reconcileEcosystemDiscoveryHandoffs, discoveryJobProvenanceMismatch, explainDiscovery } from './ecosystem-discovery-planner.js';
import { workGapDiscoveries } from '../revenue/work-improvement.js';
import { enqueueSupervisedDevelopmentRequest } from '../evolution/owner-development-queue.js';
import { prepareAutonomyTeacherRequest } from '../evolution/autonomy-runtime.js';
import { mirrorRuntimeTeacherRequestToGitHub } from '../teachers/github-request-mirror.js';
import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
import { isAcceptedRoadmapCodeJob } from '../roadmap/roadmap-code-acceptance.js';
import { flattenRoadmap } from '../roadmap/master-roadmap.js';
import { AutonomySupervisor } from '../evolution/autonomy-supervisor.js';
import { readAutonomyControl, isLegacyOwnerMaxStop, getAutonomyControl, isOwnerAutonomyStop, isMissionRepairAutonomyPause } from '../evolution/autonomy-control.js';

const WATCH_ID = 'ecosystem-canonical';
const DISCOVERY_ID = 'ecosystem-discoveries-canonical';

const CAPABILITY_SIGNALS = Object.freeze({
  tools: ['tool calling', 'tool use', 'tool-use'],
  connectors: ['connector', 'connected app', 'integration'],
  agents: ['agentic', 'agents sdk', 'agent sdk', 'agent mode'],
  browser: ['browser automation', 'browser tool', 'web browsing'],
  'computer-use': ['computer use', 'computer-use', 'computer tool'],
  files: ['file upload', 'files api', 'file search'],
  image: ['image generation', 'image input', 'images api'],
  audio: ['audio input', 'audio output', 'audio generation'],
  video: ['video generation', 'video input', 'video output'],
  automation: ['automation', 'scheduled task', 'scheduled tasks'],
  vision: ['vision', 'image understanding', 'visual understanding'],
  integrations: ['integration', 'connector'],
  'open-models': ['open source', 'open-source', 'open weight', 'open-weight'],
  MCP: ['model context protocol', ' mcp '],
  plugins: ['plugin', 'plugins'],
  multimodal: ['multimodal', 'multi-modal'],
  scheduling: ['scheduling', 'scheduled task', 'scheduled tasks'],
  'image.analyze': ['image analysis', 'image understanding', 'visual understanding'],
  'image.generate': ['image generation', 'generate images', 'text to image', 'text-to-image'],
  design: ['design tool', 'graphic design', 'design generation'],
  illustration: ['illustration', 'illustrations'],
  'art-history': ['art history', 'art historical'],
  'audio.analyze': ['audio understanding', 'audio analysis', 'speech recognition', 'transcription'],
  'audio.generate': ['audio generation', 'text to speech', 'text-to-speech', 'speech generation'],
  'music.analyze': ['music analysis', 'music understanding'],
  'music.generate': ['music generation', 'generate music', 'music composition'],
  voice: ['voice mode', 'voice generation', 'speech generation', 'text to speech'],
  'sound-design': ['sound design', 'sound generation'],
  'video.analyze': ['video understanding', 'video analysis'],
  'video.generate': ['video generation', 'generate video', 'text to video', 'text-to-video', 'sora', 'veo'],
  'video.edit': ['video editing', 'video edit'],
  animation: ['animation generation', 'animated video'],
  cinema: ['filmmaking', 'cinema', 'film generation'],
  literature: ['literature', 'creative writing'],
  storytelling: ['storytelling', 'story generation'],
  comics: ['comic generation', 'comics'],
  games: ['game development', 'game generation', 'gaming'],
  theatre: ['theatre', 'theater'],
  architecture: ['architecture design', 'architectural'],
  photography: ['photography', 'photo generation'],
});

function sourceCorpus(research = {}) {
  return (Array.isArray(research?.sources) ? research.sources : [])
    .map(source => [
      source?.title || '',
      source?.snippet || '',
      String(source?.content || '')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' '),
    ].join(' '))
    .join(' ')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .slice(0, 120000);
}

function detectCapabilitiesFromSources(target = {}, research = {}) {
  const corpus = ` ${sourceCorpus(research)} `;
  const allowed = Array.isArray(target?.metadata?.capabilities) ? target.metadata.capabilities : [];
  return allowed.filter(capability => {
    const aliases = CAPABILITY_SIGNALS[capability] || [];
    return aliases.some(alias => corpus.includes(String(alias).toLowerCase()));
  }).slice(0, 30);
}

function busContext(env) {
  return {
    owner: env.MELITURGOS_USER || 'owner',
    permissions: env.CAPABILITY_PERMISSIONS || [],
    requestId: crypto.randomUUID(),
  };
}

async function ensureStore(env, id = WATCH_ID) {
  if (!env?.DB) {
    throw Object.assign(new Error('CAPABILITY_WATCH_DB_REQUIRED'), { code: 'CAPABILITY_WATCH_DB_REQUIRED' });
  }
  await migrate(env.DB);
  let original = null;
  return {
    async load() {
      const row = await env.DB.prepare(
        'SELECT state_json FROM capability_watch_state WHERE id = ?'
      ).bind(id).first();
      original = row?.state_json ?? null;
      if (original === null) return {};
      try { return JSON.parse(original); } catch {
        if (id === DISCOVERY_ID) throw new Error('DISCOVERY_LEDGER_INVALID');
        return {};
      }
    },
    async save(state) {
      if (id === DISCOVERY_ID) {
        // A slow observer must not erase a newer owner decision or handoff.
        const next = JSON.stringify(state);
        const result = await env.DB.prepare(
          `INSERT INTO capability_watch_state(id,state_json,updated_at)
           SELECT ?,?,? WHERE ? IS NULL OR EXISTS (SELECT 1 FROM capability_watch_state WHERE id=?)
           ON CONFLICT(id) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at
           WHERE capability_watch_state.state_json=? OR capability_watch_state.state_json=excluded.state_json`
        ).bind(id, next, Date.now(), original === null ? null : 1, id, original).run();
        if (result?.meta?.changes !== 1) {
          throw Object.assign(new Error('DISCOVERY_LEDGER_CHANGED'), { code: 'DISCOVERY_LEDGER_CHANGED', status: 409 });
        }
        original = next;
        return;
      }
      await env.DB.prepare(
        `INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)
         ON CONFLICT(id) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at`
      ).bind(id, JSON.stringify(state), Date.now()).run();
    },
  };
}

export async function reconcileDiscoveryJobs(env, ledger, {
  repository = null,
  now = Date.now(),
  fetchImpl = fetch,
  resumeTeacherRequest = prepareAutonomyTeacherRequest,
  mirrorTeacherRequest = mirrorRuntimeTeacherRequestToGitHub,
  resumeQueued = true,
} = {}) {
  const jobIds = [...new Set(
    (Array.isArray(ledger?.items) ? ledger.items : [])
      .map(item => String(item?.handoff?.job_id || ''))
      .filter(Boolean)
  )];
  if (!jobIds.length) return { ...reconcileEcosystemDiscoveryHandoffs(ledger, [], now), resumed: null };
  const repo = repository || new D1DevJobRepository(env?.DB);
  const jobs = [];
  for (const id of jobIds.slice(0, 50)) {
    try {
      const job = await repo.get(id);
      if (job) jobs.push(job);
    } catch {
      // Keep the last known handoff state if D1 is temporarily unavailable.
    }
  }

  const acceptedJobs = typeof repo.listAutonomyAcceptanceJobs === 'function'
    ? await repo.listAutonomyAcceptanceJobs() : [];
  const acceptedRevisions = new Map(acceptedJobs.filter(isAcceptedRoadmapCodeJob)
    .filter(job => !flattenRoadmap().some(row => row.id === job.optional_context.roadmap_id && row.status === 'REGRESSED'))
    .map(job => [job.optional_context.roadmap_id, job.optional_context.roadmap_contract_revision]));
  let resumed = null;
  const resumable = jobs
    .filter(job => !(job.requested_by === 'mel-autonomy' && job.status === 'QUEUED'
      && acceptedRevisions.get(job.optional_context?.roadmap_id) === job.optional_context?.roadmap_contract_revision
      && acceptedRevisions.has(job.optional_context?.roadmap_id)))
    .filter(job => job?.requested_by === 'mel-autonomy')
    .filter(job => String(job?.optional_context?.source || '') === 'ecosystem-watch')
    .filter(job => (ledger?.items || []).some(item => item?.handoff?.job_id === job.id && !discoveryJobProvenanceMismatch(item, job)))
    .filter(job => {
      const status = String(job?.status || '').toUpperCase();
      // Historical Council status and receipts are observation-only. Only the
      // normal, explicitly enabled watch admission may start a queued handoff;
      // the release proof must not initiate an external review from old data.
      return resumeQueued && status === 'QUEUED';
    })
    .sort((a, b) => Number(a?.created_at || 0) - Number(b?.created_at || 0) || String(a?.id || '').localeCompare(String(b?.id || '')))[0] || null;

  if (resumable) {
    try {
      const teacher = await resumeTeacherRequest({ env, repository: repo, job: resumable, fetchImpl, minimalInspection: true });
      const latest = await repo.get(resumable.id);
      if (latest) {
        const index = jobs.findIndex(job => job.id === latest.id);
        if (index >= 0) jobs[index] = latest;
        else jobs.push(latest);
      }

      let mirror = null;
      if (latest
        && String(latest.status || '').toUpperCase() === 'WAITING_TEACHER'
        && latest?.result_json?.teacher_bridge) {
        mirror = await mirrorTeacherRequest({
          env,
          job: latest,
          state: latest.result_json.teacher_bridge,
          fetchImpl,
        });
      }

      resumed = {
        job_id: resumable.id,
        status: latest?.status || resumable.status || null,
        teacher_request_id: teacher?.request?.request_id
          || latest?.result_json?.teacher_bridge?.request?.request_id
          || null,
        mirror_status: mirror?.status || null,
      };
    } catch (error) {
      resumed = {
        job_id: resumable.id,
        status: 'RESUME_FAILED',
        code: String(error?.code || error?.message || 'ECOSYSTEM_HANDOFF_RESUME_FAILED').slice(0, 180),
      };
    }
  }

  const reconciled = reconcileEcosystemDiscoveryHandoffs(ledger, jobs, now, { acceptedJobs });
  return { ...reconciled, resumed };
}

// Cross-model advice is optional. Do not send the same observation to the
// owner's PC under several model names or consume the owner's reserve.
// This check can only defer work. The bus still enforces admission on every call.
async function comparisonDeferral(env, bus) {
  if (requiresLocalInference(env)) return 'SKIPPED_LOCAL_ONLY';
  if (typeof env.AI?.run !== 'function') return 'DEFERRED_UNAVAILABLE';
  if (env.AI.__melLocalPc || env.MEL_INFERENCE === 'local-pc') return 'DEFERRED_PC_FIRST';
  if (env.AI.__melNeuronBudget) {
    if (await backgroundNeuronBudgetExhausted(env)) return 'DEFERRED_BUDGET';
    const pc = await localPcModelReady(env);
    if (pc.reason === 'COMPANION_DEVICE_LOOKUP_FAILED') return 'DEFERRED_UNAVAILABLE';
    if (pc.ok) return 'DEFERRED_PC_FIRST';
  }
  const route = await bus.refreshHealth('augmentio.fanout');
  if (route.health === 'PROTECTED') return 'DEFERRED_ZERO_COST';
  return route.enabled && route.health === 'HEALTHY' ? null : 'DEFERRED_UNAVAILABLE';
}

function watchEvaluator(env) {
  return async ({ target }) => {
    const started = Date.now();
    const query = String(target?.metadata?.query || '').trim();
    if (!query) {
      return {
        latency_ms: Date.now() - started,
        evidence: {
          status: 'NO_QUERY',
          summary: 'Aucune requête de veille configurée.',
          citations_count: 0,
          sources: [],
        },
      };
    }

    try {
      const runtime = createGen2Runtime({ env });
      const research = await runtime.bus.execute(
        'web.research',
        {
          query,
          depth: 2,
          seed_urls: Array.isArray(target?.metadata?.sources) ? target.metadata.sources : [],
        },
        busContext(env),
      );
      const sources = Array.isArray(research?.sources)
        ? research.sources.slice(0, 5).map(source => ({
            title: source?.title || '',
            url: source?.url || '',
          }))
        : [];
      const citations = Math.max(0, Number(research?.citations_count) || sources.length);
      const detectedCapabilities = sources.length > 0
        ? detectCapabilitiesFromSources(target, research)
        : [];

      const deferred = sources.length
        ? await comparisonDeferral(env, runtime.bus).catch(() => 'DEFERRED_UNAVAILABLE')
        : 'SKIPPED_NO_SOURCES';
      let comparisonStatus = deferred;
      if (!deferred) {
        try {
          const prompt = [
            'Tu participes à la veille générale de MELITURGOS.',
            'À partir des éléments web sourcés ci-dessous, identifie les nouveautés, outils, modèles, plugins, connecteurs, agents, workflows ou techniques réellement utiles à MEL.',
            'Distingue fait sourcé, signal communautaire et hypothèse. Une rumeur ne doit jamais devenir un fait.',
            'Compare avec une logique de réutilisation: améliorer ou remplacer un choix existant est préférable à créer un doublon si une alternative est objectivement meilleure.',
            'Critères: adéquation à la roadmap, qualité, fiabilité, simplicité, permissions, portabilité, coût ajouté nul ou explicitement autorisé, maintenance, provenance/licence, réversibilité et test reproductible.',
            'Ne demande aucune activation automatique. Toute amélioration doit être vérifiée par test avant intégration.',
            `CIBLE: ${String(target?.metadata?.label || target?.id || '')}`,
            `CLASSE_SOURCE: ${String(target?.metadata?.source_class || 'official')}`,
            `REQUETE: ${query}`,
            `RESUME_WEB: ${String(research?.summary || '').slice(0, 5000)}`,
            `SOURCES: ${JSON.stringify(sources)}`,
            'Réponds avec: NOUVEAUTES, ALTERNATIVES_A_EXISTANT, IMPACT_ROADMAP, TESTS_A_FAIRE, RISQUES, VERDICT_PROVISOIRE.',
          ].join('\n');
          await runtime.bus.execute(
            'augmentio.fanout',
            {
              capability: 'GENERAL',
              input: prompt,
              context: {
                purpose: 'ecosystem-watch-cross-ai',
                target_id: String(target?.id || ''),
                source_class: String(target?.metadata?.source_class || 'official'),
              },
              maxCandidates: 4,
            },
            busContext(env),
          );
          comparisonStatus = 'COMPLETE';
        } catch {
          // Failed dispatches remain in the bus audit. Never store provider
          // responses or raw errors in the persisted watch snapshot.
          comparisonStatus = 'DEGRADED';
        }
      }

      return {
        latency_ms: Date.now() - started,
        evidence: {
          status: citations > 0 && sources.length > 0 ? 'OBSERVED' : 'DEGRADED_NO_SOURCES',
          summary: research?.summary || '',
          citations_count: citations,
          sources,
          source_class: String(target?.metadata?.source_class || 'official'),
          verification_policy: String(target?.metadata?.verification_policy || 'SOURCE_AND_TEST_BEFORE_INTEGRATION'),
          detected_capabilities: detectedCapabilities,
          cross_ai: { status: comparisonStatus },
          performed_at: research?.provenance?.query_performed_at || new Date().toISOString(),
        },
      };
    } catch (error) {
      return {
        latency_ms: Date.now() - started,
        evidence: {
          status: 'DEGRADED',
          summary: `Veille indisponible: ${String(error?.code || error?.message || 'UNKNOWN').slice(0, 180)}`,
          citations_count: 0,
          sources: [],
          performed_at: new Date().toISOString(),
        },
      };
    }
  };
}

async function queueDiscoveryCandidate(env, candidate, {
  developmentEnqueue = enqueueSupervisedDevelopmentRequest,
  developmentRepository = null,
  fetchImpl = fetch,
  sourceSha = null,
} = {}) {
  if (!candidate) return null;
  const runtime = createGen2Runtime({ env });
  const queued = await developmentEnqueue({
    env,
    goal: candidate.goal,
    requestKey: candidate.fingerprint,
    repository: developmentRepository,
    fetchImpl,
    capabilities: runtime.bus.list(),
    requestedBy: 'mel-autonomy',
    source: 'ecosystem-watch',
    priority: 'P1',
    extensionKind: candidate.action === 'UNBLOCK_EXISTING' ? 'plugin' : candidate.suggested_kind,
    allowBlockedExisting: candidate.action === 'UNBLOCK_EXISTING',
    allowExistingOptimization: candidate.action === 'REUSE_EXISTING',
    targetCapabilityId: candidate.best_match?.id || '',
    evidence: {
      fingerprint: candidate.fingerprint,
      capability_hint: candidate.capability_hint,
      citations_count: candidate.citations_count,
      observed_on: candidate.observed_on,
      sources: candidate.sources,
      source_watch_sha: candidate.source_watch_sha || sourceSha,
    },
    roadmapId: candidate.roadmap_id,
    inspectionPaths: candidate.inspection_paths,
    inspectionQueries: candidate.inspection_queries,
  });
  if (!queued?.status || queued.ok === false || (!queued.job_id && !['REUSE_EXISTING', 'REVIEW_EXISTING'].includes(queued.status))) {
    throw Object.assign(new Error('DISCOVERY_ADMISSION_UNCONFIRMED'), { code: 'DISCOVERY_ADMISSION_UNCONFIRMED' });
  }
  return {
    fingerprint: candidate.fingerprint,
    action: candidate.action,
    status: queued.status,
    job_id: queued?.job_id || null,
    teacher_request_id: queued?.teacher?.request_id || null,
    created: queued?.created === true,
    closed: queued?.job_id == null && ['REUSE_EXISTING', 'REVIEW_EXISTING'].includes(String(queued?.status || '')),
  };
}

const FRESH_OWNER_QUEUED_MS = 24 * 60 * 60 * 1000;

export async function proveEcosystemTeacherHandoff(
  env,
  {
    now = Date.now(),
    developmentRepository = null,
    fetchImpl = fetch,
    resumeTeacherRequest = prepareAutonomyTeacherRequest,
    mirrorTeacherRequest = mirrorRuntimeTeacherRequestToGitHub,
  } = {},
) {
  const discoveryStore = await ensureStore(env, DISCOVERY_ID);
  let ledger = await discoveryStore.load();
  const control = await getAutonomyControl(env.DB);
  if (control.paused === true && control.max_autonomy === false
      && (isOwnerAutonomyStop(control) || isMissionRepairAutonomyPause(control))) {
    // A stopped owner/repair workflow must not manufacture a fresh Teacher
    // request just to deploy its repair. Prove the stop itself, not liveness.
    const verified = Number.isSafeInteger(control.updated_at) && control.updated_at > 0;
    return {
      ok: verified, status: verified ? 'GEN2_42_TEACHER_HANDOFF_PAUSE_VERIFIED' : 'GEN2_42_TEACHER_HANDOFF_NOT_READY',
      pause_verified: verified, paused: true, max_autonomy: false,
      pause_kind: isOwnerAutonomyStop(control) ? 'OWNER_STOP' : 'REPAIR_REQUIRED',
      control_version: control.updated_at,
      no_execution_attempted: true,
      observed_handoff_count: (Array.isArray(ledger?.items) ? ledger.items : []).filter(item => item?.handoff).length,
      production_activation_allowed: false, auto_approval_allowed: false,
    };
  }
  const reconciled = await reconcileDiscoveryJobs(env, ledger, {
    repository: developmentRepository,
    now,
    fetchImpl,
    resumeTeacherRequest,
    mirrorTeacherRequest,
    // A release proof is observational: it never initiates a new handoff
    // or promotes a historical Council receipt into current authority.
    resumeQueued: false,
  });
  if (reconciled.changed) {
    ledger = reconciled.ledger;
    await discoveryStore.save(ledger);
  } else {
    ledger = reconciled.ledger;
  }

  const rawOpen = (Array.isArray(ledger?.items) ? ledger.items : [])
    .map(item => ({
      fingerprint: item?.fingerprint || null,
      handoff: item?.handoff || null,
      decided_at: Number(item?.owner_decision?.decided_at || 0),
    }))
    .filter(item => item.handoff && item.handoff.closed !== true);

  // A retryable FAILED handoff is deliberately released by handoffOwnsDiscovery()
  // so the next watch can retry/rebuild it. Keep it observable, but do not let
  // stale retryable failures block a release proof forever.
  // A Council that got no AI answers failed for lack of budget or provider,
  // not because of the handoff: transient, retried by the next watch (26/10:
  // seven approvals failed this way while the neuron cap was exhausted).
  const transientCouncil = item => /COUNCIL_INSUFFICIENT_RESPONSES/.test(String(item.handoff.code || ''));
  const releasedRetryableFailures = rawOpen.filter(item =>
    String(item.handoff.status || '').toUpperCase() === 'FAILED'
      && (item.handoff.retryable === true || transientCouncil(item))
  );
  // A Teacher request explicitly invalidated because its candidate SHA became
  // stale is no longer an active Teacher proof. If the canonical dev job has
  // already been durably re-queued, with the stale request removed from the
  // current handoff and marked retryable by reconciliation, keep it observable
  // but do not let that invalidated historical request block an unrelated
  // production release forever. Ordinary QUEUED jobs remain blocking.
  const releasedStaleTeacherRequeues = rawOpen.filter(item =>
    String(item.handoff.status || '').toUpperCase() === 'QUEUED'
      && item.handoff.retryable === true
      && String(item.handoff.code || '').toUpperCase() === 'TEACHER_REQUEST_STALE_SHA'
      && !String(item.handoff.teacher_request_id || '').trim()
  );
  const releasedCancelled = rawOpen.filter(item =>
    String(item.handoff.status || '').toUpperCase() === 'CANCELLED'
  );
  // Fresh owner approvals still QUEUED are backlog, not a broken handoff:
  // 26/10 the owner's "Tout approuver" queued 5 jobs while MAX was paused by
  // the budget, and the release carrying the budget fix was refused for it.
  // Untouched for over a day, a QUEUED approval blocks again (stuck chain).
  const releasedFreshOwnerQueued = rawOpen.filter(item =>
    String(item.handoff.status || '').toUpperCase() === 'QUEUED'
      && !String(item.handoff.teacher_request_id || '').trim()
      && item.decided_at > 0
      && now - item.decided_at < FRESH_OWNER_QUEUED_MS
  );
  const releasedWaitingDependency = rawOpen.filter(item =>
    String(item.handoff.status || '').toUpperCase() === 'WAITING_DEPENDENCY'
  );
  const releasedNonBlocking = new Set([
    ...releasedRetryableFailures,
    ...releasedStaleTeacherRequeues,
    ...releasedCancelled,
    ...releasedFreshOwnerQueued,
    ...releasedWaitingDependency,
  ]);
  const open = rawOpen.filter(item => !releasedNonBlocking.has(item));

  const active = open
    .filter(item => String(item.handoff.status || '').toUpperCase() === 'WAITING_TEACHER')
    .filter(item => String(item.handoff.teacher_request_id || '').trim());

  const teacherProgressStatuses = new Set(['WAITING_TEACHER','TEACHER_APPROVED','CLAIMED','READY_FOR_REVIEW']);
  const teacherProven = open.filter(item => {
    const status = String(item.handoff.status || '').toUpperCase();
    return teacherProgressStatuses.has(status)
      && Boolean(String(item.handoff.teacher_request_id || '').trim());
  });
  const blockedOpen = open.filter(item => !teacherProven.includes(item));
  const handoff = active[0]?.handoff || teacherProven[0]?.handoff || null;
  const idleVerified = open.length === 0;
  // This release gate proves that the Teacher handoff mechanism is live, not
  // that every unrelated ecosystem-watch backlog item has already completed.
  // A ledger containing only blocked/unprepared work still fails closed.
  // Once at least one open item has a durable Teacher request, mixed backlog
  // remains observable through blocked_open_handoff_count without blocking the
  // production release itself; no discovery item is auto-approved or activated.
  const progressVerified = teacherProven.length > 0;
  const ok = idleVerified || progressVerified;
  return {
    ok,
    status: active.length > 0
      ? 'GEN2_42_TEACHER_HANDOFF_READY'
      : progressVerified
        ? 'GEN2_42_TEACHER_HANDOFF_PROGRESS_VERIFIED'
        : idleVerified
          ? 'GEN2_42_TEACHER_HANDOFF_IDLE_VERIFIED'
          : 'GEN2_42_TEACHER_HANDOFF_NOT_READY',
    resumed: reconciled.resumed || null,
    idle_verified: idleVerified,
    progress_verified: progressVerified,
    open_handoff_count: open.length,
    active_teacher_handoff_count: active.length,
    teacher_proven_handoff_count: teacherProven.length,
    blocked_open_handoff_count: blockedOpen.length,
    // Aggregate distinct durable job identities: several fingerprints can point to one job.
    // Never expose the identifiers themselves in the release diagnostic.
    blocked_distinct_job_count: new Set(blockedOpen.map(item => String(item.handoff.job_id || '').trim()).filter(Boolean)).size,
    // Strict aggregate status categories; no fingerprints, IDs or free text in diagnostics.
    blocked_queued_handoff_count: blockedOpen.filter(item => String(item.handoff.status || '').toUpperCase() === 'QUEUED').length,
    blocked_council_complete_handoff_count: blockedOpen.filter(item => String(item.handoff.status || '').toUpperCase() === 'COUNCIL_COMPLETE').length,
    blocked_other_handoff_count: blockedOpen.filter(item => !['QUEUED','COUNCIL_COMPLETE'].includes(String(item.handoff.status || '').toUpperCase())).length,
    // Bounded aggregate diagnostics only; never export blocked job identity or free text.
    blocked_failed_handoff_count: blockedOpen.filter(item => String(item.handoff.status || '').toUpperCase() === 'FAILED').length,
    blocked_repair_required_handoff_count: blockedOpen.filter(item => String(item.handoff.status || '').toUpperCase() === 'REPAIR_REQUIRED').length,
    blocked_waiting_dependency_handoff_count: blockedOpen.filter(item => String(item.handoff.status || '').toUpperCase() === 'WAITING_DEPENDENCY').length,
    released_retryable_failure_count: releasedRetryableFailures.length,
    released_retryable_failures: releasedRetryableFailures.slice(0, 20).map(item => ({
      fingerprint: item.fingerprint,
      status: String(item.handoff.status || '').toUpperCase() || null,
      job_id: item.handoff.job_id || null,
      teacher_request_id: item.handoff.teacher_request_id || null,
      candidate_sha: item.handoff.candidate_sha || null,
      code: item.handoff.code || null,
    })),
    released_cancelled_count: releasedCancelled.length,
    released_fresh_owner_queued_count: releasedFreshOwnerQueued.length,
    released_waiting_dependency_count: releasedWaitingDependency.length,
    released_stale_teacher_requeue_count: releasedStaleTeacherRequeues.length,
    released_stale_teacher_requeues: releasedStaleTeacherRequeues.slice(0, 20).map(item => ({
      fingerprint: item.fingerprint,
      status: String(item.handoff.status || '').toUpperCase() || null,
      job_id: item.handoff.job_id || null,
      teacher_request_id: item.handoff.teacher_request_id || null,
      candidate_sha: item.handoff.candidate_sha || null,
      retryable: item.handoff.retryable === true,
      code: item.handoff.code || null,
      terminal_reason: item.handoff.terminal_reason || null,
    })),
    open_handoffs: open.slice(0, 20).map(item => ({
      fingerprint: item.fingerprint,
      status: String(item.handoff.status || '').toUpperCase() || null,
      job_id: item.handoff.job_id || null,
      teacher_request_id: item.handoff.teacher_request_id || null,
      teacher_verdict: item.handoff.teacher_verdict || null,
      candidate_sha: item.handoff.candidate_sha || null,
      retryable: item.handoff.retryable === true,
      code: item.handoff.code || null,
    })),
    job_id: handoff?.job_id || null,
    teacher_request_id: handoff?.teacher_request_id || null,
    candidate_sha: handoff?.candidate_sha || null,
    production_activation_allowed: false,
    auto_approval_allowed: false,
  };
}

export async function runEcosystemCapabilityWatch(
  env,
  {
    now = Date.now(),
    sourceSha = null,
    developmentEnqueue = enqueueSupervisedDevelopmentRequest,
    developmentRepository = null,
    fetchImpl = fetch,
    force = false,
    allowHandoff = true,
    roadmap,
  } = {},
) {
  const store = await ensureStore(env, WATCH_ID);
  const result = await runPersistedCapabilityWatch({
    store,
    now,
    intervalMs: ECOSYSTEM_WATCH_INTERVAL_MS,
    targets: ECOSYSTEM_WATCH_TARGETS,
    evaluator: watchEvaluator(env),
    source_sha: sourceSha,
    metadata: {
      watch: 'general-opportunities-roadmap-optimization',
      zero_euro: true,
      discovery_only: true,
    },
    force,
  });

  const discoveryStore = await ensureStore(env, DISCOVERY_ID);
  let discoveryLedger = await discoveryStore.load();
  const gate = () => discoveryBlock(env, { allowHandoff, developmentRepository, roadmap });
  let deferred = discoveryLedger?.items?.some(item => item.handoff?.job_id) ? await gate() : null;
  const reconciled = await reconcileDiscoveryJobs(env, discoveryLedger, {
    resumeQueued: !deferred && allowHandoff === true,
    repository: developmentRepository,
    now,
    fetchImpl,
  });
  if (reconciled.changed) {
    discoveryLedger = reconciled.ledger;
    await discoveryStore.save(discoveryLedger);
  }
  let discoveryPlan = null;
  // Paid offers MEL had to skip do not wait for the 6-hour ecosystem pass:
  // they join the ledger every hour and may be handed to development at once.
  let workItems = [];
  if (result.status !== 'RAN') {
    workItems = await workGapDiscoveries({ db: env.DB, capabilities: createGen2Runtime({ env }).bus.list(), now }).catch(() => []);
    if (workItems.length) {
      const runCount = discoveryLedger?.run_count;
      discoveryLedger = { ...mergeEcosystemDiscoveryLedger(discoveryLedger, { items: workItems, generated_at: new Date(now).toISOString() }, now), run_count: runCount ?? 0 };
      await discoveryStore.save(discoveryLedger);
    }
  }
  if (result.status === 'RAN') {
    const runtime = createGen2Runtime({ env });
    discoveryPlan = planEcosystemDiscoveries({
      watchResult: result,
      catalog: getEcosystemWatchCatalog(),
      capabilities: runtime.bus.list(),
    });
    // Paid offers MEL had to skip join the same pipeline, justified by their USDC.
    const workItems = await workGapDiscoveries({ db: env.DB, capabilities: runtime.bus.list(), now }).catch(() => []);
    if (workItems.length) discoveryPlan = { ...discoveryPlan, items: [...discoveryPlan.items, ...workItems] };
    discoveryLedger = mergeEcosystemDiscoveryLedger(discoveryLedger, discoveryPlan, now);
    await discoveryStore.save(discoveryLedger);
  }

  let handoff = null;
  if (allowHandoff && (result.status === 'RAN' || workItems.length > 0) && discoveryLedger?.items?.length) {
    const candidate = selectEcosystemDiscoveryCandidate(discoveryLedger);
    if (candidate) deferred = await gate();
    if (candidate && !deferred) {
      try {
        handoff = await admitDiscoveryCandidate(env, candidate, {
          developmentEnqueue,
          developmentRepository,
          fetchImpl,
          sourceSha: discoveryPlan?.source_watch_sha || sourceSha,
        });
      } catch (error) {
        handoff = {
          fingerprint: candidate.fingerprint,
          action: candidate.action,
          status: 'FAILED',
          job_id: null,
          teacher_request_id: null,
          created: false,
          closed: false,
          code: String(error?.code || error?.message || 'ECOSYSTEM_DISCOVERY_HANDOFF_FAILED').slice(0, 180),
        };
      }
      discoveryLedger = markEcosystemDiscoveryHandoff(discoveryLedger, candidate.fingerprint, ledgerReceipt(handoff), now);
      await discoveryStore.save(discoveryLedger);
    }
  }

  return {
    ...result,
    discoveries: {
      plan: discoveryPlan,
      ledger: discoveryLedger,
      handoff,
      handoff_deferred: deferred,
    },
  };
}

// Use the canonical supervisor's read-only selection. Do not start a tick,
// update attempts, or treat a discovery's GEN2-42 origin as an open mission.
async function discoveryBlock(env, { allowHandoff = true, developmentRepository, roadmap } = {}) {
  if (allowHandoff !== true) return 'HANDOFF_DISABLED';
  try {
    const control = await readAutonomyControl(env.DB);
    if (control.paused !== false || isLegacyOwnerMaxStop(control)) return 'AUTONOMY_PAUSED';
    const repository = developmentRepository || new D1DevJobRepository(env.DB);
    const state = await new AutonomySupervisor({ repository, roadmap }).state();
    if (!discoveryHandoffAllowed({ allowHandoff, roadmapMissionAvailable: Boolean(state.next || state.activeIds.length) })) {
      return 'ROADMAP_MISSION_AVAILABLE';
    }
    const current = await readAutonomyControl(env.DB);
    if (current.paused !== false || isLegacyOwnerMaxStop(current) || current.updated_at !== control.updated_at) return 'AUTONOMY_PAUSED';
    return null;
  } catch { return 'DISCOVERY_SCHEDULER_UNAVAILABLE'; }
}

const pendingAdmissions = new WeakMap();
// All callers must persist the same canonical receipt in the ledger CAS.
// Only the per-call result distinguishes the creator from a waiting observer.
const originalAdmissions = new WeakMap();
const ledgerReceipt = receipt => originalAdmissions.get(receipt) || receipt;

// Coalesce only concurrent calls against the same DB and owner. D1's durable
// createIfAbsent remains the cross-worker admission fence after a restart.
export async function admitDiscoveryCandidate(env, candidate, options = {}, queueFn = queueDiscoveryCandidate) {
  const fingerprint = String(candidate?.fingerprint || '').trim();
  if (!fingerprint) throw new Error('DISCOVERY_CANDIDATE_FINGERPRINT_REQUIRED');
  const scope = env?.DB || options.developmentRepository || queueFn;
  const key = JSON.stringify([env?.MELITURGOS_USER || '', fingerprint]);
  let pending = pendingAdmissions.get(scope);
  if (!pending) pendingAdmissions.set(scope, pending = new Map());
  if (pending.has(key)) {
    // All waiters observe the same durable job, but only its creator can
    // account for a new admission. Never mutate the creator's receipt.
    const receipt = await pending.get(key);
    if (receipt?.created !== true) return receipt;
    const observed = { ...receipt, created: false };
    originalAdmissions.set(observed, receipt);
    return observed;
  }
  const task = Promise.resolve().then(() => queueFn(env, candidate, options))
    .finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

export function discoveryHandoffAllowed({ roadmapMissionAvailable = false, allowHandoff = true } = {}) {
  if (!allowHandoff) return false;
  if (roadmapMissionAvailable) return false;
  return true;
}

export async function applyEcosystemProposalDecision(
  env,
  {
    fingerprint,
    action,
    roadmap,
    now = Date.now(),
    developmentEnqueue = enqueueSupervisedDevelopmentRequest,
    developmentRepository = null,
    fetchImpl = fetch,
  } = {},
) {
  const target = String(fingerprint || '').trim();
  const requested = String(action || '').trim().toUpperCase();
  const statusByAction = {
    TEST: 'TEST_REQUESTED',
    APPROVE: 'APPROVED',
    REJECT: 'REJECTED',
    DEFER: 'DEFERRED',
  };
  const ownerStatus = statusByAction[requested];
  if (!target || !ownerStatus) {
    throw Object.assign(new Error('ECOSYSTEM_PROPOSAL_ACTION_INVALID'), { code: 'ECOSYSTEM_PROPOSAL_ACTION_INVALID', status: 400 });
  }

  const discoveryStore = await ensureStore(env, DISCOVERY_ID);
  let ledger = await discoveryStore.load();
  const reconciled = await reconcileDiscoveryJobs(env, ledger, {
    repository: developmentRepository, resumeQueued: false, now, fetchImpl,
  });
  if (reconciled.changed) ledger = reconciled.ledger;

  const before = (Array.isArray(ledger?.items) ? ledger.items : []).find(item => item?.fingerprint === target);
  if (!before) {
    throw Object.assign(new Error('ECOSYSTEM_PROPOSAL_NOT_FOUND'), { code: 'ECOSYSTEM_PROPOSAL_NOT_FOUND', status: 404 });
  }

  ledger = markEcosystemDiscoveryOwnerDecision(ledger, target, {
    status: ownerStatus,
    action: requested,
    decided_by: 'owner',
    decided_at: now,
    production_activation_allowed: false,
  }, now);

  let handoff = before.handoff || null;
  let deferred = null;
  if (requested === 'TEST' || requested === 'APPROVE') {
    const currentStatus = String(handoff?.status || '').toUpperCase();
    const active = Boolean(handoff?.job_id)
      && handoff?.closed !== true
      && currentStatus !== 'FAILED'
      && currentStatus !== 'REJECTED';
    if (!active) deferred = await discoveryBlock(env, { developmentRepository, roadmap });
    if (!active && !deferred) {
      const latest = ledger.items.find(item => item?.fingerprint === target);
      const candidate = buildEcosystemDiscoveryCandidate(latest);
      if (!candidate) {
        throw Object.assign(new Error('ECOSYSTEM_PROPOSAL_NOT_ACTIONABLE'), { code: 'ECOSYSTEM_PROPOSAL_NOT_ACTIONABLE', status: 409 });
      }
      try {
        handoff = await admitDiscoveryCandidate(env, candidate, {
          developmentEnqueue,
          developmentRepository,
          fetchImpl,
          sourceSha: candidate.source_watch_sha || null,
        });
      } catch (error) {
        handoff = {
          fingerprint: candidate.fingerprint,
          action: candidate.action,
          status: 'FAILED',
          job_id: null,
          teacher_request_id: null,
          created: false,
          closed: false,
          code: String(error?.code || error?.message || 'ECOSYSTEM_PROPOSAL_HANDOFF_FAILED').slice(0, 180),
        };
      }
      ledger = markEcosystemDiscoveryHandoff(ledger, target, ledgerReceipt(handoff), now);
    }
  }

  await discoveryStore.save(ledger);
  const item = ledger.items.find(row => row?.fingerprint === target) || null;
  return {
    ok: true,
    fingerprint: target,
    action: requested,
    owner_decision: item?.owner_decision || null,
    handoff_deferred: deferred,
    handoff: originalAdmissions.has(handoff) ? { ...item.handoff, created: false } : item?.handoff || handoff || null,
    item,
    production_activation_allowed: false,
  };
}

export async function getEcosystemCapabilityWatchStatus(env) {
  const store = await ensureStore(env, WATCH_ID);
  const discoveryStore = await ensureStore(env, DISCOVERY_ID);
  const state = normalizeCapabilityWatchState(await store.load());
  let discoveries = await discoveryStore.load();
  const reconciled = await reconcileDiscoveryJobs(env, discoveries, { now: Date.now(), resumeQueued: false });
  if (reconciled.changed) discoveries = reconciled.ledger;
  // Each proposal carries its justification and its comparison with what exists.
  const explained = discoveries && Array.isArray(discoveries.items)
    ? { ...discoveries, items: discoveries.items.map(item => ({ ...item, rationale: explainDiscovery(item) })) }
    : discoveries;
  return {
    ok: true,
    catalog: getEcosystemWatchCatalog(),
    state,
    discoveries: explained,
  };
}

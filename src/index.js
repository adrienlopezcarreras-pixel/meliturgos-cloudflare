import {checkCoreReaders} from './diagnostics/core-reader-check.js';
import { createCoreObserver } from './diagnostics/core-supervision.js';
import { extractModelText as aiResultText, extractFinishReason as aiFinishReason, isTruncationFinishReason } from './models/ModelRouter.js';
// Canonical core Worker handler. The retired root worker.js stays inert;
// deployment/auth/UI wrappers delegate here without owning a second runtime.
import { withChatProgress } from './api/chat-progress.js';
import { maybeDispatchCloudBridge } from './evolution/cloud-bridge-dispatch.js';
import { handleTaskmarketWalletImport } from './revenue/taskmarket-cloud.js';
import { runRevenueWatch, installRevenueSource } from "./revenue/revenue-watch.js";
import { watchPaidAlternatives } from "./revenue/paid-work-watch.js";
import { createOwnerRequest } from "./evolution/owner-requests.js";
import { runScheduledMelWork, isDedicatedWorkMinute } from "./revenue/work-schedule.js";
import { runModelTournament } from "./models/model-tournament.js";
import router from "./router.js";
import { requireAuth, isReleaseSmokeRequest } from "./core/security.js";
import { handleChatObjective } from "./api/chat-objective-api.js";
import { approvedCapabilitiesFromRequest } from "./security/approval-gates.js";
import { createGen2Runtime } from "./core/orchestrator/gen2-runtime.js";
import { injectEvolutionPreflightCapability } from "./evolution/chat-intent.js";
import { getSystemReadiness } from "./diagnostics/system-readiness.js";
import { handleNativeChat } from "./api/native-chat.js";
import { runChatSelftest } from "./diagnostics/chat-selftest.js";
import { maybeHandlePublicTeacherBridge } from "./teachers/public-teacher-api.js";
import { runAutonomyMaintenance, runAutonomyRuntimeTick } from "./evolution/autonomy-runtime.js";
import { runEcosystemCapabilityWatch } from "./evaluation/capability-watch-runtime.js";
import { runDependencyLongevityWatchRuntime } from "./evaluation/dependency-longevity-watch-runtime.js";
import { runSovereigntyReplacementWatchRuntime } from "./evaluation/sovereignty-watch-runtime.js";
import { runConfiguredAiCandidateValidationRuntime } from "./portability/configured-ai-candidate-validation-runtime.js";
import { runCompanionAiPrevalidationRuntime } from "./portability/companion-ai-prevalidation-runtime.js";
import { runPeriodicCompanionReceiptRecovery } from "./portability/periodic-companion-receipt-store.js";
import { runCompanionSourceControlPrevalidationRuntime } from "./portability/companion-source-control-prevalidation-runtime.js";
import { runCompanionInfrastructurePrevalidationRuntime } from "./portability/companion-infrastructure-prevalidation-runtime.js";
import { maybeHandleAutonomyApi } from "./evolution/autonomy-api.js";
import { maybeHandleMelWorkApi } from "./work/mel-work-api.js";
import { maybeHandlePermissionBroker } from "./security/permission-broker.js";
import { maybeHandleReleaseLaunchBootstrap } from "./evolution/release-launch-bootstrap.js";
import { maybeHandleSovBackupDownload } from "./portability/google-drive-backup-restore-prevalidation-runtime.js";
import { runLoraTrainingHeartbeat } from "./learning/lora-training-heartbeat.js";
import { runMelSelfAuditSupervisor } from "./diagnostics/self-audit-supervisor.js";
import { resumeActivePersistentCapabilityStress, stressDrainContinues } from "./diagnostics/persistent-capability-stress.js";
import { handleVoiceTranscription } from "./api/voice-transcribe.js";
import { handleFileUpload } from "./api/file-upload.js";
import { handleGeneratedMedia } from "./api/generated-media.js";
import { runExpiredMediaCleanup } from "./media/media-vault-cleanup.js";
import { readLastSafeWorkJob, writeLastSafeWorkJob } from "./dev/dev-bridge-state-store.js";
import { buildVerifiedWorkComputerContext, interpretWorkScreenCapture, revokeWorkScreenConsent, workScreenErrorResponse } from "./work/companion-screen-evidence.js";
import { getChatGPTImportStatus, recordChatGPTCollectorCoverage } from "./persistence/chatgpt-archive-importer.js";
import { maybeHandleWaveshareTerminalApi } from "./devices/waveshare-terminal-api.js";
import { maybeHandleComputerApi, windowsCompanionRecentlyOpen } from "./devices/computer-companion-api.js";
import { dispatchCompanionMcpWithSignedProposals } from "./devices/companion-mcp-integration.js";
import { dispatchMelCapabilityMcp } from "./devices/mel-capability-mcp-integration.js";
import { maybeHandleAndroidCompanionApi } from "./devices/android-companion-api.js";
import { enforceHttpAuthPolicy } from "./security/http-auth-policy.js";
import { acceptContingencyProbe } from './continuity/contingency-probe-inbox.js';
import { runShardVaultCycle, searchAutonomousShardVaultRepositories } from "./continuity/shardvault-runtime.js";
import { resolveApiVersionRequest, decorateApiVersionResponse, unsupportedApiVersionResponse, apiMethodNotAllowedResponse } from "./api/api-versioning.js";

// The production self-test must exercise the same intent router and
// streaming transport as a signed-in browser request.
export async function handleChatRequest(request, env, chatOptions = {}) {
  const preparedRequest = request.method === 'POST' && !isReleaseSmokeRequest(request, env)
    ? await injectEvolutionPreflightCapability(request, env)
    : request;
  return withChatProgress(preparedRequest, withChatAiDefaults(env), chatOptions, handleNativeChat);
}

function deployedWatchSourceSha() {
  return typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? String(MEL_DEPLOYED_GIT_SHA || '') || null : null;
}

export async function runOpenLoopResumeTick(env = {}) {
  if (!env?.DB || !String(env.MELITURGOS_USER || '').trim()) {
    return { ok: true, skipped: true, reason: 'OPEN_LOOP_RUNTIME_NOT_CONFIGURED' };
  }
  const runtime = createGen2Runtime({ env });
  return runtime.bus.execute('openloop.resume', { limit: 5, retryDelayMs: 60000 }, {
    owner: String(env.MELITURGOS_USER).trim(),
    permissions: [],
    requestId: crypto.randomUUID(),
  });
}

// Complete one bounded, already-started stress chunk on each ordinary cron
// tick. Never launch a new audit, alter MAX, or bypass the D1 stale-lease gate.
export async function runPersistentCapabilityStressResumeTick(env = {}, { waitUntil } = {}) {
  if (!env?.DB) return { ok: true, skipped: true, reason: 'CAPABILITY_STRESS_DB_NOT_CONFIGURED' };
  const runtime = createGen2Runtime({ env });
  return resumeActivePersistentCapabilityStress({
    bus: runtime.bus,
    db: env.DB,
    context: {
      owner: String(env.MELITURGOS_USER || 'owner'),
      permissions: [],
      requestId: crypto.randomUUID(),
      ...(typeof waitUntil === 'function' ? { waitUntil } : {}),
    },
  });
}

// PC open: finish the already-started capability audit in this invocation.
// Stop only when the job is no longer queued, or when a step does not advance
// (runaway guard, not an audit quota).
export async function drainOpenPcCapabilityStress(env = {}) {
  if (!env?.DB) return { ok: true, skipped: true, reason: 'CAPABILITY_STRESS_DB_NOT_CONFIGURED' };
  const runtime = createGen2Runtime({ env });
  const context = {
    owner: String(env.MELITURGOS_USER || 'owner'),
    permissions: [],
    requestId: crypto.randomUUID(),
  };
  let last = null;
  let previous = '';
  for (let step = 0; step < 2000; step += 1) {
    last = await resumeActivePersistentCapabilityStress({ bus: runtime.bus, db: env.DB, context });
    if (!stressDrainContinues(last)) break;
    const cursor = [last?.summary?.next_index, last?.progress?.pass, last?.progress?.done, last?.summary?.phase].join(':');
    if (cursor === previous) break;
    previous = cursor;
  }
  return last;
}

function isArchivePayload(value) {
  if (Array.isArray(value)) return value.some(x => x && (x.mapping || x.messages || x.conversation_id || x.id));
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value.conversations) || Array.isArray(value.items)) return true;
  return Boolean(value.mapping || value.messages);
}

async function readJsonObject(request) {
  if (!(request.headers.get('content-type') || '').includes('application/json')) {
    throw Object.assign(new Error('JSON_REQUIRED'), { code: 'JSON_REQUIRED', status: 415 });
  }
  try {
    const body = await request.clone().json();
    if (!body || typeof body !== 'object') throw new Error('not-object');
    return body;
  } catch {
    throw Object.assign(new Error('INVALID_JSON'), { code: 'INVALID_JSON', status: 400 });
  }
}

function apiError(error, fallback = 'INTERNAL_ERROR') {
  return Response.json(
    { ok: false, error: String(error?.message || fallback), code: error?.code || fallback },
    { status: Number(error?.status) || 500, headers: { 'cache-control': 'no-store' } }
  );
}

function aiWasTruncated(result) {
  return result?.truncated === true || result?.mel_response_incomplete === true || isTruncationFinishReason(aiFinishReason(result));
}

function mergeContinuationResult(first, last, text, segments, incomplete) {
  if (typeof first === 'string' && segments === 1) return first;
  const base = first && typeof first === 'object' ? first : {};
  const tail = last && typeof last === 'object' ? last : {};
  return {
    ...base,
    ...tail,
    response: text,
    ...(base.output || tail.output || base.output_text || tail.output_text ? { output_text: text } : {}),
    ...(base.incomplete_details ? { incomplete_details: tail.incomplete_details ?? null } : {}),
    finish_reason: aiFinishReason(last),
    mel_auto_continued: segments > 1,
    mel_continuation_segments: segments,
    mel_response_incomplete: Boolean(incomplete),
  };
}

export function withChatAiDefaults(env) {
  if (!env?.AI || typeof env.AI.run !== 'function') return env;
  const configured = Number(env.MEL_MAX_OUTPUT_TOKENS);
  const maxTokens = Math.max(512, Math.min(8192, Number.isFinite(configured) && configured > 0 ? configured : 4096));
  const configuredSegments = Number(env.MEL_MAX_CONTINUATION_SEGMENTS);
  const maxSegments = Math.max(1, Math.min(4, Number.isFinite(configuredSegments) && configuredSegments > 0 ? configuredSegments : 3));
  const configuredChars = Number(env.MEL_MAX_COMBINED_OUTPUT_CHARS);
  const maxCombinedChars = Math.max(8000, Math.min(120000, Number.isFinite(configuredChars) && configuredChars > 0 ? configuredChars : 50000));
  const base = env.AI;

  return {
    ...env,
    AI: {
      __melLocalPc: base.__melLocalPc === true,
      async run(model, input = {}, ...rest) {
        // Native chat owns local consent, selection and timeout. A cloud
        // attempt must not enqueue another hidden 210s PC job in the meter.
        // The meter strips this flag and still enforces admission and cost.
        const payload = input && typeof input === 'object' && !Array.isArray(input)
          ? { ...input, ...(base.__melNeuronBudget && Array.isArray(input.messages) ? { neuron_reserve:true } : {}),
              max_tokens: Number(input.max_tokens) > 0 ? input.max_tokens : maxTokens }
          : input;
        const first = await base.run.call(base, model, payload, ...rest);
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.messages) || !aiWasTruncated(first) || maxSegments <= 1) return first;

        let last = first;
        let combined = String(aiResultText(first) || '').trim();
        let segments = 1;
        const continuationMessages = payload.messages.map(message => ({ ...message }));
        if (combined) continuationMessages.push({ role: 'assistant', content: combined });

        while (aiWasTruncated(last) && segments < maxSegments && combined.length < maxCombinedChars) {
          continuationMessages.push({
            role: 'user',
            content: 'Continue exactement à partir de la dernière phrase, sans répéter ce qui précède. Termine complètement la réponse.'
          });
          let next;
          try {
            next = await base.run.call(base, model, { ...payload, messages: continuationMessages }, ...rest);
          } catch {
            break;
          }
          const segment = String(aiResultText(next) || '').trim();
          if (!segment) break;
          combined = `${combined}${combined ? '\n' : ''}${segment}`.slice(0, maxCombinedChars);
          continuationMessages.push({ role: 'assistant', content: segment });
          last = next;
          segments++;
        }

        return mergeContinuationResult(first, last, combined, segments, aiWasTruncated(last));
      }
    }
  };
}

async function maybeHandleMemoryCompatibility(request, env) {
  const url = new URL(request.url);
  if (request.method !== 'GET' || !['/api/memory/status', '/api/memory/consolidate', '/api/export'].includes(url.pathname)) return null;
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;

  const runtime = createGen2Runtime({ env });
  if (url.pathname === '/api/memory/status') {
    const status = await runtime.bus.execute('memory.status', {}, busContext(env, request));
    return Response.json(status, { headers: { 'cache-control': 'no-store' } });
  }

  if (url.pathname === '/api/memory/consolidate') {
    const rawLimit = url.searchParams.get('limit');
    const limit = rawLimit == null ? 100 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      return Response.json({ ok: false, error: 'MEMORY_CONSOLIDATE_LIMIT_INVALID' }, { status: 400, headers: { 'cache-control': 'no-store' } });
    }
    const result = await runtime.bus.execute('memory.consolidate', { limit }, busContext(env, request));
    return Response.json({ ok: true, ...result }, { headers: { 'cache-control': 'no-store' } });
  }

  const payload = await runtime.bus.execute('memory.export', {}, busContext(env, request));
  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="meliturgos-memory-${new Date().toISOString().slice(0,10)}.json"`,
      'cache-control': 'no-store'
    }
  });
}

function busContext(env, request = null) {
  return {
    owner: env.MELITURGOS_USER || 'owner',
    permissions: env.CAPABILITY_PERMISSIONS || [],
    approvedCapabilities: approvedCapabilitiesFromRequest(request),
    requestId: crypto.randomUUID(),
  };
}

async function maybeHandleWorkPreflight(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/work/')) return null;
  if (url.pathname !== '/api/work/health' && url.pathname !== '/api/work/jobs' && url.pathname !== '/api/work/goal' && url.pathname !== '/api/work/screen-interpretation' && url.pathname !== '/api/work/screen-consent') return null;

  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;

  if (url.pathname === '/api/work/goal') {
    if (request.method !== 'GET') return Response.json({ok:false,code:'METHOD_NOT_ALLOWED'}, {status:405});
    const id = String(url.searchParams.get('id') || '');
    if (!/^mel-goal-[0-9a-f]{32}$/.test(id)) return Response.json({ok:false,code:'MEL_GOAL_ID_INVALID'}, {status:400});
    const pageNumber = (key, fallback) => {
      const values = url.searchParams.getAll(key);
      if (!values.length) return fallback;
      if (values.length !== 1 || !/^[0-9]+$/.test(values[0])) return null;
      const n = Number(values[0]);
      return Number.isSafeInteger(n) ? n : null;
    };
    const offset = pageNumber('offset', 0);
    const limit = pageNumber('limit', 5);
    if (offset === null || limit === null || limit === 0) {
      return Response.json({ ok:false, code:'MEL_GOAL_PAGE_INVALID' }, { status:400 });
    }
    try {
      const runtime = createGen2Runtime({env});
      const page = await runtime.bus.execute('work.artifacts', {
        id, section_offset:offset, section_limit:Math.min(10,limit),
      }, busContext(env,request));
      return Response.json({
        ok:true,id,status:page.status,complete_cycle:page.complete_cycle === true,
        blocked:page.blocked === true,node_counts:page.node_counts,
        total_sections:page.total_sections,offset:page.offset,sections:page.sections,next_offset:page.next_offset,
      }, {headers:{'cache-control':'no-store'}});
    } catch (error) {
      return Response.json({ok:false,code:String(error?.code || error?.message || 'MEL_GOAL_READ_FAILED').slice(0, 140)}, {status:503});
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/work/health') {
    return Response.json({
      ok: true,
      available: true,
      status: 'ONLINE',
      mode: 'preflight-only',
      protected_write_bridge: true,
      rule: 'AI_COUNCIL_BEFORE_CODE'
    }, { headers: { 'cache-control': 'no-store' } });
  }

  if (request.method === 'POST' && url.pathname === '/api/work/screen-interpretation') {
    // Owner-approved, view-only interpretation of a verified Companion capture.
    try {
      const body = await readJsonObject(request);
      return Response.json(await interpretWorkScreenCapture(env, body), { headers: { 'cache-control': 'no-store' } });
    } catch (error) {
      return workScreenErrorResponse(error);
    }
  }

  if (request.method === 'POST' && url.pathname === '/api/work/screen-consent') {
    try {
      const body = await readJsonObject(request);
      return Response.json(await revokeWorkScreenConsent(env, body), { headers: { 'cache-control': 'no-store' } });
    } catch (error) {
      return workScreenErrorResponse(error);
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/work/jobs') {
    const lastSafeWorkJob = await readLastSafeWorkJob(env.DB);
    return Response.json({
      ok: true,
      jobs: lastSafeWorkJob ? [lastSafeWorkJob] : [],
      last_job: lastSafeWorkJob,
      persisted: Boolean(env.DB),
    }, { headers: { 'cache-control': 'no-store' } });
  }

  if (request.method === 'POST' && url.pathname === '/api/work/jobs') {
    try {
      const body = await readJsonObject(request);
      const mode = String(body.mode || 'prepare').toLowerCase();
      if (mode !== 'prepare' && mode !== 'preflight') return null;
      const goal = String(body.goal || body.objective || body.prompt || body.description || '').trim();
      if (!goal) return Response.json({ ok: false, error: 'GOAL_REQUIRED', code: 'GOAL_REQUIRED' }, { status: 400 });
      const verified = await buildVerifiedWorkComputerContext(env, body.context);
      const runtime = createGen2Runtime({ env });
      const preflight = await runtime.bus.execute('evolution.preflight', {
        goal,
        context: { ...verified.councilContext, origin: 'work-ui', rule: 'AI_COUNCIL_BEFORE_CODE' },
        minResponses: Math.max(2, Math.min(12, Number(body.minResponses) || 2))
      }, busContext(env, request));
      const lastSafeWorkJob = {
        id: crypto.randomUUID(),
        mode: 'preflight-only',
        status: 'PREPARED',
        goal,
        created_at: new Date().toISOString(),
        execution: { status: 'NOT_EXECUTED', computer_commands: [], completion_proof: null },
        computer_context: verified.record,
        preflight
      };
      const persisted = await writeLastSafeWorkJob(env.DB, lastSafeWorkJob);
      return Response.json({ ok: true, ...lastSafeWorkJob, persisted }, { headers: { 'cache-control': 'no-store' } });
    } catch (error) {
      return apiError(error, 'WORK_PREFLIGHT_FAILED');
    }
  }

  return null;
}

async function maybeHandleReadiness(request, env) {
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.pathname !== '/api/gen2/readiness') return null;
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;
  try {
    const refreshHealth = url.searchParams.get('refresh') === '1';
    return Response.json(await getSystemReadiness({ env, refreshHealth }), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error, 'READINESS_FAILED');
  }
}

async function maybeHandleCouncilAndEvolution(request, env) {
  if (request.method !== 'POST') return null;
  const path = new URL(request.url).pathname;
  if (path !== '/api/gen2/council/state-of-play' && path !== '/api/gen2/evolution/preflight') return null;

  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;

  try {
    const body = await readJsonObject(request);
    const goal = String(body.goal || body.objective || '').trim();
    const context = body.context && typeof body.context === 'object' ? body.context : {};
    const minResponses = Math.max(2, Math.min(12, Number(body.minResponses) || 2));
    const runtime = createGen2Runtime({ env });
    const capabilityId = path === '/api/gen2/council/state-of-play'
      ? 'council.state-of-play'
      : 'evolution.preflight';
    const result = await runtime.bus.execute(capabilityId, { goal, context, minResponses }, busContext(env, request));

    if (capabilityId === 'council.state-of-play') {
      return Response.json({ ok: true, ...result }, { headers: { 'cache-control': 'no-store' } });
    }
    return Response.json(result, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error, 'AI_PREFLIGHT_FAILED');
  }
}

async function maybeHandleChatGPTArchive(request, env) {
  const url = new URL(request.url);
  const statusPath = url.pathname === '/api/gen2/import/chatgpt-status';
  const coveragePath = url.pathname === '/api/gen2/import/chatgpt-coverage';

  if (request.method === 'GET' && statusPath) {
    const auth = requireAuth(request, env);
    if (!auth.ok) return auth.response;
    try {
      return Response.json(await getChatGPTImportStatus(env), { headers: { 'cache-control': 'no-store' } });
    } catch (error) {
      return apiError(error, 'CHATGPT_IMPORT_STATUS_FAILED');
    }
  }

  if (request.method !== 'POST') return null;
  if (coveragePath) {
    const auth = requireAuth(request, env);
    if (!auth.ok) return auth.response;
    try {
      const body = await readJsonObject(request);
      return Response.json(await recordChatGPTCollectorCoverage(env, body.coverage ?? body), { headers: { 'cache-control': 'no-store' } });
    } catch (error) { return apiError(error, 'CHATGPT_COVERAGE_IMPORT_FAILED'); }
  }
  const explicit = url.pathname === '/api/gen2/import/chatgpt-archive';
  const compatibility = url.pathname === '/api/import/chatgpt-context';
  if (!explicit && !compatibility) return null;

  if (compatibility) {
    return new Response(null, {
      status: 307,
      headers: { location: '/api/gen2/import/chatgpt-archive', 'cache-control': 'no-store' },
    });
  }
  if (!(request.headers.get('content-type') || '').includes('application/json')) {
    return Response.json({ ok: false, code: 'JSON_REQUIRED' }, { status: 415 });
  }

  let body;
  try { body = await request.clone().json(); }
  catch { return Response.json({ ok: false, code: 'INVALID_JSON' }, { status: 400 }); }

  const archive = body.archive ?? body.payload ?? body;
  if (!isArchivePayload(archive)) return Response.json({ ok: false, code: 'CHATGPT_EXPORT_FORMAT_UNSUPPORTED' }, { status: 400 });

  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;

  const preview = body.preview !== false;
  try {
    const runtime = createGen2Runtime({ env });
    const capabilityId = preview ? 'chatgpt.archive.preview' : 'chatgpt.archive.import';
    const result = await runtime.bus.execute(capabilityId, { archive, confirm_full_export: body.confirm_full_export === true }, busContext(env, request));
    return Response.json(result, { status: result.ok === false ? 207 : 200, headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error, 'CHATGPT_ARCHIVE_IMPORT_FAILED');
  }
}

/** Main fetch and scheduled handlers. */
async function fetchResolvedRequest(request, env, ctx) {
    try {
      const url = new URL(request.url);
      const path = url.pathname;
      // Disabled by default. An explicit Worker opt-in is required before
      // OAuth-protected MCP discovery or JSON-RPC can reach this dispatcher.
      // No fallback to MEL owner cookies or generic bearer authentication.
      if (env?.COMPANION_MCP_HTTP_ENABLED === "true") {
        let resource = null;
        try { resource = new URL(env.MCP_RESOURCE_URL); } catch {}
        if (resource?.protocol === "https:" && url.origin === resource.origin &&
            (path === resource.pathname ||
             path === "/.well-known/oauth-protected-resource" ||
             path === "/.well-known/oauth-protected-resource" + resource.pathname)) {
          return dispatchCompanionMcpWithSignedProposals(request, env);
        }
      }
      // General CapabilityBus MCP is separate from Companion desktop control.
      if (env?.MEL_CAPABILITY_MCP_HTTP_ENABLED === "true") {
        let capabilityResource = null;
        try { capabilityResource = new URL(env.MEL_CAPABILITY_MCP_RESOURCE_URL); } catch {}
        if (capabilityResource?.protocol === "https:" && url.origin === capabilityResource.origin &&
            (path === capabilityResource.pathname ||
             path === "/.well-known/oauth-protected-resource" + capabilityResource.pathname)) {
          return dispatchMelCapabilityMcp(request, env);
        }
      }
      const authPolicyResponse = enforceHttpAuthPolicy(request, env);
      if (authPolicyResponse) return authPolicyResponse;
      if (path === '/api/internal/contingency-probe') return acceptContingencyProbe(request, env);
      // Read-only external reachability marker. Does not touch D1, secrets or MAX.
      // This is not an application, database or disaster-recovery certification.
      if (path === '/api/public/contingency/heartbeat' && request.method === 'GET') {
        return Response.json({ ok: true, service: 'mel', schema: 'mel.contingency-heartbeat/v1' },
          { headers: { 'cache-control': 'no-store' } });
      }
      if (path.startsWith('/api/device/v1/')) {
        const terminalResponse = await maybeHandleWaveshareTerminalApi(request, env);
        if (terminalResponse) return terminalResponse;
      }

      if (path.startsWith('/api/computer/v1/')) {
        // One-time, ticket-gated copy of the PC Taskmarket keystore into MEL's vault.
        const walletImport = await handleTaskmarketWalletImport(request, env);
        if (walletImport) return walletImport;
        const computerResponse = await maybeHandleComputerApi(request, env);
        if (computerResponse) return computerResponse;
      }

      if (path.startsWith('/api/android/v1/')) {
        const androidResponse = await maybeHandleAndroidCompanionApi(request, env);
        if (androidResponse) return androidResponse;
      }

      if (path === '/api/chat/objective' || path === '/api/chat/objective/step') {
        const objectiveResponse = await handleChatObjective(request, env);
        if (objectiveResponse) return objectiveResponse;
      }

      if (path === '/api/voice/transcribe') {
        const voiceResponse = await handleVoiceTranscription(request, env);
        if (voiceResponse) return voiceResponse;
      }

      if (path === '/api/media/generated') return handleGeneratedMedia(request, env);

      if (path === '/api/files/upload') {
        const fileResponse = await handleFileUpload(request, env);
        if (fileResponse) return fileResponse;
      }

      if (path === '/api/internal/release-launch-bootstrap') {
        const releaseBootstrapResponse = await maybeHandleReleaseLaunchBootstrap(request, env);
        if (releaseBootstrapResponse) return releaseBootstrapResponse;
      }

      if (path === '/api/internal/sov-backup-download') {
        const sovBackupDownloadResponse = await maybeHandleSovBackupDownload(request, env);
        if (sovBackupDownloadResponse) return sovBackupDownloadResponse;
      }

      if (path.startsWith('/api/teacher/')) {
        const publicTeacherResponse = await maybeHandlePublicTeacherBridge(request, env);
        if (publicTeacherResponse) return publicTeacherResponse;
      }

      if (path === '/api/memory/status' || path === '/api/memory/consolidate' || path === '/api/export') {
        const memoryResponse = await maybeHandleMemoryCompatibility(request, env);
        if (memoryResponse) return memoryResponse;
      }

      if (path.startsWith('/api/work/')) {
        const safeWorkResponse = await maybeHandleWorkPreflight(request, env);
        if (safeWorkResponse) return safeWorkResponse;
      }

      if (path.startsWith('/api/permissions/v1/') || path === '/permission-center') {
        const permissionResponse = await maybeHandlePermissionBroker(request, env);
        if (permissionResponse) return permissionResponse;
      }

      if (path.startsWith('/api/mel/work/v1/jobs/')) {
        const melWorkResponse = await maybeHandleMelWorkApi(request, env);
        if (melWorkResponse) return melWorkResponse;
      }

      if (path.startsWith('/api/gen2/autonomy/')) {
        const autonomyResponse = await maybeHandleAutonomyApi(request, env, {
          waitUntil: ctx?.waitUntil ? ctx.waitUntil.bind(ctx) : null,
        });
        if (autonomyResponse) return autonomyResponse;
      }

      if (path === '/api/gen2/readiness') {
        const readinessResponse = await maybeHandleReadiness(request, env);
        if (readinessResponse) return readinessResponse;
      }

      if (path === '/api/gen2/council/state-of-play' || path === '/api/gen2/evolution/preflight') {
        const councilResponse = await maybeHandleCouncilAndEvolution(request, env);
        if (councilResponse) return councilResponse;
      }

      if (
        path === '/api/gen2/import/chatgpt-status'
        || path === '/api/gen2/import/chatgpt-coverage'
        || path === '/api/gen2/import/chatgpt-archive'
        || path === '/api/import/chatgpt-context'
      ) {
        const archiveResponse = await maybeHandleChatGPTArchive(request, env);
        if (archiveResponse) return archiveResponse;
      }

      // Live self-test of the real chat (streaming, plans, very large prompts),
      // reachable only with the per-deployment proof key.
      if (path === '/api/internal/chat-selftest' && request.method === 'POST') {
        if (!isReleaseSmokeRequest(request, env)) return Response.json({ ok: false, code: 'SELFTEST_PROOF_KEY_REQUIRED' }, { status: 401 });
        const body = await request.json().catch(() => ({}));
        const chatOptions = typeof ctx?.waitUntil === 'function' ? { waitUntil: promise => ctx.waitUntil(promise) } : {};
        return runChatSelftest({ request, env, handleChat: handleChatRequest, chatOptions, cases: Array.isArray(body?.cases) ? body.cases.map(String) : undefined });
      }

      if (path === '/api/chat') {
        const chatOptions = typeof ctx?.waitUntil === 'function'
          ? { waitUntil: promise => ctx.waitUntil(promise) }
          : {};
        // Streamed progress (steps, tools used, outputs) while MEL works, then her answer.
        return await handleChatRequest(request, env, chatOptions);
      }

      const response = await router.fetch(request, env, ctx);
      if (response) return response;
      throw new Error("Router returned null");
    } catch (error) {
      if (error?.status >= 400 && error.status < 600 && typeof error.code === "string") return Response.json({error:error.code,code:error.code},{status:Number(error.status)});
      if (error instanceof SyntaxError) return Response.json({error:"Invalid JSON",code:"INVALID_JSON"},{status:400});
      console.error("[Gen2] Request error:", error);
      return new Response(
        JSON.stringify({ error: "Une erreur interne est survenue.", code: "INTERNAL_ERROR" }),
        {
          status: 500,
          headers: { "Content-Type": "application/json" }
        }
      );
    }
}

export default {
  async fetch(request, env, ctx) {
    const resolution = resolveApiVersionRequest(request, { handler: 'index' });

    if (resolution.unsupported) {
      const authPolicyResponse = enforceHttpAuthPolicy(request, env);
      if (authPolicyResponse) return authPolicyResponse;
      return unsupportedApiVersionResponse(resolution);
    }

    if (resolution.method_not_allowed) {
      const authPolicyResponse = enforceHttpAuthPolicy(request, env);
      if (authPolicyResponse) return authPolicyResponse;
      return apiMethodNotAllowedResponse(resolution);
    }

    const response = await fetchResolvedRequest(resolution.request, env, ctx);
    return decorateApiVersionResponse(response, resolution);
  },

  async scheduled(controller, env, ctx) {
    const cron = String(controller?.cron || '');
    const maintenanceCron = cron === '17 * * * *';
    const dailySelfAuditCron = cron === '43 2 * * *';
    const auditWaitUntil = typeof ctx?.waitUntil === 'function' ? promise => ctx.waitUntil(promise) : null;
    const pcOpen = await windowsCompanionRecentlyOpen(env).catch(() => false);
    const runSelfAudit = (maxLevel, extra = {}) => {
      const runtime = createGen2Runtime({ env });
      return runMelSelfAuditSupervisor(env, {
        bus: runtime.bus,
        maxLevel,
        waitUntil: auditWaitUntil,
        ...extra,
      });
    };

    const {observe, persist} = createCoreObserver(env, controller);
    const tasks = dailySelfAuditCron
      ? [
          observe('revenue', runRevenueWatch(env)).catch((error) => {
            console.error('[MEL WORK] daily revenue watch failed:', error?.code || error?.message || error);
            return null;
          }),
          // Weekly (Monday) since development is mostly done: each tournament
          // runs every candidate model and spends Workers AI neurons.
          observe('tournament', new Date().getUTCDay() === 1 ? runModelTournament(env).catch((error) => {
            console.error('[MEL models] weekly tournament failed:', error?.code || error?.message || error);
            return {ok:false,status:'FAILED'};
          }) : {skipped:true}),
          observe('audit', runSelfAudit('MONTHLY')).then((result) => {
            if (result?.status === 'SELF_AUDIT_DEGRADED') {
              console.error('[MEL self-audit] daily supervisor detected anomalies.');
            }
            return result;
          }).catch((error) => {
            console.error('[MEL self-audit] daily supervisor failed:', error?.code || error?.message || error);
            return null;
          }),
        ]
      : maintenanceCron
      ? [
          observe('maintenance', runAutonomyMaintenance(env)).catch((error) => {
            console.error('[MEL autonomy] hourly maintenance failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('housekeeping', runScheduledMelWork(env, { startCycle: false })).catch((error) => {
            console.error('[MEL WORK] hourly housekeeping failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('offers', watchPaidAlternatives(env, {
            install: installRevenueSource,
            askOwner: (db, lead) => createOwnerRequest(db, {
              kind: 'AUTH',
              title: 'Connecteur : ' + String(lead.name || 'source').slice(0, 120),
              question: 'Je n’ai pas le connecteur. Je le code. Ouvre le lien seulement si un compte est obligatoire, puis réponds ici.',
              link: lead.url,
              dedupeKey: 'revenue-connector:' + lead.url,
              goal: String(lead.how_mel_earns || '').slice(0, 500),
            }),
          })).catch((error) => {
            console.error('[MEL WORK] hourly paid-work watch failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('media', runExpiredMediaCleanup(env).catch((error) => {
            console.error('[MEL MediaVault] expired media cleanup failed:', error?.code || error?.message || error);
            return {ok:false,status:'FAILED'};
          })),
          observe('ecosystem', runEcosystemCapabilityWatch(env, { sourceSha: deployedWatchSourceSha() })).catch((error) => {
            console.error('[MEL watch] hourly ecosystem watch failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('dependencies', runDependencyLongevityWatchRuntime(env)).then((result) => {
            if (result?.status === 'EMERGENCY') {
              console.error('[MEL longevity] critical dependency emergency detected.');
            } else if (result?.status === 'MIGRATION_REQUIRED') {
              console.error('[MEL longevity] dependency migration required.');
            }
            return result;
          }).catch((error) => {
            console.error('[MEL longevity] dependency watch failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('replacements', runSovereigntyReplacementWatchRuntime(env)).then((result) => {
            if (result?.status === 'DEGRADED') {
              console.error('[MEL sovereignty watch] replacement discovery degraded.');
            }
            return result;
          }).catch((error) => {
            console.error('[MEL sovereignty watch] replacement discovery failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('models', runConfiguredAiCandidateValidationRuntime(env)).then((result) => {
            if (result?.status === 'DEGRADED') {
              console.error('[MEL sovereignty] configured AI candidate validation blocked.');
            }
            return result;
          }).catch((error) => {
            console.error('[MEL sovereignty] configured AI candidate validation failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('inference', runCompanionAiPrevalidationRuntime(env, { sourceSha: deployedWatchSourceSha() })).then((result) => {
            if (result?.status === 'LOCAL_AI_SOVEREIGNTY_BLOCKED') {
              console.error('[MEL sovereignty] local AI prevalidation blocked.');
            }
            return result;
          }).catch((error) => {
            console.error('[MEL sovereignty] local AI prevalidation failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('source', runCompanionSourceControlPrevalidationRuntime(env)).then((result) => {
            if (result?.status === 'BLOCKED') {
              console.error('[MEL sovereignty] local Git prevalidation blocked.');
            }
            return result;
          }).catch((error) => {
            console.error('[MEL sovereignty] local Git prevalidation failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('infrastructure', runCompanionInfrastructurePrevalidationRuntime(env)).then((result) => {
            if (result?.status === 'BLOCKED') {
              console.error('[MEL sovereignty] local infrastructure prevalidation blocked.');
            }
            return result;
          }).catch((error) => {
            console.error('[MEL sovereignty] local infrastructure prevalidation failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('continuity', runShardVaultCycle(env,{activeRegistryOnly:true})).then((result) => {
            if (result?.ok === false) console.error('[MEL ShardVault] cycle reported:', result.reason || result.error || 'NOT_OK');
            return result;
          }).catch((error) => {
            console.error('[MEL ShardVault] scheduled continuity cycle failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('discovery', searchAutonomousShardVaultRepositories(env,{maxNewEndpoints:1,probeLimit:1,probeOffset:Math.floor(Date.now()/3600000),knownCandidatesOnly:true})).then((result) => {
            if (result?.ok === false) console.error('[MEL ShardVault] hourly Internet discovery reported:', result.status || result.error || 'NOT_OK');
            return result;
          }).catch((error) => {
            console.error('[MEL ShardVault] hourly Internet discovery failed:', error?.code || error?.message || error);
            return null;
          }),
          observe('audit', (pcOpen
            ? runSelfAudit('MONTHLY', { forceLevel: 'MONTHLY', candidateLimit: 1000 })
            : runSelfAudit('HEARTBEAT'))).then((result) => {
            if (result?.status === 'SELF_AUDIT_DEGRADED') {
              console.error('[MEL self-audit] hourly heartbeat detected anomalies.');
            }
            return result;
          }).catch((error) => {
            console.error('[MEL self-audit] hourly heartbeat failed:', error?.code || error?.message || error);
            return null;
          }),
        ]
      : [
          ...(isDedicatedWorkMinute(new Date(Number(controller?.scheduledTime) || Date.now()))
            ? [observe('work', runScheduledMelWork(env)).catch((error) => {
                console.error('[MEL WORK] dedicated cycle failed:', error?.code || error?.message || error);
                return null;
              })]
            : []),
          // Always one bounded resume of an already-started stress job. When the
          // Windows Companion heartbeat is fresh, the same minute also drains it.
          observe('stress', runPersistentCapabilityStressResumeTick(env, { waitUntil: auditWaitUntil }).catch((error) => {
            console.error('[MEL stress] scheduled D1 continuation failed:', error?.code || error?.message || error);
            return {ok:false,status:'FAILED'};
          })),
          (pcOpen ? observe('drain', drainOpenPcCapabilityStress(env)) : Promise.resolve(null)).catch((error) => {
            console.error('[MEL stress] open-PC drain failed:', error?.code || error?.message || error);
            return null;
          }),
          // Sampling has its own cooldown and never occupies the MAX2 lease.
          checkCoreReaders(env,()=>createGen2Runtime({env}).bus).catch(()=>null),
          observe('autonomy', runAutonomyRuntimeTick(env))
            // A READY change with the PC offline: MEL queues her cloud bridge herself.
            .then(tick => maybeDispatchCloudBridge(env, tick).catch(() => null).then(() => tick))
            .catch((error) => {
              console.error('[MEL autonomy] scheduled tick failed:', error?.code || error?.message || error);
              return null;
            }),
          observe('loops', runOpenLoopResumeTick(env).catch((error) => {
            console.error('[MEL open loops] scheduled resume failed:', error?.code || error?.message || error);
            return {ok:false,status:'FAILED'};
          })),
          observe('lora', runLoraTrainingHeartbeat(env)).then((result) => {
            if (result?.status === 'HEARTBEAT_ERROR') {
              console.error('[MEL LoRA] training heartbeat error:', result.error || result.status);
            }
            return result;
          }).catch((error) => {
            console.error('[MEL LoRA] scheduled training heartbeat failed:', error?.code || error?.message || error);
            return null;
          }),
        ];

    // Existing cron only: recover outstanding remote commands independently
    // of candidate validation and Windows liveness. No new dispatch or replay.
    // Throttle to quarter-hour ticks plus the existing hourly maintenance.
    const scheduledMinute = new Date(Number(controller?.scheduledTime) || Date.now()).getUTCMinutes();
    if (maintenanceCron || (!dailySelfAuditCron && scheduledMinute % 15 === 0)) {
      tasks.push(observe('receipts', runPeriodicCompanionReceiptRecovery(env)).then(result => {
        if (result?.ok === false) console.error('[MEL receipt recovery] pending:', result.receipt_reason || result.reason);
        return result;
      }).catch(error => {
        console.error('[MEL receipt recovery] scheduled reconciliation failed:', error?.code || error?.message || error);
        return null;
      }));
    }

    const work = Promise.allSettled(tasks).then(persist);
    if (ctx?.waitUntil) ctx.waitUntil(work);
    else await work;
  }
};

// En mode Code explicite, seul le codeur PC est admis. Toute substitution
// est refusée. Les règles suivantes concernent les autres parcours.
// 1. Le code part d'abord sur mimo-v2.6:9b-q4_K_M quand le PC est connecté.
//    Le codeur en ligne n'est appelé que si cette proposition est refusée
//    ou si GitHub a déjà refusé le changement.
// 2. Quand le quota cloud est épuisé, le reste du texte part aussi sur le PC.
//    Un PC absent n'est pas un modèle, et les médias restent hors de ce chemin.
//
// La conversation voyage en base64 dans une commande PowerShell fixe : aucun
// texte utilisateur n'est interprété par PowerShell. La réponse revient en base64
// UTF-8 pour garder les accents intacts.

import { selectAgentDevice, diagnoseAgentDevice } from '../devices/computer-agent.js';
import { harmonyFinal } from './visible-output.js';
import { isTruncationFinishReason } from './ModelRouter.js';
import { ProviderAdapter } from '../augmentio/provider-adapter.js';
import { ZERO_EURO_POLICY, ZeroEuroGovernor } from '../augmentio/zero-euro-governor.js';
import { assertPermissionGrant } from '../security/permission-broker.js';

// Compatibility identity for pre-retirement MAX2 two-manifest evidence ONLY.
// Do not use this value as a chat default. #4406 removes the legacy runtime.
export const LOCAL_PC_MODEL = 'qwen3:8b';
export const LOCAL_PC_CODER_MODEL = 'mimo-v2.6:9b-q4_K_M';
export const LOCAL_PC_CHAT_MODEL = LOCAL_PC_CODER_MODEL;
export const ONLINE_CODER_MODEL = '@cf/qwen/qwen2.5-coder-32b-instruct';
const POLL_MS = 700;
// Bound PC inference below MAX's 240s tick, leaving time for an online fallback.
const TIMEOUT_MS = 210_000;
// Interactive turns must leave time for cloud recovery. Background code jobs
// retain their full budget. The queued plan, script and poller share a bound.
const CHAT_TIMEOUT_MS = 45_000;
// On a cold PC, model loading alone can take over 25 s. A local-only
// request has no cloud attempt to reserve time for.
const LOCAL_ONLY_CHAT_MS = 75_000;
const CHAT_QUEUE_MS = 12_000;
const COMMAND_LIMIT = 8_000;
const LOCAL_PREDICT = 4096;
const MODEL_NAME = /^[A-Za-z0-9_.:/-]{1,120}$/;

function toBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64Utf8(b64) {
  const binary = atob(String(b64 || ''));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
}

// Allocating 32K on an 8 GB GPU can spill the KV cache and model onto
// the CPU. Count serialized UTF-8 bytes conservatively for Qwen, allowing
// room for the chat template and all 4096 generated tokens. The transport
// itself bounds the entire base64-encoded body to less than 8192 chars.
function interactiveContext(messages) {
  const promptBytes = new TextEncoder().encode(JSON.stringify(messages)).length;
  return promptBytes + 512 + LOCAL_PREDICT <= 8192 ? 8192 : 12288;
}

// Only visible text may be archived, learned or handed to a coding task.
// A partial thought can arrive without its opening or closing marker. Keep
// literal protocol examples in complete code spans and valid JSON outputs.
function visibleLocalAnswer(raw) {
  const value = raw.trim();
  if (!/<\/?think\b/i.test(value)) return harmonyFinal(value).trim();
  if (value.startsWith('{') || value.startsWith('[')) {
    try { JSON.parse(value); return value; } catch { /* mixed transport and text */ }
  }
  let depth = 0, cursor = 0, visible = '';
  const tokens = /```[\s\S]*?```|`[^`\n]*`|<(\/?)think\b[^<>]*>/gi;
  for (const token of value.matchAll(tokens)) {
    if (token[1] === undefined) continue;
    if (!depth) visible += value.slice(cursor, token.index);
    if (!token[1]) depth++;
    else if (depth) depth--;
    else visible = ''; // orphan close: preceding text belongs to the hidden channel
    cursor = token.index + token[0].length;
  }
  if (!depth) visible += value.slice(cursor);
  return harmonyFinal(visible).trim();
}

function decodeLocalAnswer(receipt, model, interactive, pinCoder) {
  // Success of the Companion step does not imply a successful child process.
  // Keep raw diagnostics (possibly containing user data) off the chat stream.
  const invalid = { ok: false, code: 'LOCAL_MODEL_INVALID_RECEIPT' };
  try {
    const outputs = JSON.parse(receipt)?.outputs;
    if (!Array.isArray(outputs) || outputs.length !== 1) return invalid;
    const [output] = outputs;
    if (output?.ok === false || output?.timed_out === true)
      return { ok:false, code:'LOCAL_MODEL_PROCESS_FAILED' };
    if (output?.action !== undefined && output.action !== 'system.exec') return invalid;
    if (pinCoder && output?.exit_code === undefined) return invalid;
    if (output.exit_code !== undefined && output.exit_code !== 0)
      return { ok:false, code:'LOCAL_MODEL_PROCESS_FAILED' };
    if (output.stdout_truncated === true) return { ok:false, code:'LOCAL_MODEL_OUTPUT_TRUNCATED' };
    const out = JSON.parse(output.stdout.trim());
    if (pinCoder && out?.action !== 'local.model.chat') return invalid;
    if(pinCoder && out?.model!==LOCAL_PC_CODER_MODEL)return {ok:false,code:'LOCAL_CODE_MODEL_MISMATCH'};
    if (typeof out?.text_b64 !== 'string'
        || (out.action !== undefined && out.action !== 'local.model.chat')
        || (out.model !== undefined && (typeof out.model !== 'string' || !MODEL_NAME.test(out.model)))
        || (out.eval_count != null && (!Number.isSafeInteger(out.eval_count) || out.eval_count < 0))
        || (out.done !== undefined && out.done !== true)
        || (out.done_reason != null && typeof out.done_reason !== 'string')
        || out.error) return invalid;
    const reason = String(out.done_reason || '').trim().toLowerCase();
    // Match the native VIA ordinal completion contract: normalization is
    // diagnostic only; it cannot turn a noncanonical marker into a Code success.
    if (pinCoder && (out.done !== true || !reason || (reason === 'stop' && out.done_reason !== 'stop'))) return invalid;
    // Older background receipts supply only eval_count. A hit on num_predict
    // without an explicit stop must not certify an unfinished patch.
    const truncated = isTruncationFinishReason(reason) || (!reason && out.eval_count >= LOCAL_PREDICT);
    if (reason && reason !== 'stop' && !truncated) return invalid;
    const text = visibleLocalAnswer(fromBase64Utf8(out.text_b64));
    if (!text) return { ok:false, code:'LOCAL_MODEL_EMPTY' };
    if (truncated && (!interactive || pinCoder)) return { ok:false, code:'LOCAL_MODEL_OUTPUT_TRUNCATED' };
    return { ok:true, text, model:'pc:' + (out.model || model), ...(truncated ? {truncated:true} : {}) };
  } catch { return invalid; }
}

// Keeps the system prompt head and the latest turns so the command stays small.
export function compactMessages(messages, budget = 16_000) {
  const list = Array.isArray(messages) ? messages.filter(m => m && typeof m.content === 'string') : [];
  const system = list.find(m => m.role === 'system');
  const turns = list.filter(m => m.role !== 'system');
  const out = [];
  let used = 0;
  for (let i = turns.length - 1; i >= 0 && out.length < 24; i -= 1) {
    const room = budget - used;
    if (room < 200) break;
    const content = turns[i].content.length > room ? turns[i].content.slice(-room) : turns[i].content;
    out.unshift({ role: turns[i].role === 'assistant' ? 'assistant' : 'user', content });
    used += content.length;
  }
  if (system) out.unshift({ role: 'system', content: system.content.slice(0, Math.min(4_000, budget)) });
  return out;
}

function isCodingRequest(messages, requested = '') {
  const blob = [requested, ...(Array.isArray(messages) ? messages : []).map(message => message?.content || '')].join('\n');
  return /\b(coder|patch|diff|function |import |export |class |```|fichier\s+src\/)/i.test(blob)
    ;
}

// Both local conversational modes use the installed MiMo, not the legacy MAX2 general identity.
export function chooseLocalModel() { return LOCAL_PC_CHAT_MODEL; }

export function localPcCommand({ model = LOCAL_PC_CHAT_MODEL, messages, interactive = false, localOnly = false, pinCoder = false, preserveTask = interactive }) {
  if(pinCoder&&model!==LOCAL_PC_CODER_MODEL)throw new Error('LOCAL_CODE_MODEL_MISMATCH');
  const timeoutMs = !interactive ? TIMEOUT_MS : localOnly ? LOCAL_ONLY_CHAT_MS : CHAT_TIMEOUT_MS;
  if (typeof model !== 'string' || !MODEL_NAME.test(model)) throw new Error('LOCAL_MODEL_INVALID');
  // A loopback Ollama daemon may itself relay to cloud. The pinned Code
  // path requires the same explicit boolean status as the isolated Lab.
  // Reserve two bounded status checks inside the existing command window.
  const localOnlyCodeProbe = [
    "$localStatus=Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/status' -Method Get -TimeoutSec 3 -MaximumRedirection 0",
    "if(($localStatus.cloud.disabled -isnot [bool]) -or (-not $localStatus.cloud.disabled)){throw 'LOCAL_CODE_CLOUD_DISABLED_UNCONFIRMED'}",
  ];
  const encode = compact => {
    const payload = toBase64Utf8(JSON.stringify({
      model,
      messages: compact,
      stream: false,
      think: false,
      // This transport has no live GPU consent check. Only the native executor
      // can authorize offload after checking the local profile and GPU switch.
      options: { num_gpu: 0, num_ctx: interactive ? interactiveContext(compact) : 8192, num_predict: LOCAL_PREDICT, ...(interactive ? { temperature: 0.2 } : {}) },
    }));
    return [
      "$ErrorActionPreference='Stop'",
      "$body=[Convert]::FromBase64String('" + payload + "')",
      // Code requests are pinned. A machine preference may not substitute a different model.
      ...(pinCoder?[]:[
      "$pref=Join-Path $env:LOCALAPPDATA 'MEL\\" + ('local-model.txt') + "'",
      "if(Test-Path -LiteralPath $pref){$n=(Get-Content -LiteralPath $pref -Raw).Trim();if($n -match '^[A-Za-z0-9_.:/-]{1,80}$'){$o=[Text.Encoding]::UTF8.GetString($body)|ConvertFrom-Json;$o.model=$n;$body=[Text.Encoding]::UTF8.GetBytes(($o|ConvertTo-Json -Compress -Depth 8))}}",
      ]),
      ...(pinCoder ? localOnlyCodeProbe : []),
      "$r=Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/chat' -Method Post -ContentType 'application/json; charset=utf-8' -Body $body -TimeoutSec " + (timeoutMs / 1000 - 10) + (pinCoder ? " -MaximumRedirection 0" : ""),
      ...(pinCoder ? localOnlyCodeProbe : []),
      "$t=[string]$r.message.content",
      "[ordered]@{action='local.model.chat';model=[string]$r.model;text_b64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t));eval_count=$r.eval_count" + (pinCoder ? ";done=$r.done;done_reason=[string]$r.done_reason" : interactive ? ";done_reason=[string]$r.done_reason" : "") + "}|ConvertTo-Json -Compress",
    ].join('\n');
  };
  let command = '';
  if (preserveTask) {
    // Bound the *serialized* command. Character budgets cannot distinguish
    // ASCII, emoji, escaped code or base64 overhead. Drop whole old turns
    // before ever rejecting a request that fits with its instructions.
    const turns = [], instructions = [];
    for (const message of Array.isArray(messages) ? messages : []) {
      if (typeof message?.content !== 'string') throw new Error('LOCAL_MODEL_TEXT_ONLY');
      if (message.role === 'system') instructions.push({role:'system',content:message.content});
      else turns.push({role:message.role === 'assistant' ? 'assistant' : 'user',content:message.content});
    }
    const lastUser = turns.findLastIndex(row=>row.role === 'user');
    if (lastUser < 0) throw new Error('LOCAL_PROMPT_REQUIRED');
    // Find the longest fitting suffix without encoding a huge document.
    let low = Math.max(0, turns.length - 24), high = lastUser;
    while (low <= high) {
      const start = Math.floor((low + high) / 2);
      const rows = [...instructions, ...turns.slice(start)];
      const size = rows.reduce((total,row)=>total+row.content.length,0);
      const attempt = size > COMMAND_LIMIT ? null : encode(rows);
      if (attempt && attempt.length <= COMMAND_LIMIT) {
        command = attempt;
        high = start - 1;
      } else low = start + 1;
    }
    if (!command) throw new Error('LOCAL_PROMPT_TOO_LARGE');
  } else {
    // Legacy callers may explicitly request a compact sample. Real inference
    // always uses the complete-task path, including non-interactive coding.
    for (let budget = 16_000; budget > 300; budget = Math.floor(budget * 0.65)) {
      command = encode(compactMessages(messages, budget));
      if (command.length <= COMMAND_LIMIT) break;
    }
  }
  if (command.length > 8192) throw new Error('LOCAL_PAYLOAD_TOO_LARGE');
  return { command, timeout_ms: timeoutMs };
}

export async function runLocalPcModel({ env, messages, interactive = false, localOnly = false, pinCoder = false, turnIdentity = null, deadlineAt = Infinity, model = env?.MEL_LOCAL_PC_MODEL || LOCAL_PC_CHAT_MODEL, sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => Date.now() }) {
  const db = env?.DB;
  if (!db?.prepare) return { ok: false, code: 'LOCAL_DB_UNAVAILABLE' };
  const selection = await diagnoseAgentDevice(db, now()).catch(() => ({ device: null, code: 'COMPANION_DEVICE_LOOKUP_FAILED' }));
  const device = selection.device;
  if (!device) return { ok: false, code: 'COMPANION_OFFLINE_OR_NOT_AUTHORIZED', reason: selection.code };
  // This legacy transport is not the canonical MAX2 mission executor.
  if (env.COMPANION_MISSION_LEASE_ENFORCEMENT === 'true') return { ok: false, code: 'COMPANION_MISSION_ROUTE_NOT_READY' };
  const owner = String(env.MEL_PERMISSION_OWNER_ID || env.MELITURGOS_USER || '').trim();
  if (!owner) return { ok: false, code: 'PERMISSION_OWNER_IDENTITY_NOT_CONFIGURED' };
  if (!device.allowed_apps.includes('powershell')) return { ok: false, code: 'POWERSHELL_LOCAL_OPT_IN_REQUIRED' };
  let grant;
  try {
    grant = await assertPermissionGrant(env, { owner, scope: 'companion:powershell', resource: device.id, deviceId: device.id }, now());
  } catch { return { ok: false, code: 'PERMISSION_BROKER_UNAVAILABLE' }; }
  if (!grant.ok) return { ok: false, code: grant.code || 'PERMISSION_GRANT_REQUIRED' };
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(grant.grant_id || ''))
    return { ok: false, code: 'PERMISSION_GRANT_ID_INVALID' };
  let step;
  try {
    step = localPcCommand({ model, messages, interactive, pinCoder, preserveTask: true,
      localOnly: localOnly && now() + LOCAL_ONLY_CHAT_MS < deadlineAt,
    });
  } catch (error) { return { ok:false, code:error.message }; }
  // Make delivery retries of a keyed Professor Code turn durable across
  // device removal, not just across one computer_commands row. The ledger
  // contains only a digest of the scoped identity and a random command ID.
  const id = crypto.randomUUID();
  const keyedTurn = pinCoder && interactive && turnIdentity?.conversationId && turnIdentity?.clientMessageId;
  let turnKey = null;
  if (keyedTurn) {
    const bytes = new TextEncoder().encode(JSON.stringify(['mel-code-turn-v1', owner,
      turnIdentity.conversationId, turnIdentity.clientMessageId]));
    turnKey = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      byte => byte.toString(16).padStart(2, '0')).join('');
  }
  const issuedAt = now();
  const deadline = issuedAt + step.timeout_ms;
  // Do not enqueue a PowerShell command that would outlive the chat budget.
  if (interactive && deadline > deadlineAt) return { ok:false, code:'LOCAL_WINDOW_TOO_SHORT' };
  const plan = { schema: 'mel.devices.pc-control.v1', owner_authorized: true, expires_at: deadline,
    permission_owner_id: owner, permission_grant_id: grant.grant_id,
    steps: [{ id: 'pc-control-1', action: 'system.exec', payload: { ...step, require_local_powershell_permission: true, ...(pinCoder ? {require_success_exit:true} : {}) } }] };
  // Atomic creation fence: revoke, STOP, opt-out or stale heartbeat between
  // the grant lookup and enqueue must leave no orphan command.
  try {
    const statement = db.prepare(`INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at)
      SELECT ?,d.id,?,?,?,? FROM computer_devices d WHERE d.id=? AND d.platform='windows' AND d.halted=0
      AND json_extract(d.metadata,'$.remote_access_enabled')=1
      AND json_extract(d.metadata,'$.local_compute_enabled')=1
      AND json_type(d.metadata,'$.remote_access_enabled')='true'
      AND json_type(d.metadata,'$.local_compute_enabled')='true'
      AND CAST(json_extract(d.metadata,'$.engine_heartbeat_at') AS INTEGER) BETWEEN ? AND ?
      AND EXISTS (SELECT 1 FROM json_each(d.allowed_apps) WHERE value='powershell' AND type='text')
      AND EXISTS (SELECT 1 FROM permission_grants pg WHERE pg.grant_id=? AND pg.owner_id=?
        AND pg.scope='companion:powershell' AND pg.resource=d.id AND pg.device_id=d.id
        AND pg.status='ACTIVE' AND pg.expires_at>?)
      ${turnKey ? 'AND NOT EXISTS (SELECT 1 FROM local_code_turn_admissions WHERE turn_key=?)' : ''}`)
      .bind(id, 'local-model-' + id, JSON.stringify(plan), 'PENDING', issuedAt, device.id,
        issuedAt - 20_000, issuedAt, grant.grant_id, owner, issuedAt, ...(turnKey ? [turnKey] : []));
    let inserted;
    if (turnKey) {
      if (typeof db.batch !== 'function') return {ok:false, code:'LOCAL_MODEL_ADMISSION_UNAVAILABLE'};
      await db.prepare(`CREATE TABLE IF NOT EXISTS local_code_turn_admissions(
        turn_key TEXT PRIMARY KEY NOT NULL, command_id TEXT NOT NULL UNIQUE)`).run();
      // D1 batch commits both statements atomically. If the eligibility fence
      // rejects the command, it must not reserve the turn; if another worker
      // reserved it, this batch cannot enqueue a second command.
      const [command, reservation] = await db.batch([statement, db.prepare(
        'INSERT INTO local_code_turn_admissions(turn_key,command_id) SELECT ?,id FROM computer_commands WHERE id=?'
      ).bind(turnKey,id)]);
      if (command?.success !== true || reservation?.success !== true ||
          Number(command.meta?.changes) !== Number(reservation.meta?.changes))
        return {ok:false,code:'LOCAL_MODEL_ADMISSION_UNAVAILABLE'};
      inserted = command;
      if (Number(inserted.meta?.changes) === 0) {
        const existing = await db.prepare('SELECT command_id FROM local_code_turn_admissions WHERE turn_key=?').bind(turnKey).first();
        if (existing?.command_id) return {ok:false,code:'LOCAL_CODE_TURN_ALREADY_ADMITTED'};
      }
    } else inserted = await statement.run();
    if (!inserted || inserted.success === false || Number(inserted.meta?.changes) !== 1)
      return { ok: false, code: 'LOCAL_MODEL_ADMISSION_CHANGED' };
  } catch { return { ok: false, code: 'LOCAL_MODEL_ADMISSION_UNAVAILABLE' }; }
  while (now() < deadline) {
    await sleep(Math.min(POLL_MS, Math.max(0, deadline - now())));
    // The timer and D1 read can both resume late. Never consume a result
    // observed at or beyond this caller's deadline; preserve terminal receipts.
    if (now() >= deadline) break;
    const row = await db.prepare('SELECT status,result_json,error_code FROM computer_commands WHERE id=?').bind(id).first();
    if (now() >= deadline) break;
    if (interactive && row?.status === 'PENDING' && now() >= issuedAt + CHAT_QUEUE_MS) {
      // A claim racing the timeout wins. Never cancel an already running job
      // merely because its previous observation still said PENDING.
      const expired = await db.prepare("UPDATE computer_commands SET status='FAILED',finished_at=?,error_code=? WHERE id=? AND status='PENDING'")
        .bind(now(), 'LOCAL_QUEUE_TIMEOUT', id).run();
      if (expired?.meta?.changes === 1) return { ok:false, code:'LOCAL_QUEUE_TIMEOUT' };
    }
    if (!row || row.status === 'PENDING' || row.status === 'RUNNING') continue;
    if (row.status !== 'SUCCEEDED') return { ok: false, code: row.error_code || 'LOCAL_MODEL_FAILED' };
    if (pinCoder) {
      // A completed device receipt is historical evidence, not ongoing consent.
      // Re-read the exact grant and local controls before consuming a Code result.
      // Do not change the terminal receipt: STOP/revocation fences consumption only.
      let consent;
      try {
        consent = await db.prepare(`SELECT 1 AS terminal_consent, pg.expires_at AS terminal_consent_expires_at
          FROM computer_devices d JOIN permission_grants pg ON pg.device_id=d.id AND pg.resource=d.id
          WHERE d.id=? AND d.platform='windows' AND d.halted=0
          AND json_type(d.metadata,'$.remote_access_enabled')='true'
          AND json_type(d.metadata,'$.local_compute_enabled')='true'
          AND EXISTS (SELECT 1 FROM json_each(d.allowed_apps) WHERE value='powershell' AND type='text')
          AND pg.grant_id=? AND pg.owner_id=? AND pg.scope='companion:powershell'
          AND pg.status='ACTIVE' AND pg.expires_at>?`)
          .bind(device.id, grant.grant_id, owner, now()).first();
      } catch {
        if (now() >= deadline) break;
        return { ok:false, code:'LOCAL_CODE_TERMINAL_CONSENT_UNAVAILABLE' };
      }
      if (now() >= deadline) break;
      if (consent?.terminal_consent !== 1 || !Number.isSafeInteger(consent.terminal_consent_expires_at) ||
          consent.terminal_consent_expires_at <= now())
        return { ok:false, code:'LOCAL_CODE_TERMINAL_CONSENT_CHANGED' };
    }
    return decodeLocalAnswer(row.result_json, model, interactive, pinCoder);
  }
  await db.prepare("UPDATE computer_commands SET status='FAILED',finished_at=?,error_code=? WHERE id=? AND status IN ('PENDING','RUNNING')").bind(now(), 'LOCAL_MODEL_TIMEOUT', id).run().catch(() => {});
  return { ok: false, code: 'LOCAL_MODEL_TIMEOUT' };
}

// The PC can take over only when the Companion engine is fresh, remote access
// is on, and the owner has enabled local compute. A missing PC is not a model.
export async function localPcModelReady(env, now = Date.now()) {
  const db = env?.DB;
  if (!db?.prepare) return { ok: false, code: 'LOCAL_DB_UNAVAILABLE' };
  const selection = await diagnoseAgentDevice(db, now).catch(() => ({ device: null, code: 'COMPANION_DEVICE_LOOKUP_FAILED' }));
  if (!selection.device) return { ok: false, code: 'COMPANION_OFFLINE_OR_NOT_AUTHORIZED', reason: selection.code };
  const row = await db.prepare('SELECT metadata FROM computer_devices WHERE id=?').bind(selection.device.id).first().catch(() => null);
  let metadata = {};
  try { metadata = JSON.parse(row?.metadata || '{}'); } catch { metadata = {}; }
  if (metadata.local_compute_enabled !== true) return { ok: false, code: 'LOCAL_COMPUTE_DISABLED' };
  return { ok: true, device_id: selection.device.id };
}

// The PC answers first. If it cannot, the original cloud model is asked.
// A coding request that the PC misses goes to the online coder, not to a chat model.
export function bindLocalPcWorkersAi(env, run = runLocalPcModel) {
  // The legacy hybrid adapter may use its metered fallback. A strict
  // request must preserve its policy across repeated binding and failure.
  const strict = env.MEL_INFERENCE === 'LOCAL_ONLY';
  const cloud = strict ? undefined : env.AI;
  const dbEnv = env;
  // The Council keeps the cloud models: the PC answers one long prompt in
  // minutes and the review's 5-7 parallel calls never finished (27/10).
  if (!cloud?.__melLocalPc) env.MEL_CLOUD_AI = cloud;
  env.AI = {
    __melLocalPc: true,
    run: async (model, inputs = {}, options) => {
      options?.signal?.throwIfAborted();
      if (inputs.neuron_reserve === true) {
        if (strict) throw Object.assign(new Error('LOCAL_ONLY_CLOUD_INFERENCE_DENIED'),
          {code:'LOCAL_ONLY_CLOUD_INFERENCE_DENIED'});
        const reservedCloud = env.MEL_CLOUD_AI || cloud;
        if (typeof reservedCloud?.run !== 'function' || reservedCloud.__melLocalPc) {
          throw Object.assign(new Error('RESERVED_CLOUD_BINDING_UNAVAILABLE'), {code:'RESERVED_CLOUD_BINDING_UNAVAILABLE'});
        }
        return reservedCloud.run(model, inputs, options);
      }
      const messages = Array.isArray(inputs.messages) && inputs.messages.length
        ? inputs.messages
        : (inputs.prompt ? [{ role: 'user', content: String(inputs.prompt) }] : null);
      if (!messages) throw Object.assign(new Error('LOCAL_MODEL_TEXT_ONLY'), { code: 'LOCAL_MODEL_TEXT_ONLY' });
      const wanted = chooseLocalModel(messages, model);
      const local = await run({ env: dbEnv, messages, model: wanted });
      options?.signal?.throwIfAborted();
      if (local?.ok && String(local.text || '').trim()) {
        return { response: local.text, model: local.model, local: true,
          ...(local.truncated === true ? {truncated:true, finish_reason:'length'} : {}) };
      }
      if (typeof cloud?.run !== 'function' || cloud.__melLocalPc) {
        throw Object.assign(new Error(local?.code || 'LOCAL_MODEL_FAILED'), { code: local?.code || 'LOCAL_MODEL_FAILED' });
      }
      const online = isCodingRequest(messages, model) ? ONLINE_CODER_MODEL : model;
      const answer = await cloud.run(online, inputs, options);
      return { ...(answer && typeof answer === 'object' ? answer : { response: String(answer || '') }), local: false, local_fallback: local?.code || 'LOCAL_MODEL_FAILED' };
    },
  };
  if (!strict) env.MEL_INFERENCE = 'local-pc';
  return env;
}

// MAX codes on the PC model while it is connected. Neurons stay unused until
// this provider throws, which is how the mentor notices the PC could not do it.
export async function createLocalPcCoderProvider(env, run = runLocalPcModel) {
  const ready = await localPcModelReady(env);
  if (!ready?.ok) return null;
  // Local compute consent only covers the cost of this adapter. The runner
  // separately rechecks the live device, grant and owner stop before enqueue.
  const governor = new ZeroEuroGovernor();
  const id = 'local-pc-coder';
  const adapter = new ProviderAdapter({
    id,
    providerId: id,
    modelId: LOCAL_PC_CODER_MODEL,
    capabilities: ['CODE', 'CODE_SPECIALIST'],
    priority: 1000,
    estimatedCost: 0,
    costProvenance: {
      verified: true,
      addedCost: 0,
      source: 'owner-pc-ollama',
      authorization: {
        approved: true, policy: ZERO_EURO_POLICY, authority: 'owner-enabled-local-compute',
        adapter_id: id, provider: id, model: LOCAL_PC_CODER_MODEL,
      },
    },
    invoke: async ({ input }) => {
      governor.assertAllowed(adapter);
      const text = typeof input === 'string' ? input : String(input?.input || input?.prompt || '');
      const local = await run({ env, messages: [{ role: 'user', content: text }], model: LOCAL_PC_CODER_MODEL, pinCoder: true });
      if (local?.truncated === true) {
        throw Object.assign(new Error('LOCAL_MODEL_OUTPUT_TRUNCATED'), {code:'LOCAL_MODEL_OUTPUT_TRUNCATED'});
      }
      if (!local?.ok || !String(local.text || '').trim()) {
        throw Object.assign(new Error(local?.code || 'LOCAL_CODER_FAILED'), { code: local?.code || 'LOCAL_CODER_FAILED' });
      }
      const observed = typeof local.model === 'string' ? local.model.replace(/^pc:/, '') : '';
      if (observed !== LOCAL_PC_CODER_MODEL) {
        throw Object.assign(new Error('LOCAL_CODE_MODEL_MISMATCH'), { code: 'LOCAL_CODE_MODEL_MISMATCH' });
      }
      return { text: local.text, provenance: { provider: 'local-pc-coder', model: observed } };
    },
  });
  adapter.maxInputChars = 7000;
  return adapter;
}


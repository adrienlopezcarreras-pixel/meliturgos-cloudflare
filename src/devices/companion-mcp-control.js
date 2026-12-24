import { COMPANION_OBSERVATION_HEARTBEAT_MAX_AGE_MS } from "./companion-mcp-d1-status.js";
import { isCompanionReceiptReason, isCompanionObservationBlockedQueueState } from "./companion-receipt-diagnostics.js";
import { runCompanionCommand } from "./computer-agent.js";
import { proposeSignedCompanionActionForVerifiedOwner, signalCompanionWorkReady } from "./computer-companion-api.js";
import { assessUniversalPilotage, describeUniversalPilotage } from "./companion-universal-pilotage.js";

const HEARTBEAT_MAX_AGE_MS = 20_000;
const DEVICE_ONLINE_MAX_AGE_MS = 35_000;
const PROPOSAL_WAIT_MAX_MS = 20_000;
const IDEMPOTENCY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function parseJson(value, fallback = {}) {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    if (Array.isArray(fallback)) return Array.isArray(parsed) ? parsed : fallback;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function safeText(value, max = 180) {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, max) : "";
}

function deviceIdPart(value) {
  return String(value || "").replace(/[^A-Za-z0-9_.-]/g, "_");
}

function rowToDevice(row, now = Date.now()) {
  if (!row) throw fail("COMPANION_DEVICE_NOT_FOUND");
  const metadata = parseJson(row.metadata);
  const lastSeen = Number(row.last_seen_at || 0);
  const engineSeen = Number(metadata.engine_heartbeat_at || 0);
  if (Number(row.halted) === 1) throw fail("COMPANION_OWNER_HALT_ACTIVE");
  if (String(row.platform || "").toLowerCase() !== "windows") throw fail("COMPANION_WINDOWS_REQUIRED");
  if (!lastSeen || lastSeen > now || now - lastSeen > DEVICE_ONLINE_MAX_AGE_MS) throw fail("COMPANION_DEVICE_OFFLINE");
  if (metadata.remote_access_enabled !== true) throw fail("COMPANION_REMOTE_ACCESS_DISABLED");
  if (!engineSeen || engineSeen > now || now - engineSeen > COMPANION_OBSERVATION_HEARTBEAT_MAX_AGE_MS) throw fail("COMPANION_ENGINE_OFFLINE");
  const sessionId = Number(metadata.windows_session_id);
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0 || metadata.windows_interactive !== true) {
    throw fail("COMPANION_INTERACTIVE_SESSION_UNVERIFIED");
  }
  const screen = metadata.screen && typeof metadata.screen === "object" ? metadata.screen : {};
  const width = Number(screen.width), height = Number(screen.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw fail("COMPANION_SCREEN_UNAVAILABLE");
  }
  return {
    id: String(row.id),
    name: safeText(row.name, 120),
    platform: "windows",
    capabilities: parseJson(row.capabilities, []),
    allowed_apps: parseJson(row.allowed_apps, []),
    allowed_paths: Array.isArray(metadata.allowed_paths) ? metadata.allowed_paths : [],
    windows_session_id: sessionId,
    user: safeText(metadata.user, 80),
    screen: { x: Number(screen.x) || 0, y: Number(screen.y) || 0, width, height },
    last_seen_at: lastSeen,
    engine_heartbeat_at: engineSeen,
    ui_event_history: metadata.ui_event_history,
    command_queue_diag: metadata.command_queue_diag
  };
}

async function getCompanionDevice(env, computerId = "") {
  if (!env?.DB?.prepare) throw fail("COMPANION_DATABASE_UNAVAILABLE");
  if (computerId) {
    const row = await env.DB.prepare(
      "SELECT * FROM computer_devices WHERE id=? LIMIT 1"
    ).bind(computerId).first();
    return rowToDevice(row);
  }
  const rows = await env.DB.prepare(
    "SELECT * FROM computer_devices WHERE platform='windows' ORDER BY last_seen_at DESC LIMIT 20"
  ).all();
  const candidates = Array.isArray(rows?.results) ? rows.results : [];
  let lastCode = "COMPANION_DEVICE_OFFLINE";
  for (const row of candidates) {
    try { return rowToDevice(row); } catch (error) { lastCode = error?.code || lastCode; }
  }
  throw fail(lastCode);
}

export function safeSnapshot(snapshot = {}) {
  const elements = Array.isArray(snapshot.elements) ? snapshot.elements : [];
  let sensitiveContentDetected = false;
  // UIA Name and AutomationId may carry plaintext credentials even on Text
  // controls. Inspect before truncation, including beyond the output page limit.
  const redact = value => {
    if (typeof value !== "string") return "";
    const redacted = value
      .replace(/\b(?:cfut|cfat|ghp|gho|ghu|ghs|ghr|github_pat|sk_live|sk_test|sk-proj)[_-][A-Za-z0-9_-]{8,}/gi, "[REDACTED]")
      .replace(/\bBearer[ \t]+[A-Za-z0-9._~+\/=-]{8,}/gi, "Bearer [REDACTED]")
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]")
      .replace(/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*/g, "[REDACTED]")
      .replace(/((?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password)\s*[:=]\s*["']?)[^\s"'<>;,]{8,}/gi, "$1[REDACTED]");
    if (redacted !== value) sensitiveContentDetected = true;
    return redacted;
  };
  const secretSurface = /\b(?:API Tokens?\s*\|\s*Cloudflare|Actions secrets(?=\s*[·-])|Your API Token|API token was successfully created|dash\.cloudflare\.com\/profile\/api-tokens|github\.com\/[^/\s]+\/[^/\s]+\/settings\/secrets)\b/i;
  for (const element of elements) {
    for (const value of [element?.name, element?.id, element?.value]) {
      redact(value);
      if (typeof value === "string" && secretSurface.test(value)) sensitiveContentDetected = true;
    }
    if (element?.is_password === true) sensitiveContentDetected = true;
  }
  if (secretSurface.test(String(snapshot.window_title || ""))) sensitiveContentDetected = true;
  const safeElements = elements.slice(0, 150).map((element) => {
    const type = safeText(redact(element?.type), 60);
    const name = safeText(redact(element?.name), 180);
    const automationId = safeText(redact(element?.id), 120);
    const sensitive = element?.is_password === true || /password|passcode|mot de passe|secret|token/i.test(type + " " + name + " " + automationId);
    return {
      index: Number.isInteger(element?.i) ? element.i : null,
      type,
      name,
      value: sensitive ? null : (typeof element?.value === "string"
        ? redact(element.value).replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, " ").slice(0, 500)
        : ""),
      ...(!sensitive && element?.value_truncated === true ? { value_truncated: true } : {}),
      ...(automationId && !sensitive ? { automation_id: automationId } : {}),
      x: Number.isFinite(Number(element?.x)) ? Number(element.x) : null,
      y: Number.isFinite(Number(element?.y)) ? Number(element.y) : null,
      width: Number.isFinite(Number(element?.width ?? element?.w)) ? Number(element?.width ?? element?.w) : null,
      height: Number.isFinite(Number(element?.height ?? element?.h)) ? Number(element?.height ?? element?.h) : null,
      focused: element?.focused === true,
      enabled: element?.enabled !== false
    };
  });
  const monitors = Array.isArray(snapshot.monitors) ? snapshot.monitors.slice(0, 16)
    .filter(monitor => monitor &&
      [monitor.x, monitor.y, monitor.width, monitor.height].every(Number.isSafeInteger) &&
      monitor.width > 0 && monitor.height > 0)
    .map(({ x, y, width, height, primary }) => ({ x, y, width, height, primary: primary === true })) : undefined;
  const windows = Array.isArray(snapshot.open_windows) ? snapshot.open_windows : [];
  for (const window of windows) {
    for (const value of [window?.title, window?.process]) {
      redact(value);
      if (typeof value === "string" && secretSurface.test(value)) sensitiveContentDetected = true;
    }
  }
  if (snapshot.sensitive_content_detected === true) sensitiveContentDetected = true;
  const eventEpoch = snapshot.ui_event_epoch;
  const uiEvents = snapshot.observation_surface === "express" &&
    typeof eventEpoch === "string" && /^[a-f0-9]{32}$/.test(eventEpoch) &&
    Array.isArray(snapshot.ui_events) ? snapshot.ui_events.slice(-16)
      .filter(event => Number.isSafeInteger(event?.sequence) && event.sequence > 0 &&
        ["foreground", "focus"].includes(event.kind))
      .map(({ sequence, kind }) => ({ sequence, kind })) : undefined;
  return {
    window_title: safeText(redact(snapshot.window_title), 240),
    process: safeText(redact(snapshot.process), 120),
    truncated: snapshot.truncated === true,
    elapsed_ms: Number.isFinite(Number(snapshot.elapsed_ms)) ? Number(snapshot.elapsed_ms) : null,
    ...(snapshot.open_windows_truncated === true || windows.length > 15 ? { open_windows_truncated: true } : {}),
    open_windows: windows.slice(0, 15).map((window) => ({
      process: safeText(redact(window?.process), 100),
      title: safeText(redact(window?.title), 180),
      ...(typeof window?.minimized === "boolean" ? { minimized: window.minimized } : {}),
      ...(typeof window?.maximized === "boolean" ? { maximized: window.maximized } : {}),
      ...(["x", "y", "width", "height"].every(key => Number.isSafeInteger(window?.geometry?.[key]) &&
          Math.abs(window.geometry[key]) <= 32768) && window.geometry.width > 0 && window.geometry.height > 0
        ? { geometry: { x: window.geometry.x, y: window.geometry.y, width: window.geometry.width, height: window.geometry.height } } : {}),
      ...(typeof window?.window_handle === "string" && /^[1-9][0-9]{0,18}$/.test(window.window_handle)
        ? { window_handle: window.window_handle, foreground: window.foreground === true } : {})
    })),
    ...(monitors ? { monitors } : {}),
    ...(uiEvents ? { ui_event_epoch: eventEpoch, ui_events: uiEvents } : {}),
    // UIA elements carry the native rectangle center, not its upper-left corner.
    // Window/monitor geometry uses an upper-left origin instead.
    ...(safeElements.length ? { element_coordinates: "virtual-desktop-center", geometry_coordinates: "virtual-desktop-top-left" } : {}),
    ...(!sensitiveContentDetected && typeof snapshot.input_context === "string" && /^[a-f0-9]{64}$/.test(snapshot.input_context) ? { input_context: snapshot.input_context } : {}),
    elements: safeElements,
    ...(sensitiveContentDetected ? { sensitive_content_detected: true } : {})
  };
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

async function readCommandScreenshot(env, device, commandId, captureOutput) {
  const expectedKey = `computer/screenshots/${deviceIdPart(device.id)}/${deviceIdPart(commandId)}.png`;
  if (captureOutput?.action !== "screen.capture" || captureOutput?.screenshot_key !== expectedKey) {
    throw fail("COMPANION_SCREENSHOT_RESULT_INVALID");
  }
  const row = await env.DB.prepare(
    "SELECT c.status,c.plan_json,c.result_json,d.halted,d.metadata FROM computer_commands c JOIN computer_devices d ON d.id=c.device_id WHERE c.id=? AND c.device_id=? LIMIT 1"
  ).bind(commandId, device.id).first();
  if (!row || row.status !== "SUCCEEDED") throw fail("COMPANION_SCREENSHOT_COMMAND_NOT_SUCCEEDED");
  if (Number(row.halted) === 1) throw fail("COMPANION_OWNER_HALT_ACTIVE");
  const metadata = parseJson(row.metadata);
  if (metadata.remote_access_enabled !== true) throw fail("COMPANION_REMOTE_ACCESS_REVOKED");
  const plan = parseJson(row.plan_json);
  if (plan.schema !== "mel.devices.computer-use.v1" ||
      !Array.isArray(plan.steps) ||
      !plan.steps.some((step) => step?.action === "screen.capture")) {
    throw fail("COMPANION_SCREENSHOT_PLAN_INVALID");
  }
  if (!env.MEDIA_BUCKET || typeof env.MEDIA_BUCKET.get !== "function") {
    throw fail("COMPANION_SCREENSHOT_STORAGE_UNAVAILABLE");
  }
  const object = await env.MEDIA_BUCKET.get(expectedKey);
  if (!object || Number(object.size) <= 0 || Number(object.size) > IMAGE_MAX_BYTES) {
    throw fail("COMPANION_SCREENSHOT_NOT_FOUND_OR_TOO_LARGE");
  }
  if (String(object.customMetadata?.deviceId || "") !== device.id ||
      String(object.customMetadata?.commandId || "") !== commandId) {
    throw fail("COMPANION_SCREENSHOT_BINDING_INVALID");
  }
  const expiry = Date.parse(String(object.customMetadata?.expiresAt || ""));
  if (Number.isFinite(expiry) && expiry <= Date.now()) throw fail("COMPANION_SCREENSHOT_EXPIRED");
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (!bytes.length || bytes.length > IMAGE_MAX_BYTES) throw fail("COMPANION_SCREENSHOT_SIZE_INVALID");
  return bytesToBase64(bytes);
}

/**
 * Observes the active, explicitly consented Windows session using the existing
 * Companion command queue. It returns UI Automation metadata and an optional PNG.
 * It refuses Session 0, a headless process, a stale heartbeat or a zero-sized screen.
 */
export function resumeExpressEvents(snapshot, previous) {
  if (!snapshot.ui_events) return { status: "unavailable" };
  const epoch = snapshot.ui_event_epoch;
  const events = snapshot.ui_events;
  const sequence = events.at(-1)?.sequence ?? 0;
  const cursor = { epoch, sequence };
  if (!previous) return { status: "initial", cursor, events };
  if (previous.epoch !== epoch) return { status: "reset", cursor, events: [] };
  if (previous.sequence > sequence || (events.length && previous.sequence < events[0].sequence - 1)) {
    return { status: "gap", cursor, events: [] };
  }
  const pending = events.filter(event => event.sequence > previous.sequence);
  if (pending.some((event, index) => event.sequence !== previous.sequence + index + 1)) {
    return { status: "gap", cursor, events: [] };
  }
  return { status: "continuous", cursor, events: pending };
}

export async function observeCopilotHeartbeatForMcp(env, {
  computer_id = "", event_cursor, owner_id = "", credential_id = "",
  credential_source = "", scope = "", grant_id = "", credential_grant_id = ""
} = {}) {
  const now = Date.now();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!env?.DB?.prepare || !/^[A-Za-z0-9._:-]{1,128}$/.test(computer_id) ||
      !safeText(owner_id, 80) || !uuid.test(credential_id) || !uuid.test(grant_id) ||
      !uuid.test(credential_grant_id) || !/^companion:copilot:observe:[a-f0-9]{40}$/.test(scope) ||
      !["", "d1"].includes(credential_source) ||
      (event_cursor !== undefined && (!event_cursor || !/^[a-f0-9]{32}$/.test(event_cursor.epoch || "") ||
        !Number.isSafeInteger(event_cursor.sequence) || event_cursor.sequence < 0))) {
    throw fail("COPILOT_OBSERVE_ARGUMENTS_INVALID");
  }
  const identityFence = credential_source === "d1"
    ? `AND EXISTS (SELECT 1 FROM copilot_status_credentials cd
        WHERE cd.credential_id=? AND cd.owner_id=? AND cd.audience=?
          AND cd.status='ACTIVE' AND cd.expires_at>?)`
    : "";
  const bindings = [
    computer_id, now - DEVICE_ONLINE_MAX_AGE_MS, now,
    grant_id, owner_id, scope, now,
    credential_grant_id, owner_id, credential_id, now
  ];
  if (credential_source === "d1") bindings.push(credential_id, owner_id, env.MCP_RESOURCE_URL, now);
  let row;
  try {
    row = await env.DB.prepare(`SELECT d.* FROM computer_devices d
      WHERE d.id=? AND d.platform='windows' AND d.halted=0
        AND d.last_seen_at>? AND d.last_seen_at<=?
        AND json_extract(d.metadata,'$.remote_access_enabled')=1
        AND EXISTS (SELECT 1 FROM permission_grants g
          WHERE g.grant_id=? AND g.owner_id=? AND g.scope=?
            AND g.resource=d.id AND g.device_id=d.id
            AND g.status='ACTIVE' AND g.expires_at>?)
        AND EXISTS (SELECT 1 FROM permission_grants cg
          WHERE cg.grant_id=? AND cg.owner_id=? AND cg.scope='companion:copilot:credential'
            AND cg.resource=? AND cg.device_id=cg.resource
            AND cg.status='ACTIVE' AND cg.expires_at>?)
        ${identityFence}
      LIMIT 1`).bind(...bindings).first();
  } catch {
    throw fail("COPILOT_OBSERVE_UNAVAILABLE");
  }
  if (!row) throw fail("COPILOT_OBSERVE_NOT_AUTHORIZED");
  const device = rowToDevice(row, now);
  const history = device.ui_event_history;
  const receivedAt = history?.received_at;
  const snapshot = receivedAt > 0 && receivedAt <= now && now - receivedAt < HEARTBEAT_MAX_AGE_MS
    ? safeSnapshot({ ...history, observation_surface: "express" }) : {};
  return {
    computer_id: device.id,
    observation_surface: "express",
    event_source: "heartbeat",
    snapshot: {},
    event_history: resumeExpressEvents(snapshot, event_cursor),
    ...(snapshot.ui_events ? { event_received_at: receivedAt } : {})
  };
}

// Preserve the two safe, server-side queue phases. Never include a command
// payload, device identifier, timestamps or raw diagnostic objects in MCP errors.
export function observationFailureCode(command) {
  const code = command?.code || "COMPANION_OBSERVE_FAILED";
  if (code !== "COMPUTER_AGENT_TIMEOUT") return code;
  const diagnostics = command.timeout_diagnostics;
  if (diagnostics?.command_status === "PENDING" && diagnostics.phase === "NOT_CLAIMED")
    return "COMPUTER_AGENT_TIMEOUT_NOT_CLAIMED";
  if (diagnostics?.command_status === "RUNNING" && diagnostics.phase === "CLAIMED_NO_RESULT")
    return "COMPUTER_AGENT_TIMEOUT_CLAIMED_NO_RESULT";
  return code;
}

export async function observeCompanionForMcp(env, { computer_id = "", include_screenshot = true, wait_for_ui_change_ms = 0, element_name, screenshot_scope, observation_surface, event_cursor, event_source, element_page_offset, element_page_window, signal, timeoutMs = 45_000 } = {}) {
  const device = await getCompanionDevice(env, computer_id);
  if (observation_surface === "express" && event_source === "heartbeat") {
    const history = device.ui_event_history;
    const now = Date.now();
    const receivedAt = history?.received_at;
    const snapshot = receivedAt > 0 && receivedAt <= now && now - receivedAt < HEARTBEAT_MAX_AGE_MS
      ? safeSnapshot({ ...history, observation_surface: "express" }) : {};
    return {
      computer_id: device.id, observation_surface, event_source,
      snapshot: {},
      event_history: resumeExpressEvents(snapshot, event_cursor),
      ...(snapshot.ui_events ? { event_received_at: receivedAt } : {})
    };
  }
  // Heartbeat events remain readable without queuing a command. A fresh,
  // unresolved native journal, however, cannot claim an active observation.
  const queue = device.command_queue_diag;
  const now = Date.now();
  // Historical quarantine is archival, not proof of an active in-flight command.
  // Preserve all live intent, receipt and journal-error vetoes for observations.
  if (Number.isSafeInteger(queue?.received_at) && queue.received_at > 0 &&
      queue.received_at <= now && now - queue.received_at <= COMPANION_OBSERVATION_HEARTBEAT_MAX_AGE_MS &&
      isCompanionObservationBlockedQueueState(queue.state)) {
    throw fail("COMPANION_OBSERVATION_QUEUE_BLOCKED");
  }
  const sessionId = crypto.randomUUID();
  const steps = [{ action: "ui.snapshot", ...(observation_surface ? { observation_surface } : {}), ...(element_name !== undefined ? { element_name } : {}),
    ...(element_page_offset !== undefined ? { element_page_offset, element_page_window } : {}),
    ...(wait_for_ui_change_ms > 0 ? { wait_for_ui_change_ms } : {}),
    ...(observation_surface === "express" && event_cursor ? { event_cursor } : {}) }];
  if (include_screenshot) steps.push({ action: "screen.capture", ...(screenshot_scope ? { screenshot_scope } : {}) });
  const command = await runCompanionCommand({
    db: env.DB,
    device,
    steps,
    sessionId,
    sleep: milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
    timeoutMs,
    signal,
    notifyReady: () => signalCompanionWorkReady(env, device.id)
  });
  // The native capture guard still refuses the PNG. Keep the snapshot that was
  // already taken so ordinary administration can continue without the image.
  const outputs = Array.isArray(command?.outputs) ? command.outputs : [];
  const recoverableSensitive = include_screenshot && command?.ok !== true &&
    command?.code === "COMPANION_SCREENSHOT_SENSITIVE_CONTENT" &&
    outputs.length === 1 && outputs[0]?.action === "ui.snapshot";
  if (command?.ok !== true && !recoverableSensitive) throw fail(observationFailureCode(command));
  if ((!recoverableSensitive && outputs.length !== steps.length) || outputs.length < 1 || outputs[0]?.action !== "ui.snapshot" ||
      (element_name !== undefined && outputs[0].element_name !== element_name) ||
      (observation_surface !== undefined && outputs[0].observation_surface !== observation_surface)) {
    throw fail("COMPANION_OBSERVE_OUTPUT_INVALID");
  }
  const page = outputs[0].element_page;
  if (element_page_offset !== undefined &&
      (page?.offset !== element_page_offset || typeof page.window_handle !== "string" ||
       !/^[1-9][0-9]{0,18}$/.test(page.window_handle) ||
       (element_page_window !== undefined && page.window_handle !== element_page_window) ||
       (page.next_offset !== null && (!Number.isInteger(page.next_offset) ||
         page.next_offset <= page.offset || page.next_offset > 10000)))) {
    throw fail("COMPANION_ELEMENT_PAGE_INVALID");
  }
  const snapshot = safeSnapshot(recoverableSensitive
    ? { ...outputs[0], sensitive_content_detected: true }
    : outputs[0]);
  const observation = {
    computer_id: device.id,
    computer_name: device.name,
    windows_session_id: device.windows_session_id,
    windows_user: device.user,
    command_id: command.id,
    observed_at: new Date().toISOString(),
    snapshot,
    ...(element_page_offset !== undefined ? { element_page: { offset: page.offset, window_handle: page.window_handle, next_offset: page.next_offset } } : {}),
    ...(observation_surface === "express" ? { event_history: resumeExpressEvents(snapshot, event_cursor) } : {}),
    ...(observation_surface ? { observation_surface } : {}),
    ...(command.timing_ms ? { command_timing_ms: command.timing_ms } : {}),
    ...(wait_for_ui_change_ms > 0 && observation_surface !== "express" ? { ui_change: ["foreground", "focus", "timeout"].includes(outputs[0].ui_change) ? outputs[0].ui_change : "unavailable" } : {})
  };
  if (!include_screenshot) return observation;
  if (recoverableSensitive || snapshot.sensitive_content_detected) {
    return { ...observation, screenshot_withheld: true, pilotage: describeUniversalPilotage(snapshot) };
  }
  if (screenshot_scope && outputs[1]?.screenshot_scope !== screenshot_scope) {
    throw fail("COMPANION_SCREENSHOT_SCOPE_UNAVAILABLE");
  }
  return { ...observation,
    image_base64: await readCommandScreenshot(env, device, command.id, outputs[1]),
    image_mime_type: "image/png",
    ...(screenshot_scope ? { screenshot_bounds: outputs[1]?.screen_bounds } : {})
  };
}

async function ensureIdempotencyTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS companion_mcp_idempotency (
    owner_id TEXT NOT NULL,
    computer_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_id TEXT,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(owner_id, computer_id, idempotency_key)
  )`).run();
}

function validateIdempotencyKey(value) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{8,128}$/.test(value);
}

/**
 * Queues a signed, one-use click/key proposal. Duplicate idempotency keys never
 * create a second native action, even when the MCP caller retries its request.
 */
export async function proposeCompanionActionForMcp(env, args) {
  const verdict = assessUniversalPilotage({ action: args?.action, payload: args?.payload });
  if (!verdict.allowed) throw fail(verdict.code);
  if (!env?.DB?.prepare) throw fail("COMPANION_DATABASE_UNAVAILABLE");
  const ownerId = safeText(env.MCP_OAUTH_OWNER_SUB, 200);
  const computerId = safeText(args?.computer_id, 128);
  const idempotencyKey = args?.idempotency_key;
  if (!ownerId || !computerId || !validateIdempotencyKey(idempotencyKey)) {
    throw fail("COMPANION_IDEMPOTENCY_INPUT_INVALID");
  }
  await ensureIdempotencyTable(env.DB);
  const now = Date.now();
  await env.DB.prepare("DELETE FROM companion_mcp_idempotency WHERE created_at<?")
    .bind(now - IDEMPOTENCY_RETENTION_MS).run();
  const identity = [ownerId, computerId, idempotencyKey];
  const lookup = () => env.DB.prepare(
    "SELECT request_id,status FROM companion_mcp_idempotency WHERE owner_id=? AND computer_id=? AND idempotency_key=? LIMIT 1"
  ).bind(...identity).first();
  const replay = async (prior) => {
    if (!prior) throw fail("COMPANION_IDEMPOTENCY_LOOKUP_FAILED");
    if (prior.request_id) {
      const existing = await env.DB.prepare(
        "SELECT action,payload_json FROM computer_signed_proposals WHERE nonce=? AND device_id=? LIMIT 1"
      ).bind(prior.request_id, computerId).first();
      if (!existing) throw fail("COMPANION_IDEMPOTENCY_PROPOSAL_NOT_FOUND");
      const original = parseJson(existing.payload_json, null);
      const expected = {
        ...args.payload,
        ...(args.expected_window !== undefined ? { expected_window: args.expected_window } : {}),
        ...(args.expected_process !== undefined ? { expected_process: args.expected_process } : {}),
        ...(args.expected_input_context !== undefined ? { expected_input_context: args.expected_input_context } : {})
      };
      const fields = Object.keys(expected);
      if (existing.action !== args.action || !original || Object.keys(original).length !== fields.length ||
          !fields.every(key => Object.hasOwn(original, key) && original[key] === expected[key])) {
        throw fail("COMPANION_IDEMPOTENCY_PAYLOAD_MISMATCH");
      }
      return {
        request_id: String(prior.request_id),
        status: "QUEUED",
        idempotent_replay: true
      };
    }
    return { request_id: null, status: String(prior.status || "CREATING"), idempotent_replay: true };
  };
  const prior = await lookup();
  if (prior) return replay(prior);
  try {
    const proposal = await proposeSignedCompanionActionForVerifiedOwner(env, {
      computer_id: computerId,
      action: args.action,
      payload: args.payload,
      expected_window: args.expected_window,
      expected_process: args.expected_process,
      expected_input_context: args.expected_input_context
    }, async (fields) => {
      const [nonce] = fields;
      const [reservation] = await env.DB.batch([
        env.DB.prepare(`INSERT INTO companion_mcp_idempotency
          (owner_id,computer_id,idempotency_key,request_id,status,created_at)
          VALUES(?,?,?,?,'CREATED',?) ON CONFLICT(owner_id,computer_id,idempotency_key) DO NOTHING`)
          .bind(...identity, nonce, Date.now()),
        env.DB.prepare(`INSERT INTO computer_signed_proposals
          (nonce,device_id,action,payload_json,issued_at,expires_at,status)
          SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM companion_mcp_idempotency
            WHERE owner_id=? AND computer_id=? AND idempotency_key=? AND request_id=?)`)
          .bind(...fields, ...identity, nonce)
      ]);
      return Number(reservation?.meta?.changes) === 1;
    });
    return { ...proposal, idempotent_replay: false };
  } catch (error) {
    if (error?.code === "COMPANION_IDEMPOTENCY_CONFLICT") return replay(await lookup());
    throw fail(error?.code || "COMPANION_PROPOSAL_NOT_CREATED");
  }
}

/** Waits for a signed Companion receipt. A receipt is a device assertion only. */
export async function awaitCompanionProposalForMcp(env, {
  computer_id = "", request_id = "", wait_ms = 0
} = {}) {
  const computerId = safeText(computer_id, 128);
  const requestId = safeText(request_id, 32);
  if (!computerId || !/^[0-9a-f]{32}$/.test(requestId)) throw fail("COMPANION_REQUEST_ID_INVALID");
  const waitMs = Math.max(0, Math.min(PROPOSAL_WAIT_MAX_MS, Number(wait_ms) || 0));
  const deadline = Date.now() + waitMs;
  let row = null;
  let confirmation;
  do {
    row = await env.DB.prepare(
      `SELECT proposal.status,proposal.action,proposal.issued_at,proposal.expires_at,
              device.halted,device.metadata AS consent_metadata
       FROM computer_signed_proposals AS proposal
       LEFT JOIN computer_devices AS device ON device.id=proposal.device_id AND proposal.status='CLAIMED'
       WHERE proposal.nonce=? AND proposal.device_id=? LIMIT 1`
    ).bind(requestId, computerId).first();
    if (!row) throw fail("COMPANION_PROPOSAL_NOT_FOUND");
    confirmation = undefined;
    const status = String(row.status || "");
    if (status.startsWith("REPORTED_") || ["REVOKED", "REVOKED_AFTER_AUTHORIZATION"].includes(status)) break;
    if (Number(row.expires_at || 0) <= Math.floor(Date.now() / 1000)) {
      const mayHaveExecuted = status === "AUTHORIZED_ONCE";
      return {
        request_id: requestId, computer_id: computerId,
        status: mayHaveExecuted ? "RECEIPT_MISSING" : "EXPIRED",
        action: row.action,
        pending: false, device_reported: null, visually_verified: false,
        ...(mayHaveExecuted ? {
          next_step: "Vérifier le résultat visible et rechercher le reçu avec le même identifiant avant toute relance."
        } : {})
      };
    }
    if (status === "CLAIMED") {
      const metadata = parseJson(row.consent_metadata) || {};
      const progress = metadata.signed_consent_progress;
      const now = Date.now();
      const reportedAt = progress?.reported_at;
      if (row.halted != null && Number(row.halted) !== 1 && metadata.remote_access_enabled === true &&
          progress?.request_id === requestId && Number.isSafeInteger(reportedAt) &&
          reportedAt <= now && now - reportedAt < HEARTBEAT_MAX_AGE_MS) {
        confirmation = { display: progress.display, consent_path: progress.consent_path, consent_reason: progress.consent_reason ?? null, reported_at: reportedAt };
        if (confirmation.display === "window_foreground") break;
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(400, remaining)));
  } while (true);
  const checkedAt = Math.floor(Date.now() / 1000);
  const issuedAt = row.issued_at;
  const proposalAgeMs = Number.isSafeInteger(issuedAt) && issuedAt > 0 && issuedAt <= checkedAt
    ? (checkedAt - issuedAt) * 1000 : null;
  const [reportedStatus, reason] = String(row.status || "UNKNOWN").split(":");
  const localVerification = reportedStatus === "REPORTED_COMPLETED_WINDOW_MATCHED" ? "matched" :
    reportedStatus === "REPORTED_COMPLETED_WINDOW_UNCONFIRMED" ? "unconfirmed" : null;
  const status = localVerification ? "REPORTED_COMPLETED" : reportedStatus;
  const terminal = status.startsWith("REPORTED_") || ["REVOKED", "REVOKED_AFTER_AUTHORIZATION"].includes(status);
  const uncertainOutcome = [
    "REPORTED_QUEUED", "REPORTED_FAILED", "REPORTED_UNVERIFIED", "REVOKED_AFTER_AUTHORIZATION"
  ].includes(status) || (status === "REPORTED_BLOCKED" && reason === "SIGNED_PROPOSAL_ALREADY_CONSUMED");
  return {
    request_id: requestId,
    computer_id: computerId,
    status,
    action: row.action,
    pending: !terminal,
    ...(proposalAgeMs !== null ? { proposal_age_ms: proposalAgeMs } : {}),
    ...(uncertainOutcome ? { execution_outcome: "unknown" } : {}),
    ...(status === "AUTHORIZED_ONCE" ? { execution_outcome: "awaiting_receipt" } : {}),
    ...(!terminal && Number.isSafeInteger(row.expires_at) && row.expires_at > 0
      ? { expires_at: new Date(row.expires_at * 1000).toISOString() } : {}),
    ...(confirmation ? { confirmation } : {}),
    device_reported: status.startsWith("REPORTED_") ? status.slice("REPORTED_".length).toLowerCase() : null,
    visually_verified: false,
    ...(localVerification ? { local_verification: localVerification } : {}),
    ...(["REPORTED_BLOCKED", "REPORTED_FAILED"].includes(status) && isCompanionReceiptReason(reason) ? { reason } : {}),
    next_step: status === "REPORTED_COMPLETED"
      ? "Vérifier le résultat visible avec mel_observe."
      : reason === "SIGNED_PROPOSAL_CLICK_OCCLUDED" && ["REPORTED_BLOCKED", "REPORTED_FAILED"].includes(status)
        ? "Actualiser mel_observe. Pour sélectionner une application ouverte, utiliser windows.window.activate avec le handle et le processus de snapshot.open_windows. Vérifier le premier plan avant toute saisie."
      : reason === "SIGNED_PROPOSAL_EXPECTED_PROCESS_MISMATCH" && ["REPORTED_BLOCKED", "REPORTED_FAILED"].includes(status)
        ? (row.action === "windows.window.activate" || row.action === "windows.window.close"
          ? "Le processus ne correspond pas à la fenêtre ciblée. Actualiser mel_observe et reprendre le handle et le processus sur la même ligne de snapshot.open_windows."
          : "Le processus au premier plan ne correspond pas à la saisie demandée. Actualiser mel_observe, activer explicitement la fenêtre voulue et vérifier son premier plan avant toute autre entrée.")
      : uncertainOutcome ? "Vérifier le résultat visible avant toute relance. Le reçu ne confirme pas l’effet de l’action."
      : confirmation?.display === "window_foreground" ? "La fenêtre de confirmation a été observée au premier plan. Répondre localement si la demande est toujours affichée."
      : confirmation?.display === "window_visible_background" ? "La fenêtre de confirmation a été observée en arrière-plan."
      : null
  };
}

/** STOP is server-enforced, revokes pending proposals, and requires local rearm. */
export async function haltCompanionForMcp(env, { computer_id = "" } = {}) {
  const computerId = safeText(computer_id, 128);
  if (!computerId || !env?.DB?.prepare) throw fail("COMPANION_ID_REQUIRED");
  const exists = await env.DB.prepare(
    "SELECT id FROM computer_devices WHERE id=? LIMIT 1"
  ).bind(computerId).first();
  if (!exists) throw fail("COMPANION_DEVICE_NOT_FOUND");
  const halted = await env.DB.prepare(
    "UPDATE computer_devices SET halted=1 WHERE id=?"
  ).bind(computerId).run();
  if (halted?.success === false) throw fail("COMPANION_HALT_WRITE_FAILED");
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS computer_signed_proposals (
    nonce TEXT PRIMARY KEY,device_id TEXT NOT NULL,action TEXT NOT NULL,payload_json TEXT NOT NULL,
    issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,status TEXT NOT NULL
  )`).run();
  const revoked = await env.DB.prepare(
    "UPDATE computer_signed_proposals SET status=CASE WHEN status='AUTHORIZED_ONCE' THEN 'REVOKED_AFTER_AUTHORIZATION' ELSE 'REVOKED' END WHERE device_id=? AND status IN ('PENDING','CLAIMED','AUTHORIZED_ONCE')"
  ).bind(computerId).run();
  if (revoked?.success === false) throw fail("COMPANION_PROPOSAL_REVOKE_FAILED");
  const cancelled = await env.DB.prepare(
    "UPDATE computer_commands SET status='FAILED',finished_at=?,error_code='OWNER_HALT_ACTIVE' WHERE device_id=? AND status IN ('PENDING','RUNNING')"
  ).bind(Date.now(), computerId).run();
  if (cancelled?.success === false) throw fail("COMPANION_COMMAND_CANCEL_FAILED");
  return {
    computer_id: computerId,
    halted: true,
    revoked_proposals: Number(revoked?.meta?.changes || 0),
    cancelled_commands: Number(cancelled?.meta?.changes || 0),
    rearm: "LOCAL_PC_ONLY"
  };
}

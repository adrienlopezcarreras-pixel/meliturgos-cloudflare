/**
 * Protected Streamable HTTP MCP surface for the existing MEL Windows Companion.
 *
 * The Worker is the only command producer. The Windows Companion remains a
 * separate interactive application and consumes the existing computer command
 * queue and signed proposal queue. Never launch a local or second agent here.
 *
 * Mount only behind the verified OAuth resource-server middleware.
 */
import { validCompanionAppName } from "./companion-app-name.js";
import { validMcpPowerShellSubmit, validMcpPowerShellLookup } from "./computer-companion-api.js";

const VERSION = "2025-03-26";
const SERVER_VERSION = "0.3.0";
const ID = { type: "string", minLength: 1, maxLength: 128 };
const STATUS_TOOL = {
  name: "mel_companion_status",
  description: "Read the authenticated owner's MEL Companion connection status.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false }
};
const UI_CHANGE_WAIT = {
  type: "integer", minimum: 0, maximum: 1500,
  description: "Wait briefly for a native foreground or focus event before a text-only observation."
};
const OBSERVE_TOOL = {
  name: "mel_observe",
  description: "Observe the currently authorized Windows Companion session. Returns UI Automation metadata and, by default, a screenshot. Element x/y are already screen-space centers in the virtual desktop; do not add half the width or height. Window and monitor geometry x/y instead denote the upper-left corner. Set include_screenshot to false for a faster text-only observation. When protected content is detected, no screenshot is returned, but the redacted UI tree is included so ordinary Cloudflare, GitHub and Windows navigation can continue. Observation only; does not interact.",
  inputSchema: {
    type: "object",
    properties: {
      computer_id: ID,
      include_screenshot: { type: "boolean" },
      observation_surface: { type: "string", enum: ["taskbar", "express", "monitors", "desktop", "start_menu", "context_menu"], description: "Inspect the taskbar, desktop icons, open Start or native context menu, monitor geometry, or foreground metadata (express). Requires include_screenshot=false." },
      event_stream_batches: {
        type: "integer", minimum: 1, maximum: 4,
        description: "Stream up to four Express event batches over SSE. Requires computer_id, a progress token and Accept: text/event-stream."
      },
      event_source: { type: "string", enum: ["heartbeat"], description: "Read recent Express events already reported by the PC, without queuing an observation." },
      event_cursor: {
        type: "object", additionalProperties: false, required: ["epoch", "sequence"],
        description: "Resume Express events using the cursor returned by an earlier observation of the same PC.",
        properties: { epoch: { type: "string", pattern: "^[a-f0-9]{32}$" }, sequence: { type: "integer", minimum: 0 } }
      },
      screenshot_scope: { type: "string", enum: ["foreground"], description: "Capture only the visible foreground window bounds." },
      element_page_offset: { type: "integer", minimum: 0, maximum: 10000, description: "Text-only foreground observation offset. Start at 0 and use the returned next offset." },
      element_page_window: { type: "string", pattern: "^[1-9][0-9]{0,18}$", description: "Window handle returned on the first page. Required for subsequent pages." },
      element_name: { type: "string", minLength: 1, maxLength: 120, description: "Find visible UI Automation elements by their exact accessible name. Requires include_screenshot=false." },
      wait_for_ui_change_ms: UI_CHANGE_WAIT
    },
    additionalProperties: false
  }
};
const COPILOT_OBSERVE_TOOL = {
  ...OBSERVE_TOOL,
  description: "Read only the recent foreground/focus heartbeat events already reported by the exact authorized Windows Companion. Does not queue a command, expose window content, or capture a screenshot.",
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  inputSchema: {
    type: "object",
    properties: {
      computer_id: ID,
      observation_surface: { type: "string", enum: ["express"] },
      event_source: { type: "string", enum: ["heartbeat"] },
      include_screenshot: { type: "boolean", enum: [false] },
      event_cursor: {
        type: "object", additionalProperties: false, required: ["epoch", "sequence"],
        properties: { epoch: { type: "string", pattern: "^[a-f0-9]{32}$" }, sequence: { type: "integer", minimum: 0 } }
      }
    },
    required: ["computer_id", "observation_surface", "event_source", "include_screenshot"],
    additionalProperties: false
  }
};

const KEYS = new Set(["ENTER","TAB","ESC","SPACE","BACKSPACE","DELETE","LEFT","RIGHT","UP","DOWN","HOME","END","PAGEUP","PAGEDOWN","SHIFT+TAB","F10","CTRL+A","CTRL+C","CTRL+V","CTRL+F","CTRL+S","CTRL+E","CTRL+L","CTRL+T","CTRL+W","CTRL+TAB","CTRL+SHIFT+TAB","ALT+TAB","ALT+LEFT","ALT+RIGHT","ALT+UP","F5","SHIFT+F10","F2","F3","SHIFT+F3","CTRL+G","CTRL+SHIFT+G","CTRL+J","CTRL+H","CTRL+SHIFT+T","CTRL+X","CTRL+Z","CTRL+Y","SHIFT+LEFT","SHIFT+RIGHT","SHIFT+HOME","SHIFT+END","CTRL+HOME","CTRL+END"]);
const ACTION_RECEIPT_WAIT_MS = 8000;
const ACT_TOOL = {
  name: "mel_act",
  description: "Request one signed Windows action. For a physical click on the primary taskbar, use windows.taskbar.click with the element's exact x/y from a fresh taskbar observation (already its center, never add half its width or height), plus both expected_process and expected_window from that same current foreground observation. For other visible UIA elements, use their exact x/y too. To switch to an open app, use windows.window.activate with payload.window_handle and top-level expected_process from mel_observe snapshot.open_windows. Leave expected_window unset for activation. Use observe_after to verify the selected window is foreground before sending input. Text entry requires a verified editable field and applicable local authorization. For guarded Firefox text entry pass expected_input_context from the latest snapshot.input_context; never reuse it after a tab or focus change. Ordinary non-secret form entry on Cloudflare, GitHub and Windows stays allowed. Do not send secrets, tokens or private keys; complete those locally. Requests that disable security protections are refused. Queue acceptance and a device receipt do not verify a visible result.",
  inputSchema: {
    type: "object",
    required: ["computer_id", "idempotency_key", "action", "payload"],
    additionalProperties: false,
    properties: {
      computer_id: ID,
      idempotency_key: { type: "string", minLength: 8, maxLength: 128 },
      wait_ms: { type: "integer", minimum: 0, maximum: ACTION_RECEIPT_WAIT_MS },
      expected_window: { type: "string", pattern: "^[1-9][0-9]{0,18}$", description: "Foreground window handle from the latest observation. Requires expected_process." },
      expected_process: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$", description: "Process name from the latest observation. Required for activation or close and identifies the target window process. For input, identifies the expected foreground process." },
      expected_input_context: { type: "string", pattern: "^[a-f0-9]{64}$", description: "Opaque focused Firefox tab/editor context from a fresh observation. Only for windows.input.type; requires expected_window and expected_process." },
      observe_after: { type: "boolean", description: "After completion, return a text-only observation. Defaults to false." },
      wait_for_ui_change_ms: UI_CHANGE_WAIT,
      action: { type: "string", enum: ["windows.app.open", "windows.window.activate", "windows.window.close", "windows.window.move", "windows.window.resize", "windows.input.click", "windows.taskbar.click", "windows.input.double_click", "windows.input.right_click", "windows.input.middle_click", "windows.input.scroll", "windows.input.horizontal_scroll", "windows.input.drag", "windows.input.key", "windows.input.type"] },
      payload: {
        type: "object",
        description: "Provide app for app launch, window_handle for window actions, plus x and y for move or width and height for resize (expected_process belongs at the top level), x and y for a click or scroll, x, y, to_x and to_y for a same-window drag, signed notches for scroll (positive up), key for a shortcut, or text for typing.",
        additionalProperties: false,
        properties: {
          app: { type: "string", minLength: 1, maxLength: 200, description: "Exact Windows Start display name or Companion app alias." },
          x: { type: "integer", minimum: -16384, maximum: 16384 },
          y: { type: "integer", minimum: -16384, maximum: 16384 },
          width: { type: "integer", minimum: 64, maximum: 16384 },
          height: { type: "integer", minimum: 64, maximum: 16384 },
          to_x: { type: "integer", minimum: -16384, maximum: 16384 },
          to_y: { type: "integer", minimum: -16384, maximum: 16384 },
          window_handle: { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
          notches: { type: "integer", minimum: -12, maximum: 12, description: "Wheel notches, positive up and negative down. Zero is invalid." },
          key: { type: "string", enum: [...KEYS] },
          text: { type: "string", minLength: 1, maxLength: 4000 }
        }
      }
    }
  }
};
const AWAIT_TOOL = {
  name: "mel_await",
  description: "Wait for the existing Companion to report the outcome of a signed request. The receipt is a device assertion, not independent visual proof. Set observe_after to include the on-screen UI state after completion, or call mel_observe separately.",
  inputSchema: {
    type: "object",
    required: ["computer_id", "request_id"],
    additionalProperties: false,
    properties: {
      computer_id: ID,
      request_id: { type: "string", pattern: "^[0-9a-f]{32}$" },
      wait_ms: { type: "integer", minimum: 0, maximum: 20000 },
      observe_after: { type: "boolean", description: "Include a text-only observation after completion." },
      wait_for_ui_change_ms: UI_CHANGE_WAIT
    }
  }
};
const HALT_TOOL = {
  name: "mel_halt",
  description: "Set the server-side emergency STOP for this Companion. Revokes pending signed proposals and cancels queued/running commands. Rearming is local-PC-only.",
  inputSchema: {
    type: "object",
    required: ["computer_id"],
    additionalProperties: false,
    properties: { computer_id: ID }
  }
};
const TOOLS = [OBSERVE_TOOL, ACT_TOOL, AWAIT_TOOL, HALT_TOOL];
const POWERSHELL_EXEC_TOOL = {
 name:"mel_companion_powershell_exec",
 annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true},
 description:"Submit one PowerShell command to the authorized Windows PC. Use one stable idempotency_key per intended execution. Queue acceptance is not execution proof. If submission is uncertain, use mel_companion_powershell_wait with the same request key; never generate a new key to retry.",
 inputSchema:{type:"object",additionalProperties:false,required:["computer_id","idempotency_key","command"],properties:{
  computer_id:{type:"string",pattern:"^[A-Za-z0-9._:-]{1,128}$"},
  idempotency_key:{type:"string",pattern:"^[A-Za-z0-9._:-]{8,128}$"},
  command:{type:"string",minLength:1,maxLength:8192,pattern:"\\S"},
  timeout_ms:{type:"integer",minimum:500,maximum:600000},
  require_success_exit:{type:"boolean"}
 }}
};
const POWERSHELL_WAIT_TOOL = {
 name:"mel_companion_powershell_wait",
 annotations:{readOnlyHint:true},
 description:"Read the exact existing request by its original idempotency key. This is a one-shot status lookup; it never submits a command. Output requires a still-active local permission and Broker grant. A missing request does not prove that submission failed.",
 inputSchema:{type:"object",additionalProperties:false,required:["computer_id","request_key"],properties:{
  computer_id:{type:"string",pattern:"^[A-Za-z0-9._:-]{1,128}$"},
  request_key:{type:"string",pattern:"^[A-Za-z0-9._:-]{8,128}$"}
 }}
};
const POWERSHELL_PROBE_EXEC_TOOL = {
 ...POWERSHELL_EXEC_TOOL,
 description:"Qualification only: submit the exact non-destructive MEL_COPILOT_PROBE command on the approved device. Requires active SHA-bound probe and PowerShell grants and local consent."
};
const POWERSHELL_PROBE_WAIT_TOOL = {
 ...POWERSHELL_WAIT_TOOL,
 description:"Qualification only: inspect the existing exact MEL_COPILOT_PROBE request on the approved device. Returns a match indicator, never command output. Requires an active SHA-bound probe grant and the existing PowerShell grant."
};
function powerShellAvailable(deps){
 return deps.powerShellAuthorized===true&&typeof deps.powerShellExec==="function"&&typeof deps.powerShellWait==="function";
}
function probeWaitAvailable(deps){
 return deps.powerShellProbeWaitAuthorized===true&&typeof deps.powerShellWait==="function";
}
function probeExecAvailable(deps){
 return deps.powerShellProbeExecAuthorized===true&&typeof deps.powerShellExec==="function";
}
function serverVersion(deps){return powerShellAvailable(deps)||probeWaitAvailable(deps)||probeExecAvailable(deps)?"0.4.0":SERVER_VERSION;}


const response = (data, status = 200) => Response.json(data, {
  status,
  headers: { "Cache-Control": "no-store", "Content-Type": "application/json", "MCP-Protocol-Version": VERSION }
});
const error = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const result = (id, value) => ({ jsonrpc: "2.0", id, result: value });
const textResult = (id, value) => response(result(id, {
  content: [{ type: "text", text: JSON.stringify(value) }]
}));
const toolError = (id, code = "COMPANION_OPERATION_FAILED") => response(result(id, {
  isError: true,
  content: [{ type: "text", text: code }]
}));

function exactKeys(value, expected) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === [...expected].sort().join(",");
}
function validId(value) {
  return typeof value === "string" && /^[!-~]{1,128}$/.test(value);
}
function validUiChangeWait(args, canObserve) {
  if (!Object.hasOwn(args, "wait_for_ui_change_ms")) return true;
  const wait = args.wait_for_ui_change_ms;
  return canObserve && Number.isInteger(wait) && wait >= UI_CHANGE_WAIT.minimum && wait <= UI_CHANGE_WAIT.maximum;
}
function validObserve(args) {
  if (args === undefined) return true;
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  return Object.keys(args).every(k => ["computer_id", "include_screenshot", "wait_for_ui_change_ms", "element_name", "screenshot_scope", "observation_surface", "event_cursor", "event_stream_batches", "event_source", "element_page_offset", "element_page_window"].includes(k)) &&
    (args.element_page_offset === undefined ? args.element_page_window === undefined :
      Number.isInteger(args.element_page_offset) && args.element_page_offset >= 0 && args.element_page_offset <= 10000 &&
      args.include_screenshot === false && args.observation_surface === undefined && !args.wait_for_ui_change_ms &&
      (args.element_page_offset === 0 ? args.element_page_window === undefined :
        typeof args.element_page_window === "string" && /^[1-9][0-9]{0,18}$/.test(args.element_page_window))) &&
    (args.event_source === undefined || (args.event_source === "heartbeat" &&
      args.observation_surface === "express" && validId(args.computer_id) &&
      args.event_stream_batches === undefined && !args.wait_for_ui_change_ms)) &&
    (args.event_stream_batches === undefined ||
      (args.observation_surface === "express" && validId(args.computer_id) &&
       Number.isInteger(args.event_stream_batches) && args.event_stream_batches >= 1 && args.event_stream_batches <= 4)) &&
    (args.event_cursor === undefined || (args.observation_surface === "express" &&
      exactKeys(args.event_cursor, ["epoch", "sequence"]) &&
      typeof args.event_cursor.epoch === "string" && /^[a-f0-9]{32}$/.test(args.event_cursor.epoch) &&
      Number.isSafeInteger(args.event_cursor.sequence) && args.event_cursor.sequence >= 0)) &&
    (args.computer_id === undefined || validId(args.computer_id)) &&
    (args.include_screenshot === undefined || typeof args.include_screenshot === "boolean") &&
    (args.element_name === undefined || (args.include_screenshot === false &&
      typeof args.element_name === "string" && args.element_name.trim() !== "" && args.element_name.length <= 120)) &&
    (args.screenshot_scope === undefined || (args.screenshot_scope === "foreground" && args.include_screenshot !== false)) &&
    (args.observation_surface === undefined || (["taskbar", "express", "monitors", "desktop", "start_menu", "context_menu"].includes(args.observation_surface) && args.include_screenshot === false &&
      (!args.wait_for_ui_change_ms || (args.observation_surface === "express" && args.event_cursor)) && (["taskbar", "desktop", "start_menu", "context_menu"].includes(args.observation_surface) || args.element_name === undefined))) &&
    validUiChangeWait(args, args.include_screenshot === false);
}
function validCopilotObserve(args) {
  const keys = ["computer_id", "observation_surface", "event_source", "include_screenshot"];
  if (args && Object.hasOwn(args, "event_cursor")) keys.push("event_cursor");
  return exactKeys(args, keys) && validId(args.computer_id) &&
    args.observation_surface === "express" && args.event_source === "heartbeat" &&
    args.include_screenshot === false &&
    (args.event_cursor === undefined ||
      (exactKeys(args.event_cursor, ["epoch", "sequence"]) &&
       typeof args.event_cursor.epoch === "string" && /^[a-f0-9]{32}$/.test(args.event_cursor.epoch) &&
       Number.isSafeInteger(args.event_cursor.sequence) && args.event_cursor.sequence >= 0));
}
function validAct(args) {
  const keys = ["computer_id", "idempotency_key", "action", "payload"];
  for (const optional of ["wait_ms", "observe_after", "wait_for_ui_change_ms", "expected_process", "expected_window", "expected_input_context"]) {
    if (args && Object.hasOwn(args, optional)) keys.push(optional);
  }
  if (!exactKeys(args, keys) ||
      (Object.hasOwn(args, "expected_process") && (typeof args.expected_process !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(args.expected_process))) ||
      !validUiChangeWait(args, args.observe_after === true && args.wait_ms !== 0) ||
      (Object.hasOwn(args, "observe_after") && typeof args.observe_after !== "boolean") ||
      (Object.hasOwn(args, "wait_ms") && (!Number.isInteger(args.wait_ms) || args.wait_ms < 0 || args.wait_ms > ACTION_RECEIPT_WAIT_MS)) ||
      !validId(args.computer_id) ||
      typeof args.idempotency_key !== "string" ||
      !/^[A-Za-z0-9._:-]{8,128}$/.test(args.idempotency_key) ||
      !args.payload || typeof args.payload !== "object" || Array.isArray(args.payload)) return false;
  if (Object.hasOwn(args, "expected_window") &&
      (args.action === "windows.app.open" || !args.expected_process ||
       typeof args.expected_window !== "string" || !/^[1-9][0-9]{0,18}$/.test(args.expected_window))) return false;
  if (Object.hasOwn(args, "expected_input_context") && (args.action !== "windows.input.type" || !args.expected_window || !/^firefox(?:\.exe)?$/i.test(args.expected_process || "") || typeof args.expected_input_context !== "string" || !/^[a-f0-9]{64}$/.test(args.expected_input_context))) return false;
  if (["windows.window.activate", "windows.window.close", "windows.window.move", "windows.window.resize"].includes(args.action)) {
    const fields = args.action === "windows.window.move" ? ["x", "y"] :
      args.action === "windows.window.resize" ? ["width", "height"] : [];
    const minimum = args.action === "windows.window.resize" ? 64 : -16384;
    return args.expected_window === undefined && !!args.expected_process &&
      exactKeys(args.payload, ["window_handle", ...fields]) && typeof args.payload.window_handle === "string" &&
      /^[1-9][0-9]{0,18}$/.test(args.payload.window_handle) &&
      fields.every(field => Number.isInteger(args.payload[field]) && args.payload[field] >= minimum && args.payload[field] <= 16384);
  }
  if (args.action === "windows.app.open") {
    return exactKeys(args.payload, ["app"]) && validCompanionAppName(args.payload.app);
  }
  if (args.action === "windows.taskbar.click" && (args.expected_window === undefined || args.expected_process === undefined)) return false;
  if (args.action === "windows.input.key" && args.payload.key === "ALT+TAB" && (args.expected_window === undefined || args.expected_process === undefined)) return false;
  if (["windows.input.click", "windows.taskbar.click", "windows.input.double_click", "windows.input.right_click", "windows.input.middle_click", "windows.input.scroll", "windows.input.horizontal_scroll"].includes(args.action)) {
    const isScroll = ["windows.input.scroll", "windows.input.horizontal_scroll"].includes(args.action);
    return exactKeys(args.payload, isScroll ? ["x", "y", "notches"] : ["x", "y"]) &&
      (!isScroll || (Number.isInteger(args.payload.notches) && args.payload.notches !== 0 && Math.abs(args.payload.notches) <= 12)) &&
      ["x", "y"].every(k => Number.isInteger(args.payload[k]) && Math.abs(args.payload[k]) <= 16384);
  }
  if (args.action === "windows.input.drag") {
    return exactKeys(args.payload, ["x", "y", "to_x", "to_y"]) &&
      Object.values(args.payload).every(value => Number.isInteger(value) && Math.abs(value) <= 16384) &&
      (args.payload.x !== args.payload.to_x || args.payload.y !== args.payload.to_y);
  }
  if (args.action === "windows.input.key") {
    return exactKeys(args.payload, ["key"]) &&
      typeof args.payload.key === "string" && KEYS.has(args.payload.key.toUpperCase());
  }
  if (args.action === "windows.input.type") {
    return exactKeys(args.payload, ["text"]) &&
      typeof args.payload.text === "string" &&
      args.payload.text.length >= 1 && args.payload.text.length <= 4000 &&
      !Array.from(args.payload.text).some(character => { const code = character.charCodeAt(0); return code === 127 || (code < 32 && ![9, 10, 13].includes(code)); });
  }
  return false;
}
function validAwait(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  if (!Object.keys(args).every(k => ["computer_id", "request_id", "wait_ms", "observe_after", "wait_for_ui_change_ms"].includes(k))) return false;
  return validId(args.computer_id) &&
    validUiChangeWait(args, args.observe_after === true) &&
    (!Object.hasOwn(args, "observe_after") || typeof args.observe_after === "boolean") &&
    typeof args.request_id === "string" && /^[0-9a-f]{32}$/.test(args.request_id) &&
    (args.wait_ms === undefined || (Number.isInteger(args.wait_ms) && args.wait_ms >= 0 && args.wait_ms <= 20000));
}
async function observeCompletedAction(deps, computerId, uiChangeWaitMs) {
  if (typeof deps.observe !== "function") return null;
  try {
    const observation = await deps.observe({
      computer_id: computerId, include_screenshot: false, timeoutMs: ACTION_RECEIPT_WAIT_MS,
      ...(uiChangeWaitMs > 0 ? { wait_for_ui_change_ms: uiChangeWaitMs } : {})
    });
    if (observation?.computer_id !== computerId ||
        !observation.snapshot || typeof observation.snapshot !== "object") return null;
    const { image_base64, image_mime_type, ...safeObservation } = observation;
    return safeObservation;
  } catch {
    // A missing observation does not invalidate the action receipt.
    return null;
  }
}

function streamExpressEvents(id, args, observe, progressToken, signal) {
  const { event_stream_batches: limit, event_cursor: initialCursor, wait_for_ui_change_ms: maxWait = 1500, ...target } = args;
  const encoder = new TextEncoder();
  const batches = [];
  let cursor = initialCursor;
  const cancellation = new AbortController();
  const observationSignal = AbortSignal.any([signal, cancellation.signal]);

  const send = (controller, message) => controller.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify(message)}\n\n`));
  const stream = new ReadableStream({
    async pull(controller) {
      if (cancellation.signal.aborted) return;
      if (signal.aborted) { controller.close(); return; }
      if (batches.length === limit || batches.at(-1)?.status === "unavailable") {
        send(controller, result(id, { content: [{ type: "text", text: JSON.stringify({ batches, cursor }) }] }));
        controller.close();
        return;
      }
      try {
        const observation = await observe({
          ...target, timeoutMs: 7000, signal: observationSignal,
          ...(cursor ? { event_cursor: cursor, wait_for_ui_change_ms: maxWait } : {})
        });
        if (cancellation.signal.aborted) return;
        if (signal.aborted) { controller.close(); return; }
        const batch = observation?.event_history;
        if (!batch || observation.computer_id !== target.computer_id) throw new Error("INVALID_EVENT_BATCH");
        batches.push(batch);
        cursor = batch.cursor;
        send(controller, { jsonrpc: "2.0", method: "notifications/progress",
          params: { progressToken, progress: batches.length, total: limit, message: JSON.stringify(batch) } });
      } catch {
        if (cancellation.signal.aborted) return;
        if (!signal.aborted) send(controller, result(id, {
          isError: true, content: [{ type: "text", text: JSON.stringify({ code: "COMPANION_EVENT_STREAM_INTERRUPTED", batches, cursor }) }]
        }));
        controller.close();
      }
    },
    cancel() { cancellation.abort(); }
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" } });
}

// This tool only returns an OAuth challenge. A retry after consent cannot
// reach any device handler, and the original token remains unchanged.
const consentSchemes = [{type:"oauth2", scopes:["companion:status","companion:control","companion:powershell"]}];
const CONSENT_TOOL = {
  name:"mel_companion_request_powershell_consent",
  description:"Only on the owner's explicit request, ask the client to show OAuth consent for Windows PowerShell. No command is accepted or executed. Approval must occur in the browser.",
  securitySchemes:consentSchemes,
  _meta:{securitySchemes:consentSchemes},
  annotations:{readOnlyHint:false, destructiveHint:false, openWorldHint:true},
  inputSchema:{type:"object",properties:{request_consent:{type:"boolean",enum:[true]}},
    required:["request_consent"],additionalProperties:false}
};
function canRequestConsent(deps){
  return deps.controlAuthorized===true && !powerShellAvailable(deps) && typeof deps.powerShellChallenge==="function";
}

function toolAllowed(deps, name) {
  return !Object.hasOwn(deps, "allowedToolNames") ||
    (Array.isArray(deps.allowedToolNames) && deps.allowedToolNames.includes(name));
}

function availableTools(deps) {
  const statusTools = typeof deps.readStatus === "function" ? [STATUS_TOOL] : [];
  const complete = deps.controlAuthorized === true &&
    ["observe", "act", "awaitProposal", "halt"].every(key => typeof deps[key] === "function");
  const copilotObserve = deps.copilotObserveAuthorized === true && typeof deps.observe === "function";
  return [...statusTools,...(complete?TOOLS:(copilotObserve?[COPILOT_OBSERVE_TOOL]:[])),...(canRequestConsent(deps)?[CONSENT_TOOL]:[]),
    ...(powerShellAvailable(deps)?[POWERSHELL_EXEC_TOOL,POWERSHELL_WAIT_TOOL]:
      [...(probeExecAvailable(deps)?[POWERSHELL_PROBE_EXEC_TOOL]:[]),...(probeWaitAvailable(deps)?[POWERSHELL_PROBE_WAIT_TOOL]:[])])]
    .filter(tool => toolAllowed(deps, tool.name));
}

async function toolInventory(deps) {
  const tools = availableTools(deps).map(({ name, inputSchema }) => ({ name, inputSchema }));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(tools)));
  return { server_version: serverVersion(deps),
    tools_sha256: [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join(""),
    tool_names: tools.map(tool => tool.name) };
}

function validHalt(args) {
  return exactKeys(args, ["computer_id"]) && validId(args.computer_id);
}

/**
 * @param {Request} request
 * @param {{ authorizedOwner: boolean, controlAuthorized: boolean, copilotObserveAuthorized?: boolean,
 * observe?: Function, act?: Function, awaitProposal?: Function, halt?: Function }} deps
 */
export async function handleCompanionMcp(request, deps) {
  // Every MCP request is authenticated; control additionally requires its own scope.
  if (deps?.authorizedOwner !== true) return response({ error: "UNAUTHORIZED" }, 401);
  const origin = request.headers.get("origin");
  if (origin && (!deps.expectedOrigin || origin !== deps.expectedOrigin))
    return response({ error: "ORIGIN_NOT_ALLOWED" }, 403);
  if (request.method !== "POST") return response({ error: "METHOD_NOT_ALLOWED" }, 405);
  const contentType = String(request.headers.get("content-type") || "").toLowerCase();
  if (!/^application\/json(?:\s*;|\s*$)/.test(contentType))
    return response({ error: "UNSUPPORTED_MEDIA_TYPE" }, 415);
  const limit = 16 * 1024;
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > limit) return response({ error: "REQUEST_TOO_LARGE" }, 413);
  let body;
  try {
    const reader = request.body?.getReader();
    if (!reader) return response(error(null, -32700, "Parse error"), 400);
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return response({ error: "REQUEST_TOO_LARGE" }, 413);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return response(error(null, -32700, "Parse error"), 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      body.jsonrpc !== "2.0" || typeof body.method !== "string")
    return response(error(body?.id ?? null, -32600, "Invalid Request"), 400);
  if (!Object.hasOwn(body, "id")) {
    if (body.method === "notifications/initialized")
      return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
    return response(error(null, -32600, "Unsupported notification"), 400);
  }
  const id = body.id;
  if (!(typeof id === "string" || (typeof id === "number" && Number.isFinite(id)) || id === null))
    return response(error(null, -32600, "Invalid request id"), 400);

  switch (body.method) {
    case "initialize":
      return response(result(id, {
        protocolVersion: VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "mel-companion-control", version: serverVersion(deps) }
      }));
    case "ping":
      return response(result(id, {}));
    case "tools/list": {
      return response(result(id, { tools: availableTools(deps) }));
    }
    case "tools/call": {
      const name = body.params?.name;
      const args = body.params?.arguments ?? {};
      if (!toolAllowed(deps, name)) return response(error(id, -32602, "TOOL_NOT_AUTHORIZED"), 403);
      if (name === STATUS_TOOL.name && typeof deps.readStatus === "function") {
        if (!exactKeys(args, [])) return response(error(id, -32602, "Invalid arguments"), 400);
        try {
          const status = await deps.readStatus();
          return textResult(id, { ...status, mcp_schema: await toolInventory(deps) });
        } catch {
          return toolError(id, "COMPANION_STATUS_UNAVAILABLE");
        }
      }
      if(name===CONSENT_TOOL.name){
        if(!canRequestConsent(deps))return response(error(id,-32602,"CONSENT_REQUEST_UNAVAILABLE"),403);
        if(!exactKeys(args,["request_consent"])||args.request_consent!==true)
          return response(error(id,-32602,"Invalid arguments"),400);
        return response(result(id,{
          isError:true,
          content:[{type:"text",text:"Explicit OAuth consent required. No command was executed."}],
          _meta:{"mcp/www_authenticate":[deps.powerShellChallenge()]}
        }));
      }
      if(name===POWERSHELL_EXEC_TOOL.name||name===POWERSHELL_WAIT_TOOL.name){
        if(!powerShellAvailable(deps)&&!(name===POWERSHELL_WAIT_TOOL.name&&probeWaitAvailable(deps))&&
           !(name===POWERSHELL_EXEC_TOOL.name&&probeExecAvailable(deps))){
          const denied=response(error(id,-32602,"POWERSHELL_OAUTH_SCOPE_REQUIRED"),403);
          if(deps.powerShellChallenge)denied.headers.set("WWW-Authenticate",deps.powerShellChallenge());
          return denied;
        }
        const submit=name===POWERSHELL_EXEC_TOOL.name;
        if(!(submit?validMcpPowerShellSubmit(args):validMcpPowerShellLookup(args)))return response(error(id,-32602,"Invalid arguments"),400);
        try{
          const answer=await (submit?deps.powerShellExec(args):deps.powerShellWait(args));
          if(answer?.ok!==true)return toolError(id,JSON.stringify(answer||{ok:false,code:"POWERSHELL_OPERATION_UNCONFIRMED_DO_NOT_RETRY"}));
          return textResult(id,answer);
        }catch{
          return toolError(id,JSON.stringify({ok:false,code:submit?"MEL_POWERSHELL_SUBMIT_OUTCOME_UNKNOWN_DO_NOT_RETRY":"POWERSHELL_REQUEST_LOOKUP_UNAVAILABLE_DO_NOT_RETRY",computer_id:args.computer_id,request_key:submit?args.idempotency_key:args.request_key,executed:null,verified:false}));
        }
      }
      if (name === OBSERVE_TOOL.name) {
        const restrictedCopilot = deps.copilotObserveAuthorized === true && deps.controlAuthorized !== true;
        if (!restrictedCopilot && deps.controlAuthorized !== true)
          return response(error(id, -32602, "COMPANION_CONTROL_SCOPE_REQUIRED"), 403);
        if (!(restrictedCopilot ? validCopilotObserve(args) : validObserve(args)) ||
            typeof deps.observe !== "function")
          return response(error(id, -32602, "Invalid arguments"), 400);
        if (args.event_stream_batches !== undefined) {
          const token = body.params?._meta?.progressToken;
          const accept = request.headers.get("accept") || "";
          if (!accept.split(",").some(type => type.trim().toLowerCase() === "text/event-stream") ||
              !(typeof token === "string" || (typeof token === "number" && Number.isFinite(token)))) {
            return response(error(id, -32602, "Event streams require SSE and a progress token"), 400);
          }
          return streamExpressEvents(id, args, deps.observe, token, request.signal);
        }
        try {
          const observed = await deps.observe(args);
          if (!observed?.snapshot || typeof observed.snapshot !== "object")
            throw new Error("INVALID_OBSERVATION");
          const { image_base64, image_mime_type, ...safeObservation } = observed;
          if (args.include_screenshot === false || observed.screenshot_withheld === true) return textResult(id, safeObservation);
          if (typeof image_base64 !== "string" || image_mime_type !== "image/png")
            throw new Error("INVALID_OBSERVATION");
          return response(result(id, { content: [
            { type: "text", text: JSON.stringify(safeObservation) },
            { type: "image", data: image_base64, mimeType: image_mime_type }
          ] }));
        } catch (error) {
          const code = /^[A-Z0-9_]{1,100}$/.test(String(error?.code || "")) ? error.code : "COMPANION_OBSERVE_FAILED";
          if (code === "COMPANION_SCREENSHOT_SENSITIVE_CONTENT") {
            return response(result(id, {
              isError: true,
              content: [
                { type: "text", text: code },
                { type: "text", text: "Protected content detected. No screenshot was returned. Complete any credential operation locally before resuming on an ordinary page." }
              ]
            }));
          }
          return toolError(id, code);
        }
      }
      if (deps.controlAuthorized !== true) return response(error(id, -32602, "COMPANION_CONTROL_SCOPE_REQUIRED"), 403);
      if (name === ACT_TOOL.name) {
        if (!validAct(args) || typeof deps.act !== "function")
          return response(error(id, -32602, "Invalid arguments"), 400);
        if (args.observe_after === true && !toolAllowed(deps, OBSERVE_TOOL.name))
          return response(error(id, -32602, "TOOL_NOT_AUTHORIZED"), 403);
        try {
          const { observe_after: observeAfter = false, wait_for_ui_change_ms: uiChangeWaitMs, wait_ms: waitMs = observeAfter ? ACTION_RECEIPT_WAIT_MS : 0, ...actionArgs } = args;
          const enqueueStarted = performance.now();
          const proposal = await deps.act(actionArgs);
          const timing = { enqueue_ms: Math.round(performance.now() - enqueueStarted) };
          if (!proposal || !/^[0-9a-f]{32}$/.test(String(proposal.request_id || "")) ||
              proposal.status !== "QUEUED")
            throw Object.assign(new Error("INVALID_PROPOSAL"), { code: "COMPANION_PROPOSAL_NOT_READY" });
          const queued = {
            request_id: proposal.request_id,
            action: actionArgs.action,
            status: "QUEUED",
            confirmation: "unknown",
            idempotent_replay: proposal.idempotent_replay === true,
            executed: null,
            pending: true,
            visually_verified: false,
            instruction: "Appeler mel_await avec cet identifiant pour connaître l’état de la demande.",
            timing_ms: timing
          };
          if ((!queued.idempotent_replay && waitMs === 0) || typeof deps.awaitProposal !== "function") return textResult(id, queued);
          const receiptStarted = performance.now();
          try {
            const receipt = await deps.awaitProposal({
              computer_id: actionArgs.computer_id,
              request_id: proposal.request_id,
              wait_ms: queued.idempotent_replay ? 0 : waitMs
            });
            timing.receipt_ms = Math.round(performance.now() - receiptStarted);
            if (receipt?.request_id === proposal.request_id && receipt.computer_id === actionArgs.computer_id &&
                receipt.visually_verified === false) {
              const completed = receipt.device_reported === "completed";
              const uncertain = receipt.status === "RECEIPT_MISSING" || receipt.status === "AUTHORIZED_ONCE" ||
                receipt.execution_outcome === "unknown";
              const outcome = { ...queued, status: receipt.status,
                device_reported: receipt.device_reported,
                pending: receipt.pending,
                ...(receipt.execution_outcome ? { execution_outcome: receipt.execution_outcome } : {}),
                executed: receipt.pending || uncertain ? null : completed,
                ...(receipt.reason ? { reason: receipt.reason } : {}),
                ...(receipt.local_verification ? { local_verification: receipt.local_verification } : {}),
                ...(receipt.expires_at ? { expires_at: receipt.expires_at } : {}),
                ...(Number.isSafeInteger(receipt.proposal_age_ms) ? { proposal_age_ms: receipt.proposal_age_ms } : {}),
                ...(receipt.confirmation ? { confirmation: receipt.confirmation } : {}),
                instruction: receipt.next_step || (completed || uncertain
                  ? "Vérifier le résultat visible et consulter le même identifiant avant toute relance."
                  : receipt.pending ? queued.instruction : null) };
              if (completed && observeAfter && !queued.idempotent_replay) {
                const observationStarted = performance.now();
                const observation = await observeCompletedAction(deps, actionArgs.computer_id, uiChangeWaitMs);
                timing.observation_ms = Math.round(performance.now() - observationStarted);
                if (observation) {
                  outcome.observation = observation;
                  outcome.instruction = "Vérifier le résultat attendu dans l’observation.";
                }
              }
              return textResult(id, outcome);
            }
          } catch {
            timing.receipt_ms = Math.round(performance.now() - receiptStarted);
            // A failed receipt lookup must still return the already queued request ID.
          }
          return textResult(id, queued);
        } catch (error) {
          const code = /^[A-Z0-9_]{1,100}$/.test(String(error?.code || "")) ? error.code : "COMPANION_ACT_FAILED";
          if (code === "COMPANION_CREDENTIAL_LOCAL_ONLY" || code === "COMPANION_SECURITY_CONTROL_PROTECTED") {
            return response(result(id, {
              isError: true,
              content: [
                { type: "text", text: code },
                { type: "text", text: code === "COMPANION_CREDENTIAL_LOCAL_ONLY"
                  ? "Credential material is not accepted on this channel. Finish the secret locally on the PC, then continue with ordinary fields."
                  : "Security protections cannot be disabled from Companion. Ordinary administration can continue." }
              ]
            }));
          }
          return toolError(id, code);
        }
      }
      if (name === AWAIT_TOOL.name) {
        if (!validAwait(args) || typeof deps.awaitProposal !== "function")
          return response(error(id, -32602, "Invalid arguments"), 400);
        if (args.observe_after === true && !toolAllowed(deps, OBSERVE_TOOL.name))
          return response(error(id, -32602, "TOOL_NOT_AUTHORIZED"), 403);
        try {
          const { observe_after: observeAfter = false, wait_for_ui_change_ms: uiChangeWaitMs, ...receiptArgs } = args;
          const receiptStarted = performance.now();
          const state = await deps.awaitProposal(receiptArgs);
          const timing = { receipt_ms: Math.round(performance.now() - receiptStarted) };
          if (!state || state.visually_verified !== false ||
              state.request_id !== receiptArgs.request_id || state.computer_id !== receiptArgs.computer_id)
            throw new Error("INVALID_COMPANION_RECEIPT_STATE");
          if (observeAfter && state.status === "REPORTED_COMPLETED") {
            const observationStarted = performance.now();
            const observation = await observeCompletedAction(deps, receiptArgs.computer_id, uiChangeWaitMs);
            timing.observation_ms = Math.round(performance.now() - observationStarted);
            if (observation) return textResult(id, { ...state, observation, timing_ms: timing,
              next_step: "Vérifier le résultat attendu dans l’observation." });
          }
          return textResult(id, { ...state, timing_ms: timing });
        } catch (error) {
          return toolError(id, /^[A-Z0-9_]{1,100}$/.test(String(error?.code || "")) ? error.code : "COMPANION_AWAIT_FAILED");
        }
      }
      if (name === HALT_TOOL.name) {
        if (!validHalt(args) || typeof deps.halt !== "function")
          return response(error(id, -32602, "Invalid arguments"), 400);
        try {
          const state = await deps.halt(args);
          return textResult(id, state);
        } catch (error) {
          return toolError(id, /^[A-Z0-9_]{1,100}$/.test(String(error?.code || "")) ? error.code : "COMPANION_HALT_FAILED");
        }
      }
      return response(error(id, -32602, "Unknown tool"), 400);
    }
    default:
      return response(error(id, -32601, "Method not found"), 404);
  }
}

/**
 * Minimal MCP Streamable HTTP JSON-RPC core for the MEL Companion bridge.
 *
 * NOT a public endpoint: mount only behind a verified OAuth resource-server
 * middleware. The middleware must bind an authenticated owner identity and
 * authorize every request. Never forward caller-supplied credentials to MEL.
 *
 * This module intentionally has no mouse/keyboard tools. Phase 1 is read-only.
 */
const VERSION = "2025-03-26";
const TOOL = {
  name: "mel_companion_status",
  description: "Read the authenticated owner's MEL Companion connection status. Does not control the PC.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false }
};
const CONTROL_TOOL = {
  name: "mel_companion_propose",
  description: "Propose one bounded mouse click or navigation key; requires separate control authorization and native Windows confirmation. Never proves execution.",
  inputSchema: {
    type: "object", required: ["computer_id", "action", "payload"], additionalProperties: false,
    properties: {
      computer_id: { type: "string", minLength: 1, maxLength: 128 },
      action: { type: "string", enum: ["windows.input.click", "windows.input.key"] },
      payload: { type: "object" }
    }
  }
};
const KEYS = new Set(["ENTER","TAB","ESC","SPACE","BACKSPACE","DELETE","LEFT","RIGHT","UP","DOWN","HOME","END","PAGEUP","PAGEDOWN"]);
function validProposal(a) {
  if (!a || typeof a !== "object" || Array.isArray(a) ||
      Object.keys(a).sort().join(",") !== "action,computer_id,payload" ||
      typeof a.computer_id !== "string" || !/^[!-~]{1,128}$/.test(a.computer_id) ||
      !a.payload || typeof a.payload !== "object" || Array.isArray(a.payload)) return false;
  if (a.action === "windows.input.click")
    return Object.keys(a.payload).sort().join(",") === "x,y" &&
      ["x","y"].every(k => Number.isInteger(a.payload[k]) && a.payload[k] >= 0 && a.payload[k] <= 16384);
  if (a.action === "windows.input.key")
    return Object.keys(a.payload).join(",") === "key" && KEYS.has(a.payload.key);
  return false;
}
const response = (data, status = 200) => Response.json(data, {
  status,
  headers: { "Cache-Control": "no-store", "Content-Type": "application/json", "MCP-Protocol-Version": VERSION }
});
const error = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const result = (id, value) => ({ jsonrpc: "2.0", id, result: value });

/**
 * @param {Request} request
 * @param {{ authorizedOwner: boolean, readStatus: () => Promise<object> }} deps
 */
export async function handleCompanionMcp(request, deps) {
  // Authentication is mandatory even for initialization and tool discovery.
  if (!deps?.authorizedOwner || typeof deps.readStatus !== "function")
    return response({ error: "UNAUTHORIZED" }, 401);
  // Reject cross-origin browser requests unless the trusted gateway explicitly
  // sets the expected origin. This is defense-in-depth, not authentication.
  const origin = request.headers.get("origin");
  if (origin && (!deps.expectedOrigin || origin !== deps.expectedOrigin))
    return response({ error: "ORIGIN_NOT_ALLOWED" }, 403);
  if (request.method !== "POST")
    return response({ error: "METHOD_NOT_ALLOWED" }, 405);
  const contentType = String(request.headers.get("content-type") || "").toLowerCase();
  if (!/^application\/json(?:\s*;|\s*$)/.test(contentType))
    return response({ error: "UNSUPPORTED_MEDIA_TYPE" }, 415);
  // Bound untrusted request bodies before JSON parsing (including chunked uploads).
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
  if (!body || typeof body !== "object" || Array.isArray(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string")
    return response(error(body?.id ?? null, -32600, "Invalid Request"), 400);
  // Only the supported initialization notification is accepted without an id.
  // Do not silently accept unaudited method calls as notifications.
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
        serverInfo: { name: "mel-companion-readonly", version: "0.1.0" }
      }));
    case "ping":
      return response(result(id, {}));
    case "tools/list":
      return response(result(id, { tools: deps.controlAuthorized === true && typeof deps.propose === "function" ? [TOOL, CONTROL_TOOL] : [TOOL] }));
    case "tools/call": {
      if (body.params?.name === CONTROL_TOOL.name) {
        if (deps.controlAuthorized !== true || typeof deps.propose !== "function")
          return response(error(id, -32602, "Unknown tool"), 400);
        const args = body.params?.arguments;
        if (!validProposal(args))
          return response(error(id, -32602, "Invalid arguments"), 400);
        try {
          const proposal = await deps.propose(args);
          if (!proposal || !/^[0-9a-f]{32}$/.test(proposal.request_id) ||
              proposal.status !== "pending_native_confirmation")
            throw new Error("INVALID_PROPOSAL_RESULT");
          return response(result(id, { content: [{ type: "text", text: JSON.stringify({
            request_id: proposal.request_id, status: "pending_native_confirmation",
            executed: false, verified: false
          }) }] }));
        } catch {
          return response(result(id, { isError: true, content: [{ type: "text", text: "Proposal unavailable" }] }));
        }
      }
      if (body.params?.name !== TOOL.name)
        return response(error(id, -32602, "Unknown tool"), 400);
      const args = body.params?.arguments ?? {};
      if (typeof args !== "object" || args === null || Array.isArray(args) || Object.keys(args).length)
        return response(error(id, -32602, "Invalid arguments"), 400);
      try {
        const status = await deps.readStatus();
        // Never return device credentials, arbitrary command history or tokens.
        const devices = Array.isArray(status?.devices) ? status.devices : [];
        const safeDevices = devices.map(d => ({
          name: String(d?.name || ""),
          online: d?.online === true,
          halted: d?.halted === true,
          last_seen_at: Number(d?.last_seen_at || 0)
        }));
        return response(result(id, {
          content: [{ type: "text", text: JSON.stringify({ devices: safeDevices }) }]
        }));
      } catch {
        return response(result(id, {
          isError: true,
          content: [{ type: "text", text: "Companion status unavailable" }]
        }));
      }
    }
    default:
      return response(error(id, -32601, "Method not found"), 404);
  }
}

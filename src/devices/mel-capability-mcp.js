import { createGen2Runtime } from '../core/orchestrator/gen2-runtime.js';
import { createMcpCapabilityAdapter } from '../mcp/capability-adapter.js';
import { runtimeCapabilityPermissions } from '../security/runtime-permissions.js';
import { approvedCapabilitiesFromRequest } from '../security/approval-gates.js';

const MAX_BODY_BYTES = 256 * 1024;
const PROTOCOL_VERSION = '2025-03-26';
const CAPABILITY_SCOPE = 'mel:capabilities';
const COMPANION_TOOL_NAMES = new Set([
  'mel_companion_status',
  'mel_companion_request_powershell_consent',
  'mel_companion_powershell_exec',
  'mel_companion_powershell_wait',
  'mel_observe',
  'mel_act',
  'mel_await',
  'mel_halt',
]);

function json(value, status = 200, protocolVersion = PROTOCOL_VERSION) {
  return Response.json(value, {
    status,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
      'mcp-protocol-version': protocolVersion,
      'x-content-type-options': 'nosniff',
    },
  });
}

/**
 * Dispatch the authenticated owner's MEL CapabilityBus through MCP.
 *
 * The OAuth scope is a coarse entry gate only. Each tool still passes through
 * MEL's existing CapabilityBus permission, schema, approval, health and audit
 * checks. We intentionally do not synthesize per-capability approvals here.
 * No token, credential, or capability permission is created by this module.
 */
export async function dispatchMelCapabilityMcp(request, env, identity, companionHandler = null) {
  if (env?.MEL_CAPABILITY_MCP_ENABLED !== 'true') {
    return json({ error: 'MEL_CAPABILITY_MCP_DISABLED', code: 'MEL_CAPABILITY_MCP_DISABLED' }, 503);
  }
  if (request.method !== 'POST') {
    return json({ error: 'METHOD_NOT_ALLOWED', code: 'METHOD_NOT_ALLOWED' }, 405);
  }
  const origin = String(request.headers.get('origin') || '').trim();
  if (origin && (!env?.MCP_ALLOWED_ORIGIN || origin !== env.MCP_ALLOWED_ORIGIN)) {
    return json({ error: 'CROSS_ORIGIN_MCP_FORBIDDEN', code: 'CROSS_ORIGIN_MCP_FORBIDDEN' }, 403);
  }
  if (String(request.headers.get('sec-fetch-site') || '').toLowerCase() === 'cross-site') {
    return json({ error: 'CROSS_ORIGIN_MCP_FORBIDDEN', code: 'CROSS_ORIGIN_MCP_FORBIDDEN' }, 403);
  }
  if (identity?.authenticated !== true || identity?.owner !== true ||
      !Array.isArray(identity?.scopes) || !identity.scopes.includes(CAPABILITY_SCOPE)) {
    return json({ error: 'MEL_CAPABILITY_SCOPE_REQUIRED', code: 'MEL_CAPABILITY_SCOPE_REQUIRED' }, 403);
  }
  const resource = String(env?.MCP_RESOURCE_URL || '');
  if (!resource || request.url !== resource) {
    return json({ error: 'MCP_RESOURCE_MISMATCH', code: 'MCP_RESOURCE_MISMATCH' }, 404);
  }
  const contentType = request.headers.get('content-type') || '';
  if (!/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
    return json({ error: 'MCP_JSON_REQUIRED', code: 'MCP_JSON_REQUIRED' }, 415);
  }
  const length = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return json({ error: 'MCP_BODY_TOO_LARGE', code: 'MCP_BODY_TOO_LARGE' }, 413);
  }
  let raw;
  try {
    const reader = request.body?.getReader();
    if (!reader) return json({ error: 'MCP_BODY_REQUIRED', code: 'MCP_BODY_REQUIRED' }, 400);
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        return json({ error: 'MCP_BODY_TOO_LARGE', code: 'MCP_BODY_TOO_LARGE' }, 413);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return json({ error: 'MCP_BODY_UNREADABLE', code: 'MCP_BODY_UNREADABLE' }, 400);
  }
  let message;
  try { message = JSON.parse(raw); }
  catch { return json({ error: 'INVALID_JSON', code: 'INVALID_JSON' }, 400); }
  if (!message || typeof message !== 'object' || Array.isArray(message) ||
      message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return json({ error: 'INVALID_JSON_RPC', code: 'INVALID_JSON_RPC' }, 400);
  }

  const replayRequest = () => {
    const headers = new Headers();
    for (const name of ['content-type', 'origin', 'sec-fetch-site', 'mcp-protocol-version']) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Request(request.url, { method: 'POST', headers, body: raw });
  };
  // When one OAuth token includes both MEL and Companion scopes, keep one
  // combined MCP inventory and route each tool back to its original runtime.
  if (message.method === 'tools/call' && companionHandler &&
      COMPANION_TOOL_NAMES.has(String(message.params?.name || ''))) {
    return companionHandler(replayRequest());
  }

  const runtime = createGen2Runtime({ env });
  const adapter = createMcpCapabilityAdapter({
    bus: runtime.bus,
    serverInfo: { name: 'mel-capabilities', version: '1.0.0' },
    instructions: 'Authenticated owner access to MEL capabilities. Every operation remains subject to MEL permissions, approval gates, validation, audit and provider readiness.',
    maxToolsPerPage: 1000,
    listTtlMs: 0,
    cacheScope: 'private',
  });
  const context = {
    owner: String(env.MELITURGOS_USER || ''),
    permissions: runtimeCapabilityPermissions(env),
    approvedCapabilities: approvedCapabilitiesFromRequest(request),
    requestId: 'mcp-mel:' + String(message.id ?? crypto.randomUUID()).slice(0, 100),
  };
  if (!context.owner) {
    return json({ error: 'MEL_OWNER_NOT_CONFIGURED', code: 'MEL_OWNER_NOT_CONFIGURED' }, 503);
  }
  let result = await adapter.handle(message, context);
  if (message.method === 'tools/list' && companionHandler) {
    const companionResponse = await companionHandler(replayRequest());
    if (companionResponse?.ok) {
      const companionResult = await companionResponse.json();
      const melTools = result?.result?.tools || [];
      const companionTools = companionResult?.result?.tools || [];
      const seen = new Set();
      const tools = [...melTools, ...companionTools].filter(tool => {
        if (!tool || typeof tool.name !== 'string' || seen.has(tool.name)) return false;
        seen.add(tool.name);
        return true;
      });
      result = {
        ...result,
        result: { ...(result?.result || {}), tools },
      };
    }
  }
  if (result === null) return new Response(null, { status: 202, headers: { 'cache-control': 'no-store' } });
  const negotiatedVersion = message.method === 'initialize'
    ? result?.result?.protocolVersion
    : request.headers.get('mcp-protocol-version');
  return json(result, 200, typeof negotiatedVersion === 'string' ? negotiatedVersion : PROTOCOL_VERSION);
}

export const MEL_CAPABILITY_MCP_SCOPE = CAPABILITY_SCOPE;

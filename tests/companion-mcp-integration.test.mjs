import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleAuthenticatedCompanionMcp } from '../src/devices/companion-mcp-integration.js';
import { dispatchMelCapabilityMcp } from '../src/devices/mel-capability-mcp.js';

const request = (method = 'tools/list', params = undefined) => new Request('https://mel.test/mcp', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) })
});
const env = { MCP_RESOURCE_URL: 'https://mel.test/mcp', MCP_OAUTH_OWNER_SUB: 'github%3A325292704' };
const callbacks = {
  observe: async () => ({ computer_id: 'pc-1', snapshot: {}, image_base64: 'aGVsbG8=', image_mime_type: 'image/png' }),
  act: async () => ({ request_id: 'b'.repeat(32), status: 'QUEUED', idempotent_replay: false }),
  awaitProposal: async () => ({ status: 'REPORTED_COMPLETED', visually_verified: false }),
  halt: async () => ({ halted: true, rearm: 'LOCAL_PC_ONLY' })
};
const owner = scopes => async () => ({ authenticated: true, owner: true, scopes });

test('MCP integration refuses to run without OAuth configuration', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env);
  assert.equal(response.status, 401);
});

test('MCP integration refuses invalid OAuth identities', async () => {
  for (const identity of [null, {}, { authenticated: true },
    { owner: true }, { authenticated: false, owner: true }]) {
    const response = await handleAuthenticatedCompanionMcp(request(), env, async () => identity);
    assert.equal(response.status, 401);
  }
});

test('MCP integration fails closed when OAuth verifier throws', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env, async () => { throw new Error('SECRET'); });
  assert.equal(response.status, 401);
  assert.ok(!(await response.text()).includes('SECRET'));
});

test('MEL capability MCP rejects oversized streaming bodies before buffering them', async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(' '.repeat(300 * 1024)));
      controller.close();
    }
  });
  const request = new Request(env.MCP_RESOURCE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: stream,
    duplex: 'half'
  });
  const response = await dispatchMelCapabilityMcp(request, {
    ...env, MEL_CAPABILITY_MCP_ENABLED: 'true', MELITURGOS_USER: 'owner'
  }, { authenticated: true, owner: true, scopes: ['companion:status', 'mel:capabilities'] });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).code, 'MCP_BODY_TOO_LARGE');
});

test('MEL capability MCP refuses cross-site browser requests', async () => {
  const request = new Request(env.MCP_RESOURCE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://attacker.example' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/list' })
  });
  const response = await dispatchMelCapabilityMcp(request, {
    ...env, MCP_ALLOWED_ORIGIN: 'https://mel.test', MEL_CAPABILITY_MCP_ENABLED: 'true',
    MELITURGOS_USER: 'owner'
  }, { authenticated: true, owner: true, scopes: ['companion:status', 'mel:capabilities'] });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, 'CROSS_ORIGIN_MCP_FORBIDDEN');
});

test('MEL CapabilityBus tools require their distinct OAuth scope and feature flag', async () => {
  const makeRequest = () => new Request(env.MCP_RESOURCE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' })
  });
  const denied = await handleAuthenticatedCompanionMcp(makeRequest(), {
    ...env, MELITURGOS_USER: 'owner', MEL_CAPABILITY_MCP_ENABLED: 'true'
  }, owner(['companion:status']), callbacks);
  assert.equal(denied.status, 200);
  assert.deepEqual((await denied.json()).result.tools.map(tool => tool.name), ['mel_companion_status']);

  const unavailable = await handleAuthenticatedCompanionMcp(makeRequest(), {
    ...env, MELITURGOS_USER: 'owner', MEL_CAPABILITY_MCP_ENABLED: 'false'
  }, owner(['companion:status', 'mel:capabilities']), callbacks);
  assert.equal(unavailable.status, 200);
  assert.deepEqual((await unavailable.json()).result.tools.map(tool => tool.name), ['mel_companion_status'],
    'disabling MEL capability exposure must preserve the existing Companion status surface');
});

test('separately consented MEL scope exposes the real CapabilityBus and executes through its gates', async () => {
  const config = {
    ...env,
    MELITURGOS_USER: 'owner',
    MEL_CAPABILITY_MCP_ENABLED: 'true',
  };
  const identity = owner(['companion:status', 'mel:capabilities']);
  const listRequest = new Request(env.MCP_RESOURCE_URL, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/list' })
  });
  const listed = await handleAuthenticatedCompanionMcp(listRequest, config, identity, callbacks);
  assert.equal(listed.status, 200);
  const names = (await listed.json()).result.tools.map(tool => tool.name);
  assert.ok(names.includes('echo'));
  assert.ok(names.includes('roadmap.read'));
  assert.ok(names.includes('access.audit'));
  assert.ok(names.includes('code.read'));
  assert.ok(names.includes('code.search'));
  assert.ok(names.includes('github.repository.read'));
  assert.ok(names.includes('mel_companion_status'));
  assert.ok(names.length > 10);
  assert.equal(names.includes('gmail.messages.search'), false,
    'Google read tools stay hidden when their MEL owner permission is absent');

  const personalRequest = new Request(env.MCP_RESOURCE_URL, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 61, method: 'tools/list' })
  });
  const personal = await handleAuthenticatedCompanionMcp(
    personalRequest, { ...config, MEL_OWNER_PERSONAL_AGENT: 'true' }, identity, callbacks
  );
  assert.equal(personal.status, 200);
  const personalNames = (await personal.json()).result.tools.map(tool => tool.name);
  for (const id of [
    'gmail.messages.search', 'calendar.events.read', 'tasks.tasklists.read',
    'contacts.list', 'contacts.search', 'contacts.read', 'drive.files.read',
    'drive.files.create', 'mail.messages.search', 'files.write'
  ]) {
    assert.ok(personalNames.includes(id), 'owner personal permission should expose ' + id);
  }

  const callRequest = new Request(env.MCP_RESOURCE_URL, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: {
      name: 'echo', arguments: { value: 'MEL_CAPABILITY_MCP_OK' }
    } })
  });
  const called = await handleAuthenticatedCompanionMcp(callRequest, config, identity, callbacks);
  assert.equal(called.status, 200);
  const response = await called.json();
  assert.equal(response.result.isError, false);
  assert.match(response.result.content[0].text, /MEL_CAPABILITY_MCP_OK/);

  const auditRequest = new Request(env.MCP_RESOURCE_URL, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: {
      name: 'access.audit', arguments: { probe_pipedream: false }
    } })
  });
  const auditCall = await handleAuthenticatedCompanionMcp(auditRequest, config, identity, callbacks);
  assert.equal(auditCall.status, 200);
  const auditResult = JSON.parse((await auditCall.json()).result.content[0].text);
  assert.equal(auditResult.schema, 'mel.access.audit/v1');
  assert.equal(auditResult.pipedream.probed, false,
    'access audit must remain no-network when the owner disables its optional live probe');
});

test('combined OAuth scopes expose one inventory and route Companion actions to the native bridge', async () => {
  const config = {
    ...env, MELITURGOS_USER: 'owner', MEL_CAPABILITY_MCP_ENABLED: 'true'
  };
  const identity = owner(['companion:status', 'companion:control', 'mel:capabilities']);
  const listed = await handleAuthenticatedCompanionMcp(
    request('tools/list'), config, identity, callbacks
  );
  assert.equal(listed.status, 200);
  const names = (await listed.json()).result.tools.map(tool => tool.name);
  assert.ok(names.includes('echo'));
  assert.ok(names.includes('roadmap.read'));
  assert.ok(names.includes('mel_companion_status'));
  assert.ok(names.includes('mel_observe'));
  assert.ok(names.includes('mel_act'));

  let called = false;
  const acted = await handleAuthenticatedCompanionMcp(
    request('tools/call', { name: 'mel_act', arguments: {
      computer_id: 'pc-1', idempotency_key: 'combined-test-001',
      action: 'windows.input.click', payload: { x: 120, y: 180 }
    } }),
    config, identity,
    { ...callbacks, act: async args => {
      called = args.idempotency_key === 'combined-test-001';
      return callbacks.act();
    } }
  );
  assert.equal(acted.status, 200);
  assert.equal(called, true);
});

test('authenticated status-only owner receives no desktop-control tools', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env, owner(['companion:status']), callbacks);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).result.tools.map(tool => tool.name), ['mel_companion_status']);
});

test('four tools are exposed only with the separately verified companion:control scope', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env,
    owner(['companion:status', 'companion:control']), callbacks);
  assert.equal(response.status, 200);
  const names = (await response.json()).result.tools.map(tool => tool.name);
  assert.deepEqual(names, ['mel_companion_status', 'mel_observe', 'mel_act', 'mel_await', 'mel_halt']);
});

test('authorized MCP dispatches an observe request to the existing Companion bridge', async () => {
  let observed = false;
  const res = await handleAuthenticatedCompanionMcp(
    request('tools/call', { name: 'mel_observe', arguments: { computer_id: 'pc-1' } }),
    env, owner(['companion:status', 'companion:control']),
    { ...callbacks, observe: async args => { observed = args.computer_id === 'pc-1'; return callbacks.observe(); } }
  );
  assert.equal(res.status, 200);
  assert.equal(observed, true);
  const body = await res.json();
  assert.equal(body.result.content[1].type, 'image');
});

test('authorized MCP dispatches act through the signed-proposal adapter without claiming execution', async () => {
  let submitted = null;
  const res = await handleAuthenticatedCompanionMcp(
    request('tools/call', { name: 'mel_act', arguments: {
      computer_id: 'pc-1', idempotency_key: 'mcp-task-2026-001',
      action: 'windows.input.click', payload: { x: 320, y: 240 }
    } }),
    env, owner(['companion:status', 'companion:control']),
    { ...callbacks, act: async args => { submitted = args; return callbacks.act(); } }
  );
  assert.equal(res.status, 200);
  assert.equal(submitted.idempotency_key, 'mcp-task-2026-001');
  const value = JSON.parse((await res.json()).result.content[0].text);
  assert.equal(value.executed, null);
  assert.equal(value.visually_verified, false);
});

test('OAuth resource discovery challenge is returned for unauthenticated callers', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env,
    async () => ({ authenticated: false, owner: false }));
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('www-authenticate'),
    'Bearer resource_metadata="https://mel.test/.well-known/oauth-protected-resource/mcp"');
});

test('MCP refuses an unauthenticated request if the resource URL is absent', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), {},
    async () => ({ authenticated: false, owner: false }));
  assert.equal(response.status, 503);
});

test('canonical Worker MCP mount stays explicit opt-in and delegates to OAuth dispatcher', () => {
  const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const gate = source.indexOf('env?.COMPANION_MCP_HTTP_ENABLED === "true"');
  const dispatch = source.indexOf('return dispatchCompanionMcpWithSignedProposals(request, env);');
  const genericAuth = source.indexOf('const authPolicyResponse = enforceHttpAuthPolicy(request, env);', gate);
  assert.ok(gate > 0 && dispatch > gate && genericAuth > dispatch);
});


test('OAuth preview initializes MCP but never advertises or accepts desktop tools', async () => {
  const preview = { ...env, COMPANION_MCP_DESKTOP_ENABLED: 'false' };
  const identity = owner(['companion:status', 'companion:control']);

  const initialized = await handleAuthenticatedCompanionMcp(
    request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'preview-test', version: '1.0.0' }
    }),
    preview, identity, callbacks
  );
  assert.equal(initialized.status, 200);
  assert.equal((await initialized.json()).result.serverInfo.name, 'mel-companion-control');

  const listed = await handleAuthenticatedCompanionMcp(
    request('tools/list'), preview, identity, callbacks
  );
  assert.equal(listed.status, 200);
  assert.deepEqual((await listed.json()).result.tools.map(tool => tool.name), ['mel_companion_status']);

  let called = false;
  const action = await handleAuthenticatedCompanionMcp(
    request('tools/call', { name: 'mel_act', arguments: {
      computer_id: 'pc-1', idempotency_key: 'preview-test-001',
      action: 'windows.input.click', payload: { x: 320, y: 240 }
    } }),
    preview, identity, { ...callbacks, act: async () => { called = true; } }
  );
  assert.equal(action.status, 403);
  assert.equal((await action.json()).error.message, 'COMPANION_CONTROL_SCOPE_REQUIRED');
  assert.equal(called, false);
});

test('status-only OAuth reads the bound device registry without exposing credentials', async () => {
  const db = { prepare(sql) {
    assert.match(sql, /FROM computer_devices/);
    return { all: async () => ({ results: [{ name: 'Windows PC', halted: 0,
      last_seen_at: Date.now() - 1000, token: 'private-token' }] }) };
  } };
  const response = await handleAuthenticatedCompanionMcp(
    request('tools/call', { name: 'mel_companion_status' }),
    { ...env, DB: db, COMPANION_MCP_DESKTOP_ENABLED: 'false' },
    owner(['companion:status'])
  );
  assert.equal(response.status, 200);
  const status = JSON.parse((await response.json()).result.content[0].text);
  assert.equal(status.devices[0].online, true);
  assert.equal(status.devices[0].name, 'Windows PC');
  assert.equal(Object.hasOwn(status.devices[0], 'token'), false);
});

test('only an explicit denied PowerShell call on a configured resource challenges for additional consent', async () => {
  const {POWERSHELL_RESOURCE:resource}=await import('../src/companion-auth/powershell-scope.js');
  const settings={...env,MCP_RESOURCE_URL:resource,COMPANION_MCP_POWERSHELL_ENABLED:'true',
    MCP_OAUTH_VALIDATION_MODE:'service-binding',AUTH_SERVER:{validateToken:async()=>null},
    MELITURGOS_USER:'fixture',MCP_OAUTH_POWERSHELL_OWNER_SUB:env.MCP_OAUTH_OWNER_SUB,
    MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:'fixture'};
  const call=(name,config=settings,url=resource)=>handleAuthenticatedCompanionMcp(
    new Request(url,request(name?'tools/call':'tools/list',name?{name}:undefined)),
    config,owner(['companion:status','companion:control']),callbacks);
  const list=await call();
  assert.equal(list.status,200);
  assert.equal(list.headers.get('www-authenticate'),null);
  const consentName='mel_companion_request_powershell_consent';
  const available=(await list.json()).result.tools;
  assert.deepEqual(available.filter(t=>t.name.includes('powershell')).map(t=>t.name),[consentName]);
  const consent=available.find(t=>t.name===consentName);
  assert.deepEqual(consent.securitySchemes,consent._meta.securitySchemes);
  const invoke=(args,config=settings,scopes=['companion:status','companion:control'])=>
    handleAuthenticatedCompanionMcp(new Request(resource,request('tools/call',{name:consentName,arguments:args})),config,owner(scopes),callbacks);
  for(const args of [{},{request_consent:false},{request_consent:true,command:'forbidden'}])
    assert.equal((await invoke(args)).status,400);
  const intent={request_consent:true};
  const consentResult=(await (await invoke(intent)).json()).result;
  assert.equal(consentResult.isError,true);
  assert.match(consentResult._meta['mcp/www_authenticate'][0],/insufficient_scope.*companion:powershell/);
  assert.equal((await invoke(intent,settings,['companion:status'])).status,403);
  for(const config of [{...settings,COMPANION_MCP_POWERSHELL_ENABLED:'false'},
      {...settings,MCP_OAUTH_POWERSHELL_OWNER_SUB:'wrong'}]){
    assert.equal((await invoke(intent,config)).status,403);
    assert.doesNotMatch(await (await call(null,config)).text(),/powershell/i);
  }
  assert.deepEqual((await (await call()).json()).result.tools,available);
  for(const name of ['mel_companion_powershell_exec','mel_companion_powershell_wait']){
    const denied=await call(name);
    assert.equal(denied.status,403);
    assert.equal(denied.headers.get('www-authenticate'),
      'Bearer error="insufficient_scope", scope="companion:status companion:control companion:powershell", resource_metadata="'+new URL('/.well-known/oauth-protected-resource/mcp',resource).href+'"');
    for(const result of [await call(name,{...settings,MCP_OAUTH_POWERSHELL_OWNER_SUB:'other'}),
      await call(name,settings,resource+'?other=1'),await call(name,{...settings,COMPANION_MCP_POWERSHELL_ENABLED:'false'})]){
      assert.equal(result.status,403);
      assert.equal(result.headers.get('www-authenticate'),null);
    }
  }
});

test('protected observation explains the refusal without returning screenshots or raw error data', async () => {
  const res = await handleAuthenticatedCompanionMcp(
    request('tools/call', { name: 'mel_observe', arguments: { computer_id: 'pc-1' } }),
    env, owner(['companion:status', 'companion:control']),
    { ...callbacks, observe: async () => {
      throw Object.assign(new Error('synthetic-private-diagnostic'), { code: 'COMPANION_SCREENSHOT_SENSITIVE_CONTENT' });
    } }
  );
  assert.equal(res.status, 200);
  const { result } = await res.json();
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, 'COMPANION_SCREENSHOT_SENSITIVE_CONTENT');
  assert.equal(result.content[1].type, 'text');
  assert.match(result.content[1].text, /No screenshot was returned/);
  assert.match(result.content[1].text, /locally/);
  assert.ok(result.content.every(item => item.type === 'text'));
  assert.ok(!JSON.stringify(result).includes('synthetic-private-diagnostic'));
});

test('universal piloting returns the redacted tree without a screenshot or raw secrets', async () => {
  const secret = 'ghp_' + 'Z'.repeat(36);
  const res = await handleAuthenticatedCompanionMcp(
    request('tools/call', { name: 'mel_observe', arguments: { computer_id: 'pc-1' } }),
    env, owner(['companion:status', 'companion:control']),
    { ...callbacks, observe: async () => ({
      computer_id: 'pc-1',
      screenshot_withheld: true,
      image_base64: secret,
      image_mime_type: 'image/png',
      snapshot: {
        window_title: 'API Tokens | Cloudflare',
        sensitive_content_detected: true,
        elements: [{ type: 'Button', name: 'Create token', value: '' }]
      },
      pilotage: { mode: 'universal', screenshot: 'withheld', guidance: 'No screenshot was returned. The redacted interface remains available.' }
    }) }
  );
  assert.equal(res.status, 200);
  const { result } = await res.json();
  assert.equal(result.isError, undefined);
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0].type, 'text');
  const body = JSON.parse(result.content[0].text);
  assert.equal(body.screenshot_withheld, true);
  assert.equal(body.snapshot.elements[0].name, 'Create token');
  assert.equal(body.pilotage.mode, 'universal');
  assert.equal(JSON.stringify(result).includes(secret), false);
});

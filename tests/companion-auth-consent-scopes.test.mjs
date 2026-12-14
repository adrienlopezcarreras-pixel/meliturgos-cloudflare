import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// Keep Cloudflare's actual transaction encryption, cookie checks and PKCE.
// Node only needs a stand-in for the workerd entrypoint base class.
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier==='cloudflare:workers') return {shortCircuit:true,url:'data:text/javascript,export class WorkerEntrypoint {}'};
  return next(specifier,context);
}});
const {default:Worker}=await import('../src/companion-auth/index.js');

hooks.deregister();
const issuer='https://mel-companion-auth.adrien-lopezcarreras.workers.dev';
const resource='https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const scope=['companion:status','companion:powershell'];
const cookie=headers=>headers.getSetCookie().at(-1).split(';')[0];

test('MEL CapabilityBus scope is owner-consented end-to-end without granting PowerShell or desktop control',async t=>{
  const store=new Map();
  const worker=new Worker();
  const env=worker.env={OAUTH_KV:{put:(k,v)=>store.set(k,v),list:()=>({keys:[],list_complete:true}),get:(k,o)=>o?.type==='json'||o==='json'?JSON.parse(store.get(k)??'null'):store.get(k),delete:k=>store.delete(k)},
    MEL_CAPABILITY_MCP_ENABLED:'true',COMPANION_MCP_POWERSHELL_ENABLED:'false',GITHUB_OAUTH_ENABLED:'true',
    GITHUB_OAUTH_CLIENT_ID:'fixture-client',GITHUB_OAUTH_CLIENT_SECRET:'fixture-secret-123456',
    GITHUB_OWNER_USER_ID:'123',GITHUB_OAUTH_REDIRECT_URI:issuer+'/github/callback'};
  store.set('client:fixture',JSON.stringify({clientId:'fixture',redirectUris:['https://client.test/cb'],tokenEndpointAuthMethod:'none',responseTypes:['code']}));
  const verifier='m'.repeat(43);
  const challenge=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))).toString('base64url');
  const requested=['companion:status','mel:capabilities'];
  const query=new URLSearchParams({client_id:'fixture',redirect_uri:'https://client.test/cb',resource,
    scope:requested.join(' '),state:'mel-capabilities-state',response_type:'code',
    code_challenge:challenge,code_challenge_method:'S256'});
  const page=await worker.fetch(new Request(issuer+'/authorize?'+query));
  assert.equal(page.status,200);
  const html=await page.text();
  assert.match(html,/MEL tools allowed by your configured owner permissions/);
  assert.doesNotMatch(html,/Submit PowerShell commands/);
  assert.doesNotMatch(html,/Allow mouse and keyboard control/);
  const handle=html.match(/name="handle" value="([^"]+)"/)[1];
  const cookieValue=cookie(page.headers);
  const approved=await worker.fetch(new Request(issuer+'/authorize',{method:'POST',
    headers:{cookie:cookieValue},body:new URLSearchParams({handle,decision:'approve'})}));
  assert.equal(approved.status,302);
  const approvedCookies = approved.headers.getSetCookie();
  assert.ok(approvedCookies.length >= 2, 'OAuth must return its browser-bound continuation cookies');
  assert.ok(approvedCookies.every(value => typeof value === 'string' && value.includes('=')));
  const redirect=new URL(approved.headers.get('location'));
  const mockFetch=t.mock.method(globalThis,'fetch',async(endpoint,options)=>{
    if(endpoint==='https://github.com/login/oauth/access_token')
      return Response.json({token_type:'bearer',access_token:'fixture-mel-owner-token-12345'});
    if(endpoint==='https://api.github.com/user') return Response.json({id:123});
    throw new Error('unexpected upstream '+endpoint);
  });
  const callback=await worker.fetch(new Request(env.GITHUB_OAUTH_REDIRECT_URI+
    '?code=fixture-code&state='+redirect.searchParams.get('state'),{headers:{cookie:cookie(approved.headers)}}));
  assert.equal(callback.status,302);
  const code=new URL(callback.headers.get('location')).searchParams.get('code');
  const metadata=await (await worker.fetch(new Request(issuer+'/.well-known/oauth-authorization-server'))).json();
  assert.ok(metadata.scopes_supported.includes('mel:capabilities'));
  assert.equal(metadata.scopes_supported.includes('companion:powershell'),false);
  const token=await worker.fetch(new Request(metadata.token_endpoint,{method:'POST',body:new URLSearchParams({
    grant_type:'authorization_code',code,code_verifier:verifier,client_id:'fixture',
    redirect_uri:'https://client.test/cb',resource
  })}));
  assert.equal(token.status,200);
  const access=(await token.json()).access_token;
  const settings={...env,AUTH_SERVER:worker,MCP_OAUTH_VALIDATION_MODE:'service-binding',
    MCP_RESOURCE_URL:resource,MCP_OAUTH_ISSUER:issuer,MCP_OAUTH_OWNER_SUB:'github%3A123',
    MELITURGOS_USER:'fixture'};
  const {dispatchCompanionMcp}=await import('../src/devices/companion-mcp-integration.js');
  const invoke=async message=>dispatchCompanionMcp(new Request(resource,{method:'POST',
    headers:{authorization:'Bearer '+access,'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:message.id||1,method:message.method,params:message.params})}),settings);
  const list=await invoke({method:'tools/list'});
  assert.equal(list.status,200);
  const names=(await list.json()).result.tools.map(tool=>tool.name);
  assert.ok(names.includes('echo'));
  assert.ok(names.includes('access.audit'));
  assert.ok(names.includes('mel_companion_status'));
  assert.equal(names.includes('mel_observe'),false);
  assert.equal(names.includes('mel_companion_powershell_exec'),false);
  const auditCall=await invoke({id:7,method:'tools/call',params:{
    name:'access.audit',arguments:{probe_pipedream:false}
  }});
  assert.equal(auditCall.status,200);
  const auditResult=JSON.parse((await auditCall.json()).result.content[0].text);
  assert.equal(auditResult.schema,'mel.access.audit/v1');
  assert.equal(auditResult.mcp_bridge.capability_scope_feature_enabled,true);
  assert.equal(auditResult.pipedream.probed,false);
  const call=await invoke({id:2,method:'tools/call',params:{name:'echo',arguments:{value:'MEL_OAUTH_SCOPE_OK'}}});
  assert.equal(call.status,200);
  const result=await call.json();
  assert.equal(result.result.isError,false);
  assert.match(result.result.content[0].text,/MEL_OAUTH_SCOPE_OK/);

  // The bearer token is owner-authenticated, but an MCP caller cannot turn a
  // request header into the separate explicit approval required by d1.write.
  const d1Writes=[];
  const testDb={prepare(sql){return {bind(...args){return {
    run:async()=>{if(/^\\s*(?:INSERT|UPDATE|DELETE)\\b/i.test(String(sql)))d1Writes.push({sql,args});return {success:true,meta:{changes:1}};},
    first:async()=>({}),all:async()=>({results:[]})
  };}};}};
  const guardedSettings={...settings,DB:testDb,CAPABILITY_PERMISSIONS:'d1.write'};
  const forgedApproval=await dispatchCompanionMcp(new Request(resource,{method:'POST',headers:{
    authorization:'Bearer '+access,'content-type':'application/json','x-mel-approve-capability':'d1.write'
  },body:JSON.stringify({jsonrpc:'2.0',id:9,method:'tools/call',params:{
    name:'d1.write',arguments:{operation:'insert',table:'notes',values:{title:'must-not-write'}}
  }})}),guardedSettings);
  assert.equal(forgedApproval.status,200);
  const refusal=await forgedApproval.json();
  assert.equal(refusal.result.isError,true);
  assert.match(refusal.result.content[0].text,/EXPLICIT_APPROVAL_REQUIRED/);
  assert.equal(d1Writes.length,0,'MCP-supplied approval headers must never reach the D1 write handler');
  assert.equal(mockFetch.mock.callCount(),2);
});

test('PowerShell requires explicit browser-bound approval and sends the matching GitHub verifier once',async t=>{
  const store=new Map();
  const worker=new Worker();
  const env=worker.env={OAUTH_KV:{put:(k,v)=>store.set(k,v),list:()=>({keys:[],list_complete:true}),get:(k,o)=>o?.type==='json'||o==='json'?JSON.parse(store.get(k)??'null'):store.get(k),delete:k=>store.delete(k)},
    COMPANION_MCP_POWERSHELL_ENABLED:'true',GITHUB_OAUTH_ENABLED:'true',
    GITHUB_OAUTH_CLIENT_ID:'fixture-client',GITHUB_OAUTH_CLIENT_SECRET:'fixture-secret-123456',
    GITHUB_OWNER_USER_ID:'123',GITHUB_OAUTH_REDIRECT_URI:issuer+'/github/callback'};

  store.set('client:fixture',JSON.stringify({clientId:'fixture',redirectUris:['https://client.test/cb'],tokenEndpointAuthMethod:'none',responseTypes:['code']}));
  const verifier='v'.repeat(43);
  const clientChallenge=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))).toString('base64url');
  const logs=t.mock.method(console,'info',()=>{});
  const ordinary=new URLSearchParams({client_id:'fixture',redirect_uri:'https://client.test/cb',resource,
    scope:'companion:status companion:control',state:'private-state',response_type:'code',code_challenge:clientChallenge,code_challenge_method:'S256'});
  const basic=await worker.fetch(new Request(issuer+'/authorize?'+ordinary));
  assert.equal(basic.status,200);
  assert.doesNotMatch(await basic.text(),/approve-powershell/);
  const approve=async decision=>{
    const query=new URLSearchParams({client_id:'fixture',redirect_uri:'https://client.test/cb',resource,
      scope:scope.join(' '),state:'client-state',response_type:'code',code_challenge:clientChallenge,code_challenge_method:'S256'});
    const page=await worker.fetch(new Request(issuer+'/authorize?'+query));
    assert.equal(page.status,200);
    const headers=page.headers,html=await page.text();
    assert.match(html,/value="approve-powershell"/);
    const handle=html.match(/name="handle" value="([^"]+)"/)[1];
    return worker.fetch(new Request(issuer+'/authorize',{method:'POST',headers:{cookie:cookie(headers)},body:new URLSearchParams({handle,decision})}));
  };
  const denied=await approve('deny');
  assert.deepEqual(logs.mock.calls.map(call=>call.arguments),[
    ['companion_oauth_request','powershell_not_requested'],
    ['companion_oauth_request','powershell_requested']
  ]);
  assert.equal(denied.status,302);
  assert.equal(new URL(denied.headers.get('location')).searchParams.get('error'),'access_denied');
  assert.equal((await approve('approve')).status,403);
  const response=await approve('approve-powershell');
  assert.equal(response.status,302);
  assert.equal(response.headers.getSetCookie().length,2);
  const url=new URL(response.headers.get('location'));
  const callback=()=>new Request(env.GITHUB_OAUTH_REDIRECT_URI+'?code=fixture-code&state='+url.searchParams.get('state'),{headers:{cookie:cookie(response.headers)}});
  let challenge;
  const upstream=t.mock.method(globalThis,'fetch',async(endpoint,options)=>{
    if(endpoint==='https://github.com/login/oauth/access_token'){
      challenge=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(options.body.get('code_verifier')))).toString('base64url');
      return Response.json({token_type:'bearer',access_token:'fixture-opaque-token-12345'});
    }
    return Response.json({id:123});
  });
  const result=await worker.fetch(callback());
  assert.equal(challenge,url.searchParams.get('code_challenge'));
  assert.equal(result.status,302);
  assert.ok(new URL(result.headers.get('location')).searchParams.has('code'));
  const code=new URL(result.headers.get('location')).searchParams.get('code');
  const metadata=await (await worker.fetch(new Request(issuer+'/.well-known/oauth-authorization-server'))).json();
  assert.ok(metadata.scopes_supported.includes('companion:powershell'));
  const {companionMcpProtectedResourceMetadata}=await import('../src/devices/companion-mcp-metadata.js');
  const {checkPowerShellDiscovery}=await import('../scripts/check-companion-powershell-discovery.mjs');
  const settings={...env,AUTH_SERVER:worker,MCP_OAUTH_VALIDATION_MODE:'service-binding',MCP_RESOURCE_URL:resource,
    MCP_OAUTH_ISSUER:issuer,MELITURGOS_USER:'fixture',MCP_OAUTH_OWNER_SUB:'github%3A123',
    MCP_OAUTH_POWERSHELL_OWNER_SUB:'github%3A123',MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:'fixture'};
  for(const [flag,mode] of [['false','auth-only'],['true','enabled']]){
    const doc=await companionMcpProtectedResourceMetadata({...settings,COMPANION_MCP_POWERSHELL_ENABLED:flag}).json();
    assert.deepEqual(checkPowerShellDiscovery(metadata,doc,mode,{requireDesktop:true}).errors,[]);
  }
  const token=await worker.fetch(new Request(metadata.token_endpoint,{method:'POST',body:new URLSearchParams({
    grant_type:'authorization_code',code,code_verifier:verifier,client_id:'fixture',redirect_uri:'https://client.test/cb',resource
  })}));
  assert.equal(token.status,200);
  const {access_token}=await token.json();
  const identity=await worker.validateToken(resource,access_token);
  assert.deepEqual(identity.scope,scope);
  assert.equal(identity.userId,'github%3A123');
  const {dispatchCompanionMcp}=await import('../src/devices/companion-mcp-integration.js');
  const list=async (env,endpoint=resource)=>{
    const response=await dispatchCompanionMcp(new Request(endpoint,{
      method:'POST',headers:{authorization:'Bearer '+access_token,'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})
    }),env);
    assert.equal(response.status,200);
    return (await response.json()).result.tools.map(tool=>tool.name);
  };
  assert.deepEqual(await list(settings),['mel_companion_status','mel_companion_powershell_exec','mel_companion_powershell_wait']);
  assert.deepEqual(await list(settings,resource+'?other=1'),['mel_companion_status']);
  assert.deepEqual(await list({...settings,COMPANION_MCP_POWERSHELL_ENABLED:'false'}),['mel_companion_status']);
  assert.deepEqual(await list({...settings,MCP_OAUTH_POWERSHELL_OWNER_SUB:'github%3A456'}),['mel_companion_status']);
  assert.equal((await worker.fetch(callback())).status,400);
  assert.equal(upstream.mock.callCount(),2);
});

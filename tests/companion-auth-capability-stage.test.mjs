import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  checkCapabilityDiscovery,
  inspectCapabilityDiscovery,
} from '../scripts/check-companion-capability-discovery.mjs';
import { prepareAuthRefreshConfig } from '../scripts/prepare-companion-auth-release.mjs';
import {
  authUploadManifest,
  publishAuthRefresh,
} from '../scripts/publish-companion-auth-release.mjs';

const issuer='https://mel-companion-auth.adrien-lopezcarreras.workers.dev';
const resource='https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const capabilityResource='https://meliturgos.adrien-lopezcarreras.workers.dev/mcp/capabilities';
const ownerScopes=['companion:status','companion:control','offline_access','companion:powershell'];
const capabilityScope='mel:capabilities:full';
const previous='11111111-1111-4111-8111-111111111111';
const candidate='22222222-2222-4222-8222-222222222222';

function oauthDocs({issuerCapability=false,resourceCapability=false,capabilityMetadata=false}={}) {
  return {
    auth:{
      issuer,
      scopes_supported:[...ownerScopes,...(issuerCapability?[capabilityScope]:[])],
    },
    protectedResource:{
      resource,
      authorization_servers:[issuer],
      scopes_supported:[...ownerScopes,...(resourceCapability?[capabilityScope]:[])],
    },
    capabilityMetadata:capabilityMetadata?{
      resource:capabilityResource,
      authorization_servers:[issuer],
      scopes_supported:['companion:status',capabilityScope],
    }:null,
  };
}

function binding(name,text) { return {name,type:'plain_text',text}; }
function settings({powerShell='true',capability='false',includeCapability=true}={}) {
  const template=JSON.parse(readFileSync(new URL('../wrangler.companion-auth.jsonc',import.meta.url),'utf8'));
  const bindings=[
    binding('GITHUB_OAUTH_ENABLED','true'),
    binding('GITHUB_OWNER_USER_ID',template.vars.GITHUB_OWNER_USER_ID),
    binding('GITHUB_OAUTH_REDIRECT_URI',template.vars.GITHUB_OAUTH_REDIRECT_URI),
    binding('GITHUB_OAUTH_CLIENT_ID','fixture-client-id'),
    {name:'OAUTH_KV',type:'kv_namespace',namespace_id:'1234567890abcdef1234567890abcdef'},
    {name:'GITHUB_OAUTH_CLIENT_SECRET',type:'secret_text',text:'must-never-copy'},
    binding('COMPANION_MCP_POWERSHELL_ENABLED',powerShell),
    binding('COMPANION_MCP_HTTP_ENABLED','true'),
    binding('COMPANION_MCP_DESKTOP_ENABLED','true'),
  ];
  if(includeCapability) bindings.push(binding('MEL_CAPABILITY_MCP_OAUTH_ENABLED',capability));
  return {template,snapshot:{success:true,result:{
    compatibility_date:template.compatibility_date,
    compatibility_flags:[...template.compatibility_flags],
    bindings,
  }}};
}

test('CapabilityBus issuer stage preserves status, control and PowerShell scopes while adding only the full scope to issuer metadata',()=>{
  const baseline=oauthDocs();
  const staged=oauthDocs({issuerCapability:true});
  const closed=checkCapabilityDiscovery(
    baseline.auth,baseline.protectedResource,baseline.capabilityMetadata,'disabled',
    {requirePowerShell:true,capabilityHttpStatus:404},
  );
  assert.equal(closed.ok,true);
  const authOnly=checkCapabilityDiscovery(
    staged.auth,staged.protectedResource,null,'auth-only',
    {requirePowerShell:true,capabilityHttpStatus:404},
  );
  assert.equal(authOnly.ok,true);
  assert.equal(authOnly.issuer_capability_scope,true);
  assert.equal(authOnly.resource_capability_scope,false);
  assert.equal(authOnly.resource_closed,true);
  assert.equal(authOnly.powerShell_preserved,true);

  const full=oauthDocs({issuerCapability:true,capabilityMetadata:true});
  const enabled=checkCapabilityDiscovery(
    full.auth,full.protectedResource,full.capabilityMetadata,'enabled',
    {requirePowerShell:true,capabilityHttpStatus:200},
  );
  assert.equal(enabled.ok,true);
  assert.equal(enabled.resource_capability_scope,false);
});

test('CapabilityBus issuer stage rejects lost owner, desktop/control or PowerShell scopes and any early resource opening',()=>{
  const baseline=oauthDocs();
  assert.ok(checkCapabilityDiscovery(baseline.auth,baseline.protectedResource,null,'disabled',{capabilityHttpStatus:404}).ok);
  const noControl=structuredClone(baseline);
  noControl.auth.scopes_supported=noControl.auth.scopes_supported.filter(x=>x!=='companion:control');
  assert.equal(checkCapabilityDiscovery(noControl.auth,noControl.protectedResource,null,'disabled',{capabilityHttpStatus:404}).ok,false);
  const noPowerShell=structuredClone(baseline);
  noPowerShell.protectedResource.scopes_supported=noPowerShell.protectedResource.scopes_supported.filter(x=>x!=='companion:powershell');
  assert.equal(checkCapabilityDiscovery(noPowerShell.auth,noPowerShell.protectedResource,null,'disabled',{capabilityHttpStatus:404}).ok,false);
  const early=oauthDocs({issuerCapability:true,capabilityMetadata:true});
  assert.equal(checkCapabilityDiscovery(early.auth,early.protectedResource,early.capabilityMetadata,'auth-only',{capabilityHttpStatus:200}).ok,false);
  assert.equal(checkCapabilityDiscovery(early.auth,early.protectedResource,null,'auth-only',{capabilityHttpStatus:404}).ok,true);
});

test('CapabilityBus discovery reads only public metadata with redirects disabled and keeps the resource closed',async()=>{
  const docs=oauthDocs({issuerCapability:true});
  const calls=[];
  const fetcher=async(url,options)=>{
    calls.push(String(url));
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    assert.ok(options.signal instanceof AbortSignal);
    if(String(url).includes('.well-known/oauth-authorization-server')) return Response.json(docs.auth);
    if(String(url).endsWith('/.well-known/oauth-protected-resource/mcp')) return Response.json(docs.protectedResource);
    return new Response('unavailable',{status:404});
  };
  const result=await inspectCapabilityDiscovery('auth-only',fetcher,{requirePowerShell:true});
  assert.equal(result.ok,true);
  assert.equal(result.resource_closed,true);
  assert.equal(calls.length,3);
  assert.ok(calls.some(url=>url.endsWith('/.well-known/oauth-protected-resource/mcp/capabilities')));
  await assert.rejects(inspectCapabilityDiscovery('disabled',async()=>new Response(null,{status:503})),/DISCOVERY_HTTP_ERROR/);
});

test('CapabilityBus discovery rejects a resource metadata 200 before the separate resource stage',async()=>{
  const docs=oauthDocs({issuerCapability:true,capabilityMetadata:true});
  const fetcher=async url=>{
    if(String(url).includes('.well-known/oauth-authorization-server')) return Response.json(docs.auth);
    if(String(url).endsWith('/.well-known/oauth-protected-resource/mcp')) return Response.json(docs.protectedResource);
    return Response.json(docs.capabilityMetadata);
  };
  const result=await inspectCapabilityDiscovery('auth-only',fetcher);
  assert.equal(result.ok,false);
  assert.ok(result.errors.includes('CAPABILITY_RESOURCE_OPEN_BEFORE_RESOURCE_STAGE'));
});

test('OAuth Worker snapshot accepts the already-enabled PowerShell scope and rejects CapabilityBus drift before upload',()=>{
  const live=settings({powerShell:'true',capability:'false',includeCapability:false});
  const prepared=prepareAuthRefreshConfig(live.template,live.snapshot,{expectedPowerShell:true,expectedCapabilityOAuth:false});
  assert.equal(prepared.vars.COMPANION_MCP_POWERSHELL_ENABLED,'true');
  assert.equal(prepared.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED,'false');
  assert.equal(prepared.capabilityFlagPresent,false);
  assert.equal(prepared.kv_namespaces[0].id,'1234567890abcdef1234567890abcdef');
  assert.doesNotMatch(JSON.stringify(prepared),/must-never-copy/);

  const explicitFalse=settings({powerShell:'true',capability:'false',includeCapability:true});
  const existing=prepareAuthRefreshConfig(explicitFalse.template,explicitFalse.snapshot,{expectedPowerShell:true,expectedCapabilityOAuth:false});
  assert.equal(existing.capabilityFlagPresent,true);

  assert.throws(
    ()=>prepareAuthRefreshConfig(live.template,live.snapshot,{expectedPowerShell:false,expectedCapabilityOAuth:false}),
    /AUTH_POWERSHELL_ALREADY_ENABLED/,
  );
  assert.throws(
    ()=>prepareAuthRefreshConfig(live.template,settings({powerShell:'true',capability:'true'}).snapshot,{expectedPowerShell:true,expectedCapabilityOAuth:false}),
    /AUTH_CAPABILITY_SCOPE_ALREADY_ENABLED/,
  );
  assert.throws(
    ()=>prepareAuthRefreshConfig(live.template,settings({powerShell:'false',capability:'false'}).snapshot,{expectedPowerShell:true,expectedCapabilityOAuth:false}),
    /AUTH_POWERSHELL_NOT_ENABLED/,
  );
});

test('OAuth candidate manifest adds only issuer scope and preserves PowerShell while stripping publisher metadata',()=>{
  const config={
    name:'mel-companion-auth',
    main:'src/companion-auth/index.js',
    capabilityFlagPresent:true,
    powerShellFlagPresent:true,
    vars:{
      GITHUB_OAUTH_ENABLED:'true',
      COMPANION_MCP_POWERSHELL_ENABLED:'true',
      MEL_CAPABILITY_MCP_OAUTH_ENABLED:'true',
    },
  };
  const manifest=authUploadManifest(config,{preview_urls:false});
  assert.equal(manifest.vars.COMPANION_MCP_POWERSHELL_ENABLED,'true');
  assert.equal(manifest.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED,'true');
  assert.equal(manifest.preview_urls,false);
  assert.equal(Object.hasOwn(manifest,'capabilityFlagPresent'),false);
  assert.equal(Object.hasOwn(manifest,'powerShellFlagPresent'),false);
  assert.doesNotMatch(JSON.stringify(manifest),/publisherFlagPresent/);

  const absent=authUploadManifest({
    name:'mel-companion-auth',main:'src/companion-auth/index.js',
    capabilityFlagPresent:false,
    vars:{COMPANION_MCP_POWERSHELL_ENABLED:'true',MEL_CAPABILITY_MCP_OAUTH_ENABLED:'false'},
  },{});
  assert.equal(absent.vars.COMPANION_MCP_POWERSHELL_ENABLED,'true');
  assert.equal(Object.hasOwn(absent.vars,'MEL_CAPABILITY_MCP_OAUTH_ENABLED'),false);
});

test('CapabilityBus issuer publication is separately staged and preserves the exact PowerShell state',async()=>{
  const original={
    capabilityFlagPresent:false,
    vars:{COMPANION_MCP_POWERSHELL_ENABLED:'true',MEL_CAPABILITY_MCP_OAUTH_ENABLED:'false'},
  };
  let active=previous;
  let uploadedConfig=null;
  const calls=[];
  const result=await publishAuthRefresh({
    stageCapabilityBus:true,
    inspect:async()=>({previousVersion:previous,config:structuredClone(original)}),
    discovery:async()=>{calls.push('discovery');return {ok:true,expected:'disabled'};},
    upload:async config=>{calls.push('upload');uploadedConfig=structuredClone(config);return candidate;},
    inspectCandidate:async(id,config)=>{assert.equal(id,candidate);return structuredClone(config);},
    activate:async id=>{calls.push('activate');active=id;},
    active:async()=>active,
    verify:async(id,config)=>{calls.push('verify');assert.equal(id,candidate);assert.equal(config.vars.COMPANION_MCP_POWERSHELL_ENABLED,'true');assert.equal(config.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED,'true');},
    restore:async id=>{calls.push('restore');active=id;},
  });
  assert.equal(result.candidate,candidate);
  assert.deepEqual(calls,['discovery','upload','discovery','activate','verify']);
  assert.equal(uploadedConfig.vars.COMPANION_MCP_POWERSHELL_ENABLED,'true');
  assert.equal(uploadedConfig.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED,'true');
  assert.equal(uploadedConfig.capabilityFlagPresent,true);
  assert.equal(active,candidate);
});

test('CapabilityBus issuer publication refuses missing PowerShell preservation and an already-enabled full scope before upload',async()=>{
  const previousConfig={capabilityFlagPresent:false,vars:{COMPANION_MCP_POWERSHELL_ENABLED:'false',MEL_CAPABILITY_MCP_OAUTH_ENABLED:'false'}};
  let uploads=0;
  const base={
    inspect:async()=>({previousVersion:previous,config:previousConfig}),
    discovery:async()=>({ok:true}),
    upload:async()=>{uploads++;return candidate;},
    inspectCandidate:async(_id,config)=>config,
    activate:async()=>{},
    active:async()=>previous,
    verify:async()=>{},
    restore:async()=>{},
  };
  await assert.rejects(publishAuthRefresh({...base,stageCapabilityBus:true}),/AUTH_CAPABILITY_STAGE_BASELINE_INVALID/);
  assert.equal(uploads,0);

  const enabled={capabilityFlagPresent:true,vars:{COMPANION_MCP_POWERSHELL_ENABLED:'true',MEL_CAPABILITY_MCP_OAUTH_ENABLED:'true'}};
  await assert.rejects(publishAuthRefresh({...base,inspect:async()=>({previousVersion:previous,config:enabled}),stageCapabilityBus:true}),/AUTH_CAPABILITY_STAGE_BASELINE_INVALID/);
  assert.equal(uploads,0);
});

test('CapabilityBus issuer stage rolls back only its own candidate after a failed post-promotion proof',async()=>{
  const original={capabilityFlagPresent:false,vars:{COMPANION_MCP_POWERSHELL_ENABLED:'true',MEL_CAPABILITY_MCP_OAUTH_ENABLED:'false'}};
  let active=previous;
  const actions=[];
  await assert.rejects(publishAuthRefresh({
    stageCapabilityBus:true,
    inspect:async()=>({previousVersion:previous,config:structuredClone(original)}),
    discovery:async()=>({ok:true}),
    upload:async()=>candidate,
    inspectCandidate:async(_id,config)=>config,
    activate:async()=>{active=candidate;actions.push('activate');},
    active:async()=>active,
    verify:async(_id,config)=>{actions.push(config.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED);if(config.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED==='true')throw new Error('proof failed');},
    restore:async id=>{actions.push('rollback');active=id;},
  }),/AUTH_PROMOTION_FAILED_ROLLBACK_VERIFIED/);
  assert.deepEqual(actions,['activate','true','rollback','false']);
  assert.equal(active,previous);
});


test('legacy PowerShell stage still starts disabled and never enables the CapabilityBus scope',async()=>{
  const original={capabilityFlagPresent:false,vars:{
    COMPANION_MCP_POWERSHELL_ENABLED:'false',
    MEL_CAPABILITY_MCP_OAUTH_ENABLED:'false',
  }};
  let active=previous;
  let candidateConfig;
  const result=await publishAuthRefresh({
    stagePowerShell:true,
    inspect:async()=>({previousVersion:previous,config:structuredClone(original)}),
    discovery:async()=>({ok:true}),
    upload:async config=>{candidateConfig=structuredClone(config);return candidate;},
    inspectCandidate:async(_id,config)=>structuredClone(config),
    activate:async id=>{active=id;},
    active:async()=>active,
    verify:async(id,config)=>{
      assert.equal(id,candidate);
      assert.equal(config.vars.COMPANION_MCP_POWERSHELL_ENABLED,'true');
      assert.equal(config.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED,'false');
    },
    restore:async id=>{active=id;},
  });
  assert.equal(result.candidate,candidate);
  assert.equal(candidateConfig.vars.COMPANION_MCP_POWERSHELL_ENABLED,'true');
  assert.equal(candidateConfig.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED,'false');
});

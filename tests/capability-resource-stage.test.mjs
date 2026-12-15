import test from 'node:test';
import assert from 'node:assert/strict';
import {
  verifyCapabilityResourceSettings,
  inspectCapabilityResourceVersion,
} from '../scripts/check-capability-resource-stage.mjs';

const canonical={
  name:'meliturgos',
  vars:{
    MCP_RESOURCE_URL:'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp',
    MEL_CAPABILITY_MCP_RESOURCE_URL:'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp/capabilities',
    MCP_OAUTH_ISSUER:'https://mel-companion-auth.adrien-lopezcarreras.workers.dev',
    MCP_OAUTH_OWNER_SUB:'github%3A325292704',
    MCP_OAUTH_VALIDATION_MODE:'service-binding',
    MELITURGOS_USER:'adrien',
    COMPANION_MCP_HTTP_ENABLED:'true',
    COMPANION_MCP_DESKTOP_ENABLED:'false',
    COMPANION_SIGNED_PROPOSALS_ENABLED:'true',
    MEL_CAPABILITY_MCP_ENABLED:'false',
    MEL_CAPABILITY_MCP_HTTP_ENABLED:'false',
    MEL_CAPABILITY_MCP_OAUTH_ENABLED:'false',
  },
};
function binding(name,text){return {name,type:'plain_text',text};}
function settings(overrides={}){
  const bindings=[
    binding('MCP_RESOURCE_URL',canonical.vars.MCP_RESOURCE_URL),
    binding('MEL_CAPABILITY_MCP_RESOURCE_URL',canonical.vars.MEL_CAPABILITY_MCP_RESOURCE_URL),
    binding('MCP_OAUTH_ISSUER',canonical.vars.MCP_OAUTH_ISSUER),
    binding('MCP_OAUTH_OWNER_SUB',canonical.vars.MCP_OAUTH_OWNER_SUB),
    binding('MCP_OAUTH_VALIDATION_MODE','service-binding'),
    binding('MELITURGOS_USER','adrien'),
    binding('MEL_CAPABILITY_MCP_ENABLED','false'),
    binding('MEL_CAPABILITY_MCP_HTTP_ENABLED','false'),
    binding('MEL_CAPABILITY_MCP_OAUTH_ENABLED','false'),
    binding('COMPANION_MCP_HTTP_ENABLED','true'),
    binding('COMPANION_MCP_DESKTOP_ENABLED','false'),
    binding('COMPANION_SIGNED_PROPOSALS_ENABLED','true'),
    binding('COMPANION_MCP_POWERSHELL_ENABLED','true'),
    binding('MCP_OAUTH_POWERSHELL_OWNER_SUB','github%3A325292704'),
    binding('MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID','adrien'),
    {name:'AUTH_SERVER',type:'service',service:'mel-companion-auth'},
    {name:'DB',type:'d1',database_id:'hidden'},
    {name:'MEDIA_BUCKET',type:'r2_bucket',bucket_name:'hidden'},
    {name:'ASSETS',type:'assets'},
    {name:'COMPANION_PROPOSAL_WAKE',type:'durable_object_namespace',class_name:'CompanionProposalWake',namespace_id:'a'.repeat(32)},
    {name:'PRIVATE_VALUE',type:'secret_text',text:'must-not-be-read'},
  ];
  for(const [name,value] of Object.entries(overrides)){
    const index=bindings.findIndex(x=>x.name===name);
    if(index>=0)bindings[index]=value;
    else bindings.push(value);
  }
  return {success:true,result:{bindings}};
}

test('CapabilityBus resource baseline keeps both feature flags off and preserves existing Companion and PowerShell policy',()=>{
  const result=verifyCapabilityResourceSettings(settings(),canonical);
  assert.equal(result.capability_flags_closed,true);
  assert.equal(result.companion_policy_preserved,true);
  assert.equal(result.powershell_enabled,true);
  assert.equal(result.powershell_owner_mapping_verified,true);
  assert.equal(result.resource_inventory.assets,1);
  assert.equal(result.resource_inventory.durable_objects,1);
  assert.equal(result.resource_inventory.d1,1);
  assert.equal(result.resource_inventory.r2,1);
  assert.equal(result.activation_approved,false);
  assert.equal(result.consent_verified,false);
  assert.equal(result.execution_verified,false);
  assert.doesNotMatch(JSON.stringify(result),/must-not-be-read|hidden|PRIVATE_VALUE/);
});

test('CapabilityBus baseline refuses any enabled flag, wrong issuer, audience, owner or service binding',()=>{
  for(const name of ['MEL_CAPABILITY_MCP_ENABLED','MEL_CAPABILITY_MCP_HTTP_ENABLED','MEL_CAPABILITY_MCP_OAUTH_ENABLED']){
    const b=settings({[name]:binding(name,'true')});
    assert.throws(()=>verifyCapabilityResourceSettings(b,canonical),/CAPABILITY_RESOURCE_NOT_CLOSED/);
  }
  assert.throws(()=>verifyCapabilityResourceSettings(settings({MCP_RESOURCE_URL:binding('MCP_RESOURCE_URL','https://wrong.test/mcp')}),canonical),/CAPABILITY_RESOURCE_OAUTH_CONFIGURATION_MISMATCH/);
  assert.throws(()=>verifyCapabilityResourceSettings(settings({MCP_OAUTH_OWNER_SUB:binding('MCP_OAUTH_OWNER_SUB','github%3Aother')}),canonical),/CAPABILITY_RESOURCE_OWNER_MAPPING_MISMATCH/);
  assert.throws(()=>verifyCapabilityResourceSettings(settings({AUTH_SERVER:{name:'AUTH_SERVER',type:'service',service:'other'}}),canonical),/CAPABILITY_RESOURCE_AUTH_BINDING_MISMATCH/);
});

test('CapabilityBus baseline fails closed on Companion or existing PowerShell policy drift',()=>{
  assert.throws(()=>verifyCapabilityResourceSettings(settings({COMPANION_MCP_HTTP_ENABLED:binding('COMPANION_MCP_HTTP_ENABLED','false')}),canonical),/CAPABILITY_RESOURCE_EXISTING_COMPANION_POLICY_DRIFT/);
  assert.throws(()=>verifyCapabilityResourceSettings(settings({COMPANION_MCP_DESKTOP_ENABLED:binding('COMPANION_MCP_DESKTOP_ENABLED','true')}),canonical),/CAPABILITY_RESOURCE_EXISTING_COMPANION_POLICY_DRIFT/);
  assert.throws(()=>verifyCapabilityResourceSettings(settings({COMPANION_MCP_POWERSHELL_ENABLED:binding('COMPANION_MCP_POWERSHELL_ENABLED','sometimes')}),canonical),/CAPABILITY_RESOURCE_POWERSHELL_FLAG_INVALID/);
  assert.throws(()=>verifyCapabilityResourceSettings(settings({MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:binding('MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID','other')}),canonical),/CAPABILITY_RESOURCE_POWERSHELL_MAPPING_MISMATCH/);
});

test('CapabilityBus version proof hashes module bytes and inventories assets and stateful bindings without exposing values',()=>{
  const version='11111111-1111-4111-8111-111111111111';
  const module={name:'index.js',content_type:'application/javascript+module',content_base64:Buffer.from('export default { fetch(){ return new Response("ok") } }').toString('base64')};
  const result=inspectCapabilityResourceVersion({
    success:true,
    result:{id:version,resources:{
      bindings:[
        {name:'ASSETS',type:'assets'},
        {name:'COMPANION_PROPOSAL_WAKE',type:'durable_object_namespace',class_name:'CompanionProposalWake'},
        {name:'DB',type:'d1'},
      ],
      script_runtime:{compatibility_date:'2026-12-01',compatibility_flags:['nodejs_compat']},
      assets:{config:{html_handling:'auto-trailing-slash'}},
    }},
  },{success:true,result:{id:version,main_module:'index.js',modules:[module]}},{expectedVersion:version});
  assert.equal(result.main_module_present,true);
  assert.equal(result.module_count,1);
  assert.equal(result.resource_state_inventory.asset_bindings,1);
  assert.equal(result.resource_state_inventory.durable_object_namespaces,1);
  assert.equal(result.resource_state_inventory.d1_bindings,1);
  assert.match(result.module_inventory_sha256,/^[a-f0-9]{64}$/);
  assert.match(result.runtime_metadata_sha256,/^[a-f0-9]{64}$/);
  assert.equal(result.code_identity_verified,false);
  assert.equal(result.asset_content_verified,false);
  assert.equal(result.durable_data_verified,false);
  assert.equal(result.activation_approved,false);
});

test('CapabilityBus version proof rejects invalid module payloads and version drift',()=>{
  const version='11111111-1111-4111-8111-111111111111';
  const base={success:true,result:{id:version,resources:{bindings:[],script_runtime:{compatibility_date:'2026-12-01',compatibility_flags:[]}}}};
  const module={success:true,result:{id:version,main_module:'index.js',modules:[{name:'index.js',content_type:'application/javascript+module',content_base64:Buffer.from('x').toString('base64') }]}};
  assert.throws(()=>inspectCapabilityResourceVersion({...base,result:{...base.result,id:'22222222-2222-4222-8222-222222222222'}},module,{expectedVersion:version}),/CAPABILITY_RESOURCE_VERSION_INVALID/);
  const invalid=structuredClone(module);invalid.result.modules[0].content_base64='not-base64';
  assert.throws(()=>inspectCapabilityResourceVersion(base,invalid,{expectedVersion:version}),/CAPABILITY_RESOURCE_MODULE_INVALID/);
});

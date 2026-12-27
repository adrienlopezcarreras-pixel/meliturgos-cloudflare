import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet } from '../src/pages/full-interface-v2.js';
import { handleShardVaultStatus } from '../src/pages/shardvault-status.js';

test('memory UI exposes ShardVault status and manual snapshot without duplicating Internet discovery', async () => {
  const response = await onRequestGet();
  const html = await response.text();
  assert.match(html, /id="shardVaultSnapshot"/);
  assert.match(html, /Sauvegarder maintenant/);
  assert.match(html, /\/api\/gen2\/shardvault\/snapshot/);
  assert.match(html, /href="\/shardvault"/);
  assert.match(html, /Explorer les sauvegardes et Internet/);
  assert.doesNotMatch(html, /id="shardVaultSearch"/);
});

test('ShardVault dedicated status page does not start search or code sync on page load', async () => {
  const response = await handleShardVaultStatus(new Request('https://mel.invalid/shardvault'), {});
  const html = await response.text();
  assert.match(html, /Mode lecture/);
  assert.doesNotMatch(html, /autoRepairStarted|autoCodeSyncStarted/);
  assert.doesNotMatch(html, /setTimeout\(\(\)=>search\(\),250\)/);
  assert.doesNotMatch(html, /setTimeout\(\(\)=>syncCodeExternal/);
  assert.match(html, /\$\('search'\)\.onclick=search/);
});

test('actual disabled and missing configuration statuses never imply storage or recovery',async()=>{
 const {shardVaultStatusPresentation}=await import('../src/pages/professor-diagnostic-labels.js');
 const request=new Request('https://mel.invalid/api/gen2/shardvault/status');
 const disabled=await (await handleShardVaultStatus(request,{})).json();
 const missing=await (await handleShardVaultStatus(request,{MEL_SHARDVAULT_ENABLED:'true',MELITURGOS_PASSWORD:'isolated-test'})).json();
 assert.equal(disabled.status,'DISABLED');assert.equal(missing.status,'CONFIG_MISSING');
 for(const [data,label] of [[disabled,'DÉSACTIVÉ'],[missing,'CONFIGURATION MANQUANTE']]){
  const p=shardVaultStatusPresentation(data);assert.equal(p.label,label);assert.equal(p.available,false);assert.equal(p.externalCount,null);assert.equal(p.healthVerified,false);assert.notEqual(p.kind,'good');
 }
});

test('ShardVault health presentation requires coherent observed fragments, not ok or ONLINE alone',async()=>{
 const {shardVaultStatusPresentation:p}=await import('../src/pages/professor-diagnostic-labels.js');
 const base={ok:true,enabled:true,status:'ONLINE',latest:{snapshot_id:'isolated'},selected_endpoints:[{id:'one',backend:'http',active:true}]};
 assert.equal(p({...base,status:'NO_SNAPSHOT'}).label,'AUCUN SNAPSHOT');
 assert.equal(p(base).label,'RÉCUPÉRATION NON VÉRIFIÉE');
 for(const health of [{healthy_shards:2,total_shards:7,data_shards:4,recoverable:true},{healthy_shards:8,total_shards:7,data_shards:4,recoverable:true},{healthy_shards:'5',total_shards:7,data_shards:4,recoverable:true}])assert.equal(p({...base,health}).healthVerified,false);
 assert.equal(p({...base,health:{healthy_shards:2,total_shards:7,data_shards:4,recoverable:false}}).label,'DÉGRADÉ');
 assert.equal(p({...base,health:{healthy_shards:5,total_shards:7,data_shards:4,recoverable:true}}).label,'RÉCUPÉRABLE');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readHistoricalFenceVersion,compareHistoricalFenceReleaseVersions,allowAutomaticHistoricalFenceRollback} from '../scripts/companion-historical-fence-release-policy.mjs';
const inactive={resources:{bindings:[{name:'DB',type:'d1'}]}};
const ns='a'.repeat(32),epoch='b'.repeat(32);
const active=(n=ns,e=epoch)=>({resources:{bindings:[
  {name:'COMPANION_HISTORICAL_FENCE_REGISTRY',type:'durable_object_namespace',class_name:'CompanionHistoricalFenceRegistry',namespace_id:n},
  {name:'COMPANION_HISTORICAL_FENCE_REQUIRED',type:'plain_text',text:'true'},
  {name:'COMPANION_HISTORICAL_FENCE_EPOCH',type:'plain_text',text:e}
]}});
test('absence is inactive only with an explicit valid version binding list',()=>{
  assert.deepEqual(readHistoricalFenceVersion(inactive),{ok:true,active:false});
  for(const v of [null,{}, {resources:{bindings:null}},{resources:{bindings:[null]}},{resources:{bindings:[{}]}}])
    assert.equal(readHistoricalFenceVersion(v).code,'HISTORICAL_RELEASE_VERSION_UNVERIFIED');
});
test('any partial active config or duplicate binding fails closed',()=>{
  for(const index of [0,1,2]){
    const v=active();v.resources.bindings.splice(index,1);
    assert.equal(readHistoricalFenceVersion(v).ok,false);
  }
  const v=active();v.resources.bindings.push(v.resources.bindings[0]);
  assert.equal(readHistoricalFenceVersion(v).ok,false);
  assert.equal(readHistoricalFenceVersion(active('invalid')).ok,false);
});
test('activation, namespace change, epoch change and loss of binding require intervention',()=>{
  assert.equal(compareHistoricalFenceReleaseVersions(inactive,active()).code,'HISTORICAL_RELEASE_ACTIVATION_REQUIRES_PROOF');
  for(const v of [inactive,active('c'.repeat(32)),active(ns,'c'.repeat(32))])
    assert.equal(compareHistoricalFenceReleaseVersions(active(),v).code,'HISTORICAL_RELEASE_CONTINUITY_REQUIRED');
});
test('ordinary forward versions preserve independently pinned identity',()=>{
  assert.deepEqual(compareHistoricalFenceReleaseVersions(inactive,inactive),{ok:true,active:false});
  assert.deepEqual(compareHistoricalFenceReleaseVersions(active(),active()),{ok:true,active:true});
});
test('automatic rollback is denied even with matching active identity',()=>{
  assert.deepEqual(allowAutomaticHistoricalFenceRollback(inactive,inactive),{ok:true,active:false});
  assert.equal(allowAutomaticHistoricalFenceRollback(active(),active()).code,'HISTORICAL_RELEASE_ROLLBACK_REQUIRES_PROOF');
  assert.equal(allowAutomaticHistoricalFenceRollback(active(),inactive).ok,false);
  assert.equal(allowAutomaticHistoricalFenceRollback(null,inactive).ok,false);
});

const {compareHistoricalFenceReleaseConfig,inspectHistoricalFenceRelease}=await import('../scripts/companion-historical-fence-release-policy.mjs');
const configOff={vars:{},durable_objects:{bindings:[]},migrations:[]};
const configOn={vars:{COMPANION_HISTORICAL_FENCE_REQUIRED:'true',COMPANION_HISTORICAL_FENCE_EPOCH:epoch},durable_objects:{bindings:[{name:'COMPANION_HISTORICAL_FENCE_REGISTRY',class_name:'CompanionHistoricalFenceRegistry'}]},migrations:[{tag:'companion-historical-fence-v1',new_sqlite_classes:['CompanionHistoricalFenceRegistry']}]};
test('predeploy compares only production configuration and requires explicit activation',()=>{
  assert.deepEqual(compareHistoricalFenceReleaseConfig(inactive,{...configOff,env:{preview:configOn}}),{ok:true,active:false});
  assert.equal(compareHistoricalFenceReleaseConfig(inactive,configOn).code,'HISTORICAL_RELEASE_ACTIVATION_REQUIRES_PROOF');
  assert.deepEqual(compareHistoricalFenceReleaseConfig(active(),configOn),{ok:true,active:true});
  assert.equal(compareHistoricalFenceReleaseConfig(active(),configOff).code,'HISTORICAL_RELEASE_CONTINUITY_REQUIRED');
  assert.equal(compareHistoricalFenceReleaseConfig(active(),{...configOn,migrations:[...configOn.migrations,{tag:'bad',deleted_classes:['CompanionHistoricalFenceRegistry']}]}).ok,false);
});
test('live guard reads exact stable version metadata twice and performs no mutations',async()=>{
  const previousVersion='00000000-0000-0000-0000-000000000001';
  const currentVersion='00000000-0000-0000-0000-000000000002';
  const common={accountId:'1'.repeat(32),apiToken:'synthetic',previousVersion};
  function fixture(current,rows,changed=false){
    let reads=0;
    return async(url,init)=>{
      assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
      if(url.endsWith('/deployments')){
        reads++;
        return Response.json({success:true,result:[{versions:[{version_id:changed&&reads===2?previousVersion:current,percentage:100}]}]});
      }
      const id=url.split('/').at(-1);
      return Response.json({success:true,result:{...rows[id],id}});
    };
  }
  const off={[previousVersion]:inactive,[currentVersion]:inactive};
  assert.deepEqual(await inspectHistoricalFenceRelease({...common,phase:'predeploy',config:configOff,fetchImpl:fixture(previousVersion,off)}),{ok:true,active:false});
  assert.deepEqual(await inspectHistoricalFenceRelease({...common,phase:'verify',fetchImpl:fixture(currentVersion,off)}),{ok:true,active:false});
  assert.equal((await inspectHistoricalFenceRelease({...common,phase:'rollback',fetchImpl:fixture(currentVersion,{...off,[currentVersion]:active()})})).ok,false);
  assert.equal((await inspectHistoricalFenceRelease({...common,phase:'verify',fetchImpl:fixture(currentVersion,off,true)})).ok,false);
  assert.equal((await inspectHistoricalFenceRelease({...common,phase:'predeploy',config:configOff,fetchImpl:fixture(currentVersion,off)})).ok,false);
  assert.equal((await inspectHistoricalFenceRelease({...common,phase:'rollback',fetchImpl:async()=>new Response('',{status:403})})).ok,false);
});

test('ordinary releases refuse production bootstrap bindings and bootstrap switches, including rollback',()=>{
 const name='COMPANION_HISTORICAL_FENCE_BOOTSTRAP';
 const binding={name,type:'durable_object_namespace',class_name:'CompanionHistoricalFenceRegistry',namespace_id:ns};
 const staged={resources:{bindings:[...inactive.resources.bindings,binding]}};
 const aliased={resources:{bindings:[{...binding,name:'OTHER_REGISTRY_ALIAS'}]}};
 const stagedConfig={...configOff,durable_objects:{bindings:[{name,class_name:'CompanionHistoricalFenceRegistry'}]}};
 const error='HISTORICAL_RELEASE_BOOTSTRAP_REQUIRES_DEDICATED_PROCEDURE';
 for(const v of [staged,aliased,{resources:{bindings:[{name:'COMPANION_HISTORICAL_FENCE_BOOTSTRAP_ALLOWED',type:'plain_text',text:'false'}]}}]){
  assert.equal(readHistoricalFenceVersion(v).code,error);
  assert.equal(compareHistoricalFenceReleaseVersions(inactive,v).code,error);
  assert.equal(compareHistoricalFenceReleaseVersions(v,inactive).code,error);
  assert.equal(allowAutomaticHistoricalFenceRollback(v,inactive).code,error);
 }
 for(const config of [stagedConfig,{...configOff,vars:{COMPANION_HISTORICAL_FENCE_BOOTSTRAP_EPOCH:epoch}},
  {...configOff,durable_objects:{bindings:[{name:'OTHER_REGISTRY_ALIAS',class_name:'CompanionHistoricalFenceRegistry'}]}}]){
  assert.equal(compareHistoricalFenceReleaseConfig(inactive,config).code,error);
 }
 assert.deepEqual(compareHistoricalFenceReleaseConfig(inactive,{...configOff,env:{preview:stagedConfig}}),{ok:true,active:false});
});

test('forward verification retries only transient metadata reads with an unchanged stable version pin',async()=>{
 const previousVersion='00000000-0000-0000-0000-000000000001';
 const currentVersion='00000000-0000-0000-0000-000000000002';
 const common={phase:'verify',accountId:'1'.repeat(32),apiToken:'synthetic',previousVersion};
 function scenario(status,{drift=false,wrongId=false,never=false,phase='verify',changedRegistry=false}={}){
  let currentReads=0,pins=0;const delays=[];
  const fetchImpl=async(url,init)=>{
   assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
   if(url.endsWith('/deployments')){
    pins++;
    return Response.json({success:true,result:[{versions:[{version_id:drift&&pins>1?previousVersion:currentVersion,percentage:100}]}]});
   }
   const id=url.split('/').at(-1);
   if(id===currentVersion){
    currentReads++;
    if(status&&(currentReads===1||never))return new Response('',{status});
    return Response.json({success:true,result:{...(changedRegistry?active():inactive),id:wrongId?previousVersion:id}});
   }
   return Response.json({success:true,result:{...inactive,id}});
  };
  return {run:()=>inspectHistoricalFenceRelease({...common,phase,fetchImpl,delay:async ms=>{delays.push(ms)}}),counts:()=>({currentReads,pins,delays})};
 }
 for(const status of [404,429,503]){
  const s=scenario(status);
  assert.deepEqual(await s.run(),{ok:true,active:false});
  assert.deepEqual(s.counts(),{currentReads:2,pins:3,delays:[500]});
 }
 const denied=scenario(403);
 assert.equal((await denied.run()).detail,'CURRENT_HTTP_403');
 assert.deepEqual(denied.counts().delays,[]);
 const wrong=scenario(0,{wrongId:true});
 assert.equal((await wrong.run()).detail,'CURRENT_VERSION_ID_MISMATCH');
 assert.deepEqual(wrong.counts().delays,[]);
 const drift=scenario(404,{drift:true});
 assert.equal((await drift.run()).ok,false);
 assert.equal(drift.counts().currentReads,1);
 const never=scenario(404,{never:true});
 assert.equal((await never.run()).ok,false);
 assert.deepEqual(never.counts().delays,[500,1000]);
 assert.equal(never.counts().currentReads,3);
 const rollback=scenario(404,{phase:'rollback'});
 assert.equal((await rollback.run()).ok,false);
 assert.deepEqual(rollback.counts().delays,[]);
 const changed=scenario(404,{changedRegistry:true});
 assert.equal((await changed.run()).code,'HISTORICAL_RELEASE_ACTIVATION_REQUIRES_PROOF');
});

test('previous metadata retry is pinned; malformed metadata and predeploy never retry',async()=>{
 const previousVersion='00000000-0000-0000-0000-000000000001';
 const currentVersion='00000000-0000-0000-0000-000000000002';
 const common={phase:'verify',accountId:'1'.repeat(32),apiToken:'synthetic',previousVersion};
 function scenario(mode){
  let pins=0,previousReads=0,currentReads=0;const delays=[];
  const fetchImpl=async(url,init)=>{
   assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
   if(url.endsWith('/deployments')){
    pins++;
    const id=mode==='predeploy'?previousVersion:mode==='previous-drift'&&pins>1?previousVersion:currentVersion;
    return Response.json({success:true,result:[{versions:[{version_id:id,percentage:100}]}]});
   }
   const id=url.split('/').at(-1);
   if(id===previousVersion){
    previousReads++;
    if(mode==='predeploy'||mode==='previous-drift'&&previousReads===1)return new Response('',{status:404});
    if(mode==='transport'&&previousReads===1)throw new Error('private transport detail');
   }else{
    currentReads++;
    if(mode==='malformed')return new Response('not json');
    if(mode==='invalid-result')return Response.json({success:false,result:null});
   }
   return Response.json({success:true,result:{...inactive,id}});
  };
  return {run:()=>inspectHistoricalFenceRelease({...common,phase:mode==='predeploy'?'predeploy':'verify',config:configOff,fetchImpl,delay:async ms=>delays.push(ms)}),counts:()=>({pins,previousReads,currentReads,delays})};
 }
 const transport=scenario('transport');
 assert.deepEqual(await transport.run(),{ok:true,active:false});
 assert.deepEqual(transport.counts(),{pins:3,previousReads:2,currentReads:1,delays:[500]});
 const drift=scenario('previous-drift');
 assert.equal((await drift.run()).detail,'PREVIOUS_DEPLOYMENT_PIN_LOST');
 assert.equal(drift.counts().previousReads,1);
 for(const [mode,detail] of [['malformed','CURRENT_INVALID_JSON'],['invalid-result','CURRENT_API_RESULT_UNVERIFIED'],['predeploy','CURRENT_HTTP_404']]){
  const s=scenario(mode);
  const verdict=await s.run();
  assert.equal(verdict.ok,false);
  assert.equal(verdict.detail,detail);
  assert.deepEqual(s.counts().delays,[]);
 }
});

test('exact malformed binding inventories identify the failing version without raw response data',async()=>{
 const previousVersion='00000000-0000-0000-0000-000000000001';
 const currentVersion='00000000-0000-0000-0000-000000000002';
 const common={phase:'verify',accountId:'1'.repeat(32),apiToken:'synthetic',previousVersion,delay:async()=>{}};
 for(const [badId,bindings,reason] of [[currentVersion,undefined,'CURRENT_BINDINGS_MISSING'],[currentVersion,{},'CURRENT_BINDINGS_NOT_ARRAY'],[previousVersion,[{name:'PRIVATE_VALUE'}],'PREVIOUS_BINDING_ENTRY_INVALID']]){
  const verdict=await inspectHistoricalFenceRelease({...common,fetchImpl:async url=>{
   if(url.endsWith('/deployments'))return Response.json({success:true,result:[{versions:[{version_id:currentVersion,percentage:100}]}]});
   const id=url.split('/').at(-1);
   return Response.json({success:true,result:id===badId?{id,resources:{bindings}}:{...inactive,id}});
  }});
  assert.deepEqual(verdict,{ok:false,code:'HISTORICAL_RELEASE_VERSION_UNVERIFIED',detail:reason});
  assert.ok(!JSON.stringify(verdict).includes('PRIVATE_VALUE'));
 }
});

test('modern exact version adapter is opt-in only, pins deployment and compares both representations',async()=>{
 const previousVersion='00000000-0000-0000-0000-000000000001';
 const currentVersion='00000000-0000-0000-0000-000000000002';
 const common={phase:'verify',accountId:'1'.repeat(32),apiToken:'synthetic',previousVersion,delay:async()=>{}};
 function fixture(mode){
  let reads=0,pins=0;
  const fetchImpl=async(url,init)=>{
   assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
   if(url.endsWith('/deployments')){
    pins++;
    return Response.json({success:true,result:[{versions:[{version_id:mode==='drift'&&pins>1?previousVersion:currentVersion,percentage:100}]}]});
   }
   const id=url.split('/').at(-1);
   if(url.includes('/workers/workers/')){
    reads++;
    const bindings=mode==='duplicate'?[{name:'B',type:'plain_text',text:'a'},{name:'B',type:'plain_text',text:'a'}]:
     mode==='inherit'?[{name:'B',type:'inherit'}]:mode==='active'&&id===currentVersion?active().resources.bindings:[{name:'B',type:'plain_text',text:'a'}];
    const env=Object.fromEntries(bindings.map(({name,...entry})=>[name,entry]));
    if(mode==='conflict')env.B={type:'plain_text',text:'different'};
    return Response.json({success:true,result:{id:mode==='wrong-id'?previousVersion:id,bindings,...(mode==='missing-env'?{}:{env})}});
   }
   if(mode==='auth')return new Response('',{status:403});
   if(mode==='notfound')return new Response('',{status:404});
   if(mode==='malformed')return Response.json({success:true,result:{id,resources:{bindings:{}}}});
   return Response.json({success:true,result:{id,resources:{}}});
  };
  return {run:extra=>inspectHistoricalFenceRelease({...common,fetchImpl,...extra}),reads:()=>reads};
 }
 for(const mode of ['missing','notfound']){
  const f=fixture(mode);
  assert.deepEqual(await f.run({allowModernVersionRead:true}),{ok:true,active:false,version_inventory_source:'modern-exact-version'});
  assert.equal(f.reads(),2);
 }
 for(const mode of ['auth','malformed','drift']){
  const f=fixture(mode);
  assert.equal((await f.run({allowModernVersionRead:true})).ok,false);
  assert.equal(f.reads(),0);
 }
 for(const mode of ['duplicate','inherit','conflict','wrong-id','missing-env','active']){
  const f=fixture(mode);
  assert.equal((await f.run({allowModernVersionRead:true})).ok,false);
  assert.ok(f.reads()>0);
 }
 for(const extra of [{},{allowModernVersionRead:true,phase:'rollback'},{allowModernVersionRead:true,phase:'predeploy',config:configOff}]){
  const f=fixture('missing');assert.equal((await f.run(extra)).ok,false);assert.equal(f.reads(),0);
 }
});

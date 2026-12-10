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

test('transient version reads recover without skipping exact stable identity checks',async()=>{
  const previousVersion='00000000-0000-0000-0000-000000000001';
  const currentVersion='00000000-0000-0000-0000-000000000002';
  const calls=[],delays=[];
  let currentReads=0;
  const fetchImpl=async(url,init)=>{
    assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
    calls.push(url);
    if(url.endsWith('/deployments'))return Response.json({success:true,result:[{versions:[{version_id:currentVersion,percentage:100}]}]});
    const id=url.split('/').at(-1);
    if(id===currentVersion&&++currentReads<=2)return new Response('',{status:currentReads===1?404:503});
    return Response.json({success:true,result:{...inactive,id}});
  };
  const verdict=await inspectHistoricalFenceRelease({phase:'verify',accountId:'1'.repeat(32),apiToken:'synthetic',previousVersion,fetchImpl,sleep:async ms=>delays.push(ms)});
  assert.deepEqual(verdict,{ok:true,active:false});
  assert.equal(calls.filter(u=>u.endsWith('/deployments')).length,2);
  assert.equal(currentReads,3);
  assert.deepEqual(delays,[1000,2000]);
});

test('retry budget is bounded; access denial and identity mismatch never retry',async()=>{
  const previousVersion='00000000-0000-0000-0000-000000000001';
  const currentVersion='00000000-0000-0000-0000-000000000002';
  for(const [response,expected,count] of [
    [()=>new Response('',{status:503}),'CURRENT_HTTP_TRANSIENT',3],
    [()=>new Response('',{status:403}),'CURRENT_ACCESS_DENIED',1],
    [()=>Response.json({success:true,result:{...inactive,id:previousVersion}}),'CURRENT_VERSION_ID_MISMATCH',1]
  ]){
    let reads=0;
    const verdict=await inspectHistoricalFenceRelease({phase:'rollback',accountId:'1'.repeat(32),apiToken:'synthetic',previousVersion,sleep:async()=>{},fetchImpl:async url=>{
      if(url.endsWith('/deployments'))return Response.json({success:true,result:[{versions:[{version_id:currentVersion,percentage:100}]}]});
      reads++;return response();
    }});
    assert.deepEqual(verdict,{ok:false,code:'HISTORICAL_RELEASE_VERSION_UNVERIFIED',detail:expected});
    assert.equal(reads,count);
  }
});

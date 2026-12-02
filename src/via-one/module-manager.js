// Passive module planning. This file never downloads, executes, grants permissions,
 // authenticates an observation or verifies a signature. Those boundaries belong to
 // the host and Permission Broker. Never use a display projection as authorization.
import { validateInventory } from './capability-inventory.js';

const ID=/^[a-z][a-z0-9-]{1,63}$/;
const SHA=/^[a-f0-9]{40}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const VERSION=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const MODES=new Set(['local','remote','paired']);
const CHANNELS=new Set(['stable','lab']);
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function requireValue(ok,code){if(!ok)throw new TypeError(code);}
function strings(a){return Array.isArray(a)&&a.every(x=>typeof x==='string'&&x.length>0)&&new Set(a).size===a.length;}
function releaseValid(r,channel){
  return r!==null&&typeof r==='object'&&typeof r.version==='string'&&VERSION.test(r.version)&&
    (channel==='lab'||!r.version.includes('-'))&&typeof r.commit==='string'&&SHA.test(r.commit)&&
    typeof r.digest==='string'&&DIGEST.test(r.digest)&&r.contract==='via.module.v1'&&
    strings(r.platforms)&&r.platforms.length>0&&r.platforms.every(p=>['windows-x64','windows-arm64','linux-x64','macos-arm64','macos-x64','service'].includes(p));
}
function topologicalOrder(modules){
  const indexed=new Map(modules.map(m=>[m.id,m])), visiting=new Set(),done=new Set(),order=[];
  function visit(id){
    if(done.has(id))return;
    requireValue(!visiting.has(id),'VIA_MODULE_DEPENDENCY_CYCLE');
    const m=indexed.get(id);requireValue(!!m,'VIA_MODULE_DEPENDENCY_MISSING');
    visiting.add(id);
    for(const dep of m.dependencies)visit(dep);
    visiting.delete(id);done.add(id);order.push(id);
  }
  for(const m of modules)visit(m.id);
  return order;
}
export function validateModuleRegistry(registry,inventory){
  validateInventory(inventory);
  requireValue(registry&&registry.schema==='via.one.modules.v1'&&Number.isSafeInteger(registry.revision)&&registry.revision>0&&registry.complete===false&&Array.isArray(registry.modules),'VIA_MODULE_REGISTRY_INVALID');
  const ids=new Set(), assigned=new Set(), families=new Set(), entries=new Map(inventory.entries.map(e=>[e.id,e]));
  for(const m of registry.modules){
    requireValue(m&&typeof m.id==='string'&&ID.test(m.id)&&!ids.has(m.id)&&typeof m.title==='string'&&m.title.trim()&&strings(m.families)&&m.families.length&&strings(m.dependencies)&&strings(m.modes)&&m.modes.length&&m.modes.every(x=>MODES.has(x))&&CHANNELS.has(m.channel)&&m.contract==='via.module.v1'&&strings(m.capabilities)&&m.capabilities.length&&own(m,'release'),'VIA_MODULE_INVALID');
    requireValue(m.release===null||releaseValid(m.release,m.channel),'VIA_MODULE_RELEASE_INVALID');
    ids.add(m.id);
    for(const f of m.families){requireValue(!families.has(f),'VIA_MODULE_FAMILY_DUPLICATE');families.add(f);}
    for(const id of m.capabilities){
      requireValue(entries.has(id)&&!assigned.has(id)&&m.families.includes(entries.get(id).module),'VIA_MODULE_CAPABILITY_INVALID');
      assigned.add(id);
    }
  }
  requireValue(assigned.size===entries.size,'VIA_MODULE_COVERAGE_INCOMPLETE');
  const indexed=new Map(registry.modules.map(m=>[m.id,m]));
  for(const m of registry.modules)for(const d of m.dependencies){
    requireValue(indexed.has(d),'VIA_MODULE_DEPENDENCY_MISSING');
    requireValue(m.channel!=='stable'||indexed.get(d).channel==='stable','VIA_MODULE_STABLE_LAB_DEPENDENCY');
  }
  topologicalOrder(registry.modules);
  return true;
}
export function planModuleIntegration(registry,inventory,{platform='windows-x64',includeLab=false}={}){
  validateModuleRegistry(registry,inventory);
  requireValue(typeof platform==='string'&&['windows-x64','windows-arm64','linux-x64','macos-arm64','macos-x64','service'].includes(platform)&&typeof includeLab==='boolean','VIA_MODULE_CONTEXT_INVALID');
  const indexed=new Map(registry.modules.map(m=>[m.id,m])), results=new Map();
  for(const id of topologicalOrder(registry.modules)){
    const m=indexed.get(id),r=m.release;
    const blockers=m.dependencies.filter(d=>results.get(d).state!=='candidate_requires_verification');
    let state,reason;
    if(m.channel==='lab'&&!includeLab){state='excluded';reason='LAB_CHANNEL_DISABLED';}
    else if(r===null){state='awaiting_release';reason='NO_RELEASE_PINNED';}
    else if(!r.platforms.includes(platform)&&!(m.modes.includes('remote')&&r.platforms.includes('service'))){state='incompatible';reason='PLATFORM_NOT_SUPPORTED';}
    else if(blockers.length){state='blocked';reason='DEPENDENCIES_NOT_PINNED_OR_COMPATIBLE';}
    else{state='candidate_requires_verification';reason='SIGNATURE_ARTIFACT_RUNTIME_AND_BROKER_UNVERIFIED';}
    results.set(id,{id,title:m.title,channel:m.channel,capabilityCount:m.capabilities.length,version:r?.version??null,commit:r?.commit??null,dependencies:[...m.dependencies],blockers,state,reason,launchable:false,execution_authorized:false});
  }
  return [...results.values()];
}
export function findCapabilityModule(registry,inventory,capabilityId){
  validateModuleRegistry(registry,inventory);
  const m=registry.modules.find(x=>x.capabilities.includes(capabilityId));
  return m?{id:m.id,title:m.title,channel:m.channel,execution_authorized:false}:null;
}

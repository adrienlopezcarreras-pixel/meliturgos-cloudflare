import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateModuleRegistry, planModuleIntegration, findCapabilityModule } from '../src/via-one/module-manager.js';
const read=p=>JSON.parse(readFileSync(new URL('../docs/via-one/'+p,import.meta.url),'utf8'));
const inventory=read('capabilities.json'),registry=read('modules.json');
const change=f=>{const r=structuredClone(registry);f(r.modules);return r;};
const release=(platforms=['service'])=>({version:'1.0.0',commit:'a'.repeat(40),digest:'b'.repeat(64),contract:'via.module.v1',platforms});
test('all inventory entries assigned exactly once',()=>{
 assert.equal(validateModuleRegistry(registry,inventory),true);
 assert.equal(registry.modules.flatMap(m=>m.capabilities).length,inventory.entries.length);
 for(const entry of inventory.entries)assert.ok(findCapabilityModule(registry,inventory,entry.id));
 assert.equal(findCapabilityModule(registry,inventory,'unknown'),null);
});
test('initial planning cannot launch anything',()=>{
 const plan=planModuleIntegration(registry,inventory);
 assert.equal(plan.filter(m=>m.state==='awaiting_release').length,16);
 assert.equal(plan.find(m=>m.id==='lab').state,'excluded');
 assert.ok(plan.every(m=>!m.launchable&&!m.execution_authorized));
 assert.equal(planModuleIntegration(registry,inventory,{includeLab:true}).find(m=>m.id==='lab').state,'awaiting_release');
});
test('dependency cycle, missing dependency and stable to LAB dependency rejected',()=>{
 for(const r of [
 change(m=>m.find(x=>x.id==='broker').dependencies=['mel']),
 change(m=>m[0].dependencies=['missing']),
 change(m=>m[0].dependencies=['lab'])
 ])assert.throws(()=>validateModuleRegistry(r,inventory));
});
test('missing, duplicate and wrong-family capability rejected',()=>{
 for(const r of [
 change(m=>m[0].capabilities.pop()),
 change(m=>m[0].capabilities.push(m[0].capabilities[0])),
 change(m=>m[0].capabilities.push(m[1].capabilities[0]))
 ])assert.throws(()=>validateModuleRegistry(r,inventory));
});
test('invalid release identity and prerelease on stable rejected',()=>{
 for(const rel of [{...release(),digest:'wrong'},{...release(),version:'1.0.0-rc.1'},{...release(),contract:'via.module.v2'}])
 assert.throws(()=>validateModuleRegistry(change(m=>m[0].release=rel),inventory));
});
test('release candidate remains unverified even when dependencies pinned',()=>{
 const r=change(m=>{m.find(x=>x.id==='broker').release=release();m.find(x=>x.id==='mel').release=release();});
 const plan=planModuleIntegration(r,inventory);
 assert.equal(plan.find(m=>m.id==='mel').state,'candidate_requires_verification');
 assert.ok(plan.every(m=>!m.execution_authorized&&!m.launchable));
 assert.ok(plan.findIndex(m=>m.id==='broker')<plan.findIndex(m=>m.id==='mel'));
});
test('missing dependency blocks pinned module and incompatible platform is explicit',()=>{
 const r=change(m=>m.find(x=>x.id==='mel').release=release());
 assert.equal(planModuleIntegration(r,inventory).find(m=>m.id==='mel').state,'blocked');
 const r2=change(m=>m.find(x=>x.id==='companion').release=release(['windows-x64']));
 assert.equal(planModuleIntegration(r2,inventory,{platform:'macos-arm64'}).find(m=>m.id==='companion').state,'incompatible');
});

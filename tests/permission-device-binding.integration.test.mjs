import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { maybeHandlePermissionBroker } from '../src/security/permission-broker.js';
import { resolveBoundComputerPrincipal } from '../src/security/permission-device-binding.js';

test('device binding lifecycle is explicit, audited and credential-bound', async()=>{
  const db=sqliteD1();
  try {
    const env={DB:db,MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'test-secret'};
    const token='a'.repeat(43);
    const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))].map(x=>x.toString(16).padStart(2,'0')).join('');
    await db.prepare('CREATE TABLE computer_devices(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL,halted INTEGER NOT NULL)').run();
    await db.prepare('INSERT INTO computer_devices VALUES(?,?,0)').bind('PC-01',hash).run();
    const device=new Request('https://mel.test/',{headers:{authorization:'Bearer '+token,'x-mel-computer-id':'PC-01'}});
    const call=(path,method='GET',body)=>maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1'+path,{method,headers:{authorization:'Basic '+btoa('owner:test-secret'),'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),env);
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    assert.equal((await call('/devices','POST',{device_id:'PC-01'})).status,400);
    const concurrent = await Promise.all([
      call('/devices','POST',{device_id:'PC-01',confirm:true}),
      call('/devices','POST',{device_id:'PC-01',confirm:true})
    ]);
    assert.deepEqual(concurrent.map(r=>r.status).sort((a,b)=>a-b),[201,409]);
    assert.deepEqual(await resolveBoundComputerPrincipal(env,device),{owner:'owner',deviceId:'PC-01'});
    assert.equal((await call('/devices','POST',{device_id:'PC-01',confirm:true})).status,409);
    const listed=await (await call('/devices')).json();
    assert.equal(listed.devices.length,1);
    assert.equal('token_hash' in listed.devices[0],false);
    const secondaryPassword='s'.repeat(40);
    Object.assign(env,{MEL_PERMISSION_SECONDARY_USER:'other',MEL_PERMISSION_SECONDARY_OWNER_ID:'other-owner',MEL_PERMISSION_SECONDARY_PASSWORD:secondaryPassword,MEL_PERMISSION_SECONDARY_DEVICE_IDS:'PC-01'});
    const secondary=(path,method='GET',body)=>maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1'+path,{method,headers:{authorization:'Basic '+btoa('other:'+secondaryPassword),'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),env);
    assert.deepEqual((await (await secondary('/devices')).json()).devices,[]);
    assert.equal((await secondary('/devices/PC-01/revoke','POST')).status,404);
    assert.equal((await secondary('/devices','POST',{device_id:'PC-01',confirm:true})).status,403);
    await db.prepare('UPDATE computer_devices SET token_hash=? WHERE id=?').bind('different-hash','PC-01').run();
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    await db.prepare('UPDATE computer_devices SET token_hash=? WHERE id=?').bind(hash,'PC-01').run();
    await db.prepare('UPDATE computer_devices SET halted=1').run();
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    await db.prepare('UPDATE computer_devices SET halted=0').run();
    const revocations=await Promise.all([call('/devices/PC-01/revoke','POST'),call('/devices/PC-01/revoke','POST')]);
    assert.deepEqual(revocations.map(r=>r.status),[200,200]);
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    const audit=await (await call('/audit')).json();
    assert.deepEqual(audit.events.map(x=>x.action).sort(),['DEVICE_BOUND','DEVICE_UNBOUND']);
  } finally {db.close();}
});

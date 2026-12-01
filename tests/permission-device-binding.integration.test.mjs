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
    assert.equal((await call('/devices','POST',{device_id:'PC-01',confirm:true})).status,201);
    assert.deepEqual(await resolveBoundComputerPrincipal(env,device),{owner:'owner',deviceId:'PC-01'});
    assert.equal((await call('/devices','POST',{device_id:'PC-01',confirm:true})).status,409);
    const listed=await (await call('/devices')).json();
    assert.equal(listed.devices.length,1);
    assert.equal('token_hash' in listed.devices[0],false);
    await db.prepare('UPDATE computer_devices SET halted=1').run();
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    await db.prepare('UPDATE computer_devices SET halted=0').run();
    assert.equal((await call('/devices/PC-01/revoke','POST')).status,200);
    assert.equal((await call('/devices/PC-01/revoke','POST')).status,200);
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    const audit=await (await call('/audit')).json();
    assert.deepEqual(audit.events.map(x=>x.action).sort(),['DEVICE_BOUND','DEVICE_UNBOUND']);
  } finally {db.close();}
});

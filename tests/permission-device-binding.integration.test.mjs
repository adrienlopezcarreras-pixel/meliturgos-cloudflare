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
    // Existing device credentials cannot outlive invalid or absent owner configuration.
    for (const invalid of [{MELITURGOS_PASSWORD:''},{MELITURGOS_USER:'',MEL_PERMISSION_OWNER_ID:'owner'},{MELITURGOS_USER:' owner',MEL_PERMISSION_OWNER_ID:'owner'}]) {
      assert.equal(await resolveBoundComputerPrincipal({...env,...invalid},device),null);
    }
    assert.equal((await call('/devices','POST',{device_id:'PC-01',confirm:true})).status,409);
    const listResponse=await call('/devices');
    assert.equal(listResponse.status,200);
    const listed=await listResponse.json();
    assert.equal(listed.ok,true);
    assert.equal(listed.can_enroll,true);
    assert.equal(listed.devices.length,1);
    assert.equal('token_hash' in listed.devices[0],false);
    assert.equal(listed.devices[0].status,'ACTIVE');
    const status=async()=> (await (await call('/devices')).json()).devices[0].status;
    await db.prepare('DELETE FROM computer_devices WHERE id=?').bind('PC-01').run();
    assert.equal(await status(),'MISSING');
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    await db.prepare('INSERT INTO computer_devices VALUES(?,?,0)').bind('PC-01',hash).run();
    const secondaryPassword='s'.repeat(40);
    Object.assign(env,{MEL_PERMISSION_SECONDARY_USER:'other',MEL_PERMISSION_SECONDARY_OWNER_ID:'other-owner',MEL_PERMISSION_SECONDARY_PASSWORD:secondaryPassword,MEL_PERMISSION_SECONDARY_DEVICE_IDS:'PC-01'});
    const {default:app}=await import('../src/index.js');
    const secondary=(path,method='GET',body)=>app.fetch(new Request('https://mel.test/api/permissions/v1'+path,{method,headers:{authorization:'Basic '+btoa('other:'+secondaryPassword),'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),env,{});
    const secondaryResponse=await secondary('/devices');
    assert.equal(secondaryResponse.status,200);
    const secondaryList=await secondaryResponse.json();
    assert.equal(secondaryList.ok,true);
    assert.equal(secondaryList.can_enroll,false);
    assert.deepEqual(secondaryList.devices,[]);
    assert.equal((await secondary('/devices/PC-01/revoke','POST')).status,404);
    assert.equal((await secondary('/devices','POST',{device_id:'PC-01',confirm:true})).status,403);
    // The existing primary binding must not override a secondary reservation.
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    assert.equal((await call('/devices','POST',{device_id:'PC-01',confirm:true})).status,403);
    // Invalid reservation configuration fails closed for both identities.
    env.MEL_PERMISSION_SECONDARY_DEVICE_IDS='*';
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    assert.equal((await call('/devices','POST',{device_id:'PC-01',confirm:true})).status,403);
    env.MEL_PERMISSION_SECONDARY_DEVICE_IDS='PC-01';
    await db.prepare('UPDATE computer_devices SET token_hash=? WHERE id=?').bind('different-hash','PC-01').run();
    assert.equal(await status(),'ROTATED');
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    await db.prepare('UPDATE computer_devices SET token_hash=? WHERE id=?').bind(hash,'PC-01').run();
    await db.prepare('UPDATE computer_devices SET halted=1').run();
    assert.equal(await status(),'HALTED');
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    await db.prepare('UPDATE computer_devices SET halted=0').run();
    const grantId='22222222-2222-4222-8222-222222222222';
    await db.prepare("INSERT INTO permission_grants(grant_id,owner_id,scope,resource,device_id,status,issued_by,created_at,expires_at,idempotency_key,request_hash) VALUES(?,?,?,?,?,'ACTIVE',?,?,?,?,?)").bind(grantId,'owner','mel:execute','PC-01','PC-01','owner',Date.now(),Date.now()+300000,'test-binding-grant','hash').run();
    const revocations=await Promise.all([call('/devices/PC-01/revoke','POST'),call('/devices/PC-01/revoke','POST')]);
    assert.deepEqual(revocations.map(r=>r.status),[200,200]);
    assert.equal(await status(),'REVOKED');
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    const audit=await (await call('/audit')).json();
    assert.deepEqual(audit.events.map(x=>x.action).sort(),['DEVICE_BOUND','DEVICE_UNBOUND','GRANT_REVOKED']);
    assert.equal((await db.prepare('SELECT status FROM permission_grants WHERE grant_id=?').bind(grantId).first()).status,'REVOKED');
    assert.equal((await call('/devices','POST',{device_id:'PC-01',confirm:true})).status,403);
    const newToken='b'.repeat(43);
    const newHash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(newToken)))].map(x=>x.toString(16).padStart(2,'0')).join('');
    await db.prepare('UPDATE computer_devices SET token_hash=? WHERE id=?').bind(newHash,'PC-01').run();
    assert.equal((await call('/devices','POST',{device_id:'PC-01',confirm:true})).status,403);
    // Explicit removal of the fixture reservation permits a new credential generation.
    env.MEL_PERMISSION_SECONDARY_DEVICE_IDS='';
    assert.equal((await call('/devices','POST',{device_id:'PC-01',confirm:true})).status,201);
    assert.equal(await resolveBoundComputerPrincipal(env,device),null);
    const newDevice=new Request('https://mel.test/',{headers:{authorization:'Bearer '+newToken,'x-mel-computer-id':'PC-01'}});
    assert.deepEqual(await resolveBoundComputerPrincipal(env,newDevice),{owner:'owner',deviceId:'PC-01'});
    assert.equal(await status(),'ACTIVE');
    assert.equal((await db.prepare('SELECT status FROM permission_grants WHERE grant_id=?').bind(grantId).first()).status,'REVOKED');
  } finally {db.close();}
});

test('SQLite D1 harness rolls back a failed batch including its audit writes',async()=>{
 const db=sqliteD1();
 try {
  await db.prepare('CREATE TABLE probe(id TEXT PRIMARY KEY)').run();
  await assert.rejects(db.batch([db.prepare('INSERT INTO probe VALUES (?)').bind('one'),db.prepare('INSERT INTO probe VALUES (?)').bind('one')]));
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM probe').first()).n,0);
  await db.batch([db.prepare('INSERT INTO probe VALUES (?)').bind('two')]);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM probe').first()).n,1);
 } finally {db.close();}
});

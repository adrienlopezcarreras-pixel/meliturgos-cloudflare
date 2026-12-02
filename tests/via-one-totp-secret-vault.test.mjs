import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createTotpSecretVault,createD1TotpSecretStore} from '../src/via-one/totp-secret-vault.js';
import {createD1TotpReplay} from '../src/via-one/d1-totp-replay.js';
import {hotp} from '../src/via-one/totp-authentication.js';
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const keys=new Map();for(const id of ['v1','v2'])keys.set(id,await webcrypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']));
 const store=createD1TotpSecretStore(adapter),replay=createD1TotpReplay(adapter);
 const make=(activeKeyId='v1',resolveKey=id=>keys.get(id))=>createTotpSecretVault({store,activeKeyId,resolveKey,cryptoProvider:webcrypto});
 const vault=make(),c={tenant_id:'tenant',owner_id:'owner',edition:'founder'},secret=new TextEncoder().encode('12345678901234567890');
 await replay.activate(c,'factor');
 return {db,keys,store,replay,make,vault,c,secret};
}
test('AES-GCM persisted ciphertext and nonexportable HMAC key reproduce RFC vector',async t=>{const f=await fixture(t);assert.equal(await f.vault.seal(f.c,'factor',f.secret),true);const r=f.db.prepare('SELECT * FROM via_totp_secrets').get();assert.equal(r.ciphertext.length,72);assert.equal(r.iv.length,24);assert.ok(!r.ciphertext.includes(Buffer.from(f.secret).toString('hex')));const loaded=await f.vault.load(f.c,'factor');assert.equal(loaded.key.extractable,false);assert.equal(await hotp(loaded.key,1,{digits:8,cryptoProvider:webcrypto}),'94287082');await assert.rejects(webcrypto.subtle.exportKey('raw',loaded.key));});
test('tampered ciphertext, IV or key label rejected',async t=>{const f=await fixture(t);await f.vault.seal(f.c,'factor',f.secret);const r=f.db.prepare('SELECT * FROM via_totp_secrets').get();for(const [field,value] of [['ciphertext',(r.ciphertext[0]==='0'?'1':'0')+r.ciphertext.slice(1)],['iv',(r.iv[0]==='0'?'1':'0')+r.iv.slice(1)],['key_id','v2']]){f.db.prepare('UPDATE via_totp_secrets SET '+field+'=?').run(value);assert.equal(await f.vault.load(f.c,'factor'),null);f.db.prepare('UPDATE via_totp_secrets SET '+field+'=?').run(r[field]);}});
test('ciphertext transplanted across account, edition or factor fails authentication',async t=>{const f=await fixture(t);await f.vault.seal(f.c,'factor',f.secret);for(const [field,value] of [['owner_id','other'],['tenant_id','other'],['edition','commercial'],['factor_id','other']]){const c={...f.c},factor=field==='factor_id'?value:'factor';if(field!=='factor_id')c[field]=value;await f.replay.activate(c,factor);f.db.prepare('UPDATE via_totp_secrets SET '+field+'=?').run(value);assert.equal(await f.vault.load(c,factor),null);f.db.prepare('UPDATE via_totp_secrets SET '+field+'=?').run(field==='factor_id'?'factor':f.c[field]);}});
test('unactivated and revoked factors never load, duplicate cannot replace ciphertext',async t=>{const f=await fixture(t);assert.equal(await f.vault.seal(f.c,'pending',f.secret),true);assert.equal(await f.vault.load(f.c,'pending'),null);await f.vault.seal(f.c,'factor',f.secret);assert.equal(await f.vault.seal(f.c,'factor',new Uint8Array(20)),false);await f.replay.revoke(f.c,'factor');assert.equal(await f.vault.load(f.c,'factor'),null);});
test('new key versions do not break old records while old key retained',async t=>{const f=await fixture(t);await f.vault.seal(f.c,'factor',f.secret);const rotated=f.make('v2');assert.ok(await rotated.load(f.c,'factor'));await f.replay.activate(f.c,'new-factor');await rotated.seal(f.c,'new-factor',f.secret);f.keys.delete('v1');assert.equal(await rotated.load(f.c,'factor'),null);assert.ok(await rotated.load(f.c,'new-factor'));});
test('revocation while decrypting is checked before returning key',async t=>{const f=await fixture(t);await f.vault.seal(f.c,'factor',f.secret);const vault=f.make('v1',async id=>{await f.replay.revoke(f.c,'factor');return f.keys.get(id);});assert.equal(await vault.load(f.c,'factor'),null);});
test('encrypted factor integrates with password/TOTP authentication and replay barrier',async t=>{
 const {createPasswordTotpAuthentication}=await import('../src/via-one/totp-authentication.js');
 const f=await fixture(t);await f.vault.seal(f.c,'factor',f.secret);
 const time=3000000,p={...f.c,workspace_id:'workspace',device_id:'device',temporary:true,authentication_id:'proof',password_revision:1,verified_at:time};
 const service=createPasswordTotpAuthentication({reserveAttempt:async()=>true,verifyPassword:async()=>p,loadFactor:c=>f.vault.load(c,'factor'),consumeStep:(c,id,step)=>f.replay.consume(c,id,step),cryptoProvider:webcrypto,now:()=>time});
 const loaded=await f.vault.load(f.c,'factor'),code=await hotp(loaded.key,100,{cryptoProvider:webcrypto});
 assert.equal((await service.verify({}, {password:'fixture',code})).method,'password_totp');
 await assert.rejects(service.verify({}, {password:'fixture',code}),{code:'VIA_TOTP_REPLAY_OR_REVOKED'});
 await f.replay.revoke(f.c,'factor');await assert.rejects(service.verify({}, {password:'fixture',code}),{code:'VIA_TOTP_FACTOR_DENIED'});
});

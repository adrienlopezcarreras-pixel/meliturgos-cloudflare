import test from 'node:test';
import assert from 'node:assert/strict';
import {hashPassword,verifyPassword} from '../src/via-one/node-password-verifier.js';
test('native scrypt verifies exact passwords, rejects wrong passwords',async()=>{const r=await hashPassword('fixture-long-password-\u00e9');assert.equal(r.scheme,'scrypt-v1-n131072-r8-p1');assert.equal(r.salt.length,32);assert.equal(r.digest.length,64);assert.ok(await verifyPassword('fixture-long-password-\u00e9',r));assert.equal(await verifyPassword('fixture-long-password-e',r),false);});
test('independent random salts yield distinct verifiers',async()=>{const a=await hashPassword('fixture-password'),b=await hashPassword('fixture-password');assert.notEqual(a.salt,b.salt);assert.notEqual(a.digest,b.digest);});
test('missing records and unsupported schemes fail closed',async()=>{assert.equal(await verifyPassword('fixture',null),false);assert.equal(await verifyPassword('fixture',{scheme:'weak',salt:'0'.repeat(32),digest:'0'.repeat(64)}),false);assert.equal(await verifyPassword('',null),false);await assert.rejects(hashPassword('x'.repeat(1025)));});

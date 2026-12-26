// Hosted fixture only: actual Node client, native CNG key remains with supervisor.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPublicKey, createHash} from 'node:crypto';
import {nativeAdmissionScope,createNativeSupervisorAdmission} from '../../scripts/max3-native-supervisor-admission.mjs';
assert.equal(process.platform,'win32');
const [file,decision]=process.argv.slice(2);
assert.ok(file&&['admitted','refused'].includes(decision));
const record=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const key=createPublicKey({key:{kty:'RSA',n:Buffer.from(record.modulus,'base64').toString('base64url'),
  e:Buffer.from(record.exponent,'base64').toString('base64url')},format:'jwk'});
assert.equal(nativeAdmissionScope(record.binding).toString('hex'),record.scope);
const publicKeyPem=key.export({type:'spki',format:'pem'});
const publicKeySha256=createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex');
const admit=createNativeSupervisorAdmission({binding:record.binding,publicKeyPem,publicKeySha256});
const expected=decision==='admitted';
assert.equal(await admit(),expected);
assert.equal(await admit(),expected);
console.log(expected?'MAX3_NATIVE_ADMISSION_REAL_WORKER_OK':'MAX3_NATIVE_ADMISSION_PEER_REFUSED');

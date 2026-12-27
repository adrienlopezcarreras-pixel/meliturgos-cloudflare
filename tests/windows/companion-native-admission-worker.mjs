// Hosted fixture only: actual Node client, native CNG key remains with supervisor.
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {Socket} from 'node:net';
import {createPublicKey, createHash} from 'node:crypto';
import {nativeAdmissionScope,createNativeSupervisorAdmission} from '../../scripts/max3-native-supervisor-admission.mjs';
assert.equal(process.platform,'win32');
const [file,decision]=process.argv.slice(2);
assert.ok(file&&['admitted','refused','engine'].includes(decision));
if(decision==='engine'){
 const deadline=performance.now()+150000;
 while(!existsSync(file)&&performance.now()<deadline)await delay(50);
 assert.ok(existsSync(file),'actual engine fixture public record missing');
}
const record=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const key=createPublicKey({key:{kty:'RSA',n:Buffer.from(record.modulus,'base64').toString('base64url'),
  e:Buffer.from(record.exponent,'base64').toString('base64url')},format:'jwk'});
assert.equal(nativeAdmissionScope(record.binding).toString('hex'),record.scope);
const publicKeyPem=key.export({type:'spki',format:'pem'});
const publicKeySha256=createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex');
if(decision==='engine'){
 const {exerciseActualEngine}=await import('../max3-command-fixture.mjs');
 await exerciseActualEngine(record.binding,publicKeyPem,publicKeySha256);
}else{
const admit=createNativeSupervisorAdmission({binding:record.binding,publicKeyPem,publicKeySha256});
const expected=decision==='admitted';
// Observe the actual sockets used by the unmodified admission client.
// No injected connector, forged response, secret, or altered result.
const proto=Socket.prototype, descriptor=Object.getOwnPropertyDescriptor(proto,'emit'), emit=proto.emit;
const trace=[];
proto.emit=function(event,...args){
  if(trace.length<32&&['connect','data','end','error','close'].includes(event)){
    const info=event==='data'?String(args[0]?.length):event==='error'?String(args[0]?.code||'UNKNOWN').replace(/[^A-Z0-9_]/g,''):'';
    trace.push(event+(info?':'+info:''));
  }
  return Reflect.apply(emit,this,[event,...args]);
};
let first,second;
try{first=await admit();second=await admit();}
finally{if(descriptor)Object.defineProperty(proto,'emit',descriptor);else delete proto.emit;}
if(first!==expected||second!==expected){
  console.error('MAX3_NATIVE_ADMISSION_SOCKET_TRACE '+trace.join(','));
}
assert.equal(first,expected);
assert.equal(second,expected);
if(expected){
  const {exerciseNativeCommands}=await import('../max3-command-fixture.mjs');
  await exerciseNativeCommands(record.binding,publicKeyPem,publicKeySha256);
  console.log('MAX3_NATIVE_CROSS_ACCOUNT_HTTP_RECEIPT_OK');
  console.log('MAX3_NATIVE_CROSS_ACCOUNT_PERSISTENT_COMMAND_DB_OK');
  console.log('MAX3_NATIVE_CROSS_ACCOUNT_OWNER_APPROVAL_OK');
}
console.log(expected?'MAX3_NATIVE_ADMISSION_REAL_WORKER_OK':'MAX3_NATIVE_ADMISSION_PEER_REFUSED');
}

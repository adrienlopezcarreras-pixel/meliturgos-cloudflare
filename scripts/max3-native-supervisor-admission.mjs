// Fresh proof of native supervisor admission. The pin must be distributed
// independently of the worker and the supervisor-private signing key.
// This credential is NOT the release signing certificate or transport HMAC.
import {createHash,createPublicKey,randomBytes,verify,constants} from 'node:crypto';
import {createConnection} from 'node:net';
import {LAB_DEVICE_ID} from '../src/max3/lab-device-identity.js';

const DOMAIN=Buffer.from('MEL-MAX3-NATIVE-ADMISSION-V1\0','ascii');
const fields=['lab_id','pairing_id','device_id','source_sha','key_id'];
const exactHex=(value,n)=>typeof value==='string'&&value.length===n&&!/[^a-f0-9]/.test(value)&&!/^[0]+$/.test(value);
export function nativeAdmissionScope(binding){
  if(!binding||Object.keys(binding).length!==fields.length||
    !fields.every(k=>Object.hasOwn(binding,k))||
    !exactHex(binding.lab_id,64)||!exactHex(binding.pairing_id,32)||
    typeof binding.device_id!=='string'||LAB_DEVICE_ID.exec(binding.device_id)?.[0]!==binding.device_id||
    !exactHex(binding.source_sha,40)||!exactHex(binding.key_id,32))throw new Error('MAX3_NATIVE_SCOPE_INVALID');
  return createHash('sha256').update(JSON.stringify(['mel.max3.native-admission/v1',...fields.map(k=>binding[k])]),'ascii').digest();
}
export function nativeAdmissionTranscript(scope,nonce){
  if(!Buffer.isBuffer(scope)||scope.length!==32||!Buffer.isBuffer(nonce)||nonce.length!==32)throw new Error('MAX3_NATIVE_CHALLENGE_INVALID');
  return Buffer.concat([DOMAIN,scope,nonce]);
}
function pinnedKey(publicKeyPem,pin){
  if(typeof publicKeyPem!=='string'||publicKeyPem.length>4096||!exactHex(pin,64)||
    !publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----'))throw new Error('MAX3_NATIVE_KEY_INVALID');
  const key=createPublicKey(publicKeyPem);
  const der=key.export({type:'spki',format:'der'});
  if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails?.modulusLength!==3072||
    key.asymmetricKeyDetails?.publicExponent!==65537n||
    createHash('sha256').update(der).digest('hex')!==pin)throw new Error('MAX3_NATIVE_KEY_PIN_MISMATCH');
  return key;
}
export function verifyNativeAdmissionProof({binding,publicKeyPem,publicKeySha256,nonce,signature}={}){
  try{
    if(!Buffer.isBuffer(signature)||signature.length!==384)return false;
    return verify('sha256',nativeAdmissionTranscript(nativeAdmissionScope(binding),nonce),
      {key:pinnedKey(publicKeyPem,publicKeySha256),padding:constants.RSA_PKCS1_PADDING},signature);
  }catch{return false;}
}

// No caller-defined address, connector, nonce, clock, success callback, or
// cache. A new random challenge and one exact response per admission check.
// Bounded serialization shares neither nonce nor proof. Failure is permanent.
export function createNativeSupervisorAdmission({binding,publicKeyPem,publicKeySha256}={}){
  const scope=nativeAdmissionScope(binding);
  const key=pinnedKey(publicKeyPem,publicKeySha256);
  const pipe='\\\\.\\pipe\\MEL-Max3-Admission-v1-'+scope.toString('hex');
  let stopped=false,pending=0,tail=Promise.resolve();
  function exchange(deadline){
    if(stopped||performance.now()>=deadline){stopped=true;return false;}
    const nonce=randomBytes(32);
    return new Promise(resolve=>{
      let socket,settled=false,received=Buffer.alloc(0),verified=false,receiptWritten=false;
      const done=ok=>{
        if(settled)return;
        settled=true;clearTimeout(timer);socket?.destroy();
        // The timer callback can be delayed by a busy event loop. Never
        // accept a proof after the absolute monotonic deadline.
        if(!ok||performance.now()>=deadline)stopped=true;
        resolve(ok&&!stopped);
      };
      const timer=setTimeout(()=>done(false),Math.max(1,deadline-performance.now()));
      try{
        socket=createConnection(pipe);
        socket.once('connect',()=>socket.write(Buffer.concat([scope,nonce])));
        socket.on('data',chunk=>{
          if(received.length+chunk.length>384){done(false);return;}
          received=Buffer.concat([received,chunk]);
          if(received.length===384){
            try{verified=verify('sha256',nativeAdmissionTranscript(scope,nonce),
              {key,padding:constants.RSA_PKCS1_PADDING},received);}catch{done(false);return;}
            if(!verified||performance.now()>=deadline){done(false);return;}
            socket.write(Buffer.from([0x06]),error=>{
              if(error){done(false);return;}
              receiptWritten=true;
            });
          }
        });
        // DisconnectNamedPipe on the native server can surface as EPIPE
        // rather than EOF in libuv after the receipt. Neither event is a
        // proof: only a complete pinned fresh signature and a successful
        // receipt write can admit. All other errors remain fatal.
        socket.once('error',error=>done(error.code==='EPIPE'&&verified&&receiptWritten));
        socket.once('end',()=>done(verified&&receiptWritten));
        socket.once('close',()=>done(false));
      }catch{done(false);}
    });
  }
  return function supervisorAdmitted(){
    if(stopped||process.platform!=='win32')return Promise.resolve(false);
    if(pending>=4){stopped=true;return Promise.resolve(false);}
    const deadline=performance.now()+850; // within listener's 1s admission bound
    pending++;
    const execution=tail.then(()=>exchange(deadline));
    tail=execution.catch(()=>{stopped=true;return false;});
    return execution.finally(()=>{pending--;});
  };
}

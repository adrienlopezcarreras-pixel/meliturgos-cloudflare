// Fresh proof of native supervisor admission. The pin must be distributed
// independently of the worker and the supervisor-private signing key.
// This credential is NOT the release signing certificate or transport HMAC.
import {createHash,createPublicKey,randomBytes,verify,constants} from 'node:crypto';
import {createConnection} from 'node:net';
import {LAB_DEVICE_ID} from '../src/max3/lab-device-identity.js';

const DOMAIN=Buffer.from('MEL-MAX3-NATIVE-ADMISSION-V1\0','ascii');
const CONFIRM_DOMAIN=Buffer.from('MEL-MAX3-NATIVE-ADMISSION-CONFIRM-V1\0','ascii');
const TELEMETRY_DOMAIN=Buffer.from('MEL-MAX3-NATIVE-TELEMETRY-V1\0','ascii');
export function nativeTelemetryTranscript(scope,nonce,sample){
  if(!Buffer.isBuffer(scope)||scope.length!==32||!Buffer.isBuffer(nonce)||nonce.length!==32||
    !Buffer.isBuffer(sample)||sample.length!==24)throw new Error('MAX3_NATIVE_TELEMETRY_INVALID');
  return Buffer.concat([TELEMETRY_DOMAIN,scope,nonce,sample]);
}
export function verifyNativeTelemetryFrame({binding,publicKeyPem,publicKeySha256,nonce,frame}={}){
  try{
    if(!Buffer.isBuffer(frame)||frame.length!==408)return false;
    const sample=frame.subarray(0,24),signature=frame.subarray(24);
    if(!verify('sha256',nativeTelemetryTranscript(nativeAdmissionScope(binding),nonce,sample),
      {key:pinnedKey(publicKeyPem,publicKeySha256),padding:constants.RSA_PKCS1_PADDING},signature))return false;
    const observed=Number(sample.readBigUInt64LE(0)),cpu=sample.readUInt32LE(8),ram=Number(sample.readBigUInt64LE(12));
    const now=Date.now();
    if(!Number.isSafeInteger(observed)||observed>now||now-observed>=10000||cpu>1000||
      !Number.isSafeInteger(ram)||ram<0||sample[20]>1||sample.subarray(21).some(x=>x!==0))return false;
    return Object.freeze({observed_at:observed,cpu_percent:cpu/10,free_ram_mb:ram,on_battery:sample[20]===0});
  }catch{return false;}
}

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
export function nativeAdmissionConfirmation(scope,nonce){
  if(!Buffer.isBuffer(scope)||scope.length!==32||!Buffer.isBuffer(nonce)||nonce.length!==32)throw new Error('MAX3_NATIVE_CHALLENGE_INVALID');
  return Buffer.concat([CONFIRM_DOMAIN,scope,nonce]);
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
  function exchange(deadline,measure){
    if(stopped||performance.now()>=deadline){stopped=true;return false;}
    const nonce=randomBytes(32);
    return new Promise(resolve=>{
      let socket,retry,settled=false,received=Buffer.alloc(0),confirmation=Buffer.alloc(0),verified=false,ackSent=false;
      const done=ok=>{
        if(settled)return;
        settled=true;clearTimeout(timer);clearTimeout(retry);socket?.destroy();
        // The timer callback can be delayed by a busy event loop. Never
        // accept a proof after the absolute monotonic deadline.
        if(!ok||performance.now()>=deadline)stopped=true;
        resolve(stopped?false:ok);
      };
      const timer=setTimeout(()=>done(false),Math.max(1,deadline-performance.now()));
      function connect(){
        if(settled||performance.now()>=deadline){done(false);return;}
        let connected=false,retiring=false;
        try{
          const peer=createConnection(pipe);socket=peer;
          peer.once('connect',()=>{
            connected=true;peer.write(Buffer.concat([scope,nonce]),error=>{if(error)done(false);});
          });
          peer.on('data',chunk=>{
            if(settled)return;
            // Phase 1: the exact RSA proof. Phase 2: a second, domain-separated
            // RSA signature, issued after receipt and fresh engine liveness.
            if(verified){
              const frameLength=measure?408:384;
              if(!ackSent||confirmation.length+chunk.length>frameLength){done(false);return;}
              confirmation=Buffer.concat([confirmation,chunk]);
              if(confirmation.length===frameLength){
                try{done(measure?verifyNativeTelemetryFrame({binding,publicKeyPem,publicKeySha256,nonce,frame:confirmation}):
                  verify('sha256',nativeAdmissionConfirmation(scope,nonce),
                  {key,padding:constants.RSA_PKCS1_PADDING},confirmation));}catch{done(false);}
              }
              return;
            }
            if(received.length+chunk.length>384){done(false);return;}
            received=Buffer.concat([received,chunk]);
            if(received.length===384){
              try{verified=verify('sha256',nativeAdmissionTranscript(scope,nonce),
                {key,padding:constants.RSA_PKCS1_PADDING},received);}catch{done(false);return;}
              if(!verified||performance.now()>=deadline){done(false);return;}
              ackSent=true;
              peer.write(Buffer.from([measure?0x07:0x06]),error=>{if(error)done(false);});
            }
          });
          peer.once('error',error=>{
            // A prior successful peer can still be releasing its single
            // native instance. Retry only before connecting/sending anything,
            // within the original deadline. Access denied and all established
            // connection errors are final failures.
            if(!connected&&['EBUSY','ENOENT'].includes(error.code)&&performance.now()+20<deadline){
              retiring=true;peer.destroy();retry=setTimeout(connect,20);return;
            }
            done(false);
          });
          peer.once('end',()=>done(false));
          peer.once('close',()=>{if(!retiring)done(false);});
        }catch{done(false);}
      }
      connect();
    });
  }
  function schedule(measure){
    if(stopped||process.platform!=='win32')return Promise.resolve(false);
    if(pending>=4){stopped=true;return Promise.resolve(false);}
    const deadline=performance.now()+850; // within listener's 1s admission bound
    pending++;
    const execution=tail.then(()=>exchange(deadline,measure));
    tail=execution.catch(()=>{stopped=true;return false;});
    return execution.finally(()=>{pending--;});
  }
  const admit=()=>schedule(false);
  Object.defineProperty(admit,'measure',{value:()=>schedule(true)});
  return Object.freeze(admit);
}


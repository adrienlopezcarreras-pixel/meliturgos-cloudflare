// Composition root for an admitted laboratory command server.
// It does not bind a socket or load a credential on import or construction.
// The native supervisor must independently qualify the database/identity,
// executable provenance, private transport key and STOP callback.
import {createLabCommandDispatcher} from '../src/max3/lab-command-dispatch.js';
import {createLabCommandHttpServer} from './max3-lab-command-http.mjs';
import {createNativeSupervisorAdmission} from './max3-native-supervisor-admission.mjs';

function compose({binding,secret,db,configuration,supervisorAdmitted}={}){
  const {isAdmitted,dispatchAuthorized}=createLabCommandDispatcher({binding,db,configuration,supervisorAdmitted});
  // No caller-supplied dispatch override; the canonical authority is wired to
  // the exact private database used by the nonce reservation.
  return {isAdmitted,server:createLabCommandHttpServer({binding,secret,db,isAdmitted,dispatchAuthorized})};
}

// Lifecycle boundary for the future native supervisor. No CLI, no automatic
// startup, no owner grant. Admission is independently checked before binding,
// for each request and after each await in the underlying authority adapter.
// A native admission loss or explicit STOP is irreversible for this instance.
export function createAuthorizedLabCommandListener(options={}){
  const nativeAdmission=options.supervisorAdmitted;
  if(typeof nativeAdmission!=='function')throw new Error('MAX3_LAB_SUPERVISOR_REQUIRED');
  let state='NEW', binding=null, closing=null, watchdog=null;
  const live=()=>state==='STARTING'||state==='LISTENING';
  // A non-responsive cross-account admission channel cannot indefinitely
  // authorize the listener or prevent fail-closed startup. Late results
  // are ignored, including after an explicit STOP.
  async function checkNative(){
    if(!live())return false;
    let timer,admitted=false;
    try{
      admitted=await Promise.race([
        Promise.resolve().then(()=>nativeAdmission()),
        new Promise(resolve=>{timer=setTimeout(()=>resolve(false),1000);})
      ])===true;
    }catch{}finally{clearTimeout(timer);}
    if(!admitted){void stop().catch(()=>{});return false;}
    return live();
  }
  const {server,isAdmitted}=compose({...options,supervisorAdmitted:checkNative});
  // The job can stay alive after an owner STOP. Recheck the same SQL
  // gate as the command path, even while idle. Bound the full check so a
  // blocked database cannot leave a port open or extend startup forever.
  async function checkAuthority(){
    if(!live())return false;
    let timer;
    try{
      const admitted=await Promise.race([
        isAdmitted(),
        new Promise(resolve=>{timer=setTimeout(()=>resolve(false),2000);})
      ]);
      return admitted===true&&live();
    }catch{return false;}finally{clearTimeout(timer);}
  }
  function scheduleWatchdog(){
    if(state!=='LISTENING')return;
    watchdog=setTimeout(async()=>{
      watchdog=null;
      if(await checkAuthority())scheduleWatchdog();
      else await stop().catch(()=>{});
    },250);
  }
  // Transport errors must not revive or silently restart a listener.
  server.on('error',()=>{void stop().catch(()=>{});});
  async function start(){
    if(state!=='NEW')throw new Error('MAX3_LAB_LISTENER_ONE_SHOT');
    state='STARTING';
    try{
      if(!await checkAuthority()||state!=='STARTING')throw new Error('MAX3_LAB_LISTENER_NOT_ADMITTED');
      binding=new Promise((resolve,reject)=>{
        const error=e=>{server.off('listening',ready);reject(e);};
        const ready=()=>{server.off('error',error);resolve();};
        server.once('error',error);
        server.once('listening',ready);
        server.listen({host:'127.0.0.1',port:17693,exclusive:true});
      });
      await binding;
      if(state!=='STARTING'||!await checkAuthority()||state!=='STARTING')throw new Error('MAX3_LAB_LISTENER_NOT_ADMITTED');
      state='LISTENING';
      scheduleWatchdog();
    }catch(error){await stop();throw error;}
  }
  function stop(){
    if(closing)return closing;
    state='STOPPED'; // before any async close: no new admission or signatures
    if(watchdog!==null){clearTimeout(watchdog);watchdog=null;}
    closing=(async()=>{
      if(binding){try{await binding;}catch{}}
      if(!server.listening)return;
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('MAX3_LAB_LISTENER_STOP_UNCONFIRMED')),5000);
        server.close(error=>{
          clearTimeout(timer);
          if(error)reject(error);else resolve();
        });
        server.closeAllConnections();
      });
    })();
    return closing;
  }
  return Object.freeze({start,stop});
}

// Real Windows composition: the caller supplies the independently approved
// public pin, not a boolean or arbitrary admission callback. Inert until
// explicit start; the native pipe must already be qualified and live.
export function createAuthenticatedNativeLabCommandListener({binding,secret,db,configuration,publicKeyPem,publicKeySha256,...unexpected}={}){
  if(Object.keys(unexpected).length)throw new Error('MAX3_NATIVE_ADMISSION_ARGUMENT_INVALID');
  return createAuthorizedLabCommandListener({binding,secret,db,configuration,
    supervisorAdmitted:createNativeSupervisorAdmission({binding,publicKeyPem,publicKeySha256})});
}

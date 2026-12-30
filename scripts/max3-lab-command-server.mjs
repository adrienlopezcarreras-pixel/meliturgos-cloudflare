// Composition root for an admitted laboratory command server.
// It does not bind a socket or load a credential on import or construction.
// The native supervisor must independently qualify the database/identity,
// executable provenance, private transport key and STOP callback.
import {createLabCommandDispatcher} from '../src/max3/lab-command-dispatch.js';
import {createLabCommandHttpServer} from './max3-lab-command-http.mjs';
import {createNativeSupervisorAdmission} from './max3-native-supervisor-admission.mjs';
import {openLabCommandDatabase,assertLabMissionDatabasePath,createLabTransportNonceFence} from './max3-lab-command-database.mjs';
import {verifyLabLaunchApproval,reserveLabLaunchApproval} from './max3-lab-owner-approval.mjs';
import {GIT_ACTION} from '../src/max3/lab-git-contract.js';
import {labCommit,labSignerPin} from './max3-lab-git-signer.mjs';
import {createHash} from 'node:crypto';

function compose({binding,secret,db,configuration,supervisorAdmitted,approvedCommand,supervisorTelemetry,commitTestedTree,claimTransportNonce}={}){
  const {isAdmitted,dispatchAuthorized}=createLabCommandDispatcher({binding,db,configuration,supervisorAdmitted,approvedCommand,supervisorTelemetry,commitTestedTree});
  // No caller-supplied dispatch override; the canonical authority is wired to
  // the exact private database used by the nonce reservation.
  return {isAdmitted,server:createLabCommandHttpServer({binding,secret,db,isAdmitted,dispatchAuthorized,claimTransportNonce})};
}

// Lifecycle boundary for the future native supervisor. No CLI, no automatic
// startup, no owner grant. Admission is independently checked before binding,
// for each request and after each await in the underlying authority adapter.
// A native admission loss or explicit STOP is irreversible for this instance.
function createListener(options={},onClose=()=>{}){
  const nativeAdmission=options.supervisorAdmitted;
  if(typeof nativeAdmission!=='function')throw new Error('MAX3_LAB_SUPERVISOR_REQUIRED');
  let state='NEW', binding=null, closing=null, watchdog=null;
  let notifyStopped;
  const stopped=new Promise(resolve=>{notifyStopped=resolve;});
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
  async function checkTelemetry(){
    if(!live()||typeof options.supervisorTelemetry!=='function')return null;
    let timer,sample;
    try{sample=await Promise.race([options.supervisorTelemetry(),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1000);})]);}
    catch{}finally{clearTimeout(timer);}
    if(!sample){void stop().catch(()=>{});return null;}
    return live()?sample:null;
  }
  const {server,isAdmitted}=compose({...options,supervisorAdmitted:checkNative,
    supervisorTelemetry:options.supervisorTelemetry?checkTelemetry:undefined});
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
      try{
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
      }finally{onClose();}

    })();
    closing.then(()=>notifyStopped(true),()=>notifyStopped(false));
    return closing;
  }
  return Object.freeze({start,stop,whenStopped:()=>stopped});
}

// The injected adapter remains available only as a composition primitive for
// test/isolated callers. The native entry below never accepts an injected DB.
export function createAuthorizedLabCommandListener(options={}){
  return createListener(options);
}

// Real Windows composition owns the exact already-provisioned command file
// and its lifetime. No caller-supplied DB, callback or production fallback.
// The qualified supervisor still must verify ACLs, configure the separate
// identity, supply the public pin and authorize the actual mission.
export function createAuthenticatedNativeLabCommandListener({binding,secret,databasePath,configuration,publicKeyPem,publicKeySha256,approval,ownerPublicKeyPem,ownerPublicKeySha256,...unexpected}={}){
  if(Object.keys(unexpected).length||typeof databasePath!=='string')throw new Error('MAX3_NATIVE_ADMISSION_ARGUMENT_INVALID');
  const scope=Object.freeze({...binding}), config=Object.freeze({...configuration});
  const nativeAdmitted=createNativeSupervisorAdmission({binding:scope,publicKeyPem,publicKeySha256});
  return (async()=>{
    const connection=await openLabCommandDatabase({databasePath,labId:scope.lab_id,sourceSha:scope.source_sha});
    try{
      const proof=verifyLabLaunchApproval({approval,binding:scope,configuration:config,
        supervisorPin:publicKeySha256,ownerPublicKeyPem,ownerPublicKeySha256,
        transportKeySha256:typeof secret==='string'&&/^[a-f0-9]{64}$/.test(secret)&&!/^0+$/.test(secret)?createHash('sha256').update(Buffer.from(secret,'hex')).digest('hex'):null});
      assertLabMissionDatabasePath(databasePath,proof.commandId);
      const row=await connection.db.prepare("SELECT plan_json FROM computer_commands WHERE id=? AND device_id=? AND status='PENDING'")
        .bind(proof.commandId,scope.device_id).first();
      if(!row||createHash('sha256').update(row.plan_json).digest('hex')!==proof.planSha256)
        throw new Error('MAX3_LAB_OWNER_APPROVAL_PLAN_REFUSED');
      const approvedCommand=Object.freeze({...proof,planJson:row.plan_json});
      let reservation;
      const supervisorAdmitted=async()=>{
        if(!proof.isLive()||!await nativeAdmitted())return false;
        // A single promise per listener; SQLite UNIQUE constraints forbid
        // another listener or restart from reusing this exact approval.
        reservation??=reserveLabLaunchApproval({db:connection.db,proof,binding:scope,configuration:config,planJson:row.plan_json});
        return await reservation===true&&proof.isLive();
      };
      const git=JSON.parse(row.plan_json).steps?.[0]?.action===GIT_ACTION;
      const configurationForPlan=git?{...config,MAX3_GIT_SIGNER_FINGERPRINT:await labSignerPin(databasePath)}:config;
      return createListener({binding:scope,secret,db:connection.db,configuration:configurationForPlan,
        commitTestedTree:git?args=>labCommit({...args,databasePath}):undefined,supervisorAdmitted,approvedCommand,supervisorTelemetry:nativeAdmitted.measure,
        claimTransportNonce:createLabTransportNonceFence({databasePath,labId:scope.lab_id,sourceSha:scope.source_sha})},()=>connection.close());
    }catch(error){connection.close();throw error;}
  })();
}

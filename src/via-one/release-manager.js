// VIA ONE — transactional release selection. Développé par Adrien Lopez.
// Trusted host only. Selection is NOT permission to execute a binary.
const ID=/^[a-z][a-z0-9-]{1,63}$/;
const VERSION=/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const clone=x=>JSON.parse(JSON.stringify(x));
export function normalizeReleaseTarget(t){
 check(t&&['founder','commercial'].includes(t.edition)&&typeof t.module_id==='string'&&ID.test(t.module_id)&&['stable','lab'].includes(t.channel)&&['windows-x64','windows-arm64','linux-x64','macos-x64','macos-arm64','service'].includes(t.platform)&&t.contract==='via.module.v1','VIA_RELEASE_TARGET_INVALID');
 check(t.edition!=='commercial'||t.channel==='stable','VIA_RELEASE_CHANNEL_DENIED');
 return Object.freeze({edition:t.edition,module_id:t.module_id,channel:t.channel,platform:t.platform,contract:t.contract});
}
export function initialReleaseState(){
 return {revision:0,highest_sequence:0,minimum_version:'0.0.0',active:null,previous:null,trial:null,last_event:'initialized'};
}
const project=(s)=>({state:s.last_event,revision:s.revision,highest_sequence:s.highest_sequence,minimum_version:s.minimum_version,active:clone(s.active),trial:clone(s.trial),previous:clone(s.previous),execution_authorized:false,launchable:false});
export function createReleaseManager({target,store,verifier,admit,checkHealth}={}){
 const t=normalizeReleaseTarget(target);
 check(store&&['read','compareAndSwap'].every(k=>typeof store[k]==='function')&&verifier&&['verifyEnvelope','verifyArtifact'].every(k=>typeof verifier[k]==='function')&&typeof admit==='function'&&typeof checkHealth==='function','VIA_RELEASE_CONFIG_INVALID');
 // The host must bind target, store, trust roots and admission to its own
 // distribution profile. Never construct this manager from a client request.
 async function read(){const s=await store.read(t);check(s&&integer(s.revision)&&integer(s.highest_sequence)&&typeof s.minimum_version==='string'&&VERSION.test(s.minimum_version),'VIA_RELEASE_STATE_INVALID');return s;}
 async function save(s,next){
  check(s.revision<Number.MAX_SAFE_INTEGER,'VIA_RELEASE_REVISION_EXHAUSTED');
  next.revision=s.revision+1;
  check(await store.compareAndSwap(t,s.revision,next)===true,'VIA_RELEASE_CONFLICT');
  return project(next);
 }
 async function allow(action,manifest){check(await admit({target:t,action,manifest:clone(manifest)})===true,'VIA_RELEASE_ADMISSION_DENIED');}
 function matches(m){return m&&m.module_id===t.module_id&&m.platform===t.platform&&m.channel===t.channel&&m.contract===t.contract;}
 function pinned(s,sequence){check(s.trial&&integer(sequence)&&s.trial.sequence===sequence,'VIA_RELEASE_TRIAL_MISMATCH');return s.trial;}
 return Object.freeze({
  async status(){return project(await read());},
  async stage(envelope,source){
   const s=await read();check(!s.trial,'VIA_RELEASE_TRIAL_PENDING');
   const ticket=await verifier.verifyEnvelope(envelope,{...t,highest_sequence:s.highest_sequence,minimum_version:s.minimum_version});
   const m=ticket.manifest;
   check(matches(m)&&m.sequence>s.highest_sequence,'VIA_RELEASE_TARGET_MISMATCH');
   await allow('stage',m);
   const v=await verifier.verifyArtifact(ticket,source);
   check(v.state==='artifact_verified'&&v.manifest===m,'VIA_RELEASE_ARTIFACT_UNVERIFIED');
   await allow('select_trial',m);
   // One compare-and-swap persists the candidate and burns its sequence.
   // The confirmed active pointer never changes during an unconfirmed trial.
   return save(s,{...s,highest_sequence:m.sequence,minimum_version:m.version,trial:clone(m),last_event:'trial_pending'});
  },
  async resolveTrial(sequence){
   const s=await read(),m=pinned(s,sequence);
   await allow('resolve_trial',m);
   // Host health port must prove it inspected this exact staged version and
   // ran only an authorized, isolated probe; no boolean from an API client.
   const healthy=await checkHealth({target:t,manifest:clone(m)});
   check(healthy===true||healthy===false,'VIA_RELEASE_HEALTH_UNVERIFIED');
   await allow('resolve_trial',m);
   return save(s,healthy?{...s,previous:s.active,active:m,trial:null,last_event:'activated'}:{...s,trial:null,last_event:'trial_rejected'});
  },
  async recoverInterruptedTrial(sequence){
   const s=await read(),m=pinned(s,sequence);
   await allow('recover_trial',m);
   // Fail back to confirmed release, without reducing replay floor.
   return save(s,{...s,trial:null,last_event:'interrupted_trial_recovered'});
  },
  async rollback(){
   const s=await read();check(!s.trial&&s.previous,'VIA_RELEASE_ROLLBACK_UNAVAILABLE');
   await allow('rollback',s.previous);
   check(await checkHealth({target:t,manifest:clone(s.previous)})===true,'VIA_RELEASE_FALLBACK_UNVERIFIED');
   await allow('rollback',s.previous);
   return save(s,{...s,active:s.previous,previous:null,last_event:'rolled_back'});
  }
 });
}

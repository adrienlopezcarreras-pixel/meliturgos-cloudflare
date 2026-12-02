// VIA ONE — lifecycle coordinator for qualified engine adapters.
// Développé par Adrien Lopez. No shell, arbitrary commands or OS-wide process access.
// The desktop host supplies a verified catalog, authorization and bounded process ports.
const ID=/^[a-z][a-z0-9-]{1,63}$/;
const HEX=/^[a-f0-9]{64}$/;
const check=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
export function createEngineSupervisor({engines,port,authorize,now=()=>Date.now()}={}){
 check(Array.isArray(engines)&&engines.length>0&&engines.length<=128&&port&&['start','observe','stop'].every(k=>typeof port[k]==='function')&&typeof authorize==='function'&&typeof now==='function','VIA_ENGINE_CONFIG_INVALID');
 const rows=new Map();let queue=Promise.resolve(),closing=false,lastTime=0;
 for(const e of engines){
  check(e&&typeof e.id==='string'&&ID.test(e.id)&&!rows.has(e.id)&&typeof e.release_digest==='string'&&HEX.test(e.release_digest)&&typeof e.restart_safe==='boolean'&&integer(e.max_restarts,0,5)&&integer(e.startup_ms,100,300000)&&integer(e.health_ms,100,300000)&&integer(e.backoff_ms,100,60000),'VIA_ENGINE_DESCRIPTOR_INVALID');
  check(e.restart_safe||e.max_restarts===0,'VIA_ENGINE_RESTART_POLICY_INVALID');
  rows.set(e.id,{spec:Object.freeze({id:e.id,release_digest:e.release_digest,restart_safe:e.restart_safe,max_restarts:e.max_restarts,startup_ms:e.startup_ms,health_ms:e.health_ms,backoff_ms:e.backoff_ms}),state:'stopped',handle:null,desired:false,attempts:0,startedAt:null,lastHealthy:null,retryAt:null,reason:null});
 }
 function time(){const n=now();check(integer(n,lastTime,Number.MAX_SAFE_INTEGER),'VIA_ENGINE_CLOCK_INVALID');lastTime=n;return n;}
 function serial(fn){const p=queue.then(fn);queue=p.catch(()=>{});return p;}
 function row(id){check(rows.has(id),'VIA_ENGINE_UNKNOWN');return rows.get(id);}
 function view(r){return {id:r.spec.id,release_digest:r.spec.release_digest,state:r.state,desired:r.desired,restarts:r.attempts,retry_at:r.retryAt,reason:r.reason};}
 async function permitted(r,action){try{return await authorize({action,engine:r.spec})===true;}catch{return false;}}
 function exited(r,retry,reason){
  r.handle=null;r.startedAt=null;r.lastHealthy=null;r.retryAt=null;r.reason=reason;
  if(retry&&r.desired&&r.spec.restart_safe&&r.attempts<r.spec.max_restarts&&!closing){
   r.state='restart_wait';r.retryAt=time()+r.spec.backoff_ms*2**r.attempts;
  }else{r.desired=false;r.state=reason==='requested_stop'?'stopped':'failed';}
 }
 async function start(r,retry){
  if(closing||!await permitted(r,retry?'restart':'start')){
   r.desired=false;r.state='stopped';r.retryAt=null;r.reason='authorization_denied';return;
  }
  r.state='starting';r.retryAt=null;r.reason=null;r.lastHealthy=null;r.startedAt=time();
  if(retry)r.attempts++;
  try{
   // A start error is ambiguous; never spawn a replacement until the host
   // has reconciled ownership. The port must not accept caller-supplied paths.
   const h=await port.start(r.spec);
   check(h!==null&&typeof h==='object','VIA_ENGINE_HANDLE_INVALID');
   r.handle=h;
  }catch{r.state='uncertain';r.desired=false;r.reason='start_unconfirmed';return;}
  if(!await permitted(r,'continue')){r.desired=false;await stop(r,false,'requested_stop');}
 }
 async function stop(r,retry,reason){
  if(!r.handle){
   if(r.state==='uncertain')return;
   exited(r,false,reason);return;
  }
  r.state='stopping';r.retryAt=null;
  try{
   // Stop is restricted to the exact opaque handle issued by this port.
   const outcome=await port.stop(r.handle);
   if(outcome?.state==='exited'&&outcome.containment_confirmed===true)exited(r,retry,reason);
   else{r.state='uncertain';r.desired=false;r.reason='stop_unconfirmed';}
  }catch{r.state='uncertain';r.desired=false;r.reason='stop_unconfirmed';}
 }
 async function inspect(r){
  if(r.state==='restart_wait'){
   if(!r.desired||closing){exited(r,false,'requested_stop');return;}
   if(time()>=r.retryAt)await start(r,true);
   return;
  }
  if(!r.handle||!['starting','running'].includes(r.state))return;
  if(!r.desired||closing||!await permitted(r,'continue')){r.desired=false;await stop(r,false,'requested_stop');return;}
  let x;
  try{x=await port.observe(r.handle);}catch{x=null;}
  if(x?.state==='exited'){
   if(x.containment_confirmed===true)exited(r,true,'engine_exited');
   else{r.state='uncertain';r.desired=false;r.reason='containment_unconfirmed';}
   return;
  }
  if(x?.state==='running'&&x.health==='ready'){
   r.state='running';r.lastHealthy=time();r.reason=null;return;
  }
  const elapsed=time()-(r.lastHealthy??r.startedAt);
  const limit=r.lastHealthy===null?r.spec.startup_ms:r.spec.health_ms;
  if(elapsed>=limit)await stop(r,true,'health_timeout');
 }
 return Object.freeze({
  start(id){return serial(async()=>{const r=row(id);check(!closing,'VIA_ENGINE_SUPERVISOR_CLOSED');check(!r.handle&&['stopped','failed'].includes(r.state),'VIA_ENGINE_ALREADY_OWNED');r.desired=true;r.attempts=0;await start(r,false);return view(r);});},
  stop(id){return serial(async()=>{const r=row(id);r.desired=false;await stop(r,false,'requested_stop');return view(r);});},
  tick(){return serial(async()=>{for(const r of rows.values())await inspect(r);return [...rows.values()].map(view);});},
  status(){return serial(async()=>[...rows.values()].map(view));},
  shutdown(){return serial(async()=>{closing=true;for(const r of rows.values()){r.desired=false;await stop(r,false,'requested_stop');}return [...rows.values()].map(view);});}
 });
}

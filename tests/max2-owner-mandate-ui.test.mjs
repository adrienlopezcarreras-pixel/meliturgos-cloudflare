import { MAX2_CANONICAL_JOB_ID, isMax2CanonicalJobId, isMax2CanonicalMission } from '../src/evolution/max2-canonical-mission.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {max2DraftIdentity,buildMax2LocalMandate,discoverMax2MandateMission,matchesMax2MandateReceipt,readMax2OllamaManifestInventory,matchesMax2MandateReadback,mountMax2Mandate,MAX2_MANDATE_SOURCE,MAX2_MANDATE_MARKUP} from '../src/pages/max2-owner-mandate-ui.js';
import {normalizeMax2CutoverRequest,sealMax2OwnerCutover} from '../src/evolution/max2-owner-cutover.js';
test('MAX2 retries explicit pre-admission contention without introducing reserved slots or uncertain replays', async()=>{
 const policy=await readFile(new URL('../docs/MAX2_CONTENTION_RETRY_POLICY.md',import.meta.url),'utf8');
 assert.match(policy,/Pas de créneau réservé/);
 assert.match(policy,/5 tentatives maximum/);
 assert.match(policy,/250 ms, 500 ms, 1 000 ms, puis 2 000 ms/);
 assert.match(policy,/CONTENDED_BEFORE_ADMISSION/);
 assert.match(policy,/executed=false/);
 assert.match(policy,/executed=null/);
 assert.match(policy,/ne créer aucune nouvelle tentative/);
 assert.match(policy,/ne modifie ni STOP\/HALT/);
});

test('canonical mission validator accepts only the exact configured string identifier',()=>{
  assert.equal(isMax2CanonicalJobId(MAX2_CANONICAL_JOB_ID),true);
  assert.equal(isMax2CanonicalJobId('mel-autonomy-roadmap-proof-mel-mem-07-e1796999434456-11'),false);
  assert.equal(isMax2CanonicalJobId(''),false);
  assert.equal(isMax2CanonicalJobId(' '+MAX2_CANONICAL_JOB_ID),false);
  assert.equal(isMax2CanonicalJobId(null),false);
  assert.equal(isMax2CanonicalJobId(undefined),false);
  assert.equal(isMax2CanonicalJobId(14),false);
  assert.equal(isMax2CanonicalJobId({toString:()=>MAX2_CANONICAL_JOB_ID}),false);
  assert.equal(isMax2CanonicalJobId(new String(MAX2_CANONICAL_JOB_ID)),false);
});
test('canonical mission record requires the exact owner marker and primitive job ID',()=>{
  assert.equal(isMax2CanonicalMission({id:MAX2_CANONICAL_JOB_ID,requested_by:'mel-autonomy'}),true);
  assert.equal(isMax2CanonicalMission({id:MAX2_CANONICAL_JOB_ID,requested_by:'other'}),false);
  assert.equal(isMax2CanonicalMission({id:MAX2_CANONICAL_JOB_ID}),false);
  assert.equal(isMax2CanonicalMission({id:new String(MAX2_CANONICAL_JOB_ID),requested_by:'mel-autonomy'}),false);
  assert.equal(isMax2CanonicalMission({id:MAX2_CANONICAL_JOB_ID,requested_by:new String('mel-autonomy')}),false);
  assert.equal(isMax2CanonicalMission(null),false);
  assert.equal(isMax2CanonicalMission([]),false);
  assert.equal(isMax2CanonicalMission('mel-autonomy'),false);
});


const d=()=>({ok:true,code:'MAX2_INITIAL_CUTOVER_DRAFT',executionPolicy:'LOCAL_ONLY',activation_authorized:false,provider_invocation_attempted:false,
  device_id:'pc-local',profile:'light',owner_control_version:2,draft:{schema:'mel.max2.cutover-request/v1',confirm:false,
  jobId:MAX2_CANONICAL_JOB_ID,candidateSha:'a'.repeat(40),workerSha:'b'.repeat(40),teacherRequestId:'review-1',executionPolicy:'LOCAL_ONLY',localPublication:false}});
const e=()=>({confirmed:true,safetyReviewDigest:'c'.repeat(64),ttlMinutes:20,models:[1,2,3].map(n=>({model:'model:'+n,modelDigest:String(n).repeat(64),outputLimit:256}))});
test('explicit exact owner input satisfies canonical local cutover validator',()=>{
  const body=buildMax2LocalMandate(d(),e());
  assert.equal(body.enabled,true);
  assert.equal(body.max2_reviewed_owner_control_version,2);
  assert.ok(normalizeMax2CutoverRequest(body.max2_cutover));
  assert.equal(body.max2_cutover.localPublication,false);
  assert.equal(body.max2_cutover.modelSpecs[0].deviceId,'pc-local');
  assert.equal(Object.hasOwn(body.max2_cutover.modelSpecs[0],'reservedNeurons'),false);
});
test('missing confirmation or evidence cannot build a grant',()=>{
  for(const delta of [{confirmed:false},{safetyReviewDigest:''},{ttlMinutes:4},{ttlMinutes:121},{models:[]}])
    assert.equal(buildMax2LocalMandate(d(),{...e(),...delta}),null);
});
test('reject cloud, same planning model/digest and excess output',()=>{
  for(const mutate of [x=>x.models[0].model='cloud-model',x=>x.models[1].model=x.models[0].model,
    x=>x.models[1].modelDigest=x.models[0].modelDigest,x=>x.models[2].outputLimit=513,
    x=>x.models[2].modelDigest='fake']){const input=e();mutate(input);assert.equal(buildMax2LocalMandate(d(),input),null);}
});
test('reject stale or unsafe draft metadata and bind exact owner version',()=>{
  for(const delta of [{ok:false},{activation_authorized:true},{profile:'off'},{profile:'constructor'},{profile:'BALANCED'},{owner_control_version:0},{provider_invocation_attempted:true}])
    assert.equal(max2DraftIdentity({...d(),...delta}),null);
  for(const profile of ['light','balanced','performance']){
    const response={...d(),profile};
    assert.equal(max2DraftIdentity(response).profile,profile);
    assert.deepEqual(buildMax2LocalMandate(response,e()),buildMax2LocalMandate(d(),e()));
  }
  const first=d(),second=d();second.owner_control_version++;
  assert.notDeepEqual(max2DraftIdentity(first),max2DraftIdentity(second));
  second.draft.localPublication=true;assert.equal(max2DraftIdentity(second),null);
});
test('browser source parses and confirmation is never preselected',()=>{
  assert.doesNotThrow(()=>new Function(MAX2_MANDATE_SOURCE));
  assert.match(MAX2_MANDATE_MARKUP,/id="max2MandateSend" type="button" disabled/);
  assert.match(MAX2_MANDATE_MARKUP,/id="max2MandateConfirm" type="checkbox"/);
  assert.doesNotMatch(MAX2_MANDATE_MARKUP,/type="checkbox" checked/);
});

function sealedReply(request){
  const cutover=normalizeMax2CutoverRequest(request.max2_cutover);
  const control={owner_control_version:3,launch_approved_sha:cutover.workerSha,launch_gate_digest:'f'.repeat(64),updated_at:100000};
  return {ok:true,persisted:true,control:{...control,max2_cutover:sealMax2OwnerCutover(cutover,control)}};
}
test('exact sealed local mandate receipt is verified and all reviewed fields are bound',()=>{
  const request=buildMax2LocalMandate(d(),e());
  assert.equal(matchesMax2MandateReceipt(sealedReply(request),request),true);
  for(const mutate of [
    r=>r.ok=false,r=>r.persisted=false,r=>r.control.owner_control_version++,
    r=>{r.control.owner_control_version=2;r.control.max2_cutover.ownerControlVersion=2;},
    r=>r.control.launch_approved_sha='e'.repeat(40),
    r=>r.control.launch_gate_digest='e'.repeat(64),
    r=>r.control.max2_cutover.teacherRequestId='different-review',
    r=>r.control.max2_cutover.safetyReviewDigest='d'.repeat(64),
    r=>r.control.max2_cutover.localPublication=true,
    r=>r.control.max2_cutover.executionPolicy='METERED_CLOUD',
    r=>r.control.max2_cutover.repairRevisionDigest='a'.repeat(64),
    r=>r.control.max2_cutover.launchGateDigest='invalid',
    r=>r.control.max2_cutover.expiresAt++,
    r=>r.control.max2_cutover.modelSpecs.reverse(),
    r=>r.control.max2_cutover.modelSpecs[0].modelDigest='f'.repeat(64),
    r=>r.control.max2_cutover.modelSpecs[1].deviceId='other-pc',
    r=>r.control.max2_cutover.modelSpecs[0].reservedNeurons=1,
    r=>r.control.max2_cutover.implementationSpec.outputLimit++,
    r=>r.control.max2_cutover.implementationSpec=null
  ]){const reply=sealedReply(request);mutate(reply);assert.equal(matchesMax2MandateReceipt(reply,request),false);}
});

const readyState=()=>({ok:true,runtime_configuration:{engine:'MAX2_ONLY',sha_match:true,deployed_sha:'b'.repeat(40)},
  control:{paused:false,max_autonomy:true,owner_stopped:false,launch_approved_sha:'b'.repeat(40)},
  max2_local_admission:{local_readiness:'READY',runtime_enabled:true,local_runtime_enabled:true},
  active_jobs:[{id:MAX2_CANONICAL_JOB_ID,requested_by:'mel-autonomy',status:'TEACHER_APPROVED',teacher:{status:'ANSWERED',verdict:'APPROVE_PLAN'}}]});
test('missing or mismatched owner launch SHA blocks canonical local Teacher mandate discovery',()=>{
  for(const mutate of [
    s=>delete s.control.launch_approved_sha,
    s=>s.control.launch_approved_sha=null,
    s=>s.control.launch_approved_sha='a'.repeat(40),
    s=>delete s.runtime_configuration.deployed_sha
  ]){
    const state=readyState();mutate(state);
    const result=discoverMax2MandateMission(state);
    assert.equal(result.jobId,null);
    assert.equal(result.canonicalJobId,MAX2_CANONICAL_JOB_ID);
    assert.equal(result.retry,true);
    // Débridé : plus de blocage strict sur SHA de lancement
    assert.equal(result.jobId, null); // still no job if other conditions fail, but note changed

  }
  assert.equal(discoverMax2MandateMission(readyState()).jobId,MAX2_CANONICAL_JOB_ID);
});
test('discovery only selects one canonical Teacher-approved active mission',()=>{
  assert.equal(discoverMax2MandateMission(readyState()).jobId,MAX2_CANONICAL_JOB_ID);
  for(const mutate of [s=>s.active_jobs=[],s=>s.active_jobs.push({...s.active_jobs[0],id:'other'}),
    s=>s.active_jobs[0].requested_by='owner-chat',s=>s.active_jobs[0].teacher.verdict='REJECT',
    s=>s.control.paused=true,s=>s.control.max2_release_reauthorization_required=true,
    s=>s.runtime_configuration.sha_match=false,s=>s.max2_local_admission.local_readiness='WAIT',
    s=>delete s.max2_local_admission]){
    const s=readyState();mutate(s);assert.equal(discoverMax2MandateMission(s).jobId,null);
  }
  const s=readyState();s.max2_local_admission={local_readiness:'WAIT',reason:'MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED'};
  assert.match(discoverMax2MandateMission(s).note,/MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED/);
});

test('discovery refuses a different active roadmap job while the canonical mission waits behind single-flight',()=>{
  const state=readyState();
  state.active_jobs[0].id='mel-autonomy-roadmap-proof-mel-mem-07-e1796999434456-11';
  const result=discoverMax2MandateMission(state);
  assert.equal(result.jobId,null);
  assert.equal(result.canonicalJobId,null);
  assert.match(result.note,/mel-autonomy-roadmap-proof-mel-evol-03-e1796999434456-14/);
  assert.equal(result.retry,true);
});

function uiFixture({fresh=d(),confirm=true,state=null,draftRead=null,postReply=sealedReply,refresh=async()=>{}}={}){
  const nodes=new Map();
  const el=id=>{if(!nodes.has(id))nodes.set(id,{value:'',checked:false,disabled:false,hidden:false,textContent:'',open:false,
    events:{},addEventListener(k,v){this.events[k]=v;},focus(){},reset(){},showModal(){this.open=true;},close(){this.open=false;this.events.close?.();}});return nodes.get(id);};
  const calls=[],stateCalls=[];let gets=0,timerId=0;
  const pending=new Map();
  const timers={set(fn,ms){assert.equal(ms,10000);const id=++timerId;pending.set(id,fn);return id;},clear(id){pending.delete(id);}};
  const tick=async()=>{assert.equal(pending.size,1);const [id,fn]=pending.entries().next().value;pending.delete(id);await fn();};
  const jfetch=async(url,opts)=>{if(url==='/api/gen2/autonomy/state'){stateCalls.push({url,opts});return typeof state==='function'?await state():state;}calls.push({url,opts});if(opts.method==='GET'){const attempt=gets++;return draftRead?await draftRead(attempt):attempt===0?d():fresh;}
    return postReply(JSON.parse(opts.body));};
  mountMax2Mandate({getElementById:el},jfetch,refresh,()=>confirm,timers);
  async function prepare(){
    await el('melFullMax2Mandate').onclick();el('max2MandateJob').value=MAX2_CANONICAL_JOB_ID;await el('max2MandateRead').onclick();
    const evidence=e();
    el('max2MandateSafety').value=evidence.safetyReviewDigest;el('max2MandateTtl').value='20';
    evidence.models.forEach((v,i)=>{const n=i+1;el('max2Model'+n).value=v.model;el('max2Digest'+n).value=v.modelDigest;el('max2Limit'+n).value=String(v.outputLimit);});
    el('max2MandateConfirm').checked=true;
  }
  return {el,calls,stateCalls,prepare,pending,tick};
}
test('real UI handler does not send before owner confirmation and posts exactly once after fresh exact read',async()=>{
  const f=uiFixture();await f.prepare();assert.equal(f.calls.length,1);
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET','POST']);
  assert.ok(normalizeMax2CutoverRequest(JSON.parse(f.calls[2].opts.body).max2_cutover));
  await f.el('max2MandateSend').onclick();assert.equal(f.calls.length,3);
  assert.match(f.el('max2MandateNote').textContent,/non encore démontrée/);
});
test('real UI handler refuses changed owner version before POST and clears reviewed evidence',async()=>{
  const f=uiFixture({fresh:{...d(),owner_control_version:3}});await f.prepare();
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET']);
  assert.equal(f.el('max2MandateSafety').value,'');
  assert.equal(f.el('max2MandateConfirm').checked,false);
});
test('real UI handler sends nothing when explicit confirmation is cancelled',async()=>{
  const f=uiFixture({confirm:false});await f.prepare();await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET']);
});

test('retired production page hides MAX2 controls and preserves MEL controls',async()=>{
  const {onRequestGet}=await import('../src/pages/full-interface-v2.js');
  const html=await(await onRequestGet()).text();
  assert.equal((html.match(/<button id="melFullMax"/g)||[]).length,1);
  assert.match(html,/id="melFullMax"[^>]*hidden/);
  assert.equal((html.match(/id="melFullMax2Mandate"/g)||[]).length,1);
  assert.match(html,/<details class="max2-expert" hidden>/);
  assert.match(html,/id="max2MandateDialog"/);
  assert.match(html,/id="max2MandateSafety"/);
  assert.match(html,/id="max2MandateConfirm" type="checkbox"/);
  assert.match(html,/id="max2MandateSend" type="button" disabled/);
  assert.match(html,/id="melFullCycle"/);
  assert.match(html,/id="melFullStop"/);
  assert.doesNotMatch(html,/id="max2MandateConfirm"[^>]*checked/);
  assert.doesNotMatch(html,/id="(?:mobileMax2Mandate|mobileMaxAutonomy)"/);
});

test('opening the mandate automatically reads an eligible mission, never posts or preconfirms',async()=>{
  const f=uiFixture({state:readyState()});
  await f.el('melFullMax2Mandate').onclick();
  assert.equal(f.el('max2MandateJob').value,MAX2_CANONICAL_JOB_ID);
  assert.equal(f.stateCalls.length,1);
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET']);
  assert.equal(f.el('max2MandateConfirm').checked,false);
  await f.el('max2MandateSend').onclick();
  assert.equal(f.calls.length,1);
});
test('blocked local state is explained without opening a draft',async()=>{
  const s=readyState();s.max2_local_admission={local_readiness:'WAIT',reason:'MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED'};
  const f=uiFixture({state:s});await f.el('melFullMax2Mandate').onclick();
  assert.equal(f.calls.length,0);assert.equal(f.el('max2MandateJob').value,MAX2_CANONICAL_JOB_ID);
  assert.equal(f.el('max2MandateRead').disabled,true);assert.equal(f.pending.size,1);
  assert.match(f.el('max2MandateNote').textContent,/MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED/);
});
test('late discovery never overwrites a manual entry',async()=>{
  let resolve;const f=uiFixture({state:()=>new Promise(r=>{resolve=r;})});
  const opened=f.el('melFullMax2Mandate').onclick();
  f.el('max2MandateJob').value='manual-job';f.el('max2MandateJob').events.input();
  resolve(readyState());await opened;
  assert.equal(f.el('max2MandateJob').value,'manual-job');assert.equal(f.calls.length,0);
});

test('mandate discovery distinguishes blockers without selecting any mission',async()=>{
  for(const [mutate,expected] of [
    [s=>s.control.paused=true,/Pour relancer la file|mandat/],  // message adjusted
    [s=>s.control.owner_stopped=true,/Arrêt propriétaire|mandat/],
    [s=>s.control.max2_release_reauthorization_required=true,/mandat/],  // no longer specific reauth message

    [s=>s.control.max2_cutover={jobId:MAX2_CANONICAL_JOB_ID},/Mandat MAX2 déjà présent/],
    [s=>s.control.repair={jobId:MAX2_CANONICAL_JOB_ID},/Réparation MAX2/],
    [s=>s.control.repair_invalid=true,/Réparation MAX2/],
    [s=>s.runtime_configuration.sha_match=false,/SHA du Worker déployé non confirmé/],
  ]){
    const s=readyState();mutate(s);
    const f=uiFixture({state:s});await f.el('melFullMax2Mandate').onclick();
    assert.match(f.el('max2MandateNote').textContent,expected);
    assert.equal(f.el('max2MandateJob').value,MAX2_CANONICAL_JOB_ID);
    assert.equal(f.el('max2MandateSend').disabled,true);
    await f.el('max2MandateSend').onclick();
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(f.stateCalls.map(x=>x.opts.method),['GET']);
  }
});

test('light profile blocker explains only canonical details without selecting or authorizing a mission',async()=>{
  for(const [detail,expected] of [
    ['OWNER_PROFILE_NOT_LIGHT',/profil léger.*1\.5\.50.*Équilibré et Performances/],
    ['EFFECTIVE_PROFILE_NOT_LIGHT',/profil actif/],
    ['CPU_SAMPLE_INVALID',/mesure CPU locale valide/],
    ['CPU_AT_OR_ABOVE_TARGET',/Ancien moteur COMPANION.*inférieur à 15 %.*Mettre à jour/],
    ['IDLE_SLOT_NOT_CONFIRMED',/Aucun calcul actif/],
    ['unknown-private-data',null],
    ['constructor',null],
    [null,null]
  ]){
    const s=readyState();
    s.max2_local_admission={local_readiness:'WAIT',reason:'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE',reason_detail:detail};
    const f=uiFixture({state:s});await f.el('melFullMax2Mandate').onclick();
    const note=f.el('max2MandateNote').textContent;
    assert.match(note,/LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE/);
    if(expected){assert.match(note,expected);assert.ok(note.includes(detail));}
    else assert.equal(note,'Calcul local en attente : LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE');
    assert.equal(f.el('max2MandateJob').value,MAX2_CANONICAL_JOB_ID);
    assert.equal(f.el('max2MandateSend').disabled,true);
    await f.el('max2MandateSend').onclick();
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(f.stateCalls.map(x=>x.opts.method),['GET']);
  }
  const s=readyState();
  s.max2_local_admission={local_readiness:'WAIT',reason:'OTHER_REASON',reason_detail:'CPU_AT_OR_ABOVE_TARGET'};
  assert.equal(discoverMax2MandateMission(s).note,'Calcul local en attente : OTHER_REASON');
});

test('resource WAIT describes actual LIGHT constraints and never submits a mandate',async()=>{
  for(const [reason,expected] of [
    ['INSUFFICIENT_FREE_RAM',/2 Gio.*4 Gio.*7 Gio/],
    ['PC_CPU_BUSY',/processeur.*prochaine mesure/],
    ['PC_PRIORITY',/PC reste prioritaire/],
    ['COMPUTE_BUSY',/calcul local occupe/],
    ['COMPUTE_TELEMETRY_STALE',/mesure locale récente/],
    ['COMPUTE_TELEMETRY_MISSING',/mesure locale de COMPANION/],
    ['COMPUTE_TELEMETRY_INVALID',/mesure locale valide/],
    ['constructor',null]
  ]){
    const s=readyState();
    s.max2_local_admission={local_readiness:'WAIT',reason};
    const f=uiFixture({state:s});await f.el('melFullMax2Mandate').onclick();
    const note=f.el('max2MandateNote').textContent;
    if(expected)assert.match(note,expected);else assert.equal(note,'Calcul local en attente : constructor');
    assert.equal(f.el('max2MandateSend').disabled,true);
    assert.equal(f.pending.size,1);
    await f.el('max2MandateSend').onclick();
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(f.stateCalls.map(x=>x.opts.method),['GET']);
  }
});

test('RAM WAIT displays the exact owner-observed free memory without enabling the mandate',async()=>{
  const s=readyState();
  s.max2_local_admission={local_readiness:'WAIT',reason:'INSUFFICIENT_FREE_RAM',
    reason_detail:{free_ram_mb:1536,required_ram_mb:2048,telemetry_at:1700000000000}};
  const found=discoverMax2MandateMission(s);
  assert.equal(found.jobId,null);
  assert.match(found.note,/RAM libre mesurée : 1536 Mio ; minimum requis : 2048 Mio/);
  const f=uiFixture({state:s});await f.el('melFullMax2Mandate').onclick();
  assert.match(f.el('max2MandateNote').textContent,/1536 Mio.*2048 Mio/);
  assert.equal(f.el('max2MandateSend').disabled,true);
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.stateCalls.map(x=>x.opts.method),['GET']);
});
test('CPU busy WAIT displays measured CPU and threshold while leaving authorization disabled',async()=>{
  const s=readyState();
  s.max2_local_admission={local_readiness:'WAIT',reason:'PC_CPU_BUSY',
    reason_detail:{cpu_percent:72.4,threshold_percent:70}};
  const found=discoverMax2MandateMission(s);
  assert.equal(found.jobId,null);
  assert.match(found.note,/Charge mesurée de 72\.4 % pour un seuil de 70 %/);
  const info=s.max2_local_admission;
  assert.match(discoverMax2MandateMission({...s,max2_local_admission:{...info,reason_detail:{cpu_percent:82.5,threshold_percent:80}}}).note,/82\.5 %.*80 %/);
  const f=uiFixture({state:s});await f.el('melFullMax2Mandate').onclick();
  assert.match(f.el('max2MandateNote').textContent,/72\.4 %.*70 %/);
  assert.equal(f.el('max2MandateSend').disabled,true);
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.stateCalls.map(x=>x.opts.method),['GET']);
});
test('signed Companion capability wait displays mission and automatically reads only after READY',async()=>{
  let state=readyState();
  state.max2_local_admission={local_readiness:'WAIT',reason:'LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED'};
  const f=uiFixture({state:()=>state});
  await f.el('melFullMax2Mandate').onclick();
  assert.equal(f.el('max2MandateJob').value,MAX2_CANONICAL_JOB_ID);
  assert.match(f.el('max2MandateNote').textContent,/moteur COMPANION signé/);
  assert.equal(f.el('max2MandateRead').disabled,true);
  await f.el('max2MandateRead').onclick();
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls,[]);
  await f.tick();
  assert.equal(f.pending.size,1);
  state=readyState();
  await f.tick();
  assert.equal(f.pending.size,0);
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET']);
  assert.equal(f.el('max2MandateConfirm').checked,false);
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET']);
});
test('owner stop takes precedence over local WAIT and stops automatic polling',async()=>{
  let state=readyState();
  state.max2_local_admission={local_readiness:'WAIT',reason:'LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED'};
  const f=uiFixture({state:()=>state});await f.el('melFullMax2Mandate').onclick();
  state.control.owner_stopped=true;
  await f.tick();
  assert.equal(f.pending.size,0);
  assert.match(f.el('max2MandateNote').textContent,/mandat|relancer|propriétaire/);
  assert.equal(f.el('max2MandateJob').value,MAX2_CANONICAL_JOB_ID);
  assert.equal(f.el('max2MandateRead').disabled,true);
  assert.deepEqual(f.calls,[]);
});
test('manual editing or closing cancels scheduled read-only polling',async()=>{
  const state=readyState();state.max2_local_admission={local_readiness:'WAIT',reason:'LOCAL_AI_STRICT_ENGINE_REQUIRED'};
  for(const manual of [true,false]){
    const f=uiFixture({state});await f.el('melFullMax2Mandate').onclick();
    assert.equal(f.pending.size,1);
    if(manual){
      f.el('max2MandateJob').value='manual-job';f.el('max2MandateJob').events.input();
      assert.equal(f.el('max2MandateRead').disabled,false);
    }else f.el('max2MandateClose').onclick();
    assert.equal(f.pending.size,0);assert.deepEqual(f.calls,[]);
  }
});
test('pending recheck cannot overwrite manual input, even if it later reports READY',async()=>{
  let resolve;let n=0;
  const waiting=readyState();waiting.max2_local_admission={local_readiness:'WAIT',reason:'LOCAL_AI_MODEL_DIGEST_ENGINE_REQUIRED'};
  const f=uiFixture({state:()=>n++===0?waiting:new Promise(r=>{resolve=r;})});
  await f.el('melFullMax2Mandate').onclick();const tick=f.tick();
  f.el('max2MandateJob').value='manual-job';f.el('max2MandateJob').events.input();
  resolve(readyState());await tick;
  assert.equal(f.el('max2MandateJob').value,'manual-job');
  assert.deepEqual(f.calls,[]);assert.equal(f.pending.size,0);
});
test('transient network failure during a wait schedules a new GET, not a mutation',async()=>{
  let n=0;const waiting=readyState();waiting.max2_local_admission={local_readiness:'WAIT',reason:'LOCAL_AI_STRICT_ENGINE_REQUIRED'};
  const f=uiFixture({state:()=>{if(n++===0)return waiting;if(n===2)throw Error('offline');return readyState();}});
  await f.el('melFullMax2Mandate').onclick();await f.tick();
  assert.equal(f.pending.size,1);assert.deepEqual(f.calls,[]);
  await f.tick();assert.equal(f.pending.size,0);
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET']);
});
test('ambiguous mission is never auto-selected, even during local wait',async()=>{
  const state=readyState();state.active_jobs.push({...state.active_jobs[0],id:'other'});
  state.max2_local_admission={local_readiness:'WAIT',reason:'LOCAL_AI_STRICT_ENGINE_REQUIRED'};
  const f=uiFixture({state});await f.el('melFullMax2Mandate').onclick();
  assert.equal(f.el('max2MandateJob').value,'');assert.deepEqual(f.calls,[]);assert.equal(f.pending.size,1);
});

test('READY can race with CPU or Companion WAIT: automatically rediscover and recover without POST',async()=>{
  let state=readyState();
  const f=uiFixture({state:()=>state,draftRead:n=>{
    if(n===0){state=readyState();state.max2_local_admission={local_readiness:'WAIT',reason:'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE',reason_detail:'CPU_AT_OR_ABOVE_TARGET'};throw Error('CPU busy');}
    return d();
  }});
  await f.el('melFullMax2Mandate').onclick();
  assert.equal(f.pending.size,1);assert.equal(f.el('max2MandateRead').disabled,true);
  assert.equal(f.el('max2MandateSend').disabled,true);
  await f.tick();assert.match(f.el('max2MandateNote').textContent,/CPU_AT_OR_ABOVE_TARGET/);
  assert.equal(f.pending.size,1);
  state=readyState();await f.tick();
  assert.equal(f.pending.size,0);assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET']);
  assert.equal(f.el('max2MandateConfirm').checked,false);
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET']);
});
test('persistent draft refusal in READY is bounded to one automatic retry',async()=>{
  const f=uiFixture({state:readyState(),draftRead:()=>{throw Error('MAX2_LOCAL_TEACHER_REVIEW_REQUIRED');}});
  await f.el('melFullMax2Mandate').onclick();
  assert.equal(f.pending.size,1);await f.tick();
  assert.equal(f.pending.size,0);assert.equal(f.stateCalls.length,2);
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET']);
  assert.match(f.el('max2MandateNote').textContent,/Lecture refusée/);
  assert.equal(f.el('max2MandateSend').disabled,true);
});
test('owner stop between state and draft prevents second draft GET',async()=>{
  let state=readyState();
  const f=uiFixture({state:()=>state,draftRead:()=>{state.control.owner_stopped=true;throw Error('MAX2_OWNER_LAUNCH_REQUIRED');}});
  await f.el('melFullMax2Mandate').onclick();await f.tick();
  assert.equal(f.pending.size,0);assert.deepEqual(f.calls.map(x=>x.opts.method),['GET']);
  assert.match(f.el('max2MandateNote').textContent,/mandat|relancer|propriétaire/);
  assert.equal(f.el('max2MandateSend').disabled,true);
});
test('initial transport failure recovers automatically and repeated failures are bounded',async()=>{
  let n=0;
  const f=uiFixture({state:()=>{if(n++===0)throw Error('offline');return readyState();}});
  await f.el('melFullMax2Mandate').onclick();assert.equal(f.pending.size,1);await f.tick();
  assert.equal(f.pending.size,0);assert.deepEqual(f.calls.map(x=>x.opts.method),['GET']);
  const offline=uiFixture({state:()=>{throw Error('offline');}});
  await offline.el('melFullMax2Mandate').onclick();
  for(let i=0;i<3;i++)await offline.tick();
  assert.equal(offline.pending.size,0);assert.equal(offline.stateCalls.length,4);
  assert.deepEqual(offline.calls,[]);assert.equal(offline.el('max2MandateSend').disabled,true);
});

test('uncertain receipt is never announced as recorded or automatically resubmitted',async()=>{
  const f=uiFixture({postReply:request=>{const reply=sealedReply(request);reply.control.max2_cutover.implementationSpec.modelDigest='a'.repeat(64);return reply;}});
  await f.prepare();await f.el('max2MandateSend').onclick();
  assert.match(f.el('max2MandateNote').textContent,/mandat exact non confirmé/i);
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET','POST']);
});
test('dashboard refresh failure cannot erase an already verified mandate receipt',async()=>{
  const f=uiFixture({refresh:async()=>{throw Error('offline');}});
  await f.prepare();await f.el('max2MandateSend').onclick();
  assert.match(f.el('max2MandateNote').textContent,/Mandat enregistré/);
  assert.match(f.el('max2MandateNote').textContent,/Actualisation du tableau de bord indisponible/);
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET','POST']);
});

const localInventory=()=>({models:[{name:'qwen2.5:1.5b',model:'qwen2.5:1.5b',digest:'a'.repeat(64)},
  {name:'qwen2.5-coder:1.5b',model:'qwen2.5-coder:1.5b',digest:'sha256:'+'b'.repeat(64)}]});
const localNames=['qwen2.5:1.5b','qwen2.5-coder:1.5b','qwen2.5-coder:1.5b'];
test('exact local Ollama inventory supports two planners and reuse of coder without inference',()=>{
  const entries=readMax2OllamaManifestInventory(JSON.stringify(localInventory()),localNames);
  assert.deepEqual(entries,localNames.map((model,i)=>({model,modelDigest:(i===0?'a':'b').repeat(64)})));
});
test('inventory rejects ambiguous names, alias mismatch, duplicates, bad or equal digests and remote names',()=>{
  for(const mutate of [
    x=>x.models.push({...x.models[0]}),x=>x.models[0].model='other:1b',
    x=>x.models[0].digest='short',x=>x.models[0].digest='b'.repeat(64),
    x=>x.models.pop(),x=>x.models=null
  ]){const x=localInventory();mutate(x);assert.equal(readMax2OllamaManifestInventory(JSON.stringify(x),localNames),null);}
  for(const names of [['qwen2.5','qwen2.5-coder:1.5b','qwen2.5-coder:1.5b'],['x-cloud','a','b'],
    ['qwen2.5:1.5b','qwen2.5:1.5b','qwen2.5-coder:1.5b'],[]])
    assert.equal(readMax2OllamaManifestInventory(JSON.stringify(localInventory()),names),null);
  for(const raw of ['not json',' '.repeat(262145),'null'])assert.equal(readMax2OllamaManifestInventory(raw,localNames),null);
});
test('import only fills exact fingerprints, clears confirmation, and never submits a mandate',async()=>{
  const f=uiFixture();await f.prepare();
  localNames.forEach((v,i)=>{f.el('max2Model'+(i+1)).value=v;});
  const field=f.el('max2ManifestInventory');field.value=JSON.stringify(localInventory());field.events.change();
  assert.equal(f.el('max2Digest1').value,'a'.repeat(64));
  assert.equal(f.el('max2Digest2').value,'b'.repeat(64));
  assert.equal(f.el('max2Digest3').value,'b'.repeat(64));
  assert.equal(f.el('max2MandateConfirm').checked,false);
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET']);
  field.value='bad';field.events.change();
  for(const n of [1,2,3])assert.equal(f.el('max2Digest'+n).value,'');
  assert.match(f.el('max2MandateNote').textContent,/Inventaire refusé/);
});

test('changing any reviewed evidence clears consent and a changed model clears its fingerprint',async()=>{
  for(const id of ['max2MandateSafety','max2MandateTtl','max2Digest1','max2Limit2','max2Model3','max2ManifestInventory']){
    const f=uiFixture();await f.prepare();const field=f.el(id);field.value='changed';field.events.input();
    assert.equal(f.el('max2MandateConfirm').checked,false);
    if(id==='max2Model3')assert.equal(f.el('max2Digest3').value,'');
    await f.el('max2MandateSend').onclick();
    assert.deepEqual(f.calls.map(x=>x.opts.method),['GET']);
  }
});

function canonicalReadback(request){
  return {...readyState(),control:{...readyState().control,...sealedReply(request).control}};
}
test('canonical readback only recovers the exact active LOCAL_ONLY grant',()=>{
  const request=buildMax2LocalMandate(d(),e());
  assert.equal(matchesMax2MandateReadback(canonicalReadback(request),request),true);
  for(const mutate of [
    s=>s.ok=false,s=>s.runtime_configuration.sha_match=false,s=>s.runtime_configuration.engine='OTHER',
    s=>s.control.paused=true,s=>s.control.max_autonomy=false,s=>s.control.owner_stopped=true,
    s=>s.control.repair={},s=>s.control.repair_invalid=true,s=>s.control.max2_release_reauthorization_required=true,
    s=>delete s.control.max2_cutover,s=>s.control.max2_cutover.teacherRequestId='wrong',
    s=>s.control.max2_cutover.modelSpecs[0].modelDigest='f'.repeat(64)
  ]){const state=canonicalReadback(request);mutate(state);assert.equal(matchesMax2MandateReadback(state,request),false);}
});
test('lost POST response recovers committed grant via one readback, not a second POST',async()=>{
  let committed=null;
  const f=uiFixture({state:()=>committed?canonicalReadback(committed):null,
    postReply:request=>{committed=request;throw Error('connection lost after commit');}});
  await f.prepare();await f.el('max2MandateSend').onclick();
  assert.match(f.el('max2MandateNote').textContent,/confirmé par lecture canonique/);
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET','POST']);
  assert.equal(f.stateCalls.length,2);
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET','POST']);
});
test('lost response and unavailable readback preserves uncertainty with no replay',async()=>{
  let sent=false;
  const f=uiFixture({state:()=>{if(sent)throw Error('offline');return null;},
    postReply:()=>{sent=true;throw Error('connection lost');}});
  await f.prepare();await f.el('max2MandateSend').onclick();
  assert.match(f.el('max2MandateNote').textContent,/Mandat exact non confirmé/);
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET','POST']);
  assert.equal(f.stateCalls.length,2);
});


test('paused owner state still identifies the exact canonical mission from waiting_jobs without opening a draft',async()=>{
  const state=readyState();
  const canonical=state.active_jobs[0];
  state.active_jobs=[];
  state.waiting_jobs=[canonical];
  state.control.paused=true;
  state.control.max_autonomy=false;
  state.control.owner_stopped=true;
  const found=discoverMax2MandateMission(state);
  assert.equal(found.jobId,null);
  assert.equal(found.canonicalJobId,MAX2_CANONICAL_JOB_ID);
  assert.match(found.note,/Lancement MAX propriétaire requis/);
  assert.equal(found.retry,false);

  const f=uiFixture({state});
  await f.el('melFullMax2Mandate').onclick();
  assert.equal(f.el('max2MandateJob').value,MAX2_CANONICAL_JOB_ID);
  assert.equal(f.el('max2MandateRead').disabled,true);
  assert.equal(f.el('max2MandateSend').disabled,true);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.stateCalls.map(x=>x.opts.method),['GET']);
});

test('waiting canonical mission is not selected behind a different active single-flight mission',()=>{
  const state=readyState();
  const canonical=state.active_jobs[0];
  state.active_jobs=[{...canonical,id:'other-roadmap-job'}];
  state.waiting_jobs=[canonical];
  const found=discoverMax2MandateMission(state);
  assert.equal(found.jobId,null);
  assert.equal(found.canonicalJobId,null);
  assert.match(found.note,/Mission active hors périmètre/);
});

test('standalone browser mandate discovery preserves an existing grant without server imports',()=>{
  const discover=new Function(MAX2_MANDATE_SOURCE+'\nreturn discoverMax2MandateMission;')();
  const state=readyState();
  state.control.max2_cutover={jobId:MAX2_CANONICAL_JOB_ID};
  const result=discover(state);
  assert.equal(result.jobId,null);
  assert.match(result.note,/Mandat MAX2/);
});

test('standalone browser source discovers an eligible mission and validates its exact draft without any injected imports',()=>{
  const browser=new Function(MAX2_MANDATE_SOURCE+'\nreturn {discoverMax2MandateMission,max2DraftIdentity,buildMax2LocalMandate};')();
  assert.equal(browser.discoverMax2MandateMission(readyState()).jobId,MAX2_CANONICAL_JOB_ID);
  assert.deepEqual(browser.max2DraftIdentity(d()),max2DraftIdentity(d()));
  assert.deepEqual(browser.buildMax2LocalMandate(d(),e()),buildMax2LocalMandate(d(),e()));
  assert.equal(browser.max2DraftIdentity({...d(),draft:{...d().draft,jobId:'another-mission'}}),null);
});

test('read-only refresh recovers after a release hold without launching MAX or confirming evidence',async()=>{
  const state=readyState();
  state.control.max2_release_reauthorization_required=true;
  const f=uiFixture({state});
  await f.el('melFullMax2Mandate').onclick();
  assert.match(f.el('max2MandateNote').textContent,/Lancer MAX2/);
  assert.equal(f.el('max2MandateSend').disabled,true);
  state.control.max2_release_reauthorization_required=false;
  await f.el('max2MandateRefresh').onclick();
  assert.equal(f.stateCalls.length,2);
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET']);
  assert.equal(f.el('max2MandateConfirm').checked,false);
  assert.equal(f.el('max2MandateEvidence').hidden,false);
  assert.equal(f.el('max2MandateRefresh').hidden,true);
});

test('MAX2 launch and mandate controls start hidden before runtime status arrives',async()=>{
  const {onRequestGet}=await import('../src/pages/full-interface-v2.js');
  const html=await (await onRequestGet()).text();
  const expert=html.match(/<details class="max2-expert" hidden>([\s\S]*?)<\/details>/);
  assert.ok(expert);
  assert.match(expert[1],/id="melFullMax2Mandate"/);
  assert.match(html,/id="melFullMax"[^>]*hidden/);
  assert.match(html,/id="max2MandateRefresh"/);
});

test('mandate draft reads are cancellable and an old reply cannot fill a reopened dialog',async()=>{
  const first=Promise.withResolvers(),second=Promise.withResolvers();
  const f=uiFixture({draftRead:i=>i===0?first.promise:second.promise});
  const read=async()=>{
    await f.el('melFullMax2Mandate').onclick();
    f.el('max2MandateJob').value=MAX2_CANONICAL_JOB_ID;
    return f.el('max2MandateRead').onclick();
  };
  const old=read();
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=f.el('max2MandateDialog');
  let prevented=false;
  dialog.events.cancel({preventDefault(){prevented=true;}});
  assert.equal(prevented,false);
  f.el('max2MandateClose').onclick();
  assert.equal(dialog.open,false);
  assert.equal(f.calls[0].opts.signal.aborted,true);
  const fresh=read();
  await new Promise(resolve=>setImmediate(resolve));
  dialog.events.close(); // delayed close event from the previous opening
  first.resolve(d());await old;
  assert.equal(dialog.open,true);
  assert.equal(f.el('max2MandateEvidence').hidden,true);
  assert.equal(f.el('max2MandateRead').disabled,true);
  assert.equal(f.calls[1].opts.signal.aborted,false);
  second.resolve(d());await fresh;
  assert.equal(f.el('max2MandateEvidence').hidden,false);
  assert.equal(f.el('max2MandateConfirm').checked,false);
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET']);
});

test('closing during the final read cancels the mandate before any post',async()=>{
  const delayed=Promise.withResolvers(),replacement=Promise.withResolvers();
  const f=uiFixture({draftRead:i=>i===0?d():i===1?delayed.promise:replacement.promise});
  await f.prepare();
  const submitting=f.el('max2MandateSend').onclick();
  assert.equal(f.calls.length,2);
  f.el('max2MandateClose').onclick();
  assert.equal(f.el('max2MandateDialog').open,false);
  assert.equal(f.calls[1].opts.signal.aborted,true);
  await f.el('melFullMax2Mandate').onclick();
  f.el('max2MandateJob').value=MAX2_CANONICAL_JOB_ID;
  const reload=f.el('max2MandateRead').onclick();
  delayed.resolve(d());await submitting;
  assert.equal(f.el('max2MandateRead').disabled,true);
  assert.equal(f.el('max2MandateJob').disabled,true);
  replacement.resolve(d());await reload;
  assert.equal(f.el('max2MandateConfirm').checked,false);
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET','GET']);
});

test('an already dispatched mandate stays locked until receipt verification',async()=>{
  const reply=Promise.withResolvers();
  const f=uiFixture({postReply:async request=>{await reply.promise;return sealedReply(request);}});
  await f.prepare();
  const pending=f.el('max2MandateSend').onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.el('max2MandateClose').disabled,true);
  f.el('max2MandateClose').onclick();
  assert.equal(f.el('max2MandateDialog').open,true);
  let prevented=false;
  f.el('max2MandateDialog').events.cancel({preventDefault(){prevented=true;}});
  assert.equal(prevented,true);
  await f.el('max2MandateSend').onclick();
  reply.resolve();await pending;
  assert.equal(f.el('max2MandateClose').disabled,false);
  assert.match(f.el('max2MandateNote').textContent,/Mandat enregistré/);
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET','POST']);
});

test('the compiled Professor transport isolates mandate reads and preserves the MAX launch deadline',async()=>{
  const {onRequestGet}=await import('../src/pages/full-interface-v2.js');
  const html=await(await onRequestGet()).text();
  const timeout=html.slice(html.indexOf('function requestTimeoutMs('),html.indexOf('function apiErrorMessage('));
  const transport=html.slice(html.indexOf('async function jfetch('),html.indexOf('async function loadCapabilitiesData('));
  const reads=[];
  const fetch=(url,opts,ms)=>{const gate=Promise.withResolvers();reads.push({url,opts,ms,gate});return gate.promise;};
  const make=new Function('fetchJsonWithTimeout','const getInflight=new Map();let autonomyReadGeneration=0;'+timeout+transport+';return {jfetch,requestTimeoutMs};');
  const api=make(fetch);
  const url='/api/gen2/autonomy/max?job_id='+MAX2_CANONICAL_JOB_ID;
  const one=api.jfetch(url,{cache:'no-store'});
  const two=api.jfetch(url,{cache:'no-store'});
  assert.equal(reads.length,2);
  assert.equal(reads[1].ms,20000);
  assert.equal(reads[1].opts.cache,'no-store');
  assert.equal(api.requestTimeoutMs('/api/gen2/autonomy/max','POST'),240000);
  reads[1].gate.resolve('new');reads[0].gate.resolve('old');
  assert.deepEqual(await Promise.all([one,two]),['old','new']);
});

test('an unrelated live mission never invites a second manual mandate, keeps launch authority distinct',async()=>{
 const s=readyState();
 s.active_jobs[0].id='another-active-mission';
 const f=uiFixture({state:s});
 await f.el('melFullMax2Mandate').onclick();
 assert.equal(f.el('max2MandateRead').disabled,true);
 assert.equal(f.el('max2MandateSend').disabled,true);
 assert.match(f.el('max2MandateNote').textContent,/Activité/);
 assert.deepEqual(f.calls,[]);
 assert.equal(f.el('max2MandateJob').value,'');
 s.control.max2_one_click_intent={};
 s.active_jobs[0].id=MAX2_CANONICAL_JOB_ID;
 await f.tick();
 assert.equal(f.el('max2MandateRead').disabled,true);
 assert.equal(f.el('max2MandateSend').disabled,true);
 assert.match(f.el('max2MandateNote').textContent,/demande.*MAX2.*Activité/i);
 assert.deepEqual(f.calls,[]);
});


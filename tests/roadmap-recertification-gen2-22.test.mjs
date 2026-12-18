import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { runAutonomyRuntimeTick } from '../src/evolution/autonomy-runtime-core.js';
import { AUTONOMY_RUNTIME_LEASE_KEY } from '../src/evolution/autonomy-runtime-lease.js';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { createGen2Runtime } from '../src/core/orchestrator/gen2-runtime.js';
import { localPcMediaCommand } from '../src/models/local-pc-media.js';
import { computeRoadmapTruth, ROADMAP_TRUTH_WINDOW_MS } from '../src/roadmap/roadmap-truth.js';
import { withRuntimeRecertification, executeRuntimeRecertification, isCurrentRuntimeRecertificationJob } from '../src/roadmap/runtime-recertification.js';
const id='GEN2-22', capability='media.local-voice-roundtrip.verify', sha='a'.repeat(40);
const item={id,title:'Audio / transcription / voix',status:'DONE_VERIFIED'};

// Synthetic PCM exercises the real decoder. These records never certify hardware.
function pcm(silent){
 const raw=Buffer.alloc(44+8000);
 raw.write('RIFF');raw.writeUInt32LE(raw.length-8,4);raw.write('WAVEfmt ',8);
 raw.writeUInt32LE(16,16);raw.writeUInt16LE(1,20);raw.writeUInt16LE(1,22);
 raw.writeUInt32LE(8000,24);raw.writeUInt32LE(16000,28);raw.writeUInt16LE(2,32);
 raw.writeUInt16LE(16,34);raw.write('data',36);raw.writeUInt32LE(raw.length-44,40);
 if(!silent)for(let i=44;i<raw.length;i+=2)raw.writeInt16LE(Math.round(9000*Math.sin(i/5)),i);
 return raw;
}
async function fixture(t,mode='ok'){
 const DB=sqliteD1({maintenanceFence:true});t.after(()=>DB.close());
 const now=Date.now(),device='test-machine',sentence='Bonjour, essai privé.';
 await DB.prepare('CREATE TABLE computer_devices(id TEXT PRIMARY KEY,platform TEXT,halted INTEGER,last_seen_at INTEGER,metadata TEXT)').run();
 await DB.prepare('CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,created_at INTEGER,finished_at INTEGER,status TEXT,plan_json TEXT,result_json TEXT,error_code TEXT)').run();
 await DB.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,timestamp INTEGER,action TEXT,path TEXT,details_json TEXT,client_ip TEXT,user_agent TEXT,request_method TEXT,response_status INTEGER,error_message TEXT,duration_ms INTEGER,created_at INTEGER)').run();
 await DB.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
  .bind('mel-autonomy-control',now,'MAX_AUTONOMY',JSON.stringify({paused:false,max_autonomy:true,owner_control_version:1})).run();
 await DB.prepare('INSERT INTO computer_devices VALUES(?,?,?,?,?)').bind(device,'windows',mode==='halted'?1:0,now,
  JSON.stringify({remote_access_enabled:true,local_compute_enabled:mode!=='disabled',engine_heartbeat_at:now})).run();
 const raw=mode==='invalidWav'?Buffer.from('not-a-wave'):pcm(mode==='silent');
 const hash=Buffer.from(await crypto.subtle.digest('SHA-256',raw)).toString('hex');
 const from=mode==='expired'?now-ROADMAP_TRUTH_WINDOW_MS:mode==='future'?now+60000:now;
 for(const [kind,cap] of [['speech','media.audio.synthesize'],['transcribe','media.audio.transcribe']]){
  const tts=kind==='speech',at=from-(tts?4000:2000);
  if(!tts&&mode==='missing')continue;
  const input=tts?{kind,text:sentence}:{kind,sha256:mode==='wrongFile'?'0'.repeat(64):hash};
  const payload=localPcMediaCommand(input);
  if(tts&&mode==='modified')payload.command+='\n# changed';
  const plan={schema:'mel.devices.pc-control.v1',owner_authorized:mode!=='denied',steps:[{id:'pc-control-1',action:'system.exec',payload}]};
  const output=tts?{action:'local.media',kind,media_b64:raw.toString('base64'),mime:'audio/wav',sha256:mode==='hash'?'f'.repeat(64):hash}:
   {action:'local.media',kind,text_b64:Buffer.from(mode==='different'?'autre résultat':'bonjour essai prive').toString('base64')};
  const result={outputs:[{stdout:JSON.stringify(output)}]};
  await DB.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?,?,?,?)')
   .bind(kind,!tts&&mode==='other'?'another':device,(mode==='session'?'foreign-':'local-media-')+kind,at,at+200,
    mode==='failed'?'FAILED':'SUCCEEDED',JSON.stringify(plan),mode==='invalid'?'invalid':JSON.stringify(result),null).run();
  if(mode!=='missingAudit')await DB.prepare('INSERT INTO audit_logs(action,details_json,created_at) VALUES(?,?,?)')
   .bind('capability_bus',JSON.stringify({event_id:crypto.randomUUID(),capability:cap,status:'SUCCEEDED'}),at+300).run();
 }
 const repo=new D1DevJobRepository(DB);
 const rawJob=await repo.create({id:'voice-job',requested_by:'mel-autonomy',goal:item.title,optional_context:{roadmap_id:id,work_mode:'VERIFY_RUNTIME'}});
 const job=await repo.update(rawJob.id,{status:'PLANNING'});
 let calls=0;
 const deny=()=>{calls++;throw Error('No external inference');};
 const env={DB,MEL_DEPLOYED_GIT_SHA:sha,MEL_INFERENCE:'LOCAL_ONLY',AI:{run:deny}};
 const {bus}=createGen2Runtime({env,fetchImpl:deny});
 const truth=deployedSha=>computeRoadmapTruth(DB,[{items:[item]}],{deployedSha});
 return {DB,env,repo,check:()=>bus.execute(capability,{}, {owner:'mel-autonomy',permissions:[]}),
  run:()=>executeRuntimeRecertification(env,repo,job),truth,calls:()=>calls};
}

test('GEN2-22 joins real decoder, local command pair, current deployed mission and exact audit without new actions',async t=>{
 const f=await fixture(t);
 const before=await f.DB.prepare('SELECT * FROM computer_commands ORDER BY id').all();
 const diagnostic=await f.check();
 assert.deepEqual(diagnostic,{ok:true,scope:'local-receipts',source_sha:sha,matching_transcript:true});
 const direct=await f.truth(sha);
 assert.notEqual(direct.items[id].truth,'VERIFIED_LIVE');
 const planned=withRuntimeRecertification([item],direct);
 assert.equal(planned.length,1);assert.equal(planned[0].mode,'VERIFY_RUNTIME');
 assert.equal(planned[0].verification_capability,capability);
 const result=await f.run();assert.equal(result.status,'VERIFIED',result.code);
 const truth=await f.truth(sha);
 assert.equal(truth.items[id].truth,'VERIFIED_LIVE');
 assert.equal(isCurrentRuntimeRecertificationJob(result.job,truth),true);
 const other=await f.truth('b'.repeat(40));
 assert.notEqual(other.items[id].truth,'VERIFIED_LIVE');
 assert.equal(isCurrentRuntimeRecertificationJob(result.job,other),false);
 assert.equal(result.job.result_json.runtime_recertification.external_acceptance_verified,false);
 const audit=await f.DB.prepare('SELECT details_json FROM audit_logs').all();
 assert.doesNotMatch(JSON.stringify([result,truth,audit]),/test-machine|Bonjour|privé|media_b64|text_b64|system.exec/i);
 assert.equal(f.calls(),0);assert.deepEqual(await f.DB.prepare('SELECT * FROM computer_commands ORDER BY id').all(),before);
 await f.DB.prepare("UPDATE audit_logs SET details_json='{}' WHERE id=?").bind(result.job.result_json.runtime_recertification.audit_id).run();
 assert.notEqual((await f.truth(sha)).items[id].truth,'VERIFIED_LIVE');
});
test('GEN2-22 requires fresh local authority, correlated successful evidence, audible WAV and matching speech',async t=>{
 for(const mode of ['missing','halted','disabled','expired','future','other','wrongFile','silent','invalidWav','hash','different','modified','denied','session','failed','invalid','missingAudit']){
  const f=await fixture(t,mode);
  await assert.rejects(f.check(),e=>/^VOICE_PROOF_/.test(e.code)&&!String(e).includes('privé'),mode);
  assert.equal(f.calls(),0);
  assert.notEqual((await f.truth(sha)).items[id].truth,'VERIFIED_LIVE',mode);
 }
});
for(const loseAudit of [false,true])test('MAX2 rechecks voice evidence after persistence, audit lost = '+loseAudit,async t=>{
 const f=await fixture(t);
 const owner='local-voice-test',at=Date.now(),expires=at+120000;
 const record=(key,value,status,info)=>f.DB.prepare(
  'INSERT OR REPLACE INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)'
 ).bind(key,value,status,JSON.stringify(info)).run();
 await record('mel-autonomy-control',at,'MAX_AUTONOMY',{paused:false,max_autonomy:true,owner_control_version:at,
  launch_approved_sha:sha,launch_gate_digest:'d'.repeat(64),source:'owner-ui',updated_at:at});
 await record(AUTONOMY_RUNTIME_LEASE_KEY,expires,'LEASED:'+owner,{kind:'AUTONOMY_RUNTIME_LEASE',expires_at:expires});
 const roadmap=withRuntimeRecertification([item],await f.truth(sha));
 if(loseAudit)await f.DB.prepare("CREATE TRIGGER lose_voice_event AFTER UPDATE OF status ON dev_jobs WHEN NEW.status='COMPLETED' BEGIN UPDATE audit_logs SET details_json='{}' WHERE id=json_extract(NEW.result_json,'$.runtime_recertification.audit_id'); END").run();
 const env={...f.env,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',
  MEL_TEACHER_COMPLETIONS_URL:'https://metadata.invalid/completions.jsonl'};
 const calls=[];
 const result=await runAutonomyRuntimeTick(env,{repository:f.repo,epochMs:0,runtimeLeaseOwner:owner,roadmap,
  fetchImpl:async (url,options={})=>{
   if(url===env.MEL_TEACHER_COMPLETIONS_URL&&(options.method||'GET')==='GET')return new Response('');
   calls.push('unexpected');throw Error('No network');
  }});
 assert.equal(result.runtime_recertification?.status,loseAudit?'BLOCKED':'VERIFIED',JSON.stringify(result.progress));
 assert.equal(result.progress.advanced,!loseAudit);assert.equal(result.max2.cloudFallbackAllowed,false);
 assert.equal(result.max2.releaseAuthorized,false);assert.deepEqual(calls,[]);assert.equal(f.calls(),0);
 if(loseAudit)assert.equal(result.progress.block_reason,'ROADMAP_RECERTIFICATION_PROOF_RECHECK_REQUIRED');
 else assert.equal(result.progress.completed_roadmap_items,1);
});
test('newer voice failures and reused bus events prevent certification',async t=>{
 const f=await fixture(t);
 const event=await f.DB.prepare("SELECT details_json FROM audit_logs WHERE id=1").first();
 await f.DB.prepare("UPDATE audit_logs SET details_json=json_set(details_json,'$.event_id',?) WHERE id=2")
  .bind(JSON.parse(event.details_json).event_id).run();
 await assert.rejects(f.check(),{code:'VOICE_PROOF_AUDIT_REQUIRED'});
 await f.DB.prepare("UPDATE audit_logs SET details_json=json_set(details_json,'$.event_id',?) WHERE id=2")
  .bind(crypto.randomUUID()).run();
 assert.equal((await f.run()).status,'VERIFIED');
 await f.DB.prepare('INSERT INTO audit_logs(action,details_json,created_at) VALUES(?,?,?)')
  .bind('capability_bus',JSON.stringify({event_id:crypto.randomUUID(),capability:'media.audio.transcribe',status:'FAILED'}),Date.now()).run();
 assert.notEqual((await f.truth(sha)).items[id].truth,'VERIFIED_LIVE');
 await assert.rejects(f.check(),{code:'VOICE_PROOF_AUDIT_REQUIRED'});
});

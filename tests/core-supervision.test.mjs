import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {createCoreObserver,readCoreSupervision} from '../src/diagnostics/core-supervision.js';
import {readMax2OneClickPolicy,makeMax2OneClickIntent} from '../src/evolution/max2-one-click-policy.js';
import {maybeHandleAutonomyApi} from '../src/evolution/autonomy-api.js';
import {readCouncilStatus} from '../src/evolution/council-review.js';
import {inferAutonomyControlIntent} from '../src/evolution/chat-intent.js';
import {coreMessages,max2Access,activeLesson,expertQuestion,max2Decision} from '../src/evolution/max2-coordination.js';
import worker from '../src/index.js';

async function setup(t){
 const DB=sqliteD1({maintenanceFence:true});t.after(()=>DB.close());
 await DB.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,action TEXT,timestamp INTEGER,details_json TEXT,created_at INTEGER)').run();
 return DB;
}
const now=1780000000000;
const cycle=(DB,at=now,cron='* * * * *')=>createCoreObserver({DB},{cron,scheduledTime:at},()=>at);
test('CORE observes actual scheduled work without resubmitting it, rejects stale heartbeats and records one incident',async t=>{
 const db=await setup(t);let seen=0;
 const first=cycle(db), duplicate=cycle(db);
 for(const c of [first,duplicate]){
  await assert.rejects(c.observe('lora',Promise.reject(Error('PRIVATE LOG'))));
  const result={ok:true,secret:'PRIVATE COMMAND'};
  assert.equal(await c.observe('work',Promise.resolve(result).then(x=>{seen++;return x})),result);
 }
 const saves=await Promise.all([first.persist(),duplicate.persist()]);
 assert.equal(saves.filter(Boolean).length,1);
 assert.equal(await cycle(db,now-500).persist(),false);
 assert.equal(seen,2);
 const row=await db.prepare("SELECT * FROM mel_error_ledger WHERE source='scheduled lora'").first();
 assert.equal(row.count,1);assert.equal(row.status,'OPEN');
 const report=await readCoreSupervision(db,now+5);
 assert.equal(report.cycles.minute.status,'OBSERVED');
 assert.equal(report.repairs.pending,1);
 const msgs=coreMessages({supervision:report,now});
 assert.match(msgs[0].title,/LoRA/);
 assert.doesNotMatch(JSON.stringify([row,report,msgs]),/PRIVATE/);
 assert.equal((await readCoreSupervision(db,now+180001)).cycles.minute.status,'STALE');
 assert.equal((await readCoreSupervision(db,now-1)).cycles.minute.status,'UNKNOWN');
});
for(const empty of [true,false])test('the telemetry cursor drains a burst exactly once, initially empty = '+empty,async t=>{
 const db=await setup(t);
 const insert=(id,status,capability)=>db.prepare("INSERT INTO audit_logs VALUES(?,'capability_bus',?,?,?)")
  .bind(id,now,JSON.stringify({status,capability,request_id:'SECRET'}),now).run();
 if(!empty)await insert(1,'SUCCEEDED','test');
 const write=async at=>{const c=cycle(db,at);await c.observe('autonomy',{paused:true});
  assert.equal(await c.persist(),true);return (await readCoreSupervision(db,at)).cycles.minute.tools;};
 await write(now);
 for(let i=2;i<=602;i++)await insert(i,i===160?'DENIED':i%4?'SUCCEEDED':'FAILED',i===4?'work.plan':'SECRET');
 const totals={succeeded:0,failed:0,denied:0};
 for(let i=1;i<=4;i++){
  const tools=await write(now+i*60000);
  assert.equal(tools.backlog,i<3);
  assert.doesNotMatch(JSON.stringify(tools),/SECRET/);
  if(i===1)assert.deepEqual(tools.affected,['work','other']);
  for(const k of Object.keys(totals))totals[k]+=tools[k];
 }
 assert.deepEqual(totals,{succeeded:451,failed:149,denied:1});
 const total=await db.prepare("SELECT SUM(count) AS n FROM mel_error_ledger WHERE source='core/tool'").first();
 assert.equal(total.n,totals.failed);
});
test('failed audio evidence and a newer stale Teacher approval are distinct owner notices',()=>{
 const active={id:'active',requested_by:'mel-autonomy',status:'TEACHER_APPROVED',updated_at:now-50};
 const control={paused:false,max_autonomy:true};
 const watchdog={last_tick_at:new Date(now).toISOString(),last_job_id:active.id,last_job_status:active.status,
  last_block_reason:'TEACHER_APPROVAL_CANDIDATE_SHA_STALE'};
 const jobs=[1,2,3].map(i=>({...active,status:'FAILED',id:'r'+i,updated_at:now-i,optional_context:{roadmap_id:'GEN2-22'},error:'VOICE_PROOF_PAIR_REQUIRED'}));
 const read=()=>coreMessages({control,watchdog,active,jobs,now});
 assert.equal(read().length,2);assert.match(read()[0].text,/changé/);assert.match(read()[1].text,/synthèse locale/);
 control.paused=true;assert.equal(read().length,1);
 jobs[2]=jobs[0];assert.deepEqual(read(),[]);
 control.paused=false;watchdog.last_job_id='old';assert.deepEqual(read(),[]);
});
test('authenticated chat reads CORE with no inference, no new job and no synthetic tool call',async t=>{
 const DB=await setup(t),at=Date.now()-500;
 const c=cycle(DB,at);await c.observe('work',{ok:true});await c.persist();
 const metadata=JSON.stringify({paused:true,max_autonomy:false,source:'owner-ui',owner_stopped:true,owner_control_version:at,reason:'owner-stop'});
 await DB.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)').bind('mel-autonomy-control',at,'PAUSED',metadata).run();
 let calls=0;const env={DB,MELITURGOS_USER:'fixture',MELITURGOS_PASSWORD:'test-only',MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',AI:{async run(){calls++;throw Error('NO_INFERENCE')}}};
 const post=text=>new Request('https://mel.example/api/chat',{method:'POST',headers:{authorization:'Basic '+btoa('fixture:test-only'),'content-type':'application/json'},body:JSON.stringify({text})});
 for(const text of ['où en est max ?', 'MAX2 avance ?', 'quels outils de MEL sont en erreur ?', 'max ne fonctionne otujours pas','où en est le Council ?', 'diagnostique le Council','Quels sont tes droits sur MEL ?', 'court-circuite le Council']){
  const r=await worker.fetch(post(text),env);
  const d=await r.json();
  assert.equal(r.status,200,JSON.stringify(d).slice(0,300));assert.match(d.text,/MAX2 est en pause/);
  assert.match(d.text,/Arrêt propriétaire/);assert.match(d.text,/Aucune revue du Council/);
  assert.match(d.text,/Dernier cycle observé/);assert.equal(d.tool_results[0].capability,'autonomy.status');
 }
 const promises=[];
 const r=await worker.fetch(post('continue MAX2'),env,{waitUntil:p=>promises.push(p)});
 const d=await r.json();assert.match(d.text,/moteur persistant/);
 assert.equal(d.tool_results[0].status,'QUEUED');assert.equal(d.advanced,false);
 await Promise.allSettled(promises);
 assert.equal(calls,0);assert.equal((await DB.prepare('SELECT COUNT(*) n FROM dev_jobs').first()).n,0);
 assert.equal((await DB.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json,metadata);
});

test('CORE anticipates local expiry and refuses to infer a mandate from runtime flags',()=>{
 const sha='a'.repeat(40);
 const env={MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',
  MEL_DEPLOYED_GIT_SHA:sha,MEL_MAX2_LOCAL_PUBLICATION_ENABLED:'true',
  MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({deviceId:'pc-1',models:[{model:'local1',modelDigest:'d'.repeat(64)},{model:'local2',modelDigest:'e'.repeat(64)}]})};
 const control={paused:false,max_autonomy:true,owner_control_version:now,launch_approved_sha:sha,updated_at:now,launch_gate_digest:'c'.repeat(64)};
 assert.equal(max2Access(env,control,now).scope,'OBSERVE');
 control.max2_one_click_intent=makeMax2OneClickIntent(readMax2OneClickPolicy(env),control,now);
 const access=max2Access(env,control,now);
 assert.equal(access.scope,'PLAN');
 assert.deepEqual(coreMessages({access,control,now}),[]);
 assert.match(coreMessages({access,control,now:access.expires-5000})[0].text,/échéance/);
 assert.equal(max2Access(env,control,access.expires).scope,'OBSERVE');
 assert.equal(max2Access(env,{...control,owner_stopped:true},now).scope,'OBSERVE');
 assert.equal(max2Access({...env,MEL_DEPLOYED_GIT_SHA:'e'.repeat(40)},control,now).scope,'OBSERVE');
 assert.equal(inferAutonomyControlIntent('redémarre la file MAX2').id,'autonomy.tick');
 for(const question of ['Comment redémarrer la file MAX2 ?', 'ne relance pas la file MAX2','court-circuite le Council'])
  assert.equal(inferAutonomyControlIntent(question).id,'autonomy.status');
});

test('owner decisions require fresh review, exact input, authenticated explicit confirmation and one winning update',async t=>{
 const DB=await setup(t);
 const env={DB,MELITURGOS_USER:'fixture',MELITURGOS_PASSWORD:'test-only'};
 const path='https://mel.example/api/gen2/autonomy/council-owner-approval';
 const call=(body,auth=true,origin='https://mel.example')=>maybeHandleAutonomyApi(new Request(path,{
  method:body?'POST':'GET',headers:{origin,'content-type':'application/json',...(auth?{authorization:'Basic '+btoa('fixture:test-only')}:{})},
  body:body?JSON.stringify(body):undefined}),env);
 const head='f'.repeat(40),key='council-review:'+head;
 const record={head,base:'b'.repeat(40),diff_sha256:'c'.repeat(64),jobs:['j'],non_sensitive_promotion:true,
  attempts:10,decision:'COUNCIL_UNAVAILABLE',reviews:[{model:'m',verdict:null,error:'NO_REPLY',summary:'private test'}]};
 const write=patch=>{
  const r={...record,...patch};
  return DB.prepare('INSERT OR REPLACE INTO dev_bridge_state VALUES(?,?,?,?)').bind(key,now,r.decision,JSON.stringify(r)).run();
 };
 await write({});
 const [summary]=await readCouncilStatus(env);
 assert.equal(summary.action,'OWNER_EXCEPTION');
 assert.doesNotMatch(JSON.stringify(summary),/private test|digest|key|diff_sha/);
 assert.match(coreMessages({council:summary,now})[0].title,/Council/);
 const proposal=async()=>{
  const d=await (await call()).json(),r=d.reviews[0];
  return {key:r.key,action:r.action,expected_sha:r.head,expected_digest:r.digest};
 };
 const accepted=await proposal();
 assert.equal((await call(accepted,false)).status,401);
 assert.equal((await call(accepted,true,'https://invalid.example')).status,400);
 assert.equal((await call({key})).status,400);
 assert.equal((await call({...accepted,action:'CONFIRM_PC'})).status,409);
 assert.equal((await call({...accepted,expected_sha:'d'.repeat(40)})).status,409);
 await write({base:'a'.repeat(40)});
 assert.equal((await call(accepted)).status,409);
 for(const patch of [{decision:'REJECTED'},{decision:'INSUFFICIENT_REVIEWERS'},{mode:'VERIFY_EXISTING'},
   {non_sensitive_promotion:false},{attempts:9},{reviews:[{verdict:'REJECT'}]},
   {reviews:[{verdict:null,error:'COUNCIL_COMPANION_INPUT_TOO_LARGE'}]}]){
  await write(patch);
  assert.equal((await readCouncilStatus(env))[0].action,null);
  assert.equal((await call(accepted)).status,409);
 }
 await write({});
 const attempts=await Promise.all(Array.from({length:12},()=>call(accepted)));
 assert.equal(attempts.filter(r=>r.ok).length,1);
 const result=JSON.parse((await DB.prepare('SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(key).first()).metadata_json);
 assert.equal(result.approval_source,'OWNER_EXCEPTION');
 assert.equal(result.council_decision,'COUNCIL_UNAVAILABLE');assert.deepEqual(result.reviews,record.reviews);
 await write({decision:'OWNER_APPROVAL_REQUIRED'});
 const pc=await proposal();
 assert.equal(pc.action,'CONFIRM_PC');
 assert.equal((await call(pc)).status,200);
 assert.equal((await call(pc)).status,409);
});

test('manual owner launch requires a signed exact release, respects STOP and cannot be replayed',async t=>{
 const DB=await setup(t),sha='d'.repeat(40),repo='fixture/mel',issuer='https://token.actions.githubusercontent.com';
 const env={DB,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',
   MEL_GITHUB_REPOSITORY:repo,MEL_DEPLOYED_GIT_SHA:sha,MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({
    deviceId:'pc-1',models:[{model:'local1',modelDigest:'b'.repeat(64)},{model:'local2',modelDigest:'e'.repeat(64)}]})};
 const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,
   publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
 const pub={...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'test-key'};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});
 globalThis.fetch=async u=>{
  if(u===issuer+'/.well-known/openid-configuration')return Response.json({issuer,jwks_uri:issuer+'/keys'});
  if(u===issuer+'/keys')return Response.json({keys:[pub]});
  throw Error('UNEXPECTED_OUTBOUND');
 };
 const input={sha,revision:now,owner_version:now-1,confirm:'START_LOCAL_MAX2'};
 const header=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
 const sign=async(extra={})=>{
  const iat=Math.floor(Date.now()/1000);
  const claims={iss:issuer,aud:['mel-max2-owner-local',sha,input.owner_version,input.revision].join('.'),
   actor:'fixture',actor_id:'101',repository_owner:'fixture',repository_owner_id:'101',repository_id:'202',
   ref:'refs/heads/main',sha,workflow_sha:sha,run_attempt:'1',sub:'repo:fixture@101/mel@202:ref:refs/heads/main',
   repository:repo,workflow_ref:repo+'/.github/workflows/max2-owner-local-launch.yml@refs/heads/main',
   event_name:'workflow_dispatch',run_id:'123',iat,exp:iat+90,...extra};
  const parts=header({alg:'RS256',kid:'test-key'})+'.'+header(claims);
  return parts+'.'+Buffer.from(await crypto.subtle.sign({name:'RSASSA-PKCS1-v1_5'},keys.privateKey,Buffer.from(parts))).toString('base64url');
 };
 const set=patch=>DB.prepare('INSERT OR REPLACE INTO dev_bridge_state VALUES(?,?,?,?)').bind('mel-autonomy-control',now,'PAUSED',
   JSON.stringify({paused:true,max_autonomy:false,owner_stopped:true,max2_release_reauthorization_required:true,
    source:'release-launch-bootstrap',reason:'NEW_RELEASE_AWAITING_OWNER_LAUNCH',owner_control_version:now-1,...patch})).run();
 const token=await sign();
 // Exercise the deployed entrypoint as well as the isolated gate below.
 const {default:app}=await import('../src/visual-final-entry.js');
 const root='https://mel.example/api/gen2/autonomy/';
 const entry=(jwt,route='owner-local-launch',method='POST')=>app.fetch(new Request(root+route,{
  method,headers:{'content-type':'application/json',...(jwt?{'x-mel-github-oidc':jwt}:{})},
  body:method==='POST'?JSON.stringify(input):undefined}),{...env,MELITURGOS_PASSWORD:'fixture-only'},{waitUntil:p=>p.catch(()=>{})});
 await set({source:'owner-ui',reason:'owner-stop'});
 assert.equal((await entry(null)).status,401);
 assert.equal((await entry('invalid')).status,403);
 assert.equal((await entry(token,'max')).status,401);
 assert.equal((await entry(token,'owner-local-launch','GET')).status,401);
 assert.equal((await entry(token,'owner-local-launch/other')).status,401);
 assert.equal((await entry(await sign({sub:'repo:fixture/mel:ref:refs/heads/main'}))).status,409);
 const stopped=await entry(token);
 assert.equal(stopped.status,409);
 assert.equal((await stopped.json()).code,'MAX2_POST_RELEASE_PAUSE_REQUIRED');
 let calls=0;
 const call=(jwt=token,body=input,candidate=sha)=>maybeHandleAutonomyApi(new Request('https://mel.example/api/gen2/autonomy/owner-local-launch',{
  method:'POST',headers:{'content-type':'application/json','x-mel-github-oidc':jwt},body:JSON.stringify(body)}),env,{
   prepareLaunch:async()=>{calls++;return {ok:true,readiness:{ok:true,candidate_sha:candidate,launch_ready:true,gate_digest:'c'.repeat(64),evaluated_at:new Date().toISOString()}}}
 });
 await set({});
 for(const other of [{actor:'guest'},{actor_id:'999'},{run_attempt:'2'},{workflow_sha:'e'.repeat(40)},
   {sub:'repo:fixture@101/mel@888:ref:refs/heads/main'},{event_name:'push'},{sha:'e'.repeat(40)},{aud:'meliturgos-worker'},{ref:'refs/heads/topic'},{workflow_ref:repo+'/.github/workflows/unrelated.yml@refs/heads/main'}])
  assert.equal((await call(await sign(other))).status,403);
 assert.equal((await call('')).status,403);
 assert.equal((await call(token,{...input,revision:now+1})).status,403);
 assert.equal((await call(token,{...input,max2_cutover:{}})).status,403);
 for(const state of [{source:'owner-ui',reason:'owner-stop'},{source:'watchdog'},{source:'release-predeploy-binder',reason:'predeploy-release-safety'},
   {max2_release_reauthorization_required:false},{owner_control_version:now-2}]){
  await set(state);assert.equal((await call()).status,409);
 }
 assert.equal(calls,0);
 await set({});
 assert.equal((await call(token,input,'e'.repeat(40))).status,409);
 const answer=await call(),result=await answer.json();
 assert.equal(answer.status,200,JSON.stringify(result));
 assert.deepEqual(result,{ok:true,sha,paused:false,max_autonomy:true,scope:'LOCAL_ONLY',local_publication:false,advanced:false});
 const saved=JSON.parse((await DB.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
 assert.equal(saved.source,'owner-release-command');
 assert.equal(saved.max2_one_click_intent.workerSha,sha);
 assert.equal(saved.max2_one_click_intent.policy.localPublication,false);
 assert.equal((await call()).status,409);
 assert.equal(calls,2);
 const prepare={...input,confirm:'PREPARE_LOCAL_MAX2_CANDIDATE'};
 const special=await sign({aud:['mel-max2-owner-package',sha,input.owner_version,input.revision].join('.')});
 await set({});
 assert.equal((await call(special,prepare)).status,403);
 Object.assign(env,{MEL_MAX2_LOCAL_PUBLICATION_ENABLED:'OWNER_SIGNED_CANDIDATE',MEL_MAX2_LOCAL_TEACHER_ENABLED:'true'});
 assert.equal((await call(token,prepare)).status,403,'plan token cannot authorize code');
 assert.equal((await call(special,input)).status,403,'cross-scope replay');
 await set({source:'owner-ui',reason:'owner-stop'});
 assert.equal((await call(special,prepare)).status,409);
 await set({});
 const accepted=await call(special,prepare);
 assert.equal(accepted.status,200);
 assert.deepEqual(await accepted.json(),{ok:true,sha,paused:false,max_autonomy:true,scope:'LOCAL_ONLY',candidate_preparation:true,local_publication:false,advanced:false});
 const grant=JSON.parse((await DB.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
 assert.equal(grant.max2_candidate_authorization.run,123);
 assert.equal(grant.max2_candidate_authorization.ownerControlVersion,grant.owner_control_version);
 assert.equal(grant.max2_one_click_intent.policy.localPublication,false);
 assert.equal(grant.max2_cutover,undefined);
 assert.equal((await call(special,prepare)).status,409);
 const deliver={...input,confirm:'DELIVER_LOCAL_MAX2'};
 const delivery=await sign({aud:['mel-max2-owner-delivery',sha,input.owner_version,input.revision].join('.')});
 await set({});
 assert.equal((await call(special,deliver)).status,403);
 assert.equal((await call(delivery,prepare)).status,403);
 assert.equal((await call(token,deliver)).status,403);
 await set({source:'owner-ui',reason:'owner-stop'});
 assert.equal((await call(delivery,deliver)).status,409);
 await set({});
 const allowed=await call(delivery,deliver);
 assert.equal(allowed.status,200);
 assert.equal((await allowed.json()).delivery_until_stop,true);
 const live=JSON.parse((await DB.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
 assert.equal(live.max2_continuity.deliveryRun,123);
 assert.equal(live.max2_continuity.ownerVersion,live.owner_control_version);
 assert.equal(live.max2_cutover,undefined);
 assert.equal((await call(delivery,deliver)).status,409);
});

test('a knowledge gap produces a local redacted question and only recognized Mentor categories',()=>{
 const secret='PRIVATE OWNER CONTENT';
 const spec={local_coder_prompt_version:2,local_coder_feedback:'REGRESSION',text:secret};
 const active={id:'job',requested_by:'mel-autonomy',status:'TEACHER_APPROVED',updated_at:now-200,goal:secret,
  result_json:{teacher_bridge:{request:{spec}}}};
 const control={paused:false,max_autonomy:true};
 const watchdog={last_tick_at:new Date(now).toISOString(),last_job_id:'job',last_job_status:active.status,
  last_block_reason:'MAX2_LOCAL_TERMINAL_FAILURE'};
 const messages=coreMessages({active,control,watchdog,now});
 assert.match(messages[0].expert_question,/tronquée/);
 assert.match(messages[1].text,/régression/);
 assert.doesNotMatch(JSON.stringify(messages),/PRIVATE OWNER/);
 spec.local_coder_feedback=secret;
 assert.equal(activeLesson(active),null);
 for(const code of ['VOICE_PROOF_PAIR_REQUIRED','TEACHER_APPROVAL_CANDIDATE_SHA_STALE',secret])assert.equal(expertQuestion(code),null);
 assert.equal(max2Decision('MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED').replay,false);
 assert.equal(inferAutonomyControlIntent('MAX2 peut-il publier du code ?').id,'autonomy.status');
});

test('CORE speaks on a real stage, a wait and a blocked receipt without leaking or flooding the chat',()=>{
 const control={paused:false,max_autonomy:true,updated_at:now-6000,owner_control_version:now-6000};
 const active={id:'SECRET_JOB',requested_by:'mel-autonomy',status:'TEACHER_APPROVED',updated_at:now-5000,
  optional_context:{roadmap_id:'ROADMAP-PROOF-GEN2-30'},goal:'PRIVATE'};
 const access={scope:'PLAN'},watchdog={last_tick_at:new Date(now-100).toISOString(),last_job_id:active.id,
  last_job_status:active.status,last_block_reason:'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED'};
 const read=()=>coreMessages({access,control,active,watchdog,now});
 const [first]=read();
 assert.match(first.title,/GEN2-30/);assert.match(first.text,/Teacher/);assert.match(first.text,/prochain cycle/i);
 assert.match(first.expert_question,/reçu/);assert.doesNotMatch(JSON.stringify(first),/PRIVATE|SECRET_JOB/);
 assert.doesNotMatch(first.expert_question,/plan sans commande/);
 active.result_json={max2_local_journal:[{commandId:'PRIVATE'},{commandId:'SECRET_JOB'}]};
 const question=read()[0].expert_question;
 assert.match(question,/déjà des reçus/);assert.match(question,/sans rejouer/);
 assert.doesNotMatch(question,/PRIVATE|SECRET_JOB/);
 watchdog.last_tick_at=new Date(now).toISOString();assert.equal(read()[0].key,first.key);
 watchdog.last_block_reason='MAX2_LOCAL_COMMAND_IN_PROGRESS';
 const [pending]=read();assert.match(pending.text,/commande/i);assert.notEqual(pending.key,first.key);
 watchdog.last_block_reason=null;watchdog.status='ADVANCING';
 const [progress]=read();assert.match(progress.text,/plan/i);assert.doesNotMatch(progress.text,/livr[ée]/);
 assert.notEqual(progress.key,pending.key);
 watchdog.last_block_reason='PRIVATE';watchdog.status='WAITING_EXTERNAL';
 assert.match(read()[0].text,/attente/i);assert.doesNotMatch(JSON.stringify(read()),/PRIVATE/);
 watchdog.last_job_id='another';watchdog.last_block_reason='MAX2_LOCAL_TERMINAL_FAILURE';
 assert.doesNotMatch(read()[0].text,/échoué/);
 watchdog.last_tick_at=new Date(now-3600000).toISOString();
 assert.match(read()[0].text,/cycle récent/);
 control.paused=true;assert.deepEqual(read(),[]);
});

import {observeDevelopment,deploymentObservation,developmentMessage} from '../src/diagnostics/core-development.js';
import {observeReply,readCoreLesson,lessonForConversation} from '../src/diagnostics/core-learning.js';
import {recordAutonomyProgressWatchdog} from '../src/evolution/autonomy-progress-watchdog.js';
import {queueErrorRepairs} from '../src/diagnostics/error-ledger.js';

test('CORE compares deployed SHA to the owner repository, never accepts code, titles, forks or stale state',async()=>{
 const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare';
 const env={MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_GITHUB_REPOSITORY:repository,MEL_DEPLOYED_GIT_SHA:'a'.repeat(40)};
 const repo={full_name:repository},base={ref:'main',repo},head={repo,sha:'b'.repeat(40)};
 const one={base,head,state:'open',merged_at:null,number:3,title:'PRIVATE'};
 let calls=0;
 const read=async(url,opts)=>{
  calls++;assert.equal(opts.redirect,'manual');assert.equal(opts.headers.authorization,undefined);
  assert.ok(url.startsWith('https://api.github.com/repos/'+repository+'/'));
  return Response.json(url.includes('git/ref')?{ref:'refs/heads/main',object:{type:'commit',sha:head.sha}}:
   [one,{...one,number:4,head:{...head,repo:{full_name:'FORK'}}},
    {...one,state:'closed',merged_at:new Date(now-1).toISOString(),number:2,merge_commit_sha:env.MEL_DEPLOYED_GIT_SHA}]);
 };
 const snapshot=await observeDevelopment(env,null,now,read);
 assert.deepEqual(snapshot.open,[{number:3,sha:head.sha}]);assert.equal(snapshot.merged,2);
 assert.match(developmentMessage(snapshot).text,/différente/);assert.doesNotMatch(JSON.stringify(snapshot),/PRIVATE|FORK/);
 assert.deepEqual(await observeDevelopment(env,snapshot,now+599999,read),snapshot);assert.equal(calls,2);
 assert.equal(deploymentObservation(snapshot,now+800000),null);
 const failed=await observeDevelopment(env,snapshot,now+600001,async()=>Response.redirect('https://example.invalid'));
 assert.match(developmentMessage(failed).text,/pas pu vérifier/);
 assert.equal(await observeDevelopment({...env,MEL_GITHUB_REPOSITORY:'other/repo'},null,now,read),null);
 for(const text of ['Tu vois ce qui change dans ton moteur ?','As-tu un plan d’amélioration continue ?','quelle version est en production ?','qu’as-tu appris ?'])
  assert.equal(inferAutonomyControlIntent(text)?.id,'autonomy.status',text);
});
test('learning from declarative gaps never turns model text into executable repair instructions',async t=>{
 const db=await setup(t);
 for(const [i,text] of ['Je ne sais pas. PRIVATE','Je ne peux pas le faire. PRIVATE','Je suis bloquée. PRIVATE'].entries()){
  await observeReply(db,{text},{now});
  assert.ok(lessonForConversation([{role:'assistant',content:text}]));
  assert.equal(lessonForConversation([{role:'user',content:text}]),'');
 }
 await observeReply(db,{truncated:true,text:'PRIVATE'});
 await observeReply(db,{failed:true,code:'LOCAL_AI_INSUFFICIENT_FREE_RAM'},{technical:true});
 assert.equal(observeReply(db,{text:'« Je ne sais pas » est une citation.'}),undefined);
 assert.equal(observeReply(db,{failed:true},{releaseSmoke:true}),undefined);
 const before=(await db.prepare('SELECT * FROM mel_error_ledger').all()).results;
 assert.equal(before.length,5);assert.ok(before.every(r=>r.status==='COVERED'));
 assert.doesNotMatch(JSON.stringify(before),/PRIVATE/);
 assert.match((await readCoreLesson(db)).text,/consigne/);
 await observeReply(db,{failed:true,code:'PRIVATE'},{technical:true});
 let item;
 const result=await queueErrorRepairs(db,{coreOnly:true,enqueue:async r=>{item=r;return {error:'DEFERRED'};}});
 assert.equal(result.queued,0);assert.ok(item.inspectionPaths.includes('src/api/chat-stream.js'));
 assert.doesNotMatch(JSON.stringify(item),/PRIVATE/);
});
test('refused Teacher receipt switches to a single investigation, then CORE observes the same mission resuming',async t=>{
 const db=await setup(t),code='MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED';
 const tick=(ts,event,id='active')=>recordAutonomyProgressWatchdog(db,{advanced:!!event,max2:{code:event?null:code},
  progress:{job_status:event?'PLANNING':'TEACHER_APPROVED',events:event?[event]:[],job_id:id,waiting_external:!event,work_remaining:true,block_reason:event?null:code}},
  {now:ts,maxAutonomy:true});
 await tick(now);assert.equal((await readCoreLesson(db,now)).title,'Ce que je dois améliorer');
 for(let i=1;i<=50;i++)await tick(now+i);
 const incident=await db.prepare("SELECT * FROM mel_error_ledger WHERE source='max2/local'").first();
 assert.equal(incident.count,1);assert.equal(incident.status,'OPEN');
 let request;await queueErrorRepairs(db,{now:now+70,coreOnly:true,enqueue:async r=>{request=r;return {error:'DEFERRED'};}});
 assert.ok(request.inspectionPaths.includes('src/evolution/max2-local-teacher-review.js'));
 const watchdog=await tick(now+100,'MAX2_LOCAL_TEACHER_STALE_ARCHIVED');
 assert.equal(watchdog.incident.state,'REINSPECTING');assert.equal(watchdog.last_delivered_at,null);
 const active={id:'active',status:'PLANNING',updated_at:now+80,requested_by:'mel-autonomy'};
 const [msg]=coreMessages({control:{paused:false,max_autonomy:true},watchdog,active,now:now+120});
 assert.match(msg.text,/inspection/);
 assert.equal((await tick(now+130,'MAX2_RECEIPT_STEP_PERSISTED','different')).incident,undefined);
});

test('Professor asks for the next mission while MAX2 is stopped, including a misspelling. No model, skip or launch',async t=>{
 const DB=await setup(t),at=Date.now()-15000;
 const {D1DevJobRepository}=await import('../src/dev/d1-dev-job-repository.js');
 const repo=new D1DevJobRepository(DB);
 const metadata=JSON.stringify({paused:true,max_autonomy:false,source:'owner-ui',owner_stopped:true,
  owner_control_version:at,reason:'owner-stop'});
 await DB.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)').bind('mel-autonomy-control',at,'PAUSED',metadata).run();
 const task=await repo.create({id:'paused-demo',requested_by:'mel-autonomy',goal:'PRIVATE_CONTENT',
   optional_context:{roadmap_id:'ROADMAP-PROOF-GEN2-30'}});
 await repo.update(task.id,{status:'TEACHER_APPROVED'},{expected:task});
 const before=await repo.get(task.id);
 let calls=0;
 const env={DB,MELITURGOS_USER:'fixture',MELITURGOS_PASSWORD:'test-only',MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
  MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',
  AI:{async run(){calls++;throw Error('NO_INFERENCE')}}};
 const chat=text=>new Request('https://mel.example/api/chat',{method:'POST',headers:{authorization:'Basic '+btoa('fixture:test-only'),'content-type':'application/json'},
  body:JSON.stringify({text,stream:true,intent_context:{surface:'mel-full',role:'developer',requested_mode:'code'}})});
 for(const text of ['passs à la suivante ?', 'passe à la mission suivante','Quelle est la prochaine tâche ?']){
  const r=await worker.fetch(chat(text),env);
  assert.match(r.headers.get('content-type'),/ndjson/);
  const frames=(await r.text()).trim().split('\n').map(s=>JSON.parse(s));
  const d={...frames.at(-1).result,text:frames.filter(f=>f.type==='delta').map(f=>f.text).join('')};
  assert.equal(frames.at(-1).type,'done',JSON.stringify(frames).slice(-290));
  assert.equal(r.status,200,JSON.stringify(d).slice(0,180));
  assert.equal(d.tool_results?.[0]?.capability,'autonomy.status');
  assert.match(d.text,/MAX2 est en pause/);assert.match(d.text,/GEN2-30/);
  assert.match(d.text,/aucune mission/i);assert.doesNotMatch(d.text,/PRIVATE_CONTENT|je suis prête/i);
 }
 assert.deepEqual(await repo.get(task.id),before);
 assert.equal((await DB.prepare("SELECT COUNT(*) n FROM dev_jobs").first()).n,1);
 assert.equal((await DB.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json,metadata);
 assert.equal(calls,0);
});

test('Work incident survives a restart, tracks one repair, no false closure, no replay and no Council on corrige-le',async t=>{
 const DB=await setup(t),at=Date.now()-120000;
 const {D1DevJobRepository}=await import('../src/dev/d1-dev-job-repository.js');
 const repo=new D1DevJobRepository(DB);await repo.init();
 const insert=(id,status,capability)=>DB.prepare("INSERT INTO audit_logs VALUES(?,'capability_bus',?,?,?)")
   .bind(id,at,JSON.stringify({status,capability,reason:'PRIVATE',error_code:'PRIVATE'}),at).run();
 const run=async time=>{const c=cycle(DB,time);await c.observe('autonomy',{paused:true});return c.persist();};
 await insert(1,'FAILED','work.open');
 await insert(2,'DENIED','work.run');
 await insert(3,'FAILED','work.open');
 const race=await Promise.all([run(at),run(at)]);
 assert.equal(race.filter(Boolean).length,1);
 assert.equal(await run(at+60000),true);
 const state=await readCoreSupervision(DB);
 const [notice]=state.followup;
 assert.equal(state.followup.length,1);
 assert.match(notice.text,/2 échecs/);assert.match(notice.text,/stockage initialisé/);
 assert.equal(coreMessages({supervision:state})[0].key,notice.key);
 assert.doesNotMatch(JSON.stringify(state),/PRIVATE/);
 const meta=JSON.stringify({paused:true,max_autonomy:false,source:'owner-ui',owner_stopped:true,owner_control_version:at,reason:'owner-stop'});
 await DB.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)').bind('mel-autonomy-control',at,'PAUSED',meta).run();
 let calls=0;const env={DB,MELITURGOS_USER:'fixture',MELITURGOS_PASSWORD:'test-only',MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
  MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',AI:{async run(){calls++;throw Error('NO_INFERENCE')}}};
 const chat=async(text,key)=>{const r=await worker.fetch(new Request('https://mel.example/api/chat',{method:'POST',
  headers:{authorization:'Basic '+btoa('fixture:test-only'),'content-type':'application/json'},
  body:JSON.stringify({text,stream:true,intent_context:{surface:'mel-full',role:'developer',requested_mode:'code',core_notice:key}})}),env);
  const frames=(await r.text()).trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(frames.at(-1).type,'done');
  assert.deepEqual(frames.at(-1).result.tool_results.map(r=>r.capability),['autonomy.status']);
  return frames.filter(f=>f.type==='delta').map(f=>f.text).join('');
 };
 for(const text of ['corrige le','corrige-le','où en sont tes corrections ?']){
   const answer=await chat(text,notice.key);assert.match(answer,/Work · travaux ouverts/);
   assert.match(answer,/en pause/);assert.doesNotMatch(answer,/synthèse IA|model.council|PRIVATE/i);
 }
 assert.equal(calls,0);
 assert.equal((await DB.prepare('SELECT COUNT(*) n FROM dev_jobs').first()).n,0);
 assert.equal((await DB.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json,meta);
 let n=0;
 const enqueue=async request=>{
   assert.ok(request.inspectionPaths.includes('src/capabilities/work-introspection-capabilities.js'));
   assert.doesNotMatch(JSON.stringify(request),/PRIVATE/);n++;
   const created=await repo.create({id:'repair-test',requested_by:'mel-autonomy',goal:request.goal});
   return {job_id:created.id};
 };
 for(const expected of [1,0])assert.equal((await queueErrorRepairs(DB,{now:at+62000,enqueue,coreOnly:true})).queued,expected);
 assert.equal(n,1);
 const read=async()=> (await readCoreSupervision(DB,Date.now()+1000)).followup[0];
 assert.match((await read()).text,/mission de correction/);
 const answer=await chat('corrige-le',notice.key);
 assert.match(answer,/mission de correction est en attente/);
 assert.doesNotMatch(answer,/alerte a changé/);
 assert.equal(calls,0);
 const job=await repo.get('repair-test');
 await repo.update(job.id,{status:'COMPLETED'},{expected:job});
 assert.match((await read()).text,/pas encore de preuve/);
 await insert(4,'FAILED','work.open');
 const later=Date.now()+500;
 assert.equal(await run(later),true);
 const recurrence=await read();
 assert.match(recurrence.text,/3 échecs.*après la fin/);assert.notEqual(recurrence.key,notice.key);
 assert.equal((await DB.prepare("SELECT COUNT(*) n FROM mel_error_ledger WHERE source='core/tool'").first()).n,1);
});
test('D1 failure leaves tool cursor resumable and no replay even on concurrent heartbeat',async t=>{
 const db=await setup(t);
 const run=async time=>{const c=cycle(db,time);await c.observe('work',{ok:true});return c.persist();};
 await db.prepare("INSERT INTO audit_logs VALUES(1,'capability_bus',?,?,?)").bind(now,JSON.stringify({status:'FAILED',capability:'work.run'}),now).run();
 const batch=db.batch.bind(db);
 db.batch=statements=>batch([...statements,db.prepare('INSERT INTO missing_table VALUES(1)')]);
 assert.equal(await run(now),false);
 db.batch=batch;
 assert.equal(await run(now+1000),true);
 const row=await db.prepare("SELECT * FROM mel_error_ledger WHERE source='core/tool'").first();
 assert.equal(row.code,'TOOL_WORK_RUN_FAILED');assert.equal(row.count,1);
 assert.equal((await db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='dev_jobs'").first()).n,0);
});

test('CORE rechecks a completed Work read without traffic and retires the observation on recurrence',async t=>{
 const DB=await setup(t), at=Date.now()-300000;
 const {D1DevJobRepository}=await import('../src/dev/d1-dev-job-repository.js');
 const repo=new D1DevJobRepository(DB);await repo.init();
 const audit=(id,time)=>DB.prepare("INSERT INTO audit_logs VALUES(?,'capability_bus',?,?,?)")
   .bind(id,time,JSON.stringify({status:'FAILED',capability:'work.list'}),time).run();
 await audit(1,at);await cycle(DB,at).persist();
 const enqueue=async req=>({job_id:(await repo.create({id:'repair-reader',requested_by:'mel-autonomy',goal:req.goal})).id});
 assert.equal((await queueErrorRepairs(DB,{now:at+1000,enqueue,coreOnly:true})).queued,1);
 const job=await repo.get('repair-reader');
 await repo.update(job.id,{status:'COMPLETED'},{expected:job});
 const done=(await repo.get(job.id)).updated_at;
 const step=async time=>{
  const beat=cycle(DB,time);await beat.observe("work",{ok:true});assert.ok(await beat.persist());
  return (await readCoreSupervision(DB,time)).followup[0];
 };
 assert.equal((await step(done+1)).stage,'COMPLETED','missing table is not a proof');
 await DB.prepare('CREATE TABLE work_dags(broken TEXT)').run();
 assert.equal((await step(done+300002)).stage,'UNAVAILABLE');
 await DB.prepare('ALTER TABLE work_dags RENAME TO incompatible').run();
 await DB.prepare('CREATE TABLE work_dags(id TEXT,job_id TEXT,status TEXT,created_at INTEGER,updated_at INTEGER)').run();
 const recovered=await step(done+600003);
 assert.equal(recovered.stage,'CHECKED');assert.match(recovered.text,/lecture de contrôle a réussi après/);
 assert.equal((await step(done+660001)).key,recovered.key);
 assert.equal((await readCoreSupervision(DB,done+900000)).followup[0].stage,'COMPLETED','stale observer');
 await audit(2,done+960000);
 assert.equal((await step(done+960001)).stage,'RETURNED');
 assert.equal((await DB.prepare('SELECT count(*) n FROM dev_jobs').first()).n,1);
 assert.equal((await DB.prepare('SELECT count(*) n FROM audit_logs').first()).n,2);
});

test('successful Work calls count only after completion for the very same operation and never trigger another run',async t=>{
 const DB=await setup(t), at=Date.now()-300000;
 const {D1DevJobRepository}=await import('../src/dev/d1-dev-job-repository.js');
 const repo=new D1DevJobRepository(DB);await repo.init();
 const audit=(id,time,status,capability)=>DB.prepare("INSERT INTO audit_logs VALUES(?,'capability_bus',?,?,?)")
   .bind(id,time,JSON.stringify({status,capability,request_id:'PRIVATE'}),time).run();
 await audit(1,at,'FAILED','work.run');await cycle(DB,at).persist();
 const enqueue=async req=>({job_id:(await repo.create({id:'repair-run',requested_by:'mel-autonomy',goal:req.goal})).id});
 assert.equal((await queueErrorRepairs(DB,{now:at+1000,enqueue,coreOnly:true})).queued,1);
 const job=await repo.get('repair-run');
 await repo.update(job.id,{status:'COMPLETED'},{expected:job});
 const done=(await repo.get(job.id)).updated_at;
 const step=async time=>{
  const beat=cycle(DB,time);await beat.observe("work",{ok:true});assert.ok(await beat.persist());
  return (await readCoreSupervision(DB,time)).followup[0];
 };
 await audit(2,done,'SUCCEEDED','work.run');await audit(3,done+1,'SUCCEEDED','work.create');
 await audit(4,done+2,'DENIED','work.run');await audit(5,done+60000,'SUCCEEDED','work.run');
 assert.equal((await step(done+3)).stage,'COMPLETED');
 await audit(6,done+4,'SUCCEEDED','work.run');
 const result=await step(done+5);
 assert.equal(result.stage,'OBSERVED');assert.match(result.text,/même opération/);
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
 assert.equal((await step(done+65000)).key,result.key);
 await audit(7,done+66000,'FAILED','work.run');
 assert.equal((await step(done+67000)).stage,'RETURNED');
 await audit(8,done+67500,'SUCCEEDED','work.run');
 assert.equal((await step(done+68000)).stage,'RETURNED','an intervening failure cannot be cleared by one success');
 assert.equal((await DB.prepare('SELECT count(*) n FROM audit_logs').first()).n,8);
});

test('CORE separates nested Work operations and retains no free-form identifiers in observations',async()=>{
 const {toolIncident,trackWork,workEvidence}=await import('../src/diagnostics/core-tool-incidents.js');
 const evidence={};
 const names=['plan','plan.save','plan.get','plan.sync','plan.materialize','plan.history','plan.list','plan.generate','task.update','status','list','open','artifacts','run','create'];
 for(const name of names.concat(['plan.save.extra','PRIVATE','plan.save.','list.PRIVATE']))
  trackWork(evidence,{capability:'work.'+name,status:'SUCCEEDED',occurred:now},now);
 assert.equal(Object.keys(evidence).length,names.length);
 assert.equal(toolIncident('work.plan.save'),'TOOL_WORK_PLAN_SAVE_FAILED');
 assert.equal(toolIncident('work.plan.save.extra'),'TOOL_WORK_FAILED');
 const clean=workEvidence({...evidence,PRIVATE:{success:now},TOOL_WORK_LIST_FAILED:{success:now+1,private:'PRIVATE'}},now);
 assert.equal(Object.keys(clean).length,names.length-1);
 assert.doesNotMatch(JSON.stringify(clean),/PRIVATE/);
 trackWork(clean,{capability:'work.plan.save',status:'FAILED',occurred:now},now);
 assert.equal(clean.TOOL_WORK_PLAN_SAVE_FAILED,undefined);
 assert.equal(clean.TOOL_WORK_PLAN_GET_FAILED.success,now);
});

test('Teacher reinspection and transport failures expose bounded recovery advice without replay',()=>{
 for(const [code,decision] of [
  ['MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED','REINSPECT'],
  ['MAX2_LOCAL_TEACHER_STALE_WRITE_UNVERIFIED','RECONCILE'],
  ['MAX2_LOCAL_TEACHER_RECONCILIATION_REQUIRED','RECONCILE'],
  ['MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE','REINSPECT'],
  ['MAX2_LOCAL_MENTOR_CONTEXT_TOO_LARGE','REINSPECT'],
  ['MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE','REINSPECT'],
 ]){
  assert.equal(max2Decision(code)?.decision,decision);
  assert.equal(max2Decision(code)?.blocked,true);
  assert.equal(max2Decision(code)?.replay,false);
 }
 for(const code of ['MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED','MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE'])
  assert.match(expertQuestion(code),/Teacher/);
 assert.equal(expertQuestion('UNKNOWN'),null);
});

test('CORE distinguishes reader operations, never elevates a denial, exception or mismatched code',async t=>{
 const db=await setup(t);
 const {toolIncident}=await import('../src/diagnostics/core-tool-incidents.js');
 const {readerPaths,isPriorityReaderRepair}=await import('../src/diagnostics/core-reader-incidents.js');
 await cycle(db).persist();
 const events=[
  ['code.read','FAILED','PRIVATE src/index.js'],
  ['code.search','FAILED','WORK_DAG_INTEGRITY_MISMATCH'],
  ['github.repository.read','FAILED','GITHUB_ACTIONS_READ_INVALID_RESPONSE'],
  ['github.actions.runs.read','FAILED','GITHUB_ACTIONS_READ_FAILED'],
  ['work.status','DENIED','WORK_DAG_INTEGRITY_MISMATCH'],
  ['work.artifacts','SUCCEEDED','WORK_DAG_INTEGRITY_MISMATCH'],
 ];
 for(const [capability,status,error_code] of events)await db.prepare("INSERT INTO audit_logs(action,timestamp,details_json,created_at) VALUES('capability_bus',?,?,?)")
  .bind(now,JSON.stringify({capability,status,error_code}),now).run();
 assert.equal(await cycle(db,now+60000).persist(),true);
 const {results}=await db.prepare("SELECT code,count,detail FROM mel_error_ledger WHERE source='core/tool'").all();
 assert.equal(results.length,4);
 assert.doesNotMatch(JSON.stringify(results),/PRIVATE|src\/index|MISMATCH/);
 assert.deepEqual(results.map(r=>r.code).sort(),events.slice(0,4).map(([id])=>toolIncident(id)).sort());
 for(const r of results){
   assert.equal(r.count,1);
   const paths=readerPaths(r.code);
   assert.equal(paths.some(p=>p.startsWith('tests/')),true);
   assert.equal(isPriorityReaderRepair(r.code,{goal:r.detail,inspectionPaths:paths},{inspection_paths:paths}),false);
 }
 assert.equal(toolIncident('work.status.extra','WORK_DAG_INTEGRITY_MISMATCH'),'TOOL_WORK_FAILED');
 assert.equal(toolIncident('code.read','CODE_CONTENT_UNVERIFIED PRIVATE'),'TOOL_CODE_READ_FAILED');
});

test('CORE explains an adapted local plan once per request, never copies a prompt or assumes success',()=>{
 const spec={local_planning_prompt_version:7,execution_policy:'LOCAL_ONLY',roadmap_id:'ROADMAP-PROOF-MEL-MEDIA-02',
  local_proof_questions:['EMPTY','LENGTH'],private:'PRIVATE'};
 const active={id:'job',requested_by:'mel-autonomy',updated_at:now-100,status:'WAITING_TEACHER',
  optional_context:{roadmap_id:spec.roadmap_id,proof_recipe_only:true},
  result_json:{teacher_bridge:{request:{created_at:new Date(now-300).toISOString(),spec}}}};
 const control={paused:false,max_autonomy:true};
 const lesson=()=>coreMessages({control,active,now}).find(row=>row.key.startsWith('mentor-'));
 const first=lesson();
 assert.match(first.text,/champs obligatoires.*48 caractères.*encore vérifier/);
 assert.doesNotMatch(first.text,/PRIVATE|validé|terminé/);
 active.updated_at=now;
 assert.deepEqual(lesson(),first);
 spec.local_proof_format='short-en-v1';
 assert.equal(lesson(),undefined);
 spec.local_proof_transport='bounded-text-v1';
 assert.match(lesson().text,/neuf clés courtes.*encore vérifier/);
 Object.assign(spec,{local_proof_format:'keys-en-v2',local_proof_result:'ok-v1',local_proof_questions:['FORMAT','EMPTY']});
 assert.match(lesson().text,/neuf champs JSON.*champs obligatoires.*sans cases vides.*vérifier/);
 Object.assign(spec,{local_proof_format:'keys-en-v3',local_proof_questions:['FORMAT','LENGTH']});
 assert.match(lesson().text,/neuf champs JSON.*48 caractères.*six réponses courtes.*vérifier/);
 spec.local_proof_format='PRIVATE';
 assert.equal(lesson(),undefined);
 delete spec.local_proof_format;
 delete spec.local_proof_transport;
 control.owner_stopped=true;
 assert.equal(lesson(),undefined);
 control.owner_stopped=false;
 for(const ids of [['PRIVATE'],['FORMAT','FORMAT'],['CONTEXT'],[],['PATH','EMPTY','LENGTH'],null]){
   spec.local_proof_questions=ids;
   assert.equal(lesson(),undefined);
 }
 spec.local_proof_questions=['FORMAT'];
 spec.local_incident_questions=['LENGTH'];
 assert.equal(lesson(),undefined);
 delete spec.local_incident_questions;
 spec.roadmap_id='another';
 assert.equal(lesson(),undefined);
});

test('a bounded incident lesson reuses only the exact local inspection contract',()=>{
 const spec={local_planning_prompt_version:6,execution_policy:'LOCAL_ONLY',roadmap_id:null,
  local_incident_plan:'bounded-text-v1',local_coder_prompt_version:2,local_focus:{ranges:[{},{}]},
  local_incident_questions:['CONTEXT']};
 const job={id:'error-ledger-'+'a'.repeat(32),requested_by:'mel-autonomy',optional_context:{
  source:'error-ledger',roadmap_id:null,candidate_branch_only:true,zero_added_cost:true},
  result_json:{teacher_bridge:{request:{spec}}}};
 assert.match(activeLesson(job),/périmètre et la taille/);
 spec.local_focus.ranges.pop();
 assert.equal(activeLesson(job),null);
});

test('MAX2 report and French clarifications are read-only and use the latest matching receipt',async t=>{
 const DB=await setup(t),at=Date.now()-19000;
 for(const column of ['path','client_ip','user_agent','request_method','response_status','error_message','duration_ms'])await DB.prepare('ALTER TABLE audit_logs ADD COLUMN '+column).run();
 const {D1DevJobRepository}=await import('../src/dev/d1-dev-job-repository.js');
 const {recordAutonomyProgressWatchdog}=await import('../src/evolution/autonomy-progress-watchdog.js');
 const repo=new D1DevJobRepository(DB);
 const metadata=JSON.stringify({paused:false,max_autonomy:true,owner_stopped:false,owner_control_version:at});
 await DB.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)').bind('mel-autonomy-control',at,'RUNNING',metadata).run();
 const task=await repo.create({id:'local-example',requested_by:'mel-autonomy',goal:'PRIVATE_CONTENT',
   optional_context:{roadmap_id:'ROADMAP-PROOF-MEL-SOV-02'}});
 await repo.update(task.id,{status:'TEACHER_APPROVED'},{expected:task});
 const before=await repo.get(task.id);
 const observe=async(code,id=task.id)=>recordAutonomyProgressWatchdog(DB,{max2:{kind:'WAIT',code},
  progress:{job_id:id,job_status:before.status,waiting_external:true,work_remaining:true,block_reason:code}},
  {maxAutonomy:true,now:Date.now()});
 let calls=0;
 const env={DB,MELITURGOS_USER:'fixture',MELITURGOS_PASSWORD:'test-only',MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
  MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',AI:{async run(){calls++;throw Error('NO_INFERENCE')}}};
 const ask=async text=>{
  const r=await worker.fetch(new Request('https://mel.example/api/chat',{method:'POST',
    headers:{authorization:'Basic '+btoa('fixture:test-only'),'content-type':'application/json'},
    body:JSON.stringify({text,conversation_id:'bounded-chat',stream:true,intent_context:{surface:'mel-full',role:'developer',requested_mode:'code'}})}),env);
  assert.match(r.headers.get('content-type'),/ndjson/);
  const frames=(await r.text()).trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(frames.at(-1).type,'done');
  assert.deepEqual(frames.at(-1).result.tool_results.map(r=>r.capability),['autonomy.status']);
  const answer=frames.filter(f=>f.type==='delta').map(f=>f.text).join('');
  assert.doesNotMatch(answer,/PRIVATE_CONTENT|synthèse IA|ne peux pas répondre|local-example|MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE/i);
  return answer;
 };
 await observe('MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED');
 for(const question of ['diagnostic xdes problèmes de max','ton max, fais moi un diagnostic de son fonctionnement, ton autonomie']){
  const diagnosis=await ask(question);
  assert.match(diagnosis,/MEL-SOV-02/);
  assert.match(diagnosis,/MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED/);
  assert.match(diagnosis,/UTC/);
 }
 const report=await ask('fais moi un étatde lieux de max pour gpt qui te corrige');
 assert.match(report,/MEL-SOV-02/);
 assert.match(report,/Council/);
 assert.match(report,/Couverture des tests/);
 assert.match(report,/MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED/);
 assert.match(report,/UTC/);
 assert.doesNotMatch(report,/REINSPECTION_REQUIRED/);
 await observe('MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED');
 for(const question of ['tu commences à comprendre commenttu fonctionnes alors ?', 'le fonctionnement de ton max je veux dire']){
  const answer=await ask(question);
  assert.match(answer,/CORE/);assert.match(answer,/Teacher/);assert.match(answer,/tests/);assert.match(answer,/Council/);
  assert.match(answer,/MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED/);
  assert.doesNotMatch(answer,/PLAN_COMMAND_UNRESOLVED/);
 }
 const cited=await ask('Pourquoi MAX2_CONTENTION_RETRY_EXHAUSTED ?');
 assert.match(cited,/cinq tentatives/i);
 assert.match(cited,/envoi|envoyée/);
 assert.match(cited,/ne confirme pas ce code/);
 assert.match(cited,/MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED/);
 assert.doesNotMatch(cited,/dernier cycle.*CONTENTION/i);
 await observe('MAX2_CONTENTION_RETRY_EXHAUSTED');
 const failure=await ask('MAX2_CONTENTION_RETRY_EXHAUSTED');
 assert.match(failure,/Dernier cycle observé .*MAX2_CONTENTION_RETRY_EXHAUSTED/);
 assert.match(failure,/cinq tentatives/i);
 assert.doesNotMatch(failure,/ne confirme pas ce code/);
 const proposal=await ask('Que signifie MAX2_PROOF_TEMPLATE_COPIED ?');
 assert.match(proposal,/gabarit/);
 assert.match(proposal,/ne confirme pas ce code/);
 await observe('MAX2_INCIDENT_PLAN_FORMAT_AND_EMPTY');
 const lesson=await readCoreLesson(DB);
 assert.match(lesson.text,/deux commandes ont abouti.*JSON.*champ obligatoire vide/i);
 assert.match(lesson.text,/neuf champs JSON/);
 assert.ok(lesson.text.length<=160);
 assert.doesNotMatch(lesson.text,/commande a échoué|PRIVATE/);
 await observe('MAX2_INCIDENT_PLAN_FORMAT_AND_EMPTY');
 assert.deepEqual(await readCoreLesson(DB),lesson);
 const mixed=await ask('Pourquoi MAX2_INCIDENT_PLAN_FORMAT_AND_EMPTY ?');
 assert.match(mixed,/JSON.*champ.*vide/i);
 assert.doesNotMatch(mixed,/PRIVATE/);
 await observe('MAX2_INCIDENT_PLAN_FORMAT_AND_LENGTH');
 const combined=await readCoreLesson(DB);
 assert.match(combined.text,/deux commandes ont abouti.*JSON.*48/i);
 assert.ok(combined.text.length<=160);
 assert.doesNotMatch(combined.text,/PRIVATE|commande a échoué/);
 assert.match(await ask('Pourquoi MAX2_INCIDENT_PLAN_FORMAT_AND_LENGTH ?'),/JSON.*48/);
 await observe('MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY');
 const retry=await ask('Comment résoudre MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY ?');
 assert.match(retry,/Dernier cycle observé .*MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY/);
 assert.match(retry,/48/);
 const receipt='MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED';
 const history=await ask('Que veut dire '+receipt+' ?');
 assert.match(history,/ne confirme pas ce code/);
 assert.match(history,/commande.*version/i);
 assert.doesNotMatch(history,/Dernier cycle observé .*RECEIPT_UNVERIFIED/);
 await observe(receipt);
 const checked=await ask(receipt);
 assert.match(checked,/Dernier cycle observé .*RECEIPT_UNVERIFIED/);
 assert.match(checked,/journal de Teacher/);
 assert.doesNotMatch(checked,/Couverture des tests|Aucune revue du Council|Registre des corrections/);
 assert.doesNotMatch(checked,/ne confirme pas ce code/);
 await observe('MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE','unrelated');
 const unrelated=await ask('MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED');
 assert.match(unrelated,/ne confirme pas ce code/);
 assert.doesNotMatch(unrelated,/Dernier cycle observé/);
 assert.doesNotMatch(await ask('Comment fonctionne ton MAX2 ?'),/REINSPECTION_REQUIRED/);
 const {ensureCompanionSovereigntyTables}=await import('../src/portability/companion-sovereignty-executor.js');
 await ensureCompanionSovereigntyTables(DB);
 const now=Date.now();
 await DB.prepare('INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
  .bind('local-example','fixture','pc','windows','[]','[]',0,now,now,'{}').run();
 async function pc(version,contract,overrides={}){
  const data={engine_heartbeat_at:now,engine_version:version,max2_observed_cpu_guard_contract:contract,
   remote_access_enabled:true,local_only_ollama_contract:'v1',local_only_model_digest_contract:'v1',
   local_compute_enabled:true,local_compute_profile:'balanced',local_compute_telemetry:{observed_at:now,
    cpu_percent:25,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0,
    private_note:'PRIVATE_CONTENT',...overrides}};
  await DB.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(data),'local-example').run();
 }
 await pc('1.5.49','v2');
 const legacy=await ask('Pourquoi MAX2 ne fonctionne pas à 35 % ?');
 assert.match(legacy,/1\.5\.50.*v3/);
 assert.match(legacy,/35 %.*60 %/);
 assert.doesNotMatch(legacy,/Couverture des tests|Council|Registre des corrections|journal des outils/i);
 assert.ok(legacy.length<370);
 assert.doesNotMatch(legacy,/Dernier cycle observé|disponibilité du PC.*confirmer/);
 const mentioned=await ask('LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE');
 assert.match(mentioned,/ne confirme pas ce code/);
 assert.match(mentioned,/1\.5\.50/);
 await pc('1.5.50','v3',{cpu_percent:82.5});
 const cpu=await ask('Pourquoi le mode PC est rouge ?');
 assert.match(cpu,/82,5 %.*80 %/);
 assert.ok(cpu.startsWith('Charge totale du PC'));
 assert.doesNotMatch(cpu,/Registre des corrections|Council/);
 assert.doesNotMatch(cpu,/1\.5\.50/);
 await pc('1.5.50','v3',{free_ram_mb:3920});
 assert.match(await ask('diagnostic de MAX2'),/3920 Mio.*4096 Mio/);
 await pc('1.5.50','v3',{cpu_percent:92,observed_at:now-120000});
 assert.doesNotMatch(await ask('diagnostic de MAX2'),/92 %|3920 Mio|1\.5\.50/);
 await pc('1.5.50','v3');
 const recovered=await ask('Pourquoi le mode PC n’est plus vert ?');
 assert.match(recovered,/Équilibré 35 % disponible/);
 assert.match(recovered,/pont d’exécution.*rouge/i);
 await DB.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
  .bind('primary',Date.now(),'ONLINE','{"hint":"PRIVATE_CONTENT"}').run();
 const available=await ask('Pourquoi le mode PC est rouge ?');
 assert.match(available,/mode PC.*vert/i);
 assert.doesNotMatch(available,/rouge|exécution confirmée|calcul effectué/i);
 await DB.prepare('UPDATE dev_bridge_state SET last_seen=? WHERE bridge_id=?').bind(Date.now()-60000,'primary').run();
 const stale=await ask('Pourquoi le mode PC est rouge ?');
 assert.match(stale,/pont d’exécution.*rouge/i);
 assert.doesNotMatch(stale,/mode PC.*vert/i);
 assert.match(recovered,/reçu/);
 assert.doesNotMatch(recovered,/Couverture des tests|Registre des corrections/);
 assert.doesNotMatch(recovered,/1\.5\.50|3920 Mio|82,5 %|disponibilité du PC.*confirmer/);
 assert.equal((await DB.prepare('SELECT COUNT(*) n FROM computer_commands').first()).n,0);
 assert.deepEqual(await repo.get(task.id),before);
 assert.equal((await DB.prepare('SELECT COUNT(*) n FROM dev_jobs').first()).n,1);
 assert.equal((await DB.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json,metadata);
 assert.equal(calls,0);
});

test('MAX2 live read cannot swallow an instruction or an unrelated explanation',async()=>{
 const {directMelSupervisionRead}=await import('../src/evolution/chat-intent.js');
 for(const q of ['Fais-moi un état des lieux de MAX2 pour GPT','le fonctionnement de ton max je veux dire',
  'explique le fonctionnement de MAX2','comment fonctionne ton mode MAX ?', 'rapport complet sur MAX'])assert.equal(directMelSupervisionRead(q),true,q);
 for(const q of ['Diagnostic des problèmes de MAX2', 'Peux-tu diagnostiquer ton moteur MAX ?',
  'MEL, fais-moi un diagnostic des erreurs de ton MAX', 'Diagnostic du fonctionnement de MAX et de ton autonomie',
  'Ton MAX2, analyse ses blocages', 'dresse un bilan des pannes de MAX2', 'diagnostique ton autonomie',
  'analyse les dysfonctionnements du mode MAX2', 'fais un diagnostic sur ton autonomie'])assert.equal(directMelSupervisionRead(q),true,q);
 for(const q of ['Max, fais ton diagnostic de santé', 'diagnostique les pannes de mon PC', 'fais le diagnostic du four de Max',
  'diagnostic des problèmes de max puis relance-le','diagnostique MAX et déploie','analyse MAX2, change le code',
  'diagnostic de Max, mon chien','ton max, fais un diagnostic et publie','Explique la fonction Math.max()',
  'mon diagnostic des erreurs de max@example.com', 'analyse 32 Mo max', 'Maxime, fais un bilan'])assert.equal(directMelSupervisionRead(q),false,q);
 for(const q of ['Explique le fonctionnement de mon four','Comment fonctionne un réseau ?','rapporte-moi 3 lignes max',
  'fais MAX','diagnostic de MAX et efface les données','rapport sur MAX puis déploie','rapport de MAX pour GPT qui te corrige et lance le code','corrige la page de MAX2'])assert.equal(directMelSupervisionRead(q),false,q);
});

test('only a standalone diagnostic requests a MAX2 read, never a launch or a model',async()=>{
 const {max2DiagnosticQuestion}=await import('../src/evolution/max2-chat-diagnostic.js');
 const {directMelSupervisionRead, inferAutonomyControlIntent}=await import('../src/evolution/chat-intent.js');
 const examples=['MAX2_CONTENTION_RETRY_EXHAUSTED','MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED',
  'MAX2_LOCAL_TEACHER_VERDICT_FORMAT_RETRY','MAX2_LOCAL_TEACHER_RETRY_READY',
  'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED','MAX2_LOCAL_TEACHER_RECEIPT_ABSENT',
  'MAX2_LOCAL_TEACHER_RECEIPT_RECONCILIATION_REQUIRED','MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN',
  'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE','MAX2_LOCAL_TEACHER_CPU_COOLDOWN','MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED',
  'MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED','MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED',
  'MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE','MAX2_PROOF_EDITS_INVALID','MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY',
  'MAX2_PROOF_SCOPE_INVALID','MAX2_PROOF_TEMPLATE_COPIED','TEACHER_APPROVAL_CANDIDATE_SHA_STALE'];
 for(const code of examples)for(const text of [code,'MEL, explique-moi le verrou '+code+' ?',
  'Que veut dire `'+code.toLowerCase()+'` ?', 'Comment débloquer '+code+' ?']){
   assert.equal(max2DiagnosticQuestion(text)?.code,code,text);
   assert.equal(directMelSupervisionRead(text),true,text);
   assert.deepEqual(inferAutonomyControlIntent(text),{id:'autonomy.status',input:{}});
 }
 for(const text of ['Pourquoi MAX2 ne fonctionne pas à 35 % ?','Pourquoi le mode PC est-il en attente ?',
  'Pourquoi le mode PC n’est plus vert ?','Pourquoi MAX2 reste bloqué avec le profil Équilibré ?']){
  assert.equal(directMelSupervisionRead(text),true,text);
  assert.deepEqual(inferAutonomyControlIntent(text),{id:'autonomy.status',input:{}});
 }
 for(const text of ['Pourquoi le mode PC est rouge puis relance MAX2','Pourquoi mon PC est rouge ?',
  'Active MAX2 à 35 %','Pourquoi MAX2 reste bloqué à 35 % et change le profil',
  'MAX2_PROOF_FAKE_PRIVATE','MAX2_INCIDENT_PLAN_X','exécute MAX2_CONTENTION_RETRY_EXHAUSTED',
  'MAX2_PROOF_TEMPLATE_COPIED puis lance MAX','corrige MAX2_PROOF_SCOPE_INVALID','MAX2_PROOF_SCOPE_INVALID et publie',
  'MAX2_PROOF_SCOPE_INVALID\nMAX2_PROOF_TEMPLATE_COPIED','MAX2_PROOF_TEMPLATE_COPIED? relance','MAX2_CONTENTION_RETRY_EXHAUSTED()']){
   assert.equal(max2DiagnosticQuestion(text),null,text);
   assert.equal(directMelSupervisionRead(text),false,text);
 }
});

test('a quoted diagnostic is never confirmed by silence, an unrelated cycle, a pause or the absence of a matching decision',async()=>{
 const {explainCitedMax2Diagnostic:explain}=await import('../src/evolution/max2-chat-diagnostic.js');
 const code='MAX2_CONTENTION_RETRY_EXHAUSTED',answer='Réponse du runtime.';
 const control={paused:false,max_autonomy:true};
 const work={coordination:{blocked:true},active_jobs:[{}],max2:{runtime_enabled:true},
  watchdog:{last_tick_at:new Date().toISOString(),last_block_reason:code}};
 const matches={work,control};
 assert.equal(explain(code,matches,answer),answer);
 for(const sample of [null,{}, {work,control:{...control,paused:true}}, {work,control:{...control,owner_stopped:true}},
  ...[{watchdog:null},{max2:null},{coordination:null},{active_jobs:[]},{active_jobs:[{},{}]},
   {watchdog:{...work.watchdog,last_block_reason:'PRIVATE'}},{watchdog:{...work.watchdog,last_tick_at:'invalid'}}]
   .map(patch=>({control,work:{...work,...patch}}))]){
   const text=explain(code,sample,answer);
   assert.match(text,/ne confirme pas ce code/);
   assert.doesNotMatch(text,/PRIVATE/);
   assert.ok(text.endsWith(answer));
   assert.equal(explain('MAX2_PROOF_UNKNOWN',sample,answer),answer);
 }
});

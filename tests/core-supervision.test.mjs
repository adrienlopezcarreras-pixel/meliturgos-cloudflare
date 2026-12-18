import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {createCoreObserver,readCoreSupervision} from '../src/diagnostics/core-supervision.js';
import {coreMessages} from '../src/evolution/max2-coordination.js';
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
test('the telemetry cursor drains a burst of terminal tool events once with bounded reads and no payload',async t=>{
 const db=await setup(t);
 const insert=(id,status,capability)=>db.prepare("INSERT INTO audit_logs VALUES(?,'capability_bus',?,?,?)")
  .bind(id,now,JSON.stringify({status,capability,request_id:'SECRET'}),now).run();
 await insert(1,'SUCCEEDED','test');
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
 for(const text of ['où en est max ?', 'MAX2 avance ?', 'quels outils de MEL sont en erreur ?', 'max ne fonctionne otujours pas']){
  const r=await worker.fetch(post(text),env);
  const d=await r.json();
  assert.equal(r.status,200,JSON.stringify(d).slice(0,300));assert.match(d.text,/MAX2 est en pause/);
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

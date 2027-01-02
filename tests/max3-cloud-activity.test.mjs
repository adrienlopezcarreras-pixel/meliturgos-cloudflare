import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { cloudStep } from '../src/max3/cloud.js';
import { readMax3CloudActivity } from '../src/max3/cloud-activity.js';

const sha = 'a'.repeat(40);
const owner = {source:'owner-ui-launch-gate',reason:'owner-max-autonomy',max_autonomy:true,paused:false,
  owner_control_version:4,launch_approved_sha:sha,launch_gate_digest:'b'.repeat(64),status:'MAX_AUTONOMY'};
const snapshot = ['mel-autonomy-control',20,owner.status,owner.source,JSON.stringify(owner)];
const ids = ['MEL-LIFE-01','MEL-AUDIT-02','MEL-TEST-03'];
const now = Date.parse('2027-01-01T00:28:22Z');
function fixture(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec('CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,last_seen INTEGER,status TEXT,metadata_json TEXT);CREATE TABLE dev_jobs(status TEXT)');
  sql.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)').run(snapshot[0],20,owner.status,snapshot[4]);
  const db = {prepare:q=>({bind:(...args)=>({
    first:async()=>sql.prepare(q).get(...args),
    all:async()=>({results:sql.prepare(q).all(...args)})
  })})};
  const env = {DB:db,MEL_DEPLOYED_GIT_SHA:sha,MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_ASSIGNMENT_ENABLED:'false',MAX3_CLOUD_ENABLED:'true'};
  const step = (body,run_id,at=now) => cloudStep(db,{sha,run_id},body,snapshot,ids,at);
  const read = (control=owner,at=now)=>readMax3CloudActivity(env,control,at);
  return {sql,env,step,read};
}
test('real claim and finish receipts are counted once on the current deployment',async t=>{
  const {sql,step,read}=fixture(t);
  assert.equal((await read()).counts.claimed,0);
  assert.equal((await step({action:'claim',version:4},100,now-200)).id,ids[0]);
  assert.equal((await read()).counts.running,1);
  assert.equal((await read()).last_receipt_at,null);
  assert.equal((await step({action:'finish',id:ids[0],version:4,outcome:'TESTED'},100,now-100)).status,'RECORDED');
  assert.equal((await step({action:'claim',version:4},101,now-80)).id,ids[1]);
  assert.equal((await read()).last_receipt_at,now-100);
  assert.equal((await step({action:'finish',id:ids[1],version:4,outcome:'FAILED'},101,now-60)).status,'RECORDED');
  assert.equal((await step({action:'claim',version:4},102,now-40)).id,ids[2]);
  assert.equal((await step({action:'finish',id:ids[2],version:4,outcome:'PROPOSAL_TESTED'},102,now-20)).status,'RECORDED');
  sql.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)').run('max3-cloud:'+'c'.repeat(40)+':MEL-OLD-01',now,'CLOUD_TESTED','{"run":99,"version":1,"attempt":1}');
  const before=sql.prepare('SELECT * FROM dev_bridge_state ORDER BY bridge_id').all();
  const report=await read();
  assert.deepEqual(report.counts,{claimed:3,running:0,tested:1,proposal_tested:1,failed:1,claim_stale:0});
  assert.equal(report.last_receipt_at,now-20);
  assert.deepEqual(report.receipts.map(r=>[r.id,r.status,r.run_id]),[[ids[2],'PROPOSAL_TESTED',102],[ids[1],'FAILED',101],[ids[0],'TESTED',100]]);
  assert.doesNotMatch(JSON.stringify(report),/metadata_json|launch_gate_digest|MEL-OLD|DONE_VERIFIED/);
  assert.deepEqual(sql.prepare('SELECT * FROM dev_bridge_state ORDER BY bridge_id').all(),before);
});
test('stale or superseded claims never count as currently running, and STOP preserves historical receipts',async t=>{
  const {step,read}=fixture(t);
  await step({action:'claim',version:4},100,now-100);
  assert.equal((await read()).counts.running,1);
  assert.equal((await read()).last_receipt_at,null);
  for(const ctl of [{...owner,paused:true},{...owner,owner_control_version:5}]){
    const stale=await read(ctl);
    assert.equal(stale.counts.running,0);
    assert.equal(stale.counts.claim_stale,1);
    assert.equal(stale.last_receipt_at,null);
  }
  assert.equal((await read(owner,now+30*60*1000)).counts.claim_stale,1);
  await step({action:'finish',id:ids[0],version:4,outcome:'TESTED'},100,now-50);
  const paused=await read({...owner,paused:true});
  assert.equal(paused.launch_authorized,false);
  assert.equal(paused.counts.tested,1);
});
test('unreadable or invalid records are unknown, not zero or success',async t=>{
  const {env,sql,read}=fixture(t);
  assert.equal(await readMax3CloudActivity({...env,MAX3_CLOUD_ENABLED:'false'},owner,now),null);
  const error=await readMax3CloudActivity({...env,DB:{prepare(){throw Error('unavailable')}}},owner,now);
  assert.equal(error.available,false);
  assert.equal(error.counts,undefined);
  sql.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)').run('max3-cloud:'+sha+':MEL-LIFE-01',now,'CLOUD_TESTED','{}');
  assert.equal((await read()).available,false);
});
test('activity panel isolates cloud receipts from old jobs and honors STOP',async t=>{
  const {step,read}=fixture(t);
  await step({action:'claim',version:4},100,now-100);
  await step({action:'finish',id:ids[0],version:4,outcome:'TESTED'},100,now-50);
  const page=await readFile(new URL('../src/pages/full-interface-v2.js',import.meta.url),'utf8');
  const source=page.slice(page.indexOf('function activityTime('),page.indexOf('let activityTimer'));
  const render=runInNewContext(source+';activityMarkup',{esc:v=>String(v??''),finiteMetric:n=>Number.isFinite(n)?n:null});
  const base={ok:true,control:owner,jobs:[],watchdog:{counters:{jobs_created:0,jobs_completed:0,blocked_ticks:0}},timeline:[]};
  const html=render({...base,max3_cloud:await read()});
  assert.match(html,/MAX3 Cloud · Aucune mission en cours/);
  // Roadmap titles can mention WORK and Companion. Inspect the panel headings separately.
  const headings=[...html.matchAll(/<(?:strong|h4|summary)>([^<]*)</g)].map(m=>m[1]).join(' ');
  assert.doesNotMatch(headings,/compteurs MAX|cycle MAX|garde-fou|Mentor|Supervision|Journal|WORK|Missions du superviseur|Companion/i);
  assert.match(html,/Résultats reçus/);
  assert.match(html,/Prochaine mission/);
  assert.match(html,/Évolutions récentes/);
  assert.equal(html.split(sha.slice(0,12)).length,2);
  assert.match(html,/contrôles réussis : 1/);
  assert.match(html,/MEL-LIFE-01/);

  assert.match(html,/actions\/runs\/100/);
  assert.match(html,/Livraison de code non vérifiée/);
  assert.match(render({...base,control:{...owner,paused:true,reason:'OWNER_STOP'},max3_cloud:await read({...owner,paused:true})}),/En pause à ta demande/);
  assert.match(render({...base,max3_cloud:{enabled:true,available:false}}),/Registre des contrôles cloud indisponible/);
  assert.match(render(base),/Missions — En cours/);
  const cloud=await read();
  const view=overrides=>render({...base,get jobs(){throw Error('legacy queue read')},max3_cloud:{...cloud,...overrides}});
  assert.match(view({receipts:[],counts:{},last_receipt_at:null}),/En attente du premier reçu/);
  assert.match(view({launch_authorized:false}),/Autorisation à confirmer/);
  assert.match(view({counts:{running:1}}),/Mission en cours/);
  assert.match(view({counts:{claim_stale:1}}),/Prise en charge expirée/);
  assert.match(view({counts:{failed:1}}),/échecs : 1/);
  assert.match(view({counts:{proposal_tested:1}}),/propositions testées : 1/);
  assert.doesNotMatch(view({receipts:[{id:'MEL-X',status:'FAILED',run_id:'bad'}]}),/actions\/runs\//);
  assert.doesNotMatch(view({available:false}),/tests réussis|Aucune mission/);
  assert.match(page,/:root:not\(\.legacy-activity\).*#melFullNextMission.*#melFullDeleteMission.*#melClearActivity.*#mobileClearActivity/);
  const api=await readFile(new URL('../src/evolution/autonomy-activity.js',import.meta.url),'utf8');
  assert.match(api,/readMax3CloudActivity\(env, control, now\)/);
  assert.match(api,/max3_cloud: max3Cloud/);
});

test('receipt date survives truncation and equal timestamps have stable ordering',async t=>{
  const {sql,read}=fixture(t);
  const insert=sql.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)');
  sql.exec('CREATE INDEX by_id ON dev_bridge_state(bridge_id DESC,last_seen,status,metadata_json)');
  for(let i=21;i>=0;i--){
    const id='MEL-CHECK-'+String(i).padStart(2,'0');
    insert.run('max3-cloud:'+sha+':'+id,i===21?now-100:now,i===21?'CLOUD_TESTED':'CLOUD_RUNNING',
      JSON.stringify({run:100+i,version:4,attempt:1}));
  }
  const report=await read({...owner,paused:true});
  assert.equal(report.counts.claim_stale,21);
  assert.equal(report.counts.tested,1);
  assert.equal(report.last_receipt_at,now-100);
  assert.deepEqual(report.receipts.map(row=>row.id),
    Array.from({length:20},(_,i)=>'MEL-CHECK-'+String(i).padStart(2,'0')));
});

import {changeCloudQueue} from '../src/max3/cloud-queue.js';
import {cloudPlan} from '../src/max3/cloud-plan.js';

test('MAX3 queue follows the runner before any receipt, skip and removal are fenced',async t=>{
  const {env,read}=fixture(t),plan=cloudPlan().map(t=>t.id);
  const exec=(body,run_id,at)=>cloudStep(env.DB,{sha,run_id},{...body,version:4},snapshot,plan,at);
  const report=await read();
  assert.deepEqual(report.queue.waiting.map(t=>t.id),plan);
  const change=(r,remove,at,overrides={})=>changeCloudQueue(env.DB,r,
    {sha,...(r.queue.active||r.queue.waiting[0]),...overrides},remove,snapshot,now+at);
  assert.equal(await change(report,true,1,{sha:'f'.repeat(40)}),null);
  assert.equal((await change(report,false,2)).action,'DEFERRED');
  assert.equal(await change(report,true,3),null);
  const after=await read(owner,now+4);
  assert.equal(after.queue.waiting.at(-1).id,plan[0]);
  assert.equal((await exec({action:'claim'},101,now+5)).id,plan[1]);
  assert.equal(await change(after,true,6),null);
  const running=await read(owner,now+7);
  assert.equal(running.queue.active.id,plan[1]);
  assert.equal((await change(running,true,8)).action,'REMOVED');
  assert.equal((await exec({action:'finish',id:plan[1],outcome:'TESTED'},101,now+9)).status,'DENIED');
  assert.equal((await exec({action:'claim'},102,now+10)).id,plan[2]);
  const final=await read(owner,now+11);
  assert.equal(final.counts.tested,0);
  assert.equal(final.queue.waiting.some(t=>t.id===plan[1]),false);
  assert.equal(await change(await read({...owner,paused:true},now+12),true,13),null);
});

test('authenticated Activity API skips old jobs and targets exactly the rendered queue head',async t=>{
  const {maybeHandleAutonomyApi}=await import('../src/evolution/autonomy-api.js');
  const {env}=fixture(t);
  Object.assign(env,{MELITURGOS_USER:'test',MELITURGOS_PASSWORD:'pw'});
  const api=(path,body,auth=true)=>maybeHandleAutonomyApi(new Request('https://mel.example/api/gen2/autonomy/'+path,{
    headers:{...(auth?{authorization:'Basic '+btoa('test:pw')}:{}),'content-type':'application/json'},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{})
  }),env,{repository:{list(){throw Error('Legacy queue')}}});
  const first=await (await api('activity')).json();
  assert.equal(first.jobs,undefined);
  const target=first.max3_cloud.queue.waiting[0];
  const body={id:target.id,at:0,run_id:0,sha};
  assert.equal((await api('delete-mission',body,false)).status,401);
  assert.equal((await api('delete-mission',{})).status,409);
  assert.equal((await api('next-mission',body)).status,200);
  assert.equal((await api('delete-mission',body)).status,409);
  const current=await (await api('activity')).json();
  assert.equal(current.max3_cloud.queue.waiting.at(-1).id,target.id);
  assert.equal((await api('delete-mission',{...body,id:current.max3_cloud.queue.waiting[0].id})).status,200);
});

test('GitHub execution details require the exact MAX3 run, repository, version and attempt',async()=>{
  const {cloudRunView}=await import('../src/max3/cloud-run-view.js');
  const repo={full_name:'adrienlopezcarreras-pixel/meliturgos-cloudflare'};
  const run={id:7,run_attempt:1,event:'schedule',head_branch:'main',head_sha:sha,
    repository:repo,head_repository:repo,path:'.github/workflows/max3-cloud.yml'};
  const job={run_id:7,run_attempt:1,head_sha:sha,name:'test',status:'completed',conclusion:'failure',
    steps:[{name:'private log output',conclusion:'failure'}]};
  const read=()=>cloudRunView({available:true,sha,receipts:[{run_id:7,id:'MEL-LIFE-01',status:'FAILED'}]},
    {MEL_GITHUB_TOKEN:'test-only'},async url=>Response.json(url.endsWith('/7')?run:{total_count:1,jobs:[job]}));
  const result=await read();
  assert.equal(result.steps[0].state,'failure');
  assert.doesNotMatch(JSON.stringify(result),/private log output|test-only/);
  job.run_attempt=2;
  assert.equal(await read(),null);
  job.run_attempt=1;
  run.head_sha='c'.repeat(40);
  assert.equal(await read(),null);
});

test('active mission presents the observed step, goal, test paths and returned result separately',async t=>{
  const {env,read}=fixture(t),plan=cloudPlan();
  await cloudStep(env.DB,{sha,run_id:301},{action:'claim',version:4},snapshot,plan.map(x=>x.id),now-50);
  const cloud=await read();
  cloud.run={run_id:301,branch:'main',attempt:1,steps:[
    {name:'claim',state:'success'},{name:'test',state:'in_progress',detail:'Exécution des tests'}]};
  const page=await readFile(new URL('../src/pages/full-interface-v2.js',import.meta.url),'utf8');
  const source=page.slice(page.indexOf('function activityTime('),page.indexOf('let activityTimer'));
  const render=runInNewContext(source+';max3CloudActivityMarkup',{esc:v=>String(v??'')});
  const html=render(cloud,owner);
  assert.ok(html.includes(plan[0].tests[0]));
  assert.ok(html.includes(cloud.queue.active.title));
  assert.match(html,/Prise en charge<\/span><b>réussi/);
  assert.match(html,/Préparation et tests<\/span><b>en cours/);
  assert.match(html,/Exécution des tests/);
  assert.match(html,/Enregistrement du résultat<\/span><b>non observé/);
  assert.doesNotMatch(html,/PR #|Dernier résultat · MEL-/);
});

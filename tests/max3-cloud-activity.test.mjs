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
  assert.doesNotMatch(html,/compteurs MAX|cycle MAX|garde-fou|Mentor|Supervision|Journal|WORK|Missions du superviseur|Companion/i);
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
  assert.doesNotMatch(view({receipts:[{id:'MEL-X',status:'FAILED',run_id:'bad'}]}),/href=/);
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

import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { isLegacyMax2Job, isMax2ReceiptMission, NON_RETIRED_MAX2_JOB_SQL } from '../src/evolution/max2-job-identity.js';
import { readFileSync } from 'node:fs';

function database(t) {
  const db=new DatabaseSync(':memory:'); t.after(()=>db.close());
  db.exec('CREATE TABLE dev_jobs(id INTEGER PRIMARY KEY, requested_by TEXT, result_json TEXT, status TEXT)');
  return db;
}
const histories=['max2_repair_archive','max2_local_journal','max2_provider_journal'];
const markers=[
 {max2_repair_revision:false},
 {work_dag:{max2_authority:{}}},
 {work_dag:{max2_execution_policy:'LOCAL_ONLY'}},
 {work_dag:{max2_execution_policy:'METERED_CLOUD'}},
 {work_dag:{nodes:[null,3,'invalid',{local_receipt:{}}]}},
 {work_dag:{nodes:[{payload:{schema:'mel.max2.receipt-step/v1'}}]}},
 {implementation_proposal:{max2_receipt_proof:true}},
 {bridge_preparation:{max2_receipt_proof:'\0'}},
 {max2_implementation_intent:1},
 ...histories.flatMap(key=>[[{}],{},false,''].map(value=>({[key]:value}))),
];
const clean=[
 null, {}, {max2_repair_revision:null},
 ...histories.flatMap(key=>[[],null].map(value=>({[key]:value}))),
 {work_dag:{max2_authority:false,max2_execution_policy:'OTHER',nodes:[null,1,'bad',{local_receipt:false}]}},
 {work_dag:{nodes:{x:{local_receipt:true}}}},
 {implementation_proposal:{max2_receipt_proof:0},bridge_preparation:{max2_receipt_proof:''}},
];
test('JS identity and SQL eligibility agree across every historical marker',t=>{
 const db=database(t), insert=db.prepare('INSERT INTO dev_jobs(requested_by,result_json,status) VALUES(?,?,?)');
 const query=db.prepare('SELECT '+NON_RETIRED_MAX2_JOB_SQL+' AS eligible FROM dev_jobs WHERE id=?');
 for(const [values,retired] of [[markers,true],[clean,false]]) for(const result_json of values){
   const job={requested_by:'professor',result_json};
   assert.equal(isMax2ReceiptMission(job),retired,JSON.stringify(job));
   assert.equal(isLegacyMax2Job(job),retired);
   const id=insert.run(job.requested_by,JSON.stringify(result_json),'QUEUED').lastInsertRowid;
   assert.equal(query.get(id).eligible,Number(!retired),JSON.stringify(job));
 }
 for(const requested_by of ['mel-autonomy',' MEL-AUTONOMY ','\tMel-Autonomy\n','\u00a0mel-autonomy\u3000']){
   assert.equal(isLegacyMax2Job({requested_by,result_json:{}}),true);
   assert.equal(query.get(insert.run(requested_by,'{}','QUEUED').lastInsertRowid).eligible,0);
 }
});
test('malformed JSON never qualifies or poisons selection of independent jobs',t=>{
 const db=database(t), add=db.prepare('INSERT INTO dev_jobs(requested_by,result_json,status) VALUES(?,?,?)');
 for(const raw of ['{','[','3','"str"','[]'])add.run('professor',raw,'QUEUED');
 const independent=add.run('professor',null,'QUEUED').lastInsertRowid;
 assert.deepEqual(db.prepare('SELECT id FROM dev_jobs WHERE '+NON_RETIRED_MAX2_JOB_SQL).all().map(row=>row.id),[Number(independent)]);
});
test('receipt-bound backlog is excluded before LIMIT and atomic update rechecks identity',t=>{
 const db=database(t), add=db.prepare('INSERT INTO dev_jobs(requested_by,result_json,status) VALUES(?,?,?)');
 for(let i=0;i<101;i++) add.run('professor',JSON.stringify({max2_repair_revision:{i}}),'QUEUED');
 const id=add.run('professor','{}','QUEUED').lastInsertRowid;
 assert.deepEqual(db.prepare('SELECT id FROM dev_jobs WHERE '+NON_RETIRED_MAX2_JOB_SQL+' ORDER BY id LIMIT 100').all().map(row=>row.id),[Number(id)]);
 db.prepare("UPDATE dev_jobs SET result_json=? WHERE id=?").run('{"max2_local_journal":[{}]}',id);
 assert.equal(db.prepare("UPDATE dev_jobs SET status='CLAIMED' WHERE id=? AND "+NON_RETIRED_MAX2_JOB_SQL).run(id).changes,0);
 assert.equal(db.prepare('SELECT status FROM dev_jobs WHERE id=?').get(id).status,'QUEUED');
});
test('repository and relay use the shared filter before selection and mutation',()=>{
 const repo=readFileSync(new URL('../src/dev/d1-dev-job-repository.js',import.meta.url),'utf8');
 const relay=readFileSync(new URL('../src/evolution/cloud-bridge-dispatch.js',import.meta.url),'utf8');
 const api=readFileSync(new URL('../src/dev/runtime-api.js',import.meta.url),'utf8');
 assert.match(repo,/excludeAutonomy&&isLegacyMax2Job\(job\)/);
 assert.match(repo,/retiredAutonomyFence[\s\S]*?NON_RETIRED_MAX2_JOB_SQL[\s\S]*?\+ retiredAutonomyFence/);
 assert.match(repo,/retiredAutonomyFilter[\s\S]*?NON_RETIRED_MAX2_JOB_SQL[\s\S]*?\$\{retiredAutonomyFilter\}[\s\S]*?LIMIT 100[\s\S]*?\+ retiredAutonomyFilter\)/);
 assert.match(relay,/NON_RETIRED_MAX2_JOB_SQL[\s\S]*?\$\{retiredFilter\}[\s\S]*?LIMIT 100/);
 assert.match(api,/retiredMax2&&isLegacyMax2Job\(candidateJob\)/);
 assert.match(api,/max2LegacyExecutionRetired\(env\)&&isLegacyMax2Job\(job\)/);
});

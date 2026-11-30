import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1CompanionOwnerReleaseJournal } from '../src/evolution/companion-owner-release-d1.js';
import { createOwnerReleaseService, REPOSITORY, WORKFLOW, expectedOwnerRunName } from '../src/evolution/companion-owner-release-plan.mjs';
const ID='12345678-1234-1234-1234-123456789abc', SHA='a'.repeat(40), BRANCH='release/test';
function row(state='prepared',version=0){
  return {plan:{id:ID,fingerprint:'b'.repeat(64)},state,version,updatedAt:100000+version};
}
test('D1 journal preserves history and reads latest state across instances',async()=>{
  const db=sqliteD1();
  try{
    const a=new D1CompanionOwnerReleaseJournal(db);
    await a.create(row());
    assert.equal(await a.cas(ID,0,row('approved',1)),true);
    const b=new D1CompanionOwnerReleaseJournal(db);
    assert.equal((await b.get(ID)).state,'approved');
    assert.equal(await b.cas(ID,1,row('revoked',2)),true);
    assert.equal((await a.list())[0].state,'revoked');
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM companion_owner_release_journal').first()).n,3);
    assert.equal(await a.cas(ID,2,row('submission_uncertain',3)),false);
  }finally{db.close();}
});
test('D1 compare-and-append rejects stale version, duplicate create and foreign fingerprint',async()=>{
  const db=sqliteD1();
  try{
    const a=new D1CompanionOwnerReleaseJournal(db);
    await a.create(row());
    await assert.rejects(a.create(row()),/RELEASE_PLAN_ALREADY_EXISTS/);
    assert.equal(await a.cas(ID,0,{...row('approved',1),plan:{id:ID,fingerprint:'c'.repeat(64)}}),false);
    const b=new D1CompanionOwnerReleaseJournal(db);
    const winners=await Promise.all([a.cas(ID,0,row('approved',1)),b.cas(ID,0,row('revoked',1))]);
    assert.equal(winners.filter(Boolean).length,1);
    assert.equal(await a.cas(ID,0,row('approved',1)),false);
    await assert.rejects(a.cas(ID,1,row('prepared',2)),/RELEASE_JOURNAL_INVALID/);
    await assert.rejects(a.list(51),/LIMIT_INVALID/);
  }finally{db.close();}
});
test('two owner services sharing D1 cannot dispatch the same approved plan twice',async()=>{
  const db=sqliteD1();
  try{
    let dispatches=0;
    const deps={newId:()=>ID,now:()=>100000,verifyPointer:async(b,s)=>b===BRANCH&&s===SHA,
      authenticateOwner:async({decision,assertion})=>assertion==='owner:'+decision,
      dispatch:async()=>{dispatches++;throw Error('timeout');},findRun:async()=>[]};
    const a=createOwnerReleaseService({...deps,store:new D1CompanionOwnerReleaseJournal(db)});
    const p=(await a.prepare(BRANCH,SHA)).plan;
    await a.approve(p.id,p.fingerprint,'owner:approve');
    const b=createOwnerReleaseService({...deps,store:new D1CompanionOwnerReleaseJournal(db)});
    const results=await Promise.allSettled([a.submit(p.id,p.fingerprint,'owner:submit'),b.submit(p.id,p.fingerprint,'owner:submit')]);
    assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(dispatches,1);
    assert.equal((await b.status(p.id)).state,'submission_uncertain');
    await assert.rejects(b.submit(p.id,p.fingerprint,'owner:submit'),/NOT_APPROVED/);
    assert.equal(dispatches,1);
  }finally{db.close();}
});

test('Miniflare D1 runtime preserves owner-release CAS and exact-run reconciliation',async()=>{
  const workerSource=await readFile(new URL('./fixtures/owner-release-d1-worker.mjs',import.meta.url),'utf8');
  const mf=new Miniflare({
    workers:[{
      config:{
        type:'worker',
        name:'owner-release-d1-test',
        compatibilityDate:'2026-09-04',
        manifest:{
          mainModule:'owner-release-d1-worker.mjs',
          modules:{
            'owner-release-d1-worker.mjs':{type:'ESModule',contents:workerSource}
          }
        },
        env:{
          DB:{type:'d1',id:'owner-release-d1-test-db'}
        }
      }
    }]
  });
  try {
    const db=await mf.getD1Database('DB');
    let dispatches=0, runs=[];
    const deps={
      now:()=>100000,
      newId:()=>ID,
      verifyPointer:async(b,s)=>b===BRANCH&&s===SHA,
      authenticateOwner:async({decision,assertion})=>assertion==='owner:'+decision,
      dispatch:async()=>{dispatches++;throw Error('ambiguous transport result');},
      findRun:async()=>runs
    };
    const a=createOwnerReleaseService({...deps,store:new D1CompanionOwnerReleaseJournal(db)});
    const plan=(await a.prepare(BRANCH,SHA)).plan;
    await a.approve(plan.id,plan.fingerprint,'owner:approve');
    const b=createOwnerReleaseService({...deps,store:new D1CompanionOwnerReleaseJournal(db)});
    const attempts=await Promise.allSettled([
      a.submit(plan.id,plan.fingerprint,'owner:submit'),
      b.submit(plan.id,plan.fingerprint,'owner:submit')
    ]);
    assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(dispatches,1);
    assert.equal((await b.status(plan.id)).state,'submission_uncertain');
    runs=[{
      id:42,
      repository:{full_name:REPOSITORY},
      path:'.github/workflows/'+WORKFLOW+'@refs/heads/main',
      head_branch:'main',
      event:'workflow_dispatch',
      display_title:expectedOwnerRunName(plan),
      created_at:new Date(plan.createdAt+1000).toISOString(),
      status:'completed',
      conclusion:'success'
    }];
    const reconciled=await b.reconcile(plan.id);
    assert.equal(reconciled.state,'submitted');
    assert.equal(reconciled.runId,42);
    assert.equal(reconciled.workflowResult.conclusion,'success');
    const history=await db.prepare('SELECT state,version FROM companion_owner_release_journal WHERE plan_id=? ORDER BY version').bind(plan.id).all();
    assert.deepEqual(history.results.map(x=>[x.state,x.version]),[
      ['prepared',0],['approved',1],['submission_uncertain',2],['submitted',3]
    ]);
  } finally {
    await mf.dispose();
  }
});

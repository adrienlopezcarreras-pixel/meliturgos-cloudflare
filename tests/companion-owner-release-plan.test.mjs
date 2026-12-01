import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOwnerReleaseService, createLocalReleaseJournal, REPOSITORY, WORKFLOW, MODE, TTL, expectedOwnerRunName } from '../src/evolution/companion-owner-release-plan.mjs';
const SHA = 'a'.repeat(40), BRANCH = 'release/test', ID = '12345678-1234-1234-1234-123456789abc';
function fixture() {
  const rows = new Map(); let time = 100_000, pointer = SHA, dispatches = 0, runs = [], failure = false;
  const store = {
    async create(row) { if(rows.has(row.plan.id)) throw Error('duplicate'); rows.set(row.plan.id,structuredClone(row)); },
    async get(id) { return structuredClone(rows.get(id)); },
    async cas(id,version,row) { if(rows.get(id)?.version !== version)return false; rows.set(id,structuredClone(row));return true; }
  };
  const service = createOwnerReleaseService({store,now:()=>time,newId:()=>ID,verifyPointer:async(b,s)=>b===BRANCH&&s===pointer,
    authenticateOwner:async({assertion,decision})=>assertion===`owner:${decision}`,
    dispatch:async ({inputs})=>{dispatches++;assert.equal(inputs.companion_desktop_release,true);assert.equal(inputs.autonomous_release,false);assert.equal(inputs.approval,'DEPLOY_APPROVED');assert.equal(inputs.expected_sha,SHA);assert.equal(inputs.owner_release_plan_id,ID);assert.equal(inputs.full_r2_backup,false);assert.equal(inputs.owner_max_autorelease,false);assert.equal(inputs.owner_start_after_verified_release,false);if(failure)throw Error('timeout');return {workflow_run_id:42};},
    findRun:async()=>runs});
  return {service, rows, setTime:t=>time=t, setPointer:p=>pointer=p, setRuns:r=>runs=r, fail:()=>failure=true, count:()=>dispatches};
}
const ev = p=>({id:42,repository:{full_name:REPOSITORY},path:'.github/workflows/'+WORKFLOW,head_branch:'main',head_sha:'b'.repeat(40),display_title:expectedOwnerRunName(p),created_at:new Date(p.createdAt).toISOString(),event:'workflow_dispatch',status:'completed',conclusion:'success'});
async function prepared(f) {return (await f.service.prepare(BRANCH,SHA)).plan;}
async function approved(f) {const p=await prepared(f);await f.service.approve(p.id,p.fingerprint,'owner:approve');return p;}
test('prepare is read-only toward GitHub; approve does not dispatch',async()=>{const f=fixture(),p=await approved(f);assert.equal((await f.service.status(p.id)).state,'approved');assert.equal(f.count(),0);});
test('owner, fingerprint, and prepared state required',async()=>{const f=fixture(),p=await prepared(f);await assert.rejects(f.service.approve(p.id,p.fingerprint,'assistant'),/OWNER_APPROVAL_REQUIRED/);await assert.rejects(f.service.approve(p.id,'wrong','owner:approve'),/FINGERPRINT_MISMATCH/);await assert.rejects(f.service.submit(p.id,p.fingerprint,'owner:submit'),/NOT_APPROVED/);assert.equal(f.count(),0);});
test('owner can revoke approved plan before any submission',async()=>{const f=fixture(),p=await approved(f);assert.equal((await f.service.revoke(p.id,p.fingerprint,'owner:revoke')).state,'revoked');await assert.rejects(f.service.submit(p.id,p.fingerprint,'owner:submit'),/NOT_APPROVED/);assert.equal(f.count(),0);});
test('expiration and changed pointer prevent dispatch',async()=>{const f=fixture(),p=await approved(f);f.setPointer('b'.repeat(40));await assert.rejects(f.service.submit(p.id,p.fingerprint,'owner:submit'),/POINTER_MISMATCH/);f.setPointer(SHA);f.setTime(p.createdAt+TTL);await assert.rejects(f.service.submit(p.id,p.fingerprint,'owner:submit'),/PLAN_EXPIRED/);assert.equal(f.count(),0);});
test('two concurrent submissions yield only one dispatch; exact run linked',async()=>{const f=fixture(),p=await approved(f);f.setRuns([ev(p)]);const a=await Promise.allSettled([f.service.submit(p.id,p.fingerprint,'owner:submit'),f.service.submit(p.id,p.fingerprint,'owner:submit')]);assert.equal(a.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.count(),1);const row=await f.service.status(p.id);assert.equal(row.state,'submitted');assert.equal(row.runId,42);assert.equal(row.workflowResult.conclusion,'success');});
test('timeout is uncertain, no retry; unrelated and ambiguous runs cannot reconcile',async()=>{const f=fixture(),p=await approved(f);f.fail();assert.equal((await f.service.submit(p.id,p.fingerprint,'owner:submit')).state,'submission_uncertain');await assert.rejects(f.service.submit(p.id,p.fingerprint,'owner:submit'),/NOT_APPROVED/);f.setRuns([{...ev(p),display_title:expectedOwnerRunName(p).replace(SHA,'b'.repeat(40))}]);assert.equal((await f.service.reconcile(p.id)).state,'submission_uncertain');f.setRuns([ev(p),{...ev(p),id:43}]);assert.equal((await f.service.reconcile(p.id)).state,'submission_uncertain');f.setRuns([ev(p)]);assert.equal((await f.service.reconcile(p.id)).runId,42);assert.equal(f.count(),1);});
test('receipt without exact verified match remains uncertain',async()=>{const f=fixture(),p=await approved(f);let r=await f.service.submit(p.id,p.fingerprint,'owner:submit');assert.equal(r.state,'submission_uncertain');assert.equal(r.runHint,42);f.setRuns([{...ev(p),id:43}]);assert.equal((await f.service.reconcile(p.id)).state,'submission_uncertain');f.setRuns([ev(p)]);assert.equal((await f.service.reconcile(p.id)).state,'submitted');});
test('tampered plan fails before any operation',async()=>{const f=fixture(),p=await prepared(f);f.rows.get(p.id).plan.sha='b'.repeat(40);await assert.rejects(f.service.approve(p.id,p.fingerprint,'owner:approve'),/PLAN_INVALID/);assert.equal(f.count(),0);});

test('local journal persists approval, locks concurrent submissions, and survives reload',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mel-owner-plan-'));
  try {
    const store=createLocalReleaseJournal(dir);let count=0;
    const deps={store,now:()=>100_000,newId:()=>ID,verifyPointer:async()=>true,authenticateOwner:async()=>true,dispatch:async()=>{count++;throw Error('timeout');},findRun:async()=>[]};
    const a=createOwnerReleaseService(deps),p=(await a.prepare(BRANCH,SHA)).plan;
    await a.approve(p.id,p.fingerprint,'owner');
    const b=createOwnerReleaseService({...deps,store:createLocalReleaseJournal(dir)});
    assert.equal((await b.status(p.id)).state,'approved');
    const results=await Promise.allSettled([a.submit(p.id,p.fingerprint,'owner'),b.submit(p.id,p.fingerprint,'owner')]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(count,1);
    assert.equal((await b.status(p.id)).state,'submission_uncertain');
    await assert.rejects(b.submit(p.id,p.fingerprint,'owner'),/NOT_APPROVED/);
    assert.equal(count,1);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
test('orphan lock and truncated journal fail closed without dispatch',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mel-owner-plan-'));
  try {
    const store=createLocalReleaseJournal(dir);let count=0;
    const service=createOwnerReleaseService({store,now:()=>100_000,newId:()=>ID,verifyPointer:async()=>true,authenticateOwner:async()=>true,dispatch:async()=>{count++;},findRun:async()=>[]});
    const p=(await service.prepare(BRANCH,SHA)).plan;await service.approve(p.id,p.fingerprint,'owner');
    mkdirSync(join(dir,ID+'.jsonl.lock'));
    await assert.rejects(service.submit(p.id,p.fingerprint,'owner'),/CONCURRENT_CHANGE/);assert.equal(count,0);
    appendFileSync(join(dir,ID+'.jsonl'),'partial');
    await assert.rejects(service.status(p.id),/JOURNAL_TRUNCATED/);assert.equal(count,0);
  } finally {rmSync(dir,{recursive:true,force:true});}
});


test('only actual GitHub run metadata binds a plan, not workflow head SHA or fabricated fields',async()=>{
  const f=fixture(),p=await approved(f);
  f.fail();await f.service.submit(p.id,p.fingerprint,'owner:submit');
  const valid=ev(p);
  assert.notEqual(valid.head_sha,p.sha);
  const invalid=[
    {...valid,display_title:valid.display_title.replace('d1a0','d0a0')},
    {...valid,display_title:valid.display_title.replace('d1a0','d1a1')},
    {...valid,display_title:valid.display_title.replace('m0o0','m1o0')},
    {...valid,display_title:valid.display_title.replace('p1','p0')},
    {...valid,display_title:valid.display_title.replace(p.id,'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')},
    {...valid,display_title:valid.display_title.replace(BRANCH,'release/other')},
    {...valid,repository:{full_name:'other/repo'}},
    {...valid,path:'.github/workflows/other.yml'},
    {...valid,head_branch:'other'},
    {...valid,event:'push'},
    {...valid,created_at:new Date(p.createdAt-2000).toISOString()},
    {id:42,repository:REPOSITORY,workflow:WORKFLOW,plan_id:p.id,expected_sha:p.sha,release_branch:p.branch,mode:MODE,event:'workflow_dispatch'}
  ];
  f.setRuns(invalid);assert.equal((await f.service.reconcile(p.id)).state,'submission_uncertain');
  f.setRuns([...invalid,valid]);const row=await f.service.reconcile(p.id);
  assert.equal(row.state,'submitted');assert.equal(row.runId,42);assert.equal(f.count(),1);
});

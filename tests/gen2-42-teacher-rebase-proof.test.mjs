import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const script=fileURLToPath(new URL('../.github/scripts/gen2-42-teacher-rebase-proof.mjs',import.meta.url));
test('missing canonical Teacher handoff retains safe reason and remains a failed proof',t=>{
 const cwd=mkdtempSync(join(tmpdir(),'max2-teacher-proof-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 writeFileSync(join(cwd,'gen2-42-autonomy-tick.raw.json'),JSON.stringify({tick:{ok:true,advanced:false,
  job:{id:'PRIVATE_JOB',goal:'PRIVATE_GOAL',status:'QUEUED'},
  progress:{block_reason:'MAX2_PRETEACHER_OWNER_AUTHORITY_REQUIRED'},
  max2:{code:'PRIVATE_UNKNOWN_ERROR'}}}));
 writeFileSync(join(cwd,'gen2-42-teacher-pending.raw.json'),JSON.stringify({pending:[{request_id:'PRIVATE_REQUEST',candidate:{branch:'other',sha:'a'.repeat(40)}}]}));
 const run=spawnSync(process.execPath,[script],{cwd,encoding:'utf8',env:{...process.env,GITHUB_SHA:'a'.repeat(40),GITHUB_STEP_SUMMARY:''}});
 assert.notEqual(run.status,0);
 const raw=readFileSync(join(cwd,'gen2-42-teacher-rebase.json'),'utf8'),proof=JSON.parse(raw);
 assert.equal(proof.status,'FAILED');
 assert.equal(proof.canonical_pending_count,0);
 assert.equal(proof.pending_total,1);
 assert.equal(proof.tick.block_reason,'MAX2_PRETEACHER_OWNER_AUTHORITY_REQUIRED');
 assert.equal(proof.tick.max2_code,null);
 assert.doesNotMatch(raw+run.stderr,/PRIVATE_/);
});
test('canonical pending Teacher request retains the existing proof success path',t=>{
 const cwd=mkdtempSync(join(tmpdir(),'max2-teacher-proof-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const sha='a'.repeat(40);
 writeFileSync(join(cwd,'gen2-42-autonomy-tick.raw.json'),JSON.stringify({tick:{ok:true,job:{status:'WAITING_TEACHER'}}}));
 writeFileSync(join(cwd,'gen2-42-teacher-pending.raw.json'),JSON.stringify({pending:[{request_id:'fixture',candidate:{branch:'candidate/mel-clean-autonomy',sha}}]}));
 const run=spawnSync(process.execPath,[script],{cwd,encoding:'utf8',env:{...process.env,GITHUB_SHA:sha,GITHUB_STEP_SUMMARY:''}});
 assert.equal(run.status,0,run.stderr);
 const proof=JSON.parse(readFileSync(join(cwd,'gen2-42-teacher-rebase.json'),'utf8'));
 assert.equal(proof.canonical_pending_count,1);
 assert.equal(proof.pending[0].target_sha,sha);
});

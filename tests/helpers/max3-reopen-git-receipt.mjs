// Test helper. No listener, native admission or signing capability is supplied.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {openLabCommandDatabase,assertLabMissionDatabasePath} from '../../scripts/max3-lab-command-database.mjs';
import {labCommit} from '../../scripts/max3-lab-git-signer.mjs';
import {GIT_ACTION} from '../../src/max3/lab-git-contract.js';

const {databasePath,binding,commandId,nonce,approvalId,planSha256,expiresAt}=JSON.parse(readFileSync(0,'utf8'));
assertLabMissionDatabasePath(databasePath,commandId);
const handle=await openLabCommandDatabase({databasePath,labId:binding.lab_id,sourceSha:binding.source_sha});
try{
  const row=await handle.db.prepare(`SELECT c.id,c.plan_json,c.claimed_at,c.finished_at,c.result_json,
      a.plan_sha256,a.expires_at FROM computer_commands c
      JOIN max3_lab_launch_approvals a ON a.command_id=c.id
      WHERE c.id=? AND c.device_id=? AND a.nonce=? AND a.approval_sha256=?
      AND c.status='SUCCEEDED' AND c.error_code IS NULL`)
    .bind(commandId,binding.device_id,nonce,approvalId).first();
  assert.ok(row);
  assert.equal(createHash('sha256').update(row.plan_json).digest('hex'),planSha256);
  assert.equal(row.plan_sha256,planSha256);
  assert.equal(row.expires_at,expiresAt);
  assert.ok(Number.isSafeInteger(row.claimed_at)&&Number.isSafeInteger(row.finished_at));
  assert.ok(row.claimed_at<=row.finished_at&&row.finished_at<row.expires_at);
  const plan=JSON.parse(row.plan_json);
  assert.equal(plan.steps.length,1);
  assert.equal(plan.steps[0].action,GIT_ACTION);
  const p=plan.steps[0].payload;
  assert.equal(p.max3_worker_sha,binding.source_sha);
  assert.equal(p.owner_inference_deadline_ms,expiresAt);
  const result=JSON.parse(row.result_json);
  const verified=await labCommit({databasePath,id:row.id,p,result,verifyOnly:true});
  process.stdout.write(verified.outputs[0].commit_sha);
}finally{handle.close();}

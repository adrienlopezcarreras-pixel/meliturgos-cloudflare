import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {MAX2_101_RECOVERY_CHILD_MS} from '../../scripts/test-file-deadline.mjs';

test('101 confirmed code recoveries preserve receipts and yield the slot',async()=>{
 const env={...process.env,MEL_TEST_MAX2_LONG:'1'};
 delete env.NODE_TEST_CONTEXT;
 let stdout;
 try {
 ({stdout}=await promisify(execFile)(process.execPath,[
  '--test','--test-force-exit','--test-reporter=tap','--test-name-pattern=^V7 code rejection reopens only a confirmed invalid proposal exhausted$',
  'tests/gen2/max2-local-teacher-review.test.mjs',
 ],{env,timeout:MAX2_101_RECOVERY_CHILD_MS,maxBuffer:1024*1024}));
 } catch(error) {
  // Retain the actual failing child assertion or timeout in the parent report.
  // Never convert a timeout or nonzero exit into success.
  throw new Error('MAX2 101 recovery child failed (code='+error.code+', signal='+error.signal+
    ', killed='+Boolean(error.killed)+'): '+String(error.stdout||'').slice(-4000)+'\n'+String(error.stderr||'').slice(-2000),{cause:error});
 }
 assert.match(stdout,/^# pass 1\s*$/m);
 assert.match(stdout,/^# fail 0\s*$/m);
 assert.match(stdout,/^# cancelled 0\s*$/m);
});

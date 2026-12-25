import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

test('101 confirmed code recoveries preserve receipts and yield the slot',async()=>{
 const env={...process.env,MEL_TEST_MAX2_LONG:'1'};
 delete env.NODE_TEST_CONTEXT;
 const {stdout}=await promisify(execFile)(process.execPath,[
  '--test','--test-name-pattern=^V7 code rejection reopens only a confirmed invalid proposal exhausted$',
  'tests/gen2/max2-local-teacher-review.test.mjs',
 ],{env,timeout:360000,maxBuffer:1024*1024});
 assert.match(stdout,/(?:# )?pass 1\b/);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as coordinator from '../src/evolution/max2-coordination.js';

// A bare file-transfer placeholder passes a syntax-only check. Load the
// actual module and exercise its decision and revocation boundary instead.
test('MAX2 coordinator exports a working decision and respects an owner stop',()=>{
 for(const method of ['max2Access','max2Decision','coreMessages','max2RepairDetail',
      'currentTeacherDecision','currentMax2Decision','activeLesson','expertQuestion'])
  assert.equal(typeof coordinator[method],'function',method);
 assert.equal(coordinator.max2Access({},{paused:true,owner_stopped:true}).scope,'OBSERVE');
 const wait=coordinator.max2Decision('MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED');
 assert.equal(wait.blocked,true);
 assert.equal(wait.replay,false);
 assert.equal(coordinator.max2Decision('UNKNOWN'),null);
});

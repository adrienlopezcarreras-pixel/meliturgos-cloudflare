import test from 'node:test';
import assert from 'node:assert/strict';
test('Node can import the production HTTP entry without a fake STOP RPC provider',async()=>{
  const module=await import('../src/evolution/teacher-global-stop-worker.js');
  assert.throws(()=>new module.TeacherGlobalStop({},{}),/TEACHER_GLOBAL_STOP_WORKER_RUNTIME_REQUIRED/);
  const entry=await import('../src/visual-final-entry.js');
  assert.equal(entry.TeacherGlobalStop,module.TeacherGlobalStop);
  assert.equal(typeof entry.default.fetch,'function');
  assert.equal(typeof entry.default.scheduled,'function');
});

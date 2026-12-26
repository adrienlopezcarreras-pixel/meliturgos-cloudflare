import test from 'node:test';
import assert from 'node:assert/strict';
import { describeJob, jobPipeline } from '../src/evolution/autonomy-activity.js';

const sha = 'a'.repeat(40);
const base = { id: 'legacy-job', status: 'WAITING_TEACHER', result_json: {} };

test('historical activity does not advertise an active Council or automatic Teacher approval', () => {
  for (const status of ['PLANNING','WAITING_TEACHER','COUNCIL_COMPLETE']) {
    const view = describeJob({ ...base, status });
    assert.match(view.status_text, /historique/i);
    assert.doesNotMatch(view.status_text, /MAX la donne automatiquement|conseil de modèles/i);
  }
  assert.doesNotMatch(describeJob({ ...base, status:'COMPLETED' }).status_text, /Council/);
});

test('verification pipeline projects only genuine historical Council verdicts, never a new pending vote', () => {
  const job = { ...base, status:'COMPLETED', result_json: {
    teacher_bridge:{status:'ANSWERED',request:{request_id:'r'},review:{request_id:'r',verdict:'APPROVE_PLAN',development_allowed:true}},
    implementation_proposal:{status:'VERIFY_EXISTING',decision:'VERIFY_EXISTING',candidate_sha:sha},
    verify_existing:{status:'VERIFIED',candidate_sha:sha,ci_run_id:7,live_checks:[{ok:true}]},
    autonomy_completion:{status:'VERIFIED',request_id:'r',candidate_sha:sha,ci:{verified:true,workflow:'full-candidate-ci',head_sha:sha,conclusion:'success',run_id:7}}
  }};
  assert.equal(jobPipeline(job).some(step=>step.key==='council'), false, 'no invented Council receipt from unrelated verification');
  for (const decision of ['APPROVED','REJECTED']) {
    const withReceipt = {...job,result_json:{...job.result_json,council_review:{mode:'VERIFY_EXISTING',decision,head:sha}}};
    const before = JSON.stringify(withReceipt);
    const step = jobPipeline(withReceipt).find(item=>item.key==='council');
    assert.match(step.label,/historique/i);
    assert.equal(step.state,decision==='APPROVED'?'done':'blocked');
    assert.equal(JSON.stringify(withReceipt),before,'historical receipt remains unchanged');
  }
});

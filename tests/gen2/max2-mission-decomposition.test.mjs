import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMax2MissionDecomposition, createMax2DecompositionMessages, decodeMax2DecompositionProposal, assessMax2MissionComplexity, proposeMax2MissionDecomposition, inspectMax2DecompositionReceipt } from '../../src/evolution/max2-mission-decomposition.js';

const task = (id, depends_on = []) => ({ id, depends_on, goal: 'Implement '+id, acceptance: 'Verify '+id });
test('accepts a bounded decomposition without mutating its input', () => {
  const input = [task('a'), task('b', ['a'])];
  const before = structuredClone(input);
  const nodes = validateMax2MissionDecomposition(input);
  assert.deepEqual(input, before);
  assert.deepEqual(nodes.map(n => n.depends_on), [[], ['a']]);
  assert.ok(nodes.every(n => n.kind === 'TASK'));
  assert.notEqual(nodes[1].depends_on, input[1].depends_on);
});
test('rejects duplicate IDs, unknown dependencies, self dependencies and cycles', () => {
  for (const [tasks, code] of [
    [[task('a'), task('a')], 'WORK_DAG_NODE_ID_INVALID'],
    [[task('a'), task('b', ['missing'])], 'WORK_DAG_DEPENDENCY_INVALID'],
    [[task('a', ['a']), task('b')], 'WORK_DAG_DEPENDENCY_INVALID'],
    [[task('a', ['b']), task('b', ['a'])], 'WORK_DAG_CYCLE'],
  ]) assert.throws(() => validateMax2MissionDecomposition(tasks), { code });
});
test('rejects malformed, oversized and unverifiable proposals', () => {
  for (const tasks of [
    null, [], [task('a')], Array.from({length:17}, (_,i) => task('n'+i)),
    [task('a'), {...task('b'), acceptance:' '}],
    [task('a'), {...task('b'), goal:'x'.repeat(1001)}],
    [task('a'), task('b', ['a','a'])],
    [task('a'), {...task('b'), depends_on:'a'}],
    [task('a'), task('bad id')],
  ]) assert.throws(() => validateMax2MissionDecomposition(tasks), { code:'MAX2_DECOMPOSITION_INVALID' });
});

test('complexity uses distinct structural signals rather than prose length', () => {
  assert.equal(assessMax2MissionComplexity({paths:['a','a','b']}).decompositionRecommended,false);
  assert.deepEqual(assessMax2MissionComplexity({paths:['a','b','c'],objectives:['x','y']}).reasons,
    ['MULTI_FILE_SCOPE','MULTIPLE_OBJECTIVES']);
  assert.throws(() => assessMax2MissionComplexity({paths:'a'}), {code:'MAX2_COMPLEXITY_INPUT_INVALID'});
});
test('explicit objectives produce a deterministic sequential proposal', () => {
  const input = [{goal:'A',acceptance:'Check A',paths:['src/a.js','tests/a.test.mjs']},{goal:'B',acceptance:'Check B',paths:['src/b.js','tests/b.test.mjs']}];
  const result = proposeMax2MissionDecomposition(input);
  assert.deepEqual(result.map(n=>[n.id,n.depends_on]), [['mission-1',[]],['mission-2',['mission-1']]]);
  assert.deepEqual(result[0].paths,['src/a.js','tests/a.test.mjs']);
  assert.throws(()=>proposeMax2MissionDecomposition([input[0],input[0]]), {code:'MAX2_DECOMPOSITION_OBJECTIVES_INVALID'});
});

test('C15 preserves scoped paths through review and plan digest', async () => {
  const tasks=[{...task('a'),paths:['src/a.js','tests/a.test.mjs']},{...task('b',['a']),paths:['src/b.js','tests/b.test.mjs']}];
  const dag=await signWorkDagCheckpoint(createMax2MissionDecompositionDag({
    id:'dag-scoped',jobId:'job-scoped',goal:'Implement A and B',
    candidateBranch:'candidate/mel-clean-autonomy',candidateSha:'a'.repeat(40),tasks,
  }));
  const request=await createMax2DecompositionReviewRequest(dag);
  assert.deepEqual(request.tasks[0].paths,tasks[0].paths);
  const digest=await max2DecompositionPlanDigest(dag);
  assert.match(digest,/^[a-f0-9]{64}$/);
  const edited=structuredClone(dag);
  edited.nodes[0].payload.paths=['src/other.js'];
  const changed=await signWorkDagCheckpoint(edited);
  assert.notEqual(await max2DecompositionPlanDigest(changed),digest);
});
test('local decomposition prompt keeps mission data separate', () => {
  const goal = 'Implement A and B';
  const messages = createMax2DecompositionMessages(goal);
  assert.deepEqual(messages.map(m=>m.role), ['system','user']);
  assert.equal(messages[1].content,goal);
  assert.throws(()=>createMax2DecompositionMessages(' '), {code:'MAX2_DECOMPOSITION_GOAL_INVALID'});
});
test('decoder rejects non-JSON and unauthorized fields before DAG construction', () => {
  const tasks = [task('a'),task('b',['a'])];
  assert.deepEqual(decodeMax2DecompositionProposal(JSON.stringify(tasks)),validateMax2MissionDecomposition(tasks));
  for (const text of ['not JSON',JSON.stringify({tasks}),JSON.stringify([tasks[0],{...tasks[1],grant:true}])])
    assert.throws(()=>decodeMax2DecompositionProposal(text), {code:'MAX2_DECOMPOSITION_RESPONSE_INVALID'});
});

test('local receipt admission binds mission, candidate and exact prompt without dispatch authority', async () => {
  const goal = 'Implement A and B';
  const candidateSha = 'a'.repeat(40);
  const receipt = {receiptId:'receipt-1',resultDigest:'b'.repeat(64),text:JSON.stringify([task('a'),task('b',['a'])])};
  const options = {jobId:'job-1',candidateSha,goal,receipt,fence:async()=>true};
  const result = await inspectMax2DecompositionReceipt({...options,verifyReceipt:async input=>{
    assert.equal(input.jobId,'job-1');
    assert.equal(input.candidateSha,candidateSha);
    assert.equal(input.executionPolicy,'LOCAL_ONLY');
    assert.deepEqual(input.messages,createMax2DecompositionMessages(goal));
    assert.deepEqual(input.receipt,receipt);
    return true;
  }});
  assert.equal(result.executionAuthorized,false);
  assert.equal(result.tasks.length,2);
  await assert.rejects(inspectMax2DecompositionReceipt({...options,verifyReceipt:async()=>false}),
    {code:'MAX2_DECOMPOSITION_EVIDENCE_REJECTED'});
  let calls=0;
  await assert.rejects(inspectMax2DecompositionReceipt({...options,fence:async()=>++calls===1,verifyReceipt:async()=>true}),
    {code:'MAX2_DECOMPOSITION_EVIDENCE_REJECTED'});
});

import { createMax2MissionDecompositionDag, max2DecompositionPlanDigest,
  createMax2DecompositionReviewRequest, verifyMax2DecompositionReview } from '../../src/evolution/max2-mission-decomposition.js';
import { signWorkDagCheckpoint } from '../../src/work/work-dag.js';

test('semantic approval survives checkpoint transitions but not plan edits', async () => {
  const initial = await signWorkDagCheckpoint(createMax2MissionDecompositionDag({
    id:'dag-1',jobId:'job-1',goal:'Implement A and B',candidateBranch:'candidate/mel-clean-autonomy',
    candidateSha:'a'.repeat(40),tasks:[task('a'),task('b',['a'])],
  }));
  const request = await createMax2DecompositionReviewRequest(initial);
  const review = {schema:'mel.max2.decomposition-review-answer/v2',jobId:request.jobId,
    candidateSha:request.candidateSha,dagId:request.dagId,planDigest:request.planDigest,
    verdict:'APPROVE_DECOMPOSITION',receiptId:'teacher-1',resultDigest:'b'.repeat(64),
    passedChecks:request.requiredChecks};
  const progressed = structuredClone(initial);
  progressed.nodes[0].status='COMPLETED';
  progressed.nodes[0].attempts=1;
  progressed.nodes[0].result={receiptId:'execution-1',resultDigest:'c'.repeat(64)};
  const checkpoint = await signWorkDagCheckpoint(progressed);
  assert.notEqual(checkpoint.integrity_sha256,initial.integrity_sha256);
  assert.equal(await max2DecompositionPlanDigest(checkpoint),request.planDigest);
  const options = {review,fence:async()=>true,verifyTeacherReview:async()=>true};
  assert.equal((await verifyMax2DecompositionReview({...options,dag:checkpoint})).planDigest,request.planDigest);
  const edited = structuredClone(checkpoint);
  edited.nodes[1].payload.acceptance='Different acceptance';
  const changed = await signWorkDagCheckpoint(edited);
  assert.notEqual(await max2DecompositionPlanDigest(changed),request.planDigest);
  await assert.rejects(verifyMax2DecompositionReview({...options,dag:changed}),{code:'MAX2_DECOMPOSITION_REVIEW_REJECTED'});
  await assert.rejects(verifyMax2DecompositionReview({...options,dag:checkpoint,verifyTeacherReview:async()=>false}),
    {code:'MAX2_DECOMPOSITION_REVIEW_UNVERIFIED'});
});

import { createMax2DecompositionTeacherMessages } from '../../src/evolution/max2-mission-decomposition.js';

test('Teacher transport prompt binds immutable plan digest', async () => {
  const dag = await signWorkDagCheckpoint(createMax2MissionDecompositionDag({
    id:'dag-1',jobId:'job-1',goal:'Implement A and B',candidateBranch:'candidate/mel-clean-autonomy',
    candidateSha:'a'.repeat(40),tasks:[task('a'),task('b',['a'])],
  }));
  const {request,messages} = await createMax2DecompositionTeacherMessages(dag);
  assert.equal(messages[1].role,'user');
  assert.equal(JSON.parse(messages[1].content).planDigest,request.planDigest);
  assert.equal(request.planDigest,await max2DecompositionPlanDigest(dag));
});

test('Teacher approval cannot change during asynchronous authority check', async () => {
  const dag = await signWorkDagCheckpoint(createMax2MissionDecompositionDag({
    id:'dag-1',jobId:'job-1',goal:'Implement A and B',candidateBranch:'candidate/mel-clean-autonomy',
    candidateSha:'a'.repeat(40),tasks:[task('a'),task('b',['a'])],
  }));
  const request = await createMax2DecompositionReviewRequest(dag);
  const review = {schema:'mel.max2.decomposition-review-answer/v2',jobId:request.jobId,
    candidateSha:request.candidateSha,dagId:request.dagId,planDigest:request.planDigest,
    verdict:'REJECT_DECOMPOSITION',receiptId:'teacher-1',resultDigest:'b'.repeat(64),
    passedChecks:request.requiredChecks};
  let verified = false;
  await assert.rejects(verifyMax2DecompositionReview({dag,review,
    fence:async()=>{review.verdict='APPROVE_DECOMPOSITION';return true;},
    verifyTeacherReview:async()=>{verified=true;return true;}}),
    {code:'MAX2_DECOMPOSITION_REVIEW_REJECTED'});
  assert.equal(verified,false);
});

import { inspectMax2DecompositionTeacherReceipt } from '../../src/evolution/max2-mission-decomposition.js';
test('Teacher receipt cannot change during asynchronous authority check', async () => {
  const dag = await signWorkDagCheckpoint(createMax2MissionDecompositionDag({
    id:'dag-1',jobId:'job-1',goal:'Implement A and B',candidateBranch:'candidate/mel-clean-autonomy',
    candidateSha:'a'.repeat(40),tasks:[task('a'),task('b',['a'])],
  }));
  const receipt = {text:'REJECT_DECOMPOSITION',receiptId:'teacher-1',resultDigest:'b'.repeat(64)};
  const result = await inspectMax2DecompositionTeacherReceipt({dag,receipt,
    fence:async()=>{receipt.text='APPROVE_DECOMPOSITION';return true;},
    verifyReceipt:async input=>{assert.equal(input.receipt.text,'REJECT_DECOMPOSITION');return true;}});
  assert.equal(result.verdict,'REJECT_DECOMPOSITION');
  assert.deepEqual(result.passedChecks,[]);
});


import { advanceMax2DecompositionTask } from '../../src/evolution/max2-mission-decomposition.js';

test('subtask tick reserves once, reconciles after interruption and advances dependencies', async () => {
  const jobId = 'job-execution';
  const candidateSha = 'a'.repeat(40);
  const goal = 'Implement A and B';
  const candidateBranch = 'candidate/mel-clean-autonomy';
  const dag = await signWorkDagCheckpoint(createMax2MissionDecompositionDag({
    id:'dag-execution', jobId, goal, candidateBranch, candidateSha, tasks:[task('a'),task('b',['a'])],
  }));
  const request = await createMax2DecompositionReviewRequest(dag);
  const review = {schema:'mel.max2.decomposition-review-answer/v2',jobId,candidateSha,
    dagId:dag.id,planDigest:request.planDigest,verdict:'APPROVE_DECOMPOSITION',
    receiptId:'teacher-1',resultDigest:'b'.repeat(64),passedChecks:request.requiredChecks};
  let row = {id:jobId,status:'TEACHER_APPROVED',goal,candidate_branch:candidateBranch,result_json:{
    teacher_bridge:{request:{candidate:{sha:candidateSha}}},
    max2_mission_decomposition:dag,
    max2_decomposition_review:{schema:'mel.max2.decomposition-approval/v2',planDigest:request.planDigest,
      receiptId:review.receiptId,resultDigest:review.resultDigest,review},
  }};
  const repository = {
    get:async()=>structuredClone(row),
    update:async(id,patch,{expected})=>{
      assert.equal(id,jobId);
      assert.deepEqual(expected,row);
      row={...row,...structuredClone(patch)};
      return structuredClone(row);
    },
  };
  const dispatched=[], observed=[];
  const evidence = node => ({receiptId:'receipt-'+node.id,resultDigest:'c'.repeat(64)});
  const options = {repository,jobId,candidateSha,fence:async()=>true,verifyTeacherReview:async()=>true,
    dispatch:async({node})=>{dispatched.push(node.id);if(node.id==='a')throw Error('interrupted');return evidence(node);},
    observe:async({node})=>{observed.push(node.id);return evidence(node);},
    verifyEvidence:async({node,evidence:proof})=>proof.receiptId==='receipt-'+node.id};
  await assert.rejects(advanceMax2DecompositionTask(options),/interrupted/);
  assert.equal(row.result_json.max2_mission_decomposition.nodes[0].status,'RUNNING');
  assert.equal((await advanceMax2DecompositionTask(options)).code,'MAX2_DECOMPOSITION_NEXT_TASK_PENDING');
  assert.equal((await advanceMax2DecompositionTask(options)).code,'MAX2_DECOMPOSITION_GLOBAL_VALIDATION_REQUIRED');
  assert.equal((await advanceMax2DecompositionTask(options)).code,'MAX2_DECOMPOSITION_GLOBAL_VALIDATION_REQUIRED');
  assert.deepEqual(dispatched,['a','b']);
  assert.deepEqual(observed,['a']);
  assert.equal(row.result_json.max2_mission_decomposition.status,'COMPLETED');
  const { validateMax2DecompositionCompletion } = await import('../../src/evolution/max2-mission-decomposition.js');
  const binding = {repository,jobId,candidateSha,fence:async()=>true};
  assert.equal((await validateMax2DecompositionCompletion(binding)).code,'MAX2_DECOMPOSITION_GLOBAL_VERIFIER_REQUIRED');
  assert.equal((await validateMax2DecompositionCompletion({...binding,verifyGlobalEvidence:async()=>false})).code,
    'MAX2_DECOMPOSITION_GLOBAL_UNVERIFIED');
  const verified = await validateMax2DecompositionCompletion({...binding,verifyGlobalEvidence:async proof=>{
    assert.equal(proof.planDigest,request.planDigest);
    assert.deepEqual(proof.receipts.map(r=>r.receiptId),['receipt-a','receipt-b']);
    assert.equal(proof.checkpointDigest,row.result_json.max2_mission_decomposition.integrity_sha256);
    return true;
  }});
  assert.equal(verified.kind,'MAX2_DECOMPOSITION_GLOBAL_VERIFIED');
  assert.equal(verified.releaseAuthorized,false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {inspectIndependentTeacherCandidate} from '../src/teachers/independent-review-inspection.js';
import {qualifyIndependentTeacher} from '../src/teachers/independent-teacher-qualification.js';

const sha='a'.repeat(40), repository='fixture/teacher-review', branch='candidate/isolated';
const paths=['src/first.js','src/second.js'];
const source='export const value = 42;\n';
const blob=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0').update(source).digest('hex');
function setup(mode){
  const controller=new AbortController(), reason=Object.assign(new Error('OWNER_STOP'),{code:'OWNER_STOP'}), calls=[];
  const env={MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch,
    MEL_INDEPENDENT_TEACHER_SERVICE:{fetch(){assert.fail('Teacher must not dispatch after STOP');}}};
  const params={env,job:{candidate_branch:branch},candidate:{repository,branch,sha},
    requested:{status:'COMPLETE',evidence:paths.map(path=>({path}))},signal:controller.signal,
    fetchImpl:async(url,init)=>{
      const u=new URL(url); calls.push({url,signal:init.signal});
      if(mode==='head'&&calls.length===1)controller.abort(reason);
      if(u.pathname.includes('/git/ref/heads/'))return Response.json({object:{sha}});
      if(mode==='read-reject'&&calls.length===2){
        controller.abort(reason);
        throw reason;
      }
      if(mode==='read-resolve'&&calls.length===2)controller.abort(reason);
      return Response.json({type:'file',path:u.pathname.split('/contents/')[1],sha:blob,size:Buffer.byteLength(source),encoding:'base64',content:Buffer.from(source).toString('base64')});
    }};
  return {params,controller,reason,calls};
}
for(const mode of ['head','read-reject','read-resolve']){
  test('STOP during '+mode+' forbids subsequent Git requests and Teacher dispatch',async()=>{
    const f=setup(mode);
    await assert.rejects(qualifyIndependentTeacher(f.params),e=>e===f.reason);
    assert.equal(f.calls.length,mode==='head'?1:2);
    assert.ok(f.calls.at(-1).signal.aborted);
    assert.equal(f.calls.at(-1).signal.reason,f.reason);
  });
}
test('already stopped direct inspection performs no remote read',async()=>{
  const f=setup('none');f.controller.abort(f.reason);
  await assert.rejects(inspectIndependentTeacherCandidate(f.params),e=>e===f.reason);
  assert.equal(f.calls.length,0);
});
test('nonstopped inspection still verifies both exact Git blobs and both head observations',async()=>{
  const f=setup('none');const result=await inspectIndependentTeacherCandidate(f.params);
  assert.equal(result.inspection.status,'COMPLETE');
  assert.equal(f.calls.length,4);
  assert.deepEqual(result.inspection.evidence.map(e=>e.sha),[blob,blob]);
});

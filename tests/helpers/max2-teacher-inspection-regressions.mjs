import test from 'node:test';
import assert from 'node:assert/strict';
import {hasValidMax2InspectionCoverage} from '../../src/evolution/max2-inspection-evidence.js';
import {hasUsableMax2TeacherInspection,buildLocalTeacherMessages} from '../../src/evolution/max2-local-teacher-review.js';

export function registerTeacherInspectionRegressions({fixture,waiting,sha,candidate}){
test('impossible terminal Teacher timestamps cannot archive or authorize a replacement',async()=>{
 for(const fault of ['future-finish','zero-created']){
  await fixture(async f=>{
   assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
   const j=await f.canonical.get(f.job.id);
   const record=j.result_json.max2_local_teacher_retry_archive[0].receipt;
   if(fault==='future-finish'){
    await f.db.prepare('UPDATE computer_commands SET finished_at=? WHERE id=?').bind(Date.now()+60000,record.commandId).run();
   }else{
    await f.db.prepare('UPDATE computer_commands SET created_at=0 WHERE id=?').bind(record.commandId).run();
   }
   await f.canonical.update(j.id,{result_json:{...j.result_json,max2_local_teacher_receipts:[record],max2_local_teacher_retry_archive:[]}},{expected:j});
   for(let i=0;i<2;i++){
    const result=await f.run();
    assert.equal(result.code,'MAX2_LOCAL_TEACHER_RESULT_UNVERIFIED');
    assert.equal(result.advanced,false);
    assert.equal(result.releaseAuthorized,false);
   }
   const saved=await f.canonical.get(j.id);
   assert.equal(saved.status,'WAITING_TEACHER');
   assert.deepEqual(saved.result_json.max2_local_teacher_receipts,[record]);
   assert.deepEqual(saved.result_json.max2_local_teacher_retry_archive,[]);
   assert.equal(f.dispatches(),1);
  },{terminalStatus:'FAILED'});
 }
});


test('Teacher accepts only complete bounded segmented inspection evidence',()=>{
 const j=waiting(),i=j.result_json.teacher_bridge.request.inspection;
 const e=i.evidence[0];
 Object.assign(e,{read_mode:'segmented',start_line:1,end_line:401,total_lines:401,bytes:200900});
 assert.equal(hasUsableMax2TeacherInspection(i,'owner/repo',candidate,'src/test.js'),true);
 assert.ok(buildLocalTeacherMessages(j));
 for(const patch of [
  {start_line:2},{end_line:400},{total_lines:402},{total_lines:4001,end_line:4001},
  {total_lines:0,end_line:0},{bytes:1000001},{read_mode:'unknown'},
  {total_lines:'401'},{partial:true},{partial:null},{partial:0},{partial:'false'},
  {bytes:0},{bytes:200900.5},{bytes:'200900'},{branch:sha},{repository:'other/repo'}
 ]){
  const bad=structuredClone(j),inspection=bad.result_json.teacher_bridge.request.inspection;
  Object.assign(inspection.evidence[0],patch);
  assert.equal(hasUsableMax2TeacherInspection(inspection,'owner/repo',candidate,'src/test.js'),false);
  assert.equal(buildLocalTeacherMessages(bad),null);
 }
});


test('shared inspection coverage preserves legacy evidence and exact segment bounds',()=>{
 const valid={read_mode:'segmented',start_line:1,end_line:4000,total_lines:4000,bytes:1000000};
 assert.equal(hasValidMax2InspectionCoverage(valid),true);
 assert.equal(hasValidMax2InspectionCoverage({...valid,partial:false}),true);
 assert.equal(hasValidMax2InspectionCoverage({bytes:1}),true);
 for(const invalid of [null,undefined,{}, {bytes:0},{bytes:-1},{bytes:1.5},{bytes:'1'},
  {...valid,bytes:1000001},{...valid,total_lines:4001,end_line:4001},
  {...valid,start_line:2},{...valid,end_line:3999},{...valid,read_mode:null},
  {...valid,partial:true},{...valid,partial:null},{...valid,partial:0},{...valid,partial:'false'},{...valid,read_mode:undefined},{bytes:100,partial:true},
  {bytes:100,start_line:1},{bytes:100,end_line:1},{bytes:100,total_lines:1}]){
  assert.equal(hasValidMax2InspectionCoverage(invalid),false);
 }
});

}

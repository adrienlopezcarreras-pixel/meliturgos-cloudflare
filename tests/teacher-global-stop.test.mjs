import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {readTeacherGlobalStop} from '../src/evolution/teacher-global-stop.js';
import {createTeacherPreviewAuthority} from '../src/teachers/teacher-preview-authority.js';

const start=1_800_000_000_000;
const normal={paused:false,max_autonomy:false,source:'owner-ui-resume',owner_control_version:1,updated_at:start};
function fixture(t) {
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,status TEXT,last_seen INTEGER,metadata_json TEXT)');
  let reads=0;
  const wrapper={withSession(mode){assert.equal(mode,'first-primary');reads++;return {prepare(sql){
    assert.equal(sql,'SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?');
    return {bind(id){assert.equal(id,'mel-autonomy-control');return {async first(){return db.prepare(sql).get(id)??null;}};}};
  }};}};
  const put=(metadata=normal,status='RUNNING',seen=start)=>db.prepare("INSERT OR REPLACE INTO dev_bridge_state VALUES('mel-autonomy-control',?,?,?)").run(status,seen,typeof metadata==='string'?metadata:JSON.stringify(metadata));
  return {db,wrapper,put,reads:()=>reads};
}
test('missing, malformed or unavailable canonical state denies; no migration or mutation',async t=>{
  const f=fixture(t);
  for(const metadata of [null,'{invalid',{}, {...normal,paused:'false'}, {...normal,owner_control_version:0}, {...normal,owner_stopped:'yes'}]){
    if(metadata!==null)f.put(metadata);
    assert.deepEqual(await readTeacherGlobalStop(f.wrapper),{schema:'mel.teacher.global-stop/v1',allowed:false});
  }
  assert.equal((await readTeacherGlobalStop({prepare(){throw new Error('must never use replica fallback');}})).allowed,false);
  assert.equal((await readTeacherGlobalStop({withSession(){throw new Error('unavailable');}})).allowed,false);
});
test('canonical pause, legacy owner stop, repair and reauthorization all deny',async t=>{
  const f=fixture(t);
  for(const [metadata,status] of [[normal,'PAUSED'],[{...normal,paused:true},'RUNNING'],[{...normal,owner_stopped:true},'RUNNING'],[{...normal,source:'owner-ui',max_autonomy:false},'RUNNING'],[{...normal,reason:'owner-stop'},'RUNNING'],[{...normal,repair:{}},'RUNNING'],[{...normal,repair_invalid:true},'RUNNING'],[{...normal,max2_release_reauthorization_required:true},'RUNNING'],[normal,'UNKNOWN']]){
    f.put(metadata,status);assert.equal((await readTeacherGlobalStop(f.wrapper)).allowed,false);
  }
});
test('only minimal state projection; exact canonical row change changes revision',async t=>{
  const f=fixture(t);f.put({...normal,private_owner_note:'not returned'});
  const before=await readTeacherGlobalStop(f.wrapper);
  assert.deepEqual(Object.keys(before).sort(),['allowed','owner_control_version','revision','schema']);
  assert.equal(before.allowed,true);assert.match(before.revision,/^[a-f0-9]{64}$/);
  const old=f.db.prepare('SELECT * FROM dev_bridge_state').get();
  assert.deepEqual(await readTeacherGlobalStop(f.wrapper),before);assert.deepEqual(f.db.prepare('SELECT * FROM dev_bridge_state').get(),old);
  f.put({...normal,private_owner_note:'changed'});
  assert.notEqual((await readTeacherGlobalStop(f.wrapper)).revision,before.revision);assert.equal(f.reads(),3);
});
test('end-to-end canonical DB STOP and rearm invalidate a separate persistent Preview authorization',async t=>{
  const f=fixture(t);f.put();const grant=await readTeacherGlobalStop(f.wrapper);
  const preview=new DatabaseSync(':memory:');t.after(()=>preview.close());
  preview.exec(readFileSync(new URL('../scripts/sql/teacher-preview-authority.sql',import.meta.url),'utf8'));
  const repository='fixture/review',branch='candidate/teacher-preview-exact',target_sha='1'.repeat(40),
    request_id='request-1',request_sha256='2'.repeat(64),identity={repository,branch,target_sha,request_id,request_sha256};
  const add=owner=>preview.prepare("INSERT INTO teacher_preview_authority_event(state,repository,branch,target_sha,request_id,request_sha256,admitted_at,expires_at,owner_control_version,owner_control_revision) VALUES('ACTIVE',?,?,?,?,?,?,?,?,?)")
    .run(repository,branch,target_sha,request_id,request_sha256,start,start+60_000,owner.owner_control_version,owner.revision);
  add(grant);
  const authority=createTeacherPreviewAuthority({now:()=>start+10,env:{MEL_TEACHER_AUTHORITY_ENABLED:'true',MEL_TEACHER_AUTHORITY_REPOSITORY:repository,MEL_TEACHER_AUTHORITY_BRANCH:branch,MEL_TEACHER_AUTHORITY_TARGET_SHA:target_sha,
    MEL_TEACHER_AUTHORITY_GLOBAL_STOP:{readTeacherStop:()=>readTeacherGlobalStop(f.wrapper)},
    MEL_TEACHER_AUTHORITY_DB:{withSession(mode){assert.equal(mode,'first-primary');return {prepare(sql){return {async first(){return preview.prepare(sql).get()??null;}};}};}}}});
  assert.equal(await authority.getTeacherEpoch(),'teacher_preview_1');
  f.put({...normal,paused:true,owner_stopped:true,owner_control_version:2,updated_at:start+1},'PAUSED',start+1);
  assert.equal(await authority.getTeacherEpoch(),null);
  assert.equal(await authority.authorizeTeacherPrivate({phase:'complete',identity}),false);
  f.put({...normal,owner_control_version:3,updated_at:start+2},'RUNNING',start+2);
  assert.equal(await authority.getTeacherEpoch(),null);
  add(await readTeacherGlobalStop(f.wrapper));
  assert.equal(await authority.getTeacherEpoch(),'teacher_preview_2');
});

for(const change of ['STOP','revision','Preview STOP'])test(change+' while the isolated D1 read is pending denies this very check',async t=>{
  const f=fixture(t);
  const preview=new DatabaseSync(':memory:');t.after(()=>preview.close());
  preview.exec(readFileSync(new URL('../scripts/sql/teacher-preview-authority.sql',import.meta.url),'utf8'));
  const repository='fixture/review',branch='candidate/teacher-preview-exact',target_sha='1'.repeat(40),
    identity={repository,branch,target_sha,request_id:'request-race',request_sha256:'2'.repeat(64)};
  let duringRead;
  const env={MEL_TEACHER_AUTHORITY_ENABLED:'true',MEL_TEACHER_AUTHORITY_REPOSITORY:repository,
    MEL_TEACHER_AUTHORITY_BRANCH:branch,MEL_TEACHER_AUTHORITY_TARGET_SHA:target_sha,
    MEL_TEACHER_AUTHORITY_GLOBAL_STOP:{readTeacherStop:()=>readTeacherGlobalStop(f.wrapper)},
    MEL_TEACHER_AUTHORITY_DB:{withSession(mode){assert.equal(mode,'first-primary');return {prepare(sql){return {async first(){
      const row=preview.prepare(sql).get()??null;
      if(duringRead){const action=duringRead;duringRead=null;await action();}
      return row;
    }};}};}}};
  const authority=createTeacherPreviewAuthority({env,now:()=>start+10});
  const admit=async version=>{
    f.put({...normal,owner_control_version:version},'RUNNING',start+version);
    const grant=await readTeacherGlobalStop(f.wrapper);
    preview.prepare("INSERT INTO teacher_preview_authority_event(state,repository,branch,target_sha,request_id,request_sha256,admitted_at,expires_at,owner_control_version,owner_control_revision) VALUES('ACTIVE',?,?,?,?,?,?,?,?,?)")
      .run(repository,branch,target_sha,identity.request_id,identity.request_sha256,start,start+60_000,grant.owner_control_version,grant.revision);
  };
  await admit(1);
  assert.equal(await authority.getTeacherEpoch(),'teacher_preview_1');
  if(change==='STOP')duringRead=()=>f.put({...normal,paused:true,owner_stopped:true,owner_control_version:2},'PAUSED',start+2);
  if(change==='revision')duringRead=()=>f.put({...normal,owner_control_version:2},'RUNNING',start+2);
  if(change==='Preview STOP')duringRead=()=>preview.prepare("INSERT INTO teacher_preview_authority_event(state,admitted_at) VALUES('STOPPED',?)").run(start+2);
  assert.equal(await authority.authorizeTeacherPrivate({phase:'complete',identity}),false,change);
});

for(const change of ['expiry','owner unavailable','Preview unavailable'])test(change+' during the final fresh check refuses admission',async t=>{
  const f=fixture(t);f.put();const grant=await readTeacherGlobalStop(f.wrapper);
  const preview=new DatabaseSync(':memory:');t.after(()=>preview.close());
  preview.exec(readFileSync(new URL('../scripts/sql/teacher-preview-authority.sql',import.meta.url),'utf8'));
  const repository='fixture/review',branch='candidate/teacher-preview-exact',target_sha='1'.repeat(40),
    identity={repository,branch,target_sha,request_id:'request-race',request_sha256:'2'.repeat(64)};
  preview.prepare("INSERT INTO teacher_preview_authority_event(state,repository,branch,target_sha,request_id,request_sha256,admitted_at,expires_at,owner_control_version,owner_control_revision) VALUES('ACTIVE',?,?,?,?,?,?,?,?,?)")
    .run(repository,branch,target_sha,identity.request_id,identity.request_sha256,start,start+60_000,grant.owner_control_version,grant.revision);
  let ownerReads=0,previewReads=0,clock=start+10;
  const env={MEL_TEACHER_AUTHORITY_ENABLED:'true',MEL_TEACHER_AUTHORITY_REPOSITORY:repository,
    MEL_TEACHER_AUTHORITY_BRANCH:branch,MEL_TEACHER_AUTHORITY_TARGET_SHA:target_sha,
    MEL_TEACHER_AUTHORITY_GLOBAL_STOP:{async readTeacherStop(){
      if(++ownerReads===2){
        if(change==='expiry')clock=start+60_000;
        if(change==='owner unavailable')throw new Error('unavailable');
      }
      return readTeacherGlobalStop(f.wrapper);
    }},
    MEL_TEACHER_AUTHORITY_DB:{withSession(mode){assert.equal(mode,'first-primary');return {prepare(sql){return {async first(){
      if(++previewReads===2&&change==='Preview unavailable')throw new Error('unavailable');
      return preview.prepare(sql).get()??null;
    }};}};}}};
  const authority=createTeacherPreviewAuthority({env,now:()=>clock});
  assert.equal(await authority.getTeacherEpoch(),null,change);
});

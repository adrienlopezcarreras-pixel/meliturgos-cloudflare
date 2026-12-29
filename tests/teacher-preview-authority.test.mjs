import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTeacherPreviewAuthority } from '../src/teachers/teacher-preview-authority.js';

const schema=readFileSync(new URL('../scripts/sql/teacher-preview-authority.sql',import.meta.url),'utf8');
const repository='fixture/review',branch='candidate/teacher-preview-exact',target_sha='a'.repeat(40),
  request_id='request-1',request_sha256='b'.repeat(64),start=1_800_000_000_000;
const identity={repository,branch,target_sha,request_id,request_sha256};

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'teacher-authority-')),file=join(dir,'authority.sqlite');
  const writer=new DatabaseSync(file);writer.exec(schema);
  const readers=[];t.after(()=>{for(const r of readers)r.close();writer.close();rmSync(dir,{recursive:true,force:true});});
  let now=start,primaryCalls=0,broken=false,ownerAllowed=true,ownerVersion=1,ownerRevision='e'.repeat(64);
  const make=()=>{
    const reader=new DatabaseSync(file);readers.push(reader);
    const db={withSession(mode){assert.equal(mode,'first-primary');primaryCalls++;
      if(broken)throw new Error('D1_UNAVAILABLE');
      return {prepare(sql){return {async first(){return reader.prepare(sql).get()??null;}};}};
    }};
    const env={MEL_TEACHER_AUTHORITY_ENABLED:'true',MEL_TEACHER_AUTHORITY_DB:db,
      MEL_TEACHER_AUTHORITY_REPOSITORY:repository,MEL_TEACHER_AUTHORITY_BRANCH:branch,MEL_TEACHER_AUTHORITY_TARGET_SHA:target_sha,MEL_TEACHER_AUTHORITY_GLOBAL_STOP:{async readTeacherStop(){return {schema:'mel.teacher.global-stop/v1',allowed:ownerAllowed,owner_control_version:ownerVersion,revision:ownerRevision};}}};
    return {env,authority:createTeacherPreviewAuthority({env,now:()=>now})};
  };
  const append=(o={})=>{const r={...identity,admitted_at:now,expires_at:now+60_000,owner_control_version:ownerVersion,owner_control_revision:ownerRevision,...o};
    return writer.prepare("INSERT INTO teacher_preview_authority_event(state,repository,branch,target_sha,request_id,request_sha256,admitted_at,expires_at,owner_control_version,owner_control_revision) VALUES('ACTIVE',?,?,?,?,?,?,?,?,?)")
      .run(r.repository,r.branch,r.target_sha,r.request_id,r.request_sha256,r.admitted_at,r.expires_at,r.owner_control_version,r.owner_control_revision);};
  const stop=()=>writer.prepare("INSERT INTO teacher_preview_authority_event(state,admitted_at) VALUES('STOPPED',?)").run(now);
  return {...make(),make,writer,append,stop,setNow:v=>{now=v;},primaryCalls:()=>primaryCalls,break:()=>{broken=true;},globalStop:()=>{ownerAllowed=false;},globalRearm:()=>{ownerAllowed=true;ownerVersion++;ownerRevision='f'.repeat(64);}};
}
const auth=(a,phase='dispatch',id=identity)=>a.authorizeTeacherPrivate({phase,identity:id});

test('empty database and missing/disabled binding are fail-closed',async t=>{
  const f=fixture(t);
  assert.equal(await f.authority.getTeacherEpoch(),null);
  assert.equal(await auth(f.authority),false);
  f.append();f.env.MEL_TEACHER_AUTHORITY_ENABLED='false';
  assert.equal(await auth(f.authority),false);
  delete f.env.MEL_TEACHER_AUTHORITY_DB;
  assert.equal(await auth(f.authority),false);
});
test('only the exact request and qualification candidate are admitted',async t=>{
  const f=fixture(t);f.append();
  assert.equal(await f.authority.getTeacherEpoch(),'teacher_preview_1');
  assert.equal(await auth(f.authority,'dispatch',null),true);
  assert.equal(await auth(f.authority,'complete'),true);
  for(const [key,value] of Object.entries({repository:'other/repo',branch:'candidate/teacher-preview-other',target_sha:'c'.repeat(40),request_id:'other',request_sha256:'d'.repeat(64)})){
    assert.equal(await auth(f.authority,'dispatch',{...identity,[key]:value}),false,key);
  }
  assert.equal(await auth(f.authority,'release'),false);
  assert.equal(await auth(f.authority,'sync'),false);
  f.env.MEL_TEACHER_AUTHORITY_BRANCH='main';assert.equal(await f.authority.getTeacherEpoch(),null);
});
test('STOP and explicit rearm observed across distinct DB connections; non-reusable epoch',async t=>{
  const f=fixture(t),peer=f.make();f.append();
  const first=await f.authority.getTeacherEpoch();
  assert.equal(await peer.authority.getTeacherEpoch(),first);
  f.stop();assert.equal(await peer.authority.getTeacherEpoch(),null);
  assert.equal(await auth(f.authority,'complete'),false);
  f.append();assert.equal(await peer.authority.getTeacherEpoch(),'teacher_preview_3');
  assert.notEqual(await f.authority.getTeacherEpoch(),first);
  assert.ok(f.primaryCalls()>=6);
});
test('expired, future or wrong branch event never falls back to older active event',async t=>{
  const f=fixture(t);f.append();f.append({branch:'candidate/teacher-preview-other'});
  assert.equal(await f.authority.getTeacherEpoch(),null);
  f.append({admitted_at:start+100,expires_at:start+1000});assert.equal(await auth(f.authority),false);
  f.append({expires_at:start+1});f.setNow(start+1);assert.equal(await auth(f.authority),false);
});
test('D1 schema prevents event mutation and overlong admission',async t=>{
  const f=fixture(t);f.append();
  assert.throws(()=>f.writer.exec("UPDATE teacher_preview_authority_event SET state='STOPPED'"),/APPEND_ONLY/);
  assert.throws(()=>f.writer.exec('DELETE FROM teacher_preview_authority_event'),/APPEND_ONLY/);
  assert.throws(()=>f.append({expires_at:start+900001}),/CHECK constraint/);
  assert.throws(()=>f.writer.exec("INSERT INTO teacher_preview_authority_event(state,admitted_at,request_id) VALUES('STOPPED',1,'x')"),/CHECK constraint/);
});
test('D1 error, unavailable primary API, mutable trust or malformed row fail closed',async t=>{
  const f=fixture(t);f.append();f.break();assert.equal(await auth(f.authority),false);
  const env={...f.env,MEL_TEACHER_AUTHORITY_DB:{prepare(){throw new Error('must not use fallback');}}};
  assert.equal(await createTeacherPreviewAuthority({env,now:()=>start}).getTeacherEpoch(),null);
  env.MEL_TEACHER_AUTHORITY_DB={withSession(){return {prepare(){return {async first(){env.MEL_TEACHER_AUTHORITY_TARGET_SHA='d'.repeat(40);return {seq:1,state:'ACTIVE',...identity,admitted_at:start,expires_at:start+60_000,owner_control_version:1,owner_control_revision:'e'.repeat(64)};}};}};}};
  assert.equal(await createTeacherPreviewAuthority({env,now:()=>start}).getTeacherEpoch(),null);
});

test('actual global STOP service mandatory; global rearm cannot transfer old grant',async t=>{
  const f=fixture(t),peer=f.make();f.append();
  assert.equal(await auth(f.authority),true);
  f.globalStop();assert.equal(await peer.authority.getTeacherEpoch(),null);
  assert.equal(await auth(f.authority,'complete'),false);
  f.globalRearm();assert.equal(await peer.authority.getTeacherEpoch(),null);
  f.append();assert.equal(await peer.authority.getTeacherEpoch(),'teacher_preview_2');
  delete f.env.MEL_TEACHER_AUTHORITY_GLOBAL_STOP;assert.equal(await auth(f.authority),false);
});

test('append-only authority rejects replacement of STOP and nonmonotone sequence even without recursive triggers',async t=>{
  const f=fixture(t),peer=f.make();
  f.writer.exec('PRAGMA recursive_triggers=OFF');
  f.append();f.stop();
  assert.equal(await peer.authority.getTeacherEpoch(),null);
  const insert=f.writer.prepare("INSERT OR REPLACE INTO teacher_preview_authority_event(seq,state,repository,branch,target_sha,request_id,request_sha256,admitted_at,expires_at,owner_control_version,owner_control_revision) VALUES(?,'ACTIVE',?,?,?,?,?,?,?,?,?)");
  const args=[repository,branch,target_sha,request_id,request_sha256,start,start+60_000,1,'e'.repeat(64)];
  assert.throws(()=>insert.run(2,...args),/TEACHER_AUTHORITY_APPEND_ONLY/);
  assert.throws(()=>insert.run(1,...args),/TEACHER_AUTHORITY_APPEND_ONLY/);
  assert.throws(()=>insert.run(0,...args),/TEACHER_AUTHORITY_APPEND_ONLY/);
  assert.throws(()=>insert.run(-1,...args),/TEACHER_AUTHORITY_APPEND_ONLY/);
  assert.equal(await peer.authority.getTeacherEpoch(),null);
  assert.equal(await auth(peer.authority,'complete'),false);
  assert.deepEqual(f.writer.prepare('SELECT seq,state FROM teacher_preview_authority_event ORDER BY seq').all().map(row=>[row.seq,row.state]),[[1,'ACTIVE'],[2,'STOPPED']]);
  f.append();assert.equal(await peer.authority.getTeacherEpoch(),'teacher_preview_3');
});

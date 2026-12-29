import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {qualifyIndependentTeacher} from '../src/teachers/independent-teacher-qualification.js';
import {dispatchPreparedIndependentTeacherQualification,continueIndependentTeacherQualification} from '../src/teachers/independent-teacher-async-store.js';
import {independentKeyIdentity} from '../src/security/independent-signed-receipt.js';

const schema=readFileSync(new URL('../scripts/sql/independent-teacher-async-client.sql',import.meta.url),'utf8');
const repository='fixture/review',branch='candidate/teacher-preview-client',sha='a'.repeat(40);
const path='src/example.js',source='export const x = 1;\n',blob=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0'+source).digest('hex');
const digest=text=>createHash('sha256').update(text).digest('hex');
const {publicKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const jwk=await crypto.subtle.exportKey('jwk',publicKey),key=await independentKeyIdentity(jwk);
function fixture(t){
  const sql=new DatabaseSync(':memory:');sql.exec(schema);t.after(()=>sql.close());
  const db={prepare(statement){let args=[];return {bind(...values){args=values;return this;},
    async first(){return sql.prepare(statement).get(...args)??null;},
    async run(){const r=sql.prepare(statement).run(...args);return {success:true,meta:{changes:Number(r.changes)}};}};}};
  let calls=0,mode='allow',observed;
  const env={MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch,MEL_INDEPENDENT_TEACHER_ASYNC_ENABLED:'true',
    MEL_INDEPENDENT_TEACHER_PREVIEW_STAGED_ENABLED:'true',MEL_INDEPENDENT_TEACHER_ASYNC_REQUEST_DB:db,
    MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED:'true',MEL_INDEPENDENT_TEACHER_KEY_SHA256:key,
    MEL_INDEPENDENT_TEACHER_PUBLIC_JWK:JSON.stringify(jwk),MEL_INDEPENDENT_TEACHER_SERVICE:{async fetch(url,opt){
      calls++;observed=opt.body;
      if(mode==='throw')throw Error('fixture ambiguous transport');
      if(mode==='deny')return new Response(null,{status:403});
      const r=JSON.parse(opt.body);assert.equal(url,'https://teacher.internal/v1/review/dispatch');
      return Response.json({status:'PENDING',request_id:r.request_id,target_sha:r.target_sha,request_sha256:digest(opt.body)},{status:202});
    }}};
  const fetchImpl=async url=>{
    const u=new URL(url);assert.equal(u.origin,'https://api.github.com');
    if(u.pathname.includes('/git/ref/heads/'))return Response.json({object:{sha}});
    if(u.pathname.endsWith('/contents/'+path))return Response.json({type:'file',path,sha:blob,size:Buffer.byteLength(source),encoding:'base64',content:Buffer.from(source).toString('base64')});
    throw Error('unexpected fixture URL');
  };
  const job={id:'job-1',candidate_branch:branch,optional_context:{target_sha:sha}};
  const params={env,job,candidate:{repository,branch,sha},requested:{status:'COMPLETE',evidence:[{path}]},fetchImpl};
  return {env,sql,params,prepare:()=>qualifyIndependentTeacher({...params,phase:'prepare'}),
    dispatch:()=>dispatchPreparedIndependentTeacherQualification({env,job}),complete:()=>continueIndependentTeacherQualification({env,job}),
    count:()=>calls,observed:()=>observed,setMode:v=>{mode=v;}};
}
test('Preview requires explicit staging flag and cannot use legacy immediate dispatch',async t=>{
  const f=fixture(t);
  await assert.rejects(qualifyIndependentTeacher({...f.params,phase:'dispatch'}));
  await assert.rejects(qualifyIndependentTeacher({...f.params,phase:'sync'}));
  await assert.rejects(qualifyIndependentTeacher({...f.params,job:{},phase:'sync'}));
  f.env.MEL_INDEPENDENT_TEACHER_PREVIEW_STAGED_ENABLED='false';
  await assert.rejects(f.prepare());await assert.rejects(f.dispatch());
  assert.equal(f.count(),0);assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM independent_teacher_async_request').get().n,0);
});
test('prepare persists exact request and emits only non-authorizing receipt; send is single-use',async t=>{
  const f=fixture(t);const receipt=await f.prepare();
  assert.equal(receipt.status,'PREPARED_AWAITING_OWNER_ADMISSION');
  for(const k of ['development_allowed','activation_allowed','release_allowed'])assert.equal(receipt[k],false);
  assert.equal(f.count(),0);
  const row=f.sql.prepare('SELECT * FROM independent_teacher_async_request').get();assert.equal(receipt.request_id,row.request_id);
  assert.equal(receipt.request_sha256,digest(row.request_body));assert.equal(receipt.request_sha256,row.request_sha256);
  await assert.rejects(f.complete());await assert.rejects(f.prepare());
  const results=await Promise.allSettled([f.dispatch(),f.dispatch()]);
  assert.equal(results.filter(x=>x.status==='fulfilled'&&x.value.status==='PENDING').length,1);
  assert.equal(results.filter(x=>x.status==='rejected').length,1);
  assert.equal(f.count(),1);assert.equal(f.observed(),row.request_body);
  await assert.rejects(f.dispatch());assert.equal(f.count(),1);
});
test('denied or ambiguous dispatch burns claim and cannot replay',async t=>{
  for(const mode of ['deny','throw']){
    const f=fixture(t);await f.prepare();f.setMode(mode);
    await assert.rejects(f.dispatch());assert.equal(f.count(),1);
    f.setMode('allow');await assert.rejects(f.dispatch());assert.equal(f.count(),1);
  }
});
test('missing marker, wrong repository and corrupt payload fail before transport',async t=>{
  const f=fixture(t);await f.prepare();
  f.env.MEL_GITHUB_REPOSITORY='fixture/other';await assert.rejects(f.dispatch());f.env.MEL_GITHUB_REPOSITORY=repository;
  const row=f.sql.prepare('SELECT * FROM independent_teacher_async_request').get();
  f.sql.prepare('UPDATE independent_teacher_async_request SET request_body=?').run(row.request_body+' ');
  await assert.rejects(f.dispatch());f.sql.prepare('UPDATE independent_teacher_async_request SET request_body=?').run(row.request_body);
  f.sql.prepare('DELETE FROM independent_teacher_preview_dispatch').run();
  await assert.rejects(f.dispatch());assert.equal(f.count(),0);
});

test('Preview checks the marker table and all four columns before consuming a job',async t=>{
  for(const column of [null,'view','job_id','request_id','request_sha256','claimed_at']){
    const f=fixture(t);
    if(column==='view')f.sql.exec(`ALTER TABLE independent_teacher_preview_dispatch RENAME TO old_dispatch;
      CREATE VIEW independent_teacher_preview_dispatch AS SELECT * FROM old_dispatch`);
    else if(column)f.sql.exec('ALTER TABLE independent_teacher_preview_dispatch RENAME COLUMN '+column+' TO obsolete');
    else f.sql.exec('DROP TABLE independent_teacher_preview_dispatch');
    const prepared=t.mock.method(f.env.MEL_INDEPENDENT_TEACHER_ASYNC_REQUEST_DB,'prepare');
    await assert.rejects(f.prepare(),{message:'TEACHER_ASYNC_JOB_REQUEST_REFUSED',status:409});
    assert.equal(prepared.mock.callCount(),1);
    assert.match(prepared.mock.calls[0].arguments[0],/^SELECT\b/i);
    assert.equal(f.count(),0);
    assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM independent_teacher_async_request').get().n,0);
    if(!column){
      assert.equal(f.sql.prepare("SELECT name FROM sqlite_master WHERE name='independent_teacher_preview_dispatch'").get(),undefined);
      f.sql.exec(schema);
      assert.equal((await f.prepare()).status,'PREPARED_AWAITING_OWNER_ADMISSION');
      assert.equal(f.count(),0);
    }
  }
});

test('Preview refuses incomplete or unavailable schema checks, cancellation and trust drift before any write',async t=>{
  for(const mode of ['unavailable','malformed','cancel','drift','git']){
    const f=fixture(t),controller=new AbortController(),statements=[];
    f.params.signal=controller.signal;
    f.env.MEL_INDEPENDENT_TEACHER_ASYNC_REQUEST_DB={prepare(sql){
      statements.push(sql);
      return {bind(){return this;},async first(){
        if(mode==='unavailable')throw Error('D1 unavailable');
        if(mode==='malformed')return {required_columns:'4'};
        if(mode==='cancel')controller.abort();
        if(mode==='drift')f.env.MEL_GITHUB_BRANCH='candidate/teacher-preview-other';
        if(mode==='git')f.env.MEL_TEACHER_BRANCH='candidate/teacher-preview-other';
        return {required_columns:4};
      }};
    }};
    await assert.rejects(f.prepare());
    assert.equal(statements.length,1);
    assert.match(statements[0],/^SELECT\b/i);
    assert.equal(f.count(),0);
  }
});

test('failure writing a marker after persistence cannot retry, backfill or dispatch',async t=>{
  const f=fixture(t);
  f.sql.exec("CREATE TRIGGER refuse_marker BEFORE INSERT ON independent_teacher_preview_dispatch BEGIN SELECT RAISE(ABORT,'marker failed'); END");
  await assert.rejects(f.prepare(),/marker failed/);
  const original=f.sql.prepare('SELECT * FROM independent_teacher_async_request').get();
  assert.ok(original);
  f.sql.exec('DROP TRIGGER refuse_marker');
  await assert.rejects(f.prepare());await assert.rejects(f.dispatch());await assert.rejects(f.complete());
  assert.deepEqual(f.sql.prepare('SELECT * FROM independent_teacher_async_request').get(),original);
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM independent_teacher_preview_dispatch').get().n,0);
  assert.equal(f.count(),0);
});

test('legacy async qualification does not need the Preview marker table',async t=>{
  const f=fixture(t);
  f.sql.exec('DROP TABLE independent_teacher_preview_dispatch');
  f.params.job.candidate_branch=f.params.candidate.branch=f.env.MEL_GITHUB_BRANCH='candidate/legacy';
  f.env.MEL_INDEPENDENT_TEACHER_PREVIEW_STAGED_ENABLED='false';
  const response=await qualifyIndependentTeacher({...f.params,phase:'dispatch'});
  assert.equal(response.status,'PENDING');assert.equal(f.count(),1);
});

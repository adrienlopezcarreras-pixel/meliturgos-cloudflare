import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
// Exercise JS route behavior; not a Cloudflare runtime qualification.
registerHooks({resolve(specifier,context,nextResolve){
  if(specifier==='cloudflare:workers')return {url:'data:text/javascript,export class WorkerEntrypoint { constructor(ctx,env){this.ctx=ctx;this.env=env;} }',shortCircuit:true};
  return nextResolve(specifier,context);
}});
const authority=await import('../src/teachers/teacher-preview-authority-worker.js');
const reviewer=await import('../src/teachers/independent-teacher-preview-worker.js');
test('private authority and reviewer default HTTP surfaces deny all methods',async()=>{
  for(const method of ['GET','POST'])for(const url of ['https://teacher.internal/v1/review/dispatch','https://public.example/']){
    assert.equal((await authority.default.fetch(new Request(url,{method}))).status,404);
    assert.equal((await reviewer.default.fetch(new Request(url,{method}))).status,404);
  }
  const named=new authority.TeacherPreviewAuthority({},{});assert.equal((await named.fetch(new Request('https://private.example/'))).status,404);
  assert.equal(await named.getTeacherEpoch(),null);
  assert.equal(await named.authorizeTeacherPrivate({phase:'complete',identity:{}}),false);
});
test('independent named entrypoint denies public and sync routes and absent private signer',async()=>{
  const named=new reviewer.IndependentTeacherPreview({},{});
  for(const url of ['https://teacher.internal/v1/review','https://public.example/v1/review/complete'])assert.equal((await named.fetch(new Request(url,{method:'POST'}))).status,404);
  assert.equal((await named.fetch(new Request('https://teacher.internal/v1/review/dispatch',{method:'GET'}))).status,404);
  assert.equal((await named.fetch(new Request('https://teacher.internal/v1/review/dispatch',{method:'POST'}))).status,503);
});
const globalWorker=await import('../src/evolution/teacher-global-stop-worker.js');
test('canonical global STOP named interface has no HTTP surface or missing-DB bypass',async()=>{
  const named=new globalWorker.TeacherGlobalStop({},{});
  assert.equal((await named.fetch(new Request('https://public.example/'))).status,404);
  assert.deepEqual(await named.readTeacherStop(),{schema:'mel.teacher.global-stop/v1',allowed:false});
});

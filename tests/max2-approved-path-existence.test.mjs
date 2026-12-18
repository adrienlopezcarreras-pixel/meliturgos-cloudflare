import test from 'node:test';
import assert from 'node:assert/strict';
import {createGitHubCodeReader} from '../src/capabilities/github-code-capabilities.js';

const sha='a'.repeat(40);
function reader(status, snapshot={sha}, pin=sha){
 const calls=[];
 const r=createGitHubCodeReader({repository:'owner/repo',branch:'candidate/mel-clean-autonomy',pinnedSha:pin,
  token:'fixture',fetchImpl:async(url,options)=>{
   calls.push(url);
   assert.equal(new URL(url).hostname,'api.github.com','no raw fallback');
   if(url.includes('/contents/')){
    assert.equal(new URL(url).searchParams.get('ref'),sha);
    if(status==='TIMEOUT')throw Error('timeout');
    return new Response(null,{status});
   }
   assert.equal(url.split('/').at(-1),sha);
   return typeof snapshot==='number'?new Response(null,{status:snapshot}):Response.json(snapshot);
  }});
 return {r,calls};
}
test('only a pinned authenticated 404 with a verified immutable commit proves absence',async()=>{
 const existing=reader(200);
 assert.equal(await existing.r.approvedPathExists('tests/new.test.mjs'),true);
 assert.equal(existing.calls.length,1);
 const absent=reader(404);
 assert.equal(await absent.r.approvedPathExists('tests/new.test.mjs'),false);
 assert.equal(absent.calls.length,2);
});
test('MAX2 never interprets failures or wrong snapshot identity as absence',async()=>{
 for(const status of [401,403,429,500,503,'TIMEOUT']){
  const {r,calls}=reader(status);
  await assert.rejects(()=>r.approvedPathExists('tests/new.test.mjs'));
  assert.equal(calls.length,1);
 }
 for(const snapshot of [404,503,{sha:'b'.repeat(40)}]){
  await assert.rejects(()=>reader(404,snapshot).r.approvedPathExists('tests/new.test.mjs'));
 }
 const unpinned=reader(404,{sha},'');
 await assert.rejects(()=>unpinned.r.approvedPathExists('tests/new.test.mjs'),{code:'CODE_APPROVED_SNAPSHOT_PIN_REQUIRED'});
 assert.equal(unpinned.calls.length,0);
});

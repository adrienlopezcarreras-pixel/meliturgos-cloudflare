import test from 'node:test';
import assert from 'node:assert/strict';
import {createMax2ApprovedPathExists} from '../src/evolution/max2-approved-path-existence.js';

const sha='a'.repeat(40);
function reader(status, snapshot={sha}, pin=sha){
 const calls=[];
 const exists=createMax2ApprovedPathExists({repository:'owner/repo',branch:'candidate/mel-clean-autonomy',pinnedSha:pin,
  token:'fixture',fetchImpl:async(url,options)=>{
   calls.push(url);
   assert.equal(new URL(url).hostname,'api.github.com','no raw fallback');
   if(url.includes('/contents/')){
    assert.equal(new URL(url).searchParams.get('ref'),sha);
    if(status==='TIMEOUT')throw Error('timeout');
    return status===200?Response.json({type:'file',size:0,content:'',sha:'f'.repeat(40)}):new Response(null,{status});
   }
   assert.equal(url.split('/').at(-1),sha);
   return typeof snapshot==='number'?new Response(null,{status:snapshot}):Response.json(snapshot);
  }});
 return {exists,calls};
}
test('only a pinned authenticated 404 with a verified immutable commit proves absence',async()=>{
 const existing=reader(200);
 assert.equal(await existing.exists('tests/new.test.mjs'),true);
 assert.equal(existing.calls.length,1);
 const absent=reader(404);
 assert.equal(await absent.exists('tests/new.test.mjs'),false);
 assert.equal(absent.calls.length,2);
});
test('MAX2 never interprets failures or wrong snapshot identity as absence',async()=>{
 for(const status of [401,403,429,500,503,'TIMEOUT']){
  const {exists,calls}=reader(status);
  await assert.rejects(()=>exists('tests/new.test.mjs'));
  assert.equal(calls.length,1);
 }
 for(const snapshot of [404,503,{sha:'b'.repeat(40)}]){
  await assert.rejects(()=>reader(404,snapshot).exists('tests/new.test.mjs'));
 }
 assert.throws(()=>reader(404,{sha},''),{code:'CODE_APPROVED_SNAPSHOT_PIN_REQUIRED'});
});

test('75 approved imports share one exact tree and do not infer missing paths or read contents',async()=>{
 const treeSha='b'.repeat(40),calls=[];
 const entries=Array.from({length:75},(_,n)=>({path:'src/mod'+n+'.js',type:'blob',mode:'100644',size:1,sha:'a'.repeat(40)}));
 const exists=createMax2ApprovedPathExists({repository:'owner/repo',pinnedSha:sha,indexImports:true,fetchImpl:async(url,init)=>{
  calls.push(url);assert.equal(init.redirect,'manual');
  if(url.endsWith('/git/commits/'+sha))return Response.json({sha,tree:{sha:treeSha}});
  if(url.endsWith('/git/trees/'+treeSha+'?recursive=1'))return Response.json({sha:treeSha,tree:entries,truncated:false});
  if(url.includes('/contents/'))return new Response(null,{status:404});
  return Response.json({sha});
 }});
 assert.ok((await Promise.all(entries.map(e=>exists(e.path)))).every(Boolean));
 assert.equal(calls.length,2);
 await assert.rejects(exists('../private.js'),{code:'CODE_PATH_DENIED'});
 assert.equal(await exists('src/not-listed.js'),false);
 assert.equal(calls.length,4);
 assert.ok(calls[2].endsWith('contents/src/not-listed.js?ref='+sha)&&calls[3].endsWith('/commits/'+sha));
});
test('unverified import trees never suppress pinned file errors',async()=>{
 const treeSha='b'.repeat(40),entry={path:'src/a.js',type:'blob',mode:'100644',size:123,sha:'d'.repeat(40)};
 for(const variant of ['wrong-commit','wrong-tree','truncated','duplicate','symlink','partial','huge','bad-blob','offline']){
  let reads=0;
  const exists=createMax2ApprovedPathExists({repository:'owner/repo',pinnedSha:sha,indexImports:true,fetchImpl:async url=>{
   if(url.includes('/git/commits/'))return Response.json({sha:variant==='wrong-commit'?treeSha:sha,tree:{sha:treeSha}});
   if(url.includes('/git/trees/')){
    if(variant==='offline')throw Error('offline');
    const changed={...entry,...(variant==='symlink'?{mode:'120000'}:variant==='huge'?{size:2_000_000}:variant==='bad-blob'?{sha:'bad'}:{})};
    return Response.json({sha:variant==='wrong-tree'?sha:treeSha,truncated:variant==='truncated',tree:variant==='duplicate'?[entry,entry]:[changed]},{status:variant==='partial'?206:200});
   }
   reads++;
   return new Response(null,{status:503});
  }});
  await assert.rejects(exists(entry.path),{code:'CODE_APPROVED_PATH_UNAVAILABLE'});
  assert.equal(reads,1,variant);
 }
});

test('large imported UI module is checked at the approved SHA without granting a full code read',async()=>{
 const path='src/pages/full-interface-v2.js';
 const {readFile}=await import('node:fs/promises');
 const {createGitHubCodeReader}=await import('../src/capabilities/github-code-capabilities.js');
 const content=await readFile(new URL('../'+path,import.meta.url));
 const bytes=content.length>180000?content:Buffer.concat([content,Buffer.from('\n// padded\n'.repeat(17000))]);
 const file={type:'file',path,sha:'a'.repeat(40),encoding:'base64',size:bytes.length,content:bytes.toString('base64')};
 const options=body=>({repository:'owner/repo',pinnedSha:sha,fetchImpl:async(url,init)=>{
  assert.equal(new URL(url).origin,'https://api.github.com');
  assert.equal(init.redirect,'manual');
  assert.ok(url.endsWith('/contents/'+path+'?ref='+sha));
  return Response.json(body);
 }});
 assert.equal(await createMax2ApprovedPathExists(options(file))(path),true);
 await assert.rejects(createGitHubCodeReader(options(file)).read(path),{code:'CODE_FILE_TOO_LARGE'});
 for(const patch of [{size:bytes.length-1},{path:'src/wrong.js'},{content:'not base64'}])
  await assert.rejects(createMax2ApprovedPathExists(options({...file,...patch}))(path),{code:'CODE_CONTENT_UNVERIFIED'});
 await assert.rejects(createMax2ApprovedPathExists(options({...file,size:1000001}))(path),{code:'CODE_FILE_TOO_LARGE'});
});

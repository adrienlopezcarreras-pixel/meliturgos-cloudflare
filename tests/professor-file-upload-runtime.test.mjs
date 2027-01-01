import test from 'node:test';
import assert from 'node:assert/strict';
import { NORMAL_RUNTIME_SOURCE } from '../src/pages/mvp-runtime.js';
import { onRequestGet as renderProfessor } from '../src/pages/full-interface-v2.js';

// [ChatGPT-GPT6] Execute the cooked browser JavaScript, not the template source.
// A single slash escaping error turned /^image\\// into a malformed generated
// expression and left successful MEL-FILE uploads invisible in Professor.
test('Professor browser upload handler stages a real successful text and image upload', async () => {
  const html = await (await renderProfessor()).text();
  const start = html.indexOf('async function uploadChatFiles(');
  const end = html.indexOf('async function resumeLatestConversation()', start);
  assert.ok(start >= 0 && end > start, 'the emitted upload handler is present');
  const handler = html.slice(start, end);
  // [GPT] This function now comes from the shared emitted photo module.
  assert.match(html, /async function melLocalPhotoPreview\(file\)/);
  const compile = new Function(
    'qs', 'fetch', 'FormData', 'melLocalPhotoPreview', 'localPlayableMedia', 'pendingChatFiles', 'renderPendingChatFiles',
    handler + ';return uploadChatFiles;',
  );
  for (const [type, expectedImage] of [['text/plain', false], ['image/png', true]]) {
    const pending = [];
    const requests = [];
    const status = { textContent: '' };
    let renders = 0;
    class TestFormData { append(name, file) { requests.push({ name, file }); } }
    const upload = compile(
      selector => { assert.equal(selector, '#chatStatus'); return status; },
      async (url, options) => {
        assert.equal(url, '/api/files/upload');
        assert.equal(options.method, 'POST');
        assert.equal(options.credentials, 'same-origin');
        assert.ok(options.body instanceof TestFormData);
        return { ok: true, json: async () => ({
          ok: true, id: 'file-proof', stored: true, stored_encrypted: true,
          analysis_status: expectedImage ? 'IMAGE_DESCRIBED' : 'TEXT_EXTRACTED',
          preview_text: expectedImage ? '' : 'Texte réel',
        }) };
      },
      TestFormData, async () => null, () => ({isVideo:false,isAudio:false,mediaUrl:null}), pending, () => { renders++; },
    );
    const file = { name: expectedImage ? 'image.png' : 'preuve.txt', type };
    const result = await upload([file], 'file-picker');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].name, 'file');
    assert.equal(requests[0].file, file);
    assert.equal(pending.length, 1, 'successful upload must be displayed as staged');
    assert.equal(pending[0].name, file.name);
    assert.equal(pending[0].isImage, expectedImage);
    assert.equal(pending[0].id, 'file-proof');
    assert.equal(result.length, 1);
    assert.equal(renders, 1);
    assert.match(status.textContent, /(?:Pièce jointe prête|Photo reçue)/);
  }
});
test('Professor rejected upload cannot appear as a staged attachment', async () => {
  const html = await (await renderProfessor()).text();
  const start = html.indexOf('async function uploadChatFiles(');
  const end = html.indexOf('async function resumeLatestConversation()', start);
  const compile = new Function(
    'qs','fetch','FormData','melLocalPhotoPreview','localPlayableMedia','pendingChatFiles','renderPendingChatFiles',
    html.slice(start, end) + ';return uploadChatFiles;',
  );
  const pending = [];
  const status = { textContent: '' };
  const upload = compile(
    () => status, async () => ({ ok: false, json: async () => ({ code: 'FILE_TOO_LARGE' }) }),
    class { append() {} }, async () => null, () => ({isVideo:false,isAudio:false,mediaUrl:null}), pending, () => {},
  );
  const result = await upload([{ name: 'too-large.txt', type: 'text/plain' }]);
  assert.equal(pending.length, 0);
  assert.equal(result.length, 0);
  assert.match(status.textContent, /Échec du fichier.*FILE_TOO_LARGE/);
});

test('Professor does not stage HTTP 200 without API-confirmed receipt', async () => {
  const html = await (await renderProfessor()).text();
  const start = html.indexOf('async function uploadChatFiles(');
  const end = html.indexOf('async function resumeLatestConversation()', start);
  const build = new Function(
    'qs','fetch','FormData','melLocalPhotoPreview','localPlayableMedia','pendingChatFiles','renderPendingChatFiles',
    html.slice(start,end)+';return uploadChatFiles;',
  );
  for (const receipt of [{ok:true}, {ok:false,id:'bad'}, {ok:true,id:' '}]) {
    const pending = [];
    const status = {textContent:''};
    const upload = build(
      () => status, async () => ({ok:true,json:async()=>receipt}),
      class {append(){}}, async()=>null,()=>({isVideo:false,isAudio:false,mediaUrl:null}),pending,()=>{throw Error('UNVERIFIED_STAGING');},
    );
    const added = await upload([{name:'proof.txt',type:'text/plain'}]);
    assert.equal(added.length,0);
    assert.equal(pending.length,0);
    assert.match(status.textContent,/FILE_UPLOAD_NOT_ACKNOWLEDGED/);
  }
});

for(const mode of ['normal','professor'])test(mode+' file picker clears selection after copying files so the same file can be selected again',async()=>{
 const source=mode==='normal'?NORMAL_RUNTIME_SOURCE:await(await renderProfessor()).text();
 const start=source.indexOf(mode==='normal'?"fileInput.addEventListener('change'":"qs('#chatFileInput').addEventListener('change'");
 const end=source.indexOf(mode==='normal'?'async function handleFiles':"qs('#resumeLatestChat')",start);
 assert.ok(start>=0&&end>start);
 const original=[{name:'same.txt',type:'text/plain'}];let files=original,value='selected-file';
 const input={get files(){return files},get value(){return value},set value(v){value=v;if(v==='')files=[]}};
 let handler;input.addEventListener=(type,fn)=>{assert.equal(type,'change');handler=fn};
 const calls=[];const upload=(received,origin)=>calls.push({received,origin});
 new Function('fileInput','qs','handleFiles','uploadChatFiles',source.slice(start,end))(input,()=>input,upload,upload);
 handler({target:input});
 assert.equal(input.value,'');assert.deepEqual(files,[]);
 assert.equal(calls.length,1);assert.deepEqual(calls[0],{received:original,origin:'file-picker'});
 assert.notEqual(calls[0].received,original,'the upload keeps its own copied selection');
});

for(const normal of [false,true])test('Partial attachment warning in '+(normal?'normal':'Professor'),async()=>{
  const {melAttachmentContext}=await import('../src/pages/local-photo-preview.js');
  const js=normal?NORMAL_RUNTIME_SOURCE:await(await renderProfessor()).text();
  const fn=normal?'handleFiles':'uploadChatFiles';
  const start=js.indexOf('async function '+fn+'(');
  const end=js.indexOf(normal?'\ninitVoice();':'async function resumeLatestConversation()',start);
  const status={},pending=[];
  let length=80000;
  const upload=new Function('qs','status','FormData','fetch','melLocalPhotoPreview','localPlayableMedia','pendingChatFiles','pendingFiles','renderPendingFiles','renderPendingChatFiles',js.slice(start,end)+';return '+fn)(
    ()=>status,status,class{append(){}},async()=>Response.json({ok:true,id:'demo',analysis_status:'TEXT_EXTRACTED',preview_text:'x'.repeat(length)}),
    async()=>null,()=>({}),pending,pending,()=>{},()=>{});
  for(length of [80000,80001,120000]){
    await upload([{name:'document.txt',type:'text/plain'}]);
    const file=pending.pop();
    assert.equal(file.preview.length,80000);
    assert.equal(/extrait partiel/i.test(status.textContent),length>80000);
    assert.equal(/extrait partiel/i.test(melAttachmentContext(file)),length>80000);
  }
});

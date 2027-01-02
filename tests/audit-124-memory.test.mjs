import test from 'node:test';
import assert from 'node:assert/strict';
import {handleVoiceTranscription,numericAudio} from '../src/api/voice-transcribe.js';
import {handleFileUpload} from '../src/api/file-upload.js';

test('M11 numeric audio preserves all values and slice boundaries', () => {
  const bytes=Uint8Array.from({length:1025},(_,i)=>i%256).subarray(1,1024);
  assert.deepEqual(numericAudio(bytes), Array.from(bytes));
});
for (const [handler, path, code] of [[handleFileUpload,'files/upload','FILE_TOO_LARGE'],[handleVoiceTranscription,'voice/transcribe','AUDIO_TOO_LARGE']]) {
  test('M11 rejects oversized multipart before parsing '+path, async () => {
    const request=new Request('https://localhost/api/'+path,{method:'POST',headers:{'content-type':'multipart/form-data','content-length':'30000000'}});
    let parsed=false;
    request.formData=()=>{parsed=true;throw Error('unexpected');};
    const response=await handler(request,{AI:{run:()=>{}}},{authorized:true});
    assert.equal(response.status,413);
    assert.equal((await response.json()).code,code);
    assert.equal(parsed,false);
  });
}

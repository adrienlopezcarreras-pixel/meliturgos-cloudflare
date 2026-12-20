import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCapabilityExecutionEvidence, codeAccessTruth, codeReadEvidenceAnswer, summarizeToolResult } from '../src/api/native-chat.js';
import { finalizeEvidenceAlignedResponse } from '../src/api/response-quality.js';

const sha = 'e'.repeat(40);
const read = (capability,result) => ({ capability, result, status:'SUCCEEDED' });
const manifest = ['code.read','code.search','code.integrity','github.repository.read'].map(id =>
  ({id,health:'DEGRADED',status:'PARTIEL',tested_now:false}));
const access = rows => codeAccessTruth(applyCapabilityExecutionEvidence(manifest,rows));
const answer = (rows, text='Oui, j’ai lu tout le dépôt.') => finalizeEvidenceAlignedResponse({
  userText:'As-tu accès à ton code source ?', text, toolResults:rows,codeAccess:access(rows),
});
const file = read('code.read',{path:'src/index.js',content:'private bytes',source_ref:sha});
const search = read('code.search',{searched_files:1,search_complete:false,failed_files:1,matches:[]});

test('registration, empty searches and repository metadata never prove a file read',()=>{
  for(const rows of [[],[read('github.repository.read',{head:sha})],
    [read('code.read',{path:'src/router.js'})],[read('code.search',{searched_files:0,matches:[]})],
    [read('code.integrity',{self_code:{branch:'main',commit:sha}})]]) {
    assert.equal(access(rows).source_observed,false);
    assert.match(answer(rows),/aucune exécution réussie/);
    assert.doesNotMatch(answer(rows),/lu tout|Oui,|panne confirmée/);
  }
  assert.match(codeReadEvidenceAnswer([read('code.search',{searched_files:0,matches:[]})]),/Aucune lecture/);
});

test('an error nested in a successful transport supersedes an older receipt for its reader',()=>{
  for(const bad of [{ok:false},{error:'UPSTREAM_TIMEOUT'},null]) {
    const failed = bad ? read('code.read',{...file.result,...bad}) : {...file,status:'FAILED'};
    assert.equal(access([file,failed]).source_observed,false);
    assert.equal(codeReadEvidenceAnswer([file,failed]),null);
    assert.doesNotMatch(answer([file,failed]),/index.js|Oui,/);
    assert.match(answer([file,search,failed]),/Recherche partielle/);
    assert.match(answer([failed,file]),/index.js.*eeeeeeee/);
    assert.doesNotMatch(answer([failed,file]),/private bytes/);
  }
});

test('integrity verifies the inspected head only and a FAIL cannot turn its manifest green',()=>{
  const integrity = {status:'PASS',branch:'main',head:sha,self_code:{commit:'a'.repeat(40)}};
  const verified = [read('code.integrity',integrity)];
  assert.equal(access(verified).source_observed,false);
  assert.match(answer(verified),/branche main.*eeeeeeee.*ne prouve pas/);
  for(const failure of [{status:'FAIL'},{head_matches:false},{failures:[{code:'READ_FAILED'}]}]){
    const rows=[...verified,read('code.integrity',{...integrity,...failure})];
    assert.equal(access(rows).capabilities[2].status,'EXISTANT_MAIS_ECHEC_RUNTIME');
    assert.doesNotMatch(answer(rows),/Oui,|eeeeeeee|aaaaaaaa/);
  }
});

test('a summary clipped for inference cannot claim all source lines were visible',()=>{
  const original = {...file.result,partial:false,start_line:1,end_line:700,total_lines:700,content:'x'.repeat(12001)};
  const summary = summarizeToolResult(original);
  assert.equal(summary.content_truncated,true);
  assert.equal(original.partial,false);
  const rows = [read('code.read',summary)];
  assert.equal(access(rows).source_observed,true);
  assert.equal(access(rows).capabilities[0].partial,true);
  assert.match(answer(rows),/Lecture partielle/);
  assert.doesNotMatch(answer(rows),/lu tout/);
  assert.match(codeReadEvidenceAnswer(rows),/extrait abrégé/);
  assert.doesNotMatch(codeReadEvidenceAnswer(rows),/1–700/);
  assert.deepEqual(summarizeToolResult({...original,content:''}),{...original,content:''});
});

test('do not interpret the French word précis as PR or erase broader questions',()=>{
  const userText='Peux-tu lire ton code et expliquer le rôle du Teacher ?';
  const text='Le Teacher vérifie un fichier précis à la révision déployée.';
  assert.equal(finalizeEvidenceAlignedResponse({userText,text,codeAccess:access([])}),text);
  for(const claim of ['La PR est déployée.', 'La PR #42 est fusionnée.']){
    assert.match(finalizeEvidenceAlignedResponse({userText,text:claim,codeAccess:access([])}),/reçu GitHub/);
  }
});

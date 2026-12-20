import test from 'node:test';
import assert from 'node:assert/strict';
import {createGitHubCodeReader} from '../src/capabilities/github-code-capabilities.js';
import {detectCapabilityGap} from '../src/evolution/capability-gap-detector.js';

const pinnedSha='a'.repeat(40),path='src/evolution/semantic-intent.js';
const content='export function résumé() { return 1; }';
const payload={type:'file',encoding:'base64',path,size:Buffer.byteLength(content),content:Buffer.from(content).toString('base64')};
const reader=fetchImpl=>createGitHubCodeReader({repository:'owner/repo',branch:'main',pinnedSha,fetchImpl});

test('missing tree still reads the requested source directly and does not infer a complete tree',async()=>{
 const seen=[];
 const r=reader(async url=>{
  seen.push(url);
  if(url.includes('/git/trees/'))return new Response(null,{status:503});
  assert.equal(new URL(url).searchParams.get('ref'),pinnedSha);
  return Response.json(payload);
 });
 const out=await r.search({query:'résumé',path});
 assert.equal(out.matches[0]?.line,1);
 assert.equal(out.searched_files,1);
 assert.equal(out.tree_complete,false);
 assert.equal(out.search_complete,false);
 assert.equal(seen.length,2);
});
test('failed direct search is accounted for and does not produce proof of absence',async()=>{
 const r=reader(async()=>{throw new Error('offline')});
 const out=await r.search({query:'résumé',path});
 assert.equal(out.failed_files,1);
 assert.equal(out.searched_files,0);
 assert.equal(out.failed_paths[0].path,path);
 assert.equal(out.absence_conclusive,false);
});
test('incomplete API payload is never proof of an empty file or a negative search',async()=>{
 for(const delta of [{content:undefined},{encoding:'none',content:''},{content:'eA=='},{path:'src/wrong.js'},{size:-1},{content:'//8='}, {size:0,content:'eA=='}]){
  const r=reader(async url=>url.includes('/git/trees/')?
   Response.json({tree:[{type:'blob',path,size:payload.size}],truncated:false}):Response.json({...payload,...delta}));
  await assert.rejects(r.read(path));
  const result=await r.search({query:'absent',path});
  assert.equal(result.failed_files,1);
  assert.equal(result.absence_conclusive,false);
 }
});
test('empty repository files remain readable, and a denied path never causes a request',async()=>{
 let calls=0;
 const r=reader(async()=>{calls++;return Response.json({...payload,size:0,content:''})});
 assert.equal((await r.read(path)).content,'');
 await assert.rejects(r.search({path:'secrets/config.js',query:'test'}),{code:'CODE_PATH_DENIED'});
 assert.equal(calls,1);
});
test('a degraded reader remains reusable but must not be presented as verified',()=>{
 const gap=detectCapabilityGap({goal:'code.read',capabilities:[{id:'code.read',health:'DEGRADED',enabled:true}]});
 assert.equal(gap.best_match.state,'DEGRADED');
 assert.equal(gap.requires_verification,true);
 assert.match(gap.next_action,/verify/i);
});
test('a failed source read cannot turn the session manifest green or prove absence in chat',async()=>{
 const {applyCapabilityExecutionEvidence,codeReadEvidenceAnswer}=await import('../src/api/native-chat.js');
 const rows=[{capability:'code.search',status:'SUCCEEDED',result:{searched_files:0,failed_files:1,tree_complete:false,matches:[]}}];
 const [manifest]=applyCapabilityExecutionEvidence([{id:'code.search',health:'HEALTHY'}],rows);
 assert.equal(manifest.status,'EXISTANT_MAIS_ECHEC_RUNTIME');
 assert.equal(manifest.last_execution.code,'CODE_SEARCH_NO_READABLE_SOURCE');
 const text=codeReadEvidenceAnswer(rows);
 assert.match(text,/aucun fichier/);
 assert.doesNotMatch(text,/effectivement consultés|0 extrait/);
});

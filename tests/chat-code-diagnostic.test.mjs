import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handleNativeChat} from '../src/api/native-chat.js';

const sha='7'.repeat(40),path='src/evolution/semantic-intent.js';
const code='// private test fragment\nexport async function classifySemanticOwnerIntent(){}\n';
async function query(text,{offline=false,partial=false,noPin=false,withWorkflows=false}={}){
 const traffic=[];
 const fetchImpl=async (url,options={})=>{
   const u=new URL(String(url));traffic.push([u.hostname,u.pathname,options.method||'GET']);
   if(offline)throw Error('sensitive raw error');
   if(u.hostname==='raw.githubusercontent.com')return new Response(code);
   if(u.pathname.includes('/git/ref/'))return Response.json({object:{sha}});
   if(u.pathname.includes('/git/trees/'))return Response.json({truncated:partial,tree:[{type:'blob',path,size:500}]});
   if(u.pathname.includes('/contents/'))return Response.json({sha:'blob',content:btoa(code),encoding:'base64'});
   if(u.pathname.endsWith('/actions/runs')&&withWorkflows)
     return Response.json({workflow_runs:[{id:123,name:'private workflow name',status:'completed',conclusion:'success',head_sha:sha}]});
   if(u.pathname==='/repos/owner/repo')return Response.json({id:42,name:'repo',full_name:'owner/repo',default_branch:'main'});
   return new Response('absent',{status:404});
 };
 let calls=0;
 const env={MEL_GITHUB_REPOSITORY:'owner/repo',MEL_DEPLOYED_GIT_SHA:noPin?'':sha,
   MEL_GITHUB_FETCH:fetchImpl,MEL_PLATFORM_FETCH:fetchImpl,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
   AI:{run(){calls++;throw Error('NO_AI');}}};
 const req=new Request('https://mel.test/api/chat',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({text,local_only:true,conversation_id:'test-code'})});
 const res=await handleNativeChat(req,env,{authorized:true});
 const body=await res.json();
 assert.equal(body.response_mode,'code-access-diagnostic');
 assert.equal(res.status,200);assert.equal(calls,0);
 assert.doesNotMatch(JSON.stringify(body),/sensitive raw error|private test fragment|private workflow name/);
 assert.ok(traffic.every(([host,,method])=>method==='GET'&&['api.github.com','raw.githubusercontent.com'].includes(host)));
 return {body,traffic};
}
test('owner asks why the code tools are degraded and gets correlated evidence without inference',async()=>{
 const {body,traffic}=await query('Pourquoi code.read, code.search et github.repository.read sont marqués DEGRADED ?');
 assert.equal(body.code_access.verified,true);
 assert.equal(body.tool_results.length,3);
 assert.ok(body.tool_results.every(r=>r.status==='SUCCEEDED'));
 assert.ok(traffic.some(([,p])=>p.includes(sha)));
 assert.match(body.text,/ligne 2/);
 assert.match(body.text,/777777777777/);
});

import {codeDiagnosticIntent,diagnoseChatCodeAccess} from '../src/api/chat-code-diagnostic.js';
import {createGitHubCodeReader} from '../src/capabilities/github-code-capabilities.js';

test('only explicit code diagnostics trigger the fixed probes',()=>{
 for(const text of ['Vérifie ton accès au code','Teste code.read et code.search','Diagnostic de la lecture du code',
   'code.read fonctionne-t-il ?','Pourquoi code.read est dégradé ?'])
   assert.deepEqual(codeDiagnosticIntent(text),{workflows:false},text);
 for(const text of ['Pourquoi vérifier le code ?','Lis src/index.js','Où est code.read ?','Ne teste pas code.read',
   'Teste code.read puis corrige le fichier','Explique cet exemple : code.read est dégradé',
   'Vérifie code.read et ma messagerie','Vérifie code.read et exécute une commande','Vérifie code.read sans GitHub',
   'Comment va MAX ?', 'Teste code.read avec {"path":"README.md"}','code.search','Bonjour'])
   assert.equal(codeDiagnosticIntent(text),null,text);
 assert.deepEqual(codeDiagnosticIntent('Vérifie code.read et les workflows GitHub'),{workflows:true});
});

test('partial tree never establishes full diagnosis even when the exact line matches',async()=>{
 const {body}=await query('Vérifie ton accès au code',{partial:true});
 assert.equal(body.code_access.verified,false);
 assert.equal(body.code_access.matching_line,true);
 assert.equal(body.code_access.search_complete,false);
 assert.match(body.text,/partielle/);
});

test('an unpinned read is not deployment evidence',async()=>{
 const {body}=await query('Vérifie ton accès au code',{noPin:true});
 assert.equal(body.code_access.pinned,false);
 assert.equal(body.code_access.verified,false);
 assert.equal(body.code_access.read,true);
});

test('an offline reader returns an explicit limited diagnosis without raw errors',async()=>{
 const {body}=await query('Vérifie code.read',{offline:true});
 assert.equal(body.code_access.verified,false);
 assert.ok(body.tool_results.every(r=>r.status==='FAILED'));
 assert.deepEqual(body.capability_used,[]);
});

test('workflow metadata is read only when asked and cannot certify a release',async()=>{
 const {body}=await query('Vérifie ton accès au code et les workflows GitHub',{withWorkflows:true});
 assert.equal(body.tool_results.length,4);
 assert.equal(body.code_access.workflow_sample,true);
 assert.match(body.text,/ne prouve aucun déploiement/);
});

test('a stalled reader cannot keep the chat pending or trigger an AI fallback',async()=>{
 let started=0;
 const stalled={execute(){started++;return new Promise(()=>{});}};
 const r=await diagnoseChatCodeAccess({bus:stalled,deadlineAt:Date.now()+40});
 assert.equal(r.summary.verified,false);
 assert.equal(started,3);
 assert.ok(r.receipts.every(row=>row.error==='TIMEOUT'));
 assert.match(r.text,/délai/);
 await diagnoseChatCodeAccess({bus:stalled,deadlineAt:0});
 assert.equal(started,3);
});

test('probe sharing is limited to concurrent requests on a single reader',async()=>{
 let requests=0;
 const reader=createGitHubCodeReader({repository:'owner/repo',branch:'main',fetchImpl:async()=>{
   requests++;
   return new Response('body',{status:requests===2?401:200});
 }});
 assert.deepEqual(await Promise.all(Array.from({length:24},()=>reader.health())),Array(24).fill('ONLINE'));
 assert.equal(requests,1);
 assert.equal(await reader.health(),'OFFLINE');
 assert.equal(await reader.health(),'ONLINE');
 assert.equal(requests,3);
});

test('do not certify a stale ref, an unrelated repository, an incomplete result or a cached response',async()=>{
 const base={
   'code.read':{repository:'owner/repo',path,content:code,start_line:1,end_line:3,total_lines:3,partial:false,source_ref:sha},
   'code.search':{repository:'owner/repo',path,query:'classifySemanticOwnerIntent',source_ref:sha,
     searched_files:1,search_complete:true,tree_complete:true,skipped_large_files:0,failed_files:0,
     limit_reached:false,matches:[{path,line:2,excerpt:code.split('\n')[1]}]},
   'github.repository.read':{repository:'owner/repo',id:10,full_name:'owner/repo',transport:'direct-github-api'},
 };
 const probe=async rows=>diagnoseChatCodeAccess({bus:{execute:async id=>rows[id]},
   env:{MEL_DEPLOYED_GIT_SHA:sha,MEL_GITHUB_REPOSITORY:'owner/repo'}});
 assert.equal((await probe(base)).summary.verified,true);
 for(const [id,change] of [
   ['code.read',{source_ref:'f'.repeat(40)}],['code.read',{partial:true}],['code.read',{content:''}],
   ['code.read',{repository:'other/repo'}],['code.search',{source_ref:'main'}],
   ['code.search',{failed_files:1}],['code.search',{matches:[]}],
   ['code.search',{matches:[{path,line:2,excerpt:'different'}]}],
   ['github.repository.read',{snapshot_at:'2026-10-01T07:00:00Z'}],['github.repository.read',{transport:'relay'}],['github.repository.read',{ok:false}],
   ['github.repository.read',{full_name:'other/repo'}]]){
   const report=await probe({...base,[id]:{...base[id],...change}});
   assert.equal(report.summary.verified,false,id+' '+Object.keys(change));
   assert.doesNotMatch(report.text,/J’ai vérifié la lecture et la recherche sur la version déployée/);
 }
});

test('authorization precedes even a read-only chat diagnostic',async()=>{
 let contacts=0;
 const web=async()=>{contacts++;throw Error('forbidden');};
 const response=await handleNativeChat(new Request('https://mel.test/api/chat',{
   method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:'Vérifie ton accès au code'})}),
   {MEL_GITHUB_FETCH:web,MEL_PLATFORM_FETCH:web},{authorized:false});
 assert.ok([401,403,503].includes(response.status),String(response.status));
 assert.equal(contacts,0);
});

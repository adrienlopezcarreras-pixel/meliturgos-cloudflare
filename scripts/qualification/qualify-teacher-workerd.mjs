import {createRequire} from 'node:module';
import path from 'node:path';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
// Run explicitly from a checked-out revision with its npm lock installed.
// No owner credentials, external service endpoints, real account or release grant.
// All exposed HTTP fixture routes exist only on an ephemeral loopback server.
const root=fileURLToPath(new URL('../../',import.meta.url));
const require=createRequire(path.join(root,'package.json'));
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {build}=require('esbuild');
const temp=mkdtempSync(path.join(tmpdir(),'mel-teacher-workerd-'));
const inTemp=name=>path.join(temp,name);
let mf;
try {
writeFileSync(inTemp("workerd-outer-front.mjs"),"export default {async fetch(request,env){\n  const u=new URL(request.url);\n  if(u.pathname==='/__fixture/token')return Response.json(await env.AUTH.validateTeacherToken((await request.json()).token));\n  if(u.pathname==='/__fixture/grant'){const r=await request.json();return Response.json(await env.AUTH.validateTeacherGrant(r.subject,r.grantId,r.tokenId));}\n  if(u.pathname==='/__fixture/job')return env.CLIENT.fetch(request);\n  if(u.hostname==='mel-teacher-preview.example'||u.hostname==='companion-teacher.internal')return env.RELAY.fetch(request);\n  return env.AUTH.fetch(request);\n}};\n");
writeFileSync(inTemp("workerd-outer-authority.mjs"),"import {WorkerEntrypoint} from 'cloudflare:workers';\nexport default class Authority extends WorkerEntrypoint {\n  authorizeTeacherPrivate({phase,identity}){return ['dispatch','complete'].includes(phase)&&(!identity||(/^[a-zA-Z0-9_-]{1,80}$/.test(identity.request_id)&&identity.target_sha==='a'.repeat(40)));}\n  getTeacherEpoch(){return 'fixture_epoch';}\n}\n");
writeFileSync(inTemp("workerd-outer-signer.mjs"),"import {WorkerEntrypoint} from 'cloudflare:workers';\nexport default class Signer extends WorkerEntrypoint {\n  async signTeacherAttestation({bytes,request_id}){\n    if(!/^[A-Za-z0-9_-]{1,80}$/.test(request_id))throw new Error('fixture refusal');\n    const key=await crypto.subtle.importKey('jwk',this.env.FIXTURE_PRIVATE_JWK,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);\n    return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,bytes))));\n  }\n}\n");
writeFileSync(inTemp("workerd-relay-outbound.mjs"),"export default {async fetch(request,env){\n  const u=new URL(request.url);\n  if(u.href==='https://github.com/login/oauth/access_token')return Response.json({token_type:'bearer',access_token:'fixture-ephemeral-owner-token'});\n  if(u.href==='https://api.github.com/user')return Response.json({id:123});\n  if(u.href==='https://client.example.com/oauth-client.json')return Response.json({client_id:u.href,client_name:'Teacher fixture',redirect_uris:['https://client.example.com/cb'],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']});\n  if(u.hostname==='api.github.com'&&u.pathname.startsWith('/repos/fixture/review/git/ref/heads/'))return Response.json({object:{sha:env.TARGET}});\n  if(u.hostname==='api.github.com'&&u.pathname==='/repos/fixture/review/contents/src/a.js'&&u.searchParams.get('ref')===env.TARGET)return Response.json({type:'file',path:'src/a.js',sha:env.BLOB,size:new TextEncoder().encode(env.SOURCE).length,encoding:'base64',content:btoa(env.SOURCE)});\n  return new Response('fixture outbound denied', {status:403});\n}};\n");
await build({entryPoints:[path.join(root,'src/companion-auth/index.js')],outfile:inTemp('workerd-auth.mjs'),bundle:true,format:'esm',platform:'neutral',mainFields:['module','main'],external:['cloudflare:workers']});
await build({entryPoints:[path.join(root,'src/teachers/companion-teacher-relay-worker.js')],outfile:inTemp('workerd-relay.mjs'),bundle:true,format:'esm',platform:'neutral',mainFields:['module','main'],external:['cloudflare:workers']});
const hash=v=>createHash('sha256').update(v).digest('hex');
const source='export const x = 1;\n',sourcePath='src/a.js',repository='fixture/review',branch='candidate/isolated',target='a'.repeat(40);
const blob=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0').update(source).digest('hex');
const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=pair.publicKey.export({format:'jwk'}),key=hash(JSON.stringify(['EC','P-256',jwk.x,jwk.y]));
await build({stdin:{contents:"import {createIndependentTeacherPrivateEndpoint} from './src/teachers/independent-teacher-private-endpoint.js';\nexport default {fetch(request,env){\n  const endpoint=createIndependentTeacherPrivateEndpoint({env,\n    authorize:({identity})=>env.AUTHORITY.authorizeTeacherPrivate({phase:'complete',identity}),\n    getAuthorizationEpoch:()=>env.AUTHORITY.getTeacherEpoch(),\n    sign:({bytes,identity})=>env.OUTER_SIGNER.signTeacherAttestation({bytes,request_id:identity.request_id})});\n  return endpoint.fetch(request);\n}};\n",resolveDir:root,sourcefile:"workerd-outer-employee.mjs"},outfile:inTemp('workerd-outer-employee-bundle.mjs'),bundle:true,format:'esm',platform:'neutral',mainFields:['module','main'],external:['cloudflare:workers']});
await build({stdin:{contents:"import {qualifyIndependentTeacher} from './src/teachers/independent-teacher-qualification.js';\nimport {continueIndependentTeacherQualification} from './src/teachers/independent-teacher-async-store.js';\nexport default {async fetch(request,env){\n  try{\n    const p=await request.json(),candidate={repository:env.MEL_GITHUB_REPOSITORY,branch:env.MEL_GITHUB_BRANCH,sha:env.TARGET};\n    const job={id:p.jobId,candidate_branch:candidate.branch,optional_context:{target_sha:candidate.sha}};\n    const result=p.phase==='dispatch'?await qualifyIndependentTeacher({env,job,candidate,requested:{status:'COMPLETE',evidence:[{path:'src/a.js'}]},phase:'dispatch'}):\n      await continueIndependentTeacherQualification({env,job});\n    return Response.json(result);\n  }catch(e){return Response.json({code:e.code??'QUALIFICATION_REFUSED'},{status:409});}\n}};\n",resolveDir:root,sourcefile:"workerd-outer-client.mjs"},outfile:inTemp('workerd-outer-client-bundle.mjs'),bundle:true,format:'esm',platform:'neutral',mainFields:['module','main'],external:['cloudflare:workers']});
const outerPair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),outerJwk=outerPair.publicKey.export({format:'jwk'}),outerKey=hash(JSON.stringify(['EC','P-256',outerJwk.x,outerJwk.y]));
const issuer='https://mel-teacher-auth-preview.example',resource='https://mel-teacher-preview.example/mcp/teacher';
const scope='mel:teacher:review',client='https://client.example.com/oauth-client.json',subject='github%3A123';
mf=new Miniflare({...convertV4MiniflareOptions({host:'127.0.0.1',port:0,cf:false,workers:[
{name:'front',outboundService:'outbound',modules:[{type:'ESModule',path:'workerd-outer-front.mjs',contents:readFileSync(inTemp('workerd-outer-front.mjs'),'utf8')}],serviceBindings:{AUTH:'auth',RELAY:'relay',CLIENT:'client'},compatibilityDate:'2026-09-18'},
{name:'auth',modules:[{type:'ESModule',path:'workerd-auth.mjs',contents:readFileSync(inTemp('workerd-auth.mjs'),'utf8')}],compatibilityDate:'2026-09-18',compatibilityFlags:['global_fetch_strictly_public'],
outboundService:'outbound',kvNamespaces:{OAUTH_KV:'teacher-fixture-auth'},
bindings:{MEL_TEACHER_OAUTH_ONLY:'true',MCP_OAUTH_ISOLATED:'true',MCP_OAUTH_ISSUER:issuer,
MEL_COMPANION_TEACHER_OAUTH_AUDIENCE:resource,MEL_COMPANION_TEACHER_OAUTH_SUBJECT:subject,MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID:client,
GITHUB_OAUTH_ENABLED:'true',GITHUB_OAUTH_CLIENT_ID:'fixture-client',GITHUB_OAUTH_CLIENT_SECRET:'fixture-secret-123456',
GITHUB_OWNER_USER_ID:'123',GITHUB_OAUTH_REDIRECT_URI:issuer+'/github/callback'}},
{name:'relay',modules:[{type:'ESModule',path:'workerd-relay.mjs',contents:readFileSync(inTemp('workerd-relay.mjs'),'utf8')}],compatibilityDate:'2026-09-18',
outboundService:'outbound',d1Databases:{MEL_COMPANION_TEACHER_RELAY_DB:'teacher-relay-fixture'},serviceBindings:{AUTH_SERVER:'auth',MEL_COMPANION_TEACHER_RELAY_AUTHORITY:'authority',MEL_COMPANION_TEACHER_RELAY_SIGNER:'signer'},
bindings:{MEL_COMPANION_TEACHER_RELAY_ENABLED:'true',MEL_COMPANION_TEACHER_PUBLIC_JWK:JSON.stringify(jwk),MEL_COMPANION_TEACHER_KEY_SHA256:key,MEL_INDEPENDENT_TEACHER_KEY_SHA256:outerKey,MEL_COMPANION_TEACHER_OAUTH_ISSUER:issuer,MEL_COMPANION_TEACHER_OAUTH_AUDIENCE:resource,MEL_COMPANION_TEACHER_OAUTH_SUBJECT:subject,MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID:client,MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch}},
{name:'authority',outboundService:'outbound',modules:[{type:'ESModule',path:'workerd-outer-authority.mjs',contents:readFileSync(inTemp('workerd-outer-authority.mjs'),'utf8')}],compatibilityDate:'2026-09-18'},
{name:'signer',outboundService:'outbound',modules:[{type:'ESModule',path:'workerd-outer-signer.mjs',contents:readFileSync(inTemp('workerd-outer-signer.mjs'),'utf8')}],compatibilityDate:'2026-09-18',bindings:{FIXTURE_PRIVATE_JWK:pair.privateKey.export({format:'jwk'})}},
{name:'outer-signer',outboundService:'outbound',modules:[{type:'ESModule',path:'workerd-outer-signer.mjs',contents:readFileSync(inTemp('workerd-outer-signer.mjs'),'utf8')}],compatibilityDate:'2026-09-18',bindings:{FIXTURE_PRIVATE_JWK:outerPair.privateKey.export({format:'jwk'})}},
{name:'outer',modules:[{type:'ESModule',path:'workerd-outer-employee-bundle.mjs',contents:readFileSync(inTemp('workerd-outer-employee-bundle.mjs'),'utf8')}],compatibilityDate:'2026-09-18',outboundService:'outbound',
d1Databases:{MEL_INDEPENDENT_TEACHER_REVIEW_DB:'teacher-outer-fixture'},
serviceBindings:{AUTHORITY:'authority',OUTER_SIGNER:'outer-signer',MEL_COMPANION_TEACHER_SERVICE:{name:'relay',entrypoint:'CompanionTeacherPrivateRelay'}},
bindings:{MEL_INDEPENDENT_TEACHER_SERVICE_ENABLED:'true',MEL_COMPANION_TEACHER_ENABLED:'true',MEL_COMPANION_TEACHER_ASYNC_ENABLED:'true',MEL_INDEPENDENT_TEACHER_PUBLIC_JWK:JSON.stringify(outerJwk),MEL_INDEPENDENT_TEACHER_KEY_SHA256:outerKey,MEL_COMPANION_TEACHER_PUBLIC_JWK:JSON.stringify(jwk),MEL_COMPANION_TEACHER_KEY_SHA256:key,MEL_COMPANION_TEACHER_OAUTH_ISSUER:issuer,MEL_COMPANION_TEACHER_OAUTH_AUDIENCE:resource,MEL_COMPANION_TEACHER_OAUTH_SUBJECT:subject,MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch}},
{name:'client',modules:[{type:'ESModule',path:'workerd-outer-client-bundle.mjs',contents:readFileSync(inTemp('workerd-outer-client-bundle.mjs'),'utf8')}],compatibilityDate:'2026-09-18',outboundService:'outbound',
d1Databases:{MEL_INDEPENDENT_TEACHER_ASYNC_REQUEST_DB:'teacher-client-fixture'},
serviceBindings:{MEL_INDEPENDENT_TEACHER_SERVICE:'outer'},
bindings:{TARGET:target,MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch,MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED:'true',MEL_INDEPENDENT_TEACHER_ASYNC_ENABLED:'true',MEL_INDEPENDENT_TEACHER_PUBLIC_JWK:JSON.stringify(outerJwk),MEL_INDEPENDENT_TEACHER_KEY_SHA256:outerKey}},
{name:'outbound',modules:[{type:'ESModule',path:'workerd-relay-outbound.mjs',contents:readFileSync(inTemp('workerd-relay-outbound.mjs'),'utf8')}],compatibilityDate:'2026-09-18',bindings:{SOURCE:source,BLOB:blob,TARGET:target}}
]}),telemetry:{enabled:false}});
const cookie=h=>h.getSetCookie().at(-1).split(';')[0];
const request=(url,opt)=>mf.dispatchFetch(url,{redirect:'manual',...opt});
const {subtle}=crypto;
const verifier='v'.repeat(43),challenge=Buffer.from(await subtle.digest('SHA-256',new TextEncoder().encode(verifier))).toString('base64url');
const query=new URLSearchParams({client_id:client,redirect_uri:'https://client.example.com/cb',resource,scope:scope+' offline_access',state:'teacher-state',response_type:'code',code_challenge:challenge,code_challenge_method:'S256'});
const post=(url,body,headers={})=>request(url,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(body)});
const jsonPost=(url,body)=>request(issuer+url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).then(r=>r.json());
  const meta=await (await request(issuer+'/.well-known/oauth-authorization-server')).json();
  assert.ok(meta.scopes_supported.includes(scope));assert.ok(!meta.scopes_supported.includes('companion:status'));
  assert.equal(meta.client_id_metadata_document_supported,true);
  console.log('WORKERD_META_OK',meta.client_id_metadata_document_supported);
  const page=await request(issuer+'/authorize?'+query);
  assert.equal(page.status,200);const html=await page.text();assert.match(html,/assigned pinned review files/);
  const handle=html.match(/name="handle" value="([^"]+)"/)[1];
  const approved=await post(issuer+'/authorize',{handle,decision:'approve'},{cookie:cookie(page.headers)});assert.equal(approved.status,302);
  const state=new URL(approved.headers.get('location')).searchParams.get('state');
  const callback=await request(issuer+'/github/callback?code=fixture-code&state='+state,{headers:{cookie:cookie(approved.headers)}});assert.equal(callback.status,302);
  const code=new URL(callback.headers.get('location')).searchParams.get('code');assert.ok(code);
  const token=await post(meta.token_endpoint,{grant_type:'authorization_code',code,code_verifier:verifier,client_id:client,redirect_uri:'https://client.example.com/cb',resource});assert.equal(token.status,200);
  const first=await token.json();assert.ok(first.access_token&&first.refresh_token);
  const a=await jsonPost('/__fixture/token',{token:first.access_token});assert.equal(a.subject,subject);assert.equal(a.scope,scope);
  const deniedScope=await post(meta.token_endpoint,{grant_type:'refresh_token',refresh_token:first.refresh_token,client_id:client,resource,scope:'companion:control'});assert.equal(deniedScope.status,400);
  const deniedResource=await post(meta.token_endpoint,{grant_type:'refresh_token',refresh_token:first.refresh_token,client_id:client,resource:'https://other.example/mcp'});assert.equal(deniedResource.status,400);
  const refresh=await post(meta.token_endpoint,{grant_type:'refresh_token',refresh_token:first.refresh_token,client_id:client,resource});assert.equal(refresh.status,200);
  const second=await refresh.json();assert.notEqual(first.access_token,second.access_token);assert.notEqual(first.refresh_token,second.refresh_token);
  const b=await jsonPost('/__fixture/token',{token:second.access_token});assert.equal(b.grantId,a.grantId);assert.notEqual(b.tokenId,a.tokenId);
  const db=await mf.getD1Database('MEL_COMPANION_TEACHER_RELAY_DB','relay');
  const sql=readFileSync(path.join(root,'scripts/sql/companion-teacher-relay.sql'),'utf8').replace(/^--.*$/gm,'');
  for(const statement of sql.split(';').map(s=>s.trim()).filter(Boolean))await db.prepare(statement).run();
  const outerDB=await mf.getD1Database('MEL_INDEPENDENT_TEACHER_REVIEW_DB','outer'),clientDB=await mf.getD1Database('MEL_INDEPENDENT_TEACHER_ASYNC_REQUEST_DB','client');
  for(const [db,file] of [[outerDB,'independent-teacher-review-ledger.sql'],[outerDB,'independent-teacher-async-ledger.sql'],[clientDB,'independent-teacher-async-client.sql']]){
    const sql=readFileSync(path.join(root,'scripts/sql',file),'utf8').replace(/^--.*$/gm,'');
    for(const statement of sql.split(';').map(s=>s.trim()).filter(Boolean))await db.prepare(statement).run();
  }
  const action=(jobId,phase)=>request(issuer+'/__fixture/job',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jobId,phase})});
  const rpc=(method,params,access=second.access_token)=>request(resource,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+access},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  const call=async(name,args,access)=>{const r=await rpc('tools/call',{name,arguments:args},access);return {status:r.status,value:r.status===200?JSON.parse((await r.json()).result.content[0].text):null};};
  const claim=()=>call('teacher_review_claim',{});
  const read=id=>call('teacher_review_read',{request_id:id,path:sourcePath});
  const answer=id=>call('teacher_review_answer',{request_id:id,verdict:'NEEDS_CHANGES',feedback:'fixture',evidence:'fixture read exact file'});
  assert.equal((await request('https://companion-teacher.internal/v1/review/dispatch',{method:'POST'})).status,404);
  assert.equal((await rpc('tools/list',{},'invalid')).status,401);
  assert.deepEqual((await (await rpc('tools/list',{})).json()).result.tools.map(t=>t.name),['teacher_review_claim','teacher_review_read','teacher_review_answer']);
  const dispatch=await action('job-a','dispatch');assert.equal(dispatch.status,200);const p=await dispatch.json();assert.equal(p.status,'PENDING');assert.equal(p.release_allowed,false);
  assert.equal((await clientDB.prepare('select request_id from independent_teacher_async_request where job_id=?').bind('job-a').first()).request_id,p.request_id);
  assert.equal((await action('job-a','dispatch')).status,409);
  assert.equal((await (await action('job-a','complete')).json()).status,'PENDING');
  assert.equal((await claim()).value.request_id,p.request_id);
  assert.equal((await answer(p.request_id)).status,409);
  assert.equal((await read(p.request_id)).value.source,source);
  assert.equal((await answer(p.request_id)).value.status,'ANSWERED');
  const end=await action('job-a','complete');assert.equal(end.status,200);const signed=await end.json();assert.equal(signed.status,'SIGNED_REVIEW_VERIFIED');assert.equal(signed.review_verdict,'NEEDS_CHANGES');
  for(const k of ['development_allowed','activation_allowed','release_allowed'])assert.equal(signed[k],false);
  assert.equal((await outerDB.prepare('select state from independent_teacher_async_ledger where request_id=?').bind(p.request_id).first()).state,'FINALIZED');
  assert.equal((await outerDB.prepare('select state from independent_teacher_review_ledger where request_id=?').bind(p.request_id).first()).state,'REVIEWED_DIAGNOSTIC');
  assert.equal((await action('job-a','complete')).status,409);
  const q=await (await action('job-b','dispatch')).json();assert.equal(q.status,'PENDING');
  assert.equal((await claim()).value.request_id,q.request_id);
  assert.equal((await read(q.request_id)).status,200);assert.equal((await answer(q.request_id)).status,200);
  assert.equal((await post(meta.revocation_endpoint,{token:second.access_token,client_id:client,token_type_hint:'access_token'})).status,200);
  assert.equal((await action('job-b','complete')).status,409);
  assert.equal((await outerDB.prepare('select state from independent_teacher_review_ledger where request_id=?').bind(q.request_id).first()).state,'CLAIMED_NON_REPLAYABLE');
  console.log('WORKERD_TEACHER_COMPLETE_ASYNC_3D1_KV_2P256_NOGRANT_REPLAY_REVOCATION_PASS');
}finally{try{if(mf)await mf.dispose();}finally{rmSync(temp,{recursive:true,force:true});}}

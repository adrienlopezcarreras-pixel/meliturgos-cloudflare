import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// Actual pinned OAuth Provider, only GitHub network and workerd base replaced.
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {shortCircuit:true,url:'data:text/javascript,export class WorkerEntrypoint {}'};
  return next(specifier,context);
}});
const {default:Worker}=await import('../src/companion-auth/index.js');hooks.deregister();
const issuer='https://mel-teacher-auth-preview.example',resource='https://mel-teacher-preview.example/mcp/teacher';
const scope='mel:teacher:review',client='fixture',subject='github%3A123';
const cookie=h=>h.getSetCookie().at(-1).split(';')[0];
test('dedicated Teacher real provider browser consent, PKCE, token-specific revocation',async t=>{
  const map=new Map(), worker=new Worker();
  const env=worker.env={OAUTH_KV:{
    put:(k,v)=>map.set(k,v),get:(k,o)=>o?.type==='json'||o==='json'?JSON.parse(map.get(k)??'null'):map.get(k)??null,
    delete:k=>map.delete(k),list:({prefix=''}={})=>({keys:[...map.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name})),list_complete:true})},
    MEL_TEACHER_OAUTH_ONLY:'true',MCP_OAUTH_ISOLATED:'true',MCP_OAUTH_ISSUER:issuer,
    MEL_COMPANION_TEACHER_OAUTH_AUDIENCE:resource,MEL_COMPANION_TEACHER_OAUTH_SUBJECT:subject,
    MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID:client,GITHUB_OAUTH_ENABLED:'true',GITHUB_OAUTH_CLIENT_ID:'fixture-client',
    GITHUB_OAUTH_CLIENT_SECRET:'fixture-secret-123456',GITHUB_OWNER_USER_ID:'123',GITHUB_OAUTH_REDIRECT_URI:issuer+'/github/callback'};
  map.set('client:fixture',JSON.stringify({clientId:client,redirectUris:['https://client.test/cb'],tokenEndpointAuthMethod:'none',responseTypes:['code']}));
  const verifier='v'.repeat(43),challenge=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))).toString('base64url');
  const query=new URLSearchParams({client_id:client,redirect_uri:'https://client.test/cb',resource,scope:scope+' offline_access',state:'teacher-state',response_type:'code',code_challenge:challenge,code_challenge_method:'S256'});
  const meta=await (await worker.fetch(new Request(issuer+'/.well-known/oauth-authorization-server'))).json();
  assert.equal(meta.issuer,issuer);assert.equal(meta.authorization_response_iss_parameter_supported,true);
  assert.ok(meta.code_challenge_methods_supported.includes('S256'));
  assert.ok(meta.scopes_supported.includes(scope));assert.ok(!meta.scopes_supported.includes('companion:status'));
  const mixed=new URLSearchParams(query);mixed.set('scope',scope+' companion:control');
  const mixedResponse=await worker.fetch(new Request(issuer+'/authorize?'+mixed));
  assert.equal(mixedResponse.status,302);assert.equal(new URL(mixedResponse.headers.get('location')).searchParams.get('iss'),issuer);
  assert.equal(new URL(mixedResponse.headers.get('location')).searchParams.get('error'),'invalid_scope');
  const deniedPage=await worker.fetch(new Request(issuer+'/authorize?'+query));
  const deniedHandle=(await deniedPage.text()).match(/name="handle" value="([^"]+)"/)[1];
  const denied=await worker.fetch(new Request(issuer+'/authorize',{method:'POST',headers:{cookie:cookie(deniedPage.headers)},body:new URLSearchParams({handle:deniedHandle,decision:'deny'})}));
  const denial=new URL(denied.headers.get('location'));assert.equal(denial.searchParams.get('error'),'access_denied');assert.equal(denial.searchParams.get('iss'),issuer);assert.equal(denial.searchParams.get('state'),'teacher-state');
  const page=await worker.fetch(new Request(issuer+'/authorize?'+query));assert.equal(page.status,200);
  const html=await page.text();assert.match(html,/assigned pinned review files/);assert.doesNotMatch(html,/View Companion status|Allow mouse and keyboard control/);
  const handle=html.match(/name="handle" value="([^"]+)"/)[1];
  const approved=await worker.fetch(new Request(issuer+'/authorize',{method:'POST',headers:{cookie:cookie(page.headers)},body:new URLSearchParams({handle,decision:'approve'})}));
  assert.equal(approved.status,302);
  const state=new URL(approved.headers.get('location')).searchParams.get('state');
  t.mock.method(globalThis,'fetch',async endpoint=>{
    if(endpoint==='https://github.com/login/oauth/access_token')return Response.json({token_type:'bearer',access_token:'fixture-teacher-owner-token-12345'});
    if(endpoint==='https://api.github.com/user')return Response.json({id:123});
    throw Error('unexpected upstream');
  });
  const callback=await worker.fetch(new Request(env.GITHUB_OAUTH_REDIRECT_URI+'?code=fixture-code&state='+state,{headers:{cookie:cookie(approved.headers)}}));assert.equal(callback.status,302);
  const destination=new URL(callback.headers.get('location'));assert.equal(destination.searchParams.get('iss'),issuer);assert.equal(destination.searchParams.get('state'),'teacher-state');
  const code=destination.searchParams.get('code');
  const wrong=await worker.fetch(new Request(meta.token_endpoint,{method:'POST',body:new URLSearchParams({grant_type:'authorization_code',code,code_verifier:'x'.repeat(43),client_id:client,redirect_uri:'https://client.test/cb',resource})}));
  assert.equal(wrong.status,400);assert.equal((await wrong.json()).error,'invalid_grant');
  const token=await worker.fetch(new Request(meta.token_endpoint,{method:'POST',body:new URLSearchParams({grant_type:'authorization_code',code,code_verifier:verifier,client_id:client,redirect_uri:'https://client.test/cb',resource})}));
  assert.equal(token.status,200);
  const access=(await token.json()).access_token;
  const verified=await worker.validateTeacherToken(access);assert.equal(verified.subject,subject);assert.equal(verified.scope,scope);
  assert.equal(await worker.validateToken(resource,access),null);
  assert.ok(await worker.validateTeacherGrant(subject,verified.grantId,verified.tokenId));
  const revoked=await worker.fetch(new Request(meta.revocation_endpoint,{method:'POST',body:new URLSearchParams({token:access,client_id:client,token_type_hint:'access_token'})}));
  assert.equal(revoked.status,200);
  assert.equal(await worker.validateTeacherGrant(subject,verified.grantId,verified.tokenId),null);
});

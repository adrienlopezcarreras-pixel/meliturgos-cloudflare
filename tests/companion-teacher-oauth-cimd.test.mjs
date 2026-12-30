import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
// Simulate the Cloudflare compatibility flag; never use live ChatGPT credentials.
globalThis.Cloudflare={compatibilityFlags:{global_fetch_strictly_public:true}};

// Actual pinned OAuth Provider, only GitHub network and workerd base replaced.
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {shortCircuit:true,url:'data:text/javascript,export class WorkerEntrypoint {}'};
  return next(specifier,context);
}});
const {default:Worker}=await import('../src/companion-auth/index.js');hooks.deregister();
const issuer='https://mel-teacher-auth-preview.example',resource='https://mel-teacher-preview.example/mcp/teacher';
const scope='mel:teacher:review',client='https://chatgpt.com/oauth/client.json',subject='github%3A123';
const cookie=h=>h.getSetCookie().at(-1).split(';')[0];
test('dedicated Teacher real provider CIMD and private_key_jwt with ephemeral RS256 fixture',async t=>{
  const map=new Map(), worker=new Worker();
  const env=worker.env={OAUTH_KV:{
    put:(k,v)=>map.set(k,v),get:(k,o)=>o?.type==='json'||o==='json'?JSON.parse(map.get(k)??'null'):map.get(k)??null,
    delete:k=>map.delete(k),list:({prefix=''}={})=>({keys:[...map.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name})),list_complete:true})},
    MEL_TEACHER_OAUTH_ONLY:'true',MCP_OAUTH_ISOLATED:'true',MCP_OAUTH_ISSUER:issuer,
    MEL_COMPANION_TEACHER_OAUTH_AUDIENCE:resource,MEL_COMPANION_TEACHER_OAUTH_SUBJECT:subject,
    MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID:client,GITHUB_OAUTH_ENABLED:'true',GITHUB_OAUTH_CLIENT_ID:'fixture-client',
    GITHUB_OAUTH_CLIENT_SECRET:'fixture-secret-123456',GITHUB_OWNER_USER_ID:'123',GITHUB_OAUTH_REDIRECT_URI:issuer+'/github/callback'};
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const jwksUri='https://chatgpt.com/oauth/jwks.json',kid='fixture-only';
  const jwk={...publicKey.export({format:'jwk'}),kid,alg:'RS256',use:'sig'};
  const cimd={client_id:client,client_name:'ChatGPT fixture',redirect_uris:['https://chatgpt.com/connector_platform_oauth_redirect'],token_endpoint_auth_method:'private_key_jwt',token_endpoint_auth_methods_supported:['none','private_key_jwt'],grant_types:['authorization_code','refresh_token','urn:ietf:params:oauth:grant-type:jwt-bearer'],response_types:['code'],token_endpoint_auth_signing_alg:'RS256',jwks_uri:jwksUri};
  t.mock.method(globalThis,'fetch',async endpoint=>{
    const url=typeof endpoint==='string'?endpoint:endpoint.url??String(endpoint);
    if(url===client)return Response.json(cimd);
    if(url===jwksUri)return Response.json({keys:[jwk]});
    if(url==='https://github.com/login/oauth/access_token')return Response.json({token_type:'bearer',access_token:'fixture-teacher-owner-token-12345'});
    if(url==='https://api.github.com/user')return Response.json({id:123});
    throw Error('unexpected upstream '+url);
  });
  const assertion=(overrides={})=>{const now=Math.floor(Date.now()/1000),b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
    const data=b64({alg:'RS256',kid,typ:'JWT'})+'.'+b64({iss:client,sub:client,aud:issuer,iat:now,exp:now+60,jti:randomUUID(),...overrides});
    return data+'.'+sign('RSA-SHA256',Buffer.from(data),privateKey).toString('base64url');};
  const signedBody=(params,jwt=assertion())=>new URLSearchParams({...params,client_id:client,client_assertion_type:'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',client_assertion:jwt});
  const verifier='v'.repeat(43),challenge=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))).toString('base64url');
  const query=new URLSearchParams({client_id:client,redirect_uri:'https://chatgpt.com/connector_platform_oauth_redirect',resource,scope:scope+' offline_access',state:'teacher-state',response_type:'code',code_challenge:challenge,code_challenge_method:'S256'});
  const meta=await (await worker.fetch(new Request(issuer+'/.well-known/oauth-authorization-server'))).json();
  assert.equal(meta.client_id_metadata_document_supported,true);assert.ok(meta.token_endpoint_auth_methods_supported.includes('private_key_jwt'));assert.equal(meta.issuer,issuer);assert.equal(meta.authorization_response_iss_parameter_supported,true);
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
  const callback=await worker.fetch(new Request(env.GITHUB_OAUTH_REDIRECT_URI+'?code=fixture-code&state='+state,{headers:{cookie:cookie(approved.headers)}}));assert.equal(callback.status,302);
  const destination=new URL(callback.headers.get('location'));assert.equal(destination.searchParams.get('iss'),issuer);assert.equal(destination.searchParams.get('state'),'teacher-state');
  const code=destination.searchParams.get('code');
  const wrong=await worker.fetch(new Request(meta.token_endpoint,{method:'POST',body:signedBody({grant_type:'authorization_code',code,code_verifier:'x'.repeat(43),redirect_uri:'https://chatgpt.com/connector_platform_oauth_redirect',resource})}));
  assert.equal(wrong.status,400);assert.equal((await wrong.json()).error,'invalid_grant');
  const params={grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:'https://chatgpt.com/connector_platform_oauth_redirect',resource};
  const invalid=await worker.fetch(new Request(meta.token_endpoint,{method:'POST',body:signedBody(params,assertion({aud:'https://wrong.example'}))}));assert.equal(invalid.status,401);
  const validAssertion=assertion();
  const token=await worker.fetch(new Request(meta.token_endpoint,{method:'POST',body:signedBody(params,validAssertion)}));
  assert.equal(token.status,200);
  const first=await token.json(),access=first.access_token;
  const replay=await worker.fetch(new Request(meta.token_endpoint,{method:'POST',body:signedBody({grant_type:'refresh_token',refresh_token:first.refresh_token,resource},validAssertion)}));assert.equal(replay.status,401);
  const fresh=await worker.fetch(new Request(meta.token_endpoint,{method:'POST',body:signedBody({grant_type:'refresh_token',refresh_token:first.refresh_token,resource})}));assert.equal(fresh.status,200);assert.ok((await fresh.json()).access_token);
  const verified=await worker.validateTeacherToken(access);assert.equal(verified.subject,subject);assert.equal(verified.scope,scope);
  assert.equal(await worker.validateToken(resource,access),null);
  assert.ok(await worker.validateTeacherGrant(subject,verified.grantId,verified.tokenId));
  const revoked=await worker.fetch(new Request(meta.revocation_endpoint,{method:'POST',body:signedBody({token:access,token_type_hint:'access_token'})}));
  assert.equal(revoked.status,200);
  assert.equal(await worker.validateTeacherGrant(subject,verified.grantId,verified.tokenId),null);
});

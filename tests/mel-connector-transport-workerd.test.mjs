import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';

// Outbound calls terminate at the in-process fixture. No live provider,
// credentials or inference are used. Request construction runs in workerd.
test('MEL connectors reject redirects on Workers without forwarding authorization, payloads or retrying', {timeout:60000},async t=>{
  const compiled=await build({stdin:{resolveDir:fileURLToPath(new URL('..',import.meta.url)),contents:`
    import {testConnection} from './src/connectors/sdk.js';
    import {createConnector} from './src/connectors/wordpress.js';
    import {WebTool} from './src/services/web-tool.js';
    import {createHttpChatAdapter,createGeminiChatAdapter} from './src/augmentio/http-chat-adapter.js';
    import {CapabilityBus} from './src/capabilities/capability-bus.js';
    import {registerGoogleContactsCapabilities} from './src/capabilities/google-contacts-capabilities.js';
    import {registerGoogleDriveCapabilities} from './src/capabilities/google-drive-capabilities.js';
    import {registerGoogleWorkspaceCapabilities} from './src/capabilities/google-workspace-capabilities.js';
    import {registerMicrosoftWorkspaceCapabilities} from './src/capabilities/microsoft-workspace-capabilities.js';
    export default {async fetch(request){
      const mode=new URL(request.url).pathname;
      if(mode==='/workspace'){
        const bus=new CapabilityBus();
        const owner={owner:'fixture',requestId:'readonly',permissions:[
          'google.gmail.read','google.contacts.read','google.drive.read','microsoft.mail.read'
        ]};
        const options={env:{MELITURGOS_USER:owner.owner},resolveAccessToken:async()=> 'fixture-value'};
        for(const register of [registerGoogleContactsCapabilities,registerGoogleDriveCapabilities,
          registerGoogleWorkspaceCapabilities,registerMicrosoftWorkspaceCapabilities])register(bus,options);
        const out=[];
        for(const id of ['contacts.list','drive.files.list','gmail.messages.search','outlook.messages.search']){
          const input=id.endsWith('.search')?{query:'sample',limit:1}:{limit:1};
          try{await bus.execute(id,input,owner);out.push('OK');}
          catch(error){out.push('FAILED');}
        }
        return Response.json(out);
      }
      const origin='https://provider.example';
      const env={AUTH:'fixture-value',GEMINI_API_KEY:'fixture-value',...(mode==='/local'?{MEL_INFERENCE:'LOCAL_ONLY'}:{})};
      const web=new WebTool({origins:[origin]});
      const test=()=>testConnection({id:'probe',auth_type:'API_KEY',capabilities:[],secret_references:['AUTH'],probe:origin+'/probe'},{mode:'REAL',env});
      const http=createHttpChatAdapter({id:'fixture',providerId:'fixture',modelId:'fixture',endpoint:origin+'/model',env,secretEnv:'AUTH'});
      const gemini=createGeminiChatAdapter({env});
      const prompt={input:'fixture-input'};
      const probes=[()=>http.invoke(prompt),()=>gemini.invoke(prompt)];
      if(mode!=='/local')probes.push(async()=>{
        if((await test()).STATUS!=='CONNECTED')throw Error('PROBE_REJECTED');
      },async()=>web.cite(await web.fetch(origin+'/web')),()=>createConnector({}).execute('wordpress.public.posts.read'));
      const results=[];
      for(const check of probes){
        try{await check();results.push('OK');}
        catch(error){results.push(error?.code==='LOCAL_ONLY_CLOUD_INFERENCE_DENIED'?'LOCAL':'FAILED');}
      }
      return Response.json(results);
    }};
  `},bundle:true,write:false,format:'esm',platform:'browser',target:'es2022'});
  const calls=[];
  let location=0;
  const mf=new Miniflare(convertV4MiniflareOptions({
    modules:true,compatibilityDate:'2026-09-04',cf:false,script:compiled.outputFiles[0].text,
    outboundService:async request=>{
      const url=new URL(request.url);
      calls.push({host:url.hostname,method:request.method});
      if(location)return Response.redirect('https://foreign.invalid/redirected',location);
      if(url.pathname==='/model')return Response.json({choices:[{message:{content:'ok'}}]});
      if(url.hostname==='generativelanguage.googleapis.com')return Response.json({candidates:[{content:{parts:[{text:'ok'}]}}]});
      if(url.hostname==='verite-interdite.fr')return Response.json([]);
      if(request.method==='GET'&&request.headers.get('authorization')==='Bearer fixture-value'&&
        ['people.googleapis.com','www.googleapis.com','gmail.googleapis.com','graph.microsoft.com'].includes(url.hostname))
        return Response.json({connections:[],files:[],messages:[],value:[]});
      return new Response('ok');
    }
  }));
  t.after(()=>mf.dispose());
  const run=async path=>await (await mf.dispatchFetch('https://mel.example/'+path)).json();
  assert.deepEqual(await run('local'),['LOCAL','LOCAL']);
  assert.equal(calls.length,0);
  assert.deepEqual(await run('allowed'),Array(5).fill('OK'));
  assert.equal(calls.length,5);
  const reference=calls.splice(0);
  assert.deepEqual(reference.map(v=>v.method),['POST','POST','GET','GET','GET']);
  for(const status of [301,302,303,307,308]){
    location=status;
    assert.deepEqual(await run('blocked'),Array(5).fill('FAILED'));
    assert.deepEqual(calls.splice(0),reference);
  }
  location=0;
  assert.deepEqual(await run('workspace'),Array(4).fill('OK'));
  assert.ok(calls.length>=4&&calls.every(c=>c.method==='GET'));
  calls.length=0;
  location=307;
  assert.deepEqual(await run('workspace'),Array(4).fill('FAILED'));
  assert.ok(calls.length>=4&&calls.every(c=>c.method==='GET'&&c.host!=='foreign.invalid'));
});

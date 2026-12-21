import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

// Real Workers Request, fetch, redirects and capability bus. Only outbound
// answers are fixtures. No account, external requests or model are involved.
test('CORE and MAX2 can inspect the pinned GitHub repository from workerd without following redirects', {timeout:60000}, async t=>{
  const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
  const config=JSON.parse(read('wrangler.jsonc'));
  const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare';
  const base='https://api.github.com/repos/'+repository;
  const sha='a'.repeat(40), tree='b'.repeat(40), path='src/proof.js';
  const calls=[];
  let redirect=false;
  const script=`
    import {CapabilityBus} from './src/capabilities/capability-bus.js';
    import {registerPlatformReadCapabilities} from './src/capabilities/platform-read-capabilities.js';
    import {observeDevelopment} from './src/diagnostics/core-development.js';
    import {createMax2ApprovedPathExists} from './src/evolution/max2-approved-path-existence.js';
    export default {async fetch(){
      const env={MEL_GITHUB_REPOSITORY:'${repository}',MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_DEPLOYED_GIT_SHA:'${sha}',MEL_GITHUB_TOKEN:'fixture'};
      const bus=new CapabilityBus();
      registerPlatformReadCapabilities(bus,{env});
      const owner={owner:'fixture',permissions:[],requestId:'readonly'};
      const exists=createMax2ApprovedPathExists({repository:env.MEL_GITHUB_REPOSITORY,pinnedSha:env.MEL_DEPLOYED_GIT_SHA,token:'fixture',indexImports:true});
      const [repo,runs,development,present,missing]=await Promise.all([
        bus.execute('github.repository.read',{prefer_live:true},owner).catch(()=>null),
        bus.execute('github.actions.runs.read',{limit:1},owner).catch(()=>null),
        observeDevelopment(env,null,Date.now()),
        exists('${path}').catch(()=>null),
        exists('src/missing.js').catch(()=>null)
      ]);
      return Response.json({direct:repo?.transport==='direct-github-api',runs:runs?.count??null,main:development?.main??null,present,missing});
    }};
  `;
  const files=['capabilities/capability-bus','capabilities/platform-read-capabilities','capabilities/github-code-capabilities',
    'security/approval-gates','security/permissions','security/validation','core/contracts',
    'diagnostics/core-development','diagnostics/core-release-evidence','diagnostics/core-reader-sample','evolution/max2-approved-path-existence',
    'platform/github-action-relay','platform/cloudflare-api-relay'];
  const mf=new Miniflare(convertV4MiniflareOptions({
    cf:false,compatibilityDate:config.compatibility_date,compatibilityFlags:config.compatibility_flags,
    modules:[{type:'ESModule',path:'fixture.js',contents:script},...files.map(name=>{
      const path='src/'+name+'.js';
      return {type:'ESModule',path,contents:read(path)};
    })],
    outboundService:async req=>{
      calls.push({url:req.url,verb:req.method});
      if(redirect)return req.url.startsWith(base)?Response.redirect('https://invalid.example/blocked',307):Response.json({id:42,full_name:repository});
      if(req.url===base)return Response.json({id:42,full_name:repository});
      if(req.url.startsWith(base+'/actions/runs?'))return Response.json({workflow_runs:[{id:7,head_sha:sha}]});
      if(req.url===base+'/git/ref/heads/main')return Response.json({ref:'refs/heads/main',object:{type:'commit',sha}});
      if(req.url.startsWith(base+'/pulls?'))return Response.json([]);
      if(req.url===base+'/git/commits/'+sha)return Response.json({sha,tree:{sha:tree}});
      if(req.url===base+'/git/trees/'+tree+'?recursive=1')return Response.json({sha:tree,truncated:false,tree:[
        {type:'blob',mode:'100644',size:19,sha:'c'.repeat(40),path}
      ]});
      if(req.url===base+'/contents/src/missing.js?ref='+sha)return new Response(null,{status:404});
      if(req.url===base+'/commits/'+sha)return Response.json({sha});
      return new Response(null,{status:503});
    }
  }));
  t.after(()=>mf.dispose());
  const run=async()=>await (await mf.dispatchFetch('https://mel.example/')).json();
  assert.deepEqual(await run(),{direct:true,runs:1,main:sha,present:true,missing:false});
  assert.equal(calls.filter(c=>c.url===base).length,1);
  assert.equal(calls.filter(c=>c.url.endsWith('/git/commits/'+sha)).length,1);
  assert.ok(calls.every(c=>!c.url.includes('/contents/'+path)));
  redirect=true;
  const before=calls.length;
  assert.deepEqual(await run(),{direct:false,runs:null,main:null,present:null,missing:null});
  assert.ok(calls.length>before);
  assert.ok(calls.every(c=>c.verb==='GET'&&(c.url===base||c.url.startsWith(base+'/'))));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {createGen2Runtime} from '../src/core/orchestrator/gen2-runtime.js';
import {checkCoreReaders,readCoreReaderCheck} from '../src/diagnostics/core-reader-check.js';
import {readCoreSupervision} from '../src/diagnostics/core-supervision.js';

const repo='adrienlopezcarreras-pixel/meliturgos-cloudflare',sha='a'.repeat(40);
const path='src/evolution/semantic-intent.js',code='// private test fragment\nexport async function classifySemanticOwnerIntent(){}\n';
async function setup(t){
 const DB=sqliteD1({maintenanceFence:true});
 t.after(()=>DB.close());
 let time=Date.now();
 const traffic=[],audit=[];
 const fixture={};
 const control={paused:false,max_autonomy:true,source:'owner-release-command',launch_approved_sha:sha,
  owner_control_version:time-2,launch_gate_digest:'f'.repeat(64),updated_at:time-2};
 const write=(values={})=>DB.prepare("INSERT OR REPLACE INTO dev_bridge_state VALUES(?,?,?,?)")
   .bind('mel-autonomy-control',control.updated_at,'MAX_AUTONOMY',JSON.stringify({...control,...values})).run();
 await write();
 const get=async(url,options={})=>{
  const u=new URL(String(url));
  traffic.push([u.hostname,u.pathname,options.method||'GET']);
  if(fixture.onRead)await fixture.onRead();
  if(fixture.offline)throw Error('private upstream error');
  if(u.hostname==='raw.githubusercontent.com')return new Response(code);
  if(u.pathname.includes('/git/ref/'))return Response.json({object:{sha}});
  if(u.pathname.includes('/git/trees/'))return Response.json({truncated:false,tree:[{type:'blob',path,size:500}]});
  if(u.pathname.includes('/contents/'))return Response.json({sha:'blob',content:btoa(code),encoding:'base64'});
  if(u.pathname.endsWith('/'+repo)){
   if(fixture.refusal)return Response.json({message:'private upstream error'},{status:fixture.refusal});
   return Response.json({id:42,name:'repo',full_name:repo,default_branch:'main'});
  }
  return new Response('absent',{status:404});
 };
 const env={DB,MEL_GITHUB_REPOSITORY:repo,MEL_DEPLOYED_GIT_SHA:sha,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
  MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_GITHUB_FETCH:get,MEL_PLATFORM_FETCH:get,
  AI:{run(){throw Error('NO_AI')}}};
 const runtime=()=>createGen2Runtime({env,audit:async event=>audit.push(event)}).bus;
 return Object.assign(fixture,{DB,env,write,traffic,audit,clock:(n=0)=>time+=n,
  tick:()=>checkCoreReaders(env,runtime,()=>time),read:()=>readCoreReaderCheck(DB,time,sha)});
}

test('a failed live repository check explains the actual refusal without revealing the provider response',async t=>{
 const f=await setup(t);
 for(const [status,reason,description] of [[302,'REDIRECT_REJECTED',/redirigée/],[401,'AUTHENTICATION',/authentification/],[403,'ACCESS_DENIED',/refusé/],
    [429,'RATE_LIMIT',/limite de requêtes/],[404,'NOT_FOUND',/introuvable/],[503,'UNAVAILABLE',/indisponible/]]){
  f.refusal=status;
  assert.equal(await f.tick(),'INCOMPLETE');
  const view=await f.read();
  assert.match(view.text,description);
  const row=await f.DB.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='runtime-watchdog:core:code-sample'").first();
  const data=JSON.parse(row.metadata_json);
  assert.equal(data.repository_issue,reason);
  assert.equal(data.repository_live,false);
  assert.equal(data.read,true);
  assert.equal(data.search_complete,true);
  assert.doesNotMatch(JSON.stringify({row,view}),/private|api.github|classifySemanticOwnerIntent/);
  f.clock(600000);
 }
 f.refusal=null;
 assert.equal(await f.tick(),'MATCHED');
 assert.equal((await f.read()).matched,true);
});

test('overlapping cron deliveries read exactly one pinned sample and never publish source or promote a roadmap',async t=>{
 const f=await setup(t);
 const attempts=await Promise.all(Array.from({length:32},f.tick));
 assert.equal(attempts.filter(x=>x==='MATCHED').length,1,JSON.stringify(attempts));
 assert.equal(attempts.filter(x=>x==='SKIPPED').length,31);
 assert.equal(f.audit.filter(r=>r.status==='SUCCEEDED').length,3);
 assert.ok(f.traffic.every(([host,,method])=>method==='GET'&&['api.github.com','raw.githubusercontent.com'].includes(host)));
 const count=f.traffic.length;
 const sample=await f.read();
 assert.ok(sample?.matched);assert.equal(sample.scope,'single-file');
 const report=await readCoreSupervision(f.DB,f.clock(),sha);
 assert.deepEqual(report.code_sample,sample);
 assert.match(report.lines.join(' '),/Lecture et recherche concordantes/);
 const stored=await f.DB.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='runtime-watchdog:core:code-sample'").first();
 assert.doesNotMatch(JSON.stringify({stored,sample}),/private|classifySemanticOwnerIntent|DONE_VERIFIED/);
 f.clock(1799999);assert.equal(await f.tick(),'SKIPPED');assert.equal(f.traffic.length,count);
 f.clock(1);assert.equal(await f.read(),null);
 f.offline=true;
 assert.equal(await f.tick(),'INCOMPLETE');
 assert.equal((await f.read()).matched,false);
 f.offline=false;f.clock(599999);assert.equal(await f.tick(),'SKIPPED');
 f.clock(1);assert.equal(await f.tick(),'MATCHED');
 await f.write({owner_control_version:f.clock()});
 assert.equal(await f.read(),null);
});

test('owner stop or maintenance before sampling causes no traffic and a changed owner invalidates the result',async t=>{
 const f=await setup(t);
 for(const patch of [{paused:true},{owner_stopped:true},{launch_gate_digest:null},{launch_approved_sha:'b'.repeat(40)},{repair:{invalid:true}}]){
  await f.write(patch);assert.equal(await f.tick(),'SKIPPED');
 }
 await f.write();
 await f.DB.prepare("INSERT OR REPLACE INTO dev_bridge_state VALUES('mel-global-maintenance-fence',?,'PAUSED','{}')").bind(f.clock()).run();
 assert.equal(await f.tick(),'SKIPPED');
 assert.equal(f.traffic.length,0);
 await f.DB.prepare("UPDATE dev_bridge_state SET status='CLEAR' WHERE bridge_id='mel-global-maintenance-fence'").run();
 f.onRead=()=>f.write({owner_stopped:true,updated_at:f.clock(1)});
 assert.equal(await f.tick(),'DISCARDED');
 assert.equal(await f.read(),null);
 f.onRead=null;
 await f.write();f.clock(120000);
 assert.equal(await f.tick(),'MATCHED');
});

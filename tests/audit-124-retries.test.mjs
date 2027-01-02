import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {retryPendingSubmissions} from '../src/revenue/work-schedule.js';
import {buildShardVaultMemoryPayload} from '../src/continuity/shardvault-memory-export.js';
import {importChatGPTArchive} from '../src/persistence/chatgpt-archive-importer.js';

test('T04 identical failures rotate without extending the 72h window or overwriting a receipt',async t=>{
  const DB=sqliteD1({maintenanceFence:true}),now=Date.UTC(2027,0,2),seen=[];
  t.after(()=>DB.close());
  await DB.prepare('CREATE TABLE mel_work_cycles(id TEXT PRIMARY KEY,state TEXT,result TEXT, updated_at TEXT)').run();
  for(let i=0;i<13;i++)await DB.prepare("INSERT INTO mel_work_cycles VALUES (?,'COMPLETE',?,?)")
    .bind('r'+i,JSON.stringify({artifactId:'a'+i,submission:'QUEUE_FAILED'}),new Date(now-72*3600000+i*3600000).toISOString()).run();
  const queue=async(_,x)=>{seen.push(x.artifactId);return {status:'QUEUE_FAILED'}};
  await retryPendingSubmissions({DB},{now,queue});
  assert.equal(seen.length,10);
  assert.ok(!seen.includes('a0'));
  await retryPendingSubmissions({DB},{now:now+1000,queue});
  assert.deepEqual(seen.slice(10,12),['a11','a12']);
  seen.length=0;
  await retryPendingSubmissions({DB},{now:now+11*3600000,queue:async(_,x)=>{
    await DB.prepare("UPDATE mel_work_cycles SET result=? WHERE id='r12'").bind('{"submission":"SUBMITTED"}').run();
    return queue(_,x);
  }});
  assert.deepEqual(seen,['a12']);
  assert.equal(JSON.parse((await DB.prepare("SELECT result FROM mel_work_cycles WHERE id='r12'").first()).result).submission,'SUBMITTED');
});

test('S06 full 25000-row export is ordered and overflow cannot be silently truncated',async t=>{
  const DB=sqliteD1();
  t.after(()=>DB.close());
  for(const name of ['memories','conversations','archive_messages'])await DB.prepare('CREATE TABLE '+name+' (id INTEGER PRIMARY KEY, metadata_json TEXT)').run();
  await DB.prepare('WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<25000) INSERT INTO memories(id) SELECT i FROM seq').run();
  const m=await buildShardVaultMemoryPayload({DB});
  assert.equal(m.coverage.tables.memories.total,25000);
  assert.ok(m.memories.every((v,i)=>v.id===i+1));
  await DB.prepare('INSERT INTO memories(id) VALUES(25001)').run();
  await assert.rejects(buildShardVaultMemoryPayload({DB}),/SHARDVAULT_TABLE_LIMIT/);
});

const fixture={id:'fixture',title:'fixture',collector:{totalMessages:3,partial:false},
  messages:['a','b','c'].map(id=>({id,role:'user',content:'body '+id}))};
async function collector(fetch){
  const source=await readFile(new URL('../browser-companion/chatgpt-collector/background.js',import.meta.url),'utf8');
  const fn=source.slice(source.indexOf('async function sendConversation('),source.indexOf('async function historyUrls('));
  return new Function('fetch','config','auth','withTimeout','codedError','NETWORK_TIMEOUT_MS',fn+'; return sendConversation')(
    fetch,async()=>({endpoint:'https://mel.invalid',username:'fixture',password:'fixture'}),()=>'',task=>task,code=>new Error(code),30000);
}
test('A08 collector retries only the rejected message after HTTP 207 with the original expected total',async t=>{
  const DB=sqliteD1(),env={DB,MELITURGOS_USER:'fixture'},seen=[];
  t.after(()=>DB.close());
  await importChatGPTArchive(env,[{...fixture,id:'init',messages:[fixture.messages[0]]}]);
  await DB.prepare("CREATE TRIGGER reject_one BEFORE INSERT ON archive_messages WHEN NEW.id='chatgpt:fixture:b' BEGIN SELECT RAISE(FAIL,'simulate'); END").run();
  const send=await collector(async(_,options)=>{
    const {archive}=JSON.parse(options.body);
    seen.push(archive[0].messages.map(m=>m.id));
    assert.equal(archive[0].collector.totalMessages,3);
    const result=await importChatGPTArchive(env,archive);
    if(seen.length===1){
      assert.deepEqual(result.rejected,[{conversation_id:'fixture',message_id:'b'}]);
      await DB.prepare('DROP TRIGGER reject_one').run();
    }
    return Response.json(result,{status:result.ok?200:207});
  });
  const result=await send(fixture);
  assert.deepEqual(seen,[['a','b','c'],['b']]);
  assert.equal(result.inserted,3);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM archive_messages WHERE conversation_id='chatgpt:fixture'").first()).n,3);
});
test('A08 partial, unrelated or ambiguous rejections never become successful imports',async()=>{
  for(const rejected of [[],[{conversation_id:'other',message_id:'a'}],[{conversation_id:'fixture',message_id:'unknown'}]]){
    let calls=0;
    const send=await collector(async()=>{calls++;return Response.json({ok:false,failed:1,messages:3,rejected,rejected_truncated:false},{status:207})});
    await assert.rejects(send(fixture),/MEL_IMPORT_INCOMPLETE/);
    assert.equal(calls,1);
  }
});

test('U14 simulated Google and Pipedream withdrawal, refusal and reconnection',async()=>{
  const {createGoogleOAuthRuntime}=await import('../src/connectors/google-oauth-runtime.js');
  const {listPipedreamRuntimeAccounts}=await import('../src/connectors/pipedream-runtime.js');
  const DB=sqliteD1(),ctx={owner:'fixture'},connector_id='gmail';
  try{
   const env={DB,GOOGLE_OAUTH_CLIENT_ID:'test-only',GOOGLE_OAUTH_CLIENT_SECRET:'fixture',MEL_PUBLIC_ORIGIN:'https://mel.invalid',MEL_OAUTH_ENCRYPTION_KEY_ID:'fixture',MEL_OAUTH_ENCRYPTION_KEY_B64:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64')};
   let allow=true;
   const runtime=createGoogleOAuthRuntime({env,fetcher:async url=>String(url).endsWith('/revoke')?Response.json({}):allow?Response.json({access_token:'fake',refresh_token:'dummy',expires_in:3600,scope:'https://www.googleapis.com/auth/gmail.readonly',token_type:'Bearer'}):Response.json({error:'access_denied'},{status:403})});
   const connect=async()=>{const {authorization_url}=await runtime.oauth.begin({connector_id,optional_scopes:[]},ctx);
   return runtime.oauth.callback({connector_id,state:new URL(authorization_url).searchParams.get('state'),code:'simulated'},ctx)};
   assert.equal((await connect()).authorized,true);
   assert.equal((await runtime.oauth.revoke({connector_id},ctx)).revoked,true);
   allow=false;await assert.rejects(connect());assert.equal((await runtime.status(connector_id,ctx)).authorized,false);
   allow=true;assert.equal((await connect()).authorized,true);assert.equal((await runtime.status(connector_id,ctx)).authorized,true);

  }finally{DB.close()}
  const conf={project_id:'proj_demo123',client_id:'test',client_secret:'fixture',environment:'development'};
  for(const state of ['linked','absent','denied','linked']){
   const check=()=>listPipedreamRuntimeAccounts(conf,'fixture',{fetcher:async url=>state==='denied'?Response.json({error:'unauthorized'},{status:401}):String(url).endsWith('/v1/oauth/token')?Response.json({access_token:'dummy'}):Response.json({data:state==='linked'?[{id:'apn_calendar',healthy:true,app:{name_slug:'google_calendar'}}]:[]})});
   if(state==='denied')await assert.rejects(check());else assert.equal((await check()).accounts.length,state==='linked'?1:0);

  }
});

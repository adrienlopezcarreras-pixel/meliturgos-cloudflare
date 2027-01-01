// Diagnostic hors ligne. Les réponses affichées décrivent le code testé, sans figer ses défauts.
import {readFile} from 'node:fs/promises';
import {sqliteD1} from '../tests/helpers/sqlite-d1.mjs';
import {createConversationService} from '../src/conversations/conversation-service.js';
import worker from '../src/index.js';
const DB=sqliteD1();
try{
  const env={DB,MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'fixture-password'};
  const post=async(path,body,headers={})=>worker.fetch(new Request('https://mel.invalid/api/android/v1/'+path,{
    method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)
  }),env);
  const {code}=await (await post('pair-code',{},{authorization:'Basic '+Buffer.from('owner:fixture-password').toString('base64')})).json();
  const pair=await (await post('pair',{pair_code:code,device_id:'android-test-w2',name:'Test',app_version:'0.1.0',protocol_version:'1.0'})).json();
  if(!pair.token)throw Error('Échec appairage fixture');
  const save=async()=>{
    const res=await post('chat',{record_context:true,conversation_id:'w2',context_messages:Array.from({length:10},(_,i)=>({id:'local-user-'+i,role:'user',content:'Test '+i}))},
      {authorization:'Bearer '+pair.token,'x-mel-device-id':pair.device_id});
    const {ok,recorded}=await res.json();
    console.log('10 lignes',res.status,ok,recorded);
  };
  await save();
  const service=createConversationService(env);
  await service.migrate();
  await DB.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10001) INSERT INTO archive_messages(id,conversation_id,role,content,timestamp) SELECT 'm'||i,'sync','user','test',i FROM n").run();
  const page=await service.getSyncMessages('android-test-w2','sync');
  console.log('sync',page.messages.length,'has_more',page.has_more);
  const prepare=DB.prepare.bind(DB);
  DB.prepare=q=>{if(/schema_migrations/i.test(q))throw Error('fixture offline');return prepare(q)};
  await save();
}finally{DB.close()}
const source=await readFile('browser-companion/chatgpt-collector/background.js','utf8');
const fragment=source.slice(source.indexOf('async function state()'),source.indexOf('async function runnerState()'));
let local={};
const save=new Function('api','DEFAULT',fragment+';return save')({storage:{local:{
  get:async()=>structuredClone(local),set:async value=>{local=structuredClone(value)}
}}},{});
await Promise.all([save({paused:true}),save({progress:42})]);
console.log('collecteur',local.melCollectorState.paused,local.melCollectorState.progress);

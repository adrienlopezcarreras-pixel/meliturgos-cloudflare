// Diagnostic reproductible sans accès à D1 ni aux archives du propriétaire.
import {sqliteD1} from '../tests/helpers/sqlite-d1.mjs';
import {createConversationService} from '../src/conversations/conversation-service.js';
import {createMemoryService} from '../src/memory/memory-service.js';
import {GEN2_SCHEMA} from '../src/persistence/gen2-schema.js';
import {RAGService} from '../src/search/rag-service.js';
import worker from '../src/ui-entry.js';
const DB=sqliteD1(),env={DB,MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'fixture-password'};
try{
  const service=createConversationService(env);
  await service.migrate();
  const sql=[],prepare=DB.prepare.bind(DB);
  DB.prepare=q=>{sql.push(q.trim());return prepare(q)};
  for(let i=0;i<101;i++)await DB.prepare('INSERT INTO conversations(id,owner,status,created_at,updated_at) VALUES(?,?,?,?,?)').bind('c'+i,'owner',i?'archived':'active',1,i+1).run();
  for(let i=1;i<=1001;i++)await DB.prepare("INSERT INTO archive_messages(id,conversation_id,role,content,timestamp) VALUES(?,'c0','user',?,?)").bind('m'+i,'message '+i,i).run();
  sql.length=0;
  const list=await createConversationService(env).list({owner:'owner'});
  console.log('list',list.length,'actives',list.filter(c=>c.status==='active').length,'instructions',sql.length);
  sql.length=0;
  await service.list({owner:'owner'});
  console.log('réutilisation',sql.length);
  const messages=await service.listMessages({conversationId:'c0'});
  console.log('messages',messages.length,messages[0]?.id,messages.at(-1)?.id);
  for(const path of ['latest','by-id?id=c0']){
    const res=await worker.fetch(new Request('https://mel.invalid/api/mel/conversations/'+path,{headers:{authorization:'Basic '+Buffer.from('owner:fixture-password').toString('base64')}}),env,{waitUntil(){}});
    const data=await res.json();
    console.log(path,res.status,data.conversation?.id,data.conversation?.status,data.messages?.length,data.messages?.[0]?.id,data.messages?.at(-1)?.id);
  }
  await DB.prepare(GEN2_SCHEMA.find(q=>q.startsWith('CREATE TABLE IF NOT EXISTS memories ('))).run();
  const memory=createMemoryService(DB);
  for(const count of [100,512,1025]){
    await DB.prepare('DELETE FROM memories').run();
    for(let i=0;i<count;i++)await DB.prepare("INSERT INTO memories(created_at,kind,content) VALUES(1,'fact',?)").bind('Mémoire exemple '+i).run();
    await DB.prepare("INSERT INTO memory_candidates(id,conversation_id,message_id,content,confidence,source,created_at) VALUES(?,'c0',?,?,1,'chat',1)").bind('k'+count,'m'+count,'Mon animal préféré est le dauphin '+count).run();
    sql.length=0;
    await memory.confirm({candidateIds:['k'+count]});
    console.log(count,'pages de confirmation',sql.filter(q=>q.includes('LIMIT 512')).length);
  }
  await memory.search({query:'absent'});
  const search=sql.at(-1);
  console.log((await DB.prepare('EXPLAIN QUERY PLAN '+search).bind('absent',...Array((search.match(/\?/g)||[]).length-2).fill(Date.now()),12).all()).results.map(r=>r.detail));
  await DB.prepare("UPDATE archive_messages SET provenance='chatgpt_export',content='IA ÉTÉ vacances' WHERE id='m1'").run();
  for(const term of ['IA','été','vacances']){
    const result=await RAGService.searchCollector(DB,'owner',term);
    console.log('collector',term,result.total);
  }
  for(const date of [0,Date.now()+1000]){
    await DB.prepare("DELETE FROM memories WHERE content='automobile'").run();
    await DB.prepare("INSERT INTO memories(created_at,content) VALUES(?,'automobile')").bind(date).run();
    let seen=[];
    const result=await RAGService.searchHybrid(DB,'owner','voiture',{sources:['memories'],semanticProvider:async({documents})=>{
      seen=documents;return documents.map(doc=>doc.includes('automobile')?1:0);
    }});
    console.log('cible',date?'récente':'ancienne','documents',seen.length,'présente',seen.some(d=>d.includes('automobile')),'retour',result.total);
  }
  const offline=createMemoryService({prepare(){throw Error('offline')}});
  const result=await offline.retrieve({owner:'owner',query:'voiture',sources:['memories']});
  console.log('indisponible',result.total,result.sources_consulted,result.partial);
}finally{DB.close()}

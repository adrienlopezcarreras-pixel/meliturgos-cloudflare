import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { prepareGen2 } from '../src/persistence/gen2-schema.js';
import { importChatGPTArchive } from '../src/persistence/chatgpt-archive-importer.js';
import { createDefaultCapabilityBus } from '../src/capabilities/default-bus.js';
import { ROADMAP_RECERTIFICATION_PROFILES, withRuntimeRecertification } from '../src/roadmap/runtime-recertification.js';
import { ROADMAP_PROOF_SOURCES, classifyRoadmapItem } from '../src/roadmap/roadmap-truth.js';

const CAP='memory.unified-operational.verify',OWNER='proof-owner',WORD='memsixcobalt';
async function fixture(t, {archiveOwner=OWNER,archiveRole='user',validUntil=null,validFrom=null,archive=true,memory=true}={}) {
  const DB=sqliteD1();t.after(()=>DB.close());await prepareGen2(DB);
  if(archive) await importChatGPTArchive({DB,MELITURGOS_USER:archiveOwner},[{
    id:'mem06-proof',title:'Proof fixture',messages:[{id:'m1',role:archiveRole,content:WORD+' archived decision',timestamp:100}],
  }],{preview:false});
  if(memory) await DB.prepare(`INSERT INTO memories(created_at,kind,content,valid_from,valid_until,source,provenance)
    VALUES(?,?,?,?,?,?,?)`).bind(Date.now(),'fact',WORD+' cognitive decision',validFrom,validUntil,'explicit_user','fixture').run();
  const audit=[];let aiCalls=0;
  const bus=createDefaultCapabilityBus({env:{DB,MELITURGOS_USER:OWNER,AI:{async run(){aiCalls++;throw Error('NO_AI');}}},audit:async e=>audit.push(e)});
  return {DB,bus,audit,aiCalls:()=>aiCalls,run:()=>bus.execute(CAP,{}, {owner:'mel-autonomy',permissions:[]})};
}
test('MEL-MEM-06 live diagnostic retrieves both real sources without modifying data or exposing content',async t=>{
  const f=await fixture(t);
  const counts=async()=>Promise.all(['memories','archive_messages','memory_candidates'].map(table=>f.DB.prepare('SELECT COUNT(*) AS n FROM '+table).first()));
  const before=await counts();
  assert.deepEqual(await f.run(),{ok:true,archive_records:1,memory_records:1});
  assert.deepEqual(await counts(),before);
  assert.equal(f.aiCalls(),0);
  assert.ok(f.audit.some(e=>e.capability===CAP&&e.status==='SUCCEEDED'));
});
for(const [name,opts] of [
  ['foreign archive',{archiveOwner:'other-owner'}],['ownerless archive',{archiveOwner:''}],
  ['assistant-only archive',{archiveRole:'assistant'}],['expired memory',{validUntil:Date.now()-1000}],
  ['future memory',{validFrom:Date.now()+3600000}],['missing archive',{archive:false}],['missing memory',{memory:false}],
]) test('MEL-MEM-06 fails closed: '+name,async t=>{
  const f=await fixture(t,opts);
  await assert.rejects(f.run,{code:'UNIFIED_MEMORY_PROOF_INSUFFICIENT_DATA'});
  assert.equal(f.audit.some(e=>e.capability===CAP&&e.status==='SUCCEEDED'),false);
});
test('MEL-MEM-06 requires a DB and configured owner; arbitrary caller cannot supply one',async()=>{
  await assert.rejects(()=>createDefaultCapabilityBus({env:{}}).execute(CAP,{}, {owner:OWNER,permissions:[]}),{code:'UNIFIED_MEMORY_PROOF_DB_UNAVAILABLE'});
  await assert.rejects(()=>createDefaultCapabilityBus({env:{DB:{prepare(){throw Error('unexpected query')}}}}).execute(CAP,{}, {owner:OWNER,permissions:[]}),{code:'UNIFIED_MEMORY_PROOF_OWNER_REQUIRED'});
});
test('MEL-MEM-06 is scheduled as real recertification and registration alone never certifies it',()=>{
  assert.equal(ROADMAP_RECERTIFICATION_PROFILES['MEL-MEM-06'],CAP);
  assert.deepEqual(ROADMAP_PROOF_SOURCES['MEL-MEM-06'],{capabilities:[CAP]});
  const item={id:'MEL-MEM-06',status:'DONE_VERIFIED',priority:'P0'};
  const mapped=withRuntimeRecertification([item],{available:true,items:{[item.id]:{truth:'UNPROVEN'}}});
  assert.equal(mapped.length,1);assert.equal(mapped[0].mode,'VERIFY_RUNTIME');
  assert.equal(classifyRoadmapItem(item.id,{capabilities:new Map(),computer:new Map()}).truth,'UNPROVEN');
});

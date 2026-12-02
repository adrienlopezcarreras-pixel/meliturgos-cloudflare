import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { createProjectHub, planProjectResume, normalizeProjectMutation } from '../src/via-one/project-hub.js';
import { createD1ProjectHubStore } from '../src/via-one/d1-project-hub-store.js';

const checkpoint={object_id:'object-1',sha256:'a'.repeat(64),size:123,format:'via-project-v1'};
const mutation=(op='op-1',expected_revision=0,title='Example')=>({project_id:'project-1',operation_id:op,expected_revision,draft:{title,type:'document',state:'active',module_id:'editor',capability_id:'studio.magazine.edit',checkpoint}});
const alice={tenant_id:'tenant-1',workspace_id:'workspace-1',owner_id:'alice'};
const bob={...alice,owner_id:'bob'};
const otherTenant={...alice,tenant_id:'tenant-2'};
const otherSpace={...alice,workspace_id:'workspace-2'};
function hub(db){
  // Test authorization only. Production must supply a real authenticated Broker port.
  return createProjectHub({store:createD1ProjectHubStore(db),authorize:async context=>context.allowed===true?context.scope:null,now:()=>1234});
}
const ctx=scope=>({allowed:true,scope});
test('durable revisions survive service recreation and retry is idempotent',async()=>{
  const db=sqliteD1();try{
    const first=await hub(db).save(ctx(alice),mutation());
    assert.equal(first.state,'saved');assert.equal(first.project.revision,1);
    const second=hub(db);
    assert.deepEqual(await second.get(ctx(alice),'project-1'),first.project);
    assert.equal((await second.save(ctx(alice),mutation())).state,'replayed');
    assert.equal((await second.save(ctx(alice),mutation('op-1',0,'different'))).state,'operation_conflict');
    assert.equal((await second.list(ctx(alice))).length,1);
  }finally{db.close();}
});
test('same IDs do not expose data across owner, tenant, workspace',async()=>{
  const db=sqliteD1();try{
    const h=hub(db);await h.save(ctx(alice),mutation());
    for(const s of [bob,otherTenant,otherSpace]){
      assert.equal(await h.get(ctx(s),'project-1'),null);
      assert.deepEqual(await h.list(ctx(s)),[]);
      assert.equal((await h.save(ctx(s),mutation('op-1',0,s.owner_id))).state,'saved');
    }
    assert.equal((await h.get(ctx(alice),'project-1')).draft.title,'Example');
  }finally{db.close();}
});
test('denied access and scope injection fail closed',async()=>{
  const db=sqliteD1();try{
    const h=hub(db);
    await assert.rejects(h.get({allowed:false,scope:alice},'project-1'),{code:'VIA_PROJECT_ACCESS_DENIED'});
    await assert.rejects(h.save(ctx(alice),{...mutation(),tenant_id:'tenant-2'}),{code:'VIA_PROJECT_MUTATION_INVALID'});
    await assert.rejects(h.list({allowed:false,scope:alice}),{code:'VIA_PROJECT_ACCESS_DENIED'});
    await assert.rejects(h.save({allowed:false,scope:alice},mutation()),{code:'VIA_PROJECT_ACCESS_DENIED'});
  }finally{db.close();}
});
test('concurrent saves cannot both advance the same revision',async()=>{
  const db=sqliteD1();try{
    const h=hub(db);await h.save(ctx(alice),mutation());
    const results=await Promise.all([h.save(ctx(alice),mutation('op-2',1,'A')),h.save(ctx(alice),mutation('op-3',1,'B'))]);
    assert.deepEqual(results.map(x=>x.state).sort(),['revision_conflict','saved']);
    assert.equal((await h.get(ctx(alice),'project-1')).revision,2);
    assert.equal((await h.list(ctx(alice))).length,1);
    assert.equal((await h.save(ctx(alice),mutation())).project.revision,1);
    assert.equal((await h.get(ctx(alice),'project-1')).revision,2);
  }finally{db.close();}
});
test('resume selects local verification or fetch without authorizing launch',()=>{
  const project={revision:2,draft:mutation().draft};
  assert.equal(planProjectResume(project,{localDigest:checkpoint.sha256}).state,'verify_local');
  assert.equal(planProjectResume(project).state,'fetch_checkpoint');
  assert.equal(planProjectResume(project,{dirty:true,baseRevision:1}).state,'conflict');
  assert.equal(planProjectResume(project,{dirty:true,baseRevision:2}).state,'local_changes');
  assert.equal(planProjectResume({...project,draft:{...project.draft,checkpoint:null}}).state,'no_checkpoint');
  assert.equal(planProjectResume({...project,draft:{...project.draft,state:'archived'}}).state,'archived');
  assert.equal(planProjectResume(project).launchable,false);
});
test('invalid checkpoint, extra fields and invalid revision rejected',()=>{
  for(const bad of [{...mutation(),expected_revision:-1},{...mutation(),draft:{...mutation().draft,checkpoint:{...checkpoint,sha256:'invalid'}}},{...mutation(),draft:{...mutation().draft,secret:'never'}},{...mutation(),draft:{...mutation().draft,checkpoint:{...checkpoint,object_id:'../unsafe'}}}])
    assert.throws(()=>normalizeProjectMutation(bad));
});

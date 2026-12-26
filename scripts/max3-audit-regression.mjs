import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const now = Date.parse('2026-10-24T10:00:00Z');
const week = 7 * 24 * 60 * 60 * 1000;
const event = (id, created_at) => ({
  id, created_at, response_excerpt: '{"name":"d1.query","arguments":{}}',
});

const roadmapId=process.argv[2] || 'MEL-AUDIT-03';
if(roadmapId==='MEL-AUDIT-03') {
  const {auditChat}=await import(pathToFileURL(resolve(process.cwd(),'src/diagnostics/domain-audit.js')).href);
  test('future chat events do not produce weekly findings', () => {
    assert.deepEqual(auditChat([event('future', now + 1)], { now }), []);
  });
  
  test('weekly chat findings include both boundaries but not future or older events', () => {
    const findings = auditChat([
      event('old', now - week - 1), event('start', now - week),
      event('now', now), event('future', now + 1),
    ], { now });
    assert.deepEqual(findings.map(finding => finding.code), ['CHAT_RAW_TOOL_CALL_SHOWN']);
    assert.deepEqual(findings[0].evidence_refs.map(ref => ref.id), ['start', 'now']);
  });
} else if(roadmapId==='MEL-AUDIT-05') {
  const {auditCore}=await import(pathToFileURL(resolve(process.cwd(),'src/diagnostics/domain-audit.js')).href);
  test('future backup evidence is invalid, not a healthy backup',()=>{
    const findings=auditCore({lastBackupAt:now+1},{now});
    assert.deepEqual(findings.map(f=>f.code),['BACKUP_STALE']);
    assert.match(findings[0].detail,/aucune sauvegarde/);
    assert.deepEqual(auditCore({lastBackupAt:now},{now}),[]);
    assert.deepEqual(auditCore({lastBackupAt:now-3*24*60*60*1000},{now}),[]);
    assert.deepEqual(auditCore({lastBackupAt:undefined},{now}),[]);
    assert.deepEqual(auditCore({lastBackupAt:now-3*24*60*60*1000-1},{now}).map(f=>f.code),['BACKUP_STALE']);
  });
} else if(roadmapId==='MEL-AUDIT-07') {
  const {findingsForRepair}=await import(pathToFileURL(resolve(process.cwd(),'src/diagnostics/outcome-loop.js')).href);
  test('malformed findings cannot enter the repair queue or crash valid findings',()=>{
    const valid={code:'WATCH',detail:'ok'};
    assert.deepEqual(findingsForRepair([null,{}, {code:''},{code:'__proto__'},{code:'constructor'},valid]),[valid]);
    assert.deepEqual(findingsForRepair(null),[]);
    assert.deepEqual(findingsForRepair({code:'WATCH'}),[]);
  });
  test('valid findings still honor grace, escalation and reopen evidence',()=>{
    const rows=['WAIT','ESCALATED','REOPEN','NEW'].map(code=>({code,detail:'observed'}));
    const actual=findingsForRepair(rows,{ledger:{WAIT:{},REOPEN:{}},
      persisting:[{code:'REOPEN',attempts:1}],escalated:[{code:'ESCALATED',attempts:3}]});
    assert.deepEqual(actual.map(row=>row.code),['REOPEN','NEW']);
    assert.equal(actual[0].reopened,true);
    assert.match(actual[0].detail,/toujours présent après 1/);
    assert.equal(actual[1].reopened,undefined);
  });
} else if(roadmapId==='MEL-AUDIT-04') {
  const {storeArchitectureReport,readArchitectureReport}=await import(pathToFileURL(resolve(process.cwd(),'src/diagnostics/architecture-audit-store.js')).href);
  const {sqliteD1}=await import(pathToFileURL(resolve(process.cwd(),'tests/helpers/sqlite-d1.mjs')).href);
  test('identity read failure must not overwrite an exact-SHA report',async t=>{
    const db=sqliteD1();t.after(()=>db.close());
    const sha='a'.repeat(40);
    const report={schema:'mel.architecture-audit/v1',oversized:[{path:'src/a.js',lines:2000}]};
    await storeArchitectureReport(db,report,{sha,now});
    const original=await readArchitectureReport(db);
    const changedReport={...report,oversized:[{path:'src/b.js',lines:3000}]};
    // Inject only a failed identity read. The underlying database is real
    // SQLite and still accepts writes, so swallowing this failure is unsafe.
    const fault={prepare(sql){
      if(sql.startsWith('SELECT source_sha FROM mel_architecture_audit'))
        return {bind(){return {first:async()=>{throw Error('fixture identity read failed');}};}};
      return db.prepare(sql);
    }};
    await assert.rejects(storeArchitectureReport(fault,changedReport,{sha,now:now+1}),/fixture identity read failed/);
    assert.deepEqual(await readArchitectureReport(db),original);
    assert.equal((await storeArchitectureReport(db,changedReport,{sha,now:now+1})).status,'ARCHITECTURE_REPORT_ALREADY_STORED');
    assert.deepEqual(await readArchitectureReport(db),original);
  });
} else if(roadmapId==='MEL-AUDIT-02') {
  const {persistWeeklyDevelopmentAudit}=await import(pathToFileURL(resolve(process.cwd(),'src/diagnostics/development-audit.js')).href);
  const {sqliteD1}=await import(pathToFileURL(resolve(process.cwd(),'tests/helpers/sqlite-d1.mjs')).href);
  test('invalid clocks cannot create a weekly report or findings',async t=>{
    const db=sqliteD1();t.after(()=>db.close());
    const report={findings:[{code:'MISSION_LOOP',detail:'fixture'}]};
    for(const now of [null,false,'123',0,-1,1.5,Number.MAX_SAFE_INTEGER+1,NaN,Infinity])
      await assert.rejects(persistWeeklyDevelopmentAudit(db,report,{now}),{code:'DEVELOPMENT_AUDIT_TIME_INVALID'});
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'mel_development_audit_%'").first()).n,0);
    const valid=await persistWeeklyDevelopmentAudit(db,report,{now});
    assert.equal(valid.persisted,true);assert.equal(valid.findings_recorded,1);
    assert.deepEqual(await persistWeeklyDevelopmentAudit(db,report,{now}),valid);
  });
} else if(roadmapId==='MEL-AUDIT-06') {
  const {benchmarkProposals,newCatalogModels}=await import(pathToFileURL(resolve(process.cwd(),'scripts/workers-ai-catalog-diff.mjs')).href);
  test('conflicting catalog task declarations veto the model in both record orders',()=>{
    const row=(name,task)=>({name,task:{name:task},properties:[{property_id:'price',value:[{price:0}]}]});
    const freeText=row('@cf/new/ambiguous','Text Generation');
    const good=row('@cf/new/valid','Text Generation');
    for(const conflictingTask of [row(freeText.name,'Text Embeddings'),{...freeText,task:null}]){
      for(const rows of [[freeText,conflictingTask,good],[good,conflictingTask,freeText]]){
        assert.deepEqual(benchmarkProposals({result:rows}).map(x=>x.model),[good.name]);
        assert.deepEqual(newCatalogModels({result:rows}),[good.name]);
      }
    }
    assert.deepEqual(benchmarkProposals({result:[good,good]}).map(x=>x.model),[good.name]);
    assert.deepEqual(benchmarkProposals({result:[good]},{measured:[good.name]}),[]);
  });
} else if(roadmapId==='MEL-LIFE-01') {
  const {dueLifeEvents,applyDueLifeCountermeasures}=await import(pathToFileURL(resolve(process.cwd(),'src/continuity/life-contingency.js')).href);
  test('inherited recovery signals cannot dispatch a countermeasure',async()=>{
    const inherited=Object.create({pausedByMistake:true,ownerAbsent:true,detected:['EVOLUTION_IDLE']});
    assert.deepEqual(dueLifeEvents(inherited),[]);
    assert.deepEqual(await applyDueLifeCountermeasures(inherited,{
      restoreMax:async()=>{throw Error('unexpected restore');},
      keepMax:async()=>{throw Error('unexpected keep');},
      ensureNextJob:async()=>{throw Error('unexpected job');},
    }),[]);
    for(const input of [null,false,'idle',[],42])assert.deepEqual(dueLifeEvents(input),[]);
  });
  test('own recovery and safety signals preserve the existing pause precedence',async()=>{
    const own=Object.assign(Object.create({ownerAbsent:true}),{pausedByMistake:true,pausedBySafety:true});
    const result=await applyDueLifeCountermeasures(own,{restoreMax:async()=>{throw Error('unexpected restore');}});
    assert.deepEqual(result.map(r=>[r.id,r.applied,r.activation_performed]),[
      ['MAX_PAUSED_BY_MISTAKE',false,false],['MAX_PAUSED_BY_SAFETY',true,false]]);
    assert.equal(result[0].reason,'SAFETY_PAUSE_PRESERVED');
    assert.deepEqual(dueLifeEvents({detected:['UPDATE_CI_FAILED']}),['UPDATE_CI_FAILED']);
  });
} else if(roadmapId==='MEL-MANIFEST-04') {
  const {riskyChangeBackupGate}=await import(pathToFileURL(resolve(process.cwd(),'src/backup/system-backup-runtime.js')).href);
  const sha='a'.repeat(40);
  const binding={ok:true,deployed_sha:sha,snapshot_id:'fixture-snapshot',snapshot_created_at:new Date(now-1000).toISOString()};
  const validRow={before:2,after:2,same:true,fingerprint_match:true};
  const validTables={evolution_ledger:validRow,conversations:validRow,dev_jobs:validRow};
  const gate=overrides=>riskyChangeBackupGate({binding,sha,now,restoreProof:{
    ok:true,isolated:true,identical:true,production_written:false,tables:validTables,...overrides}});
  test('restore proof cannot omit mandatory tables or inherit their evidence',()=>{
    for(const tables of [{other:validRow},{evolution_ledger:validRow,conversations:validRow},
      Object.assign(Object.create({dev_jobs:validRow}),{evolution_ledger:validRow,conversations:validRow})]){
      assert.deepEqual(gate({tables}),{ok:false,promotion_allowed:false,code:'RESTORE_COMPARISON_DIVERGENT'});
    }
    assert.equal(gate({}).promotion_allowed,true);
    assert.equal(gate({tables:{...validTables,permission_grants:{...validRow,before:0,after:0}}}).promotion_allowed,true);
  });
  test('restore proof rejects inconsistent, missing, negative and non-integral row counts',()=>{
    for(const row of [null,{...validRow,after:3},{...validRow,before:-1,after:-1},
      {...validRow,before:1.5,after:1.5},{...validRow,before:'2',after:'2'},
      {...validRow,before:undefined,after:undefined},{...validRow,before:Number.MAX_SAFE_INTEGER+1,after:Number.MAX_SAFE_INTEGER+1}]){
      assert.deepEqual(gate({tables:{...validTables,dev_jobs:row}}),{ok:false,promotion_allowed:false,code:'RESTORE_COMPARISON_DIVERGENT'});
    }
  });
} else throw new Error('MAX3_AUDIT_REGRESSION_CONTRACT_UNKNOWN');

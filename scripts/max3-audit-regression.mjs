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
} else throw new Error('MAX3_AUDIT_REGRESSION_CONTRACT_UNKNOWN');

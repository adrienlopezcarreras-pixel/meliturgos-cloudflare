import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {OTHER_TOOL_SQL} from '../scripts/read-other-tool-counts.mjs';

function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,metadata_json TEXT);
    CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,action TEXT,details_json TEXT);
    CREATE TABLE mel_error_ledger(fingerprint TEXT PRIMARY KEY,count INTEGER,repairs INTEGER,status TEXT);
    INSERT INTO mel_error_ledger VALUES ('core/tool|TOOL_OTHER_FAILED',305,0,'OPEN');
    INSERT INTO dev_bridge_state VALUES ('runtime-watchdog:core:minute','{"tools":{"cursor":30000}}');`);
  return db;
}

test('read-only aggregate is bounded by the cursor and does not disclose tool values',t=>{
  const db=fixture(t);
  const add=(id,reason,capability='private.test',status='FAILED')=>
    db.prepare("INSERT INTO audit_logs VALUES (?,'capability_bus',?)").run(id,JSON.stringify({capability,status,error_code:reason}));
  add(10000,'TIMEOUT');add(30001,'TIMEOUT');add(10001,'TIMEOUT','code.read');
  add(10002,'TIMEOUT','work.open');add(10003,'ERROR_429');add(10004,'TOOL_TIMED_OUT');
  add(10005,'NOT_CONFIGURED');add(10006,'HTTP_403');add(10007,'INVALID_INPUT');
  add(10008,'private-text');add(10009,null);add(10010,'TIMEOUT','other','DENIED');
  db.exec("INSERT INTO audit_logs VALUES (10011,'capability_bus','{'); PRAGMA query_only=ON");
  assert.deepEqual({...db.prepare(OTHER_TOOL_SQL).get()},{ledger_total:305,repair_attempts:0,repair_state:'OPEN',
    cursor_valid:1,max_audit_ids:20000,event_identity_verified:0,observed_in_window:7,
    quota:1,timeout:1,unavailable:1,access:1,invalid_input:1,no_code:1,unclassified:1});
});
test('missing checkpoint or ledger does not report historical resolution',t=>{
  const db=fixture(t);
  db.exec('DELETE FROM dev_bridge_state; DELETE FROM mel_error_ledger; PRAGMA query_only=ON');
  const row=db.prepare(OTHER_TOOL_SQL).get();
  assert.equal(row.cursor_valid,null);assert.equal(row.ledger_total,null);assert.equal(row.event_identity_verified,0);
});

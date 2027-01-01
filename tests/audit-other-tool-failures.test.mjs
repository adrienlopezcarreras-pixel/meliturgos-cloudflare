import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inspectCopy } from '../scripts/audit-other-tool-failures.mjs';

test('offline audit respects the observed cursor, canonical group and incomplete retention', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tool-audit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'copy.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE dev_bridge_state(bridge_id, metadata_json);
    CREATE TABLE mel_error_ledger(source, code, count);
    CREATE TABLE audit_logs(id INTEGER PRIMARY KEY, action, details_json);
    INSERT INTO mel_error_ledger VALUES ('core/tool','TOOL_OTHER_FAILED',305);
    INSERT INTO dev_bridge_state VALUES ('runtime-watchdog:core:minute','{"tools":{"cursor":10,"partial":true}}');`);
  const add = db.prepare("INSERT INTO audit_logs VALUES (?, 'capability_bus', ?)");
  const row = (id, error_code, capability='unknown.private', status='FAILED') =>
    add.run(id, JSON.stringify({ capability, status, error_code }));
  row(1,'HTTP_429'); row(2,'NETWORK_TIMEOUT'); row(3,'HTTP_403'); row(4,'UNAVAILABLE');
  row(5,'INVALID_ARGUMENT'); row(6,'private text'); row(7,null);
  row(8,'HTTP_403','github.repository.read'); row(9,'HTTP_403','x','DENIED');
  add.run(10, '{'); row(11,'TIMEOUT');
  db.close();
  const before = readFileSync(file);
  assert.deepEqual(inspectCopy(file), { ledger:305, observed:7, delta:-298, partial:true,
    event_identity_verified:false, categories:{QUOTA:1,TIMEOUT:1,ACCESS:1,UNAVAILABLE:1,
      INVALID_INPUT:1,UNCLASSIFIED:1,NO_CODE:1} });
  assert.deepEqual(readFileSync(file), before);
  assert.throws(() => inspectCopy(join(dir,'absent.sqlite')));
});

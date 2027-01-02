import test from 'node:test';
import assert from 'node:assert/strict';

import { createVerifiedBackupService } from '../../src/backup/backup-service.js';
import { createGen2Runtime } from '../../src/core/orchestrator/gen2-runtime.js';
import { prepareColdStandbyAgainstSnapshot } from '../../src/capabilities/cold-standby-capability.js';

function memoryStorage() {
  const rows = new Map();
  return {
    rows,
    async put(snapshot) { rows.set(snapshot.id, structuredClone(snapshot)); },
    async get(id) { return rows.has(id) ? structuredClone(rows.get(id)) : null; },
    async list() { return [...rows.values()]; },
  };
}

async function snapshotFixture() {
  const storage = memoryStorage();
  const backups = createVerifiedBackupService({
    storage,
    now: () => '2026-09-25T14:00:00.000Z',
    sources: {
      database: async () => ({
        type: 'MEL_D1_LOGICAL_EXPORT_V1',
        tableCount: 2,
        tables: [
          { name: 'memories', schema: 'CREATE TABLE memories(id TEXT)', rowCount: 1, rows: [{ id: 'm1' }] },
          { name: 'projects', schema: 'CREATE TABLE projects(id TEXT)', rowCount: 1, rows: [{ id: 'p1' }] },
        ],
      }),
      r2_inventory: async () => ({
        type: 'MEL_R2_INVENTORY_V1',
        objectCount: 1,
        objects: [{ key: 'media/a', size: 12, etag: 'etag-a', uploaded: null }],
      }),
      runtime: async () => ({
        type: 'MEL_RUNTIME_DESCRIPTOR_V1',
        appVersion: '0.2.5',
        dbSchemaVersion: 7,
        worker: 'meliturgos',
        deployedGitSha: 'b'.repeat(40),
        deployedGitBranch: 'release/mel-hardware-v0.1.0',
      }),
    },
  });
  const created = await backups.create({ id: 'cold-standby-fixture' });
  return storage.rows.get(created.id);
}

const destination = {
  id: 'cold-store-eu-1',
  provider: 'provider-neutral',
  location_hint: 'owner-authorized encrypted cold storage',
  authorized: true,
  encrypted: true,
};

test('MEL-RES-04 prepares a manual-only cold standby after inspecting only the source', async () => {
  const snapshot = await snapshotFixture();
  const result = await prepareColdStandbyAgainstSnapshot(snapshot, {
    owner: true,
    approved: true,
    destination,
    now: () => '2026-09-25T14:05:00.000Z',
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'PREPARED_MANUAL_COLD_STANDBY');
  assert.equal(result.plan.state, 'NOT_READY');
  assert.equal(result.plan.ready,false);
  assert.equal(result.plan_only,true);
  assert.equal(result.destination_copy_verified,false);
  assert.equal(result.destination_restore_verified,false);
  assert.deepEqual(result.plan.failures,['SNAPSHOT_REQUIRED','RESTORE_TEST_REQUIRED']);
  assert.equal(result.plan.activation_allowed, false);
  assert.equal(result.plan.activation_mode, 'MANUAL');
  assert.equal(result.activation_performed, false);
  assert.equal(result.automatic_activation, false);
  assert.equal(result.manual_activation_required, true);
  assert.equal(result.recovery_drill.state, 'INSPECTED');
  assert.equal(result.recovery_drill.production_access_used, false);
  assert.equal(result.recovery_drill.activation_performed, false);
  assert.equal(result.recovery_drill.restore_tested, false);
});
test('MEL-RES-04 requires owner and explicit approval', async () => {
  const snapshot = await snapshotFixture();

  await assert.rejects(
    prepareColdStandbyAgainstSnapshot(snapshot, {
      owner: false,
      approved: true,
      destination,
    }),
    error => error?.code === 'COLD_STANDBY_OWNER_REQUIRED',
  );

  await assert.rejects(
    prepareColdStandbyAgainstSnapshot(snapshot, {
      owner: true,
      approved: false,
      destination,
    }),
    error => error?.code === 'COLD_STANDBY_EXPLICIT_APPROVAL_REQUIRED',
  );
});

test('MEL-RES-04 refuses unauthorized or unencrypted destinations', async () => {
  const snapshot = await snapshotFixture();

  await assert.rejects(
    prepareColdStandbyAgainstSnapshot(snapshot, {
      owner: true,
      approved: true,
      destination: { ...destination, authorized: false },
    }),
    error => error?.code === 'COLD_STANDBY_AUTHORIZED_DESTINATION_REQUIRED',
  );

  await assert.rejects(
    prepareColdStandbyAgainstSnapshot(snapshot, {
      owner: true,
      approved: true,
      destination: { ...destination, encrypted: false },
    }),
    error => error?.code === 'COLD_STANDBY_ENCRYPTED_DESTINATION_REQUIRED',
  );
});

test('MEL-RES-04 exposes prepare capability but no activation capability', () => {
  const runtime = createGen2Runtime({ env: {} });
  const prepare = runtime.bus.list().find(row => row.id === 'resilience.cold-standby.prepare.latest');
  assert.ok(prepare);
  assert.equal(prepare.category, 'resilience');
  assert.equal(prepare.risk, 'LOW');
  assert.equal(prepare.health, 'UNAVAILABLE');
  assert.equal(runtime.bus.list().some(row => row.id === 'resilience.cold-standby.activate'), false);
});

async function standbyStorage(t) {
  const {sqliteD1} = await import('../helpers/sqlite-d1.mjs');
  const {createEnvBackupEncryptionCodec}=await import('../../src/backup/encrypted-backup-storage.js');
  const {registerColdStandbyCapability}=await import('../../src/capabilities/cold-standby-capability.js');
  const DB=sqliteD1();
  t.after(()=>DB.close());
  await DB.prepare('CREATE TABLE backup_objects(id TEXT PRIMARY KEY, object_key TEXT, metadata_json TEXT, created_at INTEGER)').run();
  const snapshot=await snapshotFixture();
  const key='backups/system/'+snapshot.id+'.enc.json';
  const settings={MEL_BACKUP_ENCRYPTION_KEY_ID:'synthetic',MEL_BACKUP_ENCRYPTION_KEY_B64:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64')};
  const envelope=await createEnvBackupEncryptionCodec(settings).seal(snapshot);
  await DB.prepare('INSERT INTO backup_objects VALUES(?,?,?,?)').bind(snapshot.id,key,JSON.stringify({encrypted:true,integritySha256:snapshot.integritySha256}),1).run();
  let gets=0;
  function run({config=settings,body=envelope,snapshot_id=snapshot.id,owner=true,approved=true,expectedKey=key}={}){
    let handle;
    const env={DB,...config,MEDIA_BUCKET:{async get(path){
      gets++;assert.equal(path,expectedKey);
      return {text:async()=>JSON.stringify(body)};
    }}};
    registerColdStandbyCapability({discover(_meta,fn){handle=fn;}},env);
    return handle({snapshot_id,approved,destination},{owner});
  }
  return {run,DB,snapshot,envelope,settings,gets:()=>gets};
}

test('cold standby reads the selected encrypted snapshot and latest snapshot without write access',async t=>{
  const {run,snapshot,gets}=await standbyStorage(t);
  for(const snapshot_id of [snapshot.id,null]){
    const result=await run({snapshot_id});
    assert.equal(result.snapshot_id,snapshot.id);
    assert.equal(result.activation_performed,false);
    assert.equal(result.recovery_drill.restore_candidate_verified,true);
    assert.equal(result.recovery_drill.production_access_used,false);
    assert.equal(result.plan.activation_allowed,false);
    assert.equal(result.manual_activation_required,true);
  }
  assert.equal(gets(),2);
});

test('cold standby never falls back to plaintext or another snapshot after a failed check',async t=>{
  const {run,DB,envelope,settings,snapshot,gets}=await standbyStorage(t);
  await assert.rejects(run({owner:false}),{code:'COLD_STANDBY_OWNER_REQUIRED'});
  await assert.rejects(run({approved:false}),{code:'COLD_STANDBY_EXPLICIT_APPROVAL_REQUIRED'});
  await assert.rejects(run({config:{MEL_BACKUP_ENCRYPTION_KEY_ID:'partial'}}),{code:'BACKUP_ENCRYPTION_CONFIG_INCOMPLETE'});
  await assert.rejects(run({snapshot_id:'x'.repeat(161)}),{code:'BACKUP_ID_INVALID'});
  assert.equal(gets(),0);
  await assert.rejects(run({config:{}}),{code:'BACKUP_ENCRYPTION_CODEC_REQUIRED'});
  await assert.rejects(run({body:snapshot}),{code:'BACKUP_ENCRYPTION_EXPECTED'});
  await assert.rejects(run({config:{},body:snapshot}),{code:'BACKUP_ENCRYPTION_EXPECTED'});
  await assert.rejects(run({config:{...settings,MEL_BACKUP_ENCRYPTION_KEY_B64:Buffer.alloc(32,9).toString('base64')}}),
    error=>/^BACKUP_/.test(error.code));
  const corrupted=structuredClone(envelope);
  const data=corrupted.ciphertext_b64;
  corrupted.ciphertext_b64=(data.startsWith('A')?'B':'A')+data.slice(1);
  await assert.rejects(run({body:corrupted}),error=>/^BACKUP_/.test(error.code));
  await DB.prepare('UPDATE backup_objects SET id=?').bind('wrong').run();
  await assert.rejects(run({snapshot_id:'wrong'}),{code:'BACKUP_STORAGE_OBJECT_KEY_MISMATCH'});
  assert.equal(gets(),5);
});

test('the encrypted archive reader cannot write backups and legacy plaintext needs a plaintext index',async t=>{
  const {DB,run,snapshot,gets}=await standbyStorage(t);
  const {backupStorageForEnv}=await import('../../src/backup/system-backup-runtime.js');
  const reader=backupStorageForEnv({DB,MEDIA_BUCKET:{get:async()=>null}},{readOnly:true});
  assert.equal(reader.put,undefined);
  assert.equal(reader.delete,undefined);
  assert.throws(()=>backupStorageForEnv({DB,MEDIA_BUCKET:{get:async()=>null}}),{code:'BACKUP_R2_UNAVAILABLE'});
  await DB.prepare('UPDATE backup_objects SET object_key=?').bind('other/'+snapshot.id+'.json').run();
  await assert.rejects(run(),{code:'COLD_STANDBY_BACKUP_NOT_FOUND'});
  assert.equal(gets(),0);
  await DB.prepare('UPDATE backup_objects SET object_key=?,metadata_json=?').bind('backups/system/'+snapshot.id+'.json',JSON.stringify({integritySha256:snapshot.integritySha256})).run();
  const result=await run({body:snapshot,config:{},expectedKey:'backups/system/'+snapshot.id+'.json'});
  assert.equal(result.recovery_drill.state,'INSPECTED');
  assert.equal(result.activation_performed,false);
});

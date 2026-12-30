// Offline command database and guarded D1-compatible access. This module
// never opens a listener, enrols a device, enables a grant or reads secrets.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {lstatSync,realpathSync,openSync,fstatSync,closeSync,readSync,fsyncSync} from 'node:fs';
import {basename,dirname,isAbsolute,resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {migrate} from '../src/persistence/migrations.js';
import {D1EvolutionLedger} from '../src/evolution/evolution-ledger.js';
import {LAB_DATABASE_IDENTITY_SQL} from '../src/max3/lab-pairing.js';
import {LAB_COMMAND_NONCE_TABLE_SQL} from '../src/max3/lab-command-auth.js';
import {LAB_COMMAND_ADMISSION_SQL} from '../src/max3/lab-command-dispatch.js';
import {LAB_LAUNCH_APPROVAL_TABLE_SQL} from './max3-lab-owner-approval.mjs';

const DB_NAME=/^max3-lab-command-[a-f0-9]{64}\.sqlite$/;
// The approval's command ID fixes its create-once evidence file. Case-fold
// ASCII IDs so case aliases cannot allocate a second replay slot.
export function labMissionDatabaseName(commandId){
  if(typeof commandId!=='string'||! /^(?:[A-Za-z0-9._~-]){1,128}$/.test(commandId))fail('COMMAND_ID_INVALID');
  return 'max3-lab-command-'+createHash('sha256').update(commandId.toLowerCase(),'ascii').digest('hex')+'.sqlite';
}
export function assertLabMissionDatabasePath(databasePath,commandId){
  if(typeof databasePath!=='string'||basename(databasePath)!==labMissionDatabaseName(commandId))fail('COMMAND_PATH_MISMATCH');
}
const SCOPE='MAX3_LAB_COMMAND_ONLY';
const fail=code=>{throw new Error('MAX3_LAB_COMMAND_DB_'+code);};
const hex=(text,n)=>typeof text==='string'&&text.length===n&&!/[^0-9a-f]/.test(text)&&!/^0+$/.test(text);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const comparable=p=>process.platform==='win32'?p.toLowerCase():p;
const schema=sql=>sql.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name").all();
const migrations=sql=>sql.prepare('SELECT version,name,applied_at FROM schema_migrations ORDER BY version').all();
const migrationNames=rows=>rows.map(({version,name})=>({version,name}));
const marker=sql=>sql.prepare('SELECT singleton,lab_id,scope,source_sha FROM max3_lab_database_identity').all();

// Only the tables used by the command fence beyond the canonical migrations.
// No row in any authority/credential table is inserted by provisioning.
const supplemental=[
  LAB_DATABASE_IDENTITY_SQL,LAB_COMMAND_ADMISSION_SQL,LAB_COMMAND_NONCE_TABLE_SQL,LAB_LAUNCH_APPROVAL_TABLE_SQL,
  "CREATE TRIGGER max3_lab_approval_no_update BEFORE UPDATE ON max3_lab_launch_approvals BEGIN SELECT RAISE(ABORT,'MAX3_LAB_APPROVAL_APPEND_ONLY'); END",
  "CREATE TRIGGER max3_lab_approval_no_delete BEFORE DELETE ON max3_lab_launch_approvals BEGIN SELECT RAISE(ABORT,'MAX3_LAB_APPROVAL_APPEND_ONLY'); END",
  "CREATE TRIGGER max3_lab_nonce_no_update BEFORE UPDATE ON max3_lab_command_nonces BEGIN SELECT RAISE(ABORT,'MAX3_LAB_COMMAND_NONCE_APPEND_ONLY'); END",
  "CREATE TRIGGER max3_lab_nonce_no_delete BEFORE DELETE ON max3_lab_command_nonces BEGIN SELECT RAISE(ABORT,'MAX3_LAB_COMMAND_NONCE_APPEND_ONLY'); END",
  'CREATE TABLE permission_device_bindings(device_id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,token_hash TEXT NOT NULL,created_at INTEGER NOT NULL,revoked_at INTEGER)',
  'CREATE TABLE max3_authorizations(owner_id TEXT PRIMARY KEY,authorization_id TEXT NOT NULL,device_id TEXT NOT NULL,repository TEXT NOT NULL,base_ref TEXT NOT NULL,scope_json TEXT NOT NULL,status TEXT NOT NULL,updated_at INTEGER NOT NULL)',
  'CREATE TABLE computer_historical_replay_fences(command_id TEXT PRIMARY KEY COLLATE NOCASE,device_id TEXT NOT NULL,owner_id TEXT NOT NULL,plan_sha256 TEXT NOT NULL,archive_sha256 TEXT NOT NULL,archive_length INTEGER NOT NULL,finished_at INTEGER NOT NULL,recorded_at INTEGER NOT NULL)'
];

function d1(sqlite,transaction){
  const operations=new WeakMap();
  const normalized=statement=>statement.trim().replace(/\s+/g,' ');
  const check=(sql,kind)=>{
    if(!transaction)return;
    const statement=normalized(sql);
    // Canonical repositories idempotently ensure their already-provisioned
    // tables. Recognize only exact existing DDL and never execute it here.
    if(kind==='run'&&/^CREATE (TABLE|INDEX) IF NOT EXISTS /i.test(statement)){
      const target=statement.replace(/ IF NOT EXISTS /i,' ');
      if(schema(sqlite).some(row=>typeof row.sql==='string'&&normalized(row.sql)===target))return 'migration-noop';
      fail('SQL_REFUSED');
    }
    if(kind==='run'?!/^(INSERT|UPDATE|DELETE)\b/i.test(statement):!/^SELECT\b/i.test(statement))fail('SQL_REFUSED');
  };
  const exec=(write,action)=>transaction?transaction(write,action):action();
  const db={
    prepare(sql){
      let values=[];
      const execute=kind=>{
        if(check(sql,kind)==='migration-noop')return {success:true,meta:{changes:0}};
        const statement=sqlite.prepare(sql);
        if(kind==='first')return statement.get(...values)||null;
        if(kind==='all')return {results:statement.all(...values)};
        const r=statement.run(...values);
        return {success:true,meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};
      };
      const statement={
        bind(...args){values=args;return statement;},
        async first(column){const r=exec(false,()=>execute('first'));return column?r?.[column]:r;},
        async all(){return exec(false,()=>execute('all'));},
        async run(){return exec(true,()=>execute('run'));}
      };
      operations.set(statement,()=>execute(/^\s*SELECT\b/i.test(sql)?'all':'run'));
      return statement;
    },
    async batch(statements){
      if(!Array.isArray(statements)||statements.some(s=>!operations.has(s)))fail('BATCH_REFUSED');
      return exec(true,()=>statements.map(s=>operations.get(s)()));
    }
  };
  return db;
}

async function makeSchema(sqlite){
  const db=d1(sqlite);
  await migrate(db);
  await new D1EvolutionLedger(db).ensure();
  for(const sql of supplemental)sqlite.exec(sql);
}

function validateInputs({databasePath,labId,sourceSha}){
  if(!hex(labId,64)||!hex(sourceSha,40))fail('IDENTITY_INVALID');
  if(typeof databasePath!=='string'||!isAbsolute(databasePath)||resolve(databasePath)!==databasePath||
    !DB_NAME.test(basename(databasePath))||basename(dirname(databasePath))!=='worker'||
    basename(dirname(dirname(databasePath)))!=='MEL-Max3-Lab'||
    (process.platform==='win32'&&!/^[A-Za-z]:\\/.test(databasePath)))fail('PATH_INVALID');
}

function ancestors(file){
  function identity(p){
    const info=lstatSync(p,{bigint:true});
    if(!info.isDirectory()||comparable(realpathSync.native(p))!==comparable(p))fail('PATH_INVALID');
    return [String(info.dev),String(info.ino)];
  }
  const chain=[];
  for(let p=dirname(file);;p=dirname(p)){
    chain.push([p,identity(p)]);
    if(dirname(p)===p)break;
  }
  return ()=>{for(const [p,id] of chain)if(!same(identity(p),id))fail('PATH_CHANGED');};
}
function guardSidecars(file,{allowJournal=false}={}){
  for(const suffix of ['-journal','-wal','-shm']){
    const p=file+suffix;
    try{
      const data=lstatSync(p,{bigint:true});
      if(!allowJournal||suffix!=='-journal'||!data.isFile()||data.nlink!==1n||
         comparable(realpathSync.native(p))!==comparable(p))fail('SIDECAR_PRESENT');
    }catch(error){if(error?.code!=='ENOENT')throw error;}
  }
}
function guardFile(file,original,guardDirectories,allowJournal){
  guardDirectories();
  const info=lstatSync(file,{bigint:true});
  if(!info.isFile()||info.nlink!==1n||info.ino!==original.ino||info.dev!==original.dev||
    comparable(realpathSync.native(file))!==comparable(file))fail('PATH_CHANGED');
  guardSidecars(file,{allowJournal});
}
function requireRollbackFormat(file){
  const fd=openSync(file,'r');
  try{
    const b=Buffer.alloc(20);
    if(readSync(fd,b,0,b.length,0)!==b.length||!b.subarray(0,16).equals(Buffer.from('SQLite format 3\0'))||
      b[18]!==1||b[19]!==1)fail('JOURNAL_MODE_INVALID');
  }finally{closeSync(fd);}
}

// A transport key may serve several separately approved missions. Its nonce
// history must therefore outlive every mission DB. A create-once marker in the
// same ACL-qualified private worker directory is reserved BEFORE the DB claim.
// A failed or interrupted claim is deliberately burned; no deletion/retry.
export function createLabTransportNonceFence({databasePath,labId,sourceSha}={}){
  validateInputs({databasePath,labId,sourceSha});
  const guardDirectories=ancestors(databasePath);
  return record=>{
    if(!record||record.lab_id!==labId||record.source_sha!==sourceSha||
       !hex(record.pairing_id,32)||!hex(record.key_id,32)||!hex(record.nonce,64)||
       typeof record.device_id!=='string'||!Number.isSafeInteger(record.issued_at)||record.issued_at<=0)return false;
    const digest=createHash('sha256').update(JSON.stringify([labId,record.pairing_id,record.device_id,sourceSha,record.key_id,record.nonce])).digest('hex');
    const markerPath=join(dirname(databasePath),'transport-nonce-'+digest+'.used');
    let fd;
    try{
      guardDirectories();
      fd=openSync(markerPath,'wx',0o600);
      const info=fstatSync(fd,{bigint:true});
      if(!info.isFile()||info.nlink!==1n)return false;
      fsyncSync(fd);
      guardDirectories();
      const current=lstatSync(markerPath,{bigint:true});
      return current.isFile()&&current.nlink===1n&&current.ino===info.ino&&current.dev===info.dev&&
        comparable(realpathSync.native(markerPath))===comparable(markerPath);
    }catch{return false;}finally{if(fd!==undefined)closeSync(fd);}
  };
}

// Independently ACL-qualified directory required; no creation of accounts,
// permissions or credentials. Failure leaves an ambiguous file for inspection.
export async function provisionLabCommandDatabase(options={}){
  validateInputs(options);
  const {databasePath:file,labId,sourceSha}=options;
  const guardDirectories=ancestors(file);
  guardSidecars(file);
  const fd=openSync(file,'wx',0o600);
  try{
    const original=fstatSync(fd,{bigint:true});
    const guard=allowJournal=>guardFile(file,original,guardDirectories,allowJournal);
    guard(false);
    const sqlite=new DatabaseSync(file,{allowExtension:false});
    try{
      sqlite.exec('PRAGMA trusted_schema=OFF; PRAGMA recursive_triggers=ON; PRAGMA busy_timeout=250');
      sqlite.exec('BEGIN IMMEDIATE');
      try{
        guard(true);
        if(schema(sqlite).length||sqlite.prepare('PRAGMA journal_mode').get().journal_mode!=='delete')fail('NOT_EMPTY');
        await makeSchema(sqlite);
        sqlite.prepare('INSERT INTO max3_lab_database_identity VALUES(1,?,?,?)').run(labId,SCOPE,sourceSha);
        for(const row of schema(sqlite).filter(x=>x.type==='table'&&!['schema_migrations','max3_lab_database_identity'].includes(x.name))){
          if(sqlite.prepare('SELECT 1 FROM "'+row.name.replace(/"/g,'""')+'" LIMIT 1').get())fail('NOT_EMPTY');
        }
        guard(true);
        sqlite.exec('COMMIT');
      }catch(error){sqlite.exec('ROLLBACK');throw error;}
    }finally{sqlite.close();}
    guard(false);
    requireRollbackFormat(file);
    return {status:'HALTED',scope:SCOPE};
  }finally{closeSync(fd);}
}

// The qualified supervisor still owns ACLs, source pin, private transport key
// and actual permission. These checks supplement, never replace, those gates.
export async function openLabCommandDatabase(options={}){
  validateInputs(options);
  const {databasePath:file,labId,sourceSha}=options;
  const guardDirectories=ancestors(file);
  const original=lstatSync(file,{bigint:true});
  const guard=allowJournal=>guardFile(file,original,guardDirectories,allowJournal);
  guard(false);requireRollbackFormat(file);
  const reference=new DatabaseSync(':memory:',{allowExtension:false});
  let expectedSchema,expectedMigrations;
  try{
    reference.exec('PRAGMA trusted_schema=OFF');
    await makeSchema(reference);
    expectedSchema=schema(reference);expectedMigrations=migrations(reference);
  }finally{reference.close();}
  guard(false);
  const sqlite=new DatabaseSync(file,{allowExtension:false});
  let closed=false,pinnedMigrations;
  try{
    sqlite.exec('PRAGMA trusted_schema=OFF; PRAGMA recursive_triggers=ON; PRAGMA busy_timeout=250');
    const check=()=>{
      guard(true);
      const records=migrations(sqlite);
      if(!same(schema(sqlite),expectedSchema)||!same(migrationNames(records),migrationNames(expectedMigrations))||
        records.some(row=>!Number.isSafeInteger(row.applied_at)||row.applied_at<=0)||
        (pinnedMigrations&&!same(records,pinnedMigrations)))fail('SCHEMA_MISMATCH');
      if(!pinnedMigrations)pinnedMigrations=records;
      if(!same(marker(sqlite),[{singleton:1,lab_id:labId,scope:SCOPE,source_sha:sourceSha}]))fail('IDENTITY_MISMATCH');
    };
    function transaction(write,operation){
      if(closed)fail('CLOSED');
      guard(false);
      sqlite.exec(write?'BEGIN IMMEDIATE':'BEGIN');
      try{
        check();
        const result=operation();
        check();
        sqlite.exec('COMMIT');
        return result;
      }catch(error){sqlite.exec('ROLLBACK');throw error;}
    }
    transaction(false,()=>null);
    return {db:d1(sqlite,transaction),close(){if(!closed){closed=true;sqlite.close();}}};
  }catch(error){sqlite.close();throw error;}
}

// Explicit CLI only for empty DB provisioning; no listener or enable path.
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{
    if(process.argv.length!==3||process.argv[2]!=='--provision-db'||
      process.env.MAX3_LAB_COMMAND_PROVISION_ENABLED!=='true')fail('EXPLICIT_PROVISION_REQUIRED');
    const allowed=new Set(['MAX3_LAB_COMMAND_PROVISION_ENABLED','MAX3_LAB_COMMAND_DB_FILE','MAX3_LAB_DB_ID','MAX3_LAB_SOURCE_SHA']);
    const system=new Set(['SYSTEMROOT','WINDIR','SYSTEMDRIVE','TEMP','TMP','TMPDIR']);
    const blank=new Set(['HOMEDRIVE','HOMEPATH','LOGONSERVER','PATH','USERDOMAIN','USERNAME','USERPROFILE']);
    const keys=Object.keys(process.env);
    if(new Set(keys.map(k=>k.toUpperCase())).size!==keys.length||
      keys.some(k=>!allowed.has(k)&&!system.has(k.toUpperCase())&&!(process.platform==='win32'&&blank.has(k.toUpperCase())&&process.env[k]==='')))fail('ENV_REFUSED');
    await provisionLabCommandDatabase({databasePath:process.env.MAX3_LAB_COMMAND_DB_FILE,
      labId:process.env.MAX3_LAB_DB_ID,sourceSha:process.env.MAX3_LAB_SOURCE_SHA});
    console.log('MAX3_LAB_COMMAND_DATABASE_PROVISIONED_HALTED');
  }catch{console.error('MAX3_LAB_COMMAND_DATABASE_REFUSED');process.exitCode=1;}
}

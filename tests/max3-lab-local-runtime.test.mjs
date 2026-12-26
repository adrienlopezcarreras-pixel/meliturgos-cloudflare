import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, realpathSync, rmSync, linkSync, renameSync, copyFileSync, readFileSync, readdirSync, mkdirSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createConnection } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { startLabPairingListener, provisionLabDatabase, LAB_WINDOWS_UNUSED_ENV } from '../scripts/max3-lab-local-runtime.mjs';
import { acceptLabPairingProof, verifyLabPairingReceipt, makeLabPairingReconciliation,
  makeLabHaltedStatusRequest, verifyLabHaltedStatus, LAB_PAIRING_TABLE_SQL } from '../src/max3/lab-pairing.js';

const secret='ab'.repeat(32), labId='fe'.repeat(32);
const ORIGIN='http://127.0.0.1:17693/api/max3/lab/';
function fixture(t){
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),'max3-lab-local-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const databasePath=join(dir,'max3-lab-pairing.sqlite');
  const ticket={pairing_id:'11'.repeat(16),device_id:'max3-lab-runtime',source_sha:'22'.repeat(20),
    expires_at:Date.now()+120000,nonce:'33'.repeat(32)};
  const config={MAX3_LAB_DB_ID:labId,MAX3_LAB_PAIRING_ENABLED:'true',MAX3_LAB_STATUS_ENABLED:'false',
    MAX3_LAB_PAIRING_ID:ticket.pairing_id,MAX3_LAB_PAIRING_DEVICE_ID:ticket.device_id,
    MAX3_LAB_PAIRING_SOURCE_SHA:ticket.source_sha,MAX3_LAB_PAIRING_EXPIRES_AT:String(ticket.expires_at),
    MAX3_LAB_PAIRING_SECRET:secret};
  function provision(){
    const db=new DatabaseSync(databasePath);
    try{
      db.exec('CREATE TABLE max3_lab_database_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1),lab_id TEXT NOT NULL,scope TEXT NOT NULL,source_sha TEXT NOT NULL)');
      db.prepare('INSERT INTO max3_lab_database_identity VALUES(1,?,?,?)').run(labId,'MAX3_LAB_PAIRING_ONLY',ticket.source_sha);
    }finally{db.close();}
  }
  return {dir,databasePath,ticket,config,provision};
}
const cli=fileURLToPath(new URL('../scripts/max3-lab-local-runtime.mjs',import.meta.url));
const systemEnv=(temp)=>process.platform==='win32'?{...LAB_WINDOWS_UNUSED_ENV,
  SystemRoot:process.env.SystemRoot||process.env.WINDIR,...(temp?{TEMP:temp,TMP:temp}:{})}:{};
async function startCli(f){
  const child=spawn(process.execPath,[cli],{env:{...systemEnv(f.dir),...f.config,
    MAX3_LAB_LOCAL_LISTENER_ENABLED:'true',MAX3_LAB_DB_FILE:f.databasePath},
    stdio:['ignore','pipe','pipe'],windowsHide:true});
  const exited=once(child,'exit');
  let output='',refused=false;
  const ready=new Promise((ok,fail)=>{
    const timer=setTimeout(()=>fail(new Error('listener startup timeout')),10000);
    child.once('error',error=>{clearTimeout(timer);fail(error);});
    child.once('exit',()=>{clearTimeout(timer);fail(new Error('listener exited before ready'+(refused?' (CLI refused)':'')));});
    child.stdout.on('data',data=>{
      output+=data.toString();
      if(output.includes('MAX3_LAB_LOCAL_LISTENER_READY_HALTED_ONLY')){clearTimeout(timer);ok();}
      else if(output.length>4096){clearTimeout(timer);fail(new Error('listener output invalid'));}
    });
    child.stderr.on('data',data=>{if(data.toString().includes('MAX3_LAB_LOCAL_LISTENER_REFUSED'))refused=true;});
  });
  async function close(){if(child.exitCode===null&&child.signalCode===null)child.kill();await exited;}
  try{await ready;}catch(error){await close().catch(()=>{});throw error;}
  return {close};
}
async function post(route,body,headers={}){
  const response=await fetch(ORIGIN+route,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
}
function rawPost(target,body,headers={}){
  return new Promise((ok,fail)=>{
    const data=JSON.stringify(body);
    const req=request({host:'127.0.0.1',port:17693,path:target,method:'POST',
      headers:{'content-type':'application/json','content-length':Buffer.byteLength(data),...headers}},res=>{
      res.resume();res.once('end',()=>ok(res.statusCode));
    });
    req.once('error',fail);req.end(data);
  });
}

test('real loopback listener retains exact halted association after database close and restart; status needs no enrollment secret',async t=>{
  const f=fixture(t);f.provision();
  let listener;
  try{
    listener=await startLabPairingListener(f);
    assert.deepEqual(listener.address,{address:'127.0.0.1',family:'IPv4',port:17693});
    const {ticket,config,databasePath}=f;
    const proof=await post('pairing/proof',ticket);assert.equal(proof.status,200);
    const local=await acceptLabPairingProof({secret,ticket,proof:proof.body.proof});
    const confirmation={...ticket,confirmation:local.confirmation};
    const confirmed=await post('pairing/confirm',confirmation);
    assert.equal(confirmed.status,200);
    assert.equal(await verifyLabPairingReceipt({secret,ticket,receipt:confirmed.body}),true);
    assert.equal((await post('pairing/confirm',confirmation)).status,409);
    await listener.close();listener=null;

    // Same physical file, new SQLite connection and HTTP server. A lost
    // confirmation is reconciled, not replayed.
    listener=await startCli(f);
    const challenge='44'.repeat(32);
    const reconciliation=await makeLabPairingReconciliation({secret,ticket,challenge});
    const recovered=await post('pairing/reconcile',reconciliation);
    assert.equal(recovered.status,200);
    assert.equal(await verifyLabPairingReceipt({secret,ticket,receipt:recovered.body,reconciliationNonce:challenge}),true);
    await listener.close();listener=null;

    const {MAX3_LAB_PAIRING_SECRET,MAX3_LAB_PAIRING_EXPIRES_AT,...rest}=config;
    const statusConfig={...rest,MAX3_LAB_PAIRING_ENABLED:'false',MAX3_LAB_STATUS_ENABLED:'true'};
    await assert.rejects(startLabPairingListener({...f,config:{...statusConfig,MAX3_LAB_PAIRING_SECRET}}),/STATUS_SECRET_FORBIDDEN/);
    listener=await startLabPairingListener({...f,config:statusConfig});
    const statusRequest=await makeLabHaltedStatusRequest({token:local.token,ticket,challenge:'55'.repeat(32)});
    const status=await post('status',statusRequest);
    assert.equal(status.status,200);
    assert.equal(await verifyLabHaltedStatus({token:local.token,request:statusRequest,response:status.body}),true);
    // Public scope and fresh challenge alone do not authenticate a peer;
    // the Windows hosted test repeats this using a genuinely different SID.
    assert.deepEqual(await post('status',{...statusRequest,proof:'00'.repeat(32)}),
      {status:403,body:{ok:false,code:'MAX3_LAB_PAIRING_STATUS_UNCONFIRMED'}});
    assert.deepEqual(await post('commands/next',{}),
      {status:403,body:{ok:false,code:'MAX3_LAB_LOCAL_HTTP_REFUSED'}});
    assert.equal((await post('pairing/confirm',confirmation)).status,503);
    assert.equal((await post('commands/next',{})).status,403);
    assert.equal((await post('status',statusRequest,{authorization:'Bearer fixture'})).status,403);
    assert.equal((await post('status',statusRequest,{'x-forwarded-for':'127.0.0.1'})).status,403);
    assert.equal(await rawPost('/api/max3/lab/status',statusRequest,{host:'localhost:17693'}),403);
    assert.equal((await post('status',{extra:'x'.repeat(3000)})).status,413);
    assert.ok(!JSON.stringify(status.body).includes(local.token));
    await listener.close();listener=null;
    const db=new DatabaseSync(databasePath,{readOnly:true});
    try{
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').get().n,1);
      const row=db.prepare('SELECT * FROM computer_devices').get();
      assert.equal(row.halted,1);assert.equal(row.last_seen_at,0);
      assert.equal(row.capabilities,'[]');assert.equal(row.allowed_apps,'[]');
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='computer_commands'").get().n,0);
    }finally{db.close();}
  }finally{if(listener)await listener.close();}
});

test('HTTP expectation admission refuses unauthorized routes and oversized bodies before 100 Continue',async t=>{
  const f=fixture(t);f.provision();const listener=await startLabPairingListener(f);
  try{
    async function expectRefused(path,headers,expected){
      await new Promise((ok,fail)=>{
        const req=request({host:'127.0.0.1',port:17693,path,method:'POST',
          headers:{'content-type':'application/json','content-length':100,expect:'100-continue',...headers}},res=>{
          res.resume();res.once('end',()=>{try{assert.equal(res.statusCode,expected);ok();}catch(e){fail(e);}});
        });
        req.setTimeout(3000,()=>req.destroy(Error('expectation admission timeout')));
        req.once('error',fail);
        req.once('continue',()=>{req.destroy();fail(Error('unexpected 100 Continue'));});
        req.flushHeaders();
      });
    }
    await expectRefused('/api/max3/lab/commands/next',{},403);
    await expectRefused('/api/max3/lab/pairing/confirm',{authorization:'Bearer fixture'},403);
    await expectRefused('/api/max3/lab/pairing/confirm',{host:'localhost:17693'},403);
    await expectRefused('/api/max3/lab/pairing/confirm',{'content-length':2049},413);
    assert.equal((await post('pairing/proof',f.ticket)).status,200);
    const db=new DatabaseSync(f.databasePath,{readOnly:true});
    try{assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row=>row.name),['max3_lab_database_identity']);}
    finally{db.close();}
  }finally{await listener.close();}
});

test('HTTP upgrade and CONNECT never establish a laboratory tunnel',async t=>{
  const f=fixture(t);f.provision();const listener=await startLabPairingListener(f);
  try{
    async function refuseTunnel(message){
      await new Promise((ok,fail)=>{
        const socket=createConnection({host:'127.0.0.1',port:17693});let bytes=0;
        socket.setTimeout(3000,()=>socket.destroy(Error('tunnel refusal timeout')));
        socket.once('connect',()=>socket.write(message));
        socket.on('data',data=>{bytes+=data.length;});
        socket.on('error',error=>{if(error.code!=='ECONNRESET')fail(error);});
        socket.once('close',()=>{try{assert.equal(bytes,0);ok();}catch(e){fail(e);}});
      });
    }
    await refuseTunnel('GET /api/max3/lab/status HTTP/1.1\r\nHost: 127.0.0.1:17693\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    await refuseTunnel('CONNECT 127.0.0.1:17693 HTTP/1.1\r\nHost: 127.0.0.1:17693\r\n\r\n');
    assert.equal((await post('pairing/proof',f.ticket)).status,200);
  }finally{await listener.close();}
});

test('missing DB, foreign schema, wrong marker, hardlinked DB and ambiguous modes fail before listening',async t=>{
  const f=fixture(t);
  await assert.rejects(startLabPairingListener(f),{code:'ENOENT'});
  f.provision();
  await assert.rejects(startLabPairingListener({...f,config:{...f.config,MAX3_LAB_STATUS_ENABLED:'true'}}),/MODE_INVALID/);
  await assert.rejects(startLabPairingListener({...f,config:{...f.config,DB:'ordinary'}}),/CONFIG_INVALID/);
  await assert.rejects(startLabPairingListener({...f,config:{...f.config,MAX3_LAB_DB_ID:'77'.repeat(32)}}),/IDENTITY_INVALID/);
  const linked=join(f.dir,'second-link.sqlite');
  linkSync(f.databasePath,linked);
  await assert.rejects(startLabPairingListener(f),/DB_PATH_INVALID/);
  rmSync(linked);
  const db=new DatabaseSync(f.databasePath);
  db.exec('CREATE TABLE ordinary_owner_secrets(secret TEXT)');
  db.close();
  await assert.rejects(startLabPairingListener(f),/FOREIGN_SCHEMA/);
  const result=spawnSync(process.execPath,[cli],{env:systemEnv(),encoding:'utf8',timeout:5000});
  assert.equal(result.status,1);
  assert.match(result.stderr,/MAX3_LAB_LOCAL_LISTENER_REFUSED/);
});


test('exact SQLite schema is required; matching names without constraints and extra indexes are refused',async t=>{
  const f=fixture(t);f.provision();
  const db=new DatabaseSync(f.databasePath);
  try{
    db.exec('CREATE TABLE computer_devices(id TEXT,token_hash TEXT)');
    await assert.rejects(startLabPairingListener(f),/FOREIGN_SCHEMA/);
    db.exec('DROP TABLE computer_devices');
    db.exec(LAB_PAIRING_TABLE_SQL[0]);
    db.exec('CREATE INDEX unexpected_token_index ON computer_devices(token_hash)');
    await assert.rejects(startLabPairingListener(f),/FOREIGN_SCHEMA/);
    db.exec('DROP INDEX unexpected_token_index');
    const {MAX3_LAB_PAIRING_SECRET,MAX3_LAB_PAIRING_EXPIRES_AT,...rest}=f.config;
    await assert.rejects(startLabPairingListener({...f,config:{...rest,MAX3_LAB_PAIRING_ENABLED:'false',MAX3_LAB_STATUS_ENABLED:'true'}}),/FOREIGN_SCHEMA/);
    db.prepare("INSERT INTO computer_devices VALUES('foreign','hash','name','windows','[]','[]',1,1,0,'{}')").run();
    await assert.rejects(startLabPairingListener(f),/PARTIAL_ASSOCIATION/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM computer_devices').get().n,1);
  }finally{db.close();}
});

test('empty interrupted schema initialization resumes with the exact receipt and halted device',async t=>{
  const f=fixture(t);f.provision();
  const db=new DatabaseSync(f.databasePath);
  db.exec(LAB_PAIRING_TABLE_SQL[0]);db.close();
  const listener=await startLabPairingListener(f);
  try{
    const proof=await post('pairing/proof',f.ticket);assert.equal(proof.status,200);
    const local=await acceptLabPairingProof({secret,ticket:f.ticket,proof:proof.body.proof});
    const result=await post('pairing/confirm',{...f.ticket,confirmation:local.confirmation});
    assert.equal(result.status,200);
    assert.equal(await verifyLabPairingReceipt({secret,ticket:f.ticket,receipt:result.body}),true);
    const read=new DatabaseSync(f.databasePath,{readOnly:true});
    try{
      assert.equal(read.prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').get().n,1);
      assert.equal(read.prepare('SELECT halted FROM computer_devices').get().halted,1);
    }finally{read.close();}
  }finally{await listener.close();}
});

test('schema changed by a second SQLite connection after startup prevents confirmation and writes',async t=>{
  const f=fixture(t);f.provision();
  const listener=await startLabPairingListener(f);
  const external=new DatabaseSync(f.databasePath);
  try{
    const proof=await post('pairing/proof',f.ticket);assert.equal(proof.status,200);
    const local=await acceptLabPairingProof({secret,ticket:f.ticket,proof:proof.body.proof});
    external.exec(LAB_PAIRING_TABLE_SQL[0]);
    external.exec('CREATE TRIGGER foreign_trigger AFTER INSERT ON computer_devices BEGIN UPDATE computer_devices SET halted=0; END');
    const refused=await post('pairing/confirm',{...f.ticket,confirmation:local.confirmation});
    assert.equal(refused.status,503);
    assert.equal(external.prepare('SELECT COUNT(*) AS n FROM computer_devices').get().n,0);
    assert.equal(external.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name='max3_lab_pairing_receipts'").get().n,0);
    external.exec('DROP TRIGGER foreign_trigger');
    // No implicit retry, new confirmation is safe here only because the
    // fixture explicitly proved no receipt/device was created.
    const result=await post('pairing/confirm',{...f.ticket,confirmation:local.confirmation});
    assert.equal(result.status,200);
  }finally{external.close();await listener.close();}
});

test('a hardlink added to the live database after startup prevents enrollment and halted status',async t=>{
  const f=fixture(t);f.provision();
  const linked=join(f.dir,'unexpected-live-link.sqlite');
  let listener=await startLabPairingListener(f);
  try{
    const proof=await post('pairing/proof',f.ticket);assert.equal(proof.status,200);
    const local=await acceptLabPairingProof({secret,ticket:f.ticket,proof:proof.body.proof});
    const confirmation={...f.ticket,confirmation:local.confirmation};
    linkSync(f.databasePath,linked);
    assert.equal((await post('pairing/confirm',confirmation)).status,503);
    rmSync(linked);
    const read=new DatabaseSync(f.databasePath,{readOnly:true});
    try{
      assert.equal(read.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name='computer_devices'").get().n,0);
    }finally{read.close();}
    // A confirmed absence of side effects permits this fixture-only retry.
    assert.equal((await post('pairing/confirm',confirmation)).status,200);
    await listener.close();listener=null;
    const {MAX3_LAB_PAIRING_SECRET,MAX3_LAB_PAIRING_EXPIRES_AT,...rest}=f.config;
    listener=await startLabPairingListener({...f,config:{...rest,MAX3_LAB_PAIRING_ENABLED:'false',MAX3_LAB_STATUS_ENABLED:'true'}});
    const statusRequest=await makeLabHaltedStatusRequest({token:local.token,ticket:f.ticket,challenge:'66'.repeat(32)});
    assert.equal((await post('status',statusRequest)).status,200);
    linkSync(f.databasePath,linked);
    const denied=await post('status',statusRequest);
    assert.equal(denied.status,503);
    assert.equal(denied.body.ok,false);
    assert.equal(Object.hasOwn(denied.body,'proof'),false);
    rmSync(linked);
    const fresh=await makeLabHaltedStatusRequest({token:local.token,ticket:f.ticket,challenge:'77'.repeat(32)});
    const accepted=await post('status',fresh);
    assert.equal(accepted.status,200);
    assert.equal(await verifyLabHaltedStatus({token:local.token,request:fresh,response:accepted.body}),true);
  }finally{if(listener)await listener.close();}
});


test('replacing the live database pathname with an exact copy is refused even when the schema matches',
  {skip:process.platform==='win32'?'open SQLite file rename is platform-dependent':false},async t=>{
  const f=fixture(t);f.provision();
  const listener=await startLabPairingListener(f);
  const old=join(f.dir,'original.sqlite');
  try{
    assert.equal((await post('pairing/proof',f.ticket)).status,200);
    renameSync(f.databasePath,old);
    copyFileSync(old,f.databasePath);
    const denied=await post('pairing/proof',f.ticket);
    assert.equal(denied.status,503);
    assert.equal(denied.body.ok,false);
    assert.equal(Object.hasOwn(denied.body,'proof'),false);
  }finally{await listener.close();}
});

test('moving the same live database inode into a replacement parent directory refuses pairing proof',
  {skip:process.platform==='win32'?'open SQLite directory rename is platform-dependent':false},async t=>{
  const f=fixture(t);f.provision();
  const worker=join(f.dir,'worker'), previous=join(f.dir,'previous-worker');
  mkdirSync(worker);
  const databasePath=join(worker,'max3-lab-pairing.sqlite');
  renameSync(f.databasePath,databasePath);
  const listener=await startLabPairingListener({...f,databasePath});
  try{
    assert.equal((await post('pairing/proof',f.ticket)).status,200);
    renameSync(worker,previous);
    mkdirSync(worker);
    renameSync(join(previous,'max3-lab-pairing.sqlite'),databasePath);
    // The path, database inode and schema remain unchanged. The ACL-bearing
    // parent is not the directory admitted when the listener started.
    const denied=await post('pairing/proof',f.ticket);
    assert.equal(denied.status,503);
    assert.equal(denied.body.ok,false);
    assert.equal(Object.hasOwn(denied.body,'proof'),false);
  }finally{await listener.close();}
});

test('one local database cannot be re-enrolled to a different pair or device even with the same lab marker',async t=>{
  const f=fixture(t);f.provision();
  let listener=await startLabPairingListener(f);
  try{
    const proof=await post('pairing/proof',f.ticket);
    const local=await acceptLabPairingProof({secret,ticket:f.ticket,proof:proof.body.proof});
    assert.equal((await post('pairing/confirm',{...f.ticket,confirmation:local.confirmation})).status,200);
    await listener.close();listener=null;
    const foreign={...f.config,MAX3_LAB_PAIRING_ID:'88'.repeat(16),MAX3_LAB_PAIRING_DEVICE_ID:'max3-lab-other'};
    // Do not leak a listening socket if the regression is present.
    await assert.rejects(async()=>{
      const unexpected=await startLabPairingListener({...f,config:foreign});
      await unexpected.close();
    },/FOREIGN_ASSOCIATION/);
    const db=new DatabaseSync(f.databasePath,{readOnly:true});
    try{
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').get().n,1);
      assert.equal(db.prepare('SELECT id FROM computer_devices').get().id,f.ticket.device_id);
    }finally{db.close();}
  }finally{if(listener)await listener.close();}
});

test('foreign association injected after startup blocks authenticated status until the exact inventory is restored',async t=>{
  const f=fixture(t);f.provision();
  let listener=await startLabPairingListener(f);
  try{
    const proof=await post('pairing/proof',f.ticket);
    const local=await acceptLabPairingProof({secret,ticket:f.ticket,proof:proof.body.proof});
    assert.equal((await post('pairing/confirm',{...f.ticket,confirmation:local.confirmation})).status,200);
    await listener.close();listener=null;
    const {MAX3_LAB_PAIRING_SECRET,MAX3_LAB_PAIRING_EXPIRES_AT,...rest}=f.config;
    listener=await startLabPairingListener({...f,config:{...rest,MAX3_LAB_PAIRING_ENABLED:'false',MAX3_LAB_STATUS_ENABLED:'true'}});
    const external=new DatabaseSync(f.databasePath);
    try{
      const statusRequest=await makeLabHaltedStatusRequest({token:local.token,ticket:f.ticket,challenge:'91'.repeat(32)});
      assert.equal((await post('status',statusRequest)).status,200);
      // Exact schema still holds, but its inventory is no longer dedicated.
      external.prepare("INSERT INTO computer_devices VALUES('foreign','hash','other','windows','[]','[]',1,1,0,'{}')").run();
      const refused=await post('status',statusRequest);
      assert.equal(refused.status,503);
      assert.equal(Object.hasOwn(refused.body,'proof'),false);
      assert.equal(external.prepare('SELECT COUNT(*) AS n FROM computer_devices').get().n,2);
      external.prepare("DELETE FROM computer_devices WHERE id='foreign'").run();
      const fresh=await makeLabHaltedStatusRequest({token:local.token,ticket:f.ticket,challenge:'92'.repeat(32)});
      const accepted=await post('status',fresh);
      assert.equal(accepted.status,200);
      assert.equal(await verifyLabHaltedStatus({token:local.token,request:fresh,response:accepted.body}),true);
    }finally{external.close();}
  }finally{if(listener)await listener.close();}
});

test('listener readiness refuses an incomplete halted association even with the correct pair and database',async t=>{
  const f=fixture(t);f.provision();let listener=await startLabPairingListener(f);
  try{
    const proof=await post('pairing/proof',f.ticket);
    const local=await acceptLabPairingProof({secret,ticket:f.ticket,proof:proof.body.proof});
    assert.equal((await post('pairing/confirm',{...f.ticket,confirmation:local.confirmation})).status,200);
    await listener.close();listener=null;
    const {MAX3_LAB_PAIRING_SECRET,MAX3_LAB_PAIRING_EXPIRES_AT,...rest}=f.config;
    const statusConfig={...rest,MAX3_LAB_PAIRING_ENABLED:'false',MAX3_LAB_STATUS_ENABLED:'true'};
    const external=new DatabaseSync(f.databasePath);
    try{
      const device=external.prepare('SELECT * FROM computer_devices').get();
      const receipt=external.prepare('SELECT * FROM max3_lab_pairing_receipts').get();
      const key=external.prepare('SELECT credential FROM max3_lab_status_keys').get().credential;
      for(const [mutation,restore,value] of [
        ["UPDATE computer_devices SET metadata='{}'","UPDATE computer_devices SET metadata=?",device.metadata],
        ["UPDATE computer_devices SET capabilities='[1]'","UPDATE computer_devices SET capabilities=?",device.capabilities],
        ["UPDATE computer_devices SET allowed_apps='[1]'","UPDATE computer_devices SET allowed_apps=?",device.allowed_apps],
        ["UPDATE computer_devices SET name='ordinary'","UPDATE computer_devices SET name=?",device.name],
        ["UPDATE computer_devices SET created_at=1","UPDATE computer_devices SET created_at=?",device.created_at],
        ["UPDATE max3_lab_status_keys SET credential='invalid'","UPDATE max3_lab_status_keys SET credential=?",key],
        ["UPDATE max3_lab_pairing_receipts SET nonce='invalid'","UPDATE max3_lab_pairing_receipts SET nonce=?",receipt.nonce],
        ["UPDATE max3_lab_pairing_receipts SET attempt_id='invalid'","UPDATE max3_lab_pairing_receipts SET attempt_id=?",receipt.attempt_id]
      ]){
        external.exec(mutation);
        try{
          await assert.rejects(async()=>{const unexpected=await startLabPairingListener({...f,config:statusConfig});await unexpected.close();},/FOREIGN_ASSOCIATION/,mutation);
        }finally{external.prepare(restore).run(value);}
      }
    }finally{external.close();}
    listener=await startLabPairingListener({...f,config:statusConfig});
    const request=await makeLabHaltedStatusRequest({token:local.token,ticket:f.ticket,challenge:'93'.repeat(32)});
    assert.equal((await post('status',request)).status,200);
  }finally{if(listener)await listener.close();}
});

test('a live pairing listener pins the committed generation and cannot re-enroll after its rows disappear',async t=>{
  const f=fixture(t);f.provision();const listener=await startLabPairingListener(f);
  try{
    const proof=await post('pairing/proof',f.ticket);
    const local=await acceptLabPairingProof({secret,ticket:f.ticket,proof:proof.body.proof});
    const confirmation={...f.ticket,confirmation:local.confirmation};
    assert.equal((await post('pairing/confirm',confirmation)).status,200);
    const external=new DatabaseSync(f.databasePath);
    try{
      const tables=['computer_devices','max3_lab_pairing_receipts','max3_lab_status_keys'];
      const snapshot=tables.map(name=>external.prepare('SELECT * FROM '+name).get());
      external.prepare("UPDATE max3_lab_status_keys SET credential=?").run('45'.repeat(32));
      assert.equal((await post('pairing/proof',f.ticket)).status,503);
      external.prepare("UPDATE max3_lab_status_keys SET credential=?").run(snapshot[2].credential);
      assert.equal((await post('pairing/proof',f.ticket)).status,200);
      external.exec('BEGIN IMMEDIATE;DELETE FROM max3_lab_status_keys;DELETE FROM max3_lab_pairing_receipts;DELETE FROM computer_devices;COMMIT;');
      assert.equal((await post('pairing/proof',f.ticket)).status,503);
      // A repeated confirmation is sent only in this disposable database to
      // prove the listener refuses a replay after loss of its durable rows.
      assert.equal((await post('pairing/confirm',confirmation)).status,503);
      for(const name of tables)assert.equal(external.prepare('SELECT COUNT(*) AS n FROM '+name).get().n,0);
      external.exec('BEGIN IMMEDIATE');
      for(let index=0;index<tables.length;index++){
        const row=snapshot[index],columns=Object.keys(row);
        external.prepare('INSERT INTO '+tables[index]+'('+columns.join(',')+') VALUES('+columns.map(()=>'?').join(',')+')').run(...Object.values(row));
      }
      external.exec('COMMIT');
      const reconciliation=await makeLabPairingReconciliation({secret,ticket:f.ticket,challenge:'94'.repeat(32)});
      const recovered=await post('pairing/reconcile',reconciliation);
      assert.equal(recovered.status,200);
      assert.equal(await verifyLabPairingReceipt({secret,ticket:f.ticket,receipt:recovered.body,reconciliationNonce:'94'.repeat(32)}),true);
    }finally{external.close();}
  }finally{await listener.close();}
});

// CLI refuses arbitrary inherited variables rather than attempting to
// identify every possible secret name. Provisioned fixture only.
test('listener CLI rejects undeclared ambient environment before opening the database',async t=>{
  const f=fixture(t);f.provision();
  const base={...systemEnv(f.dir),...f.config,MAX3_LAB_LOCAL_LISTENER_ENABLED:'true',MAX3_LAB_DB_FILE:f.databasePath};
  for(const key of ['GITHUB_PAT','SSH_AUTH_SOCK','GOOGLE_APPLICATION_CREDENTIALS','NODE_PATH',
    'HTTP_PROXY','MAX3_UNDECLARED_SETTING','NODE_OPTIONS','PATH','USERPROFILE','LOGONSERVER','USERNAME']){
    const result=spawnSync(process.execPath,[cli],{env:{...base,[key]:key==='NODE_OPTIONS'?'--no-warnings':'fixture-only'},
      encoding:'utf8',timeout:10000});
    assert.equal(result.error,undefined,key);
    assert.equal(result.status,1,key);
    assert.match(result.stderr,/MAX3_LAB_LOCAL_LISTENER_REFUSED/,key);
    assert.doesNotMatch(result.stdout,/MAX3_LAB_LOCAL_LISTENER_READY_HALTED_ONLY/,key);
    assert.doesNotMatch(result.stderr,/fixture-only/,key);
  }
  const db=new DatabaseSync(f.databasePath,{readOnly:true});
  try{assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row=>row.name),
    ['max3_lab_database_identity']);}finally{db.close();}
});

// A connection that has supplied headers but withheld its request body must
// not keep the HALTED listener alive indefinitely during shutdown.
test('listener shutdown closes incomplete enrollment without creating a receipt and permits a fresh start',{timeout:15000},async t=>{
  const f=fixture(t);f.provision();
  let listener=await startLabPairingListener(f),req;
  try{
    const proof=await post('pairing/proof',f.ticket);
    const local=await acceptLabPairingProof({secret,ticket:f.ticket,proof:proof.body.proof});
    const body=JSON.stringify({...f.ticket,confirmation:local.confirmation});
    req=request({host:'127.0.0.1',port:17693,path:'/api/max3/lab/pairing/confirm',method:'POST',
      headers:{'content-type':'application/json','content-length':Buffer.byteLength(body),expect:'100-continue'}});
    req.on('error',()=>{});
    req.on('response',res=>res.resume());
    const continued=once(req,'continue');
    req.flushHeaders();
    await continued;
    // The listener has accepted the headers; never deliver the full write.
    req.write(body.slice(0,10));
    const stopping=listener.close();
    assert.equal(listener.close(),stopping);
    let timer;
    try{
      await Promise.race([stopping,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('listener did not close incomplete enrollment')),4000);})]);
    }finally{clearTimeout(timer);}
    listener=null;
    const db=new DatabaseSync(f.databasePath,{readOnly:true});
    try{
      assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row=>row.name),
        ['max3_lab_database_identity']);
    }finally{db.close();}
    listener=await startLabPairingListener(f);
    const fresh={...f.ticket,nonce:'99'.repeat(32)};
    const next=await post('pairing/proof',fresh);
    const accepted=await acceptLabPairingProof({secret,ticket:fresh,proof:next.body.proof});
    const result=await post('pairing/confirm',{...fresh,confirmation:accepted.confirmation});
    assert.equal(result.status,200);
    assert.equal(await verifyLabPairingReceipt({secret,ticket:fresh,receipt:result.body}),true);
  }finally{req?.destroy();if(listener)await listener.close();}
});

// Real SQLite writes are attempted inside the transaction. Advance only
// the qualification clock immediately after the receipt INSERT, reproducing
// expiration between admission and COMMIT without sleeping or using production.
test('ticket expiration inside enrollment transaction rolls back every association row',async t=>{
  const f=fixture(t);f.provision();
  const nativeNow=Date.now.bind(Date);
  let expire=false,inserted=false;
  t.mock.method(Date,'now',()=>expire?f.ticket.expires_at:nativeNow());
  const prepare=DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const statement=prepare.call(this,sql);
    if(sql.includes('INSERT OR IGNORE INTO max3_lab_pairing_receipts')){
      const run=statement.run.bind(statement);
      statement.run=(...args)=>{
        const result=run(...args);
        assert.equal(Number(result.changes),1);
        inserted=true;expire=true;
        return result;
      };
    }
    return statement;
  });
  const listener=await startLabPairingListener(f);
  try{
    const proof=await post('pairing/proof',f.ticket);
    assert.equal(proof.status,200);
    const local=await acceptLabPairingProof({secret,ticket:f.ticket,proof:proof.body.proof});
    const result=await post('pairing/confirm',{...f.ticket,confirmation:local.confirmation});
    assert.equal(inserted,true);
    assert.equal(result.status,503);
    assert.equal(Object.hasOwn(result.body,'receipt_proof'),false);
    const db=new DatabaseSync(f.databasePath,{readOnly:true});
    try{
      for(const name of ['max3_lab_pairing_receipts','computer_devices','max3_lab_status_keys'])
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM '+name).get().n,0,name);
    }finally{db.close();}
    assert.equal((await post('pairing/proof',f.ticket)).status,403);
  }finally{await listener.close();t.mock.restoreAll();}
});

test('WAL-format laboratory DB is refused before a listener can create or use SQLite sidecars', async t => {
  const f=fixture(t);f.provision();
  let listener=await startLabPairingListener(f);
  try{
    const proof=await post('pairing/proof',f.ticket);
    assert.equal(proof.status,200);
    const local=await acceptLabPairingProof({secret,ticket:f.ticket,proof:proof.body.proof});
    assert.equal((await post('pairing/confirm',{...f.ticket,confirmation:local.confirmation})).status,200);
  }finally{await listener.close();}
  const db=new DatabaseSync(f.databasePath);
  try{assert.equal(db.prepare('PRAGMA journal_mode=WAL').get().journal_mode,'wal');}
  finally{db.close();}
  const before=readFileSync(f.databasePath);
  assert.equal(before[18],2);assert.equal(before[19],2);
  const files=readdirSync(f.dir).sort();
  assert.deepEqual(files,['max3-lab-pairing.sqlite']);
  const {MAX3_LAB_PAIRING_SECRET,MAX3_LAB_PAIRING_EXPIRES_AT,...rest}=f.config;
  const statusConfig={...rest,MAX3_LAB_PAIRING_ENABLED:'false',MAX3_LAB_STATUS_ENABLED:'true'};
  for(const config of [statusConfig,f.config]){
    await assert.rejects(async()=>{
      const unexpected=await startLabPairingListener({...f,config});
      await unexpected.close();
    },/MAX3_LAB_LOCAL_DB_JOURNAL_MODE_INVALID/);
    assert.deepEqual(readdirSync(f.dir).sort(),files);
    assert.deepEqual(readFileSync(f.databasePath),before);
  }
});

test('explicit offline provisioning creates one new dedicated database, never overwrites it, and permits real pairing', async t=>{
  const f=fixture(t);
  const worker=join(f.dir,'MEL-Max3-Lab','worker');
  mkdirSync(worker,{recursive:true});
  const databasePath=join(worker,'max3-lab-pairing.sqlite');
  const env={...systemEnv(f.dir),MAX3_LAB_LOCAL_PROVISION_ENABLED:'true',MAX3_LAB_DB_FILE:databasePath,
    MAX3_LAB_DB_ID:labId,MAX3_LAB_PAIRING_SOURCE_SHA:f.ticket.source_sha};
  const provision=extra=>spawnSync(process.execPath,[cli,'--provision-db'],{
    env:{...env,...extra},encoding:'utf8',timeout:10000});
  const result=provision();
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/^MAX3_LAB_LOCAL_DATABASE_PROVISIONED_UNPAIRED$/m);
  assert.deepEqual(readdirSync(worker),['max3-lab-pairing.sqlite']);
  const before=readFileSync(databasePath);
  const db=new DatabaseSync(databasePath,{readOnly:true});
  try {
    assert.deepEqual({...db.prepare('SELECT * FROM max3_lab_database_identity').get()},
      {singleton:1,lab_id:labId,scope:'MAX3_LAB_PAIRING_ONLY',source_sha:f.ticket.source_sha});
    for(const table of ['computer_devices','max3_lab_pairing_receipts','max3_lab_status_keys'])
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,0);
  }finally{db.close();}
  assert.equal(provision().status,1);
  assert.deepEqual(readFileSync(databasePath),before);
  // No listener or activation was started by provisioning: the actual
  // pairing-only listener can now exclusively bind its normal port.
  const listener=await startLabPairingListener({...f,databasePath});
  try{
    const proof=await post('pairing/proof',f.ticket);
    assert.equal(proof.status,200);
    const local=await acceptLabPairingProof({secret,ticket:f.ticket,proof:proof.body.proof});
    const result=await post('pairing/confirm',{...f.ticket,confirmation:local.confirmation});
    assert.equal(result.status,200);
    assert.equal(await verifyLabPairingReceipt({secret,ticket:f.ticket,receipt:result.body}),true);
    assert.equal((await post('commands/next',{})).status,403);
  }finally{await listener.close();}
  assert.equal(provision().status,1);
});

test('offline provisioning refuses ordinary paths, ambient credentials, invalid identifiers and orphaned sidecars', async t=>{
  const f=fixture(t);
  const worker=join(f.dir,'MEL-Max3-Lab','worker');
  mkdirSync(worker,{recursive:true});
  const databasePath=join(worker,'max3-lab-pairing.sqlite');
  const ordinary=join(f.dir,'MEL','worker');
  mkdirSync(ordinary,{recursive:true});
  const ordinaryPath=join(ordinary,'max3-lab-pairing.sqlite');
  const env={...systemEnv(f.dir),MAX3_LAB_LOCAL_PROVISION_ENABLED:'true',MAX3_LAB_DB_FILE:databasePath,
    MAX3_LAB_DB_ID:labId,MAX3_LAB_PAIRING_SOURCE_SHA:f.ticket.source_sha};
  const attempt=extra=>spawnSync(process.execPath,[cli,'--provision-db'],{env:{...env,...extra},encoding:'utf8',timeout:10000});
  for(const extra of [{MAX3_LAB_DB_FILE:ordinaryPath},{GITHUB_TOKEN:'fixture-not-a-secret'},
    {MAX3_LAB_DB_ID:'00'.repeat(32)},{MAX3_LAB_PAIRING_SOURCE_SHA:'not-a-sha'},
    {MAX3_LAB_LOCAL_LISTENER_ENABLED:'true'},{MAX3_LAB_LOCAL_PROVISION_ENABLED:'false'}]){
    assert.equal(attempt(extra).status,1);
    assert.equal(existsSync(databasePath),false);
    assert.equal(existsSync(ordinaryPath),false);
  }
  const orphan=databasePath+'-wal';
  const empty=new DatabaseSync(orphan);empty.close();
  const before=readFileSync(orphan);
  assert.equal(attempt({}).status,1);
  assert.equal(existsSync(databasePath),false);
  assert.deepEqual(readFileSync(orphan),before);
});

test('two independent provisioning processes cannot overwrite an identical dedicated database',async t=>{
  const f=fixture(t);
  const worker=join(f.dir,'MEL-Max3-Lab','worker');
  mkdirSync(worker,{recursive:true});
  const databasePath=join(worker,'max3-lab-pairing.sqlite');
  const env={...systemEnv(f.dir),MAX3_LAB_LOCAL_PROVISION_ENABLED:'true',MAX3_LAB_DB_FILE:databasePath,
    MAX3_LAB_DB_ID:labId,MAX3_LAB_PAIRING_SOURCE_SHA:f.ticket.source_sha};
  const attempts=await Promise.all([0,1].map(async()=>{
    const child=spawn(process.execPath,[cli,'--provision-db'],{env,stdio:'ignore',windowsHide:true});
    const [code]=await once(child,'exit');return code;
  }));
  assert.deepEqual(attempts.sort(),[0,1]);
  assert.deepEqual(readdirSync(worker),['max3-lab-pairing.sqlite']);
  const db=new DatabaseSync(databasePath,{readOnly:true});
  try{
    assert.equal(db.prepare('SELECT lab_id FROM max3_lab_database_identity').get().lab_id,labId);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM computer_devices').get().n,0);
  }finally{db.close();}
});

test('provisioning refuses an aliased laboratory root without writing into its target',async t=>{
  const f=fixture(t);
  const target=join(f.dir,'other-tree');
  mkdirSync(join(target,'worker'),{recursive:true});
  const alias=join(f.dir,'MEL-Max3-Lab');
  symlinkSync(target,alias,process.platform==='win32'?'junction':'dir');
  const result=spawnSync(process.execPath,[cli,'--provision-db'],{env:{...systemEnv(f.dir),
    MAX3_LAB_LOCAL_PROVISION_ENABLED:'true',MAX3_LAB_DB_FILE:join(alias,'worker','max3-lab-pairing.sqlite'),
    MAX3_LAB_DB_ID:labId,MAX3_LAB_PAIRING_SOURCE_SHA:f.ticket.source_sha},encoding:'utf8',timeout:10000});
  assert.equal(result.status,1);
  assert.deepEqual(readdirSync(join(target,'worker')),[]);
});


test('offline provisioning rolls back if an ancestor directory is replaced before commit',
  {skip:process.platform==='win32'?'open SQLite directory rename is platform-dependent':false}, t=>{
  const f=fixture(t);
  const ancestor=join(f.dir,'ancestor'), previous=join(f.dir,'previous');
  const root=join(ancestor,'MEL-Max3-Lab'),worker=join(root,'worker');
  mkdirSync(worker,{recursive:true});
  const databasePath=join(worker,'max3-lab-pairing.sqlite');
  let swapped=false;
  const prepare=DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO max3_lab_database_identity(singleton')){
      const run=statement.run.bind(statement);
      statement.run=(...args)=>{
        const result=run(...args);
        renameSync(ancestor,previous);
        mkdirSync(ancestor);
        renameSync(join(previous,'MEL-Max3-Lab'),root);
        swapped=true;
        return result;
      };
    }
    return statement;
  });
  assert.throws(()=>provisionLabDatabase({databasePath,labId,sourceSha:f.ticket.source_sha}),
    /MAX3_LAB_LOCAL_PROVISION_PATH_INVALID/);
  assert.equal(swapped,true);
  t.mock.restoreAll();
  const db=new DatabaseSync(databasePath,{readOnly:true});
  try{assert.deepEqual(db.prepare('SELECT name FROM sqlite_schema').all(),[]);}
  finally{db.close();}
});

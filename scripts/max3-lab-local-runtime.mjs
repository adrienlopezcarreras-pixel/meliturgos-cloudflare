// Standalone, loopback-only pairing/status listener. No production worker,
// Wrangler config, model, command transport or activation is loaded here.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, openSync, readSync, closeSync, fstatSync } from 'node:fs';
import { basename, isAbsolute, resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import worker, { LAB_DATABASE_IDENTITY_SQL, LAB_PAIRING_TABLE_SQL, haltedMetadata } from '../src/max3/lab-pairing.js';
import { LAB_DEVICE_ID } from '../src/max3/lab-device-identity.js';

const HOST='127.0.0.1', PORT=17693, ORIGIN='http://127.0.0.1:17693';
const HEX64=/^[a-f0-9]{64}$/, HEX32=/^[a-f0-9]{32}$/, SHA=/^[a-f0-9]{40}$/;
const DB_NAME='max3-lab-pairing.sqlite';
const ROUTES=new Set(['/api/max3/lab/pairing/proof','/api/max3/lab/pairing/confirm',
  '/api/max3/lab/pairing/reconcile','/api/max3/lab/status']);
const TABLES=new Set(['max3_lab_database_identity','computer_devices','max3_lab_pairing_receipts','max3_lab_status_keys']);
const CONFIG_KEYS=new Set(['MAX3_LAB_DB_ID','MAX3_LAB_PAIRING_ENABLED','MAX3_LAB_STATUS_ENABLED',
  'MAX3_LAB_PAIRING_ID','MAX3_LAB_PAIRING_DEVICE_ID','MAX3_LAB_PAIRING_SOURCE_SHA',
  'MAX3_LAB_PAIRING_EXPIRES_AT','MAX3_LAB_PAIRING_SECRET']);
// On Windows libuv uv_spawn fills missing required variables from the
// parent environment. A trusted launcher must explicitly blank the unused
// ones, rather than let uv_spawn restore the parent's PATH/profile/identity.
export const LAB_WINDOWS_UNUSED_ENV=Object.freeze(Object.fromEntries(
  ['HOMEDRIVE','HOMEPATH','LOGONSERVER','PATH','USERDOMAIN','USERNAME','USERPROFILE'].map(key=>[key,''])));
const nonzero=value=>typeof value==='string'&&HEX64.test(value)&&!/^0+$/.test(value);
function refuse(code){throw new Error(code);}

function validatedConfig(config) {
  if(!config || Reflect.ownKeys(config).some(k=>!CONFIG_KEYS.has(k)) ||
      !nonzero(config.MAX3_LAB_DB_ID) || typeof config.MAX3_LAB_PAIRING_ID!=='string' ||
      !HEX32.test(config.MAX3_LAB_PAIRING_ID) || typeof config.MAX3_LAB_PAIRING_DEVICE_ID!=='string' ||
      !LAB_DEVICE_ID.test(config.MAX3_LAB_PAIRING_DEVICE_ID) || typeof config.MAX3_LAB_PAIRING_SOURCE_SHA!=='string' ||
      !SHA.test(config.MAX3_LAB_PAIRING_SOURCE_SHA)) refuse('MAX3_LAB_LOCAL_CONFIG_INVALID');
  const pairing=config.MAX3_LAB_PAIRING_ENABLED==='true' && config.MAX3_LAB_STATUS_ENABLED==='false';
  const status=config.MAX3_LAB_PAIRING_ENABLED==='false' && config.MAX3_LAB_STATUS_ENABLED==='true';
  if(!pairing&&!status) refuse('MAX3_LAB_LOCAL_MODE_INVALID');
  if(pairing){
    const expires=Number(config.MAX3_LAB_PAIRING_EXPIRES_AT), now=Date.now();
    if(!nonzero(config.MAX3_LAB_PAIRING_SECRET)||!Number.isSafeInteger(expires)||expires<=now||expires-now>600000)
      refuse('MAX3_LAB_LOCAL_PAIRING_TICKET_INVALID');
  } else if(Object.hasOwn(config,'MAX3_LAB_PAIRING_SECRET')||Object.hasOwn(config,'MAX3_LAB_PAIRING_EXPIRES_AT')) {
    refuse('MAX3_LAB_LOCAL_STATUS_SECRET_FORBIDDEN');
  }
  return {config:Object.freeze({...config}),pairing};
}

function canonicalExistingFile(path) {
  if(typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path||basename(path)!==DB_NAME||
    (process.platform==='win32'&&!/^[A-Za-z]:\\/.test(path)))
    refuse('MAX3_LAB_LOCAL_DB_PATH_INVALID');
  const canonical=realpathSync.native(path);
  // A path through a symlink/junction is not independently provisioned.
  const comparable=value=>process.platform==='win32'?value.toLowerCase():value;
  if(comparable(canonical)!==comparable(path)||(!lstatSync(path).isFile()||lstatSync(path).nlink!==1))
    refuse('MAX3_LAB_LOCAL_DB_PATH_INVALID');
  for(const suffix of ['-journal','-wal','-shm']){
    const side=path+suffix;
    try{
      if(!lstatSync(side).isFile()||lstatSync(side).nlink!==1||comparable(realpathSync.native(side))!==comparable(side))
        refuse('MAX3_LAB_LOCAL_DB_PATH_INVALID');
      if(suffix!=='-journal')refuse('MAX3_LAB_LOCAL_DB_JOURNAL_MODE_INVALID');
    }catch(error){if(error?.code!=='ENOENT')throw error;}
  }
  // SQLite read-only WAL connections can still create or use shared-memory
  // sidecars. Require rollback-journal format before opening SQLite, even
  // when no WAL/SHM files currently exist. Never convert a supplied DB.
  const fd=openSync(canonical,'r');
  try{
    const header=Buffer.alloc(20);
    if(readSync(fd,header,0,header.length,0)!==header.length||
      !header.subarray(0,16).equals(Buffer.from('SQLite format 3\0'))||
      header[18]!==1||header[19]!==1)refuse('MAX3_LAB_LOCAL_DB_JOURNAL_MODE_INVALID');
  }finally{closeSync(fd);}
  return canonical;
}

// Compare complete stored DDL and index inventory, not merely table names.
// A fresh SQLite reference uses the exact same DDL as the protocol. No
// data from the candidate database is executed to construct the reference.
function schemaObjects(sqlite){
  return sqlite.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name").all();
}
function expectedSchema(){
  const reference=new DatabaseSync(':memory:',{allowExtension:false});
  try{
    reference.exec(LAB_DATABASE_IDENTITY_SQL);
    for(const sql of LAB_PAIRING_TABLE_SQL)reference.exec(sql);
    return schemaObjects(reference);
  }finally{reference.close();}
}
function assertSchema(sqlite,expected,pairing){
  const objects=schemaObjects(sqlite);
  const present=new Set(objects.filter(row=>row.type==='table').map(row=>row.name));
  if(!present.has('max3_lab_database_identity')||[...present].some(name=>!TABLES.has(name))||
      (!pairing&&present.size!==TABLES.size))refuse('MAX3_LAB_LOCAL_DB_FOREIGN_SCHEMA');
  const required=expected.filter(row=>present.has(row.tbl_name));
  if(JSON.stringify(objects)!==JSON.stringify(required))refuse('MAX3_LAB_LOCAL_DB_FOREIGN_SCHEMA');
  // Interrupted schema initialization may be resumed only if every existing
  // pairing table is empty. Never rebuild a partial persisted association.
  if(present.size!==TABLES.size){
    for(const name of present){
      if(name!=='max3_lab_database_identity'&&sqlite.prepare('SELECT 1 FROM '+name+' LIMIT 1').get())
        refuse('MAX3_LAB_LOCAL_DB_PARTIAL_ASSOCIATION');
    }
  }
  return present.size===TABLES.size;
}

// Offline, write-once provisioning of an empty database. The operator must
// independently prepare the worker account and ACL-qualified directory;
// this function does not create profiles, directories, credentials or grants.
export function provisionLabDatabase({databasePath,labId,sourceSha}={}){
  if(!nonzero(labId)||typeof sourceSha!=='string'||!SHA.test(sourceSha)||/^0+$/.test(sourceSha))
    refuse('MAX3_LAB_LOCAL_PROVISION_IDENTITY_INVALID');
  if(typeof databasePath!=='string'||!isAbsolute(databasePath)||resolve(databasePath)!==databasePath||
    basename(databasePath)!==DB_NAME||(process.platform==='win32'&&!/^[A-Za-z]:\\/.test(databasePath)))
    refuse('MAX3_LAB_LOCAL_PROVISION_PATH_INVALID');
  const parent=dirname(databasePath), root=dirname(parent);
  const comparable=value=>process.platform==='win32'?value.toLowerCase():value;
  if(basename(parent)!=='worker'||basename(root)!=='MEL-Max3-Lab')
    refuse('MAX3_LAB_LOCAL_PROVISION_PATH_INVALID');
  function directoryIdentity(dir){
    const info=lstatSync(dir,{bigint:true});
    if(!info.isDirectory()||comparable(realpathSync.native(dir))!==comparable(dir))
      refuse('MAX3_LAB_LOCAL_PROVISION_PATH_INVALID');
    return [info.dev,info.ino];
  }
  // Pin the full ancestor chain just as the listener does. Moving the same
  // lab root/file into a replaced ancestor can change its access boundary
  // without changing either of the two innermost directory identities.
  const directories=[];
  for(let dir=parent;;dir=dirname(dir)){
    directories.push({dir,identity:directoryIdentity(dir)});
    if(dirname(dir)===dir)break;
  }
  function guardDirectory(){
    for(const {dir,identity} of directories){
      if(directoryIdentity(dir).some((value,index)=>value!==identity[index]))
        refuse('MAX3_LAB_LOCAL_PROVISION_PATH_INVALID');
    }
  }
  for(const suffix of ['-journal','-wal','-shm']){
    try{lstatSync(databasePath+suffix);refuse('MAX3_LAB_LOCAL_PROVISION_SIDECAR_PRESENT');}
    catch(error){if(error?.code!=='ENOENT')throw error;}
  }
  // Exclusive file creation refuses existing databases and symlinks. Never
  // remove a failed or interrupted provision automatically: inspect it
  // independently instead of retrying against an ambiguous existing file.
  const fd=openSync(databasePath,'wx',0o600);
  try{
    const original=fstatSync(fd,{bigint:true});
    function guardCreated(){
      guardDirectory();
      const current=lstatSync(databasePath,{bigint:true});
      if(!current.isFile()||current.dev!==original.dev||current.ino!==original.ino||current.nlink!==1n||
        comparable(realpathSync.native(databasePath))!==comparable(databasePath))
        refuse('MAX3_LAB_LOCAL_PROVISION_PATH_INVALID');
    }
    guardCreated();
    const sqlite=new DatabaseSync(databasePath,{allowExtension:false});
    try{
      sqlite.exec('PRAGMA trusted_schema=OFF');
      sqlite.exec('BEGIN IMMEDIATE');
      try{
        guardCreated();
        if(schemaObjects(sqlite).length!==0||sqlite.prepare('PRAGMA journal_mode').get().journal_mode!=='delete')
          refuse('MAX3_LAB_LOCAL_PROVISION_NOT_EMPTY');
        sqlite.exec(LAB_DATABASE_IDENTITY_SQL);
        for(const sql of LAB_PAIRING_TABLE_SQL)sqlite.exec(sql);
        sqlite.prepare('INSERT INTO max3_lab_database_identity(singleton,lab_id,scope,source_sha) VALUES(1,?,?,?)')
          .run(labId,'MAX3_LAB_PAIRING_ONLY',sourceSha);
        if(!assertSchema(sqlite,expectedSchema(),false)||
          ['computer_devices','max3_lab_pairing_receipts','max3_lab_status_keys'].some(name=>sqlite.prepare('SELECT 1 FROM '+name+' LIMIT 1').get()))
          refuse('MAX3_LAB_LOCAL_PROVISION_NOT_EMPTY');
        guardCreated();
        sqlite.exec('COMMIT');
      }catch(error){sqlite.exec('ROLLBACK');throw error;}
    }finally{sqlite.close();}
    guardCreated();
    canonicalExistingFile(databasePath);
    return {status:'UNPAIRED',scope:'MAX3_LAB_PAIRING_ONLY'};
  }finally{closeSync(fd);}
}

// A database is dedicated to exactly one configured pair, not just one
// schema. This check is applied inside each transaction, including reads
// and the post-write check of the atomic enrollment batch.
function assertAssociation(sqlite,config,pairing,complete){
  const marker=sqlite.prepare('SELECT lab_id,scope,source_sha FROM max3_lab_database_identity WHERE singleton=1').get();
  if(marker?.lab_id!==config.MAX3_LAB_DB_ID||marker.scope!=='MAX3_LAB_PAIRING_ONLY'||
    marker.source_sha!==config.MAX3_LAB_PAIRING_SOURCE_SHA)
    refuse('MAX3_LAB_LOCAL_DB_IDENTITY_INVALID');
  if(!complete)return null; // assertSchema already proved that partial tables are empty.
  const counts=['computer_devices','max3_lab_pairing_receipts','max3_lab_status_keys']
    .map(name=>sqlite.prepare('SELECT COUNT(*) AS n FROM '+name).get().n);
  if(pairing&&counts.every(n=>n===0))return null;
  if(!counts.every(n=>n===1))refuse('MAX3_LAB_LOCAL_DB_FOREIGN_ASSOCIATION');
  const scope={pairing_id:config.MAX3_LAB_PAIRING_ID,device_id:config.MAX3_LAB_PAIRING_DEVICE_ID,
    source_sha:config.MAX3_LAB_PAIRING_SOURCE_SHA};
  const association=sqlite.prepare(`SELECT r.pairing_id,r.device_id,r.source_sha,r.token_hash,
    r.nonce,r.confirmed_at,r.attempt_id,k.credential FROM max3_lab_pairing_receipts r
    JOIN computer_devices d ON d.id=r.device_id AND d.token_hash=r.token_hash
    JOIN max3_lab_status_keys k ON k.pairing_id=r.pairing_id
    WHERE r.pairing_id=? AND r.device_id=? AND r.source_sha=? AND d.halted=1 AND d.last_seen_at=0
      AND d.created_at=r.confirmed_at AND d.name='MAX3 Lab' AND d.platform='windows'
      AND d.capabilities='[]' AND d.allowed_apps='[]' AND d.metadata=?`)
    .get(scope.pairing_id,scope.device_id,scope.source_sha,haltedMetadata(scope));
  if(!association || !nonzero(association.token_hash) || !nonzero(association.credential) ||
      typeof association.nonce!=='string' || !HEX64.test(association.nonce) ||
      !Number.isSafeInteger(association.confirmed_at) || association.confirmed_at<=0 ||
      association.confirmed_at>Date.now() ||
      (pairing&&association.confirmed_at>=Number(config.MAX3_LAB_PAIRING_EXPIRES_AT)) ||
      typeof association.attempt_id!=='string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(association.attempt_id))
    refuse('MAX3_LAB_LOCAL_DB_FOREIGN_ASSOCIATION');
  // Retain only the generation digest, not a second plaintext credential.
  return createHash('sha256').update(JSON.stringify(association)).digest('hex');
}

// The file and marker must already exist and have independently qualified
// permissions. The listener never provisions a DB or copies production data.
function openDatabase(path,config,pairing,isStopping){
  const canonical=canonicalExistingFile(path);
  const original=lstatSync(canonical,{bigint:true});
  // The same database inode can be moved into a replacement directory at
  // its original pathname. Pin the ancestor directory identities too: the
  // newly substituted directory could have different ACLs or sidecars.
  const comparable=value=>process.platform==='win32'?value.toLowerCase():value;
  const directories=[];
  function directoryIdentity(dir){
    const info=lstatSync(dir,{bigint:true});
    if(!info.isDirectory()||comparable(realpathSync.native(dir))!==comparable(dir))
      refuse('MAX3_LAB_LOCAL_DB_PATH_INVALID');
    return [info.dev,info.ino];
  }
  for(let dir=dirname(canonical);;dir=dirname(dir)){
    directories.push({dir,identity:directoryIdentity(dir)});
    if(dirname(dir)===dir)break;
  }
  const sqlite=new DatabaseSync(canonical,{readOnly:!pairing,allowExtension:false});
  try{
    // Reject a removed, substituted or newly linked database even after
    // startup. This is a supplementary fence, not a substitute for NTFS ACLs.
    function guardFile(){
      for(const {dir,identity} of directories){
        if(directoryIdentity(dir).some((value,index)=>value!==identity[index]))
          refuse('MAX3_LAB_LOCAL_DB_PATH_INVALID');
      }
      const current=lstatSync(canonicalExistingFile(path),{bigint:true});
      if(current.dev!==original.dev||current.ino!==original.ino||current.nlink!==1n)
        refuse('MAX3_LAB_LOCAL_DB_PATH_INVALID');
    }
    guardFile();
    sqlite.exec('PRAGMA trusted_schema=OFF');
    const expected=expectedSchema();
    // undefined: initial startup only; null: known empty; digest: immutable
    // enrolled generation. A fresh process still needs its independently
    // provisioned database; this cannot establish rollback-proof storage.
    let pinnedAssociation;
    const guard=({allowEnrollment=false}={})=>{
      guardFile();
      const association=assertAssociation(sqlite,config,pairing,assertSchema(sqlite,expected,pairing));
      if(pinnedAssociation!==undefined && association!==pinnedAssociation &&
          !(allowEnrollment && pinnedAssociation===null && association!==null))
        refuse('MAX3_LAB_LOCAL_DB_FOREIGN_ASSOCIATION');
      return association;
    };
    // Guard reads/writes within their own transaction: an external schema
    // change after startup cannot interleave with a guarded SQL operation.
    function guardWriteTicket(){
      const now=Date.now(), expires=Number(config.MAX3_LAB_PAIRING_EXPIRES_AT);
      if(!Number.isSafeInteger(now)||!Number.isSafeInteger(expires)||expires<=now||expires-now>600000)
        refuse('MAX3_LAB_LOCAL_PAIRING_TICKET_INVALID');
    }
    function transaction(write,operation){
      // Once close is requested, no asynchronous protocol continuation may
      // enter SQLite, even if its socket was already disconnected. A sync
      // transaction that committed before close remains durable.
      if(isStopping())refuse('MAX3_LAB_LOCAL_LISTENER_STOPPING');
      if(write&&!pairing)refuse('MAX3_LAB_LOCAL_DB_BATCH_REFUSED');
      if(write)guardWriteTicket();
      guardFile();
      sqlite.exec(write?'BEGIN IMMEDIATE':'BEGIN');
      try{
        let association=guard();
        const result=operation();
        // Recheck identity even on read-only status before returning data.
        if(write){
          association=guard({allowEnrollment:true});
          // Admission before HMAC/SQL is insufficient: an enrollment
          // ticket may expire while the transaction is in progress.
          // Refuse before COMMIT so all attempted association rows roll back.
          guardWriteTicket();
        }else guardFile();
        sqlite.exec('COMMIT');
        // Never pin an uncommitted generation. After a successful commit,
        // neither a changed receipt nor a newly empty inventory can be used.
        pinnedAssociation=association;
        return result;
      }catch(error){sqlite.exec('ROLLBACK');throw error;}
    }
    transaction(false,()=>null); // Validate the marker and inventory before listening.
    const execution=new WeakMap();
    const db={
      prepare(sql){
        let bindings=[];
        const statement={
          bind(...args){bindings=args;return statement;},
          async first(){return transaction(false,()=>sqlite.prepare(sql).get(...bindings)||null);},
          async run(){return transaction(true,run);},
        };
        function run(){
          const result=sqlite.prepare(sql).run(...bindings);
          return {success:true,meta:{changes:Number(result.changes)}};
        }
        // The synchronous operation is internal to this DB, never exposed
        // over HTTP; the transaction has no asynchronous gap.
        execution.set(statement,run);
        return statement;
      },
      async batch(statements){
        if(!pairing||statements.some(statement=>!execution.has(statement)))
          refuse('MAX3_LAB_LOCAL_DB_BATCH_REFUSED');
        return transaction(true,()=>statements.map(statement=>execution.get(statement)()));
      },
    };
    return {db,close:()=>sqlite.close()};
  }catch(error){sqlite.close();throw error;}
}

export async function startLabPairingListener({databasePath,config}={}){
  const validated=validatedConfig(config);
  let stopping=false;
  const local=openDatabase(databasePath,validated.config,validated.pairing,()=>stopping);
  const env=Object.freeze({...validated.config,LAB_DB:local.db});
  const send=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','connection':'close'});res.end(JSON.stringify(value));};
  const error=(res,status)=>send(res,status,{ok:false,code:'MAX3_LAB_LOCAL_HTTP_REFUSED'});
  // Node's default Expect: 100-continue handling sends an interim success
  // before the request listener runs. Apply the same admission gate before
  // acknowledging a body, including on the unauthenticated loopback port.
  function admit(req,res){
    if(stopping){req.destroy();return false;}
    if(req.socket.remoteAddress!==HOST||req.socket.localAddress!==HOST||
      req.headers.host!==HOST+':'+PORT||req.rawHeaders.filter((v,i)=>i%2===0&&v.toLowerCase()==='host').length!==1||
      req.method!=='POST'||!ROUTES.has(req.url)||
      ['authorization','cookie','forwarded','x-forwarded-host','x-forwarded-for','x-forwarded-proto','upgrade'].some(k=>req.headers[k]!==undefined)){
      req.resume();error(res,403);return false;
    }
    if(Number(req.headers['content-length']||0)>2048){req.resume();error(res,413);return false;}
    return true;
  }
  async function handle(req,res){
    try{
      if(!admit(req,res))return;
      const chunks=[];let total=0;
      for await(const chunk of req){
        total+=chunk.length;
        if(total>2048){req.destroy();return;}
        chunks.push(chunk);
      }
      if(stopping){req.destroy();return;}
      const response=await worker.fetch(new Request(ORIGIN+req.url,{method:'POST',
        headers:{'content-type':req.headers['content-type']||''},body:Buffer.concat(chunks)}),env);
      const value=await response.json();
      if(stopping||res.destroyed){res.destroy();return;}
      send(res,response.status,value);
    }catch{if(!res.headersSent&&!res.destroyed)error(res,503);else res.destroy();}
  }
  const server=createServer({requestTimeout:10000,headersTimeout:5000,connectionsCheckingInterval:1000,maxHeaderSize:8192},handle);
  server.on('checkContinue',(req,res)=>{
    if(!admit(req,res))return;
    res.writeContinue();void handle(req,res);
  });
  // No alternate protocol or HTTP tunnel is part of the laboratory API.
  server.on('upgrade',(_req,socket)=>socket.destroy());
  server.on('connect',(_req,socket)=>socket.destroy());
  server.maxConnections=16;
  try{
    await new Promise((ok,fail)=>{server.once('error',fail);server.listen({host:HOST,port:PORT,exclusive:true},ok);});
  }catch(error){local.close();throw error;}
  let closed;
  return {address:server.address(),close(){
    if(!closed){
      stopping=true;
      closed=new Promise((ok,fail)=>{server.close(error=>{
        try{local.close();}catch(e){fail(e);return;}error?fail(error):ok();
      });
      // Stop accepting first, then terminate even active HTTP connections
      // that could otherwise delay cleanup while withholding their body.
      server.closeAllConnections();});
    }
    return closed;
  }};
}

// Explicit CLI only. Never read Wrangler, .env, production secrets or command
// line credentials. An isolated administrator must provision the file/ACL and
// set only the documented lab configuration in a dedicated process environment.
function assertDedicatedEnvironment(allowedKeys){
  // The launcher must construct this environment BEFORE Node starts: this
  // check cannot undo loader flags or code already executed by the host.
  const systemKeys=new Set(['SYSTEMROOT','WINDIR','SYSTEMDRIVE','TEMP','TMP','TMPDIR']);
  const keys=Object.keys(process.env);
  if(new Set(keys.map(k=>k.toUpperCase())).size!==keys.length||
    keys.some(k=>!allowedKeys.has(k)&&!systemKeys.has(k.toUpperCase())&&!(process.platform==='win32'&&
      Object.hasOwn(LAB_WINDOWS_UNUSED_ENV,k.toUpperCase())&&process.env[k]==='')))
    refuse('MAX3_LAB_LOCAL_ENV_REFUSED');
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{
    if(process.argv.length===3&&process.argv[2]==='--provision-db'){
      if(process.env.MAX3_LAB_LOCAL_PROVISION_ENABLED!=='true')refuse('MAX3_LAB_LOCAL_EXPLICIT_PROVISION_REQUIRED');
      assertDedicatedEnvironment(new Set(['MAX3_LAB_LOCAL_PROVISION_ENABLED','MAX3_LAB_DB_FILE',
        'MAX3_LAB_DB_ID','MAX3_LAB_PAIRING_SOURCE_SHA']));
      provisionLabDatabase({databasePath:process.env.MAX3_LAB_DB_FILE,labId:process.env.MAX3_LAB_DB_ID,
        sourceSha:process.env.MAX3_LAB_PAIRING_SOURCE_SHA});
      console.log('MAX3_LAB_LOCAL_DATABASE_PROVISIONED_UNPAIRED');
    }else{
      if(process.argv.length!==2||process.env.MAX3_LAB_LOCAL_LISTENER_ENABLED!=='true')
        refuse('MAX3_LAB_LOCAL_EXPLICIT_START_REQUIRED');
      assertDedicatedEnvironment(new Set([...CONFIG_KEYS,'MAX3_LAB_LOCAL_LISTENER_ENABLED','MAX3_LAB_DB_FILE']));
      const config=Object.fromEntries([...CONFIG_KEYS].filter(k=>Object.hasOwn(process.env,k)).map(k=>[k,process.env[k]]));
      const listener=await startLabPairingListener({databasePath:process.env.MAX3_LAB_DB_FILE,config});
      console.log('MAX3_LAB_LOCAL_LISTENER_READY_HALTED_ONLY');
      for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{listener.close().catch(()=>{process.exitCode=1;});});
    }
  }catch{console.error('MAX3_LAB_LOCAL_LISTENER_REFUSED');process.exitCode=1;}
}

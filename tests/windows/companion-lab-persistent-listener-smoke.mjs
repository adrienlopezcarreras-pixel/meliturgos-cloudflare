// Hosted native Windows only. Real listener CLI, real disk SQLite, two
// independent PowerShell processes, actual NTFS/DPAPI storage. No production.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { LAB_WINDOWS_UNUSED_ENV } from '../../scripts/max3-lab-local-runtime.mjs';

assert.ok(process.platform==='win32'&&process.env.GITHUB_ACTIONS==='true'&&
  process.env.RUNNER_ENVIRONMENT==='github-hosted'&&process.env.RUNNER_OS==='Windows',
  'MAX3_LAB_PERSISTENT_HOSTED_REQUIRED');
const systemKeys=['systemroot','windir','systemdrive','path','pathext','comspec','temp','tmp',
  'userprofile','localappdata','appdata','homedrive','homepath','computername','username',
  'userdomain','programdata','programfiles','programfiles(x86)','psmodulepath'];
const systemEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>systemKeys.includes(key.toLowerCase())));
const nativeGuard={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',RUNNER_OS:'Windows'};
const cli=fileURLToPath(new URL('../../scripts/max3-lab-local-runtime.mjs',import.meta.url));
const ps=fileURLToPath(new URL('./companion-lab-persistent-listener-smoke.ps1',import.meta.url));
const split=process.argv.includes('--split-accounts');
const base=realpathSync.native(mkdtempSync(join(split?process.env.ProgramData:tmpdir(),'max3-persistent-native-')));
const client=join(base,'client'),worker=join(base,'MEL-Max3-Lab','worker');
const databasePath=join(worker,'max3-lab-pairing.sqlite');
const expiry=Date.now()+240000;
const scope={MAX3_LAB_DB_ID:'fe'.repeat(32),MAX3_LAB_PAIRING_ID:'11'.repeat(16),
  MAX3_LAB_PAIRING_DEVICE_ID:'max3-lab-native-persistent',MAX3_LAB_PAIRING_SOURCE_SHA:'22'.repeat(20)};
const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
function run(executable,args,env,timeout,input=false){
  const child=spawn(executable,args,{env,windowsHide:true,stdio:[input?'pipe':'ignore','pipe','pipe']});
  if(input)child.stdin.on('error',()=>{});
  let stdout='',stderr='';
  let timer;
  const exited=new Promise((ok,fail)=>{
    timer=setTimeout(()=>{child.kill();fail(new Error('MAX3_LAB_PERSISTENT_NATIVE_TIMEOUT'));},timeout);
    child.once('error',error=>{clearTimeout(timer);fail(error);});
    child.once('close',code=>{clearTimeout(timer);ok({code,stdout,stderr});});
    child.stdout.on('data',data=>{stdout+=data.toString();if(stdout.length>16384)child.kill();});
    child.stderr.on('data',data=>{stderr+=data.toString();if(stderr.length>16384)child.kill();});
  });
  // Attach a rejection handler immediately even while awaiting readiness.
  exited.catch(()=>{});
  return {child,exited,get stdout(){return stdout;},async stop(){
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited;
  }};
}
async function provision(){
  const listenerSystem=Object.fromEntries(Object.entries(systemEnv).filter(([key])=>['systemroot','windir','systemdrive'].includes(key.toLowerCase())));
  const env={...listenerSystem,...LAB_WINDOWS_UNUSED_ENV,TEMP:worker,TMP:worker,
    MAX3_LAB_LOCAL_PROVISION_ENABLED:'true',MAX3_LAB_DB_FILE:databasePath,
    MAX3_LAB_DB_ID:scope.MAX3_LAB_DB_ID,MAX3_LAB_PAIRING_SOURCE_SHA:scope.MAX3_LAB_PAIRING_SOURCE_SHA};
  const process=run(processExec,[cli,'--provision-db'],env,30000);
  try{
    const result=await process.exited;
    assert.equal(result.code,0,'native offline DB provisioning failed: '+result.stderr.slice(0,1000));
    assert.match(result.stdout,/^MAX3_LAB_LOCAL_DATABASE_PROVISIONED_UNPAIRED\s*$/m);
    console.log('MAX3_LAB_PERSISTENT_NATIVE_PROVISION_OK');
  }finally{await process.stop().catch(()=>{});}
}
async function start(mode){
  const pairing=mode==='pairing';
  const listenerSystem=Object.fromEntries(Object.entries(systemEnv).filter(([key])=>['systemroot','windir','systemdrive'].includes(key.toLowerCase())));
  const env={...listenerSystem,...LAB_WINDOWS_UNUSED_ENV,TEMP:worker,TMP:worker,...scope,MAX3_LAB_LOCAL_LISTENER_ENABLED:'true',MAX3_LAB_DB_FILE:databasePath,
    MAX3_LAB_PAIRING_ENABLED:String(pairing),MAX3_LAB_STATUS_ENABLED:String(!pairing),
    ...(pairing?{MAX3_LAB_PAIRING_EXPIRES_AT:String(expiry),MAX3_LAB_PAIRING_SECRET:'ab'.repeat(32)}:{})};
  const process=run(processExec,[cli],env,180000);
  let readyTimer;
  try{
    await Promise.race([new Promise((ok,fail)=>{
      let output='';
      readyTimer=setTimeout(()=>fail(new Error('MAX3_LAB_PERSISTENT_LISTENER_NOT_READY')),15000);
      process.child.stdout.on('data',data=>{output+=data.toString();
        if(/^MAX3_LAB_LOCAL_LISTENER_READY_HALTED_ONLY\s*$/m.test(output))ok();});
    }),process.exited.then(()=>{throw new Error('MAX3_LAB_PERSISTENT_LISTENER_EXITED');})]);
    return process;
  }catch(error){await process.stop().catch(()=>{});throw error;}
  finally{clearTimeout(readyTimer);}
}
const processExec=process.execPath;
let broker;
async function waitMarker(process,marker){
  let timer,onData;
  try{
    await Promise.race([new Promise((ok,fail)=>{
      onData=()=>{if(process.stdout.split(/\r?\n/).some(line=>line.trim()===marker))ok();};
      process.child.stdout.on('data',onData);
      timer=setTimeout(()=>fail(new Error('MAX3_LAB_SPLIT_MARKER_TIMEOUT '+marker)),75000);
      onData();
    }),process.exited.then(result=>{throw new Error('MAX3_LAB_SPLIT_BROKER_EXITED '+result.stderr.slice(0,2000));})]);
  }finally{clearTimeout(timer);if(onData)process.child.stdout.off('data',onData);}
}
async function stage(name){
  if(split){
    if(name==='Protect'){
      const env={...systemEnv,...nativeGuard,MAX3_LAB_PERSISTENT_FIXTURE_ROOT:client,
        MAX3_LAB_PERSISTENT_FIXTURE_EXPIRES:String(expiry)};
      broker=run(process.argv[2]||'powershell.exe',['-NoProfile','-NonInteractive','-File',ps,'-Stage','Broker'],env,240000,true);
      await waitMarker(broker,'MAX3_LAB_SPLIT_BROKER_READY');
    }else{
      const marker=name==='Pair'?'MAX3_LAB_PERSISTENT_NATIVE_PAIR_DPAPI_OK':'MAX3_LAB_SPLIT_AUTHORIZED_STATUS_OK';
      broker.child.stdin.write(name+'\n');
      await waitMarker(broker,marker);
      console.log(marker);
    }
    return;
  }
  const env={...systemEnv,...nativeGuard,MAX3_LAB_PERSISTENT_FIXTURE_ROOT:client,
    ...(name==='Pair'?{MAX3_LAB_PERSISTENT_FIXTURE_EXPIRES:String(expiry)}:{})};
  const child=run(process.argv[2]||'powershell.exe',['-NoProfile','-NonInteractive','-File',ps,'-Stage',name],env,100000);
  try{
    const result=await child.exited;
    // The test reports stage names only, never receipt/token contents.
    assert.equal(result.code,0,'native stage '+name+' failed: '+result.stderr.slice(0,2000));
    const marker=name==='Protect'?'MAX3_LAB_PERSISTENT_WORKER_ACL_OK':
      name==='Pair'?'MAX3_LAB_PERSISTENT_NATIVE_PAIR_DPAPI_OK':'MAX3_LAB_PERSISTENT_NATIVE_RESTART_DPAPI_STATUS_OK';
    if(name==='Status'){
      assert.match(result.stdout,/^MAX3_LAB_PERSISTENT_FOREIGN_SID_STORAGE_HTTP_REFUSED\s*$/m);
      console.log('MAX3_LAB_PERSISTENT_FOREIGN_SID_STORAGE_HTTP_REFUSED');
    }
    assert.match(result.stdout,new RegExp('^'+marker+'\\s*$','m'));
    console.log(marker);
  }finally{await child.stop().catch(()=>{});}
}
function checkDatabase(){
  const db=new DatabaseSync(databasePath,{readOnly:true});
  try{
    const devices=db.prepare('SELECT * FROM computer_devices').all();
    const receipts=db.prepare('SELECT * FROM max3_lab_pairing_receipts').all();
    const record=JSON.parse(readFileSync(join(client,'synthetic-enrollment.json'),'utf8'));
    assert.equal(devices.length,1);assert.equal(receipts.length,1);
    assert.equal(devices[0].id,scope.MAX3_LAB_PAIRING_DEVICE_ID);
    assert.equal(devices[0].token_hash,record.token_sha256);
    assert.equal(receipts[0].token_hash,record.token_sha256);
    assert.equal(devices[0].halted,1);assert.equal(devices[0].last_seen_at,0);
    assert.equal(devices[0].capabilities,'[]');assert.equal(devices[0].allowed_apps,'[]');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='computer_commands'").get().n,0);
    return record;
  }finally{db.close();}
}
let listener;
try{
  mkdirSync(client);mkdirSync(worker,{recursive:true});
  await stage('Protect');
  await provision();
  listener=await start('pairing');
  await stage('Pair');
  await listener.stop();listener=null;
  const initial=checkDatabase();
  const dbHash=sha(databasePath),credentialPath=join(client,'MEL-Max3-Lab','lab-credential-v1.json');
  const denied=error=>['EACCES','EPERM'].includes(error.code);
  let credentialHash;
  if(split){
    assert.notEqual(initial.lab_sid,initial.production_sid);
    assert.throws(()=>readFileSync(credentialPath),denied);
  }else credentialHash=sha(credentialPath);
  listener=await start('status');
  await stage('Status');
  await listener.stop();listener=null;
  assert.deepEqual(checkDatabase(),initial);
  assert.equal(sha(databasePath),dbHash,'status changed the SQLite file');
  if(split){
    assert.throws(()=>readFileSync(credentialPath),denied);
    broker.child.stdin.end('Close\n');
    const result=await broker.exited;
    assert.equal(result.code,0,'split broker failed: '+result.stderr.slice(0,2000));
    assert.match(result.stdout,/^MAX3_LAB_SPLIT_CLEANUP_OK\s*$/m);
    broker=null;
    console.log('MAX3_LAB_SPLIT_AUTHORIZED_PAIR_RESTART_OK');
  }else{
    assert.equal(sha(credentialPath),credentialHash,'status changed the stored credential');
    console.log('MAX3_LAB_PERSISTENT_NATIVE_READONLY_RESTART_OK');
  }
}finally{
  if(listener)await listener.stop().catch(()=>{});
  if(broker){broker.child.stdin.end();await broker.exited.catch(()=>{});}
  rmSync(base,{recursive:true,force:true});
}

if(!split){
  const child=run(processExec,[fileURLToPath(import.meta.url),process.argv[2]||'powershell.exe','--split-accounts'],
    {...systemEnv,...nativeGuard},300000);
  const result=await child.exited;
  assert.equal(result.code,0,'split accounts failed: '+result.stderr.slice(0,2500));
  assert.match(result.stdout,/^MAX3_LAB_SPLIT_AUTHORIZED_PAIR_RESTART_OK\s*$/m);
  console.log(result.stdout.trim());
}

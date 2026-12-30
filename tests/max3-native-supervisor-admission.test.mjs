import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,randomBytes,sign} from 'node:crypto';
import {createServer} from 'node:net';
import {mkdtempSync,mkdirSync,rmSync,realpathSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {provisionLabCommandDatabase,openLabCommandDatabase,labMissionDatabaseName} from '../scripts/max3-lab-command-database.mjs';
import {configuration,makeFixtureLaunchApproval,withCommandDatabase} from './max3-command-fixture.mjs';
import {verifyLabLaunchApproval,reserveLabLaunchApproval} from '../scripts/max3-lab-owner-approval.mjs';
import {createLabCommandDispatcher} from '../src/max3/lab-command-dispatch.js';
import {nativeAdmissionScope,nativeAdmissionTranscript,nativeAdmissionConfirmation,verifyNativeAdmissionProof,createNativeSupervisorAdmission,nativeTelemetryTranscript,verifyNativeTelemetryFrame} from '../scripts/max3-native-supervisor-admission.mjs';
import {createAuthenticatedNativeLabCommandListener} from '../scripts/max3-lab-command-server.mjs';
const binding={lab_id:'a1'.repeat(32),pairing_id:'b2'.repeat(16),device_id:'max3-lab-native-proof',source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:3072,publicExponent:65537});
const publicKeyPem=publicKey.export({type:'spki',format:'pem'});
const publicKeySha256=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex');
const options={binding,publicKeyPem,publicKeySha256};
const transportKeySha256=createHash('sha256').update(Buffer.from('e'.repeat(64),'hex')).digest('hex');
test('proof binds exact source, pairing, key generation and one nonce to the pinned RSA public key',()=>{
 const nonce=randomBytes(32),scope=nativeAdmissionScope(binding);
 const transcript=nativeAdmissionTranscript(scope,nonce);
 assert.deepEqual(transcript,Buffer.concat([Buffer.from('MEL-MAX3-NATIVE-ADMISSION-V1\0','ascii'),scope,nonce]));
 const signature=sign('sha256',transcript,privateKey);
 assert.notDeepEqual(nativeAdmissionConfirmation(scope,nonce),transcript);
 assert.equal(verifyNativeAdmissionProof({...options,nonce,signature}),true);
 for(const [key,value] of Object.entries({lab_id:'f1'.repeat(32),pairing_id:'f2'.repeat(16),device_id:'max3-lab-other',source_sha:'f3'.repeat(20),key_id:'f4'.repeat(16)}))
  assert.equal(verifyNativeAdmissionProof({...options,binding:{...binding,[key]:value},nonce,signature}),false,key);
 assert.equal(verifyNativeAdmissionProof({...options,nonce:randomBytes(32),signature}),false);
 assert.equal(verifyNativeAdmissionProof({...options,nonce,signature:signature.subarray(1)}),false);
 assert.equal(verifyNativeAdmissionProof({...options,nonce,signature,publicKeySha256:'f'.repeat(64)}),false);
 assert.throws(()=>createNativeSupervisorAdmission({...options,publicKeySha256:'f'.repeat(64)}),/PIN_MISMATCH/);
 assert.throws(()=>createNativeSupervisorAdmission({...options,binding:{...binding,key_id:'0'.repeat(32)}}),/SCOPE_INVALID/);
 assert.throws(()=>createAuthenticatedNativeLabCommandListener({...options,databasePath:'unused',supervisorAdmitted:()=>true}),/ARGUMENT_INVALID/);
 assert.throws(()=>createAuthenticatedNativeLabCommandListener({...options,databasePath:'unused',db:{prepare(){throw Error('must not use foreign database');}}}),/ARGUMENT_INVALID/);
});
test('native listener owns an exact persistent database and refuses startup without independent admission',async t=>{
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'mel-native-db-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const dir=join(root,'MEL-Max3-Lab','worker');mkdirSync(dir,{recursive:true});
 const scope={...binding,lab_id:randomBytes(32).toString('hex')};
 const databasePath=join(dir,labMissionDatabaseName('lab-command-fixture'));
 const dbOptions={databasePath,labId:scope.lab_id,sourceSha:scope.source_sha};
 const args={...options,binding:scope,databasePath,secret:'e'.repeat(64),configuration};
 await assert.rejects(createAuthenticatedNativeLabCommandListener(args),{code:'ENOENT'});
 await provisionLabCommandDatabase(dbOptions);
 const before=readFileSync(databasePath);
 await assert.rejects(createAuthenticatedNativeLabCommandListener({...args,binding:{...scope,lab_id:'f'.repeat(64)}}),/IDENTITY_MISMATCH/);
 const grant=makeFixtureLaunchApproval(scope,publicKeySha256,'lab-command-fixture','{}');
 await assert.rejects(createAuthenticatedNativeLabCommandListener(args),/OWNER_APPROVAL_REFUSED/);
 await assert.rejects(createAuthenticatedNativeLabCommandListener({...args,...grant}),/APPROVAL_PLAN_REFUSED/);
 assert.deepEqual(readFileSync(databasePath),before);
 const reopened=await openLabCommandDatabase(dbOptions);
 try{
  assert.equal(await reopened.db.prepare('SELECT COUNT(*) n FROM max3_lab_command_admission').first('n'),0);
  await withCommandDatabase(scope,async({db,commandId})=>{
   const row=await db.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(commandId).first();
   const owner=makeFixtureLaunchApproval(scope,publicKeySha256,commandId,row.plan_json);
   const listener=await createAuthenticatedNativeLabCommandListener({...args,...owner});
   try{
    await assert.rejects(listener.start(),/NOT_ADMITTED/);
    await assert.rejects(listener.start(),/ONE_SHOT/);
   }finally{await listener.stop();}
   assert.equal(await db.prepare('SELECT COUNT(*) n FROM max3_lab_launch_approvals').first('n'),0);
  },'MEL-LIFE-01',reopened.db);
 }finally{reopened.close();}
});
test('owner launch signature binds exact command, source, owner, model and supervisor; other keys and expired grants fail',()=>{
 const fixture=makeFixtureLaunchApproval(binding,publicKeySha256,'one-command','{"exact":true}');
 const args={...fixture,binding,configuration,supervisorPin:publicKeySha256,transportKeySha256};
 assert.equal(verifyLabLaunchApproval(args).isLive(),true);
 for(const patch of [{command_id:'another'},{plan_sha256:'e'.repeat(64)},{scope_sha256:'e'.repeat(64)},
  {model_digest:'e'.repeat(64)},{transport_key_sha256:'e'.repeat(64)},{repository:'another/repo'},{owner_id:'max3-lab-other'},{nonce:'e'.repeat(64)},
  {expires_at:Date.now()+1000},{signature:'f'.repeat(128)},{extra:true}])
  assert.throws(()=>verifyLabLaunchApproval({...args,approval:{...fixture.approval,...patch}}),/OWNER_APPROVAL_REFUSED/);
 assert.throws(()=>verifyLabLaunchApproval({...args,ownerPublicKeySha256:'e'.repeat(64)}),/OWNER_APPROVAL_REFUSED/);
 assert.throws(()=>verifyLabLaunchApproval({...args,supervisorPin:'e'.repeat(64)}),/OWNER_APPROVAL_REFUSED/);
 assert.throws(()=>verifyLabLaunchApproval({...args,transportKeySha256:'e'.repeat(64)}),/OWNER_APPROVAL_REFUSED/);
 const expired=makeFixtureLaunchApproval(binding,publicKeySha256,'one-command','{}',{issued_at:Date.now()-2000,expires_at:Date.now()-1000});
 assert.throws(()=>verifyLabLaunchApproval({...args,...expired}),/OWNER_APPROVAL_REFUSED/);
 const foreign=makeFixtureLaunchApproval(binding,publicKeySha256,'one-command','{"exact":true}');
 assert.throws(()=>verifyLabLaunchApproval({...args,ownerPublicKeyPem:foreign.ownerPublicKeyPem}),/OWNER_APPROVAL_REFUSED/);
 const proof=verifyLabLaunchApproval(args);fixture.approval.expires_at=0;assert.equal(proof.isLive(),true);
});
test('owner approval is consumed once for exact pending plan, persists across restart and cannot resurrect after STOP',async t=>{
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'mel-owner-launch-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const dir=join(root,'MEL-Max3-Lab','worker');mkdirSync(dir,{recursive:true});
 const dbOptions={databasePath:join(dir,labMissionDatabaseName('lab-command-fixture')),labId:binding.lab_id,sourceSha:binding.source_sha};
 await provisionLabCommandDatabase(dbOptions);
 let connection=await openLabCommandDatabase(dbOptions);
 let proof,planJson;
 try{
  await withCommandDatabase(binding,async({db,commandId,run})=>{
   planJson=await db.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(commandId).first('plan_json');
   const fixture=makeFixtureLaunchApproval(binding,publicKeySha256,commandId,planJson);
   proof=verifyLabLaunchApproval({...fixture,binding,configuration,supervisorPin:publicKeySha256,transportKeySha256});
   const args={db,proof,binding,configuration,planJson};
   assert.equal(await reserveLabLaunchApproval({...args,planJson:'{}'}),false);
   assert.equal(await reserveLabLaunchApproval(args),true);
   assert.equal(await reserveLabLaunchApproval(args),false);
   const scoped=createLabCommandDispatcher({binding,db,configuration,supervisorAdmitted:async()=>true,
    approvedCommand:{...proof,planJson}});
   assert.equal(await scoped.isAdmitted(),true);
   // Exact plan is pinned in the claim; a second pending command or changed
   // plan cannot be delivered by this signed session.
   await run("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES('other-command',?,'other-session',?,'PENDING',1)",binding.device_id,planJson);
   await run("UPDATE computer_commands SET plan_json='{}' WHERE id=?",commandId);
   const refused=await scoped.dispatchAuthorized({method:'GET',path:'/api/computer/v1/lab-ready',body:new Uint8Array()});
   assert.equal(refused.status,409);
   await run('UPDATE computer_commands SET plan_json=? WHERE id=?',planJson,commandId);
   const readiness=await scoped.dispatchAuthorized({method:'GET',path:'/api/computer/v1/lab-ready',body:new Uint8Array()});
   assert.equal(readiness.status,200);
   const granted=await scoped.dispatchAuthorized({method:'GET',path:'/api/computer/v1/commands',body:new Uint8Array()});
   assert.equal(JSON.parse(new TextDecoder().decode(granted.body)).command.id,commandId);
   assert.equal(await db.prepare("SELECT status FROM computer_commands WHERE id='other-command'").first('status'),'PENDING');
   const other=await scoped.dispatchAuthorized({method:'GET',path:'/api/computer/v1/control-state?command_id=other-command',body:new Uint8Array()});
   assert.equal(JSON.parse(new TextDecoder().decode(other.body)).permitted,false);
   await assert.rejects(db.prepare('DELETE FROM max3_lab_launch_approvals').run(),/APPROVAL_APPEND_ONLY/);
   await assert.rejects(db.prepare('UPDATE max3_lab_launch_approvals SET expires_at=1').run(),/APPROVAL_APPEND_ONLY/);
   await assert.rejects(db.prepare('INSERT OR REPLACE INTO max3_lab_launch_approvals SELECT nonce,approval_sha256,command_id,plan_sha256,1 FROM max3_lab_launch_approvals').run(),/APPROVAL_APPEND_ONLY/);
   await run('UPDATE max3_lab_command_admission SET enabled=0');
  },'MEL-LIFE-01',connection.db);
  connection.close();connection=await openLabCommandDatabase(dbOptions);
  assert.equal(await connection.db.prepare('SELECT COUNT(*) n FROM max3_lab_launch_approvals').first('n'),1);
  assert.equal(await reserveLabLaunchApproval({db:connection.db,proof,binding,configuration,planJson}),false);
  assert.equal(await connection.db.prepare('SELECT enabled FROM max3_lab_command_admission').first('enabled'),0);
 }finally{connection.close();}
});
test('native verifier refuses off Windows and has no fallback', {skip:process.platform==='win32'},async()=>{
 const check=createNativeSupervisorAdmission(options);
 assert.equal(await check(),false);
});
test('real Windows pipe protocol accepts fresh proofs then permanently refuses replay', {skip:process.platform!=='win32'},async()=>{
 const scopeBinding={...binding,lab_id:randomBytes(32).toString('hex')};
 const scope=nativeAdmissionScope(scopeBinding);
 const pipe='\\\\.\\pipe\\MEL-Max3-Admission-v1-'+scope.toString('hex');
 let previous,seen=[],replay=false;
 const server=createServer(socket=>{
  let bytes=Buffer.alloc(0),replied=false;
  socket.on('error',()=>{});
  socket.on('data',chunk=>{
   bytes=Buffer.concat([bytes,chunk]);
   if(!replied&&bytes.length===64){
    replied=true;assert.deepEqual(bytes.subarray(0,32),scope);
    const nonce=bytes.subarray(32);seen.push(nonce.toString('hex'));
    const proof=sign('sha256',nativeAdmissionTranscript(scope,nonce),privateKey);
    socket.write(replay?previous:proof);previous=proof;
   }else if(replied&&bytes.length===65){assert.equal(bytes[64],6);socket.write(sign('sha256',nativeAdmissionConfirmation(scope,bytes.subarray(32,64)),privateKey));}
   else if(bytes.length>65)socket.destroy();
  });
 });
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(pipe,ok);});
 const check=createNativeSupervisorAdmission({...options,binding:scopeBinding});
 try{
  assert.equal(await check(),true);
  assert.equal(await check(),true);
  assert.notEqual(seen[0],seen[1]);
  replay=true;assert.equal(await check(),false);
  replay=false;assert.equal(await check(),false);
  assert.equal(seen.length,3);
 }finally{await new Promise(ok=>server.close(ok));}
});

test('Windows native proof arriving after the absolute deadline fails closed', {skip:process.platform!=='win32'},async()=>{
 const lateBinding={...binding,lab_id:randomBytes(32).toString('hex')};
 const scope=nativeAdmissionScope(lateBinding);
 const pipe='\\\\.\\pipe\\MEL-Max3-Admission-v1-'+scope.toString('hex');
 let receivedRequests=0;
 const server=createServer(socket=>{
  let bytes=Buffer.alloc(0);
  socket.on('error',()=>{});
  socket.on('data',chunk=>{
   bytes=Buffer.concat([bytes,chunk]);
   if(bytes.length===64){
    receivedRequests++;
    const proof=sign('sha256',nativeAdmissionTranscript(scope,bytes.subarray(32)),privateKey);
    // Simulate a blocked event loop; the proof cannot grant admission
    // even if its I/O callback wins the race against the timer.
    const until=performance.now()+900;
    while(performance.now()<until){}
    socket.write(proof);
   }else if(bytes.length===65){socket.write(sign('sha256',nativeAdmissionConfirmation(scope,bytes.subarray(32,64)),privateKey));}
   else if(bytes.length>65)socket.destroy();
  });
 });
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(pipe,ok);});
 const check=createNativeSupervisorAdmission({...options,binding:lateBinding});
 try{
  assert.equal(await check(),false);
  assert.equal(await check(),false);
  assert.equal(receivedRequests,1);
 }finally{await new Promise(ok=>server.close(ok));}
});


test('Windows rejects early disconnect, malformed full proof and oversized response; invalid signatures receive no receipt', {skip:process.platform!=='win32'},async()=>{
 for(const mode of ['early','bad-proof','oversized']){
  const scopeBinding={...binding,lab_id:randomBytes(32).toString('hex')};
  const scope=nativeAdmissionScope(scopeBinding);
  const pipe='\\\\.\\pipe\\MEL-Max3-Admission-v1-'+scope.toString('hex');
  let receipts=0,requests=0;
  const server=createServer(socket=>{
   let bytes=Buffer.alloc(0);
   socket.on('error',()=>{});
   socket.on('data',chunk=>{
    bytes=Buffer.concat([bytes,chunk]);
    if(bytes.length===64){
     requests++;
     if(mode==='early'){socket.destroy();return;}
     const proof=sign('sha256',nativeAdmissionTranscript(scope,bytes.subarray(32)),privateKey);
     if(mode==='bad-proof'){proof[0]^=1;socket.write(proof);}
     else socket.write(Buffer.concat([proof,Buffer.from([1])]));
    }else if(bytes.length>=65){receipts++;socket.destroy();}
   });
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(pipe,ok);});
  const check=createNativeSupervisorAdmission({...options,binding:scopeBinding});
  try{
   assert.equal(await check(),false,mode);
   assert.equal(await check(),false,mode);
   assert.equal(requests,1,mode);
   if(mode!=='oversized')assert.equal(receipts,0,mode);
  }finally{await new Promise(ok=>server.close(ok));}
 }
});


test('Windows refuses authenticated proof without exact server confirmation', {skip:process.platform!=='win32'},async()=>{
 for(const mode of ['missing','wrong','extra','initial-proof']){
  const b={...binding,lab_id:randomBytes(32).toString('hex')};
  const scope=nativeAdmissionScope(b);
  const pipe='\\\\.\\pipe\\MEL-Max3-Admission-v1-'+scope.toString('hex');
  let requests=0,receipts=0;
  const server=createServer(socket=>{
   let bytes=Buffer.alloc(0);
   socket.on('error',()=>{});
   socket.on('data',chunk=>{
    bytes=Buffer.concat([bytes,chunk]);
    if(bytes.length===64){
     requests++;
     socket.write(sign('sha256',nativeAdmissionTranscript(scope,bytes.subarray(32)),privateKey));
    }else if(bytes.length===65){
     receipts++;
     if(mode==='missing')socket.destroy();
     else {
      const final=sign('sha256',mode==='initial-proof'?nativeAdmissionTranscript(scope,bytes.subarray(32,64)):
        nativeAdmissionConfirmation(scope,bytes.subarray(32,64)),privateKey);
      if(mode==='wrong')final[0]^=1;
      socket.write(mode==='extra'?Buffer.concat([final,Buffer.from([1])]):final);
     }
    }
   });
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(pipe,ok);});
  const check=createNativeSupervisorAdmission({...options,binding:b});
  try{
   assert.equal(await check(),false,mode);
   assert.equal(await check(),false,mode);
   assert.equal(requests,1,mode);
   assert.equal(receipts,1,mode);
  }finally{await new Promise(ok=>server.close(ok));}
 }
});

test('native telemetry frame is scoped, nonce-bound, independently signed and strictly fresh',()=>{
 const nonce=randomBytes(32),scope=nativeAdmissionScope(binding);
 const sample=Buffer.alloc(24);sample.writeBigUInt64LE(BigInt(Date.now()),0);
 sample.writeUInt32LE(251,8);sample.writeBigUInt64LE(8192n,12);sample[20]=1;
 const frame=bytes=>Buffer.concat([bytes,sign('sha256',nativeTelemetryTranscript(scope,nonce,bytes),privateKey)]);
 const signed=frame(sample),valid=verifyNativeTelemetryFrame({...options,nonce,frame:signed});
 assert.equal(valid.cpu_percent,25.1);assert.equal(valid.free_ram_mb,8192);assert.equal(valid.on_battery,false);
 assert.equal(verifyNativeTelemetryFrame({...options,nonce:randomBytes(32),frame:signed}),false);
 assert.equal(verifyNativeTelemetryFrame({...options,nonce,publicKeySha256:'f'.repeat(64),frame:signed}),false);
 const tampered=Buffer.from(signed);tampered[12]^=1;
 assert.equal(verifyNativeTelemetryFrame({...options,nonce,frame:tampered}),false);
 for(const mutate of [
  b=>b.writeBigUInt64LE(BigInt(Date.now()-11000),0),
  b=>b.writeBigUInt64LE(BigInt(Date.now()+11000),0),
  b=>b.writeUInt32LE(1001,8),b=>b[20]=255,b=>b[21]=1
 ]){
  const invalid=Buffer.from(sample);mutate(invalid);
  assert.equal(verifyNativeTelemetryFrame({...options,nonce,frame:frame(invalid)}),false);
 }
});

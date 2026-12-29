import { preEditSource } from './helpers/max3-pre-edit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareLabMissionDraft} from '../scripts/max3-lab-mission-draft.mjs';
import {labLaunchApprovalTranscript,verifyLabLaunchApproval} from '../scripts/max3-lab-owner-approval.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
function setup(t){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'mel-mission-draft-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:['ignore','pipe','pipe']}).toString().trim();
 git('init','-q');git('config','user.name','Draft fixture');git('config','user.email','draft@example.invalid');
 const file='src/diagnostics/domain-audit.js';
 mkdirSync(join(root,'src','diagnostics'),{recursive:true});
 const source=Buffer.from(preEditSource(file));
 writeFileSync(join(root,file),source);
 git('add',file);git('commit','-qm','Exact fixture source');
 const baseSha=git('rev-parse','HEAD');
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const ownerPin=hash(publicKey.export({type:'spki',format:'der'}));
 const options={sourceRoot:root,baseSha,binding:{lab_id:'a'.repeat(64),pairing_id:'b'.repeat(32),device_id:'max3-lab-review',source_sha:'c'.repeat(40),key_id:'d'.repeat(32)},
   roadmapId:'MEL-AUDIT-03',ownerId:'max3-lab-review',repository:'test/draft',baseRef:'candidate/test',modelDigest:'e'.repeat(64),transportPin:'1'.repeat(64),supervisorPin:'2'.repeat(64),ownerPin};
 return {root,file,source,git,options,privateKey,publicKey};
}
test('real pinned Git source produces unsigned canonical plan accepted only with independent signature; dirty tree is ignored',async t=>{
 const f=setup(t);
 writeFileSync(join(f.root,f.file),'throw Error("dirty file must not be used");');
 const draft=await prepareLabMissionDraft(f.options);
 assert.equal(draft.status,'UNSIGNED_REVIEW_ONLY');
 assert.equal(draft.source.sha256,hash(f.source));
 assert.equal(draft.source.base_sha,f.options.baseSha);
 assert.equal(draft.task.roadmapId,'MEL-AUDIT-03');
 const plan=JSON.parse(draft.plan_json);
 assert.equal(plan.steps.length,1);const p=plan.steps[0].payload;
 assert.equal(p.required_compute_profile,'performance');assert.equal(p.local_only,true);
 assert.match(p.messages[0].content,/const week = events.filter/);
 assert.equal(p.max3_base_sha,f.options.baseSha);assert.equal(p.max3_worker_sha,f.options.binding.source_sha);
 assert.equal(draft.unsigned_approval.plan_sha256,hash(draft.plan_json));
 assert.equal(draft.approval_transcript_sha256,hash(labLaunchApprovalTranscript(draft.unsigned_approval)));
 assert.ok(!Object.hasOwn(draft.unsigned_approval,'signature'));
 const verifier={binding:f.options.binding,configuration:{MEL_PERMISSION_OWNER_ID:f.options.ownerId,MEL_GITHUB_REPOSITORY:f.options.repository,MEL_GITHUB_BRANCH:f.options.baseRef,MAX3_MIMO_MODEL_DIGEST:f.options.modelDigest},
  supervisorPin:f.options.supervisorPin,ownerPublicKeyPem:f.publicKey.export({type:'spki',format:'pem'}),ownerPublicKeySha256:f.options.ownerPin,transportKeySha256:f.options.transportPin};
 assert.throws(()=>verifyLabLaunchApproval({...verifier,approval:draft.unsigned_approval}),/APPROVAL_REFUSED/);
 // Test key only: actual draft tool has no access to the owner's private key.
 const signed={...draft.unsigned_approval,signature:sign(null,labLaunchApprovalTranscript(draft.unsigned_approval),f.privateKey).toString('hex')};
 const proof=verifyLabLaunchApproval({...verifier,approval:signed});
 assert.equal(proof.commandId,draft.command_id);assert.equal(proof.planSha256,hash(draft.plan_json));
 assert.throws(()=>verifyLabLaunchApproval({...verifier,approval:{...signed,plan_sha256:'3'.repeat(64)}}),/APPROVAL_REFUSED/);
 assert.equal(f.git('rev-parse','HEAD'),f.options.baseSha);
});
test('refuses missing contract, changed committed source, invalid pins and extra inputs',async t=>{
 const f=setup(t);
 await assert.rejects(prepareLabMissionDraft({...f.options,roadmapId:'MISSING'}),/ROADMAP_REFUSED/);
 await assert.rejects(prepareLabMissionDraft({...f.options,transportPin:'0'.repeat(64)}),/INPUT_REFUSED/);
 await assert.rejects(prepareLabMissionDraft({...f.options,authorization:true}),/INPUT_REFUSED/);
 writeFileSync(join(f.root,f.file),'export const changed=true;');
 f.git('add',f.file);f.git('commit','-qm','changed source');
 await assert.rejects(prepareLabMissionDraft({...f.options,baseSha:f.git('rev-parse','HEAD')}),/SOURCE_CHANGED/);
});

test('independent provisioning signs exact new DB, leaves no heartbeat, and requires separate launch plus native proof',async t=>{
 const f=setup(t);
 const {publicKey:supervisor}=generateKeyPairSync('rsa',{modulusLength:3072});
 const secret='5a'.repeat(32);f.options.transportPin=hash(Buffer.from(secret,'hex'));f.options.supervisorPin=hash(supervisor.export({type:'spki',format:'der'}));
 const draft=await prepareLabMissionDraft(f.options);
 const {provisionApprovedLabMission,validatePinnedLabProvisionInput,labMissionProvisionTranscript,LAB_MISSION_PROVISION_SCHEMA}=await import('../scripts/max3-lab-mission-provision.mjs');
 const {openLabCommandDatabase,labMissionDatabaseName}=await import('../scripts/max3-lab-command-database.mjs');
 const {reserveLabLaunchApproval}=await import('../scripts/max3-lab-owner-approval.mjs');
 const {createLabCommandDispatcher}=await import('../src/max3/lab-command-dispatch.js');
 const dir=join(f.root,'MEL-Max3-Lab','worker');mkdirSync(dir,{recursive:true});
 const databasePath=join(dir,labMissionDatabaseName(draft.command_id));
 const launchApproval={...draft.unsigned_approval,signature:sign(null,labLaunchApprovalTranscript(draft.unsigned_approval),f.privateKey).toString('hex')};
 const unsigned={schema:LAB_MISSION_PROVISION_SCHEMA,draft_sha256:hash(JSON.stringify(draft)),launch_transcript_sha256:draft.approval_transcript_sha256,
  launch_signature:launchApproval.signature,database_path:databasePath,engine_version:'1.5.52',local_compute_profile:'performance',remote_access_enabled:true,
  local_compute_enabled:true,expires_at:launchApproval.expires_at};
 const provisionApproval={...unsigned,signature:sign(null,labMissionProvisionTranscript(unsigned),f.privateKey).toString('hex')};
 const input={databasePath,draft,launchApproval,provisionApproval,ownerPublicKeyPem:f.publicKey.export({type:'spki',format:'pem'}),
  ownerPin:f.options.ownerPin,supervisorPin:f.options.supervisorPin,transportPin:f.options.transportPin};
 await assert.rejects(provisionApprovedLabMission({...input,provisionApproval:{...unsigned,signature:launchApproval.signature}}),/PROVISION_REFUSED/);
 await assert.rejects(provisionApprovedLabMission({...input,provisionApproval:{...provisionApproval,local_compute_enabled:false}}),/PROVISION_REFUSED/);
 await assert.rejects(provisionApprovedLabMission({...input,draft:{...draft,session_id:'lab-session-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'}}),/PROVISION_REFUSED/);
 assert.equal(existsSync(databasePath),false);
 const manifest={schema:'mel.max3.lab-worker-provision.v1',databasePath,draft,launchApproval,provisionApproval,ownerPublicKeyPem:input.ownerPublicKeyPem,supervisorPublicKeyPem:supervisor.export({type:'spki',format:'pem'})};
 const manifestBytes=Buffer.from(JSON.stringify(manifest));
 const pinned={manifestBytes,manifestSha256:hash(manifestBytes),ownerPublicKeySha256:f.options.ownerPin,supervisorPublicKeySha256:f.options.supervisorPin,secret};
 assert.deepEqual(validatePinnedLabProvisionInput(pinned),input);
 assert.throws(()=>validatePinnedLabProvisionInput({...pinned,secret:'1'.repeat(64)}),/PROVISION_REFUSED/);
 assert.throws(()=>validatePinnedLabProvisionInput({...pinned,supervisorPublicKeySha256:'2'.repeat(64)}),/PROVISION_REFUSED/);
 const saved=await provisionApprovedLabMission(validatePinnedLabProvisionInput(pinned));
 assert.equal(saved.status,'PENDING_NATIVE_ADMISSION');
 const dbOptions={databasePath,labId:draft.binding.lab_id,sourceSha:draft.binding.source_sha};
 const handle=await openLabCommandDatabase(dbOptions);
 try{
  const db=handle.db;
  const device=await db.prepare('SELECT * FROM computer_devices').first();
  const meta=JSON.parse(device.metadata);
  assert.equal(device.last_seen_at,0);assert.equal(meta.engine_heartbeat_at,0);assert.ok(!Object.hasOwn(meta,'local_compute_telemetry'));
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM max3_lab_launch_approvals').first('n'),0);
  assert.equal(await db.prepare('SELECT status FROM computer_commands').first('status'),'PENDING');
  const configuration={MEL_PERMISSION_OWNER_ID:f.options.ownerId,MELITURGOS_USER:f.options.ownerId,MELITURGOS_PASSWORD:'f'.repeat(64),MEL_AUTONOMY_ENGINE:'MAX3_ONLY',
   MAX3_ASSIGNMENT_ENABLED:'true',MAX3_CODER_ENABLED:'true',MEL_GITHUB_REPOSITORY:f.options.repository,MEL_GITHUB_BRANCH:f.options.baseRef,MAX3_MIMO_MODEL_DIGEST:f.options.modelDigest};
  const proof=verifyLabLaunchApproval({approval:launchApproval,binding:draft.binding,configuration,supervisorPin:f.options.supervisorPin,ownerPublicKeyPem:input.ownerPublicKeyPem,ownerPublicKeySha256:f.options.ownerPin,transportKeySha256:f.options.transportPin});
  const approvedCommand={...proof,planJson:draft.plan_json};
  let native=false;
  const dispatcher=createLabCommandDispatcher({binding:draft.binding,db,configuration,approvedCommand,supervisorAdmitted:async()=>native,
   supervisorTelemetry:async()=>({observed_at:Date.now(),cpu_percent:5,free_ram_mb:10240,on_battery:false})});
  const request=path=>dispatcher.dispatchAuthorized({method:'GET',path,body:new Uint8Array()});
  assert.equal((await request('/api/computer/v1/lab-ready')).status,409);
  native=true;
  assert.equal((await request('/api/computer/v1/lab-ready')).status,409);
  assert.equal(await reserveLabLaunchApproval({db,proof,binding:draft.binding,configuration,planJson:draft.plan_json}),true);
  assert.equal((await request('/api/computer/v1/lab-ready')).status,200);
  assert.equal((await request('/api/computer/v1/commands')).status,200);
  assert.equal(await db.prepare('SELECT status FROM computer_commands').first('status'),'RUNNING');
  await db.prepare('UPDATE max3_lab_command_admission SET enabled=0 WHERE singleton=1').run();
  assert.equal((await request('/api/computer/v1/control-state?command_id='+draft.command_id)).status,409);
 }finally{handle.close();}
 await assert.rejects(provisionApprovedLabMission(input),/EEXIST/);
});

test('ten independent signed fixture missions preserve every create-once DB; replay and signed alternative path fail closed',async t=>{
 const f=setup(t);
 const paths=['src/diagnostics/outcome-loop.js','src/diagnostics/architecture-audit-store.js','src/diagnostics/development-audit.js','scripts/workers-ai-catalog-diff.mjs','src/continuity/life-contingency.js','src/backup/system-backup-runtime.js','src/capabilities/self-audit-capability.js','src/roadmap/manifest-01-acceptance.js'];
 for(const file of paths){
  mkdirSync(join(f.root,file,'..'),{recursive:true});
  writeFileSync(join(f.root,file),Buffer.from(preEditSource(file)));
  f.git('add',file);
 }
 f.git('commit','-qm','All ten fixture audit contracts');
 f.options.baseSha=f.git('rev-parse','HEAD');
 const {provisionApprovedLabMission,labMissionProvisionTranscript,LAB_MISSION_PROVISION_SCHEMA}=await import('../scripts/max3-lab-mission-provision.mjs');
 const {openLabCommandDatabase,labMissionDatabaseName,createLabTransportNonceFence}=await import('../scripts/max3-lab-command-database.mjs');
 const dir=join(f.root,'MEL-Max3-Lab','worker');mkdirSync(dir,{recursive:true});
 const ids=['MEL-AUDIT-03','MEL-AUDIT-05','MEL-AUDIT-07','MEL-AUDIT-04','MEL-AUDIT-02','MEL-AUDIT-06','MEL-LIFE-01','MEL-MANIFEST-04','MEL-MANIFEST-05','MEL-MANIFEST-01'];
 const stored=new Map();
 const nonce={...f.options.binding,nonce:'9'.repeat(64),issued_at:Date.now()};
 for(const roadmapId of ids){
  const draft=await prepareLabMissionDraft({...f.options,roadmapId});
  const databasePath=join(dir,labMissionDatabaseName(draft.command_id));
  const launchApproval={...draft.unsigned_approval,signature:sign(null,labLaunchApprovalTranscript(draft.unsigned_approval),f.privateKey).toString('hex')};
  const unsigned={schema:LAB_MISSION_PROVISION_SCHEMA,draft_sha256:hash(JSON.stringify(draft)),launch_transcript_sha256:draft.approval_transcript_sha256,
   launch_signature:launchApproval.signature,database_path:databasePath,engine_version:'1.5.52',local_compute_profile:'performance',remote_access_enabled:true,
   local_compute_enabled:true,expires_at:launchApproval.expires_at};
  const signed=x=>({...x,signature:sign(null,labMissionProvisionTranscript(x),f.privateKey).toString('hex')});
  const input={databasePath,draft,launchApproval,provisionApproval:signed(unsigned),ownerPublicKeyPem:f.publicKey.export({type:'spki',format:'pem'}),
   ownerPin:f.options.ownerPin,supervisorPin:f.options.supervisorPin,transportPin:f.options.transportPin};
  const alternative=join(dir,labMissionDatabaseName(draft.command_id+'-alternative'));
  await assert.rejects(provisionApprovedLabMission({...input,databasePath:alternative,provisionApproval:signed({...unsigned,database_path:alternative})}),/COMMAND_PATH_MISMATCH/);
  assert.equal(existsSync(alternative),false);
  assert.equal((await provisionApprovedLabMission(input)).command_id,draft.command_id);
  await assert.rejects(provisionApprovedLabMission(input),/EEXIST/);
  const opts={databasePath,labId:draft.binding.lab_id,sourceSha:draft.binding.source_sha};
  const handle=await openLabCommandDatabase(opts);
  try{
   assert.equal(await handle.db.prepare('SELECT id FROM computer_commands').first('id'),draft.command_id);
   assert.equal(await handle.db.prepare('SELECT COUNT(*) AS n FROM max3_lab_launch_approvals').first('n'),0);
  }finally{handle.close();}
  // Same transport binding and old request nonce, even across a new DB.
  const claim=createLabTransportNonceFence(opts);
  assert.equal(claim(nonce),stored.size===0);
  assert.equal(claim(nonce),false);
  stored.set(databasePath,hash(readFileSync(databasePath)));
 }
 assert.equal(stored.size,10);
 for(const [path,pin] of stored)assert.equal(hash(readFileSync(path)),pin);
});

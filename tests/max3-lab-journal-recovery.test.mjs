import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {nativeAdmissionScope} from '../scripts/max3-native-supervisor-admission.mjs';
import {labLaunchApprovalTranscript} from '../scripts/max3-lab-owner-approval.mjs';
import {readTerminalFailureEvidence,recoveryTranscript,verifyJournalRecoveryApproval} from '../scripts/max3-lab-journal-recovery.mjs';

const hash=x=>createHash('sha256').update(x).digest('hex');
const now=1800000000000;
const binding={lab_id:'a1'.repeat(32),pairing_id:'b2'.repeat(16),device_id:'max3-lab-fixture',source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const ownerPublicKeyPem=publicKey.export({format:'pem',type:'spki'}).toString();
const ownerPin=hash(publicKey.export({format:'der',type:'spki'}));
const plan=JSON.stringify({schema:'mel.sovereignty.local-command/v1',origin_engine:'MAX3',internal_executor:true,owner_authorized:true,
 steps:[{action:'sovereignty.ai.invoke',payload:{max3_worker_sha:binding.source_sha,model_digest:'e5'.repeat(32),local_only:true,owner_inference_deadline_ms:now-1000}}]});
const launch={schema:'mel.max3.lab-launch-approval/v1',scope_sha256:nativeAdmissionScope(binding).toString('hex'),
 supervisor_public_key_sha256:'a2'.repeat(32),owner_public_key_sha256:ownerPin,owner_id:'max3-lab-fixture-owner',
 repository:'test/isolated',base_ref:'qualification/fixture',model_digest:'e5'.repeat(32),transport_key_sha256:'f6'.repeat(32),
 command_id:'lab-command-fixture',plan_sha256:hash(plan),nonce:'a7'.repeat(32),issued_at:now-121000,expires_at:now-1000};
launch.signature=sign(null,labLaunchApprovalTranscript(launch),privateKey).toString('hex');
function withFixture(fn){
 // Windows hosted TEMP can be an 8.3 alias; make the synthetic fixture
 // canonical rather than weakening the actual evidence path guard.
 const root=realpathSync.native(mkdtempSync(join(tmpdir(),'max3-recovery-')));
 const dir=join(root,'MEL-Max3-Lab','worker');mkdirSync(dir,{recursive:true});
 const databasePath=join(dir,'max3-lab-command-'+hash(launch.command_id)+'.sqlite');
 const db=new DatabaseSync(databasePath);
 db.exec(`
 CREATE TABLE max3_lab_database_identity(singleton INTEGER,lab_id TEXT,scope TEXT,source_sha TEXT);
 CREATE TABLE max3_lab_command_admission(singleton INTEGER,lab_id TEXT,pairing_id TEXT,device_id TEXT,source_sha TEXT,key_id TEXT,owner_id TEXT,enabled INTEGER,expires_at INTEGER);
 CREATE TABLE max3_lab_launch_approvals(nonce TEXT,approval_sha256 TEXT,command_id TEXT,plan_sha256 TEXT,expires_at INTEGER);
 CREATE TABLE computer_commands(id TEXT,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT);
 `);
 db.prepare('INSERT INTO max3_lab_database_identity VALUES(1,?,?,?)').run(binding.lab_id,'MAX3_LAB_COMMAND_ONLY',binding.source_sha);
 db.prepare('INSERT INTO max3_lab_command_admission VALUES(1,?,?,?,?,?,?,0,?)').run(binding.lab_id,binding.pairing_id,binding.device_id,binding.source_sha,binding.key_id,launch.owner_id,launch.expires_at);
 db.prepare('INSERT INTO max3_lab_launch_approvals VALUES(?,?,?,?,?)').run(launch.nonce,hash(labLaunchApprovalTranscript(launch)),launch.command_id,launch.plan_sha256,launch.expires_at);
 db.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?,?,?,?,?)').run(launch.command_id,binding.device_id,'fixture',plan,'FAILED',now-120000,now-110000,now-90000,'{"outputs":[]}','SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED');
 db.close();
 const input={databasePath,binding,approval:launch,ownerPublicKeyPem,ownerPin,now};
 try{fn(input,sql=>{const db=new DatabaseSync(databasePath);try{db.exec(sql);}finally{db.close();}});}finally{rmSync(root,{recursive:true,force:true});}
}
test('expired original signature and exact consumed failure produce only read-only scoped evidence',()=>withFixture(input=>{
 const before=hash(readFileSync(input.databasePath));const evidence=readTerminalFailureEvidence(input);
 assert.equal(evidence.database_sha256,before);assert.equal(hash(readFileSync(input.databasePath)),before);
 assert.equal(evidence.status,'FAILED');assert.equal(evidence.operation,'ARCHIVE_FAILED_JOURNAL_ONLY');
 assert.equal(evidence.command_id,launch.command_id);assert.equal(evidence.plan_sha256,launch.plan_sha256);
 assert.equal(Object.hasOwn(evidence,'result_json'),false);
 assert.throws(()=>readTerminalFailureEvidence({...input,now:launch.issued_at+1}));
 assert.throws(()=>readTerminalFailureEvidence({...input,approval:{...launch,signature:'ab'.repeat(64)}}));
 assert.throws(()=>readTerminalFailureEvidence({...input,ownerPin:'12'.repeat(32)}));
}));
for(const sql of [
 "UPDATE computer_commands SET status='RUNNING'",
 "UPDATE computer_commands SET status='SUCCEEDED'",
 "UPDATE computer_commands SET error_code='OTHER_ERROR'",
 "UPDATE computer_commands SET result_json='null'",
 "UPDATE computer_commands SET plan_json='{}'",
 "UPDATE computer_commands SET finished_at=1",
 "UPDATE max3_lab_launch_approvals SET approval_sha256='wrong'",
 "DELETE FROM max3_lab_launch_approvals",
 "UPDATE max3_lab_command_admission SET expires_at=1800000000001",
 "UPDATE max3_lab_database_identity SET scope='PRODUCTION'",
 "INSERT INTO computer_commands SELECT 'other',device_id,session_id,plan_json,'PENDING',created_at,NULL,NULL,NULL,NULL FROM computer_commands"
]){
 test('refuses altered DB: '+sql,()=>withFixture((input,mutate)=>{mutate(sql);assert.throws(()=>readTerminalFailureEvidence(input));}));
}
test('refuses ambiguous rollback journal sidecar',()=>withFixture(input=>{
 writeFileSync(input.databasePath+'-journal','ambiguous');assert.throws(()=>readTerminalFailureEvidence(input));
}));
test('separate Ed25519 archive-only approval binds ciphertexts, identity, terminal DB and time',()=>withFixture(input=>{
 const evidence=readTerminalFailureEvidence(input);
 const a={...evidence,lab_sid:'S-1-5-21-1-2-3-1001',worker_sid:'S-1-5-21-1-2-3-1002',production_sid:'S-1-5-21-1-2-3-1003',
  intent_sha256:'a1'.repeat(32),result_sha256:'b2'.repeat(32),nonce:'c3'.repeat(32),issued_at:now,expires_at:now+120000};
 a.signature=sign(null,recoveryTranscript(a),privateKey).toString('hex');
 const opts={approval:a,ownerPublicKeyPem,ownerPin,now};
 assert.equal(verifyJournalRecoveryApproval(opts).operation,'ARCHIVE_FAILED_JOURNAL_ONLY');
 for(const change of [{intent_sha256:'dd'.repeat(32)},{result_sha256:'ee'.repeat(32)},{operation:'RETRY'},{database_sha256:'ff'.repeat(32)},
  {worker_sid:a.lab_sid},{status:'SUCCEEDED'},{signature:'ff'.repeat(64)}]){
  assert.throws(()=>verifyJournalRecoveryApproval({...opts,approval:{...a,...change}}));
 }
 assert.throws(()=>verifyJournalRecoveryApproval({...opts,now:a.expires_at}));
 assert.throws(()=>verifyJournalRecoveryApproval({...opts,approval:launch}));
}));

test('offline archive script keeps consent disabled, verifies authority before DPAPI and archives before deleting',async()=>{
 const source=readFileSync(new URL('../scripts/recover-max3-lab-failed-journal.ps1',import.meta.url),'utf8');
 const body=source.slice(source.indexOf('$approvalLease=Read-Pinned'));
 const order=['Invoke-PinnedVerifier $approvalBytes','Assert-HaltedConfig','Read-Pinned $journal $a.result_sha256',
  'ProtectedData]::Unprotect','Exact $result','FileMode]::CreateNew','Flush($true)','Read-Pinned $archive $archivePin',
  'Read-Pinned $journal $a.result_sha256 4194304; $checkResult.Dispose()','[IO.File]::Delete($journal)','[IO.File]::Delete($intentPath)'];
 for(let i=1;i<order.length;i++)assert.ok(body.indexOf(order[i-1])>=0&&body.indexOf(order[i-1])<body.indexOf(order[i]),order[i]);
 assert.match(source,/FileMode\]::Open,\[IO.FileAccess\]::ReadWrite,\[IO.FileShare\]::None/);
 assert.doesNotMatch(source,/Invoke-WebRequest|Invoke-RestMethod|Set-ExecutionPolicy|Set-Content|Start-Service|Remove-Item|Start-Job/);
 assert.match(source,/FAILED_JOURNAL_ARCHIVED/);
});

test('approval-only CLI is crypto-only and emits no SQLite warning or other stderr',()=>{
 const t=Date.now();
 const a={schema:'mel.max3.lab-journal-recovery.v1',operation:'ARCHIVE_FAILED_JOURNAL_ONLY',status:'FAILED',
  database_sha256:'11'.repeat(32),scope_sha256:'22'.repeat(32),approval_sha256:'33'.repeat(32),owner_public_key_sha256:ownerPin,
  command_id:launch.command_id,device_id:binding.device_id,source_sha:binding.source_sha,model_digest:launch.model_digest,
  plan_sha256:launch.plan_sha256,error_code:'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED',claimed_at:t-40000,finished_at:t-30000,launch_expires_at:t-20000,
  lab_sid:'S-1-5-21-1-2-3-1001',worker_sid:'S-1-5-21-1-2-3-1002',production_sid:'S-1-5-21-1-2-3-1003',
  intent_sha256:'a1'.repeat(32),result_sha256:'b2'.repeat(32),nonce:'c3'.repeat(32),issued_at:t-1000,expires_at:t+120000};
 a.signature=sign(null,recoveryTranscript(a),privateKey).toString('hex');
 const path=fileURLToPath(new URL('../scripts/max3-lab-journal-recovery.mjs',import.meta.url));
 const result=spawnSync(process.execPath,['--no-addons',path,'--verify-approval',ownerPin],{input:JSON.stringify({approval:a,ownerPublicKeyPem}),encoding:'utf8',timeout:15000});
 assert.equal(result.status,0,result.stderr);assert.equal(result.stderr,'');
 assert.equal(JSON.parse(result.stdout).operation,'ARCHIVE_FAILED_JOURNAL_ONLY');
});

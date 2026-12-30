import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validatePinnedLabWorkerInput,createPinnedLabCommandWorker} from '../scripts/max3-lab-command-worker.mjs';
import {provisionLabCommandDatabase,openLabCommandDatabase,labMissionDatabaseName} from '../scripts/max3-lab-command-database.mjs';
import {makeFixtureLaunchApproval,withCommandDatabase,exerciseNativeCommands} from './max3-command-fixture.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const binding={lab_id:randomBytes(32).toString('hex'),pairing_id:'b2'.repeat(16),device_id:'max3-lab-fixture',source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const {publicKey}=generateKeyPairSync('rsa',{modulusLength:3072});
const supervisorPublicKeySha256=hash(publicKey.export({type:'spki',format:'der'}));
const secret='e5'.repeat(32);
function inputs(databasePath,commandId,planJson,change={}){
 const owner=makeFixtureLaunchApproval(binding,supervisorPublicKeySha256,commandId,planJson,{},secret);
 const manifest={schema:'mel.max3.lab-worker-launch.v1',binding,databasePath,approval:owner.approval,
   ownerPublicKeyPem:owner.ownerPublicKeyPem,supervisorPublicKeyPem:publicKey.export({type:'spki',format:'pem'}),...change};
 const manifestBytes=Buffer.from(JSON.stringify(manifest));
 return {manifestBytes,manifestSha256:hash(manifestBytes),ownerPublicKeySha256:owner.ownerPublicKeySha256,supervisorPublicKeySha256,secret};
}

test('pinned worker accepts only exact public manifest, independently pinned owner and supervisor, and bound secret',()=>{
 const input=inputs('not-opened-here','test-command','{}');
 const verified=validatePinnedLabWorkerInput(input);
 assert.equal(verified.proof.commandId,'test-command');
 assert.equal(verified.configuration.MEL_AUTONOMY_ENGINE,'MAX3_ONLY');
 assert.match(verified.configuration.MELITURGOS_PASSWORD,/^[a-f0-9]{64}$/);
 assert.throws(()=>validatePinnedLabWorkerInput({...input,manifestSha256:'1'.repeat(64)}),/INPUT_REFUSED/);
 assert.throws(()=>validatePinnedLabWorkerInput({...input,ownerPublicKeySha256:'1'.repeat(64)}),/OWNER_APPROVAL_REFUSED/);
 assert.throws(()=>validatePinnedLabWorkerInput({...input,supervisorPublicKeySha256:'1'.repeat(64)}),/OWNER_APPROVAL_REFUSED/);
 assert.throws(()=>validatePinnedLabWorkerInput({...input,secret:'1'.repeat(64)}),/OWNER_APPROVAL_REFUSED/);
 assert.throws(()=>validatePinnedLabWorkerInput({...input,supervisorAdmitted:()=>true}),/INPUT_REFUSED/);
 assert.throws(()=>validatePinnedLabWorkerInput(inputs('not-opened-here','test-command','{}',{configuration:{MELITURGOS_PASSWORD:'foreign'}})),/MANIFEST_REFUSED/);
});

test('pinned worker without native pipe cannot reserve, claim, or produce a receipt',async t=>{
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'mel-worker-entry-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const dir=join(root,'MEL-Max3-Lab','worker');mkdirSync(dir,{recursive:true});
 const dbOptions={databasePath:join(dir,labMissionDatabaseName('lab-command-fixture')),labId:binding.lab_id,sourceSha:binding.source_sha};
 await provisionLabCommandDatabase(dbOptions);
 const handle=await openLabCommandDatabase(dbOptions);
 try{
  await withCommandDatabase(binding,async({db,commandId})=>{
   const row=await db.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(commandId).first();
   const input=inputs(dbOptions.databasePath,commandId,row.plan_json);
   const worker=await createPinnedLabCommandWorker(input);
   try{
    await assert.rejects(worker.start(),/NOT_ADMITTED/);
    assert.equal(await worker.whenStopped(),true);
    await assert.rejects(worker.receipt(),/TERMINAL_UNCONFIRMED/);
    assert.equal(await db.prepare('SELECT status FROM computer_commands WHERE id=?').bind(commandId).first('status'),'PENDING');
    assert.equal(await db.prepare('SELECT COUNT(*) n FROM max3_lab_launch_approvals').first('n'),0);
   }finally{await worker.stop();}
  },'MEL-LIFE-01',handle.db);
 }finally{handle.close();}
});

test('native HTTP fixture preserves initial failure instead of demanding a terminal receipt after refused admission', {skip:process.platform==='win32'}, async()=>{
 await assert.rejects(exerciseNativeCommands(binding,publicKey.export({type:'spki',format:'pem'}),supervisorPublicKeySha256),/NOT_ADMITTED/);
});

test('Windows worker launcher requires private identity, pinned code, DPAPI and stdin-only secret',async()=>{
 const {readFile}=await import('node:fs/promises');
 const ps=await readFile(new URL('../scripts/max3-lab-start-worker.ps1',import.meta.url),'utf8');
 const node=await readFile(new URL('../scripts/max3-lab-command-worker.mjs',import.meta.url),'utf8');
 for(const marker of ['S-1-5-32-544','Assert-PrivateAcl','AreAccessRulesProtected','code-inventory.json','Get-FileHash -InputStream',
   "worker-transport-key.dpapi",'DataProtectionScope]::CurrentUser','WaitNamedPipe','EnvironmentVariables.Clear()',
   'RedirectStandardInput=$true','StandardInput.BaseStream.Write','WaitForExit(185000)'])assert.ok(ps.includes(marker),marker);
 assert.doesNotMatch(ps,/New-SelfSignedCertificate|Register-ScheduledTask|Set-Acl|Start-Process|ExecutionPolicy/);
 const args=ps.slice(ps.indexOf('$psi.Arguments='),ps.indexOf('$psi.WorkingDirectory='));
 assert.doesNotMatch(args,/secret|password|keyPath|payload/i);
 assert.match(node,/createAuthenticatedNativeLabCommandListener\(options\)/);
 assert.match(node,/whenStopped\(\)!==true/);
 assert.match(node,/process\.stderr\.write\('MAX3_LAB_WORKER_REFUSED/);
});

test('explicit Windows provision mode selects the separate entry and never waits for a native launch pipe',async()=>{
 const {readFile}=await import('node:fs/promises');
 const ps=await readFile(new URL('../scripts/max3-lab-start-worker.ps1',import.meta.url),'utf8');
 assert.match(ps,/\[switch\]\$ProvisionOnly/);
 assert.match(ps,/if\(\$ProvisionOnly\)\{'provision-manifest\.json'\}else\{'launch-manifest\.json'\}/);
 assert.match(ps,/\$manifest\.databasePath -cne \$expectedDatabase/);
 assert.match(ps,/mission-lease\.lock[\s\S]*?FileShare\]::None[\s\S]*?\$manifestLeaf=/);
 assert.match(ps,/if\(\$ProvisionOnly\)\{[\s\S]*?MAX3_LAB_WORKER_DATABASE_EXISTS/);
 assert.match(ps,/if\(\$ProvisionOnly\)\{'scripts\\max3-lab-mission-provision\.mjs'\}else\{'scripts\\max3-lab-command-worker\.mjs'\}/);
 assert.match(ps,/if\(!\$ProvisionOnly\)\{[\s\S]*?WaitNamedPipe\([\s\S]*?\}\s+\$psi=\[Diagnostics\.ProcessStartInfo\]/);
 assert.match(ps,/WindowsIdentity\]::GetCurrent\(\$true\)/);
 assert.match(ps,/if\(\$ProvisionOnly\)\{\s*Assert-PlainPath \$manifest\.databasePath \$false;Assert-PrivateAcl \$manifest\.databasePath[\s\S]*?PENDING_NATIVE_ADMISSION[\s\S]*?Write-Output \$receiptText/);
});

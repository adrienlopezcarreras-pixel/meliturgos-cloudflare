import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {resolve} from 'node:path';
import {createLabCommandHttpServer} from '../../scripts/max3-lab-command-http.mjs';
import {makeLabCommandRequest,verifyLabCommandResponse,LAB_COMMAND_NONCE_TABLE_SQL} from '../../src/max3/lab-command-auth.js';
const binding={lab_id:'a1'.repeat(32),pairing_id:'b2'.repeat(16),device_id:'max3-lab-fixture',source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const secret='e5'.repeat(32),origin='http://127.0.0.1:17693';
const body=Buffer.from('{"text":"été 🌱"}'),responseBody=Buffer.from('{"ok":true}');
test('real loopback HTTP: authenticated bytes, durable nonce, live admission and unsigned refusals',async()=>{
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE max3_lab_database_identity(singleton INTEGER PRIMARY KEY,lab_id TEXT,scope TEXT,source_sha TEXT)');
 db.prepare('INSERT INTO max3_lab_database_identity VALUES(1,?,?,?)').run(binding.lab_id,'MAX3_LAB_COMMAND_ONLY',binding.source_sha);
 db.exec(LAB_COMMAND_NONCE_TABLE_SQL);
 const adapter={prepare(sql){return {bind(...args){return {async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}};}};}};}};
 let admitted=true, dispatches=0, stopOnDispatch=false;
 const server=createLabCommandHttpServer({binding,secret,db:adapter,isAdmitted:async()=>admitted,
  dispatchAuthorized:async r=>{
    if(r.method==='GET'){assert.equal(r.path,'/api/computer/v1/commands');assert.equal(r.body.length,0);}
    else{assert.equal(r.method,'POST');assert.equal(r.path,'/api/computer/v1/result');assert.deepEqual(Buffer.from(r.body),body);}
    dispatches++;if(stopOnDispatch)admitted=false;
    return {status:200,body:responseBody};
  }});
 try{
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen({host:'127.0.0.1',port:17693,exclusive:true},ok);});
  const make=()=>makeLabCommandRequest({binding,secret,nonce:randomBytes(32).toString('hex'),method:'POST',path:'/api/computer/v1/result',body});
  const send=(r,extra={},path=r.path,bytes=body)=>fetch(origin+path,{method:'POST',headers:{
    'content-type':'application/json; charset=utf-8','x-max3-lab-nonce':r.nonce,'x-max3-lab-issued-at':String(r.issued_at),
    'x-max3-lab-body-sha256':r.body_sha256,'x-max3-lab-proof':r.proof,...extra},body:bytes,redirect:'manual',signal:AbortSignal.timeout(5000)});
  const request=await make(),result=await send(request);
  assert.equal(result.status,200);
  const bytes=new Uint8Array(await result.arrayBuffer()),response={status:result.status,body_sha256:result.headers.get('x-max3-lab-body-sha256'),proof:result.headers.get('x-max3-lab-proof')};
  assert.deepEqual(Buffer.from((await verifyLabCommandResponse({binding,secret,request,requestBody:body,response,status:result.status,body:bytes})).body),responseBody);
  const bad=async result=>{assert.equal(result.status,403);assert.equal(result.headers.get('x-max3-lab-proof'),null);await result.arrayBuffer();};
  await bad(await send(request)); // replay
  await bad(await send(await make(),{authorization:'Bearer synthetic'}));
  await bad(await send(await make(),{},'/api/computer/v1/heartbeat'));
  await bad(await send(await make(),{},'/api/computer/v1/result',Buffer.from('{}')));
  await bad(await send(await make(),{'x-max3-lab-proof':'0'.repeat(64)}));
  await bad(await send(await make(),{'x-forwarded-for':'127.0.0.1'}));
  assert.equal(dispatches,1);
  admitted=false;await bad(await send(await make()));assert.equal(dispatches,1);
  admitted=true;stopOnDispatch=true;await bad(await send(await make()));assert.equal(dispatches,2);
  assert.equal(db.prepare('SELECT count(*) n FROM max3_lab_command_nonces').get().n,2);
  // The actual PowerShell client sends two authenticated requests to the
  // same HTTP server; only synthetic credentials are used.
  if(process.argv[2]){
    admitted=true;stopOnDispatch=false;
    const table='@{'+Object.entries(binding).map(([k,v])=>k+"='"+v+"'").join(';')+'}';
    const script=`
$ErrorActionPreference='Stop'
. $env:MAX3_LAB_AUTH_FIXTURE
. $env:MAX3_LAB_HTTP_FIXTURE
$binding=${table}
$key=[byte[]]@(1..32 | ForEach-Object { 229 })
$body=[Convert]::FromBase64String('${body.toString('base64')}')
$expected='${responseBody.toString('base64')}'
$r=Invoke-Max3LabAuthenticatedHttp $binding $key 'POST' '/api/computer/v1/result' $body 10
if ($r.Status -ne 200 -or [Convert]::ToBase64String($r.Body) -cne $expected) {throw 'MAX3_HTTP_POST_FIXTURE_FAILED'}
$r=Invoke-Max3LabAuthenticatedHttp $binding $key 'GET' '/api/computer/v1/commands' ([byte[]]@()) 10
if ($r.Status -ne 200 -or [Convert]::ToBase64String($r.Body) -cne $expected) {throw 'MAX3_HTTP_GET_FIXTURE_FAILED'}
Write-Output 'MAX3_LAB_COMMAND_HTTP_WINDOWS_OK'
`;
    const result=await promisify(execFile)(process.argv[2],['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
      env:{...process.env,MAX3_LAB_AUTH_FIXTURE:resolve('scripts/max3-lab-command-auth.ps1'),MAX3_LAB_HTTP_FIXTURE:resolve('scripts/max3-lab-command-http.ps1')},timeout:25000});
    assert.match(result.stdout,/MAX3_LAB_COMMAND_HTTP_WINDOWS_OK/);
    assert.equal(dispatches,4);
  }

 }finally{server.closeAllConnections();await new Promise(ok=>server.close(ok));db.close();}
});
test('server cannot be constructed without both independent admission and authority transaction',()=>{
 assert.throws(()=>createLabCommandHttpServer({binding,secret}),/REFUSED/);
});

// Real authenticated loopback, SQLite authority and Companion command path.
// No production session or model. Only the device probes, local model and
// durable delivery adapter are fixtures. The result still crosses HTTP.
test('PowerShell lab cycle delivers the pinned MiMo response and refuses a different digest',{skip:!process.argv[2]},async()=>{
 const {withCommandDatabase,configuration,approveFixtureCommand}=await import('../max3-command-fixture.mjs');
 const {createAuthorizedLabCommandListener}=await import('../../scripts/max3-lab-command-server.mjs');
 for(const mode of ['success','mismatch','stale','lost','failed-ack','failed-lost','failed-collision']){
  const mismatch=mode==='mismatch',stale=mode==='stale',lost=mode==='lost';
  const failed=mode.startsWith('failed-'),failedLost=mode==='failed-lost',collision=mode==='failed-collision',failedAck=mode==='failed-ack';
  const unresolved=lost||failedLost||collision;
  await withCommandDatabase(binding,async({db,commandId})=>{
   const approvedCommand=await approveFixtureCommand(db,binding,commandId,secret);
   const listener=createAuthorizedLabCommandListener({binding,secret,db,configuration,approvedCommand,supervisorAdmitted:async()=>true});
   try{
    await listener.start();
    const script=`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Net.Http
Add-Type -AssemblyName System.Security
. $env:MAX3_LAB_AUTH_FIXTURE
. $env:MAX3_LAB_HTTP_FIXTURE
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($env:MAX3_ENGINE_FIXTURE,[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'ENGINE_PARSE'}
foreach($fnName in @('Assert-CompanionLabRequest','Convert-CompanionLabResponse','Send-CompanionLabHttp','Invoke-MelJson',
 'Assert-ActiveRemoteCommand','Assert-CompanionLabPlan','Process-Command','Complete-CommandAppCleanup',
 'Perform-Step','Perform-SovereigntyAi','Assert-SovereigntyAiPreflight','Save-CommandResult','Enter-ViaExecutionCycle','Submit-CommandResult')){
 $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fnName},$true)
 if(!$fn){throw ('FUNCTION_MISSING '+$fnName)}
 . ([scriptblock]::Create($fn.Extent.Text))
}
$script:MelExitRequested=$false
$root=Join-Path $env:TEMP ('MEL-LAB-JOURNAL-'+[guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($root)
$script:ResultJournal=Join-Path $root 'max3-lab-mimo-result.bin'
$Server='http://127.0.0.1:17693'
$ComputerId='max3-lab-fixture'
$script:CompanionContext=[pscustomobject]@{
 IsLaboratory=$true;DataDirectory=$root;RequiredServer=$Server;MimoDigest=('${mismatch?'f':'a'}'*64)
 CommandBinding=@{lab_id=('a1'*32);pairing_id=('b2'*16);device_id=$ComputerId;source_sha=('c3'*20);key_id=('d4'*16)}
 CommandKey=[byte[]]@(1..32|ForEach-Object {229})
}
function Headers {throw 'NO_PRODUCTION'}
function Assert-LocalRemoteAccess {if($script:MelExitRequested){throw 'STOP'}}
function Get-LocalComputeProfile {return 'light'}
function Get-LocalGpuConsent {return $false}
function Assert-OllamaCloudDisabled {}
function Get-StrictLocalOllamaJson {return @{models=@()}}
function Get-SovereigntyLocalAiState([switch]$NoBootstrap,$Profile,[switch]$RequireLocalOnly,$PinnedModel,$PinnedDigest){
 if(!$NoBootstrap -or !$RequireLocalOnly -or $PinnedDigest -cne ('a'*64) -or $PinnedModel -cne 'mimo-v2.6:9b-q4_K_M'){throw 'MODEL_SCOPE'}
 return @{model=$PinnedModel;model_digest=$PinnedDigest;endpoint='http://127.0.0.1:11434'}
}
$script:calls=0
$directDenied=$false
try {Invoke-Max3LabMimoCycle -ExpectedCommandId 'lab-command-fixture' -ApprovalDeadlineMs ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+60000)}
catch {if($_.Exception.Message -cne 'MAX3_LAB_JOURNAL_INTENT_REQUIRED'){throw};$directDenied=$true}
if(!$directDenied){throw 'UNJOURNALED_CLAIM'}
function Invoke-OllamaWithCooperativeCancel($uri,$json,$timeoutSec,$profile,$gpuConsent,$deadlineMs,$strictLocal,$commandId,[switch]$guardLightCpu){
 $script:calls++
 $cipher=[IO.File]::ReadAllBytes($script:ResultJournal+'.lab-intent')
 $plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 try {
   $intent=[Text.Encoding]::UTF8.GetString($plain)|ConvertFrom-Json
   if($intent.schema -cne 'mel.max3.lab-mimo-intent.v1' -or $intent.command_id -cne $commandId -or
      $intent.device_id -cne $ComputerId -or $intent.model_digest -cne ('a'*64)){throw 'INTENT_NOT_DURABLE'}
 } finally {[Array]::Clear($plain,0,$plain.Length)}
 $b=$json|ConvertFrom-Json
 if($uri -cne 'http://127.0.0.1:11434/api/chat' -or !$strictLocal -or $gpuConsent -or $b.options.num_gpu -ne 0 -or
    $b.messages[0].content -cne 'Synthetic local task MEL-LIFE-01' -or $commandId -cne 'lab-command-fixture'){throw 'REQUEST'}
 if($${failed?'true':'false'}){throw 'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED'}
 return [pscustomobject]@{model=$b.model;done=$true;done_reason='stop';message=@{content='Synthetic inference answer.'}}
}
# Capture the exact ciphertext pins at the authenticated submit boundary.
if($${failed?'true':'false'}){
 $original=${'$'}{function:Send-CompanionLabHttp}
 function Send-CompanionLabHttp($Path,$Method,$Body,$TimeoutSec){
   if($Path -ceq '/api/computer/v1/result'){
     $script:fixtureResultPin=Get-Max3LabJournalPin $script:ResultJournal
     $script:fixtureIntentPin=Get-Max3LabJournalPin ($script:ResultJournal+'.lab-intent')
     $reply=& $original $Path $Method $Body $TimeoutSec
     if($${failedLost?'true':'false'}){throw 'FIXTURE_LOST_FAILURE_ACK'}
     if($${collision?'true':'false'}){
       $collisionPath=Join-Path $root ('max3-lab-terminal-failure-'+$script:fixtureResultPin+'.json')
       [IO.File]::WriteAllText($collisionPath,'fixture-existing')
     }
     return $reply
   }
   & $original $Path $Method $Body $TimeoutSec
 }
}
# Fault injection after durable result storage: no actual result POST.
if($${lost?'true':'false'}){
 $original=${'$'}{function:Send-CompanionLabHttp}
 function Send-CompanionLabHttp($Path,$Method,$Body,$TimeoutSec){
   if($Path -ceq '/api/computer/v1/result'){throw 'FIXTURE_LOST_RESULT'}
   & $original $Path $Method $Body $TimeoutSec
 }
}
if($${stale?'true':'false'}){Save-CommandResult @{schema='fixture-stale'} ($script:ResultJournal+'.lab-intent')}
$denied=$false
try {
 try { Invoke-Max3LabJournaledMimoCycle } catch {
   if(!($${collision?'true':'false'} -and $_.Exception.GetBaseException() -is [IO.IOException]) -and $_.Exception.Message -cne '${mismatch?'MAX3_LAB_READY_PROOF_REFUSED':stale?'MAX3_LAB_JOURNAL_UNRESOLVED':lost?'FIXTURE_LOST_RESULT':failedLost?'FIXTURE_LOST_FAILURE_ACK':failedAck?'MAX3_LAB_MISSION_FAILED':collision?'ARCHIVE_COLLISION':'UNEXPECTED_FAILURE'}'){
     $names=@([IO.Directory]::EnumerateFileSystemEntries($root)|ForEach-Object {[IO.Path]::GetFileName($_)})
     throw ('FIXTURE_MODE_${mode}: '+$_.Exception.Message+'; journal leaves: '+($names -join ','))
   }
   $denied=$true
 }
 if($denied -ne $${mode==='success'?'false':'true'} -or $script:calls -ne ${mismatch||stale?0:1}){throw 'UNEXPECTED_CYCLE'}
 if([IO.File]::Exists($script:ResultJournal+'.lab-intent') -ne $${stale||unresolved?'true':'false'} -or
    [IO.File]::Exists($script:ResultJournal) -ne $${unresolved?'true':'false'}) {throw 'JOURNAL_EVIDENCE_INVALID'}
 if($${failedAck?'true':'false'}){
   $archives=@(Get-ChildItem -LiteralPath $root -Filter 'max3-lab-terminal-failure-*.json' -File)
   if($archives.Count -ne 1 -or $script:Max3LabMimoReceiptConfirmed){throw 'FAILED_ACK_ARCHIVE_MISSING'}
   $record=Get-Content -LiteralPath $archives[0].FullName -Raw|ConvertFrom-Json
   if($record.schema -cne 'mel.max3.lab-acknowledged-failure.v1' -or $record.status -cne 'FAILED' -or
      $record.command_id -cne 'lab-command-fixture' -or $record.source_sha -cne ('c3'*20) -or
      $record.result_sha256 -cne $script:fixtureResultPin -or $record.intent_sha256 -cne $script:fixtureIntentPin){throw 'FAILED_ACK_ARCHIVE_SCOPE'}
   $h=[Security.Cryptography.SHA256]::Create()
   try {
     foreach($part in @('result','intent')){
       $cipher=[Convert]::FromBase64String($record.PSObject.Properties[($part+'_ciphertext')].Value)
       if([BitConverter]::ToString($h.ComputeHash($cipher)).Replace('-','') -cne $record.PSObject.Properties[($part+'_sha256')].Value){throw 'FAILED_ACK_ARCHIVE_PIN'}
     }
   } finally {$h.Dispose()}
   Assert-Max3LabMimoJournalClear
 }
 if($${failedLost||collision?'true':'false'}){
   if((Get-Max3LabJournalPin $script:ResultJournal) -cne $script:fixtureResultPin -or
      (Get-Max3LabJournalPin ($script:ResultJournal+'.lab-intent')) -cne $script:fixtureIntentPin){throw 'FAILED_AMBIGUOUS_EVIDENCE_CHANGED'}
   $archives=@(Get-ChildItem -LiteralPath $root -Filter 'max3-lab-terminal-failure-*.json' -File)
   if($archives.Count -ne ${collision?1:0}){throw 'FAILED_AMBIGUOUS_ARCHIVE_INVALID'}
   if($${collision?'true':'false'} -and (Get-Content -LiteralPath $archives[0].FullName -Raw) -cne 'fixture-existing'){throw 'ARCHIVE_OVERWRITTEN'}
 }
 if($${stale||unresolved?'true':'false'}){
   $again=$false
   try {Invoke-Max3LabJournaledMimoCycle} catch {if($_.Exception.Message -cne 'MAX3_LAB_JOURNAL_UNRESOLVED'){throw};$again=$true}
   if(!$again -or $script:calls -ne ${stale?0:1}){throw 'UNSAFE_REPLAY'}
 }
} finally {Remove-Item -LiteralPath $root -Recurse -Force}
Write-Output 'MAX3_LAB_MIMO_CYCLE_OK'
`;
    const result=await promisify(execFile)(process.argv[2],['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
     env:{...process.env,MAX3_LAB_AUTH_FIXTURE:resolve('scripts/max3-lab-command-auth.ps1'),
      MAX3_LAB_HTTP_FIXTURE:resolve('scripts/max3-lab-command-http.ps1'),MAX3_ENGINE_FIXTURE:resolve('assets/MEL-Computer-Companion.ps1')},timeout:30000});
    assert.match(result.stdout,/MAX3_LAB_MIMO_CYCLE_OK/);
    const row=await db.prepare('SELECT status,result_json FROM computer_commands WHERE id=?').bind(commandId).first();
    assert.equal(row.status,mismatch||stale?'PENDING':lost?'RUNNING':failed?'FAILED':'SUCCEEDED');
    if(mismatch||stale||lost)assert.equal(row.result_json,null);
    else if(failed)assert.deepEqual(JSON.parse(row.result_json).outputs,[]);
    else assert.equal(JSON.parse(row.result_json).outputs[0].text,'Synthetic inference answer.');
   }finally{await listener.stop();}
  });
 }
});

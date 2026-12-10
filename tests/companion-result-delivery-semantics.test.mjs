import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Windows companion journals a single encrypted terminal outcome and replays it before claiming more work',()=>{
 const ps=readFileSync(new URL('../dist/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
 assert.match(ps,/ProtectedData]::Protect/);
 assert.match(ps,/ProtectedData]::Unprotect/);
 const save = ps.match(/function Save-CommandResult\(\$body,\[string\]\$Journal = \$script:ResultJournal\) \{([\s\S]*?)\nfunction Flush-CommandResult/)?.[1];
 assert.ok(save);
 const duplicateGuard = save.indexOf('COMPUTER_RESULT_PENDING_ALREADY');
 const write = save.indexOf('$stream.Write($encrypted,0,$encrypted.Length)');
 const flushToDisk = save.indexOf('$stream.Flush($true)');
 const finalGuard = save.lastIndexOf('COMPUTER_RESULT_PENDING_ALREADY');
 const publish = save.indexOf('[System.IO.File]::Move($temp,$Journal)');
 assert.ok(duplicateGuard >= 0 && write > duplicateGuard);
 assert.ok(flushToDisk > write && finalGuard > flushToDisk && publish > finalGuard);
 assert.match(save,/FileMode\]::CreateNew/);
 assert.match(save,/FileOptions\]::WriteThrough/);
 assert.match(save,/finally \{ \$stream\.Dispose\(\) \}/);
 assert.match(save,/\[System.IO.File\]::Move\(\$temp,\$Journal\)/);
 assert.match(save,/finally \{/);
 assert.match(save,/\[System.IO.File\]::Delete\(\$temp\)/);
 assert.match(ps,/function Flush-CommandResult/);
 const flush=ps.split('function Flush-CommandResult {')[1]?.split('\nfunction Submit-CommandResult')[0];
 assert.ok(flush);
 assert.match(flush,/Invoke-MelJson -Path "\/api\/computer\/v1\/result"/);
 assert.match(flush,/\$ack\.ok -ne \$true/);
 assert.match(flush,/File]::Delete\(\$script:ResultJournal\)/);
 const loop=ps.slice(ps.lastIndexOf('while (-not $script:MelExitRequested)'));
 assert.match(loop,/if \(-not \(Flush-CommandResult\)\) \{ \$retryDelayMs = 2000; continue \}/);
 assert.match(loop,/\$executionCycle\.Dispose\(\) \}\s+if \(\$retryDelayMs -gt 0\) \{ Start-Sleep -Milliseconds \$retryDelayMs \}/);
 assert.ok(loop.indexOf('Flush-CommandResult')<loop.indexOf('/api/computer/v1/commands'));
 const process=ps.split('function Process-Command($command) {')[1]?.split('\n\$trayResources')[0];
 assert.ok(process);
 assert.equal((process.match(/Submit-CommandResult \$body/g)||[]).length,3);
 assert.doesNotMatch(process,/Invoke-MelJson -Path "\/api\/computer\/v1\/result"/);
});
test('API acknowledges identical previously committed results',()=>{
 const api=readFileSync(new URL('../src/devices/computer-companion-api.js',import.meta.url),'utf8');
 const fn=api.split('async function result(request,env,a){')[1]?.split('\n// A device token')[0];
 assert.ok(fn);
 assert.match(fn,/already_recorded:true/);
 assert.match(fn,/saved\.result_json===JSON\.stringify\(b\.result\?\?null\)/);
 assert.match(fn,/saved\.status===\(b\.ok===true\?COMPUTER_COMMAND_STATUS\.SUCCEEDED:COMPUTER_COMMAND_STATUS\.FAILED\)/);
});

test('delivery errors cannot overwrite a persisted successful result with a failed one',()=>{
 const ps=readFileSync(new URL('../dist/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
 const execution=ps.split('function Process-Command($command) {')[1]?.split('\n$trayResources')[0];
 assert.ok(execution);
 const caught=execution.split('  } catch {').at(-1);
 assert.match(caught,/if \(\$resultSubmissionStarted -or \[System\.IO\.File\]::Exists\(\$script:ResultJournal\)\) \{ throw \}/);
 assert.equal((execution.match(/\$resultSubmissionStarted = \$true\s+\[void\]\(Submit-CommandResult \$body\)/g)||[]).length,2);
 assert.ok(caught.indexOf('ResultJournal') < caught.indexOf('ok=$false'));
});

test('terminal receipt quarantine moves encrypted evidence without replay or acceptance',()=>{
 const ps=readFileSync(new URL('../dist/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
 const flush=ps.split('function Flush-CommandResult {')[1]?.split('\nfunction Submit-CommandResult')[0];
 assert.match(flush,/\$singleObservation = \(\$null -ne \$body\.result -and \$body\.result\.outputs -is \[array\] -and\s+\$body\.result\.outputs\.Count -eq 1 -and \$null -ne \$body\.result\.outputs\[0\] -and\s+\$body\.result\.outputs\[0\]\.action -ceq "ui\.snapshot"\)/);
 assert.match(flush,/\$recoveryMode = if \(\$singleObservation\) \{ "observation-archive-v1" \} else \{ "quarantine-v1" \}/);
 assert.match(flush,/receipt_recovery -NotePropertyValue \$recoveryMode -Force/);
 assert.match(flush,/COMPUTER_OBSERVATION_ARCHIVE_INTENT_MISMATCH/);
 assert.match(flush,/COMPUTER_OBSERVATION_ARCHIVE_ACK_MISMATCH/);
 assert.match(flush,/\$script:ResultJournal \+ "\.quarantine-" \+ \[Guid\]::NewGuid\(\)\.ToString\("N"\)/);
 assert.match(flush,/COMPUTER_RESULT_RECOVERY_ACK_MISMATCH/);
 assert.match(flush,/\$ack\.command_id -cne \[string\]\$body\.command_id/);
 assert.match(flush,/\$ack\.computer_id -cne \[string\]\$ComputerId/);
 assert.match(flush,/\[System\.IO\.File\]::Move\(\$script:ResultJournal,\$archive\)/);
 assert.ok(flush.indexOf('COMPUTER_RESULT_RECOVERY_ACK_MISMATCH')<flush.indexOf('[System.IO.File]::Move($script:ResultJournal,$archive)'));
});

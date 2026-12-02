import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
test('scoped cleanup is explicit and runs before terminal success and failure receipts',()=>{
  const api=read('src/devices/computer-companion-api.js');
  assert.match(api,/CLEANUP_EXPLICIT_APPROVAL_REQUIRED/);
  assert.match(api,/b\.cleanup_on_completion===true && b\.approve_sensitive!==true/);
  const ps=read('assets/MEL-Computer-Companion.ps1');
  assert.equal(ps,read('dist/MEL-Computer-Companion.ps1'));
  const command=ps.slice(ps.indexOf('function Process-Command'),ps.indexOf('$trayResources = $null',ps.indexOf('function Process-Command')));
  assert.match(command,/cleanup_on_completion -eq \$true/);
  assert.equal((command.match(/Complete-CommandAppCleanup/g)||[]).length,2);
  assert.match(command,/body\.result\.cleanup=\$cleanupReceipt/);
});
test('only a new dedicated PowerShell process is tracked; uncertain identities never force close',()=>{
  const ps=read('assets/MEL-Computer-Companion.ps1');
  const scope=ps.slice(ps.indexOf('function Start-CommandOwnedApp'),ps.indexOf('function Process-Command'));
  assert.match(scope,/\$app -ine "powershell"/);
  assert.match(scope,/\$before -contains \$p.Id/);
  assert.match(scope,/started_ticks/);
  assert.match(scope,/Assert-ActiveRemoteCommand/);
  assert.match(scope,/Close-AppGracefully/);
  assert.match(scope,/close_requested_unconfirmed/);
  assert.doesNotMatch(scope,/Stop-Process|\.Kill\(/);
});

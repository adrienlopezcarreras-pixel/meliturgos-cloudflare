import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateComputerUsePlan } from '../src/devices/computer-use.js';

function plan(handle) {
  return evaluateComputerUsePlan({
    session_id:'cleanup-session', device:{id:'pc',capabilities:['computer.use']},
    sandbox:{allowed_apps:['notepad']},
    steps:[{id:'close',action:'app.close',app:'notepad',window_handle:handle}],
    approvals:[{approved:true,session_id:'cleanup-session',step_id:'close',action:'app.close'}]
  });
}
test('legacy app.close requires exact window, rejects absent or invalid handles',()=>{
  for (const handle of ['', '0', '-1', '9223372036854775808']) {
    assert.equal(plan(handle).allowed,false);
    assert.equal(plan(handle).reason,'APP_CLOSE_EXACT_TARGET_REQUIRED');
  }
  assert.equal(plan('12345').allowed,true);
});
test('native close is targeted, graceful, rechecks permission, and preserves package parity',()=>{
  const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
  const source = read('assets/MEL-Computer-Companion.ps1');
  assert.equal(source,read('dist/MEL-Computer-Companion.ps1'));
  const close=source.slice(source.indexOf('function Close-AppGracefully'),source.indexOf('function Close-ForegroundFile'));
  assert.doesNotMatch(close,/Get-Process -Name|Stop-Process|\.Kill\(/);
  assert.match(close,/GetWindowThreadProcessId/);
  assert.match(close,/Assert-ActiveRemoteCommand/);
  assert.match(close,/APP_CLOSE_TARGET_CHANGED/);
  assert.match(close,/PostMessage\(\$hwnd,0x0010/);
  assert.match(close,/verification="unconfirmed"/);
});

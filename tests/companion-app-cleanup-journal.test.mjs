import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const ps=readFileSync(new URL('../assets/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
test('cleanup journal is scoped and refuses replay of ambiguous actions',()=>{
  const restore=ps.slice(ps.indexOf('function Restore-CommandAppCleanup'),ps.indexOf('function Remove-CompletedAppCleanupJournal'));
  assert.match(restore,/intent\.session_id -cne \$scope\.session_id/);
  assert.match(restore,/intent\.device_id -cne \$ComputerId/);
  assert.match(restore,/previous_close_unconfirmed/);
  assert.match(restore,/interrupted_launch_identity_unknown/);
  assert.doesNotMatch(restore,/Close-AppGracefully|Stop-Process/);
});
test('launch intent and close attempt are durable before effects',()=>{
  const launch=ps.slice(ps.indexOf('function Start-CommandOwnedApp'),ps.indexOf('function Complete-CommandAppCleanup'));
  assert.ok(launch.indexOf('($journal + ".intent")') < launch.indexOf('$p = Start-Process'));
  const close=ps.slice(ps.indexOf('function Complete-CommandAppCleanup'),ps.indexOf('function Process-Command'));
  assert.ok(close.indexOf('($entry.journal + ".attempt")') < close.indexOf('[void](Close-AppGracefully'));
  assert.match(ps,/CLEANUP_SESSION_MISMATCH/);
  assert.match(ps,/Restore-CommandAppCleanup \$script:CommandAppCleanup/);
});

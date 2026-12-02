import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CURRENT_COMPANION_ENGINE_VERSION } from '../src/devices/computer-companion-api.js';

test('system.exec drains both pipes into bounded buffers and contains the process tree', async () => {
  for (const file of ['../assets/MEL-Computer-Companion.ps1', '../dist/MEL-Computer-Companion.ps1']) {
    const ps = await readFile(new URL(file, import.meta.url), 'utf8');
    const start = ps.indexOf('function PcControl-SystemExec($payload,');
    const end = ps.indexOf('function Perform-PcControl', start);
    assert.ok(start > 0 && end > start, file + ': system.exec function must exist');
    const exec = ps.slice(start, end);
    assert.match(ps, /class MelPcBoundedReader/);
    assert.match(exec, /ReadAsync\(\$p\.StandardOutput,65536\)/);
    assert.match(exec, /ReadAsync\(\$p\.StandardError,32768\)/);
    assert.match(exec, /CreateKillOnClose/);
    assert.match(exec, /Assign\(\$job,\$p\.Handle\)/);
    assert.match(exec, /Terminate\(\$job,1\)/);
    assert.match(exec, /if \(\$p -and -not \$p\.HasExited\) \{ try \{ \$p\.Kill\(\); \[void\]\$p\.WaitForExit\(3000\) \} catch \{\} \}/);
    assert.match(exec, /Terminate\(\$job,0\)/);
    assert.ok(exec.indexOf('Terminate($job,0)') > exec.indexOf('$p.WaitForExit()'), 'detached descendants must be stopped after the parent exits');
    assert.match(exec, /Task\]::WaitAll\(/);
    assert.match(exec, /SYSTEM_EXEC_PIPE_DRAIN_TIMEOUT/);
    const finalChecks = exec.slice(exec.indexOf('$err = $errTask.GetAwaiter().GetResult()'), exec.indexOf('action="system.exec"'));
    assert.match(finalChecks, /Assert-LocalPowerShellOptIn[\s\S]*Assert-ActiveRemoteCommand \$commandId[\s\S]*Assert-LocalPowerShellOptIn/);
    assert.match(exec, /stdout_truncated/);
    assert.match(exec, /stderr_truncated/);
    assert.doesNotMatch(exec, /ReadToEndAsync/);
    assert.match(ps, new RegExp('\\$Version = "' + CURRENT_COMPANION_ENGINE_VERSION.replace(/\./g, '\\.') + '"'));
  }
});

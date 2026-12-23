import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';

const shell = process.argv[2];
if (!shell) throw new Error('PowerShell executable required');
let leaked = false;
let workerReceivedToken = false;
const destination = http.createServer((request, response) => {
  leaked = true;
  response.writeHead(200).end('{}');
});
const worker = http.createServer((request, response) => {
  workerReceivedToken = request.headers.authorization === 'Bearer synthetic-token';
  response.writeHead(302, { Location: `http://127.0.0.1:${destination.address().port}/stolen` }).end();
});
try {
  destination.listen(0, '127.0.0.1');
  await once(destination, 'listening');
  worker.listen(0, '127.0.0.1');
  await once(worker, 'listening');
  const script = `
$ErrorActionPreference = 'Stop'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($env:LAB_TEST_ENGINE, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'PARSE_FAILED' }
$fn = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-MelJson' }, $true)
if (-not $fn) { throw 'FUNCTION_MISSING' }
. ([scriptblock]::Create($fn.Extent.Text))
function Headers { return @{ Authorization = 'Bearer synthetic-token' } }
$Server = $env:LAB_TEST_SERVER
$script:CompanionContext = [pscustomobject]@{ IsLaboratory = $true; RequiredServer = $Server }
$rejected = $false
try { [void](Invoke-MelJson -Path '/api/computer/v1/commands') }
catch { $rejected = $true }
if (-not $rejected) { throw 'REDIRECT_NOT_REJECTED' }
exit 0
`;
  const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    env: { ...process.env, LAB_TEST_ENGINE: resolve('assets/MEL-Computer-Companion.ps1'), LAB_TEST_SERVER: `http://127.0.0.1:${worker.address().port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const timer = setTimeout(() => child.kill(), 15000);
  const [code] = await once(child, 'close');
  clearTimeout(timer);
  assert.equal(code, 0, output);
  assert.equal(workerReceivedToken, true, 'worker did not receive the synthetic token');
  assert.equal(leaked, false, 'redirect destination was contacted');
  console.log('COMPANION_LAB_REDIRECT_OK');
} finally {
  worker.close();
  destination.close();
}

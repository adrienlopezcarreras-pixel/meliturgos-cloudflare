import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';

const shell = process.argv[2];
if (!shell) throw new Error('PowerShell executable required');
let leaked = false;
const requests = [];
const token = 'a'.repeat(43);
const destination = http.createServer((request, response) => {
  leaked = true;
  response.writeHead(200).end('{}');
});
const worker = http.createServer(async (request, response) => {
  const buffers = [];
  for await (const chunk of request) buffers.push(chunk);
  requests.push({ url:request.url,method:request.method,authorization:request.headers.authorization,
    device:request.headers['x-mel-computer-id'],cookie:request.headers.cookie,body:Buffer.concat(buffers).toString('utf8') });
  if (requests.length === 1) return response.writeHead(200, {
    'Content-Type':'application/json; charset=utf-8','Set-Cookie':'ambient=must-not-be-sent'
  }).end('{"ok":true}');
  if (requests.length === 2) return response.writeHead(200,{'Content-Type':'application/json'}).end('{"ok":true}');
  if (requests.length === 3) return response.writeHead(302,{Location:`http://127.0.0.1:${destination.address().port}/stolen`}).end();
  if (requests.length === 4) return response.writeHead(200,{'Content-Type':'application/json'}).end('{"data":"'+'x'.repeat(2097152)+'"}');
  if (requests.length === 5) return response.writeHead(200,{'Content-Type':'application/json'}).end('[{"ok":true,"permitted":true}]');
  if (requests.length === 6) return response.writeHead(200,{'Content-Type':'application/json'}).end('{"ok":true,"permitted":true}');
  response.writeHead(500).end();
});
try {
  destination.listen(0, '127.0.0.1');
  await once(destination, 'listening');
  // The actual lab endpoint is fixed. An occupied port is a test failure,
  // never a reason to make the production allowlist caller-configurable.
  worker.listen(17693, '127.0.0.1');
  await once(worker, 'listening');
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($env:LAB_TEST_ENGINE, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'PARSE_FAILED' }
foreach ($name in @('Assert-CompanionLabRequest','Convert-CompanionLabResponse','Send-CompanionLabHttp','Invoke-MelJson')) {
  $fn = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
  if (-not $fn) { throw 'FUNCTION_MISSING' }
  . ([scriptblock]::Create($fn.Extent.Text))
}
function Headers { throw 'PRODUCTION_HEADERS_FORBIDDEN' }
$proxy = [System.Net.WebProxy]::new($env:LAB_TEST_PROXY, $false)
[System.Net.WebRequest]::DefaultWebProxy = $proxy
$Server = 'http://127.0.0.1:17693'
$script:CompanionContext = [pscustomobject]@{ IsLaboratory = $true; RequiredServer = $Server }
$ComputerId = 'max3-lab-fixture'; $Token = '${token}'
if ((Invoke-MelJson -Path '/api/computer/v1/commands').ok -ne $true) { throw 'GET_FAILED' }
if ((Invoke-MelJson -Path '/api/computer/v1/result' -Method POST -Body @{text='été'}).ok -ne $true) { throw 'POST_FAILED' }
$rejected = $false
try { [void](Invoke-MelJson -Path '/api/computer/v1/commands') }
catch { $rejected = $_.Exception.Message -ceq 'MAX3_LAB_WORKER_HTTP_STATUS_INVALID' }
if (-not $rejected) { throw 'REDIRECT_NOT_REJECTED' }
$rejected = $false
try { [void](Invoke-MelJson -Path '/api/computer/v1/commands') }
catch { $rejected = $_.Exception.Message -ceq 'MAX3_LAB_WORKER_TRANSPORT_FAILED' }
if (-not $rejected) { throw 'OVERSIZE_NOT_REJECTED' }
$rejected = $false
try { [void](Invoke-MelJson -Path '/api/computer/v1/control-state?command_id=test-command') }
catch { $rejected = $_.Exception.Message -ceq 'MAX3_LAB_WORKER_JSON_INVALID' }
if (-not $rejected) { throw 'ARRAY_AUTHORITY_NOT_REJECTED' }
$authority = Invoke-MelJson -Path '/api/computer/v1/control-state?command_id=test-command'
if ($authority.ok -isnot [bool] -or -not $authority.ok -or $authority.permitted -isnot [bool] -or -not $authority.permitted) { throw 'OBJECT_AUTHORITY_NOT_ACCEPTED' }
exit 0
`;
  const proxy = `http://127.0.0.1:${destination.address().port}`;
  const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    env: { ...process.env, LAB_TEST_ENGINE: resolve('assets/MEL-Computer-Companion.ps1'), LAB_TEST_PROXY:proxy,
      HTTP_PROXY:proxy, HTTPS_PROXY:proxy, ALL_PROXY:proxy, NO_PROXY:'' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const timer = setTimeout(() => child.kill(), 25000);
  const [code] = await once(child, 'close');
  clearTimeout(timer);
  assert.equal(code, 0, output);
  assert.equal(leaked, false, 'redirect or proxy destination was contacted');
  assert.equal(requests.length,6,'expected six local worker requests');
  for (const request of requests.slice(4)) {
    assert.equal(request.method,'GET');
    assert.equal(request.url,'/api/computer/v1/control-state?command_id=test-command');
    assert.equal(request.body,'');
  }
  for(const request of requests) {
    assert.equal(request.authorization,`Bearer ${token}`);
    assert.equal(request.device,'max3-lab-fixture');
    assert.equal(request.cookie,undefined);
  }
  assert.equal(requests[1].method,'POST');
  assert.equal(requests[1].url,'/api/computer/v1/result');
  assert.equal(JSON.parse(requests[1].body).text,'été');
  console.log('COMPANION_LAB_REDIRECT_OK');
} finally {
  worker.close();
  destination.close();
}

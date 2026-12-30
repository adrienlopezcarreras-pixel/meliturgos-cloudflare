import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import {makeLabCommandResponse} from '../../src/max3/lab-command-auth.js';

const shell = process.argv[2];
if (!shell) throw new Error('PowerShell executable required');
let leaked = false;
const requests = [];
const secret='e5'.repeat(32);
const binding={lab_id:'a1'.repeat(32),pairing_id:'b2'.repeat(16),device_id:'max3-lab-fixture',source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const destination = http.createServer((request, response) => {
  leaked = true;
  response.writeHead(200).end('{}');
});
const worker = http.createServer(async (request, response) => {
  try {
    const buffers = [];
    for await (const chunk of request) buffers.push(chunk);
    const raw=Buffer.concat(buffers);
    requests.push({url:request.url,method:request.method,authorization:request.headers.authorization,
      device:request.headers['x-mel-computer-id'],cookie:request.headers.cookie,body:raw.toString('utf8')});
    const n=requests.length;
    const envelope={method:request.method,path:request.url,nonce:request.headers['x-max3-lab-nonce'],
      issued_at:Number(request.headers['x-max3-lab-issued-at']),body_sha256:request.headers['x-max3-lab-body-sha256'],proof:request.headers['x-max3-lab-proof']};
    if(n===3)return response.writeHead(302,{Location:`http://127.0.0.1:${destination.address().port}/stolen`}).end();
    if(n===4)return response.writeHead(200,{'Content-Type':'application/json'}).end('{"data":"'+'x'.repeat(2097152)+'"}');
    if(n===7)return response.writeHead(200,{'Content-Type':'application/json'}).end('{"ok":true}');
    const body=Buffer.from(n===5?'[{"ok":true,"permitted":true}]':n===6?'{"ok":true,"permitted":true}':'{"ok":true}');
    const proof=await makeLabCommandResponse({binding,secret,request:envelope,requestBody:raw,status:200,body});
    response.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':body.length,
      'X-MAX3-Lab-Body-Sha256':proof.body_sha256,'X-MAX3-Lab-Proof':proof.proof,...(n===1?{'Set-Cookie':'ambient=must-not-be-sent'}:{})});
    response.end(n===8?Buffer.from('{"ok":null}'):body);
  }catch{response.writeHead(500).end();}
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
. $env:LAB_TEST_AUTH
. $env:LAB_TEST_HTTP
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
$ComputerId = 'max3-lab-fixture'; $Token = 'production-token-must-not-be-used'
$script:CompanionContext | Add-Member -NotePropertyName CommandBinding -NotePropertyValue @{lab_id=('a1'*32);pairing_id=('b2'*16);device_id=$ComputerId;source_sha=('c3'*20);key_id=('d4'*16)}
$script:CompanionContext | Add-Member -NotePropertyName CommandKey -NotePropertyValue ([byte[]]@(1..32 | ForEach-Object {229}))
if ((Invoke-MelJson -Path '/api/computer/v1/commands').ok -ne $true) { throw 'GET_FAILED' }
if ((Invoke-MelJson -Path '/api/computer/v1/result' -Method POST -Body @{text='été'}).ok -ne $true) { throw 'POST_FAILED' }
$rejected = $false
try { [void](Invoke-MelJson -Path '/api/computer/v1/commands') }
catch { $rejected = $_.Exception.Message -ceq 'MAX3_LAB_WORKER_TRANSPORT_FAILED' }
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
foreach ($case in @('unsigned','tampered')) {
  $rejected=$false
  try { [void](Invoke-MelJson -Path '/api/computer/v1/commands') }
  catch { $rejected=$_.Exception.Message -ceq 'MAX3_LAB_WORKER_TRANSPORT_FAILED' }
  if(-not $rejected){throw ('UNAUTHENTICATED_RESPONSE_ACCEPTED:'+ $case)}
}
exit 0
`;
  const proxy = `http://127.0.0.1:${destination.address().port}`;
  const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    env: { ...process.env, LAB_TEST_ENGINE: resolve('assets/MEL-Computer-Companion.ps1'), LAB_TEST_PROXY:proxy,
      LAB_TEST_AUTH:resolve('scripts/max3-lab-command-auth.ps1'),LAB_TEST_HTTP:resolve('scripts/max3-lab-command-http.ps1'),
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
  assert.equal(requests.length,8,'expected eight local worker requests');
  for (const request of requests.slice(4,6)) {
    assert.equal(request.method,'GET');
    assert.equal(request.url,'/api/computer/v1/control-state?command_id=test-command');
    assert.equal(request.body,'');
  }
  for(const request of requests) {
    assert.equal(request.authorization,undefined);
    assert.equal(request.device,undefined);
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

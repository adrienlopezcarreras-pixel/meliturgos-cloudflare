import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { makeLabCommandRequest,makeLabCommandResponse } from '../../src/max3/lab-command-auth.js';
const shell=process.argv[2];
if(!shell) throw Error('PowerShell executable required');
const binding={lab_id:'a1'.repeat(32),pairing_id:'b2'.repeat(16),device_id:'max3-lab-fixture',
  source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const secret='e5'.repeat(32),now=100_000,nonce='f6'.repeat(32);
const method='POST',path='/api/computer/v1/result',body=Buffer.from('{"text":"été"}','utf8');
const request=await makeLabCommandRequest({binding,secret,nonce,method,path,body,now});
const responseBody=Buffer.from('{"ok":true}','utf8');
const response=await makeLabCommandResponse({binding,secret,request,requestBody:body,status:200,body:responseBody,now});
const asTable=obj=>'@{'+Object.entries(obj).map(([k,v])=>k+'='+(typeof v==='string'?"'"+v+"'":v)).join(';')+'}';
const script=`
$ErrorActionPreference='Stop'
. $env:LAB_COMMAND_AUTH_PS
$binding=${asTable(binding)}
$key=[byte[]]@(1..32 | ForEach-Object { 229 })
$body=[Convert]::FromBase64String('${body.toString('base64')}')
$request=New-Max3LabCommandRequestProof $binding $key '${nonce}' '${method}' '${path}' $body ${now}
if ($request.proof -cne '${request.proof}' -or $request.body_sha256 -cne '${request.body_sha256}') {throw 'MAX3_COMMAND_CROSS_LANGUAGE_REQUEST_MISMATCH'}
$response=${asTable(response)}
$responseBytes=[Convert]::FromBase64String('${responseBody.toString('base64')}')
Assert-Max3LabCommandResponseProof $binding $key $request $body $response $responseBytes ${now} 200
$rejected=$false
try { Assert-Max3LabCommandResponseProof $binding $key $request $body $response ([byte[]]@(1)) ${now} 200 } catch { $rejected=$_.Exception.Message -ceq 'MAX3_LAB_COMMAND_RESPONSE_PROOF_INVALID' }
if (-not $rejected){throw 'MAX3_COMMAND_RESPONSE_TAMPER_ACCEPTED'}
$rejected=$false
try { Assert-Max3LabCommandResponseProof $binding $key $request $body $response $responseBytes (${now}+30001) 200 } catch { $rejected=$_.Exception.Message -ceq 'MAX3_LAB_COMMAND_REQUEST_INVALID' }
if (-not $rejected){throw 'MAX3_COMMAND_EXPIRED_RESPONSE_ACCEPTED'}
$rejected=$false
try { Assert-Max3LabCommandResponseProof $binding $key $request $body $response $responseBytes ${now} 201; throw 'MAX3_COMMAND_STATUS_TAMPER_ACCEPTED' } catch { if ($_.Exception.Message -cne 'MAX3_LAB_COMMAND_HTTP_CONTEXT_MISMATCH') {throw} }
$response.status=302
try { Assert-Max3LabCommandResponseProof $binding $key $request $body $response $responseBytes ${now} 200 } catch { $rejected=$_.Exception.Message -ceq 'MAX3_LAB_COMMAND_RESPONSE_INVALID' }
if (-not $rejected){throw 'MAX3_COMMAND_REDIRECT_ACCEPTED'}
Write-Output 'MAX3_LAB_COMMAND_AUTH_WINDOWS_OK'
`;
const child=spawnSync(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
  env:{...process.env,LAB_COMMAND_AUTH_PS:resolve('scripts/max3-lab-command-auth.ps1')},encoding:'utf8',timeout:20000});
assert.equal(child.status,0,child.stderr+'\n'+child.stdout);
assert.match(child.stdout,/MAX3_LAB_COMMAND_AUTH_WINDOWS_OK/);
console.log('MAX3_LAB_COMMAND_AUTH_WINDOWS_OK');

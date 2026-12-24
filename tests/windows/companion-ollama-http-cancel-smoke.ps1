$ErrorActionPreference='Stop'
Set-StrictMode -Version 2
Add-Type -AssemblyName System.Net.Http
$source=[IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1'))
$start=$source.IndexOf('function Invoke-OllamaWithCooperativeCancel(')
$end=$source.IndexOf('function Assert-SovereigntyAiPreflight(',$start)
if($start -lt 0 -or $end -le $start){throw 'CANCELLABLE_OLLAMA_FUNCTION_NOT_FOUND'}
# Evaluate only this HTTP helper in the test process. Do not start MEL,
# install a model, launch a real Ollama service or contact the Internet.
Invoke-Expression $source.Substring($start,$end-$start)
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
public sealed class MelMockOllama : IDisposable {
    private readonly TcpListener listener;
    private readonly Thread worker;
    private readonly int latency;
    public readonly int Port;
    public byte[] RequestBody;
    public string RequestHeaders;
    public MelMockOllama(int delayMs) : this(delayMs,0) {}
    public MelMockOllama(int delayMs,int port) {
        latency=delayMs;
        listener=new TcpListener(IPAddress.Loopback,port);
        listener.Start();
        Port=((IPEndPoint)listener.LocalEndpoint).Port;
        worker=new Thread(Serve);
        worker.IsBackground=true;
        worker.Start();
    }
    void Serve() {
        try {
            using(var socket=listener.AcceptTcpClient())
            using(var stream=socket.GetStream()) {
                socket.ReceiveTimeout=7000;
                int seen=0;
                var header=new MemoryStream();
                while(seen<4 && header.Length<16384) {
                    int b=stream.ReadByte();
                    if(b<0)return;
                    header.WriteByte((byte)b);
                    if ((seen==0 || seen==2) && b==13)seen++;
                    else if((seen==1||seen==3)&&b==10)seen++;
                    else seen=b==13?1:0;
                }
                var lines=Encoding.ASCII.GetString(header.ToArray()).Split(new string[]{"\r\n"},StringSplitOptions.None);
                RequestHeaders=Encoding.ASCII.GetString(header.ToArray());
                int remaining=0;
                foreach(var line in lines) {
                    if(line.StartsWith("Content-Length:",StringComparison.OrdinalIgnoreCase))
                       int.TryParse(line.Substring("Content-Length:".Length).Trim(),out remaining);
                }
                byte[] buffer=new byte[4096];
                var requestBody=new MemoryStream();
                while(remaining>0) {
                    int n=stream.Read(buffer,0,Math.Min(buffer.Length,remaining));
                    if(n<=0)return;requestBody.Write(buffer,0,n);remaining-=n;
                }
                RequestBody=requestBody.ToArray();
                Thread.Sleep(latency);
                byte[] body=Encoding.UTF8.GetBytes("{\"message\":{\"content\":\"MOCK_OK\"}}");
                var head=Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "+body.Length+"\r\nConnection: close\r\n\r\n");
                stream.Write(head,0,head.Length);
                stream.Write(body,0,body.Length);
                stream.Flush();
            }
        } catch (Exception) { }
    }
    public void Dispose(){
        try{listener.Stop();}catch{}
        try{if(worker.IsAlive)worker.Join(700);}catch{}
    }
}
'@
$script:Checks=0
$script:RevokeOnCheck=0
function Get-LocalComputeProfile {
  $script:Checks++
  if($script:RevokeOnCheck -gt 0 -and $script:Checks -ge $script:RevokeOnCheck){return 'off'}
  return 'light'
}
function Get-LocalGpuConsent {return $false}
function CallMock([int]$delay,[long]$deadline) {
  $server=[MelMockOllama]::new($delay)
  try {
    return Invoke-OllamaWithCooperativeCancel -uri ("http://127.0.0.1:"+$server.Port+"/api/chat") -json '{"model":"mock","stream":false}' -timeoutSec 6 -profile 'light' -gpuConsent $false -deadlineMs $deadline
  } finally {$server.Dispose()}
}
function ExpectCode([string]$code,[scriptblock]$action) {
  try { [void](& $action);throw 'EXPECTED_FAILURE_NOT_THROWN' }
  catch {if([string]$_.Exception.Message -ne $code){throw ("Expected "+$code+", got "+$_.Exception.Message)}}
}
$script:Checks=0
$script:RevokeOnCheck=0
$result=CallMock 25 ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+5000)
if($result.message.content -ne 'MOCK_OK'){throw 'VALID_LOOPBACK_ANSWER_LOST'}
$script:Checks=0
$script:RevokeOnCheck=2
ExpectCode 'SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED' {CallMock 1600 ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+5000)}
$script:Checks=0
$script:RevokeOnCheck=0
ExpectCode 'SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED' {CallMock 1800 ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+350)}
# Verify the actual transport cancels a claimed MAX2 command when its
# authority disappears. The authorization function is mocked, no server.
$script:AuthorityChecks=0
function Assert-ActiveRemoteCommand([string]$commandId) {
  if($commandId -cne 'fixture-max2'){throw 'UNEXPECTED_COMMAND_ID'}
  $script:AuthorityChecks++
  if($script:AuthorityChecks -ge 2){throw 'COMPUTER_REMOTE_COMMAND_REVOKED'}
}
$authorityServer=[MelMockOllama]::new(3800)
try {
  ExpectCode 'SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED' {
    Invoke-OllamaWithCooperativeCancel -uri ("http://127.0.0.1:"+$authorityServer.Port+"/api/chat") -json '{"model":"mock","stream":false}' -timeoutSec 6 -profile 'light' -gpuConsent $false -deadlineMs ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+5500) -commandId 'fixture-max2'
  }
  if($script:AuthorityChecks -lt 2){throw 'ACTIVE_OWNER_AUTHORITY_NOT_RECHECKED'}
} finally {$authorityServer.Dispose()}
# Inject synthetic CPU tick samples; never call a real model.
$script:CpuSampleIndex=0
$script:CpuSamples=@()
function Read-Max2CpuCounters {
  if($script:CpuSampleIndex -ge $script:CpuSamples.Count){throw 'SOVEREIGNTY_AI_LOCAL_CPU_SAMPLE_UNAVAILABLE'}
  $sample=$script:CpuSamples[$script:CpuSampleIndex]
  $script:CpuSampleIndex++
  return ,$sample
}
function CallCpuMock([int]$delay) {
  $server=[MelMockOllama]::new($delay)
  try {
    return Invoke-OllamaWithCooperativeCancel -uri ("http://127.0.0.1:"+$server.Port+"/api/chat") -json '{"model":"mock","stream":false}' -timeoutSec 6 -profile 'light' -gpuConsent $false -deadlineMs ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+5000) -guardLightCpu $true
  } finally {$server.Dispose()}
}
$script:CpuSampleIndex=0
$script:CpuSamples=@(,@(0L,0L,0L);,@(90L,100L,0L);,@(180L,200L,0L);,@(270L,300L,0L))
if((CallCpuMock 25).message.content -ne 'MOCK_OK'){throw 'LIGHT_CPU_VALID_ANSWER_LOST'}
$script:CpuSampleIndex=0
$script:CpuSamples=@(,@(0L,0L,0L);,@(75L,100L,0L);,@(150L,200L,0L);,@(225L,300L,0L))
if((CallCpuMock 25).message.content -ne 'MOCK_OK'){throw 'ORDINARY_PC_LOAD_WRONGLY_BLOCKED'}
$script:CpuSampleIndex=0
$script:CpuSamples=@(,@(0L,0L,0L);,@(30L,100L,0L))
ExpectCode 'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED' {CallCpuMock 25}
$script:CpuSampleIndex=0
$script:CpuSamples=@(,@(0L,0L,0L);,@(90L,100L,0L);,@(120L,200L,0L))
ExpectCode 'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED' {CallCpuMock 1600}
$script:CpuSampleIndex=0
$script:CpuSamples=@(,@(0L,0L,0L);,@(0L,0L,0L))
ExpectCode 'SOVEREIGNTY_AI_LOCAL_CPU_SAMPLE_UNAVAILABLE' {CallCpuMock 25}
$script:CpuSampleIndex=0
$script:CpuSamples=@(,@(0L,0L,0L);,@(90L,100L,0L);,@(120L,200L,0L))
ExpectCode 'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED' {CallCpuMock 25}
# The added preflight sample must not open a stale-authority POST window.
$script:AuthorityChecks=0
$script:CpuSampleIndex=0
$script:CpuSamples=@(,@(0L,0L,0L);,@(90L,100L,0L))
$preflightAuthorityServer=[MelMockOllama]::new(25)
try {
  ExpectCode 'SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED' {
    Invoke-OllamaWithCooperativeCancel -uri ("http://127.0.0.1:"+$preflightAuthorityServer.Port+"/api/chat") -json '{"model":"mock","stream":false}' -timeoutSec 6 -profile 'light' -gpuConsent $false -deadlineMs ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+5000) -commandId 'fixture-max2' -guardLightCpu $true
  }
  if($script:AuthorityChecks -ne 2){throw 'CPU_PREFLIGHT_AUTHORITY_NOT_RECHECKED'}
  if($null -ne $preflightAuthorityServer.RequestHeaders){throw 'CPU_PREFLIGHT_REVOKED_REQUEST_SENT'}
} finally {$preflightAuthorityServer.Dispose()}
# Also prove the exact-boundary CPU refusal sends no HTTP request.
$script:CpuSampleIndex=0
$script:CpuSamples=@(,@(0L,0L,0L);,@(30L,100L,0L))
$preflightCpuServer=[MelMockOllama]::new(25)
try {
  ExpectCode 'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED' {
    Invoke-OllamaWithCooperativeCancel -uri ("http://127.0.0.1:"+$preflightCpuServer.Port+"/api/chat") -json '{"model":"mock","stream":false}' -timeoutSec 6 -profile 'light' -gpuConsent $false -deadlineMs ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+5000) -guardLightCpu $true
  }
  if($null -ne $preflightCpuServer.RequestHeaders){throw 'CPU_PREFLIGHT_OVERLOAD_REQUEST_SENT'}
} finally {$preflightCpuServer.Dispose()}
Write-Output 'MAX2 observed CPU guard loopback tests PASS (synthetic only)'
Write-Output 'Ollama cancellable HTTP loopback tests PASS (synthetic only)'

# Exercise the actual shared POST helper under Windows PowerShell 5.1. No
# owner token, Internet call, real model or server-side mutation is involved.
$jsonStart=$source.IndexOf('function Invoke-MelJson {')
$jsonEnd=$source.IndexOf('function Active-Window',$jsonStart)
if($jsonStart -lt 0 -or $jsonEnd -le $jsonStart){throw 'MEL_JSON_HELPER_NOT_FOUND'}
Invoke-Expression $source.Substring($jsonStart,$jsonEnd-$jsonStart)
# Production execution context: the helper now branches on the laboratory flag.
$script:CompanionContext=[pscustomobject]@{IsLaboratory=$false;RequiredServer=''}
function Headers {return @{'X-MEL-Computer-ID'='synthetic-fixture'}}
$sample=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('SmUgc3VpcyBkw6lzb2zDqWUsIHByw6p0ZSDDoCB04oCZYWlkZXIg8J+Mng=='))
$jsonServer=[MelMockOllama]::new(10)
try {
 $Server='http://127.0.0.1:'+$jsonServer.Port
 $answer=Invoke-MelJson -Path '/synthetic-result' -Method POST -Body @{text=$sample}
 if($answer.message.content -ne 'MOCK_OK'){throw 'JSON_POST_RESPONSE_LOST'}
 $utf8=[Text.UTF8Encoding]::new($false,$true)
 $received=$utf8.GetString($jsonServer.RequestBody)|ConvertFrom-Json
 if($received.text -cne $sample){throw 'UNICODE_RESULT_CORRUPTED'}
 if($jsonServer.RequestHeaders -notmatch 'Content-Type: application/json; charset=utf-8'){throw 'UTF8_CONTENT_TYPE_MISSING'}
} finally {$jsonServer.Dispose()}
Write-Output 'MEL JSON POST preserves accents and emoji over real loopback HTTP'

# MAX2 v3 only. Exercise the real preflight and HTTP helper against loopback,
# without a server account, download, external connection or owner settings.
$preflightEnd=$source.IndexOf('function Perform-SovereigntyAi(',$end)
if($preflightEnd -le $end){throw 'MAX2_PREFLIGHT_NOT_FOUND'}
Invoke-Expression $source.Substring($end,$preflightEnd-$end)
function Assert-OllamaCloudDisabled {}
function Assert-ActiveRemoteCommand([string]$commandId) {
  if($commandId -cne 'fixture-max2'){throw 'UNEXPECTED_COMMAND_ID'}
}
function Get-LocalComputeProfile {
  $script:Reads++
  if($script:ChangeAt -and $script:Reads -ge $script:ChangeAt){return 'light'}
  return $script:SelectedSetting
}
function Invoke-PinnedTest([int]$idle,[int]$delay=25) {
  $script:CpuSampleIndex=0
  $script:Reads=0
  $script:CpuSamples=@(,@(0L,0L,0L);,@($idle,100L,0L);,@(($idle*2),200L,0L);,@(($idle*3),300L,0L))
  # Bind the sole strict endpoint before invoking the transport. If a
  # service already owns it, the fixture fails before making any request.
  $server=[MelMockOllama]::new($delay,11434)
  try {
    return Invoke-OllamaWithCooperativeCancel -uri ("http://127.0.0.1:"+$server.Port+"/api/chat") -json '{"model":"mock","stream":false}' -timeoutSec 6 -profile $script:SelectedSetting -gpuConsent $false -deadlineMs ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+5000) -guardLightCpu $true -strictLocal $true -commandId 'fixture-max2'
  } finally {
    $script:Posted=$null -ne $server.RequestHeaders
    $server.Dispose()
  }
}
$script:Reads=0
$script:ChangeAt=0
foreach($name in @('light','balanced','performance')){
  $script:SelectedSetting=$name
  $payload=[pscustomobject]@{required_compute_profile=$name;local_only=$true;model_digest=('a'*64);owner_inference_deadline_ms=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+5000}
  Assert-SovereigntyAiPreflight 'invoke' $payload $name
  if((Invoke-PinnedTest 21).message.content -ne 'MOCK_OK'){throw 'MAX2_LOAD_79_REFUSED'}
  ExpectCode 'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED' {Invoke-PinnedTest 20}
  if($script:Posted){throw 'MAX2_LOAD_80_REQUEST_SENT'}
  $payload.required_compute_profile=if($name -eq 'light'){'balanced'}else{'light'}
  ExpectCode 'LOCAL_COMPUTE_REQUIRED_LIGHT_PROFILE_UNAVAILABLE' {Assert-SovereigntyAiPreflight 'invoke' $payload $name}
  if($name -ne 'light'){
    $payload.required_compute_profile=$name
    $payload.local_only=$false
    ExpectCode 'LOCAL_COMPUTE_REQUIRED_LIGHT_PROFILE_UNAVAILABLE' {Assert-SovereigntyAiPreflight 'invoke' $payload $name}
    $payload.local_only=$true
    $payload.model_digest='bad'
    ExpectCode 'LOCAL_COMPUTE_REQUIRED_LIGHT_PROFILE_UNAVAILABLE' {Assert-SovereigntyAiPreflight 'invoke' $payload $name}
  }
}
$script:ChangeAt=2
ExpectCode 'SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED' {Invoke-PinnedTest 21}
if($script:Posted){throw 'MAX2_PROFILE_CHANGED_REQUEST_SENT'}
$script:ChangeAt=3
ExpectCode 'SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED' {Invoke-PinnedTest 21 1600}
Write-Output 'MAX2 v3 profiles and consent PASS (synthetic only)'

# Exercise the actual inference caller's catch block with a synthetic failure.
$tokens=$null
$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
if($errors.Count -ne 0){throw 'COMPANION_PARSE_FAILED'}
$handlers=@($ast.FindAll({param($n)
  $n -is [System.Management.Automation.Language.TryStatementAst] -and
    $n.Body.Extent.Text.Contains('$response = Invoke-OllamaWithCooperativeCancel')
},$true))
if($handlers.Count -ne 1){throw 'INFERENCE_CALLER_NOT_FOUND'}
$invokeCaller=[ScriptBlock]::Create($handlers[0].Extent.Text)
function Invoke-OllamaWithCooperativeCancel(
  [string]$uri,[string]$json,[int]$timeoutSec,[string]$profile,[bool]$gpuConsent,
  [long]$deadlineMs,[bool]$strictLocal=$false,[string]$commandId="",[bool]$guardLightCpu=$false
) { throw $script:MockInferenceFailure }
$state=[pscustomobject]@{endpoint='http://127.0.0.1:11434'}
$body='{}'
$timeout=1
$profile='light'
$gpuConsent=$false
$deadlineMs=0
$strictLocal=$true
$pinnedDigest=''
$commandId=''
$payload=[pscustomobject]@{}
$script:MockInferenceFailure='SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE'
ExpectCode $script:MockInferenceFailure { & $invokeCaller }
$script:MockInferenceFailure='SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED'
ExpectCode $script:MockInferenceFailure { & $invokeCaller }
$script:MockInferenceFailure='SYNTHETIC_OTHER_ERROR'
ExpectCode 'SOVEREIGNTY_AI_LOCAL_INVOKE_FAILED' { & $invokeCaller }

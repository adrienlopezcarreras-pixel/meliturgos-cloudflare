import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const a=await readFile(new URL('../../assets/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
const b=await readFile(new URL('../../dist/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
const start=a.indexOf('function Get-SovereigntyLocalAiState {');
const end=a.indexOf('function Get-LocalComputeProfile',start);
const state=a.slice(start,end);
test('source/distributed PowerShell are identical; inference passes NoBootstrap explicitly',()=>{
 assert.equal(a,b);
 assert.match(a,/\$state = Get-SovereigntyLocalAiState -NoBootstrap:\(\$operation -eq "invoke"\) -Profile \$profile/);
 assert.match(state,/param\(\[switch\]\$NoBootstrap,\[string\]\$Profile="light",\[switch\]\$RequireLocalOnly,\s*\[string\]\$PinnedModel="",\[string\]\$PinnedDigest="",\[switch\]\$AfterInference\)/);
});
test('all installation paths are behind non-inference only guards',()=>{
 const paths=state.split('Start-SovereigntyAiBootstrap');
 assert.equal(paths.length,4);
 assert.match(state,/if \(\$null -eq \$tags\) \{\s*#.*\r?\n\s*if \(\$NoBootstrap\) \{ throw "SOVEREIGNTY_AI_LOCAL_ENGINE_UNAVAILABLE" \}/);
 assert.match(state,/if \(\$models.Count -lt 1\) \{\s*if \(\$NoBootstrap\) \{ throw "SOVEREIGNTY_AI_LOCAL_MODEL_MISSING" \}/);
 assert.match(state,/\} elseif \(-not \[string\]::IsNullOrWhiteSpace\(\$requested\)\) \{/);
 assert.match(state,/if \(\$NoBootstrap\) \{/);
});
test('inference refuses absent, unknown-size or oversized models without download',()=>{
 assert.match(state,/SOVEREIGNTY_AI_LOCAL_MODEL_OVER_BUDGET_OR_NOT_INSTALLED/);
 assert.match(state,/\$limitMb = switch \(\$Profile\)/);
 assert.match(state,/\$size -gt 0 -and \$size -le \$maxBytes/);
 assert.match(state,/Sort-Object -Property \@\{Expression=\{\[long\]\$_.size\}\}/);
 assert.match(state,/Get-CimInstance Win32_OperatingSystem/);
 assert.match(state,/SOVEREIGNTY_AI_LOCAL_RAM_UNVERIFIED/);
 assert.match(state,/SOVEREIGNTY_AI_LOCAL_INSUFFICIENT_RAM/);
});

test('strict local invocation requires running-server cloud disabled proof and refuses redirects',()=>{
 assert.match(a,/function Assert-OllamaCloudDisabled/);
 assert.match(a,/http:\/\/127\.0\.0\.1:11434\/api\/status/);
 assert.match(a,/\$status\.cloud\.disabled -isnot \[bool\]/);
 assert.match(a,/\$handler\.AllowAutoRedirect = \$false/);
 assert.match(a,/\$handler\.UseProxy = \$false/);
 assert.match(a,/if \(\$strictLocal\) \{ Assert-OllamaCloudDisabled \}/);
 assert.match(a,/ollama_cloud_disabled=\$strictLocal/);
});

test('pinned model commands require strict local metadata and reject incomplete or changed manifests',()=>{
 assert.match(a,/function Get-StrictLocalOllamaJson/);
 assert.match(a,/local_only_model_digest_contract = 'v1'/);
 assert.match(a,/SOVEREIGNTY_AI_PINNED_MODEL_MISMATCH/);
 assert.match(a,/SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE/);
 assert.match(a,/\$after = Get-SovereigntyLocalAiState -NoBootstrap -Profile \$profile -RequireLocalOnly -PinnedModel \$pinnedModel -PinnedDigest \$pinnedDigest/);
 assert.match(a,/\$result\.model_digest = \$pinnedDigest/);
});

test('only the completed pinned response uses the post-inference reserve',()=>{
 const calls=a.split(/\r?\n/).filter(line=>line.includes('Get-SovereigntyLocalAiState -NoBootstrap'));
 assert.equal(calls.length,2);
 assert.doesNotMatch(calls[0],/-AfterInference/);
 assert.match(calls[1],/\$after = .* -AfterInference$/);
 assert.ok(a.indexOf('SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE')<a.indexOf(calls[1]));
 assert.match(state,/if \(\$AfterInference -and -not \$pinned\)/);
 assert.match(state,/\$needMb = 1024\.0\s+if \(-not \$AfterInference\) \{ \$needMb \+= \[double\]\$eligible\[0\]\.size \/ \(1024\.0\*1024\.0\) \}/);
});

test('Windows RAM boundaries before and after generation', {skip:process.platform!=='win32'}, async()=>{
 const {execFileSync}=await import('node:child_process');
 const command=state+'\n'+String.raw`$ErrorActionPreference='Stop'
function Get-StrictLocalOllamaJson { param($Route)
  if($Route -ne 'tags'){throw 'unexpected endpoint'}
  return @{models=@([pscustomobject]@{name='test-model';digest=$digest;size=6248MB})}
}
function Get-CimInstance { param($ClassName,$ErrorAction)
  if($ClassName -ne 'Win32_OperatingSystem'){throw 'unexpected class'}
  if($free -lt 0){throw 'unavailable'}
  return @{FreePhysicalMemory=($free * 1024.0)}
}
function Assert-Budget([double]$free,[bool]$after,[string]$expected,[string]$digest=('a'*64)){
  $result='OK'
  try {
    $params=@{NoBootstrap=$true;Profile='performance';RequireLocalOnly=$true;PinnedModel='test-model';PinnedDigest=('a'*64)}
    if($after){$params.AfterInference=$true}
    $state=Get-SovereigntyLocalAiState @params
    if($state.model_digest -cne ('a'*64)){throw 'digest'}
  } catch {$result=$_.Exception.Message}
  if($result -cne $expected){throw "free=$free post=$after expected=$expected actual=$result"}
  "PASS free=$free post=$after result=$result"
}
$low='SOVEREIGNTY_AI_LOCAL_INSUFFICIENT_RAM'
Assert-Budget 7271 $false $low
Assert-Budget 7272 $false 'OK'
Assert-Budget 10013 $false 'OK'
Assert-Budget 3500 $true 'OK'
Assert-Budget 1024 $true 'OK'
Assert-Budget 1023 $true $low
Assert-Budget -1 $true 'SOVEREIGNTY_AI_LOCAL_RAM_UNVERIFIED'
Assert-Budget 3500 $true 'SOVEREIGNTY_AI_PINNED_MODEL_MISMATCH' ('b'*64)
Assert-Budget 3500 $false $low
`;
 const output=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{
   env:{...process.env,MEL_LOCAL_AI_MODEL:''},encoding:'utf8',timeout:20000
 });
 assert.equal((output.match(/^PASS /gm)||[]).length,9);
});

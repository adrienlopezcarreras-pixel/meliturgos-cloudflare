# Windows-only isolated UI contract test. No native WebView bridge, no real actions.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$HtmlPath,
    [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha256,
    [Parameter(Mandatory=$true)][string]$OutputDirectory,
    [string]$EdgePath = (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe')
)
$ErrorActionPreference = 'Stop'
$HtmlPath = (Resolve-Path -LiteralPath $HtmlPath).Path
$hash = (Get-FileHash -LiteralPath $HtmlPath -Algorithm SHA256).Hash
if ($hash -ne $ExpectedSha256) { throw 'UI digest mismatch' }
if (Test-Path -LiteralPath $OutputDirectory) { throw 'Refusing to overwrite review directory' }
if (-not (Test-Path -LiteralPath $EdgePath -PathType Leaf)) { throw 'Edge browser unavailable' }
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
$html = [IO.File]::ReadAllText($HtmlPath)
$prefix = @'
<script>
window.__reviewMessages=[];window.__reviewListeners=[];
Object.defineProperty(window.chrome,'webview',{value:{
 addEventListener:(type,fn)=>{if(type==='message')window.__reviewListeners.push(fn)},
 postMessage:m=>window.__reviewMessages.push(m)
}});
window.__reviewReply=(m,result)=>window.__reviewListeners.forEach(fn=>fn({data:{kind:m.op,seq:m.seq,...result}}));
</script>
'@
$suffix = @'
<script>
(async()=>{
 const results={};
 const flush=()=>new Promise(r=>setTimeout(r,0));
 const requests=()=>window.__reviewMessages.filter(m=>m.op==='advice608');
 const ask=document.querySelector('#ask608'),field=document.querySelector('#mel608 textarea'),answer=document.querySelector('#answer608'),cancel=document.querySelector('#cancel608');
 try {
  if(!ask||!field||!answer||!cancel)throw Error('Missing local controls');
  results.noWarmup=requests().length===0;
  ask.click();await flush();
  results.emptyRequestBlocked=requests().length===0&&answer.textContent.includes('demande pour MiMo');
  field.value='VIA_UI_REVIEW_PROBE';field.dispatchEvent(new Event('input',{bubbles:true}));ask.click();await flush();
  const first=requests()[0];
  results.directRequest=!!first&&first.task==='direct'&&first.prompt.includes('VIA_UI_REVIEW_PROBE')&&requests().length===1;
  results.busyState=ask.disabled&&!cancel.hidden;
  window.__reviewReply(first,{result:'VIA_UI_RESPONSE',model:'mimo-v2.6:9b-q4_K_M'});await flush();
  results.answerRendered=answer.textContent.includes('VIA_UI_RESPONSE')&&answer.textContent.includes('mimo-v2.6:9b-q4_K_M')&&!ask.disabled;
  field.value='VIA_UI_ERROR';field.dispatchEvent(new Event('input',{bubbles:true}));ask.click();await flush();
  window.__reviewReply(requests()[1],{error:'MiMo local est absent'});await flush();
  results.errorRendered=answer.textContent.includes('MiMo local est absent')&&!ask.disabled;
  field.value='VIA_UI_CANCEL';field.dispatchEvent(new Event('input',{bubbles:true}));ask.click();await flush();
  const third=requests()[2];cancel.click();window.__reviewReply(third,{result:'STALE_MUST_NOT_APPEAR',model:'mimo-v2.6:9b-q4_K_M'});await flush();
  results.cancelNoStale=!answer.textContent.includes('STALE_MUST_NOT_APPEAR');
  results.cancelMessage=answer.textContent.includes('Demande retir');
  results.cancelAskEnabled=!ask.disabled;
  results.cancelButtonHidden=cancel.hidden;
  results.noNativeEffects=window.__reviewMessages.every(m=>['status','vaultGet','draftList','advice608'].includes(m.op));
 }catch(e){results.error=String(e)}
 const output=document.createElement('pre');output.id='via-review-result';output.textContent=JSON.stringify(results);document.body.append(output);
})();
</script>
'@
$pos=$html.IndexOf('<script>')
if ($pos -lt 0) { throw 'Missing original script' }
$test=$html.Insert($pos,$prefix)
$end=$test.LastIndexOf('</html>')
if ($end -lt 0) { throw 'Missing HTML end' }
$test=$test.Insert($end,$suffix)
New-Item -ItemType Directory -Path $OutputDirectory | Out-Null
$h=Join-Path $OutputDirectory 'harness.html'
$out=Join-Path $OutputDirectory 'dom.txt'
$err=Join-Path $OutputDirectory 'browser.log'
$profile=Join-Path $OutputDirectory 'profile'
[IO.File]::WriteAllText($h,$test,(New-Object Text.UTF8Encoding($false)))
$uri=([Uri]$h).AbsoluteUri
$browserArgs=@('--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking',('--user-data-dir="'+$profile+'"'),'--dump-dom','--virtual-time-budget=5000',$uri)
$proc=Start-Process -FilePath $EdgePath -ArgumentList $browserArgs -RedirectStandardOutput $out -RedirectStandardError $err -PassThru -Wait
$dom=[IO.File]::ReadAllText($out)
$m=[regex]::Match($dom,'<pre id="via-review-result">(.*?)</pre>',[Text.RegularExpressions.RegexOptions]::Singleline)
if (!$m.Success) { throw ('Harness result missing; browser exit '+$proc.ExitCode) }
$data=([Net.WebUtility]::HtmlDecode($m.Groups[1].Value))|ConvertFrom-Json
$expected=@('noWarmup','emptyRequestBlocked','directRequest','busyState','answerRendered','errorRendered','cancelNoStale','cancelMessage','cancelAskEnabled','cancelButtonHidden','noNativeEffects')
$result=[pscustomobject]@{
 BrowserExit=$proc.ExitCode
 UiResourceSHA256=$hash
 SimulatedBridge=$true
 Results=$data
 NativeActionsExecuted=$false
}
$result|ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $OutputDirectory 'receipt.json') -Encoding UTF8
$result|ConvertTo-Json -Depth 4 -Compress
if ($proc.ExitCode -ne 0 -or @($data.PSObject.Properties).Count -ne $expected.Count -or @($expected|Where-Object {$data.$_ -ne $true}).Count -gt 0) { throw 'UI contract tests failed' }

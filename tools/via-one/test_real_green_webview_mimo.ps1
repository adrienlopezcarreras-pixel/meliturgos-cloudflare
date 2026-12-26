# Windows-only isolated real WebView2 -> native MiMo smoke test for VIA 6.0.13.
# This starts a separate test form, not Main(), and does not install or activate Companion.
# The pinned artifact and embedded resource hashes are intentionally version-specific.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$CandidatePath,
    [Parameter(Mandatory=$true)][string]$OutputDirectory,
    [ValidatePattern('^[0-9a-fA-F]{64})
$ErrorActionPreference='Stop'
$p=(Resolve-Path -LiteralPath $CandidatePath).Path
$sig=Get-AuthenticodeSignature -LiteralPath $p
if((Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash -ne $ExpectedSha -or $sig.Status -ne 'Valid' -or $sig.SignerCertificate.Thumbprint -ne '65137AB5DD46893F01B4995DA97B0443AB442849'){throw 'Signed candidate mismatch'}
if([Threading.Thread]::CurrentThread.GetApartmentState() -ne 'STA'){throw 'Run in a dedicated Windows PowerShell STA process'}
$test=[IO.Path]::GetFullPath($OutputDirectory)
if(Test-Path -LiteralPath $test){throw 'Review folder exists; refusing overwrite'}
$web=Join-Path $test 'web';$lib=Join-Path $test 'lib';$data=Join-Path $test 'webview-profile'
New-Item -ItemType Directory -Path $web,$lib | Out-Null
$a=[Reflection.Assembly]::ReflectionOnlyLoadFrom($p)
$files=@(
@('via.VIA-ONE.html',(Join-Path $web 'index.html'),'B57967F5B599E56EBFD359984B7F344EDCB6159DD039040242A1107B89315D53'),
@('via.Microsoft.Web.WebView2.Core.dll',(Join-Path $lib 'Microsoft.Web.WebView2.Core.dll'),'88A3B62F45225A811CDB85DF6DFD95C2BFF9A0E43E3B04F813B125EACA56CC9F'),
@('via.Microsoft.Web.WebView2.WinForms.dll',(Join-Path $lib 'Microsoft.Web.WebView2.WinForms.dll'),'29FC954C3FDE1749817D158F3DD5EBE9EFD3B3CE9708D86092FB1E9F023A1CB0'),
@('via.WebView2Loader.dll',(Join-Path $lib 'WebView2Loader.dll'),'462B36FD1BE6CA9F7563466A89E57C41EF4A4DEF3E0A84FA885D203AEA4A3AAF'))
foreach($f in $files){$s=$a.GetManifestResourceStream($f[0]);$o=[IO.File]::Open($f[1],[IO.FileMode]::CreateNew);try{$s.CopyTo($o)}finally{$o.Dispose();$s.Dispose()};if((Get-FileHash -LiteralPath $f[1] -Algorithm SHA256).Hash -ne $f[2]){throw 'Embedded resource mismatch'}}
$code=@'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Reflection;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

public static class ViaReviewBridge6013 {
 public static string Run(string exe,string webRoot,string dataRoot){
  var json=new JavaScriptSerializer();
  var result=new Dictionary<string,object>();
  var asm=Assembly.LoadFile(exe);
  var type=asm.GetType("Local603",true);
  var flags=BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic;
  var pick=type.GetMethod("Fast609",flags);
  var ask=type.GetMethod("Ask",flags);
  var selected=(string)pick.Invoke(null,new object[]{false});
  if(selected!="mimo-v2.6:9b-q4_K_M")throw new InvalidOperationException("Unexpected model");
  result["Model"]=selected;
  result["NativeRequests"]=0;
  result["NativeEffects"]=0;
  var received=false;var answered=false;var pollBusy=false;var requestSent=false;
  var requestCount=0;var unexpected=0;
  var origin="https://via-one-review.invalid/index.html";
  var marker="VIA_GREEN_WEBVIEW_MIMO_6013";
  var form=new Form{Text="VIA - isolated WebView2 review",Width=1280,Height=900,ShowInTaskbar=false,StartPosition=FormStartPosition.CenterScreen};
  var view=new WebView2{Dock=DockStyle.Fill};
  form.Controls.Add(view);
  var clock=Stopwatch.StartNew();
  var timer=new System.Windows.Forms.Timer{Interval=250};
  Action<string> fail=(error)=>{result["Error"]=error;timer.Stop();form.Close();};
  form.Shown+=async (sender,args)=>{
   try{
    var env=await CoreWebView2Environment.CreateAsync(null,dataRoot);
    await view.EnsureCoreWebView2Async(env);
    var core=view.CoreWebView2;
    core.Settings.AreDevToolsEnabled=false;
    core.Settings.AreDefaultContextMenusEnabled=false;
    core.SetVirtualHostNameToFolderMapping("via-one-review.invalid",webRoot,CoreWebView2HostResourceAccessKind.DenyCors);
    core.NavigationStarting+=(s,e)=>{if(!String.Equals(e.Uri,origin,StringComparison.Ordinal))e.Cancel=true;};
    core.NewWindowRequested+=(s,e)=>{e.Handled=true;};
    core.PermissionRequested+=(s,e)=>{e.State=CoreWebView2PermissionState.Deny;};
    core.WebMessageReceived+=async(s,e)=>{
     try{
      if(!String.Equals(e.Source,origin,StringComparison.Ordinal)){unexpected++;return;}
      var m=json.Deserialize<Dictionary<string,object>>(e.WebMessageAsJson);
      object op; if(!m.TryGetValue("op",out op)){unexpected++;return;}
      var operation=op as string;
      if(operation=="status"||operation=="vaultGet"||operation=="draftList")return;
      if(operation!="advice608"){unexpected++;return;}
      requestCount++;result["NativeRequests"]=requestCount;
      object task, prompt, seq;
      if(requestCount!=1||!m.TryGetValue("task",out task)||!Equals(task,"direct")||!m.TryGetValue("prompt",out prompt)||!m.TryGetValue("seq",out seq)||!(prompt is string)||!((string)prompt).Contains(marker)){fail("Unexpected bridge call");return;}
      received=true;result["SyntheticPrompt"]=(string)prompt;
      var sw=Stopwatch.StartNew();
      string answer;try{answer=await Task.Run(()=> (string)ask.Invoke(null,new object[]{selected,(string)prompt}));}catch(Exception ex){result["NativeErrorType"]=ex.GetBaseException().GetType().FullName;result["NativeStack"]=ex.GetBaseException().StackTrace;throw;}
      sw.Stop();result["NativeAnswer"]=answer;result["NativeSeconds"]=Math.Round(sw.Elapsed.TotalSeconds,2);
      if(!String.Equals(answer.Trim(),marker,StringComparison.Ordinal)){fail("Native answer mismatch");return;}
      answered=true;
      core.PostWebMessageAsJson(json.Serialize(new {kind="advice608",seq=seq,result=answer,model=selected}));
     }catch(Exception ex){fail(ex.GetBaseException().Message);}
    };
    core.NavigationCompleted+=async(s,e)=>{
     try{
      if(!e.IsSuccess){fail("Navigation failed");return;}
      if(requestSent)return;requestSent=true;
      var raw=await core.ExecuteScriptAsync("(()=>{const a=document.querySelector('#ask608'),f=document.querySelector('#mel608 textarea');const shortcut=[...document.querySelectorAll('.via612-card')].find(x=>x.querySelector('strong')?.textContent.startsWith('Parler'));if(!a||!f||!shortcut)return false;shortcut.click();if(document.activeElement!==f)return false;f.value='Reponds uniquement par le texte VIA_GREEN_WEBVIEW_MIMO_6013, sans explication ni balise.';f.dispatchEvent(new Event('input',{bubbles:true}));a.click();return true})()");
      if(raw!="true"){fail("Green MEL shortcut missing or did not focus the field");return;}result["GreenShortcutFocused"]=true;
     }catch(Exception ex){fail(ex.GetBaseException().Message);}
    };
    core.Navigate(origin);
   }catch(Exception ex){fail(ex.GetBaseException().Message);}
  };
  timer.Tick+=async(s,e)=>{
   if(clock.Elapsed.TotalSeconds>75){fail("WebView review timed out");return;}
   if(pollBusy||!answered||view.CoreWebView2==null)return;
   pollBusy=true;
   try{
    var raw=await view.CoreWebView2.ExecuteScriptAsync("(()=>{const a=document.querySelector('#answer608'),b=document.querySelector('#ask608');return {text:a?a.textContent:'',enabled:!!b&&!b.disabled}})()");
    var state=json.Deserialize<Dictionary<string,object>>(raw);
    if(state!=null&&state.ContainsKey("text")&&((string)state["text"]).Contains(marker)&&((string)state["text"]).Contains(selected)&&Equals(state["enabled"],true)){
     result["UiAnswer"]=state["text"];result["UiEnabled"]=true;result["RealWebViewMessage"]=received;
     result["UnexpectedMessages"]=unexpected;result["Pass"]=requestCount==1&&unexpected==0&&result.ContainsKey("GreenShortcutFocused");
     timer.Stop();form.Close();
    }
   }catch(Exception ex){fail(ex.GetBaseException().Message);}finally{pollBusy=false;}
  };
  timer.Start();Application.Run(form);timer.Dispose();view.Dispose();form.Dispose();
  if(!result.ContainsKey("Pass"))result["Pass"]=false;
  return json.Serialize(result);
 }
}

'@
[IO.File]::WriteAllText((Join-Path $test 'ViaReviewBridge6013.cs'),$code,(New-Object Text.UTF8Encoding($false)))
$core=Join-Path $lib 'Microsoft.Web.WebView2.Core.dll';$winforms=Join-Path $lib 'Microsoft.Web.WebView2.WinForms.dll'
[void][Reflection.Assembly]::LoadFrom($core);[void][Reflection.Assembly]::LoadFrom($winforms)
$oldPath=$env:PATH
try {
 $env:PATH=$lib+';'+$oldPath
 Add-Type -TypeDefinition $code -ReferencedAssemblies @('System.dll','System.Core.dll','System.Windows.Forms.dll','System.Drawing.dll','System.Web.Extensions.dll',$core,$winforms) -Language CSharp
 $before=@(Get-Process|Where-Object {$_.ProcessName -like 'VIA*'}|Select-Object -ExpandProperty Id|Sort-Object)
 $result=[ViaReviewBridge6013]::Run($p,$web,$data)|ConvertFrom-Json
 $after=@(Get-Process|Where-Object {$_.ProcessName -like 'VIA*'}|Select-Object -ExpandProperty Id|Sort-Object)
}finally{$env:PATH=$oldPath}
$receipt=[pscustomobject]@{CandidateSHA256=(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash;HtmlSHA256=(Get-FileHash -LiteralPath (Join-Path $web 'index.html') -Algorithm SHA256).Hash;ExistingViaProcessesUnchanged=(@(Compare-Object $before $after).Count -eq 0);MainLaunched=$false;Installed=$false;Result=$result}
$receipt|ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $test 'receipt.json') -Encoding UTF8
$receipt|ConvertTo-Json -Depth 6 -Compress
if(-not $result.Pass -or -not $receipt.ExistingViaProcessesUnchanged){throw 'Real WebView review failed'}
)][string]$ExpectedSha='3BACF89CCF933B408674332EB44BB07B42FDF7A2AB1E5E0D0989B5DCB5C4ED10'
)
$ErrorActionPreference='Stop'
$p=(Resolve-Path -LiteralPath $CandidatePath).Path
$sig=Get-AuthenticodeSignature -LiteralPath $p
if((Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash -ne '3BACF89CCF933B408674332EB44BB07B42FDF7A2AB1E5E0D0989B5DCB5C4ED10' -or $sig.Status -ne 'Valid' -or $sig.SignerCertificate.Thumbprint -ne '65137AB5DD46893F01B4995DA97B0443AB442849'){throw 'Signed candidate mismatch'}
if([Threading.Thread]::CurrentThread.GetApartmentState() -ne 'STA'){throw 'Run in a dedicated Windows PowerShell STA process'}
$test=[IO.Path]::GetFullPath($OutputDirectory)
if(Test-Path -LiteralPath $test){throw 'Review folder exists; refusing overwrite'}
$web=Join-Path $test 'web';$lib=Join-Path $test 'lib';$data=Join-Path $test 'webview-profile'
New-Item -ItemType Directory -Path $web,$lib | Out-Null
$a=[Reflection.Assembly]::ReflectionOnlyLoadFrom($p)
$files=@(
@('via.VIA-ONE.html',(Join-Path $web 'index.html'),'B57967F5B599E56EBFD359984B7F344EDCB6159DD039040242A1107B89315D53'),
@('via.Microsoft.Web.WebView2.Core.dll',(Join-Path $lib 'Microsoft.Web.WebView2.Core.dll'),'88A3B62F45225A811CDB85DF6DFD95C2BFF9A0E43E3B04F813B125EACA56CC9F'),
@('via.Microsoft.Web.WebView2.WinForms.dll',(Join-Path $lib 'Microsoft.Web.WebView2.WinForms.dll'),'29FC954C3FDE1749817D158F3DD5EBE9EFD3B3CE9708D86092FB1E9F023A1CB0'),
@('via.WebView2Loader.dll',(Join-Path $lib 'WebView2Loader.dll'),'462B36FD1BE6CA9F7563466A89E57C41EF4A4DEF3E0A84FA885D203AEA4A3AAF'))
foreach($f in $files){$s=$a.GetManifestResourceStream($f[0]);$o=[IO.File]::Open($f[1],[IO.FileMode]::CreateNew);try{$s.CopyTo($o)}finally{$o.Dispose();$s.Dispose()};if((Get-FileHash -LiteralPath $f[1] -Algorithm SHA256).Hash -ne $f[2]){throw 'Embedded resource mismatch'}}
$code=@'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Reflection;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

public static class ViaReviewBridge6013 {
 public static string Run(string exe,string webRoot,string dataRoot){
  var json=new JavaScriptSerializer();
  var result=new Dictionary<string,object>();
  var asm=Assembly.LoadFile(exe);
  var type=asm.GetType("Local603",true);
  var flags=BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic;
  var pick=type.GetMethod("Fast609",flags);
  var ask=type.GetMethod("Ask",flags);
  var selected=(string)pick.Invoke(null,new object[]{true});
  if(selected!="mimo-v2.6:9b-q4_K_M")throw new InvalidOperationException("Unexpected model");
  result["Model"]=selected;
  result["NativeRequests"]=0;
  result["NativeEffects"]=0;
  var received=false;var answered=false;var pollBusy=false;var requestSent=false;
  var requestCount=0;var unexpected=0;
  var origin="https://via-one-review.invalid/index.html";
  var marker="VIA_GREEN_WEBVIEW_MIMO_6013";
  var form=new Form{Text="VIA - isolated WebView2 review",Width=1280,Height=900,ShowInTaskbar=false,StartPosition=FormStartPosition.CenterScreen};
  var view=new WebView2{Dock=DockStyle.Fill};
  form.Controls.Add(view);
  var clock=Stopwatch.StartNew();
  var timer=new System.Windows.Forms.Timer{Interval=250};
  Action<string> fail=(error)=>{result["Error"]=error;timer.Stop();form.Close();};
  form.Shown+=async (sender,args)=>{
   try{
    var env=await CoreWebView2Environment.CreateAsync(null,dataRoot);
    await view.EnsureCoreWebView2Async(env);
    var core=view.CoreWebView2;
    core.Settings.AreDevToolsEnabled=false;
    core.Settings.AreDefaultContextMenusEnabled=false;
    core.SetVirtualHostNameToFolderMapping("via-one-review.invalid",webRoot,CoreWebView2HostResourceAccessKind.DenyCors);
    core.NavigationStarting+=(s,e)=>{if(!String.Equals(e.Uri,origin,StringComparison.Ordinal))e.Cancel=true;};
    core.NewWindowRequested+=(s,e)=>{e.Handled=true;};
    core.PermissionRequested+=(s,e)=>{e.State=CoreWebView2PermissionState.Deny;};
    core.WebMessageReceived+=async(s,e)=>{
     try{
      if(!String.Equals(e.Source,origin,StringComparison.Ordinal)){unexpected++;return;}
      var m=json.Deserialize<Dictionary<string,object>>(e.WebMessageAsJson);
      object op; if(!m.TryGetValue("op",out op)){unexpected++;return;}
      var operation=op as string;
      if(operation=="status"||operation=="vaultGet"||operation=="draftList")return;
      if(operation!="advice608"){unexpected++;return;}
      requestCount++;result["NativeRequests"]=requestCount;
      object task, prompt, seq;
      if(requestCount!=1||!m.TryGetValue("task",out task)||!Equals(task,"direct")||!m.TryGetValue("prompt",out prompt)||!m.TryGetValue("seq",out seq)||!(prompt is string)||!((string)prompt).Contains(marker)){fail("Unexpected bridge call");return;}
      received=true;
      var sw=Stopwatch.StartNew();
      var answer=await Task.Run(()=> (string)ask.Invoke(null,new object[]{selected,(string)prompt}));
      sw.Stop();result["NativeAnswer"]=answer;result["NativeSeconds"]=Math.Round(sw.Elapsed.TotalSeconds,2);
      if(!String.Equals(answer.Trim(),marker,StringComparison.Ordinal)){fail("Native answer mismatch");return;}
      answered=true;
      core.PostWebMessageAsJson(json.Serialize(new {kind="advice608",seq=seq,result=answer,model=selected}));
     }catch(Exception ex){fail(ex.GetBaseException().Message);}
    };
    core.NavigationCompleted+=async(s,e)=>{
     try{
      if(!e.IsSuccess){fail("Navigation failed");return;}
      if(requestSent)return;requestSent=true;
      var raw=await core.ExecuteScriptAsync("(()=>{const a=document.querySelector('#ask608'),f=document.querySelector('#mel608 textarea');const shortcut=[...document.querySelectorAll('.via612-card')].find(x=>x.querySelector('strong')?.textContent.startsWith('Parler'));if(!a||!f||!shortcut)return false;shortcut.click();if(document.activeElement!==f)return false;f.value='Reponds uniquement par le texte VIA_GREEN_WEBVIEW_MIMO_6013, sans explication ni balise.';f.dispatchEvent(new Event('input',{bubbles:true}));a.click();return true})()");
      if(raw!="true"){fail("Green MEL shortcut missing or did not focus the field");return;}result["GreenShortcutFocused"]=true;
     }catch(Exception ex){fail(ex.GetBaseException().Message);}
    };
    core.Navigate(origin);
   }catch(Exception ex){fail(ex.GetBaseException().Message);}
  };
  timer.Tick+=async(s,e)=>{
   if(clock.Elapsed.TotalSeconds>75){fail("WebView review timed out");return;}
   if(pollBusy||!answered||view.CoreWebView2==null)return;
   pollBusy=true;
   try{
    var raw=await view.CoreWebView2.ExecuteScriptAsync("(()=>{const a=document.querySelector('#answer608'),b=document.querySelector('#ask608');return {text:a?a.textContent:'',enabled:!!b&&!b.disabled}})()");
    var state=json.Deserialize<Dictionary<string,object>>(raw);
    if(state!=null&&state.ContainsKey("text")&&((string)state["text"]).Contains(marker)&&((string)state["text"]).Contains(selected)&&Equals(state["enabled"],true)){
     result["UiAnswer"]=state["text"];result["UiEnabled"]=true;result["RealWebViewMessage"]=received;
     result["UnexpectedMessages"]=unexpected;result["Pass"]=requestCount==1&&unexpected==0&&result.ContainsKey("GreenShortcutFocused");
     timer.Stop();form.Close();
    }
   }catch(Exception ex){fail(ex.GetBaseException().Message);}finally{pollBusy=false;}
  };
  timer.Start();Application.Run(form);timer.Dispose();view.Dispose();form.Dispose();
  if(!result.ContainsKey("Pass"))result["Pass"]=false;
  return json.Serialize(result);
 }
}

'@
[IO.File]::WriteAllText((Join-Path $test 'ViaReviewBridge6013.cs'),$code,(New-Object Text.UTF8Encoding($false)))
$core=Join-Path $lib 'Microsoft.Web.WebView2.Core.dll';$winforms=Join-Path $lib 'Microsoft.Web.WebView2.WinForms.dll'
[void][Reflection.Assembly]::LoadFrom($core);[void][Reflection.Assembly]::LoadFrom($winforms)
$oldPath=$env:PATH
try {
 $env:PATH=$lib+';'+$oldPath
 Add-Type -TypeDefinition $code -ReferencedAssemblies @('System.dll','System.Core.dll','System.Windows.Forms.dll','System.Drawing.dll','System.Web.Extensions.dll',$core,$winforms) -Language CSharp
 $before=@(Get-Process|Where-Object {$_.ProcessName -like 'VIA*'}|Select-Object -ExpandProperty Id|Sort-Object)
 $result=[ViaReviewBridge6013]::Run($p,$web,$data)|ConvertFrom-Json
 $after=@(Get-Process|Where-Object {$_.ProcessName -like 'VIA*'}|Select-Object -ExpandProperty Id|Sort-Object)
}finally{$env:PATH=$oldPath}
$receipt=[pscustomobject]@{CandidateSHA256=(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash;HtmlSHA256=(Get-FileHash -LiteralPath (Join-Path $web 'index.html') -Algorithm SHA256).Hash;ExistingViaProcessesUnchanged=(@(Compare-Object $before $after).Count -eq 0);MainLaunched=$false;Installed=$false;Result=$result}
$receipt|ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $test 'receipt.json') -Encoding UTF8
$receipt|ConvertTo-Json -Depth 6 -Compress
if(-not $result.Pass -or -not $receipt.ExistingViaProcessesUnchanged){throw 'Real WebView review failed'}

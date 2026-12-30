# Windows-only isolated, nonactivating real WebView2 classic-relance UI review for VIA 6.0.13.
# This starts a separate test form, not Main(), and does not install or activate Companion.
# The pinned artifact and embedded resource hashes are intentionally version-specific.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$CandidatePath,
    [Parameter(Mandatory=$true)][string]$OutputDirectory,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha='202DAD3BD939BB61D3173F659DB553088CA381740C3A1D0143C528F768DAE70C'
)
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
@('via.VIA-ONE.html',(Join-Path $web 'index.html'),'4B1453616A25F5F223EBF2B48EE0B2B5CC43389E19B5ACCDAA8DE21BA7700808'),
@('via.Microsoft.Web.WebView2.Core.dll',(Join-Path $lib 'Microsoft.Web.WebView2.Core.dll'),'88A3B62F45225A811CDB85DF6DFD95C2BFF9A0E43E3B04F813B125EACA56CC9F'),
@('via.Microsoft.Web.WebView2.WinForms.dll',(Join-Path $lib 'Microsoft.Web.WebView2.WinForms.dll'),'29FC954C3FDE1749817D158F3DD5EBE9EFD3B3CE9708D86092FB1E9F023A1CB0'),
@('via.WebView2Loader.dll',(Join-Path $lib 'WebView2Loader.dll'),'462B36FD1BE6CA9F7563466A89E57C41EF4A4DEF3E0A84FA885D203AEA4A3AAF'))
foreach($f in $files){$s=$a.GetManifestResourceStream($f[0]);$o=[IO.File]::Open($f[1],[IO.FileMode]::CreateNew);try{$s.CopyTo($o)}finally{$o.Dispose();$s.Dispose()};if((Get-FileHash -LiteralPath $f[1] -Algorithm SHA256).Hash -ne $f[2]){throw 'Embedded resource mismatch'}}
$code=@'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class ReviewNoActivateForm : Form {
 protected override bool ShowWithoutActivation { get { return true; } }
 protected override CreateParams CreateParams { get { var p=base.CreateParams; p.ExStyle|=0x08000000; return p; } }
}
public static class ViaReviewBridge6013 {
 public static string Run(string exe,string webRoot,string dataRoot){
  var json=new JavaScriptSerializer(); var result=new Dictionary<string,object>();
  var messages=new List<Dictionary<string,object>>(); var unexpected=new List<string>();
  bool tested=false, started=false;
  var origin="https://via-one-review.invalid/index.html";
  var form=new ReviewNoActivateForm{Text="VIA - isolated nonactivating review",Width=1280,Height=900,ShowInTaskbar=false,Opacity=0,StartPosition=FormStartPosition.Manual,Left=-16000,Top=-16000};
  var view=new WebView2{Dock=DockStyle.Fill};
  form.Controls.Add(view); var clock=Stopwatch.StartNew();
  var timer=new System.Windows.Forms.Timer{Interval=250};
  Action<string> fail=(error)=>{result["Error"]=error;timer.Stop();form.Close();};
  form.Shown+=async (sender,args)=>{
   try{
    var env=await CoreWebView2Environment.CreateAsync(null,dataRoot);
    await view.EnsureCoreWebView2Async(env); var core=view.CoreWebView2;
    core.Settings.AreDevToolsEnabled=false;core.Settings.AreDefaultContextMenusEnabled=false;
    core.SetVirtualHostNameToFolderMapping("via-one-review.invalid",webRoot,CoreWebView2HostResourceAccessKind.DenyCors);
    core.NavigationStarting+=(s,e)=>{if(!String.Equals(e.Uri,origin,StringComparison.Ordinal))e.Cancel=true;};
    core.NewWindowRequested+=(s,e)=>{e.Handled=true;};
    core.PermissionRequested+=(s,e)=>{e.State=CoreWebView2PermissionState.Deny;};
    core.WebMessageReceived+=(s,e)=>{
     try{
      if(!String.Equals(e.Source,origin,StringComparison.Ordinal)){unexpected.Add("origin");return;}
      var m=json.Deserialize<Dictionary<string,object>>(e.WebMessageAsJson);object op;
      if(!m.TryGetValue("op",out op)){unexpected.Add("missing");return;}
      string operation=op as string;
      if(operation=="status"||operation=="vaultGet"||operation=="draftList")return;
      if(operation=="classic"){messages.Add(m);return;}
      unexpected.Add(operation??"null");
     }catch(Exception ex){unexpected.Add(ex.GetType().Name);}
    };
    core.NavigationCompleted+=async(s,e)=>{
     try{
      if(!e.IsSuccess){fail("Navigation failed");return;}
      if(started)return;started=true;
      var raw=await core.ExecuteScriptAsync("(()=>{const q=s=>document.querySelector(s), test={};const titles=[...document.querySelectorAll('.via612-card strong')].map(e=>e.textContent);test.titles=titles;test.homeFour=titles.length===4&&titles[0]===('Parler '+String.fromCharCode(224)+' MEL')&&titles[1]==='Relance automatique'&&titles[2]==='Mes projets'&&titles[3]==='Mes outils';const shortcut=[...document.querySelectorAll('.via612-card')].find(x=>x.querySelector('strong')?.textContent==='Relance automatique');if(!shortcut)return {error:'missing shortcut'};shortcut.click();test.route=q('#via612-relance')?.getAttribute('aria-current')==='true'&&!!q('#classicText');test.offlineLabel=q('.badge')?.textContent;test.offline=test.offlineLabel===('Firefox non connect'+String.fromCharCode(233))&&['activate','deactivate','stopAll','activateAll','manual','retry'].every(id=>q('#'+id)?.disabled);test.advancedHidden=!!q('#activateAll')?.closest('details')&&!q('#activateAll').closest('details').open;live.data.connected=true;live.classic={items:[{id:7,key:'synthetic',title:'Synthetic normal',active:false,managed:false,count:0,phase:'idle'},{id:8,key:'managed',title:'Synthetic managed',active:false,managed:true,count:0,phase:'idle'}],busy:false,message:''};paintClassic();test.connectedLabel=q('.badge')?.textContent;test.connected=test.connectedLabel===('Firefox connect'+String.fromCharCode(233))&&document.querySelectorAll('#chatList input[type=radio]').length===1&&q('#activate').disabled;const radio=q('#chatList input[type=radio]');radio.click();test.selected=!q('#activate').disabled;for(const [id,value] of [['classicText','Synthetic only'],['classicWait','4'],['classicMax','2']]){q('#'+id).value=value;q('#'+id).dispatchEvent(new Event('input',{bubbles:true}))}q('#unlimited').checked=false;q('#unlimited').dispatchEvent(new Event('change',{bubbles:true}));q('#activate').click();live.classic.busy=true;paintClassic();test.stopDuringBusy=q('#activate').disabled&&!q('#deactivate').disabled&&!q('#stopAll').disabled;q('#deactivate').click();live.data.connected=false;paintClassic();test.disconnectBlocks=q('#activate').disabled&&q('#stopAll').disabled;return test})()");
      var state=json.Deserialize<Dictionary<string,object>>(raw);result["UiChecks"]=state;
      foreach(var key in new[]{"homeFour","route","offline","advancedHidden","connected","selected","stopDuringBusy","disconnectBlocks"})if(!state.ContainsKey(key)||!Equals(state[key],true)){fail("UI check failed: "+key);return;}
      tested=true;
     }catch(Exception ex){fail(ex.GetBaseException().Message);}
    };
    core.Navigate(origin);
   }catch(Exception ex){fail(ex.GetBaseException().Message);}
  };
  timer.Tick+=(s,e)=>{
   if(clock.Elapsed.TotalSeconds>45){fail("WebView review timed out");return;}
   if(!tested)return;
   if(messages.Count<2)return;
   result["Messages"]=messages;result["Unexpected"]=unexpected;result["NativeEffects"]=0;
   var first=messages[0];var second=messages[1];
   result["Pass"]=messages.Count==2&&unexpected.Count==0&&Equals(first["action"],"start")&&Equals(first["key"],"synthetic")&&Equals(first["message"],"Synthetic only")&&Convert.ToInt32(first["wait"])==4&&Convert.ToInt32(first["max"])==2&&Equals(second["action"],"stop")&&Equals(second["key"],"synthetic");
   timer.Stop();form.Close();
  };
  timer.Start();Application.Run(form);timer.Dispose();view.Dispose();form.Dispose();
  if(!result.ContainsKey("Pass"))result["Pass"]=false;return json.Serialize(result);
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

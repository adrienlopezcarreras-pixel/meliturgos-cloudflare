# Windows-only isolated editor format tests; synthetic documents, no native bridge.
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
 const reject=async fn=>{try{await fn();return false}catch{return true}};
 const read=async blob=>new Uint8Array(await blob.arrayBuffer());
 const unpack=async blob=>{
  const b=await read(blob),v=new DataView(b.buffer),d=new TextDecoder('utf-8',{fatal:true}),items=new Map();
  let i=0;
  while(v.getUint32(i,true)===0x04034b50){
   const len=v.getUint16(i+26,true),start=i+30+len+v.getUint16(i+28,true),size=v.getUint32(i+18,true);
   const name=d.decode(b.slice(i+30,i+30+len));
   if(v.getUint16(i+8,true)!==0||items.has(name))throw Error('ZIP entry');
   items.set(name,d.decode(b.slice(start,start+size)));i=start+size;
  }
  return items;
 };
 const xml=s=>{const x=new DOMParser().parseFromString(s,'application/xml');if(x.querySelector('parsererror'))throw Error('XML');return x};
 const inspectPdf=async(blob,w,h)=>{
  const s=new TextDecoder('latin1').decode(await read(blob));
  const tail=/startxref\n(\d+)\n%%EOF\n$/.exec(s);
  if(!tail||!s.startsWith('%PDF-1.6\n'))return false;
  const x=s.slice(Number(tail[1])).split('\n'),count=Number(x[1].split(' ')[1]);
  if(x[0]!=='xref'||!Number.isInteger(count)||count<10)return false;
  for(let i=1;i<count;i++){const offset=Number(x[i+2].slice(0,10));if(!s.startsWith(i+' 0 obj\n',offset))return false}
  const box=/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(s);
  if(!box||Math.abs(Number(box[1])-w*72/25.4)>.002||Math.abs(Number(box[2])-h*72/25.4)>.002)return false;
  const cmap=new Map();
  for(const m of s.matchAll(/beginbfchar\n([\s\S]*?)\nendbfchar/g))for(const p of m[1].matchAll(/<([0-9a-f]{4})> <([0-9a-f]{4})>/gi))cmap.set(p[1],String.fromCodePoint(parseInt(p[2],16)));
  const decoded=[...s.matchAll(/<([0-9a-f]+)> Tj ET/g)].map(m=>m[1].match(/.{4}/g).map(g=>cmap.get(g)||'?').join('')).join('\n');
  return s.includes('/FontFile2 ')&&s.includes('/ToUnicode ')&&decoded.includes('NON BAT')&&decoded.includes('Texte t\u00e9moin');
 };
 try{
  const title='VIA \u00e9preuve & t\u00e9moin',lines=['# Chapitre un','Texte t\u00e9moin : \u00e9t\u00e9 & <x>.','','Deuxi\u00e8me ligne\tavec tabulation.'];
  const doc=wordFile64(title,lines,{font:'Georgia',size:12,align:'justify'}),meta={};
  results.wordRoundTrip=(await word18(new File([doc],'fixture.docx'),meta))===lines.join('\n');
  results.wordMetadata=meta.title===title&&meta.layout?.type40==='Georgia'&&meta.layout?.size40==='12'&&meta.layout?.align40==='justify';
  const entries=await unpack(doc);
  results.wordParts=['[Content_Types].xml','_rels/.rels','word/document.xml','word/styles.xml','word/_rels/document.xml.rels'].every(k=>entries.has(k)&&!!xml(entries.get(k)));
  const corrupt=await read(doc),view=new DataView(corrupt.buffer);
  let i=0;
  while(view.getUint32(i,true)===0x04034b50){
    const len=view.getUint16(i+26,true),start=i+30+len+view.getUint16(i+28,true);
    if(new TextDecoder().decode(corrupt.subarray(i+30,i+30+len))==='word/document.xml'){corrupt[start]^=1;break}
    i=start+view.getUint32(i+18,true);
  }
  results.badCrc=await reject(()=>word18(new Blob([corrupt])));
  const path='word/document.xml',source=entries.get(path);
  results.duplicateDocument=await reject(()=>word18(new Blob(zip17([[path,source],[path,source]]))));
  results.dtdRejected=await reject(()=>word18(new Blob(zip17([[path,'<!DOCTYPE document>'+source]]))));
  docDraft.name=title;docDraft.text=lines.join('\n');
  let captured;const original=file17;
  try{file17=(name,blob)=>{captured={name,blob}};book17('epub')}finally{file17=original}
  const epub=await unpack(captured.blob);
  results.epubContainer=[...epub.keys()][0]==='mimetype'&&epub.get('mimetype')==='application/epub+zip'&&['META-INF/container.xml','package.opf','nav.xhtml','book.xhtml'].every(k=>epub.has(k)&&!!xml(epub.get(k)));
  const content=xml(epub.get('book.xhtml')),nav=xml(epub.get('nav.xhtml')),opf=xml(epub.get('package.opf'));
  results.epubContent=content.getElementsByTagNameNS('*','h1')[0].textContent===title&&content.getElementsByTagNameNS('*','p')[0].textContent===lines[1]&&opf.getElementsByTagNameNS('*','title')[0].textContent===title;
  results.epubNavigation=[...nav.getElementsByTagNameNS('*','a')].some(a=>a.getAttribute('href')==='book.xhtml#part0'&&content.getElementById('part0')?.textContent==='Chapitre un');
  const p={name:'VIA fixture',parts:['# Chapitre un\nTexte t\u00e9moin.'],art:[]};
  results.romanPdf=await inspectPdf(pdf603({...p,kind:'Roman'}),148,210);
  results.magazinePdf=await inspectPdf(pdf603({...p,kind:'Magazine'}),216,303);
  results.emptyPdfRejected=await reject(()=>pdf603({...p,kind:'Roman',parts:['']}));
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
$browserArgs=@('--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',('--user-data-dir="'+$profile+'"'),$uri)
$proc=Start-Process -FilePath $EdgePath -ArgumentList $browserArgs -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
$ws=$null
$cancel=New-Object Threading.CancellationTokenSource
$cancel.CancelAfter(90000)
try {
 $portFile=Join-Path $profile 'DevToolsActivePort'
 for($i=0;$i -lt 100 -and !(Test-Path $portFile);$i++){Start-Sleep -Milliseconds 200}
 if(!(Test-Path $portFile)){throw 'Isolated browser debugging endpoint missing'}
 $port=[int](Get-Content $portFile -TotalCount 1)
 for($t=0;$t -lt 50;$t++){ $targets=Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/list"; $target=@($targets | Where-Object {$_.type -eq 'page' -and $_.url -like '*harness.html'})[0];if($target){break};Start-Sleep -Milliseconds 200 }
 if(!$target){throw 'Isolated review page missing'}
 $ws=New-Object Net.WebSockets.ClientWebSocket
 $ws.ConnectAsync([Uri]$target.webSocketDebuggerUrl,$cancel.Token).GetAwaiter().GetResult()
 $dom=''
 for($i=1;$i -le 80;$i++){
  $q=@{id=$i;method='Runtime.evaluate';params=@{expression="document.getElementById('via-review-result')?.outerHTML || ''";returnByValue=$true}}|ConvertTo-Json -Compress -Depth 4
  $b=[Text.Encoding]::UTF8.GetBytes($q)
  $ws.SendAsync([ArraySegment[byte]]::new($b),[Net.WebSockets.WebSocketMessageType]::Text,$true,$cancel.Token).GetAwaiter().GetResult()
  do {
   $ms=New-Object IO.MemoryStream
   do{
    $buf=New-Object byte[] 16384
    $r=$ws.ReceiveAsync([ArraySegment[byte]]::new($buf),$cancel.Token).GetAwaiter().GetResult()
    if($r.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close){throw 'Isolated browser closed'}
    $ms.Write($buf,0,$r.Count)
   }while(!$r.EndOfMessage)
   $reply=[Text.Encoding]::UTF8.GetString($ms.ToArray())|ConvertFrom-Json
   $ms.Dispose()
  }while($reply.id -ne $i)
  $dom=[string]$reply.result.result.value
  if($dom){break}
  Start-Sleep -Milliseconds 250
 }
}finally{
 if($ws){$ws.Dispose()}
 $cancel.Dispose()
 if(!$proc.HasExited){Stop-Process -Id $proc.Id -ErrorAction SilentlyContinue; $proc.WaitForExit()}
}
$m=[regex]::Match($dom,'<pre id="via-review-result">(.*?)</pre>',[Text.RegularExpressions.RegexOptions]::Singleline)
if (!$m.Success) { throw 'Harness result missing' }
$data=([Net.WebUtility]::HtmlDecode($m.Groups[1].Value))|ConvertFrom-Json
$expected=@('wordRoundTrip','wordMetadata','wordParts','badCrc','duplicateDocument','dtdRejected','epubContainer','epubContent','epubNavigation','romanPdf','magazinePdf','emptyPdfRejected')
$result=[pscustomobject]@{
 BrowserResultReceived=$true
 UiResourceSHA256=$hash
 SimulatedBridge=$true
 Results=$data
 NativeActionsExecuted=$false
}
$result|ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $OutputDirectory 'receipt.json') -Encoding UTF8
$result|ConvertTo-Json -Depth 4 -Compress
if (@($data.PSObject.Properties).Count -ne $expected.Count -or @($expected|Where-Object {$data.$_ -ne $true}).Count -gt 0) { throw 'Editor format tests failed' }

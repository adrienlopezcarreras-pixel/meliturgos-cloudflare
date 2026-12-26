# Native document/draft/library acceptance on an isolated ViaModules instance.
# Never use ViaModules.Current, real document slots, the main window or network.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Candidate,
    [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha,
    [Parameter(Mandatory=$true)][string]$WorkRoot
)
$ErrorActionPreference='Stop'
function Check($condition,[string]$message){if(-not $condition){throw $message}}
$Candidate=[IO.Path]::GetFullPath($Candidate)
Check ([IO.File]::Exists($Candidate)) 'Candidate missing'
Check ((Get-FileHash -LiteralPath $Candidate -Algorithm SHA256).Hash -ieq $ExpectedSha) 'Candidate hash mismatch'
Check ((Get-AuthenticodeSignature -LiteralPath $Candidate).Status -eq 'Valid') 'Candidate Authenticode not valid'
$WorkRoot=[IO.Path]::GetFullPath($WorkRoot)
Check (!$WorkRoot.StartsWith('\\') -and !(Test-Path -LiteralPath $WorkRoot)) 'Use a new private local test directory'
$null=New-Item -ItemType Directory -Path $WorkRoot
$folder=[IO.Path]::Combine($WorkRoot,'isolated-library')
$asm=[Reflection.Assembly]::LoadFrom($Candidate)
$t=$asm.GetType('ViaModules',$true)
$flags=[Reflection.BindingFlags]'Instance,NonPublic,Public'
$ctor=$t.GetConstructor($flags,$null,[type[]]@([string]),$null)
Check ($null -ne $ctor) 'Isolated constructor missing'
function Instance { $ctor.Invoke([object[]]@($folder.PSObject.BaseObject)) }
function Call($instance,[string]$name,[object[]]$arguments){
    $method=$t.GetMethod($name,$flags)
    Check ($null -ne $method) "Native method missing: $name"
    # Preserve real ref arguments and native arrays; unwrap PSObject values.
    for($i=0;$i -lt $arguments.Length;$i++){if($null -ne $arguments[$i]){$arguments[$i]=$arguments[$i].PSObject.BaseObject}}
    $method.Invoke($instance,$arguments)
}
function Refuse([scriptblock]$action,[type]$expected){
    $refused=$false
    try{$null=& $action}catch{
        $ex=$_.Exception
        while($null -ne $ex.InnerException){$ex=$ex.InnerException}
        if($expected.IsAssignableFrom($ex.GetType())){$refused=$true}else{throw}
    }
    Check $refused "Expected refusal: $($expected.Name)"
}
function FileHash([string]$name){(Get-FileHash -LiteralPath ([IO.Path]::Combine($folder,$name))).Hash}
function NotPlain([string]$file,[string]$marker){
    $raw=[IO.File]::ReadAllBytes([IO.Path]::Combine($folder,$file))
    Check ($raw.Length -gt 0 -and ![Text.Encoding]::UTF8.GetString($raw).Contains($marker)) "Plaintext found in $file"
}
$results=[Collections.Generic.List[string]]::new()
$one=Instance
Check ((Call $one 'Has' @('workbench')) -and (Call $one 'Has' @('editor')) -and (Call $one 'Has' @('promotion'))) 'Review modules not available'
# Unicode title and content generated without dependence on script encoding.
$name='VIA test '+[char]0x00E9
$marker='VIA_ISOLATED_DOCUMENT_'+[Guid]::NewGuid().ToString('N')
$body=$marker+"`r`n"+[char]0x00E0+' '+[char]0x20AC
$null=Call $one 'SaveDocument' @([int]1,$name,$body)
$doc=Call (Instance) 'LoadDocument' @([int]1)
Check ($doc.name -ceq $name -and $doc.text -ceq $body) 'Document roundtrip failed'
NotPlain 'document-1.via' $marker
$results.Add('document-unicode-dpapi-roundtrip')
$docHash=FileHash 'document-1.via'
Refuse {Call $one 'SaveDocument' @([int]4,$name,$body)} ([InvalidOperationException])
Refuse {Call $one 'SaveDocument' @([int]1,$name,('x'*50001))} ([InvalidOperationException])
Refuse {Call $one 'LoadDocument' @([int]2)} ([InvalidOperationException])
Check ((FileHash 'document-1.via') -eq $docHash) 'Rejected document operation changed file'
$results.Add('document-invalid-slot-size-and-missing-refused')
# Two editor revisions, idempotent retry, previous copy and stale version.
$draft1='{"text":"'+$marker+'-draft1"}'
$draft2='{"text":"'+$marker+'-draft2"}'
$di=Call $one 'DraftChange' @('editor','',$draft1,$false)
Check ($di.version -and !$di.prior) 'Draft initial receipt invalid'
$diReplay=Call $one 'DraftChange' @('editor',[string]$di.version,$draft1,$false)
Check ($diReplay.version -eq $di.version -and !$diReplay.prior) 'Draft retry changed version'
$di2=Call $one 'DraftChange' @('editor',[string]$di.version,$draft2,$false)
Check ($di2.version -ne $di.version -and $di2.prior) 'Draft revision receipt invalid'
Check ((Call (Instance) 'DraftRead' @('editor',$false)) -ceq $draft2) 'Draft current read failed'
Check ((Call (Instance) 'DraftRead' @('editor',$true)) -ceq $draft1) 'Draft prior read failed'
NotPlain 'draft-editor.via' $marker
NotPlain 'draft-editor.via.bak' $marker
$results.Add('editor-draft-revision-replay-backup-dpapi')
$draftHash=FileHash 'draft-editor.via'
Refuse {Call (Instance) 'DraftChange' @('editor',[string]$di.version,'stale',$false)} ([InvalidOperationException])
Check ((FileHash 'draft-editor.via') -eq $draftHash) 'Stale draft changed output'
$results.Add('editor-stale-version-refused')
# Promotion has its own draft namespace, never posts to any account.
$promotion='{"copy":"'+$marker+'-promotion"}'
$promo=Call $one 'DraftChange' @('promotion','',$promotion,$false)
Check ($promo.version -and (Call (Instance) 'DraftRead' @('promotion',$false)) -ceq $promotion -and
    (Call $one 'DraftRead' @('editor',$false)) -ceq $draft2) 'Promotion draft not isolated'
NotPlain 'draft-promotion.via' $marker
$results.Add('promotion-draft-namespace')
# Library read/save use an exact compare-and-swap ref stamp. No shared store.
$read=$t.GetMethod('LibraryRead',$flags)
$save=$t.GetMethod('LibrarySave',$flags)
$stampArgs=[object[]]@($false,[string]'')
$initial=$read.Invoke($one,$stampArgs)
Check ($initial -ceq '' -and $stampArgs[1] -ceq '') 'Fresh library not empty'
$lib1='{"items":["'+$marker+'-library1"]}'
$lib2='{"items":["'+$marker+'-library2"]}'
$saveArgs=[object[]]@($lib1.PSObject.BaseObject,$stampArgs[1])
$null=$save.Invoke($one,$saveArgs)
Check ($saveArgs[1] -ne '') 'Library save stamp absent'
$two=Instance
$readArgs=[object[]]@($false,[string]'')
Check ($read.Invoke($two,$readArgs) -ceq $lib1) 'Library roundtrip failed'
$saveArgs2=[object[]]@($lib2.PSObject.BaseObject,$readArgs[1])
$null=$save.Invoke($two,$saveArgs2)
$backupArgs=[object[]]@($true,$saveArgs2[1])
Check ($read.Invoke($two,$backupArgs) -ceq $lib1) 'Library previous copy failed'
NotPlain 'atelier.via' $marker
NotPlain 'atelier.via.bak' $marker
$libHash=FileHash 'atelier.via'
Refuse {$stale=[object[]]@('stale',$saveArgs[1]);$save.Invoke($one,$stale)} ([IO.IOException])
Check ((FileHash 'atelier.via') -eq $libHash) 'Stale library changed output'
$results.Add('library-dpapi-backup-and-stale-cas')
# Corrupt only a separate copy of the isolated store, not its valid evidence.
$bad=[IO.Path]::Combine($WorkRoot,'corrupted-copy')
$null=New-Item -ItemType Directory -Path $bad
[IO.File]::WriteAllBytes([IO.Path]::Combine($bad,'document-1.via'),[byte[]]@(1,2,3,4,5))
$badInstance=$ctor.Invoke([object[]]@($bad.PSObject.BaseObject))
Refuse {Call $badInstance 'LoadDocument' @([int]1)} ([Security.Cryptography.CryptographicException])
Check ((FileHash 'document-1.via') -eq $docHash) 'Corrupt-copy test changed valid document'
$results.Add('corrupt-document-fails-closed')
# Explicit module selection only on the synthetic instance; no Firefox action.
$selection=[string[]]@('companion')
$null=Call $one 'ApplySelection' @($selection,$false)
Check (!(Call $one 'Has' @('workbench'))) 'Test module not disabled'
Refuse {Call $one 'LoadDocument' @([int]1)} ([InvalidOperationException])
Refuse {Call $one 'SaveDocument' @([int]1,$name,'blocked')} ([InvalidOperationException])
Check ((FileHash 'document-1.via') -eq $docHash) 'Disabled module changed data'
$results.Add('disabled-workbench-refuses-read-write')
$proof=[pscustomobject]@{candidate_sha256=$ExpectedSha.ToLowerInvariant();native_type='ViaModules';checks=$results.ToArray();count=$results.Count;isolated_store=$true;real_store_opened=$false;main_started=$false;installed=$false;published=$false;physical_ui_qualified=$false;release_approved=$false}
$json=$proof|ConvertTo-Json -Depth 5
[IO.File]::WriteAllText([IO.Path]::Combine($WorkRoot,'document-proof.json'),$json,[Text.UTF8Encoding]::new($false))
$json

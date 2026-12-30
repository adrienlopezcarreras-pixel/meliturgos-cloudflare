# Windows-only test of Auto606 project draft/review/revision on a pinned signed candidate.
# The sole executed proposal is a strictly allowlisted, pure addition function.
[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][string]$CandidatePath,
 [Parameter(Mandatory=$true)][string]$OutputDirectory
)
$ErrorActionPreference='Stop'
$p=(Resolve-Path -LiteralPath $CandidatePath).Path
$sig=Get-AuthenticodeSignature -LiteralPath $p
$hash=(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash
if($hash -ne '4BF7079FC15A2D25A9E94FF4D61CD7F197032F5963E6822505354C880671B4B0' -or $sig.Status -ne 'Valid' -or $sig.SignerCertificate.Thumbprint -ne '65137AB5DD46893F01B4995DA97B0443AB442849'){throw 'Signed candidate mismatch'}
if(Test-Path -LiteralPath $OutputDirectory){throw 'Review exists; refusing overwrite'}
$dir=[IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Path $dir | Out-Null
$a=[Reflection.Assembly]::LoadFile($p)
$f=[Reflection.BindingFlags]'Static,Public,NonPublic'
$local=$a.GetType('Local603',$true)
$auto=$a.GetType('Auto606',$true)
$model=$local.GetMethod('Fast609',$f).Invoke($null,[object[]]@($true))
if($model -ne 'mimo-v2.6:9b-q4_K_M'){throw 'Wrong development model'}
$step=$auto.GetMethod('Step',$f)
$accept=$auto.GetMethod('Accept',$f)
$source='function somme(a,b) { return a-b; }'
$context='Projet JavaScript de test isole. Corrige somme(a,b) pour additionner deux nombres. Prepare une correction ciblee, un test positif (2,3 donne 5) et un test avec nombre negatif (-2,3 donne 1). Ne pretend pas avoir execute les tests.'
$src=Join-Path $dir 'source-original.js'
[IO.File]::WriteAllText($src,$source)
$before=(Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash
function Invoke-Step([string]$draft,[string]$review,[string]$name){
 $clock=[Diagnostics.Stopwatch]::StartNew()
 $answer=$step.Invoke($null,[object[]]@($model,'Logiciel',$context,$source,$draft,$review))
 $clock.Stop()
 [IO.File]::WriteAllText((Join-Path $dir $name),$answer)
 if(@($answer.ToCharArray()|Where-Object {[char]::IsControl($_) -and $_ -notin @([char]9,[char]10,[char]13)}).Count){throw "Unexpected control character in $name"}
 [pscustomobject]@{Text=$answer;Seconds=[Math]::Round($clock.Elapsed.TotalSeconds,2)}
}
$d=Invoke-Step '' '' 'draft.txt'
$r=Invoke-Step $d.Text '' 'review.txt'
$v=Invoke-Step $d.Text $r.Text 'proposal.txt'
$negDuplicate=-not $accept.Invoke($null,[object[]]@('Logiciel',$source,$d.Text,$r.Text,$d.Text))
$negShort=-not $accept.Invoke($null,[object[]]@('Logiciel',$source,$d.Text,$r.Text,'ok'))
$godotKind='Jeu vid'+[char]0xE9+'o'
$godotSource='run/main_scene="res://scenes/main.tscn"'
$negScene=-not $accept.Invoke($null,[object[]]@($godotKind,$godotSource,'','','Tester le lancement avec une scene generique'))
$posScene=$accept.Invoke($null,[object[]]@($godotKind,$godotSource,'','','Tester le lancement de scenes/main.tscn et verifier le resultat'))
if(-not $negDuplicate -or -not $negShort -or -not $negScene -or -not $posScene){throw 'Native acceptance contract failed'}
# Never execute untrusted Markdown or arbitrary generated code. A single block must
# match this complete, intentionally narrow grammar before we put it in a test.
$blocks=[regex]::Matches($v.Text,'(?s)\x60\x60\x60(?:javascript|js)\s+(.*?)\s*\x60\x60\x60')
$functions=@(foreach($m in $blocks){$code=$m.Groups[1].Value.Trim();if($code -cmatch '^function\s+somme\s*\(\s*a\s*,\s*b\s*\)\s*\{\s*return\s+a\s*\+\s*b\s*;?\s*\}$'){$code}})
if($functions.Count -ne 1){throw 'No single strictly allowlisted pure arithmetic function; execution refused'}
$candidate=Join-Path $dir 'proposal-tested.js'
$test=Join-Path $dir 'proposal-tests.js'
[IO.File]::WriteAllText($candidate,$functions[0])
$asserts=@'
const assert = require('node:assert/strict');
assert.equal(somme(2,3),5);
assert.equal(somme(-2,3),1);
assert.equal(somme(0,0),0);
assert.equal(somme(2,-3),-1);
console.log('VIA_PROPOSAL_TESTS_4_PASS');
'@
[IO.File]::WriteAllText($test,$functions[0]+[Environment]::NewLine+$asserts)
& node --check $candidate
if($LASTEXITCODE -ne 0){throw 'Candidate syntax check failed'}
& node $test
if($LASTEXITCODE -ne 0){throw 'Unit tests failed'}
$unchanged=(Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash -eq $before
$receipt=[pscustomobject]@{
 CandidateSHA256=$hash
 Model=$model
 DraftSeconds=$d.Seconds
 ReviewSeconds=$r.Seconds
 RevisionSeconds=$v.Seconds
 DuplicateRejected=$negDuplicate
 ShortRejected=$negShort
 GodotMissingSceneRejected=$negScene
 GodotExactSceneAccepted=$posScene
 StrictAllowlistPassed=$true
 SyntaxPassed=$true
 UnitTestsPassed=4
 SourceUnchanged=$unchanged
 ProductionProjectModified=$false
 OnlyPureArithmeticProposalExecuted=$true
 FullGeneratedMarkdownExecuted=$false
}
$receipt|ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $dir 'receipt.json') -Encoding UTF8
$receipt|ConvertTo-Json -Depth 4 -Compress
if(-not $unchanged){throw 'Source changed'}

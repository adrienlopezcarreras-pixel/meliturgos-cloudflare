# MAX3 : laboratoire local isolé

Ce laboratoire ne déploie rien et ne modifie ni les données ni les secrets
de production. Il ne démontre pas à lui seul l'accès de Companion ou
l'exécution de Qwen.

## Résultat déjà observé

Sur Linux, un worker local au SHA
`1e99c3c1d22b01273dcf4149ac12f8e158be815f` a utilisé D1 et R2 locaux
distincts, sans cron ni binding de production. `launch-prepare` et
l'activation MAX ont répondu 200 avec un Bearer de test. Un appareil fictif
autorisé a reçu `MAX3_ASSIGNED` pour `MEL-AUDIT-03` ; son autorisation a
ensuite été révoquée. Aucun appel Qwen physique n'a été exécuté.

Cette instance répondait uniquement sur `http://127.0.0.1:17693` dans son
propre environnement. Cette adresse n'est pas accessible depuis un autre PC.
L'authentification Basic de preview vérifie les identifiants contre la
production et n'a pas fonctionné dans cet essai ; ne pas lui fournir les
identifiants de production pour la contourner.

## Reproduction du worker sur Windows

Ces commandes préparent **uniquement le worker local**. Elles nécessitent
PowerShell 7, Git, Node.js et npm, ainsi qu'un accès en lecture au dépôt et
aux dépendances npm. Elles n'ont pas encore été exécutées sur Windows.
Choisir un nouveau répertoire de laboratoire, hors du dossier de production
et de `%LOCALAPPDATA%\MEL`. Ne pas utiliser `MEL-Computer-Setup.ps1` pour
créer une seconde instance : il peut modifier l'installation existante.

```powershell
$ErrorActionPreference = 'Stop'
$lab = Join-Path $env:USERPROFILE 'max3-lab'
if (Test-Path -LiteralPath $lab) { throw 'Choisir un répertoire de laboratoire inexistant.' }
New-Item -ItemType Directory -Path $lab | Out-Null
git clone --no-checkout https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare.git "$lab\repo"
if ($LASTEXITCODE -ne 0) { throw 'Clone impossible.' }
Set-Location "$lab\repo"
git fetch origin feat/max3-functional-core
if ($LASTEXITCODE -ne 0) { throw 'Fetch impossible.' }
# SHA exact du worker et du moteur de qualification compilés.
$sha = '0a24e2dadcd7abb115fd206954e736a753b2233d'
git checkout --detach $sha
if ($LASTEXITCODE -ne 0 -or (git rev-parse HEAD) -cne $sha) { throw 'SHA incorrect.' }
npm ci
if ($LASTEXITCODE -ne 0) { throw 'Installation des dépendances impossible.' }

$bytes = [byte[]]::new(32)
[Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
$password = [Convert]::ToHexString($bytes).ToLowerInvariant()
[IO.File]::WriteAllText("$lab\.dev.vars", "MELITURGOS_PASSWORD=$password`n")
icacls "$lab\.dev.vars" /inheritance:r /grant:r "$($env:USERDOMAIN)\$($env:USERNAME):(R,W)"
if ($LASTEXITCODE -ne 0) { throw 'Protection du secret de test impossible.' }
$config = @{
  name = 'max3-local-lab'
  main = "$lab\repo\src\visual-final-entry.js"
  compatibility_date = '2026-09-04'
  assets = @{ directory = "$lab\repo\dist"; binding = 'ASSETS' }
  d1_databases = @(@{ binding = 'DB'; database_name = 'max3-local-lab'; database_id = '00000000-0000-0000-0000-000000000001' })
  r2_buckets = @(@{ binding = 'MEDIA_BUCKET'; bucket_name = 'max3-local-lab' })
  vars = @{
    MEL_RUNTIME_ENV = 'preview'; MEL_PREVIEW_ISOLATED = 'true'
    MELITURGOS_USER = 'max3-lab'; MEL_DEPLOYED_GIT_SHA = $sha
    MEL_AUTONOMY_ENGINE = 'MAX3_ONLY'; MAX3_ASSIGNMENT_ENABLED = 'true'
    MAX3_CODER_ENABLED = 'true'
    MAX3_QWEN_MODEL_DIGEST = 'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364'
    MEL_GITHUB_REPOSITORY = 'adrienlopezcarreras-pixel/meliturgos-cloudflare'
    MEL_GITHUB_BRANCH = 'candidate/mel-clean-autonomy'
  }
}
$config | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 "$lab\wrangler.json"
.\node_modules\.bin\wrangler.cmd dev --local --config "$lab\wrangler.json" --persist-to "$lab\state" --ip 127.0.0.1 --port 17693 --inspector-port 17694
```

Le secret généré est réservé au laboratoire. Ne pas l'afficher, le publier,
le transmettre dans une conversation ni le remplacer par un secret de
production. Sur un poste partagé, vérifier que les ACL du répertoire parent
protègent également le fichier et les données de l'état local.

Dans une seconde console locale, utiliser le secret de test sans l'afficher :

```powershell
$lab = Join-Path $env:USERPROFILE 'max3-lab'
$password = (Get-Content -Raw -LiteralPath "$lab\.dev.vars").Trim().Split('=', 2)[1]
$headers = @{ Authorization = "Bearer $password" }
$base = 'http://127.0.0.1:17693'
Invoke-RestMethod "$base/api/gen2/autonomy/launch-prepare" -Method Post -Headers $headers -ContentType 'application/json' -Body '{}'
Invoke-RestMethod "$base/api/gen2/autonomy/max" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"enabled":true}'
```

Ces commandes n'apparient pas Companion et n'autorisent aucune mission. Une
liaison distincte et son autorisation propriétaire doivent encore être
qualifiées avant toute commande. La coexistence d'une seconde instance
Companion avec Companion Production, notamment ses ressources IPC et son
identité locale, n'est pas démontrée. Ne pas modifier le `computer.json` de
production ni déconnecter Companion Production.

## Paquet de qualification et limites de coexistence

L'action Git exige le moteur `1.5.52` ou supérieur ; la version réellement
installée sur le PC n'est pas connue ici. Le moteur de cette branche n'est
pas qualifié ni signé comme release Windows. Depuis le checkout au SHA exact,
préparer **sans installer ni exécuter** une archive source distincte :

```powershell
git archive --format=zip --output="$lab\max3-companion-source.zip" $sha assets/MEL-Computer-Companion.ps1 scripts/max3-git-companion.mjs scripts/max3-audit-regression.mjs src/max3/local-git-executor.mjs
if ($LASTEXITCODE -ne 0) { throw 'Archive impossible.' }
Get-FileHash -Algorithm SHA256 "$lab\max3-companion-source.zip"
```

Le checkout complet et ses dépendances restent nécessaires ; cette archive
source n'est ni un installeur signé ni une preuve de compatibilité physique.
Ne pas remplacer le moteur installé ni lancer ce script avec la configuration
de production.

### Compilation Windows de référence

Le worker et le checkout à qualifier sont au SHA
`0a24e2dadcd7abb115fd206954e736a753b2233d`. Le
[run Windows 51454283617](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/51454283617)
a réussi en mode **non signé** ; le job de publication signée a été ignoré.
Les 31 fichiers du stage correspondent à `external-signing-stage.json`.

| Fichier | SHA-256 |
| --- | --- |
| `MEL-Windows-2.3.25.zip` | `94f0831acf01e4ac1732597434058de3154b5c0a0eebc17036ddfd6effb0f997` |
| `MEL-Windows-2.3.25.release.json` | `932360ac8dd98688935db5f6b18a2a8e9ff6eac89611370af1f9502c580b1462` |
| `external-signing-stage.json` | `e95144a4b229f51d6e39d90e85fd040d1656c9f05f4bf66a558c3f6fce27a456` |
| `MEL-Companion.exe` du stage | `7abb10346b213960b1b0db2a83e652db91538c8e0a7d3d6b59552f15c33c9751` |
| `MEL-Computer-Companion.ps1` du stage | `b8ae56da36fe23c16e447b21134b03ae2bfc1fa5cdddcc90bbc0e03b253298c5` |

Le manifeste dans le ZIP et le JSON du stage fournissent la liste et les
empreintes des autres fichiers. Avec GitHub CLI authentifié en lecture, sur
la VM de laboratoire et sans afficher le jeton :

```powershell
$lab = Join-Path $env:USERPROFILE 'max3-lab'
$sha = '0a24e2dadcd7abb115fd206954e736a753b2233d'
gh run download 51454283617 --repo adrienlopezcarreras-pixel/meliturgos-cloudflare --name "MEL-Windows-workflow_dispatch-2.3.25-$sha" --dir "$lab\windows-artifact"
if ($LASTEXITCODE -ne 0) { throw 'Téléchargement impossible.' }
$zip = "$lab\windows-artifact\MEL-Windows-2.3.25.zip"
if ((Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant() -cne '94f0831acf01e4ac1732597434058de3154b5c0a0eebc17036ddfd6effb0f997') { throw 'SHA-256 du ZIP incorrect.' }
Expand-Archive -LiteralPath $zip -DestinationPath "$lab\windows-unsigned"
(Get-Content -Raw "$lab\windows-unsigned\release-manifest.json" | ConvertFrom-Json).files | Select-Object name,sha256
```

Le ZIP et le stage restent non signés : ne pas installer ni exécuter ce
paquet. L'artefact de préparation est nommé
`MEL-Windows-external-signing-2.3.25-0a24e2dadcd7abb115fd206954e736a753b2233d`.
Le moteur signé, son empreinte finale, l'appariement et la coexistence
physique restent à qualifier.

Sur une VM Windows de test, depuis un checkout de laboratoire propre au SHA
retenu, l'étape existante suivante prépare également un inventaire et un EXE
**non signés**, sans installer le Companion :

```powershell
Set-Location "$lab\repo"
if ((git rev-parse HEAD) -cne $sha) { throw 'SHA incorrect.' }
# Cette commande recrée .windows-release dans ce checkout : laboratoire dédié uniquement.
.\scripts\build-windows-release.ps1 -Version '2.3.25' -SourceSha $sha -PrepareForExternalSigning
if ($LASTEXITCODE -ne 0) { throw 'Préparation Windows impossible.' }
Get-FileHash -Algorithm SHA256 .windows-release\external-signing-stage.json
```

Cette étape n'est pas une signature. La chaîne de release signée exige le
certificat de signature autorisé, son empreinte approuvée indépendamment et
les contrôles Authenticode et d'inventaire. Le workflow automatique signé
exige en outre le propriétaire et le SHA courant de `main` : il ne peut pas
signer ce SHA de PR tel quel. La signature modifie les octets ; l'EXE doit
contenir exactement le même moteur signé que son fichier compagnon. Ne pas
finaliser un stage externe sans vérifier cette propriété, et ne pas contourner
les contrôles pour fabriquer un paquet de test.

Le workflow `windows-release-build.yml` accepte `expected_sha`, `version`,
`signed_release=true` et `expected_signer_thumbprint`. Son chemin signé exige
un déclenchement propriétaire sur `main`, `expected_sha` égal au HEAD courant
de `main`, ainsi qu'un certificat PFX et son mot de passe déjà provisionnés
par le circuit autorisé. Il publie une release signée : ne pas le déclencher
pour ce laboratoire sans autorisation de publication distincte. Le workflow
`prepare-signed-engine-candidate.yml` ne signe rien : il prépare un candidat
depuis une release signée existante et demande notamment le SHA, la version,
l'empreinte approuvée du signataire, le SHA-256 du moteur signé et une
approbation propriétaire explicite. Aucun de ces workflows ne produit
actuellement un moteur signé pour le SHA de PR ci-dessus sans action externe.

Une file et une identité séparées peuvent théoriquement être obtenues par un
appairage distinct au worker local : D1 local séparé, identifiant et jeton
générés pour ce seul worker, configuration et journaux distincts. Cela ne
prouve pas la coexistence des processus. Le superviseur natif prend le mutex
machine `Global\MEL.Companion.Desktop.v2` : une deuxième instance native ne
peut pas être considérée comme indépendante, même dans une autre session
Windows. Le moteur lit
`%LOCALAPPDATA%\MEL\computer.json`, utilise le mutex de session
`Local\MEL.DevExecutor` et peut démarrer le bridge historique si
`dev_executor_enabled` est actif. Le programme `MEL-Computer-Setup.ps1` peut
aussi modifier le lanceur du dossier Startup de l'utilisateur, même quand
`MEL_COMPANION_STARTUP=0` ; ne pas l'utiliser sous le compte de production.

Le chemin le plus simple à qualifier sans modifier la production est une
**machine virtuelle Windows isolée** (ou un autre PC), avec son propre profil,
sa propre copie du dépôt et son propre worker local. Une VM possède son propre
espace de noms de mutex ; elle doit aussi disposer localement d'Ollama et du
modèle au digest autorisé. L'Ollama `127.0.0.1` de l'hôte n'est pas celui de
la VM. Vérifier d'abord que le Companion de production reste actif et que
les ressources de la VM suffisent.
L'appairage doit cibler explicitement `http://127.0.0.1:17693` dans ce
contexte et utiliser uniquement le mot de passe de laboratoire. L'installeur
propose par défaut l'URL de production : ne jamais accepter cette valeur.
Cette procédure de coexistence et les appels Windows n'ont pas été exécutés ;
elle ne constitue pas encore une autorisation de lancer la mission.

Pour la première mission physique, conserver les deux SHA : le SHA worker
approuvé et le HEAD de la branche cible. Le checkout local du moteur doit être
au SHA worker ; le worktree de la correction part du SHA cible. Collecter les
identifiants de mission et commandes, leurs états `PENDING`, `RUNNING` et
`SUCCEEDED`, le SHA et le parent du commit local, les deux résultats de test,
et l'état du job MEL. Ne pas publier de jeton ou de configuration. Un commit
local n'est pas une CI exacte et la mission ne doit pas être déclarée
`DONE_VERIFIED` sur cette seule preuve.

## Arrêt

Révoquer d'abord toute autorisation de test encore active :

```powershell
Invoke-RestMethod "$base/api/permissions/v1/max3/authorization" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"action":"revoke","confirm":true}'
Invoke-RestMethod "$base/api/gen2/autonomy/max" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"enabled":false}'
```

Arrêter ensuite le seul processus Wrangler lancé pour ce laboratoire.
Supprimer le répertoire de laboratoire choisi uniquement après vérification
de son chemin et si ses données de test ne sont plus nécessaires. Ne toucher
ni à l'installation Companion ni aux données de production.

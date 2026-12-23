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
# Remplacer par le SHA exact de la branche MAX3 à qualifier.
$sha = '8da54a23afb0b30fd7ba30323468130854633b69'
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

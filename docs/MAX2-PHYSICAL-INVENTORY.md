# MAX2 : inventaire physique Windows en lecture seule

Ce protocole est un **inventaire**, pas une qualification opérationnelle.
Il ne lance ni le tokenizer, ni une inférence, ni une consultation GPT ; il
ne modifie ni l'installation ni les processus. Le chemin temporaire du probe
ci-dessous est une entrée historique de diagnostic, pas un chemin de
distribution. Si ce fichier manque, arrêter sans télécharger ni exécuter
automatiquement un autre binaire.

Lorsque le fournisseur est activé, il est transmis à la décomposition et au
codeur. Il reste toutefois facultatif dans `runMax2LocalCandidateStep` ; le
dispatch Teacher emprunte un autre chemin. L'absence de préflight n'est donc
pas encore interdite sur tous les chemins. Le Companion refuse le préflight
non qualifié : les réponses synthétiques des tests ne rendent pas ce parcours
opérationnel.

## Prérequis

- Une copie Git propre de la branche PR, au SHA exact communiqué dans le
  handoff, avec Python 3 et Git disponibles.
- Ollama local démarré, version et modèle correspondant aux références
  contrôlées indépendamment. Aucun chargement de modèle n'est provoqué.
- Pour l'artefact historique : run `51409053895`, artefact `17694709605`.
  Les empreintes ci-dessous ne valent que pour les octets et la DLL indiqués.
- Aucun secret, contenu de conversation ou prompt ne doit être publié.

Dans PowerShell, depuis la racine de la copie Git **déjà vérifiée**, remplacer
uniquement `<SHA_DU_HANDOFF>` par le SHA complet communiqué pour ce passage :

```powershell
$ErrorActionPreference = 'Stop'
$sha = '<SHA_DU_HANDOFF>'
$probe = Join-Path $env:TEMP 'max2-probe-17694709605\max2-native-tokenizer-probe.exe'
$dll = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\lib\ollama\libllama.dll'
$gguf = Join-Path $env:USERPROFILE '.ollama\models\blobs\sha256-60e05f2100071479f596b964f89f510f057ce397ea22f2833a0cfe029bfc2463'
$receipt = Join-Path $env:USERPROFILE ("max2-inventory-" + [guid]::NewGuid().ToString('N') + ".json")
$output = & python scripts/max2-physical-inventory.py `
  --source-sha $sha `
  --model 'qwen2.5-coder:7b' `
  --model-digest 'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364' `
  --ollama-version '0.40.25' `
  --executable $probe `
  --executable-sha 'e15f0d9dbf98dd7621cf1a13a744c00330a88fbf902af284140fad1c993ee752' `
  --dll $dll `
  --dll-sha '8f80c8718d043a112e12764414fb029e28d07d851f153950bff930e780f393f6' `
  --gguf $gguf `
  --gguf-sha '60e05f2100071479f596b964f89f510f057ce397ea22f2833a0cfe029bfc2463'
$exitCode = $LASTEXITCODE
$output | Set-Content -LiteralPath $receipt -Encoding UTF8 -NoClobber
Write-Host "Exit: $exitCode"
Write-Host "Receipt: $receipt"
$output
```

Le calcul de l'empreinte du GGUF lit l'intégralité de ses octets et peut
prendre du temps. Le script refuse un HEAD différent, un arbre de travail
sale, une empreinte ou une version différente, une réponse locale invalide
ou une redirection HTTP. Un échec produit un reçu `status: ERROR` et un code
de sortie `1` ; conserver son code sans publier les chemins personnels.

## Interprétation et preuves à transmettre

Un code de sortie `0` et le schéma `mel.max2.physical-inventory/v1`
attestent uniquement les comparaisons effectuées pendant cet inventaire.
Le reçu contient le SHA source, le digest du modèle, les empreintes des trois
fichiers, l'empreinte du template et l'allocation observée. `NOT_OBSERVED`
signifie que le modèle n'était pas résident ; ce n'est pas une allocation.
`OBSERVED` est un instantané, pas une preuve d'allocation pour une commande
ultérieure. Les champs `preflight_authorized`, `operational_qualification` et
`inference_performed` restent tous `false`.

Transmettre le SHA exact, le code de sortie et le reçu après vérification
qu'il ne contient pas de données personnelles. Signaler toute différence
sans la corriger sur le PC. Aucune restauration n'est nécessaire : aucune
installation n'a été tentée.

## Observations physiques rapportées le 23 décembre 2026

Le reçu Companion `85e72f4f-5bcf-4e81-b3a2-d26cc1c7232b` rapporte un
Authenticode valide, signé Ollama Inc., pour `ollama.exe` (44 255 112 octets,
SHA-256 `78b3535503c3a79d6b8cd6eb1ae5819497b31b4ce73eac458a7c0bb1be1130ff`)
et `libllama.dll` (4 907 912 octets,
SHA-256 `8f80c8718d043a112e12764414fb029e28d07d851f153950bff930e780f393f6`).
Les `FileVersion` étaient nulles ; la version CLI/serveur `0.40.25` a été
rapportée séparément.

L'archive officielle GitHub `ollama-windows-amd64.zip` de la
[release `v0.40.25`](https://github.com/ollama/ollama/releases/tag/v0.40.25)
a été téléchargée et son SHA-256
`200af8fb0c11526e1f35fff6302edd18908e571da77d30a228eeed49a73b0ec1`
vérifié contre la release. Les empreintes et tailles des membres `ollama.exe`
et `lib/ollama/libllama.dll` de cette archive correspondent aux valeurs
rapportées ci-dessus. Cette comparaison ne vérifie pas l'état actuel du PC.

Le contrôle `cd03c659-c1f7-4d02-b4b4-9e3d0a49bead` rapporte le tokenizer
GGUF `gpt2`, la pré-tokenisation `qwen2` et un contexte déclaré de 32 768.
Le SHA-256 physique du blob, calculé séparément, est
`60e05f2100071479f596b964f89f510f057ce397ea22f2833a0cfe029bfc2463`
pour 4 683 074 048 octets. L'absence de modèle dans `/api/ps` lors de ce
contrôle ne démontre aucune allocation.

Lors d'un autre essai avec inférence, le reçu
`bc95288a-b7a3-40e0-aac4-880b968a7917` rapporte une allocation de 16 384
tokens, `prompt_eval_count=32` et `eval_count=1`, avec un seul modèle chargé.
C'est une observation ponctuelle, ni un plafond universel ni une preuve
d'admission préalable. Les exports DLL rapportés ne qualifient pas l'ABI.
Le détail de ces observations figure dans le commentaire
[#8007944036](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4399#issuecomment-8007944036).

Restent notamment à qualifier séparément : distribution et rollback signés,
verrouillage des fichiers, rendu effectif du template, fixtures 37 et 39
tokens, allocation fraîche corrélée, admission sans inférence préalable,
reprise et consultation GPT explicitement autorisée. Ce protocole ne
remplace pas ces essais et ne doit pas servir à activer le preflight.

## Contrat logiciel de confiance, non déployé

Le validateur Node `validateMax2TrustedTokenizerArtifact` accepte un
enregistrement JSON canonique UTF-8 `mel.max2.tokenizer-trust/v2`. Celui-ci
contient `reference`, `qualification`, `manifestSha256`, `notBefore` et
`notAfter`. Il exige deux signatures Ed25519 détachées et deux clés publiques
distinctes : la signature de publication porte sur les octets exacts de
l'enregistrement ; la signature de qualification porte sur les octets UTF-8
`mel.max2.tokenizer-qualification/v2`, suivis d'un octet nul puis de ces mêmes
octets d'enregistrement. L'empreinte signée du manifeste est comparée aux
octets effectivement analysés.

Des clés distinctes ne prouvent pas à elles seules l'indépendance des
signataires. Leurs identités et leurs rôles doivent être établis hors du
paquet. Ce contrat n'est pas intégré au circuit de signature Authenticode,
à l'installeur ou au runtime ; aucune clé de confiance de production ni
qualification générale n'est fournie. Il ne prévient pas une substitution
des fichiers après validation.

Le build du probe à partir des sources distantes exige désormais les commits
exacts `ExpectedOllamaCommit` et `ExpectedLlamaCommit` et refuse un répertoire
`_source` préexistant. Le workflow épingle ces valeurs pour sa version
d'Ollama ; une nouvelle version exige de nouvelles références vérifiées. Ces
contrôles ne signent ni ne qualifient le binaire produit.
Le probe refuse également toute entrée supérieure à 16 Mio et tout résultat
annoncé supérieur à 1 048 576 tokens par mode. Ces plafonds ne sont pas un
budget de contexte ni une autorisation d'inférence.

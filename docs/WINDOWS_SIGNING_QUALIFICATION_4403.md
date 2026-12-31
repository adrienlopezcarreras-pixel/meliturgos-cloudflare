# Qualification de la chaîne de signature Windows (#4403)

Statut : **implémenté et testé (Node)** ; **non qualifié physiquement** pour l'approbation locale par opération et l'isolation du compte ; **non déployé**.

Signataire unique : `scripts/sign-windows-release.ps1` (Authenticode PowerShell, SignTool non requis). Aucun second signeur.

- `scripts/windows-signing-qualify.ps1` : lecture seule du certificat existant (aucune signature, export, création ni modification). Produit un reçu `mel.windows-signing-qualification.v1` lié au SHA source.
- `scripts/ci/windows-signing-receipt.mjs` : valide le reçu et classe l'artefact. Un certificat autosigné n'est jamais « distribuable comme signé » (`SIGNED_LOCAL_TRUST_ONLY` au mieux).
- `tests/windows-signing-receipt.test.mjs` : tests.

## Faits qualifiés physiquement (par ChatGPT/Companion)

`CN=VIA Local Code Signing`, autosigné, expire 09/12/2027, RSA CNG, Microsoft Software Key Storage Provider, ExportPolicy None, chaîne locale valide sans contrôle de révocation, PowerShell 5.1 FullLanguage sous Adrien, non élevé. SignTool absent.

## Non qualifié

- Approbation locale effective par opération (à coordonner avec #4409).
- Isolation : le même compte détient le certificat ; la clé non exportable empêche le vol, pas l'usage. Un PowerShell général sous ce compte pourrait signer. Exigence #4409 : identité Windows dédiée sans accès à la clé de signature.

## Commande de qualification physique (lecture seule)

Prérequis : dépôt extrait au HEAD courant de #4403, GitHub CLI authentifié en
lecture et empreinte vérifiée localement du certificat autorisé. Ne pas utiliser
un autre certificat si l'identité est ambiguë. La commande ne signe rien.

```powershell
$ErrorActionPreference = 'Stop'
$sha = (gh pr view 4403 --repo adrienlopezcarreras-pixel/meliturgos-cloudflare --json headRefOid --jq .headRefOid).Trim()
if ($LASTEXITCODE -ne 0 -or $sha -cnotmatch '\A[0-9a-f]{40}\z') { throw 'HEAD_PR_NON_VERIFIE' }
$localSha = (git rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $localSha -cne $sha) { throw 'CHECKOUT_NON_CONFORME' }
$status = git status --porcelain
if ($LASTEXITCODE -ne 0 -or $status) { throw 'CHECKOUT_NON_CONFORME' }
$thumbprint = '<EMPREINTE_MAJUSCULES_VERIFIEE_LOCALEMENT>'
$receipt = Join-Path $env:TEMP ("mel-signing-receipt-{0}.json" -f [Guid]::NewGuid().ToString('N'))
if (Test-Path -LiteralPath $receipt) { throw 'RECU_EXISTANT' }
.\scripts\windows-signing-qualify.ps1 -ExpectedSignerThumbprint $thumbprint -SourceSha $sha -OutFile $receipt
@'
import { readFileSync } from 'node:fs';
import { validateSigningReceipt } from './scripts/ci/windows-signing-receipt.mjs';
const [file, sourceSha, signerThumbprint] = process.argv.slice(2);
const receipt = JSON.parse(readFileSync(file, 'utf8'));
console.log(JSON.stringify(validateSigningReceipt(receipt, { sourceSha, signerThumbprint })));
'@ | node --input-type=module - $receipt $sha $thumbprint
if ($LASTEXITCODE -ne 0) { throw 'RECU_INVALIDE' }
$headAfter = (gh pr view 4403 --repo adrienlopezcarreras-pixel/meliturgos-cloudflare --json headRefOid --jq .headRefOid).Trim()
if ($LASTEXITCODE -ne 0 -or $headAfter -cne $sha) { throw 'SHA_MODIFIE_PENDANT_QUALIFICATION' }
$localSha = (git rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $localSha -cne $sha) { throw 'SHA_MODIFIE_PENDANT_QUALIFICATION' }
$status = git status --porcelain
if ($LASTEXITCODE -ne 0 -or $status) { throw 'CHECKOUT_NON_CONFORME' }
Write-Output "SHA_QUALIFIE=$sha"
```

Résultat attendu : `export_policy = None`, `provider = Microsoft Software Key Storage Provider`, `chain_valid_local = true`, `elevated = false`, `code_signing_eku = true`, `local_operation_approval/account_isolation = NOT_QUALIFIED`.
Succès : reçu accepté par `validateSigningReceipt`, `trust_level =
LOCAL_SELF_SIGNED` pour ce certificat, deux qualifications à `false` et SHA
inchangé. Le reçu contient notamment le nom du compte : conserver l'original
dans un support protégé et expurger les données personnelles avant partage.
Ces vérifications ne prouvent ni signature, ni approbation par opération, ni
isolation du compte, ni confiance publique. L'écriture du reçu est locale ;
aucune clé n'est utilisée et aucune signature n'est autorisée par cet essai.

## Preuve physique intégrée (signature réelle)

Via ChatGPT/Companion, reçu `676c3207-06b2-4b12-aca4-790ec05b5745` (déclaré par l'appareil, non attesté indépendamment) : un script PowerShell temporaire signé avec `CN=VIA Local Code Signing`, `Set-AuthenticodeSignature` SHA256, relecture `Get-AuthenticodeSignature` : Valid / Valid, signataire conforme, sans horodatage, fichier supprimé. SHA-256 avant `7CCF00D6…E049AF`, après `81100AC5…46C675`.
Cela ne qualifie ni un EXE, ni la chaîne release exacte, ni l'approbation locale, ni l'isolation. Le compte Companion actuel peut signer : PowerShell Copilot général reste fermé (#4409) jusqu'à isolation qualifiée.

## Approbation par opération

`scripts/ci/windows-signing-approval.mjs` : approbation HMAC liée au SHA-256 de l'artefact, à l'empreinte du signataire et au SHA source, durée ≤ 10 min, usage unique (nonce). La clé HMAC doit résider hors du compte de signature (canal d'approbation propriétaire, à fournir avec #4409). Tant que ce canal n'est pas qualifié physiquement, `local_operation_approval` reste `NOT_QUALIFIED`.

## Prochaine qualification via ChatGPT

Exécuter `windows-signing-qualify.ps1` (commande ci-dessus) au SHA exact du commit de la branche ; joindre le reçu JSON à la PR. Vérifier ensuite sous une identité Windows dédiée non administratrice que la clé CNG exacte ne peut pas être ouverte, avec contrôle positif sur une clé jetable appartenant à cette identité. Ne jamais tenter une signature avec la clé physique pour démontrer un refus : un accès inattendu pourrait réellement produire une signature.

## Registre persistant des approbations (`windows-signing-ledger.mjs`)

Implémenté et testé (Node uniquement) : consommation atomique par fichier créé en exclusivité (`wx`), persistante après redémarrage, révocation (`revokeApproval`), rejet de l'expiration, du rejeu et de toute discordance artefact/signataire/SHA source ; une validation en échec ne consomme pas le nonce ; une consommation interrompue (fichier vide) reste consommée (échec fermé) ; `verifyLedger` rapporte les enregistrements interrompus ou corrompus sans les libérer. Tests entre processus (redémarrage et course de 8 processus : un seul gagnant). Le dossier du registre et la clé HMAC doivent être inaccessibles au compte de signature (à qualifier avec #4409).

## Raccordement au signataire : implémenté, non qualifié physiquement

Autorisé par le propriétaire (uniquement pour renforcer le contrôle d'approbation). `scripts/sign-windows-release.ps1`, en mode `-UseCurrentUserCertificate`, exige `-OperationApprovalFile`, `-OperationApprovalKeyFile`, `-OperationApprovalLedgerDir` et `-OperationSourceSha`, puis appelle `scripts/ci/windows-signing-gate.mjs` (`consumeApprovalPersistent`) **avant** toute utilisation de la clé ; absence → `WINDOWS_SIGN_OPERATION_APPROVAL_REQUIRED`, refus → `WINDOWS_SIGN_OPERATION_APPROVAL_REFUSED`. Aucun mode, interrupteur ni variable d'environnement ne contourne ce contrôle (`tests/windows-signing-signer-contract.test.mjs`). L'approbation est liée à `ExpectedStageProofSha256`, à l'empreinte du signataire et au SHA source. Le mode PFX n'utilise pas la clé locale et n'est pas concerné.

Testé : contrat textuel Node (ordre gate → signature, un seul site de signature). **Non exécuté** : la fixture Windows hébergée (`tests/windows/local-store-signing.ps1`, mise à jour avec des approbations jetables sur ses 3 appels positifs) et le workflow `windows-release-build` n'ont pas encore tourné sur ce SHA ; aucune signature réelle n'a été faite par l'agent.

**Inventaire des appelants à adapter (mode clé locale)**
- `tests/windows/local-store-signing.ps1` : 10 appels ; les 3 appels qui doivent réussir (paquet fixture, moteur seul, moteur préservé de la chaîne) devront fournir une approbation fixture jetable ; les autres échouent avant l'usage de la clé. Les scripts copiés dans la chaîne (`build`/`verify`) ne signent pas.
- `.github/workflows/windows-release-build.yml` (≈l.861–871) : cas de rejet via `$params` (aucune signature attendue), à vérifier après le changement ; les appels des l.941 et 950 utilisent le mode PFX, hors périmètre.
- `.github/workflows/max3-qualification-signing.yml` : compare seulement les scripts au SHA, n'appelle pas le signataire.
- `tests/windows/test_via_initial_signing_contract.py` : contrat textuel du signataire, à mettre à jour avec le nouveau paramétrage.

**Qualification restante** : signature d'un EXE de test avec approbation réelle (via ChatGPT/Companion, après autorisation), isolation du compte (#4409), chaîne release complète. Rien de cela n'est fait.


## Qualification d'isolation CNG en CI hébergée (26 décembre)

La fixture Windows crée un certificat RSA Software KSP non exportable dans
CurrentUser/My. Avant la première signature de la fixture, un compte Windows
non administrateur distinct, créé uniquement sur le runner GitHub hébergé,
vérifie son SID effectif, la présence du certificat public seul, l'absence du
certificat dans son magasin personnel et sa capacité à ouvrir sa propre clé
CNG jetable. Il essaie ensuite d'ouvrir le nom exact de la clé CNG de la fixture
dans le même fournisseur et le même scope utilisateur ; une exception
cryptographique est obligatoire. Le compte principal retrouve la même clé
avant les tests Authenticode existants. Un délai borné et un nettoyage du compte
et des fichiers sont imposés. Aucun export de clé privée, aucune signature
sous le compte secondaire, aucun certificat physique et aucune release.
Marqueur attendu : `WINDOWS_SIGNING_CNG_CROSS_ACCOUNT_ISOLATION=PASS`.
La preuve réelle reste conditionnée au succès du job Windows sur ce commit ;
elle ne constitue pas une qualification du PC de production ou du canal
d'approbation propriétaire.


## Arbitrage de consommation/révocation

Les deux opérations réservent le même fichier `decisions/<nonce>` via
création exclusive. Une décision existante, y compris interrompue, ne peut
être récupérée ni effacée automatiquement. Les anciens fichiers
`consumed/<nonce>` et `revoked/<nonce>` restent pris en compte et sont
conservés pour l’audit. Si la consommation gagne, la révocation ultérieure
renvoie explicitement `SIGNING_APPROVAL_REVOCATION_TOO_LATE` (elle ne peut
pas annuler une utilisation déjà autorisée) ; si la révocation gagne, aucune
consommation n’aboutit. Les processus des deux opérations testent la même
nouvelle version, sans mélange avec d’anciens writers. La CI teste la course
avec des processus distincts sur Linux et Windows, sans certificat physique.

La primitive couvre l’arbitrage entre processus coopérants et l’interruption
processus ; elle ne qualifie pas les ACL réelles, un compte privilégié,
la persistance après coupure de courant, ni le canal propriétaire. Le
signataire ne doit pas être exécuté avec un registre non protégé ou une
ancienne version du writer. Aucune signature physique n’est autorisée.

## Validation stricte du canal d'approbation local

Le vérificateur exige désormais, comme l'émetteur, une clé binaire d'au
moins 32 octets et un MAC hexadécimal canonique de 64 caractères. Le CLI
refuse les clés hexadécimales tronquées ou malformées avant toute
consommation et rejette les arguments dupliqués, inconnus ou incomplets.
Les tests exécutent réellement le CLI : aucune décision n'est créée en
cas de refus, puis une approbation correcte est consommée exactement une
fois. Aucune signature n'est effectuée par ces tests.

Limite à conserver dans la qualification physique : le gate HMAC actuel
lit le fichier de clé dans le contexte du signataire. Un processus qui
peut lire cette même clé peut également produire un HMAC. Ce mécanisme
prouve donc la liaison et l'anti-rejeu, mais ne prouve pas une autorité
propriétaire indépendante du compte de signature. La séparation effective
du canal d'approbation et du signataire, ainsi que les ACL du registre,
doivent encore être qualifiées. Aucune modification du certificat
propriétaire, du signataire ni du poste physique dans ce lot.

## Approbation propriétaire asymétrique v2 (remplace le gate HMAC)

Le gate du signataire local n'accepte plus les approbations HMAC v1 ni
les fichiers de secret symétrique. Cette compatibilité est conservée
uniquement dans les primitives de registre historiques et leurs tests.
Le nouveau gate exige une signature Ed25519, une clé **publique** SPKI
PEM et son empreinte SHA-256 DER SPKI, épinglée indépendamment. Le
signataire ne reçoit jamais la clé privée d'approbation. L'émetteur
isolé utilise `issueOwnerApproval` ; le vérificateur utilise
`consumeOwnerApproval` et le registre durable existant, sans repli v1.

Le transcript signé lie le hash du manifeste, l'empreinte Authenticode,
le SHA source, le nonce, la fenêtre d'au plus dix minutes et le mode
exact : ENGINE_ONLY, PRESERVE_SIGNED_ENGINE ou VIA_INITIAL_ENGINE.
Le mode de préservation lie aussi le hash exact du moteur déjà signé ;
le mode VIA initial lie le hash de l'approbation d'examen indépendante
existante. Les contrôles spécifiques de VIA sont conservés. En mode
release normal, le SHA source fourni doit également correspondre à
celui du manifeste déjà vérifié. Il n'existe aucun contournement par
variable d'environnement, ni pour un ancien reçu HMAC, ni pour la CI.

Migration des appelants locaux, **avant tout usage** :
- `OperationApprovalFile` : JSON v2 signé par l'autorité propriétaire.
- `OperationApprovalKeyFile` : fichier PEM **public uniquement**.
- `OperationApprovalOwnerPublicKeySha256` : nouvelle empreinte SHA-256
  de la clé publique, issue d'une configuration propriétaire protégée,
  non sélectionnée librement par le processus qui demande la signature.
- `OperationApprovalLedgerDir` et `OperationSourceSha` : registre durable
  et SHA exact comme auparavant. Ne pas effacer l'ancien registre.

La fixture GitHub hébergée génère une clé Ed25519 éphémère dans le seul
processus émetteur ; aucun fichier de clé privée n'est créé. Elle
exécute le garde réel, un refus d'opération et de provenance, puis les
signatures Authenticode et la relecture du paquet avec le certificat
CNG jetable. Les tests Node exécutent le CLI et des processus séparés
pour les rejets, la consommation concurrente, la révocation et le rejeu.

Limite : une empreinte transmise librement par un appelant non fiable
ne prouve pas l'autorité propriétaire. L'identité de cette empreinte,
son stockage indépendant, l'isolation du compte signataire, le registre,
la clé CNG physique et les appelants externes doivent être provisionnés
et qualifiés avec le coordinateur/#4409. Aucun changement de cette PR,
aucune clé physique, signature propriétaire, fusion ni déploiement.
Les anciens appelants non migrés échouent volontairement avant usage
de la clé ; ne pas réactiver le chemin HMAC pour les débloquer.

### Lecture bornée des approbations et confidentialité des erreurs

Le garde Node ne lit que des fichiers réguliers à lien physique unique :
PEM public limité à 1024 octets et JSON signé limité à 4096 octets.
L'identité et les métadonnées du handle ouvert sont comparées avant et
après une lecture bornée ; les liens physiques multiples, les entrées
malformées et les changements détectés sont refusés avant consommation.
Le journal ne contient que les codes d'erreur internes, jamais les octets
invalides d'un JSON ni les messages de lecture du système. Les tests
du CLI utilisent des fichiers et des clés Ed25519 jetables, vérifient
l'absence de registre créé lors des refus puis la consommation unique
d'une autorisation intacte. Aucune signature Authenticode n'est réalisée
par ces tests Node. Ces contrôles ne qualifient ni les ACL physiques ni
l'origine indépendante du pin et ne constituent pas une défense complète
contre un écrivain autorisé sur le répertoire parent.

### Intégrité du registre anti-rejeu et des révocations

Avant toute réservation, écriture ou lecture du registre, ses répertoires
et leurs ancêtres existants sont contrôlés : un lien symbolique ou une
jonction vers un autre répertoire est refusé. L'existence d'une entrée de
nonce est déterminée sans suivre un lien : une entrée suspecte ne libère
jamais le nonce. La lecture d'audit est limitée aux fichiers réguliers à
lien unique et à 4096 octets, avec vérification du handle avant/après.
Les décisions non objets, révocations malformées et conflits sont
rapportés comme corrompus ; une revendication incomplète reste bloquée.
Une révocation corrompue ne peut plus être annoncée comme réussie par un
nouvel appel idempotent. Aucun enregistrement n'est effacé ou réparé.

Les compteurs de verifyLedger sont des nombres d'entrées, pas des
preuves de validité cryptographique : consulter aussi les listes
interrupted/corrupt. Les tests de régression utilisent une jonction
(Windows) ou un lien symbolique (Linux), un lien physique et des entrées
corrompues dans des répertoires jetables. Le contrôle par chemins reste
une mitigation, non une défense atomique contre un écrivain privilégié.
ACL, identité du signataire, provenance du pin et emplacement réel du
registre restent à qualifier indépendamment.

### Approbation positive sous un SID Windows distinct (fixture)

Le scénario positif de signature du paquet hébergé utilise une
approbation v2 émise par un deuxième compte Windows local jetable non
administrateur. Le même processus PowerShell contrôle son SID et le refus
d'ouverture de la clé CNG exacte avant de lancer, avec environnement
minimal, l'émetteur Node copié en lecture seule. La clé Ed25519 privée
éphémère n'est jamais exportée ; seul le JSON signé, son PEM public et
son pin sont remis au compte signataire. Le garde et le signataire
Authenticode existants doivent consommer cette approbation et valider
l'EXE, l'updater et le moteur conservé avec le pin autorisé, sans modifier
le manifeste ou les données. Le compte et les fichiers temporaires
sont supprimés. Le marqueur
WINDOWS_SIGNING_OWNER_DISTINCT_SID_APPROVAL_USED=PASS n'est émis
qu'après la relecture des signatures et des hash.

Ce contrôle ne remplace ni la provenance indépendante du pin physique
ni une séparation de privilèges contre un administrateur du runner ;
aucun certificat, compte ou artefact propriétaire n'est concerné.
La qualification nécessite la CI Windows native du SHA exact.

Le run natif 51957877749, job 160644591925, a confirmé le premier
WINDOWS_SIGNING_CNG_CROSS_ACCOUNT_ISOLATION=PASS mais a échoué lors
de la seconde interrogation de la clé après Authenticode avec
WINDOWS_SIGNING_ISOLATION_CNG_REQUIRED. La condition composite
ne permettait pas d'identifier le champ défaillant ; un handle mis
en cache est une hypothèse, non une cause native démontrée.

La fixture conserve désormais le nom de la clé CNG avant Authenticode,
ouvre ce nom via le fournisseur exact après signature, revérifie les
propriétés de non-exportabilité et compare modulus/exposant publics
à ceux du certificat. Aucune clé privée n'est exportée. Le second
compte reçoit toujours le même nom, doit échouer à ouvrir la clé et
produire une approbation Ed25519 indépendante de cette clé. La nouvelle
CI native doit encore confirmer l'ensemble ; aucun certificat physique
n'est sollicité.

## Transition explicite du certificat local (rotation)

`-RotatePublisher -EngineOnly -UseCurrentUserCertificate` est une opération distincte, jamais un repli du mode normal. Elle exige `-InstalledExe` pointant sur l'ancien hôte EXE signé et valide, `-PreviousSignerThumbprint`, `-ExpectedPreviousHostSha256`, une nouvelle empreinte Authenticode différente et le manifeste/source exacts. L'hôte doit être extérieur au stage, local et sans liens, son hash et son ancien signataire sont relus avant le gate et avant la signature. L'opération `ROTATE_ENGINE_ONLY` utilise le même garde Ed25519 et le registre durable; `publisherRotationFingerprint({previousSignerThumbprint,previousHostSha256,signerThumbprint,artifactSha256,sourceSha})` (module d'approbation canonique) calcule son `reviewApprovalSha256`. Le gate dérive lui-même ce digest à partir des entrées contrôlées; il rejette un digest fourni librement, un mode normal ou VIA, une identité antérieure différente, un manifeste différent, une approbation expirée ou rejouée. Le mode normal conserve l'égalité de l'éditeur installé. Le signataire unique et tous les contrôles Authenticode restent inchangés.

Le résultat de rotation est un moteur signé sur copie de qualification, jamais une installation ni une autorisation de publication. La seconde opération `PRESERVE_SIGNED_ENGINE` nécessite une autorisation distincte avec le hash exact de ce moteur, puis la chaîne canonique de finalisation et de relecture. La confiance du nouveau certificat auto-signé doit être provisionnée séparément dans un environnement isolé et explicitement approuvé; aucun changement de magasins de confiance n'est effectué par le signataire. L'empreinte publique de l'autorité doit rester protégée; l'appelant ne peut pas substituer un pin non approuvé. Le changement de confiance côté installation/production nécessite une qualification distincte, jamais le remplacement automatique de l'ancien signataire. La fixture native hébergée utilise deux certificats jetables et des copies du paquet; aucun certificat du propriétaire n'est utilisé.

## VIA ONE 6.0.13 · Revue de l’hôte seul sous STOP

Le mode `VIA_HOST_ONLY` couvre exclusivement l’hôte non signé de 17 150 464 octets
issu de la construction privée 52820016418, artefact 18270800037. Le moteur
1.5.53 intégré doit rester identique. Un autre build, y compris de la même
version commerciale, nécessite sa propre revue. La demande
[#4415](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4415#issuecomment-8232692103)
ne vaut pas décision. Ce mode ne donne aucun droit de publication, d’installation ou d’activation.

### Parcours de la demande de signature de qualification

Le propriétaire peut confier l’analyse à un worker GPT. Le mandat de lecture
s’arrête à la préparation du dossier et au classement des réserves. L’autorité
indépendante garde la maîtrise de sa décision et de sa révocation. Le droit
d’utiliser la clé Authenticode reste chez MEL-Signature. Aucun changement de
session, résultat de CI ou rapport GPT ne transfère ce droit.

| Étape | Responsable et trace attendue | Si la preuve manque |
| --- | --- | --- |
| 1. Identifier | Le préparateur rapproche l’EXE, les 33 ressources et le dossier avec le [service de revue](#service-local-de-revue-documentaire). | Conserver le fichier intact. Une lecture du dossier seul ne vérifie pas les octets locaux. |
| 2. Instruire | Le worker classe les réserves. L’opérateur voit tous les constats et contrôle séparément Defender et la confiance de l’éditeur. | Fournir le rapport avec ses limites. Interdire toute inférence de confiance sur le PC à partir de la VM. |
| 3. Mandater | Le propriétaire consigne le périmètre, le réviseur ou service acceptant la mission, la séparation réelle avec préparateur et signataire, le canal privé et le responsable de la révocation. | Conserver la demande en attente sur [#4415](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4415#issuecomment-8233959268). |
| 4. Décider | L’autorité examine les preuves originales et peut refuser, ajourner ou faire attester son avis pour cet hôte seul. Elle vérifie les protections de la politique machine et du registre durable. | Arrêter en l’absence d’avis attesté, en cas de révocation ou de doute sur la séparation des accès. |
| 5. Autoriser | Le propriétaire, dans MEL-Approbation, contrôle le lot et émet son autorisation ponctuelle avec le contrat v2 dans la fenêtre valide de l’avis. | Ne pas réutiliser un reçu antérieur ou substituer un rapport à l’avis. |
| 6. Signer et relire | MEL-Signature emploie le chemin protégé déjà existant, sur copie isolée uniquement. Conserver le reçu des octets avant et après. | En cas d’échec, isoler la copie et préserver le journal. Aucune relance automatique. |

La demande porte sur l’hôte dont le SHA-256 est
`aacc894aab48f321bc071c8f7681b908aac268a39466d50dad6b45ebea981c79`.
L’hôte `b9d1ca23…` traité antérieurement et ses autorisations sont hors périmètre.
La version de revue ne lance ni VIA ni un moteur autonome. Elle conserve STOP
et ne sait pas attester à distance son état sur le poste.

Le [registre de l’autorité de décision](VIA_AUTHORITY_6013.md) permet à un
opérateur distinct de consigner le mandat, la décision et la révocation.
Il conserve les contrôles du mode hôte seul. La console locale ne peut pas
s’attribuer une identité de réviseur.

### Service local de revue documentaire

Depuis une copie contrôlée du dépôt avec Node 22, fournir le dossier privé
`VIA-6.0.13-revue-independante-aacc894a` extrait dans un répertoire local isolé,
sans autre écrivain. Les 52 pièces et l’index doivent être inchangés. Dans cet
exemple, `$dossier` et `$exe` désignent des chemins locaux absolus. Le second
argument est facultatif. Aucune installation de dépendances n’est nécessaire.

```powershell
node .\tools\via-one\via-review.mjs "$dossier" "$exe"
```

- `EVIDENCE_CHECKED` indique la lecture de l’instantané. Seuls
  `host_bytes_checked=true` et `resources_checked=33` confirment la comparaison
  directe avec les octets de l’EXE. Le lecteur utilise les décalages du manifeste.
- Le lecteur recoupe les empreintes des EVTX, les cinq paires XML, les relevés
  Defender et les 33 journaux TAP. Il ne fait ni nouveau scan, ni décodage
  natif EVTX, ni test serveur. Les trois protections désactivées sur la seconde
  VM et le résultat `UnknownError` du moteur sur la VM restent visibles.
- Le rapport sort en JSON. Le code de sortie 0 indique la fin du contrôle
  documentaire. Le code 2 indique un refus de lecture ou de protocole.
  `HOLD` s’applique au droit de signature dans toutes les sorties de ce service.
  Le vérificateur de signature de #4431 reste seul compétent pour son propre contrôle.
- Sur Windows, lancer `tools/via-one/Test-ViaReviewPrerequisites.ps1` en lecture
  seule, dans une session où la politique d’exécution le permet. Sans paramètre,
  le script indique la présence des trois noms de valeurs dans la vue 64 bits.
  `-ApprovalModulePath` vérifie les octets du module local. `-EnginePath` vérifie
  une copie externe exacte du moteur signé, extension .ps1, sans le lancer.
  Le système peut consulter les services normaux de validation de certificats.
  `NAMES_PRESENT` ne vérifie pas les données, les droits ou le registre durable.
  `NOT_CHECKED` signifie que le fichier correspondant n’a pas été fourni.
  Un module différent, un certificat non reconnu ou une politique absente
  demandent un examen distinct. Ne modifier aucun magasin de confiance.

#### Intégration du worker et suivi par l’autorité

Un orchestrateur local lance `node tools/via-one/via-review.mjs --worker` avec
les mêmes chemins. Il lit la première ligne JSON, transmet uniquement cette
tâche au worker, écrit sa réponse compacte sur l’entrée standard puis la ferme.
Il conserve la tâche et le rapport final en privé. Le worker renvoie
`via.gpt.observations.v1`, le même `case_id`, le même `facts_sha256` et une
liste `priorities` de un à trois codes proposés. Toute autre donnée est refusée.
L’outil n’ouvre aucun port et ne sélectionne aucun fournisseur de modèle.
`WORKER_RESPONSE_RECEIVED` signifie que la réponse a été contrôlée, sans
attester l’identité du modèle. La lecture des pièces est répétée avant acceptation.
Le service n’a pas besoin des clés Windows.

Un opérateur séparé peut héberger `collectReview(readFacts, requestWorker, authority)`
dans son processus de confiance. Il fixe les trois dépendances hors requête.
`readFacts` rappelle `inspectEvidence` sur les chemins isolés. Le transport
`requestWorker` reçoit le seul objet de tâche. L’opérateur borne ses transports
et conserve le journal privé. Sans autorité, le rapport est disponible immédiatement.
Le connecteur facultatif d’état suit ce contrat.

- `currentIdentity()` rend à chaque lecture l’identité publique Ed25519
  administrée par l’opérateur, avec l’empreinte SHA-256 des octets SPKI DER,
  le périmètre `VIA_ONE_6013_REVIEW_STATUS`, la période et l’état de révocation.
  Un retrait doit être visible à la relecture. Le dossier, le terminal de
  commande et le worker n’ont aucun paramètre pour enregistrer une identité.
- `requestStatus` reçoit le rapport complet et une demande aléatoire liée à
  son empreinte. L’opérateur retourne une notification de suivi signée dans
  son propre domaine. Les états admis sont `DEFERRED`, `DECLINED`, `REVOKED`
  et `REVIEW_ON_FILE`. Ce dernier confirme uniquement la présence d’un dossier.
  `EXTERNAL_STATUS_VERIFIED` décrit la notification à l’instant du contrôle.
  La session expire en quinze minutes et ne consomme qu’une réponse par étape.
  Toute reconnexion demande un nouvel échange. Cette durée documentaire est
  distincte des dix minutes maximales de l’autorisation du propriétaire.
- Cette interface n’installe aucune identité et ne remplace ni l’avis original,
  ni son attestation sur le poste, ni le registre durable. Le mandat, la
  séparation des opérateurs et la révocation en conditions réelles doivent être
  qualifiés sur l’environnement retenu. Les clés des tests sont jetables.

La CI de revue vérifie les contrats sur les deux systèmes. Ses cas synthétiques
ne contiennent ni le dossier privé ni le candidat. Une revue de ce dernier exige
l’accès aux pièces originales. Conserver le SHA du code, les sorties et leurs
empreintes séparément du journal de signature.

### Examen et autorités

- Le [manifeste](../tools/via-one/evidence/via-host-6.0.13-stage.json)
  lie l’EXE, les 33 ressources CLR, le moteur, le certificat et la provenance.
  Le SHA-256 des octets exacts du document est
  `3a94c3ca00499bece9e945bcdcd40a1f1dcaafe7cdb1df861b9473963c7c06a7`.
  La copie de qualification isolée contient un seul fichier, avec son nom d’origine.
  La preuve `external-signing-stage.json` dans le dossier parent doit être identique
  au manifeste. Le ZIP et l’original de revue restent intacts.
- L’avis indépendant est un document UTF-8 compact, sans BOM ni saut de ligne,
  de schéma `via.one.host-only-review.v1`. Le réviseur y lie sa référence, sa fenêtre
  UTC, le nonce de l’opération et l’identité complète du lot. Les champs exacts sont
  vérifiés dans `assertViaHostReview`. Son empreinte doit provenir d’un canal
  indépendant. Toute modification du document invalide le rapprochement.
- Le mode exige une politique protégée en lecture seule pour les deux comptes.
  Le signataire lit, sans les créer, les valeurs publiques
  `OwnerPublicKeySha256`, `IndependentReviewSha256` et `LedgerDirectory` sous
  `HKLM\SOFTWARE\MEL\WindowsSigning\VIA_HOST_ONLY` dans la vue Windows 64 bits.
  Seule l’autorité habilitée, indépendante des préparateurs et du signataire, peut
  y attester la décision reçue et la révoquer. La sécurité dépend de cette séparation,
  des ACL et d’un registre durable unique. Le code ne prouve pas l’identité du réviseur
  ni la protection physique de cette configuration. Une valeur fournie seulement
  par le demandeur est insuffisante. L’absence de politique bloque l’opération.
- MEL-Approbation emploie le contrat propriétaire v2, avec le texte exact de l’avis
  dans `viaHostReview`, son empreinte dans `reviewApprovalSha256` et celle du moteur
  signé dans `signedEngineSha256`. Le nonce commun à l’avis et à l’opération ne peut
  être consommé qu’une fois. La fenêtre du propriétaire dure dix minutes au maximum
  et doit être entièrement comprise dans celle de l’avis. Une autorisation moteur,
  de rotation ou de paquet Companion est inapplicable.

### Contrôles de MEL-Signature

Le sélecteur `ViaHostOnly` du signataire Windows exige le certificat de l’utilisateur
désigné et exclut le PFX, le mélange de modes et les fichiers supplémentaires.
Le fichier `ViaHostEngineFile` est une copie de référence externe du moteur signé.
Le signataire vérifie son identité avec la ressource intégrée et exige sa validité
Authenticode sur le poste, avec l’éditeur épinglé. Le contrôle de l’EXE s’effectue
sur les octets du fichier, sans chargement de l’assembly. Les empreintes et bornes
des ressources proviennent de la lecture indépendante de la table CLR de cette compilation.

La politique, l’inventaire et les deux fichiers sont de nouveau contrôlés après
consommation par le registre et lors de la relecture. Le dossier doit rester isolé
de tout autre écrivain pendant l’opération. Une interruption ou un échec après
consommation ne libère jamais le nonce. Le fichier éventuellement modifié reste
en quarantaine, sans nouvelle tentative automatique.

Le reçu `via.one.host-only-readback.v1` rapporte les deux SHA-256 de l’hôte,
le moteur, l’éditeur, les décisions et le contrôle des 33 ressources. La relecture
exige un contenu original identique hors champs Authenticode et table de certificats.
Elle n’atteste ni du futur ZIP ni de Defender. Les contrôles Windows sur le poste
destinataire, l’analyse du ZIP final et de l’EXE signé, la contre-analyse indépendante,
la recette native et les décisions de diffusion restent séparés.

### Portée des essais

Les tests Node utilisent des clés jetables avec des avis expirés depuis 2000.
Les essais Windows propres à VIA vérifient les refus avec un fichier inerte, avant
la création du certificat jetable de la suite Companion. La réussite de cette suite
ne qualifie aucune clé réelle, l’admission physique de l’hôte ou sa publication.

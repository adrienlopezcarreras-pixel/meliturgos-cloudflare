# MAX3 : laboratoire local isolé

**Mode Companion laboratoire indisponible :** dans les sources de cette
branche, les options `--lab`, `--max3-lab` et `MEL_LAB_MODE=1` refusent le
démarrage du lanceur natif. Le moteur PowerShell refuse également `-Max3Lab`
et `MEL_LAB_MODE=1`. Ces refus ne
s'appliquent pas nécessairement aux versions déjà installées : ne pas les
lancer avec ces options. Aucun mode de coexistence n'est qualifié.
Les commandes ci-dessous ne constituent pas une procédure de démarrage
Companion isolé ; ne pas les utiliser pour lancer une mission physique.

Le contexte natif distingue les chemins et mutex prévus pour la production
et le laboratoire. Il impose au laboratoire une URL locale et un préfixe
d'identité exacts, neutralise Startup et refuse les auxiliaires non isolés.
Les jonctions, les processus et l'appairage ne sont pas encore qualifiés :
ces protections n'autorisent pas le démarrage.
Le moteur PowerShell utilise lui aussi un contexte de chemins et de
configuration ; son bridge historique est interdit en contexte laboratoire.
Les propositions signées, le pipe d'observation, l'actualisation automatique
et le moteur d'image sont également désactivés dans ce contexte.
Une primitive native de confinement des enfants est proposée ci-dessous ;
elle n'est pas raccordée au démarrage réel.

### Confinement des enfants : primitive non activée

Le job Windows anonyme impose la fin de tous ses descendants à la fermeture
du dernier handle et limite le nombre de processus actifs à 16, sans option
breakaway. Le processus est créé suspendu et sans héritage de handles ; son
association au job est contrôlée avant la reprise. En cas d'échec, l'enfant
est terminé, sans démarrage hors job. L'environnement est reconstruit par
liste positive, sans copier les secrets du parent, avec un PATH système,
un répertoire temporaire, HOME/APPDATA et une configuration Git dédiés.
Les dossiers doivent déjà exister dans un arbre NTFS contrôlé. L'image doit
être dans cet arbre ou être exactement Windows PowerShell du système.
Le test Windows emploie uniquement un EXE de fixture, un enfant et un
petit-enfant, vérifie les valeurs de contexte et les arguments, l'absence
de variables ambiantes, leur appartenance au même job puis leur fin à la
fermeture du job. Il n'exécute ni moteur Companion ni commande de production.

La primitive `StopAndConfirm()` ajoute un arrêt explicite et borné du job :
`TerminateJobObject`, puis lecture de `ActiveProcesses` via
`QueryInformationJobObject` jusqu'à zéro (10 secondes maximum). Le verrou
interdit un nouveau lancement pendant l'arrêt et le handle est fermé en
toute issue. Une erreur, un délai dépassé ou une fermeture sans lecture
confirmée ne produit pas de preuve positive ; seul un arrêt déjà confirmé
est idempotent. La fermeture kill-on-close reste le filet de sécurité.
La fixture native conserve le test de fermeture et ajoute un second job
réel avec un enfant et un petit-enfant, vérification de leur sortie,
refus de relance et marqueur `MAX3_NATIVE_CHILD_STOP_CONFIRMED_OK` obligatoire
sur le runner Windows sous compte non administrateur. Les tests de structure
locaux ne prouvent pas cette exécution Windows ; elle doit être confirmée
par la CI du commit. Ce mécanisme reste une primitive de durée de vie,
non raccordée à l'autorité STOP du moteur complet.

Un job est un mécanisme de durée de vie, **pas** un sandbox d'accès :
il ne prouve pas l'isolement de jeton/compte, des chemins face à une course,
des clés, du réseau, ni l'absence de services externes. Le code de démarrage
réel reste fermé, la preuve de signature et d'appairage reste requise.

Le lancement interne d'un enfant exige désormais une empreinte SHA-256
attendue explicite (64 hexadécimaux minuscules), issue à terme d'une preuve
indépendante. L'image est ouverte sans suivre les points de réanalyse, sans
partage écriture/suppression, et ses ancêtres sont ouverts de la racine vers
la feuille sans partage suppression. Le hash est calculé sur ce handle
(128 Mio maximum) ; dans le laboratoire un seul lien physique est permis.
Les handles restent ouverts jusqu'à l'assignation du processus suspendu et
sa reprise, puis sont libérés. La fixture calcule l'empreinte du binaire
inert original avant copie, refuse l'absence ou la discordance de SHA,
vérifie l'échec de l'ouverture en écriture et des renommages image/parent
pendant le lease, puis la libération des handles. C'est une mitigation
ciblée de substitution ordinaire, pas une preuve de signature, d'identité
du signataire, de protection contre un compte privilégié ou un mapping
mémoire existant, ni d'intégrité des DLL/scripts/espaces Git chargés après
le lancement. La provenance de l'empreinte n'est pas encore raccordée à
un registre d'approbation et le démarrage du laboratoire reste refusé.

Le transport HTTP laboratoire n'utilise plus le proxy système ni les
redirections, cookies ou identifiants Windows ambiants. L'adresse est
strictement `http://127.0.0.1:17693` même si le contexte est modifié ;
les seules opérations sont heartbeat/résultat en POST, commandes et
contrôle d'autorité en GET, sans corps pour GET. Le préfixe du device
et le format du Bearer issu de l'appairage sont vérifiés avant tout
envoi. Le corps de réponse est borné à 2 Mio avec timeout de 1 à 20 s.
Le test Windows contactera un serveur HTTP factice sur le port exact,
tentera une redirection et imposera un proxy factice, vérifiera l'absence
de transfert vers ce dernier, les données UTF-8 et le refus d'une
réponse surdimensionnée. Cette protection ne qualifie pas l'origine du
Bearer ni l'appairage séparé ; aucune instance laboratoire ne démarre.

Le contexte natif rejette maintenant, en lecture seule, une racine laboratoire
non canonique/non locale, un point de réanalyse dans ses ancêtres ou dans
les chemins de configuration/moteur, et les mauvais types de fichiers.
Cette première vérification ne crée rien et ne ferme pas les courses de substitution.
Le contrôle natif de stockage suivant est désormais disponible **en lecture seule** :
il exige deux SID de comptes distincts, le SID effectif du compte laboratoire,
un volume local fixe NTFS, le propriétaire du laboratoire pour chaque entrée,
une DACL protégée à la racine et des ACE d'autorisation limitées à ce compte
et à SYSTEM (accès complet du compte laboratoire). Il refuse les points de
réanalyse, les ACE inconnues, les répertoires/fichiers de type incorrect, et,
via le handle de chaque fichier, tout nombre de liens physiques différent de 1.
Le parcours est borné à 4 096 entrées ; un échec d'accès ou de lecture refuse
le contrôle.

La commande dédiée `--max3-lab-storage-check <SID_LAB> <SID_PRODUCTION>`
est traitée avant toute initialisation de production et quitte avec code 0
uniquement après ces contrôles **et** la vérification du jeton natif
du processus (avant et après le contrôle ACL), code 2 sinon. Les jetons
administrateur, UAC filtrés ou impersonés sont refusés même lorsque
l'arbre NTFS serait accepté par l'inspecteur ACL seul. Elle ne crée
ni répertoire, ni configuration, ni processus enfant. Les SID doivent provenir d'une
identification réellement indépendante des deux comptes, pas d'une valeur
inventée ; la commande n'atteste pas leur provenance. Elle exige les fichiers
de configuration et moteur déjà présents, sans lire leur contenu.
La fixture Windows utilise uniquement un répertoire temporaire, un SID
synthétique distinct et des fichiers sans secrets. Elle ne prouve pas une
isolation multi-comptes réelle ni une absence de privilèges administrateur.
La vérification est ponctuelle : les courses de substitution, la création
sécurisée, le confinement des enfants et les autorisations restent à qualifier.
Le refus de démarrer reste actif.

L'absence de déploiement et de mutation des données ou secrets de production
est un prérequis, pas une propriété déjà démontrée. Ce laboratoire ne démontre
pas à lui seul l'accès de Companion ou l'exécution du codeur MiMo.
Le codeur prévu sur la base MAX3 actuelle est `mimo-v2.6:9b-q4_K_M` ; son digest et son utilisation réelle sont à qualifier, sans réutiliser les anciens reçus Qwen.

### Préparation de l'appairage indépendant (sans mise en service)

`src/max3/lab-pairing.js` contient un point d'entrée de worker **distinct,
non importé par le worker principal**. Il n'est pas déployé. Ce composant
d'appairage ne sert aucune commande de travail. Il exige un binding local
`LAB_DB` et refuse un environnement contenant `DB` ou les identifiants
MEL ordinaires. Le nom du binding ne prouve pas sa destination physique :
une D1 locale dédiée et son absence d'accès à la production sont à
qualifier indépendamment avant de le lancer. Le point d'entrée n'est
accessible que par les routes POST de preuve, confirmation et réconciliation à
l'origine exacte du laboratoire. Le worker ordinaire refuse désormais la
namespace entière `max3-lab-` dans l'association et l'authentification
device, avant consommation du code, écriture ou lecture des credentials.

La préparation opérateur devra fournir séparément aux deux identités un
secret aléatoire de 32 octets à usage unique et un ticket exact : identifiant
d'appairage (32 hex), device laboratoire (80 caractères max), SHA source
(40 hex), expiration UTC en ms (10 min max) et nonce client (32 octets).
Le secret et le Bearer dérivé ne sont jamais sérialisés dans les requêtes ou
réponses HTTP. Le secret n'est pas persisté dans la base. Les variables de
composition du worker sont `MAX3_LAB_PAIRING_ENABLED`,
`MAX3_LAB_PAIRING_ID`, `MAX3_LAB_PAIRING_DEVICE_ID`,
`MAX3_LAB_PAIRING_SOURCE_SHA`, `MAX3_LAB_PAIRING_EXPIRES_AT` et
`MAX3_LAB_PAIRING_SECRET` ; elles ne doivent pas être reprises de la
production, ni exposées en ligne de commande ou dans les journaux.

Le transcript HMAC-SHA-256 est l'UTF-8 du tableau JSON compact
`[schema,origin,purpose,pairing_id,device_id,source_sha,expires_at,nonce]`,
avec schema `mel.max3.lab-pairing/v1` et origin `http://127.0.0.1:17693`.
Les domaines distincts sont `worker-proof`, `device-confirmation`,
`device-token` et `worker-confirmed-halted`. Les preuves utilisent l'hex
minuscule ; le token utilise Base64URL sans padding. Le client de référence
JS vérifie la preuve du worker avant d'établir la confirmation, et le reçu
authentifié après enregistrement. Les trois écritures D1 (reçu unique,
device et clé d'état) appartiennent à un même batch, avec refus des
tickets rejoués ou identifiants déjà présents : aucune réassociation,
aucun unhalt, aucune
commande, aucun grant implicite. Le hash SHA-256 du token et une clé HMAC dérivée réservée à la lecture
d'état sont conservés dans la base dédiée ; le token brut ne l'est pas.
Le device est enregistré en STOP, sans capacités, chemins,
applications, heartbeat ou permission locale. Après le commit et le
calcul HMAC, la confirmation relit l'association HALTED exacte et vérifie
l'identifiant de tentative et le timestamp qu'elle vient d'enregistrer,
ainsi que la validité du ticket. Une mutation du device, du marqueur, du
reçu ou de la clé d'état, ou une expiration, supprime la réponse de succès
sans annuler ni rejouer le commit déjà durable. Deux régressions SQLite
couvrent ces cas ; le résultat incertain impose la réconciliation
distincte, pas une nouvelle confirmation. La preuve reste un instantané
et ne constitue pas un verrou sur les mutations ultérieures.

Les tests SQLite couvrent les scopes erronés, la preuve falsifiée, la
concurrence, l'interruption transactionnelle et l'absence de mutation après
refus. Cette preuve d'appairage ne qualifie ni le stockage DPAPI du client
Windows, ni la provenance indépendante du SHA ou du secret, ni les
opérations ultérieures. Un relais local pourrait retransmettre les preuves ;
un transport de commandes authentifiant requêtes et réponses sans exposer
le Bearer à un faux peer reste à raccorder et à qualifier. Un résultat HTTP
perdu après confirmation doit être réconcilié par lecture du reçu de la base
dédiée, jamais par réassociation automatique. Aucun démarrage Companion
laboratoire, activation MAX3, installation ou mutation production n'est
autorisé.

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

## Reproduction du worker sur Windows : NO_GO

La procédure précédente activait MAX3 dans le worker local et appelait le
contrôle MAX ; elle est retirée car aucune activation n'est autorisée à ce
stade. L'essai historique ci-dessus ne vaut pas autorisation de reproduction.
Il n'existe pas encore de commande de démarrage ou d'activation qualifiée
pour ce laboratoire. Préparer une procédure séparée seulement après preuve
de l'isolation, qualification des prérequis et autorisation explicite du
propriétaire ; ne pas modifier le `computer.json` de production.

## Paquet de qualification et limites de coexistence

L'action Git exige le moteur `1.5.52` ou supérieur ; la version réellement
installée sur le PC n'est pas connue ici. Le moteur de cette branche n'est
pas qualifié ni signé comme release Windows. Depuis le checkout au SHA exact,
préparer **sans installer ni exécuter** une archive source distincte :

```powershell
$lab = Join-Path $env:USERPROFILE 'max3-lab'
$sha = '0a24e2dadcd7abb115fd206954e736a753b2233d'
if ((git rev-parse HEAD) -cne $sha) { throw 'SHA historique incorrect.' }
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

### Signature de qualification sans publication : état et prérequis

Le build local existant `scripts/build-windows-release.ps1 -Sign` peut
techniquement construire et signer un paquet sans appeler le job GitHub qui
publie une release. Il signe le moteur **avant** de l'intégrer à l'EXE, puis
signe les autres fichiers. Ce chemin exige un PFX autorisé et son mot de passe
fournis par le circuit de signature approuvé, ainsi qu'une empreinte de
signataire approuvée indépendamment. Il n'a pas été exécuté pour ce
laboratoire : aucun paquet signé ni empreinte signée finale ne sont disponibles.
Ne pas copier une clé ou un secret de production dans le laboratoire sans
autorisation du propriétaire. La présence ou l'absence des secrets GitHub
ne peut pas être déterminée avec les permissions de cette session : l'API
de listing répond 403.

Sur Windows, le propriétaire peut d'abord exécuter ce prédiagnostic **en
lecture seule**, depuis le checkout propre de laboratoire au SHA indiqué :

```powershell
Set-Location "$lab\repo"
if ((git rev-parse HEAD) -cne $sha -or $sha -cne '0a24e2dadcd7abb115fd206954e736a753b2233d') { throw 'SHA incorrect.' }
$changes = @(git status --porcelain)
if ($LASTEXITCODE -ne 0 -or $changes.Count -ne 0) { throw 'État Git invalide ou checkout modifié : arrêter.' }
$installed = Join-Path $env:LOCALAPPDATA 'MEL\MEL-Companion.exe'
.\scripts\inspect-windows-release-signing.ps1 -InstalledExe $installed
```

Cette inspection ne signe ni n'installe rien ; elle ne lit pas la clé privée.
`matching_key_present_not_exercised` indique seulement qu'un certificat avec
clé privée correspondante est visible dans le magasin de l'utilisateur, pas
que la clé peut signer ni que son utilisation est approuvée. Une empreinte
observée n'est pas une approbation indépendante. Transmettre uniquement les
états du rapport, jamais la clé, les mots de passe ou les configurations.
Le test interne `-FixtureOnly` a réussi sous PowerShell sur Linux ; ce n'est
pas une vérification du magasin de certificats Windows.

Après approbation explicite du propriétaire pour ce SHA et ce signataire,
un opérateur autorisé disposant du PFX peut utiliser le build `-Sign` dans
un checkout Windows dédié, propre et vérifié au SHA ci-dessus, sans toucher
au Companion installé et sans publier de release. Le script recrée
`.windows-release` dans ce checkout : ne jamais l'exécuter dans le répertoire
de production. Les variables de signature doivent être fournies localement
par le circuit autorisé, sans affichage ni transmission en conversation.
Le paquet produit doit ensuite passer les vérifications Authenticode et
`scripts/verify-windows-release.ps1`, avec une empreinte de signataire et
un SHA-256 du moteur signé approuvés indépendamment. Cette possibilité
conditionnelle n'est pas un paquet déjà signé ni une autorisation de lancer
le moteur sur le PC de production.

Le stage non signé du run `51454283617` contient déjà un EXE compilé avec le
moteur non signé. Signer seulement son fichier moteur ne produit donc pas un
EXE contenant les mêmes octets signés. Le mode local `-EngineOnly` peut
signer un moteur après ses contrôles, mais ne recompile pas cet EXE : ne pas
présenter ce stage comme un paquet complet prêt à installer.

La proposition `max3-qualification-signing.yml` et son précontrôle
`scripts/ci/max3-qualification-signing-preflight.mjs` sont dans la branche de
la PR. Ils ne constituent pas encore un workflow de confiance opérationnel :
GitHub doit disposer du workflow sur la branche par défaut, et son
environnement protégé doit être configuré **avant** tout secret ou lancement.
La proposition indépendante est la
[PR #4403](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4403),
en brouillon. Après revue, le propriétaire peut la rendre prête, obtenir les
contrôles et approbations exigés par GitHub et autoriser sa fusion dans
`main`. Ne pas fusionner la PR MAX3 pour cette seule raison.

Après revue de ce changement séparé, l'administrateur doit configurer
l'environnement `max3-qualification-signing` dans
[Settings → Environments](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/settings/environments)
avec le propriétaire comme seul approbateur obligatoire, l'interdiction du
contournement administrateur et une seule règle de branche sélectionnée :
`main` (type branche, pas de wildcard ni de tag). Le certificat autorisé
peut ensuite être fourni par le circuit approuvé, uniquement comme secrets
**de cet environnement** :
`MAX3_QUALIFICATION_PFX_BASE64` et `MAX3_QUALIFICATION_PFX_PASSWORD`. Ne pas
créer ces noms comme secrets de dépôt et ne pas modifier les secrets de
production. La décision d'utiliser le certificat appartient au propriétaire.
Si les règles imposent l'interdiction d'auto-approbation, ce workflow ne
pourra pas être approuvé par son déclencheur : ne pas affaiblir la protection.

Une fois le workflow de confiance et l'environnement effectivement en place,
le propriétaire peut le déclencher depuis
[Actions → MAX3 qualification signing](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/workflows/max3-qualification-signing.yml)
sur `main` avec le HEAD exact de la PR #4401, la version native et l'empreinte
de signataire approuvée indépendamment. Avant d'approuver le job protégé,
l'approbateur doit examiner le code et vérifier que le SHA affiché est bien
celui revu. Le contrôle refuse notamment un autre acteur, un `main` non
protégé, un HEAD de PR différent, un environnement sans approbation du
propriétaire, autorisant un contournement administrateur ou ouvert à d'autres
branches. Il refuse aussi des scripts de construction/signature différents de
ceux du `main` de confiance.
Après l'approbation, le job relit la configuration de l'environnement et
l'historique GitHub de l'exécution : une seule approbation du propriétaire
pour l'identifiant de cet environnement est requise. Une relance (`rerun`)
est refusée ; lancer une nouvelle exécution à approuver.

Depuis PowerShell, après ces seuls prérequis, le déclenchement équivalent est :

```powershell
$sourceSha = '<SHA_HEAD_PR_4401_REVU>'
$approvedSigner = '<EMPREINTE_SIGNATAIRE_APPROUVEE>'
if ($sourceSha -cnotmatch '^[0-9a-f]{40}$' -or $approvedSigner -cnotmatch '^[0-9A-F]{40}$') { throw 'Approbations exactes manquantes.' }
gh workflow run max3-qualification-signing.yml --repo adrienlopezcarreras-pixel/meliturgos-cloudflare --ref main -f "source_sha=$sourceSha" -f 'version=2.3.25' -f "expected_signer_thumbprint=$approvedSigner"
if ($LASTEXITCODE -ne 0) { throw 'Déclenchement refusé.' }
```

La version doit être remplacée uniquement si elle correspond à la version
native du SHA revu. L'approbation du job se fait dans l'exécution Actions
correspondante, après contrôle des paramètres. Ne pas remplacer les valeurs
entre chevrons par des valeurs simplement observées sans approbation.

Le job signe le moteur avant la compilation de l'EXE, contrôle les
signatures, le manifeste et les octets du moteur embarqué, puis produit
l'artefact `MEL-MAX3-qualification-<version>-<source_sha>`, sans release ni
déploiement. Son `qualification-proof.json` contient les empreintes calculées ;
elles doivent encore être revues indépendamment avant utilisation. Le workflow
proposé n'a pas été déclenché, l'environnement n'existe pas actuellement et
aucun paquet signé n'a été produit.

### Coexistence sur le PC réel : pas encore autorisée

Un opt-in de laboratoire devra isoler ensemble le mutex, le dossier de
configuration et les journaux, l'identité et la file de commandes ; conserver
le comportement de production par défaut ; empêcher toute modification du
dossier Startup et tout usage des pipes, clés et services globaux de
production ; et conserver les contrôles d'autorité, d'arrêt, de signature et
de sérialisation des actions sur le poste. Il faudra notamment traiter le
bridge `DevExecutor`, les chemins `%LOCALAPPDATA%\MEL` codés en dur et les
canaux VIA, puis prouver les refus et la coexistence sur Windows.

Ce mode n'est pas implémenté ni testé. Changer uniquement le nom du mutex
ou lancer directement le PowerShell avec une autre variable d'environnement
ne suffit pas et contournerait les garanties du superviseur natif. Aucun
second moteur ne doit donc être lancé sur le PC de production à ce stade.
Une VM ou un autre PC reste l'isolement disponible à étudier, mais le paquet
signé, l'appariement et les autorisations y restent eux aussi préalables.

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
Un éventuel appairage, après qualification et autorisation, devra cibler
explicitement le worker local isolé et utiliser uniquement des secrets de
laboratoire. L'installeur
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

Aucune commande d'arrêt ou de mutation n'est qualifiée pour une instance
active. Faire identifier explicitement l'instance et les autorisations par
le propriétaire avant toute intervention ; ne toucher ni à l'installation
Companion ni aux données de production.

## Réconciliation avec MAX3
La branche de base `e1ca58dc530cb43af6004151adb4a83b6b0d9bf3` est intégrée dans la branche de laboratoire. L'ancien bloc de lancement (y compris les variables de modèle désormais modifiées) reste retiré : ne pas le restaurer. Les trois contrôles statiques du refus C#/PowerShell passent sur les sources combinées. Le laboratoire, l'isolation du poste, la compilation Windows et la qualification physique restent NO_GO jusqu'aux preuves requises.

## Client d'appairage Windows (lot de qualification)

`scripts/max3-lab-pairing-client.ps1` est une bibliothèque sans exécution
implicite. Elle vérifie la preuve et le reçu du worker, dérive localement
le jeton, puis construit une enveloppe DPAPI CurrentUser à entropie dédiée
au ticket. Aucun secret brut n'est transmis ni enregistré, et aucun fichier,
service, processus, démarrage automatique ou configuration de production
n'est modifié. Un reçu perdu ou une erreur après confirmation impose une
réconciliation en lecture seule, jamais un renvoi automatique.

Le test de CI Windows utilise un ticket synthétique, un serveur HTTP
uniquement loopback et une base SQLite en mémoire. Il compare le hash du
jeton déprotégé dans le même compte au hash inscrit dans la base par le
worker, rejette une preuve/une entropie/un reçu modifiés et vérifie que le
device demeure HALTED. Ce test n'établit pas l'indépendance réelle des
comptes ou d'une VM, ni la provenance de l'opérateur ou du binaire.
L'intégration de l'enveloppe au stockage qualifié et de sa lecture après
l'expiration du ticket, la réconciliation et le transport signé de chaque
commande restent à implémenter et à qualifier. Aucun lancement autorisé.


## Réconciliation d'une confirmation incertaine

En cas de réponse perdue après le commit D1, le client reste bloqué. Un
appel explicite séparé de `Resolve-Max3LabPairingClient` peut interroger
`/api/max3/lab/pairing/reconcile` **dans la fenêtre du ticket initial**.
Il génère un challenge aléatoire de 32 octets et signe le transcript
d'appairage prolongé par ce challenge (domaine `device-reconcile`).
Le worker vérifie le ticket et ce HMAC, puis lit par JOIN le reçu, le
device et la clé d'état correspondants dans un même instantané SQL. Il
exige l'identité, le SHA,
le nonce et le hash du token exacts, une inscription HALTED sans mutation
ni heartbeat/capacité/grant, et le timestamp de confirmation valide.
Il ne crée même pas de table. Le reçu de réconciliation signe le même
challenge avec le domaine `worker-reconciled-halted` ; un ancien reçu
de confirmation, ou celui d'un autre challenge, est refusé. Après le
calcul HMAC asynchrone, il relit la même génération (dont attempt_id
et confirmed_at) et revalide l'expiration avant de publier la preuve.
Le test SQLite modifie l'état HALTED, l'identité ou la génération après
la première lecture et exige un refus sans écriture de réconciliation.
Un second test expire le ticket à la lecture finale. Cette preuve reste
un instantané et ne garantit pas l'immuabilité après la dernière lecture.

Un échec de lecture, un reçu introuvable, modifié ou expiré ne prouve
pas un échec d'appairage ; **aucune réémission automatique n'est autorisée**.
Le test Windows supplémentaire simule une réponse 503 après le commit
réel du worker en mémoire, puis vérifie la récupération explicite par
trois requêtes exactement (proof, confirm, reconcile), le hash du token
DPAPI et l'unicité de la ligne HALTED. Aucun test de cette fixture ne
démarre un Companion ou une instance réelle ni ne valide la persistance
de son stockage. La réconciliation après expiration exige un processus
opérateur distinct non encore qualifié.


## Lecture de qualification de l'enveloppe après expiration

La bibliothèque peut valider une enveloppe DPAPI déjà établie, sans
refaire l'appairage. `Test-Max3LabEnrolledCredential` exige les octets
exacts et un enregistrement **fourni par une autorité indépendante**
(schéma mel.max3.lab-enrollment-evidence/v1 : empreintes de l'enveloppe
et du token, reçu, identité, SHA, nonce, expiration, SID laboratoire et
SID production distincts). Le compte Windows effectif doit correspondre
au SID lab. La fonction refuse les propriétés inattendues, les droits
ajoutés, l'origine non conforme, une empreinte erronée et tout token
ne correspondant pas au hash attendu. Elle déprotège les octets en
mémoire avec DPAPI CurrentUser ; les efface, ne renvoie que le hash,
et ne délivre jamais une autorisation d'activation.

L'expiration n'est contournée pour aucun HMAC, endpoint ou appairage :
la lecture locale utilise seulement le transcript historique pour
retrouver l'entropie DPAPI. Le test Windows emploie le vecteur expiré
dès 1970, vérifie que le ticket reste invalide pour l'appairage, puis
valide sa seule enveloppe exacte ; il tente des SID, SHA, droits et
octets modifiés. Le second SID est synthétique dans cette fixture.
La provenance indépendante de l'enregistrement opérateur, sa
persistance protégée, le confinement des handles de fichiers, la
lecture runtime du token et la qualification à deux comptes réels
restent NO_GO. Le résultat porte explicitement
`independent_authority_verified=false`.

### Credential DPAPI laboratoire : persistance locale explicite

Le client d'appairage expose désormais `Save-Max3LabEnrolledCredential` et
`Read-Max3LabEnrolledCredential` (aucun appel automatique). Les wrappers
dérivent LocalApplicationData du compte Windows effectif ; le seul fichier
admissible est `MEL-Max3-Lab/lab-credential-v1.json`. Le dossier doit déjà
exister avec un propriétaire et une DACL protégée limités au SID laboratoire
et SYSTEM ; aucun provisioning, secret de production ou `computer.json`
n'est accepté par ce chemin. Le fichier contient uniquement l'enveloppe DPAPI,
pas le jeton en clair, et sa taille et son SHA-256 sont bornés et contrôlés.

Le stockage natif ouvre les ancêtres locaux NTFS sans suivi de reparse point
ni partage suppression, contrôle leurs handles et la DACL brute du handle
racine, exige un SID Windows effectif distinct du SID production approuvé.
Le fichier est créé une seule fois (CreateNew, DACL explicite protégée, aucun
partage, Flush(true)), puis relu via un handle sans suivi de reparse, sans
partage écriture/suppression, sans hardlink, avec DACL exacte et SHA attendu.
Lecture et réouverture revalident ensuite effectivement DPAPI et l'inscription
HALTED fournie séparément, sans retourner le jeton et sans pouvoir activer.

Aucun écrasement ou effacement de fichier existant : une interruption entre
création et flush peut laisser un fichier incomplet, et le lecteur le refuse.
Ne jamais rejouer la création ou le pairing pour « réparer » un résultat
incertain. Réconciliation explicite et investigation nécessaires. Le test
Windows utilise une racine NTFS jetable et des secrets purement synthétiques
pour la persistance, la relecture, les refus SID/DACL, les hardlinks, les
jonctions et les fichiers incomplets. Le fichier de production factice reste
inchangé. Ce test n'établit pas la séparation entre deux comptes physiques,
la preuve du signataire, le confinement réseau, ou le démarrage autorisé.

Le code C# est une bibliothèque à compiler/qualifier sur Windows et ne doit
être chargé que depuis un artefact de provenance indépendante qualifiée.
Les primitives AtRoot sont réservées à la composition de confiance et aux
fixtures ; aucun chemin ou record fourni par un client HTTP ne constitue une
autorité. Les leases ne protègent pas d'un compte privilégié ou déjà
compromis, ni toutes les mutations NTFS possibles par ce compte. Le verrou
de démarrage reste actif.

### Qualification avec deux identités Windows distinctes (CI hébergée)

La CI Windows hébergée exige une nouvelle fixture au scénario d'appairage
normal. Elle crée un compte local temporaire non administrateur à mot de
passe aléatoire, exclusivement sur le runner GitHub jetable (triple garde
GITHUB_ACTIONS / RUNNER_ENVIRONMENT / RUNNER_OS), et retire exactement ce
SID en fin de test. Aucune activation ou modification de compte sur une
machine propriétaire ou auto-hébergée. La fixture est explicitement ignorée
hors runner hébergé ; un job qui exige cette preuve échoue si le runner
adéquat n'est pas disponible.

Dans une racine d'essai sous CommonApplicationData, le second SID peut lire
un fichier témoin hors du dossier laboratoire. Le processus enfant vérifie son
SID effectif et l'absence de rôle administrateur, puis doit échouer à ouvrir
le credential laboratoire en lecture et en écriture. Un contrôle DPAPI
positif pour ce second utilisateur précède l'épreuve de déchiffrement
CurrentUser avec **le vrai ciphertext synthétique et l'entropie exacte** de
l'autre compte ; celle-ci doit être refusée. Le compte laboratoire vérifie
ensuite à nouveau son credential. Aucun token n'est affiché.

Le marqueur `MAX3_LAB_CROSS_ACCOUNT_WINDOWS_ACL_DPAPI_OK` est exigé par le
harnais Node et remonté au journal de CI. Il ne prouve pas l'absence d'accès
administrateur, les droits du compte physique, la garde du signataire, le
confinement de tout le runtime ou l'installation de MAX3.

Correction du premier essai multi-comptes : job 160545587018 (run 51926503940)
refus du `Process.Start` credentialé « The parameter is incorrect », avant
exécution du processus enfant. La fixture utilise maintenant un fichier
PowerShell synthétique sous l'ACL racine témoin (second compte en lecture/
exécution uniquement), lancé par une ligne courte bornée à 700 caractères.
Pas de modification de politique d'exécution ou de privilèges. Le succès
réel du nouvel essai reste obligatoire.

Second essai multi-comptes (run 51926749391, job 160546364801) :
le processus sous le compte secondaire a démarré, mais PowerShell a reçu
un nom de fichier littéral au lieu du chemin .ps1 attendu. Correction du
formatage de la ligne de commande et nouveau contrat statique vérifiant
explicitement le chemin entre guillemets. Aucun contrôle NTFS/DPAPI
contourné ; la qualification multi-comptes reste en attente.


### Garde de provenance de la base d’appairage

Le worker HTTP dédié refuse tout binding ou secret non déclaré, y compris les
jetons GitHub/R2 et les identifiants ordinaires. Il exige désormais
`MAX3_LAB_DB_ID` (64 hexadécimaux, non nuls) et une identité préprovisionnée
hors du worker dans la base dédiée : table `max3_lab_database_identity`,
ligne `singleton=1`, champs `lab_id`, `scope='MAX3_LAB_PAIRING_ONLY'` et
`source_sha` exact du ticket. Le worker ne crée ni ne corrige cette identité ;
son absence, une discordance ou une erreur SQL refusent preuve, confirmation
et réconciliation avant toute écriture d’appairage. La fixture native
provisionne cette identité uniquement dans sa SQLite mémoire jetable.
Cette garde réduit le risque d’une erreur de binding ; elle ne constitue pas
une attestation indépendante de la destination physique ou une autorisation
de créer le marqueur sur la base de production. Aucun provisioning réel,
démarrage ou activation n’est autorisé par cette modification.


La garde d’identité de la base est également exigée dans le service de
pairing lui-même. La création du reçu est conditionnée à la présence du
marqueur exact **dans le batch D1 atomique**, et la réconciliation effectue
la même vérification dans son SELECT unique. Un changement de marqueur entre
le contrôle initial et le batch réel ne peut donc créer ni reçu ni appareil.
La fixture SQLite force précisément cette course et vérifie zéro effet ;
elle contrôle aussi le refus d’un reçu lorsque le marqueur a changé. Un
contrôle préliminaire reste nécessaire avant la préparation des tables.
Cela ne qualifie pas la base physique, un acteur capable de forger le
marqueur ou le transport de commandes, ni l’installation du laboratoire.

### Lecture d'état post-appairage authentifiée (sans activation)

Le point d'entrée isolé expose désormais uniquement, en plus de l'appairage,
`POST /api/max3/lab/status`, activable séparément avec
`MAX3_LAB_STATUS_ENABLED=true`. Le point d'entrée impose aussi
`MAX3_LAB_PAIRING_ENABLED=false` ainsi que l'absence des variables de secret
et d'expiration d'appairage avant d'interroger cet état. Les deux modes ne
peuvent pas être activés simultanément. Cette route n'est **pas** un heartbeat, un transport de
missions ou une autorisation d'exécuter : elle n'atteste qu'un instantané
`PAIRED_HALTED` avec `activation_allowed=false`, sans modifier la base.
Le worker principal et la production restent exclus.

La clé HMAC-SHA-256 dédiée est dérivée du token local encodé en UTF-8 et du
transcript JSON compact
`["mel.max3.lab-halted-status/v1","http://127.0.0.1:17693",pairing_id,device_id,source_sha,"status-key"]`.
Elle est inscrite dans `max3_lab_status_keys` dans le même batch que le
reçu et le device. Elle constitue un **secret** de lecture d'état, distinct du
hash du token, à protéger dans la base isolée (et ses sauvegardes) ; une
compromission de cette clé permet de falsifier une preuve d'état, mais pas de
reconstituer le token ni de lever STOP. Les anciennes associations dépourvues
de cette clé ne sont pas migrées ou réappairées automatiquement.

Le client PowerShell relit le fichier via la primitive NTFS protégée et
revérifie les identités, le hash de l'enveloppe et le DPAPI CurrentUser à
partir du record d'enrôlement fourni indépendamment. Il génère un challenge
aléatoire de 32 octets et une date UTC en millisecondes. Le transcript reprend
les cinq premiers champs du transcript ci-dessus, puis `"request"`, le
challenge et la date ; pour la réponse le domaine devient `"response"` et
les champs `"PAIRED_HALTED",false` sont ajoutés. Le client refuse un résultat
hors fenêtre de 30 secondes, un challenge différent ou une preuve modifiée.
Le token et la clé dérivée ne sont jamais envoyés ni retournés ; la route
refuse les en-têtes Authorization, Cookie et de transfert proxy, même
lorsqu'il est invoqué directement hors du listener CLI. La base et le
registre HALTED (génération du reçu, hash et clé de statut) sont relus
après le calcul HMAC, avant la réponse ; une mutation intermédiaire
interdit la preuve. Ce double contrôle ne prétend pas constituer un verrou
sur l'état après le dernier SELECT. Un relais peut transmettre une
demande de lecture valide, mais ne peut pas fabriquer une nouvelle preuve
sans la clé. Cette lecture n'offre aucune garantie que l'état persiste
après l'instantané, ni aucune autorisation de commande.

Les fixtures SQLite qualifient cette lecture, les refus et le rollback
transactionnel ; la fixture Windows HTTP vérifie la lecture depuis un
fichier DPAPI et le refus d'une ancienne réponse à un nouveau challenge.
L'exécution de la fixture Windows pour le nouveau SHA reste à vérifier.
Aucune activation, installation physique ou autorisation de mission.

### Frontière des routes ordinaires côté propriétaire

En plus de l'appairage et de l'authentification appareil, les routes ordinaires
qui ciblent explicitement un appareil refusent l'espace réservé
`max3-lab-` sans distinction de casse (commandes, arrêt/reprise, archivage,
révocation, contrôle PC, propositions signées, inventaire et réconciliation).
Le statut propriétaire ordinaire n'expose ni ne sélectionne une identité
laboratoire, même si une inscription erronée se trouve dans son registre.
Les adaptateurs MCP PowerShell et la dérivation de clé des propositions
ordinaires refusent également cet espace. Le laboratoire reste exclusivement
arrêté dans le worker distinct ; aucun de ces refus ne dispense de raccorder
son propre STOP avant toute activation. Les routes ordinaires des appareils
de production conservent leurs contrôles existants. La fixture exécute les
fonctions réelles du routeur avec une frontière d'authentification de test,
un stockage interdit pour les cibles laboratoire et une SQLite jetable
contaminée volontairement pour la liste d'appareils. Aucun accès au poste
physique ni à sa base de production.

### Listener local persistant (qualification d'appairage uniquement)

`scripts/max3-lab-local-runtime.mjs` est une composition Node.js 22+
indépendante du worker principal et de Wrangler, avec le protocole HTTP
existant et une base SQLite locale persistante. Il ne lance pas MAX3, ne
contient aucune route de commandes ni de reprise, ne charge pas le modèle,
et ne contacte aucun service distant. Il ne remplace pas D1 pour le moteur.
L'option de lancement explicite `MAX3_LAB_LOCAL_LISTENER_ENABLED=true`
est absente par défaut. Ne pas l'utiliser sur le Companion de production.

L'opérateur autorisé doit, **avant tout lancement physique**, préparer un
répertoire local distinct à l'ACL qualifiée, le fichier existant
`max3-lab-pairing.sqlite`, et le marqueur d'identité exact décrit plus
haut. Ne jamais copier ou modifier une base de production. Le fichier
doit être fourni via `MAX3_LAB_DB_FILE` par chemin absolu canonique, sans
jonction, lien symbolique ou lien physique multiple ; les autres tables,
vues et triggers sont refusés à l'ouverture. Ces contrôles ne remplacent
pas la qualification des ACL du répertoire, du compte ni des courses de
chemins. Aucun marqueur n'est créé par le listener.

L'environnement du processus doit être dédié, sans secrets de production.
Le CLI refuse toute variable non déclarée : seuls les paramètres du
protocole, les deux options de lancement/fichier et les variables système
SYSTEMROOT, WINDIR, SYSTEMDRIVE, TEMP, TMP, TMPDIR sont admissibles.
Le lanceur doit construire cet environnement **avant** de lancer Node par
son chemin absolu ; aucune valeur PATH, profil, proxy, Git, chargeur ou
identifiant externe ne doit être héritée. Sous Windows, libuv réintroduit
certaines variables absentes lors de spawn : les sept champs HOMEDRIVE,
HOMEPATH, LOGONSERVER, PATH, USERDOMAIN, USERNAME et USERPROFILE doivent
donc être explicitement vides. Le CLI les refuse non vides et ne les
accepte pas sur les autres plateformes. La fixture native utilise ces
valeurs vides et TEMP/TMP dans le répertoire worker jetable. Les chemins temporaires doivent
appartenir au stockage isolé qualifié. Cette garde après démarrage ne
neutralise pas un chargeur, un argument de préchargement ou un binaire
déjà compromis ; l'identité, les chemins et la provenance du lanceur
restent des conditions indépendantes.
Les deux modes sont exclusifs :
- appairage : `MAX3_LAB_PAIRING_ENABLED=true`,
  `MAX3_LAB_STATUS_ENABLED=false`, ticket et secret à usage unique ;
- état arrêté : `MAX3_LAB_PAIRING_ENABLED=false`,
  `MAX3_LAB_STATUS_ENABLED=true`, sans secret ni expiration d'appairage ;
  la base est alors ouverte en lecture seule.

Dans les deux cas, l'identité de base, l'identifiant d'appairage, le device
et le SHA sont fournis indépendamment (variables `MAX3_LAB_DB_ID`,
`MAX3_LAB_PAIRING_ID`, `MAX3_LAB_PAIRING_DEVICE_ID`,
`MAX3_LAB_PAIRING_SOURCE_SHA`). Aucun secret en argument CLI ou dans un
journal. La commande de lancement, **uniquement après qualification et
autorisation**, est `node scripts/max3-lab-local-runtime.mjs` dans le
processus isolé. L'écoute est imposée à 127.0.0.1:17693, avec Host exact,
refus des en-têtes d'authentification ordinaires/proxy, requêtes bornées et
réponses non mises en cache. Aucun chemin d'activation.

Les tests utilisent une vraie base SQLite sur disque jetable et des
requêtes HTTP loopback ; fermeture et nouvelle connexion reproduisent la
reprise du reçu, puis la lecture d'état DPAPI-compatible sans secret
d'appairage. Les essais négatifs couvrent identité erronée, table
étrangère, lien physique multiple, modes ambigus, route de commande,
authentification ordinaire et mauvais Host. La CI Windows exécute ces
tests en plus des tests natifs PowerShell/ACL/DPAPI déjà présents.
Ce résultat n'est pas une installation ou qualification physique du
laboratoire, ni une preuve de transport des commandes MAX3.

### Qualification bout à bout du listener persistant et du client natif

Une nouvelle étape Windows hébergée raccorde le CLI réel du listener au
client PowerShell réel (pas le serveur HTTP de fixture). Le test provisionne
un fichier SQLite jetable et un répertoire client distinct. Il lance le CLI
en mode appairage, puis un premier processus PowerShell qui établit la
preuve, protège le jeton DPAPI CurrentUser et l'enregistre via le stockage
NTFS protégé. Le processus du listener est arrêté ; le CLI est relancé en
mode état arrêté, sans secret ou expiration d'appairage. Un second processus
PowerShell rouvre le fichier et authentifie deux challenges d'état frais.
Le test compare les SHA-256 du fichier SQLite et de l'enveloppe avant/après
la lecture et contrôle le reçu unique, le hash de jeton concordant, STOP,
l'absence de heartbeat/capacités et de table de commandes. Aucun token brut
n'est écrit ou retourné. Le test exige un runner Windows hébergé, ne modifie
pas le profil de production et utilise un record d'autorité synthétique.
Les tests séparés de deux vrais comptes Windows et de refus de rejeu restent
inchangés. Cette nouvelle étape doit réussir sur le SHA exact avant de
revendiquer la qualification de ce parcours ; elle n'atteste pas l'autorité
propriétaire, la machine physique ou le transport de commandes.

### Schéma SQLite local exact et reprise de provisioning

Le listener autonome compare désormais l'inventaire SQLite complet
(tables, contraintes DDL, auto-index et définition SQL) à une référence
en mémoire construite avec `LAB_DATABASE_IDENTITY_SQL` et
`LAB_PAIRING_TABLE_SQL` exportés par le protocole. Le marqueur
préprovisionné doit utiliser exactement ce DDL ; une autre mise en forme
ou une variante historique est refusée, et aucune migration automatique
n'est effectuée. L'administrateur doit vérifier l'origine du fichier avant
une éventuelle intervention. Un schéma incomplet ne peut être repris en
mode appairage que si les tables d'appairage existantes sont vides ; le mode
état exige les quatre tables. Aucun reçu partiel ne doit être reconstruit.

`trusted_schema=OFF` et un contrôle dans la même transaction que chaque
lecture, écriture ou batch protègent aussi contre les changements de DDL
après démarrage. Toute discordance bloque avant l'opération. Les tests
exécutent une vraie deuxième connexion SQLite, ajoutent un trigger et
vérifient l'absence de reçu et de device après le refus. Ceci ne remplace
pas l'ACL ni la provenance indépendante du fichier ; un acteur disposant
de l'écriture sur les données elles-mêmes n'est pas isolé par ce contrôle.
Le transport reste strictement arrêté, sans commande ou activation.

### Identité du fichier SQLite pendant le fonctionnement

La validation du chemin canonique, du nombre de liens physiques et des
fichiers auxiliaires SQLite est répétée dans le listener à chaque
transaction. L'identité du fichier (volume et inode) est comparée à celle
observée à l'ouverture, avant transaction puis avant commit ou retour de
lecture. Un lien physique ajouté après le démarrage ou un fichier de
remplacement au même chemin font refuser la requête ; un test sur disque
vérifie l'absence d'association créée et l'absence de preuve de statut.
L'identité (volume et inode) de chaque répertoire ancêtre est aussi
mémorisée avant l'ouverture SQLite et contrôlée à chaque vérification.
Déplacer le même fichier dans un répertoire de remplacement au même
chemin ne suffit donc plus à obtenir une preuve d'appairage. La régression
locale reproduit ce cas sur un vrai listener HTTP et une vraie base SQLite.
Les tests de remplacement par renommage sont limités aux plateformes où le
renommage d'un fichier ou répertoire SQLite ouvert est pris en charge.
Ce contrôle ponctuel ne verrouille pas les répertoires et ne garantit pas
la résistance aux mutations concurrentes effectuées puis annulées entre
deux contrôles.

Ce contrôle complète les ACL, sans remplacer la qualification physique
des permissions ni prétendre rendre le système de fichiers inviolable
face à un administrateur concurrent.

### Contrôle natif du second SID contre le listener persistant

Le test Windows hébergé protège le répertoire de la base SQLite jetable
avant sa création (DACL du compte exécutant et SYSTEM). Après inscription
et redémarrage en mode lecture seule, il ouvre une session de test sous un
second utilisateur local non administrateur. Celui-ci doit pouvoir lire
son fichier témoin et utiliser son propre DPAPI, mais ne doit pouvoir
ni lire ni ouvrir en écriture la base active et le fichier de credential
réel du client. L'enveloppe chiffrée synthétique et son entropie ne doivent
pas pouvoir être déchiffrées sous le second SID.

Depuis ce même compte, une requête locale de statut de scope exact mais
sans preuve HMAC valable doit recevoir le refus applicatif attendu ; une
route de commande doit également être refusée. Deux lectures authentifiées
du client réel encadrent ces refus. Les hash SQLite et credential doivent
rester identiques après arrêt. Le test ne transmet aucune clé de statut
au second utilisateur ; il ne prouve pas une installation autorisée avec
le moteur et le client chacun sous son propre compte. Il ne concerne
que des comptes jetables sur runners Windows hébergés.

### Parcours positif sous deux comptes Windows hébergés distincts

Le scénario natif supplémentaire lance le listener et SQLite sous le
compte du runner, et les véritables clients d'inscription puis de
statut sous un utilisateur local jetable non administrateur, avec son
propre profil DPAPI. Le compte client doit être refusé sur la base
SQLite en lecture et en écriture ; le compte worker doit être refusé
sur le fichier de credential privé du client. L'inscription HALTED
doit réussir, et les deux lectures authentifiées après redémarrage
doivent conserver la base et le record d'inscription à l'identique.
Les processus de client sont distincts et le compte jetable est
supprimé à la fin. Le scénario négatif précédent reste exécuté.
Le marqueur final `MAX3_LAB_SPLIT_AUTHORIZED_PAIR_RESTART_OK` a été
observé dans le journal du job Windows 160678361082, [CI 51968698328](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/51968698328), avec les marqueurs DPAPI, ACL et redémarrage natif. Le même job confirme le probe PowerShell 5.1 sous compte non administrateur et la protection native des chemins (`MAX3_NATIVE_POWERSHELL51_CONTEXT_OK` et `MAX3_NATIVE_CHILD_WORKING_DIRECTORY_LEASE_OK`).
Il s'agit d'une qualification hébergée de la paire listener/client,
pas du superviseur complet, d'une autorisation de commandes, d'une
activation ni d'une installation physique.

### Une seule association persistée par base locale

Le listener autonome vérifie, dans chaque transaction SQLite, le marqueur
configuré et l'inventaire des trois tables d'appairage. En mode appairage,
elles peuvent être vides ; après confirmation, elles doivent décrire une
unique paire, un unique appareil HALTED sans heartbeat et sa clé d'état
associée, avec des identifiants correspondant exactement à la configuration.
Le mode état arrêté exige cette association. Un nouveau ticket pour un autre
appareil ne peut pas réutiliser cette base même si le marqueur est identique.
Une ligne étrangère ajoutée après démarrage bloque également la lecture
authentifiée ; le listener ne supprime et ne répare aucune donnée. Ce contrôle
complète, sans remplacer, la protection des droits/identités et des secrets
sur le poste isolé. Il ne rend pas les commandes ou l'activation disponibles.

Au démarrage, l'association doit également respecter les champs HALTED
exacts : nom et plateforme, métadonnées canoniques, capacités et
applications vides, dates de création/confirmation corrélées, formats du
nonce, de l'identifiant de tentative et des deux empreintes non nulles.
Chaque transaction vérifie ces invariants. Le processus conserve uniquement
l'empreinte de la génération observée au démarrage ou effectivement
committée par son propre appairage. Une modification, une suppression
complète des trois lignes ou l'apparition d'une génération étrangère après
démarrage fait échouer la transaction sans réassociation. La génération
n'est mémorisée qu'après COMMIT, pas après un INSERT annulé.
Les tests utilisent une vraie base SQLite et le listener HTTP local ;
ils altèrent puis restaurent les lignes dans une fixture jetable. Cette
protection en mémoire ne détecte pas un effacement/rollback complet du
fichier réalisé hors ligne avant le démarrage suivant. Elle ne prouve
ni l'intégrité de l'hôte ni la provenance physique des identités.

### Arrêt borné du listener HALTED

La fermeture rend immédiatement le listener indisponible pour toute
nouvelle transaction SQLite, y compris les continuations asynchrones
d'une demande déjà reçue. Après arrêt de l'écoute, les connexions HTTP
actives sont fermées ; une connexion qui retient son corps ne peut
plus bloquer la fermeture du listener. Une opération déjà validée avant
l'arrêt reste persistée et doit être réconciliée, jamais rejouée à
l'aveugle. Le contrôle n'est pas le STOP du moteur de commandes MAX3 :
le listener ne fournit toujours aucune route de commandes ou d'activation.

Une régression réelle HTTP/SQLite jetable envoie une confirmation
incomplète avec Expect: 100-continue, constate la fermeture bornée sans
reçu ni table d'inscription, puis redémarre avec un nonce frais. Aucun
poste physique ni service de production n'est utilisé.

### Expiration du ticket pendant la transaction d'inscription

Le listener SQLite garde l'expiration du ticket en mode appairage
comme condition d'écriture. Il vérifie la fenêtre de validité avant
l'ouverture de chaque transaction d'écriture et à nouveau juste avant
COMMIT, après les contrôles de chemin, schéma et association. Si
l'autorité temporelle a expiré pendant l'INSERT, la transaction est
annulée : ni reçu, ni appareil, ni clé d'état ne sont persistés.
Les tables vides préalablement créées peuvent subsister ; elles ne
constituent pas une inscription, et aucun ticket expiré n'est rejoué.

La régression effectue de véritables requêtes HTTP et de vrais INSERT
SQLite dans une base jetable. Elle avance uniquement l'horloge de
qualification après l'INSERT du reçu, exige un refus sans preuve et
vérifie zéro ligne dans les trois tables. Le parent retournait HTTP 200
sur ce scénario ; après correction les suites locales réussissent.
Le contrôle repose sur l'horloge de l'hôte et le dernier contrôle
synchrone avant COMMIT ; il ne constitue pas un verrou temporel matériel,
une qualification du poste physique ou une activation des commandes.

### Format de journal SQLite du listener dédié

Le listener exige désormais le format SQLite à journal de rollback
(octets de version lecture/écriture de l'en-tête égaux à 1). Le mode WAL
peut créer ou utiliser des fichiers auxiliaires WAL/SHM même avec une
connexion SQLite ouverte en lecture seule. La présence de ces fichiers
ou d'un en-tête WAL est refusée avant ouverture SQLite et lors des
contrôles de chemin ultérieurs. Le listener n'effectue ni conversion,
ni checkpoint WAL, ni suppression des fichiers auxiliaires. Le journal
de rollback ordinaire reste autorisé sous les contrôles de chemin
existants, notamment pour la reprise après interruption. La fixture
réalise un enrôlement jetable, convertit cette base de test en WAL puis
vérifie que les deux modes refusent son ouverture sans modifier ses
octets ni créer de fichiers. Ce contrôle ne remplace ni les ACL NTFS,
ni le provisionnement indépendant, ni une protection atomique contre
un changement de fichier ou de mode imposé par un autre processus.

### Provisionnement hors ligne de la base d'appairage

Le CLI distinct `node scripts/max3-lab-local-runtime.mjs --provision-db`
prépare uniquement une base vide, sans écoute HTTP, sans appairage,
sans grant, sans clé et sans démarrage Companion. Il exige un compte
worker et un répertoire déjà provisionnés et qualifiés indépendamment,
avec chemin canonique absolu se terminant exactement par
`MEL-Max3-Lab/worker/max3-lab-pairing.sqlite` (séparateurs Windows sur
Windows). Le répertoire n'est jamais créé par le CLI. L'environnement
doit être construit de façon indépendante avant Node, avec les seuls
paramètres non secrets `MAX3_LAB_LOCAL_PROVISION_ENABLED=true`,
`MAX3_LAB_DB_FILE`, `MAX3_LAB_DB_ID` et
`MAX3_LAB_PAIRING_SOURCE_SHA`, plus les variables système minimales
précisées pour le listener. Aucune variable d'appairage, de démarrage
listener ou de production n'est admise.

La création exclusive refuse tout fichier existant, les alias de
répertoires et les auxiliaires orphelins. Une transaction SQLite crée
le marqueur et les trois tables du protocole vides ; le marqueur
`MAX3_LAB_LOCAL_DATABASE_PROVISIONED_UNPAIRED` n'atteste que ce
provisionnement, pas l'identité indépendante de la machine ou du SHA.
Un échec peut laisser un fichier incomplet ; il n'est jamais supprimé
ni écrasé automatiquement. Les contrôles ponctuels des identités de
fichier et de répertoires ne constituent pas une garantie contre les
courses malveillantes : les ACL NTFS du compte worker restent une
condition externe. Le mode listener reste distinct et ne démarre pas
MAX3. Aucun usage sur le Companion de production n'est autorisé.

La fixture Windows persistante utilise également ce CLI après la pose
de son ACL worker, au lieu de créer directement le marqueur SQLite.
Elle exige le marqueur `MAX3_LAB_PERSISTENT_NATIVE_PROVISION_OK` avant
l'appairage et le redémarrage en lecture seule, y compris dans le
scénario à deux identités Windows distinctes. La nouvelle exécution
native reste à qualifier en CI ; cela ne vérifie pas un poste physique.


### Admission du stockage et refus des comptes privilégiés

La commande de précontrôle publique utilise désormais
`InspectIsolatedStorageForAdmission`, qui applique la même vérification
de l'identité native que le job d'enfants, sans lancer de processus.
Le test Windows hébergé construit un arbre ACL valide sous le compte
privilégié du runner et vérifie que l'inspecteur ACL seul l'accepte,
mais que l'admission le refuse. Il vérifie également le refus d'une
impersonation (même SID) et l'acceptation du contrôle sous le vrai compte
non administrateur du scénario à deux identités. Ces trois verdicts
sont des marqueurs obligatoires dans le harness ; ils restent à
qualifier sur la CI du nouveau commit. Aucune preuve de provenance du
SID physique, de signature, d'appairage ou d'autorisation de démarrage
n'est produite par ce précontrôle.

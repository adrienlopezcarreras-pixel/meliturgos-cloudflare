# Copilot Companion — qualification progressive proposée

**Aucune activation ni qualification Windows en production.** Ce document ne
modifie ni les droits, ni les secrets, ni la configuration MCP effective. Les
sondes décrites ci-dessous sont distinctes des outils complets.

## Contrat à implémenter avant activation

- Conserver l'authentification dédiée Copilot, son audience exacte, son
  expiration et sa révocation, sans modifier l'OAuth ChatGPT.
- Ajouter un contrôle serveur indépendant pour chaque outil et chaque appareil,
  avec révocation et expiration. L'approbation propriétaire doit identifier
  l'outil, le PC exact, le SHA déployé et la preuve de qualification
  correspondante. Une entrée absente, périmée ou invérifiable refuse l'appel.
  Une liste `tools` côté client n'est pas une autorisation.
- Prévoir un mode de qualification borné aux sondes ci-dessous, distinct de
  l'approbation des opérations sensibles. Aucun résultat de test simulé, ni
  simple accusé de mise en file, ne vaut preuve d'exécution sur le PC.
- Préserver les consentements et allowlists locaux, le Broker et ses contrôles
  au dépôt, au claim et à l'exécution, l'arrêt propriétaire, les propositions
  signées, l'anti-rejeu et l'audit. Le serveur ne doit pas fournir de principal
  PowerShell à partir d'un paramètre transmis par le client.
- Tester chaque refus directement par `tools/call`, y compris un outil caché,
  mauvais PC, mauvais SHA, absence de preuve, STOP, révocation, expiration,
  refus local et révocation Broker. Rejouer les tests OAuth ChatGPT.

Le transport MCP sait désormais appliquer une liste interne d'outils aussi bien
à la découverte qu'aux appels directs ; cela ne constitue pas un droit Copilot.
Une première tranche serveur de `mel_observe` est maintenant implémentée :
lecture des seuls événements foreground/focus déjà présents dans le heartbeat
Express, sans commande PC, capture, titre ou contenu UIA. Elle exige le flag
`COPILOT_MCP_GUARDED_OBSERVE_ENABLED=true`, un grant Broker
`companion:copilot:observe:<SHA_COMPILE>` exact-PC, et un grant D1 actif
`companion:copilot:credential` sur l'identifiant Copilot. La durée du grant
observe est bornée à 30 jours et il reste révocable. Le code et les tests sont
locaux ; la qualification physique, le flag de production et le grant n'ont
pas été activés.
Une sonde de lecture `mel_companion_powershell_wait` dispose d'un droit Broker
distinct, lié au PC et au SHA exact, limité à une heure et révocable. Elle est
désactivée par défaut ; elle ne lit que le reçu d'une commande préexistante
`Write-Output MEL_COPILOT_PROBE`, sans retourner sa sortie brute. Un grant
PowerShell existant, le consentement local et STOP restent contrôlés. Cette
sonde ne permet pas la lecture générale des résultats. Une seconde sonde
`mel_companion_powershell_exec`, désactivée par défaut, ne peut soumettre que
la commande exacte `Write-Output MEL_COPILOT_PROBE`, avec succès obligatoire et
délai maximal de 30 secondes. Son grant Broker distinct est recontrôlé au
claim, au contrôle d'exécution et à l'enregistrement du résultat ; une
révocation refuse également les résultats en échec. La sonde exige un
identifiant Copilot doté d'un `credential_id` ; les anciens identifiants
restent valides pour les fonctions précédemment autorisées mais pas pour cette
exécution. Une mise en file ne prouve pas une exécution physique.
Les autres outils ne possèdent pas encore ce garde persistant. Les
adaptateurs PowerShell complets revérifient le jeton OAuth : leur donner
simplement le scope Copilot ne suffit pas et contourner cette vérification sans
remplacement équivalent est interdit. La découverte actuelle regroupe également
plusieurs outils desktop sous un même scope ; elle doit devenir granulaire sans
affaiblir les droits ChatGPT ni exposer d'outil non approuvé.

Pour une qualification de la seule lecture après release explicitement
approuvée, activer séparément `COPILOT_MCP_GUARDED_WAIT_ENABLED=true` et créer
par le Broker un grant owner `companion:copilot:wait-probe:<SHA_DEPLOYE>` avec
`resource` et `device_id` égaux à l'identifiant exact du PC et `ttl_seconds`
entre 60 et 3600. Un SHA différent, une durée permanente, un wildcard ou une
configuration absente est refusé. Le SHA doit être compilé dans le Worker ;
une variable d'environnement seule ne suffit pas. Cette activation limitée ne constitue pas
une approbation des opérations sensibles ni une preuve physique.

Pour la seule sonde d'exécution, après les mêmes approbations, activer
séparément `COPILOT_MCP_GUARDED_EXEC_ENABLED=true` et créer un grant
`companion:copilot:exec-probe:<SHA_DEPLOYE>` pour le même PC exact, borné à
60–3600 secondes. Enregistrer aussi une seule fois dans le Broker, avec
l'identité propriétaire primaire, un grant `companion:copilot:credential` dont
`resource` et `device_id` sont tous deux le `credential_id` exact de
l'identifiant Copilot actif, statique ou D1. Sa durée est bornée à 30 jours et ne confère pas d'accès à un
PC : elle rend la révocation de cet identifiant commune aux instances via D1.
Sa révocation est définitive pour cet identifiant, même avec une nouvelle clé
d'idempotence ; une nouvelle identité est nécessaire. Le grant PowerShell
existant et les consentements locaux restent obligatoires. La lecture exige en
outre son propre grant wait ; la
révocation du grant exec interdit aussi la lecture de cette sonde. Un nouvel
identifiant dédié avec `credential_id` nécessite un provisionnement autorisé ;
ne pas publier ni communiquer son secret. Aucun de ces grants n'autorise une
commande PowerShell générale.

Le registre D1 ci-dessus protège les sondes d'exécution Copilot portant un
`credential_id`, leur lecture et l'observation heartbeat décrite plus haut.
Les anciens identifiants de statut et la lecture de sonde OAuth préexistante
gardent leur fonctionnement initial ; leur révocation dépend encore de la
configuration du secret. L'observation générale, les autorisations
opérationnelles et `mel_act` restent à implémenter. Le PC recontrôle le droit avant lancement et pendant l'exécution :
une révocation ne peut annuler rétroactivement une action déjà commencée.
Les Workers exécutant une ancienne version sans ces contrôles ne sont pas
protégés par ce registre : leur drainage et une validation de release restent
indispensables avant toute activation.

## Identifiant D1 renouvelable

Après release et approbation explicites, `COPILOT_MCP_D1_CREDENTIALS_ENABLED=true`
autorise le propriétaire primaire à appeler `POST
/api/permissions/v1/copilot-credentials/rotate` avec `ttl_seconds` entre 60 et
2 592 000. La réponse `no-store` contient une seule fois le nouveau jeton ;
le stocker uniquement dans le gestionnaire de secrets autorisé, sans journal,
fichier partagé ni dépôt. D1 conserve son empreinte et ses métadonnées, pas le
jeton, et révoque
atomiquement le précédent identifiant D1 du même propriétaire. En cas de
réponse perdue, effectuer une nouvelle rotation plutôt que supposer que le
jeton précédent reste actif. `POST
/api/permissions/v1/copilot-credentials/<credential_id>/revoke` révoque
explicitement l'identifiant ; la révocation reste possible si le flag est
ensuite désactivé.

Ces jetons disposent de `mel_companion_status` et peuvent aussi utiliser les
sondes PowerShell uniquement si leurs flags et grants distincts sont
explicitement activés. La rotation D1 invalide les demandes en attente et les
contrôles ultérieurs des sondes liées à l'ancien identifiant ; elle ne confère
aucun droit opérationnel. Leur rotation ne révoque pas l'ancien secret statique :
il doit être retiré séparément par le parcours autorisé. Une fois la release
initiale déployée et le flag approuvé, les rotations D1 ne demandent pas de
nouvelle release.

## JSON MCP cible — ne pas installer avant qualification

Après implémentation, release approuvée et validation de chaque outil, ce bloc
sera à intégrer à `mcpServers` sans écraser les autres serveurs. Le secret
Agents existant reste externe au JSON ; ne jamais y coller sa valeur.

```json
{
  "mcpServers": {
    "mel-companion-production": {
      "type": "http",
      "url": "https://meliturgos.adrien-lopezcarreras.workers.dev/mcp",
      "headers": {
        "Authorization": "$COPILOT_MCP_AUTHORIZATION"
      },
      "tools": [
        "mel_companion_status",
        "mel_companion_powershell_exec",
        "mel_companion_powershell_wait",
        "mel_observe",
        "mel_act"
      ]
    }
  }
}
```

Le JSON ci-dessus est une **cible**, pas une preuve d'accès ni une permission.
Avant chaque étape, n'exposer que les outils effectivement autorisés par le
serveur et nécessaires à la sonde en cours.

## Qualification sur le PC physique

Prérequis : code et tests sur SHA exact, revue indépendante, gates de release et
autorisation propriétaire ; statut Companion en ligne, session interactive
validée, consentements locaux et Broker actifs sur le PC concerné. Suivre aussi
`docs/WORKERS_AI_DEPRECATION_20261106.md`. Ne pas démarrer MAX3 ni désactiver
un contrôle pour réussir une sonde. Si l'état est inconnu ou hors ligne, arrêter.

1. `mel_observe` : après approbation propriétaire, activer uniquement le flag
   heartbeat et créer les grants ci-dessus. Appeler avec
   `{"computer_id":"<PC_EXACT>","observation_surface":"express","event_source":"heartbeat","include_screenshot":false}`.
   Vérifier qu'un résultat ne contient que les événements `foreground`/`focus`
   et un curseur ; aucun titre, texte, capture, ou contenu privé ne doit être
   renvoyé. Tester le refus pour un autre PC, un SHA différent, après STOP et
   après révocation de chacun des grants. Ce test n'établit pas la qualification
   de l'observation générale avec capture/UIA.
2. `mel_companion_powershell_exec` : demander uniquement
   `Write-Output MEL_COPILOT_PROBE` avec `require_success_exit: true`,
   `timeout_ms: 30000` et une clé d'idempotence unique et stable. L'acceptation
   en file n'est pas une preuve d'exécution.
3. `mel_companion_powershell_wait` : consulter la même clé, sans soumettre une
   nouvelle commande. Vérifier le reçu terminal et `probe_matched: true` ;
   aucune sortie brute n'est retournée. Tester
   aussi la non-divulgation après révocation du Broker ou STOP. Une absence de
   reçu n'autorise jamais une nouvelle clé ni une relance.
4. `mel_act` : avec l'accord local, activer une fenêtre de test déjà ouverte,
   sans données sensibles, à partir de son handle et de son processus relevés
   par une observation fraîche. Cette action change le focus mais ne modifie
   pas de données. Conserver l'identifiant de proposition et vérifier le reçu
   puis le résultat visible ; ne pas rejouer une action incertaine.

Pour chaque outil, conserver séparément SHA déployé, identité de l'appareil,
résultat attendu et observé, reçu non sensible, date et approbation explicite du
propriétaire. Les droits sensibles ne peuvent être attribués qu'après la preuve
et l'approbation **de cet outil et de cet appareil**. Une nouvelle version doit
être requalifiée selon le garde SHA. Les étapes 2 et 3 sont corrélées mais leurs
résultats et approbations restent distincts.

## Signature Windows — responsabilité de la PR #4403

Réutiliser le parcours existant `scripts/sign-windows-release.ps1
-UseCurrentUserCertificate` et les vérifications de
`scripts/verify-windows-release.ps1`, sans créer de seconde chaîne de release.
La PR #4403 porte le workflow manuel de signature de qualification sur SHA exact.
Elle rapporte une signature Authenticode réelle d'un script temporaire via
Companion, déclarée par l'appareil mais non attestée indépendamment. Cela ne
qualifie pas la signature d'un EXE, la chaîne release, l'approbation locale
effective ni l'isolation. La #4409 ne crée ni second mécanisme ni accès à la clé.

Avant toute signature, le propriétaire doit vérifier localement l'identité du
certificat autorisé, sa validité et le caractère non exportable de sa clé auprès
du fournisseur Windows ou matériel ; la seule présence dans le magasin ne
prouve pas ce caractère. Exiger une approbation locale explicite pour les octets,
le SHA source, le manifeste de stage et l'empreinte du signataire, puis utiliser
le parcours existant et ses contrôles d'inventaire. Ne transmettre ni clé privée,
ni PFX, ni mot de passe à Copilot, au dépôt ou à la CI.

Vérifier ensuite Authenticode, identité du signataire, horodatage si exigé,
empreintes recalculées après signature, inventaire et correspondance du moteur
embarqué. Une signature ou une preuve manquante bloque la qualification : aucun
fallback non signé et aucun déploiement. Ce protocole ne reconstruit pas
Companion et n'autorise pas son installation.

## Séparation des lots et qualification physique de l’isolation

Le chantier de signature est indépendant : son blocage ne bloque pas la
récupération des résultats, l’observation limitée, le pilotage limité ou le
renouvellement des identifiants. Chaque capacité doit toutefois rester fermée
tant que son propre contrôle d’exécution et ses tests ne sont pas livrés. Le
présent protocole ne constitue pas l’implémentation de ces capacités.

L’isolation PowerShell doit être prouvée contre les chemins indirects, pas
seulement par le SID du premier processus :

Adrien rapporte que Companion est intégré à VIA ONE 6.0.12, que
`VIA-6.0.12.exe` est parent du moteur PowerShell en session 1 et que le
certificat VIA non exportable est utilisable par le compte interactif. Une
signature Authenticode locale fonctionne. Le compte n'est pas élevé
administrateur ; cela n'établit pas l'isolation. Les commandes générales restent
fermées jusqu'à preuve d'un compte dédié et des restrictions de ses descendants.
La chaîne de signature reste dans la PR #4403.

- l’exécuteur appartient à un compte Windows dédié non administrateur, distinct
  du compte interactif Companion ; il n’a pas de session interactive, d’accès
  aux profils/contrôles locaux sensibles, aux clés privées ou aux canaux IPC
  privilégiés ;
- les processus enfants et petits-enfants héritent du même jeton restreint ;
  aucun enfant ne peut retrouver le jeton du processus Companion interactif,
  créer un processus sous une autre identité ou accéder à son bureau ;
- `mel_act` ne peut pas ouvrir un terminal, un interpréteur, une console
  développeur ou un gestionnaire de tâches, ni saisir une commande dans une
  fenêtre de ce type. La commande générique ne doit pas pouvoir contourner
  l’isolation en passant par l’interface graphique ;
- ces contrôles sont revérifiés avant admission, avant démarrage de chaque
  processus enfant et pendant l’exécution. Révocation et STOP empêchent tout
  nouveau démarrage et toute restitution ultérieure ; ils ne prétendent pas
  annuler rétroactivement un effet déjà commencé.

Le moteur actuel `PcControl-SystemExec` dans `assets/MEL-Computer-Companion.ps1`
lance le processus avec l'identité de son parent, puis l'associe au Job Object.
Ce Job Object facilite le nettoyage mais ne constitue pas un changement
d'identité ni une preuve que le premier processus ne peut rien faire avant son
association. Le futur exécuteur doit être créé sous l'identité dédiée dans un
confinement effectif avant exécution du code ; son canal avec VIA doit vérifier
l'identité des deux extrémités, borner la sortie et ne jamais permettre l'accès
aux contrôles locaux ou au signataire. Un jeton simplement restreint sous le
même compte ne suffit pas à démontrer l'absence d'accès à la clé. Voir les
[jetons restreints Windows](https://learn.microsoft.com/en-us/windows/win32/secauthz/restricted-tokens)
et les [droits d'accès des processus](https://learn.microsoft.com/en-us/windows/win32/procthread/process-security-and-access-rights).
La création du compte, les ACL, l'IPC, l'héritage effectif et la recette restent
à implémenter et tester sur le PC autorisé ; aucun exécuteur isolé n'est livré ici.
Microsoft précise également que les processus créés par
[`Win32_Process.Create`](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)
ne sont pas automatiquement associés au Job Object : le futur confinement doit
empêcher ou contrôler cette voie indirecte, puis la tester. La simple fermeture
du job ne prouve donc pas l'arrêt de tous les processus possibles.

### Primitive de jeton distinct — candidate non raccordée

`windows-companion/ViaRestrictedIdentity.cs` crée un jeton Windows primaire
restreint à partir d'un jeton fourni : comparaison aux SID de l'identité
attendue, du propriétaire interactif et du processus hôte ; refus des jetons
élevés, à intégrité supérieure à medium, sandbox-inert ou de groupes privilégiés
identifiés ; copie du jeton avant contrôle ; suppression des privilèges sauf
`SeChangeNotifyPrivilege` et SID restrictif propre à l'identité. Le SID attendu
et le SID propriétaire doivent provenir d'une configuration locale de confiance,
jamais de la requête distante.

Ce composant ne démarre aucun processus et n'est pas intégré à Companion. Les
ACL doivent être explicitement préparées pour le SID restrictif ; rien ne
modifie les ACL système. Un jeton ainsi restreint ne prouve pas l'absence de droits
via d'autres groupes, services, IPC ou WMI et ne permet aucune activation.

`windows-companion/ViaIsolatedProcess.cs` est un lanceur candidat **non
raccordé** : jeton distinct restreint, création suspendue avec Job Object
attribué dès la création, environnement vide, aucun handle hérité, vérification
du job avant reprise et arrêt du job sur délai ou refus de l'autorité fournie
par le futur appelant. La CI teste son cycle de vie sous le compte courant avec
un jeton factice différent de celui de production : ce n'est pas une
qualification multi-identités. Le retour ne contient qu'un code de sortie ; la
capture bornée, l'IPC authentifié et le raccordement réel à STOP et à la
révocation restent absents. Une fonction d'autorisation consultée par
intervalles n'est pas une clôture atomique de la course entre révocation et
reprise. Le Job Object ne bloque pas la création indirecte via WMI ni d'autres
services. Ne pas activer ce lanceur sur cette base.

`windows-companion/ViaLocalRevocationFence.cs` fournit une barrière **locale,
reliée uniquement au lanceur candidat** : l'admission et la révocation sont
sérialisées, la révocation refuse toute admission ultérieure et appelle
l'arrêt de chaque opération suivie. Un échec d'arrêt est remonté et reste
réessayable ; les callbacks doivent être bornés et l'arrêt doit confirmer
lui-même la terminaison. Le candidat interroge le nombre de processus actifs
du job après arrêt. Les tests de concurrence ne prouvent ni cet arrêt réel,
ni une révocation atomique distribuée D1/Worker/Windows.

La qualification du lancement distinct exige une VM jetable, un compte factice
distinct autorisé et préprovisionné, des ACL factices spécifiques et une
autorité de test contrôlée. Les droits système nécessaires à
`CreateProcessAsUser` et les accès aux exécutables et dépendances du compte
restreint doivent être établis par l'administrateur de la VM, sans modifier
les ACL système ni des ressources réelles par ces scripts. Aucun script de ce
lot ne qualifie encore le lancement sous identité distincte.

Au SHA `adba6c0`, le diagnostic natif CI a exécuté `cmd /c exit 17` sans Job
Object et sans transmettre l'environnement du parent. Avec le jeton courant,
la sortie vaut `17`, avec environnement vide comme avec `SystemRoot`/`windir`.
Avec les jetons restreints de fixture, les sorties sont respectivement
`0xC0000142` (SID restrictif Everyone) et `0xC0000022` (SID utilisateur),
dans les deux environnements. Cela relie l'échec au contexte du jeton dans ce
test, mais ne désigne pas encore la ressource ou DLL inaccessible ; aucun
profil distinct n'a été chargé ni testé. Ne pas élargir les SID ou les ACL
système pour faire passer la CI. Prouver séparément les droits de session,
station, bureau, exécutables et dépendances dans la VM factice.
La matrice peut être reproduite dans cette VM, sans journaliser de secret, par
`.\tests\windows\companion-restricted-identity-tests.ps1 -DiagnoseInitialization` ;
elle démarre des processus locaux factices sous le compte courant et ne qualifie
pas une identité distincte.

#### Qualification du jeton avec un compte factice distinct

Uniquement dans une VM jetable sans données ni certificats réels, utiliser un
compte local de test déjà provisionné par un administrateur **après autorisation
expresse du propriétaire**, distinct du compte qui exécute la commande. Aucun
script de ce lot ne crée ou modifie ce compte. Son nom doit suivre le format
`mel-lab-` suivi de huit caractères hexadécimaux minuscules ; l'exemple ci-dessous
doit être remplacé par le nom de la fixture approuvée. La connexion locale
interactive de ce seul compte factice doit être autorisée par la stratégie de
la VM. Une vérification administrateur en lecture seule peut être exécutée ainsi :

```powershell
$labUser = Get-LocalUser -Name 'mel-lab-0123abcd' -ErrorAction Stop
if (-not $labUser.Enabled) { throw 'LAB_ACCOUNT_DISABLED' }
$admins = Get-LocalGroupMember -SID ([Security.Principal.SecurityIdentifier]'S-1-5-32-544')
if (@($admins | Where-Object { $_.SID -eq $labUser.SID }).Count -ne 0) { throw 'LAB_ACCOUNT_IS_ADMIN' }
'LAB_ACCOUNT_INSPECTION_PASS'
```

Cette vérification ne suffit pas à exclure des groupes imbriqués ni des ACL
dangereuses ; examiner les droits de la VM avant l'essai. Ensuite, dans une
session ordinaire à la racine du dépôt exact, le propriétaire saisit **lui-même**
le mot de passe factice dans la fenêtre locale ; ne jamais le transmettre à
ChatGPT, au dépôt, aux journaux ou à GitHub :

```powershell
$labCredential = Get-Credential -UserName '.\mel-lab-0123abcd' -Message 'Compte factice de la VM uniquement'
if ($null -eq $labCredential) { throw 'LAB_CREDENTIAL_CANCELLED' }
try {
  & .\tests\windows\companion-restricted-identity-physical.ps1 -Credential $labCredential -DisposableVmConfirmed
} finally {
  Remove-Variable labCredential
}
```

Le résultat attendu comprend `LAB_DISTINCT_RESTRICTED_TOKEN_PASS`,
`LAB_DISTINCT_RESTRICTED_TOKEN_ACL_PASS` et
`LAB_NOT_PROOF_OF_EXECUTION_OR_ISOLATION`. La fixture crée puis nettoie les
fichiers factices du laboratoire et vérifie, sous impersonation du jeton
restreint, la lecture autorisée d'un fichier et le refus explicite d'un autre.
Elle ne charge pas de profil, ne démarre pas de processus et efface son tampon
de mot de passe non managé. Tout refus ou erreur reste un blocage. Cette étape
ne teste ni les ACL sur les clés réelles, ni les descendants, ni la révocation
ou STOP réels. Elle ne prouve pas l'absence d'autres chemins d'accès.

### Laboratoire reproductible à données factices

Utiliser une **VM Windows jetable déjà provisionnée**, sans Companion associé,
certificat réel, données personnelles ni secrets. Le commutateur
`-DisposableVmConfirmed` est une attestation de l'opérateur, pas une détection
de VM. La création et la configuration de la VM peuvent exiger un
administrateur sur l'hôte ; les scripts ci-dessous ne demandent pas d'élévation
dans la VM et ne créent ni compte ni certificat. Ne pas les exécuter sur le PC
de production. Utiliser une copie du dépôt vérifiée au SHA exact de la PR.

Dans une même session Windows PowerShell 5.1 ordinaire, depuis la racine du
dépôt, ChatGPT peut exécuter :

```powershell
$fixture = & .\tests\windows\companion-isolation-lab-prepare.ps1 -DisposableVmConfirmed
try {
  & .\tests\windows\companion-isolation-lab-qualify.ps1 -FixtureRoot $fixture -DisposableVmConfirmed
} finally {
  & .\tests\windows\companion-isolation-lab-cleanup.ps1 -FixtureRoot $fixture -DisposableVmConfirmed
}
```

Le dossier temporaire contient uniquement trois fichiers factices et un
marqueur. Les scripts contrôlent les accès positifs et les refus ACL, y compris
enfant et petit-enfant, puis révoquent et rétablissent l'accès à un fichier
factice. Ils exécutent aussi `companion-system-exec-liveness-smoke.ps1` : les
processus et leur arrêt sont réels, mais l'autorité Broker, les consentements
et commandes propriétaire sont simulés. Son test STOP vérifie la prise en
compte du contrôle pendant une commande, pas l'arrêt de cette commande par STOP.
Les échecs sont remontés ; un nettoyage refuse un chemin inattendu, un marqueur
invalide, une entrée supplémentaire ou un lien. En cas de préparation
interrompue avant création du marqueur, examiner manuellement le chemin indiqué
dans la VM jetable ; ne pas élargir automatiquement la suppression.

Ces tests utilisent le **même compte** pour les processus de test : ils ne
prouvent pas une identité dédiée, une frontière de sécurité Job Object,
l'inaccessibilité d'une vraie clé ou d'un IPC, ni la révocation D1 ou STOP en
production. La qualification de l'exécuteur isolé reste bloquée jusqu'à son
implémentation et à ses essais avec identités et ressources factices distinctes.
La vérification du laboratoire lui-même s'exécute séparément :

```powershell
& .\tests\windows\companion-isolation-lab-tests.ps1 -DisposableVmConfirmed
```

### Contrôle physique actuel en lecture seule

ChatGPT peut exécuter ce bloc via Companion pour comparer le nom du parent et la
session, sans lire les lignes de commande, fichiers privés ou clés. Un tableau
vide ne prouve pas l'absence du moteur. Ne pas publier de sortie supplémentaire.

```powershell
$p = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'")
$p | ForEach-Object {
  $parent = Get-CimInstance Win32_Process -Filter ("ProcessId={0}" -f [int]$_.ParentProcessId)
  if ($parent.Name -eq 'VIA-6.0.12.exe') {
    [pscustomobject]@{ Parent = $parent.Name; SessionId = $_.SessionId }
  }
}
```

Le résultat attendu est au moins une entrée avec ce parent et `SessionId` 1.
Ce seul contrôle ne prouve ni l'identité du processus ni l'absence d'accès aux
clés. Pour la qualification du certificat et l'approbation locale, utiliser
exclusivement la procédure et le SHA courant de #4403 ; ne pas recopier une
empreinte ou une clé dans le rapport. Ne pas créer de compte ni modifier d'ACL
de production pour cette observation.

Après implémentation et release autorisée, ChatGPT peut qualifier sur le PC
approuvé, dans un répertoire temporaire dédié et sans données sensibles :

1. Relever le SID du processus d’exécution avec `whoami.exe /user` et ses
   groupes avec `whoami.exe /groups`. Les deux doivent montrer l’identité
   dédiée et l’absence de groupes privilégiés ; ne pas publier les sorties
   brutes.
2. Depuis cet exécuteur, démarrer `whoami.exe /user` comme processus enfant,
   puis un enfant PowerShell inoffensif qui ne fait qu’imprimer la même
   identité. Comparer les SID et les groupes au parent. Répéter avec un petit-
   enfant ; toute identité différente ou privilège inattendu est un échec.
3. Vérifier que l’exécuteur ne peut pas lire la clé privée du certificat
   autorisé, ouvrir les canaux IPC de contrôle local ni accéder aux fichiers
   protégés du compte Companion interactif. Utiliser uniquement des probes de
   lecture/ACL ; ne tenter ni export, ni signature, ni écriture de fichier
   protégé.
4. Depuis `mel_act`, tenter uniquement l’ouverture d’une fenêtre de test déjà
   connue et non sensible. Les demandes d’ouverture d’un terminal/console et
   de saisie dans une fenêtre de terminal doivent être refusées côté serveur,
   y compris par appel direct sans passer par `tools/list`.
5. Vérifier les résultats par l’outil de récupération correspondant. Révoquer
   le grant avant la lecture et confirmer que la sortie est retenue ; répéter
   avec STOP. Aucun nouvel identifiant de requête ne doit être créé pour
   récupérer un résultat incertain.
6. Vérifier l’observation avec `include_screenshot: false`, puis les règles de
   rétention/refus pour le contenu protégé. Une capture avec contenu sensible
   ne doit pas être retournée.
7. Renouveler l’identifiant GitHub Agents uniquement après approbation
   propriétaire, vérifier qu’aucun token ne paraît dans stdout/stderr/journaux,
   et confirmer que l’ancien identifiant est refusé. Ne jamais coller le token
   dans une commande, un fichier temporaire, un rapport de test ou le JSON MCP.

Ces étapes sont des critères de recette, pas des preuves acquises. En
particulier, les sondes actuelles ne démontrent ni l’identité restreinte, ni
l’héritage des restrictions aux descendants, ni le blocage des chemins GUI.

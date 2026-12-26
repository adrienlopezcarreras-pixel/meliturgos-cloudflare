# MAX3 — Protocole de qualification de la première mission réelle (MEL-AUDIT-03)

Statut : **protocole préparé, non exécuté**. Aucune mission réelle n'a eu lieu. Une mission réussie ne qualifie pas MAX3 comme autonome : dix missions réelles consécutives sont requises. Les exécuteurs simulés des tests ne sont pas une qualification.

Distinction : implémenté (code) · testé (tests avec exécuteurs simulés + SQLite réel) · intégré (`runtime.js` → `mission-driver.js` → `orchestrator.js`, derrière `MAX3_ORCHESTRATOR_ENABLED`) · qualifié physiquement (**aucun**) · déployé (**non**).

## Garde-fou

`MAX3_ORCHESTRATOR_ENABLED` reste **absent/`false`** jusqu'à la fin de la qualification du préalable 1 à 7 ci-dessous. Seul le propriétaire l'active, pour la mission MEL-AUDIT-03 uniquement. Aucune protection Git, signature ou co-auteur n'est contournée ; MAX2 n'est pas réactivé.

## Préalables (tous requis, à prouver avant le lancement)

1. SHA exact `S` de `feat/max3-functional-core` : CI verte sur `S` (Linux Contracts, Portability Restore, Windows). Les runs `action_required` d’anciens SHA ne constituent pas une preuve du HEAD ; conserver les résultats exacts du SHA qualifié.
2. L'échec `tests/gen2/max2-101-retries.test.mjs` (délai de 170 s) est résolu avec #4406 ; il n'est pas masqué.
3. Companion à l'engine exécutant `S`, mutex `Local\MEL.DevExecutor` unique, un seul superviseur (aucun processus MAX2).
4. Le codeur MAX3 sélectionne exclusivement `mimo-v2.6:9b-q4_K_M` ; `MAX3_MIMO_MODEL_DIGEST` = digest réellement lu (`ollama show`/`/api/tags`).
5. `MAX3_CODER_ENABLED=true`, mission MEL-AUDIT-03 affectée et autorisée par le propriétaire, STOP propriétaire testé (voir critère d'arrêt).
6. Git local : signature/co-auteur actifs ; worktree propre, branche de travail dédiée, aucune écriture sur main/candidate/release.
7. Cibles #4403/#4409 : isolation du compte de signature qualifiée si la mission doit toucher un artefact signé (MEL-AUDIT-03 n'en touche pas).

## Commandes de vérification physique (ChatGPT via Companion, PowerShell 5.1)

Remplacer `<S>` par le SHA exact.

```powershell
git -C <dépôt> rev-parse HEAD                # doit afficher <S>
git -C <dépôt> status --porcelain            # doit être vide
Get-Process | Where-Object { $_.ProcessName -match 'ollama' } | Select-Object Name,Id
(Invoke-RestMethod http://127.0.0.1:11434/api/tags).models | Select-Object name,digest   # seul mimo-v2.6:9b-q4_K_M
$m = New-Object System.Threading.Mutex($false,'Local\MEL.DevExecutor')
$acquired = $false
$abandoned = $false
try {
  try { $acquired = $m.WaitOne(0) }
  catch [System.Threading.AbandonedMutexException] { $acquired = $true; $abandoned = $true }
  if ($abandoned) { throw 'MUTEX_ABANDONNE_ARRET' }
  if (-not $acquired) { throw 'MUTEX_OCCUPE_ARRET' }
  Write-Output 'MUTEX_LIBRE_A_L_INSTANT'
} finally {
  if ($acquired) { $m.ReleaseMutex() }
  $m.Dispose()
}
```

La sonde prend brièvement le mutex dans la session Windows courante : elle
n'est pas en lecture seule et ne doit pas être exécutée pendant une mission.
Une acquisition abandonnée impose l'arrêt et l'examen du propriétaire, même
si la sonde libère ensuite le mutex. Un résultat libre ne prouve ni l'unicité
des superviseurs dans d'autres sessions ni l'absence de concurrence après la
sonde. Conserver : sortie complète, SHA, digest du modèle.

## Exécution (propriétaire)

1. Activer `MAX3_ORCHESTRATOR_ENABLED=true` pour le seul tick de qualification.
2. Laisser MAX3 traiter MEL-AUDIT-03 : lecture du contexte → MiMo → application dans le worktree par mission → tests → commit local signé.
3. Désactiver `MAX3_ORCHESTRATOR_ENABLED` dès la fin ou au premier critère d'arrêt.

## Résultat attendu

- Un seul commit sur `refs/max3/<commande>` modifiant `src/diagnostics/domain-audit.js` uniquement, parent = base enregistrée, signature et co-auteur valides.
- Tests exécutés par Companion verts ; `max3_mission_report` (dans `dev_jobs.result_json`) cite les reçus et marque la CI du SHA exact et la qualification physique comme **non vérifiées** tant qu'ils ne le sont pas. Statut jamais « terminé » automatiquement.
- `max3_checkpoint` cohérent avec le journal ; aucune tentative dupliquée ; aucun second commit. Un nouveau tick après le checkpoint terminal renvoie le même rapport, sans nouvelle lecture ni commande.

## Critères de réussite

Toutes les conditions du résultat attendu + CI verte sur le commit produit (vérifiée séparément) + revue du diff par le propriétaire + absence de mutex/lease concurrent. Réussite = **mission 1/10**, rien de plus.

## Critères d'arrêt (immédiats, sans nouvelle tentative)

STOP propriétaire (`MAX3_OWNER_STOPPED`) ; chemin hors périmètre (`MAX3_CODER_EDIT_SCOPE_INVALID`, `MAX3_GIT_PATH_INVALID`) ; base/parent modifié ; mutex déjà détenu ou lease D1 occupé (`MAX3_RUNTIME_LEASE_BUSY`) ; tout `*_RECONCILIATION_REQUIRED` ; tout échec ou résultat invalide de la commande Git (le ref peut déjà avoir été écrit : conserver le reçu, vérifier l’effet indépendamment et ne pas relancer) ; modèle ≠ digest ; échec de signature/co-auteur Git ; budget de réparation épuisé ; toute écriture sur une branche de production. Aucun contournement : l'arrêt est consigné dans le rapport.

## Risques

Modification de code local (limitée à un worktree isolé et à un fichier) ; consommation GPU/RAM locale ; commit local non publié (aucun push automatique). La consultation ChatGPT dépend de #4402 (`chatgpt.consult.*`). L'adaptateur runtime est raccordé au bus canonique, derrière `MAX3_CHATGPT_CONSULT_ENABLED=true` (absent/false par défaut). Ne l'activer qu'après l'intégration de #4402 et qualification spécifique; aucun second modèle, transport de secours ou autorisation implicite. La requête et la lecture utilisent le même identifiant de tentative et un espace de conversation distinct du chat propriétaire; le runtime revérifie STOP, version de contrôle, grant, device, révision et assignment avant l'opération. Une réponse expirée bloque définitivement la mission; une réponse valide reste un avis, borné à 1 500 caractères et soumis à tous les contrôles du codeur et Git. Un reçu incertain n'est jamais resoumis aveuglément.

Validation de raccordement hors production : 30 tests ciblés locaux (adaptateur, orchestrateur, driver et runtime); essai de compatibilité inter-PR sur SQLite en mémoire avec le service exact de #4402 (`ee1297840302d01e956ef9c5a1bea6c2daeb50d4`) et le CapabilityBus de #4401 : requête réelle SQL, réutilisation idempotente, redaction, isolation propriétaire et conversation, réponse, reprise, refus du changement de tentative. Cet essai ne qualifie ni le Worker assemblé ni le trajet ChatGPT/Companion physique.

## Preuves à conserver

Commandes et sorties ci-dessus, SHA `S`, digest MiMo, reçus Companion (coder et git), SHA du commit produit, rapport `max3_mission_report`, `max3_checkpoint`, journal D1, URL des runs CI.

## Limites connues

Le runner Git/Companion et la validation du coder prennent en charge trois contrats explicites : MEL-AUDIT-03 (exclure les événements futurs de l’audit chat), MEL-AUDIT-05 (une date de sauvegarde future ne constitue pas une preuve saine) et MEL-AUDIT-07 (exclure les constats malformés de la sélection des réparations). Le troisième contrat vise `src/diagnostics/outcome-loop.js`, distinct de domain-audit.js ; le registre épingle le fichier source, le symbole de contexte, le fichier de test, la régression et le message du commit. Le contrôle AST exige la déclaration existante suivie seulement du filtrage prévu, sans affaiblir les délais ou l’escalade. Le test de régression échoue sur le vrai source initial ; le test Git jetable applique la correction, lance cette régression et le fichier de test existant exact, signe puis réconcilie le même ref. Ce n’est pas une qualification du modèle physique ni de la mission complète. Les autres contrats et les missions génériques ne sont pas exécutables par cet adaptateur. Les dix missions physiques restent non qualifiées. Les événements REPAIRING/CONSULTING_GPT ne sont conservés que dans le checkpoint (le journal est linéaire).

### Signature Git de la mission (distincte d'Authenticode)

Avant toute autorisation de la première mission, le propriétaire doit
provisionner une identité Git de qualification distincte du certificat
Windows Authenticode. Le worker exige une empreinte publique exacte
`MAX3_GIT_SIGNER_FINGERPRINT` ; elle est épinglée dans le plan de commande
et revérifiée par la clôture d'autorité à l'envoi, à la prise de commande
et au reçu. Aucun fallback de clé, aucune signature Windows physique et
aucun changement de configuration n'est effectué par MAX3.

Le dépôt local doit avoir explicitement les trois paramètres locaux
`gpg.format`, `user.signingkey`, `max3.signerFingerprint`, cohérents
avec cette empreinte. Pour SSH, le chemin de clé est absolu, hors dépôt,
et l'empreinte publique vérifiée avec ssh-keygen avant le commit ; la
liste locale des signataires autorisés doit reconnaître cette clé. Pour
OpenPGP, la clé de signature doit être désignée par son empreinte exacte
(majuscule, avec ou sans suffixe !), et le commit force cette clé précise.
Le signer est revérifié après le dernier contrôle d'autorité. Le codeur ne
peut choisir ni transmettre la clé. Cette configuration doit être
provisionnée et attestée indépendamment avant exécution sur le poste ;
elle ne constitue pas une instruction d'installation ou d'activation.

Le runner crée le commit avec `-S`, refuse les signatures non valides
ou non reconnues (`git verify-commit` et état `G`), exige l'empreinte
et le message/co-auteur exacts avant de publier le ref local ; le même
contrôle s'applique en réconciliation. Aucun ancien reçu sans preuve ne
peut automatiquement avancer. Le rapport MEL conserve la preuve
**déclarée par Companion**, non une vérification indépendante du worker.
La qualification du signataire, de son magasin de confiance et de
l'intégrité de la configuration locale reste nécessaire sur la machine
isolée ; le certificat Authenticode de #4403 n'est ni utilisé ni modifié.
Les fixtures Git utilisent exclusivement des clés de test jetables,
créées dans des répertoires temporaires, sans toucher les clés du
propriétaire. Aucun push de mission, aucune installation, aucun déploiement.

### Observation indépendante GitHub après le reçu local

Le runtime peut observer un reçu déjà enregistré en état COMMITTING, sans
nouvelle commande Companion, lorsque le propriétaire configure explicitement
`MAX3_CI_OBSERVATION_ENABLED=true` (absent/false par défaut),
`MEL_GITHUB_TOKEN` autorisé en lecture du dépôt et des Actions, et
`MAX3_CI_REQUIRED_POLICY_JSON` (au moins deux identifiants numériques
de workflows distincts, nom exact du job et nom exact de l'étape de test).
Exemple de forme, pour le dépôt de qualification concerné : 
`[{"workflow_id":367098535,"job":"validate","step":"Full test suite"},{"workflow_id":438117777,"job":"contracts","step":"Run selected security, syntax, business tests and at most one full regression"}]`.
Le propriétaire doit confirmer la politique complète; cet exemple ne
remplace pas les sept workflows de qualification du projet.

Après publication autorisée séparément du commit, le worker effectue
uniquement des GET GitHub (aucun push, aucune création de PR ou de run).
Il vérifie le SHA, parent unique, fichier modifié, contenu exact,
message/co-auteur et verdict de signature GitHub, puis les derniers runs
du SHA (push ou pull_request du même dépôt) et l'étape requise effectivement
réussie dans chaque tentative. Un run absent, échoué, relancé, incomplet,
une étape ignorée ou un défaut d'autorité bloque. Le STOP et le reçu
sont revérifiés avant chaque appel et avant la sauvegarde CAS D1.

`max3_ci_observation` conserve la dernière observation autorisée, avec
les IDs de runs, tentatives, jobs et étapes lorsque la CI est vérifiée.
Un nouveau run rouge, absent ou non vérifiable remplace l'état courant
par une observation négative liée au SHA et au reçu. La dernière preuve
verte reste distincte dans `max3_ci_last_verified` : c'est un historique,
pas une autorisation ni une preuve de l'état présent. Les observations
identiques n'écrasent pas leur horodatage. L'absence d'autorité interdit
toute écriture, même de statut négatif. Le reçu et le rapport immuables
restent inchangés. Un tick doit revérifier l'état distant; une ancienne
observation n'autorise jamais le travail. Cette observation ne vérifie pas indépendamment
l'empreinte du signataire, le mode de fichier, le poste, l'exécution MiMo
ni la qualification physique ; elle ne termine pas la mission et ne lève
aucun STOP. Les tests de transport GitHub utilisent des réponses HTTP de
fixture, pas le lancement d'une CI de mission réelle.

### Admission du reçu de proposition avant Git

L'étape de préparation de l'édition ne doit jamais utiliser les chemins
demandés par la mission comme preuve d'une proposition réellement produite.
Le driver exige le reçu de commande codeur et un résultat de codeur portant
le même identifiant et un chemin de proposition explicite ; l'absence ou
la discordance fige le checkpoint en `MAX3_CODER_PROPOSAL_RECEIPT_REQUIRED`,
avant toute commande Git, sans réessai ni rapport de commit. L'orchestrateur
refuse également un résultat d'application absent ou sans chemin. La
validation AST, le périmètre, le reçu réel Git et les contrôles STOP restent
obligatoires. Ces contrôles ne qualifient pas de nouveaux contrats ou la
mission physique.

### Préservation du checkpoint après révocation ou STOP

Le runtime transmet au driver une vérification d'autorité actualisée :
flags actifs, version du contrôle propriétaire et SHA approuvé inchangés,
absence de STOP, réparation ou maintenance, autorisation active, identité
et binding du dispositif, dépôt/branche, révision du contrat et assignment
persisté identiques. Une erreur de lecture ferme l'accès. L'orchestrateur
revérifie cette autorité aux frontières des opérations, y compris au retour
du codeur, de Git, des tests et d'une consultation. Si elle disparaît, le
rapport STOPPED reprend le dernier checkpoint durable ; aucun nouvel
archivage, revert ou dispatch n'est déclenché par la boucle. Un reçu déjà
persisté indépendamment reste disponible pour la réconciliation. Ces
vérifications ne sont pas une transaction atomique commune à tous les writes
D1 ; les barrières atomiques des commandes physiques restent nécessaires.
Ce contrôle ne qualifie ni l'installation ni une mission physique.

### Quatrième contrat MEL-AUDIT-04 — deux suites obligatoires

Le registre admet désormais l'édition déterministe de la déclaration qui
lit l'identité de la dernière mesure d'architecture. Une erreur de lecture
doit refuser la nouvelle écriture, plutôt que d'être assimilée à une
absence d'identité. Le test de régression injecte une erreur uniquement
sur cette lecture, sur une vraie base SQLite : le source initial échoue,
le candidat doit rejeter l'écriture et conserver le rapport antérieur.
Ce test ne qualifie pas l'arbitrage des rejeux concurrents ou historiques
du rapport, ni l'identité GitHub OIDC en production.

Le contrat épingle les deux fichiers de tests roadmap, architecture et
UI, et les exige tous les deux dans l'affectation. Le runner vérifie
l'autorité avant chacune des deux suites, aussi lors d'une réconciliation.
Le reçu ne contient les trois noms de tests qu'après réussite complète.
Le test avec un dépôt Git jetable, les sources et suites existantes exactes,
et un signataire de fixture démontre l'édition, le commit signé, la
réconciliation du même ref et le refus lorsque seule la deuxième suite
échoue. Le test d'intégration D1/Companion utilise une réponse MiMo
de fixture et reste distinct de l'exécution physique. La modification
du source métier est effectuée uniquement dans les dépôts de test ;
elle n'est pas livrée par cette PR. Quatre contrats d'édition sont admis,
pas quatre missions physiques qualifiées.

### Cinquième et sixième contrats — MEL-AUDIT-02 et MEL-AUDIT-06

MEL-AUDIT-02 refuse les horodatages non entiers sûrs, non numériques ou
non positifs avant toute création de table ou persistance du rapport
hebdomadaire. La régression utilise SQLite réelle et vérifie aussi la
persistance et le rejeu d'une mesure valide. MEL-AUDIT-06 exclut les
identifiants de modèle dont les déclarations de tâche du catalogue se
contredisent ou sont absentes, dans les deux ordres, sans assouplir les
prix ni les exclusions déjà existants. Le résultat reste une proposition
hors-ligne et ne peut autoriser aucune inférence.

Le lecteur de contexte épinglé accepte désormais une déclaration de
fonction de premier niveau portant l'identifiant exact du contrat,
en plus d'une déclaration de variable ; il n'admet aucune modification
supplémentaire. Les deux contrats conservent les garde-fous du runner :
source et fichier de tests réels, AST déterministe, régression rouge sur
le source initial, suites exactes, signature de fixture et réconciliation
du même ref. Le contrat catalogue exige les deux suites roadmap.
Les tests existants de développement utilisent leurs fixtures de
fournisseur : aucune inférence externe et aucun nouveau codeur.
Ces deux éditions métier sont réalisées uniquement dans des dépôts
jetables, pas appliquées sur la branche de cette PR. L'intégration D1
avec retour MiMo de fixture doit encore passer en CI exacte.
Six contrats préparés ne prouvent pas six missions réelles ; la
qualification des dix missions physiques et la généralisation des
autres contrats restent à réaliser.

### Environnement des tests et dernière frontière d'autorité Git

Le runner ne transmet plus l'environnement complet du worker aux tests
du dépôt candidat, que ce soit à l'exécution initiale ou à la
réconciliation. Chaque sous-processus de régression et de test reçoit
une liste fermée de variables système nécessaires, des indicateurs de
CI bornés, un profil temporaire distinct pour HOME/USERPROFILE,
APPDATA/LOCALAPPDATA, XDG et TEMP/TMP, et une configuration Git globale
indépendante. Le profil temporaire est supprimé après le sous-processus.
Le Git du signataire conserve son environnement séparé. Ce contrôle
empêche la transmission accidentelle des variables de credentials,
mais **ne constitue pas** une sandbox de droits, chemins, fichiers,
processus ou réseau : l'identité et les ACL du compte physique restent
à qualifier. Les enfants de tests peuvent encore lire ce que le compte
a réellement le droit de lire.

Après le dernier contrôle distant du HEAD, le runner contrôle de nouveau
l'autorité avant l'update-ref. Après l'écriture du ref et après le
nettoyage du worktree, il vérifie encore avant de retourner une réussite.
La réconciliation vérifie également après la signature et son nettoyage.
Une révocation avant update-ref laisse le worktree non enregistré
(reprise automatique interdite). Une révocation constatée après
update-ref laisse le ref signé intact mais ne publie pas de résultat ;
seule une nouvelle autorité réelle autorise sa réconciliation, sans
nouveau commit. Les contrôles ne sont pas un verrou atomique avec le
STOP distant : un effet déjà exécuté doit être réconcilié. Le
superviseur Companion continue de vérifier l'autorité pendant les
sous-processus ; le test physique du STOP demeure obligatoire.

Les quatre régressions nouvelles échouent sur l'ancien exécuteur et
réussissent sur le nouveau : non hériter des secrets de fixture, STOP
avant/après publication locale et au dernier contrôle de signature.
Tests de fixture Git réels, pas de commande physique ni de signature
propriétaire.

### Septième contrat borné : MEL-LIFE-01

Le registre d'édition ajoute le contrat roadmap existant de survie
`MEL-LIFE-01`, limité à une seule déclaration de `dueLifeEvents`.
Sur le source initial exact, des propriétés héritées (y compris
`detected`) sont prises pour des observations de récupération. Les
entrées nulles peuvent également interrompre la sélection.
La correction proposée prend seulement les propriétés propres dans un
objet sans prototype ; les entrées invalides deviennent des faits vides.
Les faits propres et la priorité de la pause de sécurité restent inchangés.

Le scénario local utilise les fichiers métier exacts et leur suite
`tests/life-contingency.test.mjs`, un dépôt/remote jetable et une clé Git
de fixture ; la régression doit échouer avant édition, réussir après,
le seul fichier autorisé doit être modifié dans le commit signé, puis
la même référence doit être réconciliée. Le source métier de la branche
MAX3 elle-même n'est pas modifié. Un scénario D1/HTTP/Git du contrat est
ajouté à la CI avec réponse MiMo de fixture, pas une inférence physique.
Les tests génériques d'assignation sans proposition bornée utilisent
désormais MEL-FOUNDER-02, qui n'est pas admis par le registre d'édition.
Aucune activation, sept contrats bornés préparés, zéro mission physique
supplémentaire ; dix missions réelles restent exigées.

### Huitième contrat borné : MEL-MANIFEST-04

Le registre admet le garde de changement risqué de
`src/backup/system-backup-runtime.js`. Sur le code initial, une preuve
avec une seule table arbitraire et des booléens positifs peut autoriser
la promotion ; des nombres incohérents sont acceptés et une ligne
nulle peut interrompre le garde. Le contrat porte uniquement sur la
déclaration `tables` : les trois tables obligatoires doivent être
présentes comme propriétés propres, chaque compte doit être un entier
sûr non négatif égal au compte restauré, et les vérifications déjà
existantes de comparaison et d'empreinte restent obligatoires.

Le test de régression échoue sur le code exact initial et réussit sur
l'édition dans un worktree Git jetable, avec la suite existante exacte
`tests/predeploy-d1-restore-proof.test.mjs`, qui exerce de véritables
restaurations SQLite isolées. Le résultat est signé avec une clé Git
de fixture, puis réconcilié sans changer la branche source. Un scénario
D1/HTTP/Git avec réponse MiMo de fixture est également ajouté à la CI.
Ce contrat ne prouve pas l'authenticité indépendante du reçu ni son
raccordement physique à un snapshot, ne déclenche aucune sauvegarde
ou restauration de production et ne constitue pas une mission réelle.
Aucune activation ; huit contrats bornés, dix missions réelles toujours
à qualifier.

### Neuvième contrat borné : MEL-MANIFEST-05

Le compteur de self.audit.deep lisait uniquement rows alors que le moteur
réel renvoie capabilities, ou report.capabilities pour le stress durable.
Le contrat n'accepte un rapport durable que s'il est terminal, non
partiel et contient exactement le nombre de capacités annoncé. Un audit
en cours ou incomplet déclenche SELF_AUDIT_RESULT_INCOMPLETE au lieu
d'annoncer zéro exécution. Le test utilise l'enregistrement réel des
capacités, un canari de fixture et un véritable stockage SQLite jetable.
Les trois régressions sont rouges sur le source initial ; le dépôt Git
jetable signé exécute la suite existante et réconcilie le même ref.

### Dixième contrat borné : MEL-MANIFEST-01

Le statut logiciel d'une tâche ne peut plus être utilisé comme preuve
d'acceptation physique P4 lorsqu'aucun statut externe n'est fourni.
Ce cas reste BLOCKED_HUMAN, sans bloquer les autres priorités. Une tâche
absente reste NOT_FOUND ; le statut externe explicite reste inchangé.
Le test exerce le véritable calcul des prérequis, avec des entrées
de fixture, et la suite autonomie exacte dans un dépôt Git jetable.
Il ne vérifie pas l'authenticité d'une preuve matérielle et ne délivre
aucun reçu physique. Les imports statiques locaux de la suite sont
copiés depuis le graphe effectif, sans recréer de modules supprimés.

Ces deux contrats ne modifient pas les sources métier de cette branche.
Les scénarios D1/HTTP/Git avec réponse MiMo de fixture sont proposés à la
CI ; dix contrats bornés ne sont pas dix missions réelles. Toute
modification des sources ou suites par une PR coordonnée exige une
nouvelle vérification des contrats sur le SHA intégré. Le STOP, le
verrou du laboratoire et l'interdiction de publication restent intacts.

### Intégrité de la reprise du journal de missions

La lecture de max3_missions ne se limite plus au numéro de version et
à la forme du document. La séquence des transitions est reconstruite
depuis RECEIVED avec la même projection que celle des nouvelles
écritures : transitions autorisées, versions successives et événements
uniques, état, preuve, résultat, raison de blocage et curseurs de reprise
ou de consultation doivent concorder. Un document incohérent est refusé
avant une lecture réussie, un rejeu ou une nouvelle transition ; il n'est
ni corrigé ni effacé. Une reprise valide conserve les preuves précédentes.

La régression utilise SQLite réelle jetable : quatorze altérations du
document (dont état modifié, saut, événement dupliqué, résultat inventé,
curseur de reprise changé, historique tronqué et budget invalide) sont
refusées, puis la copie intègre reprend exactement l'état interrompu.
Les tests de concurrence, de transitions terminales et de reçus existants
sont conservés. Ce contrôle vérifie la cohérence interne, non l'authenticité
cryptographique d'un reçu ou la résistance à un écrivain privilégié qui
réécrirait une histoire cohérente. L'autorité et le STOP réels restent
des conditions indépendantes du journal ; aucune activation physique.

### Autorité atomique des checkpoints du conducteur MAX3

Le conducteur vérifiait STOP avant ses étapes, mais le compare-and-swap
du checkpoint ne vérifiait que le statut du job et son horodatage.
Une révocation survenue entre cette lecture et l'UPDATE pouvait donc
laisser une écriture tardive. Les écritures checkpoint, archivage
d'une tentative et rapport final exigent maintenant, dans le même SQL,
le résultat exact observé, le contrat d'origine, le grant actif et son
scope, le binding de périphérique intact, la version du contrôle et
le SHA de lancement, sans STOP ni maintenance. Un conflit rend
MAX3_CHECKPOINT_WRITE_REFUSED et n'autorise aucun nouveau dispatch.

Les tests du conducteur utilisent la base SQLite jetable réelle et
injectent une mutation avant l'UPDATE, y compris révocation de grant ou
binding, changement de scope, STOP et maintenance et changement de SHA.
Ils vérifient également la préservation des reçus lors d'une révocation
au moment de l'archivage ou du rapport. Les réponses Companion restent
des fixtures : ce contrôle ne constitue ni une mission MiMo réelle,
ni une qualification physique, ni une activation.

### Intégration de la révocation concurrente dans le runtime

La régression additionnelle traverse le véritable runMax3RuntimeTick,
l'autorisation et sa révocation par les fonctions de service, la création
de l'assignation, le journal et le conducteur MAX3 dans SQLite jetable.
Seule la lecture distante de contexte emploie une réponse de fixture ;
aucun conducteur, codeur ou runner Git de remplacement n'est injecté.
La révocation intervient précisément avant l'UPDATE du premier checkpoint.
Sur le parent dd749823, le test constate qu'un checkpoint PENDING est écrit
malgré le statut STOPPED. Avec la clôture atomique, le résultat de la
mission reste identique à l'assignation initiale, aucun checkpoint et
aucune commande ne sont créés, le journal reste READING_CONTEXT, et
le tick suivant refuse l'autorisation sans nouvelle lecture. Une seule
trace de révocation est enregistrée. Ce scénario valide cette frontière
d'intégration locale, et non une mission MiMo ou un poste physique.

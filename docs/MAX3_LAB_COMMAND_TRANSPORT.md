# MAX3 — Contrat de transport authentifié des missions du laboratoire

Statut : transport authentifié, autorité canonique et cycle de vie du listener implémentés/testés. **Le superviseur natif et l'activation du moteur isolé ne sont pas raccordés.** Le listener d'appairage reste HALTED et ne doit pas recevoir ces routes.

- `src/max3/lab-command-auth.js` : HMAC SHA-256 directionnel, identité laboratoire/appairage/appareil/SHA source/génération de clé, méthode et chemin exacts, nonce et horodatage (30 s), empreinte SHA-256 des octets UTF-8 réellement expédiés et reçus. Une réponse est liée à la preuve de sa requête, à son statut HTTP et à ses octets. Pas de redirection, ni de jeton brut sur le réseau dans ce protocole.
- `scripts/max3-lab-command-auth.ps1` : primitives compatibles Windows PowerShell 5.1. Elles n'ouvrent ni fichier de secrets ni connexion, et ne démarrent aucune mission.
- `createLabCommandNonceClaim` : réservation atomique et persistante du nonce via une base de commandes déjà admise ; l'INSERT exige le marqueur laboratoire de commande (`MAX3_LAB_COMMAND_ONLY`) et le SHA exact. Une base d'appairage ou une base de production n'est pas admissible. Le nonce reste consommé même si l'effet d'une commande est incertain. Aucun DDL implicite, aucun fallback.
- Les fixtures n'utilisent que des clés synthétiques et une base SQLite temporaire. Aucun test ne donne de droit au codeur.

## Raccordement restant (ne pas activer prématurément)

1. Provisionner et vérifier indépendamment, sous les identités isolées, une clé de transport distincte de l'enrôlement, de la clé de statut, et du signataire ; prévoir rotation/révocation et magasin protégé. Ne jamais utiliser un secret de production ni exposer la clé sur le réseau.
2. Provisionner une base de commandes isolée avec inventaire DDL exact et identité attestée ; conserver l'inventaire HALTED actuel intact. N'ouvrir le listener de commandes que sous le superviseur qualifié. Aucun routage vers la production.
3. Remplacer le bearer loopback actuel du moteur laboratoire par ces preuves sur les octets réels et vérifier la réponse avant décodage. Raccorder le côté serveur à la réservation persistante, puis au **contrôle canonique MAX3 de l'autorité de mission**, à la prise de commande et à son reçu transactionnel ; un HMAC valide ne prouve pas l'autorisation propriétaire. Ne pas rejouer un effet incertain. Les contrôles STOP et consentement doivent rester à chaque étape et dans les transactions d'effet.
4. Signer et qualifier le paquet exact, l'admission des comptes/stockages, la coexistence et le démarrage, puis une mission telle que définie par `docs/MAX3_FIRST_MISSION_QUALIFICATION.md`.

Preuve physique partielle : le client PowerShell 5.1 exact a produit le même HMAC que Node pour un résultat UTF-8 synthétique, accepté la preuve de réponse et refusé modification d'octets, expiration et redirection ; reçu appareil `42c8b562-07c4-4b43-b45b-05880eb0c292` (non attesté indépendamment). Aucune signature, installation, activation ou mission réelle.

## Adaptateur HTTP isolé

- `scripts/max3-lab-command-http.mjs` construit un serveur inerte (aucun bind automatique). Les requêtes réelles sont limitées à l'interface et au port de laboratoire, avec quatre en-têtes de preuve, sans Bearer/proxy/redirection, et une réservation atomique du nonce. Le serveur requiert l'admission indépendante du superviseur et un callback transactionnel `dispatchAuthorized` : le callback est raccordé au contrôle canonique dans la composition décrite ci-dessous, jamais à un dispatch de production.
- `scripts/max3-lab-command-http.ps1` envoie les octets signés et vérifie les octets et le statut réels avant de rendre la réponse au caller. Aucun secret n'est lu par ce module. Le superviseur et la distribution doivent encore lui fournir le module et la clé indépendante.
- La fixture Node en boucle réelle valide le transport et refuse les rejeux, la falsification du corps/route/preuve, les en-têtes Bearer et proxy et le STOP. Elle utilise une base synthétique et une autorité simulée. La CI Windows exécute aussi de véritables requêtes GET et POST avec PowerShell 5.1. Ces tests ne qualifient ni le contrôle produit ni une mission MAX3 réelle. Le listener HALTED et les verrous de démarrage restent inchangés.

## Raccordement côté moteur PowerShell

`Send-CompanionLabHttp` appelle désormais exclusivement `Invoke-Max3LabAuthenticatedHttp` avec l'identité et la clé de commande en mémoire ; l'ancien Bearer est supprimé de la branche laboratoire. Le décodeur JSON ne reçoit que des octets authentifiés, UTF-8 strict ; un contexte incomplet, un module absent, un statut incorrect ou une preuve invalide provoque un refus. Le chemin de production reste inchangé. Le superviseur doit encore fournir les modules épinglés et l'identité/clé isolées, et le serveur utilise la composition canonique décrite ci-dessous. Le verrou de lancement du laboratoire reste actif.

Preuve physique du trajet moteur extrait → PowerShell 5.1 → HTTP réel : huit requêtes synthétiques, GET/POST réussis, refus redirect/oversize/tableau d'autorité/réponse non signée/altération, vérification sans Bearer/proxy/cookie, port et fichiers temporaires nettoyés. Reçu appareil `7547a00a-b4f7-40f3-9ade-178427f176b2`, exit 0, non attesté indépendamment ; ni démarrage du moteur complet, ni signature, ni mission réelle.

## Composition avec l'autorité canonique (inférence uniquement)

`src/max3/lab-command-dispatch.js` et `scripts/max3-lab-command-server.mjs` raccordent le serveur HTTP au véritable `readMax3CommandFence` sur la **même base de commandes privée** que le registre anti-rejeu. La prise de commande, le contrôle d'autorité et la persistance du résultat utilisent le fence SQL canonique et le marqueur laboratoire, le SHA, la génération de clé, l'admission propriétaire avec expiration, l'état STOP et la tombstone de rejeu. Le heartbeat ne peut pas augmenter les permissions ou inventer de télémétrie ; un opt-out local verrouille l'admission. La récupération d'un accusé de succès exact ne réécrit pas le résultat et ne rejoue pas la commande. Le composant reste inerte sans fonction native d'admission du superviseur ni base provisionnée ; aucune mise en écoute automatique. Seules les commandes MiMo dont le SHA est épinglé sont admises ; Git demeure refusé tant que le moteur signé et ses preuves ne sont pas qualifiés. Six tests locaux avec SQLite et HTTP réels (clé et résultats entièrement synthétiques, aucune inférence réelle) passent contre les deux versions de l'autorité. La CI Windows exécute la fixture séquentielle. Reste le provisionnement/admission native, raccordement du superviseur, signature et qualification intégrales, dix missions réelles : aucun de ces prérequis n'est simulé en production.


## Cycle de vie du listener de commandes

La seule composition canonique publique est `createAuthorizedLabCommandListener` : elle retourne deux opérations, `start` et `stop`, sans exposer de serveur à binder librement. Le démarrage explicite vérifie l'admission indépendante et l'autorité en base avant et après le bind exclusif à 127.0.0.1:17693. Un refus initial, une perte d'admission native, une erreur du listener ou un STOP explicite verrouille définitivement l'instance ; aucun redémarrage ni grant implicite. Le STOP marque l'instance indisponible avant tout await, ferme les connexions HTTP, y compris les corps incomplets, et n'annonce pas un arrêt confirmé si la fermeture expire. Les effets committés avant STOP restent à réconcilier, jamais à rejouer. Ce composant ne termine pas le job Windows natif et ne prouve pas l'absence de course entre un effet SQL déjà engagé et une révocation externe. La garde transactionnelle canonique demeure obligatoire. Quatre nouveaux tests couvrent l'admission, STOP pendant une admission suspendue, la perte d'admission avec HTTP réel et le STOP d'un corps incomplet sans consommation du nonce. Aucune clé réelle, aucun lancement du moteur complet, aucun accès production. Le superviseur natif doit encore appeler ce point d'entrée après qualification indépendante du compte, des octets, de la base et des clés.

## Admission native de durée de vie

`CompanionLabChildJob.IsExactEngineAdmissionLive()` vérifie le handle exact du moteur lancé par l'entrée dédiée, son état non terminé, le même job natif, son jeton et le jeton du superviseur. Elle refuse avant lancement, après sortie/disposition ou fermeture du job, et en présence de seuls processus auxiliaires. Cette primitive est sans effet de lancement. La fixture Windows utilise un script inerte qui attend une libération bornée pour éprouver ce cycle. Les 18 contrats statiques passent localement ; le job Windows 160848171969 (run 52021955379) au SHA a75250581a883d4f3c59e94a892b4375ffe68392 a confirmé MAX3_NATIVE_ENGINE_ADMISSION_LIFETIME_OK, MAX3_NATIVE_CHILD_STOP_CONFIRMED_OK et MAX3_NATIVE_SUPERVISOR_EXCLUSIVE_LEASE_OK. Ce prédicat est nécessaire mais pas suffisant pour l'autorité de transport : le canal inter-comptes authentifié et son raccordement au callback serveur, les contrôles d'autorité SQL et le STOP restent distincts. Aucune activation du moteur ni qualification physique n'est revendiquée.


### Surveillance de l'admission en absence de trafic

Le listener interroge également le callback natif toutes les 250 ms lorsqu'il est en écoute, sans chevauchement de sondes de surveillance. Chaque interrogation (démarrage, requête, surveillance) refuse après 1 s si le canal ne répond pas ; une réponse tardive ne peut pas réarmer l'instance. La perte d'admission ferme le port même sans requête HTTP. La fermeture arrête le minuteur avant toute attente. Deux tests supplémentaires couvrent un démarrage sans réponse et une perte d'admission pendant l'inactivité, sans commande ni nonce consommé. Ces délais reposent sur une boucle Node responsive ; ils ne constituent pas une garantie temps réel ni une preuve du canal inter-comptes natif, qui reste à intégrer.

## Canal natif d'admission inter-comptes

Le nouveau point de composition Windows `createAuthenticatedNativeLabCommandListener` lie le callback d'admission au canal local nommé `MEL-Max3-Admission-v1-<scope SHA256>`. Aucun callback booléen ni adresse de substitution n'est accepté par ce point d'entrée. Le scope couvre lab, pairing, appareil, SHA source et génération HMAC. Chaque vérification tire un nonce de 32 octets et vérifie une signature RSA3072 sur le domaine+scope+nonce contre une clé publique SPKI épinglée et fournie indépendamment ; ni clé HMAC, ni certificat Authenticode n'est réutilisé. Pas de cache ni de rejeu ; file de vérification bornée, échéance 850ms sous le watchdog de 1s, refus irréversible. Le composant C# `CompanionLabNativeAdmissionPipe` exige le job et son moteur vivant, une identité Worker distincte du superviseur et de la production, une clé CNG dédiée préexistante non exportable, DACL protégée limitée aux deux identités et refus kernel des clients distants. La preuve est produite uniquement sur le scope fixé, avec contrôle du moteur avant et après signature. Il s'agit d'une preuve ponctuelle, pas d'une transaction SQL ; STOP et autorité en base restent obligatoires.

Tests : contrats et cryptographie Node, fixture de canal nommé Windows et fixture native inerte avec clé jetable dans le seul compte superviseur hébergé. Aucune clé réelle n'est provisionnée ; la livraison indépendante du pin, la preuve d'accès depuis le vrai Worker distinct, le démarrage du superviseur complet, la signature du paquet et les dix missions physiques demeurent à qualifier. Le verrou de lancement du produit reste fermé. Le callback générique existant est conservé pour les tests de l'autorité ; la composition authentifiée doit être utilisée pour le futur démarrage qualifié.

### Qualification inter-comptes du vrai canal

Le job Windows natif 160852528167 a révélé une fermeture prématurée du handle APM avant `PipeStream.EndRead` sous .NET Framework. Les appels `EndRead/EndWrite/EndWaitForConnection` conservent désormais leur handle jusqu'à la fin de leur opération ; la même correction est appliquée au client de fixture. Le harness hébergé crée en plus un Worker non administrateur distinct des deux comptes précédents : le superviseur inerte publie seulement les paramètres RSA publics et le scope exact dans son espace de fixture partagé en lecture. Le vrai client Node, lancé sous le Worker, exige deux preuves fraîches du pipe C# ; le compte étranger (possédant le même pin public) et le Worker après la fermeture doivent être refusés. Aucun accès au poste du propriétaire, aucun certificat de release, aucun grant ni mission. Les marqueurs de la nouvelle CI doivent confirmer la compilation et les trois sondes ; les tests Node locaux seuls ne constituent pas cette qualification Windows.

## Base persistante des commandes (préparation hors ligne)

`scripts/max3-lab-command-database.mjs` provisionne exclusivement un fichier
neuf `MEL-Max3-Lab/worker/max3-lab-command-<SHA256(command_id ASCII minuscule)>.sqlite` dans un répertoire déjà
qualifié indépendamment. Il applique les migrations canoniques sur une
base vide et crée les tables spécifiques de commandes et de nonces ; aucune
association, permission, commande ou ligne d'admission n'est ajoutée.
Le marqueur `MAX3_LAB_COMMAND_ONLY` est distinct de celui de l'appairage.

Le mode CLI `--provision-db` accepte seulement un environnement construit
séparément avec `MAX3_LAB_COMMAND_PROVISION_ENABLED=true`,
`MAX3_LAB_COMMAND_DB_FILE`, `MAX3_LAB_DB_ID` et `MAX3_LAB_SOURCE_SHA`,
ainsi que les variables système minimales. Il n'existe aucun mode CLI
d'ouverture du listener ou d'activation dans ce fichier.

L'adaptateur D1 local vérifie les identités de fichier et d'ancêtres,
le mode journal, le marqueur, le DDL exact et le registre de migrations.
Les mutations passent par des transactions synchrones bornées par la
vérification de la base avant/après ; les instructions de création
idempotentes déjà couvertes par le schéma sont des non-op exactes.
Les nonces sont append-only. Le listener natif réserve aussi chaque nonce authentifié dans un marqueur create-once du répertoire privé Worker avant la réservation SQLite, pour préserver la preuve et refuser le rejeu entre bases de missions successives. Les marqueurs et bases précédentes ne sont ni effacés ni réutilisés. Les fichiers préexistants, liens et
auxiliaires orphelins sont refusés ; aucun nettoyage automatique d'un
provisionnement interrompu. Ces contrôles ponctuels nécessitent encore
les ACL/identités et les handles de stockage du superviseur natif.
L'adaptateur n'établit pas à lui seul l'autorité propriétaire ni la
protection contre un administrateur ou le remplacement hors ligne.

Tests : base SQLite physique, refus des fichiers/identités/schémas
étrangers, transactions annulées, commande et reçu synthétiques,
nonce et STOP durables après fermeture/réouverture. Le harness
intercomptes Windows utilise désormais cette base persistante pour
le reçu HTTP native ; il exige un marqueur séparé du redémarrage.
Aucun modèle réel ni clé de production n'est utilisé. Le bootstrap
signé, la création indépendante des associations et l'activation
restent distincts et non réalisés.

Le point de composition natif ouvre maintenant lui-même la base
persistante préprovisionnée et en possède le handle jusqu'au STOP,
y compris en cas d'échec au démarrage ou de révocation. Il refuse
un adaptateur SQL injecté ou un callback d'admission fourni par
l'appelant. Le test intercomptes utilise deux connexions à la même
base persistante, dont celle contrôlée par ce point de composition.
Les triggers de nonces refusent aussi INSERT OR REPLACE. L'ouverture
d'une base étrangère ou d'une base vide sans admission ne démarre
pas de listener. Ce raccordement ne démarre pas le Worker de production.


### Approbation propriétaire indépendante du démarrage

Le point de composition natif exige une approbation Ed25519
`mel.max3.lab-launch-approval/v1` et le pin SPKI public fourni
indépendamment du superviseur et du Worker. Une clé RSA native valide ne
suffit plus. Le transcript est un tableau JSON UTF-8 d'ordre fixé par
`labLaunchApprovalTranscript` : domaine, scope natif (laboratoire,
appairage, device, SHA source, génération de clé), pin RSA natif, pin
propriétaire, propriétaire, dépôt, branche, digest MiMo, empreinte SHA-256
des 32 octets de la clé transport, commande, empreinte des octets UTF-8
du plan, nonce et dates UTC en millisecondes. Durée maximale 180 s ;
l'horloge monotone ne permet pas de prolonger l'admission.

Le listener exige un plan préexistant exact et une autorité SQL
préexistante. Après preuve native fraîche, il consomme atomiquement
l'approbation dans la base privée : nonce, empreinte et commande uniques,
lignes append-only, aucune création ou activation de permission. Le
dispatcher restreint la session à cette seule commande et à son plan
exact ; il continue de vérifier l'autorité, le STOP et la durée aux
frontières existantes. Une nouvelle mission requiert une nouvelle
approbation. La base du laboratoire doit être provisionnée avec le
schéma exact de cette révision ; pas de migration ni conversion
automatique d'une ancienne base.

Le harness Windows utilise une clé Ed25519 éphémère de test distincte
de la clé native, vérifie le reçu et la consommation durable après
réouverture et exige `MAX3_NATIVE_CROSS_ACCOUNT_OWNER_APPROVAL_OK`.
Cela ne prouve pas la possession indépendante de la vraie clé
propriétaire, la provenance du pin, le provisionnement physique des
permissions ou l'exécution réelle de MiMo. Le démarrage produit reste
verrouillé jusqu'à leur raccordement/qualification.

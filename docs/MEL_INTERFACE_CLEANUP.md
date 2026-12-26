# MEL — Audit et nettoyage de l'interface

## Objectif propriétaire
Une interface utile, claire et réellement raccordée, sans doublons ni commandes obsolètes. Travail isolé au-dessus du retrait MAX2 (#4406), à réconcilier avec #4410 (Council), #4411 (MiMo) et #4401 (MAX3). Aucune activation, fusion ou installation dans ce lot.

## Ordre principal retenu
Démarrer MEL → Lancer MAX → Mettre MEL en pause → Activité → Veille des capacités. Les actions destructives restent en dernier dans le panneau d'activité, avec confirmation existante. Sur mobile les deux commandes de démarrage occupent la même ligne.

## Lot 1 — réalisé, à qualifier
- Retirer les revues Council/mandat MAX2 du chat ainsi que leurs gestionnaires.
- Options expertes MAX2 déjà supprimées dans #4406 : ne pas les réintroduire.
- Retirer « Ce que je sais faire » et les requêtes redondantes de diagnostic ; conserver la vraie page Compétences.
- Retirer le panneau flottant Objectif et son bouton « Afficher objectif ». Conserver la persistance et la détection d'objectifs existantes et la possibilité backend de les relire.
- Restaurer le seul bouton générique MAX, désactivé tant que l'état authentifié ne confirme pas MAX3. Relecture fraîche et garde serveur expected_engine ; aucun lancement MAX2, aucune modification des autorisations, des verrous ni des flags.
- Tests locaux : test surface + test du lot, 13 réussis. Syntaxe des fichiers modifiés valide. La CI complète et les vérifications navigateur restent à exécuter.

## Audit complet — suite obligatoire avant clôture
- [x] Inventaire hors ligne de chaque écran (Normal, Professeur, Workshop, mobile et routes secondaires) : contrôles et décisions de nettoyage identifiées. Les connexions/actions non qualifiées restent à vérifier ci-dessous.
- [ ] Supprimer CSS, handlers, polling, importations et chemins redondants dont aucun consommateur réel ne subsiste ; conserver les capacités réellement utilisées et les historiques.
- [ ] Vérifier menus, ordre clavier, focus, accessibilité, feedback authentique et absence de doublons desktop/mobile hors adaptations responsives justifiées.
- [ ] Vérifier démarrage/pause, interruption de chat, activité, commandes Companion, mémoire, outils et navigation, sans action de production lors des tests ; traiter les 217 cellules BLOCKED et le nettoyage complémentaire éventuellement révélé.
- [ ] Réconcilier les tests historiques de surface avec le nouveau comportement (ne pas supprimer les protections), lancer CI navigateur et Linux Contracts exact-SHA ; vérifier desktop et mobile à plusieurs tailles, erreurs JS et débordements.
- [ ] Intégrer le bouton MAX avec le runtime MAX3 qualifié et vérifier refus engine inconnu/MAX2, refus d'une release non autorisée, arrêt propriétaire, résultat incertain et reprise.
- [ ] Réconcilier #4406/#4410/#4411/#4401, vérifier le diff exact final sans réintroduire de code retiré ; retarget vers main seulement après intégration du parent.
- [ ] Recette de l'interface réelle par Adrien avant statut terminé.

XP MEL : NON (pas de nouvelle leçon déjà prouvée et dédupliquée).

## Lot 2 — régression de la CI 51861020451
- Les contrats de contrôle vérifient les deux boutons MAX3 et les classent comme actions mutantes : aucun clic physique durant l'audit lecture seule. Les panneaux supprimés doivent rester absents.
- Les quatre paquets préparés `MEL-UI-AUDIT-01`, `-03`, `-04` et `-07` étaient déjà livrés intégralement sur le parent `36f60e60d13cd8e41487ee851517cef47357e51f` : chaque contenu cible correspondait exactement au fichier sur ce parent. Ils sont archivés octet pour octet dans `docs/archive/prepared/` pour empêcher le rejeu de snapshots antérieurs au nettoyage. La preuve fonctionnelle des missions demeure ouverte : aucun statut roadmap modifié.
- La suite CI et le navigateur sur le nouveau HEAD restent requis.

## Lot 3 — régression Linux Contracts 51869229062 (merge de test `afb10a68d652c7838bd088fad1e35c7a2c0c297f`, HEAD PR `0b3d445fd9a700d580c8fc7e0b7fa08247504aaa`)
- Rapport expurgé : 1 361/1 369 fichiers réussis, huit échecs. Recette réelle Chromium du même run : 61 PASS, 233 BLOCKED (preuves/actions non disponibles), zéro FAIL et aucune erreur JavaScript remontée. Données simulées, ni base réelle ni réseau externe.
- Réconciliation des contrats de l'interface : supprimer les attentes des widgets réellement retirés ; conserver le contrôle de santé dans Compétences, les preuves d'activité Code, STOP, retard de réponse, confidentialité, cohérence des conversations et le CAS de l'objectif dans une fixture isolée. L'objectif absent ne déclenche aucune lecture cachée.
- Correction fonctionnelle : une réponse de capacités invalide ou une erreur de lecture invalide le cache au lieu de présenter une liste vide comme preuve d'absence. Suppression du sous-chargeur de résumé devenu sans consommateur.
- Correction fonctionnelle : le bouton MAX exige désormais une observation explicite des deux booléens `paused` et `max_autonomy` du moteur MAX3 ; une observation partielle ne peut pas hériter l'autorisation précédente. L'arrêt d'un moteur actif reste disponible, le serveur reste seul décisionnaire.
- Contrôles locaux ciblés : 47/47 (33 surface/état/objectif/contrats statiques, 9 runtime ciblés et 5 contrôles de retrait/exécution VM). Syntaxe des fichiers modifiés valide. La fixture JSDOM et le navigateur ne peuvent pas être exécutés ici (JSDOM et binaire Chromium absents) : les tests complets et Chromium de la CI au nouveau HEAD sont indispensables.
- Toutes les preuves physiques, les commandes réelles, l'inventaire des autres surfaces et la validation intégrée restent ouverts ; aucun déploiement.

## Lot 4 — sondages de surfaces et CI 51874455976
- Rapport Linux `linux-regression-files` (artefact 17883996843, checkout `cce233a7837b8f38ad3458d627b02c9d5b741b33`) : 1 367/1 369 fichiers réussis ; seuls `skills-loading.test.mjs` et `test-runner-bounded-output.test.mjs` étaient en échec, aucun timeout de fichier.
- La fixture Compétences utilise désormais la frontière de fonction réellement présente, sans rétablir le sous-chargeur retiré ; les trois scénarios (erreur, données malformées, réponse tardive) restent inchangés. Le banc temporaire du runner copie aussi son module de deadline exact ; tous les contrôles d'exits, traces, temps et parallélisme restent actifs. 10/10 tests ciblés.
- Les demandes propriétaire ne sont lues que dans Conversation, l'XP détaillé dans Vue d'ensemble, et le quota cloud lorsque le panneau Avancé est réellement ouvert et visible. Actualisation lors de la navigation, de l'ouverture du panneau, du retour au premier plan et de l'intervalle commun ; aucun chevauchement de lecture de la même surface. L'action cloud exige toujours une preuve de quota plus un panneau ouvert et visible, sans modifier les règles du serveur ni le démarrage MAX. Les appels métier manuels restent disponibles. 17/17 tests interface/contrôle de surface, script navigateur rendu syntaxiquement valide.
- Chromium local non exploitable (binaire réel absent) : recette du nouveau SHA et qualification physique restent nécessaires. Aucun lancement, signature, installation ou déploiement.

## Lot 5 — contrôle visibilité de la CI 51876751213
- L'étape ciblée a signalé un seul sous-test en échec : « Professor boot is lightweight and live refresh is visibility-aware » (job 160386367615). Son expression recherchait l'ancien appel direct à la progression, retiré au lot 4.
- Le contrat contrôle désormais la garde document.hidden à l'intérieur du chargeur, la sélection Conversation / Vue d'ensemble, la coalescence et son appel par le timer canonique. Il interdit toujours les deux anciens sondages directs. Aucun changement de code d'exécution ou des autorisations.
- 28/28 contrôles locaux réussis : extraction exacte du sous-test concerné (les imports hors périmètre manquent dans l'arbre partiel) et les 27 régressions UI/Compétences/runner du lot précédent. Suite complète et navigateur du nouveau SHA requis.

## Lot 6 — recette Chromium et retrait des contrôles Council résiduels
- Linux Contracts 51883754368, artifact 17886904981 : le checkout de test `ff794fe2e23432b8886867acb02579b1296eee18` fusionne le HEAD `c3df765ececfedb2b8a653dad10a6b1703044b15` dans le parent #4406 `36f60e60d13cd8e41487ee851517cef47357e51f`. Chromium : 61 PASS, 233 BLOCKED (pas de base ni d'identité réelle, réseau externe interdit), 0 FAIL, aucune erreur JS. Confirmation des boutons MEL puis MAX sur une même ligne à 1440, 768 et 390 px, MAX désactivé sans preuve d'état ; l'artefact ne vaut pas recette de production.
- Suppression du dernier contrôle de partage du texte d'une capture Work avec Council et du champ d'autorisation dans le payload. Le serveur historique refuse implicitement le partage lorsque ce champ est absent. Le consentement d'interprétation de la capture et la vérification serveur de ses références, ainsi que l'arrêt local, sont conservés.
- Suppression de la carte de progression statique « Cycle d'évolution » : elle affichait des statuts figés, et son état des lieux multi-IA « obligatoire » ne correspond plus au fonctionnement demandé. La consultation manuelle Augmentio est conservée, distincte du développement ; libellés clarifiés.
- Test ciblé du vrai gestionnaire Work dans une fixture JS avec consentement explicite et vérification du payload (sans texte d'écran ni partage Council), conservation de la remise à zéro du consentement. Deux scénarios Chromium supplémentaires demandent la navigation visible et clavier entre Développement et Consultation, sans envoi de job ni consultation. Les résultats Chromium du nouveau SHA et la qualification avec les services réels restent requis.

## Lot 7 — lectures Companion et retrait du dernier couplage Objectif
- Le voyant Companion global et la fenêtre Activité partageaient la même route lourde mais lançaient des lectures indépendantes. Ils utilisent maintenant une seule lecture en cours, sans cache après résolution, avec délai borné de 12 secondes et validation `ok === true`. La lecture initiale part du cycle canonique d'autonomie, pas de deux appels au démarrage. Les erreurs et valeurs non booléennes affichent un état inconnu, jamais « connecté » ni « hors ligne » inventé.
- Le sondage Code reste distinct (état MAX frais après une action propriétaire) et ne lit que si le panneau Code est réellement ouvert et visible. L'ancien indicateur `objectiveVisible` toujours faux et son horloge résiduelle sont retirés de la version active ; l'écriture d'objectif explicite et la protection au changement de conversation subsistent.
- 21/21 tests ciblés UI, surface, suivi et nouvelle coalescence ; 11 autres contrôles locaux réussis, et six scénarios de la suite élargie n'ont pas pu être lancés jusqu'au corps du test (JSDOM et modules du checkout partiel absents). Le client HTML rendu est syntaxiquement valide. Recette Chromium/Linux Contracts exacte obligatoire ; aucune interaction avec des services de production.

## Lot 8 — CI 51924707237 sur 7158dec6
- Linux Contracts, job 160540008652 : quatre sous-tests en échec, tous liés au changement volontaire de frontière du lecteur Activité/Companion (ancien appel jfetch exact, ancienne attente de deux requêtes simultanées, extraction JS incluant une nouvelle déclaration et ancien rendu couplé au voyant).
- Les contrats vérifient maintenant le lecteur partagé réel : **une** requête pendant l'ouverture simultanée, délai 12 s, polling unique 15 s, document masqué sans lecture, refus HTTP et payload invalide, dernier état affiché explicitement périmé, récupération au prochain reçu, fermeture des panneaux et valeurs Companion non booléennes affichées inconnues. Le rendu de la roadmap conserve ouverture/fermeture et état par panneau, sans écrasement direct. Aucun changement de runtime ni des autorisations.
- 27/27 tests locaux ciblés réussis (dont trois sous-tests exacts isolés des imports absents du checkout partiel). OAuth de la CI parent réussi ; la suite Linux et la recette navigateur du nouveau SHA restent requises.


## Lot 9 — clôture de l'inventaire et conservation du paquet historique
- Artefact 17907276538 du checkout de test `1119dc79f3f53e8bbb0bb11ff11f18f08851caa7` : 9 routes, 311 cellules, 94 PASS/217 BLOCKED/0 FAIL. SHA-256 `9506b83ea4bb18833856355a1b8d7e30a856a062301a49797cc33e2d2fda0587` revérifié. Inventaire de 222 contrôles, aucun identifiant dupliqué par route, aucun nom accessible manquant dans ce rapport. Mode Workshop `/professor?mode=workshop` vérifié séparément sur les trois blobs exacts du HEAD `7d4eed3b` : six liens de navigation, quatre cartes de statut moteur indisponible, aucun script, formulaire ou commande mutante. Le panneau Professor actuel génère 169 contrôles statiques, 106 identifiants de contrôle présents dans l'inventaire antérieur, aucun nouvel ID ni identifiant double/manquant ; 33/33 tests ciblés et JS émis syntaxiquement valide. Aucun test visuel actuel ni raccordement des ateliers revendiqué. Les 217 cellules bloquées, la recette réelle et le nettoyage supplémentaire éventuellement révélé restent ouverts.
- Les CI du HEAD `7d4eed3b` (Linux Contracts 51946373271 et voix 51946373258) refusent l'ancien paquet préparé MEL-UI-AUDIT-06 : trois cibles correspondent octet pour octet, la quatrième (test reçu Work) ne diffère que de l'argument epoch ajouté pour le contrat de contexte. Le paquet historique est archivé byte-for-byte, SHA-256 `35f62128bd7d5c0337d8fd0b8d5f7471c92fce1d721e982688f67199a7087ba7`, et ne peut plus rejouer l'ancien test. Même archive dans #4410. Aucune preuve roadmap, reçu de production ni autorisation modifiés. Nouvelle CI intégrale requise.

- Réconciliation inter-PR #4410 → #4406 → #4412 : les paquets `MEL-UI-AUDIT-03` et `-04` utilisent le chemin canonique `docs/archive/prepared/council-retirement/` de #4410, avec les octets corrigés par #4406 (les versions originales restent identifiées dans l'historique Git). Une fusion isolée Git des deux fichiers exacts reproduit les deux conflits rename/rename avant correction et les élimine après correction ; absence des chemins actifs et des doublons, SHA-256 des deux archives vérifiés. Ce test ne qualifie ni le runtime ni la mission historique.

- Synthèse historique LoRA Kaggle : les statuts inconnus ou les seuls succès GitHub ne sont plus présentés comme une preuve d’entraînement GPU ; aucun redémarrage, zéro coût ni activation ne sont déduits d’un libellé ou de la feuille de route. Les gates et l’état runtime restent distincts et le résumé est effacé lors d’une lecture échouée. Le profil MiMo local et ses preuves restent à qualifier (#4414).

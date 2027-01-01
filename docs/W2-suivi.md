# MEL • Suivi commun des audits

[Inventaire par commande](W2-inventaire.md) · [Recettes, routes, mesures et demandes W3](W2-audit.md) · [W2 #4489](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4489) · [Audit transversal #4486](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4486)

Une coche couvre uniquement le résultat local décrit. Les cases ouvertes englobent les signalements transmis sur 2cd1a2e, les pistes et les travaux restants. Reproduire sur la tête courante avant correction. Les études avec SQLite, simulateurs ou Chromium isolé ne prouvent aucun incident en production. Les nombres de tests de différentes passes se recouvrent.

À chaque GO, consulter #4454, #4457, AGENTS.md, les directives dont Workers AI, les PR, les trois branches et le dernier commentaire de reprise. Garder une branche et un répertoire dédiés. Renseigner par identifiant le SHA, le scénario, la preuve, la décision, les blocages et le prochain essai. W2 couvre l’interface et ses tests. Les contrats serveur vont à W3 pour qualification. Ni publication, ni signature, ni moteur MAX3, ni workflows, ni pages autonomes dans ce lot.

## P0 • Échanges Android et collecteur — clients et serveur

- [x] A01 Reproduire sur /api/android/v1/chat le lot de dix réduit à huit et le succès apparent à zéro en panne D1. Voir scripts/w2-interface-clients.mjs.
- [ ] A02 Acquitter uniquement les identifiants persistés. Conserver les rejets et les ajouts pendant le transfert. Tester dix messages, panne et reprise.
- [ ] A03 Séparer le curseur de réception de l’archivage sortant. Relire les échanges d’un autre appareil antérieurs au dernier envoi.
- [ ] A04 Persister localement avant acquittement. Vérifier après redémarrage à froid du ViewModel et hors ligne.
- [ ] A05 Conserver le même identifiant de tour en cas de réponse perdue. Réconcilier avant toute réexécution.
- [ ] A06 Dépasser 10 000 messages par lots ordonnés avec curseur et has_more. Borne sans suite reproduite.
- [ ] A07 Sérialiser pause, progression et capture du collecteur. Perte concurrente reproduite par A01.
- [ ] A08 Sur /api/gen2/import/chatgpt-archive, conserver les rejets après 207 et ok:false. Reprendre uniquement les messages manquants.
- [ ] A09 Sur /api/gen2/import/chatgpt-status, rendre le comptage indisponible explicite. Interdire memory_sync_complete si le compte est inconnu.

## P0 • WORK et Taskmarket — simulations sans soumission réelle

- [ ] T01 Réserver avant création de commande dans taskmarket-autosubmit.js. Deux reprises concurrentes doivent laisser au plus une commande PC exécutable.
- [ ] T02 Réconcilier une réponse cloud perdue avant repli PC, avec identifiant commun. Vérifier la déduplication distante.
- [ ] T03 Bloquer le cycle si le décompte quotidien D1 échoue. Tester quatre brouillons existants.
- [ ] T04 Dans work-schedule.js, filtrer les reprises avant la limite de dix et parcourir toute la fenêtre de trois jours.
- [ ] T05 Lire le résultat terminé derrière vingt commandes en attente sans famine.
- [ ] T06 Honorer MEL_WORK_DAILY_SUBMISSIONS=0. Tester séparément la valeur absente et MEL_WORK_AUTOSUBMIT=off.
- [ ] T07 Dans open-loop-service.js, ignorer un événement plus ancien que le dernier état terminal. Vérifier le suivi et mesurer séparément tout rejeu.
- [ ] T08 Dans work-capabilities.js, distinguer création réussie et suivi manquant. Réparer le suivi au nouvel appel sans second DAG ni WORK_DAG_ALREADY_EXISTS trompeur.
- [ ] T09 Encoder sans ambiguïté les couples contenant « :: ». Tester deux couples distincts et la compatibilité des clés existantes.

## P0 • Sauvegardes et récupération — W3

- [ ] S01 D1, préserver le type JSON de secret_references sans exposer de secrets. Comparer les données restaurées au contrat et distinguer l’export expurgé.
- [ ] S02 Détecter les écritures concurrentes ou lire un instantané cohérent. Tester une suppression entre deux pages OFFSET.
- [ ] S03 R2, restaurer les métadonnées personnalisées de propriété et d’expiration avec les octets.
- [ ] S04 Distinguer inventaire, copie facultative dans le même bucket, copie indépendante et restauration éprouvée. Simuler perte du stockage source.
- [ ] S05 Dans shardvault-memory-export.js, distinguer table optionnelle absente et échec D1 essentiel. /api/gen2/shardvault/snapshot doit signaler toute couverture incomplète même après publication.
- [ ] S06 Paginer chaque table dans un ordre stable, annoncer le total et les limites. Tester trois lignes avec limite deux puis 10 001 lignes.
- [ ] S07 Appliquer le masquage aux champs JSON sérialisés dont metadata_json et tester les valeurs factices imbriquées ou invalides.
- [ ] S08 Vérifier la restitution des memory_candidates en attente ou expliciter leur exclusion et le chemin de récupération alternatif.
- [x] S09 En interface, distinguer un snapshot désactivé avec HTTP 200 skipped d’un reçu de création. La complétude reste ouverte en S05–S08.

## P1 • Bus, reprise et entretien — W3

Capacités déclarées dans event-bus-capabilities.js. Contrat à vérifier via /api/gen2/capabilities/execute selon disponibilité. Usage réel à établir avant toute conclusion sur la production.

- [ ] E01 event.pull, ne retourner que le bail réservé au consommateur initial. Simuler expiration et réattribution avant relecture, vérifier event.ack et event.fail.
- [ ] E02 Isoler le JSON invalide en tête de file, borner les reprises et laisser passer les événements valides du lot suivant.
- [ ] E03 event.list, atteindre le 501e résultat avec filtres, curseur et ordre déterministe.
- [ ] E04 Identifier l’appelant de notification-service.js. Réconcilier IN_PROGRESS après panne entre réservation et envoi, sans doublon.
- [ ] E05 Établir si la rétention D1 a un appelant actif avant de la déclarer opérationnelle.
- [ ] E06 Dans media-vault-cleanup.js, atteindre les objets expirés après 500 objets conservés par préfixe.

## P1 • Conversation, recherche et planification — W2 et W3

- [x] C01 Rejouer les limites et pannes de recherche sur base locale avec scripts/w2-interface-sql.mjs. Voir les résultats dans le protocole.
- [ ] C02 Paginer conversation.list au-delà de 100 et conversation.messages.list au-delà des 1 000 plus anciens. Exposer la suite et l’ordre.
- [ ] C03 Sur /latest, sélectionner une active avant limitation même après 100 archives. Aligner /by-id sans adoption implicite des archives sans propriétaire. Migration contrôlée séparée.
- [x] C04 Afficher 60 puis 20 messages en ordre dans les deux modes, signaler la borne et refuser la reprise automatique d’une archive.
- [ ] C05 Charger au-delà de 80 côté serveur et interface, sans doublon ni saut de lecture.
- [x] C06 Récupérer la réponse par identifiant du tour et conserver les métadonnées addMsg. Tester deux textes identiques.
- [x] C07 Signaler l’échec d’archivage en mode complet et la limite de l’aperçu à 80 000 caractères.
- [ ] C08 Dans chat-stream.js, distinguer fin sans événement terminal et réponse complète jusque dans l’archive.
- [ ] C09 Conserver le texte final après filtrage du premier fragment et accepter « We are ready. ».
- [ ] C10 Afficher les sources échouées de memory.retrieve et le résultat partiel au lieu d’un faux zéro.
- [ ] C11 Tester « IA », « été » et « ÉTÉ » dans le collecteur et harmoniser la normalisation Unicode.
- [ ] C12 Mesurer le rappel des souvenirs anciens sans recouvrement lexical avant choix d’index.
- [ ] C13 Sur /api/files/upload, indiquer l’extraction partielle au seuil de 120 000 et la quantité effectivement analysée.
- [ ] C14 Sur /api/chat, respecter dates explicites et matins locaux, préserver les points des courriels et fichiers, annoncer ou lever la limite de 14 jours des non-lus.
- [ ] C15 Recomposer sans perte tous les segments d’une demande longue dans work-capabilities.js.
- [ ] C16 Préserver authorization_id et max_tokens légitimes dans plan et DAG sans affaiblir le masquage.
- [ ] C17 Distinguer relance volontaire et nouvelle tentative réseau dans mel-general-kickoff.js, y compris après blocage.
- [ ] C18 Paginer les projets dans les deux sens et retrouver chaque identifiant sur 1 001 projets.

## P0 puis P1 • Planification — W3

Cas SQLite transmis, sans exécution Work. Vérifier les contrats de work-capabilities.js et d1-planning-store.js indépendamment des dix tests existants.

- [ ] P01 Distinguer deux plans de 196 caractères identiques sur les 195 premiers. Contrôler identité complète et paramètres A/B avant toute réutilisation de travail.
- [ ] P02 Rendre atomiques les transitions concurrentes de deux tâches. Relire les deux modifications et leurs événements.
- [ ] P03 Faire concorder work_dag_id et le JSON si liaison et édition se croisent. Interdire toute nouvelle édition manuelle après liaison.
- [ ] P04 Enregistrer ensemble transition et événement ou réparer exactement une fois l’historique après panne.
- [ ] P05 Paginer les événements de planification et vérifier l’accès au 201e avec reprise sans doublon.

## P1 • Parcours de l’interface — W2

Pour fermer chaque vue, compléter les lignes de l’inventaire par état et par commande. Vérifier fonction utile, entrée directe ou déléguée, source, date et invalidation, résultat visible, chargement, vide, erreur, indisponibilité, arrêt, accès refusé et réessai. Documenter les états inapplicables. Isoler toute écriture. Conserver les fonctions sans remplacement prouvé.

- [x] U01 Relever le DOM rendu sur ordinateur et mobile, parcourir onze vues, huit thèmes et six liens Workshop. Détails et limites dans W2-audit.md.
- [x] U02 Corriger trois pseudo-liens de Développement et rendre le badge Companion accessible au clavier. Contrôler le pointage sous refus aux trois largeurs.
- [x] U03 Conserver le brouillon des demandes propriétaire, signaler refus et erreur de mise en file, proposer une nouvelle lecture.
- [x] U04 Effacer les indicateurs de progression périmés et ne pas conserver en cache les échecs de lecture des appareils et connexions.
- [x] U05 Réserver les anciennes observations MAX2 aux archives du panneau Code. Vérifier les confirmations, erreurs et demandes simultanées dans professor-live-activity.
- [x] U06 Limiter la purge PWA aux anciens caches MEL et espacer les lectures LoRA au repos.
- [ ] U07 Accueil et vue d’ensemble, qualifier fraîcheur des fournisseurs, objectifs et demandes. Confier compteurs, filtres, cache, chargement et résumé roadmap à W1.
- [ ] U08 Normal et conversation complète, tester micro, voix, avatar, pièces jointes, thèmes, choix de calcul, arrêt du flux, relance et reprise après déconnexion.
- [ ] U09 Ordinateur, vérifier sélection explicite, disparition, appairage, révocation, capture et séparation PC/cloud. Contrôler le PC et la commande du reçu.
- [ ] U10 MINI, valider installation, terminal, caméra, arrêt, absence de matériel et retour en ligne.
- [ ] U11 Mémoire, vérifier propositions, recherche, imports, erreurs partielles, export et restauration sur jeux isolés.
- [ ] U12 Consultation multi-IA, vérifier sélection, indisponibilité partielle, provenance de chaque réponse, synthèse et annulation.
- [ ] U13 Travail et Développement, vérifier lancement fictif, commandes en attente, résultats, pièces, consentement et navigation de retour.
- [ ] U14 Connexions, qualifier Google et Pipedream, expiration, retrait, autorisation refusée et reconnexion simulée.
- [ ] U15 Compétences, comparer chaque action au registre et vérifier les résultats autorisés, désactivés et refusés.
- [ ] U16 Diagnostic, vérifier horodatage, portée du contrôle, réessai et textes compréhensibles.
- [ ] U17 Entraînement, distinguer profils principaux, expérimentaux et historiques. Contrôler Qwen, Abliteration, MiMo, LoRA et Kaggle sans lancement réel.
- [ ] U18 Activité, distinguer dernier reçu, test, file, pause, report, exécution et livraison prouvée de MAX3. Vérifier les missions orphelines et la continuité entre versions avec W1.
- [ ] U19 Navigation, vérifier /, /mvp, /professor, Workshop, liens directs, anciens alias et redirections. Qualifier /professormel sans créer de route par supposition.
- [ ] U20 Recenser les commandes conditionnelles après succès, menus Plus, fenêtres, filtres, panneaux avancés, liens obsolètes, raccourcis et vues orphelines.
- [ ] U21 Tester tabulation, focus au retour, Échap, Entrée, Espace, flèches, Home/End, lecteur d’écran, zoom, rotation et tactile physique. Documenter les doublons utiles.
- [ ] U22 Avec W3, vérifier les passages vers Travail, Contingence, Veille, ShardVault, outils, installations et autres pages autonomes, y compris les routes non liées.

## P2 • Audit transversal et maintenance

Le rapport du 1er janvier sur 2cd1a2e puis 8e507dbb indique 2 605 fichiers analysés et 206 tests ciblés. Il mesure uniquement le résumé local sans réseau ni D1, de 72,9 à 58,1 ms en médiane et de 10 à 0 appels au bus. Les 104 et 236 tests d’intégration transmis couvrent d’autres combinaisons de PR. Aucune extrapolation à la production.

- [ ] M01 Réconcilier #4483, #4485, #4486, #4487 et W2 sur la tête à livrer. Rejouer les trois liens, le résumé déclaratif et la disparition des nombres figés.
- [ ] M02 Contrôler les six lecteurs concurrents, l’ordre des capacités, les validations communes de projets et le retrait des lectures inutiles de #4486.
- [ ] M03 Qualifier les 14 groupes restants sur 15, dont codeConfig et sept saveState. Vérifier l’isolation des identifiants et les copies PowerShell de distribution.
- [ ] M04 Examiner les 179 modules hors graphe statique, imports dynamiques, wrappers, scripts et tests avec src/audit. Exiger remplacement et absence d’usage avant retrait.
- [ ] M05 Classer les checkpoints et handoffs historiques à la racine. Préparer séparément archive/checkpoints-2026-09/ après vérification des références. Préserver les sources vivantes et n’ajuster .gitignore que si utile.
- [ ] M06 Tenir un index court des cinq points d’entrée, des directives, du registre roadmap, de l’état d’autonomie et des preuves D1. Distinguer les instantanés historiques.
- [ ] M07 Confirmer les entrées canoniques normal et complet, conserver professor-activity-runtime.js actif. Extraire par parcours CSS, navigation, chat, diagnostic et LoRA, coordonner la roadmap avec W1. Objectif proposé de 50 à 70 % du fichier à confronter aux mesures.
- [ ] M08 Mesurer HTML, gzip, rendu, bundle Worker, démarrage à froid et coût CPU/D1/GitHub par route. Comparer à charge égale.
- [ ] M09 Tester cache court des données publiques stables, invalidation, activité allégée et réduction du polling. Préserver no-store privé.
- [ ] M10 Mesurer migrations répétées, balayages de 512 mémoires, index d’empreintes canoniques et déduplication avant optimisation.
- [ ] M11 Mesurer la mémoire avant lecture des formulaires volumineux et lors de la conversion vocale en tableau.
- [ ] M12 Comparer les suites réellement répétées par SHA, alias npm et tests obsolètes. Étudier une validation UI/docs ciblée sans retirer de contrôle obligatoire.
- [ ] M13 Classer le délai de 180 s du test historique autonomy-implementation-planner V7. MAX2 est retiré. Identifier les invariants encore requis et leur couverture actuelle sans réactiver cet ancien moteur.
- [ ] M14 Documenter responsabilités, validations défensives des entrées, gestion centralisée des configurations et cycle de rotation, sans exposer de valeurs ni modifier les protections.
- [ ] M15 Vérifier séparément les builds Android, Windows, Firefox, firmware, matériel et isolation Companion.

## P0 puis P1 • Mémoire et activité — W3

Points R01–R05 précédemment suivis dans la description de #4489 ; les constats et leurs limites sont conservés ici.

- [ ] R01 **Mémoire, P0** · Dans exchange-sync.js, distinguer échec D1 et doublon. Simulation W2 sur de3b11a7 : success:false donne inserted 0 et alreadyPresent 1. Tester séparément la non-avancée du curseur.
- [ ] R02 **Troncature, P1** · Conserver la longueur initiale et appliquer une seule limite. Sur 13 000 caractères, W2 obtient 12 000 et truncated:false au seuil par défaut, 12 000 et true pour une limite de 20 000.
- [ ] R03 **Rattrapage, P1** · Isoler l’archive à métadonnées JSON invalides, signaler son identifiant et reprendre les conversations suivantes dans chatgpt-memory-backfill.js. Signalement à reproduire.
- [ ] R04 **Journal, P1** · GET /api/mel/activity doit distinguer audit_logs indisponible et zéro événement. La lecture de safeRows dans ui-entry.js convertit une erreur en tableau vide. Exposer les sources en erreur et un état partiel.
- [ ] R05 **Preuve, P1** · Sur cette route, W2 reproduit avec buildActivitySnapshot et un job contenant seulement id et status COMPLETED la mention de preuve corrélée. Afficher « déclaré terminé » sans reçu validé. Qualifier séparément l’ancien full-mode-control-enhancer.js et le panneau Code qui lit /api/gen2/autonomy/activity.

## P1 • Complément d’audit du 1er janvier

Sur abdc8d843695fb4c13d60abc25c7432110447c84, 500 fichiers JavaScript ont fait chacun l’objet d’un balayage statique heuristique, et non de 500 audits approfondis. `node scripts/w2-audit-screen.mjs` produit leur liste, les lignes candidates et les sept familles de motifs. Sélection : premiers chemins de src par ordre de parcours trié, hors chemins à noms de sécurité ou cryptographiques ; de src/activity/activity-snapshot.js à src/learning/lora-technical-validation.js. Les motifs sont des indices, pas des défauts prouvés. Les autres fichiers, les builds clients, le matériel et la production restent hors de ce balayage.

Les reproductions suivantes utilisent des données fictives, SQLite en mémoire et, pour K01, un bucket et un registre de capacités simulés. Elles ne démontrent pas un incident en production. Une réparation doit être vérifiée sur le SHA de travail courant.

- [ ] U23 **Pièces jointes, W2** · Dans src/pages/mvp-runtime.js, préserver pendingFiles si le message composé dépasse 100 000 caractères. Reproduction : avec un fichier en attente et 100 001 caractères, le texte et l’erreur restent affichés mais la liste des fichiers devient vide. Tester aussi le dépassement causé par le contexte joint et l’envoi après correction.
- [ ] C19 **Contexte de conversation, W3** · Dans src/api/conversation-focus-store.js et src/api/native-chat.js, distinguer absence de contexte et erreur de lecture ; ne pas écraser l’ancien état après une lecture échouée. Reproduction : une panne SELECT simulée renvoie null, puis une sauvegarde réussie de « continue » remplace les contraintes et sujets exclus par des listes vides. Tester également une contrainte sortie des 40 messages récents et une panne d’écriture. Ces contraintes sont des instructions de contexte, pas une preuve de contrôle d’autorisation.
- [ ] K01 **Fichier de connaissance, W3** · Dans src/api/knowledge-intent.js, préserver les retours à la ligne et le contenu du fichier demandé, ou refuser explicitement un dépassement avant création. Reproduction : une demande contenant 5 030 caractères produit et relit un fichier de 3 956 caractères sans retour à la ligne ; la vérification d’intégrité confirme seulement le contenu déjà tronqué. Tester la limite d’entrée réelle et le contenu exact.
- [ ] O01 **Objectifs, W2/W3** · Une nouvelle tentative du même tour dans Professor appelle maybeTrackObjective avant l’identification du tour existant. saveObjective remplace l’objectif actif et réinitialise ses étapes. Reproduction API : une étape passée à done revient à doing après le même texte. Utiliser une identité de tour et tester le rejeu ainsi qu’un nouvel objectif volontaire identique.
- [ ] O02 **Objectifs corrompus, W3** · Dans src/api/chat-objective-api.js, ne pas convertir des étapes JSON invalides en liste vide modifiable. Reproduction : après corruption simulée, la lecture renvoie [] et l’ajout d’une étape écrase les anciennes données. Signaler l’erreur et préserver la valeur originale.
- [ ] O03 **Objectifs multilignes, W3** · Dans src/chat/objective-plan.js, préserver les séparateurs avant le découpage. Reproduction : trois lignes demandées deviennent un seul titre et quatre étapes génériques. Tester les lignes, les points-virgules et la limite MAX_STEPS.
- [ ] O04 **Visibilité des objectifs, W2** · Analyse statique : objective-tracking-runtime.js absorbe les échecs ou le délai de la requête ; le panneau d’objectifs étant retiré, aucune confirmation de cette persistance n’est présentée dans le chat. Définir le contrat attendu et tester échec, délai et résultat ambigu sans rejouer aveuglément une écriture.

## Livraison

- [x] L01 Ouvrir #4489 vers main avec inventaire, recettes reproductibles et transmission des contrats à W3 dans le dépôt.
- [ ] L02 Contrôler les échecs locaux et la CI au SHA exact, rejouer les pages principales et un parcours d’activité. Documenter toute divergence.
- [ ] L03 W1 seul pour fusion et déploiement. Recontrôler le 429 image signalé, la directive Workers AI, les versions autorisée et servie, les preuves récentes et la continuité. Un horaire prévu ne prouve aucune publication.
- [ ] L04 À chaque reprise, rapprocher la liste du dernier commentaire #4457 et conserver les résultats par SHA, y compris ceux restant à vérifier.

XP MEL — NON. Aucun changement de règle.

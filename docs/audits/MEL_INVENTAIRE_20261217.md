# MEL · Inventaire fonctionnel du 17 décembre 2026

[173 exigences et preuves](MEL_EXIGENCES_20261217.md) · [245 capacités](MEL_CAPACITES_20261217.md) · [Contrats, modules, historique et MINI](MEL_MODULES_20261217.md)

Audit du code `cc05a5d7e4fa8bf39927da699a213adce3abcf0e` et du Worker `3df439f02d8b8baa26f491766a8a8b3b3a20598b`. La [roadmap maître](../../src/roadmap/master-roadmap.js) garde l’ordre et les identifiants officiels. Les tableaux décrivent un instant précis. Ils ne modifient aucune priorité ni aucun statut de MEL.

## Contrôle complémentaire du 18 décembre

Les tableaux du 17 décembre restent datés de leur exécution. Au [contrôle de production sur `96ec9e0c`](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/50254689087), les 173 identifiants et leurs statuts concordaient encore avec le tableau des exigences. Les 112 preuves récentes du registre ne certifient ni les parcours matériels ni une livraison autonome.

Sur le code de la [PR #4261](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4261), 247 capacités entrent dans le périmètre MEL de cet audit. Le registre en expose 250, dont trois vérifications liées à un pilote externe exclu de l’essai. Deux contrôles complètent le tableau historique des 245 capacités MEL.

| Contrôle supplémentaire | Ce qu’il vérifie | Limite |
| --- | --- | --- |
| `evolution.proof-loop.verify` | Contrat de correction et de régression de MAX2 | Demande une identité de déploiement en présence d’une base |
| `media.local-voice-roundtrip.verify` | Concordance des reçus locaux de synthèse et de transcription | Demande un déploiement identifié et une vraie paire de reçus |

Dix passages isolés avec SQLite, les migrations D1, `LOCAL_ONLY` et le réseau coupé donnent les mêmes résultats. Les 247 contrats sont valides. Chaque passage compte 67 succès d’exécution, 109 refus de la sonde, 41 résultats partiels et 30 dépendances externes bloquantes. Pour les contrôles logiciels ciblés à faible risque, 40 sur 48 réussissent lors des trois passages. Les huit autres nécessitent une identité de déploiement, des preuves réelles ou des données absentes de la base isolée. Aucun de ces résultats locaux ne change les statuts en production.

## Régression du codeur local MAX2

Le [correctif du codeur](../../src/learning/max2-regression.js) donne au modèle une entrée distincte tirée du calcul relu quand Teacher demande un test générique. Il conserve le scénario précis de Teacher lorsqu’il existe. Une réponse hors format ne fournit aucun fragment de code à l’essai suivant.

Pour reproduire les contrôles déterministes, exécuter `node --test tests/gen2/max2-reviewed-boundaries.test.mjs tests/gen2/max2-literal-boundaries.test.mjs tests/gen2/max2-roadmap-coder.test.mjs`. Pour qualifier un modèle local, comparer la même version du modèle avant et après avec le même échantillon. Vérifier que chaque nouvelle assertion échoue sur la version initiale, passe après correction et préserve les tests antérieurs. Tester aussi des entrées absentes du contexte.

Sur huit fonctions JavaScript courtes avec Qwen2.5-Coder 1.5B, le banc CPU est passé de 1 réussite sur 8 à 8 sur 8. Les huit exercices passent également sous Ollama. Quarante entrées supplémentaires sont vérifiées par environnement. Les essais portent sur le code proposé, en dehors de la file de production. Ils ne valident ni le mandat propriétaire ni une publication par MAX2. Les contrôles Teacher, Council, CI et arrêt propriétaire restent applicables aux futures propositions de MEL.

## Ce que les preuves permettent de dire

- 19 phases et 173 exigences. Sur les 133 déclarées terminées, 102 ont aussi une preuve complète du registre en production. Le rapport en lecture seule 50112966899 compte 112 preuves complètes au total, 4 partielles, 2 en échec, 25 absentes et 30 déclarations sans preuve automatique. **64,7 % mesure la présence des preuves du registre**. La réussite de toutes les tâches d’un utilisateur reste à établir.
- Les deux contrôles en échec concernent la coordination des modèles et le contrôle de coût. Un refus de politique, une indisponibilité de modèle et un défaut du logiciel demandent des diagnostics différents. Ne pas assouplir les plafonds. Les quatre preuves partielles portent sur MEL-MEM-07, MEL-MEDIA-02, GEN2-28 et GEN2-30.
- La suite locale a réussi sur 1 309 fichiers, la CI 50109407276 a réussi, puis la publication 50109497857 a échoué sur un contrôle du JavaScript compilé. Le retour à la version précédente a été constaté en lecture seule. La finalisation technique du retour arrière a signalé un écart d’identité. Les correctifs #4200 et #4201 sont postérieurs à cet instant.
- Le niveau de preuve est parfois trop faible. MEL-WORK-02 accepte la sauvegarde et la relecture du plan. MEL-WORK-03 accepte un audit de capacité. MEL-RES-01 accepte une lecture de l’état. Ces signaux seuls ne démontrent ni livraison, ni confirmation de l’action, ni résistance à une interruption.
- Trois passages du diagnostic logiciel sur 245 capacités, sans sortie réseau. 66 réussites bornées par passage, 108 refus selon la politique de la sonde, 41 résultats partiels et 30 blocages externes. Le refus attendu d’une action coûteuse ou destructrice constitue une protection. Les essais de diagnostic séparés sont détaillés dans le registre.

## Rapprochement des sources

La [spécification Gen2](../MELITURGOS-MASTER-SPEC.md) couvre 34 rubriques. La [checklist](../MELITURGOS-MASTER-CHECKLIST.md) comporte 66 numéros. 62 se retrouvent directement dans la roadmap. Quatre besoins sont à suivre aussi par leur nom.

| Ancien numéro | Engagement | Source actuelle à contrôler |
| --- | --- | --- |
| GEN2-19 | Professeur et Teacher, chaîne question, réponse, correction, leçon | [Teacher](../../src/teachers/teacher-interface.js), [Mentor](../../src/learning/mentor-engine.js), P05 et P06 |
| GEN2-64 | Nettoyage après stabilisation, séparation des responsabilités | [Nettoyage](../CLEANUP-ROADMAP.md), [audit](../../scripts/architecture-audit.mjs) |
| GEN2-65 | Évaluer le remplacement du modèle, mesurer coût, latence, qualité et réversibilité | [Migration](../MEL-V2-QWEN38-MIGRATION.md), P05 et P13 |
| GEN2-66 | Apprentissage des outils avec reprise du corpus de base et contrôle de l’oubli | [Développement](../MEL-DEVELOPMENT-ROADMAP.md), [apprentissage](../MEL_PARAMETER_LEARNING.md), P06 et P19 |

Les matrices [fonctionnelle](../FEATURE-MATRIX.md) et [connectivité](../CONNECTIVITY-MATRIX.md), les 21 familles historiques et les dix lots MINI complètent le recensement. Les mentions d’anciens moteurs, d’adaptateurs simulés et les chemins de test déplacés doivent être confrontés au point d’entrée actuel [visual-final-entry.js](../../src/visual-final-entry.js). Les contrats de l’application installable, de la portabilité, de la publication et de la liaison matérielle ont des rôles distincts. Voir [PWA](../../src/pages/pwa-manifest.js), [portabilité](../../src/portability/provider-neutral-manifest.js), [release](../../src/security/release-manifest.js) et [Link V2](../../contracts/mel-link-v2.json).

Le [manifeste](../../src/roadmap/manifest-01-acceptance.js) demande d’abord une lecture réelle des outils, une reprise avec progression durable, une capacité nouvelle vérifiée jusqu’au bus et un Council indépendant. La recette physique reste séparée et ouverte tant que le matériel ne fournit pas de preuve. Les projets exclus de l’intervention ne sont mentionnés dans les tableaux qu’au titre des dépendances de MEL.

## Parcours à vérifier jusqu’au résultat visible

Les scénarios suivants précisent ce qu’il faut observer au-delà du test automatique de la colonne « Critère instrumenté ». Un résultat indiqué comme attendu reste à qualifier.

| Surface | Cas utilisateur et exigence en cas de panne | État au moment de la mesure |
| --- | --- | --- |
| CORE, identité et contexte | Envoyer deux demandes, corriger la seconde, interrompre un flux, reprendre la bonne conversation et obtenir un résultat ou une erreur utile. | 96 requêtes HTTP locales réussies, six clients, médiane 156 ms, p95 230 ms et maximum 232 ms sur la statistique déterministe. Aucun débit d’inférence déduit. |
| Normal, Professeur et Code | Coller texte et média, suivre l’appel d’outil et le résultat, annuler puis écrire de nouveau, rouvrir le code et son état. | [Recette antérieure](MEL_CHAT_SURFACES_20261217.md). La règle de présentation masque le plan et le statut du code même après ouverture. Trois échecs reproduits sur l’isolation des objectifs et les mises à jour concurrentes. |
| FIDES et Workshop | Tester invitation, session expirée, confidentialité, limite et retour au chat. Ouvrir un atelier et distinguer un catalogue de compétences d’une action autorisée. | Les tests de session et du catalogue passent. Les reçus d’un atelier externe restent distincts. |
| Mémoire, graphe, chronologie, recherche, import | Rappeler une correction datée sur un autre appareil, isoler les comptes et les échanges privés, rejouer un import sans doublon. | 12 conversations relues après redémarrage du Worker local. Les diagnostics de contradiction et de mémoire globale manquent de données dans la base vierge. |
| Modèles, Ollama et ressources | Perdre le moteur pendant la réponse, revenir à un moteur local autorisé ou indiquer son indisponibilité. Observer CPU, mémoire, file et annulation. | Un petit modèle CPU a répondu aux sept cas d’un essai séparé avec un score moyen de 39,3 %. Ni promotion ni parité démontrée. Un appel local ne doit consommer aucun crédit distant. |
| Teacher, Mentor, Council et Augmentio | Demander un avis sur le code exact, refuser une réponse ancienne, garder les votes indépendants, interrompre un appel retardé et mesurer le coût. | Modèles retirés à filtrer selon [l’inventaire](../WORKERS_AI_RETIREMENTS_20261217.md). Les deux défauts AUG demandent une nouvelle preuve autorisée. |
| Apprentissage et LoRA | Corriger une erreur, retrouver une seule leçon persistante, reprendre le suivi d’entraînement et comparer avant et après sur corpus indépendant. | Le contrôle logiciel de compatibilité ne certifie aucun poids. Le gain, la compatibilité des adaptateurs et le retour arrière doivent précéder toute promotion. |
| WORK, objectifs, tâches, agents et notifications | Lancer trois missions indépendantes, perdre un bail après une étape, reprendre les étapes manquantes, rendre le livrable consultable une seule fois. | Planification et persistance couvertes. Demander une preuve de livraison par mission, y compris si un outil renvoie un succès vide. |
| MAX, MAX2 et Bridge | Générer une proposition, attendre une autorisation, reprendre après perte de bail, contrôler le diff, le SHA, les tests, le refus et l’arrêt. | 751 tests locaux ciblés réussis. Le [laboratoire](../MAX2-LAB-CONTRACT.md) et la [frontière de bascule](../MAX2-RUNTIME-CUTOVER-BOUNDARY.md) distinguent calcul et exécution. Aucune activation. |
| Founder, connecteurs, courrier et agenda | Lire les derniers non-lus puis changer le nombre demandé, interroger demain au changement d’heure et rechercher un fichier. Afficher refus, résultat vide ou provenance selon la réponse. | Cas français mal aiguillés et fenêtres de dates à corriger. Une mesure réelle des connecteurs exige un accès autorisé. |
| Bus, plugins, Module Lab, code et MCP | Inventorier un outil absent, fabriquer un module, tester son isolation et son refus sans autorisation, publier une version, l’appeler puis revenir en arrière. | Les diagnostics de contrat sont partiels. La chaîne complète doit produire un reçu métier lié à la version. |
| Veille, revenus et production de contenu | Détecter un changement une seule fois, produire un document, vérifier la source, différer tout envoi ou engagement externe sans autorisation. | La preuve de recherche et de génération locale ne vaut aucune preuve de publication ni de revenu. |
| Heartbeat, audit, autocorrection et continuité | Perdre deux échéances, rejouer sans doublon, conserver l’historique, comparer le défaut avant et après, continuer les travaux indépendants. | Les tests d’horloge et de rapports passent. Toute tâche déjà en cours doit revalider son droit de continuer après une attente. |
| Résilience, survie et restauration | Simuler indisponibilité, intégrité incertaine, lecture seule et restauration interrompue. Vérifier séparément la règle historique d’absence et le retour du propriétaire. | Reprise concurrente à corriger. Le test de restauration isolée réussit. La préparation du site de secours reste sans preuve récente. |
| Souveraineté et récupération | Reconstituer un export chiffré sans secret, détecter une pièce manquante, refuser une archive altérée, tester la restauration ailleurs sans écraser la source. | Les preuves de sauvegarde et de retour arrière sont distinctes. Exiger une vérification d’identité et une comparaison d’intégrité. |
| Médias, voix, avatar et appareil | Envoyer un vrai fichier, relire les octets, reprendre après interruption, refuser un micro indisponible, arrêter la voix, contrôler la synchronisation audio. | Preuve média partielle. L’analyse, la génération et le rendu sur matériel doivent être vérifiés séparément. |
| Web, Windows, Android, MINI, BLE et Wi-Fi | Perdre une liaison, reconnecter la session authentifiée, rejeter une trame altérée et tester le retour à l’image fonctionnelle. | Banc hôte MINI de 10 000 trames et 1 000 blocs audio. Installation, radio, alimentation, micro et haut-parleur physiques restent à prouver. |
| Ergonomie, accessibilité et performance | Refaire le parcours au clavier et au toucher avec petit écran, zoom et réseau lent. Contrôler focus, défilement, boutons masqués et annonces d’erreurs. | 35 combinaisons Chromium sur cinq vues et sept tailles sans débordement horizontal constaté. Le défaut des panneaux montre la nécessité de contrôler aussi leur contenu. |
| Sécurité, versionnement et déploiement | Refuser un ordre sans droit, une preuve périmée ou une révision divergente. Restaurer puis relire l’identité et le service. | Suivre les [règles de publication](../RELEASE_PUBLICATION_QUALIFICATION_CERTIFICATION.md). Maintenir l’arrêt propriétaire, la séparation des environnements et LOCAL_ONLY. |

## Reproduire et interpréter

- Recalculer le registre avec `node scripts/roadmap-complete-evidence-ledger.mjs`, puis l’analyse structurelle avec `node scripts/architecture-audit.mjs`.
- Exécuter les [tests de stress isolés](MEL_STRESS_20261217.md), les parcours ciblés du tableau des contrats et la suite complète sur la révision concernée. Conserver les preuves d’échec avant toute correction.
- Vérifier le SHA réellement servi avant et après la lecture de production. Relire le statut du plan, le reçu métier, les éventuels doublons et les conséquences de l’arrêt. Un test local vert conserve sa portée locale.

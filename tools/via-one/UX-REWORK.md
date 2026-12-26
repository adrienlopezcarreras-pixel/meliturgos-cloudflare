# VIA ONE — veille ergonomique et contrat de refonte
**26 décembre 2026 — proposition à valider sur la version fonctionnelle.** Ce document n'est ni une preuve de livraison ni une autorisation de publication.

## Problème observé
Sur 6.0.13-preview, l'utilisateur ne sait pas où commencer : navigation par composants (Companion, LITE, PowerShell, Modules), seconde colonne MEL, actions essentielles sous plusieurs panneaux repliés et défilements concurrents. Il faut réduire les décisions de navigation, pas supprimer les capacités. Ne pas imposer à l'utilisateur de connaître les moteurs, leurs versions ou leur architecture.

## Veille comparative (documentation publique consultée le 26/12/2026)
| Référence | Pratique documentée | Décision proposée pour VIA |
|---|---|---|
| [Microsoft Windows NavigationView](https://learn.microsoft.com/fr-fr/windows/apps/design/controls/navigationview) | Navigation principale stable, adaptative et hiérarchique | Un seul menu latéral, libellés stables, page active identifiable, contenu adaptable |
| [NN/g — 10 heuristiques](https://www.nngroup.com/articles/ten-usability-heuristics/) | Visibilité de l'état, langage utilisateur, prévention des erreurs, reconnaissance plutôt que mémorisation | Nommer les objectifs ; indiquer la prochaine action et l'état réel ; ne jamais demander de retenir un jargon |
| [NN/g — divulgation progressive](https://www.nngroup.com/articles/progressive-disclosure/) | Montrer d'abord les fonctions courantes, placer les options rares au second niveau | Réglages des modèles, versions, diagnostics et commandes avancées dans les paramètres ou outils experts |
| [Microsoft Research — 18 principes IA](https://www.microsoft.com/en-us/research/articles/guidelines-for-human-ai-interaction-eighteen-best-practices-for-human-centered-ai-design/) | Expliquer les capacités, incertitudes, permettre de corriger, interrompre et récupérer | MiMo au premier plan, périmètre et état vérifiés, annulation et correction ; ne pas promettre l'autonomie non qualifiée |
| [VS Code — espace de conversation](https://code.visualstudio.com/docs/agents/run/chat-view) et [autorisations](https://code.visualstudio.com/docs/agents/run/approvals) | Contexte de session, options au niveau de la demande, contrôle et revue des changements | Interface de mission unifiée ; autorisations distinctes du mode automatique, arrêt et revue des fichiers |
| [ChatGPT — projets](https://help.openai.com/fr-fr/articles/10169521-projects-in-chatgpt) | Regroupement des conversations, fichiers et instructions | Un projet rassemble contexte, missions et résultats ; reprise directe |
| [Linear — My Issues](https://linear.app/docs/my-issues) et [Inbox](https://linear.app/docs/inbox) | Priorité aux blocages et travaux actifs ; notifications à traiter séparées | File à traiter : décisions requises d'abord, puis travaux actifs, puis historique |
| [GitHub Desktop](https://docs.github.com/en/desktop/overview/creating-your-first-repository-using-github-desktop) | Actions suivant l'état du dépôt, historique distinct des changements | Montrer résultat et diff, validation à proximité des changements ; historique à part |
| [GOV.UK — Task list](https://design-system.service.gov.uk/components/task-list/) | Simplifier avant de lister ; reprise des démarches longues ; distinguer séquence imposée et tâches libres | Reprise persistante, parcours guidé pour la qualification ; ne pas afficher une liste technique de toutes les étapes à l'accueil |
| [W3C — WCAG 2.4.6](https://www.w3.org/WAI/WCAG21/Understanding/headings-and-labels) | Titres et libellés descriptifs, orientation cognitive | Libellés concrets ; navigation clavier, focus visible, contrastes et zoom à tester sur Windows (WCAG comme référence, pas certification native) |
| [Microsoft — séparation des responsabilités](https://learn.microsoft.com/fr-fr/dotnet/architecture/modern-web-apps-azure/architectural-principles) | Métier séparé de l'interface et de l'infrastructure | Vues alimentées par des contrats de service, pas d'actions de moteur directement dans les boutons ; état canonique partagé |
| [NN/g — scénarios de tests](https://www.nngroup.com/articles/task-scenarios-usability-testing/) | Observer des tâches réalistes sans indiquer le chemin | Recette de découverte sans tutoriel ni consigne de clic |

Il s'agit d'une comparaison documentaire des pratiques, pas d'un audit instrumenté des logiciels ni d'une copie visuelle de ceux-ci.

## Hiérarchie proposée
Un seul shell Windows, une zone principale, un panneau de détail contextuel facultatif (fermé par défaut). Navigation initiale à éprouver, cinq entrées maximum proposées :
1. **Accueil** : objectif en langage naturel, lancer ou reprendre, décisions qui nécessitent l'utilisateur. Au repos, une action principale « Confier une tâche à MiMo » ; afficher la capacité réellement disponible (dialogue seul si les outils agents ne sont pas qualifiés).
2. **Mes projets** : projet, fichiers, instructions, missions, livrables et historique ; conserver sélection et état après redémarrage.
3. **Missions** : travaux locaux MiMo, progression vérifiée, demandes d'autorisation, résultats, pause/arrêt. Vue par état : à valider, en cours, bloqué, terminé ; ne pas dupliquer une mission dans plusieurs registres.
4. **Relances ChatGPT** : sélectionner des conversations, indiquer connexion Firefox, état de chaque relance, activer/désactiver, historique et raison explicite d'un blocage. Pas de relance d'un chat non sélectionné ; conserver protection brouillon, pièces jointes, génération et double envoi.
5. **Atelier** : outils métiers Éditeur, Média, Promotion, jeux et développement, chacun avec ses actions réelles et son état de disponibilité ; pas de boutons présentés comme opérationnels si non qualifiés.
En bas, **Paramètres et aide** (secondaire) : Companion, modèles locaux, versions, connexion, permissions, diagnostic, PowerShell expert, raccourcis. Les offres clients ne sont pas un flux de travail quotidien.

## Parcours principaux
- **Nouvelle mission** : écrire l'objectif → choisir/joindre un projet si nécessaire → aperçu du périmètre et des permissions → exécuter → suivre/résultat. L'assistant peut expliquer, demander une clarification ou proposer un plan ; ne peut prétendre agir sans outil qualifié. Les confirmations obligatoires restent obligatoires.
- **Reprise** : ouvrir VIA → reprendre la mission persistée depuis l'accueil → voir l'état réel ; une opération incertaine exige réconciliation, jamais répétition automatique d'un effet.
- **Relance** : choisir une conversation et sa politique → activer → état compréhensible ; bouton arrêt immédiatement visible ; détails techniques sur demande. Un brouillon humain reste protégé même lorsque les suggestions visuelles sont ignorées.
- **Incident** : « Ce qui bloque / Que faire » dans la page concernée ; diagnostic copiable sans secrets. Assistance contextuelle, pas de tutoriel imposé.
- **Projet** : ouvrir un projet existant (par ex. Vérité Interdite ou Tarnen) → voir fichiers, prochaines missions, résultats et outil associé sans connaître le nom des adaptateurs.

## Contrats de développement et sécurité
- Réutiliser les services existants qualifiés : MiMo/Ollama, Companion, Firefox, projets, missions et modules. Inventorier les routes et capacités existantes avant déplacement ; pas d'implémentation parallèle de leur logique.
- Établir un catalogue de capacités avec disponibilité issue de preuves de santé, permission, scope et cause de blocage. Un état distant périmé est inconnu, non « connecté ».
- Séparer shell/navigation et vues, état/persistance des missions, orchestration métier, adaptateurs techniques ; définir les événements et les transitions testables (prêt, en cours, pause demandée, en attente de validation, bloqué, terminé, arrêté).
- UI non bloquante pendant génération et exécution ; pas de pourcentage fictif. État de reprise réconcilié avec les effets réels et journal corrélé. Les commandes destructives ou privilégiées suivent les validations existantes, même en mode automatique.
- Garder une seule action principale par écran ; actions secondaires proches de leur objet ; couleurs accompagnées de texte ; focus clavier, ordre de tabulation, noms accessibles, redimensionnement 1280×720 et mise à l'échelle 100/150/200 %.
- Ne pas élargir les permissions natives/Firefox, désactiver Defender, contourner de signature, ni rendre automatique une approbation de sécurité sous prétexte d'ergonomie.

## Ordre de réalisation (gates)
- [ ] G0 — valider MiMo sur poste réel, outils agents et limites ; relance réelle après redémarrage Firefox avec extension signée ; Companion final qualifié selon référence de signature approuvée ; réintégration des chantiers. Relever les défauts de la version actuelle et capturer les parcours de référence.
- [ ] G1 — inventaire fonctionnel : chaque capacité a une destination et un propriétaire ; photographier état existant et mesurer les parcours. Aucun retrait silencieux.
- [ ] G2 — prototype original : Accueil, Missions et Relances ; essai de découverte avec Adrien et correction avant refonte des autres pages.
- [ ] G3 — implémentation incrémentale : shell, état canonique, migration des vues, projets et Atelier ; tests de navigation, transitions, sécurité, persistance, non-régression.
- [ ] G4 — recette Windows/Firefox réelle, comparaison avant/après, aucune perte de capacité ou données ; correction des blocages.
- [ ] G5 — compilation, signature, installation et revalidation sur poste après redémarrage ; publication seulement selon procédure existante.

## Recette utilisateur (hypothèses mesurables, non résultats)
Sans montrer le chemin, demander à Adrien : 1) confier une tâche de code à MiMo ; 2) reprendre une mission ; 3) configurer une relance d'une conversation de test ; 4) expliquer un état bloqué et trouver l'action suivante ; 5) arrêter une mission active ; 6) retrouver un résultat et ses modifications dans un projet. Noter réussite sans aide, temps au premier clic correct, nombre d'erreurs/rebroussements et compréhension de l'état. Cibles de conception à ajuster après mesure : accès aux trois fonctions quotidiennes en deux interactions de navigation au maximum, action principale visible sans défilement à 1280×720, arrêt accessible en une interaction dans la mission, 6/6 tâches réalisables sans assistance lors de la recette personnelle. Vérifier également l'acceptation d'une erreur et la reprise après coupure sans doublon. Une réussite individuelle ne prouve pas une utilisabilité universelle.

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
- [ ] Inventaire de chaque écran (Normal, Professeur, Workshop, mobile) : bouton/lien/panneau, rôle, route, gestionnaire, preuve d'usage, décision garder/fusionner/supprimer.
- [ ] Supprimer CSS, handlers, polling, importations et chemins redondants dont aucun consommateur réel ne subsiste ; conserver les capacités réellement utilisées et les historiques.
- [ ] Vérifier menus, ordre clavier, focus, accessibilité, feedback authentique et absence de doublons desktop/mobile hors adaptations responsives justifiées.
- [ ] Vérifier démarrage/pause, interruption de chat, activité, commandes Companion, mémoire, outils et navigation, sans action de production lors des tests.
- [ ] Réconcilier les tests historiques de surface avec le nouveau comportement (ne pas supprimer les protections), lancer CI navigateur et Linux Contracts exact-SHA ; vérifier desktop et mobile à plusieurs tailles, erreurs JS et débordements.
- [ ] Intégrer le bouton MAX avec le runtime MAX3 qualifié et vérifier refus engine inconnu/MAX2, refus d'une release non autorisée, arrêt propriétaire, résultat incertain et reprise.
- [ ] Réconcilier #4406/#4410/#4411/#4401, vérifier le diff exact final sans réintroduire de code retiré ; retarget vers main seulement après intégration du parent.
- [ ] Recette de l'interface réelle par Adrien avant statut terminé.

XP MEL : NON (pas de nouvelle leçon déjà prouvée et dédupliquée).

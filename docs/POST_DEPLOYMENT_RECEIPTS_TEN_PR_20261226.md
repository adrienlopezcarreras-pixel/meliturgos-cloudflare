# Suivi de release et recettes post-déploiement — 10 PR

Périmètre : #4401, #4402, #4403, #4404, #4406, #4410, #4411, #4412, #4413, #4414.

Ce document regroupe les obligations qui n'ont de sens qu'au moment de la release ou après sa publication. Il n'autorise ni fusion, ni déploiement, ni activation, ni modification du système. Aucun workflow ou comportement du produit n'est modifié. Les recettes pouvant être faites sur un candidat isolé et les préconditions de sécurité restent dans les PR métier.

## Obligations de release (hors compteur de préparation des PR métier)

- [ ] Consigner une décision explicite de release du propriétaire sur les versions qualifiées (#4401, #4402, #4406, #4413). Aucune autorisation d'activation implicite ; STOP et les gardes restent en vigueur.
- [ ] Consigner les références des fusions et de la release réellement autorisée, la preuve de sauvegarde et l'identité des versions servies (#4406). Un échec ou une absence de preuve reste bloquant pour la release ; aucune opération non qualifiée.

## Recettes strictement post-déploiement

- [ ] Comparer en lecture seule les versions effectivement servies et les preuves de provenance aux versions approuvées (#4401, #4402, #4403, #4404, #4406, #4410, #4411, #4412, #4413, #4414).
- [ ] Consigner les constats de disponibilité et d'état D1/Companion, et vérifier que MAX2 reste retiré, que STOP/pause et les autorisations sont respectés (#4406, #4404). Aucun changement d'état demandé par ce contrôle.
- [ ] Consigner la recette utilisateur du parcours complet dans l'application effectivement déployée (#4411). Elle ne remplace ni la recette physique du candidat ni la validation du modèle exact.
- [ ] Consigner les résultats de la recette de l'interface et de la disponibilité des modules réellement publiés (#4412, #4413), sans action modifiant les autorisations ou les états de contrôle.
- [ ] Réconcilier le compte rendu post-release, les liens vers les preuves et les éventuels écarts (#4410, #4414). Ne pas assimiler un état non testé à un succès.

## Préconditions non transférées

Signature et provenance exactes, isolation physique et qualification du candidat, CI de l'arbre final, examen d'intégration, autorisations, refus par défaut, STOP et guards de release restent obligatoires et indépendants. Une preuve simulée ne valide pas une recette physique. Cette PR ne constitue aucune preuve d'achèvement de ces préconditions. Aucune case de cette liste ne peut être cochée avant l'observation correspondante.

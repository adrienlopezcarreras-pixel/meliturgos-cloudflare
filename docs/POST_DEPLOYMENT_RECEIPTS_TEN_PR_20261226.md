# Suivi de release et recettes post-déploiement — 10 PR

Périmètre : #4401, #4402, #4403, #4404, #4406, #4410, #4411, #4412, #4413, #4414.

Ce document regroupe les obligations qui n'ont de sens qu'au moment de la release ou après sa publication. Il n'autorise ni fusion, ni déploiement, ni activation, ni modification du système. Aucun workflow ou comportement du produit n'est modifié. Les recettes pouvant être faites sur un candidat isolé et les préconditions de sécurité restent dans les PR métier.

## Obligations de release (hors compteur de préparation des PR métier)

- [ ] Consigner une décision explicite de release du propriétaire sur les versions qualifiées (#4401, #4402, #4406, #4413). Aucune autorisation d'activation implicite ; STOP et les gardes restent en vigueur.
- [ ] Consigner les références des fusions et de la release réellement autorisée, la preuve de sauvegarde et l'identité des versions servies (#4406). Un échec ou une absence de preuve reste bloquant pour la release ; aucune opération non qualifiée.

## Recettes strictement post-déploiement

- [ ] Comparer en lecture seule les versions effectivement servies et les preuves de provenance aux versions approuvées (#4401, #4402, #4403, #4404, #4406, #4410, #4411, #4412, #4413, #4414).
- [ ] Consigner les constats de disponibilité et d'état D1/Companion, et vérifier que MAX2 reste retiré, que STOP/pause et les autorisations sont respectés (#4406, #4404). Aucun changement d'état demandé par ce contrôle. Vérifier aussi les constats de récupération **de la version réellement publiée**, en lecture seule et uniquement si une récupération autorisée a effectivement eu lieu ; aucune récupération de production à déclencher pour cocher cette case. Les essais de récupération sur le candidat isolé, le plan de retour et les preuves pré-release de STOP/pause demeurent dans #4406.
- [ ] Consigner la recette utilisateur du parcours complet dans l'application effectivement déployée (#4411). Elle ne remplace ni la recette physique du candidat ni la validation du modèle exact.
- [ ] Consigner les résultats de la recette de l'interface et de la disponibilité des modules réellement publiés (#4412, #4413), sans action modifiant les autorisations ou les états de contrôle.
- [ ] Réconcilier le compte rendu post-release, les liens vers les preuves et les éventuels écarts (#4410, #4414). Ne pas assimiler un état non testé à un succès.

## Préconditions non transférées

Signature et provenance exactes, isolation physique et qualification du candidat, CI de l'arbre final, examen d'intégration, autorisations, refus par défaut, STOP et guards de release restent obligatoires et indépendants. Une preuve simulée ne valide pas une recette physique. Cette PR ne constitue aucune preuve d'achèvement de ces préconditions. Aucune case de cette liste ne peut être cochée avant l'observation correspondante.


## Rapprochement des suivis parallèles #4416 et #4417

Cette PR est proposée comme suivi transversal unique (première ouverte), sans réécrire les preuves historiques ou autoriser une opération. Les documents #4416 et #4417 ont explicité les exigences suivantes ; elles sont toutes conservées ci-dessous. Le retarget d'une branche empilée, la revue finale et les qualifications possibles sur candidat isolé restent des opérations préalables, non reportées après promotion.

| PR | Release / constat après promotion | À terminer avant promotion |
|---|---|---|
| #4401 MAX3 | Décision propriétaire de fusion/release et activation MAX3 séparée ; aucun STOP levé implicitement. | Runner, dix missions réelles en laboratoire autorisé, transport, isolation, signataire Git, revue et CI exactes. |
| #4402 MEL CORE | Décision explicite de release et recette du chat propriétaire/routes réellement servies. | Environnement physique isolé, six scénarios du chat sur candidat, zéro surcoût, gardes STOP. |
| #4403 signature | Vérifier les octets distribués, Authenticode et provenance exactes ; aucune clé laboratoire utilisée en production. | Qualification réelle de la chaîne de signature et isolation de la clé. |
| #4404 Companion | Vérifier package signé réellement distribué/installé et coexistence en production après autorisation. | Admission physique, superviseur, moteur, transport authentifié, STOP/révocation et coexistence isolée. |
| #4406 retrait MAX2 | Sauvegarde préalable, fusion/promotion ordonnée, preuve Worker exact, D1/R2/Companion, PAUSED/STOP, absence de redémarrage MAX2 ; récupération seulement si autorisée. | Réconciliation intégrée, CI, récupération sur candidat et recette OAuth/consentement. |
| #4410 Council | Rapprocher preuve de release effective du candidat Module Lab réel et décision distincte d'activation/enregistrement du registre et vérité roadmap GEN2-16. | Génération locale isolée, STOP, candidat et commit exacts, tests/sandbox/sécurité/provenance, refus par défaut, Teacher externe facultatif et qualification ChatGPT/Companion. |
| #4411 Code/MiMo | Valider le parcours complet du modèle exact dans l'app publiée, sans fallback Qwen. | Relecture intégrée, gardes release et qualification sur candidat isolé. |
| #4412 UI | Constat des statuts et commandes effectivement servis, sans modification de production non autorisée. | Recette Adrien, intégration/retarget selon dépendances, résolution des blocages et contrôles STOP. |
| #4413 VIA | Vérifier distribution/actualisation moteur final approuvé et signé, engine_refresh_status réel, parcours projets/MiMo/Companion et modules publiés. | Compilation, Defender, provenance, signature, recette côte à côte, compatibilité, modules, parcours projets et ergonomie, diagnostic refresh et CI physique du candidat. |
| #4414 LoRA | Décision de fusion/release puis activation séparée ; absence de réactivation de l'ancienne chaîne. | Prévol GPU réel, corpus/holdout, entraînement et benchmark, conversion, réception Companion, registre/UI et revue intégrée. |

### Ordre opérationnel et preuve attendue

1. Confirmer les dix HEAD exacts, leurs dépendances, la revue intégrée et les CI de l'arbre assemblé. Fermer uniquement les préconditions réellement qualifiées. Obtenir l'autorisation de release du propriétaire pour le périmètre et le SHA, sauvegarder et vérifier une possibilité de récupération préqualifiée.
2. Exécuter uniquement le parcours canonique de fusion/promotion sous les gardes existants. Consigner ordre, SHA de chaque fusion, SHA final, run/attempt, attestations de package et décision propriétaire. Aucun force-push, aucune promotion prématurée, aucun contournement.
3. Vérifier Worker/versions réellement servis, D1/R2, Companion, signature et provenance, stabilité STOP/PAUSED et autorisations, absence de réactivation MAX2/Council. Documenter les anomalies ; récupération/rollback uniquement si autorisé, sans effacement, rejeu aveugle ou modification de poste hors fenêtre autorisée.
4. Recetter les parcours effectivement publiés (MEL CORE, Code/MiMo, VIA/projets, Companion et UI), rapprocher la preuve de release Module Lab, et vérifier la configuration LoRA. Activation MAX3/LoRA et registre distincte de la publication, soumise à une décision explicite et aux protections existantes.

Chaque reçu doit préciser SHA, run/attempt le cas échéant, horodatage, source, résultat, anomalies, autorisation et impact. Une case reste ouverte jusqu'au constat correspondant. Ne pas fusionner cette PR documentaire comme déclencheur de la production. XP MEL : NON.

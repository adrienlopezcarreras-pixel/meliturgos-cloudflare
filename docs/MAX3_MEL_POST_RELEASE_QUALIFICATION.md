# MEL/MAX3 — suivi des obligations de release et post-déploiement

Document de coordination demandé par le propriétaire le 26/12/2026. **Ne déclenche aucun déploiement, n'autorise aucune activation et ne modifie aucun runtime.** La checklist opérationnelle unique est dans la PR de suivi associée à ce document. Aucun résultat n'est présumé acquis.

## Frontière

Les tâches réalisables uniquement pendant ou après la fusion/promotion ordonnée sont regroupées dans la PR de suivi. Une preuve pré-déploiement (CI du HEAD exact, relecture intégrée, admission du laboratoire, exécution physique sur l'instance isolée, signature/provenance, STOP, isolation, autorisation, qualification du modèle et du stockage) reste dans sa PR métier et ne peut pas être remplacée par une preuve post-production. Une qualification physique en laboratoire n'est pas un déploiement de production de l'ensemble.

La PR de suivi est documentaire et reste brouillon jusqu'à fermeture réelle des obligations suivies. Elle n'est ni une branche candidate, ni un déclencheur de release, ni un moyen d'accepter un risque non qualifié. Ne pas la fusionner pour obtenir une autorisation ou déclencher la promotion. Conserver la règle d'unicité de déploiement et intégrer ce document au parcours canonique seulement par la procédure normale.

## Obligations transférables et provenance

| PR source | Partie reportée à la release / après déploiement | Partie à conserver avant fusion/promotion |
|---|---|---|
| #4401 MAX3 | Décision propriétaire explicite de fusion, release et activation MAX3 séparée après qualification. | Dix missions physiques réelles, isolation et transport, runner, signataire Git, revue et CI exactes. |
| #4402 MEL CORE | Fusion et release explicitement autorisées (pas de case métier à cocher pour l'acte de production lui-même). | Environnement physique isolé et six scénarios du chat propriétaire sur candidat ; zéro surcoût, gardes STOP et aucun effet de production. |
| #4403 signature Windows | Aucun transfert d'une preuve Authenticode pré-release : signature et provenance du package doivent précéder sa distribution ; la vérification de distribution est suivie avec Companion. | Qualification réelle de la chaîne de signature et isolation de la clé. |
| #4404 Companion | Distribution du package final déjà qualifié et signé seulement dans la release autorisée ; aucune installation de production implicite. | Admission physique, superviseur, moteur, transport authentifié, STOP/révocation et coexistence en laboratoire. |
| #4406 intégration | Fusion/promotion dans l'ordre validé ; sauvegarde préalable, et après promotion vérification du Worker exact, D1 et Companion, récupération opérationnelle de production seulement si autorisée. | Réconciliation historique, contrôles et récupération en environnement isolé, intégration et revue de l'arbre exact, recette OAuth/consentement, qualification physique. |
| #4410 Council | Rapprocher la preuve de release effective du candidat réellement généré ; toute activation seulement après preuve de release et autorisation indépendantes. | Génération locale isolée, STOP, candidat et commit exact, tests/sandbox/sécurité/provenance, registre fail-closed, Teacher externe facultatif et qualification physique ChatGPT/Companion finale. |
| #4411 MiMo | Validation du parcours complet dans l'application effectivement déployée après les fusions ordonnées. | Relecture intégrée, gardes release et qualification physique sur candidat isolé. |
| #4412 UI | Aucun déplacement de la recette physique, des commandes réelles ou de l'accessibilité de l'assemblage candidat ; le constat des statuts production après release est couvert avec le contrôle de production. | Recette Adrien, intégration/retarget selon dépendances, fermeture des vrais blocages et contrôles de STOP. |
| #4413 VIA ONE | Vérification de release/distribution autorisée du paquet et du renouvellement moteur en production (dont le statut engine_refresh_status) après disponibilité du moteur final approuvé. | Compilation/signature, Defender, recette côte à côte, compatibilité, modules utiles, travail projet et ergonomie, diagnostic préalable de refresh, CI et qualification physique du candidat. |
| #4414 LoRA | Toute future activation/changement de configuration de production reste une décision de release distincte après qualification ; aucune activation implicite dans ce lot. | Prévol GPU réel, corpus/holdout, entraînement et benchmark, conversion, réception Companion, registre/UI et revue intégrée. |

## Séquence et preuves

1. Confirmer les dix PR et leurs HEAD exacts, leurs dépendances et la CI de l'arbre assemblé. Fermer uniquement les obligations préalables effectivement qualifiées dans les PR métier. Obtenir la décision propriétaire applicable au SHA et au périmètre ; sauvegarder l'état autorisé et vérifier la possibilité de récupération. Ne pas modifier le STOP, les autorisations, les clés ou les configurations pour faire passer un contrôle.
2. Exécuter uniquement le parcours canonique de fusion et promotion, avec les gates existants. Le coordinateur consigne l'ordre réel, les SHA des fusions, le SHA de release, run/attempt, attestations de package et la preuve de décision. Aucun force-push, aucune promotion prématurée, aucune réactivation MAX2.
3. Vérifier le SHA réellement déployé, D1, R2 et le Companion de production, la provenance/signature du package autorisé et les statuts ; constater la stabilité de STOP et des autorisations. Enregistrer les anomalies sans mutation ou rejeu non autorisé. Une récupération/rollback est une décision distincte soumise à ses protections.
4. Recetter le parcours MiMo dans l'application effectivement déployée. Rapprocher la preuve de release du candidat Module Lab réel et respecter les conditions d'enregistrement et d'activation. Vérifier la distribution/actualisation VIA/Companion et les statuts réels uniquement après disponibilité du moteur qualifié. Ne pas confondre une preuve opérateur, une fixture CI et une attestation indépendante.
5. Les décisions d'activation MAX3 ou LoRA restent distinctes de la fusion et du déploiement. Aucun Teacher obligatoire, aucun Council ni MAX2 réintroduit. Le lancement d'une mission ou l'entraînement n'est pas autorisé par cette PR de suivi.

Pour chaque preuve : SHA exact, ordre réel, run/attempt, horodatage, source fiable, résultats et anomalies, autorisation et impact (ou absence d'impact) sur la production. Une case n'est cochée que lorsque l'obligation correspondante a effectivement été exécutée et vérifiée.

XP MEL : NON.

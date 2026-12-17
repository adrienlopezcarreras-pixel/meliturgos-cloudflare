# Retrait des modèles Workers AI du 20 novembre 2026

[Directive MEL](WORKERS_AI_DEPRECATION_20261106.md) · [Avis Cloudflare](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/changelog/workers-ai/2026-11-05-planned-model-deprecations.mdx) · [Tarifs publiés](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/workers-ai/platform/pricing.mdx)

Cloudflare annonce une erreur HTTP 410 avec le code 5028 à partir du 20 novembre 2026 pour les 24 identifiants de l’avis. La liste est figée dans `src/models/workers-ai-retirements.js`. Le 17 décembre, un reçu de revue de MEL cite encore Nemotron. Le compteur a refusé cette tentative avant l’appel au modèle. Ce reçu prouve la sélection et le refus de quota. Il ne prouve aucune réponse HTTP de Cloudflare.

## Décisions et vérifications

| Périmètre | Avant | Choix à valider en production |
| --- | --- | --- |
| Code du professeur | Nemotron 3 Super | Gemma 4 26B, déjà présent dans le registre CODE. Les secours restent Llama 3.3 70B si le contexte tient et GPT-OSS 120B. |
| Conversation | GPT-OSS 120B, secours Nemotron | GPT-OSS 120B, puis Llama 3.3 si possible et Gemma 4. L’export du modèle par défaut reprend GPT-OSS à la place de Kimi. |
| Council | Nemotron sélectionnable | Les quatre modèles généralistes actifs restent distincts. Un siège explicitement épinglé sur un modèle retiré ne fournit aucune voix. Le quorum et les seuils de décision restent inchangés. |
| Classements D1 et variables | Une ancienne sélection pouvait réintroduire un modèle retiré | Filtrer les choix automatiques, bloquer les appels directs avant inférence et conserver les résultats historiques. |
| LoRA | Trois anciennes paires Gemma et Llama 2 encore proposées | Les retirer des plans JS et Python. Mistral reste la seule paire déclarée. Refuser les anciens adaptateurs. Conserver leurs artefacts et leurs empreintes. |
| Voix, image, texte et embeddings | Avis commun aux 24 modèles | Conserver les adaptateurs existants. Bloquer les identifiants retirés y compris par substitution de configuration. |

Pour 1 000 jetons en entrée et 1 000 en sortie, les coefficients publiés donnent 36,364 neurones pour Gemma 4 contre 181,819 pour Nemotron. La qualité, la latence et la facturation ne se déduisent pas de cette comparaison. Aucun nouveau fournisseur ni forfait payant n’est activé.

Les tarifs historiques et les tests de calcul MAX2 restent lisibles. Deux workflows de preuve de coût contiennent encore Nemotron dans les métadonnées. Ces métadonnées ne donnent aucun droit d’exécution dans le routeur et le compteur corrigés. Les workflows de déploiement restent inchangés. Le contenu distant de D1, les variables privées et l’état des adaptateurs stockés restent à contrôler. Aucune donnée ni aucun poids n’a été modifié.

Les tests de `tests/workers-ai-retirements.test.mjs` contrôlent le registre, le classement, le tarif, les refus, le vote et les plans. Ils utilisent des réponses de test. La recette réelle exige un quota disponible, une revue indépendante du SHA exact et les contrôles de release. Vérifier ensuite une réponse complète en modes Code et Conversation, le modèle réellement utilisé et la persistance de la réponse. Pour les anciennes bases LoRA, archiver le manifeste, les poids et le jeu autorisé avant tout réentraînement sur une paire supportée. Mesurer le gain sur le même benchmark et exiger une nouvelle autorisation liée à l’artefact exact.

En cas de régression, revenir au dernier déploiement accepté par le processus de release et vérifier les modèles disponibles. Une réversion du code seule ne rétablit aucun modèle retiré. Aucune relance de MAX ne découle de cet inventaire.

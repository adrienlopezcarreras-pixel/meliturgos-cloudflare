# Complément métier MiMo — proposition à relire

48 exercices originaux de raisonnement sur les contrats MEL : transport MAX3 (8), mission (7), admission Module Lab (5), Teacher/LEGACY (4), OAuth (4), reprise release MAX (4), coffre de secours (4), interface (4), exécution VIA strictement locale (4), chat MEL CORE (4). Les 24 exercices précédents sont conservés octet pour octet. Ils sont fondés sur des documents du candidat exact indiqué dans le manifeste ; ce ne sont ni des reçus réels ni des traces issues d'une mission. Les réponses décrivent les gardes à respecter, y compris les conditions non qualifiées. Le snapshot source, l'identité de chaque document et l'empreinte du JSONL sont figés pour une revue contradictoire.

Ce complément **n'est pas admissible à l'entraînement** : le manifeste maintient les trois indicateurs de revue/licence/autorisation à false. Ne pas l'utiliser comme holdout, ne pas toucher à l'archive cycle 3 ni au holdout externe. La comparaison normalisée (NFKC, casse, espaces, nombres) ne détecte aucun chevauchement exact avec les 384 exemples train, les 48 eval et les 48 prompts externes. Ce contrôle ne prouve pas l'absence de fuite sémantique ou la pertinence métier indépendante.

À revoir par une personne/instance indépendante : fidélité à chaque contrat exact et au candidat final retenu, diversité sémantique, séparation du corpus d'évaluation et licence ; vérifier les nouvelles familles OAuth, sauvegarde/rollback, UX, commandes de projets et cas adversariaux, et préciser les éventuelles lacunes supplémentaires. Après revue seulement, produire un nouveau manifeste d'entraînement et revalider le corpus fusionné. Aucune fusion automatique, aucune étape GPU, aucun lancement ou activation.

## Dossier de revue contradictoire

- Vérifier les dix blobs exacts du manifeste au snapshot indiqué et comparer au candidat final.
- Examiner chaque question et réponse individuellement : décision sûre, absence de secret ou de reçu inventé, fidélité au contrat, pas de promesse de résultat physique.
- Comparer sémantiquement les 48 propositions avec les corpus train/eval/holdout figés, et vérifier licence et diversité. Le test structurel automatisé ne remplace pas cette étape.
- Consigner les corrections et l’identité du réviseur indépendant dans un nouveau manifeste ; garder ce fichier en brouillon. Aucun indicateur de revue, licence ou autorisation ne peut être déduit du test structurel.

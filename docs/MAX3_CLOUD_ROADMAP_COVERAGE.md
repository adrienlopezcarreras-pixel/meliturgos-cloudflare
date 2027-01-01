# MAX3 Cloud — couverture et propositions reproductibles

Le rapport max3-report.json inventorie tous les identifiants de la feuille de route. La rubrique coverage est un instantané du registre. Sans preuve fournie, une entrée terminée est à revérifier (RECHECK). L’exécution de tests ne certifie aucune livraison en production.

- IMPLEMENT autorise l’examen des seuls fichiers du contrat si les dépendances sont terminées.
- BASELINE_ONLY exécute uniquement les tests et indique les dépendances ouvertes.
- REVIEW conserve les lignes sans contrat exécutable. VERIFIED exige une preuve de production explicite.

Une autorisation d’examiner le code ne garantit pas une modification. La règle du catalogue reste disponible. La règle générique détecte une transposition adjacente entre un import du test et une unique fonction exportée du module déclaré. Elle exige une erreur réelle de chargement sur la base, préserve l’ancien export, ajoute un alias et un test dans les chemins autorisés. Elle refuse les ambiguïtés. Les tests du contrat doivent passer, y compris la nouvelle régression, sans saut ni annulation. Aucun texte de mission n’est exécuté.

Le job d’écriture reconstruit ces deux fichiers depuis la révision approuvée et compare leur empreinte au reçu. Les éditions historiques sans régression générée restent des propositions locales sans publication. Une PR ouverte ne vaut ni fusion, ni déploiement, ni preuve métier. Les autres catégories de défauts nécessitent encore des règles ou un générateur qualifié.

# MAX 2.0 — observation préalable en lecture seule

Ce lot isolé extrait uniquement le diagnostic, son contrat de tests et son workflow manuel de la PR #3524 (source b74dec8f4e7858b9385ca6d27b24429baab2abe5). Les deux lecteurs réutilisés sont identiques sur la base de cette PR. Il n'ajoute aucun moteur, compteur, schéma, migration, appel IA ou configuration Wrangler.

## Séquence
1. Qualifier les tests sur le SHA de cette PR, puis obtenir la revue explicite. Ne pas fusionner automatiquement : les politiques de promotion de main sont indépendantes de ce workflow.
2. Le propriétaire vérifie dans GitHub Settings / Secrets and variables / Actions qu'un jeton dédié `MAX2_CLOUDFLARE_READONLY_TOKEN` est configuré pour lecture Workers et D1 dans le compte et la base attendus. Ne jamais utiliser un jeton de déploiement, ni afficher sa valeur. Aucun changement de secret dans ce lot.
3. Une fois la PR revue et fusionnée, exécuter manuellement le workflow **MAX2 cutover read-only evidence** sur main depuis le compte propriétaire. Conserver l'artefact JSON du run exact.
4. Vérifier `ok`, `rows_written: 0`, SHA et version observés, contrôle propriétaire, état de la bascule, mission active canonique et blocages. `activation_authorized` doit toujours être faux. Un résultat indisponible est une preuve manquante, pas un GO.
5. `active_mission` est obtenu avec le sélecteur single-flight du runtime et relu deux fois. Il ne contient que l'identifiant, le statut, les horodatages et l'indicateur de branche canonique. `null` signifie qu'aucune mission active n'a été sélectionnée à cet instant ; cela ne prouve pas que la file entière est vide ni que la roadmap est terminée. Toute différence entre les deux lectures invalide le rapport.
6. Le drainage indépendant des anciens Workers et routes demeure obligatoire. Un unique déploiement stable à 100 % ne démontre ni l'absence de requêtes déjà parties ni le drainage des tâches asynchrones. Aucune activation ou migration sur la seule foi de ce diagnostic.

La PR #3524 conserve le moteur de laboratoire. L'observation de la mission est un diagnostic uniquement : elle n'admet, ne réserve, ne démarre et ne modifie aucune mission. Elle n'autorise ni MAX2, ni la migration du compteur partagé, ni le déploiement. Aucun déclenchement de production n'est demandé ici.

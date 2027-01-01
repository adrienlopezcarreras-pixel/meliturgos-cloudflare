# File historique et activité MAX3

Le 1er janvier 2027, la lecture propriétaire de /api/gen2/autonomy/state et /activity sur ced6e641 montre une seule réservation historique, mel-autonomy-mel-ui-audit-03-e1798038051925-50, P0, TEACHER_APPROVED, révision 1798049769533. Les trois revenue-watch restent QUEUED P1 (suffixes fd10, 4c70, da74). Aucune branche candidate, aucun fichier ou test affiché. Le signal JOB_STALLED et l’absence de bail de travail actif ne prouvent pas la clôture du transfert. Les anciens essais annulés ne sont pas la cible.

## Report propriétaire

Après revue et déploiement autorisé, relire l’état authentifié, le contrôle propriétaire et les travaux associés. Vérifier la réconciliation des transferts par leur circuit officiel. En présence d’un DAG, d’une préparation Bridge, de reçus locaux ou d’une activité inconnue, conserver le refus. Ne jamais nettoyer un enregistrement pour rendre ce contrôle positif.

La commande authentifiée POST /api/gen2/autonomy/defer-history attend du JSON avec schema mel.owner-mission-deferral/v1, job_id exact, roadmap_id MEL-UI-AUDIT-03, expected_updated_at de la mission et owner_control_version du même relevé. Ne jamais réutiliser les valeurs de cette note. Elle ne lance aucun cycle. Le reçu MISSION_DEFERRED exige une relecture. Vérifier les trois autres identifiants et révisions inchangés, puis la cible unique en dernière position QUEUED P2 avec son plan, ses preuves et son marqueur. Un doublon exact renvoie ALREADY_DEFERRED. En cas de conflit, d’erreur ou d’incertitude, relire sans réémission automatique. Les dépendances de UI-07 restent en vigueur.

## Contrôles distincts

La présence du PC signale un Companion joignable. La capacité local_coder décrit le poste. local_runtime_enabled décrit l’autorisation d’exécution du moteur local. Le poste peut être connecté avec le moteur désactivé. MAX3 Cloud n’en dépend pas. Un reçu TESTED prouve uniquement le test correspondant au SHA et au run. Les tests logiciels ne valent pas validation matérielle.

Pour les modifications IA ou médias, appliquer docs/WORKERS_AI_DEPRECATION_20261106.md.

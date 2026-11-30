# Contrat de supervision unifiée — VIA, Companion et MEL

**Statut :** spécification d'architecture à implémenter et à qualifier.  
**Branche :** `feat/unified-via-companion-mel-supervision`  
**Principe propriétaire :** toute capacité construite pour VIA ou le Companion doit être utilisable par MEL, et réciproquement, sans créer trois ordonnanceurs concurrents.

## 1. Règle non négociable

MEL est le plan de contrôle et le registre durable des travaux. VIA et MEL peuvent décider et planifier ; le Companion est l'agent d'exécution local Windows et de contrôle autorisé. Chaque capacité doit être exposée par un contrat commun, avec un adaptateur propre à chaque runtime.

Aucun travail accepté ne doit dépendre d'une relance manuelle de la page, d'une nouvelle conversation GPT ou de la présence permanente de GPT. Les relances et reprises ordinaires sont déterministes. Un modèle local peut améliorer le diagnostic et la planification ; GPT ou un autre fournisseur distant reste un renfort facultatif, jamais le mécanisme de liveness.

## 2. Briques existantes à réutiliser

- MEL Worker : cron canonique `* * * * *`, défini par `src/evolution/autonomy-schedule.js`, qui appelle `runAutonomyRuntimeTick(env)` ; le cron de maintenance `17 * * * *` est distinct. Le cron preview reste désactivé.
- MEL : registre D1 et `AutonomySupervisor`, baux d'exécution, sélection de mission, maintenance, reprises passives et watchdog de progression dans `src/evolution/`.
- Companion Windows : `StartBackgroundSupervisor` démarre un timer de 10 secondes ; il vérifie le heartbeat, la présence du processus Companion et le moniteur ADB/Wi-Fi. Le heartbeat HTTP rapporte la santé de l'agent et remet à zéro le compteur d'échecs sur réponse positive.
- Companion : le moteur PowerShell natif borné est travaillé séparément dans la PR #3360 ; ses limites d'exécution et son consentement local doivent être conservés.

Ces composants sont des fondations distinctes, pas encore la preuve d'une coordination complète VIA↔Companion↔MEL.

## 3. Contrat de travail partagé

Schéma logique versionné : `mel.work.v1`.

Chaque tâche persistée doit au minimum porter :

- `task_id` stable et idempotent ;
- `project_id` et `capability` (par exemple `via`, `companion`, `mel`, `powershell`, `browser_page`) ;
- `requested_by`, `assigned_agent` et `execution_target` ;
- `status`, `priority`, `created_at`, `updated_at`, `deadline_at` ;
- `lease_owner`, `lease_expires_at` et `heartbeat_at` ;
- `attempt`, `max_attempts`, `next_retry_at`, `last_error_code` ;
- `checkpoint`, `progress_sequence`, `idempotency_key` ;
- `required_permissions`, `approval_state`, `result_ref` et preuves horodatées.

Les journaux ne doivent pas contenir de secrets, de jetons, de contenu privé de conversation ou de données d'écran non autorisées.

États canoniques : `QUEUED`, `PLANNING`, `CLAIMED`, `RUNNING`, `WAITING_EXTERNAL`, `BLOCKED_PERMISSION`, `RETRY_WAIT`, `VERIFYING`, `SUCCEEDED`, `FAILED`, `CANCELLED`, `QUARANTINED`.

Une transition doit être conditionnelle (compare-and-swap ou équivalent), datée et auditée. Une tâche déjà détenue par un agent vivant ne peut pas être reprise par un second agent.

## 4. Timers et heartbeats

Les horloges ont des fonctions différentes et doivent rester indépendantes :

1. **Heartbeat agent** : preuve de présence du runtime (Companion, VIA ou MEL local). Le heartbeat ne vaut jamais preuve d'avancement.
2. **Heartbeat tâche** : progression/checkpoint d'une tâche détenue. Il renouvelle le bail seulement si le propriétaire de bail et la séquence correspondent.
3. **Scheduler MEL** : réveille le plan de contrôle, sélectionne une tâche éligible, inspecte les tâches périmées, planifie les reprises et vérifie les résultats.
4. **Watchdog local** : surveille le processus VIA, le Companion, les pages et les fenêtres nécessaires, avec un verrou anti-chevauchement.
5. **Maintenance** : nettoie les baux périmés et les données expirées sans réécrire l'historique de preuve.

Le redémarrage d'un processus/page ne doit pas être confondu avec la reprise du travail : après relance, l'agent recharge d'abord le checkpoint et confirme l'idempotence avant de poursuivre.

## 5. Politique de décision et d'auto-réparation

Ordre de décision :

1. appliquer STOP, pause propriétaire, autorisations, budget zéro euro et limites de sécurité ;
2. vérifier la fraîcheur du heartbeat agent et du bail de tâche ;
3. détecter si le travail progresse (séquence/checkpoint), attend une dépendance ou est réellement bloqué ;
4. choisir une action déterministe parmi : attendre, reprendre au checkpoint, relancer une page autorisée, redémarrer un worker, replanifier, isoler après épuisement des reprises, ou demander une décision propriétaire ;
5. exécuter une seule action idempotente, vérifier son résultat, enregistrer la preuve et mettre à jour le prochain réveil.

Backoff borné et jitter pour les erreurs transitoires. Pas de boucle serrée, pas de relance infinie et pas de replay aveugle d'une opération dont le résultat distant est inconnu. Après épuisement, quarantaine explicite et poursuite des autres tâches indépendantes.

La réparation automatique est autorisée uniquement dans le périmètre déjà accordé : diagnostic, reprise idempotente, actualisation/reouverture d'une page autorisée, redémarrage d'un worker appartenant au système. Une publication, fusion, modification de Production, changement OAuth/permissions, suppression de données ou action externe irréversible reste derrière son gate d'approbation existant.

## 6. Indépendance vis-à-vis de GPT

Le scheduler, le heartbeat, les leases, les relances, les retries, le watchdog, le contrôle d'accès et les transitions d'état doivent fonctionner sans appel de modèle.

La planification doit avoir un mode déterministe de secours. Les tâches de code doivent pouvoir utiliser les moteurs locaux disponibles (PowerShell, outils de build/tests, modèle local si prêt). Un fournisseur IA distant peut être appelé pour une analyse non triviale, mais son indisponibilité ne doit ni arrêter le timer ni empêcher les tâches déterministes de progresser. Toute tâche qui exige réellement un modèle doit passer en `WAITING_EXTERNAL` avec une raison explicite et un prochain réveil, sans bloquer la file.

## 7. Adaptateurs obligatoires

- **MEL adapter** : expose le registre, le scheduler, les décisions, les audits et l'API d'état.
- **Companion adapter** : enregistre sa présence, accepte les tâches locales autorisées, publie checkpoints/résultats, expose les capacités PowerShell et navigateur disponibles.
- **VIA adapter** : publie les pages/projets surveillés, leur heartbeat, les tâches créées, les états UI utiles et les résultats des opérations ; il reçoit les ordres idempotents de reprise/relance autorisés.
- Les adaptateurs doivent négocier la version du schéma et déclarer leurs capacités ; une capacité absente est `UNAVAILABLE`, jamais simulée.

VIA n'est pas un deuxième registre de vérité. Les listes locales de tâches peuvent être des caches ; MEL reste l'autorité persistante.

## 8. Critères d'acceptation obligatoires

- Arrêt brutal puis redémarrage de VIA : les tâches reprennent depuis le dernier checkpoint sans doublon.
- Fermeture d'une page surveillée : détection par heartbeat/observation, réouverture seulement si la politique l'autorise, puis vérification de l'état.
- Compagnon Windows hors ligne puis de retour : réassociation à la tâche par bail et identifiant stables.
- Heartbeat présent mais tâche sans progrès : watchdog détecte le blocage, sans confondre présence et progrès.
- Deux schedulers réveillés simultanément : une seule attribution de tâche.
- Réponse réseau ambiguë : pas de replay aveugle ; diagnostic puis réconciliation.
- GPT/API distante indisponible : timers, décisions déterministes, PowerShell borné, tests et reprises continuent.
- Modèle local indisponible : le scheduler continue les tâches non IA et marque les autres en attente explicite.
- STOP, pause, consentement révoqué ou grant absent : aucune relance qui contourne le verrou.
- Toutes les transitions ont un audit et une preuve lisible ; aucune réussite déclarée sur la seule acceptation d'une commande.
- Les tests du contrat sont exécutés dans MEL et dans les packages VIA/Companion avant toute promotion.

## 9. Séquence de réalisation

1. Implémenter le schéma et le registre partagé dans MEL/D1 avec migrations rétrocompatibles.
2. Exposer les opérations authentifiées `register`, `heartbeat`, `claim`, `checkpoint`, `complete`, `fail`, `status` avec idempotence et baux.
3. Brancher Companion sur ce contrat sans modifier OAuth, Production ou les grants existants.
4. Brancher VIA sur le même contrat et retirer toute logique de scheduler concurrente.
5. Ajouter le watchdog de pages/processus, les scénarios de reprise et les tests sans GPT.
6. Qualifier les mêmes fixtures dans les trois runtimes ; seulement ensuite proposer la promotion.

**Règle de livraison :** une fonctionnalité n'est pas « faite » parce qu'elle existe dans VIA ou Companion. Elle est terminée seulement quand MEL sait aussi l'orchestrer, que les trois adaptateurs passent les mêmes tests, et que les preuves d'exécution sont liées au SHA exact. Aucun pourcentage de complétion sans ces preuves.

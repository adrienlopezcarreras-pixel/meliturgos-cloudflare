# MAX3

Ce répertoire est indépendant de MAX2. `mission-journal.js` stocke l'état
et l'historique d'une mission dans D1,
avec version compare-and-swap et identifiants d'événements rejouables.
Une interruption pendant la consultation ou un blocage conserve l'étape de
reprise. Les états terminaux ne sont pas relancés.

`roadmap-task.js` prépare en lecture seule une liste de fichiers à partir d'un
job MEL existant et du contrat de la roadmap courante ; il refuse un contrat
modifié ou périmé. Le runtime utilise ce contrat pour réserver une mission
autorisée par le propriétaire.

Le journal **ne vérifie pas l'autorité** et ne valide pas les preuves qu'il
enregistre. Le runtime crée le journal dans la même transaction que
l'affectation autorisée, puis y consigne les étapes observées et les reçus
Companion. Il réconcilie le reçu du codeur si le journal est incomplet ; les
contrôles d'autorité Git restent indépendants du journal. Le budget actuel est
d'une tentative et il n'existe pas encore de boucle de correction. Une mission
déjà affectée sans journal est bloquée pour réconciliation, sans réexécution.

Avec `MAX3_CODER_ENABLED=true` et `MAX3_MIMO_MODEL_DIGEST` défini, le runtime
peut interroger `mimo-v2.6:9b-q4_K_M`. Pour `MEL-AUDIT-03` uniquement, une
proposition précise peut être appliquée dans un worktree, testée et commitée
localement par Companion. Ces étapes ont été exercées avec une réponse Qwen
simulée ; l'admission exacte du contexte, la CI du commit et la qualification
physique restent à prouver. Un reçu Git ne clôt pas la mission.
Un rapport provisoire est conservé dans `dev_jobs.result_json.max3_report` :
il attribue les tests à Companion, indique la CI et la qualification non
vérifiées et ne marque jamais la mission terminée. Il est également renvoyé
par le cycle MAX3 ; cela ne constitue pas un accusé de réception par MEL.
Une référence `refs/max3/<commande>` déjà enregistrée peut être réconciliée
sans nouveau commit après contrôle du parent et du contenu exact, puis
réexécution des tests sous autorité dans un worktree distinct. Une interruption
avant l'enregistrement de cette référence ou pendant sa vérification exige
encore une réconciliation ; un worktree de vérification existant n'est pas
réutilisé automatiquement.

## Orchestrateur de mission (boucle de correction)

`orchestrator.js` exécute une mission à partir d'exécuteurs injectés (Companion pour fichiers/tests/Git, le seul codeur `mimo-v2.6:9b-q4_K_M`, la consultation ChatGPT de MEL CORE) ; il n'accède lui-même ni au disque, ni au réseau.
- `context-budget.js` : admission déterministe du contexte en octets réels, extrait centré sur la ligne utile, manifeste de chaque fichier (jamais de coupe silencieuse).
- `repair-loop.js` : classification des échecs, empreinte stable, échelle de stratégies (jamais la même stratégie contre le même échec), budget dur, échec de périmètre jamais retenté.
- `mission-report.js` : rapport sans « terminé » ; CI du SHA exact et qualification physique restent séparées ; une exécution simulée est marquée `SIMULATED_NOT_QUALIFYING`.
- Reprise : le point de reprise est enregistré avant chaque tentative et pendant l'attente de ChatGPT (non bloquante).
- STOP propriétaire ou pause de maintenance : vérification avant la création ou l'interrogation d'une consultation ChatGPT ; une consultation déjà en attente reste dans le point de reprise. Un appel déjà engagé n'est pas annulé par cette vérification.

`mission-driver.js` raccorde l'orchestrateur au runtime : point de reprise dans `dev_jobs.result_json.max3_checkpoint` (écrit uniquement s'il change, jamais pendant une commande en vol), tentatives échouées archivées, STOP propriétaire et fence de maintenance respectés, rapport dans `max3_mission_report`. `runtime.js` l'appelle seulement si `MAX3_CODER_ENABLED` et `MAX3_ORCHESTRATOR_ENABLED` valent `true` (désactivé par défaut).

Testé avec des exécuteurs simulés uniquement (`tests/gen2/max3-orchestrator.test.mjs`, `max3-mission-driver.test.mjs`, `max3-assignment.test.mjs`). Intégré au runtime, mais **non** qualifié physiquement : voir `docs/MAX3_FIRST_MISSION_QUALIFICATION.md`. La consultation ChatGPT réelle dépend de #4402 (`chatgpt.consult.*`).

## Activité MAX3 Cloud

La file affichée reprend le plan trié de `cloudPlan()` et les enregistrements de la version déployée. Le panneau se rafraîchit toutes les 15 secondes lorsqu’il est visible. Les missions hors plan restent consultables avec leur statut de roadmap. La version autorisée, la dernière observation et le dernier résultat sont distincts.

- **Pause** utilise la commande propriétaire. La reprise passe par **Démarrer MAX**.
- **Passer** reporte la mission active ou la première en attente à la fin de la file. **Supprimer** la retire du plan d’exécution pour cette version, après confirmation. Aucune des deux commandes ne valide la roadmap et aucune ne force un nouveau cycle.
- Le serveur vérifie la version, la cible, la prise en charge et le contrôle propriétaire. Un résultat tardif de l’ancienne exécution est refusé. Un processus GitHub déjà lancé peut terminer son travail local.
- Les étapes observées proviennent du workflow MAX3 Cloud pour le SHA déployé. Le temps de lecture GitHub est limité à 3,5 secondes. En cas d’indisponibilité, les reçus de la base restent utilisables. Le succès du workflow ou la présence d’une PR ne prouve pas une livraison en production.

# MAX 2.0 — frontière d'intégration au runtime MEL

Date de cartographie : 2026-12-05. Cette note décrit le code observé sur `main` ; elle n'autorise aucun raccordement, déploiement ou changement de contrôle.

## 1. Runtime actuel observé

Le chemin actuel est réparti en responsabilités distinctes :

1. `runAutonomyRuntimeTick` dans `src/evolution/autonomy-runtime-core.js` réconcilie les réponses Teacher et les preuves de complétion, inspecte la CI candidate, choisit la mission via le superviseur et le sélecteur single-flight existant.
2. Le tick conserve le contrôle propriétaire et le statut `TEACHER_APPROVED`. Il vérifie ensuite les preuves d'exécution et prépare la proposition d'implémentation avec `prepareApprovedImplementationProposal`, puis le paquet avec `prepareApprovedBridgePackage`.
3. `maybeDispatchCloudBridge` dans `src/evolution/cloud-bridge-dispatch.js` lit les missions dont le paquet d'implémentation et le paquet bridge sont READY. Il réserve avant envoi une clé D1 `cloud-bridge-dispatch:<job-id>` par CAS afin que le cron et le tick manuel ne lancent pas deux dispatchs concurrents.
4. Le chemin manuel confirmé dans `src/dev/runtime-api.js` appelle le tick, puis le dispatcher. Le dispatcher met en file le workflow `gen2-42-apply-ready-bridge.yml` via le relais GitHub Actions.
5. Le workflow bridge réclame atomiquement le job exact par OIDC, revérifie le statut CLAIMED, l'approbation Teacher, la proposition READY, le paquet READY, la branche candidate, le SHA, les fichiers et les tests. Il applique ensuite le paquet sur la branche candidate, teste et renvoie le résultat au runtime. Un reçu `DISPATCH_QUEUED` ne prouve pas une exécution de code.

Les appels de modèle du runtime, les preuves `env.AI.run`, la préparation Mentor et le bridge d'application sont donc des frontières différentes. Elles ne doivent pas être fondues en un second ordonnanceur.

## 2. Frontière de remplacement MAX 1 → MAX 2

MAX2 doit devenir le moteur de décision et d'exécution bornée **à l'intérieur de la mission canonique déjà sélectionnée**, et produire un paquet qui respecte le contrat existant de bridge. Le remplacement ne signifie pas réécrire le registre des missions, le Council/Teacher, le dispatcher GitHub ou le mécanisme de publication.

Contrats à réutiliser :
- Sélection : `SINGLE_FLIGHT_AUTONOMY_JOB_SQL` et le registre `dev_jobs` existant.
- Autorisation : contrôle propriétaire canonique `mel-autonomy-control`, approbation Teacher explicite, SHA approuvé, bail runtime et verrou de maintenance.
- Économie : table partagée `mel_ai_neuron_budget` et toutes les réservations déjà comptabilisées par les autres consommateurs.
- Reprise : checkpoint et reçus durables corrélés à la mission, à la phase, au digest de requête et à la révision du job.
- Publication : champs de paquet existants consommés par `readyJobsFromD1` et `gen2-42-apply-ready-bridge.yml`, puis CI candidate et réconciliateur de complétion existants.

Aucun second registre de missions, compteur parallèle, bail parallèle, scheduler concurrent ou file de dispatch propre à MAX2 ne doit être créé.

## 3. Ordre de garde obligatoire dans un futur adaptateur réel

1. Lire le contrôle propriétaire et sa version ; `SAFETY_STOP`, contrôle absent, inconnu ou incohérent ⇒ `WAIT`.
2. Relire le job canonique et vérifier qu'il est toujours le single-flight holder, que son statut et sa révision sont identiques, et que l'approbation Teacher couvre exactement la branche et le SHA.
3. Vérifier le bail runtime, le verrou de maintenance, les droits de binding et le budget partagé réel ; aucune initialisation de schéma ni réserve ne doit se produire dans une observation.
4. Avant tout appel fournisseur, créer une réservation atomique et un checkpoint liés à l'identité exacte de l'opération. Seul le gagnant du CAS peut franchir la frontière d'appel.
5. Après une réponse fournisseur, journaliser le résultat brut de manière durable et sûre avant le règlement. Mesurer l'usage réellement renvoyé ; ne jamais substituer une estimation si l'usage réel est inconnu.
6. Si l'issue de l'appel ou l'écriture du journal est ambiguë, préserver la réservation et bloquer le rejeu automatique. Ne pas traiter un timeout comme la preuve qu'aucun appel n'a eu lieu.
7. Vérifier les preuves de phase et préparer un paquet exact. Seul le bridge existant peut réclamer et appliquer ce paquet sur la branche candidate ; la CI et le réconciliateur doivent ensuite attester la complétion.

## 4. Portée de la preuve actuelle

Les modules `max2-*-lab.js`, dont `max2-receipt-reconciliation-lab.js`, utilisent une base SQLite jetable et des réponses synthétiques. Le journal `max2-lab:mock-result:<receipt-id>` prouve des scénarios de laboratoire, pas l'appel à un vrai fournisseur. Les 39 tests du workflow ciblé établissent les contrats synthétiques de reçus et de journal durable, pas l'intégration au runtime de production.

Il manque toujours :
- un adaptateur D1 réel en lecture/contrôle, avec des preuves réelles du propriétaire, du bail, du verrou et du budget ;
- un exécuteur MAX2 lié au binding fournisseur réel, avec CAS, journal durable, usage réel et règlement atomique ;
- une qualification complète sur une mission de test autorisée, sans contourner le propriétaire ;
- une preuve de paquet READY, de claim bridge, de CI exacte, de retour d'évidence et de complétion réconciliée.

## 5. Barrière de changement

Tant que le propriétaire n'a pas explicitement autorisé la bascule et que l'origine de `SAFETY_STOP` n'est pas établie, les travaux autorisés restent la lecture seule, les laboratoires isolés, les tests et la documentation. Cette note n'autorise ni workflow_dispatch de production, ni migration D1, ni activation MAX2, ni modification du contrôle propriétaire.

Critère de remplacement : MAX2 n'est déclaré opérationnel qu'après preuve de bout en bout sur un job explicitement autorisé, avec mêmes contrôles de mission, d'approbation, de budget, de bail, de maintenance, de reprise, d'idempotence, de CI candidate et de complétion que le contrat de production exige.

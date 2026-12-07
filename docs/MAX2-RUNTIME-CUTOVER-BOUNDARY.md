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


## 6. Budget fournisseur réel — réutiliser l'entrée métrique

Le point d'entrée de production observé est `withRuntimeNeuronMeter` dans `src/augmentio/neuron-meter-entry.js`. Le wrapper de bordure `src/visual-final-entry.js` l'applique à toutes les requêtes HTTP après hydratation des preuves zéro-coût ; pour les événements programmés, il l'applique également après hydratation, avec `background: true`. La part de fond est calculée par le compteur partagé (`BACKGROUND_NEURON_SHARE = 0.6`) et la limite quotidienne provient de `MEL_AI_DAILY_NEURON_CAP` ou de la constante par défaut. Ce wrapper est en amont du runtime applicatif, du cron MAX et des appels Augmentio qui reçoivent cet environnement.

Le moteur de budget `withNeuronBudget` refuse en cas de budget illisible, applique le routage PC lorsque la politique le permet, vérifie le plafond avant le binding cloud et comptabilise chaque appel dans `mel_ai_neuron_budget`. Le mode `TRACKED_LEGACY` exige le SHA de build injecté, un schéma de cutover initialisé et un reçu durable avant l'appel ; un état de cutover inconnu ou une configuration invalide bloque l'appel. Le mode de production par défaut constaté est encore le mode historique `LEGACY` avec observation du cutover non suivi, pas le mode partagé final. Ne pas confondre cette admission facturée avec une réservation MAX2 expérimentale.

Conséquences pour MAX2 :
- Le runtime MAX2 doit recevoir exactement l'environnement déjà enveloppé par `withRuntimeNeuronMeter`. Ne pas appeler `withNeuronBudget` ou `withRuntimeNeuronMeter` une seconde fois dans le planificateur, le moteur ou chaque fournisseur.
- Ne pas appeler `env.AI.run` depuis une référence d'environnement non enveloppée, même si le chemin Augmentio passe par le même binding Worker.
- Ne pas créer de compteur MAX2, de plafond indépendant ou de table de neurones parallèle ; l'unique compteur réel demeure `mel_ai_neuron_budget` et les reçus de cutover demeurent gérés par `neuron-cutover.js`.
- Pour un tick d'arrière-plan, préserver le contexte `background: true` de la bordure scheduled ; un sous-appel MAX2 ne doit pas revenir à la limite interactive.
- `measureTextNeurons` n'est fiable que pour les modèles connus et une réponse `usage` entière, cohérente et strictement positive côté prompt. La mesure est une preuve d'usage déclarée par le fournisseur, pas un relevé de facturation indépendant. Un résultat inconnu ou non mesurable ne doit jamais être requalifié en coût mesuré.
- `autonomy-proof.js` exécute un DAG de reprise isolé en mémoire et persiste uniquement une preuve compacte dans le job cible. Cette preuve ne remplace ni l'approbation Teacher, ni le package bridge, ni le receipt de l'appel de production.

La suite `tests/gen2/max2-runtime-neuron-entry.test.mjs` est ajoutée au workflow isolé MAX2. Elle vérifie les modes LEGACY/TRACKED_LEGACY, les SHA de build, l'état de cutover, le double wrapping, le partage de fond, le drainage et les refus fail-closed. Cette qualification reste une suite contractuelle sur SQLite jetable ; elle ne change pas le mode actif en production.


## 7. Reprise des missions — réutiliser le Work-DAG existant

Le contrat de reprise ne doit pas être dupliqué dans MAX2. `src/work/work-dag.js` fournit déjà `WorkDagRunner`, `DevJobWorkDagStore`, `verifyWorkDag` et `workMissionReceipt`. Le runner persiste chaque transition de nœud, limite le nombre de nœuds par invocation, vérifie le SHA candidat lorsqu'il est fourni, et distingue trois situations de redémarrage :
- Nœud `RUNNING` idempotent : remise en `PENDING`, purge de ses artefacts non confirmés et nouvel essai après réacquisition légitime du propriétaire.
- Nœud `RUNNING` non idempotent : passe durablement en `BLOCKED/INTERRUPTED_NON_IDEMPOTENT_NODE`; aucun exécuteur et aucun nœud aval n'est lancé.
- DAG déjà `COMPLETED` et intègre : vérifié en lecture seule, sans réécriture du checkpoint ni nouvelle invocation.

`workMissionReceipt` ne considère pas l'enqueue comme une exécution : il exige une demande persistée, des événements de complétion pour chaque nœud, un statut terminal complet, au moins un artefact et une empreinte intègre. MAX2 devra l'utiliser comme source de preuve d'exécution de la mission, en plus et non à la place des quatre preuves de phase MAX2 et des reçus de fournisseur.

La suite `tests/work-dag-resume.test.mjs` est ajoutée au workflow isolé MAX2. Son but est de qualifier la dépendance de reprise existante (perte de bail, nœuds idempotents/non idempotents, mission terminale) sur les mêmes commits que les contrats MAX2. Cela ne modifie ni ne déploie le Work-DAG. L'exécution du test ne constitue pas un appel réel à un fournisseur.


## 8. Réception du Work-DAG par MAX2

Le validateur pur `max2-workdag-receipt-contract-lab.js` relie le reçu terminal du Work-DAG à l'identité de la mission MAX2. Il exige l'égalité exacte du `job_id`, de la branche candidate et du SHA attendu, puis appelle en lecture seule `verifyWorkDag` et `workMissionReceipt`. Il refuse un DAG simplement enqueued/pending, un DAG incomplet, une absence d'artefact, un mauvais job/candidat ou un hash d'intégrité altéré.

Le résultat est seulement `MAX2_WORK_DAG_RECEIPT_VALIDATED`, avec compteurs et identifiants assainis, `labOnly: true`, `productionReadiness: false`, `providerReceiptVerified: false`, `candidateCiVerified: false` et `releaseAuthorized: false`. Cela établit que le moteur Work existant a terminé un DAG lié au bon job et au bon candidat ; ce n'est pas à lui seul une qualification MAX2 de production. Il reste à joindre les preuves de phases MAX2, les reçus de fournisseur réels et la CI du bridge sur exactement le même SHA.

Les tests du validateur couvrent la mission enqueued, la dérive de job/candidat et le DAG altéré, en complément des tests de reprise Work-DAG. Aucune exécution de nœud ou écriture n'est effectuée par ce validateur.


## 9. Jonction de preuve unique de mission

Le module pur `max2-mission-evidence-join-lab.js` corrèle quatre sources qui doivent toutes référencer le même job et le même candidat. Le `authorizedSha` du plan de checkpoint doit correspondre au `deployed_sha` issu de l'observation du Worker, et non à un champ supposé de la projection de phase : (1) l'observation assainie de la mission D1 et son handoff Teacher/bridge structurellement valide ; (2) le checkpoint MAX2 de quatre phases et sa projection synthétique qualifiée ; (3) les deux reçus synthétiques PLAN/IMPLEMENT, sans annulation ni issue STARTED ; (4) le reçu Work-DAG complet et intègre, lié au même job/à la même branche/au même SHA.

Une divergence d'identifiant, de révision, de mission hash, de branche, de SHA ou d'état terminal produit WAIT. Le résultat `MAX2_MISSION_EVIDENCE_JOINED` ne contient que les identifiants, compteurs et l'état de corrélation. Il conserve obligatoirement `labOnly: true`, `productionReadiness: false`, `providerReceiptVerified: false`, `candidateCiVerified: false` et `releaseAuthorized: false`. Cela permet de tester le contrat de corrélation, sans prétendre qu'un fournisseur réel, le bridge ou la CI candidate ont exécuté quoi que ce soit.

**Correction de la lecture D1 du handoff :** la requête `ACTIVE_MISSION_SQL` sélectionne désormais explicitement `result_json`, `files_json` et `tests_json`, nécessaires au validateur pur du paquet. Ces champs sont parsés en mémoire seulement ; le rapport n'en renvoie ni contenu ni extrait, uniquement un digest et des compteurs assainis. Les tests verrouillent la projection SQL et le double-read du digest. Sans ces colonnes dans le SELECT, l'ancien validateur ne pouvait jamais observer le vrai paquet D1, même si sa forme était valide.


## 10. Précontrôle d'admission fail-closed

Le module pur `max2-runtime-admission-preflight-lab.js` évalue le rapport read-only complet. Il exige simultanément : provenance Worker/D1 doublement observée, compteur d'écritures nul, contrôle propriétaire non pausé avec `max_autonomy` actif, classe `RUNNING`, version propriétaire positive et `launch_approved_sha` égal au SHA du Worker déployé ; bail runtime actif ; verrou maintenance clair ; checkpoint absent ou DONE ; budget du jour effectivement observé sous le plafond de fond réellement effectif dans le Worker ; mission canonique en statut dispatchable ; handoff structurellement validé pour la branche candidate canonique ; aucune alerte/blocker préexistante.

Tout état absent, inconnu, paused, safety, expiré, ambigu ou non mesuré renvoie WAIT. Même si tous les critères sont satisfaits, le résultat est strictement un précontrôle de laboratoire : `labOnly: true`, `preflightEligible: true`, `providerInvocationAllowed: false`, `activationAuthorized: false`, `productionReadiness: false`. Le refus porte les mêmes quatre garanties explicites et `preflightEligible: false`.

Le diagnostic `read-max2-cutover-evidence.mjs` ajoute ce précontrôle à son rapport read-only sans effectuer d'effet externe. Son relevé actuel ne prouve que le plafond par défaut, pas la valeur éventuelle de `MEL_AI_DAILY_NEURON_CAP` chargée dans le Worker. En conséquence le précontrôle doit rester WAIT tant qu'une preuve du plafond effectif pour le contexte `BACKGROUND` (configuration Worker ou repli par défaut confirmé) n'est pas fournie. Le seul calcul du partage par défaut ne suffit pas à autoriser une admission. Le prochain composant autorisé à développer reste un adaptateur de contrat ; aucune invocation fournisseur réelle, réservation de neurones, prise de bail, écriture D1, activation ou publication ne peut être engagée par ce module. Le passage réel reste conditionné à l'identification et à l'autorisation propriétaire de la cause de `SAFETY_STOP`.


## 11. Plafond de neurones lu sur la version qui sert le trafic

Le lecteur `scripts/read-max2-worker-budget-cap.mjs` utilise le `cloudflare_version_id` fourni par la double observation de déploiement (version unique à 100 %) et lit uniquement le détail de cette version via l'API Cloudflare `GET /accounts/{account_id}/workers/scripts/meliturgos/versions/{version_id}`. Il inspecte seulement le binding nommé `MEL_AI_DAILY_NEURON_CAP`, type `plain_text`, et ignore tous les autres bindings et leurs valeurs. Si le binding est absent de la version, il applique la constante par défaut du code ; si la lecture est impossible, le type est `secret_text`, le binding est dupliqué ou sa valeur invalide, le diagnostic échoue en `EFFECTIVE_BACKGROUND_CAP_UNVERIFIED`.

Le résultat est attaché au `version_id` de la version effectivement servie, et comprend uniquement la source (override plain-text ou défaut), le plafond journalier effectif, la part de fond et le plafond calculé. Aucune valeur secrète ou autre binding n'est exposée. Le précontrôle exige que le `worker_version_id` soit identique au `cloudflare_version_id` observé et vérifie que le plafond de fond correspond exactement à `floor(dailyCap × backgroundShare)`.

La règle s'appuie sur le contrat API Cloudflare documenté : le détail d'une version expose ses `resources.bindings`, et les bindings `plain_text` exposent un champ `text`; les secrets ne sont pas traités comme preuve du plafond. Documentation : https://developers.cloudflare.com/api/typescript/resources/workers/subresources/scripts/subresources/versions/methods/get/ et https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/.

Ce lecteur est GET-only. Il n'écrit aucune configuration Worker, ne modifie aucun secret et ne démarre aucun appel IA. La qualification teste les réponses simulées de l'API ; la preuve live de production n'existera qu'après une exécution du workflow de lecture propriétaire avec son jeton strictement read-only.

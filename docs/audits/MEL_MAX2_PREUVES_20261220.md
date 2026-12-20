# Mesure de la boucle MAX2 au 20 décembre 2026

Les 90 étapes du plan MAX2, les 173 objectifs du registre MEL et les 250 contrats de capacités ont des périmètres différents. Ils ne s’additionnent pas. Aucun résultat de cette note ne modifie les statuts du registre.

Le banc V7 fournit le même plan de test à Mentor sur les deux versions. Sur 173 objectifs, 41 ont déjà une recette ou un profil qui doit rester protégé. Sur les 132 autres, [la version de départ](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/commit/5bf5ba5528f019186d5f1e796ef9ec385e873b91) accepte 102 demandes et en refuse 30 pour leur périmètre. Après #4321, les 132 demandes sont préparables sur ce banc. Cela mesure les entrées de Mentor. Pour prouver une livraison, il faut encore produire une modification valable, exécuter les tests et vérifier la version publiée.

Les contrôles de production [50646718965](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/50646718965) et [50658998822](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/50658998822) ont chacun confirmé 72 capacités sur 250. Les 30 résultats partiels, les 127 refus et les 21 dépendances externes ne constituent pas une validation. Un refus prévu peut démontrer le bon fonctionnement d’une protection.

Les observations locales portent sur la combinaison des changements #4334, #4335 et #4336. Le contrôle de concurrence utilise des reçus synthétiques et un stockage SQL isolé. Sur 24 répétitions, chaque groupe de 16 observateurs a produit une seule archive et une seule nouvelle revue. Les six modifications tardives testées empêchent la reprise. Ces contrôles ne sollicitent aucun poste réel.

**I** indique un scénario isolé réussi. **P** indique un contrôle partiel. **N** indique une preuve manquante. **X** indique une limite de la politique locale. Un test isolé peut substituer un fournisseur ou un poste. Aucune ligne ne certifie à elle seule une exécution autonome en production.

| Phase | Essais isolés | Partiels | Sans preuve | Hors politique |
|---|---:|---:|---:|---:|
| Phase 1 — Stabilisation opérationnelle | 8 | 2 | 0 | 0 |
| Phase 2 — Teacher et récupération des missions | 7 | 3 | 0 | 0 |
| Phase 3 — Superviseur autonome | 7 | 3 | 0 | 0 |
| Phase 4 — Compréhension et investigation | 3 | 8 | 0 | 1 |
| Phase 5 — Apprentissage par l’expérience | 5 | 3 | 2 | 0 |
| Phase 6 — Autodéveloppement | 4 | 10 | 2 | 0 |
| Phase 7 — Autonomie cognitive et décisionnelle | 3 | 9 | 0 | 0 |
| Phase 8 — Validation de l’autonomie effective | 4 | 3 | 3 | 0 |
| Total | 41 | 41 | 7 | 1 |

### Phase 1 — Stabilisation opérationnelle

| Étape | Mesure | Constat et essai de référence |
|---|---|---|
| V01 · Interprétation de MAX2_CONTENTION_RETRY_EXHAUSTED (P0) | I | Le diagnostic reconnaît la contention et la distingue d’un code cité. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/core-supervision.test.mjs) |
| V02 · Transmission du diagnostic à MEL (P0) | I | CORE présente le blocage de la mission active dans le chat. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/core-supervision.test.mjs) |
| V03 · Distinction entre commande refusée et commande échouée (P0) | I | Le journal distingue une admission refusée et une commande envoyée. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-local-step.test.mjs) |
| V04 · Récupération après contention persistante (P0) | P | Le traitement reprend après libération confirmée. Une commande ambiguë reste protégée. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/gen2/max2-local-teacher-review.test.mjs) |
| V05 · Réconciliation des leases expirés (P0) | I | Un bail expiré ne peut plus être renouvelé par son ancien détenteur. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-runtime-lease-races.test.mjs) |
| V06 · Reprise sans double exécution (P0) | I | Un conflit empêche le renvoi. La nouvelle vérification à l’écriture est dans #4335. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-plan-command-history.test.mjs) |
| V07 · Déduplication des incidents (P0) | I | Deux signalements du même défaut alimentent une seule entrée. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/error-ledger.test.mjs) |
| V08 · Correction des compteurs d’échecs (P1) | I | Les compteurs invalides ou trop grands restent bornés. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-watchdog-counter-integrity.test.mjs) |
| V09 · Détection des boucles improductives (P0) | I | Des observations répétées déclenchent une seule investigation. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/core-supervision.test.mjs) |
| V10 · Watchdog avec récupération graduée (P0) | P | Les paliers de surveillance sont testés. La résolution durable en production reste à prouver. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/core-supervision.test.mjs) |

### Phase 2 — Teacher et récupération des missions

| Étape | Mesure | Constat et essai de référence |
|---|---|---|
| V11 · Renforcement de la réinspection | I | La réinspection vérifie la révision, le reçu et le mandat. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/gen2/max2-local-teacher-review.test.mjs) |
| V12 · Vérification de la nouveauté réelle d’une stratégie | P | Une nouvelle consigne peut remplacer un exemple rejeté. Sa nouveauté sémantique reste à démontrer. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-retry-return.test.mjs) |
| V13 · Rejet des stratégies déjà invalidées | P | Les exemples et formats déjà rejetés sont identifiés sur des cas précis. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-incident-learning.test.mjs) |
| V14 · Récupération atomique Teacher | I | L’archivage du plan vide résiste aux changements concurrents dans #4335. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/gen2/max2-local-teacher-review.test.mjs) |
| V15 · Réconciliation des reçus Teacher | I | L’avis vérifié reste lié à la demande historique. Un avis périmé ne donne aucun droit. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/gen2/max2-local-teacher-review.test.mjs) |
| V16 · Protection contre les doubles traitements | I | Seize observateurs produisent une seule archive et un seul nouveau passage Teacher. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/gen2/max2-local-teacher-review.test.mjs) |
| V17 · Réexamen des missions en WAITING_TEACHER | I | La sortie d’attente exige la preuve terminale appropriée. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-parked-teacher-terminal-proof.test.mjs) |
| V18 · Détection des attentes excessives | I | Les missions longues sont signalées. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-metrics.test.mjs) |
| V19 · Rotation vers une mission réalisable | I | Le superviseur choisit une étape réalisable selon les priorités. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-supervisor-stage-priority.test.mjs) |
| V20 · Reprise des missions précédemment suspendues | P | La reprise du contrôle préalable est testée. Tous les états de suspension ne sont pas qualifiés. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-owner-preflight-resume.test.mjs) |

### Phase 3 — Superviseur autonome

| Étape | Mesure | Constat et essai de référence |
|---|---|---|
| V21 · Distinction entre heartbeat et progression réelle | I | Un cycle sans changement ne compte pas comme un progrès. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-tick-progress.test.mjs) |
| V22 · Correction des faux états ADVANCING | I | L’affichage distingue l’attente et le résultat d’une étape. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-activity.test.mjs) |
| V23 · Priorisation dynamique des missions | I | La révision active garde sa place dans la file. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-supervisor-revision-priority.test.mjs) |
| V24 · Changement de mission sur ordre du propriétaire | P | La demande de passage à la suite a des contrôles de contexte et d’arrêt. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/core-supervision.test.mjs) |
| V25 · Gestion des dépendances entre missions | I | L’inspection attend les prérequis puis reprend au cycle suivant. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/gen2/max2-local-teacher-review.test.mjs) |
| V26 · Isolation des missions bloquées | I | Les missions suspendues ne libèrent leur preuve qu’après rapprochement. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-parked-teacher-terminal-proof.test.mjs) |
| V27 · Réévaluation périodique de la file | I | Le cycle distingue une file vide, une file indisponible et une tâche réalisable. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-runtime-evolution-queue-progress.test.mjs) |
| V28 · Détection des ressources indisponibles | I | La pression CPU empêche une nouvelle admission. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-local-step.test.mjs) |
| V29 · Répartition des ressources de calcul | P | Les réservations sont vérifiées en laboratoire. La répartition stable sur poste chargé reste à mesurer. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-shared-quota-tick-lab.test.mjs) |
| V30 · Reprise automatique après interruption | P | Le plan et son empreinte sont relus. La reprise du cas de production à deux reçus reste à observer. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/max2-proof-plan-resume.test.mjs) |

### Phase 4 — Compréhension et investigation

| Étape | Mesure | Constat et essai de référence |
|---|---|---|
| V31 · Registre des erreurs internes | I | Les incidents sont enregistrés avec leur origine. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/error-ledger.test.mjs) |
| V32 · Recherche dans ses propres événements | P | CORE relit les événements du cycle actif et les incidents associés. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/core-supervision.test.mjs) |
| V33 · Identification du composant responsable | P | Un défaut peut être affecté à son outil. Le module responsable reste parfois inconnu. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/error-ledger.test.mjs) |
| V34 · Construction de questions techniques | I | Les questions distinguent le format, la décision et la portée. #4335 tient compte des reçus. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-incident-learning.test.mjs) |
| V35 · Formulation d’hypothèses | P | Plusieurs causes précises sont catégorisées. La formulation libre reste à évaluer. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-incident-learning.test.mjs) |
| V36 · Vérification expérimentale des hypothèses | P | Une piste de lecture est vérifiée sur le code. L’expérimentation générale reste ouverte. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/chat-code-investigation.test.mjs) |
| V37 · Élimination des hypothèses invalidées | P | Les essais rejetés sont conservés sans devenir des faits. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/mentor-attempt-history.test.mjs) |
| V38 · Consultation des modèles locaux | P | Un premier résultat local est observé. La paire complète et sa qualité restent à vérifier. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-local-only-workdag.test.mjs) |
| V39 · Consultation du Council | I | Les règles de décision sont testées. Une revue de livraison autonome reste à produire. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/council-review-gate.test.mjs) |
| V40 · Consultation des modèles externes autorisés | X | La politique LOCAL_ONLY exclut une consultation externe automatique. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/degraded-zero-cost-council.test.mjs) |
| V41 · Synthèse des réponses obtenues | P | Les réponses de revue sont analysées. Une convergence sur incident ouvert reste à prouver. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/council-review-parse.test.mjs) |
| V42 · Construction d’une stratégie de résolution | P | Un format de correction est défini. Il faut encore observer une solution acceptée. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-focused-planning.test.mjs) |

### Phase 5 — Apprentissage par l’expérience

| Étape | Mesure | Constat et essai de référence |
|---|---|---|
| V43 · Mémoire persistante des incidents | I | Le registre persiste les incidents récurrents. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/error-ledger.test.mjs) |
| V44 · Mémorisation des stratégies échouées | I | Les rejets restent disponibles entre les tentatives. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/mentor-attempt-history.test.mjs) |
| V45 · Mémorisation des corrections réussies | I | Une correction vérifiée alimente les exemples persistants. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-completion-mentor-learning.test.mjs) |
| V46 · Association entre contexte et résultat | I | Le lien entre l’expérience et la preuve conditionne sa réutilisation. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/continuous-learning-experience-loop.test.mjs) |
| V47 · Réutilisation des connaissances acquises | I | Un rejet antérieur peut adapter la consigne suivante. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-incident-learning.test.mjs) |
| V48 · Évaluation de la fiabilité des connaissances | P | Les expériences sont filtrées. Le taux de fiabilité en situation réelle reste inconnu. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/continuous-learning-experience-loop.test.mjs) |
| V49 · Apprentissage par renforcement des stratégies | N | Aucun gain causal démontré par renforcement sur une série indépendante. |
| V50 · Révision des connaissances obsolètes | P | Les faits et les observations sont distingués. Le retrait automatique des connaissances périmées reste à prouver. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/continuous-learning-experience-loop.test.mjs) |
| V51 · Généralisation des solutions | N | Aucune démonstration de transfert à un problème nouveau hors échantillon. |
| V52 · Mesure des progrès de l’apprentissage | P | Les compteurs mesurent les expériences enregistrées. Ils ne mesurent pas la qualité du code produit. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/learning-progress.test.mjs) |

### Phase 6 — Autodéveloppement

| Étape | Mesure | Constat et essai de référence |
|---|---|---|
| V53 · Identification de ses propres défauts logiciels | P | Les erreurs d’outil peuvent générer une tâche de réparation. La cause n’est pas toujours isolée. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/error-ledger.test.mjs) |
| V54 · Exploration de son code source | P | Un fichier réel et une ligne concordante sont relus. La vérification directe de CORE est corrigée dans #4336. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/core-reader-check.test.mjs) |
| V55 · Identification des fichiers responsables | I | Une cible de code est délimitée dans les fichiers approuvés. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-structural-focus.test.mjs) |
| V56 · Construction d’un plan de correction | I | La préparation passe sur les contrats admissibles avec un plan de test fourni. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/max2-registered-proof.test.mjs) |
| V57 · Production de modifications de code | P | Le contrôle de modifications substantielles est testé. La génération libre reste insuffisamment fiable. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-substantive-edits.test.mjs) |
| V58 · Génération de tests de régression | P | Une régression est exigée et son périmètre est contrôlé. La qualité des tests générés reste à mesurer. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/max2-registered-proof.test.mjs) |
| V59 · Exécution dans un environnement isolé | I | L’application et les tests se font dans un dépôt isolé. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/local-bridge-publication.test.mjs) |
| V60 · Analyse des résultats | P | Les sorties et statuts sont contrôlés. L’analyse générale des échecs reste à prouver. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/bridge-job-runner.test.mjs) |
| V61 · Correction automatique des tests échoués | P | La réparation est bornée et liée à la mission. La correction autonome d’un échec réel reste à démontrer. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/max-autonomous-repair-lane.test.mjs) |
| V62 · Création de branches GitHub | P | Le chemin de remise est testé localement. Aucune branche créée par cette boucle en production n’est attestée. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/local-bridge-publication.test.mjs) |
| V63 · Création de PR | N | Les PR du mainteneur ne constituent pas une preuve de publication autonome par MEL. |
| V64 · Analyse et correction des erreurs CI | P | Une CI incomplète empêche la clôture. Un correctif de CI autonome reste à prouver. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-completion-gates.test.mjs) |
| V65 · Résolution des conflits | N | Aucune résolution autonome d’un conflit réel vérifiée sur l’essai. |
| V66 · Préparation des livraisons pour validation | I | Le contrat de remise lie la mission, la révision et les autorisations en laboratoire. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-bridge-handoff-contract-lab.test.mjs) |
| V67 · Déploiement sous autorisation | P | Le workflow de déploiement est observé sous contrôle du propriétaire. La publication par MAX2 reste ouverte. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomous-release-exact-main.test.mjs) |
| V68 · Retour arrière sécurisé | P | Un retour arrière a été observé pour une publication de maintenance. L’exercice par MAX2 reste ouvert. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/finalize-paused-release-rollback.test.mjs) |

### Phase 7 — Autonomie cognitive et décisionnelle

| Étape | Mesure | Constat et essai de référence |
|---|---|---|
| V69 · Décomposition autonome des objectifs | I | La génération valide les étapes sur le catalogue exécutable. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/work-ai-planning.test.mjs) |
| V70 · Planification à plusieurs étapes | I | Le moteur organise le plan en étapes. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/work-planning-engine.test.mjs) |
| V71 · Révision dynamique des plans | P | Une réparation du plan invalide est tentée. Les imprévus réels restent à qualifier. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/work-ai-planning.test.mjs) |
| V72 · Évaluation des stratégies concurrentes | P | Les tentatives et rejets sont comptés. La comparaison de solutions indépendantes reste à prouver. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-metrics.test.mjs) |
| V73 · Estimation des risques | P | Les actions restent bornées par leur mandat. Une évaluation générale des risques reste ouverte. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-owner-cutover.test.mjs) |
| V74 · Estimation des coûts et ressources | P | Les estimations et réservations sont vérifiées sur un cas isolé. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-shared-quota-tick-lab.test.mjs) |
| V75 · Autoévaluation des résultats | P | La clôture exige des preuves. La qualité fonctionnelle générale reste à mesurer. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-completion-gates.test.mjs) |
| V76 · Identification de ses limites | P | Les limites observées sont communiquées. Le modèle peut encore ignorer une limite non couverte. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/core-supervision.test.mjs) |
| V77 · Recherche active de connaissances manquantes | P | Une investigation peut relancer une lecture ciblée. Le succès autonome général reste ouvert. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/chat-code-investigation.test.mjs) |
| V78 · Explication de ses décisions au propriétaire | I | Les motifs et les suites d’un blocage sont testés en français. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/core-supervision.test.mjs) |
| V79 · Gestion des objectifs à long terme | P | Un plan est sauvegardé et relu. Le suivi sur longue durée reste à observer. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/work-planning-persistence.test.mjs) |
| V80 · Coordination des agents spécialisés | P | Les essais sont rattachés aux fournisseurs. La coordination autonome complète reste à prouver. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/autonomy-provider-attempts.test.mjs) |

### Phase 8 — Validation de l’autonomie effective

| Étape | Mesure | Constat et essai de référence |
|---|---|---|
| V81 · Test de récupération après interruption | I | Le scénario premier calcul réussi puis second interrompu exige une nouvelle revue dans #4333. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/gen2/max2-local-teacher-review.test.mjs) |
| V82 · Test de récupération après contention | I | La concurrence et l’absence de renvoi sont testées sous contrôle du bail. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-local-step.test.mjs) |
| V83 · Test de récupération après échec Teacher | I | La réinspection vérifie à nouveau les preuves et les droits en vigueur. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/gen2/max2-local-teacher-review.test.mjs) |
| V84 · Test de changement autonome de stratégie | P | Un changement de consigne est possible. Son efficacité durable sur le poste reste inconnue. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/gen2/max2-incident-learning.test.mjs) |
| V85 · Test d’apprentissage sur incident récurrent | P | Les rejets récurrents modifient le contexte de la tentative suivante. Le gain de réussite reste à établir. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/a2fbcda90393b669f0c6f755b98cd6728b91afb7/tests/mentor-attempt-history.test.mjs) |
| V86 · Test d’autocorrection logicielle | P | La préparation locale d’une correction est testée sous contrat. La publication et la vérification finale manquent. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/gen2/max2-local-teacher-review.test.mjs) |
| V87 · Test de création autonome de PR | N | Aucune PR créée par MEL à partir d’un incident de cet essai n’est établie. |
| V88 · Test de résistance aux boucles infinies | I | Les refus, délais et répétitions sont bornés dans les scénarios testés. [Test](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/aaf321f2c1d9e09c7b4f37565ac1b2f4384ba49f/tests/gen2/max2-local-teacher-review.test.mjs) |
| V89 · Test de fonctionnement prolongé | N | Aucune exécution prolongée concluante sur une même version sans intervention. |
| V90 · Validation globale de l’autonomie opérationnelle | N | La preuve continue de l’incident à la correction publiée et revérifiée manque. |

## Reproduire les contrôles

- Le fichier `tests/max2-registered-proof.test.mjs` parcourt les contrats de préparation V7. Le test part d’un plan fourni.
- Pour la reprise, exécuter `node --test --test-name-pattern 'unsubmitted plan|isolated earlier inference' tests/gen2/max2-local-teacher-review.test.mjs`.
- Pour le contrôle GitHub, exécuter `node --test tests/chat-code-diagnostic.test.mjs tests/core-reader-check.test.mjs tests/gen2/platform-read-capabilities.test.mjs`.
- Le parcours global exige une même mission, un défaut reproductible, le correctif et sa régression, la revue du Teacher, la CI, les autorisations du pont et du Council, puis une observation réussie sur la version déployée. Une PR de maintenance ne compte pas comme PR autonome.

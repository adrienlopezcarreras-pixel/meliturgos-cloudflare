export const DEVELOPMENT_EXPERIENCE_PACK = Object.freeze([
  Object.freeze({
    id: "codex-mimo-verdict-version-20261230",
    source: "codex",
    domain: "learning",
    task: "Rattacher la décision externe à la révision effectivement soumise.",
    input: "Une correction peut correspondre à un incident et à un commit. Une même adresse Kaggle peut désigner plusieurs versions.",
    before: "Le serveur acceptait le condensat de l’incident pour une correction liée à un commit. Le suivi du notebook consultait le dernier statut disponible à cette adresse.",
    after: "Appliquer la même règle de provenance à la préparation, à l’import et à l’export. Interroger la version du reçu et rapprocher son identifiant numérique des métadonnées privées avant de libérer la réservation.",
    rationale: "Un verdict authentique peut porter sur un autre objet. Si les identifiants manquent ou divergent, conserver la réservation et rapprocher les preuves avant toute nouvelle tentative.",
    tests: ["tests/mimo-feedback-review.test.mjs", "tests/test_mimo_kaggle_provider.py"],
    tags: ["mimo", "teacher", "kaggle", "provenance"],
    validated: true,
    quality: 1,
    created_at: 1798630555000,
  }),
  Object.freeze({
    id: "codex-mimo-sortie-hors-modele-20261230",
    source: "codex",
    domain: "learning",
    task: "Préserver le modèle vérifié lors de l’écriture des résultats d’entraînement.",
    input: "Kaggle peut héberger les poids de départ et les résultats dans le même espace de travail.",
    before: "Vérifier séparément les deux répertoires autorisait une sortie dans le modèle dont les fichiers venaient d’être inventoriés.",
    after: "Résoudre les chemins et les liens avant de comparer les répertoires. Refuser les chemins égaux et toute inclusion dans les deux sens avant la première écriture. Accepter des répertoires voisins.",
    rationale: "Un dossier de sortie encore vide peut modifier l’inventaire lors de la sauvegarde suivante. Tester les parents, les descendants, les alias et un chemin indépendant.",
    tests: ["tests/test_qwen3_training.py"],
    tags: ["mimo", "kaggle", "provenance"],
    validated: true,
    quality: 1,
    created_at: 1798630554000,
  }),
  Object.freeze({
    id: "codex-companion-boucle-isolee-20261230",
    source: "codex",
    domain: "companion",
    task: "Tester les décisions de la boucle PowerShell extraite du moteur.",
    input: "Le test charge la boucle depuis le code du moteur et simule le transport dans un processus isolé.",
    before: "Une fonction manquante déclenchait une exception absorbée par la boucle. Le délai ressemblait alors à celui d’une panne de transport.",
    after: "Charger la définition réelle et unique du contrôle depuis le même arbre syntaxique et préciser le profil testé. Vérifier la décision, les réservations, la libération du verrou et le délai séparément.",
    rationale: "Un test du seul délai peut confondre un arrêt demandé, un refus légitime et un échec interne. Vérifier aussi le contrôle lorsque le journal arrête la boucle plus tôt.",
    tests: ["tests/windows/companion-result-journal-interprocess.ps1"],
    tags: ["companion", "powershell", "qualification"],
    validated: true,
    quality: 1,
    created_at: 1798630553000,
  }),
  Object.freeze({
    id: "codex-mimo-observation-contexte-20261230",
    source: "codex",
    domain: "learning",
    task: "Préserver le rappel des leçons quand les observations en attente se multiplient.",
    input: "Une file de retours partage la table des leçons vérifiées. Son volume récent peut dépasser la limite de lecture du contexte.",
    before: "Trier et limiter avant le filtrage écartait les leçons plus anciennes. La lecture de la file initialisait aussi le schéma.",
    after: "Écarter les retours à examiner, les avis et les brouillons avant la limite, en SQL et en mémoire. Sur une base non initialisée, signaler une file indisponible sans lancer de migration depuis une consultation.",
    rationale: "Tester avec suffisamment de retours pour remplir toute la fenêtre. Une leçon antérieure doit rester accessible. Vérifier séparément que la lecture ne crée aucune table.",
    tests: ["tests/mimo-feedback-loop.test.mjs", "tests/mimo-feedback-review.test.mjs"],
    tags: ["mimo", "mémoire", "sqlite", "qualification"],
    validated: true,
    quality: 1,
    created_at: 1798629565000,
  }),
  Object.freeze({
    id: "codex-via-companion-profil-hote-20261230",
    source: "codex",
    domain: "companion",
    task: "Vérifier l’identité d’un moteur partagé entre plusieurs applications.",
    input: "Le moteur répond dans un profil. Le superviseur de l’application attend un signal pour un autre appareil associé.",
    before: "Un état READY local et un acquittement pouvaient être attribués à la mauvaise association.",
    after: "Vérifier le lanceur et le profil avant toute lecture de la configuration. Exiger un signal récent du moteur sur le même appareil que le superviseur et refuser tout repli vers une autre association.",
    rationale: "Un autre profil peut fournir un état valide mais ancien ou appartenant à un autre appareil. Tester séparément les profils, les refus et la conservation des reçus.",
    tests: ["tests/windows/companion-context-smoke.ps1", "tests/companion-engine-version.test.mjs"],
    tags: ["companion", "via", "identité", "qualification"],
    validated: true,
    quality: 1,
    created_at: 1798625100000,
  }),
  Object.freeze({
    id: "codex-teacher-decouverte-sous-stop-20261229",
    source: "codex",
    domain: "oauth",
    task: "Permettre au client MCP de découvrir le fournisseur avant le consentement.",
    input: "Le relais Teacher est configuré. Un client sans jeton arrive avant toute admission ou pendant un arrêt.",
    before: "La vérification de l’autorité renvoyait 403 avant que le client reçoive le lien de découverte.",
    after: "Sur la route MCP configurée, répondre au client sans jeton par 401 avec les métadonnées publiques de la ressource. Garder les contrôles d’arrêt et d’admission avant tout accès authentifié.",
    rationale: "Le client doit pouvoir identifier le fournisseur sans acquérir de droit sur les missions. Le test vérifie l’absence de lecture métier, de validation de jeton et de signature.",
    tests: ["tests/teacher-preview-authority-relay.test.mjs","tests/companion-mcp-integration.test.mjs"],
    tags: ["teacher","oauth","mcp","stop"],
    validated: true,
    quality: 1,
    created_at: 1798551271000,
  }),
  Object.freeze({
    id: "codex-mimo-separation-par-question-20261229",
    source: "codex",
    domain: "training",
    task: "Détecter les questions communes aux corpus d’entraînement et d’évaluation.",
    input: "Deux conversations diffèrent mais partagent une demande utilisateur à des tours distincts.",
    before: "La comparaison de conversations entières laissait passer une question répétée dans un autre contexte.",
    after: "Normaliser séparément chaque demande et vérifier la disjonction des ensembles avant l’entraînement puis avant la mesure. Tester la répétition au premier et au dernier tour.",
    rationale: "Des fichiers et empreintes distincts peuvent contenir la même question. Sa présence dans les deux ensembles fausserait la mesure.",
    tests: ["tests/test_qwen3_training.py","tests/test_mimo_local_benchmark.py"],
    tags: ["mimo","lora","evaluation","datasets"],
    validated: true,
    quality: 1,
    created_at: 1798551272000,
  }),
  Object.freeze({
    id: 'codex-max2-controle-interrompu-et-file-20261222',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer la fin d’une commande de la suspension du service.',
    input: 'Le client emploie la même erreur pour un refus et un échec réseau. Le propriétaire conserve son mandat et plusieurs missions attendent.',
    before: 'Déduire une maintenance globale du seul message client et retenir la file sur une tentative terminée.',
    after: 'Lire séparément la maintenance. Rapprocher la commande terminale vide et le dossier signé, vérifier le poste après cet échec, puis archiver la tentative et libérer la file en une transaction. Exiger une nouvelle revue avant tout calcul.',
    rationale: 'La cause d’une interruption est incertaine même si sa fin est prouvée. Un arrêt concurrent doit annuler la transition sans perdre le reçu.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/gen2/max2-local-step.test.mjs','tests/gen2/max2-activity.test.mjs'],
    tags: ['max2','concurrency','maintenance','receipts'],
    validated: true,
    quality: 1,
    created_at: 1797930246597,
  }),
  Object.freeze({
    id: 'codex-max2-controle-pendant-rafraichissement-20261222',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer une actualisation de télémétrie d’une révocation pendant une inférence.',
    input: 'Le PC envoie un signal de vie entre la lecture des métadonnées et le contrôle SQL final d’une commande déjà démarrée.',
    before: 'Interpréter toute différence de métadonnées comme une perte de mandat, même si seules les observations du poste ont changé.',
    after: 'Si le dernier contrôle ne retrouve plus la ligne, relire le même poste une fois. Vérifier la stricte progression du signal et les paramètres inchangés. Refaire le contrôle SQL avec les nouvelles observations et tous les critères initiaux, sans relancer la commande.',
    rationale: 'Un signal actuel ne peut ni remplacer le consentement, ni prolonger le verrou, ni effacer un arrêt. Reproduire la concurrence sur Teacher et sur le planificateur.',
    tests: ['tests/gen2/max2-local-step.test.mjs','tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','heartbeat','concurrency','teacher'],
    validated: true,
    quality: 1,
    created_at: 1797924923000,
  }),
  Object.freeze({
    id: 'codex-max2-preference-et-echec-local-20261222',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer la préférence de format du poste du dernier échec de la mission.',
    input: 'Après deux refus sur le même objectif, le format appris sur d’autres objectifs peut reproduire le blocage.',
    before: 'Redemander systématiquement le format préféré du poste et perdre le motif du refus lorsque la mission change de phase.',
    after: 'Rapprocher le dernier refus du même objectif de sa revue archivée. Si les six lignes ont échoué, demander six valeurs JSON à la prochaine revue. Conserver les motifs du plan séparés de ceux du code, sans exposer de réponse.',
    rationale: 'Une préférence collective aide au premier essai. La preuve propre à la mission permet ensuite de changer de méthode sans modifier les reçus signés ni réutiliser une autorisation.',
    tests: ['tests/helpers/max2-code-rejection.mjs','tests/active-mission-diagnostics.test.mjs'],
    tags: ['max2','planning','receipts','teacher'],
    validated: true,
    quality: 1,
    created_at: 1797924527000,
  }),
  Object.freeze({
    id: 'codex-max2-apprentissage-format-local-20261222',
    source: 'codex',
    domain: 'autonomy',
    task: 'Adapter la prochaine demande après des rejets de structure sur des missions distinctes.',
    input: 'Le modèle recopie mal les champs fixes. Une autre réponse complète dépasse la largeur d’un seul champ.',
    before: 'Présenter à chaque mission les mêmes neuf champs à recopier et répéter le même rejet.',
    after: 'Sur le même poste, reconnaître deux objectifs distincts dont les plans ont été refusés. Transmettre uniquement le choix de format à une revue neuve. Conserver six valeurs séparées, vérifier leur budget total et rapprocher la sélection des octets reçus avant publication.',
    rationale: 'Seule la présentation se généralise. Les réponses, fichiers, commandes et autorisations restent attachés à leur mission. Une réponse partielle reste inutilisable.',
    tests: ['tests/helpers/max2-code-rejection.mjs','tests/max2-local-plan-json.test.mjs','tests/active-mission-diagnostics.test.mjs'],
    tags: ['max2','planning','receipts','teacher'],
    validated: true,
    quality: 1,
    created_at: 1797919717293,
  }),
  Object.freeze({
    id: 'codex-mel-preuve-publication-en-cours-20261222',
    source: 'codex',
    domain: 'autonomy',
    task: 'Recontrôler un déploiement encore actif au premier cycle du serveur publié.',
    input: 'La lecture du code réussit pendant que le déploiement effectue ses contrôles finaux. La preuve du déploiement ne peut pas encore être validée.',
    before: 'Attendre le délai complet du contrôle du dépôt malgré une publication encore en cours.',
    after: 'Identifier une seule publication active sur la version attendue, autoriser une relecture anticipée sous le même mandat puis exiger toutes les preuves finales de la CI et de la publication.',
    rationale: 'Le passage en production précède la fin de ses contrôles. Une relecture bornée réduit le délai sans rejouer la publication ni certifier un résultat en attente.',
    tests: ['tests/core-release-evidence.test.mjs','tests/core-reader-check.test.mjs'],
    tags: ['ci','deployment','evidence','supervision'],
    validated: true,
    quality: 1,
    created_at: 1797919717292,
  }),
  Object.freeze({
    id: 'codex-max2-verification-apres-enregistrement-20261222',
    source: 'codex',
    domain: 'autonomy',
    task: 'Tester une extension de la feuille de route avant et après son enregistrement.',
    input: 'Le test produit par la mission réussit seul. La suite intégrée suppose encore que le contrôle est absent ou remplace la preuve initiale.',
    before: 'Exécuter uniquement la proposition isolée et rejouer le premier ajout sur un registre déjà modifié.',
    after: 'Reconstituer en mémoire le cas initial. Vérifier séparément le registre installé, le refus du doublon et le cumul des preuves du diagnostic et du parent. Tester sans preuve puis avec les reçus complets.',
    rationale: 'La réussite du diagnostic ne certifie ni les actions du poste ni les capacités du parent. Leurs preuves restent nécessaires après installation.',
    tests: ['tests/max2-registered-proof.test.mjs','tests/roadmap-runtime-recertification.test.mjs','tests/gen2/max2-reviewed-boundaries.test.mjs'],
    tags: ['max2','roadmap','receipts','regression'],
    validated: true,
    quality: 1,
    created_at: 1797915690800
  }),
  Object.freeze({
    id: 'codex-max2-parametres-du-plan-revu-20261222',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre deux plans locaux invalides sans dépendre d’un changement de version.',
    input: 'Les commandes ont réussi mais les deux réponses échouent aux contrôles. Un chemin est erroné et un détail manque.',
    before: 'Attendre une autre version et demander aux modèles de recopier les paramètres imposés par la mission.',
    after: 'Vérifier séparément les deux reçus et garder toute réponse valable. Après deux rejets, archiver les preuves sous contrôle du mandat et demander une nouvelle revue. Fixer le chemin inspecté dans le contrat et exiger du modèle les six détails complets dans une seule réponse.',
    rationale: 'Séparer les paramètres vérifiés des choix à produire évite les erreurs de copie. Une réponse incertaine, un retrait du mandat ou une modification concurrente doit empêcher la reprise.',
    tests: ['tests/helpers/max2-code-rejection.mjs','tests/max2-local-plan-json.test.mjs','tests/active-mission-diagnostics.test.mjs'],
    tags: ['max2','planning','receipts','teacher'],
    validated: true,
    quality: 1,
    created_at: 1797914521278
  }),
  Object.freeze({
    id: 'codex-max2-controle-d1-par-etape-20261222',
    source: 'codex',
    domain: 'autonomy',
    task: 'Réduire les allers-retours D1 quand la génération locale dépasse la durée du cycle.',
    input: 'Après les deux plans, le cycle expire pendant la préparation du code et les cycles suivants rencontrent un verrou occupé.',
    before: 'Relire séparément le verrou, la maintenance, le mandat et la mission dans chaque contrôle imbriqué, puis parcourir plusieurs fois un plan terminé.',
    after: 'Mesurer les requêtes par cycle. Lire les données liées dans une seule requête à chaque contrôle. Vérifier les deux reçus du plan terminé en observation et tester un arrêt entre deux lectures.',
    rationale: 'Une lecture fraîche et cohérente limite les délais tout en détectant le retrait du mandat. Un cache partagé entre étapes risquerait de masquer un arrêt.',
    tests: ['tests/gen2/max2-local-step.test.mjs','tests/helpers/max2-code-rejection.mjs','tests/max2-cutover-readonly-evidence.test.mjs'],
    tags: ['max2','d1','latency','heartbeat'],
    validated: true,
    quality: 1,
    created_at: 1797910073293
  }),
  Object.freeze({
    id: 'codex-max2-interruption-du-codeur-20261222',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre une génération de code interrompue après deux réponses de planification.',
    input: 'Le dernier calcul est terminal. La demande a pu être annulée ou expirer avant prise. Après prise, le délai ou la charge du PC peuvent interrompre la génération.',
    before: 'Limiter la reprise des incidents de calcul aux nœuds de planification et laisser une génération sans sortie occuper la file.',
    after: 'Vérifier la phase exacte, la commande, ses horaires et sa sortie vide. Rapprocher les quatre reçus, la mission et le mandat dans la transaction qui conserve la preuve. Solliciter une nouvelle revue, avec une réponse plus courte pour les recettes. Laisser toute réponse partielle ou incertaine intacte.',
    rationale: 'Un délai local écoulé ne prouve ni la fin du calcul ni son absence. Une nouvelle revue garde les échecs précédents dans le budget et empêche de rejouer une commande ambiguë.',
    tests: ['tests/helpers/max2-code-interruption.mjs','tests/helpers/max2-code-rejection.mjs','tests/full-interface-max2-feedback.test.mjs'],
    tags: ['max2','local','generation','receipts'],
    validated: true,
    quality: 1,
    created_at: 1797909225847
  }),
  Object.freeze({
    id: 'codex-max2-second-passage-code-local-20261222',
    source: 'codex',
    domain: 'autonomy',
    task: 'Libérer la file quand le plan aboutit mais que le code échoue à plusieurs reprises.',
    input: 'La même mission reprend sa planification après chaque génération inutilisable. Les autres objectifs attendent.',
    before: 'Relancer immédiatement la revue à chaque échec jusqu’à épuiser les essais de code sur la seule mission active.',
    after: 'Après une première reprise, vérifier le reçu terminal et l’archive précédente dans la transaction qui libère la place. Conserver la mission ouverte. Au second passage, demander une nouvelle revue et une réponse plus courte sans modifier les anciens reçus ni réinitialiser les essais.',
    rationale: 'Une nouvelle génération demande une revue distincte. Un report libère la file sans prouver une livraison. Un arrêt concurrent ou une modification de preuve doit annuler le report.',
    tests: ['tests/helpers/max2-code-rejection.mjs','tests/max2-registered-proof.test.mjs','tests/full-interface-max2-feedback.test.mjs'],
    tags: ['max2','local','queue','receipts'],
    validated: true,
    quality: 1,
    created_at: 1797904917241
  }),
  Object.freeze({
    id: 'codex-max2-refus-structurel-sortie-locale-20261222',
    source: 'codex',
    domain: 'autonomy',
    task: 'Séparer la fin du calcul local, la validité du code produit et la réussite des tests.',
    input: 'Le modèle a terminé normalement et le validateur de la recette a refusé la structure de sa réponse.',
    before: 'Une commande réussie conservait une proposition inutilisable sans nouvelle revue.',
    after: 'Reproduire le refus avec le même analyseur sur la réponse dont la provenance a été vérifiée. Sous verrou, archiver le refus et demander une nouvelle revue qui réduit la tâche à une condition et aux données du test. Garder les contrôles du paquet et les tests indépendants.',
    rationale: 'Un refus reproductible du format peut guider une correction. Une réponse complète et valable ou une provenance incertaine ne justifie aucune relance.',
    tests: ['tests/helpers/max2-code-rejection.mjs','tests/max2-registered-proof.test.mjs'],
    tags: ['max2','local','validation','receipts'],
    validated: true,
    quality: 1,
    created_at: 1797897625802
  }),
  Object.freeze({
    id: 'codex-max2-code-incomplet-et-test-compact-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre une génération de code interrompue sans répéter la commande ni réutiliser son autorisation.',
    input: 'Le calcul local du code a échoué avec une sortie vide après deux résultats de planification valides.',
    before: 'Le reçu terminal restait attaché au codeur et chaque cycle répétait le même diagnostic.',
    after: 'Vérifier ensemble la décision de livraison, la revue, les deux calculs et la sortie vide. Archiver les preuves et demander une nouvelle revue sous verrou. Pour les recettes, réserver les jetons du codeur à la fonction et aux données du test. Construire les assertions positive et négative puis appliquer les validateurs habituels.',
    rationale: 'Une réponse partielle doit rester en observation. La génération du cadre de test réduit le volume demandé au modèle sans transformer son résultat en preuve de réussite.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/max2-registered-proof.test.mjs'],
    tags: ['max2','local','implementation','receipts'],
    validated: true,
    quality: 1,
    created_at: 1797892980000
  }),
  Object.freeze({
    id: 'codex-max2-cycle-reel-priorite-et-livraison-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Tester le cycle complet de livraison locale, y compris les transitions de version et la reprise après échec.',
    input: 'La préparation de la publication et sa clôture appelaient la même pause. Le cycle pouvait prendre un incident avant un objectif disponible.',
    before: 'Une reprise prématurée interrompait une nouvelle mission. Le contrôle général des réparations interceptait aussi les tests échoués avant leur analyse.',
    after: 'Conserver la pause technique durant les preuves, reprendre après leur clôture et servir la feuille de route en premier. Rattacher un échec de test attesté à sa livraison pour consulter le Council local puis reprendre la revue.',
    rationale: 'Un test du cycle entier vérifie que les décisions des composants restent applicables ensemble et que la pause du propriétaire prévaut.',
    tests: ['tests/max2-continuity.test.mjs','tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','local','roadmap','delivery'],
    validated: true,
    quality: 1,
    created_at: 1797887400000
  }),
  Object.freeze({
    id: 'codex-max2-fin-calcul-local-apres-prise-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer une échéance signalée par le poste après prise en charge d’une attente sans résultat connu.',
    input: 'Le moteur confirme un échec terminal de calcul du plan. Le reçu permet de vérifier la chronologie et les données renvoyées.',
    before: 'Le cycle attendait indéfiniment malgré une réponse d’échec définitive sans contenu.',
    after: 'Vérifier la fin après échéance, la prise en charge antérieure et la sortie vide du calcul idempotent. Sur la même version, conserver le premier résultat et reprendre seulement le calcul manquant sous un nouvel identifiant après mesure du poste. Après changement de version, conserver les reçus et demander une nouvelle revue.',
    rationale: 'Une commande en cours ou une réponse partielle doit rester en observation. Le signal de fin du moteur et le reçu concordant permettent de distinguer le calcul interrompu.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','local','planning','receipts'],
    validated: true,
    quality: 1,
    created_at: 1797884750000
  }),
  Object.freeze({
    id: 'codex-max2-predeploy-mandat-local-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Préserver la décision de livraison locale pendant une sauvegarde de déploiement.',
    input: 'Le propriétaire a signé une décision continue. Le contrôle contient encore une intention ou une revue liée à la version active.',
    before: 'La sauvegarde conservait une autorisation de commande dans un état en pause. Le lecteur de la nouvelle version y voyait une révocation.',
    after: 'Vérifier la décision, la politique locale et la liaison avec la version avant de mettre en pause. Retirer les autorisations de commande périmées lors de la même écriture conditionnelle. Attendre la validation de la nouvelle version avant de reprendre.',
    rationale: 'Seule la décision du propriétaire reste applicable entre deux versions. Un arrêt concurrent doit toujours prévaloir.',
    tests: ['tests/max2-continuity.test.mjs','tests/release-max-recovery.test.mjs','tests/predeploy-backup-binder.test.mjs'],
    tags: ['max2','local','release','continuity'],
    validated: true,
    quality: 1,
    created_at: 1797883950000
  }),
  Object.freeze({
    id: 'codex-max2-expiration-plan-sans-prise-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre un calcul de plan expiré avant sa prise en charge par le poste local.',
    input: 'Une première réponse existe. La demande suivante porte une échéance et un reçu terminal.',
    before: 'La file conserve la deuxième commande expirée et les cycles suivants restent bloqués.',
    after: 'Vérifier le plan signé, la chronologie, la fin après échéance, le motif exact et l’absence de prise en charge et de résultat. Conserver la réponse précédente. À version constante, lier un nouvel identifiant sous le mandat et le verrou courants après temporisation. Si la version change, archiver la paire vérifiée et demander une nouvelle revue.',
    rationale: 'Un délai seul ne prouve rien. Une prise en charge tardive, un résultat partiel ou un arrêt doivent empêcher une autre exécution.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','local','planning','receipts'],
    validated: true,
    quality: 1,
    created_at: 1797881340000
  }),
  Object.freeze({
    id: 'codex-max2-validation-puis-conseil-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer validation, échec de test et résultat inconnu pour un paquet local.',
    input: 'La préparation locale est terminée. Le pont rapporte le résultat de la validation.',
    before: 'Redemander une revue après un succès ou interrompre toute la file pour un seul test en échec.',
    after: 'Vérifier le mandat signé, le reçu du pont et le SHA. En cas de succès, vérifier la CI de cette candidate. Après un test exécuté en échec sans application, solliciter deux modèles locaux, archiver les preuves et reprendre la même mission avec Teacher. Maintenir les commandes incertaines en observation.',
    rationale: 'Une absence de reçu ne prouve aucun échec. La correction doit repasser la validation et rester révocable.',
    tests: ['tests/core-supervision.test.mjs','tests/gen2/max2-local-teacher-review.test.mjs','tests/max2-continuity.test.mjs'],
    tags: ['max2','local','council','validation'],
    validated: true,
    quality: 1,
    created_at: 1797879060000
  }),
  Object.freeze({
    id: 'codex-max2-reprise-plan-cpu-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre une étape de planification interrompue par la limite du processeur.',
    input: 'Le PC a terminé une première réponse puis a interrompu le second calcul sans résultat.',
    before: 'Bloquer la mission entière ou répéter les deux calculs.',
    after: 'Vérifier la commande, la cause CPU, la prise en charge et la fin sans réponse. Garder la première réponse. Après un délai progressif et une nouvelle mesure, vérifier la mission et le mandat. Archiver le reçu et réserver un nouvel identifiant pour le seul calcul interrompu dans une écriture conditionnelle.',
    rationale: 'Si le reçu change, si le propriétaire arrête ou si une réponse partielle existe, le calcul ne doit pas être renvoyé. Un changement de version exige une nouvelle revue.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/helpers/max2-plan-cpu.mjs','tests/helpers/max2-planning-pairs.mjs'],
    tags: ['max2','local','planning','receipts'],
    validated: true,
    quality: 1,
    created_at: 1797877620000
  }),
  Object.freeze({
    id: 'codex-max2-plan-local-paire-revue-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer un calcul réussi sur le PC de la qualité du plan remis au codeur.',
    input: 'Les deux commandes ont réussi, mais le plan reste inexploitable.',
    before: 'Redemander au modèle le chemin déjà examiné et des contrôles externes sans rapport avec une modification locale.',
    after: 'Lier le format à une revue de la paire source et test. Si le contrat exige une modification sans vérification externe, demander une décision et six éléments à chaque modèle. Relire la réponse brute séparément à la préparation et à la vérification du paquet. Relire le même objectif lors de la prise de commande et de la validation du reçu. Pour vérifier un import volumineux, utiliser la lecture bornée à une ligne sur la révision approuvée.',
    rationale: 'Deux réponses incomplètes ne forment pas une preuve. Les reçus existants doivent rester vérifiables avec leur format initial.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/max2-approved-path-existence.test.mjs','tests/max2-roadmap-plan.test.mjs','tests/gen2/max2-focused-planning.test.mjs'],
    tags: ['max2','local','planning','receipts'],
    validated: true,
    quality: 1,
    created_at: 1797872700000
  }),
  Object.freeze({
    id: 'codex-max2-continuite-decision-et-recus-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre une file locale après une livraison ou une fin de mission sans exécuter deux fois une commande.',
    input: 'La préférence du propriétaire reste active alors que la fenêtre de calcul ou la version de travail a changé.',
    before: 'Confondre la durée de la décision, celle de la revue technique et celle des reçus de la mission précédente.',
    after: 'Conserver séparément le choix du propriétaire et la génération de la revue. Vérifier la révision active, le poste et les modèles. Renouveler la même mission par écriture conditionnelle, puis libérer son créneau après son état terminal sans transmettre ses reçus à la suivante. Vérifier encore le contrôle après une opération asynchrone.',
    rationale: 'Un arrêt simultané doit gagner. Une autorisation de planifier ne prouve ni la préparation du code ni sa livraison.',
    tests: ['tests/max2-continuity.test.mjs','tests/gen2/max2-one-click.test.mjs','tests/helpers/max2-candidate-renewal.mjs'],
    tags: ['max2','local','continuity','receipts'],
    validated: true,
    quality: 1,
    created_at: 1797868683922
  }),
  Object.freeze({
    id: 'codex-max2-report-atomique-apres-echec-repete-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Libérer la file après plusieurs échecs locaux vérifiés sans autoriser de rejeu.',
    input: 'Un incident prioritaire conserve sa place après une paire rejetée et un plan interrompu. Une nouvelle interruption bloque les autres missions.',
    before: 'Relire la mission et le dernier reçu alors que le registre, son instantané et les commandes antérieures peuvent encore changer.',
    after: 'Après changement de version et de mandat, vérifier toute la chaîne de reçus et la génération du registre dans la même écriture conditionnelle. Regrouper les paramètres des longues chaînes pour rester sous la limite D1. Reporter au second passage sans compter de livraison.',
    rationale: 'Le changement de file exige une preuve stable de chaque échec. La mission suivante doit obtenir sa propre revue sans réutiliser celle du travail reporté.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/full-interface-max2-feedback.test.mjs'],
    tags: ['max2','d1','queue','receipts'],
    validated: false,
    quality: 1,
    created_at: 1797856902611
  }),
  Object.freeze({
    id: 'codex-max2-cible-code-et-test-incident-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Trouver le contrôle responsable et un test relatif au même incident dans une fenêtre de contexte réduite.',
    input: 'La lecture du journal et le comptage des reçus dominaient la condition qui produit le code exact de l’échec.',
    before: 'Sélectionner principalement par mots communs entre le rapport, le code et les assertions.',
    after: 'Chercher la chaîne exacte dans les instructions et les assertions des fichiers autorisés. Privilégier la paire correspondante qui respecte le budget. Tester aussi les commentaires et les noms voisins.',
    rationale: 'Deux extraits bien délimités et vérifiés peuvent encore concerner une autre cause. Le signal précis du registre sert au classement sans ouvrir de chemin supplémentaire.',
    tests: ['tests/gen2/max2-structural-focus.test.mjs','tests/gen2/max2-local-step.test.mjs'],
    tags: ['max2','incident','focus','regression'],
    validated: false,
    quality: 1,
    created_at: 1797855287607
  }),
  Object.freeze({
    id: 'codex-max2-paire-refusee-plan-interrompu-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre une correction après deux plans refusés puis une réponse locale incomplète.',
    input: 'Le reçu de Teacher existe. Une seconde revue a produit une seule commande terminée en échec, après une paire sans plan exploitable.',
    before: 'Redemander un reçu de Teacher existant ou garder une erreur terminale sans distinguer le résultat incomplet.',
    after: 'Vérifier deux avis, trois commandes et le registre de correction sous un nouveau mandat et une nouvelle version. Archiver les preuves ensemble et faire réinspecter la mission sans rejouer la commande.',
    rationale: 'La preuve terminale permet de distinguer cet échec des résultats incertains. Si une preuve change ou que le propriétaire arrête la boucle, la reprise doit échouer sans mutation.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/helpers/max2-core-teacher-recovery.mjs','tests/gen2/max2-activity.test.mjs','tests/autonomy-ui-control.test.mjs'],
    tags: ['max2','teacher','planning','regression'],
    validated: false,
    quality: 1,
    created_at: 1797854009030
  }),
  Object.freeze({
    id: 'codex-max2-prevenir-copie-au-premier-plan-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Prévenir les réponses recopiées dès la première planification locale de correction.',
    input: 'Les deux modèles ont répondu avec succès au transport texte. Chacun a reproduit une valeur donnée en exemple.',
    before: 'Attendre deux réponses inutilisables pour retirer les valeurs du formulaire.',
    after: 'Présenter les clés sans contenu à copier dès la première revue. Refuser les clés répétées comme réponse. Lier cette consigne à un nouveau format et vérifier les empreintes antérieures sur des cas fixes.',
    rationale: 'La prévention s’applique aux nouvelles missions. Un changement de consigne rétroactif empêcherait la vérification des preuves déjà enregistrées.',
    tests: ['tests/gen2/max2-incident-learning.test.mjs','tests/gen2/max2-local-teacher-review.test.mjs','tests/active-mission-diagnostics.test.mjs'],
    tags: ['max2','teacher','planning','regression'],
    validated: false,
    quality: 1,
    created_at: 1797851862273
  }),
  Object.freeze({
    id: 'codex-max2-rotation-journal-et-preuves-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Préserver chaque reçu et les contrôles de publication pendant des changements de version répétés.',
    input: 'La neuvième revue est bloquée après huit versions. Une preuve de sauvegarde peut recevoir plusieurs refus temporaires avant que le serveur se stabilise.',
    before: 'Épuiser le journal actif avant le premier plan et répéter une sauvegarde sans distinguer le refus de la perte de réponse.',
    after: 'Ranger le reçu vérifié avec la revue périmée par écriture atomique. Attendre la propagation après un refus explicite et arrêter les envois si le transport est incertain. Vérifier les paquets préparés contre le nouveau code.',
    rationale: 'Séparer la capacité du journal actif de la conservation des preuves et distinguer un refus explicite d’une exécution au résultat inconnu.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/helpers/max2-core-teacher-recovery.mjs','tests/max2-release-backup-propagation.test.mjs','tests/finalize-paused-release-rollback.test.mjs','tests/prepared-mission-packages.test.mjs'],
    tags: ['max2','teacher','receipt','release'],
    validated: false,
    quality: 1,
    created_at: 1797850397406
  }),
  Object.freeze({
    id: 'codex-max2-avant-mandat-recu-actif-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Gérer le déplacement de la branche après la revue de Teacher et avant le premier plan.',
    input: 'Une livraison peut devancer le serveur pendant que la mission attend de la mémoire. Plusieurs reçus sont conservés pour une même mission.',
    before: 'Consommer le mandat sur une version dépassée puis compter un blocage à chaque cycle. Lire le premier reçu dans le diagnostic.',
    after: 'Vérifier la branche avant de consommer le mandat et comparer la ligne de contrôle intégrale à l’écriture. Distinguer une version en attente et un accès impossible. Reprendre après concordance ou demander une nouvelle revue sous la nouvelle autorisation. Rapprocher uniquement le reçu de la demande active.',
    rationale: 'Un reçu historique ne valide pas la nouvelle version. Une indisponibilité du dépôt ne prouve aucun changement. Une commande incertaine garde ses contrôles propres.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/gen2/max2-activity.test.mjs','tests/active-mission-diagnostics.test.mjs','tests/helpers/max2-core-teacher-recovery.mjs'],
    tags: ['max2','core','teacher','candidate','receipt'],
    validated: false,
    quality: 1,
    created_at: 1797849219022
  }),
  Object.freeze({
    id: 'codex-max2-core-reprise-charge-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Éviter une revue inutilisable pendant une livraison et reprendre après trois interruptions vérifiées.',
    input: 'La candidate peut devancer le Worker. Une mission de correction CORE peut aussi épuiser ses tentatives à cause de la charge CPU.',
    before: 'Consommer une revue locale sur une version non couverte ou immobiliser une correction malgré trois échecs terminaux connus.',
    after: 'Rapprocher tout reçu existant en premier. Sous mandat de préparation de code, attendre la concordance des versions avant le premier envoi. Après trois échecs dont un arrêt CPU, vérifier les trois commandes, laisser deux minutes de repos et exiger une mesure récente avant une seule nouvelle inspection plus courte.',
    rationale: 'Séparer la disponibilité du PC, la version autorisée et la preuve d’exécution. Une attente ne valide aucune étape et la réinspection conserve le registre des tentatives.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/gen2/max2-activity.test.mjs','tests/helpers/max2-core-teacher-recovery.mjs'],
    tags: ['max2','core','teacher','cpu','candidate'],
    validated: false,
    quality: 1,
    created_at: 1797847506850
  }),
  Object.freeze({
    id: 'codex-max2-cpu-enveloppe-vide-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Rapprocher un arrêt CPU de Teacher après une mise à jour.',
    input: 'Le moteur Windows interrompt la seule étape avant de publier une sortie. Sa réponse contient un tableau outputs vide.',
    before: 'Attendre indéfiniment une issue inconnue faute de reconnaître la forme exacte du reçu transmis par le poste.',
    after: 'Vérifier ensemble la commande échouée, le code CPU, le tableau vide canonique, les horodatages, la session et le plan. Revalider ces octets et le mandat à l’écriture. Décompter la tentative et respecter le délai ou demander une inspection sur la nouvelle révision.',
    rationale: 'Un résultat vide seul ne prouve rien. Une commande exécutée ne devient jamais une réservation inutilisée. Conserver les réponses ambiguës sans les rejouer.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','teacher','cpu','receipts'],
    validated: false,
    quality: 1,
    created_at: 1797846117425
  }),
  Object.freeze({
    id: 'codex-max2-preuve-integree-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Qualifier séparément un moteur MAX2 intégré à un hôte.',
    input: 'Le moteur autonome et la variante intégrée portent la même version. Les chemins de configuration et du journal diffèrent.',
    before: 'Se fier à la version annoncée par le bureau ou au manifeste du moteur autonome.',
    after: 'Identifier le parent et les octets chargés. Reproduire les seuls écarts de chemins. Vérifier la réversibilité, le manifeste propre à la variante et les entrées de contrôle avant et après analyse.',
    rationale: 'Une preuve de préparation ne vaut ni accord de signature ni levée du gel de publication. Conserver le journal de l’hôte évite les rejeux incertains.',
    tests: ['tests/windows/test_integrated_max2.py'],
    tags: ['max2','windows','provenance','receipts'],
    validated: false,
    quality: 1,
    created_at: 1797842580000
  }),
  Object.freeze({
    id: 'codex-max2-reprise-format-taille-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre une revue de plan après deux refus de contenu différents.',
    input: 'Le premier plan dépasse la taille autorisée. Le second ne porte pas les neuf champs requis.',
    before: 'Conserver seulement la première cause et redemander les clés séparément du texte à produire.',
    after: 'Présenter les deux causes. Lier une nouvelle consigne à la prochaine revue. Montrer les neuf clés en marquant les six détails par un type invalide qui doit être remplacé par le modèle.',
    rationale: 'Un gabarit recopié doit rester invalide. Les deux reçus antérieurs ne permettent ni de combiner les textes ni de renouveler un mandat.',
    tests: ['tests/autonomy-implementation-planner.test.mjs','tests/max2-local-plan-json.test.mjs','tests/core-supervision.test.mjs'],
    tags: ['max2','local-only','planning','receipts'],
    validated: false,
    quality: 1,
    created_at: 1797840270000
  }),
  Object.freeze({
    id: 'codex-max2-chat-readable-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Garder les sources des missions de réparation lisibles intégralement par MAX2.',
    input: 'Le fichier principal du chat et les nouveaux tests de Teacher pouvaient dépasser la limite de lecture complète du dépôt.',
    before: 'Vérifier que le fichier existe ou qu’une recherche retrouve une ligne.',
    after: 'Rejouer les chemins du registre des incidents avec les vrais octets des fichiers et le lecteur de production. Extraire les responsabilités indépendantes. Comparer les déclarations, les exports publics et les scénarios fonctionnels.',
    rationale: 'Une plage consultable ne prouve pas la disponibilité de la source entière. Le test doit détecter une croissance excessive sans contourner la limite de lecture.',
    tests: ['tests/max2-chat-source-contract.test.mjs','tests/chat-photo-visibility-truth.test.mjs'],
    tags: ['max2','chat','github','inspection'],
    validated: false,
    quality: 1,
    created_at: 1797839055000
  }),
  Object.freeze({
    id: 'codex-max2-consigne-verdict-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Récupérer une revue locale après une réponse complète dont le verdict est invalide.',
    input: 'Une commande réussie peut rendre une décision impossible à interpréter. À température nulle, répéter la consigne peut reproduire la même erreur.',
    before: 'Relancer la même instruction avec une autre identité de commande et annoncer une reprise générique.',
    after: 'Conserver la réponse rejetée hors de la consigne. Enregistrer un choix de format borné dans le reçu archivé, conserver le dossier et le budget de la revue. Reconstituer les octets à la prise en charge puis à la vérification.',
    rationale: 'La correction du format ne dicte aucun verdict. Une réponse négative conserve sa portée et une ancienne archive reste vérifiable avec son instruction originale.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/active-mission-diagnostics.test.mjs'],
    tags: ['max2','teacher','local-only','receipts'],
    validated: false,
    quality: 1,
    created_at: 1797838366507
  }),
  Object.freeze({
    id: 'codex-max2-perimetre-stress-20261221',
    source: 'codex',
    domain: 'diagnostics',
    task: 'Étendre un test de charge aux diagnostics de CORE sans lui donner de droits supplémentaires.',
    input: 'Un identifiant autorisé peut changer de fournisseur ou de contrat. La présence d’une base impose aussi une identité de déploiement pour la boucle d’évolution.',
    before: 'Se fier au nom du contrôle et au retour sans exception.',
    after: 'Vérifier le fournisseur, la version, les permissions et l’entrée immuable avant exécution. Exiger un reçu explicite. Reprendre le test avec et sans révision en contrôlant séparément la vérité de la feuille de route.',
    rationale: 'Un contrôle en mémoire est un sous-ensemble des tests exécutés. Son succès ne prouve aucune livraison, son échec doit rester visible après reprise.',
    tests: ['tests/capability-registry-exhaustive-audit.test.mjs','tests/gen2/offline-capability-stress.test.mjs'],
    tags: ['max2','stress','local-only','diagnostics'],
    validated: false,
    quality: 1,
    created_at: 1797836799202
  }),
  Object.freeze({
    id: 'codex-max2-cause-et-message-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Expliquer le refus de deux plans sans contredire le panneau de diagnostic.',
    input: 'Les commandes ont abouti, avec un format incorrect et un champ vide. Le chat déclarait un échec de commande.',
    before: 'Assimiler toute consigne de réparation à une panne de transport.',
    after: 'Conserver le code reconnu, relire la décision correspondante et séparer le résumé affiché de la consigne de vérification.',
    rationale: 'Le transport réussi et le résultat inutilisable demandent des corrections différentes. Une nouvelle observation du même incident ne doit pas provoquer un nouvel envoi.',
    tests: ['tests/core-supervision.test.mjs'],
    tags: ['max2','chat','diagnostic'],
    validated: false,
    quality: 1,
    created_at: 1797835627000
  }),
  Object.freeze({
    id: 'codex-max2-preuve-cout-en-isolation-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Contrôler la politique de coût sans exposer de moteur distant au diagnostic local.',
    input: 'La vérification du garde-fou exigeait la présence du moteur que le planificateur isolait. La découverte des outils multimédias lisait aussi cette liaison.',
    before: 'Construire un fournisseur pour vérifier le droit de le solliciter.',
    after: 'Relire la preuve publiée à chaque vérification, valider sa fraîcheur et son identité contre les modèles actifs, puis vérifier les sept refus du garde-fou. Respecter le mode local dès la découverte et avant chaque appel.',
    rationale: 'La décision du garde-fou peut être testée sans inférence. Un résultat positif ne démontre ni disponibilité du fournisseur ni droit de l’appeler en mode local.',
    tests: ['tests/roadmap-recertification-mel-aug-02.test.mjs','tests/workers-ai-media-capabilities.test.mjs'],
    tags: ['max2','augmentio','governor','local-only'],
    validated: false,
    quality: 1,
    created_at: 1797835212252
  }),
  Object.freeze({
    id: 'codex-max2-preuve-cible-et-refus-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre une recette après deux réponses locales inutilisables.',
    input: 'Les commandes ont abouti. Une réponse ne respecte pas le format et une autre laisse un champ vide. La revue précédente portait sur des fichiers généraux.',
    before: 'Redemander le même formulaire sans relire la cible ni distinguer les motifs de refus.',
    after: 'Rapprocher les deux reçus de leurs commandes. Sous un nouveau mandat sur la version suivante, conserver la place une fois et faire relire le fichier cible. Transmettre uniquement les catégories de défauts et exiger un plan complet.',
    rationale: 'Une lecture générale permet de constater une erreur de forme. Elle ne prouve rien sur le fichier à modifier. Un reçu incertain interdit toute répétition.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/helpers/max2-proof-recovery.mjs','tests/max2-local-plan-json.test.mjs'],
    tags: ['max2','teacher','proof','recovery'],
    validated: false,
    quality: 1,
    created_at: 1797834323948
  }),
  Object.freeze({
    id: 'codex-max2-perimetre-file-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Sélectionner un contrôle isolé quand plusieurs postes partagent une base de commandes.',
    input: 'Une commande prise en charge sur un autre poste enregistré bloque un contrôle en mémoire, alors que le poste autorisé est libre.',
    before: 'Confondre la file de chaque poste avec les reçus de coordination communs.',
    after: 'Déduire le poste du mandat vérifié, conserver les blocages communs et contrôler à nouveau les inscriptions et la fraîcheur de la file dans l’écriture. Conserver toute commande incertaine.',
    rationale: 'Le périmètre du contrôle dépend de la ressource. Un test en mémoire ne donne aucune autorisation de libérer une commande ni de solliciter un poste.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/helpers/max2-teacher-proof-turn.mjs'],
    tags: ['max2','teacher','queue','devices'],
    validated: false,
    quality: 1,
    created_at: 1797829803666
  }),
  Object.freeze({
    id: 'codex-max2-lecture-et-ecriture-json-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Transférer un créneau entre deux étapes quand plusieurs services écrivent les missions.',
    input: 'Un service stocke du JSON indenté ou échappé. Le suivant reconstruit un texte compact avant de comparer la ligne.',
    before: 'Une mission inchangée peut bloquer la file. Une comparaison limitée aux objets décodés peut masquer une clé répétée.',
    after: 'Vérifier le contenu sans accepter les clés en double, puis comparer le texte relu dans la même écriture que le mandat, le bail et les états des commandes, y compris la prise en charge avant exécution.',
    rationale: 'La lecture établit le sens et la comparaison atomique protège la révision. Une modification même discrète après lecture impose un nouveau contrôle.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/helpers/max2-teacher-proof-turn.mjs'],
    tags: ['max2','teacher','json','atomicity'],
    validated: false,
    quality: 1,
    created_at: 1797826649701
  }),
  Object.freeze({
    id: 'codex-max2-expiration-concurrente-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Rapprocher après une reprise la preuve d’expiration d’une commande locale de Teacher.',
    input: 'Plusieurs services peuvent clore la même commande avant sa prise en charge. Le premier à écrire détermine le code terminal.',
    before: 'Reconnaître uniquement le code écrit par Teacher et laisser les autres expirations exactes en attente indéfinie.',
    after: 'Vérifier les conditions de chaque écriture terminale, exclure toute annulation et comparer la ligne de commande et le mandat dans la transaction qui archive la tentative. Préserver les plafonds et exiger une nouvelle inspection si la cible a changé.',
    rationale: 'Une preuve lue avant la consultation du dépôt peut avoir changé au moment de modifier la mission.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/helpers/max2-teacher-expiry.mjs'],
    tags: ['max2','teacher','expiry','atomicity'],
    validated: false,
    quality: 1,
    created_at: 1797823418835
  }),
  Object.freeze({
    id: 'codex-ci-observation-livraison-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Contrôler la sécurité et la chronologie de la livraison active depuis CORE.',
    input: 'La lecture de la liste des exécutions réussit. La suite de tests peut concerner un autre commit ou avoir abouti après la livraison.',
    before: 'Assimiler le succès du lecteur GitHub à la validation de la suite et des dépendances de la version utilisée.',
    after: 'Vérifier le dépôt, les branches, les révisions, les tentatives, les étapes et les pièces de la CI. Comparer la fin de la CI au début de la mise en production. Rapprocher le reçu de son propre événement audité. Laisser la preuve ouverte au moindre doute.',
    rationale: 'La capacité de consulter un historique ne démontre ni ce qui a été testé ni dans quel ordre les opérations se sont déroulées.',
    tests: ['tests/core-release-evidence.test.mjs','tests/core-reader-check.test.mjs'],
    tags: ['max2','ci','audit','release'],
    validated: false,
    quality: 1,
    created_at: 1797819762090
  }),
  Object.freeze({
    id: 'codex-max2-preuves-cumulatives-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer le diagnostic ajouté par MAX2 des preuves métier qui existaient déjà.',
    input: 'Un diagnostic supplémentaire a réussi sur la version déployée. Une capacité ou une action du contrat initial reste sans reçu.',
    before: 'Fermer le point parent à partir du diagnostic seul ou relancer ce diagnostic pour tenter de remplir une autre obligation.',
    after: 'Rattacher le reçu à sa mission et à son événement audité sur la version active. Conserver les preuves initiales. Suspendre la répétition du diagnostic réussi et relire les obligations manquantes avant de débloquer les dépendances.',
    rationale: 'Une mesure auxiliaire permet de tester une partie du comportement. Elle ne démontre ni les autres opérations ni une exécution physique.',
    tests: ['tests/max2-registered-proof.test.mjs','tests/roadmap-runtime-recertification.test.mjs'],
    tags: ['max2','roadmap','receipts','local-only'],
    validated: false,
    quality: 1,
    created_at: 1797816985667
  }),
  Object.freeze({
    id: 'codex-max2-preuve-bus-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Produire une vérification logicielle dont les deux cas atteignent réellement la capacité sur le bus.',
    input: 'Le bus exige un acteur même avec zéro permission. Son schéma objet refuse les champs non déclarés.',
    before: 'Compter deux assertions dans le fichier. Confondre AUTH_REQUIRED avec un refus métier ou omettre le champ ok du schéma de sortie.',
    after: 'Déclarer ok comme booléen obligatoire. Utiliser un acteur de test sans permission et la même capacité avec et sans preuve. Contrôler la cause du refus. Exécuter le contrat sur le bus isolé et rapprocher le reçu de son audit et de sa révision.',
    rationale: 'Un refus avant exécution ne teste pas le diagnostic. Un objet sans propriété déclarée peut rejeter toute réponse utile.',
    tests: ['tests/max2-registered-proof.test.mjs','tests/gen2/max2-reviewed-boundaries.test.mjs'],
    tags: ['max2','capabilities','regression','local-only'],
    validated: false,
    quality: 1,
    created_at: 1797815801638
  }),
  Object.freeze({
    id: 'codex-max2-preuve-pendant-attente-20261221',
    source: 'codex',
    domain: 'autonomy',
    task: 'Maintenir une vérification logicielle pendant une attente de profil du PC.',
    input: 'La revue locale attend le profil du poste, sans commande. Le prochain contrôle de la roadmap teste la boucle de correction sur le Worker.',
    before: 'Conserver le créneau pendant toute l’attente du PC ou compter la remise en file comme un progrès.',
    after: 'Vérifier la demande intacte, le mandat, le bail et les reçus au moment de céder la place. Laisser le prochain cycle exécuter le seul contrôle prévu. Relire le reçu et son audit sur la version déployée. Rendre la place à la même demande, y compris si le test échoue.',
    rationale: 'Le test logiciel ne dépend pas du modèle. La réservation et la restitution ne prouvent ni un correctif ni un avis de Teacher.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/roadmap-recertification-mel-evol-03.test.mjs'],
    tags: ['max2','teacher','roadmap','local-only'],
    validated: false,
    quality: 1,
    created_at: 1797814595488
  }),
  Object.freeze({
    id: 'codex-workers-fetch-recepteur-20261220',
    source: 'codex',
    domain: 'workers-network-verification',
    task: 'Faire fonctionner un lecteur Web doté d’un client HTTP injectable dans le Worker.',
    input: 'Le client par défaut est la fonction fetch native. Une classe la garde dans une propriété et les tests Node lui substituent une fonction ordinaire.',
    before: 'Appeler la fonction native comme une méthode du connecteur ou la lier au connecteur avec bind. Le lecteur Web et WordPress échouent dans workerd.',
    after: 'Transmettre la fonction au transport et l’invoquer directement. Vérifier le client natif sous workerd en remplaçant seulement le service de sortie. Contrôler les réponses utiles et les redirections refusées.',
    rationale: 'Le receveur implicite d’un appel de méthode change le contexte des fonctions natives. Un bouchon HTTP ordinaire laisse passer ce défaut.',
    tests: ['tests/mel-connector-transport-workerd.test.mjs','tests/wordpress-public-connector.test.mjs'],
    tags: ['workers','transport','connecteurs','web'],
    validated: false,
    quality: 1,
    created_at: 1797807593817
  }),
  Object.freeze({
    id: 'codex-max2-admission-et-diagnostic-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Expliquer dans le chat un blocage de calcul local après une bascule de profil ou une pause.',
    input: 'Le propriétaire cite un reçu ou un profil. La dernière observation du PC peut différer du dernier cycle de la mission.',
    before: 'Perdre la mesure en ne transmettant que la disponibilité du poste, ou déduire le blocage actuel du code cité.',
    after: 'Conserver uniquement les valeurs contrôlées de la décision locale. Rapprocher séparément la mission et son cycle. Écarter les mesures périmées, respecter la pause et ne lancer aucune commande pour répondre.',
    rationale: 'Un profil compatible ne prouve aucune exécution. Le poste peut changer entre une alerte et la question du propriétaire.',
    tests: ['tests/core-supervision.test.mjs','tests/gen2/max2-activity.test.mjs'],
    tags: ['max2','admission','diagnostic','chat'],
    validated: false,
    quality: 1,
    created_at: 1797805680838
  }),
  Object.freeze({
    id: 'codex-max2-pause-et-chronologie-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Afficher une décision du propriétaire même si aucun cycle supplémentaire ne se produit.',
    input: 'Les réponses du contrôle, de la liste de travaux et du dernier cycle peuvent arriver dans un ordre différent.',
    before: 'Attendre un nouveau cycle pour remplacer un ancien blocage et conserver le même diagnostic après une annulation.',
    after: 'Suivre séparément la révision du contrôle, la date d’annulation et celle du cycle. Afficher la pause confirmée en priorité, écarter les lectures périmées et conserver les compteurs historiques.',
    rationale: 'La suspension peut précisément empêcher le prochain cycle. Un compteur historique ne décrit pas une mission active.',
    tests: ['tests/full-interface-max2-feedback.test.mjs','tests/gen2/max2-activity.test.mjs','tests/professor-activity-panel.test.mjs'],
    tags: ['max2','activity','owner-stop','ordering'],
    validated: false,
    quality: 1,
    created_at: 1797803121881
  }),
  Object.freeze({
    id: 'codex-max2-profile-commande-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer le budget du modèle de la limite de charge totale du poste.',
    input: 'Le propriétaire change son profil entre la préparation, la prise en charge et le retour du modèle.',
    before: 'Une vérification limitée au profil initial refuse des modes légitimes et peut laisser passer un changement tardif.',
    after: 'Vérifier la version et le contrat du moteur. Lier le réglage exact au plan, le relire avant la prise en charge et pendant le calcul. Vérifier les reçus historiques avec leurs propres empreintes sans rejouer la commande.',
    rationale: 'Un réglage de ressources modifie les calculs futurs. Il ne rend pas une ancienne commande réutilisable et ne change pas la preuve de son résultat.',
    tests: ['tests/gen2/companion-compute-claim-safety.test.mjs','tests/gen2/max2-local-step.test.mjs','tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','local-only','profiles','receipts'],
    validated: false,
    quality: 1,
    created_at: 1797801848719
  }),
  Object.freeze({
    id: 'codex-max2-expiration-non-reclamee-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer une expiration en file d’une exécution au résultat inconnu.',
    input: 'La commande du premier calcul se termine à son échéance et ne porte aucune date de prise en charge.',
    before: 'La durée seule ou une date manquante ne permet pas de déduire ce que le poste a exécuté.',
    after: 'Vérifier le refus terminal réservé à la file en attente, le délai signé, le plan, son historique et l’absence de résultat. Conserver la commande. Après rotation du mandat et de la version, demander une nouvelle revue sans rejouer la commande.',
    rationale: 'Une preuve d’expiration sert à archiver une décision périmée. Elle ne permet jamais de publier ou de relancer directement une commande.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/max2-cutover-readonly-evidence.test.mjs'],
    tags: ['max2','receipts','local-only','expiry'],
    validated: false,
    quality: 1,
    created_at: 1797795190625
  }),
  Object.freeze({
    id: 'codex-max2-heartbeat-lecture-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Contrôler le signal de vie d’un poste pendant une inférence locale.',
    input: 'Le poste actualise son signal entre le début du contrôle et la lecture de ses métadonnées.',
    before: 'Comparer le signal à l’heure de démarrage de la requête peut faire refuser un poste actif.',
    after: 'Lire les métadonnées et leur heure de lecture dans la même requête SQL. Vérifier de nouveau la fraîcheur au moment de la décision, avec le même poste, le même mandat et le même reçu.',
    rationale: 'La lecture peut être plus récente que le début du contrôle. Un signal futur, expiré ou modifié et un arrêt du propriétaire doivent toujours bloquer la commande.',
    tests: ['tests/gen2/max2-local-step.test.mjs','tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','heartbeat','teacher','local-only'],
    validated: true,
    quality: 1,
    created_at: 1797793446099
  }),
  Object.freeze({
    id: 'codex-max2-empty-plan-commit-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Sécuriser la réinspection d’un plan local sans commande après changement de version.',
    input: 'Une commande ou une réservation tardive pouvait apparaître entre la dernière observation et l’archivage du plan.',
    before: 'Le seul contrôle de concurrence sur la mission ne couvrait pas les écritures des autres tables.',
    after: 'Vérifier ensemble le reçu Teacher, la réservation, les commandes, la mission et le mandat dans la mise à jour.',
    rationale: 'La revue antérieure reste une preuve historique. Seule une nouvelle inspection peut produire un avis applicable à la version active.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/core-supervision.test.mjs'],
    tags: ['max2','teacher','recovery','concurrency'],
    validated: true,
    quality: 1,
    created_at: 1797792269939
  }),
  Object.freeze({
    id: 'codex-max2-second-planner-terminal-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre un plan local interrompu après le premier résultat.',
    input: 'La première réponse a été vérifiée. Le second calcul a été pris en charge puis arrêté et le plan reste en cours.',
    before: 'La reprise reconnaissait un premier échec ou deux réponses complètes.',
    after: 'Vérifier séparément les deux reçus, archiver le premier résultat et le second échec, puis faire réinspecter la mission après un changement de version et de mandat.',
    rationale: 'Une révocation clôt la commande concernée. Elle ne permet jamais sa répétition ni la publication du travail.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','teacher','local','recovery'],
    validated: true,
    quality: 1,
    created_at: 1797790614905
  }),
  Object.freeze({
    id: 'codex-max2-live-repository-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Mesurer l’accès direct de CORE au dépôt tout en conservant le relais.',
    input: 'Un instantané valide pouvait satisfaire la lecture avant tout essai de connexion au dépôt.',
    before: 'Le diagnostic exigeait un accès direct sans le demander explicitement au bus.',
    after: 'Demander la lecture directe pour ce contrôle uniquement. Conserver le relais et distinguer sa preuve de celle de l’API.',
    rationale: 'Un fichier lu ne certifie pas tout le dépôt. Une copie récente ne prouve pas une connexion directe.',
    tests: ['tests/chat-code-diagnostic.test.mjs','tests/gen2/platform-read-capabilities.test.mjs'],
    tags: ['max2','github','diagnostic','regression'],
    validated: true,
    quality: 1,
    created_at: 1797792383658
  }),
  Object.freeze({
    id: 'codex-max2-chat-parcours-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Conserver le mode et le résultat réel du chat entre affichage et reprise.',
    input: 'Une réponse tronquée ou un échec relu pouvait apparaître comme une réussite. Une étape incomplète pouvait réussir un audit.',
    before: 'Le client se fiait à la fin du transport et perdait le mode transmis par le Professeur.',
    after: 'Partager le classement des réponses entre le navigateur et le serveur, relire les métadonnées et exiger les observations de chaque parcours.',
    rationale: 'Un accusé de réception ne prouve pas l’exécution. Une reprise ne doit jamais relancer une action pour vérifier son résultat.',
    tests: ['tests/full-interface-client-runtime.test.mjs','tests/chat-archive-owner.test.mjs'],
    tags: ['max2','chat','archive','regression'],
    validated: true,
    quality: 1,
    created_at: 1797787509086
  }),
  Object.freeze({
    id: 'codex-max2-chat-code-exclusif-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Garantir le choix du modèle de code et le diagnostic de MAX.',
    input: 'Un message de suivi pouvait partir au modèle généraliste ou déclencher une recherche Web.',
    before: 'Le rôle pilotait le premier modèle sans couvrir toutes les reprises ni la préférence du poste.',
    after: 'Fixer le modèle avant la classification, contrôler le reçu du poste et interroger le statut réel pour un diagnostic ciblé.',
    rationale: 'Un reçu manquant ou différent ne confirme pas le choix du modèle. La supervision reste lisible hors ligne.',
    tests: ['tests/professor-code-only.test.mjs','tests/core-supervision.test.mjs'],
    tags: ['max2','chat','local','regression'],
    validated: true,
    quality: 1,
    created_at: 1797791816551
  }),
  Object.freeze({
    id: 'codex-max2-chat-parcours-repris-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Vérifier la reprise de conversation et le chargement partiel des compétences dans le navigateur.',
    input: 'Une archive correcte masquait une réponse interrompue en affichage. Un refus de lecture des capacités figeait le registre indépendant.',
    before: 'La sélection des messages oubliait la fin des longues conversations et la restitution perdait les métadonnées.',
    after: 'Lire les derniers messages par ordre chronologique, conserver leur résultat à l’écran et isoler la santé, le registre et les XP.',
    rationale: 'Tester le parcours complet avec une archive persistée et contrôler les vues partielles même quand une source est indisponible.',
    tests: ['tests/chat-archive-owner.test.mjs','tests/skills-loading.test.mjs'],
    tags: ['max2','chat','skills','browser'],
    validated: true,
    quality: 1,
    created_at: 1797789502198
  }),
  Object.freeze({
    id: 'codex-max2-avis-negatifs-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer les verdicts de Teacher dans le suivi des missions et dans le chat.',
    input: 'Un refus ou un renvoi en file pouvait compter comme un progrès et garder un emplacement actif à tort.',
    before: 'Le suivi interprétait la persistance du verdict comme une avancée du plan.',
    after: 'Lire le verdict et le statut persisté. Rapprocher la mission, la commande, la version et le cycle avant de décrire un avis.',
    rationale: 'Une révision peut conserver sa place en préparation. Seule la mission effectivement remise en file libère cette place.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','teacher','local-only','regression'],
    validated: true,
    quality: 1,
    created_at: 1797785508022
  }),
  Object.freeze({
    id: 'codex-max2-contention-enquete-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer une attente locale passagère d’un défaut récurrent et préparer sa reproduction.',
    input: 'Les réservations en concurrence et les commandes de plan non rapprochées pouvaient conserver la même alerte à chaque cycle.',
    before: 'Le suivi ne sélectionnait ni le code de réservation ni la régression qui vérifie la commande incertaine.',
    after: 'Rapprocher les observations de la même mission et du même état avant de créer une enquête unique sur le code et son test.',
    rationale: 'Une reprise de lecture ne vaut pas une nouvelle observation. La mission séparée ne peut ni envoyer de commande ni valider un ancien reçu.',
    tests: ['tests/error-ledger.test.mjs','tests/max-progress-watchdog.test.mjs','tests/core-supervision.test.mjs'],
    tags: ['max2','contention','teacher','local-only','regression'],
    validated: true,
    quality: 1,
    created_at: 1797788286071
  }),
  Object.freeze({
    id: 'codex-max2-chat-verrou-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Expliquer dans le chat un blocage MAX2 cité et vérifier le diagnostic du cycle actuel.',
    input: 'La question sur la contention du poste termine le flux en erreur quand le modèle manque.',
    before: 'Une explication simple pouvait dépendre du modèle et confondre un exemple historique avec la mission active.',
    after: 'Lire le statut, séparer le code cité du cycle rapproché et distinguer un mandat en attente du moteur désactivé.',
    rationale: 'La question reste une lecture. Seul un cycle récent lié à la même mission permet de confirmer le code.',
    tests: ['tests/core-supervision.test.mjs','tests/gen2/max2-activity.test.mjs'],
    tags: ['max2','chat','local-only','regression'],
    validated: true,
    quality: 1,
    created_at: 1797784060000
  }),
  Object.freeze({
    id: 'codex-max2-champs-courts-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Adapter le plan V7 aux réponses incomplètes des petits modèles locaux.',
    input: 'Les deux reçus de planification indiquent un champ vide ou une réponse trop longue.',
    before: 'La relance demandait toujours les mêmes noms longs, même en cas de double rejet.',
    after: 'Proposer au Teacher un format à neuf clés courtes et conserver chaque valeur exacte. Relire le reçu original avant toute suite.',
    rationale: 'La conformité du plan se teste indépendamment de la qualité du code, de son exécution et de la livraison.',
    tests: ['tests/max2-local-plan-json.test.mjs','tests/autonomy-implementation-planner.test.mjs','tests/active-mission-diagnostics.test.mjs'],
    tags: ['max2','teacher','local-only','regression'],
    validated: true,
    quality: 1,
    created_at: 1797783510000
  }),
  Object.freeze({
    id: 'codex-max2-refus-registre-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Isoler une tentative de réparation refusée par Teacher sans perdre sa preuve.',
    input: 'Une réparation interne sans objectif de feuille de route bloquait le lancement des versions suivantes.',
    before: 'Le contrôle classait le refus explicite avec les échecs sans origine et le registre pouvait rejouer la demande.',
    after: 'Vérifier la génération, le plan local et le reçu de refus. Conserver la tentative en échec et empêcher sa réouverture automatique.',
    rationale: 'Un refus prouvé clôt une tentative. Un reçu manquant ou incohérent doit continuer à bloquer le lancement.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/d1-retention.test.mjs','tests/held-mission-diagnostics.test.mjs'],
    tags: ['max2','teacher','local-only','regression'],
    validated: true,
    quality: 1,
    created_at: 1797786525546
  }),
  Object.freeze({
    id: 'codex-max2-preuve-copiee-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Faire suivre par CORE les rejets du code de vérification V7.',
    input: 'Après un plan recevable, le petit modèle local a rendu les trois champs du gabarit inchangés.',
    before: 'Le refus de la recette ne créait aucune mission de correction. Des mots dans les commentaires pouvaient imiter du code.',
    after: 'Reconnaître le gabarit, analyser la structure du code et du test, demander une inspection ciblée et dédupliquée.',
    rationale: 'Une vérification syntaxique ne prouve ni le comportement, ni le déploiement, ni la réussite de la mission.',
    tests: ['tests/max2-registered-proof.test.mjs','tests/error-ledger.test.mjs'],
    tags: ['max2','core','local-only','regression'],
    validated: true,
    quality: 1,
    created_at: 1797782190007
  }),
  Object.freeze({
    id: 'codex-max2-refus-plans-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer deux causes de refus et orienter la prochaine inspection vers le plan.',
    input: 'Une décision incompatible et une réponse qui recopie le gabarit peuvent coexister.',
    before: 'Un seul motif remontait à CORE. Le registre associait la copie du gabarit au transport des commandes.',
    after: 'Conserver les deux reçus, signaler les deux motifs, faire examiner le plan et son test. Refuser les indications recopiées et les réponses vides en plusieurs langues.',
    rationale: 'Deux réponses reçues peuvent être inutilisables. Seule une réponse qui satisfait tous les contrôles peut alimenter le codeur.',
    tests: ['tests/gen2/max2-incident-learning.test.mjs','tests/gen2/max2-local-teacher-review.test.mjs','tests/error-ledger.test.mjs'],
    tags: ['max2','teacher','local-only','learning'],
    validated: true,
    quality: 1,
    created_at: 1797779193842
  }),
  Object.freeze({
    id: 'codex-max2-accessibilite-activite-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Garder accessibles les commandes de supervision pendant la lecture du code et des objectifs.',
    input: 'Les panneaux flottants peuvent recouvrir une partie du journal et intercepter les clics.',
    before: 'La fermeture du journal était masquée par le panneau Code. Le libellé de réinitialisation ne signalait pas les annulations.',
    after: 'Vérifier la cible du clic, le retour du focus, le passage au format mobile et la confirmation partagée des commandes.',
    rationale: 'Un bouton présent dans le document peut être inutilisable. Un résultat inconnu impose une relecture sans second envoi automatique.',
    tests: ['tests/professor-activity-panel.test.mjs','tests/full-interface-control-surface-audit.test.mjs'],
    tags: ['max2','chat','ui','accessibility'],
    validated: true,
    quality: 1,
    created_at: 1797778377375
  }),
  Object.freeze({
    id: 'codex-max2-preuve-utf8-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Transporter un plan local comportant des caractères accentués sans en modifier le contenu.',
    input: 'Un plan peut respecter la limite de caractères par champ et dépasser celle des octets par message.',
    before: 'Le codeur ne recevait pas le plan complet faute de place dans un seul message de données.',
    after: 'Conserver les demandes existantes et séparer les deux données intactes seulement en cas de dépassement. Vérifier la taille totale et chaque point d’insertion sur la source entière.',
    rationale: 'Deux encodages du même objectif doivent produire exactement les mêmes modifications. Rejeter les ambiguïtés et préserver les reçus de commande.',
    tests: ['tests/max2-registered-proof.test.mjs','tests/autonomy-implementation-planner.test.mjs'],
    tags: ['max2','utf8','local-only','roadmap'],
    validated: true,
    quality: 1,
    created_at: 1797777562677
  }),
  Object.freeze({
    id: 'codex-max2-preuve-parent-inscrit-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Préparer une recette MAX2 pour un point défini par ses chemins de code et de test.',
    input: 'La roadmap admet des sources de preuve explicites et des contrats de code enregistrés.',
    before: 'Le préparateur bloquait la création de la première recette quand il ne trouvait pas déjà le point dans le fichier de preuves.',
    after: 'Reconstruire la mission complète depuis le contrat, vérifier les fichiers inspectés et relier le profil à une preuve contrôlée sur la version déployée.',
    rationale: 'La création du diagnostic et la preuve du comportement du point parent sont deux étapes distinctes.',
    tests: ['tests/max2-registered-proof.test.mjs','tests/active-mission-diagnostics.test.mjs'],
    tags: ['max2','roadmap','evidence','local-only'],
    validated: true,
    quality: 1,
    created_at: 1797776944033
  }),
  Object.freeze({
    id: 'codex-max2-preuve-lecture-chat-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Contrôler automatiquement et à la demande les outils de lecture du code.',
    input: 'Les lecteurs GitHub peuvent être déclarés dégradés avant la première observation de la requête.',
    before: 'Une explication générale du registre laissait incertain l’accès réel à la version déployée.',
    after: 'Comparer la ligne lue et la ligne retrouvée par la recherche sur le même fichier et la même révision. Contrôler séparément le dépôt en direct. Écarter toute mesure dont le mandat a changé avant son enregistrement.',
    rationale: 'Conserver la portée du test. Une recherche partielle et des métadonnées en cache ne prouvent pas la disponibilité du dépôt.',
    tests: ['tests/core-reader-check.test.mjs','tests/chat-code-diagnostic.test.mjs','tests/code-access-current.test.mjs'],
    tags: ['max2','chat','github','evidence'],
    validated: true,
    quality: 1,
    created_at: 1797776244969
  }),
  Object.freeze({
    id: 'codex-max2-transport-teacher-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Réconcilier le format du plan avec le PC avant de consommer le mandat et expliquer la situation dans le chat.',
    input: 'Le PC appairé revient sans prise en charge du format structuré entre la lecture du code et la décision de Teacher.',
    before: 'Le moteur pouvait dépenser le mandat pour un plan inexécutable et le chat pouvait citer un incident historique.',
    after: 'Conserver les reçus, archiver la demande une seule fois par version et refaire inspecter le format compatible avant le premier envoi. Relire le diagnostic associé à la mission courante.',
    rationale: 'La vérification du transport fait aussi partie de la transaction finale. Un résultat inconnu, une commande déjà engagée ou un arrêt propriétaire interdisent de réaffecter le mandat.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/core-supervision.test.mjs','tests/full-interface-max2-feedback.test.mjs'],
    tags: ['max2','teacher','local-only','chat'],
    validated: true,
    quality: 1,
    created_at: 1797775590232
  }),
  Object.freeze({
    id: 'codex-max2-reprise-chat-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre la préparation d’une demande du chat interrompue pendant la lecture du dépôt.',
    input: 'Après une perte de connexion, la file contient encore une demande du chat et les vérifications locales sans avis de Teacher.',
    before: 'Le superviseur la renvoyait au contrôle des missions internes qui refusait son origine à chaque cycle.',
    after: 'Conserver son identité, relire la candidate sous le bail courant et enregistrer une seule demande de revue. Donner leur tour aux autres dossiers pendant le délai de reprise.',
    rationale: 'Comparer le dossier et le mandat dans la transaction finale. Une revue en attente ne donne aucun droit de coder ou de publier.',
    tests: ['tests/gen2/max2-owner-preflight-resume.test.mjs','tests/evolution-chat-gap-e2e.test.mjs'],
    tags: ['max2','chat','rollback','recovery'],
    validated: true,
    quality: 1,
    created_at: 1797773636382
  }),
  Object.freeze({
    id: 'codex-max2-isolation-avant-plan-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer une inférence déjà isolée d’une commande possible du plan actuel.',
    input: 'Le plan sans reçu est postérieur à une commande qui reste RUNNING pour accueillir un éventuel résultat tardif.',
    before: 'La lecture du statut seul ignorait la preuve d’arrêt déjà enregistrée et bloquait les plans indépendants.',
    after: 'Vérifier la quarantaine antérieure, son entrée exacte et la preuve du poste. Refaire le contrôle dans la transaction qui archive uniquement le plan vierge devenu obsolète.',
    rationale: 'Si un second ordre apparaît, si la preuve change ou si le propriétaire arrête le moteur, conserver le plan. Garder la commande, son résultat inconnu et son interdiction de répétition.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/gen2/max2-inference-drain.test.mjs','tests/active-mission-diagnostics.test.mjs'],
    tags: ['max2','isolation','rollback','receipts'],
    validated: true,
    quality: 1,
    created_at: 1797772305364
  }),
  Object.freeze({
    id: 'codex-max2-teacher-repos-cpu-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre une revue Teacher interrompue par la protection CPU du PC.',
    input: 'La commande avait été prise en charge puis interrompue avec SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED.',
    before: 'La limite de tentatives masquait la cause et une mesure antérieure à la coupure suffisait pour relancer Teacher.',
    after: 'Compter chaque commande prise en charge, attendre une mesure après le repos et conserver la marge du profil léger. Après épuisement, libérer la file. Vérifier les trois reçus, la nouvelle version, le mandat et le bail avant de planifier une seule inspection plus courte.',
    rationale: 'Un refus avant exécution et une coupure pendant le calcul appellent des reprises différentes. La mise au repos et la remise en file ne prouvent aucun progrès sur le code.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/gen2/max2-activity.test.mjs','tests/max2-cutover-readonly-evidence.test.mjs'],
    tags: ['max2','teacher','cpu','retry','reinspection'],
    validated: true,
    quality: 1,
    created_at: 1797770846860
  }),
  Object.freeze({
    id: 'codex-max2-ordre-evenements-code-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Garder visible le dernier événement de Code pendant le chargement de l’historique.',
    input: 'Une réponse tardive de la file plaçait trois événements plus anciens après le reçu du chat.',
    before: 'Ajouter chaque événement à la fin selon son ordre de réception et déplacer ainsi la dernière réponse.',
    after: 'Trier sur la date observée, réserver le début aux dates inconnues et ne pas déplacer un détail ouvert.',
    rationale: 'La position du défilement seule ne garantit pas la visibilité du reçu. Mesurer aussi la place de l’événement et du résumé avec un historique déjà chargé.',
    tests: ['tests/mel-code-activity-details.test.mjs','tests/professor-live-activity.test.mjs'],
    tags: ['max2','activity','chat','ordering'],
    validated: true,
    quality: 1,
    created_at: 1797769853953
  }),
  Object.freeze({
    id: 'codex-max2-reservation-sans-envoi-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Séparer la reprise des réservations expirées des tentatives de revue du modèle.',
    input: 'Après deux archives, une réservation sans commande consommait la dernière tentative de Teacher.',
    before: 'Facturer la réservation comme une sortie du modèle ou déduire une absence d’envoi de la seule absence de ligne.',
    after: 'Vérifier la clôture de la réservation exacte et contrôler dans la même écriture le mandat, le bail, la mission, la réservation et l’absence de commande sur tout poste.',
    rationale: 'La reprise avant envoi possède sa propre limite. Elle ne prouve aucun progrès métier, ne valide aucun plan et ne permet jamais de réutiliser un identifiant de commande.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/max2-cutover-readonly-evidence.test.mjs','tests/gen2/max2-activity.test.mjs'],
    tags: ['max2','teacher','reservation','recovery'],
    validated: true,
    quality: 1,
    created_at: 1797769275178
  }),
  Object.freeze({
    id: 'codex-max2-reprise-reparation-core-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Reprendre une revue Teacher incomplète sur une réparation prioritaire de CORE.',
    input: 'Après trois sorties incomplètes, la réparation reste active ou passe derrière les missions qu’elle devait débloquer au changement de version.',
    before: 'Attendre la même réponse ou traiter une réparation suspendue comme une dépendance ordinaire.',
    after: 'Recouper les trois commandes avec la même revue, vérifier la génération de l’incident et réserver une seule nouvelle inspection avec une consigne raccourcie.',
    rationale: 'Un changement de version ne prouve aucune amélioration de méthode. Chaque tentative conserve sa preuve et la nouvelle lecture reste soumise au mandat courant.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','teacher','core','recovery'],
    validated: true,
    quality: 1,
    created_at: 1797768509144
  }),
  Object.freeze({
    id: 'codex-max2-preuve-apres-preparation-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer la préparation du paquet de sa qualification indépendante.',
    input: 'Les cycles suivants relisent les sources alors que le paquet est déjà enregistré et le motif d’attente reste vide.',
    before: 'Reconstruire la proposition à chaque cycle et perdre un changement de branche si le transport de secours répond.',
    after: 'Vérifier la branche à distance, respecter toute divergence confirmée, contrôler la mission et les reçus indépendamment et signaler la qualification encore nécessaire.',
    rationale: 'La préparation constitue un seul progrès. Une révision installée ne permet pas de déduire la version actuelle de la branche. Une observation ne donne aucune autorité de publier.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/github-code-head-fallback.test.mjs'],
    tags: ['max2','bridge','github','proof'],
    validated: true,
    quality: 1,
    created_at: 1797766739283
  }),
  Object.freeze({
    id: 'codex-work-lecture-brouillon-historique-20261220',
    source: 'codex',
    domain: 'execution-governance',
    task: 'Relire un brouillon Work historique sans réécrire son empreinte.',
    input: 'La lecture échoue après le passage en JSON alors que le brouillon était vérifié en mémoire.',
    before: 'Confondre une propriété explicitement indéfinie avec un verdict de test ou une donnée irrécupérable.',
    after: 'Reproduire la sortie avec la version historique. Décoder uniquement la propriété omise documentée. Vérifier la même empreinte et relire les index et les octets avant de répondre. Attendre une exécution autorisée sous bail pour la suite.',
    rationale: 'Augmentio donnait une valeur indéfinie à testsPassed si aucun verdict n’était fourni. Le JSON omettait cette propriété. Son absence ne prouve aucun succès et une lecture ne doit ni signer ni rejouer le travail.',
    tests: ['tests/work-legacy-augmentio-checkpoint.test.mjs','tests/work-capabilities-truth.test.mjs'],
    tags: ['work','integrity','json','recovery'],
    validated: true,
    quality: 1,
    created_at: 1797766109684
  }),
  Object.freeze({
    id: 'codex-max2-gabarit-recopie-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Apprendre pourquoi une proposition locale reproduit un exemple au lieu de remplir le plan.',
    input: 'Les commandes ont abouti et le JSON est valide, mais le plan contient encore les indications du gabarit.',
    before: 'Interpréter tout plan structuré rejeté comme un dépassement de contexte et répéter le même exemple.',
    after: 'Vérifier les deux résultats avec la mission et la revue archivées. Chercher les indications connues dans les valeurs décodées. Examiner le plan alternatif avant de conclure à un échec. En cas de copie confirmée, retirer le gabarit lors de la prochaine revue autorisée et préciser les champs et le test attendus.',
    rationale: 'Le modèle peut recopier une consigne jusque dans un champ conforme au schéma. Reprendre une réponse valide comme preuve de manque de place enseignerait une cause fictive.',
    tests: ['tests/gen2/max2-incident-learning.test.mjs','tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','teacher','local-only','planning'],
    validated: true,
    quality: 1,
    created_at: 1797764511893
  }),
  {
    "id": "codex-professor-local-health-on-demand-20261217",
    "source": "codex",
    "domain": "interface-reliability",
    "task": "Ouvrir le chat Professeur avec la politique de calcul locale et préserver le diagnostic volontaire.",
    "input": "Le panneau et le tableau de bord pouvaient chacun sonder tous les services dès l’ouverture. Le bouton d’actualisation restait masqué.",
    "before": "La consultation d’une conversation lançait deux séries de vérifications, y compris lorsque le calcul local avait été choisi.",
    "after": "Lire le registre au démarrage. N’actualiser automatiquement que si le serveur le permet et que l’onglet accepte le calcul distant. Partager le résultat avec la fiche repliable et conserver la priorité d’une demande manuelle.",
    "rationale": "Afficher les déclarations séparément de la disponibilité contrôlée et des exécutions prouvées. Le choix du moteur du chat ne donne aucune autorisation supplémentaire.",
    "tests": [
      "tests/professor-chat-health.test.mjs",
      "tests/full-interface-client-runtime.test.mjs"
    ],
    "tags": [
      "local-only",
      "professor",
      "chat",
      "capability-health"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797527884254
  },
  {
    "id": "codex-snapshot-local-chat-queue-20261217",
    "source": "codex",
    "domain": "chat",
    "task": "Préserver le choix du moteur d’un message en attente.",
    "input": "Le propriétaire change de moteur avant que la file traite son prochain message.",
    "before": "Relire le réglage de la page à la sortie de la file ou confondre connexion du PC et choix du moteur.",
    "after": "Enregistrer le choix du moteur dans le message lors de son envoi. Isoler la préférence par onglet, arrêter les continuations automatiques au changement de moteur et vérifier les droits sur le serveur à chaque exécution.",
    "rationale": "Le passage du mode local au mode automatique pendant une attente ne doit jamais transférer une demande locale au modèle distant.",
    "tests": [
      "tests/chat-browser-lifecycle.test.mjs — choix du moteur pendant deux files, changement de rôle, rechargement, stockage refusé et indisponibilité du PC"
    ],
    "tags": [
      "chat",
      "local",
      "queue",
      "browser"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797509578471
  },
  {
    "id": "codex-ui-async-regression-verdict-20261218",
    "source": "codex",
    "domain": "browser-runtime",
    "task": "Rendre fiable la vérification asynchrone d’une interface publiée par un Worker.",
    "input": "Le contrôle écrit une erreur dans le journal et son processus se termine quand même avec un succès.",
    "before": "Interroger un ancien fichier statique et utiliser la promesse du test comme condition de réussite immédiate.",
    "after": "Appeler le point d’entrée canonique avec et sans authentification, vérifier le document renvoyé et charger le script à l’adresse déclarée. Attendre le verdict dans le lanceur de tests. Introduire une panne asynchrone dans une réponse locale isolée et vérifier aussi le code de sortie du processus.",
    "rationale": "Une promesse est vraie en contexte booléen même si sa valeur finale est fausse. Le résultat du processus doit refléter la panne observée par l’utilisateur.",
    "tests": [
      "node --test tests/ui-regression.test.mjs",
      "Bouton absent et script indisponible sur deux réponses locales altérées séparément. Chaque processus termine avec le code 1."
    ],
    "tags": [
      "ui",
      "worker",
      "regression",
      "async"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797553856836
  },
  {
    "id": "codex-chat-work-live-panels-20261217",
    "source": "codex",
    "domain": "browser-runtime",
    "task": "Suivre la réponse, le travail durable et l’objectif de chaque fil.",
    "input": "Deux onglets travaillent sur des plans différents. Un cycle se termine avec plusieurs pages de livrables et des lectures antérieures peuvent encore aboutir.",
    "before": "La fenêtre cachait les états reçus et le plan pouvait être celui d’un autre fil. Un cycle déclaré terminé interrompait la lecture dès la première page.",
    "after": "Identifier le fil et la révision du plan côté serveur, ignorer les retours périmés et lire toutes les pages avant de clore le suivi. Distinguer réponse, bilan des outils, mission MAX et plan manuel.",
    "rationale": "Une réponse reçue ne prouve ni la réussite de chaque outil, ni la livraison de toutes les sections. La reprise en lecture ne doit relancer aucune action.",
    "tests": [
      "tests/professor-live-activity.test.mjs",
      "tests/professor-objective-isolation.test.mjs"
    ],
    "tags": [
      "work",
      "professor",
      "chat",
      "concurrency"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797530789132
  },
  {
    "source": "codex",
    "validated": true,
    "quality": 1,
    "created_at": 1797571667341,
    "tests": [
      "tests/response-quality.test.mjs",
      "tests/chat-stream.test.mjs"
    ],
    "tags": [
      "chat",
      "stream",
      "format",
      "verification"
    ],
    "id": "codex-chat-verify-integer-output-20261218",
    "domain": "chat",
    "task": "Respecter un format numérique strict du chat en flux et en réponse unique.",
    "input": "La question courante demande uniquement un nombre pour une opération entière. Le modèle peut détailler le calcul ou se tromper sur le résultat.",
    "before": "Couper les chiffres en tête de ligne comme des puces ou publier les premiers fragments avant de pouvoir vérifier le calcul.",
    "after": "Préserver les signes et opérandes. Pour une seule opération entière reconnue et un format explicite, contrôler la réponse numérique complète par calcul exact après les garde-fous. Afficher et archiver la même valeur. Conserver les refus, les unités, les réponses tronquées et les autres demandes.",
    "rationale": "Le premier fragment visible ne peut plus être corrigé de façon fiable après coup. Un format demandé ne dispense jamais de vérifier le sens de la réponse et son état de fin."
  },
  {
    "id": "codex-stream-first-answer-idle-20261217",
    "source": "codex",
    "domain": "chat",
    "task": "Éviter le blocage du chat quand le fournisseur ouvre un flux sans réponse.",
    "input": "Le flux peut rester ouvert et ne transmettre que des événements techniques. Même après l’annulation du transport, la lecture en cours peut rester suspendue. La minuterie doit donc interrompre cette lecture directement.",
    "before": "Arrêter le délai de démarrage dès que le fournisseur renvoie un flux.",
    "after": "Borner le délai jusqu’au premier contenu de réponse puis chaque silence. Annuler la lecture bloquée et ne changer de modèle qu’avant le premier texte affiché. Dans chaque interface, exiger un événement final explicite pour conclure à un succès. Sur une fermeture prématurée, distinguer la réponse partielle du silence et ne jamais renvoyer automatiquement le message.",
    "rationale": "Un flux ouvert ou un événement de raisonnement ne prouve aucune progression de la réponse.",
    "tests": ["tests/chat-stream.test.mjs — flux muet, événements privés, reprise et texte partiel sous horloge simulée", "tests/chat-browser-lifecycle.test.mjs — file, battements sans texte, fermeture prématurée et réponse finale"],
    "tags": ["chat", "stream", "timeout", "fallback"],
    "validated": true,
    "quality": 1,
    "created_at": 1797500309753
  },
  Object.freeze({
    "id": "codex-isolate-local-requests-from-cloud-quota-20261217",
    "source": "codex",
    "domain": "chat",
    "task": "Rendre un tour de calcul local indépendant du budget des fournisseurs distants.",
    "input": "Le premier appel payant peut survenir avant la réponse, dans un classifieur ou un outil de préparation.",
    "before": "Choisir le PC au dernier moment, uniquement pour le flux final. En cas d’échec, afficher le refus du dernier fournisseur distant.",
    "after": "Appliquer le mode local strict avant la classification et les tentatives de secours. Conserver la cause locale et le contrôle des autorisations. Vérifier les compteurs d’appels, de refus et de réserve sur les chemins avec et sans flux. Garder les validations indépendantes séparées.",
    "rationale": "Une réponse locale ne suffit pas à démontrer que la demande entière a évité la facturation distante.",
    "tests": [
      "tests/local-only-cloud-isolation.test.mjs — contrôle avec quota épuisé, crédit disponible, PC indisponible, file autorisée, réponse archivée et retour au mode cloud"
    ],
    "tags": [
      "local",
      "quota",
      "routing",
      "companion"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797509045875
  }),
  {
    "id": "codex-roadmap-expiry-recertification-not-reimplementation-20261106",
    "source": "codex",
    "domain": "roadmap-proof-lifecycle",
    "task": "Réconcilier les déclarations historiques avec des preuves runtime expirées sans reconstruire les fonctionnalités.",
    "input": "Un point historiquement livré reste exclu de MAX alors que sa preuve runtime manque ou dépasse la fenêtre courante.",
    "before": "Assimiler la couleur sans preuve récente à une absence de code, ou considérer la file vide comme une roadmap achevée.",
    "after": "Planifier une recette de vérification bornée dans le créneau existant, exiger le SHA et l’audit durable de son exécution, conserver les obligations sans recette sûre et séparer preuve logicielle, validation externe et trace de release. Une déclaration historique et un ancien reçu ne remplacent pas la preuve requise. Un reçu runtime réellement accepté débloque immédiatement ses dépendants. Comparer l’intégralité du registre courant aux preuves récentes : le nombre de contrats logiciels ouverts ne mesure pas tous les points orange. Une recette absente doit produire un lot de code/test distinct, admis dans le même créneau et soumis aux prérequis; livrer cette instrumentation ne valide jamais son point parent. Afficher les mêmes preuves que l’ordonnanceur, et valider les IDs et la révision du registre plutôt qu’un ancien total figé. Un reçu logiciel indépendant reste utilisable pour les prérequis de code sans certifier une preuve runtime expirée; une régression explicite garde priorité et les objectifs déjà livrés restent recertifiables même si leur statut de registre est PLANNED.",
    "rationale": "La livraison du code, la fraîcheur de la preuve et la répétition idempotente d’un contrôle de release ont des cycles différents.",
    "tests": [
      "tests/roadmap-all-points-verification.test.mjs : couverture des 173 points, admission SQLite unique, prérequis, scope sans registre auto-validant et séparation recette/validation parent; tests/roadmap-production-readonly-proof.test.mjs inventaire courant et révision exacts",
      "tests/roadmap-runtime-recertification.test.mjs: vrai SQLite, exécution CapabilityBus, audit corrélé, expiration, refus sans audit, arrêt propriétaire et MAX core sans génération IA",
      "tests/autonomy-activity-detail.test.mjs: contrôle ledger exact-SHA distingué des missions sans réécriture des événements"
    ],
    "tags": [
      "roadmap",
      "recertification",
      "d1",
      "single-flight",
      "exact-sha",
      "local-proof"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793997536049
  },
  {
    "id": "codex-max2-retry-return-case-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Reprendre une correction rejetée quand le modèle reproduit un exemple de recherche par clé.",
    "input": "La consigne traite une clé manquante et le modèle réutilise les mêmes arguments que le test consulté.",
    "before": "Même après avoir localisé le bon retour, le modèle peut réécrire une assertion déjà présente. La correction reste sans nouveau cas de régression.",
    "after": "Après le refus, vérifier la forme du retour et de l’appel relus. Pour une recherche directe, proposer une table vide et une clé absente avec un appel distinct. Conserver les contrôles d’origine et laisser le modèle écrire le résultat attendu et le changement.",
    "rationale": "Donner une entrée inédite réduit les répétitions. Le test doit encore échouer avant la correction et réussir après elle. Un exemple de réussite ne vaut pas autorisation de relance.",
    "tests": [
      "node --test tests/gen2/max2-retry-return.test.mjs",
      "Panne isolée sur la recherche de réparation. Exécution du test ajouté avant et après correction, neuf tests du module et 5 000 dossiers indépendants."
    ],
    "tags": [
      "max2",
      "local-only",
      "regression",
      "feedback"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797541568235
  },
  {
    "id": "codex-max2-post-action-readback-20261218",
    "source": "codex",
    "domain": "interface-reliability",
    "task": "Afficher l’état réel de MAX2 après une action du propriétaire malgré des réponses concurrentes.",
    "input": "Une actualisation lancée avant un arrêt peut revenir après la mutation. Deux boutons peuvent aussi envoyer le même cycle en changeant de disposition.",
    "before": "Le tableau de bord réutilisait une lecture antérieure. La fin du clic effaçait les mesures de progression en réaffichant le contrôle seul.",
    "after": "Invalider les lectures antérieures à la commande, relire le serveur indépendamment et conserver le dernier état complet. Partager chaque action en cours entre les boutons équivalents tout en maintenant la pause indépendante. Après une interruption, relire sans renvoyer la commande.",
    "rationale": "Une réponse tardive, un échec de lecture ou un bouton réactivé ne prouvent aucun changement d’état. Vérifier séparément la lecture, les mesures visibles et le nombre de commandes.",
    "tests": [
      "tests/autonomy-ui-control.test.mjs"
    ],
    "tags": [
      "max2",
      "readback",
      "owner-control",
      "concurrency"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797556910935
  },
  {
    "id": "codex-standalone-mandate-dependencies-20261217",
    "source": "codex",
    "domain": "browser-runtime",
    "task": "Contrôler la découverte d’une mission par le navigateur dans la page compilée.",
    "input": "Le Worker sérialise des fonctions qui dépendent de constantes et de prédicats importés.",
    "before": "Le test injectait les dépendances manquantes alors que le navigateur ne les recevait jamais. Le dialogue signalait une panne réseau.",
    "after": "Émettre les dépendances de la source canonique avec le code du navigateur. Tester ce code seul, sans importer ses dépendances dans la fonction de test. Vérifier la détection et le refus sans nouvelle autorisation.",
    "rationale": "Une fonction sérialisée perd les liaisons lexicales de son module. Une réussite côté serveur ne suffit pas à valider le formulaire.",
    "tests": [
      "tests/max2-owner-mandate-ui.test.mjs",
      "tests/ui-control-contract-exhaustive.test.mjs"
    ],
    "tags": [
      "browser",
      "max2",
      "mandate",
      "standalone"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797530293640
  },
  {
    "id": "codex-verify-compiled-chat-transport-20261217",
    "source": "codex",
    "domain": "release-validation",
    "task": "Vérifier le transport du chat Normal dans le JavaScript servi en production.",
    "input": "Le compilateur peut changer les guillemets, les espaces et les noms locaux à la construction du Worker.",
    "before": "La vérification cherchait une chaîne de caractères et provoquait un retour arrière alors que le POST vers le chat était présent.",
    "after": "Analyser la syntaxe du script téléchargé sans l’exécuter. Vérifier la file de messages, son appel au transport et la requête POST en flux vers le chemin exact. Refuser les commentaires, les destinations différentes et les options remplacées.",
    "rationale": "Une différence de présentation du code ne modifie pas le protocole. Les contrôles HTTP authentifiés restent indispensables en complément.",
    "tests": [
      "tests/release-normal-chat-wiring.test.mjs",
      "tests/release-production-smoke-routes.test.mjs",
      "tests/deployment-path-unicity.test.mjs"
    ],
    "tags": [
      "release",
      "chat",
      "acorn",
      "rollback"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797528347509
  },
  {
    "id": "codex-domain-findings-keep-durable-row-references-20261106",
    "source": "codex",
    "domain": "diagnostic-provenance",
    "task": "Relier un constat agrégé aux enregistrements durables qui le justifient.",
    "input": "Un rapport chat/veille/WORK lit des lignes D1 mais abandonne leurs identifiants, empêchant de retrouver les données qui expliquent chaque constat.",
    "before": "Les requêtes omettent les clés primaires et le rapport ne conserve que des comptes et un texte de diagnostic.",
    "after": "Conserver les clés primaires dans les lectures et attacher au constat des références bornées table/identifiant/horodatage. Signaler les références omises, dédupliquer et ne pas inventer les identifiants absents. Garder les textes privés et les décisions de réparation hors de cette collecte; tester les références contre de vraies lignes SQL et vérifier le retour sain. La clôture de mission conserve ses gates de preuve indépendants.",
    "rationale": "Une agrégation reste explicable si chaque constat peut être rapproché de ses sources sans recopier leur contenu privé.",
    "tests": [
      "Paquet AUDIT-03 appliqué localement : tests/domain-audit.test.mjs vérifie trois constats sur de vraies tables SQLite, les clés retrouvables, la confidentialité et aucune mission créée.",
      "tests/prepared-audit03-evidence-contract.test.mjs exécute les octets sérialisés, le chargeur canonique et le vrai CLI de préparation; 44 contrôles ciblés réussis. Preuve locale, livraison de mission encore requise."
    ],
    "tags": [
      "audit",
      "d1",
      "row-references",
      "privacy",
      "bounded-evidence",
      "local-proof"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793981796768
  },
  {
    id: 'codex-single-flight-lifecycle-all-entrypoints-20261028',
    source: 'codex',
    domain: 'autonomy-concurrency',
    task: 'Conserver une mission courante pendant tout son cycle, y compris les attentes Teacher et CI.',
    input: 'Une admission unique ne protège pas les missions déjà persistées ni les chemins de reprise PC, approbation et Bridge.',
    before: 'Une réparation sans roadmap_id contournait l’admission ; les balayages Teacher et les claims faisaient progresser la file passive.',
    after: 'Partager la sélection déterministe de la mission entre ordonnanceur, continuation ciblée, Teacher, Bridge et UI ; vérifier aussi le propriétaire du slot dans la mutation SQL atomique. Filtrer l’époque propriétaire sur toutes les lectures de missions actives. Les lancements UI doivent aussi partager une requête en vol et afficher uniquement son reçu API réel; un index GitHub encore vide exige un bail D1 conservé après tout dispatch tenté, même sans accusé reçu. Le contrat de mission doit inclure le fichier UI réellement exécuté et ses tests de double clic. Le workflow PR dédié compare les contrats au commit de base réel de la PR, sans exécuter leur code, et refuse tout périmètre modifié sans nouvelle révision. Garder le contrôle syntaxique du Bridge indépendant de toute dépendance npm; le workflow de politique installe son parseur séparément. Un changement de ce périmètre exige une révision ciblée du contrat, sinon une mission persistée conserve le plan épuisé; archiver ses anciens essais et ne replanifier qu’une fois, en maintenant les prérequis et les révisions des autres objectifs.',
    rationale: 'Un verrou à la création ne garantit pas l’exclusion sur tout le cycle de vie. Les lignes historiques et les exécutants indépendants exigent des régressions spécifiques.',
    tests: ['tests/roadmap-contract-revision-policy.test.mjs: vraie base Git de PR, révision ciblée, aucune exécution des expressions; tests/roadmap-code-contracts-hierarchy.test.mjs: ancien UI06 épuisé archivé une seule fois en mémoire/SQLite', 'tests/ui-action-receipts.test.mjs: script UI émis, vrais handlers WORK/LoRA, refus HTTP, indisponibilité et concurrence SQLite de dispatch; preuve locale uniquement', 'tests/max-passive-queue-single-flight.test.mjs: régressions réelles mémoire et SQLite, cinq échecs reproduits avant correction', 'tests/autonomy-runtime-epoch.test.mjs: anciennes missions exclues après reset', 'tests/pc-max-batch.test.mjs: continuation épinglée malgré plusieurs candidats'],
    tags: ['single-flight', 'd1', 'cas', 'passive-queue', 'local-proof'],
    validated: true,
    quality: 1,
    created_at: 1793225880000,
  },
  {
    id: 'bootstrap-multi-ai-orchestrator-20260916',
    source: 'chatgpt-teacher',
    domain: 'multi-ai-orchestration',
    task: 'Orchestrer plusieurs IA ou pages de développement sur MEL sans collision ni travail dupliqué.',
    input: 'Plusieurs IA travaillent en parallèle sur le même dépôt, la même roadmap et parfois les mêmes surfaces de code.',
    before: 'Distribuer des tâches sans relire l’état partagé, laisser plusieurs agents modifier le même lot, supposer qu’un agent garde la priorité parce qu’il a commencé avant, ou promouvoir sans relecture finale des refs.',
    after: 'Au démarrage, relire candidate, release, roadmap, branches, PR, derniers commits et runs; attribuer des lots atomiques non chevauchants; publier un handoff vérifiable; juste avant chaque écriture relire le HEAD partagé; ne jamais forcer la candidate; le premier lot réellement validé a priorité de promotion; si un autre agent a déjà intégré ou promu le même arbre, reconnaître la convergence et ne rien dupliquer; après chaque lot, transmettre uniquement les nouvelles leçons réutilisables au corpus XP canonique.',
    rationale: 'Le multi-IA devient fiable quand la coordination elle-même est traitée comme une propriété testable du système: source de vérité unique, lots bornés, identité SHA/arbre, reprise explicite et absence de double écriture.',
    tests: ['GEN2-44 candidate 5b1ce1757e36d0fd545f68293daf30ffe0926043: full CI + runtime smoke + preview success', 'GEN2-31 candidate 6b1f067574fffc01ad4d03c0148b1632110188f9: full CI + runtime smoke + preview success', 'production release run 35099146211: success'],
    tags: ['multi-ai', 'multi-agent', 'orchestration', 'handoff', 'anti-collision', 'exact-sha', 'fast-forward'],
    validated: true,
    quality: 1,
    created_at: 1789564200000,
  },
  {
    id: 'bootstrap-agent-xp-handoff-protocol-20260916',
    source: 'chatgpt-teacher',
    domain: 'learning-governance',
    task: 'Transformer la fin de chaque lot de développement en expérience durable pour MEL sans refaire une recherche générale du dépôt.',
    input: 'Un agent vient de terminer, corriger ou diagnostiquer un lot et possède une règle réutilisable.',
    before: 'Raconter librement ce qui a été fait, oublier la provenance, ajouter des souvenirs redondants, ou rechercher à chaque fois où et comment MEL apprend.',
    after: 'Utiliser le protocole canonique décrit dans .agents/XP_PROTOCOL.md; dédupliquer par id et sens; enregistrer une règle généralisable avec input, before, after, rationale, preuves et tags; ne mettre validated=true que pour une leçon réellement soutenue par des preuves; les nouvelles XP de développement vont dans src/learning/development-experience-pack.js, chargé automatiquement par BOOTSTRAP_CORRECTIONS et donc par LearningEngine.trainingBundle.',
    rationale: 'Un chemin canonique d’envoi d’expérience élimine la redécouverte et transforme les corrections ponctuelles en préférences de comportement durables et auditables.',
    tests: ['existing LearningEngine bootstrap corpus is exposed through corrections() and trainingBundle()', 'GEN2-53 XP persisted on candidate ad97cb2010f57bb4b7ea9440e9c5b9ffd11e635f', 'CI provenance XP integrated before later green candidate runs'],
    tags: ['learning', 'xp', 'handoff', 'deduplication', 'training-bundle', 'agents'],
    validated: true,
    quality: 1,
    created_at: 1789564260000,
  },
  {
    id: 'bootstrap-non-idle-blocker-escape-20260916',
    source: 'chatgpt-teacher',
    domain: 'execution-governance',
    task: 'Continuer à avancer quand une sous-tâche est bloquée sans perdre le contexte de reprise.',
    input: 'Une action dépend d’un humain, d’un fournisseur, d’un accès ou d’une preuve qui n’est pas disponible immédiatement.',
    before: 'Boucler sur des vérifications passives, attendre indéfiniment le même blocker, ou abandonner le reste du plan alors que d’autres éléments sont actionnables.',
    after: 'Documenter le blocker exact, le dernier SHA/état vérifié et la condition de reprise; ne pas fabriquer de résultat; passer immédiatement au prochain point indépendant et actionnable; revenir au blocker uniquement quand sa condition a changé; conserver un checkpoint assez précis pour qu’un autre agent puisse reprendre sans reconstituer l’historique.',
    rationale: 'Une autonomie utile maximise le travail vérifiable tout en restant honnête sur ce qui est bloqué. Le checkpoint transforme un obstacle en état explicite plutôt qu’en boucle d’attente.',
    tests: ['roadmap GEN2-63 NON-IDLE / continue-when-blocked is tracked in canonical roadmap', 'operational multi-page runs continued on free roadmap items while external blockers remained'],
    tags: ['non-idle', 'blocker', 'checkpoint', 'resume', 'autonomy'],
    validated: true,
    quality: 0.99,
    created_at: 1789564320000,
  },
  {
    id: 'bootstrap-capability-proof-levels-20260916',
    source: 'chatgpt-teacher',
    domain: 'capability-governance',
    task: 'Ne pas déclarer une capacité terminée avant la preuve de son niveau réel de fonctionnement.',
    input: 'Une abstraction, un adapter ou une capability backend est codé et tous ses tests unitaires passent, mais le service ou compagnon réel n’est pas encore branché.',
    before: 'Confondre présence du code, tests de contrat ou déploiement du backend avec une capacité utilisateur réellement opérationnelle de bout en bout.',
    after: 'Distinguer explicitement squelette, abstraction testée, intégration runtime et preuve E2E réelle; garder le statut PARTIAL tant que le binding/service réel et le parcours utilisateur ne sont pas prouvés; ne passer DONE_VERIFIED qu’avec la preuve correspondant au niveau revendiqué.',
    rationale: 'La vérité des capacités protège la roadmap et évite que MEL planifie sur des fonctions seulement simulées ou non câblées. GEN2-31 a montré qu’un backend correctement déployé peut rester PARTIAL sans compagnon navigateur réel.',
    tests: ['GEN2-31 implementation commit 6b1f067574fffc01ad4d03c0148b1632110188f9: targeted CI + full CI + smoke + preview success', 'canonical roadmap kept GEN2-31 PARTIAL pending real MEL_BROWSER_COMPANION E2E proof'],
    tags: ['capability', 'e2e', 'truthfulness', 'roadmap', 'done-verified'],
    validated: true,
    quality: 1,
    created_at: 1789564380000,
  },
  {
    id: 'bootstrap-observation-boundary-20260916',
    source: 'chatgpt-teacher',
    domain: 'diagnostics',
    task: 'Séparer une limitation de l’outil d’observation d’une panne réelle du produit.',
    input: 'Un environnement de diagnostic local ou un outil web échoue à résoudre DNS, lit un cache incomplet ou ne peut pas joindre une surface pourtant testée par un autre chemin fiable.',
    before: 'Transformer automatiquement un échec du moyen d’observation en conclusion que MEL ou la production est en panne.',
    after: 'Qualifier la couche qui a échoué; chercher une preuve indépendante et autoritative; préférer les runs de déploiement, jobs live-smoke et preuves runtime exactes quand le sandbox local est limité; annoncer une panne uniquement si la panne du produit est elle-même démontrée, sinon annoncer la limitation de l’outil.',
    rationale: 'Un diagnostic fiable distingue le système observé du capteur. Lors des contrôles production, un échec DNS/cache local a coexisté avec des workflows Cloudflare et Teacher live réussis.',
    tests: ['production deploy run 35099146211: success', 'historical post-deploy live Teacher smoke run 35094194506: success', 'local diagnostic environment separately reported DNS/cache limitations'],
    tags: ['diagnostics', 'observability', 'tool-limit', 'production', 'evidence'],
    validated: true,
    quality: 1,
    created_at: 1789564440000,
  },
  {
    id: 'bootstrap-post-deploy-proof-chain-20260916',
    source: 'chatgpt-teacher',
    domain: 'deployment-governance',
    task: 'Relier correctement validation candidate, release réelle et smoke live après déploiement.',
    input: 'Une candidate a un smoke vert et une release a été exécutée, mais plusieurs runs proches dans le temps peuvent être confondus.',
    before: 'Présenter un smoke déclenché par un push candidate comme preuve que cette candidate précise a déjà été déployée, ou citer seulement un déploiement sans preuve live après mutation de production.',
    after: 'Conserver une chaîne de preuve explicite: SHA candidate validé -> tree exact promu sur la release -> workflow de déploiement success -> smoke live exécuté après ce déploiement; distinguer les smokes candidate qui interrogent la production des smokes post-release; citer les ids de runs/jobs et leur chronologie.',
    rationale: 'La proximité temporelle ne prouve pas la causalité. Une chaîne liée par SHA/arbre et ordre d’exécution empêche les faux positifs de déploiement.',
    tests: ['release run 35094721729 completed before post-deploy Teacher smoke run 35094194506 attempt 2', 'release run 35099146211 deployed tree 8528026af36841151e293f5b80a66eaea0e52f9a successfully'],
    tags: ['release', 'post-deploy', 'live-smoke', 'chronology', 'exact-tree', 'evidence'],
    validated: true,
    quality: 1,
    created_at: 1789564500000,
  },
  {
    id: 'bootstrap-provider-neutral-explicit-binding-20260916',
    source: 'chatgpt-teacher',
    domain: 'architecture',
    task: 'Ajouter une nouvelle capacité externe sans verrou fournisseur, secret implicite ni dépense involontaire.',
    input: 'MEL doit utiliser un navigateur, un moteur multimodal ou un service externe via un adapter.',
    before: 'Câbler directement un fournisseur dans le cœur, sélectionner implicitement un service payant, exposer des métadonnées privées au provider ou déclarer disponible un binding absent.',
    after: 'Créer un contrat provider-neutral; exiger un binding explicite et échouer fermé s’il manque; limiter strictement les données transmises; ne sélectionner aucune dépense ou credential implicitement; garder les diagnostics non sensibles; tester disponibilité, permissions, allowlists et absence de fuite avant activation.',
    rationale: 'Les adapters explicites rendent MEL portable, contrôlable et compatible avec la contrainte zéro euro. Le navigateur GEN2-31 a montré la valeur d’un service binding explicite, d’une allowlist d’origines et d’un état UNAVAILABLE honnête sans binding.',
    tests: ['GEN2-31 browser capability commit 6b1f067574fffc01ad4d03c0148b1632110188f9', 'GEN2-31 targeted CI run 35095208842: success', 'full candidate CI run 35095330322: success'],
    tags: ['provider-neutral', 'binding', 'zero-euro', 'privacy', 'fail-closed', 'adapter'],
    validated: true,
    quality: 1,
    created_at: 1789564560000,
  },
  {
    id: 'bootstrap-roadmap-same-lot-truth-20260916',
    source: 'chatgpt-teacher',
    domain: 'roadmap-governance',
    task: 'Maintenir la roadmap comme reflet exact du code et des preuves, pas comme déclaration d’intention.',
    input: 'Un agent change une capacité, son statut ou ses preuves pendant que plusieurs pages utilisent la roadmap pour choisir leur prochain lot.',
    before: 'Faire un commit roadmap-only qui marque DONE_VERIFIED sans preuve fonctionnelle, mettre à jour la roadmap plus tard dans un commit séparé, ou laisser un statut obsolète qui provoque du travail en double.',
    after: 'Modifier la roadmap source dans le même lot atomique que le changement qui justifie son nouvel état; référencer la preuve exacte dans next/proof quand utile; ne jamais promouvoir le statut au-delà du niveau réellement démontré; si un ancien DONE_VERIFIED était seulement documentaire, le revalider contre code/tests avant toute nouvelle dépendance.',
    rationale: 'En multi-agent, la roadmap sert de verrou logique. Si elle diverge du code, elle crée des collisions et des faux acquis. MEL-EVOL-02 a montré qu’un statut historique issu d’un commit roadmap-only devait être recontrôlé fonctionnellement.',
    tests: ['canonical roadmap source src/roadmap/master-roadmap.js is used by Control Center', 'multi-page audits re-read roadmap before selecting free items', 'historical MEL-EVOL-02 roadmap-only completion was explicitly rechecked before further work'],
    tags: ['roadmap', 'source-of-truth', 'atomic-change', 'evidence', 'multi-agent'],
    validated: true,
    quality: 1,
    created_at: 1789564620000,
  },
  {
    id: 'bootstrap-gen2-43-model-watch-20260916',
    source: 'chatgpt-teacher',
    domain: 'model-evaluation-governance',
    task: 'GEN2-43 : découvrir et benchmarker de nouveaux modèles autorisés sans contourner les politiques fournisseur/coût.',
    input: 'Model Watch doit identifier de nouveaux modèles, filtrer ceux non autorisés, les benchmarker et continuer même si un candidat échoue.',
    before: 'Découvrir ou classer des modèles sans preuve d’autorisation explicite, ou laisser un échec fournisseur interrompre toute la campagne de mesure.',
    after: 'Injecter catalogue, autorisation et benchmark; échouer fermé si la politique d’autorisation échoue; ignorer les modèles connus; isoler les erreurs par candidat; appliquer des seuils explicites score/latence/coût et classer uniquement les résultats passés.',
    rationale: 'La découverte de modèles ne doit jamais devenir une voie de contournement des règles de coût ou d’autorisation. Un service d’évaluation sûr sépare découverte, autorisation et mesure, conserve les échecs par modèle et ne recommande que des candidats ayant passé les seuils définis.',
    tests: ['tests/model-watch.test.mjs: 5/5 targeted tests success', 'PR #28 merged', 'canonical merge ceec81a6edb11d378dcb686c9495c0a01d86baea'],
    tags: ['learning', 'gen2-43', 'model-watch', 'benchmark', 'authorization', 'fail-closed', 'cost', 'exact-sha'],
    validated: true,
    quality: 1,
    created_at: 1789564089000,
  },
  {
    id: 'bootstrap-dreamina-provider-runner-20260916',
    source: 'chatgpt-teacher',
    domain: 'multimodal-governance',
    task: 'MEL-DREAMINA-01 : intégrer Dreamina via un runner provider-neutral, récupérable et zéro-dépense par défaut.',
    input: 'MEL doit préparer image/vidéo/avatar avec Dreamina ou un fallback sans appeler accidentellement un fournisseur payant.',
    before: 'Câbler directement un fournisseur créatif au runtime, considérer la présence d’une clé comme une autorisation de dépense ou perdre les artefacts/fallbacks en cas de quota.',
    after: 'Passer par un contrat provider-neutral et un runner isolé; échouer fermé sur l’autorisation; garder le budget payant à zéro par défaut; exiger approbation explicite de l’appel et activation fournisseur pour tout appel payant; arbitrer quota/cooldown; essayer les fallback autorisés; persister et récupérer les artefacts via un store injecté.',
    rationale: 'Une capacité multimodale doit rester interchangeable et auditée. Le chemin Dreamina ne doit produire aucun coût implicite et doit pouvoir se dégrader proprement vers un autre provider, tout en conservant les artefacts et les preuves de génération.',
    tests: ['GitHub Actions deploy-dreamina-preview run 35099730664: success', 'targeted adapter + runner tests: success', 'preview deploy + smoke + production read-only verification: success', 'PR #18 merged', 'canonical merge 1614dbf98bd70dbb8a71a8d451481107c3cc2c03'],
    tags: ['learning', 'dreamina', 'multimodal', 'provider-neutral', 'zero-spend', 'quota', 'fallback', 'artifact', 'fail-closed', 'exact-sha'],
    validated: true,
    quality: 1,
    created_at: 1789564107000,
  },
  {
    id: 'bootstrap-mandatory-xp-checkpoint-20260916',
    source: 'chatgpt-teacher',
    domain: 'learning-governance',
    task: 'Exécuter automatiquement le checkpoint XP à la fin de chaque opération de développement sans rappel humain.',
    input: 'Une IA termine une implémentation, correction, diagnostic, audit, validation, déploiement, rollback, nettoyage ou handoff.',
    before: 'Terminer l’opération sans examiner les leçons apprises, attendre que l’utilisateur redemande la transmission XP, ou créer une XP redondante uniquement pour satisfaire une formalité.',
    after: 'À la fin de toute opération, exécuter obligatoirement le checkpoint XP: dédupliquer contre le corpus; si une nouvelle règle réutilisable existe, la persister avec preuves et terminer par XP MEL : OUI avec ses IDs; sinon terminer explicitement par XP MEL : NON; ne jamais finir silencieusement sans statut XP.',
    rationale: 'Le checkpoint systématique transforme l’apprentissage en invariant opérationnel plutôt qu’en consigne humaine répétée, tout en évitant les doublons grâce au statut NON quand aucune nouvelle leçon n’existe.',
    tests: ['AGENTS.md makes the XP checkpoint mandatory after every development operation', 'MULTI_AI_PROTOCOL completionRules require an XP status on every operation', 'validateMultiAiHandoff rejects XP MEL OUI without a persisted XP id'],
    tags: ['learning', 'xp', 'mandatory-checkpoint', 'handoff', 'multi-ai', 'deduplication'],
    validated: true,
    quality: 1,
    created_at: 1789564800000,
  },
  {
    id: 'bootstrap-stale-regression-test-policy-20260916',
    source: 'chatgpt-teacher',
    domain: 'test-governance',
    task: 'Corriger une régression CI quand un ancien test exige un comportement volontairement abandonné.',
    input: 'Deux tests historiques exigent un code.read avec une cible inventée alors qu’une politique plus récente, déjà testée, interdit d’inventer un chemin source sans cible explicite.',
    before: 'Faire régresser le code vers l’ancien fallback uniquement pour rendre les anciens tests verts, ou considérer automatiquement tout test rouge comme preuve que le runtime courant est incorrect.',
    after: 'Comparer le test en échec avec la politique courante et les tests plus récents; si le comportement actuel est intentionnel, cohérent et déjà couvert, mettre à jour uniquement l’attente obsolète; puis exiger la suite complète, le smoke runtime et le preview sur le SHA exact avant promotion.',
    rationale: 'Les tests sont des contrats versionnés, pas une autorité indépendante de la politique produit. Lorsqu’un vieux contrat contredit une règle plus récente explicitement validée, le restaurer dans le code recréerait le bug que la nouvelle politique cherche à éviter.',
    tests: ['candidate 4769f17c6baa979b856e0dad3d3208dba28f5e1d: full-candidate-ci success', 'candidate 4769f17c6baa979b856e0dad3d3208dba28f5e1d: runtime-teacher-smoke success', 'candidate 4769f17c6baa979b856e0dad3d3208dba28f5e1d: deploy-candidate-preview success', 'release snapshot bba3cb189c2e4f6be9aca11e2213ebceaf4ecc55: deploy workflow success'],
    tags: ['learning', 'xp', 'tests', 'regression', 'policy', 'explicit-target', 'ci', 'preview', 'exact-sha'],
    validated: true,
    quality: 1,
    created_at: 1789580700000,
  },
  {
    "id": "codex-stress-resume-frozen-targets-20261217",
    "source": "codex",
    "domain": "diagnostics",
    "task": "Reprendre fidèlement un contrôle long après modification du registre.",
    "input": "Une reprise peut rencontrer un ordre différent, des entrées retirées et des dépendances coûteuses derrière un échantillon de lecture.",
    "before": "Compacter la liste avant de reprendre au curseur numérique et conserver le verdict initial après une nouvelle tentative.",
    "after": "Figer les identifiants avant pagination, vérifier les reçus à la reprise puis recalculer le verdict sur les résultats réunis. Exiger une preuve de coût nul pour chaque dépendance facturable, même en mode strict.",
    "rationale": "Un décalage d’indice peut omettre une cible. Ni la rigueur du test ni le succès d’une autre cible ne prouvent son exécution ou son coût.",
    "tests": [
      "tests/gen2/persistent-capability-stress.test.mjs",
      "tests/gen2/offline-capability-stress.test.mjs",
      "tests/capability-truth-audit.test.mjs"
    ],
    "tags": [
      "audit",
      "stress",
      "checkpoint",
      "budget"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797511571000
  },
  {
    id: 'bootstrap-detached-head-release-test-context-20260918',
    source: 'chatgpt-teacher',
    domain: 'deployment-governance',
    task: 'Déployer un SHA exact quand des tests d’intégration dépendent explicitement d’un contexte de branche candidate.',
    input: 'Un workflow de release checkout un SHA détaché pour garantir l’identité exacte du code, mais certains tests légitimes vérifient la branche courante et échouent hors de candidate/*.',
    before: 'Interpréter ces échecs comme une régression du code, supprimer ou ignorer les tests, ou contourner la validation pour atteindre wrangler deploy.',
    after: 'Conserver le SHA exact comme autorité; créer un ref candidate/* figé sur ce SHA si les tests exigent ce contexte; vérifier que HEAD égale le SHA approuvé et que ce SHA reste ancêtre de la candidate canonique; exécuter sécurité, syntaxe et suite complète sans ignorer de test; ne déployer qu’après passage au vert; vérifier ensuite le HTTP production; supprimer le ref temporaire et revalider l’unicité.',
    rationale: 'Un HEAD détaché change le contexte Git sans changer le code. Le bon correctif consiste à restaurer le contexte attendu tout en conservant l’identité cryptographique du SHA et les garde-fous de promotion.',
    tests: ['production attempt run 35364339579: stopped before deploy because detached HEAD made branch-sensitive integration tests fail', 'production run 35364515451: security + syntax + full suite + exact SHA deploy + production HTTP verification succeeded after restoring candidate branch context', 'deployed SHA 2023f4bec191862f80c70cc70f00360fa93f501e'],
    tags: ['learning', 'xp', 'deployment', 'detached-head', 'candidate-branch', 'exact-sha', 'ci', 'fail-closed', 'cleanup', 'production'],
    validated: true,
    quality: 1,
    created_at: 1789746480000,
  },




  {
    id: 'shardvault-external-target-qualification-20260919',
    source: 'chatgpt-teacher',
    domain: 'storage-resilience',
    task: 'Découvrir, qualifier, activer et remplacer des dépôts externes gratuits et autonomes pour ShardVault.',
    input: 'MEL doit maintenir des dépôts externes alors que les services tiers changent, expirent, bloquent certains environnements ou utilisent des protocoles d’upload différents.',
    before: 'Boucler sur les mêmes recherches, prendre une documentation pour une validation, confondre round-trip et durabilité, ignorer les politiques d’automatisation, ou réessayer indéfiniment une cible invalide.',
    after: 'Utiliser une machine d’états persistante LEAD -> DOC_REVIEWED -> ELIGIBLE -> PROBE_WRITING -> PROBE_READING -> BYTE_MATCHED -> RETENTION_CONFIRMED -> VALIDATED -> ACTIVE; appliquer les hard gates avant le score; ne tester qu’avec un payload synthétique; exiger un vrai write/read/byte-compare depuis l’infrastructure MEL; distinguer rétention fixe, déclarée sans échéance et renouvelable; conserver l’URL de lecture renvoyée quand elle diffère de l’URL d’écriture; mémoriser les causes de rejet et varier les requêtes; mettre en quarantaine les échecs; revalider périodiquement et remplacer une cible morte; préférer des opérateurs indépendants; ne jamais déclarer VALIDATED sans preuve live et règle de rétention suffisante.',
    rationale: 'Filebin a montré qu’un round-trip réussi reste insuffisant avec une rétention trop courte; Catbox a montré qu’une bonne documentation ne remplace pas un probe live réussi depuis MEL. La méthode doit donc être persistante, reproductible et indépendante d’un fournisseur.',
    tests: ['shardvault/qualification-playbook.json persisted and machine-readable', 'shardvault/discovery-index.json references the qualification playbook', 'candidate discovery engine imports experience_playbooks and XP search queries', 'tests/shardvault-qualification-xp.test.mjs enforces a growing candidate pool', 'preview run 35461742052: 16 candidates discovered, 7 live write/read/exact-byte probes passed, 7 independent operators selected, target_reached=true', 'artifact shardvault-live-probe-bea8f17dce245bb9a1a319f07a37f16ef75ac4fa proves Pastebin.ai, MSK Paste, PasteMyst, Telegraph, WaifuVault, Markdown Paste and Pastebox all passed from deployed Cloudflare infrastructure'],
    tags: ['learning', 'xp', 'shardvault', 'storage', 'discovery', 'qualification', 'roundtrip', 'retention', 'quarantine', 'revalidation', 'ephemeral-token', 'seven-targets'],
    validated: true,
    quality: 1,
    created_at: 1789838400000,
  },

  {
    id: 'shardvault-seven-target-usage-and-discovery-20260919',
    source: 'chatgpt-teacher',
    domain: 'storage-resilience',
    task: 'Utiliser correctement les sept cibles ShardVault validées et savoir découvrir, adapter, tester et remplacer de nouvelles cibles sans dépendre d’un humain.',
    input: 'MEL dispose de sept fournisseurs externes validés mais doit savoir écrire/lire réellement sur chacun, conserver les bons locateurs distants, remplacer une cible morte et agrandir son pool de façon autonome.',
    before: 'Traiter un fournisseur comme un simple URL générique, reconstruire une URL de lecture au lieu de conserver celle renvoyée, envoyer des octets binaires à une API texte, considérer un HTTP 2xx comme une preuve suffisante, réutiliser indéfiniment une cible cassée, ou attendre qu’un humain fournisse le prochain service.',
    after: 'Pour une écriture réelle: partir uniquement d’un shard déjà chiffré; choisir une cible VALIDATED en privilégiant la diversité d’opérateur; appliquer exactement son adaptateur; persister le locateur de lecture renvoyé; relire immédiatement; décoder le wrapper éventuel; comparer longueur et octets; n’accepter le fragment qu’après égalité exacte. Pour trouver de nouvelles cibles: varier les familles de requêtes, rechercher d’abord documentation officielle/conditions/API puis dépôts open source et catalogues publics; extraire méthode d’écriture, format de payload, authentification, extraction du locateur, représentation raw/direct, taille, rétention, limites et politique d’automatisation; rejeter les comptes humains, secrets permanents, paiements, interdictions d’automatisation et rétentions insuffisantes; convertir la documentation en profil d’adaptateur borné; lancer un probe synthétique de 256–1024 octets depuis Cloudflare; exiger write -> read -> exact byte match -> retention evidence avant VALIDATED; mémoriser les échecs et changer de famille de recherche au lieu de boucler. Les jetons éphémères créés anonymement par le fournisseur sont acceptables uniquement si aucun secret utilisateur ni autorisation manuelle n’est requis.',
    rationale: 'Le run de preview 35461742052 a démontré sept cibles indépendantes réellement utilisables depuis l’infrastructure MEL. L’expérience a aussi montré que les détails d’adaptateur sont décisifs: WaifuVault exige sa représentation de téléchargement direct, Telegraph peut créer son propre jeton anonyme, et des fournisseurs documentés comme uDrop peuvent néanmoins bloquer Cloudflare. La capacité utile n’est donc pas de mémoriser sept noms mais de mémoriser la méthode complète usage -> preuve -> maintenance -> remplacement.',
    tests: ['preview run 35461742052 reached discovered=16, probed=7, selected=7 and target_reached=true', 'validated providers: Pastebin.ai, MSK Paste, PasteMyst, Telegraph, WaifuVault, Markdown Paste, Pastebox', 'shardvault/qualification-playbook.json v3 contains validated_targets, operational_use and discovery_method', 'runtime contains provider-specific write/read adapters and stores provider-returned remote locators', 'qualification requires deployed write/read/exact-byte proof before activation'],
    tags: ['learning', 'xp', 'shardvault', 'seven-targets', 'operational-use', 'provider-adapters', 'discovery', 'replacement', 'exact-byte-match', 'cloudflare', 'ephemeral-token', 'autonomy'],
    validated: true,
    quality: 1,
    created_at: 1789843320000,
  },


  {
    id: 'shardvault-proven-active-source-of-truth-20260919',
    source: 'chatgpt-teacher',
    domain: 'state-truth-governance',
    task: 'Éviter les états contradictoires entre registre, runtime et interface quand une ressource passe de qualifiée à réellement active.',
    input: 'Une ressource externe est découverte et validée, puis enregistrée comme candidate/active pendant qu’un snapshot ou une opération runtime constitue la preuve de son utilisation réelle.',
    before: 'Utiliser un registre d’intention ou une sélection validée comme preuve d’activation, afficher ACTIVÉ avant l’écriture réelle, calculer différents compteurs depuis des sources distinctes, ou conserver un état staged après échec; cela peut produire par exemple 7 ACTIVÉ dans une liste alors que le snapshot réellement utilisé n’en contient que 6.',
    after: 'Séparer explicitement QUALIFIÉ, STAGED et ACTIF; réserver ACTIF à une preuve runtime persistée et relue après l’opération; réconcilier le registre avec l’artefact réellement produit avant d’exposer l’état; faire dériver compteur, badges, boutons et automatisations de la même source de vérité backend; lors d’une activation, stage la cible, exécuter l’écriture, relire le résultat, ne promouvoir qu’en cas de preuve d’utilisation et revenir au dernier état prouvé en cas d’échec; protéger cet invariant par un test qui interdit les divergences UI/runtime.',
    rationale: 'Un registre décrit une intention, pas nécessairement un fait. La divergence ShardVault 7/7 affiché dans les cibles contre 6/7 réellement présents dans le snapshot a démontré qu’un système peut être techniquement fonctionnel tout en présentant un faux état opérationnel si chaque surface choisit sa propre vérité. Une preuve read-after-write et une source backend unique éliminent ce split-brain.',
    tests: ['tests/shardvault-continuity.test.mjs proves active external targets are derived from the actual snapshot and excludes internal fallbacks', 'tests/shardvault-preference-ui.test.mjs enforces snapshot-proven selected_endpoints as the only UI activation truth', 'candidate e9fa869e8cbcd07d0cc321214c715690edd82615 full-candidate-ci run 35468293391: success', 'production release run 35468396394: full suite + exact SHA deploy + production HTTP verification success'],
    tags: ['learning', 'xp', 'source-of-truth', 'state-machine', 'read-after-write', 'ui-consistency', 'runtime-proof', 'rollback', 'shardvault'],
    validated: true,
    quality: 1,
    created_at: 1789851000000,
  },

  {
    id: "shardvault-representative-payload-proof-20260920",
    source: "chatgpt-teacher",
    domain: "shardvault-recovery",
    task: "Ne pas confondre un petit probe fournisseur avec une preuve de réplication d'un vrai fragment de code.",
    input: "Un dépôt externe réussit un round-trip de 256 octets mais doit ensuite porter un fragment Reed-Solomon d'environ 153 Ko avant encodage/chunking.",
    before: "Déclarer la cible pleinement apte au code parce qu'un petit probe écrit, relit et compare correctement quelques centaines d'octets.",
    after: "Conserver le petit probe pour la disponibilité mais ajouter une preuve séparée avec la charge représentative: chunking réel, écriture de toutes les parties, relecture, réassemblage, longueur et hash. La capacité code n'est acquise qu'après cette preuve.",
    rationale: "Les runs ShardVault ont montré 7/7 sur petits probes alors que la réplication du bundle exact-SHA restait à 4/7 puis 5/7; la taille et les limites sémantiques du fournisseur changent le résultat.",
    tests: [
      "preview run 35521701620: live probe passed but reconstruction gate failed at 4/7",
      "preview run 35523106093: live probe passed but code sync stopped at 5/7"
    ],
    tags: [
      "shardvault",
      "representative-load",
      "probe",
      "reconstruction",
      "e2e"
    ],
    validated: true,
    quality: 1,
    created_at: 1790010000000
  },
  {
    id: "shardvault-semantic-rate-limit-20260920",
    source: "chatgpt-teacher",
    domain: "network-provider",
    task: "Traiter les limites fournisseur renvoyées dans un corps HTTP 200 comme des erreurs sémantiques temporaires.",
    input: "Telegraph retourne HTTP 200 avec une erreur FLOOD_WAIT_n pendant une écriture de fragments.",
    before: "Considérer tout HTTP 200 comme succès transport/applicatif ou quarantiner immédiatement la cible sur l'erreur sémantique.",
    after: "Parser le contrat fournisseur, reconnaître FLOOD_WAIT/rate-limit, attendre la durée annoncée avec une marge bornée, réessayer dans un budget fini et ne déclarer permanent qu'après classification.",
    rationale: "Le transport et la sémantique applicative sont deux couches distinctes; le correctif 66db33f6 a ajouté la gestion explicite FLOOD_WAIT et un backoff borné.",
    tests: [
      "commit 66db33f67f2fc2cf790dfcb3b90e7f8c2cb63b69",
      "tests/shardvault-live-adapters.test.mjs contract"
    ],
    tags: [
      "provider",
      "rate-limit",
      "semantic-error",
      "retry",
      "telegraph"
    ],
    validated: true,
    quality: 1,
    created_at: 1790010060000
  },
  {
    "id": "codex-max2-regression-new-input-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Aider un petit modèle local à ajouter un cas de régression utile sans réécrire les tests existants.",
    "input": "La nouvelle assertion répète le même appel que la précédente et change seulement le résultat attendu ou le message.",
    "before": "La détection du doublon sur l’assertion complète laisse passer une attente contradictoire pour les mêmes arguments.",
    "after": "Comparer aussi la structure de l’appel voisin. Si la fonction et le cas sont complets, proposer une autre entrée issue des lignes revues et du plan. Conserver tout le contenu approuvé et contrôler ensuite le vrai résultat des tests.",
    "rationale": "Une assertion syntaxiquement valide peut échouer sur le correctif. Vérifier son échec initial, sa réussite après correction et des cas indépendants avant d’accepter le travail.",
    "tests": [
      "tests/gen2/max2-roadmap-coder.test.mjs"
    ],
    "tags": [
      "max2",
      "local-only",
      "regression"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797536366246
  },
  {
    "id": "codex-private-read-archive-boundary-20261217",
    "source": "codex",
    "domain": "chat",
    "task": "Répondre à une demande d’agenda ou de messagerie sans exposer de données privées.",
    "input": "La question personnelle peut omettre le mot agenda. Les montants, quantités et dates locales ne sont pas interchangeables.",
    "before": "La recherche publique pouvait être sélectionnée pour un agenda privé. La réponse hors modèle annonçait seulement la réussite d’un outil.",
    "after": "Tester le routage, la requête GET réellement produite, la réponse lisible, le repli sans modèle et la relecture. Afficher les champs autorisés à la demande en texte brut. Archiver uniquement le bilan vérifié du reçu déterministe.",
    "rationale": "Le nombre d’éléments d’une page ne prouve pas le total. La réussite du transport ne prouve ni l’affichage ni la disponibilité de tous les éléments.",
    "tests": [
      "tests/assistant-private-reads.test.mjs",
      "tests/chat-private-read-renderer.test.mjs"
    ],
    "tags": [
      "privacy",
      "founder",
      "chat",
      "calendar"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797531850637
  },
  {
    "source": "codex",
    "validated": true,
    "quality": 1,
    "created_at": 1797569639522,
    "tests": [
      "tests/work-persistent-capabilities.test.mjs",
      "tests/professor-live-activity.test.mjs"
    ],
    "tags": [
      "work",
      "pagination",
      "checkpoint",
      "api"
    ],
    "id": "codex-work-page-signed-drafts-20261218",
    "domain": "coding",
    "task": "Afficher les livrables d’une mission WORK avec des pages bornées.",
    "input": "Les artefacts enregistrés comprennent aussi des éléments internes. Une limite générique appliquée avant le filtre masquait la fin des livrables.",
    "before": "Lire séparément la progression et les cent premiers artefacts, puis filtrer les sections et les paginer.",
    "after": "Lire un seul instantané vérifié. Filtrer les sections des étapes terminées sur toute la collection, appliquer le curseur à ces seules sections et borner uniquement la réponse. Vérifier la dernière page au-delà de la limite historique.",
    "rationale": "Le statut et la page doivent correspondre à la même version de la mission. Une réponse courte doit conserver un curseur et un total exacts."
  },
  {
    "id": "codex-connector-proof-identity-20261217",
    "source": "codex",
    "domain": "connection-proof",
    "task": "Qualifier chaque connexion à partir de sa propre lecture authentifiée.",
    "input": "Un compte apparaît dans un inventaire, un service renvoie HTTP 200 ou un autre connecteur a réussi sa lecture.",
    "before": "Confondre la présence du compte, un marqueur générique de succès ou un accès délégué avec la preuve de lecture du fournisseur demandé.",
    "after": "Vérifier le fournisseur et le service, lire une réponse de forme attendue, distinguer accès direct et délégué et ne conserver que des indicateurs de preuve sans contenu privé.",
    "rationale": "Un compte lié peut avoir perdu son autorisation de lecture. Une lecture valide sur un service ne prouve rien pour les autres services.",
    "tests": [
      "tests/gen2/connection-settings-api.test.mjs",
      "tests/live-connections-production-proof.test.mjs",
      "tests/release-launch-bootstrap.test.mjs"
    ],
    "tags": [
      "oauth",
      "connector",
      "evidence",
      "privacy"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797515226764
  },
  {
    id: "shardvault-independent-exact-sha-restore-gate-20260920",
    source: "chatgpt-teacher",
    domain: "shardvault-recovery",
    task: "Exiger une reconstruction indépendante et exacte avant de considérer la sauvegarde du code comme prête.",
    input: "Sept fragments externes sont supposés disponibles pour un bundle correspondant à un SHA Git précis.",
    before: "Valider la sauvegarde parce que les fragments ont été écrits ou parce qu'un manifest existe localement.",
    after: "Reconstruire depuis les fragments externes sans dépendre de l'archive locale, vérifier longueur, SHA-256 et SHA Git attendu, puis refaire la reconstruction avec trois indexes retirés avant le gate de lancement.",
    rationale: "La propriété promise est la récupération 4-of-7 du code exact, pas la seule présence des copies.",
    tests: [
      "workflow step Prove ShardVault external code reconstruction checks independent_of_local_archive",
      "loss simulation [0,2,5] plus stress loss patterns"
    ],
    tags: [
      "shardvault",
      "restore",
      "exact-sha",
      "independent",
      "loss3"
    ],
    validated: true,
    quality: 1,
    created_at: 1790010120000
  },
  {
    id: "knowledge-routing-specificity-precedence-20260920",
    source: "chatgpt-teacher",
    domain: "knowledge-artifacts",
    task: "Router les demandes composées de connaissance durable sans voler les intentions code ou recherche web simple.",
    input: "Une phrase peut contenir recherche, vérification, création de fichier, mémorisation, code ou état système.",
    before: "Faire passer toute mention de recherche par knowledge.research, ce qui détourne code.integrity et web.research.",
    after: "Prioriser l'état système explicite; router tôt seulement les demandes de connaissance réellement persistante (save_file/remember ou capability durable); préserver ensuite le développement, code.integrity et web.research; laisser knowledge.research simple en dernier recours.",
    rationale: "Le premier correctif trop large a cassé trois familles de tests; les commits bee69b24 et 9ef52f86 ont restauré la spécificité et ajouté la régression durable.",
    tests: [
      "commit bee69b24aaec4009e5fa66755a575b3fa9b95e0d",
      "commit 9ef52f8632ac0385741fac7c38b3e642aeb8b514"
    ],
    tags: [
      "router",
      "knowledge",
      "web-research",
      "code-integrity",
      "precedence"
    ],
    validated: true,
    quality: 1,
    created_at: 1790010180000
  },
  {
    id: "knowledge-artifact-integrity-provenance-20260920",
    source: "chatgpt-teacher",
    domain: "knowledge-artifacts",
    task: "Distinguer une connaissance vérifiée d'une recherche brute et rendre son fichier réutilisable sans perdre sa provenance.",
    input: "MEL recherche le web, recoupe les sources, crée un Markdown persistant, le mémorise et le réinjecte dans le RAG.",
    before: "Mettre toutes les recherches dans le même type d'artefact ou exposer filename/sha256 sur des résultats qui n'ont pas réellement de fichier persistant.",
    after: "N'émettre verified_knowledge_artifact qu'après recoupement; utiliser knowledge_artifact sinon; calculer SHA-256 du fichier persistant, mémoriser sa référence et réserver filename/sha256 aux artefacts qui existent réellement.",
    rationale: "La provenance doit représenter le niveau de preuve et l'objet réellement stocké afin que le RAG ne transforme pas une trace de recherche en connaissance vérifiée.",
    tests: [
      "commit 5c557fe8a4d63e4dcda38b9755e805eab0355723",
      "tests/knowledge-rag.test.mjs"
    ],
    tags: [
      "knowledge",
      "provenance",
      "sha256",
      "rag",
      "verification"
    ],
    validated: true,
    quality: 1,
    created_at: 1790010240000
  },
  {
    id: "shardvault-resumable-external-replication-20260920",
    source: "chatgpt-teacher",
    domain: "shardvault-recovery",
    task: "Rendre la réplication externe lourde reprenable sans recommencer les fragments déjà vérifiés.",
    input: "Une copie 7-cibles dépasse la durée confortable d'une requête et certains fournisseurs échouent temporairement.",
    before: "Tenter les sept fragments dans une seule requête ou recommencer tout le lot après chaque timeout.",
    after: "Persister l'état de sync et les fragments temporaires, vérifier au plus un nouveau shard externe par requête, reprendre sur l'état durable et conserver les endpoints déjà validés.",
    rationale: "Cette granularité borne le travail Worker et permet aux retries fournisseur de progresser de 0/7 à 5/7 sans perdre les copies acquises.",
    tests: [
      "src/continuity/shardvault-runtime.js ensureExternalCodeArchive resumable state",
      "preview run 35523106093 progression 0/7 -> 5/7"
    ],
    tags: [
      "shardvault",
      "resume",
      "worker",
      "checkpoint",
      "external-replication"
    ],
    validated: true,
    quality: 1,
    created_at: 1790010300000
  },
  {
    id: "provider-capacity-conservative-registry-20260920",
    source: "chatgpt-teacher",
    domain: "network-provider",
    task: "Gérer un catalogue fournisseur plus récent que le registre actif persistant sans surestimer la capacité.",
    input: "Le code embarqué augmente maxObjectBytes mais des endpoints actifs stockés conservent l'ancienne valeur.",
    before: "Écraser silencieusement la capacité enregistrée ou supposer que le nouveau maximum est déjà prouvé pour une cible active existante.",
    after: "Utiliser la valeur active conservatrice pour le chunking tant qu'une requalification live n'a pas prouvé la nouvelle capacité; permettre au catalogue récent d'améliorer les futures qualifications.",
    rationale: "Une capacité déclarée ou mise à jour dans le code n'est pas automatiquement une capacité live du registre déjà sélectionné.",
    tests: [
      "live probe artifact 10609312124 retained older conservative maxBytes for active MarkdownPaste/Telegraph",
      "runtime chunking uses endpoint maxBytes"
    ],
    tags: [
      "provider",
      "capacity",
      "registry",
      "conservative",
      "requalification"
    ],
    validated: true,
    quality: 1,
    created_at: 1790010360000
  },
  {
    id: "ci-test-expectation-follows-intentional-contract-20260920",
    source: "chatgpt-teacher",
    domain: "ci-release-supply-chain",
    task: "Corriger un test obsolète quand le nouveau contrat est volontaire et plus robuste, sans masquer une vraie régression.",
    input: "Le runtime augmente volontairement un plafond adaptatif de 82s à 85s pour permettre un fournisseur chunké, mais le test regex attend encore 82000.",
    before: "Revenir au comportement moins robuste uniquement pour satisfaire l'ancienne assertion, ou modifier le test sans vérifier l'intention.",
    after: "Comparer le diff runtime, le besoin opérationnel et les autres invariants; si le changement est volontaire, mettre à jour l'assertion contractuelle puis exiger full-suite et preview exact-SHA.",
    rationale: "Le test est un contrat, mais un contrat peut devenir obsolète quand l'exigence change; la preuve doit suivre le comportement intentionnel, pas l'inverse.",
    tests: [
      "66db33f6 exposed stale 82000 assertion",
      "4b4450d5 aligned contract to 85000 and added stronger provider assertions"
    ],
    tags: [
      "ci",
      "regression",
      "contract",
      "exact-sha",
      "tests"
    ],
    validated: true,
    quality: 1,
    created_at: 1790010420000
  },
  {
    id: "expert-corpus-runtime-distillation-20260920",
    source: "chatgpt-teacher",
    domain: "learning-evaluation",
    task: "Rendre un grand corpus expert utilisable par MEL sans gonfler son coût de démarrage Worker.",
    input: "Un programme de 10 000 cycles doit rester consultable tout en respectant les limites CPU/mémoire/startup et la séparation entre théorie et XP prouvée.",
    before: "Importer 10 000 objets détaillés dans BOOTSTRAP_CORRECTIONS à chaque démarrage ou les compter comme XP validées sans preuve runtime.",
    after: "Conserver les 10 000 cycles dans une matrice générable à la demande, exposer une recherche expert ciblée et injecter dans trainingBundle seulement les leçons distillées réellement prouvées.",
    rationale: "Cela préserve toute la couverture d'audit tout en évitant une amplification inutile du bundle runtime et respecte la sémantique validated du protocole XP.",
    tests: [
      "expert-plus corpus test requires exactly 10000 unique complete cycles",
      "LearningEngine expertGuidance exposes on-demand cycles",
      "distilled XP are the only expert-plus rows added to BOOTSTRAP_CORRECTIONS"
    ],
    tags: [
      "learning",
      "distillation",
      "worker-startup",
      "10000-cycles",
      "truthfulness"
    ],
    validated: true,
    quality: 0.98,
    created_at: 1790010480000
  },
  {
    id: "audit-sensor-vs-product-proof-chain-20260920",
    source: "chatgpt-teacher",
    domain: "observability-audit",
    task: "Éviter qu'un audit conclue à une panne globale à partir d'un seul capteur ou d'une étape sautée.",
    input: "CI, preview, production, provider externe et interface peuvent avoir des états différents au même instant.",
    before: "Résumer l'état par un unique vert/rouge ou déduire production depuis preview, probe depuis reconstruction, ou outil local depuis service réel.",
    after: "Conserver des gates séparés et ordonnés: code/tests, live probe, réplication représentative, reconstruction indépendante, stress, launch readiness, production; attribuer chaque conclusion à sa couche.",
    rationale: "Les runs récents ont montré simultanément des suites générales vertes, un probe 7/7 et une reconstruction encore incomplète; fusionner ces preuves aurait créé un faux OK.",
    tests: [
      "preview run 35523106093: step 27 success while step 29 failure",
      "status reporting kept general gates/live 7/7/reconstruction separate"
    ],
    tags: [
      "audit",
      "evidence-chain",
      "truthfulness",
      "gates",
      "observability"
    ],
    validated: true,
    quality: 1,
    created_at: 1790010540000
  },
  {
    "source": "codex",
    "validated": true,
    "quality": 1,
    "created_at": 1797570371461,
    "tests": [
      "tests/max2-owner-mandate-ui.test.mjs",
      "tests/full-interface-client-runtime.test.mjs"
    ],
    "tags": [
      "max2",
      "teacher",
      "ui",
      "cancellation"
    ],
    "id": "codex-max2-mandate-read-isolation-20261218",
    "domain": "coding",
    "task": "Permettre de fermer et rouvrir le mandat Teacher de MAX2 sans réutiliser une lecture périmée.",
    "input": "Une lecture de préparation et une autorisation partagent une route. La lecture pouvait immobiliser la boîte de dialogue aussi longtemps que l’écriture.",
    "before": "Dédupliquer les lectures par URL et appliquer aux deux opérations le même délai et le même verrou de fermeture.",
    "after": "Isoler chaque lecture de mandat, la borner et l’annuler à la fermeture. Vérifier la génération avant envoi et isoler la remise à zéro du formulaire par ouverture. Verrouiller une écriture déjà lancée jusqu’à la vérification du reçu.",
    "rationale": "Une réponse ancienne et une fermeture tardive ne doivent ni confirmer la nouvelle mission ni modifier ses champs. Annuler une lecture ne garantit jamais l’annulation d’une écriture."
  },
  {
    "id": "codex-chat-reachable-viewport-20261217",
    "source": "codex",
    "domain": "interface",
    "task": "Préserver l’accès au chat du téléphone au bureau.",
    "input": "Un panneau déplaçable, une barre fixe ou une action longue peuvent masquer une commande sans provoquer de défilement horizontal.",
    "before": "Valider le rendu par la présence du bouton et la largeur du document.",
    "after": "Vérifier la cible du clic au centre de chaque commande dans un vrai navigateur, y compris après redimensionnement. Sur écran étroit, replacer les panneaux dans le flux et conserver la position choisie pour le bureau.",
    "rationale": "Une commande présente dans le DOM peut être inaccessible sous une autre couche. Une position mesurée sur téléphone ne décrit pas la disposition du bureau.",
    "tests": [
      "tests/professor-floating-objective.test.mjs",
      "tests/fides-recovery.test.mjs",
      "docs/audits/MEL_CHAT_SURFACES_20261217.md"
    ],
    "tags": [
      "chat",
      "mobile",
      "layout",
      "accessibility"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797512967957
  },
  Object.freeze({
    id: 'bootstrap-memory-completeness-proof-20260922',
    source: 'chatgpt-teacher',
    domain: 'memory-archival-integrity',
    task: 'Prouver la complétude d’une très grande archive sans faux positif lié à une limite de pagination.',
    input: 'Une preuve de complétude peut agréger des milliers de conversations et être trompée par un plafond implicite ou un inventaire incomplet.',
    before: 'Déclarer une archive complète après un nombre borné de lignes, sans reçu par conversation ni comparaison bidirectionnelle avec l’inventaire du collecteur.',
    after: 'Calculer la preuve sur l’inventaire exhaustif sans plafond arbitraire; exiger un reçu pour chaque conversation; vérifier stocké >= attendu; comparer l’inventaire collecteur dans les deux sens; rester fail-closed tant qu’un inventaire profond réel ne confirme pas la complétude.',
    rationale: 'Une preuve de complétude doit démontrer l’absence de manque, pas seulement l’absence d’erreur dans un sous-ensemble.',
    tests: ['commit 04f6f5bc3dd97f3dfd48b03eb64db1002fa9d94d', 'MEL-MEM-04: régression > 2 000 conversations validée; full_archive_confirmed réel encore requis pour DONE_VERIFIED'],
    tags: ['memory', 'archive', 'completeness', 'pagination', 'fail-closed', 'receipts'],
    validated: true,
    quality: 1,
    created_at: 1790082000000,
  }),
  Object.freeze({
    id: 'bootstrap-memory-attachment-backfill-20260922',
    source: 'chatgpt-teacher',
    domain: 'memory-attachments',
    task: 'Backfiller des pièces jointes historiques sans inventer le contenu binaire absent.',
    input: 'Des archives anciennes contiennent des messages fichier-seul, des descripteurs de pièces jointes et des doublons déjà stockés, mais pas toujours les octets originaux.',
    before: 'Ignorer les messages sans texte, réinsérer des doublons ou prétendre indexer le contenu d’un fichier dont les octets réels ne sont pas récupérés.',
    after: 'Indexer les descripteurs et messages fichier-seul; enrichir les doublons de façon idempotente; séparer métadonnées et contenu binaire; n’indexer le contenu réel que si les octets sont effectivement récupérés et vérifiables.',
    rationale: 'La mémoire reste exploitable immédiatement tout en conservant une frontière de preuve stricte entre métadonnées observées et contenu effectivement lu.',
    tests: ['commit 162914d86be53871e59ffcb05047d6da80c37cfe', 'Collector 0.6.3 et backfill historique idempotent intégrés sur main'],
    tags: ['memory', 'attachments', 'backfill', 'idempotence', 'provenance', 'fail-closed'],
    validated: true,
    quality: 1,
    created_at: 1790082060000,
  }),
  Object.freeze({
    id: 'bootstrap-memory-unified-retrieval-provenance-20260922',
    source: 'chatgpt-teacher',
    domain: 'memory-retrieval',
    task: 'Réunifier mémoire cognitive et archives sans perdre la provenance ni la capacité de reconstruire.',
    input: 'Une réponse historique peut nécessiter mémoire active, messages archivés, titres de conversation et artifacts, avec recherche exacte, lexicale et sémantique.',
    before: 'Interroger des silos séparés, perdre les filtres/provenances au reranking ou accepter un résultat synthétique impossible à rattacher à l’archive d’origine.',
    after: 'Fusionner les sources derrière un retrieval borné; conserver provenance et filtres; garder un fallback lexical sûr si le sémantique échoue; pour un rappel difficile, exiger les messages sources et vérifier qu’une reconstruction fraîche reproduit candidats, rappel et provenance.',
    rationale: 'Une mémoire utile doit être à la fois large, retraçable et reconstructible après panne.',
    tests: ['commit f464c5029260f28f7d36c0e6aade918fb50bd724', 'commit 01937daa2831e4fab95114ef4bc3f66918bedd14', '28/28 tests mémoire ciblés indiqués dans la roadmap'],
    tags: ['memory', 'rag', 'retrieval', 'provenance', 'recovery', 'semantic-search'],
    validated: true,
    quality: 1,
    created_at: 1790082120000,
  }),
  Object.freeze({
    id: 'bootstrap-explicit-approval-context-20260922',
    source: 'chatgpt-teacher',
    domain: 'safety-governance',
    task: 'Garantir qu’une action destructive ne peut pas être auto-approuvée par un agent.',
    input: 'CapabilityBus, Work, Browser et Computer Use peuvent tous atteindre des effets sensibles.',
    before: 'Accepter un booléen agentique comme confirm:true, ou laisser chaque sous-système réinterpréter indépendamment l’autorisation.',
    after: 'Utiliser un gate central fail-closed; exiger une approbation exacte issue du contexte propriétaire et liée à l’étape; propager uniquement ce contexte approuvé aux sous-systèmes; auditer tout refus et toute exécution.',
    rationale: 'La confirmation doit être une propriété de provenance et de portée, pas un champ que le modèle peut s’auto-attribuer.',
    tests: ['commit 4c213f4ae8f299536820826f5507206deed3d31e', 'Actions 35691866943 et 35692083420'],
    tags: ['security', 'approval', 'capability-bus', 'work', 'browser', 'computer-use'],
    validated: true,
    quality: 1,
    created_at: 1790082180000,
  }),
  Object.freeze({
    id: 'bootstrap-live-user-path-capability-proof-20260922',
    source: 'chatgpt-teacher',
    domain: 'release-validation',
    task: 'Certifier une capacité par le chemin utilisateur réellement déployé plutôt que par une preuve interne seulement.',
    input: 'Une capability peut réussir en test unitaire ou en appel direct tout en échouant lorsqu’elle est invoquée depuis le chat de production.',
    before: 'Marquer une capacité DONE_VERIFIED parce que le backend ou CapabilityBus la voit en test ou en preview.',
    after: 'Après CI et déploiement exact-SHA, exécuter la capacité depuis le chemin utilisateur de production; vérifier identité du code déployé, résultat métier, mémoire/readiness et surfaces associées; n’accorder DONE_VERIFIED qu’après ce smoke live post-release.',
    rationale: 'La preuve utile porte sur le chemin que MEL emprunte réellement avec l’utilisateur.',
    tests: ['commit f5f294b1b4167fdbc88926d590f1dd808b73133e', 'release run 35693911802', 'code.read et code.search exécutés via /api/chat en production'],
    tags: ['release', 'production', 'capability', 'smoke', 'exact-sha', 'user-path'],
    validated: true,
    quality: 1,
    created_at: 1790082240000,
  }),
  {
    "source": "codex",
    "validated": true,
    "quality": 1,
    "created_at": 1797568703361,
    "tests": [
      "tests/lora-provenance.test.mjs",
      "tests/lora-runtime-pipeline.test.mjs"
    ],
    "tags": [
      "learning",
      "lora",
      "benchmark",
      "evidence"
    ],
    "id": "codex-lora-proposal-activation-evidence-20261218",
    "domain": "learning",
    "task": "Comparer un adaptateur LoRA à son modèle de départ avant de proposer son activation.",
    "input": "Une moyenne en hausse peut masquer la disparition ou la régression d’un domaine. Des réponses de test peuvent aussi ressembler à des mesures de modèle.",
    "before": "Valider la moyenne dans la proposition et découvrir une régression uniquement à l’activation. Ignorer les mesures manquantes.",
    "after": "Utiliser la même décision pour la proposition, l’évaluation et l’activation. Comparer sur les mêmes domaines et les mêmes cas, contrôler les mesures fournies et refuser les valeurs converties implicitement. Tester le seuil inclusif et ses deux voisins.",
    "rationale": "Un gain ne vaut que pour une couverture comparable. Une proposition positive ne doit jamais reposer sur un domaine perdu ou une mesure fictive."
  },
  {
    "id": "codex-capability-preflight-truncated-get-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Distinguer une lecture de santé interrompue des preuves de production.",
    "input": "Une coupure pendant le GET laisse un fichier vide, tronqué ou apparemment complet.",
    "before": "Le diagnostic facultatif analysait ce fichier après échec du transport et interrompait les preuves obligatoires.",
    "after": "Valider le transport puis le JSON et sa structure, borner la reprise à une seule lecture supplémentaire, exclure les refus HTTP et afficher uniquement les états connus. Les preuves réelles conservent leur arrêt sur erreur.",
    "rationale": "La redirection crée le fichier avant la réponse. Son existence ne garantit ni une réponse complète ni une authentification valide.",
    "tests": [
      "node --test tests/platform-preflight-transport.test.mjs tests/platform-auth-diagnostics-contract.test.mjs",
      "node --test tests/gen2/post-release-proof-suite.test.mjs tests/release-predeploy-backup-reuse.test.mjs"
    ],
    "tags": [
      "release",
      "transport",
      "diagnostic"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797538044050
  },
  {
    "id": "codex-tool-receipt-after-inference-loss-20261217",
    "source": "codex",
    "domain": "chat-evidence",
    "task": "Préserver le résultat d’un outil lorsque la synthèse de la réponse échoue.",
    "input": "Le bus a réellement traité une demande puis le modèle de texte ou de voix devient indisponible.",
    "before": "Transformer la panne de rédaction en erreur générale, perdre le reçu et laisser croire qu’il faut rejouer l’action.",
    "after": "Après confirmation, restituer le reçu du bus sans demander au modèle de réinterpréter le verdict. Sur panne de synthèse, préserver ce reçu et distinguer attente, refus et succès. Conserver les précautions sur les écritures incertaines, exclure les données privées de la synthèse de secours et maintenir la chaîne de validation des médias.",
    "rationale": "La panne du modèle ne change pas l’effet d’une action déjà lancée. Le flux et l’archive doivent conserver son état sans créer de doublon.",
    "tests": [
      "tests/native-chat-capability-awareness.test.mjs",
      "tests/chat-progress.test.mjs"
    ],
    "tags": [
      "chat",
      "receipt",
      "failure",
      "continuity"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797514897779
  },
  Object.freeze({
    id: 'bootstrap-observability-terminal-event-bounded-20260922',
    source: 'chatgpt-teacher',
    domain: 'observability',
    task: 'Observer les capacités sans transformer la télémétrie en bruit, fuite de données ou surcharge D1.',
    input: 'Chaque exécution de capability traverse plusieurs étapes et peut générer de nombreux événements intermédiaires.',
    before: 'Persister toutes les étapes, stocker des entrées brutes sensibles ou dériver la readiness d’une télémétrie non bornée.',
    after: 'Corréler par capability et requestId; persister un événement terminal borné par exécution; distinguer DENIED, SUCCEEDED et FAILED; agréger métriques/readiness depuis cette source D1 et ne jamais stocker l’entrée brute inutile.',
    rationale: 'Une observabilité fiable doit conserver l’état terminal et la corrélation sans amplifier le coût ni exposer le contenu sensible.',
    tests: ['commit 77ddbfa5041cd96cfc0bee5aff7cfef98044796b', 'commit 6c5d917660117c2e43a1d08ca19279b0ef640a08', 'production release run 35705522236'],
    tags: ['observability', 'audit', 'd1', 'privacy', 'bounded-write', 'request-id'],
    validated: true,
    quality: 1,
    created_at: 1790082300000,
  }),
  Object.freeze({
    id: 'bootstrap-model-council-live-zero-cost-proof-20260922',
    source: 'chatgpt-teacher',
    domain: 'multi-ai',
    task: 'Prouver qu’un Model Council est réellement multi-modèle, indépendant et autorisé à coût zéro.',
    input: 'Un Council peut sembler fonctionnel avec des mocks, un seul modèle réutilisé ou une hypothèse de gratuité périmée.',
    before: 'Déclarer le Council vérifié sans modèles distincts, sans sorties critiques séparées, sans synthèse MEL indépendante ou avec un coût zéro supposé.',
    after: 'Passer par CapabilityBus; exécuter au moins deux modèles réellement distincts; conserver leurs critiques/provenances/latences séparées; produire ensuite une synthèse MEL; exiger une preuve zéro-coût courte et valide à l’instant de l’appel, sinon fail-closed. Distinguer cette preuve d’inférence de la recette du gouverneur : cette dernière vérifie les refus du vrai validateur et un cas autorisé par la preuve runtime fraîche, sans invoquer de modèle, et ne certifie ni facture ni disponibilité ni qualité du fournisseur. Un succès fan-out ne prouve pas le refus des coûts inconnus; câbler le point au diagnostic de politique pertinent et exiger son audit durable avant clôture.',
    rationale: 'Le Council n’ajoute de valeur que si la diversité est réelle et que l’autorisation économique est démontrée au runtime.',
    tests: ['tests/roadmap-recertification-mel-aug-02.test.mjs: gouverneur réel, preuve fraîche/D1, refus sans preuve, dérive détectée, audit exact obligatoire et ancien auxiliaire passif', 'commit fe8ba9c1a3cd37a0c39b2e243bcfeeda8aa38058', 'Cloudflare run 35708004479', 'GEN2-05 DONE_VERIFIED avec 2 modèles Workers AI distincts et 0 échec provider'],
    tags: ['council', 'multi-ai', 'workers-ai', 'zero-cost', 'provenance', 'capability-bus'],
    validated: true,
    quality: 1,
    created_at: 1790082360000,
  }),

  Object.freeze({
    id: 'bootstrap-client-backend-version-gap-fallback-20260923',
    source: 'chatgpt-teacher',
    domain: 'mobile-release-compatibility',
    task: 'Maintenir un client mobile testable quand le binaire avance avant le backend déployé, sans contourner l’authentification.',
    input: 'Une APK candidate peut appeler une nouvelle route encore absente de main/release alors que les routes authentifiées plus anciennes restent disponibles.',
    before: 'Laisser toute la fonctionnalité échouer sur 404, ou contourner le serveur avec un fallback trop large qui stocke, interprète ou transmet des données sans les mêmes bornes et garanties.',
    after: 'Garder la nouvelle route authentifiée comme voie principale; détecter explicitement l’absence de route; n’autoriser qu’un fallback local borné, non sensible et sémantiquement équivalent via une route déjà authentifiée; rester fail-closed pour les formats qui nécessitent réellement la nouvelle capacité serveur; retirer ou réduire le fallback après promotion backend.',
    rationale: 'La compatibilité temporaire ne doit jamais devenir une deuxième architecture ni affaiblir la frontière de sécurité. Le fallback doit préserver l’auth, les limites de taille, la provenance et l’absence de faux traitement.',
    tests: ['Android 0.3.1 PR #169', 'android-apk-build 35851622122 SUCCESS', 'fichiers texte <=512 Ko seulement; binaires fail-closed'],
    tags: ['android', 'compatibility', 'backend-version', 'fallback', 'fail-closed', 'authentication'],
    validated: true,
    quality: 1,
    created_at: 1790158800000,
  }),

  Object.freeze({
    id: 'bootstrap-mobile-signed-release-exact-sha-20260923',
    source: 'chatgpt-teacher',
    domain: 'mobile-release-security',
    task: 'Construire une release mobile signée sans exposer la clé et sans signer un SHA différent de la release canonique.',
    input: 'Une APK peut compiler correctement en debug tout en restant impropre à une vraie distribution: clé absente ou exposée, branche non canonique, artifact non vérifié ou matériau de signature laissé sur le runner.',
    before: 'Considérer le pipeline release terminé parce que assembleRelease existe, embarquer un keystore dans le dépôt, ou autoriser une exécution manuelle depuis n’importe quel SHA.',
    after: 'Injecter keystore/alias/mots de passe uniquement depuis des secrets protégés; refuser si un secret manque; exiger que HEAD égale exactement la branche release canonique; vérifier la signature et l’alignement du paquet final; supprimer le keystore temporaire même en cas d’échec; ne déclarer la release prouvée qu’après une exécution réelle signée.',
    rationale: 'La preuve de compilation et la preuve de distribution sont distinctes. Une release mobile exige à la fois provenance exacte du code, secret hors dépôt et vérification cryptographique de l’artefact final.',
    tests: ['PR #171 Android 0.4.0', 'android-apk-build 35857944756 SUCCESS', 'android-release-build exact-SHA + apksigner + zipalign + cleanup; vraie exécution signée encore requise'],
    tags: ['android', 'release', 'signing', 'keystore', 'exact-sha', 'secrets', 'fail-closed'],
    validated: true,
    quality: 1,
    created_at: 1790165200000,
  }),

  Object.freeze({
    id: 'bootstrap-android-background-heartbeat-vs-microphone-20260923',
    source: 'chatgpt-teacher',
    domain: 'mobile-background-runtime',
    task: 'Séparer la présence réseau différée d’un compagnon Android de la capture microphone en arrière-plan.',
    input: 'Un compagnon mobile veut rester joignable, vérifier sa session et éventuellement prévenir l’utilisateur, sans transformer un heartbeat en écoute permanente.',
    before: 'Utiliser le même mécanisme pour heartbeat, notifications et micro continu; lancer du travail périodique trop fréquent; ou garder le microphone actif en arrière-plan sans service visible et activation utilisateur.',
    after: 'Utiliser WorkManager pour les tâches réseau différables avec contraintes réseau, travail périodique unique et cadence minimale Android; réserver le microphone arrière-plan à un foreground service de type microphone explicitement démarré par l’utilisateur depuis un contexte autorisé; demander les notifications au moment utile; rester fail-closed si ces conditions ne sont pas réunies.',
    rationale: 'Heartbeat et microphone ont des contraintes système et de confidentialité différentes. Les séparer évite les contournements Android, réduit batterie/bruit réseau et conserve une activation explicite des capacités sensibles.',
    tests: ['PR #173 Android 0.5.0', 'android-apk-build 35859247125 SUCCESS', 'source contract: WorkManager 15 min + network, no FOREGROUND_SERVICE_MICROPHONE'],
    tags: ['android', 'workmanager', 'background', 'heartbeat', 'notifications', 'microphone', 'privacy', 'fail-closed'],
    validated: true,
    quality: 1,
    created_at: 1790168400000,
  }),


  Object.freeze({
    id: 'oauth-authorization-only-scopes-20260926',
    source: 'chatgpt-teacher',
    domain: 'oauth-connectors',
    task: 'Modéliser les scopes OAuth demandés uniquement à l’autorisation sans les exiger dans le scope retourné par le fournisseur.',
    input: 'Certains fournisseurs utilisent des scopes comme offline_access ou openid pour modifier le comportement du flux d’autorisation, sans forcément les renvoyer comme droits d’API dans la réponse token.',
    before: 'Mélanger tous les scopes demandés avec les scopes métier obligatoires et rejeter à tort le callback si le fournisseur ne réémet pas un scope d’autorisation.',
    after: 'Séparer required, optional et authorization_only; envoyer les trois catégories dans la requête d’autorisation, mais n’exiger au callback que les scopes métier required et n’accepter que des scopes déclarés.',
    rationale: 'Cette séparation préserve le fail-closed sur les permissions API tout en restant compatible avec les conventions OAuth propres aux fournisseurs.',
    tests: ['tests/gen2/mail-provider-oauth-runtime.test.mjs', 'PR #527', 'gen2-32-connector-sdk-ci'],
    tags: ['oauth', 'pkce', 'scopes', 'microsoft', 'yahoo', 'fail-closed'],
    validated: true,
    quality: 1,
    created_at: 1790456400000,
  }),

  Object.freeze({
    id: 'bootstrap-divergent-candidate-targeted-promotion-20260927',
    source: 'chatgpt-teacher',
    domain: 'release-governance',
    task: 'Promouvoir un lot validé quand la branche candidate historique a fortement divergé de main.',
    input: 'La candidate contient le bon lot mais aussi de nombreux commits étrangers et se trouve simultanément très en avance et très en retard sur main.',
    before: 'Fusionner la candidate entière, forcer sa ref, ou considérer qu un CI vert sur candidate suffit à rendre sûr le transfert de tout son historique.',
    after: 'Mesurer ahead/behind avant promotion; si la candidate est fortement divergente, créer une branche fraîche depuis le main courant; y recopier uniquement les fichiers ou deltas du lot prouvé; exclure explicitement les chantiers concurrents; rerun les gates du contexte main avant fusion puis utiliser la release exact-SHA canonique.',
    rationale: 'La validation d un lot ne valide pas les dizaines ou centaines de commits non liés qui cohabitent sur une candidate historique. Une promotion ciblée conserve la preuve fonctionnelle tout en réduisant radicalement la surface de collision.',
    tests: ['candidate vs main observé 2026-09-27: 105 commits ahead et plus de 660 behind', 'PR #566: lot Android/GEN2-58 ciblé construit depuis main puis fusionné', 'production deploy run 36302365325: étape Deploy exact approved SHA to production SUCCESS'],
    tags: ['release', 'candidate', 'divergence', 'targeted-promotion', 'exact-sha', 'multi-agent', 'anti-collision'],
    validated: true,
    quality: 1,
    created_at: 1790493480000,
  }),

  {
    "id": "codex-isolate-guests-from-owner-pc-20261217",
    "source": "codex",
    "domain": "inference-policy",
    "task": "Séparer les demandes publiques des inférences privées et vérifier la provenance des votes.",
    "input": "Une route de chat invité partage le compteur de modèles avec les missions du propriétaire. Le compteur peut proposer le texte au PC avant de mesurer le coût distant.",
    "before": "Considérer qu’une étiquette de modèle distant garantit à elle seule le lieu de traitement et l’indépendance d’une réponse.",
    "after": "Refuser la comparaison distante en LOCAL_ONLY avant toute sonde. Exclure les invités de la file privée dès le routage, appliquer le plafond du service public et écarter des votes toute substitution par le PC.",
    "rationale": "L’identité du demandeur et le moteur ayant réellement répondu déterminent les autorisations et la valeur d’une preuve multi-modèle.",
    "tests": [
      "tests/augmentio-local-boundary.test.mjs",
      "tests/council-reserved-cloud-routing.test.mjs"
    ],
    "tags": [
      "fides",
      "guest",
      "local-only",
      "provenance",
      "council"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797513638787
  },
  {
    "source": "codex",
    "validated": true,
    "quality": 1,
    "created_at": 1797569167786,
    "tests": [
      "tests/gen2/max2-local-only-workdag.test.mjs",
      "tests/gen2/max2-local-step.test.mjs",
      "tests/gen2/max2-local-teacher-review.test.mjs"
    ],
    "tags": [
      "max2",
      "teacher",
      "ollama",
      "recovery"
    ],
    "id": "codex-max2-check-generation-completion-20261218",
    "domain": "coding",
    "task": "Valider la fin d’une génération locale dans MAX2, y compris lors de la reprise.",
    "input": "Un reçu de commande réussie peut contenir du JSON lisible alors que le modèle signale une sortie interrompue ou tronquée.",
    "before": "Accepter une réponse parce que la commande a réussi et que le texte est analysable.",
    "after": "Conserver les reçus anciens sans champs facultatifs. Si un signal de fin ou de troncature est fourni, vérifier son type, sa cohérence et la limite de génération. Faire les mêmes contrôles au retour, à la reprise et avant de réutiliser un avis ou une preuve de publication.",
    "rationale": "La fin du transport ne garantit pas la fin du contenu. Une sortie ambiguë doit rester non vérifiée, sans double exécution ni recours distant."
  },
  {
    "id": "codex-check-prepared-diff-before-council-20261217",
    "source": "codex",
    "domain": "review-governance",
    "task": "Préparer une revue indépendante complète des paquets comportant du code sérialisé.",
    "input": "Une petite modification de code renouvelle une copie complète sur une ligne JSON. Le diff du fichier dépasse alors la capacité de lecture par lot.",
    "before": "Déduire la taille du diff de la taille des nouvelles lignes de code ou attendre une erreur de revue distante.",
    "after": "Construire le diff exact depuis la base de revue et le soumettre à prepare-council-review-batches avant publication. Au besoin, séparer les responsabilités du code, resynchroniser le paquet et revérifier tous les fichiers sans exclusion supplémentaire.",
    "rationale": "Un manifeste intégral confirme que les lots sont lisibles. Seuls les avis indépendants réels peuvent valider la revue.",
    "tests": [
      "tests/prepared-mission-packages.test.mjs",
      "tests/augmentio-council.test.mjs"
    ],
    "tags": [
      "council",
      "prepared",
      "diff",
      "evidence"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797513935657
  },
  Object.freeze({
    id: 'bootstrap-preserve-newer-main-hardening-20260927',
    source: 'chatgpt-teacher',
    domain: 'merge-governance',
    task: 'Préserver un durcissement plus récent de main lorsqu un lot ancien touche un fichier partagé.',
    input: 'Un lot ciblé contient une version fonctionnelle mais plus ancienne d un fichier partagé qui a depuis reçu des correctifs de fiabilité ou de sécurité sur main.',
    before: 'Recopier le fichier entier depuis la candidate parce qu il appartient au lot, puis corriger après coup les régressions détectées.',
    after: 'Comparer le fichier partagé candidat à la version main avant fusion; conserver la version main lorsqu elle inclut déjà le besoin du lot et des durcissements plus récents; réappliquer seulement le delta manquant; exiger les CI spécialisées du domaine partagé avant promotion.',
    rationale: 'Les fichiers transverses comme native-chat évoluent plus vite que les lots périphériques. Préserver main évite qu une promotion ciblée réintroduise silencieusement un bug déjà corrigé.',
    tests: ['PR #566 premier head ba62c9f0e53cbfdcf75c87274df64cbbeea5cbf0: current-fact-reliability run 36302234698 FAILED', 'src/api/native-chat.js restauré à la version main dans 6a3a710fe79fc829cf8f98f016a515a91433edd2', 'PR #566 mergeable puis fusionnée sur c8e65fe1dc8e5cd0e4bf1a80e001195d4164dab3'],
    tags: ['merge', 'main', 'shared-file', 'regression', 'current-fact', 'reliability', 'minimal-delta'],
    validated: true,
    quality: 1,
    created_at: 1790493510000,
  }),

  Object.freeze({
    id: 'bootstrap-active-pr-branch-unicity-20260927',
    source: 'chatgpt-teacher',
    domain: 'branch-governance',
    task: 'Vérifier l unicité canonique sans laisser des branches historiques mortes bloquer toutes les promotions.',
    input: 'Un dépôt multi-agent conserve de nombreuses branches anciennes tandis que seules quelques PR sont encore réellement actives.',
    before: 'Traiter chaque ref historique comme une branche active et exiger qu elle soit ancêtre de la candidate, ce qui transforme le garde-fou en blocage permanent et pousse à le désactiver.',
    after: 'Définir les branches actives par une source opérationnelle bornée, typiquement les PR ouvertes vers la candidate; conserver des exceptions de laboratoire strictement path-bounded; fermer les PR supersédées après preuve; garder le garde-fou fail-closed sur les vraies branches actives.',
    rationale: 'Un contrôle d unicité utile doit représenter le travail vivant, pas l accumulation historique du dépôt. Cela permet de conserver une protection forte sans faux positifs massifs.',
    tests: ['canonical-branch-unicity run 36301542587: échec sur de nombreuses branches historiques', 'correction d56dff5bdd673938884d24d7c8387fcc135f8871: sélection des PR ouvertes', 'fermeture PR #237 et #532 supersédées', 'canonical-branch-unicity run 36301800118 attempt 2: SUCCESS'],
    tags: ['git', 'branch', 'unicity', 'open-pr', 'cleanup', 'fail-closed', 'multi-agent'],
    validated: true,
    quality: 1,
    created_at: 1790493540000,
  }),

  Object.freeze({
    id: 'bootstrap-deploy-success-vs-postproof-failure-20260927',
    source: 'chatgpt-teacher',
    domain: 'deployment-governance',
    task: 'Distinguer une mutation production réussie d une chaîne de preuve post-déploiement incomplète.',
    input: 'Le workflow de release déploie le SHA exact avec succès puis échoue dans une phase de backup, readiness ou smoke ultérieure.',
    before: 'Dire que rien n est déployé parce que le workflow global est rouge, ou dire que la release est totalement validée parce que wrangler deploy est vert.',
    after: 'Lire les étapes du job séparément; déclarer le SHA déployé uniquement si l étape de mutation production est SUCCESS; déclarer la release complètement vérifiée uniquement si les preuves post-déploiement requises passent aussi; conserver le défaut post-proof comme blocker distinct et relancer/corriger seulement sa cause.',
    rationale: 'Un workflow agrège mutation et preuves. Mélanger leurs verdicts produit soit un faux rollback mental, soit un faux GO. La chronologie par étape donne un état exact et actionnable.',
    tests: ['deploy-cloudflare-release run 36302365325: Deploy exact approved SHA to production SUCCESS', 'même run: Prepare and prove production autonomy launch evidence FAILURE', 'même run: Verify production HTTP SKIPPED'],
    tags: ['deployment', 'post-deploy', 'evidence', 'workflow', 'truthfulness', 'exact-sha', 'incident'],
    validated: true,
    quality: 1,
    created_at: 1790493570000,
  }),

  Object.freeze({
    id: 'bootstrap-shardvault-explicit-pause-release-respect-20260927',
    source: 'chatgpt-teacher',
    domain: 'resilience-governance',
    task: 'Respecter une pause ShardVault décidée pour le développement jusque dans les gates de release.',
    input: 'ShardVault est volontairement mis en pause pendant la fermeture de la roadmap alors qu une release continue à vérifier backup, restore et autonomie.',
    before: 'Interpréter la pause comme une panne, tenter de réactiver automatiquement les cibles externes pendant la release, ou échouer la release parce que le 7/7 externe est volontairement absent.',
    after: 'Propager un état de pause explicite et vérifiable; faire reconnaître PAUSED_FOR_ROADMAP par les preuves de readiness; sauter seulement les preuves incompatibles avec cette pause; ne jamais rallumer ShardVault implicitement; conserver restore, backup et autres invariants indépendants.',
    rationale: 'Une pause planifiée est un état opérationnel, pas une erreur. La rendre explicite empêche les automations de contredire la stratégie de développement tout en maintenant les autres garanties de résilience.',
    tests: ['deploy-cloudflare-release run 36302365325 avec MEL_ROADMAP_SHARDVAULT_PAUSED=true', 'log: ShardVault external replication is PAUSED_FOR_ROADMAP; skipping 7/7 Internet endpoint proof', 'aucune réactivation ShardVault effectuée par ce lot'],
    tags: ['shardvault', 'pause', 'roadmap', 'release', 'resilience', 'state-machine', 'no-auto-resume'],
    validated: true,
    quality: 1,
    created_at: 1790493600000,
  }),


  Object.freeze({
    id: 'bootstrap-release-proof-persisted-evidence-cpu-budget-20260927',
    source: 'chatgpt-teacher',
    domain: 'release-performance-governance',
    task: 'Prouver une propriété lourde pendant une release Cloudflare sans refaire un calcul déjà vérifié qui dépasse le budget CPU du Worker.',
    input: 'Une phase de release a déjà créé ou vérifié cryptographiquement une sauvegarde liée au SHA, puis une phase ultérieure a besoin de cette même propriété.',
    before: 'Relire, déchiffrer et revérifier intégralement le même gros objet R2 dans plusieurs phases du même parcours, jusqu à provoquer Cloudflare 1102/HTTP 503 malgré une sauvegarde valide.',
    after: 'Séparer vérification complète et preuve bornée: persister les attributs de vérification nécessaires avec provenance SHA et empreinte d intégrité; dans une phase ultérieure, réutiliser seulement cette preuve persistée si verified, restoreVerified, SHA et intégrité concordent exactement; garder la vérification complète sur les chemins dédiés et échouer fermé si un attribut manque.',
    rationale: 'Une preuve répétée n est pas plus sûre si elle rend le gate inexécutable. La sûreté vient de la liaison cryptographique, du SHA exact et de l invariant de restauration, tandis que le budget Worker impose de ne pas refaire inutilement un travail lourd déjà certifié.',
    tests: ['PR #572: gen2-17 targeted + full suite SUCCESS avant fusion', 'PR #577: gen2-47-r2-byte-backup-ci 36309710835 SUCCESS', 'PR #577: MEL-RES-05 encrypted backup CI 36309710771 SUCCESS'],
    tags: ['release', 'backup', 'r2', 'cloudflare', 'cpu-budget', 'persisted-proof', 'exact-sha', 'fail-closed'],
    validated: true,
    quality: 1,
    created_at: 1790502240000,
  }),

  Object.freeze({
    id: 'bootstrap-retryable-handoff-release-semantics-20260927',
    source: 'chatgpt-teacher',
    domain: 'autonomy-handoff-governance',
    task: 'Distinguer un handoff réellement actif d un échec ancien explicitement libéré pour retry dans une preuve de release.',
    input: 'Le planner considère FAILED + retryable comme libéré pour une nouvelle tentative, mais le ledger conserve l ancien handoff pour observabilité et provenance.',
    before: 'Compter toute entrée handoff non closed comme travail actif et bloquer indéfiniment la release sur des échecs retryables déjà relâchés par la logique de planification.',
    after: 'Aligner tous les lecteurs sur la même sémantique: FAILED + retryable reste visible avec job, request, SHA et code erreur mais sort du jeu des blockers actifs; WAITING_TEACHER/TEACHER_APPROVED/CLAIMED/READY_FOR_REVIEW exigent une provenance Teacher durable; QUEUED, FAILED non retryable ou absence de provenance restent bloquants.',
    rationale: 'Une source de vérité doit partager la même définition d actif entre planner et release. Conserver l historique sans le confondre avec une obligation en cours évite à la fois les faux blocages et les faux verts.',
    tests: ['PR #578: gen2-42-live-proof CI 36310144229 SUCCESS', 'production run 36309614820 a exposé 2 TEACHER_APPROVED + 2 FAILED retryable CODE_HEAD_PIN_MISMATCH', 'tests/gen2/capability-watch-production-proof.test.mjs couvre retryable observable non bloquant'],
    tags: ['gen2-42', 'teacher', 'handoff', 'retry', 'state-machine', 'release', 'observability', 'fail-closed'],
    validated: true,
    quality: 1,
    created_at: 1790502300000,
  }),

  Object.freeze({
    id: 'bootstrap-weekly-development-state-20260927',
    source: 'chatgpt-teacher',
    domain: 'dated-development-context',
    task: 'Répondre avec le contexte technique consolidé de la semaine du 21 au 27 septembre 2026 sans confondre cette photographie avec l état courant futur.',
    input: 'Quel travail MEL a été réalisé sur les différentes pages pendant la semaine du 21 au 27 septembre 2026, et quelles frontières de preuve faut-il retenir ?',
    before: 'Reconstituer la semaine depuis une seule page, perdre les travaux parallèles, considérer les CI comme des preuves physiques, oublier les blockers humains ou présenter un ancien SHA comme état actuel.',
    after: 'Utiliser le handoff canonique .agents/WEEKLY_HANDOFF_20260927.md : mémoire/retrieval, Council, Browser, Work, observabilité, self-code, modularisation core, OAuth multi-fournisseurs, Windows réel, Android/MINI multi-couches, Android 0.6.43 signé, promotion ciblée, branch-unicity, backup/Provider Escape CPU, GEN2-42 Teacher, production éditoriale page-par-page, provenance visuelle, corpus d écriture longue et réallocation canonique des tâches. Conserver les niveaux code/CI/preview/production/appareil séparés, les BLOCKED_HUMAN explicites, LoRA/MINI sous propriété de leurs chantiers, ShardVault PAUSED_FOR_ROADMAP jusqu à la dernière étape; pour l état présent, relire toujours main, roadmap et runs.',
    rationale: 'Le travail a été distribué sur plusieurs pages et plusieurs SHA. Un digest daté chargé par LearningEngine empêche la perte de continuité tout en imposant une revalidation avant d utiliser ces faits comme état actuel.',
    tests: ['.agents/WEEKLY_HANDOFF_20260927.md consolide la chronologie technique sans données privées', 'tests/weekly-development-experience-20260927.test.mjs vérifie présence dans BOOTSTRAP_CORRECTIONS et trainingBundle', 'les preuves détaillées restent référencées par les XP et la roadmap exact-SHA'],
    tags: ['weekly-handoff', 'multi-page', 'continuity', 'dated-context', 'learning-engine', 'roadmap', 'evidence'],
    validated: true,
    quality: 1,
    created_at: 1790502360000,
  }),


  Object.freeze({
    id: 'bootstrap-editorial-master-source-preservation-20260927',
    source: 'chatgpt-teacher',
    domain: 'editorial-production',
    task: 'Harmoniser une série de pages sans dégrader les éléments graphiques déjà validés.',
    input: 'Un magazine possède une source canonique et un header/footer déjà corrects, tandis que le corps de certaines pages doit encore être corrigé.',
    before: 'Régénérer la page entière, recopier la page précédente, ou reconstruire header/footer à chaque correction et introduire des décalages, artefacts ou variations de police.',
    after: 'Toujours repartir de la source canonique; utiliser la page maître comme référence de contrôle; si header/footer sont déjà présents et validés, les préserver byte-for-byte visuellement et limiter la correction au corps; ne jamais utiliser une page rejetée comme nouvelle base.',
    rationale: 'La stabilité éditoriale vient d une source de vérité immuable. Réparer uniquement la zone fautive réduit les régressions cumulatives sur les éléments déjà validés.',
    tests: ['workflow magazine 21–27 septembre 2026: page 02 utilisée comme maître', 'règle validée: corrections page par page depuis la source canonique, header/footer existants non régénérés'],
    tags: ['editorial', 'magazine', 'source-of-truth', 'header', 'footer', 'minimal-diff', 'regression'],
    validated: true,
    quality: 1,
    created_at: 1790510400000,
  }),

  Object.freeze({
    id: 'bootstrap-editorial-page-gated-validation-20260927',
    source: 'chatgpt-teacher',
    domain: 'editorial-quality',
    task: 'Éviter la propagation d une erreur visuelle ou textuelle dans une production multipage.',
    input: 'Des dizaines de pages doivent être harmonisées et plusieurs types d erreurs peuvent se répéter si la production avance trop vite.',
    before: 'Traiter plusieurs pages en lot avant validation, ou considérer une correction locale comme suffisante pour passer automatiquement à la suite.',
    after: 'Traiter une seule page à la fois; générer ou corriger; lancer un audit indépendant sur texte, image, format et gabarit; en cas de FAIL, rester sur la même page; n intégrer et ne passer à la suivante qu après PASS explicite; conserver le texte correspondant dans le registre d audit.',
    rationale: 'Le gate page-par-page transforme les régressions répétitives en défauts localisés et empêche une mauvaise base graphique de contaminer tout le magazine.',
    tests: ['workflow magazine 2026-09-21 à 2026-09-27: GENERATE/FIX -> AUDIT -> PASS avant page suivante', 'pages rejetées reprises individuellement jusqu à validation'],
    tags: ['editorial', 'qa', 'page-by-page', 'audit', 'validation', 'anti-regression'],
    validated: true,
    quality: 1,
    created_at: 1790510460000,
  }),

  Object.freeze({
    id: 'bootstrap-editorial-authentic-media-provenance-20260927',
    source: 'chatgpt-teacher',
    domain: 'editorial-provenance',
    task: 'Utiliser des images historiques ou documentaires sans créer de fausse authenticité.',
    input: 'Une publication historique mélange archives, photographies réelles et illustrations générées.',
    before: 'Réutiliser la même image, générer une pseudo-archive ou présenter une reconstitution comme document authentique parce qu elle est visuellement plausible.',
    after: 'Privilégier les médias authentiques lorsqu ils sont disponibles et utilisables; interdire les doublons non justifiés; soumettre chaque visuel historique à un reality/historical check; identifier explicitement les reconstitutions générées; séparer preuve documentaire et illustration.',
    rationale: 'La cohérence visuelle ne doit jamais transformer une image synthétique en fausse source. La provenance est une dimension de qualité indépendante du rendu.',
    tests: ['règle magazine validée: jamais deux fois la même photo', 'historical/reality check obligatoire', 'images générées traitées comme reconstitutions et non comme archives'],
    tags: ['editorial', 'provenance', 'historical', 'images', 'authenticity', 'reconstruction'],
    validated: true,
    quality: 1,
    created_at: 1790510520000,
  }),

  Object.freeze({
    id: 'bootstrap-longform-canonical-state-machine-20260927',
    source: 'chatgpt-teacher',
    domain: 'longform-production',
    task: 'Piloter plusieurs livres et révisions sans perdre l état réel de chaque manuscrit.',
    input: 'Plusieurs tâches rédigent, auditent ou révisent des ouvrages différents en parallèle et leurs priorités changent au fil des clôtures.',
    before: 'Confondre projet, manuscrit et révision; continuer à écrire un ouvrage déjà fermé; ou déplacer une tâche sans mettre à jour la source canonique.',
    after: 'Maintenir un corpus canonique avec états explicites planifié/en rédaction/en audit-révision/CLOSED_VERIFIED; faire converger tous les rôles sur ce registre; fermer les findings avant CLOSED_VERIFIED; après clôture, réallouer les slots au prochain chantier prioritaire en conservant intact le dernier état validé des projets dépriorisés.',
    rationale: 'Une machine d états éditoriale empêche les boucles, le double travail et les faux progrès lorsqu un même corpus est produit par plusieurs tâches automatiques et manuelles.',
    tests: ['semaine 21–27 septembre: manuscrits fermés puis tâches réallouées au chantier suivant', 'runs manuels et automatiques unifiés sur l état canonique', 'jeux dépriorisés sans effacer leur dernier état validé'],
    tags: ['writing', 'longform', 'state-machine', 'canonical-state', 'automation', 'multi-task', 'closed-verified'],
    validated: true,
    quality: 1,
    created_at: 1790510580000,
  }),

  Object.freeze({
    id: 'bootstrap-longform-provenance-uncertainty-separation-20260927',
    source: 'chatgpt-teacher',
    domain: 'longform-quality',
    task: 'Densifier un récit documentaire sans inventer ni convertir une hypothèse en fait.',
    input: 'Un manuscrit doit devenir beaucoup plus dense tout en s appuyant sur des sources hétérogènes et des souvenirs ou interprétations parfois incomplets.',
    before: 'Augmenter le volume par remplissage, lisser les incertitudes, ou fusionner fait documenté, interprétation et hypothèse en une narration trop affirmative.',
    after: 'Densifier par événements, contexte, causalité, exemples et sources réellement disponibles; conserver les incertitudes explicites; distinguer fait, observation/interprétation et hypothèse; auditer doublons, structure et provenance après chaque gros lot; ne jamais inventer pour atteindre un objectif de longueur.',
    rationale: 'La densité utile vient de la couverture et de la contextualisation, pas de la certitude artificielle. Cette séparation protège à la fois la fidélité documentaire et la crédibilité du texte.',
    tests: ['règle de réécriture longue validée pendant la semaine: densifier fortement sans remplissage ni invention', 'audits structure/doublons/provenance utilisés avant clôture'],
    tags: ['writing', 'provenance', 'uncertainty', 'fact', 'hypothesis', 'revision', 'no-invention'],
    validated: true,
    quality: 1,
    created_at: 1790510640000,
  }),

  Object.freeze({
    id: 'bootstrap-automation-slot-reallocation-canonical-state-20260927',
    source: 'chatgpt-teacher',
    domain: 'automation-governance',
    task: 'Réaffecter des tâches automatiques entre projets sans perdre le travail ni créer de doubles runs.',
    input: 'Des slots horaires sont partagés entre romans, jeux et autres chantiers et doivent changer de priorité après une clôture.',
    before: 'Laisser une tâche continuer son ancien projet, maintenir plusieurs compteurs concurrents, ou relancer manuellement hors du protocole canonique.',
    after: 'Unifier runs manuels et automatiques sur le même état; dédupliquer les compteurs; lors d une réallocation, changer explicitement le projet propriétaire du slot et son prochain objectif; ne jamais réinitialiser l état du projet dépriorisé; auditer la nouvelle répartition avant de reprendre les cycles.',
    rationale: 'La réallocation est sûre quand elle change l agenda d exécution mais pas l historique ni la vérité du projet. Cela évite doubles comptages, boucles et écrasements.',
    tests: ['slots de travail réaffectés entre jeux et livres pendant la semaine sans réinitialiser les états canoniques', 'runs manuels/automatiques explicitement unifiés'],
    tags: ['automation', 'scheduler', 'canonical-state', 'deduplication', 'task-slots', 'handoff'],
    validated: true,
    quality: 1,
    created_at: 1790510700000,
  }),


  Object.freeze({
    id: 'bootstrap-encrypted-backup-consumer-codec-parity-20260927',
    source: 'chatgpt-teacher',
    domain: 'resilience-encryption',
    task: 'Faire consommer un backup chiffré par un drill ou un outil secondaire sans créer un faux échec de restauration.',
    input: 'Le chemin canonique backup/restore sait ouvrir un snapshot chiffré avec les secrets environnement, mais un consommateur secondaire reconstruit le storage sans fournir le codec.',
    before: 'Créer createR2D1BackupStorage sans encryptionCodec dans un recovery drill; le snapshot existe et est valide mais storage.get échoue avec BACKUP_ENCRYPTION_CODEC_REQUIRED.',
    after: 'Résoudre la configuration d encryption de la même façon que le chemin canonique; échouer fermé si key id ou key material sont partiels; construire le storage avec createEnvBackupEncryptionCodec(env); conserver le drill isolé et sans activation production.',
    rationale: 'Le chiffrement est un contrat de stockage transversal. Tous les lecteurs autorisés d un objet chiffré doivent partager la même résolution de codec; sinon un test de résilience mesure une divergence d intégration et non la récupérabilité réelle.',
    tests: ['PR #591: full test suite SUCCESS', 'GEN2-48 test: encrypted latest backup recovery drill PASSED', 'GEN2-48 test: partial encryption configuration fails closed'],
    tags: ['backup', 'encryption', 'recovery-drill', 'codec', 'resilience', 'fail-closed', 'integration'],
    validated: true,
    quality: 1,
    created_at: 1790509500000,
  }),


  Object.freeze({
    id: 'bootstrap-release-bound-recovery-drill-20260927',
    source: 'chatgpt-teacher',
    domain: 'release-recovery',
    task: 'Réutiliser un snapshot historique vérifié pour un recovery drill d une release plus récente sans affaiblir la liaison exact-SHA.',
    input: 'Une release courante possède un binding vérifié vers un snapshot chiffré créé sous un SHA historique et le recovery drill doit prouver la récupérabilité sans reconstruire inutilement une sauvegarde.',
    before: 'Exiger que le SHA embarqué historiquement dans le snapshot soit identique au SHA de la release courante, ou accepter un snapshot ancien sans preuve explicite de liaison; le premier crée un faux blocage et le second affaiblit la sécurité.',
    after: 'Accepter un snapshot historique seulement si un release binding vérifié relie exactement le SHA déployé courant, le snapshot_id, le snapshot_integrity_sha256 et le snapshot_deployed_sha; résoudre le snapshot lié par son identifiant exact plutôt que par une fenêtre bornée de snapshots récents; utiliser le SHA courant comme provenance effective du drill tout en conservant le SHA historique du snapshot; refuser toute divergence de binding, snapshot ou intégrité.',
    rationale: 'Un snapshot peut rester une preuve de restauration valide pour une release ultérieure lorsque la release a explicitement et cryptographiquement lié ce snapshot à son SHA. La liaison doit remplacer l égalité naïve de SHA, jamais la vérification d intégrité.',
    tests: ['PR #595: recovery binding exact et mismatch fail-closed', 'PR #596: exact snapshot lookup au-delà de 100 lignes, CI recovery verte', 'deploy-cloudflare-release 36325378964: post-deploy autonomy evidence SUCCESS', 'deploy-cloudflare-release 36325378964: Verify production HTTP SUCCESS'],
    tags: ['release', 'recovery', 'backup', 'exact-sha', 'binding', 'integrity', 'fail-closed'],
    validated: true,
    quality: 1,
    created_at: 1790520000000,
  }),

  Object.freeze({
    id: 'work-device-evidence-server-resolved-20261016',
    source: 'claude-code',
    domain: 'device-evidence',
    task: 'Transmettre à Work un résultat d appareil, notamment une capture d écran Companion.',
    input: 'Le navigateur fournit un statut et une URL d image au préflight.',
    before: 'Faire confiance aux champs du navigateur et relayer du texte d écran au Council sans consentement.',
    after: 'Résoudre la référence contre les commandes et objets stockés, appliquer HALT/révocation/expiration, interpréter avec consentement explicite et limiter le partage au Council par opt-in.',
    rationale: 'Les champs client sont falsifiables et le texte d écran est privé et non fiable.',
    tests: ['tests/work-companion-screen-evidence.test.mjs ; CI en attente'],
    tags: ['companion', 'work', 'evidence', 'screenshot', 'fail-closed', 'privacy'],
    validated: false,
    quality: 0.8,
    created_at: 1792159200000,
  }),

  Object.freeze({
    id: 'alt-auth-every-sync-gate-20261018',
    source: 'claude-code',
    domain: 'security-routing',
    task: 'Accepter une seconde preuve d’identité (GitHub OIDC) sur une route déjà protégée par un secret.',
    input: 'La route interne vérifiait l’OIDC, mais l’entrée déployée appliquait avant elle son propre contrôle de secret.',
    before: 'Ajouter le contournement dans la politique HTTP et la route seulement ; tester le gestionnaire interne.',
    after: 'Un seul prédicat partagé (isOidcBridgeCall) utilisé par chaque garde synchrone devant la route, et un test qui passe par l’entrée réellement déployée et exige le code d’erreur du vérifieur, pas BRIDGE_NOT_CONFIGURED.',
    rationale: 'Chaque pont cloud échouait en 503 avant le vérifieur OIDC ; MAX restait bloqué avec un changement READY.',
    tests: ['tests/dev-bridge-auth-gate.test.mjs ; PR #2215 CI verte'],
    tags: ['oidc', 'auth', 'gate', 'entrypoint', 'cloud-bridge', 'max'],
    validated: true,
    quality: 1,
    created_at: 1792324800000,
  }),

  Object.freeze({
    id: 'stream-without-tools-leaks-fake-calls-20261018',
    source: 'claude-code',
    domain: 'chat-quality',
    task: 'Diffuser une réponse de modèle en flux sans lui fournir d’outils.',
    input: 'Le prompt système parle d’outils et de TOOL_RESULT ; gpt-oss n’a aucun outil dans le flux.',
    before: 'Relayer chaque morceau tel quel.',
    after: 'Dire explicitement au modèle qu’il n’a aucun outil et qu’aucune action n’a été exécutée, et filtrer les blocs JSON d’appel d’outil et la narration anglaise avant la vraie réponse.',
    rationale: 'Le modèle écrivait de faux appels {"tool":…}, son raisonnement, puis prétendait avoir déclenché des actions.',
    tests: ['tests/chat-stream.test.mjs ; PR #2216'],
    tags: ['stream', 'hallucination', 'tool-call', 'gpt-oss', 'honesty'],
    validated: true,
    quality: 0.9,
    created_at: 1792325100000,
  }),

  {
    "id": "codex-max2-current-activity-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Décrire la progression réelle d’une mission de code locale dans le chat et les panneaux.",
    "input": "Une commande du codeur est inscrite, puis la lecture suivante échoue ou le watchdog décrit une ancienne mission.",
    "before": "La file passive et un diagnostic ancien peuvent masquer la phase en cours. Plusieurs relances réseau laissent une vue figée.",
    "after": "Lier la lecture à l’identifiant, au statut et à la révision de la mission. Vérifier la fraîcheur du diagnostic et le mandat, borner chaque lecture et signaler le dernier état connu tant que la lecture échoue.",
    "rationale": "Une intention, un reçu en attente et un paquet préparé correspondent à des étapes différentes de la livraison. Une lecture en erreur ne confirme aucune de ces étapes.",
    "tests": [
      "tests/gen2/max2-activity.test.mjs"
    ],
    "tags": [
      "max2",
      "activity",
      "local-only"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797535188779
  },
  {
    "id": "codex-mini-peer-confirmation-20261217",
    "source": "codex",
    "domain": "embedded-transport",
    "task": "Préserver le sens des confirmations pendant la reprise des envois BLE.",
    "input": "La pile locale signale un départ, puis une confirmation distante. Une coupure, un délai ou un manque de mémoire peuvent survenir entre deux événements.",
    "before": "Valider un envoi dès son acceptation par la pile ou le répéter après un délai ambigu.",
    "after": "Réserver les reprises bornées aux refus synchrones sans envoi. Attendre la confirmation du destinataire, revalider la session et la MTU à chaque tentative et isoler la connexion après un délai de confirmation.",
    "rationale": "Une confirmation tardive peut sinon valider le message suivant ou provoquer un double envoi. Les scénarios sur ordinateur précèdent la qualification radio sur matériel.",
    "tests": [
      "tests/mini-link-recovery.test.mjs",
      "tests/mini-ble-gatt-crc-ingress-contract.test.mjs"
    ],
    "tags": [
      "mini",
      "ble",
      "gatt",
      "recovery"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797514511910
  },
  Object.freeze({
    id: 'self-knowledge-of-autonomy-modes-20261018',
    source: 'claude-code',
    domain: 'self-knowledge',
    task: 'Faire décrire par MEL ce que fait son mode MAX.',
    input: 'Aucun prompt ne décrivait MAX ; le modèle l’a pris pour un mode verbeux et a réclamé PAT, Stripe, webhook.',
    before: 'Laisser le modèle deviner ses propres modes à partir de son nom.',
    after: 'Une seule description factuelle (MAX_MODE_EXPLANATION) dans MEL_REAL_CAPABILITIES et dans la réponse autonomy.status ; les questions sur MAX vont vers l’état runtime réel.',
    rationale: 'Un mode non décrit est réinventé par le modèle, souvent faussement et avec des demandes de secrets.',
    tests: ['tests/max-mode-self-knowledge.test.mjs ; PR #2215 CI verte'],
    tags: ['max', 'autonomy', 'self-knowledge', 'grounding'],
    validated: true,
    quality: 1,
    created_at: 1792325200000,
  }),

  {
    "source": "codex",
    "validated": true,
    "quality": 1,
    "created_at": 1797566453874,
    "tests": [
      "tests/local-pc-model.test.mjs",
      "tests/mentor-engine.test.mjs"
    ],
    "tags": [
      "mentor",
      "local-only",
      "retry",
      "zero-euro"
    ],
    "id": "codex-mentor-retry-inference-boundary-20261218",
    "domain": "inference-policy",
    "task": "Choisir un codeur pour reprendre une proposition refusée.",
    "input": "Le modèle du poste a reçu un premier retour de validation et la stratégie habituelle recommande une escalade distante.",
    "before": "Exclure le poste dès la première erreur et chercher un modèle en ligne, même quand ce trajet est interdit.",
    "after": "Appliquer la politique de calcul aux nouvelles tentatives. En LOCAL_ONLY, conserver le codeur autorisé tant que la correction locale est permise. Lier le coût au modèle et au fournisseur. Refuser une revue indépendante indisponible.",
    "rationale": "Un retour de validation change le contenu de la demande. Il ne donne ni permission de transmission ni voix indépendante au codeur."
  },
  Object.freeze({
    id: 'mentor-complete-proposal-validation-20261019',
    source: 'codex',
    domain: 'development-proposal-validation',
    task: 'Valider une proposition multi-fichier avant de préparer son paquet Teacher.',
    input: 'Une réponse de modèle peut contenir un fichier complet suivi d’un bloc tronqué, trop de changements ou plusieurs versions d’un même chemin.',
    before: 'Extraire les blocs qui semblent valides, tronquer la liste à la limite ou ignorer un doublon, puis préparer un paquet partiel.',
    after: 'Consommer et valider toute la proposition avant de la conserver : tous les fichiers doivent être complets, les chemins uniques et les limites respectées. Accepter LF et CRLF sans modifier le contenu; refuser placeholders et diffs. En cas d’erreur, effectuer seulement la réparation bornée existante et transmettre le code exact ainsi que le diagnostic typé et borné produit par le validateur : position/ligne du parseur ou SEARCH inspecté. Vérifier que le prompt de réparation consomme effectivement ce retour. Ne jamais recopier un payload ou un chemin non inspecté comme diagnostic; ne persister aucun paquet partiel ni observation de succès. Si le code validé oublie son test, compléter aussi après réparation dans le même budget global : valider séparément le test puis composer les fichiers, sans concaténer JSON et blocs EDIT. Refuser tout remplacement du code, chemin hors contrat, doublon ou dépassement de la limite agrégée.',
    rationale: 'Une extraction partielle transforme une réponse invalide en changement apparemment valide et peut perdre une partie de l’intention avant le contrôle Teacher.',
    tests: ['tests/mentor-engine.test.mjs: propositions tronquées, CRLF, diffs, dépassement de limite et doublons', 'tests/autonomy-bridge-preparer.test.mjs: vrai MentorEngine, réparation complète et persistance SQLite locale, sans contournement Teacher', 'tests/mentor-required-test-completion.test.mjs: composition JSON/EDIT initiale et réparée, budget et refus des ajouts non admissibles', 'tests/mentor-uninspected-repair-feedback.test.mjs: vrai parseur, diagnostic transmis au prompt, réparation de syntaxe et SEARCH, refus maintenus et payload non inspecté exclu'],
    tags: ['mentor', 'validation', 'complete-files', 'fail-closed', 'teacher'],
    validated: true,
    quality: 1,
    created_at: 1792438446000,
  }),
  Object.freeze({
    id: 'zero-cost-evidence-renewal-without-redeploy-20261019',
    source: 'codex',
    domain: 'zero-cost-runtime-continuity',
    task: 'Maintenir une autorisation fournisseur à durée courte sans créer un second propriétaire de déploiement.',
    input: 'Une preuve gratuite valide une heure peut expirer si les schedules GitHub sont retardés; changer un secret par promotion de version constitue aussi un déploiement.',
    before: 'Attendre uniquement le schedule ou promouvoir une nouvelle version Worker depuis le workflow de renouvellement.',
    after: 'Re-prouver le compte et ses limites auprès de la source autoritative, publier uniquement cette preuve dans le stockage privilégié existant, puis la lire au runtime avec le même validateur strict et la même expiration. Faire demander le renouvellement avant expiration par le heartbeat et le relay existants, avec admission atomique dédupliquée. Aucun allongement artificiel ni appel fournisseur en attente de preuve; le workflow de release reste seul propriétaire des versions et du trafic.',
    rationale: 'La preuve de gratuité et la promotion du code sont des responsabilités distinctes. Une autorisation expirée doit fermer le fournisseur et provoquer une demande de preuve neuve, sans relancer une release ni inventer une disponibilité.',
    tests: ['tests/zero-cost-proof-continuity.test.mjs: vrai SQLite, expiration, concurrence de renouvellement et HTTP déployé authentifié avec fournisseur fixture', 'tests/gen2/workers-ai-zero-cost-proof.test.mjs et tests/gen2/post-release-proof-suite.test.mjs: contrôles autoritatifs conservés, aucun déploiement secondaire'],
    tags: ['zero-cost', 'expiry', 'fail-closed', 'single-deployer', 'd1', 'heartbeat'],
    validated: true,
    quality: 1,
    created_at: 1792442400000,
  }),
  Object.freeze({
    id: 'codex-local-bridge-publication-evidence-20261021',
    source: 'CODEX',
    domain: 'autonomous-development-publication',
    task: 'Publier un paquet approuvé après son exécution isolée sur le PC.',
    input: 'Le PC a modifié les fichiers et exécuté les tests mais ne fournit aucun commit candidat GitHub.',
    before: 'Assimiler changed=true à une publication et exclure le résultat READY_FOR_REVIEW du relais existant.',
    after: 'Distinguer application locale testée et publication canonique. Réutiliser le publisher existant pour le même paquet Teacher, sa base corrélée, sa prise atomique et ses tests réels; conserver la preuve locale dans l’historique. Seul un SHA candidat effectivement publié ferme cette étape; ni échec ni annulation ne sont réactivés.',
    rationale: 'Une modification locale réussie ne crée pas le commit distant nécessaire à la CI et à la réconciliation durable.',
    tests: ['tests/local-bridge-publication.test.mjs: vrais fichiers Git isolés, npm, SQLite, retour persistant et relais dédupliqué; frontière GitHub simulée, aucune certification production'],
    tags: ['dev-bridge', 'publication', 'teacher', 'atomic-claim', 'evidence'],
    validated: true,
    quality: 1,
    created_at: 1792593000000,
  }),
  Object.freeze({
    id: 'codex-source-scoped-autonomy-admission-20261021',
    source: 'CODEX',
    domain: 'autonomy-admission',
    task: 'Rattacher un travail autonome à son périmètre canonique avant son admission durable.',
    input: 'Un producteur connu crée une réparation idempotente sans roadmap_id; son échec devient non bornable par les règles de roadmap.',
    before: 'Omettre le périmètre à la création puis neutraliser le contrôle de lancement pour ignorer les anciens échecs.',
    after: 'Fournir au producteur l’item canonique correspondant à sa responsabilité. Réconcilier un ancien oubli uniquement sur des identifiants et une provenance vérifiés, avec trace CODEX; préserver statut terminal, erreur, résultats et dates. Les autres échecs sans périmètre doivent toujours bloquer le lancement.',
    rationale: 'La limite de tentatives dépend du rattachement durable; réparer une métadonnée manquante ne signifie ni réussir ni réactiver la mission.',
    tests: ['tests/self-audit-roadmap-scope-migration.test.mjs: vrai SQLite 19 vers 20, conservation de toutes les colonnes hors contexte, idempotence, refus des missions sans provenance et garde de lancement inchangée', 'tests/gen2/self-audit-supervisor.test.mjs: admission des nouveaux travaux avec MEL-AUDIT-01'],
    tags: ['roadmap', 'scope', 'migration', 'fail-closed', 'terminal-state'],
    validated: true,
    quality: 1,
    created_at: 1792594800000,
  }),
  Object.freeze({
    id: 'codex-cloud-first-owner-fallback-20261021',
    source: 'codex',
    domain: 'autonomy-executor-admission',
    task: 'Garder le cloud autonome sans transformer la présence du PC en condition de progrès.',
    input: 'Un travail approuvé peut être exécuté dans le cloud alors qu un pont personnel est présent, absent ou indisponible.',
    before: 'Réserver le paquet au PC par heartbeat ou délai de grâce, consulter son IA après une simple panne sans opt-in, ou confondre mise en queue et exécution.',
    after: 'Envoyer immédiatement le travail approuvé au chemin cloud existant; conserver une seule attribution atomique. Le secours personnel exige un opt-in explicite et une indisponibilité cloud prouvée pour le même paquet, jamais sa simple présence. Reporter les blocages fournisseurs durablement et avec échéance pour avancer ailleurs puis reprendre sans doublon. Prouver séparément fichiers, tests, publication et validation; un dispatch ne vaut pas DONE_VERIFIED.',
    rationale: 'Une ressource personnelle facultative ne doit ni réserver le fonctionnement normal ni constituer une permission implicite. Les états persistants et les preuves exactes permettent la reprise indépendante de sa disponibilité.',
    tests: ['tests/cloud-first-autonomy.test.mjs: vrai SQLite, PC présent ou éteint, panne du relais, consentement, concurrence et reprise', 'tests/cloud-bridge-execution.test.mjs: vrais blocs du workflow Linux, tests npm et commit/push vers un remote Git jetable sans PC; aucune validation production revendiquée'],
    tags: ['cloud-first', 'owner-consent', 'atomic-claim', 'durable-retry', 'execution-evidence'],
    validated: true,
    quality: 1,
    created_at: 1792605804132,
  }),
  Object.freeze({
    id: 'codex-powershell-typed-null-atomic-config-20261021',
    source: 'codex',
    domain: 'windows-powershell-interop',
    task: 'Préserver le remplacement atomique de configuration lors des appels .NET depuis Windows PowerShell.',
    input: 'Une interface locale appelle File.Replace avec un paramètre chaîne optionnel nul pour conserver la configuration complète.',
    before: 'Supposer que $null est transmis comme une référence .NET nulle : Windows PowerShell peut le convertir en chaîne vide et File.Replace refuse alors ce chemin de sauvegarde.',
    after: 'Passer [NullString]::Value pour une vraie chaîne .NET nulle, conserver le remplacement atomique et vérifier le clic réel, le processus et les champs de configuration préservés sous Windows PowerShell. Ne pas contourner cette erreur par une réécriture tronquant le fichier.',
    rationale: 'Un contrôle syntaxique ou un test texte ne prouve pas la conversion des arguments par le moteur PowerShell réellement installé.',
    tests: ['Windows run 39677101733 : reproduction du chemin de sauvegarde vide sur le vrai bouton', 'Windows run 39677311333 : démarrage/arrêt/redémarrage et conservation de configuration franchis après NullString; échec ultérieur distinct du diagnostic UTF-8', 'tests/windows/companion-dev-executor-controls.ps1 : vrais processus et configuration jetable'],
    tags: ['powershell', 'dotnet', 'typed-null', 'atomic-config', 'windows-runtime'],
    validated: true,
    quality: 1,
    created_at: 1792617600000,
  }),
  {
    "id": "codex-owner-intent-version-release-cas-20261023",
    "source": "codex",
    "domain": "release-safety",
    "task": "Préserver un arrêt propriétaire pendant une release malgré les écritures techniques de pause.",
    "input": "La release capture un état initial, écrit plusieurs pauses techniques, puis vérifie le contrôle final avant reprise.",
    "before": "Comparer uniquement la révision finale permet de reprendre après un arrêt propriétaire antérieur à cette vérification ; comparer uniquement le timestamp initial confond arrêt et pause technique.",
    "after": "Conserver dans le contrôle canonique une version du choix propriétaire indépendante du compteur CAS ; les pauses de release la préservent, les actions propriétaire et sécurité la changent. Comparer le choix au snapshot pré-déploiement et conserver le CAS final atomique. Toute preuve absente ou périmée doit empêcher la reprise. Persister un verrou owner_stopped qui survit aux écritures techniques : seuls les chemins explicites du propriétaire peuvent le lever. Les écritures automatiques utilisent le CAS du snapshot D1 brut, distinct de sa projection normalisée. Vérifier la politique partagée sur états isolés et son prédicat CAS réel par SELECT sans arrêter MAX pour produire une preuve.",
    "rationale": "Un compteur technique indique une écriture, pas sa cause. Deux horloges dans le même contrôle distinguent le changement de décision de la persistance technique sans créer un moteur de reprise concurrent.",
    "tests": [
      "tests/release-launch-bootstrap.test.mjs: owner stop before the final release snapshot cannot be reclassified as an old pause (red on b05e2cb2, green with guard)",
      "tests/autonomy-control.test.mjs: persisted owner intent survives repeated technical pauses; owner/safety stops advance version; legacy fallback",
      "54 targeted autonomy control/API/bootstrap/recovery tests passed",
      "tests/owner-stop-automatic-writers.test.mjs: vrai SQLite, arrêt explicite et legacy, provenance technique, verrou persistant et reprise explicite",
      "tests/roadmap-recertification-mel-sec-04.test.mjs: bus réel, CAS SELECT seul, reçu runtime et admission unique; 135 tests ciblés réussis le 08/11/2026",
      "tests/roadmap-runtime-recertification.test.mjs: vrai tick MAX complet, policy.owner-stop.verify, audit corrélé, contrôle propriétaire inchangé; rouge sans recette, vert avec elle"
    ],
    "tags": [
      "release",
      "owner-intent",
      "cas",
      "pause",
      "fail-closed"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1792710885844
  },
  {
    "id": "claude-github-token-no-workflow-chaining-20261023",
    "source": "claude",
    "domain": "github-actions-chaining",
    "task": "Enchaîner CI candidate → promotion → release quand les runs sont lancés par le jeton automatique d’Actions.",
    "input": "Le pont lance full-candidate-ci par workflow_dispatch avec github.token ; la promotion écoute workflow_run et un cron horaire.",
    "before": "Compter sur workflow_run, sur un push fait avec github.token ou sur un cron : GitHub ne déclenche aucun workflow à partir d’un run du jeton automatique et saute souvent les crons ; la candidate verte e3bf819 a attendu des heures sans promotion.",
    "after": "Après un succès, lancer explicitement l’étape suivante par l’API workflow_dispatch (autorisée avec github.token) depuis le job qui vient de réussir ; garder les contrôles de l’étape suivante (MAX, SHA exact, Council). Ne jamais supposer qu’un cron ou un workflow_run prendra le relais.",
    "rationale": "Les événements issus de GITHUB_TOKEN sont volontairement inertes pour éviter les boucles ; seul workflow_dispatch/repository_dispatch fait exception.",
    "tests": [
      "full-candidate-ci 0bad46f : job request-promotion → mel-candidate-promotion dispatché (PR #2488)",
      "promotion 60f7c55 → PRODUCTION_RELEASE_DISPATCH → deploy-cloudflare-release 60f7c55 en cours (PR #2490)"
    ],
    "tags": [
      "github-actions",
      "workflow_dispatch",
      "promotion",
      "release"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1792800000000
  },
  {
    "id": "codex-max2-private-device-binding-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Vérifier l’identité du poste avant de déclarer une mission locale prête.",
    "input": "Le PC répond et dispose des bons modèles, mais son inscription diffère de celle du mandat.",
    "before": "Le diagnostic de disponibilité ne comparait pas le poste avec celui de la délégation.",
    "after": "Séparer les empreintes des modèles de la liaison privée au poste. Comparer les inscriptions par égalité stricte au diagnostic puis à l’exécution. En cas de changement, demander une nouvelle autorisation sans divulguer l’identifiant.",
    "rationale": "La disponibilité d’un poste et la ressemblance de son nom ne lui transmettent pas le mandat d’un autre.",
    "tests": [
      "tests/gen2/max2-one-click.test.mjs",
      "tests/contingency-heartbeat-release.test.mjs",
      "tests/autonomy-api.test.mjs"
    ],
    "tags": [
      "max2",
      "local-only",
      "admission",
      "identity"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797549659142
  },
  {
    "id": "codex-heartbeat-signed-delivery-20261217",
    "source": "codex",
    "domain": "reliability",
    "task": "Vérifier la remise d’une observation de disponibilité authentifiée.",
    "input": "Un service répond aux sondes alors que le moniteur indépendant ne remet aucune preuve signée.",
    "before": "La disponibilité HTTP et la réception du rapport étaient vérifiées séparément sans installation initiale de la clé du destinataire.",
    "after": "Valider les noms des liaisons distantes, installer la clé dédiée uniquement si elle manque au destinataire lors de la publication autorisée et préserver toute clé existante. Mesurer ensuite la remise par un accusé authentifié, tester le refus des altérations et des répétitions et garder le basculement indépendant.",
    "rationale": "Un service joignable peut rester invisible à la reprise après incident. Le contrôle de réception doit couvrir la chaîne de signature sans divulguer ni remplacer une clé active.",
    "tests": [
      "tests/contingency-heartbeat-release.test.mjs",
      "tests/contingency-probe-inbox.test.mjs",
      "tests/contingency-probe-auth.test.mjs"
    ],
    "tags": [
      "heartbeat",
      "continuity",
      "release",
      "receipt"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797548731387
  },
  {
    "id": "codex-max2-independent-regression-verdicts-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Conserver les preuves indépendantes lors de la vérification partielle d’un correctif.",
    "input": "Une expression du test ajouté est inconnue, mais une autre comparaison permet de trancher.",
    "before": "Abandonner tout le contrôle dès qu’une des deux versions est impossible à évaluer.",
    "after": "Examiner séparément chaque motif de refus. Si le test passait déjà ou si le correctif échoue, refuser. Vérifier aussi chaque ancien exemple réussi, même si le nouveau reste indécidable. Distinguer une expression inconnue de null et des valeurs valides comme zéro. Soumettre les cas restants aux tests isolés.",
    "rationale": "Une valeur inconnue limite seulement la conclusion qui dépend d’elle. Elle ne peut effacer une contradiction établie ailleurs.",
    "tests": [
      "node --test tests/gen2/max2-literal-check.test.mjs",
      "Refus indépendant avant ou après correction, exemple existant cassé et repli sur valeur nulle."
    ],
    "tags": [
      "max2",
      "local-only",
      "regression",
      "verification"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797552791502
  },
  {
    "id": "codex-max2-literal-contradiction-check-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Écarter une assertion dont la valeur est incompatible avec le changement proposé.",
    "input": "Le modèle corrige le calcul mais recopie le résultat du cas précédent ou produit un test qui passe déjà.",
    "before": "Une nouvelle entrée et une modification syntaxiquement correctes suffisaient pour soumettre un cas contradictoire à la revue.",
    "after": "Lorsque les deux fonctions et le test reposent sur des opérations littérales connues, comparer les valeurs avant et après sans charger le module proposé. Vérifier aussi les comparaisons de seuil. Refuser une nouvelle assertion déjà vraie, un résultat attendu faux ou la perte d’un exemple vérifié. Traiter le reste comme inconnu et exiger les tests isolés.",
    "rationale": "Une contradiction démontrable justifie un refus précoce. Les cas que le contrôle statique ne couvre pas restent à vérifier indépendamment.",
    "tests": [
      "node --test tests/gen2/max2-literal-boundaries.test.mjs tests/gen2/max2-literal-check.test.mjs",
      "Régressions pour un calcul corrigé avec une valeur fausse, un test déjà passant et la rupture du cas initial."
    ],
    "tags": [
      "max2",
      "local-only",
      "regression",
      "verification"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797542878359
  },
  {
    "id": "codex-max2-reviewed-goal-boundary-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Aider le modèle à choisir une entrée qui expose le défaut lorsque le test proposé reste générique.",
    "input": "Le plan indique seulement un cas limite. La demande précise une borne inclusive, un dénominateur nul ou une contrainte temporelle.",
    "before": "Une proposition pouvait réutiliser une entrée existante ou conserver le défaut dans la fonction modifiée.",
    "after": "Vérifier la structure du calcul, les noms des paramètres et les exemples relus avant de suggérer une entrée. Conserver les scénarios explicites, les limites du contexte et les contrôles des signatures et des assertions.",
    "rationale": "La sortie attendue doit être déterminée et testée indépendamment. Comparer le programme initial et le correctif, y compris hors des exemples montrés.",
    "tests": [
      "node --test tests/gen2/max2-reviewed-boundaries.test.mjs tests/gen2/max2-roadmap-coder.test.mjs",
      "Régressions locales sur la borne inclusive, la division par zéro et la minute UTC"
    ],
    "tags": [
      "max2",
      "local-only",
      "regression",
      "planning"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797539951798
  },
  {
    "id": "codex-max2-teacher-contract-cas-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Relire le même contrat de code au contrôle Teacher et lors du mandat MAX2.",
    "input": "Une demande locale conserve les plages de code dans la revue et la révision du contrat dans le contexte de mission. Les lectures SQL interviennent avant la prise en charge et avant le mandat.",
    "before": "Reconstituer un reçu avec une projection incomplète de la mission peut refuser une revue valide. Une modification concurrente après lecture peut aussi laisser une version obsolète.",
    "after": "Relire le contexte du contrat dans les deux opérations et vérifier sa valeur au moment de chaque écriture conditionnelle. Rejeter un contexte modifié même si la date de mise à jour est restée identique.",
    "rationale": "Une preuve ne reste reproductible que si les lecteurs disposent des mêmes données que le producteur. Le test doit aller de la création de la demande à la relecture du reçu.",
    "tests": [
      "tests/gen2/max2-local-teacher-review.test.mjs"
    ],
    "tags": [
      "max2",
      "teacher",
      "sqlite",
      "receipts"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797534596581
  },
  {
    "id": "codex-durable-development-audit-20261217",
    "source": "codex",
    "domain": "audit",
    "task": "Actualiser le rapport hebdomadaire après une réparation et identifier les modèles candidats.",
    "input": "Deux analyses d’une semaine arrivent dans le désordre. Des lignes du catalogue se contredisent.",
    "before": "Un ancien constat peut réapparaître. Un tarif manquant peut être interprété comme un prix nul.",
    "after": "Protéger toutes les écritures par la même version, vérifier la relecture transactionnelle et écarter un modèle dès qu’un tarif est inconnu ou contradictoire. Une proposition de mesure ne déclenche aucune inférence.",
    "rationale": "Seule la dernière observation durable doit guider le diagnostic. Un tarif explicite reste distinct d’une autorisation de dépense.",
    "tests": [
      "tests/development-audit.test.mjs",
      "tests/development-audit-persistence.test.mjs",
      "tests/workers-ai-catalog-proposals.test.mjs"
    ],
    "tags": [
      "audit",
      "d1",
      "zero-cost"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797522522613
  },
  {
    "id": "claude-bot-token-cannot-write-workflows-20261023",
    "source": "claude",
    "domain": "github-actions-permissions",
    "task": "Empêcher un agent autonome d’écrire des fichiers que son jeton ne peut pas pousser ou qui portent ses propres garde-fous.",
    "input": "Le mentor a écrit .github/workflows/gen2-49-portability-restore-ci.yml ; tests verts sur la candidate, push refusé.",
    "before": "Laisser le mentor cibler .github/workflows/ : GitHub refuse le push d’un GitHub App sans permission workflows et la mission retombe en REPAIR_REQUIRED après tous les tests.",
    "after": "Refuser au mentor toute écriture sous .github/workflows/ (lecture permise) ; une modification de workflow passe par une demande explicite du propriétaire. Ne pas élargir les droits du jeton du pont pour contourner.",
    "rationale": "Un agent qui peut réécrire ses workflows peut affaiblir ses propres contrôles ; le refus GitHub est aussi une frontière de sécurité.",
    "tests": [
      "run 40029891542 : remote rejected … without `workflows` permission",
      "tests/mentor-engine.test.mjs : mentor refuses workflow edits the Bridge token cannot push (PR #2487)"
    ],
    "tags": [
      "mentor",
      "workflows",
      "permissions",
      "security"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1792800000000
  },
  {
    "id": "codex-visible-chat-retry-before-followups-20261217",
    "source": "codex",
    "domain": "chat",
    "task": "Préserver le sens de la conversation après un échec ou une interruption.",
    "input": "Une question échoue alors que plusieurs demandes ont déjà été mises en attente.",
    "before": "Laisser une erreur technique en bas de page, ajouter la relance derrière les demandes suivantes ou conserver des attentes après un arrêt.",
    "after": "Rattacher la cause à la question, réutiliser son identifiant sur relance manuelle, conserver l’ordre des demandes dépendantes et marquer les envois annulés. Garder le brouillon en cours.",
    "rationale": "Un message en attente peut dépendre de la réponse précédente. Une confirmation incertaine exige un reçu distinct et ne doit pas être rejouée.",
    "tests": [
      "tests/chat-browser-lifecycle.test.mjs"
    ],
    "tags": [
      "chat",
      "browser",
      "queue",
      "accessibility"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797521382315
  },
  {
    "id": "claude-main-equal-is-not-candidate-applied-20261023",
    "source": "claude",
    "domain": "bridge-reconciliation",
    "task": "Décider si un paquet est déjà appliqué quand la candidate a divergé de main.",
    "input": "La candidate porte un doublon introduit par un paquet ; chaque correction du mentor restaure le contenu de main.",
    "before": "Annuler le paquet comme ALREADY_SATISFIED_ON_MAIN dès qu’il égale main : la candidate n’est jamais réparée et MAX boucle (13 missions annulées).",
    "after": "Ne considérer un paquet satisfait que s’il égale main ET le SHA exact de la candidate visée ; sinon l’appliquer normalement.",
    "rationale": "Main et la candidate sont deux états distincts ; l’égalité avec l’un ne prouve rien sur l’autre.",
    "tests": [
      "tests/gen2/cloud-bridge-fallback-contract.test.mjs (PR #2486)",
      "candidate e3bf819 : doublon MEL-MANIFEST-05 supprimé par le pont, CI complète verte"
    ],
    "tags": [
      "bridge",
      "candidate",
      "reconciliation",
      "divergence"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1792800000000
  },
  {
    "id": "codex-max2-contract-feedback-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Conserver l’interface publique quand un petit modèle local tente de la renommer.",
    "input": "Une proposition retire un export ou une méthode publique. La prochaine mission du même contrat doit rester liée à ses propres extraits approuvés.",
    "before": "Le refus ne produisait aucune observation exploitable pour la prochaine revue.",
    "after": "Transmettre seulement la catégorie API. Si le corps est complet et sans ambiguïté, cibler son unique retour. Pour un scénario temporel explicite, suggérer seulement une entrée distincte cohérente avec le plan. Garder le contrôle des exports et le budget de contexte.",
    "rationale": "Reprendre le texte rejeté réintroduirait la faute. Une suggestion ne constitue ni un résultat attendu ni une preuve de réussite.",
    "tests": [
      "node --test tests/gen2/max2-roadmap-coder.test.mjs",
      "Exercice local isolé sur une minute UTC, test en échec avant correction puis comparaison des 86400 secondes de la journée"
    ],
    "tags": [
      "max2",
      "local-only",
      "api",
      "regression"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797538258174
  },
  {
    "id": "codex-rollback-initial-propagation-20261217",
    "source": "codex",
    "domain": "release",
    "task": "Confirmer la restauration d’un Worker avant de finaliser le marqueur de pause.",
    "input": "Le contrôle partagé est déjà en pause alors que le code servi et la version de déploiement peuvent transitoirement diverger.",
    "before": "La finalisation pouvait échouer dès la première observation et masquer la famille de l’erreur.",
    "after": "Borner l’attente aux lectures initiales avant tout accès à la base. Vérifier la version restaurée et le code servi avant lecture, avant mise à jour et après relecture. Ne rejouer ni mutation ni conflit.",
    "rationale": "La pause partagée ne prouve pas l’identité du code. Une perte de preuve après confirmation doit arrêter la procédure.",
    "tests": [
      "tests/finalize-paused-release-rollback.test.mjs",
      "tests/production-sha-provenance.test.mjs"
    ],
    "tags": [
      "release",
      "rollback",
      "proof",
      "owner-stop"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797531004850
  },
  {
    "id": "codex-max2-strict-comparison-semantics-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Vérifier que le filtre de régression de MAX2 applique la comparaison réellement demandée par un test.",
    "input": "Une même valeur primitive peut être vérifiée par une assertion stricte, une inégalité, une comparaison dans assert.ok ou un test de valeur logique.",
    "before": "Changer la forme du test pouvait laisser passer une régression déjà verte. Assimiler toutes les égalités produirait aussi de faux refus sur le zéro signé.",
    "after": "Identifier le module importé et la méthode. Pour les primitives de node:assert/strict, appliquer Object.is ou sa négation. Pour les opérateurs === et !==, garder leur sémantique JavaScript. Vérifier les variantes avec le vrai moteur sur des exemples maîtrisés, y compris 0 et -0.",
    "rationale": "La comparaison choisie change le verdict. Réserver les expressions indécidables à une vérification isolée et ne jamais évaluer le code proposé dans le filtre.",
    "tests": [
      "tests/gen2/max2-literal-check.test.mjs"
    ],
    "tags": [
      "max2",
      "regression",
      "node-assert",
      "signed-zero"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797555527592
  },
  {
    "id": "codex-max2-substantive-paired-edits-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Écarter les corrections de façade avant la vérification du code local.",
    "input": "Une proposition contient du JavaScript valide et un test ajouté, mais peut laisser le programme identique, changer un contrat public ou se comparer à elle-même.",
    "before": "L’existence d’un changement textuel, d’un export de même nom et d’une assertion distincte ne suffisait pas à détecter ces erreurs.",
    "after": "Comparer les arbres syntaxiques, les signatures publiques statiquement identifiables et les opérandes observées. Conserver le test sur les versions fautive et corrigée comme preuve distincte.",
    "rationale": "Une assertion constante ou une fonction remplacée par une valeur ne peut pas prouver la correction visée.",
    "tests": [
      "node --test tests/gen2/max2-substantive-edits.test.mjs",
      "Validation locale de 1200 éditions et refus de 7200 propositions invalides par groupes de 20"
    ],
    "tags": [
      "max2",
      "local-only",
      "regression",
      "validation"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797538772366
  },
  {
    "id": "codex-max2-work-confirmed-result-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Reprendre un plan de travail et remettre un résultat vérifié à MAX2.",
    "input": "Une commande acceptée ou en attente a déjà un identifiant. La sauvegarde signée peut contenir un état de fin contradictoire.",
    "before": "Un accusé de mise en file pouvait libérer la tâche suivante et compter comme preuve d’exécution.",
    "after": "Vérifier le résultat brut et le résultat conservé, puis relire les statuts lors de la reprise et de la remise du reçu. Suspendre la chaîne sans réexécuter la commande ambiguë.",
    "rationale": "L’intégrité de la sauvegarde ne garantit pas l’achèvement de la tâche. Une relecture doit préserver l’original et éviter les doublons.",
    "tests": [
      "tests/work-result-guard.test.mjs"
    ],
    "tags": [
      "max2",
      "work",
      "resume"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797535631423
  },
  {
    "id": "codex-coalesce-overlapping-recovery-20261217",
    "source": "codex",
    "domain": "resilience",
    "task": "Décider d’une intervention unique quand plusieurs alarmes se chevauchent.",
    "input": "Une panne de déploiement, un contrôle en échec et une divergence de versions ciblent le même retour arrière.",
    "before": "Appeler le même exécuteur pour chaque alarme ou annoncer le succès dès réception de la demande.",
    "after": "Vérifier la pause et l’autorisation avant l’action. Mutualiser la tentative, conserver un reçu par cause et distinguer un effet externe de sa validation durable, y compris après perte de réponse.",
    "rationale": "Une action peut avoir déjà eu lieu malgré un échec du journal. Un rejeu au sein du même cycle pourrait écraser le résultat précédent.",
    "tests": [
      "tests/contingency-life-matrix.test.mjs",
      "tests/contingency-cycle.test.mjs",
      "tests/countermeasure-actions.test.mjs"
    ],
    "tags": [
      "recovery",
      "rollback",
      "safety",
      "evidence"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797524847206
  },
  {
    "id": "claude-council-rejection-resets-candidate-20261024",
    "source": "claude",
    "domain": "candidate-promotion",
    "task": "Que faire de la candidate quand le Council refuse sa promotion.",
    "input": "Un paquet refusé reste sur la candidate ; toute promotion suivante présente le même diff refusé.",
    "before": "Laisser la candidate en l’état après COUNCIL_REJECTED : chaque tentative ultérieure est refusée et MAX ne livre plus rien.",
    "after": "Sur REJECTED, remettre sur la candidate le contenu de main pour les fichiers du diff (commit, sans force push), relancer la CI et renvoyer les jobs fautifs en REPAIR_REQUIRED.",
    "rationale": "Un refus doit isoler le travail fautif, pas bloquer toute la chaîne derrière lui.",
    "tests": [
      "tests/gen2/max-promotion-contract.test.mjs (PR #2500)",
      ".github/workflows/mel-candidate-promotion.yml : bloc REJECTED"
    ],
    "tags": ["council", "candidate", "promotion", "max"],
    "validated": true,
    "quality": 1,
    "created_at": 1792838400000
  },
  {
    "id": "codex-retired-model-stale-routing-20261217",
    "source": "codex",
    "domain": "model-routing",
    "task": "Éviter le retour d’un modèle retiré après une migration.",
    "input": "Un classement ancien, un paramètre forcé ou un plan d’adaptation peut référencer un modèle retiré du catalogue.",
    "before": "La suppression d’une entrée du registre laisse les appels directs et les choix persistés intacts.",
    "after": "Exclure les modèles retirés à la sélection et à l’invocation. Tester les anciennes configurations et les classements enregistrés. Conserver les historiques sans transférer les votes ni les poids.",
    "rationale": "Une preuve de prix, de performance ou de compatibilité passée ne rétablit pas un modèle retiré.",
    "tests": [
      "tests/workers-ai-retirements.test.mjs — 24 identifiants, classement SQLite ancien, refus avant appel et voix absente"
    ],
    "tags": [
      "models",
      "routing",
      "deprecation",
      "council"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797505476076
  },
  {
    "id": "claude-zero-cost-proof-lists-every-model-20261024",
    "source": "claude",
    "domain": "model-governance",
    "task": "Ajouter ou classer un modèle Workers AI utilisé par le mentor.",
    "input": "gpt-oss-120b (priorité 50, utilisé par le Council) n’était jamais tenté par le mentor.",
    "before": "Ajouter le modèle au ModelRegistry seulement : le Zero-Euro Governor l’écarte sans erreur, faute de figurer dans la preuve zéro coût.",
    "after": "Aligner la liste models de la preuve (deploy-cloudflare-release.yml et workers-ai-zero-cost-proof-refresh.yml) sur les entrées Workers AI du ModelRegistry, et vérifier que l’adaptateur lit le format de réponse du modèle (output_text pour gpt-oss).",
    "rationale": "Un contrôle fail-closed exclut silencieusement : l’absence d’un modèle dans les tentatives est le seul signal.",
    "tests": [
      "tests/workers-ai-adapter-object-response.test.mjs (PR #2516)",
      "metrics.mentor.models : gpt-oss absent des providers_attempted en production"
    ],
    "tags": ["zero-cost", "workers-ai", "mentor", "governor"],
    "validated": true,
    "quality": 1,
    "created_at": 1792838400000
  },
  {
    "id": "codex-max2-guided-message-budget-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Vérifier la taille complète des demandes après apprentissage.",
    "input": "Des questions ajoutées au système peuvent faire refuser un plan dont les extraits respectent la limite.",
    "before": "Mesurer seulement les octets du contexte.",
    "after": "Comparer aussi les messages à la limite de l’exécuteur. En cas de dépassement, condenser les instructions redondantes sans modifier une preuve ni une demande déjà admissible.",
    "rationale": "Les bornes en octets et en caractères protègent des étapes distinctes.",
    "tests": [
      "node --test tests/gen2/max2-incident-learning.test.mjs tests/gen2/max2-local-step.test.mjs"
    ],
    "tags": [
      "max2",
      "local-only",
      "planning"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797619209570
  },
  {
    "id": "codex-max2-incident-plan-reinspection-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Reprendre la correction locale quand les deux plans sont irrecevables.",
    "input": "Une réponse dépasse la limite de champ et une autre laisse un champ vide.",
    "before": "Conserver les réponses derrière une erreur de contenu générique.",
    "after": "Projeter les deux motifs sans texte, préciser chaque champ avant Teacher et revalider toute la chaîne des anciens reçus sous le nouveau mandat.",
    "rationale": "Une reprise doit prouver la continuité de la mission et exiger une réponse complète du même modèle.",
    "tests": [
      "node --test tests/gen2/max2-local-teacher-review.test.mjs tests/active-mission-diagnostics.test.mjs tests/error-ledger.test.mjs"
    ],
    "tags": [
      "max2",
      "core",
      "local-only",
      "planning"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797617581231
  },
  {
    "id": "codex-max2-incident-transport-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Planifier sur le poste local désigné avant la revue de Teacher.",
    "input": "Une demande structurée reste bloquée sans commande lorsque le poste ne déclare pas cette capacité.",
    "before": "Attendre les ressources du poste à chaque cycle.",
    "after": "Figer le format annoncé avant Teacher et exiger le même JSON au retour. Revalider un démarrage sans commande après rotation et conserver les preuves.",
    "rationale": "Une version installée ne démontre pas une capacité. Un nœud démarré ne démontre pas un envoi.",
    "tests": [
      "node --test tests/gen2/max2-local-teacher-review.test.mjs tests/max2-local-plan-json.test.mjs"
    ],
    "tags": [
      "max2",
      "core",
      "local-only",
      "planning"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797613893981
  },
  {
    "id": "codex-max2-incident-plan-quality-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Rendre le plan de réparation admissible pour le codeur local.",
    "input": "Les deux commandes de planification ont réussi mais aucun plan ne satisfait les critères.",
    "before": "Signaler une erreur générique après les deux calculs.",
    "after": "Lier le format structuré au nouvel avis de Teacher, tester chaque réponse et orienter le refus vers le planificateur et sa régression.",
    "rationale": "Le succès du transport ne prouve ni la qualité du plan ni sa compatibilité avec le codeur.",
    "tests": [
      "node --test tests/gen2/max2-local-teacher-review.test.mjs tests/error-ledger.test.mjs"
    ],
    "tags": [
      "max2",
      "core",
      "local-only",
      "planning"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797609221521
  },
  {
    "id": "codex-core-verified-incident-plan-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Planifier une réparation issue du registre de CORE.",
    "input": "Le plan local de correction approuvé par Teacher est bloqué faute de numéro de feuille de route.",
    "before": "Exiger un identifiant de feuille de route pour toutes les missions.",
    "after": "Rattacher la demande à sa génération et aux fichiers examinés, conserver le créneau actif lors du réexamen de la révision, puis préparer le code local avec un test de régression.",
    "rationale": "Une réparation du registre a une identité vérifiable distincte de celle des objectifs planifiés.",
    "tests": [
      "node --test tests/gen2/max2-local-teacher-review.test.mjs tests/error-ledger.test.mjs"
    ],
    "tags": [
      "max2",
      "local-only",
      "core",
      "audit"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797605317197
  },
  {
    "id": "codex-max2-terminal-receipt-before-reinspection-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Reprendre un plan devenu obsolète pendant une inférence locale.",
    "input": "La commande est terminée mais son reçu partagé apparaît encore en attente après une interruption.",
    "before": "Redemander la vérification de Teacher en attendant le prochain cycle de maintenance.",
    "after": "Sous mandat et bail valides, rapprocher le reçu de la commande terminée avec vérification de la session, du poste et du plan. Laisser le contrôle de la mission au cycle suivant.",
    "rationale": "La fin d’une commande distincte ne prouve ni une autorisation de renvoi ni la validité du plan.",
    "tests": [
      "node --test tests/gen2/max2-local-teacher-review.test.mjs tests/gen2/periodic-atomic-dispatch-d1.test.mjs"
    ],
    "tags": [
      "max2",
      "local-only",
      "recovery",
      "audit"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797604220784
  },
  {
    "id": "codex-core-check-after-repair-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Vérifier la disponibilité de Work après une correction.",
    "input": "La mission liée est terminée et son incident reste visible dans le chat.",
    "before": "Attendre une nouvelle erreur sans rechercher de preuve de reprise.",
    "after": "Contrôler les lectures autorisées et vérifier les succès de la même opération après la mission. Conserver la récidive et distinguer la disponibilité du résultat de la commande initiale.",
    "rationale": "Un changement de phase et la réussite d’un autre outil ne prouvent pas que le problème est réglé.",
    "tests": [
      "node --test tests/core-supervision.test.mjs tests/professor-live-activity.test.mjs"
    ],
    "tags": [
      "core",
      "work",
      "recovery",
      "audit"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797601477960
  },
  {
    "id": "codex-max2-separate-command-history-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Vérifier si une commande du poste appartient au plan local en attente.",
    "input": "Une commande antérieure demeure affichée comme active après un changement de version. Un plan signé est marqué commencé avant toute soumission au modèle.",
    "before": "Utiliser le statut global du poste pour expliquer le blocage de tous les plans par une erreur de reçu Teacher.",
    "after": "Vérifier le journal, les bornes du plan signé et toutes les étapes de la commande. Distinguer une activité indépendante et ancienne pour le seul archivage. En cas de doute, retenir le plan et expliquer la vérification en attente. Refaire la revue et les contrôles avant toute exécution.",
    "rationale": "Un début de plan et une occupation du poste ne prouvent pas la soumission de cette mission. Un archivage ne libère aucune commande.",
    "tests": [
      "node --test tests/gen2/max2-local-teacher-review.test.mjs tests/active-mission-diagnostics.test.mjs"
    ],
    "tags": [
      "max2",
      "local-only",
      "recovery",
      "audit"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797600608498
  },
  {
    "id": "codex-max2-recover-before-submission-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Reprendre une planification locale après un changement de version et vérifier son effet.",
    "input": "Le graphe a démarré. La commande locale peut ne jamais avoir été envoyée. Le mandat a changé.",
    "before": "Assimiler une étape commencée à une exécution et répéter indéfiniment la demande de reçu.",
    "after": "Comparer le graphe signé, son historique, le reçu de revue, la réservation et les commandes du poste. Si aucune soumission ne peut avoir eu lieu, archiver sans transférer le mandat puis réinspecter. En cas de refus répété, isoler la cause dans une régression et contrôler le prochain résultat sur la même mission.",
    "rationale": "La réservation, le départ du modèle et une correction vérifiée sont trois faits distincts. Une reprise ne doit ni ignorer un travail déjà envoyé ni valider un résultat absent.",
    "tests": [
      "node --test tests/core-supervision.test.mjs tests/gen2/max2-local-teacher-review.test.mjs tests/active-mission-diagnostics.test.mjs"
    ],
    "tags": [
      "max2",
      "heartbeat",
      "local-only",
      "recovery"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797595292725
  },
  {
    "id": "codex-work-probe-before-insert-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Distinguer une première création, une reprise concurrente et une panne dans un registre de tâches.",
    "input": "Le lancement vérifie une clé avant insertion. Une seconde requête peut gagner la course pendant cette lecture.",
    "before": "Interpréter toute tâche absente comme un outil en panne ou considérer une lecture indéterminée comme une autorisation de créer.",
    "after": "Réserver le constat d’absence à la recherche interne avant insertion atomique. En cas de concurrence, relire et vérifier la tâche signée, son identité et son objectif. Conserver les erreurs des lectures strictes et des résultats ambigus.",
    "rationale": "Une alerte injustifiée peut provoquer une mission de réparation inutile. Un enregistrement illisible peut déjà représenter du travail actif.",
    "tests": [
      "node --test tests/mel-general-durable-work.test.mjs tests/gen2/guarded-agent-work-runner.test.mjs"
    ],
    "tags": [
      "work",
      "heartbeat",
      "idempotence",
      "audit"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797599003952
  },
  {
    "id": "codex-core-verify-incident-before-claim-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Superviser les échecs techniques de MAX2 et reprendre leur correction sans doubler les commandes.",
    "input": "Une commande est terminée en échec. Les cycles suivants relisent le même reçu. Une mission en attente peut être écartée au profit de la feuille de route.",
    "before": "Compter chaque attente de la même façon et lancer la revue hors du cycle après la création de la mission.",
    "after": "Corréler le dernier état à la mission, dédupliquer le défaut et lier le reçu de création avant la revue. Vérifier empreinte, génération, objectif et bail avant la sélection. Contrôler le résultat après reprise.",
    "rationale": "Une ligne en file ne constitue pas une exécution. Un échec définitif ne justifie ni un rejeu ni une élévation des droits.",
    "tests": [
      "node --test tests/core-supervision.test.mjs tests/gen2/max2-local-teacher-review.test.mjs tests/max-progress-watchdog.test.mjs"
    ],
    "tags": [
      "max2",
      "heartbeat",
      "local-only",
      "recovery"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797589702341
  },
  {
    "id": "codex-max2-bound-instrumentation-plan-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Planifier le développement d’une recette de vérification sur un petit modèle local.",
    "input": "La mission impose une modification et une régression. La première réponse du modèle se termine à la limite des jetons au milieu d’un objet imbriqué.",
    "before": "Proposer deux décisions au modèle puis attendre des réponses longues que la limite locale interrompt.",
    "after": "Vérifier le contrat et sa révision avant de choisir un format limité à la mise en œuvre. Conserver l’objectif, la revue, la version et une source inspectée. Contrôler la fin de la réponse, les champs, leur longueur et le chemin. Préserver les requêtes déjà signées.",
    "rationale": "Une demande de preuve logicielle ne constitue pas une autorisation de déclarer le comportement réel vérifié. Une réponse tronquée doit rester refusée.",
    "tests": [
      "node --test tests/max2-local-plan-json.test.mjs tests/gen2/max2-preteacher-admission.test.mjs tests/gen2/max2-local-teacher-review.test.mjs",
      "Contrôler les entrées des objectifs de la feuille de route avec plusieurs tailles de revue."
    ],
    "tags": [
      "max2",
      "planner",
      "local-only",
      "proof"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797587613199
  },
  {
    "id": "codex-max2-reinspect-in-held-second-pass-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Reprendre une mission locale après une nouvelle autorisation et un changement de version.",
    "input": "La mission a déjà repris au deuxième passage. Le reçu Teacher vise encore la version précédente.",
    "before": "Remettre à nouveau la mission en file et attendre un troisième passage que le superviseur ne sélectionne jamais.",
    "after": "Conserver la place déjà acquise au deuxième passage après vérification du mandat, du verrou et des reçus. Archiver la preuve précédente, demander une nouvelle inspection au cycle suivant et laisser intactes les missions passives.",
    "rationale": "Une réinspection du travail en cours doit rester soumise au même contrôle de concurrence. Une autorisation passée ne peut valider une nouvelle version.",
    "tests": [
      "node --test tests/gen2/max2-local-teacher-review.test.mjs tests/max-passive-queue-single-flight.test.mjs tests/multi-ai-xp-protocol.test.mjs"
    ],
    "tags": [
      "max2",
      "teacher",
      "local-only",
      "recovery"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797586400296
  },
  {
    "id": "codex-max2-preserve-tests-during-planning-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Évaluer un plan local destiné à une modification de code et un ajout de test.",
    "input": "Le plan emploie les bonnes clés mais propose de supprimer les tests existants dans une de ses consignes.",
    "before": "Choisir le premier plan bien formé puis attendre la rédaction du correctif pour détecter la suppression des tests.",
    "after": "Avant de choisir un plan, refuser les consignes explicites de suppression ou de désactivation des tests. Distinguer ces actions d’une interdiction ou d’un risque décrit. Si un autre plan possède déjà son propre reçu, le vérifier sans relancer la commande. Maintenir aussi les contrôles du code et de la régression.",
    "rationale": "La validité du format ne garantit pas la compatibilité avec un éditeur limité à l’ajout de tests. Les exemples de chemins peuvent être recopiés par un modèle local.",
    "tests": [
      "node --test tests/gen2/max2-focused-planning.test.mjs tests/multi-ai-xp-protocol.test.mjs",
      "Relecture de plans locaux sur deux modèles avec le même extrait de code et de test."
    ],
    "tags": [
      "max2",
      "local-only",
      "planner",
      "regression"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797585337804
  },
  {
    "id": "codex-max2-decouple-plan-live-proof-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Éviter qu’un petit planificateur local confonde une référence de code avec une preuve d’exécution.",
    "input": "Le modèle remplit le champ des contrôles avec un identifiant Git ou des valeurs factices.",
    "before": "Les refus répétés de plans bloquaient la production de code.",
    "after": "Pour une nouvelle paire relue, présenter ensemble la décision et son champ de preuve. Écrire explicitement la chaîne vide en l’absence de contrôle autorisé avant les métadonnées. Conserver l’objectif et les deux extraits complets. Quand il reste de la place sans contrôle externe, rappeler le chemin inspecté et le champ de preuve vide après l’objectif. Refuser les fichiers hors périmètre et vérifier le comportement.",
    "rationale": "Le format contraint réduit une erreur fréquente. Une référence de code ne prouve aucune exécution et une réponse bien formée peut être incorrecte.",
    "tests": [
      "node --test tests/gen2/max2-focused-planning.test.mjs tests/max2-local-plan-json.test.mjs",
      "Cinq essais avec un modèle local, cinq plans structurellement recevables. Résultats fonctionnels contrôlés séparément."
    ],
    "tags": [
      "max2",
      "local-only",
      "planner",
      "evidence"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797539470962
  },
  {
    "id": "codex-max2-evolution-proof-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Vérifier la boucle de correction de MAX2 sans modèle externe ni exécution du code reçu.",
    "input": "Une proposition modifie la source mais oublie la régression. Un appel direct au diagnostic peut produire un succès sans mission acceptée.",
    "before": "Un appel à Mentor et la lecture d’un historique ne garantissent ni correction ni seconde vérification.",
    "after": "Rejouer le refus, corriger uniquement la pièce manquante puis comparer avec une référence validée. Refuser une correction inchangée. Relier le résultat au SHA déployé, à la mission et à l’événement d’audit exact.",
    "rationale": "Les essais isolés mesurent le fonctionnement logiciel de la boucle. La preuve de terrain exige en plus le contrôle du déploiement et une trace durable.",
    "tests": [
      "tests/roadmap-recertification-mel-evol-03.test.mjs"
    ],
    "tags": [
      "max2",
      "evolution",
      "verification"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797535631167
  },
  {
    "id": "codex-atomic-measured-evolution-20261217",
    "source": "codex",
    "domain": "evolution",
    "task": "Convertir un écart mesuré en proposition persistante, suivie par version.",
    "input": "Une mesure peut être absente, invalide ou répétée pendant qu’un autre traitement examine la même demande.",
    "before": "Convertir une valeur vide en zéro ou enrichir le dossier par une deuxième écriture sans révision.",
    "after": "Valider les nombres et la cible, insérer la proposition complète en une écriture, dédupliquer par propriétaire et libellé canonique. Attendre la validation explicite et conserver la version antérieure jusqu’à la preuve de livraison.",
    "rationale": "Un écart déclaré ne prouve ni l’autorisation d’exécuter ni la réussite de la correction. Une reprise ne doit jamais écraser une revue concurrente.",
    "tests": [
      "tests/roadmap/evolution-measured.test.mjs",
      "tests/autonomy-runtime-evolution-queue-progress.test.mjs"
    ],
    "tags": [
      "founder",
      "approval",
      "evidence",
      "concurrency"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797522036685
  },
  {
    "id": "claude-batch-must-not-abort-on-one-source-20261024",
    "source": "claude",
    "domain": "resilience",
    "task": "Écrire une tâche périodique qui interroge plusieurs sources.",
    "input": "La veille interroge 14 sources ; une seule en panne faisait échouer tout le passage sans rien enregistrer.",
    "before": "Retourner FAILED à la première source en erreur : l’état n’est jamais sauvé, la tâche réessaie et échoue chaque heure (veille arrêtée du 19 au 24 octobre).",
    "after": "Noter chaque source en erreur dans failures, continuer avec les autres et enregistrer le passage ; n’échouer que si toutes les sources échouent. Un audit hebdomadaire vérifie que chaque tâche périodique a tourné dans 2 fois son intervalle.",
    "rationale": "Une tâche qui exige 100 % de sources disponibles finit par ne plus jamais tourner.",
    "tests": [
      "tests/gen2/capability-watch.test.mjs, tests/domain-audit.test.mjs (PR #2527)",
      "D1 capability_watch_state.ecosystem-canonical : dernier passage 2026-10-19"
    ],
    "tags": ["watch", "resilience", "batch", "audit"],
    "validated": true,
    "quality": 1,
    "created_at": 1792838400000
  },
  {
    "id": "codex-watch-admission-with-owner-priority-20261217",
    "source": "codex",
    "domain": "autonomy",
    "task": "Autoriser la transmission d’une découverte de la veille au développement supervisé.",
    "input": "Une même découverte arrive par deux exécutions. Entre-temps le propriétaire peut mettre en pause ou reporter.",
    "before": "Le chemin réel contournait la protection contre les doublons. Une lecture du statut pouvait lancer une revue. Une erreur mémorisée bloquait les tentatives suivantes.",
    "after": "Lire la sélection du superviseur et le contrôle propriétaire avant admission. Partager uniquement les admissions simultanées du même propriétaire dans la même base. Préserver la décision la plus récente, garder la déduplication D1 et réserver les reprises au chemin de réconciliation.",
    "rationale": "Une consultation ou une double soumission ne doit pas démarrer de nouvelles opérations quand une mission prioritaire attend.",
    "tests": [
      "tests/capability-watch-runtime.test.mjs",
      "tests/owner-development-queue.test.mjs",
      "tests/work-improvement-watch.test.mjs"
    ],
    "tags": [
      "watch",
      "admission",
      "roadmap"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797524078412
  },
  {
    "id": "claude-paged-export-must-shrink-on-memory-20261024",
    "source": "claude",
    "domain": "release-backup",
    "task": "Exporter une base qui grossit par pages de taille fixe.",
    "input": "La sauvegarde pré-déploiement lisait D1 par pages de 500 lignes ; avec des result_json lourds, D1 a répondu Memory limit exceeded before EOF.",
    "before": "Réessayer la même page 12 fois puis échouer : toutes les releases ont été bloquées de 11:57 à 16:33.",
    "after": "Sur une erreur mémoire, réduire la page de moitié et relire le même offset ; ne jamais réessayer à l’identique une requête trop lourde ; garder les contrôles de complétude stricts.",
    "rationale": "Une taille de page fixe est une bombe à retardement quand les lignes grossissent.",
    "tests": [
      "tests/predeploy-backup-adaptive-page.test.mjs (PR #2567)",
      "Release 40112125333 : sauvegarde réussie puis déploiement de 4a5c800"
    ],
    "tags": ["backup", "d1", "release", "pagination"],
    "validated": true,
    "quality": 1,
    "created_at": 1792857600000
  },
  {
    "id": "codex-max2-observations-before-limit-20261218",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Préserver les leçons utiles de Mentor quand un codeur accumule des diagnostics.",
    "input": "Une mémoire paginée contient des essais récents réservés à un contrat et des leçons plus anciennes.",
    "before": "La lecture limitait la liste avant de filtrer les essais. Une succession de refus suffisait à masquer les leçons. Une preuve abîmée pouvait faire passer un diagnostic pour une leçon.",
    "after": "Écarter les catégories réservées avant de limiter les résultats, en base et en mémoire. Contrôler aussi la catégorie lors du classement. Garder les observations disponibles dans leur historique et pour le retour du validateur lié au contrat.",
    "rationale": "Le volume des tentatives et la perte des métadonnées ne doivent modifier ni le niveau de confiance ni la disponibilité des leçons.",
    "tests": [
      "tests/mentor-engine.test.mjs",
      "tests/gen2/max2-roadmap-coder.test.mjs",
      "tests/autonomy-implementation-planner.test.mjs"
    ],
    "tags": [
      "max2",
      "mentor",
      "memory",
      "pagination"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797561365514
  },
  {
    "id": "codex-max2-coder-validator-memory-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Réutiliser le diagnostic d’un échec de génération locale sans répéter une commande déjà observée.",
    "input": "Un résultat local associé à un reçu a produit une erreur de syntaxe. Reprendre le texte rejeté dans la consigne suivante risque de propager l’erreur ou une instruction non fiable.",
    "before": "Le codeur abordait la mission suivante sans le diagnostic précis de la précédente. Un test au seul message différent pouvait masquer un doublon.",
    "after": "Mémoriser une catégorie du validateur par opération après relecture de son empreinte et de son autorisation. Reprendre uniquement cette catégorie pour une nouvelle demande du même contrat. Rechercher la substitution dans les nouveaux extraits revus.",
    "rationale": "L’observation reste distincte du savoir validé. Une modification de la mémoire après approbation doit laisser les données signées intactes et une nouvelle exécution exige ses propres autorisations.",
    "tests": [
      "tests/gen2/max2-roadmap-coder.test.mjs",
      "tests/autonomy-implementation-planner.test.mjs"
    ],
    "tags": [
      "max2",
      "local-only",
      "feedback",
      "mentor"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797533951546
  },
  {
    "id": "codex-max2-reviewed-code-regression-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Préparer une modification locale de MAX2 avec une régression vérifiable dans un contexte borné.",
    "input": "Comparer la taille des objectifs, plans et fichiers réels des contrats à la limite du codeur. Une réponse peut réécrire le test existant ou en répéter les arguments.",
    "before": "Transmettre tous les fichiers au codeur dépassait son budget avant la première inférence. Un commentaire pouvait être confondu avec une nouvelle régression.",
    "after": "Choisir avant Teacher un extrait de code et une assertion existante du contrat. Lier leurs empreintes au commit, contrôler les deux budgets, valider le JavaScript et ajouter une assertion distincte sans remplacer les anciennes.",
    "rationale": "Une paire de lignes tient dans le contexte local tout en gardant les fichiers complets pour la validation. Une modification proposée exige ensuite de vraies preuves de test et de CI.",
    "tests": [
      "tests/gen2/max2-roadmap-coder.test.mjs",
      "tests/autonomy-implementation-planner.test.mjs"
    ],
    "tags": [
      "max2",
      "local-only",
      "mentor",
      "regression"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797533486182
  },
  {
    "id": "codex-work-evidence-before-hand-in-20261217",
    "source": "codex",
    "domain": "autonomous-work",
    "task": "Vérifier la faisabilité et les conditions de remise avant de livrer une mission.",
    "input": "Une offre peut être incomplète. Les canaux disponibles et le contenu généré ne prouvent ni le mandat de publier ni la disponibilité des sources.",
    "before": "Confondre une donnée absente avec une autorisation, reprendre une évaluation refusée ou envoyer un document HTML sans demande de publication.",
    "after": "Exiger les états connus, conserver les refus explicites et contrôler les canaux requis. Suspendre la rédaction si les sources nécessaires manquent. En mode strictement local, une panne du PC arrête le cycle sur le premier essai.",
    "rationale": "Un autre nom de modèle peut viser le même PC. Une nouvelle tentative ne constitue ni une vérification indépendante ni une preuve de réussite.",
    "tests": [
      "tests/mel-work-stream.test.mjs",
      "tests/work-channels.test.mjs"
    ],
    "tags": [
      "work",
      "eligibility",
      "local-only",
      "receipts"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797515912346
  },
  {
    "id": "claude-heartbeat-list-must-stay-light-20261025",
    "source": "claude",
    "domain": "autonomy-runtime",
    "task": "Lister les missions à chaque tick d'un Worker cron.",
    "input": "list() lisait les 100 dernières dev_jobs complètes (17 Mo de JSON : requêtes Teacher/Council, historiques, patchs), plusieurs fois par tick.",
    "before": "Chaque tick mourait en mémoire avant d'écrire : MAX en boucle LEASE_BUSY, mission QUEUED 7 h sans aucune trace d'erreur.",
    "after": "Une liste lue par le chemin chaud ne charge pas les gros JSON des lignes terminées ; seul get() ou une option explicite { full: true } les lit. Mesurer la taille réelle des lignes en prod quand un tick meurt sans trace.",
    "rationale": "Un tick tué ne journalise rien : l'absence d'erreur avec un bail toujours occupé signale une mort mémoire/CPU, pas une attente.",
    "tests": [
      "tests/dev-job-list-light.test.mjs (PR #2612)",
      "Prod 25/10 après release 7d5daa4 : FOUNDER-01 QUEUED -> COUNCIL_COMPLETE -> WAITING_TEACHER -> TEACHER_APPROVED en 1 min, FOUNDER-02 créée et approuvée"
    ],
    "tags": ["autonomy", "d1", "memory", "cron", "max"],
    "validated": true,
    "quality": 1,
    "created_at": 1792886400000
  },
  {
    "id": "codex-connection-ui-evidence-20261217",
    "source": "codex",
    "domain": "connectors",
    "task": "Afficher les états de compte, de test et de suivi d’entraînement dans Professeur.",
    "input": "Un retour OAuth peut être rejoué. Deux rafraîchissements ou une erreur du coffre peuvent laisser un voyant périmé.",
    "before": "Une URL de retour, un statut HTTP ou la présence d’un compte pouvaient afficher une opération comme vérifiée.",
    "after": "Contrôler le fournisseur, le service et la sonde, ignorer les réponses dépassées et distinguer un coffre indisponible d’un consentement manquant. Une liaison seule ne vérifie aucune lecture de messages.",
    "rationale": "Un diagnostic fiable évite de redemander les identifiants ou de confondre une configuration avec une permission effective.",
    "tests": [
      "tests/professor-service-feedback.test.mjs",
      "tests/full-interface-client-runtime.test.mjs"
    ],
    "tags": [
      "oauth",
      "availability",
      "evidence"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797523614764
  },
  {
    "id": "claude-lease-must-outlive-the-work-20261025",
    "source": "claude",
    "domain": "autonomy-runtime",
    "task": "Protéger une tâche cron longue par un bail.",
    "input": "Bail fixe de 90 s alors qu'un tick attend les modèles plusieurs minutes.",
    "before": "Deux ticks travaillaient la même mission : JOB_UPDATE_CONFLICT, propositions jetées, TEACHER_REQUEST_ALREADY_PENDING.",
    "after": "Un bail court doit être renouvelé par son propriétaire tant qu'il vit (expire seul si le tick meurt) ; une écriture finale après une longue attente sait se réappliquer sur la dernière version si l'approbation tient toujours.",
    "rationale": "Un bail plus court que le travail protégé n'exclut rien.",
    "tests": [
      "tests/autonomy-lease-renewal.test.mjs (PR #2619)",
      "tests/autonomy-implementation-planner.test.mjs (PR #2617)",
      "Prod 25/10 : plus aucun JOB_UPDATE_CONFLICT après e9d6d7da ; FOUNDER-01 COMPLETED à 09:02 UTC"
    ],
    "tags": [
      "autonomy",
      "lease",
      "cas",
      "max"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1792915200000
  },
  {
    "id": "codex-cancel-concurrent-model-work-20261217",
    "source": "codex",
    "domain": "orchestration",
    "task": "Annuler une comparaison de modèles au départ du demandeur ou à l’expiration de sa requête.",
    "input": "Le navigateur et le serveur cessent d’attendre, tandis que le répartiteur peut encore démarrer d’autres modèles.",
    "before": "Limiter uniquement la promesse attendue ou lire un signal de contrôle dans le corps du message.",
    "after": "Propager le signal réel du client et le délai serveur via le contexte du bus jusqu’au répartiteur. Libérer l’appel même si le fournisseur ne coopère pas. Interdire les relances après annulation.",
    "rationale": "Une attente bornée et un arrêt du travail sont deux propriétés à tester séparément, sans attribuer à un fournisseur une annulation qu’il n’a pas confirmée.",
    "tests": [
      "tests/augmentio-request-abort.test.mjs"
    ],
    "tags": [
      "augmentio",
      "abort",
      "deadline"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797521028993
  },
  {
    "id": "claude-hidden-cap-must-not-override-setting-20261025",
    "source": "claude",
    "domain": "mentor",
    "task": "Régler le délai des appels aux modèles.",
    "input": "invokeTimeoutMs = 50 s, mais boundedMentorInvoke plafonnait tout appel à 30 s.",
    "before": "Presque toutes les propositions finissaient en MENTOR_PROVIDER_TIMEOUT malgré le réglage annoncé.",
    "after": "Un plafond interne ne doit jamais contredire un réglage : un test vérifie que la borne basse honore la valeur configurée.",
    "rationale": "Le réglage visible mentait sur le comportement réel.",
    "tests": [
      "tests/mentor-engine.test.mjs « per-call cap » (PR #2628)",
      "Prod 25/10 après a89d201a : FOUNDER-03 paquet READY sans timeout"
    ],
    "tags": [
      "mentor",
      "timeout",
      "models"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1792915200000
  },
  {
    "id": "codex-ui-reload-document-20261218",
    "source": "codex",
    "domain": "interface-reliability",
    "task": "Vérifier la restauration d’une fenêtre après rechargement du navigateur.",
    "input": "Le navigateur accepte la demande de rechargement pendant que le document précédent signale encore un chargement terminé.",
    "before": "Le contrôle lisait parfois l’ancien document ou un nouveau document incomplet et comparait seulement l’abscisse à une valeur susceptible d’avoir été réécrite.",
    "after": "Relever l’identifiant du chargement principal avant la navigation. Attendre un nouvel identifiant stable de part et d’autre du contrôle de fin de chargement. Vérifier la visibilité et comparer les deux coordonnées au déplacement initial et au stockage.",
    "rationale": "Un document déjà prêt ne prouve aucun rechargement. Si la navigation échoue ou dépasse le délai, interrompre la vérification au lieu de valider la fenêtre précédente.",
    "tests": [
      "tests/verify-interface-browser-startup.test.mjs",
      "scripts/verify-interface-browser.mjs"
    ],
    "tags": [
      "chromium",
      "navigation",
      "reload",
      "persistence"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797555219315
  },
  {
    "id": "codex-verify-visible-panel-navigation-20261217",
    "source": "codex",
    "domain": "accessibility",
    "task": "Contrôler la navigation clavier en mode complet sur bureau et sur téléphone.",
    "input": "Le panneau demandé peut se trouver dans un menu secondaire et une page déjà active peut rester visible.",
    "before": "Un sélecteur facultatif absent laissait le contrôle examiner le panneau précédent. La synthèse pouvait citer deux tailles sans les mêmes parcours.",
    "after": "Ouvrir au clavier, vérifier la cible active, le retour du focus, les onglets et la géométrie. Exiger les mêmes parcours sur les deux écrans et une identité déployée constante. Conserver les actions sensibles au statut bloqué.",
    "rationale": "Seul le panneau atteint fournit une observation pertinente. Une réponse de la page ou une inspection sans action ne suffit pas à valider une opération.",
    "tests": [
      "tests/ui-release-browser.test.mjs",
      "tests/ui-audit-controls.test.mjs"
    ],
    "tags": [
      "accessibility",
      "keyboard",
      "release"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797523199744
  },
  {
    "id": "claude-shared-candidate-follows-main-20261025",
    "source": "claude",
    "domain": "release",
    "task": "Tenir la branche candidate partagée à jour.",
    "input": "Les fusions du propriétaire arrivaient sur main seulement ; candidate 165 commits en retard.",
    "before": "Le pont testait du code périmé et le mentor réparait des tests déjà corrigés.",
    "after": "À chaque push sur main, avancer la candidate en fast-forward si elle n'a rien de propre ; jamais de force push.",
    "rationale": "Une branche de travail partagée qui ne suit pas la source de vérité fait tester le passé.",
    "tests": [
      "workflow candidate-fast-forward (PR #2633), run réussi : candidate -> a89d201a"
    ],
    "tags": [
      "candidate",
      "branches",
      "ci"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1792915200000
  },
  {
    "id": "claude-origin-is-not-target-roadmap-20261025",
    "source": "claude",
    "domain": "autonomy-supervisor",
    "task": "Filtrer les missions dont l'item de feuille de route est clos.",
    "input": "Les découvertes de veille portaient roadmap_id GEN2-42 (leur origine), item DONE_VERIFIED.",
    "before": "Toutes les découvertes étaient écartées comme « déjà faites » : chaîne veille -> mentor -> prod morte depuis des jours.",
    "after": "Distinguer l'item d'origine de l'item à réaliser ; une découverte est son propre objectif.",
    "rationale": "Un identifiant de provenance utilisé comme identifiant de cible bloque silencieusement tout un flux.",
    "tests": [
      "tests/autonomy-watch-discovery-selection.test.mjs (PR #2635)",
      "Prod 25/10 : ecosystem-watch-aab2c00… QUEUED depuis 02:57 -> TEACHER_APPROVED à 09:15 UTC"
    ],
    "tags": [
      "veille",
      "supervisor",
      "roadmap"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1792915200000
  },
  {
    "id": "codex-atomic-cloud-reservation-20261217",
    "source": "codex",
    "domain": "cost-governance",
    "task": "Protéger un quota partagé entre plusieurs appels simultanés.",
    "input": "Les tâches de fond, le chat et les votes lisent le même solde avant de lancer leurs inférences.",
    "before": "Lire le solde avant chaque appel et débiter après la réponse autorise plusieurs dépenses du même solde.",
    "after": "Réserver le coût estimé par écriture conditionnelle avant tout envoi. Réconcilier la réservation sur le jour initial avec les mesures valides. En cas de doute sur l’envoi ou sur le débit, conserver la réservation sans relancer.",
    "rationale": "Une vérification séparée du débit ne protège pas contre deux requêtes concurrentes. Le compteur estime la consommation et ne prouve pas la facture.",
    "tests": [
      "tests/neuron-concurrent-admission.test.mjs — 60 requêtes, 3 admises, bonus unique, annulation et changement de jour sur SQLite"
    ],
    "tags": [
      "budget",
      "concurrency",
      "workers-ai",
      "d1"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797505018294
  },
  {
    "id": "claude-zero-cost-proof-checked-against-invoice-20261025",
    "source": "claude",
    "domain": "cost-governance",
    "task": "Garantir la politique zéro dépense Workers AI.",
    "input": "Le gouverneur zéro-coût acceptait une preuve « offre Workers Free, dépassement refusé » fondée sur un droit d'API, sans lecture de la facture.",
    "before": "Le compte était en Workers Paid : 6,38 M neurones facturés, 70,15 $ en octobre, sans qu'aucun garde-fou ne réagisse.",
    "after": "Plafond dur mesuré côté MEL (compteur D1 journalier, refus au-delà de 9 000 neurones, refus si le compteur est illisible) ; la preuve d'offre n'est plus la seule barrière.",
    "rationale": "Une preuve indirecte de gratuité doit être confrontée à la consommation réellement facturée ; seule une limite mesurée par le consommateur garantit zéro dépense.",
    "tests": [
      "tests/workers-ai-neuron-budget.test.mjs (PR #2664)",
      "Facture Cloudflare 25/10 : Regular Twitch Neurons 70,15 $"
    ],
    "tags": [
      "zero-cost",
      "workers-ai",
      "billing"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1792944000000
  },
  {
    "id": "claude-new-test-where-imports-resolve-20261025",
    "source": "claude",
    "domain": "mentor",
    "task": "Accepter les nouveaux tests proposés par le mentor.",
    "input": "Le mentor pouvait créer tests/src/roadmap/master-roadmap.test.mjs, avec des imports ../src/... écrits pour la racine de tests/.",
    "before": "FOUNDER-02 a épuisé toutes ses réparations sur un test qui ne pouvait pas charger son module.",
    "after": "Un nouveau test n'est accepté que directement dans tests/, et le refus explique pourquoi au modèle.",
    "rationale": "Un fichier généré doit être placé là où ses chemins relatifs résolvent ; sinon chaque réparation échoue pour une raison invisible au modèle.",
    "tests": [
      "tests/mentor-candidate-safety.test.mjs (PR #2663)",
      "Prod 25/10 : FOUNDER-02 MAX_REPAIR_ATTEMPTS_EXHAUSTED sur tests/src/roadmap/master-roadmap.test.mjs"
    ],
    "tags": [
      "mentor",
      "tests",
      "imports"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1792944000000
  },
  {
    "id": "codex-chat-archive-winning-exchange-20261218",
    "source": "codex",
    "domain": "chat",
    "task": "Conserver une réponse cohérente entre le chat, la mémoire et la synchronisation après plusieurs envois.",
    "input": "Un client réutilise une clé de message après interruption ou deux tentatives enregistrent des contenus différents en parallèle.",
    "before": "Une insertion ignorée peut laisser l’archive intacte tout en affichant une réponse différente ou en avançant le curseur de synchronisation.",
    "after": "Relire le tour archivé avant de confirmer la sauvegarde. Refuser une autre question pour la même clé. Lors de la reprise de la mémoire, conserver le texte, la provenance et la date de la ligne réellement écrite.",
    "rationale": "Un identifiant stable limite les doublons. Seul le contenu enregistré permet de confirmer ce que l’utilisateur pourra relire.",
    "tests": [
      "tests/chat-conversation-count.test.mjs",
      "tests/memory-live-exchange-sync.test.mjs"
    ],
    "tags": [
      "chat",
      "archive",
      "memory",
      "idempotency"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797559822665
  },
  {
    "id": "codex-tab-owned-archive-recovery-20261217",
    "source": "codex",
    "domain": "chat",
    "task": "Conserver le bon contexte quand plusieurs pages travaillent en même temps.",
    "input": "Trois pages répondent correctement puis deux retrouvent le mauvais fil au rechargement.",
    "before": "Un identifiant de conversation partagé entre onglets et la dernière réponse globale mélangent des tâches indépendantes.",
    "after": "Conserver le fil dans la session de chaque onglet et attribuer les nouvelles archives au propriétaire authentifié. Relire le fil exact après interruption, écarter toute réponse tardive après changement de conversation et ne pas renvoyer automatiquement une commande.",
    "rationale": "Le stockage local est commun à toutes les pages du site. Une récupération par identifiant exige une archive dont le propriétaire est vérifié.",
    "tests": [
      "tests/chat-browser-lifecycle.test.mjs — trois onglets distincts",
      "tests/chat-archive-owner.test.mjs — archives et isolation du propriétaire",
      "tests/mel-auto-relaunch.test.mjs — changement de fil pendant une lecture"
    ],
    "tags": [
      "chat",
      "recovery",
      "session",
      "archive"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797506012561
  },
  {
    "id": "claude-reasoning-model-token-budget-20261025",
    "domain": "evaluation",
    "task": "Mesurer MEL avec un modèle qui raisonne avant de répondre.",
    "input": "Le benchmark général appelait glm-4.7-flash avec max_tokens 512.",
    "before": "Toutes les mesures échouaient EMPTY_BENCHMARK_RESPONSE ; la page affichait un vieux 25,6 % comme score courant.",
    "after": "max_tokens 2048 pour le benchmark ; la carte LoRA n'affiche plus le score général comme score du checkpoint. Pour les critiques Council et propositions Mentor, demander une réponse visible avec enable_thinking=false uniquement sur les modèles dont Cloudflare documente ce réglage optionnel, dont GLM-4.7-Flash. Conserver le budget, le registre, la preuve zéro coût et le quorum ; un raisonnement sans réponse finale ne constitue jamais un vote. Le chat ordinaire et les modèles au raisonnement obligatoire restent inchangés.",
    "rationale": "Un modèle à raisonnement consomme son budget de tokens avant la réponse finale : un budget trop court donne une réponse vide, pas un mauvais score.",
    "tests": [
      "PR #2694",
      "D1 mentor_lessons BENCHMARK_CADENCE : failure EMPTY_BENCHMARK_RESPONSE répété",
      "Cloudflare official schema src/content/workers-ai-models/glm-4.7-flash.json, blob f6716f080149dbc3734cf0886d9054b7593665a5: chat_template_kwargs.enable_thinking boolean default true",
      "tests/council-nonreasoning-cloudflare-contract.test.mjs et tests/council-review-adapter-contract.test.mjs : réponse visible GLM, quorum complet réel et silences conservés; régression rouge avant réglage"
    ],
    "tags": [
      "benchmark",
      "reasoning-model",
      "workers-ai"
    ],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1792944000000
  },
  {
    "id": "codex-fence-checkpoint-on-takeover-20261217",
    "source": "codex",
    "domain": "autonomy",
    "task": "Reprendre une étape de mission après interruption du cycle en conservant son identité.",
    "input": "Deux cycles peuvent observer le même état avant une écriture et un ancien résultat peut arriver après reprise.",
    "before": "Écrire sans comparer la tentative courante permettait de clore le travail de son successeur.",
    "after": "Comparer dans la même écriture le point de reprise, le propriétaire, la génération du verrou et son expiration. N’accepter la fin que pour la tentative active. Conserver un état illisible pour diagnostic.",
    "rationale": "Le nom du propriétaire peut être réutilisé. Un constat effectué avant une attente asynchrone ne garantit plus le droit d’écriture au retour.",
    "tests": [
      "tests/autonomy-runtime-lease.test.mjs",
      "tests/autonomy-runtime-lease-races.test.mjs",
      "tests/autonomy-runtime.test.mjs",
      "tests/bridge-attempt-killed.test.mjs"
    ],
    "tags": [
      "max",
      "resilience",
      "checkpoint",
      "mentor"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797517982482
  },
  {
    "id": "claude-limited-budget-proof-runs-weekly-20261025",
    "domain": "release",
    "task": "Choisir la fréquence des preuves de release.",
    "input": "Chaque release rejouait les preuves lourdes (MEDIA-02, Council, navigateur) sur le budget IA journalier.",
    "before": "Des releases échouaient et revenaient en arrière sur un 429 du plafond de neurones ou un 503 du Council.",
    "after": "Les preuves qui consomment un budget limité ne tournent qu'à la première release de la semaine UTC.",
    "rationale": "Une preuve qui dépense un quota partagé ne doit pas être rejouée à chaque release : elle finit par faire échouer la release qu'elle protège.",
    "tests": [
      "PR #2679",
      "PR #2682"
    ],
    "tags": [
      "release",
      "budget",
      "proofs"
    ],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1792944000000
  },
  {
    "source": "codex",
    "validated": true,
    "quality": 1,
    "created_at": 1797563684242,
    "tests": [
      "tests/augmentio-http-chat-adapter.test.mjs"
    ],
    "tags": [
      "max2",
      "zero-euro",
      "augmentio",
      "configuration"
    ],
    "id": "codex-max2-zero-euro-exact-amounts-20261218",
    "domain": "zero-euro",
    "task": "Préserver le coût et le modèle autorisés lors de la préparation d’une requête.",
    "input": "Un tarif mal typé dans la configuration vaut zéro après conversion numérique. Les réglages de génération peuvent aussi changer le modèle envoyé.",
    "before": "Convertir le tarif avec Number avant de contrôler le type et ajouter les réglages après le modèle et les messages.",
    "after": "Valider le montant décimal dès sa lecture et à la décision de dépense. Refuser une valeur non nulle arrondie à zéro et les montants contradictoires. Fixer le modèle autorisé et les messages après les options de génération, puis tester la requête assemblée sans envoi externe.",
    "rationale": "Le contrôle du budget perd sa valeur quand la conversion efface une information ou quand la requête vise un autre modèle."
  },
  {
    "id": "codex-repair-episode-after-confirmation-20261217",
    "source": "codex",
    "domain": "audit",
    "task": "Suivre une réparation entre plusieurs audits et après un redémarrage.",
    "input": "Un défaut peut disparaître puis revenir alors que la file conserve encore les clés de sa première occurrence.",
    "before": "Dédupliquer pour toujours sur le code du défaut ou compter une relecture du même reçu comme un nouvel essai.",
    "after": "Conserver une clé stable durant chaque épisode. Changer cette clé après une mesure complète postérieure à la mission correspondante, puis contrôler l’identité et les dates du reçu avant de conclure.",
    "rationale": "La déduplication doit protéger une mission en cours sans bloquer une récidive ni consommer artificiellement les tentatives restantes.",
    "tests": [
      "tests/outcome-loop.test.mjs",
      "tests/gen2/self-audit-supervisor.test.mjs"
    ],
    "tags": [
      "audit",
      "recovery",
      "idempotency",
      "evidence"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797524554608
  },
  {
    "id": "claude-clone-test-sees-committed-files-20261025",
    "domain": "tests",
    "task": "Lancer un test qui clone le dépôt.",
    "input": "Un test cloud-bridge clonait le dépôt alors qu'un nouveau fichier importé n'était pas commité.",
    "before": "Le test échouait localement sur un import introuvable.",
    "after": "Commiter avant de lancer un test fondé sur un clone.",
    "rationale": "Un test qui clone le dépôt ne voit que les fichiers commités.",
    "tests": [
      "Session 25/10 : échec local cloud-bridge puis succès après commit"
    ],
    "tags": [
      "tests",
      "git"
    ],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1792944000000
  },
  {
    "source": "codex",
    "validated": true,
    "quality": 1,
    "created_at": 1797567449110,
    "tests": [
      "tests/chat-local-memory.test.mjs",
      "tests/native-chat-memory.test.mjs"
    ],
    "tags": [
      "memory",
      "migrations",
      "sqlite",
      "chat"
    ],
    "id": "codex-chat-memory-installed-layout-20261218",
    "domain": "memory",
    "task": "Assurer la même écriture de mémoire explicite après installation ou création à la demande.",
    "input": "La table livrée par les migrations exige une date de création et utilise un intervalle de validité. La table initialisée par le chat possède une colonne de révocation.",
    "before": "Tester seulement une base vide puis déduire le schéma en tentant plusieurs écritures de formes différentes.",
    "after": "Tester chaque définition de table réellement livrée. Identifier ses colonnes avant toute insertion et réutiliser les mêmes critères de validité pour le dédoublonnage et la lecture. Signaler au chat les confirmations manquantes.",
    "rationale": "Créer une table si elle manque ne modifie jamais une installation existante. Un acquittement perdu laisse le résultat de l’écriture incertain."
  },
  {
    "id": "codex-local-memory-through-serialized-turn-20261217",
    "source": "codex",
    "domain": "memory",
    "task": "Préserver le rappel en conversation locale après une interruption ou un changement de fil.",
    "input": "Une mémoire peut exister en base et disparaître du contexte après la réduction de la requête locale.",
    "before": "Contrôler la présence en base ou la taille du prompt en amont et rejouer une écriture dont on ignore le résultat.",
    "after": "Sélectionner et borner les faits explicites pertinents, les encadrer comme données sans autorité et vérifier le contenu réellement sérialisé. Insérer en une seule opération conditionnelle, sans seconde écriture après un accusé incertain.",
    "rationale": "La persistance et la transmission sont deux preuves distinctes. Les écritures concurrentes et les données expirées ne doivent pas fausser le rappel.",
    "tests": [
      "tests/chat-local-memory.test.mjs"
    ],
    "tags": [
      "memory",
      "local",
      "concurrency"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797520618736
  },
  {
    "id": "claude-budget-meter-needs-every-model-rate-20261026",
    "domain": "budget",
    "task": "Plafonner la dépense IA par un compteur estimé.",
    "input": "Le compteur de neurones appliquait le tarif plafond aux modèles absents de sa table, dont le modèle principal glm-4.7-flash.",
    "before": "Plafond atteint après ~20 appels par jour : 2 100 refus le 25/10, chat bloqué, preuve MEDIA-02 en 429 et release annulée.",
    "after": "Tarifs officiels de chaque modèle du ModelRegistry ; un test impose qu'aucun modèle utilisé ne soit compté au plafond inconnu.",
    "rationale": "Un garde-fou de dépense estimé doit connaître le tarif réel de chaque modèle utilisé ; une surestimation silencieuse affame tout le système.",
    "tests": [
      "PR #2708",
      "D1 mel_ai_neuron_budget 26/10 : 9 459 neurones pour 25 appels"
    ],
    "tags": [
      "zero-cost",
      "workers-ai",
      "budget"
    ],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1793000000000
  },
  {
    "id": "codex-focused-context-before-repository-20261217",
    "source": "codex",
    "domain": "chat",
    "task": "Répondre à une question courte ou donner un exemple de code autonome.",
    "input": "Le nom d’une fonction peut apparaître dans une demande sans aucune référence à un dépôt.",
    "before": "Déclencher une recherche de code et charger un manuel opérationnel volumineux avant de répondre.",
    "after": "Distinguer la génération autonome des demandes de lecture et de recherche. Garder la mémoire, les contraintes de preuve, le pare-feu, la consigne de sortie et la priorité du tour courant.",
    "rationale": "Le temps avant le premier mot dépend aussi du contexte à traiter. Les référentiels complets restent utiles pour les opérations réelles.",
    "tests": [
      "tests/chat-focused-context.test.mjs"
    ],
    "tags": [
      "chat",
      "code",
      "context"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797519880373
  },
  {
    "id": "claude-reduced-identity-audit-validated-before-missions-20261026",
    "domain": "audit",
    "task": "Auditer la production avec une identité réduite.",
    "input": "Audit UI en lecture seule : les panneaux ne chargeaient pas leurs données sous cette identité.",
    "before": "Premier passage réel : 16 constats « chargement bloqué », tous des artefacts, qui auraient ouvert une mission de réparation.",
    "after": "Ce que l'identité ne peut pas observer est compté BLOCKED ; l'audit a été rejoué en production jusqu'à 0 faux constat avant fusion.",
    "rationale": "Un audit qui crée des missions doit être validé sur la vraie production avant d'être branché ; ce qu'il ne peut pas observer n'est jamais un échec.",
    "tests": [
      "PR #2709",
      "Runs architecture-audit 26/10 : 16 → 1 → 0 constat"
    ],
    "tags": [
      "audit",
      "truth",
      "production"
    ],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1793000000000
  },
  {
    "id": "claude-verify-parsers-on-real-provider-artifacts-20261030",
    "domain": "verification",
    "task": "Valider une preuve téléchargée depuis un service externe (artefact GitHub Actions).",
    "input": "Le lecteur zip des preuves FOUNDER-01 n'acceptait que l'option 0 ; GitHub écrit ses artefacts avec un descripteur de données (option 0x08).",
    "before": "Chaque artefact réel échouait à ARCHIVE_PARSE : FOUNDER-01 restait MISSION_TEST_GITHUB_LOOKUP_FAILED alors que la CI et les lectures Gmail, Agenda et Drive étaient vertes ; les tests ne couvraient qu'un zip fabriqué maison.",
    "after": "Lecture depuis le répertoire central et vérification du descripteur ; le code a été rejoué sur l'artefact réel du run 41066499149 avant fusion.",
    "rationale": "Un lecteur de format strict se teste sur un exemplaire réel produit par le fournisseur, pas seulement sur une fixture écrite par nous ; sinon le contrôle refuse toute vraie preuve.",
    "tests": [
      "PR #2921",
      "Artefact founder-mission-test-evidence du run 41066499149 : ok:true"
    ],
    "tags": [
      "verification",
      "github",
      "truth"
    ],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1793366400000
  },
  {
    "id": "codex-max2-complete-statement-focus-20261217",
    "source": "codex",
    "domain": "autonomous-development",
    "task": "Cibler le code et la régression dans un contexte local de taille limitée.",
    "input": "Une mission cible plusieurs fichiers et ne peut transmettre que deux extraits au modèle.",
    "before": "Une fenêtre autour de mots communs peut couper un bloc, isoler une accolade ou associer une autre fonction à la vérification.",
    "after": "Classer les instructions complètes selon les symboles et les appels observés. Privilégier la déclaration nommée dans la consigne et son assertion. Agrandir dans le même bloc, contrôler les octets transmis et signer les tranches originales.",
    "rationale": "Deux extraits syntaxiquement exploitables facilitent la correction. Seule l’exécution du nouveau cas avant et après permet de prouver son effet.",
    "tests": [
      "node --test tests/gen2/max2-structural-focus.test.mjs tests/gen2/max2-roadmap-coder.test.mjs",
      "Relecture des 40 paires sous contrat avec analyse syntaxique, test multiligne en CRLF et ordre de lecture inversé."
    ],
    "tags": [
      "max2",
      "local-only",
      "focus",
      "regression"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797541079043
  },
  {
    "id": "codex-mini-offline-recovery-proof-20261217",
    "source": "codex",
    "domain": "embedded-recovery",
    "task": "Contrôler les archives et les preuves de restauration d’une carte ESP32-S3 avant installation.",
    "input": "Des images, une table de partitions, des journaux de démarrage et des rapports de lecture USB peuvent provenir de sessions différentes.",
    "before": "Valider un démarrage en mélangeant les événements de plusieurs sessions ou accepter un rapport de récupération sans relire ses données.",
    "after": "Contrôler chaque empreinte, les bornes et les terminateurs de partitions, la puce, la succession des événements de démarrage et les relectures des zones protégées. Maintenir les verrous physiques et les autorisations séparés.",
    "rationale": "Un exercice hors ligne ou une vérification de la partition inactive ne démontre ni le démarrage effectif ni la capacité de restaurer la carte sur place.",
    "tests": [
      "tests/test_mel_mini_full_backup_planner.py",
      "tests/mini-partition-python-fixtures.test.mjs"
    ],
    "tags": [
      "mini",
      "ota",
      "rollback",
      "evidence"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797516613438
  },
  {
    "id": "claude-roadmap-contract-must-allow-verified-existing-20261030",
    "domain": "roadmap",
    "task": "Clore une mission de feuille de route dont l'objectif est déjà atteint.",
    "input": "Le contrat IMPLEMENT de FOUNDER-01 exigeait un diff code+test, alors que le Council avait approuvé VERIFY_EXISTING sur une CI verte au SHA exact.",
    "before": "FOUNDER-01 approuvée trois fois le 30/10, rejetée à chaque fois (ROADMAP_CODE_AND_REGRESSION_REQUIRED) : la mission ne pouvait jamais se terminer.",
    "after": "Clôture sans diff seulement avec la décision VERIFY_EXISTING approuvée par le Council, la CI complète au SHA exact et la vérification enregistrée sur ce SHA ; FOUNDER-01 COMPLETED. Une CI verte globale et un agrégat « OK, N éléments » ne suffisent pas : transmettre les cas réellement exécutés dans les fichiers canoniques du runner et un reçu fonctionnel lié au SHA déployé. Séparer ces reçus des chemins et affirmations du modèle. Un refus conserve son veto ; une réparation de format doit être effective, bornée, consommer le budget existant et repasser Teacher, tests et Council sur les nouvelles preuves.",
    "rationale": "Chaque décision qu'un planificateur peut prendre doit avoir un chemin de clôture ; sinon une décision légitime bloque définitivement la feuille de route.",
    "tests": [
      "PR #2926",
      "07/11/2026 : tests/roadmap-test-evidence.test.mjs, tests/objective-verification-council.test.mjs et tests/verification-evidence-repair.test.mjs verts localement ; refus réel47a406f9 conservé, nouvelle certification production encore requise",
      "D1 dev_jobs FOUNDER-01 COMPLETED 30/10 17:18 UTC"
    ],
    "tags": [
      "roadmap",
      "max",
      "completion"
    ],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1793380000000
  },
  {
    "id": "claude-agent-prompt-and-validator-must-agree-20261030",
    "domain": "agents",
    "task": "Faire écrire du code par un Council de modèles avec un format d'édition validé.",
    "input": "La consigne demandait un SEARCH vide pour ajouter un test ; le validateur ne l'acceptait que pour créer un fichier, et le contrat n'autorisait qu'un fichier de test existant.",
    "before": "FOUNDER-02 : qwen2.5-coder a suivi la consigne deux fois, ses éditions ont été refusées (MENTOR_INVALID_CHANGE), puis MENTOR_NO_VALID_CODE_PROPOSAL.",
    "after": "Un SEARCH vide sur un fichier de test existant ajoute le test à la fin ; la consigne le précise ; test de régression avec la réponse réelle du modèle.",
    "rationale": "Quand un agent échoue en boucle, comparer d'abord sa consigne, le validateur et le contrat : un modèle qui obéit à une consigne que le validateur refuse ne réussira jamais.",
    "tests": [
      "dev_jobs FOUNDER-02 mentor_attempt_history 30/10"
    ],
    "tags": [
      "agents",
      "mentor",
      "max"
    ],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1793382000000
  },
  {
    "id": "claude-contract-revision-voids-inflight-acceptance-20261031",
    "domain": "agents",
    "task": "Relancer ou élargir le contrat d'un objectif de roadmap pendant que MAX y travaille.",
    "input": "MANIFEST-05 avait un contrat trop étroit ; j'ai élargi ses chemins ET changé sa révision pendant qu'un job était en cours sous l'ancienne.",
    "before": "Le job a été livré (Council APPROVED, CI verte) sous la révision v1 ; la v2 déployée a fait retourner null à createRoadmapCodeAcceptance : livraison réelle sans reçu « objectif prouvé ».",
    "after": "Révision rendue à v1 (élargir les chemins ne l'exige pas) ; reçu recalculé par la fonction réelle sur le run CI vérifié et écrit en D1.",
    "rationale": "Changer la révision d'un contrat sert seulement à remettre à zéro un objectif épuisé sans job actif ; sur un objectif en cours, elle invalide la preuve de sa livraison. Vérifier les jobs actifs avant de la changer.",
    "tests": [
      "dev_jobs MEL-MANIFEST-05 e1793363875019-6 COMPLETED 31/10 09:50 UTC, full-candidate-ci 41189713601"
    ],
    "tags": [
      "agents",
      "roadmap",
      "max"
    ],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1793448000000
  },
  {
    "id": "claude-handoff-must-carry-failure-reason-20261031",
    "domain": "agents",
    "task": "Débloquer un agent qui boucle sur la même erreur sans consommer d'inférence à l'observer.",
    "input": "MAX a bouclé : réparation sans les objections du Council, tentative suivante sans l'échec précédent, tests cassés hors contrat invisibles, contrats dont le test ne charge pas le code.",
    "before": "Diagnostic après coup en regardant tourner MAX : chaque boucle consommait des neurones (MANIFEST-08 : 4 rejets identiques puis 8 réparations à l'aveugle).",
    "after": "Lecture de chaque relais (plan, teacher, mentor, bridge, CI, Council, réparation, nouvelle tentative) : chacun reçoit la raison de l'échec précédent ; garde-fou statique qui vérifie que le test de chaque contrat charge son code.",
    "rationale": "Un agent ne corrige que ce qu'il voit. Avant de l'observer, vérifier à la lecture que chaque étape transmet à la suivante l'erreur exacte et les fichiers qu'elle cite, et vérifier statiquement les contrats.",
    "tests": [
      "tests/roadmap-contract-tests-reach-code.test.mjs",
      "PR #2952 #2953 #2954"
    ],
    "tags": ["agents", "max", "mentor", "council"],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1793476800000
  },
  {
    "id": "claude-max-time-saving-playbook-20261031",
    "domain": "agents",
    "task": "MAX : livrer une mission roadmap MODE_TECHNIQUE IMPLEMENT PREUVE_REQUISE DIFF_TESTS_EXACT_SHA_CI au premier essai, sans tour perdu.",
    "input": "31/10 : la plupart des neurones perdus venaient d'erreurs évitables (SEARCH inventé, variable non importée, VERIFY_EXISTING rejeté, réparations à l'aveugle, même échec répété).",
    "before": "Tours perdus : SEARCH avec une ligne inventée ou « // existing content continues... », standardRegistry utilisé sans import, VERIFY_EXISTING rejeté quatre fois, fichier hors contrat modifié, même diff resoumis après un rejet.",
    "after": "Règles pour gagner du temps, dans l'ordre : 1) lire d'abord ÉCHEC_PRÉCÉDENT, les objections du Council et les tests en échec, et ne jamais resoumettre le même diff ; 2) regarder en premier les fonctions FOCUS_CODE ; 3) copier chaque SEARCH mot pour mot depuis l'extrait, jamais de commentaire de remplacement ; 4) importer ou recevoir en paramètre tout nom utilisé ; 5) ne modifier que les fichiers du contrat : un test cassé hors contrat se lit, on corrige son propre code pour qu'il repasse ; 6) ajouter un test par critère d'acceptation dans le fichier de test du contrat (SEARCH vide = ajout en fin de fichier), avec les exemples exacts du contrat ; 7) jamais VERIFY_EXISTING si le contrat porte VERIFY_EXISTING_INTERDIT, ni resoumission d’un refus Council avec les mêmes preuves ; une correction effective du format de preuve exige une nouvelle proposition corrélée et tous les contrôles habituels ; 8) le plus petit diff qui satisfait tous les critères.",
    "rationale": "Chaque règle correspond à un refus réel mesuré le 31/10 ; les respecter évite le tour, le Council et la CI qui le suivent.",
    "tests": [
      "dev_jobs MANIFEST-08, FOUNDER-07, AUDIT-06, MANIFEST-05, CHAT-01 du 31/10",
      "PR #2944 à #2958"
    ],
    "tags": ["agents", "max", "mentor", "council", "roadmap"],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1793480400000
  },
  {
    "id": "claude-prepared-package-covers-whole-contract-20261101",
    "domain": "agents",
    "task": "Préparer à l'avance le code d'une mission roadmap pour MAX (paquet prepared/<ID>.json).",
    "input": "Le paquet CHAT-03 v1 ne couvrait que la vidéo et un seul des deux fichiers de test du contrat ; la suite complète était verte.",
    "before": "Council REJECTED : modifications attendues dans src/media/image-vision-runtime.js et régression attendue dans tests/chat-verified-media-context.test.mjs absentes.",
    "after": "Paquet v2 couvrant image et vidéo avec un test dans chaque fichier de test du contrat : COMPLETED VERIFIED ; un paquet révisé (nouvelle empreinte) est réappliqué automatiquement.",
    "rationale": "Le Council juge la couverture du contrat, pas seulement le vert de la CI : chaque fichier de code et chaque fichier de test que le contrat et l'acceptation nomment doivent être touchés, avec un test par critère.",
    "tests": ["dev_jobs MEL-CHAT-03 01/11 : rejet v1 puis VERIFIED v2", "PR #2981 #2982"],
    "tags": ["agents", "max", "council", "roadmap"],
    "source": "claude",
    "validated": true,
    "quality": 1,
    "created_at": 1793520000000
  },
  {
    "id": "codex-workers-fetch-option-runtime-parity-20261105",
    "source": "codex",
    "domain": "workers-network-verification",
    "task": "Vérifier une lecture GitHub critique dans le runtime Workers réel sans affaiblir les preuves ni le confinement du jeton.",
    "input": "Le vérificateur de release échoue avec RUN_FETCH_FAILED avant toute réponse HTTP, alors que ses mocks Node passent.",
    "before": "Les mocks Node acceptent redirect:error, mais Workers lève un TypeError avant tout envoi réseau ; des redéploiements identiques ne corrigent pas cette incompatibilité.",
    "after": "Tester chaque consommateur du transport critique sous workerd : lectures RUN, JOBS et comparaison de descendant COMPARE. Les centraliser dans un même lecteur GitHub borné pour éviter qu’un correctif local laisse un autre chemin cassé. Employer un mode de redirection supporté et refuser explicitement les 3xx ; conserver URL fixe, timeout et vérification intégrale des preuves pour empêcher tout transfert du jeton vers une redirection.",
    "rationale": "Une exception pré-HTTP peut être une incompatibilité locale du runtime plutôt qu’une panne réseau ; la reproduction workerd distingue les deux sans lire ni exposer les secrets.",
    "tests": [
      "tests/verified-repair-workers-transport.test.mjs: vérificateur réel exécuté sous workerd, deux lectures GitHub locales exactes",
      "tests/verified-repair-workers-transport.test.mjs: refus RUN/JOBS 301/302/303/307/308 sans suivi ni fuite du jeton",
      "reproduction locale b51b7345d: RUN_FETCH_FAILED et zéro requête émise ; preuve locale uniquement, aucune certification production",
      "release42480989260 : REPAIR_COMPARE_FETCH_FAILED avant correction du second lecteur; test workerd réel reproduit zéro requête HTTP, puis valide RUN/JOBS/COMPARE et les 15 redirections refusées",
      "tests/repair-proof-workers-transport.test.mjs : transport partagé, URL GitHub fixe et aucun transfert de jeton; aucune certification production annoncée avant déploiement"
    ],
    "tags": [
      "workers",
      "workerd",
      "fetch",
      "runtime-parity",
      "redirect",
      "secret-redaction",
      "local-proof"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793874661699
  },
  {
    "id": "codex-council-negative-proof-survives-cache-invalidation-20261105",
    "source": "codex",
    "domain": "autonomous-repair-governance",
    "task": "Empêcher le rejeu exact d’une implémentation rejetée malgré une invalidation de cache ou une nouvelle provenance.",
    "input": "Le Council refuse un paquet ; supprimer le cache laisse le chargeur préparé ou un modèle reproduire les mêmes fichiers sous de nouvelles métadonnées.",
    "before": "Le cache est vidé mais la décision négative disparaît avec lui, ou seule la provenance du dernier paquet protège contre son rechargement.",
    "after": "Conserver une empreinte bornée des chemins et contenus réellement rejetés avant de retirer le cache ; contrôler cette preuve négative lors du chargement préparé, de la régénération et juste avant publication. Une révision corrigée reste soumise aux tests et au Council ; ne pas changer l’objectif ni élargir les limites de réparation.",
    "rationale": "Invalider un cache ne révoque pas les octets qu’il contenait. Une preuve négative durable, indépendante du nom du modèle et du résumé, ferme le rejeu entre les chemins de génération.",
    "tests": [
      "tests/council-rejected-package-replay.test.mjs: cinq régressions échouent sur main2c0cc626 puis passent avec le correctif",
      "tests/council-rejected-package-replay.test.mjs: transition réelle du runtime, paquet préparé corrigé, claim et precommit sous OIDC RSA signé",
      "validation locale élargie:69 tests réussis, aucun échec; aucune certification production déclarée"
    ],
    "tags": [
      "council",
      "negative-proof",
      "cache-invalidation",
      "content-hash",
      "prepared-package",
      "publication-fence",
      "local-proof"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793894141368
  },
  {
    "id": "codex-council-goals-follow-surviving-diff-20261105",
    "source": "codex",
    "domain": "review-provenance",
    "task": "Attribuer les critères Council au diff courant plutôt qu’aux paquets annulés de son historique.",
    "input": "Un ancien paquet cité dans git log a été annulé mais son objectif contamine la revue d’un correctif indépendant.",
    "before": "Tous les objectifs des commits de transport deviennent des critères du diff final.",
    "after": "Résoudre les paquets du journal puis ne retenir que ceux dont les fichiers participent au diff examiné. Garder le plein objectif pour une mission partiellement implémentée et conserver les objectifs de provenance inconnue par précaution. Ne jamais valider la mission exclue du diff.",
    "rationale": "Un historique de transport ne prouve pas la présence du travail dans l’arbre final.",
    "tests": [
      "tests/council-review-gate.test.mjs: exclusion du paquet annulé, conservation du plein objectif partiel et de la provenance inconnue",
      "tests/council-review-gate.test.mjs et tests/council-rejected-package-replay.test.mjs:24 succès locaux",
      "tests/council-batch-review.test.mjs et tests/maintenance/council-single-batch-review.test.mjs:25 succès locaux"
    ],
    "tags": [
      "council",
      "diff-scope",
      "reverted-history",
      "acceptance-criteria"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793896870701
  },
  {
    "id": "codex-ready-packet-waits-for-external-dispatch-20261105",
    "source": "codex",
    "domain": "autonomy-progress",
    "task": "Éviter que le watchdog empêche la publication du paquet READY qu’il attend.",
    "input": "Un tick contient un paquet READY et une mission TEACHER_APPROVED mais renvoie HTTP503 MAX_PROGRESS_STALLED avant le dispatch Bridge.",
    "before": "L’absence de nouvel événement est prise pour un blocage alors que la prochaine étape appartient au Bridge externe.",
    "after": "Classer un paquet READY cohérent et sans erreur comme attente de dispatch externe avant le watchdog. Ne pas inventer de progression ou de livraison; conserver les erreurs, pauses et identités incohérentes comme blocages.",
    "rationale": "Une barrière de progression ne doit pas supprimer la transition nécessaire pour produire cette progression.",
    "tests": [
      "tests/max-ready-bridge-watchdog.test.mjs: watchdog déjà déclenché, attente externe sans faux événement ou livraison; erreurs et mismatch conservés",
      "validation ciblée MAX, baux et transport:37 succès locaux"
    ],
    "tags": [
      "watchdog",
      "bridge",
      "external-wait",
      "progress-truth"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793898889714
  },
  {
    "id": "codex-mini-screen-protocol-guards-20261217",
    "source": "codex",
    "domain": "device-evidence",
    "task": "Qualifier les rendus MINI et Android avec l’accord du propriétaire.",
    "input": "Plusieurs générations de firmware utilisent des tailles, un ordre des couleurs et des formats de trames incompatibles. Le téléphone peut changer d’application pendant une capture.",
    "before": "Confondre le format historique avec celui du firmware actuel ou conserver un écran sans identifier précisément l’application.",
    "after": "Attendre une trame complète, contrôler format, dimensions, positions et couleurs. Sur Android, contrôler la fenêtre MEL avant et après. Conserver uniquement un fichier local neuf et son empreinte.",
    "rationale": "Le rendu logiciel et le contenu réel de la dalle demandent deux vérifications distinctes. Les essais hors appareil ne certifient pas le matériel.",
    "tests": [
      "tests/test_mel_device_screen_evidence.py"
    ],
    "tags": [
      "mini",
      "android",
      "usb",
      "privacy"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797516840360
  },
  {
    "id": "codex-long-json-proof-preserves-live-transport-20261105",
    "source": "codex",
    "domain": "http-proof-transport",
    "task": "Maintenir une preuve JSON longue au travers des délais d’inactivité des proxys.",
    "input": "La preuve de veille coupe la connexion vers60s deux fois, malgré un délai client240s et des tests de code réussis.",
    "before": "Attendre tout le résultat avant le premier octet dépasse le délai d’inactivité du transport; accepter202 perdrait la preuve finale.",
    "after": "Sur option explicite de preuve longue, envoyer des espaces JSON périodiques sans compression puis le véritable résultat. Vérifier toujours le résultat final et les preuves; une réponse200 avec ok:false reste un échec. Nettoyer le timer après fin ou déconnexion et ne pas relancer aveuglément le POST.",
    "rationale": "Un timeout total client ne protège pas contre un timeout d’inactivité intermédiaire; le heartbeat ne vaut jamais preuve fonctionnelle.",
    "tests": [
      "tests/json-heartbeat-response.test.mjs: octets avant fin de preuve, heartbeat, JSON final, erreurs et déconnexion",
      "tests/watch-interface-dedicated.test.mjs et tests/gen2/preview-watch-http-sanitizer.test.mjs: preuve finale conservée, pas de retry POST aveugle",
      "preuve Cloudflare42078600220: veille réelle66s passée; extension Council testée localement sous OIDC RSA et client réel, pas encore publiée"
    ],
    "tags": [
      "json",
      "heartbeat",
      "idle-timeout",
      "proof-integrity"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793898889714
  },
  {
    "id": "codex-council-revert-uses-published-package-paths-20261105",
    "source": "codex",
    "domain": "rollback-provenance",
    "task": "Restaurer tout un paquet rejeté même si sa proposition courante a changé.",
    "input": "Le rejet du paquet2ebfc65a restaure seulement domain-audit.js; le test ajouté reste dans la candidate2a22986d et fait échouer sa CI.",
    "before": "Les chemins à restaurer sont lus dans files_json, que la réparation peut déjà avoir modifié.",
    "after": "Capturer les chemins du paquet figé au claim dans le rapport de publication réussie. Pour attribuer le diff et restaurer un paquet rejeté, préférer cette provenance publiée à la proposition courante mutable, afin de garder code et tests cohérents. Le commit Git publié est l’unité atomique, métadonnées dérivées comprises : appliquer son inverse sans écraser les éditions indépendantes, refuser tout conflit ou attribution incomplète, conserver l’attribution dans le cache et exécuter le helper depuis le main approuvé. Ne pas utiliser une boucle read qui ignore le dernier chemin sans retour à la ligne. Une restauration ne valide jamais l’objectif rejeté.",
    "rationale": "Une annulation partielle laisse des régressions orphelines et bloque les corrections indépendantes. La liste des fichiers publiée doit survivre aux nouvelles propositions.",
    "tests": [
      "CI42074515373 échoue sur le test orphelin après restauration partielle2a22986d; commit2a retire seulementlecode",
      "tests/council-review-gate.test.mjs: proposition courante limitée au source, provenance publiée source+test, restauration des deux",
      "validation ciblée élargie:71 succès locaux; nouvelle publication Cloudflare encore à vérifier",
      "tests/council-atomic-package-rollback.test.mjs: vrai Git et vrai shell workflow; source/test/métadonnées restaurés, travail indépendant conservé, conflit et helper candidat hostile refusés",
      "tests/council-heartbeat-transport.test.mjs: rejet signé réel et cache conservent les mêmes coupables et chemins"
    ],
    "tags": [
      "council",
      "rollback",
      "published-provenance",
      "atomic-package",
      "regression-tests"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793900235275
  },
  {
    "id": "codex-council-review-needs-unchanged-file-context-20261105",
    "source": "codex",
    "domain": "review-evidence",
    "task": "Éviter les refus fondés sur du code inchangé absent du diff.",
    "input": "AUDIT-05 passe la CI, mais les relecteurs disent time et WEEK_MS non définis et les findings absents alors que ces éléments existent hors des hunks.",
    "before": "Le Council reçoit seulement le patch et une preuve d’existence des imports, puis assimile une absence dans le patch à une absence dans le module.",
    "after": "Fournir les petits fichiers complets lus au même SHA immuable, en plus du diff et des imports. Borner le nombre de lectures, les octets par fichier et le total; marquer explicitement les omissions sans troncature présentée comme complète. Paralléliser les lectures pour ne pas cumuler les délais. Maintenir les vrais votes et le refus si une lecture nécessaire est indisponible. Appliquer ce contrat aussi au vote final distinct : un petit diff complet doit y rester visible et un résumé d’avis ne remplace pas le code; les gros lots conservent le contexte borné et leurs omissions explicites. Étiqueter les fichiers complets comme POST_CHANGE_HEAD : ils incluent déjà les ajouts du patch. Ne pas appliquer le patch une seconde fois à ces snapshots ni inférer la présence dans la base depuis la présence au HEAD. Les vrais doublons restent des motifs de refus. Pour une synthèse multi-lots, transmettre aussi les faits syntaxiques extraits du module complet au SHA exact et résoudre ses imports locaux inchangés : un export non visible dans le hunk ou après les douze premiers fichiers n’est pas absent. Ces faits statiques ne sont ni une exécution ni une preuve de comportement; conserver les omissions, limites et revues indépendantes.",
    "rationale": "Un diff n’est pas un fichier complet et une existence d’import ne prouve pas les définitions autour du hunk. La preuve doit couvrir le contexte que le verdict utilise.",
    "tests": [
      "tests/council-source-facts.test.mjs : parsing sans exécution, vrai doublon rejeté, faits des modules omis, import inchangé résolu, fichiers après le douzième; 15 tests ciblés réussis le 07/11/2026",
      "tests/council-file-context.test.mjs: helpers et findings inchangés transmis au prompt réel, head immuable, lectures parallèles, limites par fichier et totales, indisponibilité fail-closed",
      "tests/council-import-context.test.mjs, tests/council-review-gate.test.mjs et tests/council-batch-review.test.mjs:48 succès locaux",
      "CI42073258720 réussie et refus2ebfc65a comportant ces objections; aucun nouveau vote production encore revendiqué",
      "Validation locale 07/11/2026 : tests/council-file-context.test.mjs distingue snapshot après modification et ajout du patch; 108 tests ciblés et 56 contrôles Council verts. Revue42325998914 conservée comme veto, nouveau verdict requis",
      "Revue42205651034: lot approuvé puis refus final confirmé D1 faute de hunks; tests/maintenance/council-single-batch-review.test.mjs rouge puis vert, vote final et contexte exact conservés"
    ],
    "tags": [
      "council",
      "full-file-context",
      "immutable-sha",
      "diff",
      "evidence",
      "bounded-parallel-reads"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793901044600
  },
  {
    "id": "codex-work-stop-and-long-graph-receipt-20261217",
    "source": "codex",
    "domain": "work",
    "task": "Préserver l’arrêt propriétaire et la preuve d’une mission WORK au passage Teacher.",
    "input": "Une réponse peut arriver pendant une interruption. Une longue mission peut aussi dépasser la taille d’une liste de diagnostic.",
    "before": "La reprise relançait les actions sans la garde initiale et le stockage pouvait omettre des étapes après la centième.",
    "after": "Propager la garde lors du rechargement et de la reprise, refuser les écritures concurrentes, couvrir toutes les étapes et dépendances par la même empreinte. Conserver la création, les preuves par étape et vérifier le rattachement de chaque livrable.",
    "rationale": "Un accord Teacher ne lève pas un arrêt. Une empreinte valide ne prouve pas qu’un livrable provient de la mission annoncée.",
    "tests": [
      "tests/work-dag-resume.test.mjs",
      "tests/autonomous-work-loop.test.mjs"
    ],
    "tags": [
      "work",
      "teacher",
      "local",
      "restart",
      "evidence"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797518474079
  },
  {
    "id": "codex-temporal-audit-normalizes-serialized-milliseconds-20261105",
    "source": "codex",
    "domain": "temporal-input-contract",
    "task": "Préserver un état sain lorsque des timestamps millisecondes sont sérialisés en texte.",
    "input": "Le paquet préparé AUDIT-05 traite des timestamps courants en chaînes comme zéro et invente un backlog mémoire, une session expirée et une sauvegarde absente.",
    "before": "Date.parse est appelé directement sur une chaîne numérique millisecondes, alors que sa version numérique fonctionne.",
    "after": "Normaliser explicitement les nombres finis et leurs représentations textuelles avant les comparaisons temporelles, tout en conservant le parsing ISO et les seuils existants. Tester le même état sain avec des timestamps numériques et sérialisés, ainsi que les frontières exactes des cas anciens ou expirés.",
    "rationale": "Le type de transport ne doit pas transformer des données saines en missions de réparation.",
    "tests": [
      "ancien paquet: le nouveau test échoue avec trois faux constats; logs locaux max-audit05-string-red.log",
      "paquet révisé appliqué dans un worktree jetable:8 tests audit réussis;27 tests chat/audit/paquets réussis",
      "tests/prepared-audit05-temporal-contract.test.mjs: exécution du véritable audit proposé, état sain sérialisé et frontières; aucune livraison production revendiquée"
    ],
    "tags": [
      "timestamp",
      "serialization",
      "clock",
      "audit",
      "false-positive",
      "prepared-package"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793902642672
  },
  {
    "id": "codex-prepared-missions-isolate-full-file-regressions-20261106",
    "source": "codex",
    "domain": "autonomy-prepared-packages",
    "task": "Garantir que des missions successives conservent leurs régressions et restent applicables.",
    "input": "Deux paquets préparés remplacent le même fichier de tests par des snapshots différents, pourtant valides sur leur base commune.",
    "before": "Chaque paquet passe seul sur la base initiale; le premier appliqué invalide le second ou ses tests seraient perdus lors du remplacement.",
    "after": "Isoler la régression de chaque mission dans son fichier dédié autorisé par son contrat. Refuser avant programmation les remplacements complets incompatibles entre paquets indépendants; accepter les snapshots strictement identiques. Appliquer réellement les paquets successivement en pré-test et conserver les assertions métier et tests existants. Quand les octets cibles sont déjà exactement présents dans le HEAD Git, le snapshot est déjà appliqué : reporter le nouveau contenu et sa base, au lieu de rejouer les anciens octets. Un paquet encore en attente et une base non prouvée restent conflictuels; cette réconciliation ne certifie aucune mission.",
    "rationale": "Une suite verte sur la base commune ne prouve pas que les missions se composent sans écraser leurs preuves.",
    "tests": [
      "tests/prepared-mission-packages.test.mjs: le conflit AUDIT-02/AUDIT-06 reproduit un échec avant correction; contrôle réussi après isolation",
      "Pré-test réel AUDIT-02:16 tests réussis; application successive AUDIT-02/AUDIT-06 dans les deux ordres:18 tests réussis, en conservant les régressions de persistance, de résolution des constats et du catalogue",
      "Bridge42244103645 échoue sur la base du paquet AUDIT-05 déjà livré; tests/rebase-prepared-packages.test.mjs reproduit avec vrai HEAD Git puis conserve le nouveau source, les tests et le refus du paquet non prouvé; 23 contrôles locaux réussis"
    ],
    "tags": [
      "prepared-package",
      "sequential-missions",
      "test-isolation",
      "no-regression",
      "local-proof"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793921306915
  },
  {
    "id": "codex-prepared-cache-binds-authoritative-revision-20261106",
    "source": "codex",
    "domain": "autonomy-prepared-packages",
    "task": "Ne pas rejouer une ancienne version de paquet préparé quand le plan et le SHA candidat restent identiques.",
    "input": "La révision du paquet sur main évolue indépendamment du cache de préparation lié à Teacher et à la candidate.",
    "before": "Le cache était retourné avant la lecture du paquet; une correction du contenu pouvait rester invisible et une lecture indisponible pouvait être masquée par une ancienne copie.",
    "after": "Avant de réutiliser un cache, vérifier si un paquet préparé autorisé est devenu disponible et le préférer à une proposition de modèle. Pour un cache déjà issu d’un paquet préparé, relire obligatoirement sa source autorisée et comparer son empreinte complète. Réutiliser uniquement la même révision; reconstruire une révision corrigée sans coder supplémentaire. Si la lecture de révision échoue, refuser le rejeu et propager un diagnostic borné. Conserver les contrôles des contenus rejetés, des exports, de la portée Teacher et de la suite complète.",
    "rationale": "Le couple Teacher/SHA ne versionne pas les autres entrées mutables de la préparation. Chaque source d’autorité doit participer à la validité du cache.",
    "tests": [
      "tests/autonomy-bridge-preparer.test.mjs: trois régressions reproduites avant correction — contenu modifié ignoré, absence de revalidation, rejeu pendant indisponibilité",
      "36 contrôles préparateur/paquets/refus Council/réparation réussis après correction; aucun appel au modèle de codage pour une révision préparée valide ou indisponible; extension 06/11: nouveau paquet ignoré par un cache de modèle reproduit en échec, 50 contrôles réussis après correction, cache de modèle valide conservé si la source facultative est indisponible"
    ],
    "tags": [
      "cache",
      "prepared-package",
      "source-revision",
      "no-stale-replay",
      "fail-closed",
      "local-proof"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793924505196
  },
  {
    "id": "codex-separate-answer-quality-from-coverage-20261217",
    "source": "codex",
    "domain": "evaluation",
    "task": "Mesurer les réponses du chat sans attribuer les pannes de service au modèle.",
    "input": "Une suite peut contenir des exemples de test, des réponses réelles et des indisponibilités. Une réponse vide ou un score nul converti implicitement faussent la moyenne.",
    "before": "Confondre le résultat global de la recette et la qualité des réponses mesurées modifie le routage sur un échantillon incomplet.",
    "after": "Conserver le barème de validation complet. Séparer la qualité des réponses et la couverture par source, version et identifiant. Enregistrer des empreintes des entrées et sorties. Réserver la mise à jour du routage aux observations complètes.",
    "rationale": "La distinction permet de diagnostiquer une indisponibilité sans masquer une régression de la suite ni stocker les sorties brutes.",
    "tests": [
      "tests/operator-chat-measurement.test.mjs",
      "tests/benchmark-suite-summary.test.mjs",
      "tests/operator-learning-actions.test.mjs"
    ],
    "tags": [
      "chat",
      "learning",
      "metrics",
      "benchmark"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797519013931
  },
  {
    "id": "codex-council-uses-shared-visible-answer-adapter-20261106",
    "source": "codex",
    "domain": "council-provider-protocol",
    "task": "Obtenir des avis exploitables sans confondre raisonnement, réponse finale et fournisseur réel.",
    "input": "La revue de code appelait directement Workers AI, contrairement au Council de planification qui utilisait l’adaptateur canonique et ses options documentées.",
    "before": "Gemma/Nemotron ne recevaient pas leur option de réponse visible; une trace Harmony sans canal final pouvait être interprétée comme un avis, et une substitution locale n’était pas filtrée par l’adaptateur commun.",
    "after": "Faire passer la revue par le même adaptateur Workers AI avec le but de critique indépendante et le même budget de sortie. Privilégier les champs de réponse finale explicites sans les masquer par un ancien champ vide. Appliquer le filtre de canal final aux réponses texte brutes et enveloppées; refuser le substitut PC en tant que vote cloud. Garder le quorum, les identités indépendantes, les véritables refus et les gates de coût inchangés.",
    "rationale": "Des chemins d’inférence parallèles divergent sur les options de modèle et sur ce qui constitue réellement une réponse; l’absence de verdict final ne doit jamais devenir une approbation.",
    "tests": [
      "tests/council-review-adapter-contract.test.mjs: trois échecs reproduits avant correction (options visibles et traces Harmony sans final)",
      "44 contrôles revue/quorum/refus/formats/adaptateur/chat réussis; champs finaux visibles même avec une réponse héritée vide, refus réel conservé, substitution locale sans vote, aucune agrégation entre tentatives"
    ],
    "tags": [
      "council",
      "workers-ai",
      "shared-adapter",
      "final-channel",
      "no-local-substitution",
      "local-proof"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793925149327
  },
  {
    "id": "codex-recovery-requires-current-state-and-receipt-20261217",
    "source": "codex",
    "domain": "resilience",
    "task": "Préserver un arrêt reçu pendant une restauration ou une série de décisions.",
    "input": "Une vérification peut finir après un incident plus récent, une perte de bail ou le retour du propriétaire.",
    "before": "La réussite du dernier contrôle suffisait à rouvrir les écritures et les actions suivantes pouvaient partir après un refus.",
    "after": "Exiger un reçu de restauration réussi, puis une intégrité confirmée. Relire le droit de poursuivre après les attentes et avant tout nouvel effet. Conserver un arrêt et une lecture seule décidés entre-temps.",
    "rationale": "Un résultat ancien peut être correct pour la sauvegarde et invalide pour la décision actuelle.",
    "tests": [
      "tests/survival-owner-interrupt.test.mjs",
      "tests/survival-mode.test.mjs",
      "tests/resilience-survival.test.mjs"
    ],
    "tags": [
      "survival",
      "recovery",
      "stop",
      "lease"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797529438884
  },
  {
    "id": "codex-batch-safety-facts-before-recovery-effects-20261106",
    "source": "codex",
    "domain": "continuity-safety",
    "task": "Préserver une pause de sécurité face à des signaux simultanés et contradictoires de reprise.",
    "input": "Un cycle reçoit ensemble une pause de sécurité, une pause supposée accidentelle et une absence du propriétaire.",
    "before": "Le traitement séquentiel appelait les exécuteurs de reprise avant de rencontrer le signal KEEP_PAUSE, ce qui annulait de fait la priorité de sécurité.",
    "after": "Évaluer tout le lot de signaux avant le premier effet. Une pause de sécurité interdit les contre-mesures qui remettent MAX en marche, quel que soit l’ordre ou le format des signaux; les contre-mesures indépendantes restent disponibles. Rapporter les reprises bloquées comme non exécutées avec un diagnostic typé. Sans pause de sécurité, conserver le chemin normal autorisé.",
    "rationale": "Un ordre de parcours ne doit pas arbitrer des faits contradictoires; la contrainte de sécurité doit être connue avant toute activation.",
    "tests": [
      "Trois régressions locales en échec avant correction: faits camelCase, snake_case et liste detected",
      "11 tests locaux réussis, dont tests/prepared-life01-safety-contract.test.mjs exécutant le code réel du paquet JSON; aucune livraison runtime de mission affirmée"
    ],
    "tags": [
      "safety-pause",
      "batch-precedence",
      "no-false-activation",
      "prepared-package",
      "local-proof"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1793943404341
  },
  Object.freeze({
    "id": "mentor-top-code-fallback-without-specialist-label-20261108",
    "source": "codex",
    "domain": "development-provider-selection",
    "task": "Conserver le secours vers les modèles de code prioritaires autorisés sans multiplier les appels inutiles.",
    "input": "Deux modèles prioritaires sont admissibles pour CODE, mais un seul porte CODE_SPECIALIST.",
    "before": "Filtrer les spécialistes avant les modèles prioritaires exclut silencieusement le second modèle et répète les refus du premier.",
    "after": "Construire la chaîne prioritaire depuis les modèles capables de CODE qui passent réellement le gouverneur zéro coût, dans l’ordre canonique configuré. Ne pas exiger une étiquette de spécialisation supplémentaire. En génération ordinaire, appeler les modèles séquentiellement et arrêter dès le premier paquet valide ; après échec et réparation refusée, essayer le suivant dans le même budget global. Conserver le vrai Council de code pour les cas difficiles et tous les refus de validation.",
    "rationale": "La classification ne doit pas rendre inaccessible un secours pourtant autorisé. La priorité seule ne prouve ni la disponibilité ni la gratuité et ne justifie pas des appels parallèles redondants.",
    "tests": [
        "tests/mentor-top-coder-fallback.test.mjs: vrai pool/adapter avec AI mock et preuve locale bornée, second modèle admissible, secours après refus, primaire seul si succès, ordre configuré et exclusion sans preuve",
        "tests/mentor-engine.test.mjs: Council difficile indépendant conservé, arrêt ordinaire après succès et observations non certifiées"
    ],
    "tags": [
        "mentor",
        "top-models",
        "fallback",
        "zero-cost",
        "bounded-budget"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1794119117970
}),
  Object.freeze({
    "id": "grok-fides-502-is-internal-neuron-meter-20261112",
    "source": "grok",
    "domain": "workers-ai-budget",
    "task": "Diagnostiquer un 502 du chat public sans lancer un second modèle.",
    "input": "MEL FIDES répond FIDES_CHAT_FAILED en HTTP 502. Le chat propriétaire affiche WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED.",
    "before": "Ajouter un modèle de secours et redéployer, alors que le compteur D1 a déjà refusé l'appel avant le fournisseur.",
    "after": "Si le propriétaire voit WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED, ne pas appeler d'autre modèle : le plafond interne de 9 000 neurones est atteint. Seul un bonus propriétaire déjà écrit dans mel_ai_neuron_bonus autorise la suite. Les allers-retours du Council passent par le cron, plafonnés à 60 % ; les arrêter se fait en coupant MAX (paused, max_autonomy off), pas en peignant la roadmap en vert.",
    "rationale": "Un second modèle paie le même refus. Le bouton +1 jour est l'autorisation de dépense ; le Council n'est pas un correctif.",
    "tests": [
      "Interface professeur 12/11/2026 : Erreur WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED",
      "POST /api/public/fides/chat le 12/11/2026 18:04 UTC : HTTP 200 après bonus propriétaire",
      "src/augmentio/neuron-budget.js : refus à DEFAULT_DAILY_NEURON_CAP 9000, cron background 0.6"
    ],
    "tags": ["fides", "neurons", "budget", "council", "max"],
    "validated": true,
    "quality": 1,
    "created_at": 1794507600000
}),
  Object.freeze({
    "id": "grok-fides-guest-answer-ceiling-20261112",
    "source": "grok",
    "domain": "public-fides",
    "task": "Empêcher une réponse publique coupée au milieu d'une phrase sans réserver tout le plafond.",
    "input": "Une réponse sur saint Jean s'arrête sur « C'est ». max_tokens du chat invité vaut 500.",
    "before": "Prendre 500 pour une consommation obligatoire, ou allonger sans exiger une phrase finale fermée.",
    "after": "500 puis 1 800 sont un plafond, pas une consommation. La réponse s'arrête plus tôt si elle est finie. Le chat invité demande une dernière phrase fermée et plafonne à 1 800 tokens. Ne pas marquer les points de roadmap ouverts DONE_VERIFIED : le registre seul ne les termine pas.",
    "rationale": "Une coupure nette au milieu d'une phrase est le plafond de sortie, pas une panne réseau. Peindre le registre ferait échouer les tests qui exigent ces points encore ouverts.",
    "tests": [
      "PR #3229 fusionnée, SHA e6aa3a6b70ac167a445a8799bacaaf313dd0d3b3",
      "tests/public-fides-budget-gate.test.mjs et tests/fides-guest-mode.test.mjs : max_tokens 1800",
      "13 tests FIDES locaux verts avant fusion ; déploiement 43276983188 lancé, pas encore une preuve HTTP de réponse longue"
    ],
    "tags": ["fides", "max-tokens", "roadmap", "truth"],
    "validated": true,
    "quality": 1,
    "created_at": 1794507601000
}),
  Object.freeze({
    "id": "grok-use-verified-software-roadmap-20261112",
    "source": "grok",
    "domain": "roadmap",
    "task": "Utiliser les compétences logicielles déjà vérifiées au lieu de les recoder.",
    "input": "35 contrats logiciels ont leurs tests et la CI full-candidate-ci 43278792406 au SHA 9ee50c7. Cinq preuves restent ouvertes.",
    "before": "Laisser MAX rouvrir Gmail, le chat, les audits ou le Council, ou attendre Companion et MINI pour s'en servir.",
    "after": "Sers-toi des 35 compétences déjà en code. Lectures Gmail, Agenda et Drive : passe par le connecteur réel ou rends l'erreur d'authentification typée, sans JSON brut. Chat : distingue une demande d'image d'une explication, garde la référence privée du média, et ne présente pas une miniature comme une analyse. Council : enregistre une demande liée, n'active rien tout seul. Audits, restauration isolée et reprise de MAX : utilise les modules déjà testés. Ne touche pas aux cinq qui restent ouverts : MEL-FOUNDER-06 et MEL-UI-AUDIT-05 attendent un vrai appareil ; MEL-FOUNDER-08, MEL-LORA-CHAT-01 et MEL-LORA-MODE-01 attendent un vrai essai LoRA et l'accord du propriétaire. Un point vert veut dire utiliser le code existant, pas lancer un modèle pour le réécrire.",
    "rationale": "Recoder une compétence déjà testée consomme des neurones et peut casser ce qui marche. Le vert du registre autorise l'usage, il ne remplace pas l'appareil ni le modèle LoRA.",
    "tests": [
      "474 tests des contrats logiciels, 0 échec, le 12/11/2026, avec MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS=1",
      "full-candidate-ci 43278792406 succès au SHA 9ee50c7fa033319082f0df469ece10caf5b3b8a2",
      "cinq points laissés PLANNED : MEL-FOUNDER-06, MEL-UI-AUDIT-05, MEL-FOUNDER-08, MEL-LORA-CHAT-01, MEL-LORA-MODE-01"
    ],
    "tags": ["roadmap", "skills", "fides", "council", "device"],
    "validated": true,
    "quality": 1,
    "created_at": 1794509000000
}),
  Object.freeze({
    "id": "bootstrap-companion-capability-oauth-fresh-consent-20261214",
    "source": "chatgpt-teacher",
    "domain": "oauth-security",
    "task": "Preserve explicit fresh consent for every CapabilityBus OAuth scope, including legacy scopes retained during migration.",
    "input": "The authorization Worker supports two generations of CapabilityBus permissions: the legacy mel:capabilities scope and the new mel:capabilities:full scope, each controlled by an independent feature flag.",
    "before": "Exclude only the new scope from remembered-consent shortcuts, or let the legacy scope inherit an old remembered grant because it uses a historical feature flag.",
    "after": "Treat each CapabilityBus scope as a separately owner-consented permission. Exclude both legacy and full scopes from remembered-consent shortcuts, enforce each independent feature flag at authorization parsing, approval and callback boundaries, and keep both flags disabled in production and Preview until dedicated resources are provisioned.",
    "rationale": "A scope rename or audience migration must not inherit previous consent or silently expand access. Every CapabilityBus permission must remain explicit, independently gated and reversible.",
    "tests": [
      "PR #3957 exact HEAD 10749af6a7a81844ba1d65335b35ab65dfe31d13: Linux Contracts CI #49384160990 SUCCESS; oauth-contract 127 PASS, release-scope 8 PASS and Workerd 3 PASS.",
      "Companion resource stage read-only contract #49384160989 SUCCESS; deployment preflight stages are skipped for pull_request events.",
      "LoRA runtime contract #49384161082 SUCCESS.",
      "Static assertions verify both scopes are excluded from remembered consent and both Preview flags remain false."
    ],
    "tags": ["oauth", "consent", "capabilitybus", "scope-migration", "fail-closed", "preview"],
    "validated": true,
    "quality": 1,
    "created_at": 1797279400000
  }),
  Object.freeze({
    "id": "codex-chat-stream-output-reservation-20261217",
    "source": "codex",
    "domain": "chat",
    "task": "Limiter la consommation estimée des réponses en flux sans réduire les travaux longs.",
    "input": "Un flux sans mesure de consommation peut être comptabilisé au plafond demandé, même pour une phrase.",
    "before": "Demander la même longueur maximale pour un salut et une tâche de programmation. Recommencer sur un autre modèle utilisant le même quota épuisé.",
    "after": "Adapter les réponses courtes à la demande courante, y compris les inventaires déterministes. Dimensionner le plafond du modèle en conséquence. Préserver la capacité des travaux longs. Après un refus explicite du quota commun, arrêter les essais partageant ce quota et respecter le routage local autorisé.",
    "rationale": "Les réservations internes permettent de comparer des réglages. Seul un relevé du fournisseur permet de confirmer la facturation.",
    "tests": [
      "tests/chat-turn-budget.test.mjs — estimation comparée avec le compteur réel, protection du code et refus du quota commun",
      "tests/chat-inline-source.test.mjs — présentation brève à partir des capacités enregistrées et inventaire détaillé sur demande"
    ],
    "tags": [
      "budget",
      "inference",
      "stream",
      "fallback"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797504251203
  }),
  Object.freeze({
    "id": "codex-inline-code-web-intent-20261217",
    "source": "codex",
    "domain": "chat",
    "task": "Séparer les exemples de code des recherches publiques.",
    "input": "Un identifiant comme prix ou score peut ressembler à une demande de données récentes.",
    "before": "La recherche automatique utilise la question entière et risque de transmettre un extrait à un moteur de recherche.",
    "after": "Reconnaître le code fourni avant toute recherche implicite. Tester le chemin complet de la page, y compris le routage préliminaire et les reprises. Traiter les questions autonomes en une seule inférence. Vérifier les appels sortants et préserver les demandes de lecture explicite du dépôt.",
    "rationale": "Les identifiants du programme font partie des données de la question. Ils ne constituent pas une demande de recherche publique.",
    "tests": [
      "tests/chat-inline-source.test.mjs — douze tours simulés, aucun appel de recherche et une inférence par tour, lecture et recherche de dépôt explicites",
      "tests/chat-selftest.test.mjs — exclure les reçus de recherche et les réponses incomplètes de la validation"
    ],
    "tags": [
      "code",
      "privacy",
      "routing",
      "chat"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797506714873
  }),
  {
    "id": "codex-local-whole-turn-visible-output-20261217",
    "source": "codex",
    "domain": "local-inference",
    "task": "Préserver une demande lors du transport local et séparer un fragment visible d’un livrable exécutable.",
    "input": "La taille encodée augmente avec les accents, les caractères échappés et les anciens tours. Un modèle peut terminer en limite de jetons.",
    "before": "Compacter selon un nombre de caractères, puis accepter le texte du processus comme une réponse complète.",
    "after": "Mesurer la commande complète avec ses consignes et le dernier tour. Réduire uniquement l’historique, valider la provenance et la fin du reçu, filtrer les canaux internes et refuser le code incomplet.",
    "rationale": "Le transport peut tronquer la demande ou le résultat indépendamment de la santé du processus. Chaque limite doit être vérifiée au point de passage.",
    "tests": [
      "tests/local-pc-model.test.mjs",
      "tests/chat-turn-budget.test.mjs",
      "tests/chat-local-memory.test.mjs"
    ],
    "tags": [
      "chat",
      "local-only",
      "context",
      "receipts"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797525282363
  },
  Object.freeze({
    "id": "codex-pc-context-vram-20261217",
    "source": "codex",
    "domain": "chat",
    "task": "Dimensionner la fenêtre de contexte du modèle local selon la mémoire graphique disponible.",
    "input": "Sur un PC contraint, une petite demande peut devenir très lente si le contexte réservé force un calcul partiel sur le processeur.",
    "before": "Réserver systématiquement le contexte maximal pour une conversation courte.",
    "after": "Conserver les instructions, la demande et une réserve de sortie. Adapter le contexte à la taille encodée. Mesurer la mémoire graphique, le temps de chargement et la durée de génération à froid puis à chaud.",
    "rationale": "Une réponse dans les temps dépend aussi du placement du modèle. Distinguer une erreur du processus, une sortie tronquée et une réponse réellement vide avant de changer de modèle.",
    "tests": [
      "tests/local-pc-model.test.mjs — choix du contexte sur texte multioctet, réserve de sortie et erreurs de transport",
      "Companion Qwen3 8B — plan en cinq étapes à 8192 jetons, 27157 ms puis 6583 ms, modèle entièrement en mémoire graphique"
    ],
    "tags": [
      "ollama",
      "performance",
      "context",
      "companion"
    ],
    "validated": true,
    "quality": 1,
    "created_at": 1797507192790
  }),
  Object.freeze({
    id: 'codex-max2-isolation-inference-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer la fin d’une exécution locale de la réception de son résultat.',
    input: 'Une inférence expirée conserve un reçu RUNNING et le poste annonce une file libre.',
    before: 'Déduire de la seule disponibilité du poste que la commande est terminée ou bloquer indéfiniment les autres missions.',
    after: 'Vérifier séparément l’arrêt local et le résultat. Exiger une preuve liée à la commande avant d’isoler le reçu sous bail. Conserver le résultat inconnu et interdire le rejeu de la même demande. Recontrôler chaque autorisation avant une mission distincte.',
    rationale: 'Un compteur peut être constant. Un second travail réussi ne dit rien du résultat du premier.',
    tests: ['tests/gen2/max2-inference-drain.test.mjs'],
    tags: ['max2','local-only','inference','recovery'],
    validated: true,
    quality: 1,
    created_at: 1797756010544
  }),
  Object.freeze({
    id: 'codex-max2-inspection-source-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Distinguer une source absente, un contenu illisible et un résultat de recherche négatif.',
    input: 'La recherche ne renvoie aucun extrait et la lecture du dépôt est dégradée.',
    before: 'Conclure que la fonction manque et préparer une réécriture sans avoir vérifié le fichier.',
    after: 'Vérifier le dépôt et la version. Si l’arbre est incomplet, tenter la lecture ciblée du chemin autorisé. Contrôler les octets reçus, la portée et les échecs de lecture. En cas d’incertitude, conserver le diagnostic et ne pas affirmer l’absence du code.',
    rationale: 'Un fichier peut être omis de l’arborescence ou renvoyé sans son contenu.',
    tests: ['tests/code-access-recovery.test.mjs','tests/gen2/platform-read-capabilities.test.mjs'],
    tags: ['max2','code','github','inspection'],
    validated: true,
    quality: 1,
    created_at: 1797757605693
  }),
  Object.freeze({
    id: 'codex-max2-preuve-budget-contexte-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Faire passer un objectif de preuve du plan local au codeur sans altérer les reçus.',
    input: 'Les deux modèles ont répondu, mais le plan est refusé ou le codeur atteint sa limite de contexte.',
    before: 'Relancer la même consigne ou raccourcir arbitrairement l’objectif.',
    after: 'Relire les deux réponses archivées et leurs empreintes. Transmettre uniquement les causes vérifiées à Teacher. Mesurer les octets du mandat et du plan avant envoi. Si nécessaire, séparer les règles constantes des données et revérifier les deux limites. Refuser toute troncature de l’objectif ou du plan.',
    rationale: 'Une commande réussie ne valide pas son plan. Un plan validé doit encore tenir avec les contraintes du codeur.',
    tests: ['tests/autonomy-implementation-planner.test.mjs','tests/max2-local-plan-json.test.mjs','tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['max2','teacher','local-only','context'],
    validated: true,
    quality: 1,
    created_at: 1797760106804
  }),
  Object.freeze({
    id: 'codex-core-incident-de-lecture-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Orienter un incident de lecture vers la source et la régression pertinentes.',
    input: 'Deux outils Work signalent la même erreur de vérification ou GitHub renvoie un contenu incohérent.',
    before: 'Ouvrir des corrections séparées du bus général à partir du nom des outils.',
    after: 'Associer une opération et une cause reconnues, puis relire la génération du registre et les chemins prévus. Regrouper les signalements du même défaut de vérification. Exiger une preuve sur la cible affectée avant clôture.',
    rationale: 'Plusieurs lecteurs peuvent échouer sur le même enregistrement. Une lecture réussie ailleurs ne valide pas sa restauration.',
    tests: ['tests/core-supervision.test.mjs','tests/gen2/max2-local-teacher-review.test.mjs'],
    tags: ['core','max2','work','incident'],
    validated: true,
    quality: 1,
    created_at: 1797762204381
  }),
  Object.freeze({
    id: 'codex-max2-continuation-core-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Poursuivre une réparation prioritaire au cours du même cycle local.',
    input: 'Le superviseur admet une réparation CORE puis la reprise ciblée la refuse car la feuille de route reste ouverte.',
    before: 'Relancer la sélection globale ou accorder la priorité à toute mission portant le libellé de réparation.',
    after: 'Vérifier que la mission détient déjà le créneau unique. Relire le lien avec la génération actuelle de l’incident et les chemins autorisés. Tester ensemble le choix initial et la reprise ciblée. Distinguer une commande terminée de son acceptation par le moteur en consultant une observation récente sur cette même étape.',
    rationale: 'Le droit de continuer une réparation vérifiée ne donne ni le droit de prendre la place d’une autre mission ni celui de rejouer une commande.',
    tests: ['tests/gen2/max2-local-teacher-review.test.mjs','tests/max2-cutover-readonly-evidence.test.mjs'],
    tags: ['core','max2','single-flight','watchdog'],
    validated: true,
    quality: 1,
    created_at: 1797763977209
  }),
  Object.freeze({
    id: 'codex-max2-preuve-de-prise-en-charge-20261220',
    source: 'codex',
    domain: 'autonomy',
    task: 'Vérifier la chronologie d’une commande locale déclarée réussie.',
    input: 'La commande porte un résultat et un statut de réussite. Sa prise en charge manque, contredit les horaires ou coexiste avec un code d’erreur.',
    before: 'Se fier au statut final et au contenu de la réponse sans vérifier le début d’exécution.',
    after: 'Vérifier ensemble la création de la commande, sa prise en charge, sa fin et sa date limite. Exiger une chronologie compatible et aucune erreur contradictoire. Réappliquer ce contrôle à la reprise puis à la vérification indépendante des reçus. En cas de doute, conserver la commande et ne pas la répéter.',
    rationale: 'La cohérence du résultat ne suffit pas à établir que le poste a exécuté la commande dans la fenêtre autorisée.',
    tests: ['tests/gen2/max2-local-step.test.mjs','tests/gen2/max2-local-only-workdag.test.mjs','tests/autonomy-implementation-planner.test.mjs'],
    tags: ['max2','local-only','receipts','recovery'],
    validated: true,
    quality: 1,
    created_at: 1797764992344
  }),
  Object.freeze({
    id: 'codex-max3-powershell-native-pathext-20261228',
    source: 'codex',
    domain: 'autonomy',
    task: 'Exécuter un programme natif depuis Windows PowerShell 5.1 dans un environnement reconstruit.',
    input: 'Le programme fonctionne en session interactive mais la commande isolée ne renvoie ni sortie standard ni code de retour.',
    before: 'Supposer que le chemin absolu de l’exécutable suffit et attribuer la sortie vide à un fichier incorrect.',
    after: 'Reproduire la commande avec la liste exacte des variables autorisées. Fixer PATHEXT à .EXE et vérifier la capture de la sortie et du code de retour sans hériter des extensions du parent.',
    rationale: 'PowerShell utilise aussi PATHEXT pour reconnaître un programme natif désigné par son chemin complet.',
    tests: ['tests/companion-lab-fail-closed.test.mjs','tests/windows/companion-execution-context.cs'],
    tags: ['max3','windows','powershell','isolation'],
    validated: true,
    quality: 1,
    created_at: 1798493930000
  }),
]);

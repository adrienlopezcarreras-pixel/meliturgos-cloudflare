# MEL · interface principale

[Liste commune](W2-suivi.md) · [Inventaire par commande](W2-inventaire.md) · Suivi #4457 et #4454 · Base ace9f31a55ecfbe26d2a0317f06b98e71e2909fd · Audit ouvert · XP MEL : NON.

## Repères pour reprendre

Lire AGENTS.md et les directives qu’il référence, dont docs/WORKERS_AI_DEPRECATION_20261106.md. Pour naviguer dans le code, partir de src/visual-final-entry.js (entrée wrangler.jsonc), src/router.js (routes), src/pages/mvp-interface-v3.js (normal), src/pages/full-interface-v2.js (complet), src/pages/workshop-landing.js (Workshop). Le module professor-activity-runtime.js est utilisé par le mode complet. Conserver les modules tant qu’un remplacement et l’absence d’usage ne sont pas prouvés.

La table versionne des observations de DOM, y compris les détails repliés et les éléments déplacés entre deux conteneurs. Une ligne est une présentation, plusieurs lignes peuvent représenter la même action. Une cellule vide indique une absence de relevé. « Visible » signifie affichable dans au moins un état visité, sans garantie de visibilité au-dessus du pli. Les événements directs excluent les délégations, les soumissions de formulaire et les comportements natifs. DOM ne valide ni clic, ni requête, ni résultat métier. Les boutons conditionnels créés après une réponse positive, les dialogues système et les liens tiers restent à qualifier. Les entrées affichées sous erreur peuvent être désactivées volontairement.

## Recette isolée

- Installer les dépendances verrouillées et fournir Playwright ou playwright-core et Chromium. CHROME_PATH=/chemin/chromium node scripts/w2-interface-audit.mjs --write régénère la table. Le script intercepte toutes les requêtes, bloque les service workers et sert uniquement les pages locales et des données fictives. Les deux tailles testées sont 1366 × 844 et 390 × 844. Aucun essai tactile physique.
- node --test tests/w2-interface.test.mjs tests/mel-auto-relaunch.test.mjs vérifie les reçus, la perte de données affichées, le cache et la reprise de tour. Les vérifications de chargement, erreur, arrêt et refus ne sont pas exhaustives par commande. Les tests existants de contrôle, chat, LoRA et matériel hors ligne restent requis.
- node scripts/w2-interface-sql.mjs et node scripts/w2-interface-clients.mjs reproduisent les écarts ci-dessous en mémoire avec Node 24. Ces diagnostics impriment les observations sans imposer que les défauts subsistent.

## Parcours et sources

| Zone | Source et fraîcheur | Résultat et limites |
|---|---|---|
| Normal, / et /mvp | mvp-runtime.js, préférences navigateur, /api/chat | Huit thèmes choisis et vérifiés, ouverture du complet. Clavier à couvrir sur appareil pour micro, dépôt, reprise (Entrée ou Espace), fermeture (Échap), envoi (Entrée). |
| Complet, /professor | Menu principal, Plus, état de la vue | Onze vues ouvertes à chaque largeur. Les trois liens directs meeting, work, development reviennent au chat sur cette base. #4486 porte le correctif. Rejouer avec --require-aliases après intégration. /professor-v1 et /professor-legacy redirigent selon le routeur. Aucune route /professormel trouvée. |
| Accueil | /api/gen2/dashboard-summary, /api/learning/progress au retour et chaque minute visible | Détails ouverts. En panne, effacement des scores, poids et infobulle. Une mesure de santé ne prouve aucune exécution. Résumé roadmap W1. |
| Conversation | /api/mel/conversations/latest et /by-id, historique de session | 60 puis 20 messages, ordre contrôlé dans les deux modes. Avertissement à la borne 80, archive refusée. Après erreur, paire du même client_message_id exigée, métadonnées conservées. |
| Demandes | /api/mel/owner-requests, au retour et chaque minute visible | Édition préservée, un envoi isolé, échec de mise en file, refus 403, réessai. Un reçu ANSWERED ne prouve pas une exécution. |
| Ordinateur et MINI | /api/computer/v1/status, /api/device/v1/status | Erreur simulée et nouvelle lecture immédiate possible. Appairage, arrêt physique, caméra, installation et contrôle matériel non certifiés. |
| Mémoire | /api/memory/status, /api/gen2/import/chatgpt-status, /api/gen2/shardvault/status et /snapshot | POST hors ligne et vrai gestionnaire désactivé. Un 200 skipped ne produit plus de faux succès. Reçu de création distinct de la restauration et de la copie du code. |
| Consultation et développement | /api/gen2/augmentio/fanout, /api/work/health, /api/work/jobs | Sous-vues ouvertes, flèches gauche et droite exécutées. Home et End identifiés. Pas de travail externe lancé. |
| Connexions | /api/gen2/connections/{google,pipedream}/status | Détails Google ouverts, échecs partiels exclus du cache de vue. Aucun consentement ni enregistrement réel. |
| Compétences, diagnostic | /api/gen2/capabilities, /execute, /api/gen2/code/self-check | Réponses indisponibles simulées. L’ouverture des compétences produit aussi un POST intercepté. Contrôles métier positifs à compléter. |
| Entraînement | /api/learning/lora/free-status | Profil observé requis pour le parcours legacy-kaggle. Qwen et Abliteration expérimentaux conservés. MiMo distinct. Actualisation automatique espacée à 60 s au repos, 15 s en cours, uniquement vue visible. Le profil ancien peut lire trois workflows et les releases, le profil non legacy sort avant ces lectures. |
| Activité et avancé | /api/gen2/autonomy/activity, /state, /control, /api/mel/neuron-budget | Ouvertures isolées, Échap sur le panneau ordinateur. Lecture d’activité toutes les 15 s si panneau visible. Bonus non confirmé indiqué en cas d’erreur. Les commandes de mission déplacées sur mobile gardent leur identité. Aucun changement de contrôle en production. |
| Workshop | /professor?mode=workshop | Six liens internes suivis aux deux tailles. Commandes atelier indisponibles sans état VIA vérifié. |
| Roadmap et pages autonomes | W1 pour la roadmap, W3 pour les pages dédiées | Navigation recensée. Contenu, cache et filtres inchangés. |

## Pannes à traiter côté serveur et clients

| Priorité et parcours | Observation | Réponse attendue |
|---|---|---|
| P0 Android POST /api/android/v1/chat avec record_context | SQL local, 10 lignes donnent HTTP 200 ok:true recorded:8, panne de migration simulée 200 ok:true recorded:0. Le ViewModel efface la file après retour. | Acquitter des identifiants durables par lot, conserver les ajouts concurrents et les lignes non confirmées. Clé de tour stable lors des relances, vérifier après redémarrage sur appareil. |
| P0 collecteur, POST /api/gen2/import/chatgpt-archive | Deux écritures concurrentes isolées perdent la pause. Lecture du collecteur, 207 peut traverser sendConversation. | Sérialiser les modifications. Terminer uniquement les conversations acquittées intégralement, préserver les rejets. |
| P1 GET /api/gen2/import/chatgpt-status | Comptage indisponible susceptible de masquer des messages non synchronisés, signalement à reproduire. | Erreur de source et état inconnu, aucune certification de synchronisation. |
| P1 GET /api/mel/conversations/latest et /by-id | Une active plus ancienne que 100 archives donne une archive. Par ID, m922 à m1001 seulement. Visibilité des archives sans propriétaire différente selon la route. | Filtrer avant LIMIT, ordre déterministe, curseur et has_more. Conserver le contrôle propriétaire, réconcilier les archives par migration explicite. |
| P1 POST /api/gen2/capabilities/execute | conversation.list limité à 100, conversation.messages.list renvoie m1 à m1000 sur 1001. memory.retrieve sur source en panne annonce 0 et memories consultée. | Pagination stable, sources échouées et résultat partiel explicites. |
| P1 recherche importée | Sur « IA ÉTÉ vacances », résultats collecteur 0, 0 et 1 pour IA, été et vacances. Avec un scoreur synthétique, automobile pour voiture manque si ancienne, trouvée si récente, 12 documents évalués. | Termes courts, normalisation Unicode cohérente, mesurer le rappel sur corpus indépendant avant indexation. |
| P1 GET /api/gen2/autonomy/maintenance/inspect | Signalements D1 et R2 non reproduits dans W2. | Séparer inventaire, présence des octets, copie indépendante et restauration testée. Vérifier cohérence des pages concurrentes, types restaurés, références sans exposer de secrets et métadonnées R2. |
| P1 POST /api/files/upload et /api/voice/transcribe | Lecture formulaire avant limite, conversion audio en tableau numérique. Extraction et aperçu bornés. | Mesurer mémoire, annoncer les limites et transmettre la couverture exacte. |
| P1 WORK et maintenance | Signalements sur segmentation, paramètres du plan, nouvelle exécution explicite, nettoyage après 500 objets et notification IN_PROGRESS. Branchement notification à établir. | Vérifier sur /api/work/jobs et le chemin de lancement concerné. Reconstruire tous les segments, préserver les paramètres métier, distinguer nouvelle intention et réessai. Curseur de maintenance et réconciliation avant tout renvoi. |

## Coûts et décisions

La confirmation d’un fait absent lit 1, 2 et 3 pages pour 100, 512 et 1 025 mémoires. EXPLAIN indique SCAN memories et tri temporaire. Une nouvelle instance du service conversation prépare 3 instructions pour list contre 1 en réutilisation, après migration initiale. Ces mesures locales ne mesurent pas la facture D1.

HTML brut et gzip local en octets, sans réponse de production. Normal 21 843 / 6 581, runtime normal 72 259 / 22 074, complet 453 368 / 124 472, Workshop 3 551 / 1 566. L’extraction du module propriétaire facilite la maintenance. Son texte reste embarqué. Aucun gain réseau déduit du découpage. Cache privé conservé. Activation du service worker limitée aux anciens caches numérotés MEL.

60 fichiers de workflows contiennent une référence textuelle à npm test ou au lanceur. Les paires test:smoke et test:openhands, test:integration et test:mel sont des alias. Un seul run remonté par SHA sur les têtes de #4467, #4469 et #4482. Pas de doublon facturé démontré. Garder les validations et la signature intactes.

Prochain contrôle après intégration des liens directs, parcourir les états conditionnels avec réponses positives, mesurer l’accès clavier, le chevauchement sur petit écran et les actions à effet local. Ne pas déduire une validation matérielle ou une livraison des résultats DOM.

## Deuxième passe W2

- CHROME_PATH=/chemin/chromium node scripts/w2-navigation.mjs contrôle les noms, la largeur et le point central des commandes des onze panneaux sous refus simulé. À 320, 390 et 1366 px, respectivement 107, 107 et 110 observations après correction. Avant, trois liens # et deux centres inaccessibles à 390 px. Développement utilise maintenant un lien Ordinateur et deux boutons. Le badge Companion est un bouton natif. Aucun constat de réussite métier ne découle du pointage.
- tests/professor-live-activity.test.mjs couvre les anciens reçus de GET /api/gen2/autonomy/activity. MAX2 est retiré. Le détail reste consultable comme archive, sans réutiliser son objectif comme activité du fil, ni l’attribuer à MAX3.
- tests/chat-browser-lifecycle.test.mjs et tests/professor-file-upload-runtime.test.mjs couvrent l’avertissement d’archivage et l’aperçu limité à 80 000 caractères. W3 doit encore indiquer la couverture à la source, y compris au seuil de 120 000. Pour POST /api/chat, distinguer interruption, texte final et archivage confirmé, même après filtrage.
- Sur le chemin de POST /api/chat, essais locaux des fonctions seules. À 06 h UTC le 1er janvier 2027, « ce matin » et « le 14 février 2027 » donnent sept jours, « demain matin » toute la journée. calendar.events.read doit respecter la fenêtre locale ou demander une précision. Pour gmail.messages.search et drive.files.search, conserver les points dans alice@example.com et rapport.pdf, actuellement remplacés par des espaces. Rendre visible la limite newer_than:14d des non-lus.

## Intégration isolée

Sur le lot W2 avec le contrôle de pointage de 4782b27 et #4486 à cedef1da, scripts/w2-interface-audit.mjs --require-aliases passe aux deux largeurs, y compris work, meeting et development. scripts/w2-navigation.mjs reproduit les trois relevés sans anomalie de pointage. 67 tests passent avec node --test tests/{w2-interface,professor-live-activity,professor-file-upload-runtime,chat-browser-lifecycle,simple-interface,mel-auto-relaunch,dashboard-lightweight}.test.mjs sous Bash.

La recette générale locale sur une version intermédiaire a échoué sur workRefresh, workComputerSelect, computerSelect, le terminal indisponible et le passage au chat Fides. Cause à isoler, sans élargir W2 à Fides. Le premier run Linux de #4489 avait échoué sur l’activation avant interruption partielle du chat. Contrôler à nouveau la CI sur la tête publiée. Ces échecs restent distincts des tests ciblés.
